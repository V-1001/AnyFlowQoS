// One polling pass per second at most. No per-packet file or RPC access.
// Stop native sampling for the exact lifetime confirmed by the policy engine.
static void read_confirmations(struct memory *m,uint64_t now){
    FILE *f=fopen("confirmed","r");
    if(!f)return;
    char line[160];
    for(unsigned i=0;i<128 && fgets(line,sizeof line,f);i++){
        unsigned long long at;
        unsigned id,proto;
        char a[16],b[16];
        struct tuple k={0};
        if(sscanf(line,"%llu %u %u %15[0-9.] %hu %15[0-9.] %hu",&at,&id,&proto,a,&k.sport,b,&k.dport)!=7 ||
           !id || now<at || now-at>3000 || inet_pton(AF_INET,a,&k.local)!=1 || inet_pton(AF_INET,b,&k.remote)!=1)continue;
        extern void confirm_lifetime(struct tuple,unsigned,unsigned,uint64_t);
        confirm_lifetime(k,proto,id,at);
        struct opening *o=lookup(m,k,proto);
        if(o && !o->ended && o->n && o->ct_id==id && o->pkt[0].ms<=at+999 && now>=o->pkt[0].ms && now-o->pkt[0].ms<=5000)
            o->closed=1;
    }
    fclose(f);
}
void poll_confirmations(struct memory *m,uint64_t now){read_confirmations(m,now);}
