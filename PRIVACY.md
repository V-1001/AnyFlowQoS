# Privacy and local storage

Anyone who can administer the router can see sensitive information about the network. Monitor only networks you are authorized to manage and tell other users what you collect. Monitor only mode still observes traffic. Use Off and stop recognition and Discovery to stop collecting through these features.

## What the app handles

* The router can inspect initial packets, hostnames, DNS, IP addresses, ports, device identifiers, timing and traffic volumes. These can reveal activity even on encrypted connections. Discovery and troubleshooting records may include traffic samples.
* The service keeps configuration in `/etc/config/anyflowqos` and persistent app data under `/etc/anyflowqos/`. This can include device groups, names, servers, notes, recorded examples, learned signatures, recognition settings and imported rules. Temporary recognition data can remain under `/var/run/anyflow-dpi/` and `/tmp/`. System logs may have their own retention policy.
* LuCI stores a copy of the Flow Library and preferences in the browser. A newer local copy can sync back when the same router address is reused. Keep administrative access on a trusted network. Sign out after use and use HTTPS for LuCI where available.

## External requests

No analytics or automatic upload of your Flow Library was identified in this version. Recognition and owner lookups run locally. External services can see connection metadata including your public IP, time and requested resource.

| Trigger | Destination and purpose |
| --- | --- |
| Install, update or repair | GitHub for release files and OpenWrt package mirrors for dependencies. Optional nDPI installation downloads pinned source from ntop through GitHub. |
| Check nDPI library or version | GitHub raw content for 6.0 stable identifiers, hostname rules and, if needed, the original comparison table. The version check queries the GitHub API. |
| Check Netify updates | Public application signatures from Netify on GitLab. The preview stays local until you save it to the router. |
| Update network owners | GitHub for the configured repository’s manifest and, when needed, the IPv4 database. Destination IPs are looked up locally. |
| Adaptive latency monitoring | Latency probes to configured reflectors while that feature runs. |
| Follow a link | Your browser contacts the selected site. |

Network owner checks are manual by default. If enabled in QoS settings, the router requests a small manifest from GitHub after startup and daily, even with traffic control off. The database download still requires your approval. Netify and nDPI checks remain manual. While Flow monitor is open, short-lived in-memory maps sample device DSCP tags and connection addresses before marking. The router also briefly samples incoming WAN IP headers and ports before restoring priority. The download sampler keeps no packet payloads and sends nothing off the router. The repository’s weekly scheduled job runs on GitHub and requests public data from the npm registry. It has no connection to your installed router.

## Keeping or removing data

1. Make a private backup before you change or remove anything. Store downloads securely. Treat JSON exports, router backups, recordings and logs as sensitive.
2. Ordinary uninstall keeps settings and the library. For deliberate removal of persistent application data, follow [the purge instructions](README.md#troubleshooting-and-removal) while still installed. This also removes learned records and local changes.
3. Close all app tabs and clear site data for the router in every browser profile you used. This signs you out. Before handing over a device, also consider logs, temporary files, exported copies, external backups and the router’s own reset procedure.

## Reporting a problem

Start with the release number, OpenWrt version, architecture, selected mode, reproduction steps and the error text. Replace hostnames, device names, addresses and identifiers with fictional examples. Keep real library files, private keys, credentials, session tokens, packet captures and full logs out of public issues.

## Software updates

**Check for AnyFlowQoS updates daily** is off by default. If enabled, the router checks after startup and about every 24 hours, including when traffic control is Off. It never automatically installs software. This option is separate from the network owner check. Each daily check or manual click on **Check for updates** requests public release metadata from the V-1001/AnyFlowQoS GitHub repository, including pre-releases. Confirming an installation checks the release again and downloads the x86-64 core installer from GitHub. GitHub and its download service see the router’s public IP address and requested resources. This feature sends no settings, saved flows or traffic samples. The release notes and last result are kept in router RAM. Opening the full release notes uses your browser.
