#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Cache files only. APK verifies signed repositories and contents before installation.
set -eu
url() { curl -qfsSL --proto-redir =https --proto =https --limit-rate 512K --connect-timeout 15 --max-time 180 --retry 3 --retry-all-errors "$@"; }
. /etc/openwrt_release
test "$DISTRIB_ARCH" = x86_64
case "$DISTRIB_RELEASE" in 25.12.[0-9]*) ;; *) exit 1;; esac
mkdir feeds
cd feeds
root=https://downloads.openwrt.org/releases/$DISTRIB_RELEASE/packages/x86_64
repo() {
    if [ "$1" = target ]; then echo "https://downloads.openwrt.org/releases/$DISTRIB_RELEASE/targets/x86/64/packages"; else echo "$root/$1"; fi
}
for feed in base packages target; do
    mkdir "$feed"
    url --max-filesize 8000000 -o "$feed/packages.adb" "$(repo "$feed")/packages.adb"
    echo "$PWD/$feed/packages.adb" >>repos
done
local_apk() { apk --no-network --no-progress --repositories-file "$PWD/repos" "$@"; }
local_apk add --simulate gcc unzip
local_apk fetch --url --recursive --simulate gcc unzip >paths
cat paths
grep -q '/gcc-' paths
download() {
    remote=$1
    file=$2
    url -I "$remote" >head
    size=$(awk 'tolower($1)=="content-length:"{print int($2)}' head | tail -1)
    [ "$size" -gt 0 ] && [ "$size" -lt 84000000 ] || return 1
    if [ "$size" -le 1048576 ]; then
        url --max-filesize 1048576 -o "$file" "$remote"
    else
        # Only one transfer at a time. Retrying a range never appends a partial response.
        start=0
        : >"$file"
        while [ "$start" -lt "$size" ]; do
            end=$((start+1048575))
            if [ "$end" -ge "$size" ]; then end=$((size-1)); fi
            url --range "$start-$end" --max-filesize 1048576 -o part "$remote"
            test "$(wc -c <part)" -eq $((end-start+1))
            cat part >>"$file"
            start=$((end+1))
        done
        rm -f part
    fi
    test "$(wc -c <"$file")" -eq "$size"
}
while read -r path;do
    case "$path" in "$PWD/base/"*.apk|"$PWD/target/"*.apk|"$PWD/packages/"*.apk) ;; *) exit 1;; esac
    name=$(basename "$path")
    case "$name" in *[!a-zA-Z0-9._+~-]*) exit 1;; esac
    feed=$(basename "$(dirname "$path")")
    case "$name" in libc-*|libgcc1-*|zlib-*) continue;; esac
    echo "Fetching $name"
    download "$(repo "$feed")/$name" "$feed/$name" </dev/null
done <paths
local_apk add --virtual .afq-ndpi-tools gcc unzip
