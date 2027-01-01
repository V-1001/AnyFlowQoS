# Input is the shaper's saved baseline class batch. Emit the two effective
# guarantees, then any tc commands needed, with decreases first.
function kb(value) { return value ~ /^[0-9]+kbit$/ ? value + 0 : -1 }
function min(a,b) { return a < b ? a : b }
function max(a,b) { return a > b ? a : b }
$8 == "1:1"  { top = kb($12) }
$8 == "1:11" || $8 == "1:12" {
    i = ($8 == "1:11" ? 1 : 2)
    if ($9 != "hfsc" || $10 != "rt" || $11 != "m1" || $13 != "d" ||
        $15 != "m2" || $17 != "ls" || $18 != "m2" || kb($16) <= 0) { invalid=1; exit 2 }
    base[i] = kb($16)
    prefix[i] = $1 " " $2 " " $3 " " $4 " " $5 " " $6 " " $7 " " $8
    burst[i] = kb($12)
    duration[i] = $14
    weights[i] = kb($19)
}
$8 ~ /^1:1[3456]$/ {
    if ($9 != "hfsc" || $10 != "ls" || $11 != "m2" || kb($12) <= 0) { invalid=1; exit 2 }
    rest += kb($12)
    if ($8 == "1:13") best_effort=1
}
END {
    if (invalid || top <= 0 || !best_effort ||
        weights[1] != base[1] || weights[2] != base[2]) exit 2
    total = base[1] + base[2]
    # The three rounded LS shares represent the remaining configured WAN
    # capacity, including while FlowSense is at its unlimited sentinel.
    capacity = min(limit > 0 ? limit : top, total + rest)
    if (capacity < total) exit 2
    free_kbit = max(0, int(capacity / 2) - total)
    g = base[1] ? max(0, game - base[1]) : 0
    v = base[2] ? max(0, voice - base[2]) : 0
    if (g + v > free_kbit) {
        g = int(free_kbit * g / (g + v))
        v = free_kbit - g
    }
    target[1] = base[1] + g
    target[2] = base[2] + v
    old[1] = old_game == 0 ? base[1] : old_game
    old[2] = old_voice == 0 ? base[2] : old_voice
    print target[1], target[2]
    for (pass = 0; pass <= 1; pass++) {
        for (i = 1; i <= 2; i++) {
            if (!base[i] || target[i] == old[i] || (target[i] > old[i]) != pass) continue
            peak = target[i] == base[i] ? burst[i] : max(burst[i], target[i])
            print prefix[i], "hfsc rt m1", peak "kbit d", duration[i], "m2", target[i] "kbit ls m2", weights[i] "kbit"
        }
    }
}
