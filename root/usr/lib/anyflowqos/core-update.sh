#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
# No caller-supplied URL or executable. Only the official repository over TLS.
set -eu
umask 077
base=https://api.github.com/repos/V-1001/AnyFlowQoS/releases
dir=/var/run/afq-core
mkdir -p "$dir"
cd "$dir"
# The optional watcher only requests metadata. Never take the install path.
if [ "$1" = watch ]; then
 sleep 30
 while [ "$(uci -q get anyflowqos.global.core_auto)" = 1 ]; do
  now=$(cut -d. -f1 /proc/uptime)
  last=$(cat checked-at 2>/dev/null || echo 0)
  if [ "$last" -eq 0 ] || [ "$((now-last))" -ge 86400 ]; then
   sh /usr/lib/anyflowqos/core-update.sh daily || :
  fi
  sleep 60
 done
 exit 0
fi
exec 9>lock
flock -n 9 || exit 2
report() {
 [ "$daily" != yes ] || return 0
 printf '{"state":"%s","message":"%s","time":%s}\n' "$1" "$2" "$(date +%s)" > next
 mv next status
}
fail() { report error "$1"; exit 1; }
get() {
 curl -q -fsSL --proto '=https' --proto-redir '=https' --max-redirs 5 --connect-timeout 15 --max-time 180 \
  --max-filesize "$1" -H "Accept: $2" -o "$3" "$4"
}
wait_for_jobs() {
 n=0
 while :; do
  [ -z "$(uci changes anyflowqos)" ] || fail "Finish saving pending settings first."
  busy=no
  for f in /var/run/anyflow-dpi/discovery/running /var/run/anyflow-dpi/change /tmp/anyflowqos-owners-update.lock; do
   [ ! -e "$f" ] || busy=yes
  done
  if [ -d /var/run/anyflow-dpi/running ] && [ "$(jsonfilter -i /var/run/anyflow-dpi/plan -e @.continuous 2>/dev/null)" != true ]; then busy=yes; fi
  pid=$(cat /var/run/afq-ndpi/pid 2>/dev/null || :)
  case "$pid" in ''|*[!0-9]*) ;; *) [ ! -d "/proc/$pid" ] || busy=yes;; esac
  [ "$busy" = yes ] || return 0
  [ "$n" -lt 150 ] || fail "Another task is still running. Retry later. No changes made."
  if [ "$n" = 0 ]; then report running "Waiting for recordings and data updates to finish…"; fi
  n=$((n+1)); sleep 2
 done
}
worker() {
 trap '' HUP
 trap 'rm -f releases candidate; if [ -n "$work" ]; then rm -rf "$work"; fi; if [ "$daily" != yes ] && grep -q "\"state\":\"running\"" status; then report error "Update interrupted. Check the installed version."; fi' EXIT
 work=''
 get 2097152 application/vnd.github+json releases "$base?per_page=30" || fail "Cannot reach GitHub or request limit reached. Try again later."
 ucode -e '
 import { readfile } from "fs";
 function rank(v) {
  let m = match(v, /^([0-9]{1,5})\.([0-9]{1,5})\.([0-9]{1,5})(-rc([1-9][0-9]{0,4}))?$/);
  return m ? [int(m[1]),int(m[2]),int(m[3]),m[5] ? int(m[5]) : 100000] : null;
 }
 function newer(a,b) {
  for (let i=0;i<4;i++) if (a[i]!=b[i]) return a[i]>b[i];
  return false;
 }
 let installed=trim(readfile("/usr/share/anyflowqos/version")), current=rank(installed);
 let best=null, chosen=null;
 for (let r in json(readfile("releases"))) {
  if (r.draft || !r.published_at || substr(r.tag_name,0,1)!="v") continue;
  let v=substr(r.tag_name,1), key=rank(v);
  if (!key || (best && !newer(key,best))) continue;
  best=key;
  let files=filter(r.assets, a=>a.name=="anyflowqos-"+v+"-x86_64.tar" && a.state=="uploaded");
  let a=files[0], ok=length(files)==1 && match(a.digest||"",/^sha256:[0-9a-f]{64}$/) && a.size>0 && a.size<=67108864 && a.id>0;
  let body=replace(r.body||"",/\r/g,"");
  let notes=split(body,"\n## Install on OpenWrt")[0];
  chosen={version:v,preview:!!r.prerelease,notes:substr(notes,0,10000),newer:newer(key,current),
   id:ok?a.id:0,size:ok?a.size:0,hash:ok?substr(a.digest,7):"",checked:time()};
 }
 if (!chosen || !current) exit(1);
 print(sprintf("%J",chosen));
 ' >candidate || fail "Could not read a supported release from GitHub."
 if [ "$1" = daily ]; then
  mv candidate daily
  exit 0
 fi
 if [ "$1" = check ]; then
  if [ "$(uci -q get anyflowqos.global.core_auto)" = 1 ]; then
   cp candidate daily.new && mv daily.new daily
   cut -d. -f1 /proc/uptime > checked-at
  fi
  mv candidate offer
  report checked "GitHub check complete."
  exit 0
 fi
 value() { jsonfilter -i candidate -e "@.$1"; }
 hash=$(value hash)
 [ -n "$hash" ] && [ "$hash" = "$2" ] && [ "$(value newer)" = true ] && [ "$(value version)" = "$(jsonfilter -i offer -e @.version)" ] || fail "Release changed. Check again and review the new notes."
 id=$(value id)
 size=$(value size)
 case "$id:$size" in *[!0-9:]*) fail "Invalid release asset.";; esac
 [ "$(df -k /tmp | awk 'END{print $4}')" -gt "$((size / 256 + 12288))" ] || fail "Insufficient temporary space for a safe update."
 work=$(mktemp -d /tmp/afq-core.XXXXXX)
 report running "Downloading and verifying the release…"
 get "$size" application/octet-stream "$work/core.tar" "$base/assets/$id" || fail "Download failed. Installed files are unchanged."
 echo "$hash  $work/core.tar" | sha256sum -c - >/dev/null || fail "Checksum mismatch. Installed files are unchanged."
 tar xf "$work/core.tar" -C "$work" || fail "Invalid archive."
 target=$(value version)
 [ "$(cat "$work/anyflowqos/root/usr/share/anyflowqos/version")" = "$target" ] || fail "Package version mismatch."
 wait_for_jobs
 report running "Pausing AnyFlowQoS and installing. LuCI may disconnect briefly. Do not reboot."
 if ! sh "$work/anyflowqos/install.sh" --update >last.log 2>&1 9>&-; then
  if grep -q 'Recovery incomplete' last.log; then fail "Recovery incomplete. Do not reboot. Inspect /var/run/afq-core/last.log via SSH."; fi
  if grep -q 'Previous core restored' last.log; then fail "Update failed. Previous core restored."; fi
  if grep -q 'No tested update' last.log; then fail "This release does not support upgrading from your version."; fi
  fail "Update stopped. Review /var/run/afq-core/last.log via SSH."
 fi
 rm -f offer daily checked-at
 report installed "Installed $target. Your previous mode and recognition settings are restored. Reload LuCI."
}
daily=no
case "$1" in
 daily)
  [ "$(uci -q get anyflowqos.global.core_auto)" = 1 ] || exit 0
  daily=yes
  cut -d. -f1 /proc/uptime > checked-at
  worker daily
  exit 0;;
 check) rm -f offer;;
 install) [ -s offer ] && [ "$(jsonfilter -i offer -e @.hash)" = "$2" ] || exit 1;;
 *) exit 1;;
esac
report running "Checking GitHub…"
(worker "$@") </dev/null >/dev/null 2>&1 &

