# AnyFlowQoS for OpenWrt · RC8 Pre-release

**Give the match priority while the patch downloads.**

AnyFlowQoS brings live connection tracking, application recognition and traffic shaping into one LuCI page. See what each device is doing, save the connections you care about and decide how they should share your upload and download bandwidth.

[**Install**](#install) · [**Start here after installing**](#first-use) · [Two quick examples](#two-quick-examples) · [**Update**](#updating-the-core) · [**Uninstall**](#uninstall) · [Contributors](#contributors) · [Network owner updates](#when-to-refresh-network-owners) · [Screenshots](#a-tour-of-luci) · [FAQ](#faq) · [Get help](#get-help) · [Credits](CREDITS.md)

> **Pre-release · OpenWrt 25.12 · x86-64**  
> **Already installed?** Open **LuCI → Network → AnyFlowQoS → Flow monitor**. At the top right, choose **Monitor only**. Start a game or call and scroll to **Connections**. You can watch live traffic before changing how your router handles it.

[![Flow Monitor with FlowSense active, 42 connections on six devices, six low latency flows, separate game and voice lanes and one minute of traffic history.](docs/screenshots/flow-monitor.png)](docs/screenshots/flow-monitor.png)

**Four people, six devices.** One player is playing Overwatch on GamingPC and another is playing Valorant on PS5. Both use Discord for voice chat. The other two are watching Netflix on the TV and YouTube on an iPhone. An Xbox game update and a laptop backup are still running.

*The RC4 monitor and library use fictional devices and simulated traffic. The rates are illustrative. Select a screenshot to see it at full size.*

## New in RC8

* Connections filters follow the column icon as you scroll down the page or across the table. When the icon leaves view, the menu closes. Scrolling inside a list keeps the menu open.
* Flow group filters open above the button when space is tight. On small screens you can scroll within the menu to reach **Apply filter**.
* Traffic classification, QoS settings and recognition engines are unchanged.

**On RC5, RC6 or RC7?** Select **Check for updates** or **Update available** in AnyFlowQoS. Download a backup, then select **Install 0.9.65-rc8** during a quiet period. QoS and continuous recognition pause briefly. Sign back in if prompted and refresh LuCI.

### Update options

* Choose **Check for updates** beside the version in AnyFlowQoS. Read the release notes and install compatible future versions from LuCI.
* Optionally enable **QoS settings → General → Check for AnyFlowQoS updates daily**. It starts off. When enabled, a clickable **Update available** notice appears for newer releases, including pre-releases. Checking downloads release information only.
* The updater verifies the package before pausing QoS. It restores your previous mode and continuous recognition after installation. Your saved settings, Flow Library and optional nDPI installation stay in place.

**Already on RC4?** [Upgrade in place from RC4](https://github.com/V-1001/AnyFlowQoS/releases/tag/v0.9.65-rc8#update-on-openwrt) to get the new button.

## Traffic monitoring and owner updates

In **QoS settings → General**, enable **Check for network owner updates daily** to check GitHub after startup and about once per day. It starts off. Enabling it allows the check even while traffic control is Off. Look for **Update available** beside **Flow monitor → Server names**. Only selecting **Update network owners** downloads a new list.

**Honor device DSCP tags** starts on. Nonzero device tags take priority over automatic guesses. Saved endpoint and device rules can override them. Turn it off to clear device DSCP before classifying forwarded traffic. For example, EF (46) can put a call in the Hybrid Voice lane while shaping is active. A priority tag does not identify an app or start FlowSense by itself.

In **Flow monitor → Connections**, compare **Original DSCP** (recent upload and download samples before router marking, when available) with **Applied DSCP** (the router’s stored priority for the connection). CS0 (0) means an observed unmarked packet. A dash means no sample. Expand a mixed group to view each connection. In the **Both** view, read upload on top and download below in **Avg Pkt Size** and both DSCP columns. A quiet connection may have a sample in only one direction.

## When to refresh network owners

GitHub checks the DB-IP and Route Views list **every Tuesday at 06:17 UTC**. After the check finishes, open **Flow monitor → Server names → Update… → Update network owners**. Your router downloads the list only if it differs from your copy.

<!-- owner-status:start -->
<!-- owner-history {"sha256": "2a8db14669b357f22fd577dbaa355da92e8da41088c5812ec3d25152ec168ad0", "changed": "2027-01-01", "initial": true} -->

| Last successful check (UTC) | First added to GitHub | IPv4 networks | Next scheduled check (UTC) |
|---|---|---:|---|
| 2027-01-01 09:53 | 2027-01-01 | 411,961 | Tue, 2027-01-05 06:17 |
<!-- owner-status:end -->

If the check date advances but the database date stays the same, you can skip that week. **Synced** in LuCI shows when your router saved a copy. [View check history](https://github.com/V-1001/AnyFlowQoS/actions/workflows/world-owners.yml) · [Other data updates](#update-data-from-luci)

## Install

Already inside **AnyFlowQoS**? [Skip to first use](#first-use).

> **Pre-release · Use at your own risk.** AnyFlowQoS installs on your existing OpenWrt system. The installer does **not** flash firmware or factory-reset the router. **Never upload the tar file to Flash Firmware.**
>
> The installer runs as root, adds packages and services, and restarts `rpcd`. LuCI may sign you out. Upgrades briefly pause QoS and recognition. Package conflicts or traffic control changes can interrupt internet or router access and may require recovery.
>
> To the extent permitted by applicable law, the software is provided as is, without warranty. The authors and contributors disclaim liability for damage, data loss and service interruptions. Applicable licenses and rights that cannot be waived still apply.

**Before running a command**

1. Confirm **OpenWrt 25.12 on x86-64**. Check **LuCI → Status → Overview**, or run `cat /etc/openwrt_release` over SSH and look for `DISTRIB_RELEASE` beginning with `25.12.` and `DISTRIB_ARCH='x86_64'`. If unsure, stop here.
2. In **LuCI → System → Backup / Flash Firmware**, choose **Generate archive** under **Backup**. Save the settings archive privately on another device. This archive does not contain a full firmware image or all installed packages. If upgrading, also download **Flow Library → Back up everything**.
3. Connect locally by Ethernet and choose a quiet time. Know how to recover your model if you lose access. Avoid installing on a remote-only router. Check for competing traffic shapers such as SQM before enabling AnyFlowQoS.

[Check all requirements](#before-you-install) · [Ask an AI assistant for help](#can-i-ask-an-ai-assistant-for-help)

**Already running RC4?** [Update in place](#updating-the-core) to keep your settings and library.

**First installation only**

1. Open a terminal on your computer. Connect to the router with `ssh root@192.168.1.1`, replacing the example address with your router’s address.
2. Copy the entire **Install on OpenWrt** block from the [RC8 release](https://github.com/V-1001/AnyFlowQoS/releases/tag/v0.9.65-rc8) or expand the identical command below. Paste it **once** at the router’s SSH prompt and press Enter.
3. Wait for **AnyFlowQoS installed**, then sign back into LuCI. The command installs the service and the LuCI page together. If the download or checksum fails, stop and check the release. Keep HTTPS and checksum verification enabled.

<details>
<summary><strong>Show the RC8 install command</strong> · Fresh installs only</summary>

```sh
(
    set -eu
    [ -f /etc/openwrt_release ] || { echo "Run this on OpenWrt."; exit 1; }
    . /etc/openwrt_release
    case "$DISTRIB_RELEASE/$DISTRIB_ARCH" in 25.12.*/x86_64) ;; *) echo "Requires OpenWrt 25.12 x86-64."; exit 1;; esac
    [ "$(id -u)" = 0 ] || { echo "Log in as root."; exit 1; }
    [ ! -e /usr/share/anyflowqos/manifest ] || { echo "Already installed. No changes made."; exit 1; }
    work=$(mktemp -d /tmp/anyflowqos.XXXXXX)
    trap 'rm -rf "$work"' EXIT
    cd "$work"
    wget --header='Accept: application/octet-stream' -O installer.tar 'https://api.github.com/repos/V-1001/AnyFlowQoS/releases/assets/983680960'
    echo 'ed9bce7331a1c3a3067d670a538d60869762aec693d1636465cde3deda81074d  installer.tar' | sha256sum -c -
    tar -xf installer.tar
    cd anyflowqos
    sh install.sh
)
```

</details>

The installer is a shell archive. Do not upload it through LuCI’s firmware or APK installer. If you already downloaded the tar, see the alternate Bash command in the [release notes](https://github.com/V-1001/AnyFlowQoS/releases/tag/v0.9.65-rc8). No PC compiler is required.

## First use

**Start in LuCI → Network → AnyFlowQoS.** New installations start **Off**. Refresh LuCI if the menu has not appeared yet.

1. **Watch** · **Flow monitor → Traffic control** at the top right  
   Choose **Monitor only**. Start a new game, call or download. Scroll to **Connections** and filter by device. Look for traffic in both directions. This mode observes traffic without tagging or shaping it.

2. **Recognize** · **DPI & recognition → Recognition → Everyday Eye and Brain**  
   For a first test, select **NFLOG** and **AnyFlowDPI**. Check **Only watch selected devices**, pick your device and click **Save settings** if prompted. Then click **Start recognition**. Start a fresh session so the router sees the opening packets. Optional nDPI can wait.

3. **Save a match** · **Flow monitor → + Analyze flow**  
   Select your device and click **Watch for a new connection** before joining a match. Give it about 10 seconds after joining. Already playing? Use **Choose an active connection**. Review the match, name it and choose a group. Open **Flow Library** to check the saved entry. Use **Detect only** to test a rule before giving it priority.

4. **Set limits** · **QoS settings → General**  
   Start with **Fixed** rates just below your measured download and upload speeds. Under **Traffic shaping**, choose **CAKE** for a simple first setup. Click **Save to router**. The screenshot rates are examples.

5. **Enable shaping** · **Flow monitor → Traffic control → Active**  
   First stop competing shapers such as SQM, qosify or QoSmate and review flow offloading. The mode switch takes effect immediately. Check **WAN shaping** and **CAKE tier use** (or **Lane use** for a lane-based engine) while a download runs. If using FlowSense, start a matching trigger flow.


**A useful first test** is a voice call while another device downloads a large file. Compare the call in **Monitor only** and **Active**. Check **Health** for CPU load. Return to **Monitor only** to stop shaping while you investigate, or **Off** to stop the service.

When the setup works, open **Flow Library → Back up everything**. Store the file privately. Firmware upgrades do not automatically restore this app.

## Two quick examples

**Device groups** say who can match a rule. **Flow groups** decide which queue the matching traffic uses. Here’s a quick setup with fictional devices.

In **Device groups**, rename **Gaming Devices** to **Gaming PCs**. Add GamingPC and GamingLaptop there, and add iPhone to **Phones**. Leave **Traffic policy** on **Normal recognition** so the PC’s downloads can still be treated separately from its games.

![Two PCs in Gaming PCs and an iPhone in Phones before assigning any rules](docs/screenshots/example-devices.png)

### Valorant only on the gaming PCs

In **Flow groups → Gaming**, open **All devices** under **Match saved flows on**. Choose **Selected device groups**, tick only **Gaming PCs** and click **Save selection**. In **Flow Library**, assign your saved Valorant match to **Gaming**.

Now the iPhone can contact the same server without matching that Valorant rule. The restriction applies to **every saved flow in Gaming**. To limit only Valorant, give it a separate flow group with the same queue.

### Discord voice on the PCs and phone

In **Flow groups → Voice**, select **Gaming PCs** and **Phones**. Click **Save selection**. Assign your saved Discord voice match to **Voice** in **Flow Library**. Either PC or the iPhone can now match a call.

| Gaming · 2 devices | Voice · 3 devices |
| --- | --- |
| ![Only Gaming PCs selected](docs/screenshots/example-gaming.png) | ![Gaming PCs and Phones selected](docs/screenshots/example-voice.png) |

**Check your setup.** Save any pending changes to the router. In **Flow Library**, look for these group labels. Then start a fresh game or call and check **Flow monitor → Connections**.

![Valorant assigned to Gaming and Discord voice assigned to Voice](docs/screenshots/example-library.png)

This limits saved matches. It does not block traffic or authenticate devices. Auto-prioritize, device defaults and existing DSCP tags can still affect other connections.

## What can I do with it?

Imagine a PC running a game, a voice call and a launcher update at the same time. Giving the whole PC priority would include the download. With AnyFlowQoS you can give those connections different treatment.

1. **Find the session.** Open Flow Monitor, filter by device and start a new match. Watch which connections appear and how much traffic moves in each direction.
2. **Save what matters.** Give the match a name in your Flow Library. A known server can be enough. If the server changes, Discovery can help you compare the opening packets across sessions.
3. **Choose a lane.** Assign the saved match to Gaming and the call to Voice. Let a large transfer use the available bandwidth when the line is quiet and yield when other traffic needs it.
4. **Check the result.** Start another session. Look at which rule matched and watch the queues under load. If a rule catches unrelated traffic, narrow the match before relying on it.

**Where we’re headed.** We want a router to learn enough from the matches you confirm that you spend less time maintaining lists of ports and servers. You should always be able to see the evidence, correct a match and take your library with you. The practical test is whether a call stays clear during a download and the download gets the available capacity back afterward.

## Contributors

[V-1001](https://github.com/V-1001) leads the project and makes the design and release decisions. Thanks to **Claude** (Anthropic) and **ChatGPT and Codex** (OpenAI) for AI-assisted development. See [project credits](CREDITS.md) for the upstream work behind AnyFlowQoS.

## What we built on

[OpenWrt’s qosify](https://github.com/openwrt/qosify) showed how packet size and packet rate can help a router recognize interactive and bulk traffic. Its classifier uses eBPF, which runs in the Linux kernel. **AnyFlowQoS uses its own connection watcher.** It looks for repeated two-way traffic before treating a small UDP flow as game-like. It can also recognize a large download split across several related connections. That matters when a game and its updater share the same device.

[SQM scripts](https://github.com/tohojo/sqm-scripts), [QoSmate](https://github.com/hudra0/qosmate), [Segalmen’s openwrt-custom](https://github.com/Segalmen/openwrt-custom) and [dlakelan’s gaming script](https://github.com/dlakelan/routerperf/blob/master/SimpleHFSCgamerscript.sh) informed how we handle queues and returning traffic. For variable links we include a modified [cake-autorate](https://github.com/lynxthecat/cake-autorate) controller and surface its measurements in LuCI.

[**See who built what**](CREDITS.md) for the design references, included software, data sources and our changes. [Licenses and attribution](NOTICE.md) · [Privacy and storage](PRIVACY.md)

## A tour of LuCI

**Themes.** Choose LuCI, AnyFlowQoS or Minimal. The screenshots below use the dark AnyFlowQoS theme.

[![Seven saved flows grouped by Gaming, Voice, Streaming and Downloads in the Flow Library.](docs/screenshots/flow-library.png)](docs/screenshots/flow-library.png)

**How the six low latency flows add up.** Each game uses two connections in this example. Each player has one Discord connection. Active flows groups connections by saved name, so Discord appears once. The Gaming and Voice groups give them separate low latency lanes. The Xbox game update and laptop backup use the Downloads group. These are saved rules you can edit, pause or set to **Detect only**.

### Read a connection at a glance

In **Flow monitor → Connections**, choose **Both** for traffic counters. The blue arrow shows upload and the green arrow shows download. In this example, Valorant on PS5 sends unmarked packets (CS0). The saved rule puts the match in the Games lane and applies VA (44). The missing download arrow under Original DSCP means there was no recent download sample. This household uses different device groups from the PC-only example above.

[![RC4 Connections with average packet size and original and applied DSCP stacked by direction.](docs/screenshots/connections.png)](docs/screenshots/connections.png)

The settings below come from RC4 on a virtual OpenWrt router, except for the Adaptive WAN example, which uses the simulated household.

<details>
<summary>General · Device priority tags and network owner checks</summary>

**Honor device DSCP tags** starts on. **Check for network owner updates daily** starts off. You can change either option under **QoS settings → General**.

[![RC4 General settings with device tags on and automatic owner checks off.](docs/screenshots/general.png)](docs/screenshots/general.png)

</details>

<details>
<summary>Flow groups · Choose what gets priority</summary>

Choose the primary queue for each group and its fallback. A shaping trigger lets a matching group start shaping when you use FlowSense.

[![Flow groups showing Choose what gets priority](docs/screenshots/flow-groups.png)](docs/screenshots/flow-groups.png)

</details>

<details>
<summary>QoS settings · Choose a queueing engine</summary>

CAKE is the starting point for most users. The example uses Hybrid shaping, with separate game and voice lanes. Custom gives you more control over scheduling.

[![QoS settings showing Choose a queueing engine](docs/screenshots/traffic-shaping.png)](docs/screenshots/traffic-shaping.png)

</details>

<details>
<summary>Adaptive WAN · Set limits for a variable connection</summary>

Start with fixed rates. If capacity changes throughout the day, set minimum, base and maximum rates for each direction. Keep enough capacity for your low-latency lanes.

[![Adaptive WAN showing Set limits for a variable connection](docs/screenshots/adaptive-wan.png)](docs/screenshots/adaptive-wan.png)

</details>

<details>
<summary>DPI & recognition · Choose devices and recognition mode</summary>

Everyday recognition watches the selected devices. Use Discovery for a timed recording. Here the optional nDPI library is installed and both recognition engines are running.

[![DPI & recognition showing Choose devices and recognition mode](docs/screenshots/recognition.png)](docs/screenshots/recognition.png)

</details>

<details>
<summary>nDPI library · Check the engine and its data separately</summary>

The example shows the approved 6.0 engine and its 490 entries. A version check reports upstream releases. A library check looks for compatible additions.

[![nDPI library showing Check the engine and its data separately](docs/screenshots/ndpi.png)](docs/screenshots/ndpi.png)

</details>

<details>
<summary>Hardware settings · Review packet steering</summary>

Inspect the router’s network ports and CPU assignments. Leave system-managed settings in place unless you have measured a problem.

[![Hardware settings showing Review packet steering](docs/screenshots/hardware.png)](docs/screenshots/hardware.png)

</details>

<details>
<summary>Health · Check the cost on your router</summary>

Watch CPU and available memory under your normal workload. The single virtual CPU shown here is a test environment, so its readings cannot predict your hardware’s throughput.

[![Health showing Check the cost on your router](docs/screenshots/health.png)](docs/screenshots/health.png)

</details>

## Before you install

This unofficial LuCI app uses a shell installer. Keep an independent way to reach the router in case a change interrupts your connection.

* Use an x86-64 router with LuCI, rpcd-mod-ucode, nftables, connection accounting, and working signed APK feeds for the running kernel. The installer uses APK to install dependencies including tc-full, ip-full, curl, packet capture tools, scheduler modules, bash, flock and fping. It restarts rpcd. You may need to sign in again.
* This candidate expects one primary IPv4 address on the logical LAN and a distinct WAN device. Use the standard OpenWrt logical interface names `lan` and `wan`. The tested setup used a bridged LAN and an Ethernet WAN. The DPI session requires 256 MiB of available RAM. RC4 was tested with 1 GiB of guest RAM. Keep space for the archive, extracted files and additional packages.
* Make a complete router backup and download it off the router before installing. Keep a copy of any existing application settings and flow library separately. Use a local wired connection. Avoid installing on a remote-only or critical router.
* The fresh install command refuses to overwrite a prior installation. RC4 users should follow [Updating the core](#updating-the-core). **Do not remove a working installation to try this candidate.** RC1 through RC3 and development builds have no supported direct upgrade path.
* Portability has not been established for ARM, MIPS, multi-WAN, separate VLANs, IPv6-only networks or PPPoE. The x86-64 archive cannot be installed on a Flint 2.

### Can I ask an AI assistant for help?

Yes. Share the public release link, the router model, the OpenWrt version and the CPU architecture. You could ask the following.

> Walk me through the official AnyFlowQoS RC8 instructions for my router. First check compatibility and explain how to back up my settings. Help me choose fresh install or upgrade. Explain each step and stop if anything differs from the published instructions.

Use the exact commands from the official release. AI answers can be wrong. Never skip HTTPS or checksum verification, flash firmware, or reset the router to install this app. Keep passwords, SSH keys, backups, configuration files, device identifiers, traffic captures and unredacted logs out of chats. If a step fails, stop and share only a redacted error message.

## Back up and restore the Flow Library

Before changing versions, wait for all edits to finish saving. In **Network → AnyFlowQoS → Flow Library**, choose **Back up everything**. Save the downloaded JSON on a trusted device. The library includes manually saved servers, notes, signatures, flow groups, device groups and recorded examples. When available, the file also contains selected router settings and separately learned signatures and potential servers. Keep it private. This is not a firmware backup.

To import it later, close other AnyFlowQoS tabs, set traffic control to **Off** and choose **Flow Library → Restore from file…**. Review the counts and options before confirming.

* **Add to my library** keeps existing entries. A matching name skips the incoming flow and its related entries. It does not combine two sets of signatures on a same-named flow.
* **Replace my library** replaces the saved flows and groups. Make a new backup first. Use this for an exact library restore on an empty installation.
* Leave **Also restore router settings** unchecked to keep the destination router's settings. Review device assignments and rates when moving to another router. Traffic control mode stays unchanged.
* **Also restore what the router learned** merges the included learned signatures and potential servers with existing records, subject to the per-flow limits. If you expected those records and the option is absent, check connectivity and make a new backup before uninstalling.

After restoring, refresh LuCI and check the flows, groups and saved signatures. Keep the original file until you have confirmed the restore. A compatible core update preserves the existing router library in place. Import is for recovery or moving a library.

## Updating the core

### Starting with RC5

Select **Check for updates** beside the version in AnyFlowQoS. Checking and reading the notes leave traffic control running. A pre-release is labeled before you decide to install. The first upgrade from RC4 still uses the SSH instructions for the target release.

1. Save your changes. Choose **Download backup** and verify you have the file. Keep it private.
2. Close other AnyFlowQoS tabs. The installer waits up to five minutes for timed recordings or data updates to finish before pausing QoS and continuous recognition.
3. Choose **Install** and confirm. Leave the router powered on. Sign back into LuCI if prompted. Check the version, your settings and saved flows, and confirm your prior traffic control and recognition modes resumed automatically.

The installer accepts only tested predecessor versions. The router checks the release asset against GitHub’s SHA-256 digest and uses the existing in-place installer. This trusts the official GitHub repository and its publishers. Your router does not automatically install software. The weekly network owner list is separate.

### Upgrading from RC4

Use the [RC8 release notes](https://github.com/V-1001/AnyFlowQoS/releases/tag/v0.9.65-rc8) and copy **Update on OpenWrt** into a root SSH session once. Check the installed version with `cat /usr/share/anyflowqos/version` first. Save edits, download a backup, let any recording or data update finish and use a wired connection. Do not uninstall. After the update sign back in, refresh LuCI and check your library, settings and recognition mode.

If the new core fails validation, the installer attempts to restore the previous files and services. Keep the router powered on. If recovery is incomplete, preserve the reported directory before rebooting and restore your backup.

### For release maintainers

For each new version, reset `update_from` in install.sh and list only previously tested source versions separated by spaces. Verify the allowed installed file changes, dependencies, configuration compatibility, reader ABI, interrupted update behavior and rollback on a disposable router. Provide separate version-pinned install and update commands with the final archive digest. Never offer an update block with an empty compatibility list. A change in layout or settings may need a separate migration.

## Optional nDPI

**AnyFlowDPI** is the default for Everyday recognition and Discovery. The only other choice is **Hybrid · AnyFlowDPI + nDPI**, which requires both engines. If nDPI becomes unavailable, select AnyFlowDPI or repair nDPI before restarting Hybrid. The installer contains no nDPI shared library. You can use saved flow signatures, Everyday recognition and Discovery with AnyFlowDPI alone. The application catalog can contain nDPI names even when the library is absent.

For personal use without direct or indirect revenue, read the [nDPI 6.0 terms](https://github.com/ntop/nDPI/blob/6.0/README.license.md). In **DPI & recognition → nDPI**, review the status, confirm eligibility and choose **Install nDPI 6.0**. This experimental feature uses the router’s internet connection, signed APK feeds and local compiler. It downloads a pinned source archive from ntop on GitHub. No PC compiler is needed to install it. The installer checks for 384 MiB of available RAM, 180 MiB free in /tmp and 12 MiB for the library. If GCC or unzip is missing, allow 350 MiB free on /usr for temporary tools. The installer requests one file or range at a time at up to 512 KiB/s on average. Schedule the install outside gaming sessions because it still uses bandwidth and CPU. Keep power connected. Check the result in the same panel. After verification, choose **Switch to Hybrid** or **Keep AnyFlowDPI**. Switching restarts Everyday recognition if it is running. If it is off, Hybrid is saved for the next start. You can also switch later from the nDPI panel. Discovery has a separate selector.

**Check upstream version** requests the latest stable release tag. A new upstream version requires matching readers, source checksums and testing before it can be offered. The nDPI library check reads protocol IDs and the hostname table from ntop’s 6.0-stable branch. The router may also fetch the original 6.0 hostname table to verify the baseline. Only compatible additions are saved. Hybrid can recognize matching visible hostnames. New compiled detectors require an approved engine update. Saved AnyFlowDPI signatures are separate. No arbitrary upstream version is installed automatically.

## Local lookup data

**Server names** uses an IP range database from DB-IP, Route Views and NRO to identify network owners. Its update control affects network-owner data only. A shared hosting provider may serve many unrelated applications.

The **application catalog** uses a separate set of hostname rules adapted from Netify Application Signatures and nDPI content matches. The router matches these locally without a Netify engine, account or cloud lookup. These rules remain available without the optional nDPI library.

## Update data from LuCI

| Data | Where to click | Effect |
|---|---|---|
| Network owners | Server names → Update… → Update network owners | Checks the AnyFlowQoS GitHub copy of the worldwide IPv4 database. A new file replaces the old copy only after size and SHA-256 checks. |
| Netify hostnames | Flow Library → Application definitions → Check Netify updates | Fetches the public Netify signature file from GitLab. New entries appear first. Use **Show more** to reveal 40 more definitions, or search by application or hostname. Review the preview and choose **Save definitions** to add compatible exact hostnames. Existing labels and packet patterns take precedence. Cancel leaves the library unchanged. |
| nDPI library | DPI & recognition → nDPI → Check nDPI 6.0 library | Choose **Update nDPI library** to add compatible names and hostname rules. Active Everyday Hybrid recognition restarts to load new rules. New Discovery sessions pick up the change. |

**Check upstream version** only reports the latest nDPI release. Install and repair always use the tested 6.0 archive. Only an AnyFlowQoS release with compatible readers and a new approved checksum can offer a different engine. The three data buttons do not upgrade the engine.

### Weekly owner database refresh for maintainers

The **Worldwide IPv4 owners** GitHub Actions workflow runs on Tuesdays at 06:17 UTC or by manual dispatch on the default branch. It checks the latest `@ip-location-db/asn` package, verifies the package integrity, builds the IPv4 database and records each successful check in this README. When the list changes, the same commit updates the database and manifest. Enable Actions and allow the workflow to write those files on the default branch. If branch protection blocks the commit, the existing database stays available. Check the Actions run log after setup.

You can enable daily network owner checks under QoS settings. Only a small GitHub manifest is checked automatically, even when traffic control is Off. Choose Update to install the database. The router downloads the prepared data from the default branch of the AnyFlowQoS repository. The weekly job does not rebuild the installer or push changes to routers. For forks, set `anyflowqos.global.owners_repo` to the desired GitHub owner and repository in `owner/repository` form.

## Uninstall

**Just want to turn it off?** Select **Traffic control → Off**. You can leave AnyFlowQoS installed and keep your setup.

To remove the app, download **Flow Library → Back up everything** first. Stop recognition and any Discovery recording, wait for updates to finish, select **Off** and close LuCI tabs. Connect to the router as root over SSH. **Choose one command.**

### Keep my settings and Flow Library

```sh
anyflowqos-uninstall
```

This removes the app and managed nDPI library. It keeps settings, saved flows, signatures and learned records for a reinstall. After reinstalling, choose AnyFlowDPI or reinstall nDPI before starting Hybrid.

### Delete the app and all saved AnyFlowQoS data

**Permanent deletion.** Use this option while the app is still installed. It deletes the router’s AnyFlowQoS configuration, Flow Library, learned data and local updates. Use it instead of the command above.

```sh
anyflowqos-uninstall --purge
```

Clear site data for the router in every browser profile you used to prevent an older library from syncing back. This signs you out. Downloaded backups remain on your computer. Neither command removes shared APK dependencies.

## Troubleshooting and removal

See [Uninstall](#uninstall) for removal options. For troubleshooting, check `ubus list | grep anyflowqos`, `logread | grep anyflowqos` and `tc qdisc show` in the router’s local SSH session. Treat the output as private. If necessary, restore your verified backup using the recovery procedure for your hardware.

## Data and network activity

See [Privacy and local storage](PRIVACY.md) for what leaves the router, data retention and safe bug reports.

LuCI also keeps a copy of the flow library in browser local storage. A newer browser copy can sync back to a router at the same address after a reinstall. A router purge does not clear this copy. Before reusing an address or handing over a device, back up anything you need, close the app and clear site data for the router in each browser profile you used. This also signs you out. Keep exports, recordings and diagnostic logs private.

Package installation and optional downloads can contact OpenWrt mirrors, GitHub (including ntop), GitLab and their download hosts. These services can see your public IP address and the requested files. Local network-owner lookups do not need to send each destination address to a provider.


Recognition can process packet openings, hostnames, DNS and connection metadata. Device addresses, rules and learned matches may be stored on the router. Review access to LuCI and obtain permission before monitoring other people's traffic. Connection data can reveal activity even when payloads are encrypted. Adaptive WAN control can send latency probes. User-requested list and release checks can contact external hosts. The network-owner lookup ships with local data. The network-owner updater defaults to the AnyFlowQoS GitHub repository. Daily network owner checks are optional. All database downloads remain manual.

## FAQ

**Can I see traffic before changing my queues?**

Yes. Choose **Monitor only**. This still observes traffic. Use it to identify the WAN interface, watch a session start and check the connection list. Switch to active control only after configuring rates and resolving competing shapers.

**How does this compare with SQM or qosify?**

SQM is a good fit if you want a straightforward way to manage queues on a busy link. qosify adds kernel-based traffic classification. AnyFlowQoS is for people who want to inspect a specific connection, save an exception and see which rule applied. Choose one service to manage the WAN queues. Running several together can cause conflicting settings.

**Do I need nDPI?**

No. Start with AnyFlowDPI. For eligible personal use, [ntop’s nDPI](https://github.com/ntop/nDPI) adds another source of application evidence. **Hybrid recognition** combines the two. The **Hybrid shaping engine** is a separate choice about queues and works without nDPI.

**Why does a connection show a network owner but no application?**

Several games, sites and downloads can share a hosting provider. An owner name tells you who operates the network. A verified application match needs more evidence. Encryption, a missed connection opening or a very short session can leave the application unknown.

**Will this improve my ping?**

It can help limit extra delay caused by a busy upload or download when your router controls the bottleneck. It cannot shorten the route to a distant server. Compare the same workload with and without shaping. Check CPU use in Health and leave headroom below your measured line rates.

**Will my library survive an update?**

The supported update from RC4, RC5, RC6 or RC7 to RC8 preserves the Flow Library, learned records, settings and managed nDPI installation. Back up first. Firmware upgrades, factory resets and moving to a different router are separate operations. Keep the exported JSON private.

**What should I include in a bug report?**

Include the OpenWrt and AnyFlowQoS versions, architecture, selected modes, steps to reproduce and the expected and observed results. Follow the [privacy guide](PRIVACY.md#reporting-a-problem) before sharing a screenshot or log.

## Get help

For installation questions, check [the FAQ](#faq) first. To report a bug or suggest a feature, [choose an issue template](https://github.com/V-1001/AnyFlowQoS/issues/new/choose). Include your release and OpenWrt version. Keep backups, captures, real device details and library exports private.

Read [Contributing](CONTRIBUTING.md) for examples and testing guidance. For a possible vulnerability, follow [Security reporting](SECURITY.md) before sharing details.

## Build the release package (maintainers only)

Use Python 3.11 or newer, Zig 0.14.1, the included libpcap headers under `third_party/libpcap/include`, and the [nDPI 6.0 source archive](https://codeload.github.com/ntop/nDPI/zip/refs/tags/6.0). The build verifies the source archive digest, compiles the native modules, and assembles only the runtime files in the reviewed list plus generated files. Build on a computer, outside the router.

```sh
python build.py ../nDPI-6.0.zip third_party/libpcap/include
```

Run from the tagged source root. GitHub’s automatic source archives may have a different wrapper directory. The expected nDPI ZIP SHA-256 is `e5728ce844084ee0cbcda56ec18659c7c3841b065157a66ecfd11fbca4323d0d`. Keep that archive outside the repository. The build reads the header inputs and does not ship the library.

The output is `anyflowqos-0.9.65-rc8-x86_64.tar`. The reader build requires the nDPI headers. The optional library itself is compiled separately on OpenWrt when the user requests it. The readers request the nDPI non-revenue mode. Use this optional integration only for qualifying personal use. The upstream license texts and component notices apply.

### Replacing the optional library

The native readers use nDPI 6.0 headers and dynamically load the optional shared library. See the [LGPL v3](root/usr/share/anyflowqos/licenses/LGPL-3.0.txt) and [GPL v3](root/usr/share/anyflowqos/licenses/GPL-3.0.txt). The installer records a local SHA-256 digest, not a publisher signature. For an interface-compatible local rebuild, stop recognition and Discovery first. Back up the library and its receipt. Install the replacement at `/usr/lib/anyflowqos/dpi/v6/libndpi.so.6` and update the adjacent `libndpi.so.6.sha256` with its lowercase SHA-256 digest alone after independently checking the build. Keep both files root-owned and writable only by root. The reader checks revision 6.0.0, API 63742 and the matching flow layout. Test before resuming recognition. Restore both backups if the replacement fails.

## Credits, license and risk

See [Where the ideas came from](CREDITS.md), the [component credits](root/usr/share/anyflowqos/licenses/THIRD-PARTY.md), [GPL version 2](LICENSE), [GPL version 3](root/usr/share/anyflowqos/licenses/GPL-3.0.txt), [LGPL version 3](root/usr/share/anyflowqos/licenses/LGPL-3.0.txt) and individual file notices. The project uses OpenWrt, LuCI, Linux traffic control, nftables, libpcap, nDPI and modified cake-autorate scripts. Network-owner data is adapted from DB-IP, Route Views and NRO through ip-location-db. Application hints include data adapted from nDPI and Netify. Product names and trademarks belong to their respective owners.

Use at your own risk. Changes to network queues or package dependencies can interrupt connectivity, affect performance or require recovery. To the extent permitted by applicable law, the software is provided as is, without warranty, and the authors and contributors disclaim liability for damage, data loss or service interruptions. Applicable license terms and rights that cannot be waived remain in effect.
