// SPDX-License-Identifier: GPL-3.0-or-later
// Optional feedback on a separate nonblocking socket. No packet verdicts or marks.
#include <linux/netfilter/nf_tables.h>
#include <arpa/inet.h>
#include <unistd.h>
#include <errno.h>
#include <stdlib.h>

#define QUIET_BATCH 32
struct quiet_key { uint32_t id,local,remote,sport,dport; };
static struct quiet_key waiting[2][QUIET_BATCH];
static unsigned queued[2],requested,errors,transactions,acks;
static int quiet_fd=-1;
static char quiet_names[2][32];

static void quiet_init(void){
    const char *owner=getenv("AFQ_NF_OWNER");
    if(!owner||!*owner||strlen(owner)>10||strspn(owner,"0123456789")!=strlen(owner))return;
    snprintf(quiet_names[0],32,"q6_%s",owner);
    snprintf(quiet_names[1],32,"q17_%s",owner);
    struct sockaddr_nl local={.nl_family=AF_NETLINK};
    int fd=socket(AF_NETLINK,SOCK_RAW|SOCK_NONBLOCK|SOCK_CLOEXEC,NETLINK_NETFILTER);
    if(fd<0)return;
    if(bind(fd,(void*)&local,sizeof(local))){close(fd);return;}
    quiet_fd=fd;
}
struct quiet_msg { unsigned char data[4096]; unsigned used; };
static struct nlmsghdr *message(struct quiet_msg *m,unsigned type,unsigned flags){
    struct nlmsghdr *h=(void*)(m->data+m->used);
    *h=(struct nlmsghdr){.nlmsg_len=NLMSG_LENGTH(sizeof(struct nfgenmsg)),.nlmsg_type=type,
       .nlmsg_flags=NLM_F_REQUEST|flags,.nlmsg_seq=transactions+1};
    struct nfgenmsg *g=NLMSG_DATA(h);
    *g=(struct nfgenmsg){.nfgen_family=flags?AF_INET:AF_UNSPEC,.res_id=flags?0:htons(NFNL_SUBSYS_NFTABLES)};
    m->used+=h->nlmsg_len;
    return h;
}
static struct nlattr *attr(struct quiet_msg *m,unsigned type,const void *p,unsigned n){
    struct nlattr *a=(void*)(m->data+m->used);
    a->nla_type=type;a->nla_len=NLA_HDRLEN+n;
    if(n)memcpy((unsigned char*)a+NLA_HDRLEN,p,n);
    m->used+=NLA_ALIGN(a->nla_len);
    return a;
}
static void nested_end(struct quiet_msg *m,struct nlattr *a){
    a->nla_len=m->data+m->used-(unsigned char*)a;
}
static void quiet_flush(void){
    if(quiet_fd<0)return;
    for(int i=0;i<64;i++){
        unsigned buf[256];
        int n=recv(quiet_fd,buf,sizeof(buf),MSG_DONTWAIT);
        if(n<0){if(errno!=EAGAIN&&errno!=EINTR)errors++;break;}
        if(!n)break;
        for(struct nlmsghdr *h=(void*)buf;NLMSG_OK(h,(unsigned)n);h=NLMSG_NEXT(h,n)){
            if(h->nlmsg_type!=NLMSG_ERROR||h->nlmsg_len<NLMSG_LENGTH(sizeof(struct nlmsgerr)))continue;
            int err=((struct nlmsgerr*)NLMSG_DATA(h))->error;
            if(err){if(!errors++)printf("QUIET_ERR %d\n",err);}else acks++;
        }
    }
    for(unsigned j=0;j<2;j++){
        if(!queued[j])continue;
        // One set per atomic request. At most 32 keys of 20 bytes plus nesting.
        struct quiet_msg m={0};
        message(&m,NFNL_MSG_BATCH_BEGIN,0);
        struct nlmsghdr *h=message(&m,(NFNL_SUBSYS_NFTABLES<<8)|NFT_MSG_NEWSETELEM,NLM_F_CREATE|NLM_F_ACK);
        attr(&m,NFTA_SET_ELEM_LIST_TABLE,"afq_dpi_nf",sizeof("afq_dpi_nf"));
        attr(&m,NFTA_SET_ELEM_LIST_SET,quiet_names[j],strlen(quiet_names[j])+1);
        struct nlattr *list=attr(&m,NFTA_SET_ELEM_LIST_ELEMENTS|NLA_F_NESTED,NULL,0);
        for(unsigned i=0;i<queued[j];i++){
            struct nlattr *el=attr(&m,NFTA_LIST_ELEM|NLA_F_NESTED,NULL,0);
            struct nlattr *key=attr(&m,NFTA_SET_ELEM_KEY|NLA_F_NESTED,NULL,0);
            attr(&m,NFTA_DATA_VALUE,&waiting[j][i],sizeof(struct quiet_key));
            nested_end(&m,key);nested_end(&m,el);
        }
        nested_end(&m,list);
        h->nlmsg_len=m.data+m.used-(unsigned char*)h;
        message(&m,NFNL_MSG_BATCH_END,0);
        struct sockaddr_nl kernel={.nl_family=AF_NETLINK};
        if(sendto(quiet_fd,m.data,m.used,MSG_DONTWAIT,(void*)&kernel,sizeof(kernel))!=(int)m.used)errors++;
        transactions++;queued[j]=0;
    }
}
static void quiet_done(struct ticket *s){
    if(quiet_fd<0||!s->id||s->sent)return;
    unsigned j=s->proto==17;
    if(queued[j]==QUIET_BATCH)quiet_flush();
    struct tuple k=s->key;
    waiting[j][queued[j]++]=(struct quiet_key){htonl(s->id),k.local,k.remote,htons(k.sport),htons(k.dport)};
    s->sent=1;requested++;
}
