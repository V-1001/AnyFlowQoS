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
# Each target release explicitly lists tested predecessors and allowed file changes.
update_from='0.9.65-rc4 0.9.65-rc5 0.9.65-rc6 0.9.65-rc7'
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
    mode=$(uci -q get anyflowqos.global.mode)
    case "$mode" in active|monitor|off) ;; *) fail "Unknown traffic control mode.";; esac
    [ -z "$(uci changes anyflowqos)" ] || fail "Finish saving changes first."
    mkdir -p /var/run/afq-ndpi
    exec 8>/var/run/afq-ndpi/lock
    flock -n 8 || fail "Wait for the current installation or update."
    [ "$(cat /usr/share/anyflowqos/version)" = "$old" ] || fail "Version changed. Retry."
    work=$(mktemp -d /tmp/afq-update.XXXXXX)
    trap 'rm -rf "$work"' EXIT
    awk '$2 ~ /^root\// && $2 != "root/etc/config/anyflowqos" {print substr($2,5)}' SHA256SUMS > "$work/files"
    # RC4 lacks just the two updater files. No other additions or removals.
    cp "$work/files" "$work/expected"
    if [ "$old" = 0.9.65-rc4 ]; then
        grep -vxF -e /usr/lib/anyflowqos/core-update.sh -e /www/luci-static/resources/anyflowqos/core-update.js "$work/files" > "$work/expected"
    fi
    [ -s "$work/expected" ] && cmp -s "$work/expected" "$manifest" || fail "Installed file list differs. Update cancelled."
    while IFS= read -r f; do
        if ! grep -Fxq "$f" "$manifest"; then
            [ ! -e "$f" ] && [ ! -L "$f" ] && [ ! -e "$f.afq-new" ] && [ ! -L "$f.afq-new" ] || fail "Unexpected file at $f."
            continue
        fi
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
    done < "$manifest"
    # Stop runtime services only. Never commit a temporary mode or change the
    # user's DPI resume preference, including if power fails during the swap.
    dpi=/var/run/anyflow-dpi
    guard=/tmp/afq-observation-files.lock
    mkdir "$guard" || fail "Another observation update is in progress."
    trap 'rmdir "$guard"; rm -rf "$work"' EXIT
    for busy in "$dpi/discovery/running" "$dpi/change" /tmp/anyflowqos-owners-update.lock; do
        [ ! -e "$busy" ] || fail "Another job is still running. Retry when it finishes."
    done
    [ "$(uci -q get anyflowqos.global.mode)" = "$mode" ] && [ -z "$(uci changes anyflowqos)" ] || fail "Settings changed. Retry."
    follow=no
    if [ -d "$dpi/running" ]; then
        [ "$(jsonfilter -i "$dpi/plan" -e @.continuous)" = true ] && [ ! -e "$dpi/stop" ] || fail "A timed session is still running. Retry when it finishes."
        follow=yes
    fi
    restarted=no
    resume_runtime() {
        rmdir "$guard" || return 1
        restarted=yes
        AFQ_CORE_RESTART=1 /etc/init.d/anyflowqos start 8>&- || return 1
        [ "$(uci -q get anyflowqos.global.mode)" = "$mode" ] || return 1
        if [ "$mode" != off ]; then
            n=0
            until ubus call service list '{"name":"anyflowqos"}' | jsonfilter -e '@.anyflowqos.instances.recognize.running' | grep -qx true; do
                n=$((n+1)); [ "$n" -lt 12 ] || return 1
                sleep 1
            done
        fi
        [ "$follow" = yes ] || return 0
        n=0
        while [ "$n" -lt 30 ]; do
            sleep 1
            n=$((n+1))
            ubus call anyflowqos.dpi status '{"full":true}' > "$work/now" || continue
            if [ "$(jsonfilter -i "$work/now" -e @.running)" = true ]; then
                if [ "$(jsonfilter -i "$work/now" -e @.stage)" = Observing ] &&
                   [ "$(jsonfilter -i "$work/now" -e @.plan.continuous)" = true ]; then return 0; fi
                continue
            fi
            rev=$(jsonfilter -i "$work/now" -e @.revision) || continue
            case "$rev" in ''|*[!0-9]*) continue;; esac
            ubus call anyflowqos.dpi control "$(printf '{"action":"follow","revision":%s}' "$rev")" > "$work/follow" || :
        done
        return 1
    }
    pause_runtime() {
        /etc/init.d/anyflowqos stop 8>&- || return 1
        n=0
        while [ -d "$dpi/running" ]; do
            n=$((n+1)); [ "$n" -lt 20 ] || return 1
            sleep 1
        done
    }
    restore() {
        trap - EXIT
        trap '' HUP INT TERM
        broken=0
        if [ "$restarted" = yes ]; then
            mkdir "$guard" || broken=1
            pause_runtime || broken=1
        fi
        rm -f "$manifest.afq-new" || broken=1
        cp "$work/expected" "$manifest" || broken=1
        while IFS= read -r f; do
            rm -f "$f.afq-new" || broken=1
            if [ ! -f "$work/old$f" ]; then
                rm -f "$f" || broken=1
            elif ! cmp -s "$work/old$f" "$f"; then
                cp -p "$work/old$f" "$f.afq-new" && mv -f "$f.afq-new" "$f" || broken=1
            fi
        done < "$work/files"
        /etc/init.d/rpcd restart 8>&- || broken=1
        # Registration is asynchronous. Do not report recovery before LuCI can reconnect.
        n=0
        until ubus call anyflowqos get_config >/dev/null 2>&1 &&
              ubus list | grep -Fxq anyflowqos.dpi && ubus list | grep -Fxq anyflowqos.cpu; do
            n=$((n+1))
            if [ "$n" -ge 15 ]; then broken=1; break; fi
            sleep 1
        done
        rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache
        resume_runtime || broken=1
        if [ "$broken" = 0 ]; then
            echo "Previous core restored. Prior mode and recognition resumed." >&2
            rm -rf "$work"
        else
            echo "Recovery incomplete. Preserve $work/old before reboot and restore your backup." >&2
        fi
        exit 1
    }
    trap restore EXIT
    trap 'exit 1' HUP INT TERM
    pause_runtime || fail "Could not pause AnyFlowQoS safely."
    while IFS= read -r f; do
        if [ ! -f "$f" ] || ! cmp -s "root$f" "$f"; then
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
    resume_runtime || fail "Could not restore previous runtime."
    cp "$work/files" "$manifest.afq-new"
    mv -f "$manifest.afq-new" "$manifest"
    trap - EXIT HUP INT TERM
    rm -rf "$work"
    echo "AnyFlowQoS updated from $old to $target. Restored mode: $mode."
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

