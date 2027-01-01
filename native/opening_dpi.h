// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
// Read only bytes already sampled by native_store. Correlation is confined
// to one opening. A paired header is protocol evidence, never an app ID.
enum { OPENING_LIMIT=8, OPENING_MS=2000 };
enum exchange { NONE, BINDING, ALLOCATE, DISCOVERY, WG_PAIR };
static const char *const exchange_name[]={"","stunpair","turnpair","discpair","wgpair"};
#ifdef AFQ_DPI_TEST
static unsigned inspections;
#endif
// Inspect transient payload only. Never extend the persisted 64-byte sample.
enum { FIELD_NONE, FIELD_DISCORD, FIELD_CISCO, FIELD_SIGNAL, FIELD_TELEGRAM, FIELD_VIBER, FIELD_BAD };
static const char *const service_name[]={"","Discord","Cisco","Signal","Telegram","Viber"};
static unsigned stun_field(const uint8_t *b,unsigned n,unsigned len){
    unsigned id=0,seen=0;
    if(n>80)n=80;
    for(unsigned pos=20;pos+4<=n;){
        unsigned attr=256u*b[pos]+b[pos+1],size=256u*b[pos+2]+b[pos+3];
        pos+=4;
        if(pos+size>len)return FIELD_BAD;
        unsigned bit=attr==0x8022?1:attr==0x14?2:0;
        if(bit && (seen&bit))return FIELD_BAD;
        seen|=bit;
        if(pos+size>n)break;
        unsigned tag=0;
        if(bit==1){
            if(size==11 && !memcmp(b+pos,"discord-sfu",11))tag=FIELD_DISCORD;
            if(size==11 && !memcmp(b+pos,"Cisco-Spark",11))tag=FIELD_CISCO;
        }else if(bit==2){
            if(size==10 && !memcmp(b+pos,"signal.org",10))tag=FIELD_SIGNAL;
            if(size==12 && !memcmp(b+pos,"telegram.org",12))tag=FIELD_TELEGRAM;
            if(size==9 && !memcmp(b+pos,"viber.com",9))tag=FIELD_VIBER;
        }
        if(tag && id && tag!=id)return FIELD_BAD;
        if(tag)id=tag;
        pos+=(size+3u)&~3u;
    }
    return id;
}
static void inspect_opening(struct opening *o,struct record *r,const uint8_t *payload,unsigned captured){
#ifdef AFQ_DPI_TEST
    inspections++;
#endif
    const uint8_t *b=r->bytes;
    unsigned len=r->len,kind,req_offset,resp_offset,width;
    // A truncated sample must contain the complete header being checked.
    if(captured<4 || len<4 || captured>len)return;
    if(!o->pkt[0].proof && len==74 && captured>=8 && !b[0] && b[1]==1+r->down && !b[2] && b[3]==70){
        // Discord UDP discovery. Response echoes the request SSRC.
        kind=DISCOVERY;req_offset=resp_offset=4;width=4;
    }else if(!o->pkt[0].proof && len==(r->down?92u:148u) && captured>=12 &&
             b[0]==1+r->down && !b[1] && !b[2] && !b[3]){
        // WireGuard type 2 receiver index refers to type 1 sender index.
        kind=WG_PAIR;req_offset=4;resp_offset=8;width=4;
    }else if(captured>=20 && b[0]==r->down &&
             (b[1]==1 || b[1]==3 || (r->down && (b[1]==0x11 || b[1]==0x13))) &&
             !(b[3]&3) && 20u+256u*b[2]+b[3]==len &&
             !memcmp(b+4,"\x21\x12\xa4\x42",4)){
        // RFC 8489/8656. Only Binding and Allocate request/success pairs.
        // A TURN challenge or error cannot establish a successful allocation.
        kind=(b[1]&15)==1?BINDING:ALLOCATE;req_offset=resp_offset=8;width=12;
        if(!o->pkt[0].service)r->field=stun_field(payload,captured,len);
    }else return;
    if(!r->down){
        r->request=kind;
        return;
    }
    for(const struct record *q=o->pkt;q<o->pkt+o->n && q!=r;q++){
        if(q->request==kind && !memcmp(q->bytes+req_offset,b+resp_offset,width)){
            if(kind==BINDING || kind==ALLOCATE){
                if(q->field!=FIELD_BAD && r->field!=FIELD_BAD &&
                   (!q->field || !r->field || q->field==r->field) && !o->pkt[0].service)
                    o->pkt[0].service=q->field?q->field:r->field;
                // A correlated challenge can identify a provider, never a successful exchange.
                if(b[1]&0x10)return;
            }
            if(!o->pkt[0].proof)o->pkt[0].proof=kind;
            return;
        }
    }
}
