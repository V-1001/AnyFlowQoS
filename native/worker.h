#pragma once
#include "eyes.h"
#include "brain.h"

struct limits { unsigned packets, deadline_ms, max_flows, copy_per_direction; };
int replay(const char *path, unsigned sample, struct brain *b, struct limits limits);
struct worker;
#ifdef AFQ_SELECTIVE
void worker_selective(struct worker *);
#endif
struct worker *worker_new(struct brain *b, struct limits limits);
void worker_packet(const struct packet *p, void *ctx);
#ifdef LAB_POLICY
const char *worker_direct_label(const struct worker *);
#ifdef AFQ_LIVE_LABELS
const char *worker_early_label(const struct worker *);
#endif
#endif
void worker_tick(struct worker *w, uint64_t now);
int worker_wait_ms(const struct worker *w, uint64_t now);
void worker_end(struct worker *w, unsigned sample, struct capture_stats *s, int emit);
