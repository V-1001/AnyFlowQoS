#!/bin/sh
# Prints one line per other QoS found on this router that would fight AnyFlowQoS over the WAN, nothing if none.
# Usage: conflict.sh <wan> <our ifb>. Read-only: it only looks.
WAN=${1:-eth0}; OURS=${2:-ifb-afq}
shaped() { tc qdisc show dev "$1" root 2>/dev/null | awk '$4=="root" && $2 ~ /^(cake|cake_mq|htb|hfsc|tbf|drr)$/ {print $2; exit}'; }
# SQM: an enabled queue in /etc/config/sqm with its scripts installed.
if [ -x /etc/init.d/sqm ] && uci -q show sqm 2>/dev/null | grep -q "\.enabled='1'"; then
	/etc/init.d/sqm enabled 2>/dev/null && echo "SQM (sqm-scripts) is enabled"
fi
# qosify: its service object or its nft table.
if ubus list qosify >/dev/null 2>&1 || nft list table inet qosify >/dev/null 2>&1; then echo "qosify is running"; fi
# QoSmate: enabled service or its nft table.
if { [ -x /etc/init.d/qosmate ] && /etc/init.d/qosmate enabled 2>/dev/null; } || nft list tables 2>/dev/null | grep -qi qosmate; then
	echo "QoSmate is enabled"
fi
# Any other IFB that is shaped (another download shaper).
for d in /sys/class/net/ifb*; do
	[ -e "$d" ] || continue
	n=${d##*/}; [ "$n" = "$OURS" ] && continue
	k=$(shaped "$n"); [ -n "$k" ] && echo "$n has a $k shaper (another QoS)"
done
# A shaper on the WAN that is not ours (ours always comes with $OURS).
k=$(shaped "$WAN")
if [ -n "$k" ] && ! DEV="$WAN" IFB="$OURS" sh /usr/lib/anyflowqos/shape.sh owns-up; then
	echo "$WAN already has a $k shaper that AnyFlowQoS did not create"
fi
if [ -e "/sys/class/net/$OURS" ] && ! DEV="$WAN" IFB="$OURS" sh /usr/lib/anyflowqos/shape.sh owns-ifb; then
	echo "$OURS exists and belongs to another service"
fi
exit 0
