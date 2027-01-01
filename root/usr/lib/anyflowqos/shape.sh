#!/bin/sh
# AnyFlowQoS shaping helper for OpenWrt. Runtime ownership records in /tmp expire on reboot.
#
#   sh anyflowqos-shape.sh start-up RATE     upload CAKE diffserv4 on $DEV (e.g. RATE=50mbit)
#   sh anyflowqos-shape.sh start-down RATE   download CAKE diffserv4 on IFB $IFB, DSCP restored from conntrack
#   sh anyflowqos-shape.sh flow-rate UP DOWN change bandwidth only on the running roots
#   sh anyflowqos-shape.sh stop-down         remove the download path (redirect first, then IFB, then the nft table,
#                                            which also removes the router-side marking from the page)
#   sh anyflowqos-shape.sh stop              remove everything (download path, then upload root)
#   sh anyflowqos-shape.sh status            qdiscs, per-tin counters, filter and nft counters
#
#
# Written for AnyFlowQoS from the documented tc-cake / tc-ctinfo / nftables interfaces. Ideas credited (no code copied):
#   sqm-scripts (layer_cake.qos: root CAKE on the WAN device, IFB for download, stop = delete root),
#   QoSmate and Segalmen/openwrt-custom (DSCP stored in the conntrack mark with valid bit 0x80, restored on WAN ingress
#   by `ctinfo dscp 63 128`, store only on packets leaving the WAN), qosify (IFB per WAN device).
# See docs/reference-review.md, sections 2.2-2.7.
#
# Options and why:
#   diffserv4      four tins: Bulk (CS1/LE), Best Effort, Video (AF4x, CS2/CS3), Voice (EF, CS4, CS5)
#   dual-srchost / dual-dsthost   fairness per LAN device first, then per flow (upload / download)
#   nat            look up the LAN host behind the router's own NAT (works behind the ISP router too)
#   wash (upload)  clear DSCP after classification, so the ISP never acts on our local marks
#   nowash (down)  keep the restored DSCP on packets to the LAN, so devices (and the PC collector) see it
#   ingress (down) CAKE counts dropped packets as received: right for shaping arrivals
#   ack-filter     optional on upload for asymmetric links
#   split-gso      CAKE's default, kept explicit: below ~1 Gbit splitting GSO super-packets keeps game packets
#                  from waiting behind 64 KB bursts (no-split-gso is meant for multi-gigabit rates)
#   overhead "${OVERHEAD:-44}" mpu "${MPU:-84}"  Ethernet + VLAN framing (common on fiber), slightly conservative
#
# Engines (ENGINE=cake | light | hybrid | custom, from anyflowqos.global.engine; default cake = everything above, unchanged):
#   light   HTB limits the rate (fq_codel can't), three classes with fq_codel inside: 1:10 Low latency, 1:20 Normal
#           (default), 1:30 Bulk. Lighter on the CPU than CAKE, for weaker routers.
#   hybrid  HFSC root: 1:11 Game lane and 1:12 Voice lane are real-time lanes (guaranteed, with unused link capacity shared,
#           fq_codel inside so several players share fairly), 1:13 Best effort and 1:14 Video through separate CAKE leaves (unlimited, HFSC
#           limits), 1:15 Bulk (fq_codel, small share, borrows when the link is quiet).
#   Both: link-layer compensation with a stab on the root; classes picked from DSCP (upload: nft sets the packet
#   priority in our postrouting chain, then washes the DSCP like CAKE's wash; download: u32 filters on the IFB read
#   the DSCP that ctinfo restored). Single-queue only (no cake_mq), no cake-autorate.
#   custom  CUSTOM_SCHED=hfsc|htb with optional Game, Voice, Video, Buffered and Bulk lanes.
#           Best effort is always present. Buffered (1:16) accepts AF31 when enabled. Each lane uses
#           fq_codel or CAKE; Game and Voice can also use FIFO. HTB serves Game and Voice first (prio 0)
#           capped at their sizes. Design: docs/custom-engine-design.md.
#   Ideas credited (no code copied): QoSmate's hybrid layout and SimpleHFSCgamerscript (real-time game class).
#   Design and numbers: docs/shaping-engines.md.
set -u
DEV="${DEV:-eth0}"
IFB="${IFB:-ifb-afq}"
TABLE="anyflowqos"
ENGINE="${ENGINE:-cake}"
case "$ENGINE" in cake|light|hybrid|custom) ;; *) echo "ERROR: unknown ENGINE $ENGINE" >&2; exit 1;; esac
# Custom engine: scheduler and per-lane queues, in lane order Game Voice Video Best-effort Bulk (Hybrid's mix by default).
CUSTOM_SCHED="${CUSTOM_SCHED:-hfsc}"
CQ="${CQ_GAME:-fq_codel}.${CQ_VOICE:-fq_codel}.${CQ_VIDEO:-cake}.${CQ_BE:-cake}.${CQ_BULK:-fq_codel}"
GAME=1 VOICE=1 VIDEO=1 BUFFER=0 BULK=1
if [ "$ENGINE" = custom ]; then
    GAME=${CUSTOM_ON_GAME:-1}; VOICE=${CUSTOM_ON_VOICE:-1}; VIDEO=${CUSTOM_ON_VIDEO:-1}
    BUFFER=${CUSTOM_ON_BUFFER:-0}; BULK=${CUSTOM_ON_BULK:-1}
    case "$GAME$VOICE$VIDEO$BUFFER$BULK" in [01][01][01][01][01]) ;; *) echo "ERROR: invalid Custom lane selection" >&2; exit 1;; esac
    [ "$BUFFER" = 0 ] || CQ="$CQ.${CQ_BUFFER:-fq_codel}"
    case "$CUSTOM_SCHED" in hfsc|htb) ;; *) echo "ERROR: CUSTOM_SCHED must be hfsc or htb" >&2; exit 1;; esac
    case "$CQ" in *[!a-z_.]*) echo "ERROR: bad custom queue list $CQ" >&2; exit 1;; esac
    for _q in $(echo "$CQ" | tr . ' '); do case "$_q" in fq_codel|cake|fifo) ;; *) echo "ERROR: unknown queue $_q" >&2; exit 1;; esac; done
    case "${CQ_VIDEO:-}${CQ_BE:-}${CQ_BULK:-}${CQ_BUFFER:-}" in *fifo*) echo "ERROR: FIFO is only for the Game and Voice lanes" >&2; exit 1;; esac
fi
[ "$ENGINE" = hybrid ] && { CUSTOM_SCHED=hfsc; CQ="fq_codel.fq_codel.cake.cake.fq_codel"; }
# The tree's engine tag: Hybrid keeps "hybrid" (unchanged records), Custom names its scheduler and queues.
LAYOUT="$GAME$VOICE$VIDEO$BUFFER$BULK"
engine_tag() {
    if [ "$ENGINE" != custom ]; then echo "$ENGINE"
    elif [ "$LAYOUT" = 11101 ]; then echo "custom-$CUSTOM_SCHED-$CQ"
    else echo "custom-$CUSTOM_SCHED-$CQ@$LAYOUT"; fi
}
tag_layout() { case "$1" in *@*) echo "${1##*@}";; *) echo 11101;; esac; }
UNLIMITED_KBIT=10000000   # HTB and HFSC have no "unlimited": 10 Gbit/s stands in for it

die() { echo "ERROR: $*" >&2; exit 1; }
root_info() { tc qdisc show dev "${1:-$DEV}" root 2>/dev/null | awk '$4 == "root" {print $2, $3; exit}'; }
root_kind() { root_info "${1:-$DEV}" | cut -d' ' -f1; }
queue_count() { set -- "/sys/class/net/$1/queues/$2-"*; [ -d "$1" ] && echo "$#" || echo 0; }
tx_target() {
    local n=1
    [ "${MULTI_QUEUE:-0}" = 1 ] && [ "$ENGINE" = cake ] && n=$(queue_count "$DEV" rx)
    [ "$n" -gt 0 ] && echo "$n" || echo 1
}
check_rate() { echo "$1" | grep -Eq '^[0-9]+(kbit|mbit)$' || die "RATE must look like 50mbit or 50000kbit"; }
has_ingress() { tc qdisc show dev "$DEV" ingress | grep -q ingress; }
has_ifb() { [ -d "/sys/class/net/$IFB" ]; }

UP_OWNER="/tmp/anyflowqos-root-$DEV"
IFB_OWNER="/tmp/anyflowqos-ifb-$IFB"
INGRESS_OWNER="/tmp/anyflowqos-ingress-$DEV"
pref_one() { tc filter show dev "$DEV" parent ffff: pref 1 2>/dev/null; }
our_redirect() { local f; f=$(pref_one); echo "$f" | grep -q ctinfo && echo "$f" | grep -Fqi "redirect to device $IFB)"; }
legacy_path() { has_ifb && our_redirect && nft list chain inet "$TABLE" postrouting >/dev/null 2>&1; }
our_tag() {
    local f
    nft list chain inet "$TABLE" postrouting >/dev/null 2>&1 || return 1
    f=$(pref_one)
    echo "$f" | grep -Eq 'ctinfo zone 0 (continue|continue pipe)' &&
        echo "$f" | grep -Eq 'dscp 0x0*3f 0x0*80'
}
ensure_ingress() {
    has_ingress && return 0
    tc qdisc add dev "$DEV" handle ffff: ingress || return 1
    cat "/sys/class/net/$DEV/ifindex" > "$INGRESS_OWNER"
}
remove_empty_ingress() {
    if [ -f "$INGRESS_OWNER" ] && [ "$(cat "$INGRESS_OWNER")" = "$(cat "/sys/class/net/$DEV/ifindex")" ] &&
        [ -z "$(tc filter show dev "$DEV" ingress)" ]; then
        has_ingress && tc qdisc del dev "$DEV" ingress
        rm -f "$INGRESS_OWNER"
    fi
}
owns_ifb() {
    has_ifb || return 1
    if [ -f "$IFB_OWNER" ]; then [ "$(cat "$IFB_OWNER")" = "$(cat "/sys/class/net/$IFB/ifindex")" ]
    else legacy_path; fi
}
up_signature() { echo "$(cat "/sys/class/net/$DEV/ifindex") $(root_info "$DEV")"; }
owns_up() {
    case "$(root_kind)" in cake|cake_mq|htb|hfsc) ;; *) return 1;; esac
    if [ -f "$UP_OWNER" ]; then [ "$(cat "$UP_OWNER")" = "$(up_signature)" ]
    else legacy_path; fi
}
remove_filter() {
    # Pre-ownership-record releases created the ingress qdisc for their download path.
    if [ ! -f "$IFB_OWNER" ] && legacy_path; then cat "/sys/class/net/$DEV/ifindex" > "$INGRESS_OWNER"; fi
    tc filter del dev "$DEV" parent ffff: protocol all pref 1 matchall || return 1
    remove_empty_ingress
}
remove_ifb() {
    owns_ifb || return 0
    if our_redirect; then remove_filter || die "could not detach the IFB redirect"; fi
    ip link del "$IFB" || die "could not delete $IFB"
    rm -f "$IFB_OWNER" "$IFB_OWNER.target" "/tmp/anyflowqos-tree-$IFB" "/tmp/anyflowqos-tree-$IFB.classes" "/tmp/anyflowqos-tree-$IFB.adaptive" "/tmp/anyflowqos-tree-$IFB.pending" "/tmp/anyflowqos-rate-$IFB"
}

cake() {
    local action="$1" direction="$2" rate="$3" kind="$4" dev ack
    if [ "$rate" = unlimited ]; then set -- unlimited
    else check_rate "$rate"; set -- bandwidth "$rate"; fi
    if [ "$direction" = up ]; then
        dev="$DEV"; ack=no-ack-filter
        [ "${ACK_FILTER:-0}" = 1 ] && ack=ack-filter
        set -- "$@" dual-srchost wash "$ack"
    else
        dev="$IFB"; set -- "$@" ingress dual-dsthost nowash no-ack-filter
    fi
    tc qdisc "$action" dev "$dev" root "$kind" "$@" diffserv4 nat split-gso \
        "${RTT:-internet}" "${FRAMING:-noatm}" overhead "${OVERHEAD:-44}" mpu "${MPU:-84}"
}

configure_cake() {
    local direction="$1" rate="$2" dev current action count actual
    if [ "$direction" = up ]; then dev="$DEV"; else dev="$IFB"; fi
    current=$(root_kind "$dev")
    count=$(queue_count "$dev" tx)
    if [ "${MULTI_QUEUE:-0}" = 1 ] && [ "$count" -gt 1 ]; then
        action=replace; [ "$current" = cake_mq ] && action=change
        mpu_reset "$dev" && action=replace
        if cake "$action" "$direction" "$rate" cake_mq && [ "$(root_kind "$dev")" = cake_mq ]; then
            actual=$(tc qdisc show dev "$dev" | awk '$2=="cake" && $4=="parent" {n++} END {print n+0}')
            [ "$actual" -eq "$count" ] && return 0
        fi
        logger -t anyflowqos "$dev: multi-queue CAKE unavailable; using single-queue CAKE"
    fi
    action=replace; [ "$(root_kind "$dev")" = cake ] && action=change
    mpu_reset "$dev" && action=replace
    cake "$action" "$direction" "$rate" cake && [ "$(root_kind "$dev")" = cake ]
}

# tc only sends "mpu" when it is above 0, so "tc qdisc change ... mpu 0" keeps the old MPU (e.g. 84 after switching
# from Ethernet to PPPoE). When MPU 0 is wanted and the running CAKE still has one, recreate the root once.
mpu_reset() {
    [ "${MPU:-84}" = 0 ] || return 1
    tc qdisc show dev "$1" root | grep -q ' mpu [1-9]' || return 1
    tc qdisc del dev "$1" root 2>/dev/null
    return 0
}

# ---------- Light and Hybrid engines ----------
kbit_of() { case "$1" in unlimited) echo "$UNLIMITED_KBIT";; *mbit) echo $(( ${1%mbit} * 1000 ));; *kbit) echo "${1%kbit}";; esac; }
# The configured rate for a direction (BASE_UP / BASE_DOWN in kbit/s from the service). FlowSense starts a direction
# "unlimited", but the classes inside are still sized from the configured rate.
base_of() { # direction rate
    local b; if [ "$1" = up ]; then b="${BASE_UP:-}"; else b="${BASE_DOWN:-}"; fi
    [ -n "$b" ] && echo "$b" && return
    b=$(kbit_of "$2"); [ "$b" -ge "$UNLIMITED_KBIT" ] && b=900000; echo "$b"
}
# Link-layer compensation for HTB/HFSC. PTM has no stab equivalent: Ethernet counting plus the overhead is close.
stab() {
    # The kernel already counts the 14-byte Ethernet header in skb->len on these devices, while CAKE strips it before
    # adding its overhead. Subtract it here so "overhead 44" means the same on every engine (tc-stab(8)).
    local ll=ethernet ov=$(( ${OVERHEAD:-44} - 14 )); [ "${FRAMING:-noatm}" = atm ] && ll=atm
    [ "$ov" -lt 0 ] && ov=0
    echo "stab overhead $ov mpu ${MPU:-84} linklayer $ll"
}
# DSCP -> class for each engine. Voice-class marks are the ones lib.uc already treats as Voice (32 40 44 46 48 56).
# Hybrid: flow groups set to Gaming are tagged VA (44) and get the Game lane; Voice groups are tagged EF (46) and share
# the Voice lane with other apps' own voice marks (32 40 48 56). Light keeps every voice-class mark in Low latency.
class_map() {
    case "$ENGINE" in
        light)  echo "46:1:10 44:1:10 40:1:10 32:1:10 48:1:10 56:1:10 8:1:30 1:1:30" ;;
        hybrid|custom)
            local v=13 g=13 a=13 b=13 stream
            [ "$VIDEO" = 0 ] || v=14
            stream=$v; [ "$BUFFER" = 0 ] || stream=16
            [ "$GAME" = 0 ] || g=11
            [ "$VOICE" = 0 ] || a=12
            [ "$BULK" = 0 ] || b=15
            echo "16:1:$v 18:1:$v 20:1:$v 22:1:$v 24:1:$v 26:1:$stream 28:1:$v 30:1:$v 34:1:$v 36:1:$v 38:1:$v 44:1:$g 46:1:$a 40:1:$a 32:1:$a 48:1:$a 56:1:$a 8:1:$b 1:1:$b" ;;
    esac
}
# Upload side: nft rules for our postrouting chain (after the DSCP store): packet priority = class, then wash.
nft_priority_rules() {
    [ "$ENGINE" = cake ] && return 0
    local pair dscp cls elems="" classes="" marks
    for pair in $(class_map); do
        dscp=${pair%%:*}; cls=${pair#*:}
        elems="$elems${elems:+, }$dscp : $cls"
        case " $classes " in *" $cls "*) ;; *) classes="$classes $cls";; esac
    done
    echo "        oifname \"$DEV\" meta nfproto ipv4 meta priority set ip dscp map { $elems } counter comment \"class v4\""
    # Match IPv6 marks by class. Some nft builds miscompile a DSCP-to-priority map for IPv6.
    for cls in $classes; do
        marks=""
        for pair in $(class_map); do
            [ "${pair#*:}" = "$cls" ] && marks="$marks${marks:+, }${pair%%:*}"
        done
        echo "        oifname \"$DEV\" ip6 dscp { $marks } meta priority set $cls counter comment \"class v6\""
    done
    echo "        oifname \"$DEV\" ip dscp != 0 ip dscp set 0 counter comment \"wash v4\""
    echo "        oifname \"$DEV\" ip6 dscp != 0 ip6 dscp set 0 counter comment \"wash v6\""
}
# Lane sizes in kbit/s (GAME_UP, GAME_DOWN, VOICE_UP, VOICE_DOWN from the service).
lane() { # game|voice up|down
    local v
    case "$1:$GAME:$VOICE" in game:0:*|voice:*:0) echo 0; return;; esac
    case "$1-$2" in
        game-up) v="${GAME_UP:-10000}";; game-down) v="${GAME_DOWN:-10000}";;
        voice-up) v="${VOICE_UP:-3000}";; voice-down) v="${VOICE_DOWN:-3000}";;
    esac
    echo "$v"
}
# Light and Hybrid trees are built in one `tc -batch` and then changed in place. A save with the same engine, link
# layer and RTT only runs `tc class change` (and nothing at all when the class sizes are the same), so queued packets,
# leaf queues, counters and filters stay. An engine or link-layer change rebuilds the tree in one batch: `replace` swaps
# the root atomically (or, between HTB 1: and HFSC 1:, which share a handle, delete + add in the same tc process).
# /tmp/anyflowqos-tree-<dev>: "<ifindex> <engine> <stab> <rtt>" of the tree we built; .classes: the class lines applied.
light_classes() { # dev direction rate op
    local dev="$1" top base q
    top=$(kbit_of "$3"); base=$(base_of "$2" "$3")
    q=3028; [ "$base" -lt 50000 ] && q=1514
    echo "class $4 dev $dev parent 1: classid 1:1 htb rate ${top}kbit ceil ${top}kbit quantum $q"
    echo "class $4 dev $dev parent 1:1 classid 1:10 htb rate $((base * 30 / 100))kbit ceil ${UNLIMITED_KBIT}kbit prio 0 quantum $q"
    echo "class $4 dev $dev parent 1:1 classid 1:20 htb rate $((base * 60 / 100))kbit ceil ${UNLIMITED_KBIT}kbit prio 1 quantum $q"
    echo "class $4 dev $dev parent 1:1 classid 1:30 htb rate $((base * 10 / 100))kbit ceil ${UNLIMITED_KBIT}kbit prio 2 quantum $q"
}
light_leaves() { # dev
    echo "qdisc add dev $1 parent 1:10 handle 10: fq_codel target 2ms interval 50ms quantum 300 limit 1000"
    echo "qdisc add dev $1 parent 1:20 handle 20: fq_codel"
    echo "qdisc add dev $1 parent 1:30 handle 30: fq_codel"
}
# Best effort absorbs disabled categories' shares. Live and buffered video
# share the existing 60% video allocation when both queues are present.
share_classes() { # dev op scheduler remainder quantum
    local be=30 video=0 buffer=0 bulk=0 minor weight priority rate
    case "$VIDEO$BUFFER" in
        11) video=40; buffer=20;; 10) video=60;; 01) buffer=60;; 00) be=90;;
    esac
    if [ "$BULK" = 1 ]; then bulk=10; else be=$((be + 10)); fi
    for minor in 13 14 15 16; do
        case "$minor" in
            13) weight=$be; priority=2;; 14) weight=$video; priority=1;;
            15) weight=$bulk; priority=3;; 16) weight=$buffer; priority=2;;
        esac
        [ "$weight" -gt 0 ] || continue
        rate=$(($4 * weight / 100))
        if [ "$3" = hfsc ]; then echo "class $2 dev $1 parent 1:1 classid 1:$minor hfsc ls m2 ${rate}kbit"
        else echo "class $2 dev $1 parent 1:1 classid 1:$minor htb rate ${rate}kbit ceil ${UNLIMITED_KBIT}kbit prio $priority quantum $5"; fi
    done
}
hybrid_classes() { # dev direction rate op
    local dev="$1" direction="$2" top base game voice rest d gm1 vm1
    top=$(kbit_of "$3"); base=$(base_of "$direction" "$3")
    game=$(lane game "$direction"); voice=$(lane voice "$direction")
    [ $((game + voice)) -le $((base / 2)) ] || { echo "ERROR: $direction Game + Voice lanes ($((game + voice)) kbit/s) are over half the rate ($base)" >&2; return 1; }
    rest=$((base - game - voice))
    # Burst window: about 5 full-size packets at this rate, never under 10 ms. Game may send at 4x its size for
    # the first d ms of a burst, Voice at 2x for 2d (slightly looser). Starting values, to tune with benchmarks.
    d=$((5 * 1500 * 8 / base)); [ "$d" -lt 10 ] && d=10
    gm1=$((game * 4)); [ "$gm1" -gt $((base / 2)) ] && gm1=$((base / 2))
    vm1=$((voice * 2)); [ "$vm1" -gt $((base / 4)) ] && vm1=$((base / 4))
    echo "class $4 dev $dev parent 1: classid 1:1 hfsc ls m2 ${top}kbit ul m2 ${top}kbit"
    [ "$GAME" = 0 ] || echo "class $4 dev $dev parent 1:1 classid 1:11 hfsc rt m1 ${gm1}kbit d ${d}ms m2 ${game}kbit ls m2 ${game}kbit"
    [ "$VOICE" = 0 ] || echo "class $4 dev $dev parent 1:1 classid 1:12 hfsc rt m1 ${vm1}kbit d $((d * 2))ms m2 ${voice}kbit ls m2 ${voice}kbit"
    share_classes "$dev" "$4" hfsc "$rest" 0
}
hybrid_cake_leaves() { # dev direction op
    local host=dual-srchost; [ "$2" = down ] && host="dual-dsthost ingress"
    echo "qdisc $3 dev $1 parent 1:13 handle 13: cake unlimited besteffort $host nat nowash split-gso ${RTT:-internet}"
    echo "qdisc $3 dev $1 parent 1:14 handle 14: cake unlimited besteffort $host nat nowash split-gso ${RTT:-internet}"
}
hybrid_leaves() { # dev direction
    echo "qdisc add dev $1 parent 1:11 handle 11: fq_codel target 1ms interval 20ms quantum 300 limit 300 flows 256"
    echo "qdisc add dev $1 parent 1:12 handle 12: fq_codel target 3ms interval 30ms quantum 300 limit 300 flows 128"
    hybrid_cake_leaves "$1" "$2" add
    echo "qdisc add dev $1 parent 1:15 handle 15: fq_codel"
}
# Custom HFSC uses Hybrid's classes. With HTB, Game and Voice have prio 0
# and a ceiling equal to their size. Other lanes share the rest 60/30/10.
custom_classes() { # dev direction rate op
    [ "$CUSTOM_SCHED" = hfsc ] && { hybrid_classes "$@"; return; }
    local dev="$1" direction="$2" top base game voice rest q
    top=$(kbit_of "$3"); base=$(base_of "$direction" "$3")
    game=$(lane game "$direction"); voice=$(lane voice "$direction")
    [ $((game + voice)) -le $((base / 2)) ] || { echo "ERROR: $direction Game + Voice lanes ($((game + voice)) kbit/s) are over half the rate ($base)" >&2; return 1; }
    rest=$((base - game - voice)); q=3028; [ "$base" -lt 50000 ] && q=1514
    echo "class $4 dev $dev parent 1: classid 1:1 htb rate ${top}kbit ceil ${top}kbit quantum $q"
    [ "$GAME" = 0 ] || echo "class $4 dev $dev parent 1:1 classid 1:11 htb rate ${game}kbit ceil ${game}kbit prio 0 quantum 1514"
    [ "$VOICE" = 0 ] || echo "class $4 dev $dev parent 1:1 classid 1:12 htb rate ${voice}kbit ceil ${voice}kbit prio 0 quantum 1514"
    share_classes "$dev" "$4" htb "$rest" "$q"
}
# One leaf queue: lane minor (11..15), queue kind, direction.
leaf_spec() {
    local host=dual-srchost; [ "$3" = down ] && host="dual-dsthost ingress"
    case "$2" in
        cake) echo "cake unlimited besteffort $host nat nowash split-gso ${RTT:-internet}" ;;
        fifo) echo "pfifo limit 100" ;;
        fq_codel) case "$1" in
            11) echo "fq_codel target 1ms interval 20ms quantum 300 limit 300 flows 256" ;;
            12) echo "fq_codel target 3ms interval 30ms quantum 300 limit 300 flows 128" ;;
            *) echo "fq_codel" ;; esac ;;
    esac
}
# Leaf lines for the enabled lanes. $3 = add, or "update <old queue list>": a lane whose queue kind is unchanged is
# changed in place (tc cannot change a qdisc's kind under the same handle), a changed one is deleted and added.
custom_leaves() { # dev direction add|update [old]
    local i=1 minor q old
    for minor in 11 12 14 13 15 16; do
        case "$minor:$LAYOUT" in 11:0????|12:?0???|14:??0??|15:????0|16:???0?) i=$((i+1)); continue;; esac
        q=$(echo "$CQ" | cut -d. -f$i); old=$(echo "${4:-}" | cut -d. -f$i); i=$((i + 1))
        if [ "$3" = add ]; then echo "qdisc add dev $1 parent 1:$minor handle $minor: $(leaf_spec $minor "$q" "$2")"
        elif [ "$q" = "$old" ]; then
            # pfifo keeps its settings; the others take theirs again (RTT may have changed). fq_codel cannot change its
            # flow count after creation, so that one setting is left out of a change.
            [ "$q" = fifo ] || echo "qdisc change dev $1 parent 1:$minor handle $minor: $(leaf_spec $minor "$q" "$2" | sed 's/ flows [0-9]*//')"
        else
            echo "qdisc del dev $1 parent 1:$minor handle $minor:"
            echo "qdisc add dev $1 parent 1:$minor handle $minor: $(leaf_spec $minor "$q" "$2")"
        fi
    done
}
# The queue list a recorded engine tag stands for (empty when it is not a five-lane tree).
tag_queues() { local tag="${1%@*}"; case "$tag" in hybrid) echo "fq_codel.fq_codel.cake.cake.fq_codel";; custom-*-*) echo "${tag#custom-*-}";; esac; }
# Download side: u32 filters on the IFB root read the DSCP that ctinfo restored (batch lines).
dscp_filters() {
    local dev="$1" pair dscp cls tos tc6
    for pair in $(class_map); do
        dscp=${pair%%:*}; cls=${pair#*:}
        tos=$(printf '0x%02x' $((dscp << 2))); tc6=$(printf '0x%04x' $((dscp << 6)))
        echo "filter add dev $dev parent 1: protocol ip prio 10 u32 match ip dsfield $tos 0xfc classid $cls"
        echo "filter add dev $dev parent 1: protocol ipv6 prio 11 u32 match u16 $tc6 0x0fc0 at 0 classid $cls"
    done
}
tree_root() { # dev direction rate
    local dev="$1" direction="$2" rate="$3" kind=hfsc file="/tmp/anyflowqos-tree-$1" want have cur classes root_op
    { [ "$ENGINE" = light ] || { [ "$ENGINE" = custom ] && [ "$CUSTOM_SCHED" = htb ]; }; } && kind=htb
    want="$(cat "/sys/class/net/$dev/ifindex") $(engine_tag) $(stab) ${RTT:-internet}"
    have=$(cat "$file" 2>/dev/null)
    cur=$(root_info "$dev")
    classes=$(${ENGINE}_classes "$dev" "$direction" "$rate" change) || return 1
    if [ "$cur" = "$kind 1:" ] && [ -n "$have" ]; then
        if [ "$have" = "$want" ]; then
            # Same tree: only the sizes may differ. Nothing to run when they are the same.
            [ "$classes" = "$(cat "$file.classes" 2>/dev/null)" ] && return 0
            echo "$classes" | tc -b - && { echo "$classes" > "$file.classes"; return 0; }
        elif [ "$ENGINE" = hybrid ] && [ "$kind" = hfsc ] && [ "${have%% *}" = "${want%% *}" ] && [ "$(echo "$have" | cut -d' ' -f2)" = hybrid ]; then
            # HFSC takes a new link layer (stab) and its CAKE leaves a new RTT in place. HTB cannot change its stab.
            { echo "qdisc change dev $dev root handle 1: $(stab) hfsc default 13"; echo "$classes"
              hybrid_cake_leaves "$dev" "$direction" change; } | tc -b - &&
                { echo "$want" > "$file"; echo "$classes" > "$file.classes"; return 0; }
        elif [ "$ENGINE" != light ] && [ "${have%% *}" = "${want%% *}" ] && [ -n "$(tag_queues "$(echo "$have" | cut -d' ' -f2)")" ] &&
             [ "$(tag_layout "$(echo "$have" | cut -d' ' -f2)")" = "$LAYOUT" ] &&
             { [ "$kind" = hfsc ] || [ "$(echo "$have" | cut -d' ' -f3- | sed 's/ [^ ]*$//')" = "$(stab)" ]; }; then
            # Matching enabled classes on the same root kind (Hybrid <-> Custom, or a Custom queue change):
            # same classids and filters, so change the classes and swap only the leaves that differ. HTB keeps its stab.
            { [ "$kind" = hfsc ] && echo "qdisc change dev $dev root handle 1: $(stab) hfsc default 13"; echo "$classes"
              custom_leaves "$dev" "$direction" update "$(tag_queues "$(echo "$have" | cut -d' ' -f2)")"; } | tc -b - &&
                { echo "$want" > "$file"; echo "$classes" > "$file.classes"; return 0; }
        fi
    fi
    # Build (or rebuild) the whole tree in one tc process.
    rm -f "$file" "$file.classes"
    {
        case "$cur" in
            "htb 1:"|"hfsc 1:") echo "qdisc del dev $dev root"; root_op=add ;;
            *) root_op=replace ;;
        esac
        if [ "$ENGINE" = light ]; then echo "qdisc $root_op dev $dev root handle 1: $(stab) htb default 20 r2q 1000"
        elif [ "$kind" = htb ]; then echo "qdisc $root_op dev $dev root handle 1: $(stab) htb default 13 r2q 1000"
        else echo "qdisc $root_op dev $dev root handle 1: $(stab) hfsc default 13"; fi
        ${ENGINE}_classes "$dev" "$direction" "$rate" add
        if [ "$ENGINE" = custom ]; then custom_leaves "$dev" "$direction" add; else ${ENGINE}_leaves "$dev" "$direction"; fi
        [ "$direction" = up ] || dscp_filters "$dev"
    } | tc -b - || return 1
    echo "$want" > "$file"; echo "$classes" > "$file.classes"
}
# Apply only RT changes. The .classes file always describes the saved baseline.
# Serialize with root changes. A pending marker makes a partially applied batch
# recoverable even when the controller or shaper is killed mid-update.
lane_rate() { # dev desired-game desired-voice [new parent rate]
    local dev="$1" tree="/tmp/anyflowqos-tree-$1" old_game old_voice plan actual batch
    [ "$(root_info "$dev")" = "hfsc 1:" ] || return 1
    case "$(cat "$tree" 2>/dev/null)" in
        "$(cat "/sys/class/net/$dev/ifindex") hybrid "*|"$(cat "/sys/class/net/$dev/ifindex") custom-hfsc-"*) ;;
        *) return 1 ;;
    esac
    old_game=0; old_voice=0
    if [ -e "$tree.pending" ]; then
        old_game=-1; old_voice=-1
    elif [ -f "$tree.adaptive" ]; then
        read -r old_game old_voice < "$tree.adaptive" || return 1
    fi
    plan=$(awk -v game="$2" -v voice="$3" -v limit="${4:-0}" -v old_game="$old_game" -v old_voice="$old_voice" \
        -f "${0%/*}/lane-curves.awk" "$tree.classes") || return 1
    actual=$(echo "$plan" | head -n 1)
    batch=$(echo "$plan" | sed '1d')
    if [ -n "$batch" ]; then
        : > "$tree.pending" || return 1
        echo "$batch" | tc -b - || return 1
    fi
    if [ "$2 $3" = "0 0" ]; then
        rm -f "$tree.adaptive"
    elif [ "$actual" != "$old_game $old_voice" ]; then
        echo "$actual" > "$tree.adaptive.new" && mv "$tree.adaptive.new" "$tree.adaptive" || return 1
    fi
    rm -f "$tree.pending"
    echo "$actual"
}

# Change only the total (FlowSense on/off, no queue rebuild): the 1:1 class carries the limit.
engine_rate() { # dev rate
    local kbit game voice; kbit=$(kbit_of "$2")
    if [ -f "/tmp/anyflowqos-tree-$1.pending" ]; then
        lane_rate "$1" 0 0 "$kbit" >/dev/null || return 1
    elif [ -f "/tmp/anyflowqos-tree-$1.adaptive" ]; then
        read -r game voice < "/tmp/anyflowqos-tree-$1.adaptive" || return 1
        lane_rate "$1" "$game" "$voice" "$kbit" >/dev/null || return 1
    fi
    case "$(root_kind "$1")" in
        htb)  tc class change dev "$1" parent 1: classid 1:1 htb rate "${kbit}kbit" ceil "${kbit}kbit" ;;
        hfsc) tc class change dev "$1" parent 1: classid 1:1 hfsc ls m2 "${kbit}kbit" ul m2 "${kbit}kbit" ;;
        *) return 1 ;;
    esac || return 1
    # Keep the recorded class lines in step, so the next save compares against what is running.
    if [ -f "/tmp/anyflowqos-tree-$1.classes" ]; then
        sed -i "/ classid 1:1 /s/\(rate\|ceil\|m2\) [0-9]*kbit/\1 ${kbit}kbit/g" "/tmp/anyflowqos-tree-$1.classes"
    fi
}
# The rate we last set per device ("900000kbit" or "unlimited"), so the watcher can check it without running tc.
note_rate() { printf '%s' "$2" > "/tmp/anyflowqos-rate-$1"; }
configure_root() { # direction rate
    local dev; if [ "$1" = up ]; then dev="$DEV"; else dev="$IFB"; fi
    [ "$2" = unlimited ] || check_rate "$2"
    if [ -f "/tmp/anyflowqos-tree-$dev.adaptive" ] || [ -f "/tmp/anyflowqos-tree-$dev.pending" ]; then
        if [ "$(root_kind "$dev")" = hfsc ]; then
            lane_rate "$dev" 0 0 >/dev/null || return 1
        else
            rm -f "/tmp/anyflowqos-tree-$dev.adaptive" "/tmp/anyflowqos-tree-$dev.pending"
        fi
    fi
    case "$ENGINE" in
        cake)   configure_cake "$1" "$2" && rm -f "/tmp/anyflowqos-tree-$dev" "/tmp/anyflowqos-tree-$dev.classes" ;;
        light)  tree_root "$dev" "$1" "$2" && [ "$(root_kind "$dev")" = htb ] ;;
        hybrid) tree_root "$dev" "$1" "$2" && [ "$(root_kind "$dev")" = hfsc ] ;;
        custom) tree_root "$dev" "$1" "$2" && [ "$(root_kind "$dev")" = "$CUSTOM_SCHED" ] ;;
    esac || { rm -f "/tmp/anyflowqos-rate-$dev"; return 1; }
    note_rate "$dev" "$2"
}

# Our postrouting chain: store each upload packet's DSCP in the conntrack mark (bits 0-5 = DSCP, 0x80 = valid), only
# when the upper 24 bits are 0 so marks owned by anything else are never overwritten. postrouting at mangle priority
# runs before the upload qdisc, so the DSCP is read before CAKE's wash clears it. Light and Hybrid add their class
# rules after the store (nft_priority_rules). Only this chain is replaced, so marking rules from the page survive.
store_chain() {
    local text; text="$DEV|$(nft_priority_rules)"
    [ "$text" = "$(cat /tmp/anyflowqos-store.nft 2>/dev/null)" ] &&
        nft list chain inet "$TABLE" postrouting 2>/dev/null | grep -q 'store DSCP v4' && return 0
    rm -f /tmp/anyflowqos-store.nft
    nft -f - <<EOF || return 1
table inet $TABLE {
    chain postrouting {
        type filter hook postrouting priority mangle; policy accept;
    }
}
flush chain inet $TABLE postrouting
table inet $TABLE {
    chain postrouting {
        oifname "$DEV" meta nfproto ipv4 ip protocol != icmp ct mark & 0xffffff00 == 0 ct mark set ip dscp or 0x80 counter comment "store DSCP v4"
        oifname "$DEV" meta nfproto ipv6 meta l4proto != ipv6-icmp ct mark & 0xffffff00 == 0 ct mark set ip6 dscp or 0x80 counter comment "store DSCP v6"
$(nft_priority_rules)
    }
}
EOF
    echo "$text" > /tmp/anyflowqos-store.nft
}

stop_down() {
    remove_ifb
    nft list table inet "$TABLE" >/dev/null 2>&1 && { nft delete table inet "$TABLE" || die "could not delete nft table"; }
    rm -f /tmp/anyflowqos-store.nft /tmp/anyflowqos-flows.applied
    echo "OK: download path removed ($DEV ingress, $IFB, inet $TABLE)"
}

hfsc_floor_ok() {
    awk -v ceiling="$1" '
        $8 == "1:13" && $9 == "hfsc" { best_effort=1 }
        $8 == "1:11" || $8 == "1:12" {
            if ($10 != "rt" || $15 != "m2" || $16 !~ /^[0-9]+kbit$/) invalid=1
            floor_sum += $16+0
        }
        END { exit !(best_effort && !invalid && floor_sum <= ceiling) }
    ' "$2"
}

# Kernel releases this lock even after a crash. Older systems without flock
# retain ordinary shaping; the optional adaptive command requires the lock.
case "${1:-}" in
    status|owns-up|owns-ifb) ;;
    *) if command -v flock >/dev/null; then
           exec 9>/tmp/anyflowqos-shape.lock
           flock -x 9 || die "cannot lock shaper"
       elif [ "${1:-}" = lane-rate ]; then die "adaptive HFSC requires flock"; fi ;;
esac
case "${1:-}" in
lane-rate)
    [ "$#" = 4 ] || die "lane-rate needs direction, game and voice kbit"
    case "$2" in up) dev="$DEV";; down) dev="$IFB";; *) die "bad direction";; esac
    for value in "$3" "$4"; do
        case "$value" in ""|*[!0-9]*) die "bad lane rate";; esac
        [ "$value" -le 10000000 ] || die "bad lane rate"
    done
    if [ "$3 $4" != "0 0" ] && [ -n "${GENERATION:-}" ]; then
        [ "$(cat "${AFQ_LANE_GENERATION_FILE:-/tmp/anyflowqos-lane-generation}" 2>/dev/null)" = "$GENERATION" ] ||
            die "lane settings changed"
    fi
    lane_rate "$dev" "$3" "$4" || die "could not update $2 HFSC guarantees"
    ;;
owns-up) owns_up ;;
owns-ifb) owns_ifb ;;
start-up)
    RATE="${2:-}"
    pgrep -x qosify >/dev/null 2>&1 && die "qosify is running; it owns the WAN qdiscs"
    [ -x /etc/init.d/sqm ] && /etc/init.d/sqm enabled 2>/dev/null && die "sqm-scripts is enabled"
    case "$(root_kind)" in
        mq|fq_codel|noqueue|pfifo_fast) ;;
        cake|cake_mq|htb|hfsc) owns_up || die "another shaper owns $DEV";;
        *) die "unexpected root qdisc on $DEV: $(root_kind); refusing to replace it" ;;
    esac
    configure_root up "$RATE" || die "tc refused the upload $ENGINE settings"
    up_signature > "$UP_OWNER"
    tc -s qdisc show dev "$DEV" root
    ;;
start-down)
    RATE="${2:-}"; [ "$RATE" = unlimited ] || check_rate "$RATE"
    pgrep -x qosify >/dev/null 2>&1 && die "qosify is running; it owns the WAN qdiscs"
    TARGET=$(tx_target)
    if has_ifb; then
        owns_ifb || die "$IFB belongs to another service"
        if [ ! -f "$IFB_OWNER" ]; then cat "/sys/class/net/$DEV/ifindex" > "$INGRESS_OWNER"; fi
        cat "/sys/class/net/$IFB/ifindex" > "$IFB_OWNER"
        if [ "$(queue_count "$IFB" tx)" -eq "$TARGET" ] || [ "$(cat "$IFB_OWNER.target" 2>/dev/null)" = "$(cat "$IFB_OWNER") $TARGET" ]; then
            if our_redirect; then
                configure_root down "$RATE" || die "download settings update failed"
                # The postrouting chain carries the engine's upload class rules: rebuild it for this engine.
                store_chain || die "nft refused the anyflowqos table"
                exit 0
            fi
        fi
        remove_ifb
    fi
    [ -z "$(pref_one)" ] || die "$DEV already has an ingress filter at preference 1"
    mods="sch_cake ifb act_ctinfo act_mirred cls_matchall"
    [ "$ENGINE" = light ] && mods="$mods sch_htb sch_fq_codel cls_u32"
    [ "$ENGINE" = hybrid ] && mods="$mods sch_hfsc sch_fq_codel cls_u32"
    [ "$ENGINE" = custom ] && mods="$mods sch_$CUSTOM_SCHED sch_fq_codel cls_u32"
    for m in $mods; do
        lsmod | grep -q "^$m " || modprobe "$m" 2>/dev/null || die "kernel module $m not available"
    done
    # Other users of the conntrack mark? Our store rule only writes when the upper 24 bits are 0, but say so.
    others=$(nft list ruleset 2>/dev/null | grep -v "table inet $TABLE" | grep -c "ct mark")
    [ "$others" -gt 0 ] && echo "NOTE: $others other ruleset line(s) use ct mark; their flows keep their marks"

    # 1. (Only our postrouting chain is replaced, so marking rules applied from the page survive a restart of this step.)
    #    Store each upload packet's DSCP in the conntrack mark: bits 0-5 = DSCP, 0x80 = valid.
    #    postrouting at mangle priority runs before the upload qdisc, so the DSCP is read before CAKE's wash clears it.
    #    Only when the upper 24 bits are 0, so marks owned by anything else are never overwritten.
    store_chain || die "nft refused the anyflowqos table"
    # 2. The IFB, up and shaped, before anything is redirected to it.
    if [ "$TARGET" -gt 1 ]; then
        ip link add name "$IFB" numtxqueues "$TARGET" numrxqueues "$TARGET" type ifb ||
            ip link add name "$IFB" type ifb || die "could not create $IFB"
    else ip link add name "$IFB" type ifb || die "could not create $IFB"; fi
    cat "/sys/class/net/$IFB/ifindex" > "$IFB_OWNER"
    echo "$(cat "$IFB_OWNER") $TARGET" > "$IFB_OWNER.target"
    ip link set "$IFB" up || { stop_down; die "could not bring $IFB up"; }
    configure_root down "$RATE" || { remove_ifb; die "tc refused the download $ENGINE qdisc"; }
    # 3. Only now: restore DSCP from conntrack on WAN arrival, then redirect to the IFB.
    ensure_ingress || { remove_ifb; die "could not add the ingress qdisc"; }
    tc filter add dev "$DEV" parent ffff: protocol all prio 1 matchall \
        action ctinfo dscp 0x3f 0x80 pipe \
        action mirred egress redirect dev "$IFB" || { remove_ifb; remove_empty_ingress; die "could not add the ctinfo/mirred filter"; }
    tc -s qdisc show dev "$IFB" root
    tc filter show dev "$DEV" ingress
    ;;
flow-rate|rate)
    # FlowSense updates bandwidth alone. Keep the actual root kind and its configured link parameters.
    UP="${2:-}"; DOWN="${3:-}"; [ "$UP" = unlimited ] || check_rate "$UP"; [ "$DOWN" = unlimited ] || check_rate "$DOWN"
    owns_up && owns_ifb && our_redirect || die "our shaping path is not active"
    # Check both directions before changing either parent. RT eligibility can
    # bypass the parent LS limiter, so a physically impossible floor must fail.
    for direction in up down; do
        if [ "$direction" = up ]; then dev="$DEV"; rate="$UP"; else dev="$IFB"; rate="$DOWN"; fi
        if [ "$(root_kind "$dev")" = hfsc ]; then
            hfsc_floor_ok "$(kbit_of "$rate")" "/tmp/anyflowqos-tree-$dev.classes" ||
                die "$direction HFSC baselines exceed the requested WAN rate"
        fi
    done
    for direction in up down; do
        if [ "$direction" = up ]; then dev="$DEV"; rate="$UP"; else dev="$IFB"; rate="$DOWN"; fi
        kind=$(root_kind "$dev")
        case "$kind" in
            cake|cake_mq)
                if [ "$rate" = unlimited ]; then set -- unlimited; else set -- bandwidth "$rate"; fi
                tc qdisc change dev "$dev" root "$kind" "$@" || die "could not change $direction bandwidth" ;;
            htb|hfsc) engine_rate "$dev" "$rate" || die "could not change $direction bandwidth" ;;
            *) die "unexpected root on $dev" ;;
        esac
        note_rate "$dev" "$rate"
    done
    ;;
start-tag)
    # Mark only: our tags without our shaping. Store each upload packet's DSCP in conntrack (as start-down does) and
    # restore it on WAN arrival with ctinfo, with no IFB and no redirect. "continue" lets another shaper's own ingress
    # filter (SQM's redirect to its IFB, prio 10+) still run after ours (prio 1).
    our_tag && exit 0
    [ -z "$(pref_one)" ] || die "another ingress filter uses preference 1 on $DEV"
    for m in act_ctinfo cls_matchall; do lsmod | grep -q "^$m " || modprobe "$m" 2>/dev/null || die "kernel module $m not available"; done
    rm -f /tmp/anyflowqos-store.nft
    nft -f - <<EOF || die "nft refused the anyflowqos table"
table inet $TABLE {
    chain postrouting {
        type filter hook postrouting priority mangle; policy accept;
    }
}
flush chain inet $TABLE postrouting
table inet $TABLE {
    chain postrouting {
        oifname "$DEV" meta nfproto ipv4 ip protocol != icmp ct mark & 0xffffff00 == 0 ct mark set ip dscp or 0x80 counter comment "store DSCP v4"
        oifname "$DEV" meta nfproto ipv6 meta l4proto != ipv6-icmp ct mark & 0xffffff00 == 0 ct mark set ip6 dscp or 0x80 counter comment "store DSCP v6"
    }
}
EOF
    ensure_ingress || die "could not add the ingress qdisc"
    tc filter add dev "$DEV" parent ffff: protocol all prio 1 matchall action ctinfo dscp 0x3f 0x80 continue \
        || die "could not add the ctinfo filter"
    tc filter show dev "$DEV" ingress
    ;;
stop-tag)
    # Remove only our ctinfo filter; the ingress qdisc goes too unless another tool still has filters on it.
    if our_tag; then remove_filter || die "could not remove tag filter"; fi
    echo "OK: tag-only ingress removed"
    ;;
stop-down)
    stop_down
    ;;
stop)
    ours=0; owns_up && ours=1
    if our_tag; then remove_filter || die "could not remove tag filter"; fi
    stop_down
    if [ "$ours" = 1 ]; then tc qdisc del dev "$DEV" root || die "could not delete root"; fi
    rm -f "$UP_OWNER" /tmp/anyflowqos-tree-* /tmp/anyflowqos-rate-* /tmp/anyflowqos-store.nft
    tc qdisc show dev "$DEV"
    [ "$(root_kind)" = mq ] && echo "OK: default mq + fq_codel restored on $DEV" || echo "NOTE: root is now $(root_kind)"
    ;;
status)
    tc -s qdisc show dev "$DEV"
    has_ifb && tc -s qdisc show dev "$IFB"
    has_ingress && tc -s filter show dev "$DEV" ingress
    nft list table inet "$TABLE" 2>/dev/null
    ;;
*)
    die "usage: $0 start-up RATE | start-down RATE | flow-rate UP DOWN | start-tag | stop-tag | stop-down | stop | status"
    ;;
esac
