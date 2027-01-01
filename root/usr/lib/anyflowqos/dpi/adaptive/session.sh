#!/bin/sh
# Session only. Managed separately from the stock service and WAN qdiscs.
set -eu
umask 077
ulimit -c 0
bin=/usr/lib/anyflowqos/dpi
cd /var/run/anyflow-dpi
if [ "${AFQ_DISCOVERY:-}" = 1 ]; then
    cd discovery
    # The child supervisor inherits this same isolated working directory.
    if [ "$1" != --watch ] && [ "$1" != --recover ]; then
        case "$2" in buffered|immediate) ;; *) exit 2;; esac
        test "$8" = timed
    fi
fi
test -d running
nf_owned=0
nf_guard=''
nf_set="clients_$$"
nf_table=afq_dpi_nf
export AFQ_NF_OWNER=$$
worker=''
preview=''
result='Observation failed'
stage() { printf '%s' "$1" >stage.tmp && mv stage.tmp stage; }
nf_remove(){
    # Never touch a pre-existing table. The per-session set is our ownership check.
    if nft list set ip "$nf_table" "$nf_set" >/dev/null 2>&1; then
        nft delete table ip "$nf_table"
    else
        ! nft list table ip "$nf_table" >/dev/null 2>&1
    fi
}
nf_web_rules(){
    # Optional app badges only. No extra copies with the AnyFlow Brain alone.
    case "$brain" in ndpi|both) ;; *) return 0;; esac
    # Conntrack counts TCP control packets too. Keep the web budget separate
    # from the existing join rules (which exclude both forms of port 443).
    cat <<EOF
  iifname "$AFQ_LAN" oifname "$AFQ_WAN" ip saddr @$nf_set meta l4proto tcp ct direction original ct original packets 1 ct original proto-dst 443 counter log prefix "F" group 751 snaplen $nf_web queue-threshold 4
  iifname "$AFQ_LAN" oifname "$AFQ_WAN" ip saddr @$nf_set meta l4proto tcp ct direction original ct original packets 2-4 ct original proto-dst 443 counter log group 751 snaplen $nf_web queue-threshold 4
  iifname "$AFQ_LAN" oifname "$AFQ_WAN" ip saddr @$nf_set meta l4proto tcp ct direction original ct original packets 5-$web_tcp ct original proto-dst 443 counter log group 751 snaplen $nf_base queue-threshold 4
  iifname "$AFQ_WAN" oifname "$AFQ_LAN" ip daddr @$nf_set meta l4proto tcp ct direction reply ct reply packets 1-4 ct original proto-dst 443 counter log group 751 snaplen $nf_web queue-threshold 4
  iifname "$AFQ_WAN" oifname "$AFQ_LAN" ip daddr @$nf_set meta l4proto tcp ct direction reply ct reply packets 5-$web_tcp ct original proto-dst 443 counter log group 751 snaplen $nf_base queue-threshold 4
  iifname "$AFQ_LAN" oifname "$AFQ_WAN" ip saddr @$nf_set meta l4proto udp ct direction original ct original packets 1 ct original proto-dst 443 counter log prefix "F" group 751 snaplen $nf_web queue-threshold 4
  iifname "$AFQ_LAN" oifname "$AFQ_WAN" ip saddr @$nf_set meta l4proto udp ct direction original ct original packets 2-4 ct original proto-dst 443 counter log group 751 snaplen $nf_web queue-threshold 4
  iifname "$AFQ_LAN" oifname "$AFQ_WAN" ip saddr @$nf_set meta l4proto udp ct direction original ct original packets 5-$web_udp ct original proto-dst 443 counter log group 751 snaplen $nf_base queue-threshold 4
  iifname "$AFQ_WAN" oifname "$AFQ_LAN" ip daddr @$nf_set meta l4proto udp ct direction reply ct reply packets 1-4 ct original proto-dst 443 counter log group 751 snaplen $nf_web queue-threshold 4
  iifname "$AFQ_WAN" oifname "$AFQ_LAN" ip daddr @$nf_set meta l4proto udp ct direction reply ct reply packets 5-$web_udp ct original proto-dst 443 counter log group 751 snaplen $nf_base queue-threshold 4
EOF
}
nf_scope(){
    nf_flags=interval,timeout
    nf_ips=$(ucode "$bin/scope.uc" ranges "$client" "$((duration+2))" "$scope_info") || return 1
    [ -n "$nf_ips" ]
}
nf_start(){
    # Wait for the private Netlink listener before atomically enabling copies.
    # Preserve the stock .154 join rules and add optional web sampling atomically.
    # The timed address expires in the kernel even if all session processes die.
    nft -f - <<EOF || return 1
create table ip $nf_table
table ip $nf_table {
 set $nf_set { type ipv4_addr; flags $nf_flags; elements = { $nf_ips } }
 set q6_$AFQ_NF_OWNER { typeof ct id . ip saddr . ip daddr . tcp sport . tcp dport; flags dynamic,timeout; timeout 30s; size 2048; }
 set q17_$AFQ_NF_OWNER { typeof ct id . ip saddr . ip daddr . udp sport . udp dport; flags dynamic,timeout; timeout 30s; size 2048; }
 chain copies {
  type filter hook forward priority 11; policy accept;
  # Exclude only exact empty IPv4 ACKs after the opening, never SYN/FIN/RST.
  meta l4proto tcp ct packets 2-64 tcp flags == ack tcp doff 5 ip length 40 return
  meta l4proto tcp ct packets 2-64 tcp flags == ack tcp doff 8 ip length 52 return
  meta l4proto tcp ct direction original ct original packets 1 delete @q6_$AFQ_NF_OWNER { ct id . ip saddr . ip daddr . tcp sport . tcp dport }
  meta l4proto tcp ct direction original ct original packets 2-32 tcp flags & (syn | fin | rst) == 0 ct id . ip saddr . ip daddr . tcp sport . tcp dport @q6_$AFQ_NF_OWNER counter return
  meta l4proto tcp ct direction reply ct reply packets 1-32 tcp flags & (syn | fin | rst) == 0 ct id . ip daddr . ip saddr . tcp dport . tcp sport @q6_$AFQ_NF_OWNER counter return
  meta l4proto udp ct direction original ct original packets 1 delete @q17_$AFQ_NF_OWNER { ct id . ip saddr . ip daddr . udp sport . udp dport }
  meta l4proto udp ct direction original ct original packets 2-32 ct id . ip saddr . ip daddr . udp sport . udp dport @q17_$AFQ_NF_OWNER counter return
  meta l4proto udp ct direction reply ct reply packets 1-32 ct id . ip daddr . ip saddr . udp dport . udp sport @q17_$AFQ_NF_OWNER counter return
$(nf_web_rules)
  iifname "$AFQ_LAN" oifname "$AFQ_WAN" ip saddr @$nf_set meta l4proto udp ct direction original ct original packets 1 ct original proto-dst != { 53, 123, 443, 853 } counter log prefix "F" group 751 snaplen $nf_base queue-threshold 4
  iifname "$AFQ_LAN" oifname "$AFQ_WAN" ip saddr @$nf_set meta l4proto udp ct direction original ct original packets 2-$nf_udp_limit ct original proto-dst != { 53, 123, 443, 853 } counter log group 751 snaplen $nf_base queue-threshold 4
  iifname "$AFQ_WAN" oifname "$AFQ_LAN" ip daddr @$nf_set meta l4proto udp ct direction reply ct reply packets 1-$nf_udp_limit ct original proto-dst != { 53, 123, 443, 853 } counter log group 751 snaplen $nf_base queue-threshold 4
  iifname "$AFQ_LAN" oifname "$AFQ_WAN" ip saddr @$nf_set meta l4proto tcp ct direction original ct original packets 1 ct original proto-dst != { 21, 22, 25, 53, 80, 110, 143, 443, 465, 587, 853, 993, 995, 5223, 5228, 8080, 8443 } counter log prefix "F" group 751 snaplen $nf_base queue-threshold 4
  iifname "$AFQ_LAN" oifname "$AFQ_WAN" ip saddr @$nf_set meta l4proto tcp ct direction original ct original packets 2-$other_tcp ct original proto-dst != { 21, 22, 25, 53, 80, 110, 143, 443, 465, 587, 853, 993, 995, 5223, 5228, 8080, 8443 } counter log group 751 snaplen $nf_base queue-threshold 4
  iifname "$AFQ_WAN" oifname "$AFQ_LAN" ip daddr @$nf_set meta l4proto tcp ct direction reply ct reply packets 1-$other_tcp ct original proto-dst != { 21, 22, 25, 53, 80, 110, 143, 443, 465, 587, 853, 993, 995, 5223, 5228, 8080, 8443 } counter log group 751 snaplen $nf_base queue-threshold 4
 }
}
EOF
    nf_owned=1
    (
        k=0
        while kill -0 "$owner" 2>/dev/null && [ "$k" -lt $((duration+5)) ]; do
            [ ! -e done ] || exit 0
            if [ "$follow" = 1 ] && [ "$k" -gt 0 ] && [ $((k%10)) = 0 ] &&
               ! nft list chain ip "$nf_table" copies 2>/dev/null | grep -q "@$nf_set "; then
                [ ! -e done ] || exit 0
                touch nf_lost done
                exit 0
            fi
            sleep 1
            k=$((k+1))
        done
        nf_remove
    ) &
    nf_guard=$!
}
nf_finish(){
    if [ "$nf_owned" = 1 ]; then
        nf_remove || return 1
        nf_owned=0
        if [ -n "$nf_guard" ]; then wait "$nf_guard" || return 1; fi
    fi
}
stamp(){
    # All recorded processes are our fixed-name scripts and Workers.
    awk '$3!="Z" {print $1,$22}' "/proc/$1/stat" 2>/dev/null
}
alive(){
    [ -s "$1" ] || return 1
    read -r target birth <"$1" || return 1
    [ -n "$birth" ] && [ "$(stamp "$target")" = "$target $birth" ]
}
# The inode is the generation of the RPC's atomic mkdir. Never clean up a
# newer launch, a file swap or another session's NFLOG set.
same_run(){
    [ -d running ] && [ ! -e running/file-swap ] &&
        [ "$(ls -id running | awk '{print $1}')" = "$1" ]
}
release_session(){
    rm -f confirmed confirmed.new adaptive-active fields.new fields.json trial done stop nf_lost prefix.json labels labels.new preview.new activity activity.new
    stage "$result"
    # An old interrupted recovery may have left R3's empty mkdir lock.
    if [ -d running/recovering ]; then rmdir running/recovering || return 1; fi
    rm -f running/worker running/preview running/owner
    rmdir running
}
recover(){
    # Serialize with another Stop, startup registration and file recovery.
    # The kernel releases the lock even if the recovery itself is killed.
    exec 8<.
    flock 8 || return 1
    same_run "$1" || return 0
    if alive running/owner; then return 0; fi
    owner=''
    if [ -s running/owner ]; then read -r owner born <running/owner || owner=''; fi
    stage 'Recovering observation'
    touch done stop
    # All Workers inherit descriptor 9 from the supervisor before spawning.
    # Even a child that died before writing its PID cannot release this lock
    # while a surviving Worker can still write the previous session's files.
    exec 9<running
    for t in 1 2 3 4 5 6 7 8; do
        if flock -n 9 && ! alive running/worker && ! alive running/preview; then break; fi
        sleep 1
    done
    if ! flock -n 9 || alive running/worker || alive running/preview; then
        stage 'Waiting for previous Worker'; return 1
    fi
    same_run "$1" || return 0
    if [ "$2" = nf ] && [ ! -e fallback ]; then
        case "$owner" in ''|*[!0-9]*) owner=unknown;; esac
        nf_set="clients_$owner"
        nf_remove || { stage 'Check NFLOG test cleanup'; return 1; }
    fi
    result='Observation interrupted'
    rm -f review review.new preview
    release_session
}
if [ "$1" = --watch ]; then
    shift
    sh "$0" "$@" &
    child=$!
    wait "$child" || :
    # A clean exit removed this inode. An early crash may have no PID yet.
    if same_run "${10}"; then recover "${10}" "$2"; fi
    exit 0
fi
if [ "$1" = --recover ]; then
    recover "$3" "$2"
    exit 0
fi
exec 8<.
flock 8
same_run "${10}" || exit 1
exec 9<running
flock -n 9 || exit 1
cleanup(){
    trap - EXIT HUP INT TERM
    set +e
    touch done
    nf_finish || result='Check NFLOG test cleanup'
    if [ -n "$worker" ]; then wait "$worker"; fi
    if [ -n "$preview" ]; then wait "$preview"; fi
    release_session
}
trap cleanup EXIT
trap 'exit 2' HUP INT TERM
stamp "$$" > running/owner
exec 8<&-
duration=$1
eye=$2
brain=$3
unset AFQ_NDPI_RULES
if [ "$brain" = both ] && [ -s /etc/anyflowqos/ndpi-list-6.json ]; then
    AFQ_RENDER_NDPI=1 ucode /usr/share/rpcd/ucode/anyflowdpi.uc > ndpi-hosts.new || exit 2
    mv ndpi-hosts.new ndpi-hosts || exit 2
    if [ -s ndpi-hosts ]; then export AFQ_NDPI_RULES="$PWD/ndpi-hosts"; fi
fi
client=$7
scope_info=$(ucode "$bin/scope.uc" check "$client") || exit 2
read -r AFQ_LAN AFQ_WAN AFQ_ROUTER AFQ_BITS <<EOF
$scope_info
EOF
export AFQ_LAN AFQ_WAN AFQ_ROUTER AFQ_BITS
unset AFQ_SCOPE_MACS
if [ -n "${9:-}" ]; then export AFQ_SCOPE_MACS="$9"; fi
reader_bin="$bin/v6"
if [ "${AFQ_ENGINE6:-0}" = 1 ] && [ "$brain" != anyflow ]; then
    reader_bin="$bin/v6"
fi
follow=0
if [ "${8:-}" = follow ]; then
    case "$eye" in copy|nf) ;; *) exit 2;; esac
    test "$duration" = 480 || exit 2
    follow=1
fi
set -- "$1" "$2" "$3" "$4" "$5" "$6" "$7"
block=0
rm -f fallback
# NFLOG only. Discovery and the independent stock tap keep their own limits.
nf_base=2048
nf_web=2048
case "${AFQ_NF_CAPTURE:-0}" in
    0|2048|4096) ;;
    *) exit 2 ;;
esac
case "$brain" in
    ndpi|both)
        case "${AFQ_NF_CAPTURE:-0}" in
            0) nf_web=4096 ;;
            4096) nf_base=4096; nf_web=4096 ;;
        esac ;;
esac
export AFQ_NF_MAX="$nf_web"
unset AFQ_SELECTIVE
nf_udp_limit=8
case "$follow:$eye:$brain:$4:$5:$6:$AFQ_NF_MAX" in
    1:nf:both:8:2000:64:4096|1:nf:ndpi:8:2000:64:4096)
        if [ "${AFQ_ENGINE6:-0}" = 1 ] && [ "${AFQ_NF_CAPTURE:-0}" = 0 ]; then
            export AFQ_SELECTIVE=1
            nf_udp_limit=10
        fi ;;
esac
case "$4:$5" in
    32:5000) nf_udp_limit=16; web_udp=14; web_tcp=24; other_tcp=16 ;;
    64:5000) nf_udp_limit=32; web_udp=32; web_tcp=32; other_tcp=32 ;;
    *) exit 2 ;;
esac
reader_bin="$bin/adaptive"
nf_available(){
    [ -x "$bin/v6/nflog" ] && [ -e "/sys/class/net/$AFQ_WAN" ] || return 1
    rules=$(nft list ruleset) || return 1
    if printf '%s\n' "$rules" | grep -Eq 'group 751([^0-9]|$)|table ip afq_dpi_nf '; then
        unset rules
        result='NFLOG test group or table busy'
        return 1
    fi
    unset rules
}
use_copy(){
    # Only a continuous session can change Eyes. Never
    # widen the device list or turn a timed comparison into a different test.
    [ "$follow" = 1 ] && [ "$eye" = nf ] && [ ! -e stop ] || return 1
    if [ ! -x "$bin/adaptive/extra" ] || [ ! -e /sys/class/net/afqfp0 ] ||
       [ "$(cat /proc/sys/net/netfilter/nf_conntrack_acct)" != 1 ] ||
       ! nft list chain ip anyflowqos_fp joins 2>/dev/null | grep -q 'dup to .*afqfp0'; then
        result='NFLOG and bounded fallback unavailable'
        return 1
    fi
    eye=copy
    printf '%s' "$1" >fallback || return 1
    logger -t anyflowqos "NFLOG $1. Trying bounded libpcap for new eligible openings." || :
}
nf_failed(){
    stage 'Switching Eye'
    touch done
    if [ -n "$worker" ]; then wait "$worker" || :; worker=''; fi
    nf_finish || { result='Check NFLOG test cleanup'; exit 1; }
    if [ -e stop ]; then result=Stopped; exit 0; fi
    if grep -q '^SCOPE_CHANGED' events; then result='Device address changed. Refresh and restart.'; exit 1; fi
    use_copy "$1" || exit 1
    result=Complete
}
run_window(){
rm -f confirmed confirmed.new adaptive-active fields.new fields.json done trial nf_lost prefix.json labels activity activity.new
: >events
stage Starting
block=$((block+1))
printf '%s' "$block" >block
if [ "$eye" = tc ]; then
    exit 2
else
    case "$eye" in
      buffered|immediate) exe=worker;;
      bpf|copy) exe=extra;;
      nf)
        case "$duration" in 30|120|180|300|480) ;; *) exit 2;; esac
        nf_scope || exit 2
        test "$(cat /proc/sys/net/netfilter/nf_conntrack_acct)" = 1
        if ! nf_available; then
            use_copy unavailable || exit 2
            exe=extra
        else
            exe=nflog
        fi
        ;;
      *) exit 2;;
    esac
    : >labels
    # The first-packet tap belongs to stock. This reader never creates it.
    owner=$$
    (
        t=0
        while [ ! -e stop ] && [ ! -e done ] && [ "$t" -lt $((duration+5)) ] && kill -0 "$owner" 2>/dev/null; do
            if [ "$follow" = 1 ] && [ "$eye" = copy ] && [ ! -e /sys/class/net/afqfp0 ]; then break; fi
            echo t || break
            sleep 1
            t=$((t+1))
        done
        echo '!'
    ) | LD_LIBRARY_PATH="$reader_bin:$bin/v6" nice -n 12 "$reader_bin/$exe" "$1" "$eye" "$3" "$4" "$5" "$6" "$7" >events &
    worker=$!
fi
stamp "$worker" >running/worker || :
i=0
while ! grep -q '^READY' events; do
    if ! kill -0 "$worker" 2>/dev/null || [ "$i" -ge 5 ]; then
        if [ "$eye" = nf ] && [ "$follow" = 1 ]; then nf_failed unavailable; return; fi
        exit 3
    fi
    sleep 1
    i=$((i+1))
done
if [ "$eye" = nf ]; then
    if ! nf_start || ! kill -0 "$worker" 2>/dev/null; then
        if [ "$follow" = 1 ]; then nf_failed unavailable; return; fi
        exit 3
    fi
fi
if [ "$brain" != ndpi ]; then touch adaptive-active; fi
stage Observing
if [ "$follow" = 1 ] || [ "$client" = lan ] || [ "$client" != "${client%%,*}" ]; then
    # Share the existing stock view. Avoid a conntrack scan per selected device.
    :
elif [ "$eye" != tc ]; then
    nice -n 15 ucode "$bin/preview.uc" "$client" "$brain" "$duration" &
    preview=$!
    stamp "$preview" >running/preview || :
else
    while [ "$i" -lt "$duration" ] && [ ! -e stop ] && kill -0 "$worker" 2>/dev/null; do
        sleep 1
        i=$((i+1))
    done
    touch done
fi
rc=0
wait "$worker" || rc=$?
worker=''
if [ "$eye" = nf ] && [ "$follow" = 1 ] && { [ "$rc" != 0 ] || [ -e nf_lost ]; }; then
    nf_failed interrupted
    return
fi
[ "$rc" = 0 ] || exit 3
touch done
nf_finish
stage Matching
if [ "${AFQ_DISCOVERY:-}" = 1 ] && [ -n "$preview" ]; then
    # A missing summary must not prevent review of the captured openings.
    wait "$preview" || logger -t anyflowqos 'Discovery activity unavailable'
    preview=''
fi
if [ "$brain" != ndpi ]; then ucode "$bin/match.uc" >>events; fi
if grep -q '^SCOPE_CHANGED' events; then result='Device address changed. Refresh and restart.'
elif [ -e stop ]; then result=Stopped
elif grep -q '^END limit' events; then result='Packet limit reached'
elif [ "$eye" != tc ] && ! grep -q '^END duration' events; then result='Worker ended early'
else result=Complete; fi
if [ "$eye" = copy ] && [ "$result" = Complete ]; then retry_nf "$@"; fi
}
# Only retry after a completed copy window, never in the failed NFLOG
# window. Even repeated startup failures must spend a block on the tap.
retry_nf(){
    [ "$2" = nf ] && [ "$follow" = 1 ] && [ "$eye" = copy ] &&
        [ "$result" = Complete ] && [ ! -e stop ] && [ -e fallback ] || return 0
    if [ -r /proc/net/netfilter/nfnetlink_log ] &&
        grep -Eq '^[[:space:]]*751[[:space:]]' /proc/net/netfilter/nfnetlink_log; then return 0; fi
    if ! nf_available; then result=Complete; return 0; fi
    [ ! -e stop ] || return 0
    stage 'Switching Eye'
    rm -f fallback
    eye=nf
}
# Keep one block in RAM.
while :; do
    result='Observation failed'
    run_window "$@"
    if [ "$follow" != 1 ] || [ "$result" != Complete ] || [ -e stop ]; then break; fi
    if [ "$eye" = copy ] && [ ! -e /sys/class/net/afqfp0 ]; then result='Stock Eye unavailable'; break; fi
done
