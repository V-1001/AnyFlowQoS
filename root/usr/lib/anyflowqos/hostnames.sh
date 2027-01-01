#!/bin/sh
# Private copy interface for DNS and connection openings. ct packet limits apply in kernel.
set -eu
umask 077
# The BusyBox ip applet cannot set the private interface alias. Prefer
# OpenWrt's installed ip-full here without changing the global ip symlink.
if [ -x /usr/libexec/ip-full ]; then
    ip() { /usr/libexec/ip-full "$@"; }
fi
if [ "${1:-}" = --check ]; then
    for tool in tcpdump nft ip ucode; do
        command -v "$tool" >/dev/null || { echo "$tool is missing"; exit 1; }
    done
    for module in dummy nft_dup_ipv4 nft_dup_ipv6; do
        [ -d "/sys/module/$module" ] || modprobe "$module" 2>/dev/null || {
            echo "$module is unavailable"; exit 1
        }
    done
    ucode -luloop -e 'exit(0)' >/dev/null 2>&1 || { echo "ucode-mod-uloop is unavailable"; exit 1; }
    [ -r /proc/net/nf_conntrack ] || { echo "conntrack table is unavailable"; exit 1; }
    [ "$(cat /proc/sys/net/netfilter/nf_conntrack_acct 2>/dev/null)" = 1 ] || {
        echo "conntrack packet accounting is disabled"; exit 1
    }
    echo ok
    exit 0
fi
lan=${1:?LAN interface required}
case "$lan" in *[!a-zA-Z0-9_.-]*|'') exit 2;; esac
out=${2:-/tmp/anyflowqos-hostnames.json}
case "$out" in /tmp/anyflowqos-hostnames.json|"/tmp/anyflowqos-hostnames-$lan.json") ;; *) exit 2;; esac
id=$(cat "/sys/class/net/$lan/ifindex")
tap=afqh$id
table=anyflowqos_h$id
run=''
label=anyflowqos-hostname-$lan
# A policy routing table selected ONLY for locally generated copies constrained to this interface.
route_table=$((100000 + id))
peer4=169.254.255.253
peer6=fe80::af01
capture=''
reader=''
cleanup() {
    trap - EXIT TERM INT
    nft delete table ip "$table" 2>/dev/null || :
    nft delete table ip6 "$table" 2>/dev/null || :
    [ -z "$capture" ] || kill "$capture" 2>/dev/null || :
    [ -z "$reader" ] || kill "$reader" 2>/dev/null || :
    [ -z "$capture" ] || wait "$capture" 2>/dev/null || :
    [ -z "$reader" ] || wait "$reader" 2>/dev/null || :
    ip rule del oif "$tap" lookup "$route_table" 2>/dev/null || :
    ip -6 rule del oif "$tap" lookup "$route_table" 2>/dev/null || :
    ip link del "$tap" 2>/dev/null || :
    rm -f "$out"
    if [ -n "$run" ]; then
        rm -f "$run/packets" "$run/status" "$run/snapshot"
        rmdir "$run" 2>/dev/null || :
    fi
}
if ip link show "$tap" >/dev/null 2>&1; then
    [ "$(cat "/sys/class/net/$tap/ifalias")" = "$label" ] || exit 1
    cleanup
fi
command -v tcpdump >/dev/null
# Packet counts must never select a whole transfer when conntrack accounting is unavailable.
[ "$(cat /proc/sys/net/netfilter/nf_conntrack_acct)" = 1 ] || {
    echo "hostname observation requires enabled conntrack accounting" >&2
    exit 1
}
ip link add "$tap" type dummy
trap cleanup EXIT
trap 'exit 0' TERM INT
ip link set dev "$tap" alias "$label"
ip link set "$tap" mtu 65535 up
ip route add "$peer4/32" dev "$tap" table "$route_table"
ip -6 route add "$peer6/128" dev "$tap" table "$route_table"
ip rule add oif "$tap" lookup "$route_table"
ip -6 rule add oif "$tap" lookup "$route_table"
ip neigh replace "$peer4" lladdr 02:00:00:00:00:01 nud permanent dev "$tap"
ip -6 neigh replace "$peer6" lladdr 02:00:00:00:00:01 nud permanent dev "$tap"
run=$(mktemp -d "/tmp/anyflowqos-hostname-$id.XXXXXX")
mkfifo "$run/packets"
LD_LIBRARY_PATH=/usr/lib/anyflowqos/dpi/v6 tcpdump -p -U -n -s 9216 -B 512 -i "$tap" -w - 'ip or ip6' >"$run/packets" 2>>"$run/status" &
capture=$!
ucode /usr/lib/anyflowqos/hostnames.uc "$lan" "$out" "$run" "$capture" &
reader=$!
for family in ip ip6; do
    peer="$peer4"
    [ "$family" = ip ] || peer="$peer6"
    nft -f - <<EOF
table $family $table {
    chain opening {
        type filter hook prerouting priority -145; policy accept;
        iifname "$lan" udp dport 53 dup to $peer device "$tap"
        iifname "$lan" tcp dport 53 dup to $peer device "$tap"
        iifname "$lan" ct direction original tcp dport != 53 ct original packets 1-16 dup to $peer device "$tap"
        iifname "$lan" ct direction original udp dport != 53 ct original packets 1 dup to $peer device "$tap"
        iifname "$lan" ct direction original udp dport 443 ct original packets 2-6 @th,64,8 & 0xf0 == 0xc0 @th,72,32 0x00000001 dup to $peer device "$tap"
        iifname "$lan" ct direction original udp dport 443 ct original packets 2-6 @th,64,8 & 0xf0 == 0xd0 @th,72,32 0x6b3343cf dup to $peer device "$tap"
    }
    chain answer {
        type filter hook postrouting priority 105; policy accept;
        oifname "$lan" udp sport 53 dup to $peer device "$tap"
        oifname "$lan" tcp sport 53 dup to $peer device "$tap"
        oifname "$lan" ct direction reply tcp sport 443 ct reply packets 1-8 dup to $peer device "$tap"
    }
}
EOF
done
wait "$reader"
