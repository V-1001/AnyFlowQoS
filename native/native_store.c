// SPDX-License-Identifier: GPL-3.0-or-later
#include "native_store.h"
#include <arpa/inet.h>
#include <string.h>
#include <stdlib.h>
#include <assert.h>
#ifdef AFQ_OPENING_DPI
#include "opening_dpi.h"
#endif
_Static_assert(sizeof(struct memory)<=1024*1024,"opening table too large");
_Static_assert(sizeof(struct tuple)==12,"unexpected tuple padding");

static int selected(const struct memory *m,uint32_t ip){
    if(m->whole_lan)return on_lan((const unsigned char *)&ip);
    for(unsigned i=0;i<m->selected;i++)if(m->devices[i]==ip)return 1;
    return 0;
}
#ifdef LAB_RESERVE
static unsigned owner(const struct memory *m,uint32_t ip){
    for(unsigned i=0;i<m->selected;i++)if(m->devices[i]==ip)return i;
    return DEVICE_LIMIT;
}
static int reserved(const struct memory *m,unsigned client){
    if(!m->reserve||m->selected<2)return 0;
    unsigned left=STORE_CAP-m->count;
    if(m->shared_pool){
        // Two guaranteed openings each. Share the rest of the capped
        // reserve in arrival order, up to the per-device target.
        unsigned floor=m->reserve<2?m->reserve:2;
        if(m->owned[client]<floor||left>STORE_CAP/5)return 0;
        unsigned owed=0,used=0;
        for(unsigned i=0;i<m->selected;i++)if(i!=client){
            if(m->owned[i]<floor)owed+=floor-m->owned[i];
            used+=m->owned[i]<m->reserve?m->owned[i]:m->reserve;
        }
        if(left<=owed)return 1;
        unsigned pool=(m->selected-1)*m->reserve;
        if(pool>STORE_CAP/5)pool=STORE_CAP/5;
        return m->owned[client]>=m->reserve&&left+used<=pool;
    }
    if(m->owned[client]<m->reserve)return 0;
    for(unsigned i=0;i<m->selected;i++){
        if(m->owned[i]>=m->reserve)continue;
        unsigned need=m->reserve-m->owned[i];
        if(left<=need)return 1;
        left-=need;
    }
    return 0;
}
#endif
int selected_pair(const struct memory *m,const struct packet *p){
    if(p->family!=4)return 0;
    uint32_t a,b;
    memcpy(&a,p->src.ip,4);memcpy(&b,p->dst.ip,4);
    return selected(m,a)!=selected(m,b);
}
static unsigned index_for(struct tuple k,unsigned proto){
    uint32_t h=k.remote^(k.local*0x9e3779b1u)^((uint32_t)k.sport<<16)^k.dport^proto;
    h=(h^(h>>16))*0x7feb352du;
    return (h^(h>>15))&1023;
}
static struct opening *lookup(struct memory *m,struct tuple k,unsigned proto){
    for(unsigned n=m->heads[index_for(k,proto)];n;n=m->links[n-1]){
        struct opening *o=&m->items[n-1];
        if(o->proto==proto&&!memcmp(&k,&o->key,sizeof(k)))return o;
    }
    return NULL;
}
static void add_index(struct memory *m,unsigned i){
    unsigned b=index_for(m->items[i].key,m->items[i].proto);
    m->links[i]=m->heads[b];
    m->heads[b]=i+1;
}
static void remove_index(struct memory *m,unsigned i){
    uint16_t *link=&m->heads[index_for(m->items[i].key,m->items[i].proto)];
    while(*link&&*link!=i+1)link=&m->links[*link-1];
    assert(*link==i+1);
    if(*link)*link=m->links[i];
    m->links[i]=0;
}
static void drop(struct memory *m,unsigned i){
#ifdef LAB_RESERVE
    unsigned id=owner(m,m->items[i].key.local);
    if(id<DEVICE_LIMIT&&m->owned[id])m->owned[id]--;
#endif
    if(m->collisions&&lookup(m,m->items[i].key,m->items[i].proto==6?17:6))m->collisions--;
    remove_index(m,i);
    if(i!=--m->count){
        remove_index(m,m->count);
        m->items[i]=m->items[m->count];
        add_index(m,i);
    }
    memset(&m->items[m->count],0,sizeof(struct opening));
}
int select_ips(struct memory *m,const char *list){
    char text[16*DEVICE_LIMIT];
    if(!list||!*list||strlen(list)>=sizeof(text))return -1;
    strcpy(text,list);
    uint32_t ids[DEVICE_LIMIT];unsigned n=0;
    char *s=text,*v;
    while((v=strsep(&s,","))){
        if(n>=DEVICE_LIMIT||inet_pton(AF_INET,v,&ids[n])!=1||!on_lan((const unsigned char *)&ids[n]))return -1;
#ifdef LAB_RESERVE
        for(unsigned j=0;j<n;j++)if(ids[j]==ids[n])return -1;
#endif
        n++;
    }
    memcpy(m->devices,ids,n*sizeof(ids[0]));
    m->selected=n;
    m->whole_lan=0;
    for(unsigned i=m->count;i>0;i--){
        struct tuple k=m->items[i-1].key;
        if(!selected(m,k.local)||selected(m,k.remote))drop(m,i-1);
    }
#ifdef LAB_RESERVE
    memset(m->owned,0,sizeof(m->owned));
    for(unsigned i=0;i<m->count;i++)m->owned[owner(m,m->items[i].key.local)]++;
#endif
    return 0;
}
static void evict(struct memory *m){
    // Prefer ended connections. Evict one fifth to amortize capacity pressure.
    for(unsigned j=0;j<STORE_CAP/5;j++){
        unsigned victim=0;
        for(unsigned i=1;i<m->count;i++){
            struct opening *a=m->items+i,*b=m->items+victim;
            if(!!a->ended!=!!b->ended ? !!a->ended : a->pkt[0].ms<b->pkt[0].ms)victim=i;
        }
        drop(m,victim);m->evictions++;
    }
}
// Opening quotas stop delivering packets on busy connections. Silence at
// the Eye cannot establish inactivity. Use the last conntrack sweep instead.
struct candidate {uint64_t stamp;unsigned index;};
static int oldest(const void *a,const void *b){
    const struct candidate *x=a,*y=b;
    if(x->stamp==y->stamp)return (int)x->index-(int)y->index;
    return x->stamp<y->stamp?-1:1;
}
static int reclaim(struct memory *m,uint32_t local,int restrict_owner){
    unsigned n=0,budget=STORE_CAP/5,before=m->count;
    struct candidate entries[STORE_CAP];
    unsigned char discard[STORE_CAP]={0};
    for(unsigned i=m->count;i&&budget;i--){
        if(!m->items[i-1].ended)continue;
        drop(m,i-1);
        budget--;m->ended_evictions++;m->evictions++;
    }
    if(m->count<before)return 1;
    for(unsigned i=0;i<m->count;i++){
        const struct opening *o=m->items+i;
        if(restrict_owner&&o->key.local!=local)continue;
        if(!o->counts[0]||!o->counts[1])
            entries[n++]=(struct candidate){o->pkt[o->n-1].ms,i};
    }
    if(!n&&m->protect==2)for(unsigned i=0;i<m->count;i++){
        const struct opening *o=m->items+i;
        if((!restrict_owner||o->key.local==local)&&o->stale&&o->n==2)entries[n++]=(struct candidate){o->pkt[1].ms,i};
    }
    if(!n)return 0;
    if(n>budget)qsort(entries,n,sizeof(entries[0]),oldest);
    for(unsigned i=0;i<n&&i<budget;i++)discard[entries[i].index]=1;
    // Reverse deletion preserves the original indices of all pending victims.
    for(unsigned i=m->count;i;i--)if(discard[i-1]){
        if(m->items[i-1].stale)m->stale_evictions++;
        else m->oneway_evictions++;
        drop(m,i-1);
        m->evictions++;
    }
    return 1;
}
#ifdef LAB_MATRIX_LIFE
int forget_opening(struct memory *m,const struct packet *p,int down){
    uint32_t a,b;
    memcpy(&a,p->src.ip,4);memcpy(&b,p->dst.ip,4);
    struct tuple k=down?(struct tuple){b,a,p->dst.port,p->src.port}:(struct tuple){a,b,p->src.port,p->dst.port};
    struct opening *o=lookup(m,k,p->transport);
    if(!o)return 0;
    drop(m,(unsigned)(o-m->items));
    m->written=0;
    return 1;
}
#endif
#ifdef AFQ_DEEP
#include "deep_fields.h"
#endif
extern int prefix_only;
#include "native_window.h"
void remember(const struct packet *p,void *context){
    struct memory *m=context;
#ifdef LAB_POLICY
    m->written=0;
#endif
    if(p->family!=4||(p->transport!=6&&p->transport!=17)||!p->ip||p->len<p->payload||!p->ms)return;
    uint32_t a,b;
    memcpy(&a,p->src.ip,4);memcpy(&b,p->dst.ip,4);
    int down=selected(m,b);
    if(down==selected(m,a))return;
    struct tuple k=down?(struct tuple){b,a,p->dst.port,p->src.port}:(struct tuple){a,b,p->src.port,p->dst.port};
#ifdef LAB_MATRIX_LIFE
    // Web copies belong to the optional nDPI Brain. Keep them out of the
    // saved-join matcher and its limited opening Memory in both directions.
    if(k.dport==443)return;
#endif
    struct opening *o=lookup(m,k,p->transport);
#ifdef LAB_POLICY
    uint32_t ct_id=(p->scope>>63)?(uint32_t)p->scope:0;
#if defined(LAB_HOME) || defined(LAB_MATRIX_LIFE)
    // A new kernel lifetime may have the same tuple and numeric ID.
    if(o&&p->opening){drop(m,(unsigned)(o-m->items));o=NULL;}
#endif
    if(o&&ct_id!=o->ct_id){drop(m,(unsigned)(o-m->items));o=NULL;}
#endif
    int syn=p->transport==6&&!down&&p->opening;
    if(o&&(o->ended||syn)){drop(m,(unsigned)(o-m->items));o=NULL;}
    if(p->transport==6&&!p->payload)return;
    if(!o){
#ifdef LAB_RESERVE
        unsigned client=owner(m,k.local);
        if(reserved(m,client)&&(!m->protect||!reclaim(m,k.local,1)||reserved(m,client))){
            m->reserved_refusals++;m->refused++;return;
        }
#endif
        if(m->count==STORE_CAP){
            if(!m->protect)evict(m);
            else if(!reclaim(m,k.local,0)){m->refused++;return;}
        }
        if(lookup(m,k,p->transport==6?17:6))m->collisions++;
        o=&m->items[m->count++];
#ifdef LAB_RESERVE
        m->owned[client]++;
#endif
        if(m->count>m->peak)m->peak=m->count;
        o->key=k;o->proto=p->transport;
        add_index(m,m->count-1);
#ifdef LAB_POLICY
        o->ct_id=ct_id;
#endif
    }
#ifdef AFQ_DEEP
    if(!prefix_only&&!adaptive_take(m,o,p,down))return;
    if(!prefix_only && !m->ceiling && (m->discovery || (o->counts[down]<3 && o->ct_id)))
        sample_fields(m,o,p,down);
#endif
    if(o->counts[down]>=8)return;
    o->stale=0;o->quiet_since=0;
    if(o->n&&p->ms<o->pkt[o->n-1].ms)return;
    o->counts[down]++;
#ifdef LAB_POLICY
    m->written=(unsigned)(o-m->items)+1;
#endif
    struct record *r=&o->pkt[o->n++];
#ifdef AFQ_DEEP
    if(o->n==6)m->dirty=1;
#endif
    r->down=down;r->ms=p->ms;r->len=p->original_payload?p->original_payload:p->payload;
    memcpy(r->bytes,p->ip+p->len-p->payload,p->payload>64?64:p->payload);
#ifdef AFQ_OPENING_DPI
    // A generic binding may be followed by a service-specific allocation.
    const struct record *first=o->pkt;
    if(!prefix_only && o->proto==17 && (!first->proof ||
       (!first->service && (first->proof==BINDING || first->proof==ALLOCATE))) &&
       (m->ceiling || o->n<=OPENING_LIMIT) &&
       r->ms-o->pkt[0].ms<(m->ceiling?5000:OPENING_MS))
        inspect_opening(o,r,p->ip+p->len-p->payload,p->payload);
#endif
}
// Require exactly one packet per direction in two conntrack snapshots.
// A missing counter or a new packet invalidates the low-activity hint.
static int single_pair(const char *line){
    const char *a=strstr(line," packets=");
    if(!a||strncmp(a," packets=1 ",11))return 0;
    const char *b=strstr(a+10," packets=");
    return b&&!strncmp(b," packets=1 ",11)&&!strstr(b+10," packets=");
}
int sweep(struct memory *m,FILE *f,uint64_t now){
    if(!f){
        if(m->protect==2)for(unsigned i=0;i<m->count;i++){
            m->items[i].quiet_since=0;m->items[i].stale=0;
        }
        return -1;
    }
    for(unsigned i=0;i<m->count;i++)m->items[i].alive=0;
    char line[2048];
    while(fgets(line,sizeof(line),f)){
        char *src=strstr(line," src="),a[16],b[16];
        struct tuple k;
        unsigned proto=strstr(line," udp ")?17:strstr(line," tcp ")?6:0;
        if(!proto||!src||sscanf(src," src=%15[0-9.] dst=%15[0-9.] sport=%hu dport=%hu",a,b,&k.sport,&k.dport)!=4||
           inet_pton(AF_INET,a,&k.local)!=1||inet_pton(AF_INET,b,&k.remote)!=1)continue;
        struct opening *o=lookup(m,k,proto);
        if(o)o->alive=m->protect==2&&proto==17&&o->n==2&&o->counts[0]==1&&o->counts[1]==1&&
            single_pair(src)?2:1;
    }
    if(ferror(f))return sweep(m,NULL,now);
    int changed=0;
    for(unsigned i=m->count;i>0;i--){
        struct opening *o=m->items+i-1;
        if(m->protect==2){
            if(o->alive!=2)o->quiet_since=0;
            else if(!o->quiet_since||now<o->quiet_since)o->quiet_since=now;
            o->stale=o->quiet_since&&now-o->quiet_since>=30;
        }
        if(o->alive){
            if(o->ended){drop(m,i-1);changed++;}
        }else if(!o->ended){o->ended=now;changed++;}
        else if(now>o->ended+120){drop(m,i-1);m->expired++;changed++;}
    }
    return changed;
}
static int write_entry(FILE *f,const struct opening *o,unsigned i){
        char a[16],b[16];
        if(!inet_ntop(AF_INET,&o->key.local,a,sizeof(a))||!inet_ntop(AF_INET,&o->key.remote,b,sizeof(b)))return -1;
        fprintf(f,"%s\"%s:%u>%s:%u\":{\"first\":%llu,\"ended\":",i?",":"",a,o->key.sport,b,o->key.dport,(unsigned long long)o->pkt[0].ms);
        if(o->ended)fprintf(f,"%llu",(unsigned long long)o->ended);else fputs("null",f);
#ifdef AFQ_OPENING_DPI
        if(o->pkt[0].proof)
            fprintf(f,",\"exchange\":\"%s\"",exchange_name[o->pkt[0].proof]);
        if(o->pkt[0].service && !o->ended)
            fprintf(f,",\"openingService\":\"%s\"",service_name[o->pkt[0].service]);
#endif
#ifdef LAB_POLICY
        if(o->label[0]&&!o->ended)fprintf(f,",\"directLabel\":\"%s\"",o->label);
        if(o->ct_id&&!o->ended)fprintf(f,",\"ctId\":%u",o->ct_id);
#endif
#ifdef AFQ_DEEP
        if(o->inspected)write_fields(f,o);
#endif
        fprintf(f,",%s\"n\":{\"u\":%u,\"d\":%u},\"pkts\":[",o->proto==6?"\"p\":\"TCP\",":"",o->counts[0],o->counts[1]);
        for(unsigned j=0;j<o->n;j++){
            const struct record *r=o->pkt+j;
            char hex[129];
            static const char symbols[]="0123456789abcdef";
            unsigned n=r->len<64?r->len:64;
            for(unsigned k=0;k<n;k++){
                hex[2*k]=symbols[r->bytes[k]>>4];hex[2*k+1]=symbols[r->bytes[k]&15];
            }
            hex[2*n]=0;
            fprintf(f,"%s[\"%c\",%llu,%u,\"%s\"]",j?",":"",r->down?'d':'u',
                (unsigned long long)(r->ms-o->pkt[0].ms),r->len,hex);
        }
        fputs("]}",f);
        return ferror(f)?-1:0;
}
int snapshot(FILE *f,const struct memory *m,uint64_t now){
    fprintf(f,"{\"time\":%llu,\"conns\":{",(unsigned long long)now);
    // A legacy reader sees a single unambiguous record. Only simultaneous
    // same-port TCP entries need the optional second map.
    unsigned secondary[STORE_CAP/2],n=0;
    for(unsigned i=0;i<m->count;i++){
        const struct opening *o=m->items+i;
        if(m->collisions&&o->proto==6){
            unsigned j=0;
            for(;j<m->count;j++)
                if(m->items[j].proto==17&&!memcmp(&o->key,&m->items[j].key,sizeof(o->key)))break;
            if(j<m->count){
                if(n>=STORE_CAP/2)return -1;
                secondary[n++]=i;
                continue;
            }
        }
        if(write_entry(f,o,i-n))return -1;
    }
    if(n){
        fputs("},\"tcpCollisions\":{",f);
        for(unsigned i=0;i<n;i++)if(write_entry(f,&m->items[secondary[i]],i))return -1;
    }
    fputs("}",f);
    if(m->protect)fprintf(f,",\"health\":{\"capacity\":%u,\"used\":%u,\"peak\":%u,"
        "\"expired\":%u,\"endedEvictions\":%u,\"oneWayEvictions\":%u,\"refusedCopies\":%u,\"staleEvictions\":%u}",
        STORE_CAP,m->count,m->peak,m->expired,m->ended_evictions,m->oneway_evictions,m->refused,m->stale_evictions);
    fputs("}",f);
    long size=ftell(f);
    return ferror(f)||size<0||(unsigned long)size>STORE_LIMIT?-1:0;
}

#ifdef LAB_MATRIX_LIFE
#include "confirmations.h"
#endif
