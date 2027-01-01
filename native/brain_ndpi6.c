// SPDX-License-Identifier: GPL-3.0-or-later
/* Lab adapter for the pinned nDPI 6.0 VM test ABI only. */
#include <dlfcn.h>
#include <ndpi_api.h>
#include "brain.h"

#define API(name) static __typeof__(&ndpi_##name) api_##name
API(init_detection_module);
API(finalize_initialization);
API(load_protocols_file);
API(exit_detection_module);
API(detection_get_sizeof_ndpi_flow_struct);
API(flow_malloc);
API(free_flow);
API(detection_process_packet);
API(get_num_protocols);
API(get_proto_name);
API(get_proto_category);
API(category_get_name);
API(protocol2name);
API(confidence_get_name);
API(revision);
API(get_api_version);

struct brain { void *lib; struct ndpi_detection_module_struct *module; };
struct inspection { struct ndpi_flow_struct flow; };

struct brain *brain_open(void) {
    struct brain *b = calloc(1, sizeof(*b));
    if (!b) return NULL;
    b->lib = dlopen("libndpi.so.6", RTLD_NOW | RTLD_LOCAL);
    if (!b->lib) { fprintf(stderr, "%s\n", dlerror()); goto fail; }
#define LOAD(name) do { \
    api_##name = (__typeof__(api_##name))dlsym(b->lib, "ndpi_" #name); \
    if (!api_##name) { fprintf(stderr,"missing ndpi_" #name "\n"); goto fail; } \
} while(0)
    LOAD(init_detection_module);
    LOAD(finalize_initialization);
    LOAD(exit_detection_module);
    LOAD(detection_get_sizeof_ndpi_flow_struct);
    LOAD(flow_malloc);
    LOAD(free_flow);
    LOAD(detection_process_packet);
    LOAD(get_num_protocols);
    LOAD(get_proto_name);
    LOAD(get_proto_category);
    LOAD(category_get_name);
    LOAD(protocol2name);
    LOAD(confidence_get_name);
    LOAD(revision);
    LOAD(get_api_version);
    unsigned size = api_detection_get_sizeof_ndpi_flow_struct();
    printf("BRAIN\t%s\tapi=%u\tflow=%u\theader=%zu\n", api_revision(), api_get_api_version(), size, sizeof(struct inspection));
    // Require the matching test headers and exact build.
    unsigned version = api_get_api_version();
    if (size != sizeof(struct inspection) || strcmp(api_revision(), "6.0.0") ||
        version != NDPI_API_VERSION) goto fail;
    b->module = api_init_detection_module(NULL, AFQ_LAB_USAGE);
    if (!b->module) goto fail;
    const char *rules = getenv("AFQ_NDPI_RULES");
    if (rules && *rules) {
        LOAD(load_protocols_file);
        if (api_load_protocols_file(b->module, rules) != 0) goto fail;
        puts("NDPI_HOSTS_LOADED");
    }
    if (api_finalize_initialization(b->module) != 0) goto fail;
    return b;
fail:
    brain_close(b);
    return NULL;
}

void brain_close(struct brain *b) {
    if (!b) return;
    if (b->module) api_exit_detection_module(b->module);
    if (b->lib) dlclose(b->lib);
    free(b);
}

void brain_catalog(struct brain *b) {
    unsigned n = api_get_num_protocols(b->module);
    for (unsigned id = 1; id < n; id++) {
        ndpi_protocol proto = {0};
        proto.proto.app_protocol = id;
        const char *name = api_get_proto_name(b->module, id);
        const char *category = api_category_get_name(b->module, api_get_proto_category(b->module, proto));
        if (name && *name) printf("CAT\t%u\t%s\t%s\n", id, name, category ? category : "Unknown");
    }
}

struct inspection *inspection_open(void) {
    struct inspection *i = api_flow_malloc(sizeof(*i));
    if (i) memset(i, 0, sizeof(*i));
    return i;
}
void inspection_close(struct inspection *i) {
    if (i) api_free_flow(&i->flow);
}

struct evidence inspect_packet(struct brain *b, struct inspection *i, const uint8_t *ip, uint16_t len, uint64_t ms) {
    ndpi_protocol p = api_detection_process_packet(b->module, &i->flow, ip, len, ms, NULL);
    struct evidence e = { .master = p.proto.master_protocol, .app = p.proto.app_protocol,
        .final = p.state == NDPI_STATE_CLASSIFIED || p.state == NDPI_STATE_MONITORING,
        .guessed = i->flow.protocol_was_guessed, .media = i->flow.flow_multimedia_types };
    api_protocol2name(b->module, p.proto, e.label, sizeof(e.label));
    const char *source = api_confidence_get_name(i->flow.confidence);
    const char *category = api_category_get_name(b->module, p.category);
    snprintf(e.source, sizeof(e.source), "%s", source ? source : "Unknown");
    snprintf(e.category, sizeof(e.category), "%s", category ? category : "Unknown");
    return e;
}
