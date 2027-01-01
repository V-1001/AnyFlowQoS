#!/bin/sh
# SPDX-License-Identifier: GPL-2.0-or-later
set -eu
cd "$(dirname "$0")"
fail() { echo "AnyFlowQoS: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || fail "Run as root on OpenWrt."
[ -f /etc/openwrt_release ] || fail "OpenWrt required."
. /etc/openwrt_release
case "$DISTRIB_RELEASE/$DISTRIB_ARCH" in 25.12.*/x86_64) ;; *) fail "This build requires OpenWrt 25.12 x86-64.";; esac
[ -d /www/luci-static ] && [ -d /usr/share/rpcd/ucode ] || fail "Install LuCI and rpcd-mod-ucode first."
sha256sum -c SHA256SUMS >/dev/null || fail "Package verification failed."
manifest=/usr/share/anyflowqos/manifest
# Each target release must explicitly list tested predecessors. The first
# public candidate has none. Only compatible, identical path sets qualify.
update_from='0.9.65-rc3'
update_core() {
    [ -f "$manifest" ] && [ ! -L "$manifest" ] || fail "Install the core first."
    target=$(cat root/usr/share/anyflowqos/version)
    old=$(cat /usr/share/anyflowqos/version)
    [ "$old" != "$target" ] || fail "Already on $target."
    allowed=no
    for version in $update_from; do
        if [ "$old" = "$version" ]; then allowed=yes; fi
    done
    [ "$allowed" = yes ] || fail "No tested update from $old to $target."
    [ "$(uci -q get anyflowqos.global.mode)" = off ] || fail "Set traffic control to Off before updating."
    mkdir -p /var/run/afq-ndpi
    exec 8>/var/run/afq-ndpi/lock
    flock -n 8 || fail "Wait for the current installation or update."
    [ "$(cat /usr/share/anyflowqos/version)" = "$old" ] || fail "Version changed. Retry."
    for busy in /var/run/anyflow-dpi/running /var/run/anyflow-dpi/discovery/running /tmp/anyflowqos-owners-update.lock; do
        [ ! -e "$busy" ] || fail "Stop recognition and recording and wait for data updates."
    done
    work=$(mktemp -d /tmp/afq-update.XXXXXX)
    trap 'rm -rf "$work"' EXIT
    awk '$2 ~ /^root\// && $2 != "root/etc/config/anyflowqos" {print substr($2,5)}' SHA256SUMS > "$work/files"
    [ -s "$work/files" ] && cmp -s "$work/files" "$manifest" || fail "Installed file list differs. Update cancelled."
    while IFS= read -r f; do
        [ -f "$f" ] && [ ! -L "$f" ] && [ ! -e "$f.afq-new" ] && [ ! -L "$f.afq-new" ] || fail "Unexpected file state at $f."
    done < "$work/files"
    needed=$(du -sk root | awk '{print $1}')
    for location in /tmp /usr; do
        free=$(df -k "$location" | awk 'END{print $4}')
        [ "$free" -gt "$((needed + 8192))" ] || fail "Insufficient space on $location."
    done
    # Keep the previous code in a private directory until the RPC checks pass.
    # Config, the flow library, downloaded data and optional nDPI are outside this list.
    while IFS= read -r f; do
        mkdir -p "$work/old/$(dirname "$f")"
        cp -p "$f" "$work/old$f"
    done < "$work/files"
    restore() {
        trap - EXIT
        trap '' HUP INT TERM
        broken=0
        while IFS= read -r f; do
            rm -f "$f.afq-new" || broken=1
            if ! cmp -s "$work/old$f" "$f"; then
                cp -p "$work/old$f" "$f.afq-new" && mv -f "$f.afq-new" "$f" || broken=1
            fi
        done < "$work/files"
        /etc/init.d/rpcd restart 8>&- || broken=1
        rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache
        if [ "$broken" = 0 ]; then
            echo "Previous core restored. Check LuCI before enabling traffic control." >&2
            rm -rf "$work"
        else
            echo "Recovery incomplete. Preserve $work/old before reboot and restore your backup." >&2
        fi
        exit 1
    }
    trap restore EXIT
    trap 'exit 1' HUP INT TERM
    while IFS= read -r f; do
        if ! cmp -s "root$f" "$f"; then
            cp -p "root$f" "$f.afq-new"
            mv -f "$f.afq-new" "$f"
        fi
    done < "$work/files"
    for module in /usr/share/rpcd/ucode/anyflow*.uc; do ucode "$module" || fail "Incompatible module $module"; done
    /etc/init.d/rpcd restart 8>&-
    rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache
    for service in anyflowqos anyflowqos.cpu anyflowqos.dpi; do
        n=0
        while ! ubus list | grep -Fxq "$service"; do
            n=$((n+1))
            [ "$n" -lt 12 ] || fail "Registration failed for $service."
            sleep 1
        done
    done
    ubus call anyflowqos get_config >/dev/null || fail "Configuration check failed."
    ubus call anyflowqos.dpi status '{"full":true}' >"$work/status" || fail "Recognition check failed."
    [ "$(jsonfilter -i "$work/status" -e '@.ok')" = true ] || fail "Recognition unavailable."
    [ "$(cat /usr/share/anyflowqos/version)" = "$target" ] || fail "Version check failed."
    trap - EXIT HUP INT TERM
    rm -rf "$work"
    echo "AnyFlowQoS updated from $old to $target. Traffic control remains Off."
}
case "$#:${1-}" in
    0:) ;;
    1:--update) update_core; exit 0 ;;
    *) fail "Usage: sh install.sh [--update]" ;;
esac

[ ! -f "$manifest" ] || fail "Already installed. Back up and remove the previous build first."
[ ! -f /etc/config/anyflowqos ] || [ "$(uci -q get anyflowqos.global.mode)" = off ] || fail "Retained settings must be Off before reinstall."
work=$(mktemp -d /tmp/afq-install.XXXXXX)
trap 'rm -rf "$work"' EXIT
awk '$2 ~ /^root\// {print substr($2,5)}' SHA256SUMS > "$work/files"
[ -s "$work/files" ] || fail "Empty package"
while IFS= read -r f; do
    [ "$f" = /etc/config/anyflowqos ] && continue
    if [ -e "$f" ] || [ -L "$f" ]; then fail "Existing file $f. Check the previous installation."; fi
done < "$work/files"
space=$(df -k /usr | awk 'END{print $4}')
[ "$space" -gt "$(($(du -sk root | awk '{print $1}') + 8192))" ] || fail "Insufficient storage."
set -- tc-full ip-full curl kmod-ifb kmod-sched-core kmod-sched-cake kmod-sched-ctinfo kmod-dummy \
       kmod-nft-dup-inet kmod-nfnetlink-log kmod-nf-conntrack-netlink libpcap1 tcpdump-mini bash fping flock
if [ -n "${AFQ_OFFLINE_REPOS:-}" ]; then
    apk --no-network --repositories-file "$AFQ_OFFLINE_REPOS" --no-progress add "$@"
else
    # Retry only transport failures. Never bypass APK signature verification.
    attempt=1
    while :; do
        echo "Installing OpenWrt dependencies (attempt $attempt of 3)…"
        if apk --no-cache --no-progress add "$@" >"$work/apk.log" 2>&1; then
            cat "$work/apk.log"
            break
        fi
        cat "$work/apk.log" >&2
        if [ "$attempt" -ge 3 ] || ! grep -Eq 'Connection (aborted|reset|timed out)|wget: exited with error 4|temporary error' "$work/apk.log"; then
            fail "OpenWrt could not install the dependencies. Check the signed feeds and free space."
        fi
        sleep "$((attempt * 3))"
        # APK can record an interrupted extraction as installed. Only repair
        # the specific requested package whose transfer was interrupted.
        for pkg in "$@"; do
            if grep -F "ERROR: $pkg-" "$work/apk.log" | grep -Eq 'Connection (aborted|reset|timed out)' &&
               apk --no-network info -e "$pkg" >/dev/null 2>&1; then
                apk --no-cache --no-progress fix "$pkg" || fail "Could not repair interrupted package $pkg."
            fi
        done
        attempt=$((attempt+1))
    done
fi
for tool in ucode nft tc ip tcpdump flock curl bash fping; do command -v "$tool" >/dev/null || fail "$tool missing"; done
[ "$(cat /proc/sys/net/netfilter/nf_conntrack_acct 2>/dev/null)" = 1 ] || fail "Enable connection tracking accounting before installation."
mkdir -p /etc/anyflowqos /usr/share/anyflowqos
chmod 700 /etc/anyflowqos
: > "$work/copied"
rollback() {
    /etc/init.d/anyflowqos disable 2>/dev/null || :
    /etc/init.d/anyflowqos-steering disable 2>/dev/null || :
    while IFS= read -r f; do rm -f "$f"; done < "$work/copied"
    rm -f "$manifest"
    rm -rf "$work"
}
trap rollback EXIT
while IFS= read -r f; do
    [ "$f" = /etc/config/anyflowqos ] && [ -f "$f" ] && continue
    mkdir -p "$(dirname "$f")"
    echo "$f" >> "$work/copied"
    cp -p "root$f" "$f"
done < "$work/files"
grep -vx '/etc/config/anyflowqos' "$work/files" > "$manifest"
for module in /usr/share/rpcd/ucode/anyflow*.uc; do ucode "$module" || fail "Incompatible module $module"; done
/etc/init.d/anyflowqos enable
/etc/init.d/anyflowqos-steering enable
trap 'rm -rf "$work"' EXIT
/etc/init.d/rpcd restart
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache
/etc/init.d/anyflowqos start
/etc/init.d/anyflowqos-steering start
for service in anyflowqos anyflowqos.cpu anyflowqos.dpi; do
    n=0
    while ! ubus list | grep -Fxq "$service"; do
        n=$((n+1))
        [ "$n" -lt 10 ] || fail "$service did not register. Inspect logread and remove with anyflowqos-uninstall."
        sleep 1
    done
done
echo "AnyFlowQoS installed. Open LuCI > Network > AnyFlowQoS. Traffic control starts Off."

