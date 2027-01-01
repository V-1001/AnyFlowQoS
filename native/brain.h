/* Offline observation only. No marking or policy API. */
#pragma once
#include <stdint.h>
#include <stddef.h>

struct brain;
struct inspection;
struct evidence {
    char label[128], source[64], category[96];
    unsigned master, app;
    int final, guessed;
    uint8_t media;
};
struct brain *brain_open(void);
void brain_close(struct brain *);
void brain_catalog(struct brain *);
struct inspection *inspection_open(void);
void inspection_close(struct inspection *);
struct evidence inspect_packet(struct brain *, struct inspection *, const uint8_t *, uint16_t, uint64_t);
