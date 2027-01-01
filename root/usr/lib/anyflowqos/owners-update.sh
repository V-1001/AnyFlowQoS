#!/bin/sh
# Only a manual update can download the database. Verify the complete database beside
# the destination before replacing it. Until the GitHub copy is published, the button says so and changes nothing.
# Source order is the UCI owners_repo setting, the seed repository file and the release repository.
set -eu
export LC_ALL=C
check=/tmp/anyflowqos-owners-check.json
stamp=/tmp/anyflowqos-owners-check.at
if [ "${1:-}" = --watch ]; then
    # RAM only. Reloading the settings cannot cause another request within a day.
    sleep 30
    while [ "$(uci -q get anyflowqos.global.owners_auto)" = 1 ]; do
        now=$(cut -d. -f1 /proc/uptime)
        last=$(cat "$stamp" 2>/dev/null || echo 0)
        if [ "$last" -eq 0 ] || [ "$((now-last))" -ge 86400 ]; then
            if [ ! -d /tmp/anyflowqos-owners-update.lock ]; then
                echo "$now" > "$stamp"
                sh "$0" --check || :
            fi
        fi
        sleep 300
    done
    exit 0
fi
seed=/usr/share/anyflowqos/worldwide
dir=${AFQ_OWNERS_DIR:-/etc/anyflowqos}
lock=${AFQ_OWNERS_LOCK:-/tmp/anyflowqos-owners-update.lock}     # the AFQ_OWNERS_* overrides are for tests only
state=${AFQ_OWNERS_STATE:-/tmp/anyflowqos-owners-update.json}
check_only=0
if [ "${1:-}" = --check ]; then
    check_only=1
    state=$check
    lock=$(mktemp -d /tmp/afq-owner-meta.XXXXXX)
else
    mkdir "$lock" || exit 1
fi
report() {
    printf '{"state":"%s","time":%s,"message":"%s"}\n' "$1" "$(date +%s)" "$2" > "$lock/status"
    if [ "$check_only" = 1 ] && [ -d /tmp/anyflowqos-owners-update.lock ]; then return 0; fi
    mv "$lock/status" "$state"
    if [ "$check_only" = 0 ] && [ "$1" = done ]; then
        printf '{"state":"current","time":%s}\n' "$(date +%s)" > "$lock/status"
        mv "$lock/status" "$check"
    fi
}
fail() { report error "$1"; exit 1; }
trap 'if [ "$check_only" = 0 ]; then rm -f "$dir/world.db.new"; fi; rm -f "$lock/start" "$lock/manifest" "$lock/status"; rmdir "$lock"' EXIT
trap 'exit 1' HUP INT TERM
date +%s > "$lock/start"
repo=$(uci -q get anyflowqos.global.owners_repo 2>/dev/null || true)
[ -n "$repo" ] || repo=$(cat "$seed/repository" 2>/dev/null || true)
[ -n "$repo" ] || repo='V-1001/AnyFlowQoS'
[ "$check_only" = 1 ] || report running "Checking GitHub for updated network owners…"
KEPT="Your current list is kept."
printf '%s\n' "$repo" | grep -Eq '^[A-Za-z0-9_-]+/[A-Za-z0-9._-]+$' || fail "The update source setting is not valid. $KEPT"
url=${AFQ_OWNERS_BASE:-"https://raw.githubusercontent.com/$repo/HEAD/root/usr/share/anyflowqos/worldwide"}
set -- --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --limit-rate 512K --max-time 300 --connect-timeout 20 --speed-limit 1 --speed-time 60
if [ "$(uci -q get anyflowqos.global.mode)" = active ]; then set -- "$@" --ip-tos CS1; fi
# Not published yet (GitHub answers 404 for a missing or private file): a plain notice, not an error.
code=$(curl -q "$@" --write-out '%{http_code}' --max-filesize 8192 -o "$lock/manifest" "$url/manifest.json" 2>/dev/null) || {
    case "$code" in
        404|403|410) report unavailable "No update source yet: the online list isn't published. $KEPT"; exit 0 ;;
        000|'') fail "Could not reach GitHub. Check the internet connection and try again later. $KEPT" ;;
        *) fail "GitHub answered $code. Try again later. $KEPT" ;;
    esac
}
field() { jsonfilter -i "$lock/manifest" -e "@.$1"; }
hash=$(field sha256) || fail "Invalid database manifest."
size=$(field size) || fail "Missing database size."
printf '%s\n' "$hash" | grep -Eq '^[0-9a-f]{64}$' || fail "Invalid database checksum."
printf '%s\n' "$size" | grep -Eq '^[1-9][0-9]{0,8}$' || fail "Invalid database size."
[ "$(field format)" = AFQ4-1 ] || fail "This database needs a newer AnyFlowQoS version."
current="$dir/world.db"
[ -f "$current" ] || current="$seed/world.db"
if [ -f "$current" ] && [ "$(sha256sum "$current" | cut -d' ' -f1)" = "$hash" ]; then
    if [ "$check_only" = 1 ]; then report current "Already up to date."
    else report done "Already up to date."; fi
    exit 0
fi
if [ "$check_only" = 1 ]; then
    report available "Network owner update available."
    exit 0
fi
mkdir -p "$dir" || fail "Could not open database storage."
report running "Downloading the worldwide IPv4 database…"
curl -q "$@" --max-filesize "$size" -o "$dir/world.db.new" "$url/world.db" || fail "Download failed. $KEPT"
[ "$(wc -c < "$dir/world.db.new")" -eq "$size" ] && [ "$(sha256sum "$dir/world.db.new" | cut -d' ' -f1)" = "$hash" ] || fail "The download did not match its checksum. $KEPT"
mv "$dir/world.db.new" "$dir/world.db" || fail "Could not save the verified database."
report done "Worldwide IPv4 database updated."
