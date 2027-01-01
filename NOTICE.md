# AnyFlowQoS distribution notices

The [component notices](root/usr/share/anyflowqos/licenses/THIRD-PARTY.md) and individual file notices apply. The router installs the component notices under `/usr/share/anyflowqos/licenses/`. Keep the source ZIP and documentation available alongside the installer.

## Software

* Original AnyFlowQoS software defaults to [GPL-2.0-or-later](LICENSE). Individual files can specify different terms. The native recognition readers include [GPL-3.0-or-later](root/usr/share/anyflowqos/licenses/GPL-3.0.txt) components. Distribute the combined reader binaries under GPLv3 with their source. The core has no general personal-use restriction.
* The embedded cake-autorate scripts retain their [upstream license](root/usr/lib/anyflowqos/autorate/LICENCE.md). The modified script carries its change date. See the component notices for the revision and telemetry callback used for local metrics.
* This product includes software developed by the Computer Systems Engineering Group at Lawrence Berkeley Laboratory. OpenWrt supplies libpcap. The [exact build headers](third_party/libpcap/include/pcap/) and [their copyright notices, terms and disclaimers](third_party/libpcap/NOTICES.txt) accompany the source. Zig support code carries the [MIT license](root/usr/share/anyflowqos/licenses/Zig-MIT.txt).
* The readers use ntop’s nDPI 6.0 headers. The core installer omits the shared library. See [LGPLv3](root/usr/share/anyflowqos/licenses/LGPL-3.0.txt), [GPLv3](root/usr/share/anyflowqos/licenses/GPL-3.0.txt), [pinned source and reader build](README.md#build-the-release-package-maintainers-only) and [how to replace the optional library](README.md#replacing-the-optional-library).

## Optional nDPI use

The optional integration requests ntop’s non-revenue detector mode. This release offers that mode for personal use where nDPI generates neither direct nor indirect revenue. Review [ntop’s 6.0 terms](https://github.com/ntop/nDPI/blob/6.0/README.license.md) for your project before enabling it. Downloading the library yourself or checking a box does not establish eligibility. For revenue-generating projects, ntop describes an LGPL-only option and commercial licensing for additional components. This build has no separate LGPL-only selector. Contact ntop if unsure.

## Modified data and attribution

* AnyFlowQoS selected, combined and normalized application and domain records in `signatures.json` and the embedded browser catalog in `dpi-applications.js`. These derived records differ from the upstream files. The [provenance record](root/usr/share/anyflowqos/signatures.json) identifies both input revisions and checksums.
* Netify Application Signatures © 2024 eGloo Inc. [Apache License 2.0](root/usr/share/anyflowqos/licenses/Apache-2.0.txt). The Netify engine and category database are excluded. Earlier nDPI hostname matches © ntop.org and contributors carry LGPL-3.0-or-later terms. The 6.0 protocol names and identifiers identify the pinned engine. A library check can retrieve compatible additions separately.
* [DB-IP](https://db-ip.com), [Route Views](https://www.routeviews.org/) and [NRO](https://www.nro.net/) data via @ip-location-db/asn are credited under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). AnyFlowQoS normalizes organization names and encodes ranges for local lookups. See the [manifest](root/usr/share/anyflowqos/worldwide/manifest.json) and [original notices](root/usr/share/anyflowqos/licenses/THIRD-PARTY.md). Keep the visible credit links when displaying lookup results.

Project and application names identify their respective owners. No affiliation or endorsement is implied.
