// SPDX-License-Identifier: GPL-3.0-or-later
// One explicit LAN selection, passive counters only. No packet injection API.
#include "worker.h"
#include "native_store.h"
#include <pcap/pcap.h>
#include <dlfcn.h>
#include <errno.h>
#include <poll.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <sys/resource.h>
#include <sys/time.h>
#include "passive_scope.h"


#define CHECK(x) do{if(!(x)){fprintf(stderr,"Worker check %d\n",__LINE__);return 1;}}while(0)
#define API(n) __typeof__(&pcap_##n) n##_fn=dlsym(lib,"pcap_" #n); CHECK(n##_fn)
static struct memory openings;
#ifdef LAB_COMPARE
#ifdef AFQ_LIVE_LABELS
#include "live_label.h"
static void note_label(const struct packet *p,const struct worker *w){
    const char *hint=worker_early_label(w);
    live_label(&openings,p,hint?hint:worker_direct_label(w),p->ms,hint!=NULL);
}
#else
// Only metadata for this private, temporary session. One line per final label.
static void note_label(const struct packet *p,const struct worker *w){
    const char *name=worker_direct_label(w);
    if(!name||!*name||p->transport!=17||strlen(name)>127||
       strspn(name,"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.-")!=strlen(name))return;
    int up=!memcmp(p->src.ip,openings.devices,4);
    const struct endpoint *a=up?&p->src:&p->dst,*b=up?&p->dst:&p->src;
    FILE *out=fopen("labels","a");
    if(!out)return;
    fprintf(out,"%u %u.%u.%u.%u:%u %s %llu\n",a->port,b->ip[0],b->ip[1],b->ip[2],b->ip[3],
        b->port,name,(unsigned long long)(p->ms/1000));
    fclose(out);
}
#endif
#endif
#include "everyday_lifetime.h"
int prefix_only;
static void process(const struct packet *in,int any,struct worker *w){
    struct packet p=*in;
    struct ticket *s=admit(&p);
    if(!s){blocked++;return;}
    if(s->confirmed||s->final){
        closed_hits++;
        // Frozen join prefixes are independent of application inspection.
        if(any && !s->confirmed && p.payload){
            prefix_only=1;remember(&p,&openings);prefix_only=0;
        }
#ifdef ROUTER_NF
        if(any && openings.written && !s->confirmed && p.payload){
            struct opening *o=&openings.items[openings.written-1];
            if(o->counts[0]>=8 && o->counts[1]>=8)quiet_done(s);
        }
#endif
        if(p.transport==6 && (p.flags&5))live_label(&openings,&p,NULL,p.ms,0);
        return;
    }
    if(any)remember(&p,&openings);
    if(w){
        worker_packet(&p,w);
        note_label(&p,w);
        if(worker_direct_label(w)){
            s->final=1;
#ifdef ROUTER_NF
            // Web has no native join sequence. Other hybrid flows keep the frozen prefix.
            if(!any||s->key.dport==443)quiet_done(s);
#endif
        }
    }
}
#ifdef ROUTER_NF
struct nf_consumer { int any; struct worker *worker; };
static void nf_packet(const struct packet *p,void *ctx){
    struct nf_consumer *c=ctx;
    if(scope_misses||!selected_pair(&openings,p))return;
    process(p,c->any,c->worker);
}
int log_enable_ct(int);
#endif
#if defined(GUEST_NF) || defined(ROUTER_NF)
#include <sys/prctl.h>
int log_batch(unsigned,unsigned);
int log_drain(int,observer,void *,struct capture_stats *,uint64_t);
#endif
static volatile sig_atomic_t stop;
static void finish(int sig){(void)sig; stop=1;}
static uint64_t mono(void){
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC,&t);
    return t.tv_sec*1000ULL+t.tv_nsec/1000000;
}
static void metrics(pcap_t *pc, int (*stats)(pcap_t *,struct pcap_stat *), struct capture_stats *s){
    struct pcap_stat ps={0};
    struct rusage ru;
    getrusage(RUSAGE_SELF,&ru);
    long long us=(ru.ru_utime.tv_sec+ru.ru_stime.tv_sec)*1000000LL+ru.ru_utime.tv_usec+ru.ru_stime.tv_usec;
    long long drops=!pc||stats(pc,&ps)?-1:(long long)ps.ps_drop;
    printf("SAMPLE %llu %lld %ld %u %u %lld %u\n",(unsigned long long)mono(),us,ru.ru_maxrss,s->frames,s->accepted,drops,openings.count);
    FILE *f=fopen("/proc/stat","r");
    char line[512],cpu[24];
    if(!f)return;
    while(fgets(line,sizeof(line),f)){
        unsigned long long u,n,k,i,w,h,q,b;
        if(sscanf(line,"%23s %llu %llu %llu %llu %llu %llu %llu %llu",cpu,&u,&n,&k,&i,&w,&h,&q,&b)!=9)break;
        if(!strncmp(cpu,"cpu",3)&&cpu[3])printf("CORE %s %llu %llu\n",cpu,u+n+k+h+q+b,i+w);
    }
    fclose(f);
    fflush(stdout);
}
#ifdef ROUTER_NF
#include "nf_burst.h"
#endif
uint32_t lan_network, lan_mask, lan_router;
const char *lan_device;
#if defined(AFQ_OPENING_DPI) && !defined(ROUTER_NF)
#include <linux/filter.h>
#include <linux/if_packet.h>
#include <linux/if_ether.h>
#include <net/if.h>
#include <arpa/inet.h>
// A short read-only sample ahead of ingress ctinfo. Deliver only the IP
// header and ports, never application data. Skip options and extensions.
static long long wan_clock(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC,&t);
    return (long long)t.tv_sec*1000+t.tv_nsec/1000000;
}
static int wan_sample(const char *dev) {
    struct sockaddr_ll addr={.sll_family=AF_PACKET,.sll_protocol=htons(ETH_P_ALL),.sll_ifindex=(int)if_nametoindex(dev)};
    if(!addr.sll_ifindex)return 1;
    struct sock_filter rules[]={
        BPF_STMT(BPF_LD|BPF_B|BPF_ABS,SKF_AD_OFF+SKF_AD_PKTTYPE),
        BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K,PACKET_HOST,0,10),
        BPF_STMT(BPF_LD|BPF_H|BPF_ABS,SKF_AD_OFF+SKF_AD_PROTOCOL),
        BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K,ETH_P_IP,1,0),
        BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K,ETH_P_IPV6,4,7),
        BPF_STMT(BPF_LD|BPF_B|BPF_ABS,0),
        BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K,0x45,0,5),
        BPF_STMT(BPF_LD|BPF_B|BPF_ABS,9),
        BPF_JUMP(BPF_JMP|BPF_JA,1,0,0),
        BPF_STMT(BPF_LD|BPF_B|BPF_ABS,6),
        BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K,6,2,0),
        BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K,17,1,0),
        BPF_STMT(BPF_RET|BPF_K,0),
        BPF_STMT(BPF_LD|BPF_B|BPF_ABS,0),
        BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K,0x45,0,3),
        BPF_STMT(BPF_LD|BPF_H|BPF_ABS,6),
        BPF_JUMP(BPF_JMP|BPF_JSET|BPF_K,0x1fff,0,2),
        BPF_STMT(BPF_RET|BPF_K,0),
        BPF_STMT(BPF_RET|BPF_K,44),
        BPF_STMT(BPF_RET|BPF_K,24)
    };
    struct sock_fprog prog={sizeof(rules)/sizeof(*rules),rules};
    int fd=socket(AF_PACKET,SOCK_DGRAM|SOCK_NONBLOCK|SOCK_CLOEXEC,0);
    if(fd<0)return 1;
    if(setsockopt(fd,SOL_SOCKET,SO_ATTACH_FILTER,&prog,sizeof prog)||bind(fd,(void*)&addr,sizeof addr)){close(fd);return 1;}
    long long end=wan_clock()+120;
    struct pollfd p={fd,POLLIN,0};
    for(int i=0;i<384;i++){
        int left=(int)(end-wan_clock());
        if(left<=0 || poll(&p,1,left)<=0)break;
        unsigned char b[44];
        int n=recv(fd,b,sizeof b,0);
        if(n!=24 && n!=44)continue;
        int v6=n==44, af=v6?AF_INET6:AF_INET, h=n-4;
        if((b[0]>>4)!=(v6?6:4))continue;
        char a[INET6_ADDRSTRLEN],z[INET6_ADDRSTRLEN];
        if(!inet_ntop(af,b+(v6?8:12),a,sizeof a)||!inet_ntop(af,b+(v6?24:16),z,sizeof z))continue;
        printf("%s %s:%u %s:%u %u\n",b[v6?6:9]==6?"tcp":"udp",a,(unsigned)(b[h]*256+b[h+1]),z,(unsigned)(b[h+2]*256+b[h+3]),(unsigned)(v6?((b[0]&15)<<2)|(b[1]>>6):b[1]>>2));
    }
    close(fd);
    return 0;
}
#endif

int main(int argc,char **argv){
#if defined(AFQ_OPENING_DPI) && !defined(ROUTER_NF)
    if(argc==3 && !strcmp(argv[1],"--wan-dscp"))return wan_sample(argv[2]);
#endif
    lan_device=getenv("AFQ_LAN");
    const char *addr=getenv("AFQ_ROUTER"), *bits=getenv("AFQ_BITS");
    CHECK(lan_device && *lan_device && addr && bits && inet_pton(AF_INET,addr,&lan_router)==1);
    int prefix=atoi(bits);
    CHECK(prefix>=8 && prefix<=30);
    lan_mask=htonl(UINT32_MAX << (32-prefix));
    lan_network=lan_router & lan_mask;
    CHECK(getenv("AFQ_SCOPE_MACS") && *getenv("AFQ_SCOPE_MACS"));
    CHECK(argc==8);
    int seconds=atoi(argv[1]),instant=!strcmp(argv[2],"immediate");
    int any=!strcmp(argv[3],"anyflow")||!strcmp(argv[3],"both");
    int nd=!strcmp(argv[3],"ndpi")||!strcmp(argv[3],"both");
    struct limits limits={atoi(argv[4]),atoi(argv[5]),atoi(argv[6]),0};
    int copy=!strcmp(argv[2],"copy"),bpf=0,nf=0;
#ifdef ROUTER_NF
    nf=!strcmp(argv[2],"nf");
    // Managed sessions pass verified device bindings, or an explicit LAN.
    CHECK(nf);
#endif


    const char *recording=getenv("AFQ_DISCOVERY");
    int deep=recording && !strcmp(recording,"1") && (instant || !strcmp(argv[2],"buffered"));
    CHECK((any||nd)&&(instant||copy||bpf||nf||!strcmp(argv[2],"buffered"))&&seconds>0&&seconds<=(deep?600:480));
#ifdef FIELD_WINDOW
    CHECK(limits.packets==8&&limits.deadline_ms==2000&&limits.max_flows==512&&seconds<=180);
#else
    CHECK(limits.max_flows<=64);
    if(deep){
        limits.packets=64;
        limits.deadline_ms=10000;
#ifdef AFQ_DEEP
        openings.discovery=1;
#endif
    }else {
        CHECK((nf || copy) && ((limits.packets<=16 && limits.deadline_ms<=5000) || ((limits.packets==32 || limits.packets==64) && limits.deadline_ms==5000)));
        if(limits.packets>16)openings.ceiling=limits.packets;
    }
#endif
    const char *scope=getenv("AFQ_SCOPE_MACS");
    if(!strcmp(argv[7],"lan")){
        // A dynamically assigned LAN address joins automatically.
        // Never infer this mode from an empty list or a missing MAC.
        CHECK(scope&&!strcmp(scope,"lan")&&(nf||copy||instant||!strcmp(argv[2],"buffered")));
        openings.whole_lan=1;
    }else{
        CHECK(select_ips(&openings,argv[7])==0);
        CHECK(scope_init(&openings,scope) && scope_current());
    }
    alarm(seconds+15);
    signal(SIGTERM,finish);signal(SIGINT,finish);signal(SIGHUP,finish);
    struct brain *brain=nd?brain_open():NULL;
    CHECK(!nd||brain);
    struct worker *worker=nd?worker_new(brain,limits):NULL;
#ifdef AFQ_SELECTIVE
    const char *automatic=getenv("AFQ_SELECTIVE");
    if(nf && automatic && !strcmp(automatic,"1"))worker_selective(worker);
#endif
    CHECK(!nd||worker);
    pcap_t *pc=NULL;
    struct pollfd fd[3]={{-1,POLLIN,0},{0,POLLIN,0},{-1,POLLIN,0}};
#ifndef ROUTER_NF
    life_fd=subscribe_new();
    CHECK(life_fd>=0);
    fd[2].fd=life_fd;
#endif
#ifdef ROUTER_NF
    __typeof__(&pcap_stats) stats_fn=NULL;
    struct nf_consumer consumer={any,worker};
    quiet_init();
    fd[0].fd=log_batch(4,2);
    CHECK(fd[0].fd>=0);
    printf("NF_BUFFER %d\n",receive_capacity(fd[0].fd));
    CHECK(fd[0].fd>=0 && !log_enable_ct(fd[0].fd));
#else
    void *lib=dlopen("libpcap.so.1",RTLD_NOW|RTLD_LOCAL);
    CHECK(lib);
    API(create);API(set_snaplen);API(set_timeout);API(set_promisc);API(activate);
    API(compile);API(setfilter);API(freecode);API(datalink);API(setnonblock);
    API(get_selectable_fd);API(next_ex);API(stats);API(close);
    char error[PCAP_ERRBUF_SIZE],filter[2*70*DEVICE_LIMIT+720],sources[70*DEVICE_LIMIT],destinations[70*DEVICE_LIMIT];
    CHECK(scope_filter(sources,sizeof(sources),"src",argv[7],copy));
    CHECK(scope_filter(destinations,sizeof(destinations),"dst",argv[7],copy));

    {
    pc=create_fn(copy?"afqfp0":lan_device,error);
    CHECK(pc&&set_snaplen_fn(pc,deep?DISCOVERY_PREFIX:LIVE_PREFIX)==0&&set_timeout_fn(pc,100)==0&&set_promisc_fn(pc,0)==0);
    if(instant){API(set_immediate_mode);CHECK(!set_immediate_mode_fn(pc,1));}
    CHECK(activate_fn(pc)==0&&datalink_fn(pc)==DLT_EN10MB);
    // Exclude only the remote end. The selected PC itself uses private space.
#define SKIP_NETS(D) D " net 0.0.0.0/8 or " D " net 10.0.0.0/8 or " D " net 127.0.0.0/8 or " D " net 169.254.0.0/16 or " D " net 172.16.0.0/12 or " D " net 192.168.0.0/16 or " D " net 224.0.0.0/3"
    int flen=snprintf(filter,sizeof(filter),
        "ip and (udp or tcp) and not tcp port 22 and "
        "(((%s) and not (dst port 53 or dst port 123 or " SKIP_NETS("dst") ")) or "
        "((%s) and not (src port 53 or src port 123 or " SKIP_NETS("src") ")))",sources,destinations);
    CHECK(flen>0&&(size_t)flen<sizeof(filter));
    struct bpf_program prog;
    CHECK(!compile_fn(pc,&prog,filter,1,PCAP_NETMASK_UNKNOWN)&&!setfilter_fn(pc,&prog));
    freecode_fn(&prog);
    CHECK(!setnonblock_fn(pc,1,error));
    fd[0].fd=get_selectable_fd_fn(pc);
    }
    CHECK(fd[0].fd>=0);

#endif
    struct capture_stats s={0};
    unsigned prefixes=0;
    uint64_t start=mono(),next=start,heartbeat=start;
    puts("READY");

    unsigned frame_limit=deep?UINT32_MAX:1000000u;
    while(!stop&&s.frames<frame_limit){
        uint64_t now=mono();
        if(now-start>=1000ULL*seconds||now-heartbeat>6500)break;
        if(now>=next){
            if(!scope_current()){puts("SCOPE_CHANGED");break;}
            metrics(pc,stats_fn,&s);next=now+1000;
#ifdef AFQ_DEEP
            if(any){
                extern void poll_confirmations(struct memory *,uint64_t);
                struct timeval wall;gettimeofday(&wall,NULL);
                poll_confirmations(&openings,wall.tv_sec*1000ULL+wall.tv_usec/1000);
            }
#ifdef ROUTER_NF
            if(any && openings.dirty){
                struct timeval tv;gettimeofday(&tv,NULL);
                extern int publish_fields(struct memory *,uint64_t);
                if(publish_fields(&openings,tv.tv_sec*1000ULL+tv.tv_usec/1000))
                    fprintf(stderr,"Field summary unavailable\n");
            }
#endif
#endif
            if(worker){struct timeval t;gettimeofday(&t,NULL);worker_tick(worker,t.tv_sec*1000ULL+t.tv_usec/1000);}
        }
#ifdef ROUTER_NF
        quiet_flush();
#endif
        int rc=poll(fd,3,250);
        if(rc<0&&errno==EINTR)continue;
#ifdef ROUTER_NF
        CHECK(rc>=0 && !nf_ready(fd[0].fd,fd[0].revents));
#else
        CHECK(rc>=0&&!(fd[0].revents&(POLLERR|POLLHUP|POLLNVAL)));
#endif
        if(fd[1].revents){
            char cmd[32];ssize_t n=read(0,cmd,sizeof(cmd));
            if(n<=0||memchr(cmd,'!',n))break;
            heartbeat=mono();
        }
#ifndef ROUTER_NF
        if(fd[2].revents || fd[0].revents)drain_new();
#endif
        if(!(fd[0].revents&POLLIN))continue;
#ifdef ROUTER_NF
        CHECK(!nf_read_batch(fd[0].fd,&consumer,&s));
#else

        for(int j=0;j<128&&s.frames<frame_limit;j++){
            struct pcap_pkthdr *hdr;const unsigned char *data;
            int r=next_ex_fn(pc,&hdr,&data);CHECK(r>=0);
            if(!r)break;
            if(scope_misses)continue;
            struct packet p={.frame=++s.frames,.wire=hdr->len,.ms=hdr->ts.tv_sec*1000ULL+hdr->ts.tv_usec/1000};
            static unsigned char scratch[DISCOVERY_PREFIX];
            int status=deep?decode_discovery(data,hdr->caplen,&p,scratch):decode_live(data,hdr->caplen,&p,scratch);
            if(status!=1){if(status==-2)s.truncated++;else s.unsupported++;continue;}
            if(!selected_pair(&openings,&p))continue;
            if(p.original_payload)prefixes++;
            s.accepted++;
            process(&p,any,worker);
        }
#endif
    }
    metrics(pc,stats_fn,&s);
#ifdef ROUTER_NF
    quiet_flush();
    printf("QUIET %u %u %u %u\n",requested,transactions,acks,errors);
    if(quiet_fd>=0)close(quiet_fd);
    close(fd[0].fd);
#else
    if(pc)close_fn(pc);else close(fd[0].fd);
    dlclose(lib);
#endif
    printf("LIFE %u %u %u %u %u\n",starts,blocked,closed_hits,confirmed_count,overflows);
    printf("PREFIX %u\n",prefixes);
    if(worker){worker_end(worker,0,&s,1);brain_close(brain);}
    if(any){
        FILE *out=fopen("prefix.json","wx");
        CHECK(out&&snapshot(out,&openings,time(NULL))==0&&!fclose(out));
    }
    puts(s.frames>=frame_limit?"END limit":stop?"END signal":mono()-start>=1000ULL*seconds?"END duration":"END stopped");
    return 0;
}
