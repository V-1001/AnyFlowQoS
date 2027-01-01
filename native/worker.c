// SPDX-License-Identifier: GPL-3.0-or-later
/* Single-owner Worker. Passive observation and offline reference builds. */
#include "worker.h"
#include <stdlib.h>
#include <stdio.h>
#include <string.h>

enum reason { OPEN, FINAL, LIMIT, TIME, EOF_SAMPLE, REUSED, NO_MEMORY, DISABLED };
static const char *const reasons[] = {"open","final","limit","time","end","reused","memory","disabled"};
#include "everyday_window.h"
struct flow {
    struct afq_window quota;
    unsigned tls_start, prior_app, conflict;
    struct endpoint a, b;
    unsigned family, proto, start_frame, first_label, inspected, up, down, syn, closed;
    uint64_t first, last, stop, scope;
    struct inspection *state;
    struct evidence result;
    enum reason reason;
    unsigned next;
    unsigned char join_up, join_down;
#ifdef AFQ_LIVE_LABELS
    unsigned provisional;
#endif
};
#ifdef PASSIVE_RECYCLE
/* The libpcap Eyes do not supply conntrack creation events. Keep exact
   identities after releasing a slot so subsequent packets in either
   direction cannot restart the Brain. No payload or nDPI state here. */
#define SESSION_LIMIT 2048u
#define HISTORY_BUCKETS 1024u
struct completed {
    struct endpoint a,b;
    uint64_t scope,last;
    unsigned short next;
    uint8_t family,proto,syn,closed,reply;
};
struct history {
    unsigned short buckets[HISTORY_BUCKETS];
    struct completed items[SESSION_LIMIT];
    unsigned count,hits,limited,sample;
};
#endif
struct worker {
    struct limits limits;
#ifdef AFQ_SELECTIVE
    int selective,borrowed;
#endif
    struct brain *brain;
    struct flow *flows;
    unsigned count, discarded, peak, active, inspected;
    unsigned *buckets;
#ifdef PASSIVE_RECYCLE
    struct history *history;
#endif
#ifdef LAB_HOME
    unsigned reserved,owned[8],skipped;
    unsigned dynamic,admissions,retired,recalled,ignored,borrow_peak,denied;
    unsigned retry_depth,retries,recovered;
    unsigned retry_voice,retry_control;
    uint64_t pending_until;
    struct pending_home {
        struct packet first;
        uint8_t bytes[256];
        uint64_t cooldown;
    } *pending;
#endif
    uint64_t deadline, visits, ticks;
    FILE *join;
#ifdef LAB_POLICY
    const char *direct;
#ifdef AFQ_LIVE_LABELS
    const char *early;
#endif
#endif
#ifdef LAB_RECLAIM
    unsigned pending_cleanup,reclaimed;
#ifdef LAB_EARLY
    struct recent {struct endpoint src,dst;uint64_t scope,until;unsigned family;} recent[64];
    unsigned cursor,late;
    uint64_t retry;
#endif
#endif
};

static int same(const struct endpoint *a, const struct endpoint *b) {
    return a->port == b->port && !memcmp(a->ip,b->ip,sizeof(a->ip));
}

#ifndef REFERENCE_SCAN
static uint32_t endpoint_hash(const struct endpoint *endpoint, unsigned family) {
    uint32_t hash=2166136261u;
    for (unsigned i=0;i<(family==4?4u:16u);i++) hash=(hash^endpoint->ip[i])*16777619u;
    return (hash^endpoint->port)*16777619u;
}

/* Lookup is symmetric. Equality still checks the full tuple and scope. */
static unsigned bucket(const struct packet *p,unsigned count) {
    uint32_t h=endpoint_hash(&p->src,p->family)+endpoint_hash(&p->dst,p->family);
    h^=(uint32_t)p->scope^(uint32_t)(p->scope>>32)^p->transport;
    h^=h>>16;
    h*=0x7feb352du;
    h^=h>>15;
    return h%count;
}
#endif

#ifdef AFQ_SELECTIVE
// The caller must explicitly opt in. Never expand a manual budget.
void worker_selective(struct worker *w) {
    if (w && !w->count && w->limits.packets==8 && w->limits.deadline_ms==2000)
        w->selective=1;
}
static int call_candidate(const struct flow *f) {
    const char *s=f->result.label;
    return f->proto==17 && !f->result.guessed && !f->result.final &&
        !strcmp(f->result.source,"DPI") &&
        (!strncmp(s,"STUN",4)||!strncmp(s,"DTLS",4)) && (!s[4]||s[4]=='.');
}
#endif
static void finish(struct worker *w, struct flow *f, enum reason why, uint64_t stamp) {
    if (f->reason != OPEN) return;
    f->reason = why;
    f->stop = stamp;
    if (f->state) {
        inspection_close(f->state);
        f->state = NULL;
        w->active--;
    }
}

static void report_flow(const struct worker *w,const struct flow *f,unsigned sample) {
    const struct evidence *e = &f->result;
    const char *status = !w->brain ? "disabled" : !(e->app || e->master) ? "unknown" : e->guessed ? "guess" :
                         e->final ? "classified" : "partial";
    /* Frame numbers identify records within a capture. No endpoints or bytes. */
    if(e->media) printf("MEDIA\t%u\t%u\t%u\n",sample,f->start_frame,e->media);
    printf("FLOW\t%u\t%u\t%u\t%u\t%u\t%u\t%u\t%u\t%llu\t%s\t%s\t%s\t%s\t%s\t%u\t%u\n",
           sample,f->start_frame,f->family,f->proto,f->up,f->down,f->inspected,f->first_label,
           (unsigned long long)(f->stop-f->first),reasons[f->reason],status,
           e->label[0]?e->label:"Unknown",e->source,e->category,e->master,e->app);
}

#ifdef PASSIVE_RECYCLE
static int already_inspected(struct history *h,const struct packet *p,int syn) {
#ifdef LAB_MATRIX_LIFE
    // The original-packet marker wins even if conntrack reuses a numeric ID.
    if (p->opening) return 0;
#endif
    if (!h->count) return 0;
    for (unsigned i=h->buckets[bucket(p,HISTORY_BUCKETS)];i;i=h->items[i-1].next) {
        struct completed *c=&h->items[i-1];
        if (c->family!=p->family || c->proto!=p->transport || c->scope!=p->scope) continue;
        int forward=same(&c->a,&p->src) && same(&c->b,&p->dst);
        if (!forward && !(same(&c->b,&p->src) && same(&c->a,&p->dst))) continue;
        /* Newest matching generation wins, even when it has expired. */
        (void)syn;
        if (p->ms>c->last) c->last=p->ms;
        if (!forward) c->reply=1;
        if (p->flags&5) c->closed=1;
        h->hits++;
        return 1;
    }
    return 0;
}

/* Compact only on admission pressure, as in the household Worker. Report
   each result once before releasing its slot. FLOW counts end at retirement
   while SAMPLE and STAT continue to account for every observed packet. */
static void recycle_completed(struct worker *w) {
    struct history *h=w->history;
    unsigned kept=0;
    memset(w->buckets,0,w->limits.max_flows*sizeof(*w->buckets));
    for (unsigned i=0;i<w->count;i++) {
        struct flow *f=&w->flows[i];
        struct packet key={.src=f->a,.dst=f->b,.transport=f->proto,.family=f->family,.scope=f->scope};
        if (f->reason!=OPEN) {
            unsigned slot=bucket(&key,HISTORY_BUCKETS);
            h->items[h->count]=(struct completed){
                .a=f->a,.b=f->b,.scope=f->scope,.last=f->last,.next=h->buckets[slot],
                .family=f->family,.proto=f->proto,.syn=f->syn,.closed=f->closed,.reply=!!f->down};
            h->buckets[slot]=++h->count;
            report_flow(w,f,h->sample);
            continue;
        }
        unsigned slot=bucket(&key,w->limits.max_flows);
        f->next=w->buckets[slot];
        if (kept!=i) w->flows[kept]=*f;
        w->buckets[slot]=++kept;
    }
    memset(w->flows+kept,0,(w->count-kept)*sizeof(*w->flows));
    w->count=kept;
}
#endif

int worker_wait_ms(const struct worker *w, uint64_t now) {
#ifdef LAB_HOME
    if(w->pending_until&&(!w->active||w->pending_until<w->deadline))
        return now>=w->pending_until?0:(int)(w->pending_until-now);
#endif
    if (!w->active) return -1;
    return now>=w->deadline ? 0 : (int)(w->deadline-now);
}

void worker_tick(struct worker *w, uint64_t now) {
#ifdef LAB_HOME
    if(w->pending_until&&now>=w->pending_until){
        w->pending_until=0;
        for(unsigned i=0;i<8*w->retry_depth;i++){
            struct pending_home *q=w->pending+i;
            if(!q->first.ip)continue;
            uint64_t end=q->first.ms+1000;
            if(now>=end)memset(q,0,sizeof(*q));
            else if(!w->pending_until||end<w->pending_until)w->pending_until=end;
        }
    }
#endif
#ifndef REFERENCE_SCAN
    if (!w->active || now<w->deadline) return;
#endif
    w->deadline=UINT64_MAX;
    for (unsigned j=0; j<w->count; j++) {
        w->ticks++;
        struct flow *old = &w->flows[j];
        if (old->reason!=OPEN) continue;
        uint64_t end=old->first+w->limits.deadline_ms;
#ifdef AFQ_SELECTIVE
        if(w->selective && old->inspected>=2 && now>=end){
            end=old->first+5000;
            if(now<end)w->borrowed=1;
        }
#endif
        if (now>=end) {
            finish(w,old,TIME,end);
#ifdef LAB_RECLAIM
            w->pending_cleanup=1;
#endif
        }
        else if (end<w->deadline) w->deadline=end;
    }
}

#ifdef LAB_RECLAIM
// Isolated replay only. Rebuild links on pressure after a deadline,
// never for an ordinary packet. Do not drop labeled or bidirectional flows.
static void compact(struct worker *w,uint64_t now){
#ifdef LAB_EARLY
    w->retry=now+250;
#else
    (void)now;
#endif
    unsigned kept=0;
    w->pending_cleanup=0;
    memset(w->buckets,0,w->limits.max_flows*sizeof(*w->buckets));
    for(unsigned i=0;i<w->count;i++){
        struct flow *f=&w->flows[i];
#ifdef LAB_EARLY
        if(f->reason==OPEN&&f->proto==17&&f->up==1&&!f->down&&
           !f->result.app&&!f->result.master&&now>=f->first+1000)
            finish(w,f,TIME,now);
#endif
        if(f->reason==TIME&&f->proto==17&&f->up==1&&!f->down&&
           !f->result.app&&!f->result.master&&!f->state){
#ifdef LAB_EARLY
            w->recent[w->cursor++%64]=(struct recent){f->a,f->b,f->scope,now+5000,f->family};
#endif
            w->reclaimed++;
            continue;
        }
        struct packet key={.src=f->a,.dst=f->b,.transport=f->proto,.family=f->family,.scope=f->scope};
        unsigned slot=bucket(&key,w->limits.max_flows);
        f->next=w->buckets[slot];
        if(kept!=i)w->flows[kept]=*f;
        w->buckets[slot]=++kept;
    }
    memset(w->flows+kept,0,(w->count-kept)*sizeof(*w->flows));
    w->count=kept;
}
#endif

#ifdef LAB_HOME
#include "home_pool.h"
#endif
#ifdef LAB_POLICY
// Valid only for the immediately preceding packet on this single-owner Worker.
const char *worker_direct_label(const struct worker *w){return w->direct;}
#ifdef AFQ_LIVE_LABELS
const char *worker_early_label(const struct worker *w){return w->early;}
#endif
#endif
void worker_packet(const struct packet *p, void *ctx) {
    struct worker *w = ctx;
#ifdef LAB_POLICY
    w->direct=NULL;
#ifdef AFQ_LIVE_LABELS
    w->early=NULL;
#endif
#endif
    struct flow *f = NULL;
    int forward = 1;
    worker_tick(w,p->ms);
#ifdef LAB_HOME
    if(w->retry_depth && p->transport==17 && p->src.port==33003)
        home_reply(w,p);
#endif
    int syn = (p->flags & 0x12) == 0x02;
#ifdef REFERENCE_SCAN
    unsigned slot=0;
    for (unsigned j=w->count; j>0; j--) {
#else
    unsigned slot=bucket(p,w->limits.max_flows);
    for (unsigned j=w->buckets[slot]; j>0; j=w->flows[j-1].next) {
#endif
        w->visits++;
        struct flow *old = &w->flows[j-1];
        if (old->family != p->family || old->proto != p->transport || old->scope != p->scope) continue;
        forward = same(&old->a,&p->src) && same(&old->b,&p->dst);
        if (!forward && !(same(&old->a,&p->dst) && same(&old->b,&p->src))) continue;
        f = old;
        break;
    }
    int restart=0;
#if defined(LAB_HOME) || defined(LAB_MATRIX_LIFE)
    if(f&&p->opening&&forward){
        // Preserve the hash link and client allocation, discard old evidence.
        finish(w,f,REUSED,p->ms);
        unsigned next=f->next;
        memset(f,0,sizeof(*f));
        f->next=next;
        restart=1;
    }
#endif
    if (!f) {
#ifdef PASSIVE_RECYCLE
        if (already_inspected(w->history,p,syn)) return;
        /* Bound history, label output and total work for a timed session.
           Never evict a remembered live tuple to admit another inspection. */
        if (w->history->count+w->count>=SESSION_LIMIT) {
#ifdef AFQ_LIVE_LABELS
            if(!w->history->limited){puts("PRESSURE session");fflush(stdout);}
#endif
            w->history->limited++;
            w->discarded++;
            return;
        }
#ifdef AFQ_LIVE_LABELS
#ifdef AFQ_SELECTIVE
        // Reclaim borrowed slots before the existing TCP eviction policy.
        if(w->borrowed && w->active==w->limits.max_flows){
            w->borrowed=0;
            for(unsigned i=0;i<w->count;i++){
                struct flow *x=&w->flows[i];
                if(x->state && (x->inspected>=8 || p->ms>=x->first+2000))
                    finish(w,x,LIMIT,x->last>p->ms?x->last:p->ms);
            }
        }
#endif
        // A launcher can occupy every inspection. Under contention allow
        // new non-web UDP to replace only unlabelled TCP inspections. Close
        // and remember the victim so future packets cannot restart it.
        if(w->count==w->limits.max_flows&&w->active==w->count&&
           p->transport==17&&p->src.port!=443&&p->dst.port!=443){
            struct flow *oldest=NULL;
            for(unsigned i=0;i<w->count;i++){
                struct flow *x=&w->flows[i];
                if(x->proto==6&&!x->result.app&&!x->result.master&&
                   (!oldest||x->first<oldest->first))oldest=x;
            }
            if(oldest)finish(w,oldest,LIMIT,p->ms<oldest->last?oldest->last:p->ms);
        }
#endif
        if (w->count==w->limits.max_flows && w->active<w->count) recycle_completed(w);
#endif
#ifdef LAB_RECLAIM
#ifdef LAB_EARLY
        if(p->transport==17&&w->cursor){
            for(unsigned i=0;i<64;i++){
                const struct recent *r=w->recent+i;
                if(p->ms<r->until&&p->scope==r->scope&&p->family==r->family&&
                   same(&p->src,&r->dst)&&same(&p->dst,&r->src)){
                    w->late++;return;
                }
            }
        }
        if(w->count==w->limits.max_flows&&p->ms>=w->retry)compact(w,p->ms);
#else
        if(w->count==w->limits.max_flows&&w->pending_cleanup)compact(w,p->ms);
#endif
#endif
#ifdef LAB_HOME
        if(w->dynamic&&!home_admit(w,p))return;
#endif
        if (w->count == w->limits.max_flows) {
#ifdef AFQ_LIVE_LABELS
            if(!w->discarded){puts("PRESSURE slots");fflush(stdout);}
#endif
            w->discarded++; return;
        }
#ifdef LAB_HOME
        // This fixed-size live test uses no compaction. First two records
        // per test address are protected. The remaining slots are shared.
        if(w->reserved){
            unsigned owner=(p->src.port==33003?p->dst.ip[3]:p->src.ip[3])-2u;
            if(owner>=8){w->discarded++;return;}
            unsigned owed=0;
            for(unsigned j=0;j<8;j++)if(j!=owner&&w->owned[j]<2)owed+=2-w->owned[j];
            if(w->limits.max_flows-w->count<=owed){w->skipped++;return;}
            w->owned[owner]++;
        }
#endif
        f = &w->flows[w->count++];
        f->next=w->buckets[slot];
        w->buckets[slot]=w->count;
        restart=1;
    }
    if(restart){
        f->first = p->ms;
        f->scope = p->scope;
        f->start_frame = p->frame;
        f->a = p->src; f->b = p->dst;
        f->family = p->family; f->proto = p->transport; f->syn = syn;
        forward = 1;
        if (w->brain) f->state = inspection_open();
        if (!f->state) finish(w,f,w->brain?NO_MEMORY:DISABLED,p->ms);
        else {
            uint64_t deadline=p->ms+w->limits.deadline_ms;
            if (!w->active || deadline<w->deadline) w->deadline=deadline;
            if (++w->active>w->peak) w->peak=w->active;
        }
    }
    if (p->flags & 5) f->closed = 1;
    if (p->ms > f->last) f->last = p->ms;
    if (forward) f->up++; else f->down++;
    if (w->join && p->family==4 && (p->transport==17 || p->payload) &&
        (forward?f->up:f->down)<=(p->transport==17?8u:16u)) {
        unsigned char *seen=forward?&f->join_up:&f->join_down;
        if (*seen<8) {
            (*seen)++;
            /* Guest-only pipe to the staged AnyFlowQoS join matcher. Never log this stream. */
            fprintf(w->join,"[%u,\"%s\",\"%c\",%llu,%u,\"",f->start_frame,
                    p->transport==17?"UDP":"TCP",forward?'u':'d',
                    (unsigned long long)(f->last-f->first),p->payload);
            const uint8_t *data=p->ip+p->len-p->payload;
            for (unsigned i=0;i<p->payload && i<64;i++) fprintf(w->join,"%02x",data[i]);
            fputs("\"]\n",w->join);
        }
    }
    /* Offline what-if only. Keep full accounting to compare identical lifetimes.
       An actual VM copy bound is tested separately in openings.py. */
    if (w->limits.copy_per_direction &&
        (forward ? f->up : f->down)>w->limits.copy_per_direction) return;
    if (!f->state) return;
#ifdef AFQ_LIVE_LABELS
    // Keep the lifetime accounting above. Handshakes and bare ACKs are
    // never a reason to exhaust the TCP data packet budget.
    if(p->transport==6){
        if(f->closed){finish(w,f,EOF_SAMPLE,f->last);return;}
        if(!p->payload)return;
    }
#endif
    if(w->limits.packets==32 || w->limits.packets==64){
        if(!f->inspected)f->quota=(struct afq_window){f->first,0,8,2000,w->limits.packets,0};
        const struct evidence *e=&f->result;
        int protocol=(e->master||e->app)&&!e->guessed&&!strcmp(e->source,"DPI");
        enum afq_signal signal=AFQ_NONE;
        if(f->inspected>=2)f->quota.ms=5000;
        if(protocol || f->tls_start)signal=AFQ_PARTIAL;
        if(protocol && f->up && f->down &&
           (!strncmp(e->label,"QUIC",4)||call_candidate(f)))signal=AFQ_STRONG;
        if(protocol && e->app){
            if(f->prior_app && f->prior_app!=e->app && f->prior_app!=e->master)f->conflict=1;
            f->prior_app=e->app;
        }
        if(protocol && f->conflict)signal=AFQ_CONFLICT;
        if(!afq_take(&f->quota,p->ms,signal)){finish(w,f,LIMIT,p->ms);return;}
        if(f->proto==6 && p->payload>=6 && p->len>=p->payload){
            const uint8_t *data=p->ip+p->len-p->payload;
            if(data[0]==22 && data[1]==3 && data[2]<=4 && data[5]==1)f->tls_start=1;
        }
    }
    f->inspected++;
#ifdef AFQ_SELECTIVE_TEST
    if(f->inspected>(w->selective?18u:w->limits.packets))abort();
#endif
    w->inspected++;
    f->result = inspect_packet(w->brain,f->state,p->ip,p->len,f->last);
#ifdef LAB_POLICY
    if(f->result.final&&!f->result.guessed&&(f->result.app||f->result.master)&&
       !strcmp(f->result.source,"DPI"))w->direct=f->result.label;
#ifdef AFQ_LIVE_LABELS
    // One provisional TCP observation, never returned to the policy API.
    // An eventual final result supersedes it. UDP eligibility is unchanged.
    if(p->transport==6){
        int hinted=!f->result.final&&!f->result.guessed&&f->result.app&&!strcmp(f->result.source,"DPI");
        if(f->provisional&&!w->direct&&(!hinted||f->provisional!=f->result.app||
                                          f->inspected>=w->limits.packets)){
            w->early="-"; // Revoke provisional display only. No effect on decisions.
            f->provisional=0;
        }else if(!f->first_label&&hinted&&f->inspected<w->limits.packets){
            f->provisional=f->result.app;
            w->early=f->result.label;
        }
    }
#endif
#endif
    if ((f->result.app || f->result.master) && !f->first_label) f->first_label = f->inspected;
    if (f->result.final) finish(w,f,FINAL,f->last);
#ifdef LAB_EXTEND_HINTS
    // Offline comparison only. The normal hard packet and time limits still apply.
    else if (f->inspected==8 &&
             (!(f->result.app||f->result.master)||f->result.guessed)) finish(w,f,LIMIT,f->last);
#endif
    else if (f->inspected >= w->limits.packets) {
#ifdef AFQ_SELECTIVE
        if(w->selective && f->inspected<18 && call_candidate(f)){
            w->borrowed=1;
            return;
        }
#endif
        finish(w,f,LIMIT,f->last);
    }
}

struct worker *worker_new(struct brain *b, struct limits limits) {
    if (!limits.max_flows || limits.max_flows>2048 ||
        !limits.packets || limits.packets>100 || !limits.deadline_ms || limits.deadline_ms>30000) return NULL;
    struct worker *w = calloc(1,sizeof(*w));
    if (!w) return NULL;
    w->brain = b;
    w->limits = limits;
#ifdef LAB_HOME
    w->dynamic=getenv("HOME_DYNAMIC")!=NULL;

    w->reserved=!w->dynamic&&getenv("HOME_FAIR")!=NULL;
#endif
    w->flows = calloc(limits.max_flows,sizeof(struct flow));
    if (!w->flows) { free(w); return NULL; }
    w->buckets=calloc(limits.max_flows,sizeof(*w->buckets));
    if (!w->buckets) { free(w->flows); free(w); return NULL; }
#ifdef PASSIVE_RECYCLE
    w->history=calloc(1,sizeof(*w->history));
    if (!w->history) { free(w->buckets); free(w->flows); free(w); return NULL; }
#endif
#ifdef LAB_HOME
    if(w->dynamic&&getenv("HOME_RETRY")){
        w->retry_depth=getenv("HOME_FOUR")?4:1;
        w->pending=calloc(8*w->retry_depth,sizeof(*w->pending));
        if(!w->pending){free(w->buckets);free(w->flows);free(w);return NULL;}
    }
#endif
    return w;
}

void worker_end(struct worker *ptr, unsigned sample, struct capture_stats *stats, int emit) {
    struct worker w = *ptr;
#ifdef LAB_HOME
    printf("SLOTS %u %u %u\n",w.count,w.discarded,w.skipped);
    if(w.retry_depth)printf("RETRY %u %u %zu %u %u\n",w.retries,w.recovered,8*w.retry_depth*sizeof(*w.pending),w.retry_voice,w.retry_control);
    if(w.dynamic)printf("POOL %u %u %u %u %u %u %u\n",w.admissions,w.retired,w.recalled,w.denied,w.ignored,w.borrow_peak,w.peak);
#endif
    struct capture_stats s = *stats;
    for (unsigned n=0; n<w.count; n++) {
        struct flow *f = &w.flows[n];
        finish(&w,f,EOF_SAMPLE,f->last);
        if (emit) report_flow(&w,f,sample);
    }
#ifdef PASSIVE_RECYCLE
    if (emit) printf("RECYCLE\t%u\t%u\t%u\t%u\t%zu\n",sample,w.history->count,
                     w.history->hits,w.history->limited,sizeof(*w.history));
    w.count+=w.history->count;
    free(w.history);
#endif
#ifdef LAB_RECLAIM
    if(emit)printf("RECLAIMED\t%u\t%u\n",sample,w.reclaimed);
#ifdef LAB_EARLY
    if(emit)printf("LATE\t%u\t%u\n",sample,w.late);
#endif
#endif
    if (emit) printf("STAT\t%u\t%u\t%u\t%u\t%u\t%u\t%u\t%u\t%u\t%u\t%u\t%zu\n",sample,
           s.frames,s.accepted,s.truncated,s.unsupported,s.skipped,s.reversed_time,
           w.count,w.discarded,w.peak,w.inspected,sizeof(struct flow));
    if (emit) printf("WORK\t%u\t%llu\t%llu\n",sample,(unsigned long long)w.visits,(unsigned long long)w.ticks);
    free(w.buckets);
    free(w.flows);
#ifdef LAB_HOME
    free(w.pending);
#endif
    free(ptr);
    if (w.active) abort();
}

int replay(const char *path, unsigned sample, struct brain *b, struct limits limits) {
    struct capture_stats s = {0};
    struct worker *w = worker_new(b,limits);
    if (!w) return -1;
#ifdef PASSIVE_RECYCLE
    w->history->sample=sample;
#endif
    if (getenv("LAB_JOIN")) {
        w->join=popen("ucode /tmp/join_review.uc","w");
        if (!w->join) { worker_end(w,sample,&s,0); return -1; }
    }
    int rc = read_offline(path,worker_packet,w,&s);
    if (w->join && pclose(w->join)!=0) rc=-1;
    worker_end(w,sample,&s,!rc);
    return rc;
}
