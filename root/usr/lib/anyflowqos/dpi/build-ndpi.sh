#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Run in a private staging directory. No externally supplied compiler options.
set -eu
echo 'e5728ce844084ee0cbcda56ec18659c7c3841b065157a66ecfd11fbca4323d0d  ndpi.zip' | sha256sum -c -
unzip -q ndpi.zip 'nDPI-6.0/src/include/*' 'nDPI-6.0/src/lib/*'
cd nDPI-6.0
sed -e 's/@NDPI_MAJOR@/6/g' -e 's/@NDPI_MINOR@/0/g' -e 's/@NDPI_PATCH@/0/g' -e 's/@NDPI_API_VERSION@/63742/g' src/include/ndpi_define.h.in >src/include/ndpi_define.h
cat >src/include/ndpi_config.h <<'EOF'
#define NDPI_GIT_RELEASE "6.0.0"
#define NDPI_GIT_DATE "2026-08-28"
#define NDPI_MAJOR_RELEASE "6"
#define NDPI_MINOR_RELEASE "0"
#define NDPI_PATCH_LEVEL "0"
#define PACKAGE_VERSION "6.0.0"
#define HAVE_PTHREAD_SETAFFINITY_NP 1
#define HAVE_NETINET_IN_H 1
#define HAVE_STDINT_H 1
#define HAVE_STDLIB_H 1
#define HAVE_STRING_H 1
#define HAVE_UNISTD_H 1
#define HAVE_MATH_H 1
#define HAVE_FLOAT_H 1
EOF
echo BUILD_START
cat /proc/uptime
df -k .
set -- src/lib/*.c src/lib/protocols/*.c src/lib/third_party/src/*.c src/lib/third_party/src/hll/*.c
echo "Building $# units"
gcc -std=gnu11 -Os -pipe -D_DEFAULT_SOURCE=1 -D_GNU_SOURCE=1 -fPIC -shared -s -Wl,-soname,libndpi.so.6 -Wl,-z,defs -DNDPI_LIB_COMPILATION -DPIC -DCROARING_COMPILER_SUPPORTS_AVX512=0 -Isrc/lib -Isrc/include -Isrc/lib/third_party/include -Wno-address-of-packed-member -Wfatal-errors "$@" -o ../libndpi.so.6 -lm
cat /proc/uptime
cat >check.c <<'EOF'
#include <ndpi_api.h>
#include <string.h>
#include <stdio.h>
int main(void) {
    if(strcmp(ndpi_revision(),"6.0.0") || ndpi_get_api_version()!=63742 ||
       ndpi_detection_get_sizeof_ndpi_flow_struct()!=1336) return 1;
    struct ndpi_detection_module_struct *m=ndpi_init_detection_module(NULL,NDPI_LICENSE_NOT_FOR_PROFIT_LGPL);
    if (!m || ndpi_finalize_initialization(m)) return 2;
    printf("Ready %s, API %u, protocols %u\n",ndpi_revision(),ndpi_get_api_version(),ndpi_get_num_protocols(m));
    ndpi_exit_detection_module(m);
    return 0;
}
EOF
gcc -Isrc/include -Isrc/lib/third_party/include -D_GNU_SOURCE=1 check.c ../libndpi.so.6 -o verify
LD_LIBRARY_PATH=.. ./verify >verify.log 2>&1
cat verify.log
if grep -q 'incompatible license' verify.log; then exit 1; fi
echo PASS_NATIVE
