// SPDX-License-Identifier: GPL-3.0-or-later
#include "eyes.h"
#include <dlfcn.h>
#include <pcap/pcap.h>
#include <stdio.h>
#include <string.h>

static unsigned be16(const uint8_t *p) { return ((unsigned)p[0] << 8) | p[1]; }

/* Reject ambiguous encapsulations rather than guessing the inner conversation. */
int decode_packet(int link, const uint8_t *frame, unsigned cap, struct packet *p) {
    unsigned off = 0, ether = 0;
    switch (link) {
    case DLT_EN10MB: off = 14; break;
    case DLT_LINUX_SLL: off = 16; break;
    case DLT_LINUX_SLL2: off = 20; break;
    case DLT_RAW: case DLT_IPV4: case DLT_IPV6: break;
    default: return -1;
    }
    if (cap <= off) return -2;
    if (off) {
        ether = be16(frame + (link == DLT_LINUX_SLL2 ? 0 : off-2));
        unsigned depth = 0;
        while (ether == 0x8100 || ether == 0x88a8) {
            if (++depth > 2) return -1;
            if (cap-off < 4) return -2;
            p->scope = (p->scope << 14) | (ether == 0x8100 ? 0x1000 : 0x2000) | (be16(frame+off) & 0xfff);
            ether = be16(frame+off+2);
            off += 4;
        }
        p->scope <<= 17;
        if (ether == 0x8864) {
            if (cap-off < 8) return -2;
            unsigned plen = be16(frame+off+4), proto = be16(frame+off+6);
            if (frame[off] != 0x11 || frame[off+1] != 0 || plen < 3) return -1;
            if (plen > cap-off-6) return -2;
            if (proto != 0x21 && proto != 0x57) return -1;
            p->scope |= 0x10000 | be16(frame+off+2);
            cap = off+6+plen;
            off += 8;
            ether = proto == 0x21 ? 0x0800 : 0x86dd;
        }
        if (ether != 0x0800 && ether != 0x86dd) return 0;
    }
    if (cap <= off) return -2;
    const uint8_t *ip = p->ip = frame + off;
    cap -= off;
    unsigned len, ihl;
    p->family = ip[0] >> 4;
    if (p->family == 4 && ether != 0x86dd) {
        if (cap < 20) return -2;
        ihl = (ip[0] & 15u)*4;
        len = be16(ip+2);
        if (ihl < 20 || len < ihl || (be16(ip+6) & 0x3fff)) return -1;
        p->transport = ip[9];
        memcpy(p->src.ip,ip+12,4);
        memcpy(p->dst.ip,ip+16,4);
    } else if (p->family == 6 && ether != 0x0800) {
        if (cap < 40) return -2;
        ihl = 40;
        len = ihl + be16(ip+4);
        p->transport = ip[6];
        if (len > 65535 || !be16(ip+4)) return -1;
        if (p->transport != 6 && p->transport != 17 && p->transport != 58) return -1;
        memcpy(p->src.ip,ip+8,16);
        memcpy(p->dst.ip,ip+24,16);
    } else return -1;
    if (cap < len) return -2;
    const uint8_t *l4 = ip+ihl;
    unsigned n = len-ihl;
    if (p->transport == 17) {
        if (n < 8 || be16(l4+4) != n) return -1;
        p->payload = n-8;
    } else if (p->transport == 6) {
        if (n < 20) return -1;
        unsigned h = (l4[12] >> 4)*4;
        if (h < 20 || h > n) return -1;
        p->flags = l4[13];
        p->payload = n-h;
    } else return 0;
    p->len = len;
    p->src.port = be16(l4);
    p->dst.port = be16(l4+2);
    return 1;
}

static int decode_bounded(const uint8_t *frame,unsigned cap,struct packet *p,uint8_t *scratch,unsigned prefix){
    if(cap>p->wire||cap>prefix)return -2;
    int rc=decode_packet(DLT_EN10MB,frame,cap,p);
    // Recover only known snap-length cuts. Require plain IPv4 TCP with a
    // complete header, no fragments and wire length corroborating the IP size.
    if(rc!=-2||cap<prefix||cap>=p->wire||be16(frame+12)!=0x0800||
       frame[14]!=0x45||frame[23]!=6||(be16(frame+20)&0x3fff))return rc;
    unsigned len=be16(frame+16);
    if(len+14>p->wire||len+14<=cap)return -2;
    memcpy(scratch,frame,prefix);
    scratch[16]=(prefix-14)>>8;
    scratch[17]=(prefix-14)&255;
    // Only the bounded, private copy goes to nDPI. Retain the real length
    // for opening signatures. Never pass an out-of-bounds length to a Brain.
    rc=decode_packet(DLT_EN10MB,scratch,prefix,p);
    if(rc==1)p->original_payload=p->payload+(len+14-prefix);
    return rc;
}
int decode_live(const uint8_t *frame,unsigned cap,struct packet *p,uint8_t *scratch){
    return decode_bounded(frame,cap,p,scratch,LIVE_PREFIX);
}
int decode_discovery(const uint8_t *frame,unsigned cap,struct packet *p,uint8_t *scratch){
    return decode_bounded(frame,cap,p,scratch,DISCOVERY_PREFIX);
}

int read_offline(const char *path, observer receive, void *user, struct capture_stats *stats) {
    void *lib = dlopen("libpcap.so.1", RTLD_NOW|RTLD_LOCAL);
    if (!lib) { fprintf(stderr,"%s\n",dlerror()); return -1; }
#define LOAD(name) __typeof__(&pcap_##name) api_##name = (__typeof__(&pcap_##name))dlsym(lib, "pcap_" #name); \
    if (!api_##name) { dlclose(lib); return -1; }
    LOAD(open_offline)
    LOAD(next_ex)
    LOAD(datalink)
    LOAD(close)
    char err[PCAP_ERRBUF_SIZE] = {0};
    pcap_t *file = api_open_offline(path,err);
    if (!file) { fprintf(stderr,"Unreadable offline capture\n"); dlclose(lib); return -1; }
    int link = api_datalink(file), rc;
    struct pcap_pkthdr *header;
    const uint8_t *bytes;
    uint64_t last = 0;
    while ((rc = api_next_ex(file, &header, &bytes)) == 1) {
        if (stats->frames >= 1000000) { rc = -1; break; }
        struct packet p = {.frame=++stats->frames, .wire=header->len};
        if (header->ts.tv_sec < 0 || header->ts.tv_usec < 0 || header->ts.tv_usec >= 1000000) {
            stats->unsupported++;
            continue;
        }
        p.ms = (uint64_t)header->ts.tv_sec*1000 + header->ts.tv_usec/1000;
        if (p.ms < last) stats->reversed_time++;
        last = p.ms;
        int state = decode_packet(link,bytes,header->caplen,&p);
        if (state == 1) {
            stats->accepted++;
            receive(&p,user);
        } else if (state == -2) stats->truncated++;
        else if (state == -1) stats->unsupported++;
        else stats->skipped++;
    }
    api_close(file);
    dlclose(lib);
    return rc == PCAP_ERROR_BREAK ? 0 : -1;
}
