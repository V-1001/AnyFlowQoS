#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
set -eu
umask 077
job=/var/run/afq-ndpi
base=/usr/lib/anyflowqos/dpi
lib=$base/v6/libndpi.so.6
mkdir -p "$job"
say() { printf '%s\n' "$1" >"$job/status.new"; mv "$job/status.new" "$job/status"; }
if [ "$1" = start ]; then
    exec 9>"$job/lock"
    flock -n 9 || exit 1
    rm -f "$job/installed"
    say 'Checking router resources…'
    sh "$base/install-ndpi.sh" run </dev/null >"$job/log" 2>&1 &
    exit 0
fi
[ "$1" = run ] && [ -e /proc/self/fd/9 ] || exit 1
echo $$ >"$job/pid"
work=
tools=
reason='Insufficient space. Allow 180 MiB of temporary space and 384 MiB of available RAM.'
finish() {
    code=$?
    trap - EXIT
    if [ -n "$tools" ] && apk info -e .afq-ndpi-tools >/dev/null 2>&1; then
        apk --no-network --no-progress del .afq-ndpi-tools || say 'Check APK for temporary build tools.'
    fi
    if [ -n "$work" ]; then rm -rf "$work"; fi
    rm -f "$lib.new" "$lib.sha256.new"
    if [ "$code" -ne 0 ]; then say "$reason"; fi
    rm -f "$job/pid"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM
[ "$(awk '/MemAvailable/{print $2}' /proc/meminfo)" -ge 393216 ]
[ "$(df -k /tmp | awk 'END{print $4}')" -ge 184320 ]
work=$(mktemp -d /tmp/afq-ndpi.XXXXXX)
cd "$work"
[ "$(df -k "$base" | awk 'END{print $4}')" -ge 12288 ]
if ! command -v gcc >/dev/null || ! command -v unzip >/dev/null; then
    reason='OpenWrt build tools need 350 MiB of free storage on /usr.'
    [ "$(df -k /usr | awk 'END{print $4}')" -ge 358400 ]
    say 'Installing temporary OpenWrt build tools…'
    reason='Could not install GCC and unzip. Check signed APK feeds and free storage.'
    tools=1
    sh "$base/tools-ndpi.sh"
    rm -rf "$work/feeds"
fi
say 'Downloading nDPI 6.0 directly from ntop on GitHub…'
reason='Download failed. Check internet access and try again.'
curl -qfsS --proto =https --limit-rate 512K --connect-timeout 25 --max-time 1200 --max-filesize 55000000 --retry 2 -o ndpi.zip https://codeload.github.com/ntop/nDPI/zip/refs/tags/6.0
say 'Verifying source and compiling on the router…'
reason='Could not verify or build nDPI 6.0. See /var/run/afq-ndpi/log.'
nice -n 15 sh "$base/build-ndpi.sh"
reason='Unable to activate nDPI. Check router storage.'
cp libndpi.so.6 "$lib.new"
chmod 644 "$lib.new"
sha256sum "$lib.new" | cut -d ' ' -f1 >"$lib.sha256.new"
test -s "$lib.sha256.new"
mv "$lib.new" "$lib"
mv "$lib.sha256.new" "$lib.sha256"
say 'nDPI 6.0 installed and verified.'
cat /proc/sys/kernel/random/uuid >"$job/installed" || :
