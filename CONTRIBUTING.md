# Contributing to AnyFlowQoS

You can help by describing a confusing screen, reproducing a problem on a test router, correcting the guide or submitting a focused change. RC3 targets OpenWrt 25.12 on x86-64. Reports about other hardware are useful for planning. Please identify the platform in the report.

## Report a bug

Search [existing issues](https://github.com/V-1001/AnyFlowQoS/issues) first. If you found a possible vulnerability, follow [Security reporting](SECURITY.md) before posting anything publicly.

Choose [Bug report](.github/ISSUE_TEMPLATE/bug_report.md) and include the smallest set of steps that reproduces the problem. Give the AnyFlowQoS release, OpenWrt version and architecture, whether you installed fresh or upgraded, and the page or command involved. Copy only the relevant error text after reviewing it for private information.

For a missed match, describe what the **Connections** row showed, what you expected and whether a saved rule was involved. Include the recognition mode separately from the shaping engine. For example, “Monitor only, AnyFlowDPI, CAKE selected. A voice call matched my saved Gaming rule only after reconnecting.” A made-up device name is enough.

**Keep household data private.** Do not upload backups, Flow Library exports, packet captures, full logs, credentials or unedited screenshots. Replace addresses, server names and device identifiers with fictional labels. See [Privacy](PRIVACY.md) for where sensitive data can appear.

## Suggest a feature

Choose [Feature request](.github/ISSUE_TEMPLATE/feature_request.md). Describe one task, the workaround you use today and what a successful result would look like in LuCI. For a detector request, explain how you distinguish the traffic from a download or background connection. Avoid sharing real server records.

## Submit a change

1. Start from the default branch and use a separate branch for one change. For a larger change, open an issue first so others can discuss the user experience.
2. Keep the core usable with AnyFlowDPI alone. Explain any new network requests, stored data, dependencies or changes to existing settings. Preserve upstream notices and identify the source, license and modifications for third-party material.
3. Test on a disposable router or VM. For UI changes, check narrow and wide screens. For changes to installation or storage, check fresh install, upgrade, backup and restore with fictional data. For recognition changes, check both positive matches and unrelated traffic. State which modes you actually ran.
4. Open a pull request with the problem, the change, test results, any untested cases and recovery steps if settings or traffic handling change. Keep generated packages, private data and local test environments out of the diff.

The [README](README.md) covers installation, removal and building the package. Documentation-only changes can be checked by following the revised steps and verifying links.
