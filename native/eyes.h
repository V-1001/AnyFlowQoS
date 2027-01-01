/* libpcap is used in offline mode only. No pcap_open_live API. */
#pragma once
#include <stdint.h>
struct endpoint { uint8_t ip[16]; uint16_t port; };
struct packet {
    struct endpoint src, dst;
    uint8_t family, transport, flags;
    uint16_t len, payload, original_payload;
    const uint8_t *ip;
    uint64_t ms;
    uint32_t frame, wire;
    uint64_t scope;  /* Two VLAN IDs (tag presence included) and PPPoE session. */
#if defined(LAB_HOME) || defined(LAB_MATRIX_LIFE)
    unsigned opening;
#endif
};
struct capture_stats { unsigned frames, accepted, truncated, unsupported, skipped, reversed_time; };
typedef void (*observer)(const struct packet *, void *);
int read_offline(const char *path, observer receive, void *user, struct capture_stats *stats);
int decode_packet(int link, const uint8_t *frame, unsigned cap, struct packet *p);
// Live Ethernet only. Never relax offline or user-supplied capture validation.
#define LIVE_PREFIX 3072u
// NFLOG counts IP bytes. Include the Ethernet header on the Discovery tap.
#define DISCOVERY_PREFIX (4096u + 14u)
int decode_discovery(const uint8_t *frame,unsigned cap,struct packet *p,uint8_t *scratch);
int decode_live(const uint8_t *frame,unsigned cap,struct packet *p,uint8_t *scratch);
