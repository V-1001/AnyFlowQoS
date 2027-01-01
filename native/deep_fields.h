// SPDX-License-Identifier: GPL-3.0-or-later
// Structural comparisons only. No field values, hashes or payload leave this process.
static void sample_fields(struct memory *m,struct opening *o,const struct packet *p,int down){
    struct field_samples *s=o->side+down;
    if(!p->payload || p->ms<s->seen)return;
    uint64_t age=o->n?p->ms-o->pkt[0].ms:0;
    unsigned band=p->payload<100?1:p->payload<400?2:p->payload<1000?3:4;
    int change=s->seen && (p->ms-s->seen>=1500 || abs((int)band-s->band)>=2);
    s->seen=p->ms;
    int initial=age<10000 && o->inspected<64;
    if(!initial && (!m->discovery || (s->last && p->ms-s->last<(change?1000u:5000u))))return;
    // A field has to be observable at the start. Do not learn late-only anchors.
    const unsigned char *b=p->ip+p->len-p->payload;
    static const unsigned offsets[]={0,4,8,12,16,32,64,128};
    unsigned mask=0;
    for(unsigned i=0;i<8;i++){
        if(offsets[i]+4>p->payload)break;
        const unsigned char *x=b+offsets[i];
        uint32_t v;
        memcpy(&v,x,4);
        if(!s->samples)s->reference[i]=v;
        if(v==s->reference[i] && x[0]!=x[1] && x[2]!=x[3] && (x[0]!=x[2]||x[1]!=x[3]))
            mask|=1u<<i;
    }
    s->stable=s->samples?s->stable&mask:mask;
    s->last=p->ms;s->band=band;s->samples++;o->inspected++;
    if(!initial){s->late++;if(change)s->changes++;}
    if(s->samples==3)m->dirty=1;
}
static unsigned stable_bits(const struct field_samples *s){
    return s->samples>=3?s->stable:0;
}
static void write_fields(FILE *f,const struct opening *o){
    const struct field_samples *u=o->side,*d=u+1;
    fprintf(f,",\"deep\":{\"v\":1,\"u\":%u,\"d\":%u,\"samples\":%u,\"later\":%u,\"changes\":%u}",
        stable_bits(u),stable_bits(d),o->inspected,u->late+d->late,u->changes+d->changes);
}
#ifdef ROUTER_NF
// One write per changed batch. Only recent, bidirectional, kernel-identified openings.
int publish_fields(struct memory *m,uint64_t now){
    if(!m->dirty)return 0;
    FILE *f=fopen("fields.new","w");
    if(!f)return -1;
    unsigned n=0;
    fputs("{",f);
    for(unsigned i=0;i<m->count;i++){
        struct opening *o=m->items+i;
        if(!o->ct_id || o->ended || o->n<6 || !o->counts[0] || !o->counts[1] ||
           now<o->pkt[0].ms || now-o->pkt[0].ms>15000 || o->pkt[5].ms-o->pkt[0].ms>2000)continue;
        unsigned u=stable_bits(o->side),d=stable_bits(o->side+1);
        if(!u&&!d)continue;
        char a[16],b[16];
        inet_ntop(AF_INET,&o->key.local,a,sizeof a);
        inet_ntop(AF_INET,&o->key.remote,b,sizeof b);
        fprintf(f,"%s\"%u/%s/%s:%u>%s:%u\":[%llu,%u,%u,\"v1 o=",n++?",":"",o->ct_id,
                o->proto==6?"TCP":"UDP",a,o->key.sport,b,o->key.dport,
                (unsigned long long)o->pkt[0].ms,u,d);
        for(unsigned j=0;j<6;j++)fprintf(f,"%s%c%u",j?".":"",o->pkt[j].down?'d':'u',o->pkt[j].len);
        fputs(o->proto==6?" m=tcp\"]":"\"]",f);
    }
    fputs("}",f);
    int bad=ferror(f);
    if(fclose(f)||bad||rename("fields.new","fields.json"))return -1;
    m->dirty=0;
    return 0;
}
#endif
