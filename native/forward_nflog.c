// SPDX-License-Identifier: GPL-3.0-or-later
/* One private NFLOG group, IPv4, no global PF binding. */
#include <arpa/inet.h>
#include <errno.h>
#include <linux/netlink.h>
#include <linux/netfilter/nfnetlink_log.h>
#ifdef LAB_POLICY
#include <linux/netfilter/nfnetlink_conntrack.h>
#endif
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/time.h>
#include <endian.h>
#include "worker.h"
#include <pcap/pcap.h>
#define GROUP 751

static int configure(int fd,unsigned type,const void *value,size_t n){
    struct {
        struct nlmsghdr h;
        struct nfgenmsg g;
        struct nlattr a;
        unsigned char data[8];
    } req={
        .h={.nlmsg_type=(NFNL_SUBSYS_ULOG<<8)|NFULNL_MSG_CONFIG,
            .nlmsg_flags=NLM_F_REQUEST|NLM_F_ACK,.nlmsg_seq=type,
            .nlmsg_len=NLMSG_LENGTH(sizeof(struct nfgenmsg)+NLA_ALIGN(NLA_HDRLEN+n))},
        .g={.nfgen_family=AF_UNSPEC,.res_id=htons(GROUP)},
        .a={.nla_type=type,.nla_len=NLA_HDRLEN+n}
    };
    if(n>sizeof(req.data))return -1;
    memcpy(req.data,value,n);
    if(send(fd,&req,req.h.nlmsg_len,0)<0)return -1;
    struct {struct nlmsghdr h;struct nlmsgerr err; unsigned char rest[256];} ans;
    ssize_t size=recv(fd,&ans,sizeof(ans),0);
    if(size<(ssize_t)NLMSG_LENGTH(sizeof(ans.err))||ans.h.nlmsg_type!=NLMSG_ERROR||
       ans.h.nlmsg_seq!=type)return -1;
    if(ans.err.error){errno=-ans.err.error;return -1;}
    return 0;
}

int log_batch(unsigned batch,unsigned centiseconds){
    int fd=socket(AF_NETLINK,SOCK_RAW|SOCK_CLOEXEC,NETLINK_NETFILTER);
    struct sockaddr_nl addr={.nl_family=AF_NETLINK};
    struct timeval timeout={.tv_sec=2};
    struct nfulnl_msg_config_cmd cmd={.command=NFULNL_CFG_CMD_BIND};
    /* Per-rule snaplen still limits every copy. Older launchers stay at 2 KiB. */
    const char *limit=getenv("AFQ_NF_MAX");
    struct nfulnl_msg_config_mode mode={.copy_range=htonl(limit && !strcmp(limit,"4096") ? 4096 : 2048),.copy_mode=NFULNL_COPY_PACKET};
    uint32_t threshold=htonl(batch),delay=htonl(centiseconds);
    if(fd<0||bind(fd,(void*)&addr,sizeof(addr))||connect(fd,(void*)&addr,sizeof(addr))||
       setsockopt(fd,SOL_SOCKET,SO_RCVTIMEO,&timeout,sizeof(timeout))||
       configure(fd,NFULA_CFG_CMD,&cmd,sizeof(cmd))||
       configure(fd,NFULA_CFG_MODE,&mode,sizeof(mode))||
       configure(fd,NFULA_CFG_QTHRESH,&threshold,sizeof(threshold))||
       (centiseconds&&configure(fd,NFULA_CFG_TIMEOUT,&delay,sizeof(delay)))){
        perror("NFLOG setup");return -1;
    }
    return fd;
}
int log_open(void){return log_batch(1,0);}
#if defined(LAB_LIFETIME) || defined(LAB_POLICY)
int log_enable_ct(int fd){
    uint16_t flags=htons(NFULNL_CFG_F_CONNTRACK);
    return configure(fd,NFULA_CFG_FLAGS,&flags,sizeof(flags));
}
#endif

#ifdef LAB_POLICY
// The optional NFLOG conntrack extension supplies the kernel lifetime ID.
// Parse only that attribute. The guest does not export the rest of the tuple.
static int read_ctid(const unsigned char *p,unsigned left,uint32_t *id){
    while(left){
        const struct nlattr *a=(const void*)p;
        if(left<sizeof(*a)||a->nla_len<sizeof(*a)||NLA_ALIGN(a->nla_len)>left)return -1;
        if((a->nla_type&NLA_TYPE_MASK)==CTA_ID){
            if(*id||a->nla_len!=sizeof(*a)+sizeof(*id))return -1;
            memcpy(id,p+sizeof(*a),sizeof(*id));
            *id=ntohl(*id);
        }
        left-=NLA_ALIGN(a->nla_len);p+=NLA_ALIGN(a->nla_len);
    }
    return 0;
}
#endif

// Drain one datagram. Reject missing, truncated or ambiguous records.
int log_drain(int fd,observer receive,void *user,struct capture_stats *s,uint64_t now){
    unsigned int buf[16384];
    struct sockaddr_nl peer={0};
    socklen_t len=sizeof(peer);
    int n=recvfrom(fd,buf,sizeof(buf),MSG_DONTWAIT|MSG_TRUNC,(void*)&peer,&len);
#ifdef AFQ_NF_BURST
    if(n<0&&errno==ENOBUFS)return 2;
#endif
    if(n<0)return errno==EAGAIN?0:-1;
    if(!n||n>(int)sizeof(buf)||peer.nl_pid)return -1;
    for(struct nlmsghdr *h=(void*)buf;NLMSG_OK(h,(unsigned)n);h=NLMSG_NEXT(h,n)){
        if(NLMSG_ALIGN(h->nlmsg_len)>(unsigned)n)return -1;
        if(h->nlmsg_type==NLMSG_DONE)continue;
        if(h->nlmsg_type!=((NFNL_SUBSYS_ULOG<<8)|NFULNL_MSG_PACKET)||
           h->nlmsg_len<NLMSG_LENGTH(sizeof(struct nfgenmsg)))return -1;
        struct nfgenmsg *g=NLMSG_DATA(h);
        if(g->nfgen_family!=AF_INET||ntohs(g->res_id)!=GROUP)return -1;
        unsigned left=h->nlmsg_len-NLMSG_LENGTH(sizeof(*g)),size=0;
        const unsigned char *ip=NULL;
        uint64_t timestamp=now;
#if defined(LAB_HOME) || defined(LAB_MATRIX_LIFE)
        unsigned first=0;
#endif
#ifdef LAB_POLICY
        uint32_t ct_id=0;
#endif
        for(unsigned char *pos=(void*)(g+1);left;){
            struct nlattr *a=(void*)pos;
            if(left<sizeof(*a)||a->nla_len<sizeof(*a))return -1;
            unsigned step=NLA_ALIGN(a->nla_len);
            if(step>left)return -1;
#if defined(LAB_HOME) || defined(LAB_MATRIX_LIFE)
            if(a->nla_type==NFULA_PREFIX){
                size_t n=a->nla_len-sizeof(*a);
                const unsigned char *v=pos+sizeof(*a);
                if(n&&v[n-1]==0)n--;
                if(n==1&&v[0]=='F')first=1;
                else if(n)return -1;
            }
#endif
#ifdef LAB_POLICY
            if((a->nla_type&NLA_TYPE_MASK)==NFULA_CT &&
                read_ctid(pos+sizeof(*a),a->nla_len-sizeof(*a),&ct_id))return -1;
#endif
            if(a->nla_type==NFULA_PAYLOAD){
                if(ip)return -1;
                ip=pos+sizeof(*a);size=a->nla_len-sizeof(*a);
            }
            if(!now&&a->nla_type==NFULA_TIMESTAMP&&a->nla_len==sizeof(*a)+16){
                uint64_t fields[2];
                memcpy(fields,pos+sizeof(*a),sizeof(fields));
                timestamp=be64toh(fields[0])*1000+be64toh(fields[1])/1000;
            }
            pos+=step;left-=step;
        }
#ifdef ROUTER_NF
        ++s->frames;
        // Large offloaded segments can exceed the bounded copy size. Never
        // feed partial data into either Brain or treat it as a fatal error.
        if(!ip||size<20||size!=((unsigned)ip[2]<<8|ip[3]))continue;
        if(!timestamp){
            struct timeval tv;
            gettimeofday(&tv,NULL);
            timestamp=tv.tv_sec*1000ULL+tv.tv_usec/1000;
        }
        struct packet p={.frame=s->frames,.wire=size+14,.ms=timestamp};
        if(decode_packet(DLT_RAW,ip,size,&p)!=1)continue;
#else
        if(!ip||size<20||size!=((unsigned)ip[2]<<8|ip[3]))return -1;
        struct packet p={.frame=++s->frames,.wire=size+14,.ms=timestamp};
        if(decode_packet(DLT_RAW,ip,size,&p)!=1)return -1;
#endif
#if defined(LAB_HOME) || defined(LAB_MATRIX_LIFE)
        p.opening=first;
#endif
#ifdef LAB_POLICY
        // NFLOG raw IPv4 has no link-layer scope. Separate lifetimes in the
        // existing Worker key, leaving VLAN/PPPoE scope on other Eyes intact.
        if(ct_id)p.scope=(1ULL<<63)|ct_id;
#endif
        s->accepted++;
        receive(&p,user);
    }
    return n? -1:1;
}
#ifndef NATIVE_LAB
int log_read(int fd,struct worker *w,struct capture_stats *s,uint64_t now){
    return log_drain(fd,worker_packet,w,s,now);
}
#endif
