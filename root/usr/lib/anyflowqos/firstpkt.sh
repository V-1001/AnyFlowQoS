#!/bin/sh
# First-packet inspection plumbing (optional, global.firstpkt = 1): a dummy interface that only receives copies of the
# first 8 packets each way of new LAN <-> WAN UDP connections (IPv4), made by one nft rule per direction.
# 0.9.64.96: also the start of new TCP connections (first 16 packets each way, so 8 with data fit between the bare
# handshake and ACK packets the reader skips), except web, mail, DNS, SSH and push-service ports.
#   firstpkt.sh up <lan_if[,lan_if...]> <wan_if> | down | available
DEV=afqfp0
TABLE=anyflowqos_fp
# TCP server ports never copied: web, DNS over TCP/TLS, SSH, FTP, mail, Apple/Google push, common web alternates.
TCP_SKIP="21, 22, 25, 53, 80, 110, 143, 443, 465, 587, 853, 993, 995, 5223, 5228, 8080, 8443"

stop_capture() {
	local raw=/tmp/anyflowqos-firstpkt.raw pid
	[ -r "$raw.pid" ] || return 0
	IFS= read -r pid < "$raw.pid" || return 0
	case "$pid" in ''|*[!0-9]*) return 0 ;; esac
	[ "$pid" -gt 1 ] && [ "$(cat "/proc/$pid/comm" 2>/dev/null)" = tcpdump ] &&
	    [ "$(readlink "/proc/$pid/fd/1")" = "$raw" ] || return 0
	kill "$pid" 2>/dev/null || :
}
case "$1" in
stop-capture) stop_capture ;;
available)
	command -v tcpdump >/dev/null || { echo "tcpdump-mini is not installed"; exit 1; }
	modprobe dummy 2>/dev/null; modprobe nft_dup_ipv4 2>/dev/null
	[ -d /sys/module/dummy ] || { echo "kmod-dummy is not installed"; exit 1; }
	[ -d /sys/module/nft_dup_ipv4 ] || { echo "kmod-nft-dup-inet is not installed"; exit 1; }
	echo ok
	;;
up)
	lan=${2:-br-lan}; wan=${3:-eth0}
	case "$lan" in *,*) lan="{ \"$(echo "$lan" | sed 's/,/", "/g')\" }" ;; *) lan="\"$lan\"" ;; esac
	"$0" available >/dev/null || exit 1
	ip link show "$DEV" >/dev/null 2>&1 || ip link add "$DEV" type dummy || exit 1
	ip link set "$DEV" up
	# One transaction (create if missing, flush, refill): a reload never leaves a gap without capture.
	nft -f - <<EOF || exit 1
table ip $TABLE {
	chain joins {
		type filter hook forward priority 10; policy accept;
	}
}
flush chain ip $TABLE joins
table ip $TABLE {
	chain joins {
		iifname $lan oifname "$wan" meta l4proto udp ct original packets < 9 ct original proto-dst != { 53, 123, 443, 853 } dup to 169.254.0.1 device "$DEV"
		iifname "$wan" oifname $lan meta l4proto udp ct reply packets < 9 ct original proto-dst != { 53, 123, 443, 853 } dup to 169.254.0.1 device "$DEV"
		iifname $lan oifname "$wan" meta l4proto tcp ct original packets < 17 ct original proto-dst != { $TCP_SKIP } dup to 169.254.0.1 device "$DEV"
		iifname "$wan" oifname $lan meta l4proto tcp ct reply packets < 17 ct original proto-dst != { $TCP_SKIP } dup to 169.254.0.1 device "$DEV"
	}
}
EOF
	;;
down)
	stop_capture
	nft delete table ip $TABLE 2>/dev/null
	ip link del "$DEV" 2>/dev/null
	rm -f /tmp/anyflowqos-firstpkt.json /tmp/anyflowqos-firstpkt.json.tmp /tmp/anyflowqos-firstpkt.raw /tmp/anyflowqos-firstpkt.raw.pid
	;;
*) echo "usage: $0 up <lan_if> <wan_if> | down | available" >&2; exit 2 ;;
esac
exit 0
