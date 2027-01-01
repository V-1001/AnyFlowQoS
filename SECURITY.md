# Reporting a security issue

If a problem could expose private traffic, bypass access controls, alter a router without authorization or compromise an update, keep the details private. Use the ordinary bug report for non-sensitive problems.

## Contact the maintainer

1. Open the [repository Security tab](https://github.com/V-1001/AnyFlowQoS/security). If **Report a vulnerability** is available, use it to send a private report.
2. If that option is missing, open a public issue titled **Private security contact requested** with only a request for a private channel. Leave out the affected component, symptoms, logs, reproduction steps and identifying information. Wait for a private channel before sharing details.

In the private report, include the affected version, OpenWrt release, prerequisites, potential impact and the minimum safe steps to reproduce on a disposable system you control. Mention any workaround you have verified. Use fictional data. Keep credentials, router backups, packet captures and real household traffic out of the report.

Please coordinate disclosure with the maintainer while a fix is investigated. There is no guaranteed response time. If you suspect a router is already compromised, seek incident support independently of this report.

## Release scope

The current review target is **0.9.65-rc4 on OpenWrt 25.12 x86-64**. If you encountered the problem on an earlier release, include its version. There is no need to change a live router to reproduce it. For third-party components, identify the component and version if known and explain how AnyFlowQoS is involved.
