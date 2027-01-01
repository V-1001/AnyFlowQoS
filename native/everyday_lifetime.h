// SPDX-License-Identifier: GPL-3.0-or-later
// Only verified NEW events or first-original NFLOG markers grant a short
// inspection window. Expiry removes permission. It never opens a new window.
#include <sys/time.h>
#include <sys/socket.h>
#include <linux/netlink.h>
#include <linux/netfilter/nfnetlink.h>
#include <linux/netfilter/nfnetlink_conntrack.h>

struct ticket {
    struct tuple key;
    uint32_t id;
    uint64_t at;
    unsigned char proto,started,confirmed,final,sent;
};
#ifdef AFQ_NF_FEEDBACK
#include "nf_feedback.h"
#endif
static struct ticket grants[512][4];
static unsigned starts,blocked,closed_hits,confirmed_count,overflows;
static int client_ip(uint32_t addr){
    if(openings.whole_lan)return on_lan((const unsigned char*)&addr);
    for(unsigned i=0;i<openings.selected;i++)if(openings.devices[i]==addr)return 1;
    return 0;
}
static struct ticket *ticket(struct tuple k,unsigned proto,unsigned id,uint64_t at){
    unsigned h=k.local^k.remote^((unsigned)k.sport<<16)^k.dport^proto;
    h^=h>>16;h*=0x7feb352dU;h^=h>>15;
    struct ticket *row=grants[h%512],*old=row;
    for(unsigned i=0;i<4;i++){
        if(row[i].proto==proto&&!memcmp(&row[i].key,&k,sizeof(k))){
            if(!at)return row+i;
            old=row+i;break;
        }
        if(row[i].at<old->at)old=row+i;
    }
    if(!at)return NULL;
    *old=(struct ticket){.key=k,.proto=proto,.id=id,.at=at};
    return old;
}
void confirm_lifetime(struct tuple k,unsigned proto,unsigned id,uint64_t at){
    struct ticket *s=ticket(k,proto,0,0);
    // Confirmation timestamps are rounded down to seconds by the watcher.
    if(s&&s->started&&s->id==id&&id&&at+999>=s->at&&!s->confirmed){
        s->confirmed=1;confirmed_count++;
#ifdef AFQ_NF_FEEDBACK
        quiet_done(s);
#endif
    }
}
#ifndef ROUTER_NF
static int life_fd=-1;
static const struct nlattr *find_field(const void *data,unsigned left,unsigned kind){
    const unsigned char *p=data;
    while(left>=NLA_HDRLEN){
        const struct nlattr *a=(const void*)p;
        if(a->nla_len<NLA_HDRLEN||NLA_ALIGN(a->nla_len)>left)return NULL;
        if((a->nla_type&NLA_TYPE_MASK)==kind)return a;
        p+=NLA_ALIGN(a->nla_len);left-=NLA_ALIGN(a->nla_len);
    }
    return NULL;
}
static const struct nlattr *child(const struct nlattr *a,unsigned kind){
    return a?find_field((const char*)a+NLA_HDRLEN,a->nla_len-NLA_HDRLEN,kind):NULL;
}
static unsigned number(const struct nlattr *a,unsigned n){
    if(!a||a->nla_len!=NLA_HDRLEN+n)return 0;
    const unsigned char *p=(const void*)((const char*)a+NLA_HDRLEN);
    unsigned v=0;
    while(n--)v=(v<<8)|*p++;
    return v;
}
static int subscribe_new(void){
    int fd=socket(AF_NETLINK,SOCK_RAW|SOCK_NONBLOCK|SOCK_CLOEXEC,NETLINK_NETFILTER);
    struct sockaddr_nl a={.nl_family=AF_NETLINK,.nl_groups=1U<<(NFNLGRP_CONNTRACK_NEW-1)};
    if(fd<0)return -1;
    if(bind(fd,(void*)&a,sizeof(a))){close(fd);return -1;}
    return fd;
}
static void new_event(struct nlmsghdr *h,uint64_t now){
    if(h->nlmsg_type!=((NFNL_SUBSYS_CTNETLINK<<8)|IPCTNL_MSG_CT_NEW)||
       !(h->nlmsg_flags&NLM_F_CREATE)||h->nlmsg_len<NLMSG_LENGTH(sizeof(struct nfgenmsg)))return;
    const struct nfgenmsg *g=NLMSG_DATA(h);
    if(g->nfgen_family!=AF_INET)return;
    unsigned n=h->nlmsg_len-NLMSG_LENGTH(sizeof(*g));
    const struct nlattr *o=find_field(g+1,n,CTA_TUPLE_ORIG);
    const struct nlattr *ip=child(o,CTA_TUPLE_IP),*ports=child(o,CTA_TUPLE_PROTO);
    unsigned proto=number(child(ports,CTA_PROTO_NUM),1);
    if(proto!=6&&proto!=17)return;
    struct tuple k={htonl(number(child(ip,CTA_IP_V4_SRC),4)),htonl(number(child(ip,CTA_IP_V4_DST),4)),
                    number(child(ports,CTA_PROTO_SRC_PORT),2),number(child(ports,CTA_PROTO_DST_PORT),2)};
    unsigned id=number(find_field(g+1,n,CTA_ID),4);
    if(id&&client_ip(k.local)&&k.remote&&!client_ip(k.remote)&&k.dport&&k.sport)
        ticket(k,proto,id,now);
}
static void drain_new(void){
    for(int j=0;j<128;j++){
        unsigned buf[2048];
        struct sockaddr_nl peer={0};socklen_t len=sizeof(peer);
        int n=recvfrom(life_fd,buf,sizeof(buf),MSG_DONTWAIT|MSG_TRUNC,(void*)&peer,&len);
        if(n<0&&(errno==EAGAIN||errno==EINTR))return;
        if(n<=0||n>(int)sizeof(buf)){
            memset(grants,0,sizeof(grants));overflows++;return;
        }
        if(peer.nl_pid!=0||len!=sizeof(peer))continue;
        struct timeval tv;gettimeofday(&tv,NULL);
        for(struct nlmsghdr *h=(void*)buf;NLMSG_OK(h,(unsigned)n);h=NLMSG_NEXT(h,n))
            new_event(h,tv.tv_sec*1000ULL+tv.tv_usec/1000);
    }
}
#endif
static struct ticket *admit(struct packet *p){
    if(p->family!=4||!(p->transport==6||p->transport==17))return NULL;
    uint32_t a,b;memcpy(&a,p->src.ip,4);memcpy(&b,p->dst.ip,4);
    int up=client_ip(a);
    struct tuple k={up?a:b,up?b:a,up?p->src.port:p->dst.port,up?p->dst.port:p->src.port};
    struct ticket *s=ticket(k,p->transport,0,0);
#ifdef ROUTER_NF
    unsigned id=p->scope>>63?(uint32_t)p->scope:0;
    if(p->opening&&up)s=ticket(k,p->transport,id,p->ms);
    if(!s||s->id!=id)return NULL;
#else
    if(!s)return NULL;
    p->scope=(1ULL<<63)|s->id;
#endif
    if(!s->started){
        // The packet can precede the NEW notification by one pcap batch.
        if(!up||p->ms+500<s->at||p->ms>s->at+1000)return NULL;
        s->at=p->ms;s->started=1;starts++;
        p->opening=1;
    }
    if(p->ms<s->at||p->ms-s->at>=5000)return NULL;
    return s;
}
