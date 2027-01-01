// SPDX-License-Identifier: GPL-3.0-or-later
// Lab Memory for already quota-filtered IPv4 openings. One owner, one LAN.
#pragma once
#include "eyes.h"
#include <stdio.h>
#define STORE_CAP 640
#define STORE_LIMIT (2u*1024*1024)
#define DEVICE_LIMIT 64
// The supervisor resolves and validates the active LAN before opening a reader.
#include <arpa/inet.h>
#include <string.h>
extern uint32_t lan_network, lan_mask, lan_router;
extern const char *lan_device;
static inline int on_lan(const unsigned char *ip){
    uint32_t addr;
    memcpy(&addr,ip,4);
    return lan_mask && (addr & lan_mask)==lan_network && addr!=lan_router &&
        addr!=lan_network && addr!=(lan_network | ~lan_mask);
}
struct record {
    uint64_t ms;
    uint16_t len;
    uint8_t down,bytes[64];
#ifdef AFQ_OPENING_DPI
    uint8_t request,proof,field,service;
#endif
};
struct tuple {uint32_t local,remote;uint16_t sport,dport;};
#ifdef AFQ_DEEP
struct field_samples {
    uint32_t reference[8];
    uint16_t samples,late,changes;
    uint8_t stable,band;
    uint64_t last,seen;
};
#endif
struct opening {
    struct tuple key;
    unsigned proto,n,counts[2],alive;
    uint64_t ended,quiet_since;
    unsigned stale;
    struct record pkt[16];
#ifdef AFQ_DEEP
    struct field_samples side[2];
    unsigned inspected,closed;
#endif
#ifdef LAB_POLICY
    uint32_t ct_id;
    char label[128];
#endif
};
struct memory {
#ifdef AFQ_DEEP
    int discovery,dirty; unsigned ceiling;
#endif
    struct opening items[STORE_CAP];
    uint16_t heads[1024],links[STORE_CAP]; // 1-based. Zero is the end of a chain.
    unsigned count,evictions,collisions;
    // Guest experiment only. Zero preserves the original eviction baseline.
    unsigned protect,expired,ended_evictions,oneway_evictions,refused,peak,stale_evictions;
    uint32_t devices[DEVICE_LIMIT];
    unsigned selected,whole_lan;
#ifdef LAB_POLICY
    unsigned written;
#endif
#ifdef LAB_RESERVE
    unsigned reserve,owned[DEVICE_LIMIT],reserved_refusals,shared_pool;
#endif
};
#ifdef LAB_MATRIX_LIFE
int forget_opening(struct memory *,const struct packet *,int);
#endif
void remember(const struct packet *,void *);
int selected_pair(const struct memory *,const struct packet *);
int snapshot(FILE *,const struct memory *,uint64_t);
int sweep(struct memory *,FILE *,uint64_t);
int select_ips(struct memory *,const char *);
void memory_checks(void);
