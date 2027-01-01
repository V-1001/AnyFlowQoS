// SPDX-License-Identifier: GPL-3.0-or-later
// Separate rpcd object. No access to stock save, apply or marking paths.
'use strict';
import { readfile, writefile, popen, stat, mkdir, rmdir, unlink, rename } from 'fs';
const DIR='/var/run/anyflow-dpi/', CFG='/etc/anyflowqos/dpi.json';
const BIN='/usr/lib/anyflowqos/dpi/';
import { resolve_scope, eligible, ip_number } from 'anyflowqos.lan';
const DEFAULT={client:'',purpose:'observe',discovery:'buffered',eye:'nf',brain:'anyflow',seconds:120,packets:32,ms:5000,slots:64,capture:0};
function shell(cmd) {
    let f=popen(cmd,'r');
    if (!f) return '';
    let s=f.read('all');
    return f.close()==0 ? (s||'') : '';
}
function load(file) {
    let text=readfile(file);
    if (text) try { return json(text); } catch(e) {}
    return null;
}
function store(path,value) {
    let text=sprintf('%J',value), tmp=path+'.new';
    if (writefile(tmp,text)!=length(text) || readfile(tmp)!=text || !rename(tmp,path)) return false;
    return readfile(path)==text;
}
function device_id(mac) {
    return type(mac)=='string' && length(mac)==17 && mac!='00:00:00:00:00:00' &&
        !!match(mac,/^[0-9a-f][02468ace](:[0-9a-f]{2}){5}$/);
}
function hosts(ids) {
    let net=resolve_scope();
    if (!net) return {};
    let result={}, leases={}, seen={}, bymac={}, leased={};
    function add(ip,mac) {
        mac=lc(mac||'');
        if (!device_id(mac)) return;
        seen[ip]=(ip in seen && seen[ip]!=mac)?'':mac;
    }
    let leaseLines=split(readfile('/tmp/dhcp.leases')||'','\n');
    pop(leaseLines); // A lease rewrite can leave a partially written last record.
    for (let line in leaseLines) {
        let a=split(line,' ');
        if (length(a)>=4 && match(a[0],/^[0-9]+$/) && (int(a[0])==0 || int(a[0])>time())) {
            leases[a[2]]=a[3]=='*'?'':a[3];
            add(a[2],a[1]);
            if (device_id(seen[a[2]]) && eligible(net,a[2])) leased[seen[a[2]]]=true;
        }
    }
    for (let line in split(shell('ip -4 neigh show dev '+net.lan),'\n')) {
        let a=split(line,' ');
        if (index(line,'lladdr')>=0 && !match(line,/FAILED|INCOMPLETE/)) {
            result[a[0]]=leases[a[0]]||'';
            let mac=lc(a[index(a,'lladdr')+1]||'');
            if (!(a[0] in leases) && leased[mac] && match(line,/\bSTALE\b/)) continue;
            add(a[0],mac);
        }
    }
    for (let ip,name in leases) result[ip]=name;
    for (let ip in keys(result)) if (!eligible(net,ip)) delete result[ip];
    if (ids) {
        for (let ip in keys(result)) if (seen[ip]) {
            let mac=seen[ip];
            if (mac in bymac) { delete ids[bymac[mac]]; continue; }
            ids[ip]=mac; bymac[mac]=ip;
        }
    }
    return result;
}
function valid_scope(scope) {
    if (scope===null) return true;
    if (type(scope)!='array' || length(scope)>64) return false;
    let found={};
    for (let mac in scope) {
        if (!device_id(mac) || found[mac]) return false;
        found[mac]=true;
    }
    return true;
}
// Probe configured acceleration only on a full settings check or at launch.
// This is a visibility warning. Never change firewall settings here.
function offload_state(raw) {
    if (!raw) return 'unknown';
    if (match(raw,/\.flow_offloading_hw='(1|true|yes|on)'/)) return 'hardware';
    if (match(raw,/\.flow_offloading='(1|true|yes|on)'/)) return 'software';
    return null;
}
// SPDX-License-Identifier: GPL-3.0-or-later
// The release choice is independent of the Flow Library, DPI settings and startup flag.
// Only a locally provisioned, pinned set may run. Remote tags are display-only.
const RELEASE=BIN+'release.json';
const RELEASE_SHA=__READER_HASHES__;
function selected_release() {
    if (!stat(RELEASE)) die('Missing recognition version record');
    let x=load(RELEASE);
    if (type(x?.serial)!='int' || x.serial<1 || x.version!==6)
        die('Invalid nDPI version record. Check the installation.');
    return x;
}
function complete_release(v) {
    if (v!=6) return false;
    let lib=BIN+'v6/libndpi.so.6';
    let digest=trim(readfile(lib+'.sha256')||'');
    if (!match(digest,/^[a-f0-9]{64}$/) || !stat(lib)) return false;
    let files={...RELEASE_SHA[''+v]};
    files[lib]=digest;
    let paths=keys(files);
    // Paths and digests are embedded at build time. No RPC or network data enters the shell.
    for (let path in paths)
        if (match(path,/\/(worker|nflog|extra)$/) && !(stat(path)?.mode & 73)) return false;
    let output=split(trim(shell('sha256sum '+join(' ',paths)+' 2>/dev/null')),'\n');
    if (length(output)!=length(paths)) return false;
    for (let i=0;i<length(paths);i++)
        if (output[i] != files[paths[i]]+'  '+paths[i]) return false;
    return true;
}
// SPDX-License-Identifier: GPL-3.0-or-later
// Read public protocol identifiers as text only. These records never enter a Brain.
const CATALOG_KEYS={"5": "UNKNOWN FTP_CONTROL MAIL_POP MAIL_SMTP MAIL_IMAP DNS IPP HTTP MDNS NTP NETBIOS NFS SSDP BGP SNMP XDMCP SMBV1 SYSLOG DHCP POSTGRES MYSQL MS_OUTLOOK VK MAIL_POPS TAILSCALE YANDEX NTOP COAP VMWARE MAIL_SMTPS DTLS UBNTAC2 BFCP YANDEX_MAIL YANDEX_MUSIC GNUTELLA EDONKEY BITTORRENT MSTEAMS_CALL SIGNAL MEMCACHED SMBV23 MINING NEST_LOG_SINK MODBUS WHATSAPP_CALL DATASAVER XBOX QQ TIKTOK RTSP MAIL_IMAPS ICECAST CPHA IQIYI ZATTOO YANDEX_MARKET YANDEX_DISK DISCORD ADOBE_CONNECT MONGODB PLURALSIGHT YANDEX_CLOUD OCSP VXLAN IRC MERAKI_CLOUD JABBER NATS AMONG_US YAHOO DISNEYPLUS HART_IP IP_VRRP STEAM MELSEC WORLDOFWARCRAFT TELNET STUN IPSEC IP_GRE IP_ICMP IP_IGMP IP_EGP IP_SCTP IP_OSPF IP_IP_IN_IP RTP RDP VNC TUMBLR TLS SSH USENET MGCP IAX TFTP AFP YANDEX_METRIKA YANDEX_DIRECT SIP TRUPHONE IP_ICMPV6 DHCPV6 ARMAGETRON CROSSFIRE DOFUS BLACKNUT BOOSTEROID GUILDWARS2 AMAZON_ALEXA KERBEROS LDAP NEXON MSSQL_TDS PPTP IP_AH IP_ESP SLACK FACEBOOK TWITTER DROPBOX GMAIL GOOGLE_MAPS YOUTUBE MOZILLA GOOGLE MS_RPCH NETFLOW SFLOW HTTP_CONNECT HTTP_PROXY CITRIX NETFLIX LASTFM WAZE YOUTUBE_UPLOAD HULU CHECKMK AJP APPLE WEBEX WHATSAPP APPLE_ICLOUD VIBER APPLE_ITUNES RADIUS WINDOWS_UPDATE TEAMVIEWER EGD HCL_NOTES SAP GTP WSD LLMNR TOCA_BOCA SPOTIFY FACEBOOK_MESSENGER H323 OPENVPN NOE CISCOVPN TEAMSPEAK TOR SKINNY RTCP RSYNC ORACLE CORBA CANONICAL WHOIS_DAS SD_RTN SOCKS NINTENDO RTMP FTP_DATA WIKIPEDIA ZMQ AMAZON EBAY CNN MEGACO RESP PINTEREST OSPF TELEGRAM COD_MOBILE PANDORA QUIC ZOOM EAQ OOKLA AMQP KAKAOTALK KAKAOTALK_VOICE TWITCH DOH_DOT WECHAT MPEGTS SNAPCHAT SINA GOOGLE_MEET IFLIX GITHUB BJNP REDDIT WIREGUARD SMPP DNSCRYPT TINC DEEZER INSTAGRAM MICROSOFT BLIZZARD TEREDO HOTSPOT_SHIELD IMO GOOGLE_DRIVE OCS MICROSOFT_365 CLOUDFLARE MS_ONE_DRIVE MQTT RX APPLESTORE OPENDNS GIT DRDA PLAYSTORE SOMEIP FIX PLAYSTATION PASTEBIN LINKEDIN SOUNDCLOUD VALVE_SDR LISP DIAMETER APPLE_PUSH GOOGLE_SERVICES AMAZON_VIDEO GOOGLE_DOCS WHATSAPP_FILES TARGUS_GETDATA DNP3 IEC60870 BLOOMBERG CAPWAP ZABBIX S7COMM MSTEAMS WEBSOCKET ANYDESK SOAP APPLE_SIRI SNAPCHAT_CALL HPVIRTGRP GENSHIN_IMPACT ACTIVISION FORTICLIENT Z3950 LIKEE GITLAB AVAST_SECUREDNS CASSANDRA AMAZON_AWS SALESFORCE VIMEO FACEBOOK_VOIP SIGNAL_VOIP FUZE GTP_U GTP_C GTP_PRIME ALIBABA CRASHLYSTICS MICROSOFT_AZURE ICLOUD_PRIVATE_RELAY ETHERNET_IP BADOO ACCUWEATHER GOOGLE_CLASSROOM HSRP CYBERSECURITY GOOGLE_CLOUD TENCENT RAKNET XIAOMI EDGECAST CACHEFLY SOFTETHER MPEGDASH DAZN GOTO RSH 1KXUN IP_PGM IP_PIM COLLECTD TUNNELBEAR CLOUDFLARE_WARP I3D RIOTGAMES PSIPHON ULTRASURF THREEMA ALICLOUD AVAST TIVOCONNECT KISMET FASTCGI FTPS NATPMP SYNCTHING CRYNET LINE LINE_CALL APPLETVPLUS DIRECTV HBO VUDU SHOWTIME DAILYMOTION LIVESTREAM TENCENTVIDEO IHEARTRADIO TIDAL TUNEIN SIRIUSXMRADIO MUNIN ELASTICSEARCH TUYA_LP TPLINK_SHP SOURCE_ENGINE BACNET OICQ HOTS FACEBOOK_REEL_STORY SRTP OPERA_VPN EPICGAMES GEFORCENOW NVIDIA BITCOIN PROTONVPN APACHE_THRIFT ROBLOX SERVICE_LOCATION MULLVAD HTTP2 HAPROXY RMCP CAN PROTOBUF ETHEREUM TELEGRAM_VOIP SINA_WEIBO TESLA_SERVICES PTPV2 RTPS OPC_UA S7COMM_PLUS FINS ETHERSIO UMAS BECKHOFF_ADS ISO9506_1_MMS IEEE_C37118 ETHERSBUS MONERO DCERPC PROFINET_IO HISLIP UFTP OPENFLOW JSON_RPC WEBDAV APACHE_KAFKA NOMACHINE IEC62056 HL7 CEPH GOOGLE_CHAT ROUGHTIME PIA KCP DOTA2 MUMBLE YOJIMBO ELECTRONICARTS STOMP RADMIN RAFT CIP GEARMAN TENCENTGAMES GAIJIN C1222 HUAWEI HUAWEI_CLOUD DLEP BFD NETEASE_GAMES PATHOFEXILE GOOGLE_CALL PFCP FLUTE LOLWILDRIFT TESO LDP KNXNET_IP BLUESKY MASTODON THREADS VIBER_VOIP ZUG JRMI RIPE_ATLAS HLS CLICKHOUSE NANO OPENWIRE CNP_IP ATG TRDP LUSTRE NORDVPN SURFSHARK CACTUSVPN WINDSCRIBE SONOS DINGTALK PALTALK NAVER SHEIN TEMU TAOBAO MIKROTIK DICOM PARAMOUNTPLUS YANDEX_ALICE VIVOX DIGITALOCEAN RUTUBE LAGOFAST GEARUP_BOOSTER RUMBLE UBIQUITY MSDO ROCKSTAR_GAMES KICK HAMACHI GLBP EASYWEATHER MUDFISH TRISTATION SAMSUNG_SDP MATTER AWS_COGNITO AWS_API_GATEWAY AWS_KINESIS AWS_EC2 AWS_EMR AWS_S3 AWS_CLOUDFRONT AWS_DYNAMODB ESPN AKAMAI", "6": "UNKNOWN FTP_CONTROL MAIL_POP MAIL_SMTP MAIL_IMAP DNS IPP HTTP MDNS NTP NETBIOS NFS SSDP BGP SNMP XDMCP SMBV1 SYSLOG DHCP POSTGRES MYSQL MS_OUTLOOK VK MAIL_POPS TAILSCALE YANDEX NTOP COAP VMWARE MAIL_SMTPS DTLS UBNTAC2 BFCP YANDEX_MAIL YANDEX_MUSIC GNUTELLA EDONKEY BITTORRENT MSTEAMS_CALL SIGNAL MEMCACHED SMBV23 MINING NEST_LOG_SINK MODBUS WHATSAPP_CALL DATASAVER XBOX QQ TIKTOK RTSP MAIL_IMAPS ICECAST CPHA IQIYI MESHTASTIC YANDEX_MARKET YANDEX_DISK DISCORD ADOBE_CONNECT MONGODB PLURALSIGHT YANDEX_CLOUD OCSP VXLAN IRC MERAKI_CLOUD JABBER NATS AMONG_US YAHOO DISNEYPLUS HART_IP IP_VRRP STEAM MELSEC WORLDOFWARCRAFT TELNET STUN IPSEC IP_GRE IP_ICMP IP_IGMP IP_EGP IP_SCTP IP_OSPF IP_IP_IN_IP RTP RDP VNC TUMBLR TLS SSH USENET MGCP IAX TFTP AFP YANDEX_METRIKA YANDEX_DIRECT SIP TRUPHONE IP_ICMPV6 DHCPV6 ARMAGETRON CROSSFIRE DOFUS BLACKNUT BOOSTEROID GUILDWARS2 AMAZON_ALEXA KERBEROS LDAP NEXON MSSQL_TDS PPTP IP_AH IP_ESP SLACK FACEBOOK TWITTER DROPBOX GMAIL GOOGLE_MAPS YOUTUBE MOZILLA GOOGLE MS_RPCH NETFLOW SFLOW HTTP_CONNECT HTTP_PROXY CITRIX NETFLIX LASTFM WAZE YOUTUBE_UPLOAD HULU CHECKMK AJP APPLE WEBEX WHATSAPP APPLE_ICLOUD VIBER APPLE_ITUNES RADIUS WINDOWS_UPDATE TEAMVIEWER EGD HCL_NOTES SAP GTP WSD LLMNR TOCA_BOCA SPOTIFY FACEBOOK_MESSENGER H323 OPENVPN NOE CISCOVPN TEAMSPEAK TOR SKINNY RTCP RSYNC ORACLE CORBA CANONICAL WHOIS_DAS SD_RTN SOCKS NINTENDO RTMP FTP_DATA WIKIPEDIA ZMQ AMAZON EBAY CNN MEGACO RESP PINTEREST OSPF TELEGRAM COD_MOBILE PANDORA QUIC ZOOM EAQ OOKLA AMQP KAKAOTALK KAKAOTALK_VOICE TWITCH DOH_DOT WECHAT MPEGTS SNAPCHAT SINA GOOGLE_MEET IFLIX GITHUB BJNP REDDIT WIREGUARD SMPP DNSCRYPT TINC DEEZER INSTAGRAM MICROSOFT BLIZZARD TEREDO HOTSPOT_SHIELD IMO GOOGLE_DRIVE OCS MICROSOFT_365 CLOUDFLARE MS_ONE_DRIVE MQTT RX APPLESTORE OPENDNS GIT DRDA PLAYSTORE SOMEIP FIX PLAYSTATION PASTEBIN LINKEDIN SOUNDCLOUD VALVE_SDR LISP DIAMETER APPLE_PUSH GOOGLE_SERVICES AMAZON_VIDEO GOOGLE_DOCS WHATSAPP_FILES TARGUS_GETDATA DNP3 IEC60870 BLOOMBERG CAPWAP ZABBIX S7COMM MSTEAMS WEBSOCKET ANYDESK SOAP APPLE_SIRI SNAPCHAT_CALL HPVIRTGRP GENSHIN_IMPACT ACTIVISION FORTICLIENT Z3950 LIKEE GITLAB AVAST_SECUREDNS CASSANDRA AMAZON_AWS SALESFORCE VIMEO FACEBOOK_VOIP SIGNAL_VOIP FUZE GTP_U GTP_C GTP_PRIME ALIBABA CRASHLYSTICS MICROSOFT_AZURE ICLOUD_PRIVATE_RELAY ETHERNET_IP BADOO ACCUWEATHER GOOGLE_CLASSROOM HSRP CYBERSECURITY GOOGLE_CLOUD TENCENT RAKNET XIAOMI EDGECAST CACHEFLY SOFTETHER MPEGDASH DAZN GOTO RSH 1KXUN IP_PGM IP_PIM COLLECTD TUNNELBEAR CLOUDFLARE_WARP I3D RIOTGAMES PSIPHON ULTRASURF THREEMA ALICLOUD AVAST TIVOCONNECT KISMET FASTCGI FTPS NATPMP SYNCTHING CRYNET LINE LINE_CALL APPLETVPLUS DIRECTV HBO VUDU SHOWTIME DAILYMOTION LIVESTREAM TENCENTVIDEO IHEARTRADIO TIDAL TUNEIN SIRIUSXMRADIO MUNIN ELASTICSEARCH TUYA_LP TPLINK_SHP SOURCE_ENGINE BACNET OICQ HOTS FACEBOOK_REEL_STORY SRTP OPERA_VPN EPICGAMES GEFORCENOW NVIDIA BITCOIN PROTONVPN APACHE_THRIFT ROBLOX SERVICE_LOCATION MULLVAD HTTP2 HAPROXY RMCP CAN PROTOBUF ETHEREUM TELEGRAM_VOIP SINA_WEIBO TESLA_SERVICES PTPV2 RTPS OPC_UA S7COMM_PLUS FINS ETHERSIO UMAS BECKHOFF_ADS ISO9506_1_MMS IEEE_C37118 ETHERSBUS MONERO DCERPC PROFINET_IO HISLIP UFTP OPENFLOW JSON_RPC WEBDAV APACHE_KAFKA NOMACHINE IEC62056 HL7 CEPH GOOGLE_CHAT ROUGHTIME PIA KCP DOTA2 MUMBLE YOJIMBO ELECTRONICARTS STOMP RADMIN RAFT CIP GEARMAN TENCENTGAMES GAIJIN C1222 HUAWEI HUAWEI_CLOUD DLEP BFD NETEASE_GAMES PATHOFEXILE GOOGLE_CALL PFCP FLUTE LOLWILDRIFT TESO LDP KNXNET_IP BLUESKY MASTODON THREADS VIBER_VOIP ZUG JRMI RIPE_ATLAS HLS CLICKHOUSE NANO OPENWIRE CNP_IP ATG TRDP LUSTRE NORDVPN SURFSHARK CACTUSVPN WINDSCRIBE SONOS DINGTALK PALTALK NAVER SHEIN TEMU TAOBAO MIKROTIK DICOM PARAMOUNTPLUS YANDEX_ALICE VIVOX DIGITALOCEAN RUTUBE LAGOFAST GEARUP_BOOSTER RUMBLE UBIQUITY MSDO ROCKSTAR_GAMES KICK HAMACHI GLBP EASYWEATHER MUDFISH TRISTATION SAMSUNG_SDP MATTER AWS_COGNITO AWS_API_GATEWAY AWS_KINESIS AWS_EC2 AWS_EMR AWS_S3 AWS_CLOUDFRONT AWS_DYNAMODB ESPN AKAMAI JSON MSGPACK GITHUB_COPILOT GITHUB_PACKAGES GITHUB_ACTIONS YOUTUBE_KIDS SBE IRIS LIBP2P NETMOTION PROTON PROTON_MAIL PROTON_PASS PROTON_DRIVE PROTON_CALENDAR PROTON_DOCS PROTON_WALLET PROTON_LUMO PROTON_MEET YGGDRASIL NEBULA DISCORD_CALL FREEFIRE"};
function list_path(v) { return '/etc/anyflowqos/ndpi-list-'+v+'.json'; }
function check_path(v) { return DIR+'catalog-check-'+v; }
function valid_names(names) {
    if (type(names)!='array' || length(names)>256) return false;
    let used={};
    for (let k in names) {
        if (type(k)!='string'||length(k)>64||!length(k)||match(k,/[^A-Z0-9_]/)||used[k]) return false;
        used[k]=true;
    }
    return true;
}
// ntop 6.0 data only. Never compile, source or execute a downloaded file.
const BASE_SHA='50029ca45c8556795255651007a6ad5c482da3fc6cc92fb8217b84b16217b7a8';
function safe_host(h) {
    if (type(h)!='string' || length(h)>253 || !match(h,/\.[a-z]{2,63}$/)) return false;
    for (let part in split(h,'.'))
        if (!length(part) || length(part)>63 || match(part,/[^a-z0-9-]|^-|-$/)) return false;
    return true;
}
function host_table(raw) {
    let table={}, count=0, started=false, end=false, comment=false;
    if (length(raw)>524288) die('Unexpected nDPI data size.');
    for (let line in split(raw,'\n')) {
        if (!started) { if (trim(line)=='static ndpi_protocol_match host_match[] =') started=true; continue; }
        if (comment) { if (index(line,'*/')>=0) comment=false; continue; }
        if (index(line,'/*')>=0 && index(line,'*/')<0) { comment=true; continue; }
        if (length(line)>1024) continue;
        line=trim(replace(line,/\/\*[^*]*\*\//g,''));
        if (match(line,/^\{[ \t]*NULL,[ \t]*NULL,[ \t]*NDPI_PROTOCOL_UNKNOWN,/)) {end=true;break;}
        let m=match(line,/^\{[ \t]*"([a-zA-Z0-9.-]+)",[ \t]*"([A-Za-z0-9_-]+)",[ \t]*NDPI_PROTOCOL_([A-Z0-9_]+),/);
        if (!m || !safe_host(lc(m[1])) || length(m[2])>40 || !match(m[2],/^[A-Za-z0-9]/)) continue;
        let host=lc(m[1]), pair=[m[2],m[3]];
        if (host in table && sprintf('%J',table[host])!=sprintf('%J',pair)) table[host]=null;
        else table[host]=pair;
        count++;
    }
    if (!end || count<500) die('Incomplete nDPI hostname table. Your library was kept.');
    return table;
}
function valid_rules(rules,extra) {
    if (type(rules)!='array' || length(rules)>1024) return false;
    let ids={}, hosts={};
    for (let key in split(CATALOG_KEYS['6'],' ')) ids[key]=true;
    for (let key in extra) ids[key]=true;
    for (let r in rules) {
        if (type(r)!='array'||length(r)!=3||!safe_host(r[0])||hosts[r[0]]||
            type(r[1])!='string'||!match(r[1],/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/)||
            type(r[2])!='string'||!ids[r[2]]||r[2]=='UNKNOWN') return false;
        hosts[r[0]]=true;
    }
    return true;
}
function rule_diff(base,stable,extra) {
    let original=host_table(base), table=host_table(stable), rules=[], names={}, labels={};
    for (let host,p in original) if (p) names[lc(p[0])]=p[1];
    for (let host,p in table) {
        if (host in original || !p || (names[lc(p[0])] && names[lc(p[0])]!=p[1])) continue;
        if (match(host,/(^|\.)(amazonaws|cloudfront|akamaized|akamaihd|azureedge|googlevideo|googleusercontent|cloudflare|fastly)\.(net|com)$/)) continue;
        if (labels[p[1]] && labels[p[1]]!=p[0]) die('Ambiguous nDPI application name. Your library was kept.');
        labels[p[1]]=p[0];
        names[lc(p[0])]=p[1];
        push(rules,[host,p[0],p[1]]);
    }
    if (!valid_rules(rules,extra)) die('Incompatible hostname rules. Your library was kept.');
    return rules;
}
function saved_list(v) {
    let file=list_path(v);
    if (!stat(file)) return {extra:[],updated:0};
    let data=load(file);
    if (data?.version!=v || !valid_names(data?.extra) || !valid_rules(data.rules??[],data.extra) || type(data?.updated)!='int')
        die('The saved applications list cannot be verified.');
    return data;
}
function list_status(x) {
    let v=x.version, saved=saved_list(v), job=load(check_path(v));
    let hostApps={}, hostCount=length(saved.rules||[]);
    for (let r in saved.rules||[]) hostApps[r[2]]=r[1];
    let out={extra:saved.extra,updated:saved.updated,hostApps,hostCount};
    if (load(DIR+'change/request')?.library) {out.busy=true;out.applying=true;return out;}
    if (!job || job.serial!==x.serial) return out;
    if (job.busy) {
        if (time()-job.at>45) out.error='Check timed out. Please try again.';
        else out.busy=true;
    } else if (job.error) out.error=job.error;
    else {
        out.checked=job.at;
        if (type(job.rules)=="array" && (length(job.extra)>length(saved.extra) || length(job.rules)>hostCount)) {
            out.newHosts=length(job.rules)-hostCount;
            out.offer=job.id;
            out.additions=length(job.extra)-length(saved.extra);
        }
    }
    return out;
}
function parse_list(v,raw) {
    if (!length(raw) || length(raw)>98304) die('Could not download the stable list from GitHub.');
    let base=split(CATALOG_KEYS[''+v],' '), found={}, names=[], started=false, finished=false, end=false;
    for (let line in split(raw,'\n')) {
        line=trim(line);
        if (line=='typedef enum {') {
            if (started) die('Unexpected catalog structure.');
            started=true;
        } else if (line=='} ndpi_protocol_id_t;') finished=true;
        else if (finished && line=='#endif /* __NDPI_PROTOCOL_IDS_H__ */') end=true;
        else if (started && !finished && length(line)) {
            if (match(line,/^(\/\*|\*|IMPORTANT|before allocating |one of those |\(placeholders |The number of protocols )/)) continue;
            if (v==5 && line in ['#ifdef CUSTOM_NDPI_PROTOCOLS','#include "../../../nDPI-custom/custom_ndpi_protocol_ids.h"','#endif']) continue;
            let m=match(line,/^NDPI_PROTOCOL_([A-Z0-9_]+)[ \t]*=[ \t]*([0-9]+),([ \t]*\/\*.*\*\/)?$/);
            if (!m || int(m[2])!=length(names) || length(m[1])>64 || found[m[1]] ||
                match(m[1],/^FREE_/) || length(names)>=length(base)+256) die('Unexpected protocol identifiers.');
            found[m[1]]=true;
            push(names,m[1]);
        }
    }
    if (!started || !end || length(names)<length(base)) die('The stable list is incomplete.');
    for (let i=0;i<length(base);i++)
        if (names[i]!==base[i]) die('This list changes existing identifiers. Check for an engine update.');
    return slice(names,length(base));
}
const JOB='/var/run/afq-ndpi/';
function ndpi_job() {
    let pid=trim(readfile(JOB+'pid')||'');
    let busy=!!(match(pid,/^[0-9]+$/) && stat('/proc/'+pid));
    let message=trim(readfile(JOB+'status')||'');
    if (!busy && pid) message='Installation interrupted. Try again.';
    let installed=busy || pid ? '' : trim(readfile(JOB+'installed')||'');
    return {busy,message,installed};
}
function release_info(full) {
    let x=selected_release(), check=load(DIR+'upstream');
    if (check?.busy && time()-check.at>20) check={at:check.at,failed:true};
    if (full) {
        try { x.catalog=list_status(x); } catch (e) { x.catalog={extra:[],error:e.message}; }
        x.six=complete_release(6);
        x.five=complete_release(5);
    }
    x.check=check;
    x.install=ndpi_job();
    x.present=!!stat(BIN+'v6/libndpi.so.6');
    return x;
}
function release_check() {
    if (release_info(false).check?.busy) return;
    if (!stat(DIR) && !mkdir('/var/run/anyflow-dpi',0700)) die('Cannot create private runtime directory.');
    if (!store(DIR+'upstream',{busy:true,at:time()})) die('Could not start check.');
    if (system('umask 077; AFQ_NDPI_CHECK=1 ucode /usr/share/rpcd/ucode/anyflowdpi.uc </dev/null >/dev/null 2>&1 &')!=0)
        store(DIR+'upstream',{failed:true,at:time()});
}
function upstream_check() {
    let tag=null;
    // Explicit check only, a fixed HTTPS destination, no redirects or local identifiers.
    try {
        let raw=shell('curl -q -fsS --proto =https --max-time 8 --connect-timeout 4 --max-filesize 131072 --user-agent AnyFlowQoS --url https://api.github.com/repos/ntop/nDPI/releases/latest 2>/dev/null');
        if (length(raw) && length(raw)<=131072) {
            let r=json(raw);
            if (r.draft===false && r.prerelease===false && type(r.tag_name)=='string' &&
                match(r.tag_name,/^v?[0-9]{1,3}\.[0-9]{1,3}(\.[0-9]{1,3})?$/))
                tag=replace(r.tag_name,/^v/,'');
        }
    } catch (e) {}
    store(DIR+'upstream',{tag,failed:!tag,at:time()});
}

function caps(version,info) {
    version=version??selected_release().version;
    let ndpi=info?(version==6?info.six:info.five):complete_release(version);
    let joins=!!stat('/usr/share/ucode/anyflowqos/joinsig.uc') && !!stat('/usr/share/ucode/anyflowqos/learned.uc');
    let pc=!!stat('/usr/lib/libpcap.so.1') && !!stat(BIN+'v6/worker');
    let extra=pc && !!stat(BIN+'adaptive/extra');
    let copy=extra && !!stat('/sys/class/net/afqfp0') && !!match(shell('nft list chain ip anyflowqos_fp joins 2>/dev/null'),/dup to .*afqfp0/);
    let nf=!!(stat(BIN+'v6/nflog') && stat('/sys/module/nft_log') && stat('/sys/module/nfnetlink_log') &&
        stat('/sys/module/nf_conntrack_netlink') &&
        resolve_scope() && trim(readfile('/proc/sys/net/netfilter/nf_conntrack_acct')||'')=='1' &&
        !match(readfile('/proc/net/netfilter/nfnetlink_log')||'',/(^|\n)\s*751\s/));
    let tc=false;
    let offload=offload_state(shell("uci -q show 'firewall.@defaults[0]' 2>/dev/null"));
    return {ndpi,joins,pc,copy,extra,tc,nf,trial:null,offload,allLan:!!resolve_scope()};
}
function valid(p) {
    if (type(p)=='object' && !('capture' in p)) p.capture=0;
    if (!(p?.capture in [0,2048,4096])) return false;
    if (type(p)!='object' || length(keys(p))!=length(keys(DEFAULT))) return false;
    for (let k,v in DEFAULT) if (type(p[k])!=type(v)) return false;
    return (p.client=='' || ip_number(p.client)!=null) &&
        p.purpose in ['observe','discover'] && p.discovery in ['buffered','immediate'] && p.eye in ['buffered','immediate','copy','nf'] &&
        p.brain in ['anyflow','both'] && p.seconds in [30,120,180,300,480] &&
        (p.packets in [4,8,12,16] || (p.packets in [32,64] && p.ms==5000 && p.purpose=="observe" && p.eye in ["nf","copy"])) && p.ms in [500,1000,2000,5000] && p.slots in [16,32,64];
}
function available(p,c,eye) {
    return c.joins && (p.brain=='anyflow' || (p.brain=='both' && c.ndpi)) &&
        (eye=='tc'?c.tc:eye=='nf'?c.nf:eye=='copy'?c.copy:eye=='bpf'?c.extra:c.pc);
}
function current() {
    let saved=load(CFG);
    if (!stat(CFG)) return {settings:DEFAULT,revision:0};
    // Retained settings from the former labels-only mode must not block the panel.
    if (saved?.settings?.brain=='ndpi') saved.settings.brain='anyflow';
    if (!valid(saved?.settings) || type(saved?.revision)!='int' || !valid_scope(saved.scope??null)) die('Invalid DPI settings file');
    return saved;
}
function metrics(dir) {
    let m={labels:{},saved:{},exact:{},flows:0,two:0,up:0,down:0,size:0,full:0,errors:0};
    let lines=split(readfile(dir+'events')||'','\n');
    for (let l in lines) {
        if (l=='READY') m.ready=true;
          else if (l=='LABEL_WINDOW') m.windowed=true;
        if (l=='PRESSURE session') m.sessionFull=true;
        else if (l=='PRESSURE slots') m.slotsFull=true;
        else if (l=='LABEL_PRESSURE') m.labelPressure=true;
        else if (match(l,/^MAP_FULL [0-9]+$/)) m.mapFull=int(substr(l,9));
        else if (match(l,/^PREFIX [0-9]+$/)) m.prefixes=int(substr(l,7));
        if (index(l,'SAMPLE ')==0) {
            let a=split(l,' ');
            if (length(a)==8) {
                m.peak=int(a[3]); m.frames=int(a[4]); m.decoded=int(a[5]); m.drops=int(a[6]); m.openings=int(a[7]);
            }
        }
        else if (index(l,'COUNT ')==0) {
            let a=split(l,' ');
            if (length(a)==12 && a[9] in ['TCP','UDP']) {
                if (a[9]=='TCP') m.tcp=(m.tcp||0)+1;
                else m.udp=(m.udp||0)+1;
                m.attempted=(m.attempted||0)+int(a[10])+int(a[11]);
            } else if (length(a)!=9) continue;
            m.flows++; m.up+=int(a[2]); m.down+=int(a[3]);
            if (int(a[2]) && int(a[3])) m.two++;
            m.size+=int(a[6]); m.full+=int(a[7]); m.errors+=int(a[8]);
        }
        else if (index(l,'FLOW\t')==0) {
            let a=split(l,'\t');
            if (length(a)==17 && a[11]=='classified') m.labels[a[12]]=(m.labels[a[12]]||0)+1;
        }
        else if (index(l,'STAT\t')==0) {
            let a=split(l,'\t');
            m.calls=int(a[11]); m.overflow=int(a[9]); m.decoded=int(a[3]);
        }
        else if (index(l,'END ')==0) m.end=substr(l,4);
        else if (index(l,'SAVED ')==0 || index(l,'EXACT ')==0) {
            try { m[index(l,'SAVED ')==0?'saved':'exact']=json(substr(l,6)); } catch(e) {}
        }
    }
    return m;
}
// Read existing stock telemetry. Never start a reader or enumerate conntrack here.
function everyday(now) {
    let s=load('/tmp/anyflowqos-state.json');
    let pid=trim(readfile('/tmp/anyflowqos-firstpkt.raw.pid')||'');
    let copies=readfile('/sys/class/net/afqfp0/statistics/tx_packets');
    let reader=!!match(pid,/^[1-9][0-9]*$/) && trim(readfile('/proc/'+pid+'/comm')||'')=='tcpdump'
        && index(readfile('/proc/'+pid+'/cmdline')||'','afqfp0')>=0;
    let age=type(s?.time)=='int'?now-s.time:null;
    let fresh=age!=null && age>=0 && age<=6 && type(s?.recognized)=='array';
    let r={fresh,age,eye:!!(reader && copies!=null),copies:copies!=null?int(copies):null,
           wan:null,total:0,rows:[]};
    if (!fresh) return r;
    r.wan=s.shaping?.on;
    r.reason=s.shaping?.reason;
    r.total=length(s.recognized);
    let other=[];
    for (let row in s.recognized) {
        let m=match(row.conn||'',/^(udp|tcp) ([0-9.]+):(\d+) [0-9.]+:(\d+)$/);
        if (!m) continue;
        let lane=row.detect_only?null:row.queue;
        let out=lane in ['Voice','Gaming']?r.rows:other;
        if (length(out)<48) push(out,{client:m[2],local:int(m[3]),port:int(m[4]),proto:uc(m[1]),
            name:row.flow,by:row.by,lane});
    }
    for (let row in other) if (length(r.rows)<48) push(r.rows,row);
    return r;
}
function session_dead(root) {
    let dir=stat(root+'running');
    if (!dir || stat(root+'running/file-swap')) return false;
    let token=match(trim(readfile(root+'running/owner')||''),/^([1-9]\d*) (\d+)$/);
    // Startup and teardown normally take a fraction of a second. An ownerless
    // reservation is recoverable after a grace period, even if rpcd died.
    if (!token) return time()-dir.mtime>=15;
    let fields=split(readfile('/proc/'+token[1]+'/stat')||'',' ');
    return fields[2]=='Z' || fields[21]!==token[2];
}
// SPDX-License-Identifier: GPL-3.0-or-later
// Discovery is a separate, temporary job. Never save its device or change
// Everyday startup. The launch path and supervisor are shared, not their files.
const REC=DIR+'discovery/';
function job_command(dir,plan) {
    return dir==REC?'AFQ_DISCOVERY=1 sh '+BIN+'discovery64/session.sh ':'sh '+BIN+(plan?.packets in [32,64]?'adaptive/session.sh ':'session.sh ');
}
function launch(dir,plan,macs,version) {
    version=version??selected_release().version;
    plan.release=version;
    if (!trim(shell('command -v flock'))) die('The optional DPI session needs flock for safe cleanup.');
    if (!stat(DIR) && !mkdir('/var/run/anyflow-dpi',0700)) die('Cannot create private session');
    if (dir==REC && !stat(REC) && !mkdir(DIR+'discovery',0700)) die('Cannot create the recording folder');
    if (!mkdir(dir+'running',0700)) die('Worker busy');
    // Close the race with the updater acquiring its lock since control() began.
    if (stat('/tmp/afq-observation-files.lock') || stat(DIR+'running/file-swap')) {
        rmdir(dir+'running');
        die('DPI update in progress. Try again shortly.');
    }
    let id=stat(dir+'running').inode;
    if (dir==REC) plan.id=''+id;
    let args=join(' ',[plan.seconds,plan.eye,plan.brain,plan.packets,plan.ms,plan.slots,
        plan.client,plan.continuous?'follow':'timed',macs,id]);
    if (!store(dir+'plan',plan)) {
        rmdir(dir+'running');
        die('Could not save the session plan');
    }
    for (let k in ['stage','events','preview','stop','block','fallback','review','review.new']) unlink(dir+k);
    if (writefile(dir+'stage','Starting')!=8 ||
        system('AFQ_NF_CAPTURE='+(plan.capture??0)+' '+(version==6?'AFQ_ENGINE6=1 ':'')+job_command(dir,plan)+'--watch '+args+' </dev/null >/dev/null 2>&1 &')!=0) {
        writefile(dir+'stage','Start failed');
        rmdir(dir+'running');
        die('Could not start the Worker');
    }
}
function stop_job(dir) {
    if (session_dead(dir)) {
        let eye=load(dir+'plan')?.eye;
        if (dir==REC || !(eye in ['buffered','immediate','copy','nf','tc','bpf'])) eye='unknown';
        let inode=stat(dir+'running')?.inode;
        if (inode && system(job_command(dir)+'--recover '+eye+' '+inode+' </dev/null >/dev/null 2>&1 &')!=0)
            die('Unable to start cleanup. Try Stop again.');
    } else if (stat(dir+'running') && writefile(dir+'stop','1')!=1) die('Cannot stop the Worker');
}
function recording_status(light) {
    let plan=load(REC+'plan'), running=!!stat(REC+'running');
    let r={ok:true,running,plan,stage:trim(readfile(REC+'stage')||'Idle')};
    if (running) {
        r.id=''+stat(REC+'running')?.inode;
        if (session_dead(REC)) { r.interrupted=true; r.stage='Interrupted'; }
        else if (stat(REC+'stop')) r.stage='Stopping';
    } else if (plan && !light) {
        r.metrics=metrics(REC);
        if (plan.brain!='ndpi' && r.stage in ['Complete','Stopped','Packet limit reached']) {
            let review=load(REC+'review');
            if (review && review.started==plan.started && review.client==plan.client &&
                type(review.items)=='array' && length(review.items)<=64 && !stat(REC+'running'))
                r.review=review;
        }
    }
    return r;
}
function recording_control(a) {
    let active=stat(REC+'running'), prev=load(REC+'plan');
    if (a.action!='record') {
        if (a.text!==(''+(active?.inode??prev?.id??''))) die('The recording changed. Refresh and try again.');
        if (a.action=='stop_record') { if (active) stop_job(REC); return; }
        if (active) die('Stop Discovery before clearing its results.');
        for (let k in ['stage','plan','events','preview','stop','block','review','review.new']) unlink(REC+k);
        return;
    }
    if (active) die('Discovery is already recording.');
    if (stat(DIR+'running') && load(DIR+'plan')?.continuous!==true) die('Finish the timed Eye test first.');
    if (type(a.text)!='string' || length(a.text)>512) die('Invalid recording options');
    let x=json(a.text);
    if (type(x)!='object' || !device_id(x.mac) || type(x.client)!='string' ||
        type(x.seconds)!='int' || !(x.seconds in [30,120,180,300,480,600]) ||
        !(x.eye in ['buffered','immediate']) || !(x.brain in ['anyflow','both']) ||
        (x.previous??'')!==(prev?.id??'')) die('Check the recording options and refresh.');
    let ids={}, devices=hosts(ids);
    if (!(x.client in devices) || ids[x.client]!==x.mac) die('Device changed. Refresh and select again.');
    if (!available(x,caps(),x.eye)) die('Discovery Eye or Brain unavailable.');
    let free=match(readfile('/proc/meminfo'),/MemAvailable:\s+(\d+)/);
    if (!free || int(free[1])<262144) die('Not enough free memory to record.');
    let p=current().settings;
    launch(REC,{purpose:'discover',started:time(),eye:x.eye,client:x.client,brain:x.brain,
        seconds:x.seconds,packets:64,ms:10000,slots:p.slots,managed:true},x.mac);
}
// SPDX-License-Identifier: GPL-3.0-or-later
// Run only for a live Everyday settings change. The request and result stay in
// router RAM. The saved startup plan remains valid until its replacement is ready.
const CHANGE=DIR+'change/';
function run_id() {
    let st=stat(DIR+'running');
    return st?''+st.inode:null;
}
function finish_change(id,ok,message) {
    if (id!==(''+stat(CHANGE)?.inode)) return;
    store(DIR+'changed',{id,ok,message});
    for (let key in ['request','request.new','owner']) unlink(CHANGE+key);
    rmdir(CHANGE);
}
function changing() {
    let d=stat(CHANGE);
    if (!d) return null;
    let id=''+d.inode, owner=trim(readfile(CHANGE+'owner')||'');
    if (!owner && time()-d.mtime<15) return id;
    let token=match(owner,/^([1-9]\d*) (\d+)$/);
    if (token) {
        let fields=split(readfile('/proc/'+token[1]+'/stat')||'',' ');
        if (fields[2]!='Z' && fields[21]===token[2]) return id;
    }
    finish_change(id,false,'Restart interrupted. Check the current Eye before retrying.');
    return null;
}
function check_session(run) {
    let p=load(DIR+'plan');
    if (!run || run!==run_id() || p?.continuous!==true || session_dead(DIR) ||
        stat(DIR+'stop') || stat(DIR+'done') || trim(readfile(DIR+'stage')||'')!='Observing')
        die('Recognition changed. Refresh the page and try again.');
}
function status(full,probe,light) {
    let running=!!stat(DIR+'running'), plan=load(DIR+'plan');
    let r={ok:true,running,plan,now:time(),stage:trim(readfile(DIR+'stage')||'Idle')};
    if (plan?.continuous && plan.eye=='nf') {
        let reason=trim(readfile(DIR+'fallback')||'');
        if (reason in ['unavailable','interrupted']) {
            r.fallback=reason;
            r.activeEye='copy';
        }
    }
    if (running && session_dead(DIR)) {
        r.interrupted=true;
        if (r.stage in ['Observing','Starting','Matching']) r.stage='Observation interrupted';
    }
    r.recording=recording_status(light && !full);
    let saved=load(CFG);
    r.resume=saved?.resume===true;
    r.revision=saved?.revision??0;
    r.run=run_id();
    r.changing=changing();
    r.release=release_info(full);
    if (!r.changing) r.changed=load(DIR+'changed');
    r.everyday=everyday(r.now);
    // Idle tabs only need to detect a change. Skip the previous session log,
    // device enumeration and dependency checks until a full result is needed.
    if (probe && !full && !running) { r.probe=true; return r; }
    if (plan) {
        r.metrics=metrics(DIR);
        r.preview=load(DIR+'preview');
        if (!running && plan.purpose=='discover' && plan.brain!='ndpi' &&
            r.stage in ['Complete','Stopped','Packet limit reached']) {
            let review=load(DIR+'review');
            if (review && review.started==plan.started && review.client==plan.client &&
                type(review.items)=='array' && length(review.items)<=64 && !stat(DIR+'running'))
                r.review=review;
        }
        if (r.interrupted) r.preview=null;
        if (plan.continuous) r.block=int(readfile(DIR+'block')||'1');
        if (running && r.stage=='Observing' && plan.brain!='anyflow') {
            // TCP label records carry an explicit suffix. Ignore lifetime markers.
            let labels={};
            for (let line in split(readfile(DIR+'labels')||'','\n')) {
                let a=split(line,' ');
                if ((length(a)==4 || (length(a)==5 && a[4]=='TCP')) &&
                    a[2]!='-' && match(a[2],/^[A-Za-z0-9_.-]+$/))
                    labels[a[2]]=(labels[a[2]]||0)+1;
            }
            r.metrics.liveLabels=labels;
        }
    }
    if (full) {
        let cfg=current();
        r.settings={...cfg.settings,scope:cfg.scope??null}; r.revision=cfg.revision;
        r.identities={}; r.devices=hosts(r.identities); r.caps=caps(r.release.version,r.release);
    }
    return r;
}
// Stored with the versioned device selection. Saving different settings
// removes the opt-in. A boot attempt must match this very same revision.
function set_resume(enable,revision) {
    let cfg=current();
    if (revision!==null && revision!==cfg.revision) die('Settings changed. Refresh the DPI page.');
    if (enable) {
        let p=cfg.settings;
        if (p.purpose!='observe' || !(p.eye in ['nf','copy']) || p.client ||
            !('scope' in cfg) || (cfg.scope!==null && !length(cfg.scope)))
            die('Save NFLOG or bounded libpcap with an Everyday device selection first.');
        // When idle, opt in for the next boot without starting an observer.
        // An old plan left in RAM describes the last test, not today's settings.
        if (stat(DIR+'running')) {
            let plan=load(DIR+'plan');
            if (session_dead(DIR) || stat(DIR+'stop') || plan?.continuous!==true ||
                plan.eye!=p.eye || plan.brain!=p.brain ||
                (cfg.scope===null ? plan.all!==true : !length(plan.selected||[])))
                die('Wait for the current test to finish.');
        }
    }
    if ((cfg.resume===true)==enable) return;
    if (enable) cfg.resume=true;
    else delete cfg.resume;
    cfg.revision++;
    if (!store(CFG,cfg)) die('Could not save the automatic startup preference.');
}

function prepare(a,cfg,preflight) {
    let p=cfg.settings, scope=cfg.scope??null;
    if (a.action in ['save','apply']) {
        if (type(a.text)!='string'||length(a.text)>2048) die('Invalid settings');
        p=json(a.text);
        if (type(p)!='object') die('Invalid settings');
        if ('scope' in p) { scope=p.scope; delete p.scope; }
    }
    if (!valid(p) || !valid_scope(scope)) die('Invalid or incompatible settings');
    // A legacy saved single-PC request remains narrow until explicitly
    // saved from the new page. Discovery always uses its own client.
    let real=p.purpose=='observe', group=real && scope!==null;
    let all=real && scope===null && !p.client;
    if (!resolve_scope()) die('Recognition needs one active IPv4 LAN and a distinct WAN. Check the interface settings.');
    if (group && p.client) die('Everyday devices come from the checked list');
    let follow=a.action in ['follow','resume','apply'];
    if (a.action=='resume' && (cfg.resume!==true || p.client || !everyday(time()).fresh))
        die('Automatic startup is off or the Watcher is not ready.');
    if (follow && (!real || !(p.eye in ['copy','nf'])))
        die('Continuous observation requires NFLOG or bounded libpcap');
    if (!follow && a.action!='save' && a.action!=p.purpose) die('Save the selected task before starting');
    let eye=p.purpose=='discover'?p.discovery:p.eye;
    let ids={}, devices=hosts(ids), clients=[], macs=[];
    if (p.client && !(p.client in devices)) die('Select a current LAN device');
    if (scope!==null) {
        for (let mac in scope) {
            let ip=null;
            for (let addr,id in ids) if (id==mac) ip=addr;
            if (ip) { push(clients,ip); push(macs,mac); }
            else if (!(mac in (cfg.scope||[]))) die('Device changed. Refresh and select again.');
        }
    }
    let c=caps(a.release);
    // A current listener makes the NFLOG group appear busy to a second probe.
    if (preflight && load(DIR+'plan')?.eye=='nf' && !stat(DIR+'fallback')) c.nf=true;
    let backup=real && eye=='nf' && (follow || a.action=='save') && available(p,c,'copy');
    if (p.packets in [32,64] && (!stat(BIN+'adaptive/nflog') || !stat(BIN+'adaptive/extra') || !stat(BIN+'adaptive/session.sh')))
        die('Adaptive inspection files are missing. Choose a standard limit.');
    if (!available(p,c,eye) && !backup) die('Eye or Brain unavailable. Refresh the router check.');
    if (a.action=='save') {
        if ((sprintf('%J',p)!=sprintf('%J',cfg.settings) || sprintf('%J',scope)!=sprintf('%J',cfg.scope??null)) &&
            !store(CFG,{settings:p,scope,revision:cfg.revision+1,
                resume:cfg.resume===true && real && !p.client && eye in ['nf','copy'] &&
                    (scope===null || length(scope)>0)}))
            die('Could not verify DPI settings');
        return status(true);
    }
    if (group && !length(clients)) die('No selected devices are online');
    if (!group && !all && !p.client) die('Choose a LAN device for Discovery and save first');
    if (!group && !all && !device_id(ids[p.client])) die('Device identity unavailable or ambiguous. Refresh and select again.');
    let free=match(readfile('/proc/meminfo'),/MemAvailable:\s+(\d+)/);
    if (!free || int(free[1])<262144) die('Recognition requires at least 256 MiB of available RAM');
    if (follow && (eye=='copy' || !c.nf) && !everyday(time()).eye) die('Stock opening reader unavailable');
    let tc=eye=='tc', plan={purpose:p.purpose,started:time(),eye,client:p.client,brain:p.brain,
        seconds:tc?18:follow?480:p.seconds,packets:tc?4:p.packets,ms:tc?5000:p.ms,slots:tc?128:p.slots,capture:p.capture};
    if (group) { plan.client=join(',',clients); plan.selected=clients; }
    if (all) { plan.client='lan'; plan.all=true; }
    if (follow) plan.continuous=true;
    plan.managed=true;
    return {settings:p,scope,plan,macs:all?'lan':group?join(',',macs):ids[p.client]};
}
function queue_change(job) {
    if (!mkdir(DIR+'change',0700)) die('Recognition is already restarting.');
    let id=''+stat(CHANGE).inode;
    if (stat('/tmp/afq-observation-files.lock') || !store(CHANGE+'request',job) ||
        system('umask 077; AFQ_DPI_CHANGE='+id+' ucode /usr/share/rpcd/ucode/anyflowdpi.uc </dev/null >/dev/null 2>&1 &')!=0) {
        finish_change(id,false,'Could not schedule the Everyday restart.');
        die('Could not schedule the Everyday restart.');
    }
    return job.action=='release'?{...status(false),switchId:id}:{...status(false),accepted:id};
}
function begin_change(a,cfg) {
    if (type(a.text)!='string' || length(a.text)>2304) die('Invalid settings');
    let x=json(a.text);
    check_session(x?.run);
    if (type(x.settings)!='object' || !('scope' in x.settings) || x.settings.client!='')
        die('Choose Everyday devices first.');
    let job={action:'apply',revision:cfg.revision,run:x.run,text:sprintf('%J',x.settings)};
    prepare(job,cfg,true);
    return queue_change(job);
}
// The helper has a separate process so rpcd remains available during cleanup.
// Stop targets only the old Everyday Worker. Never clear its boot preference.
function wait_out(id) {
    if (run_id()===id) stop_job(DIR);
    for (let i=0;i<75 && run_id()===id;i++) sleep(200);
    if (run_id()) die('The previous Worker has not exited.');
}
function wait_ready(id) {
    if (!id) die('Worker did not start.');
    for (let i=0;i<75 && run_id()===id;i++) {
        if (trim(readfile(DIR+'stage')||'')=='Observing' && !stat(DIR+'stop') &&
            !stat(DIR+'done') && !session_dead(DIR)) return;
        sleep(200);
    }
    die('The replacement Worker did not become ready.');
}
// SPDX-License-Identifier: GPL-3.0-or-later
function change_worker(id) {
    if ((''+stat(CHANGE)?.inode)!==id) return;
    let mine=split(readfile('/proc/self/stat')||'',' ');
    let token=mine[0]+' '+mine[21];
    if (!mine[21] || writefile(CHANGE+'owner',token)!=length(token)) {
        finish_change(id,false,'Unable to register the restart.'); return;
    }
    let old=null, stopping=false, candidate=null, priorList=null, library=false;
    try {
        let job=load(CHANGE+'request');
        library=!!job?.library;
        old=current();
        if (job?.revision!==old.revision || stat('/tmp/afq-observation-files.lock')) die('Settings changed.');

        check_session(job.run);
        prepare(job,old,true);
        if ((''+stat(CHANGE)?.inode)!==id) die('Request expired.');
        stopping=true;
        wait_out(job.run);
        if (library) {
            if (old.settings.brain!='both') die('Hybrid settings changed.');
            priorList=saved_list(6);
            if (!store(list_path(6),job.library)) die('Could not save the nDPI library.');
        }
        // Recheck the MACs, addresses and NFLOG availability after releasing the old Eye.
        let next=prepare(job,old,false);
        launch(DIR,next.plan,next.macs);
        candidate=run_id();
        wait_ready(candidate);
        if (current().revision!==old.revision) die('Settings changed.');
        if (!library && !store(CFG,{...old,settings:next.settings,scope:next.scope,revision:old.revision+1}))
            die('Could not verify saved settings.');
        finish_change(id,true,'Saved. Everyday recognition restarted.');
    } catch (err) {
        let message=err.message||'The requested settings could not be applied.';
        if (library) {
            if (priorList && !store(list_path(6),{...priorList,version:6})) message+=' Check the saved nDPI library.';
            let path=check_path(6);
            store(path,{serial:load(path)?.serial,error:message});
        }
        if (stopping) {
            try {
                if (candidate && run_id()===candidate) wait_out(candidate);
                if (run_id() || current().revision!==old.revision) die('Check current settings.');
                let prior=prepare({action:'follow'},old,false);
                launch(DIR,prior.plan,prior.macs);
                wait_ready(run_id());
                message+=' Previous recognition settings restored.';
            } catch (e) {
                message+=' Check the Everyday Eye before retrying.';
            }
        }
        finish_change(id,false,message);
    }
}

function install_ndpi(a) {
    if (a.text!='personal-non-revenue') die('Confirm personal non-revenue use first.');
    if (changing() || ndpi_job().busy) die('An installation is already running.');
    if (complete_release(6)) die('nDPI 6.0 is already installed.');
    if (system('sh /usr/lib/anyflowqos/dpi/install-ndpi.sh start')!=0)
        die('Could not start the nDPI installer.');
    return status(true);
}
// Only application names and exact domains are passed to the review panel.
const NETIFY_JOB=DIR+'netify-check';
function fetch_netify(id) {
    let job=load(NETIFY_JOB);
    if (!job?.busy || job.id!==id) return;
    let result={id,at:time()};
    try {
        let raw=shell('curl -qfsS --proto =https --connect-timeout 6 --max-time 20 --limit-rate 256K --max-filesize 524288 --url https://gitlab.com/netify.ai/public/netify-agent/-/raw/master/deploy/netify-apps.conf 2>/dev/null');
        if (index(raw,'# Netify Application Signatures')!=0 || length(raw)>524288 ||
            index(raw,'Licensed under the Apache License, Version 2.0')<0)
            die('Could not verify Netify signatures. Your definitions were kept.');
        let lines=[],apps=0,domains=0;
        for (let row in split(raw,'\n')) {
            let line=trim(row);
            if (index(line,'app:')==0 || index(line,'dom:')==0) {
                let fields=split(line,':');
                if (length(fields)!=3 || !length(fields[1]) || length(fields[1])>10 ||
                    !length(fields[2]) || length(fields[2])>254 || match(fields[1],/[^0-9]/) ||
                    match(fields[2],/[^a-zA-Z0-9._+ -]/))
                    die('Unexpected Netify format. Your definitions were kept.');
                if (index(line,'app:')==0) apps++; else domains++;
                push(lines,line);
            }
        }
        if (!apps || !domains || length(lines)>12000) die('Incomplete or oversized Netify list.');
        result.records=join('\n',lines);
        if (length(result.records)>245760) die('Netify list is too large for review.');
    } catch(e) { delete result.records; result.error=e.message||'Netify check failed.'; }
    if (load(NETIFY_JOB)?.id===id) store(NETIFY_JOB,result);
}
function netify_control(a) {
    let job=load(NETIFY_JOB);
    if (a.action=='netify_poll') {
        if (!job || job.id!==a.text || time()-job.at>40) die('Netify check expired. Try again.');
        if (job.error) die(job.error);
        return {ok:true,busy:!!job.busy,records:job.records};
    }
    if (job?.busy && time()-job.at<25) return {ok:true,busy:true,id:job.id};
    if (!stat(DIR) && !mkdir('/var/run/anyflow-dpi',0700)) die('Cannot create check folder.');
    let id=trim(readfile('/proc/sys/kernel/random/uuid')||'');
    if (!match(id,/^[0-9a-f-]{36}$/) || !store(NETIFY_JOB,{busy:true,id,at:time()}))
        die('Cannot start Netify check.');
    if (system('umask 077; AFQ_NETIFY_ID='+id+' ucode /usr/share/rpcd/ucode/anyflowdpi.uc </dev/null >/dev/null 2>&1 &')!=0) {
        unlink(NETIFY_JOB);
        die('Cannot start Netify check.');
    }
    return {ok:true,busy:true,id};
}
function download_rules(extra) {
    let url='https://raw.githubusercontent.com/ntop/nDPI/', path='/src/lib/ndpi_content_match.c.inc';
    let curl='curl -q -fsS --proto =https --max-time 10 --connect-timeout 5 --max-filesize 524288 --user-agent AnyFlowQoS --url ';
    let base=DIR+'ndpi-hosts-base', next=DIR+'ndpi-hosts-stable';
    try {
        if (system(curl+url+'6.0-stable'+path+' -o '+next+' 2>/dev/null')!=0) die('Could not download nDPI hostname rules.');
        if (split(shell('sha256sum '+next),' ')[0]==BASE_SHA) {unlink(next);return [];}
        if (system(curl+url+'6.0'+path+' -o '+base+' 2>/dev/null')!=0 ||
            split(shell('sha256sum '+base),' ')[0]!=BASE_SHA) die('Cannot verify the original nDPI 6.0 hostname table.');
        let rules=rule_diff(readfile(base),readfile(next),extra);
        unlink(base);unlink(next);
        return rules;
    } catch(e) { unlink(base);unlink(next);die(e.message); }
}
function render_rules() {
    let data=saved_list(6);
    for (let r in data.rules||[]) printf('host:"%s"@%s\n',r[0],r[1]);
}
function check_catalog(v,id) {
    if (v!==6) return;
    let path=check_path(v),job=load(path);
    if (!job?.busy || job.id!==id) return;
    let result={id,serial:job.serial};
    try {
        let url='https://raw.githubusercontent.com/ntop/nDPI/6.0-stable/src/include/ndpi_protocol_ids.h';
        let raw=shell('curl -q -fsS --proto =https --max-time 10 --connect-timeout 5 --max-filesize 98304 --user-agent AnyFlowQoS --url '+url+' 2>/dev/null');
        let next=parse_list(v,raw),current=saved_list(v);
        for (let i=0;i<length(current.extra);i++)
            if (current.extra[i]!==next[i]) die('The stable list conflicts with saved entries. Your library was kept.');
        let rules=download_rules(next), byHost={};
        for (let r in rules) byHost[r[0]]=r;
        for (let r in current.rules||[]) if (sprintf('%J',byHost[r[0]])!=sprintf('%J',r))
            die('Upstream removed or changed a hostname rule. Your library was kept.');
        result.extra=next;
        result.rules=rules;
    } catch(e) { result.error=e.message||'Could not verify nDPI data.'; }
    result.at=time();
    if (load(path)?.id===id) store(path,result);
}
function catalog_control(a) {
    let data=json(a.text), x=selected_release(),v=x.version,path=check_path(v);
    if (data?.version!==v || data?.serial!==x.serial) die('nDPI changed. Refresh before checking the list.');
    let state=list_status(x);
    if (a.action=='catalog_check') {
        if (!stat(DIR) && !mkdir('/var/run/anyflow-dpi',0700)) die('Cannot create the check folder.');
        if (!state.busy) {
            let id=trim(readfile('/proc/sys/kernel/random/uuid')||'');
            if (!match(id,/^[0-9a-f-]{36}$/) || !store(path,{id,serial:x.serial,busy:true,at:time()}))
                die('Could not start the list check.');
            if (system('umask 077; AFQ_LIST_VERSION='+v+' AFQ_LIST_ID='+id+' ucode /usr/share/rpcd/ucode/anyflowdpi.uc </dev/null >/dev/null 2>&1 &')!=0)
                store(path,{serial:x.serial,error:'Could not start the list check.'});
        }
    } else {
        let job=load(path);
        if (!state.offer || state.offer!==data.offer || job?.id!==data.offer ||
            job.serial!==x.serial || !valid_names(job.extra) || !valid_rules(job.rules,job.extra) || time()-job.at>1800)
            die('This list offer expired. Check again.');
        let library={version:v,extra:job.extra,rules:job.rules,updated:time()};
        let plan=load(DIR+'plan'), run=run_id();
        if (state.newHosts && run && plan?.brain=='both') {
            if (!plan.continuous) die('Finish the current test before updating.');
            check_session(run);
            let cfg=current(), request={action:'follow',revision:cfg.revision,run,library};
            prepare(request,cfg,true);
            queue_change(request);
        } else if (!store(list_path(v),library)) die('Could not save the nDPI library.');
    }
    return {ok:true,release:{...x,catalog:list_status(x)}};
}

function control(a) {
    if (a.action in ['netify_check','netify_poll']) return netify_control(a);
    if (stat('/tmp/afq-observation-files.lock')) die('DPI update in progress. Try again shortly.');
    if (a.action in ['catalog_check','catalog_apply']) {
        if (changing()) die('Wait for the version change to finish.');
        return catalog_control(a);
    }
    if (a.action=='check_release') { release_check(); return status(true); }
    if (a.action=='install_ndpi') return install_ndpi(a);
    if (a.action=='record' && changing() && load(CHANGE+'request')?.action=='release')
        die('Wait for the version switch before recording.');
    if (a.action in ['record','stop_record','clear_record']) {
        recording_control(a);
        return status(false);
    }
    if (changing()) die('Everyday recognition is restarting. Try again shortly.');
    if (a.action in ['remember','forget']) {
        set_resume(a.action=='remember',a.revision);
        return status(true);
    }
    if (a.action=='stop') {
        if (load(CFG)?.resume===true && load(DIR+'plan')?.continuous)
            set_resume(false,null);
        stop_job(DIR);
        return status(false);
    }
    if (a.action in ['observe','discover'] && stat(REC+'running')) die('Finish Discovery before a timed test.');
    if (a.action!='apply' && stat(DIR+'running')) die('An observation is already running');
    if (a.action=='clear') {
        for (let k in ['stage','plan','events','preview','stop','block','fallback','review','review.new']) unlink(DIR+k);
        return status(false);
    }
    if (!(a.action in ['save','discover','observe','follow','resume','apply'])) die('Unknown action');
    let cfg=current();
    if (a.revision!==cfg.revision) die('Settings changed. Reload the saved settings.');
    if (a.action=='apply') return begin_change(a,cfg);
    let next=prepare(a,cfg,false);
    if (a.action=='save') return next;
    launch(DIR,next.plan,next.macs);
    return status(false);
}
function safe(fn) {
    try { return fn(); } catch(e) { return {ok:false,error:e.message||'DPI request failed'}; }
}
if (getenv('AFQ_NETIFY_ID')) { fetch_netify(getenv('AFQ_NETIFY_ID')); exit(0); }
if (getenv('AFQ_RENDER_NDPI')) { render_rules(); exit(0); }
if (getenv('AFQ_LIST_ID')) { check_catalog(int(getenv('AFQ_LIST_VERSION')),getenv('AFQ_LIST_ID')); exit(0); }
if (getenv('AFQ_NDPI_CHECK')) { upstream_check(); exit(0); }
if (getenv('AFQ_DPI_CHANGE')) {
    change_worker(getenv('AFQ_DPI_CHANGE'));
    exit(0);
}
return {'anyflowqos.dpi':{
    status:{args:{full:false,probe:false,light:false,catalog:false},call:function(req){ return safe(()=>{
        let r=status(req.args.full,req.args.probe,req.args.light);
        if (req.args.catalog && !req.args.full) r.release.catalog=list_status(r.release);
        return r;
    }); }},
    control:{args:{action:'',text:'',revision:0},call:function(req){ return safe(()=>control(req.args)); }}
}};
