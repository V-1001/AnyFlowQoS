// SPDX-License-Identifier: GPL-3.0-or-later
// Local policy prototype. One instance per engine per connection lifetime.
#pragma once
#include <stdint.h>
enum afq_signal { AFQ_NONE, AFQ_PARTIAL, AFQ_STRONG, AFQ_CONFLICT, AFQ_CONFIRMED };
struct afq_window {
    uint64_t start;
    unsigned used, normal, ms, max, closed;
};
static inline unsigned afq_take(struct afq_window *w,uint64_t now,enum afq_signal evidence){
    if(w->closed)return 0;
    if(now<w->start)return 0;
    unsigned cap=w->normal;
    if(evidence==AFQ_PARTIAL)cap=18;
    if(evidence==AFQ_STRONG)cap=32;
    if(evidence==AFQ_CONFLICT)cap=64;
    if(cap>w->max)cap=w->max;
    unsigned time_limit=evidence==AFQ_NONE?w->ms:5000;
    if(evidence==AFQ_CONFIRMED || now-w->start>=5000 || now-w->start>=time_limit || w->used>=cap){
        w->closed=1;return 0;
    }
    w->used++;return 1;
}
