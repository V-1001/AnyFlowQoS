# Where the ideas came from

AnyFlowQoS brings several OpenWrt approaches together in LuCI. The aim is to let you see which connection earned priority, find out why and change the decision on your own router.

## From packet size to a decision you can check

[OpenWrt’s qosify](https://github.com/openwrt/qosify/tree/143d71d2479176ad5fdb0f9ce191affa2dc9640d) deserves particular credit. Its [eBPF classifier](https://github.com/openwrt/qosify/blob/143d71d2479176ad5fdb0f9ce191affa2dc9640d/qosify-bpf.c#L317) runs in the kernel. It can favor small packets using a running average and hold a busy connection in a bulk class when its packet rate crosses a threshold. We tested the original packet-size and bulk checks with synthetic traffic when designing Auto-prioritize.

RC4 implements its own behavior rules in the [connection watcher](root/usr/lib/anyflowqos/recognize.uc). It samples the router’s connection counters. You do not need to install qosify or load its eBPF classifier.

* **During a match**, frequent small UDP packets can be a useful clue. AnyFlowQoS looks for traffic in both directions over several samples. It checks the data rate and can skip UDP ports 80 and 443, often used for QUIC. The initial check also rules out streams above 1.5 Mbps in either direction. These checks help keep a sustained upload from qualifying as a game just because the replies are small.
* **During a game update**, a launcher might split a download over several connections. AnyFlowQoS measures throughput in Mbps. When parallel detection is enabled, it can combine eligible streams from the same device going to the same IPv4 server subnet (/24) and port, using the same protocol and dominant direction. Each stream still has its own timing checks.
* **When the guess is wrong**, inspect the connection, save a more specific match and choose its group. An application name alone cannot tell you whether you’re in a match, in a lobby or downloading the next patch.

These are design choices with trade-offs. Waiting for several samples can delay classification. Short sessions can end before a decision. A useful test is to start a large transfer during a call, then check whether the call stays clear and the transfer picks up again when you hang up.

**One concrete example.** At 60 packets a second, an exchange of small packets in both directions may be a game or a call. A camera uploading 5 Mbps with tiny replies fails the initial rate check. You can still create an explicit rule if the automatic decision is wrong.

## How priority works in both directions

| Project | What we learned or used | What that means in AnyFlowQoS |
| --- | --- | --- |
| [SQM scripts](https://github.com/tohojo/sqm-scripts) and [CAKE](https://www.bufferbloat.net/projects/codel/wiki/Cake/) | Shaping uploads on the WAN and redirecting downloads through a virtual interface so they can queue too. | You set separate rates and link overhead in LuCI. With CAKE, fairness between devices helps keep one busy client from dominating a direction. |
| [QoSmate](https://github.com/hudra0/qosmate) and [Segalmen/openwrt-custom](https://github.com/Segalmen/openwrt-custom/tree/8c428b6288fe617f695870a6aed406e4679fe19e) | Remembering a priority mark on a tracked connection and restoring it on returning traffic. | A saved rule can put replies into the intended download lane even if the server sends no priority markings. |
| [dlakelan’s SimpleHFSCgamerscript](https://github.com/dlakelan/routerperf/blob/master/SimpleHFSCgamerscript.sh) and QoSmate | A dedicated real-time class for game traffic and a mix of queue types. | The Hybrid shaping engine gives games and voice separate lanes. Custom lets you choose how the lanes share capacity. The [shaping scripts](root/usr/lib/anyflowqos/shape.sh) implement this layout. |
| [cake-autorate](https://github.com/lynxthecat/cake-autorate/tree/495038fd673a2146be08c2c4b76f77125c3c274b) by lynxthecat and contributors | RC4 includes scripts from version 3.2.2. We added a local sampling callback to the main script. | Adaptive CAKE can adjust rates as the link changes. AnyFlowQoS supplies the controls, configuration and local monitoring. Fixed rates remain available. |

## Seeing and recognizing traffic

[OpenWrt](https://openwrt.org/), [LuCI](https://github.com/openwrt/luci) and [firewall4](https://github.com/openwrt/firewall4) provide the platform. We studied [simonchen’s connection viewer](https://github.com/simonchen/luci-app-conntrack) and [jow’s nlbwmon](https://github.com/jow-/nlbwmon) as references for presenting connections and accounting for traffic. AnyFlowQoS connects the live row to a saved flow, its matching evidence and the chosen traffic group.

* **AnyFlowDPI** uses local evidence including saved servers and patterns in the first packets exchanged when a connection starts. The library lets you keep those observations across sessions.
* **[ntop’s nDPI](https://github.com/ntop/nDPI/tree/6.0)** provides additional protocol and application recognition in Hybrid mode. The optional library builds on the router. We also studied [nDPId](https://github.com/utoni/nDPId) as a reference for organizing inspection work. The RC4 readers limit how many opening packets they inspect.
* **[Netify](https://gitlab.com/netify.ai/public/netify-agent/-/tree/c4907e3bf49768abcf3fb2404a959fc95759ad7f)** by eGloo and [earlier nDPI hostname matches](https://github.com/ntop/nDPI/tree/5b7105c85bf2129d6b7b18bed98c9540100894e2) supply application names and domains for the starter catalog. We selected and normalized records for local matching. RC4 includes no Netify engine.
* **[DB-IP](https://db-ip.com), [Route Views](https://www.routeviews.org/) and [NRO](https://www.nro.net/)** supply network-owner data through [ip-location-db](https://www.npmjs.com/package/@ip-location-db/asn). We normalize names and encode IPv4 ranges for local lookups. A hosting company can serve many unrelated apps, so treat its name as a clue.

[Licenses and modification notices](NOTICE.md) · [Component credits](root/usr/share/anyflowqos/licenses/THIRD-PARTY.md) · [Back to the guide](README.md)

## Development assistance

**Claude** (Anthropic) and **ChatGPT and Codex** (OpenAI) assisted with development. Codex also helped test the OpenWrt builds and prepare the illustrated guide. The project maintainer guided the design, chose which changes to include and is responsible for release decisions.
