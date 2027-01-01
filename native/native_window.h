// Adaptive native inspection. Never feed later samples into the saved join sequence.
static int adaptive_take(struct memory *m,struct opening *o,const struct packet *p,int down){
    if(!m->ceiling)return 1;
    if(!p->payload||o->closed)return 0;
    const struct record *first=o->pkt;
    if(o->n && p->ms<first->ms)return 0;
    uint64_t elapsed=o->n?p->ms-first->ms:0;
    unsigned cap=8;
    if(o->n){
        if(o->n>=6 && (first->proof==DISCOVERY || first->proof==WG_PAIR ||
           (first->proof && first->service)))o->closed=1;
        if(first->proof)cap=32;
        unsigned kind=0;
        for(unsigned i=0;i<o->n;i++){
            unsigned k=o->pkt[i].request;
            if(!k)continue;
            if(kind && kind!=k)cap=64;
            kind=k;
            if(cap<18)cap=18;
        }
        if(cap==8 && o->side[0].samples>=3 && o->side[1].samples>=3 &&
            (o->side[0].stable || o->side[1].stable))cap=18;
    }
    if(o->closed || elapsed>=5000 || o->inspected>=cap || o->inspected>=m->ceiling){
        o->closed=1;
        return 0;
    }
    sample_fields(m,o,p,down);
    // Keep the frozen first eight per direction. Late replies can still
    // corroborate a transaction whose request was captured in the opening.
    if(o->counts[down]>=8 && down && o->proto==17){
        struct record late={.len=p->original_payload?p->original_payload:p->payload,.down=1,.ms=p->ms};
        const uint8_t *bytes=p->ip+p->len-p->payload;
        memcpy(late.bytes,bytes,p->payload>64?64:p->payload);
        inspect_opening(o,&late,bytes,p->payload);
    }
    return 1;
}

