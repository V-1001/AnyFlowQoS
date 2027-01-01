# AnyFlowQoS licenses and credits

Unless a file specifies a different license, original AnyFlowQoS software is distributed under the GNU General Public License, version 2 or any later version. [GPL version 2](GPL-2.0.txt)

## Adaptive CAKE

The distribution includes `cake-autorate.sh`, `defaults.sh` and `lib.sh` from cake-autorate v3.2.2, revision `495038fd673a2146be08c2c4b76f77125c3c274b`. The upstream project credits lynxthecat as author and maintainer and rany2, moeller0 and richb-hanover as contributors. The scripts and upstream GPL v2 license are in `/usr/lib/anyflowqos/autorate/`. AnyFlowQoS supplies its own launcher and generated configuration. [Upstream release tree](https://github.com/lynxthecat/cake-autorate/tree/495038fd673a2146be08c2c4b76f77125c3c274b) · [Upstream license](https://github.com/lynxthecat/cake-autorate/blob/495038fd673a2146be08c2c4b76f77125c3c274b/LICENCE.md)

## IP network-owner data

The original IPv4 data comes from sapics' `@ip-location-db/asn` package. Its accompanying notices credit DB-IP for IP to ASN Lite, Route Views for IP-to-AS mapping and the Number Resource Organization for statistics. The reviewed input version is `2.3.2026061719`. The filtered directory selects organizations, merges adjacent ranges and annotates shared hosts. The worldwide build normalizes names and re-encodes ranges and names for offline lookup. The data is distributed under Creative Commons Attribution 4.0 International. [Source package](https://www.npmjs.com/package/@ip-location-db/asn) · [IP Geolocation by DB-IP](https://db-ip.com) · [Route Views](https://www.routeviews.org/) · [NRO](https://www.nro.net/) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)

The original notices accompany this file. [DB-IP notice](DBIP-LICENSE) · [Route Views notice](ROUTEVIEWS-LICENSE) · [NRO notice](NRO_LICENSE)

## Design references and platform

The Auto-prioritize rules draw on qosify. The WAN and download shaping setup draws on SQM scripts, and the connection marking and restoration design draws on QoSmate and Segalmen/openwrt-custom. [qosify](https://github.com/openwrt/qosify) · [SQM scripts](https://github.com/tohojo/sqm-scripts) · [QoSmate](https://github.com/hudra0/qosmate) · [openwrt-custom](https://github.com/Segalmen/openwrt-custom)

The application runs on OpenWrt and uses its LuCI, rpcd, ucode, nftables and Linux traffic-control interfaces. OpenWrt packages supply the kernel schedulers and system tools, including tcpdump-mini for first-packet inspection and bash and fping for Adaptive CAKE. Those packages carry their own upstream notices. [OpenWrt](https://openwrt.org/) · [LuCI](https://github.com/openwrt/luci)

## Additional components

Individual source notices apply. The recognition modules and native readers marked GPL-3.0-or-later are covered by the [GPL version 3](GPL-3.0.txt). The modified cake-autorate script adds an optional afq_sample telemetry callback. Its original license is included beside the scripts.

The reader uses [nDPI 6.0, ntop and contributors](https://github.com/ntop/nDPI/tree/6.0). See [LGPL v3](LGPL-3.0.txt) and the [upstream terms on component selection](nDPI-6.0.md). The optional personal-use integration requests the non-revenue detector mode. The readers use nDPI 6.0 headers (© 2011–2026 ntop.org). The library and use of its LGPL-covered headers are covered by the [GNU LGPL v3](LGPL-3.0.txt). The [GNU GPL v3](GPL-3.0.txt) is included alongside it. The installer contains no nDPI shared library. The shared library can be built on the router from the pinned nDPI archive. OpenWrt supplies libpcap.

The starter hostname catalog and application hints adapt the following data into application names and hostname rules. Input revisions and checksums are recorded in signatures.json. These labels identify traffic. They do not imply endorsement.

* [nDPI content matches](https://github.com/ntop/nDPI/tree/5b7105c85bf2129d6b7b18bed98c9540100894e2) © 2011–2023 ntop.org and contributors, LGPL-3.0-or-later.
* [Netify Application Signatures (deploy/netify-apps.conf)](https://gitlab.com/netify.ai/public/netify-agent/-/tree/c4907e3bf49768abcf3fb2404a959fc95759ad7f) © 2024 eGloo Inc. The application signatures carry the [Apache License 2.0](Apache-2.0.txt). AnyFlowQoS selects and normalizes domain and application records for local matching. The Netify engine and category database are not included.

The hostname module uses Zig's standard library. Zig is distributed under the [MIT license](Zig-MIT.txt). All trademarks belong to their respective owners.
