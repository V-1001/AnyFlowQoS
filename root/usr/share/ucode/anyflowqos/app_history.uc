// Independent direct SNI and nDPI evidence. The display snapshot is never read by the matcher.
'use strict';
import { readfile, open, stat, lstat, mkdir, rename, writefile } from 'fs';
import { catalog_name } from 'anyflowqos.catalog';
function under(name,base) {
    return name==base || substr(name,-length(base)-1)=='.'+base;
}
export function app_key(app) {
    let k=lc(app);
    if (k=='apple-itunes') return 'appleitunes';
    if (k=='microsoftonedrive') return 'ms_onedrive';
    return k=='windows-update' ? 'windowsupdate' : k;
};
// Service-specific roots. Never infer a workload from a generic CDN or publisher.
const services={
    'teams.microsoft.com':'Teams', 'wechat.com':'WeChat', 'webex.com':'Webex',
    'whispersystems.org':'Signal', 'sec-tunnel.com':'OperaVPN',
    'polargrizzly.com':'TunnelBear', 'lagofast.com':'LagoFast',
    'gearupportal.com':'GearUP_Booster', 'rockstargames.com':'RockstarGames',
    'roblox.com':'Roblox', 'playstation.com':'Playstation', 'baas.nintendo.com':'Nintendo',
    'codmwest.com':'CoD_Mobile', 'gaijinent.com':'GaijinEntertainment',
    'dazn.com':'Dazn', 'dazn-api.com':'Dazn', 'indazn.com':'Dazn',
    'iqiyi.com':'iQIYI', 'pluralsight.com':'Pluralsight', 'bloomberg.com':'Bloomberg',
    'viber.com':'Viber', 'line-apps.com':'Line', 'dingtalk.com':'DingTalk',
    'nordvpn.com':'NordVPN', 'speedtest.net':'Ookla', 'crashlytics.com':'Crashlytics',
    'itunes.apple.com':'AppleiTunes', 'push.apple.com':'ApplePush',
    'libp2p.io':'libp2p', 'ntop.org':'ntop', 'icloud.com':'AppleiCloud',
    'whatsapp.com':'WhatsApp', 'cdn.whatsapp.net':'WhatsAppFiles',
    'mmg-fna.whatsapp.net':'WhatsAppFiles', 'userapi.com':'VK',
    'tiktokv.com':'TikTok', 'tunnelbear.com':'TunnelBear', 'rsg.sc':'RockstarGames',
    'cloudmatchbeta.nvidiagrid.net':'GeForceNow', 'crossout.net':'GaijinEntertainment',
    'nie.easebar.com':'NetEaseGames', 'dota2.com':'Dota2', 'xbox.com':'Xbox',
    'vivox.com':'Vivox', '6fast.com':'LagoFast', 'fuze.com':'Fuze',
    'vimeocdn.com':'Vimeo', 'disney-plus.net':'DisneyPlus', 'last.fm':'LastFM',
    'primevideo.com':'AmazonVideo', 'iflix.com':'IFLIX', 'discomax.com':'HBO',
    'accuweather.com':'AccuWeather', 'badoo.com':'Badoo', 'gitlab.com':'GitLab',
    'cnn.com':'CNN', 'ebay.com':'eBay', 'linkedin.com':'LinkedIn',
    'adobeconnect.com':'AdobeConnect', 'shein.com':'Shein', 'temu.com':'Temu',
    'taobao.com':'Taobao', 'utorrent.com':'BitTorrent', 'naver.com':'Naver',
    'drive.google.com':'GoogleDrive', 'play.google.com':'PlayStore',
    'doh.dns.snopyta.org':'DoH_DoT', 'google-analytics.com':'GoogleAnalytics',
    'googletagmanager.com':'GoogleTagManager', 'bing.com':'Bing',
    'aria.microsoft.com':'MicrosoftTelemetry', 'msads.net':'MicrosoftAdvertising',
    'snapcraft.io':'Snapcraft', 'simplednscrypt.org':'SimpleDNSCrypt'
};
const exactServices={
    'api.cloudflareclient.com':'CloudflareWarp', 'play.googleapis.com':'PlayStore',
    'proxy.googlezip.net':'DataSaver', 'teams.office.com':'Teams',
    'edge-mqtt.facebook.com':'FacebookMessenger', 'mqtt-mini.facebook.com':'FacebookMessenger',
    'android.clients.google.com':'PlayStore', 'dns.cloudflare.com':'DoH_DoT',
    'accounts.ea.com':'ElectronicArts', 'origin-a.akamaihd.net':'ElectronicArts',
    'help.salesforce.com':'Salesforce', 'account.proton.me':'Proton',
    'ocs.labgency.ws':'OCS', 'msg.qy.net':'iQIYI', 'res.wx.qq.com':'QQ',
    'feodotracker.abuse.ch':'Cybersec', 'eu-api.asm.skype.com':'Teams',
    'www.amazon.com':'Amazon', 'www.google.com':'Google', 'www.google.it':'Google',
    'app-measurement.com':'GoogleAnalytics', 'upload.wikimedia.org':'Wikimedia',
    'safebrowsing.googleusercontent.com':'GoogleSafeBrowsing',
    'vod-gcs-cedexis.cbsaavideo.com':'ParamountPlus'
};
// Shared infrastructure labels are for display only. They cannot select a queue.
const providers={
    'amazon.com':'Amazon', 'ssl-images-amazon.com':'Amazon', 'amazonaws.com':'AmazonAWS',
    'google.com':'Google', 'googleapis.com':'GoogleServices', 'microsoft.com':'Microsoft',
    'apple.com':'Apple', 'msads.net':'Microsoft', 'aliyuncs.com':'Alibaba',
    'alicdn.com':'Alibaba', 'cachefly.net':'CacheFly', 'fbcdn.net':'Facebook',
    'navercorp.com':'Naver', 'pstatic.net':'Naver', 'ubuntu.com':'Canonical',
    'launchpadcontent.net':'Canonical', 'ankama.com':'Ankama', 'activision.com':'Activision'
};
function suffix(name,table) {
    while (index(name,'.')>=0) {
        if (name in table) return table[name];
        name=substr(name,index(name,'.')+1);
    }
    return null;
}
export function provider_name(h) {
    if (!h?.id || h.hostname_source!='sni') return null;
    return suffix(h.hostname,providers);
};
const yandex={
    music:'YandexMusic',market:'YandexMarket',cloud:'YandexCloud',direct:'YandexDirect',
    disk:'YandexDisk',mail:'YandexMail',metrika:'YandexMetrika'
};
// The observer validates the name, opening and tuple before this lookup.
// Keep shared delivery services distinct from Windows Update.
export function native_name(h) {
    if (!h?.id || h.hostname_source!='sni') return null;
    let name=h.hostname;
    if (under(name,'prod.do.dsp.mp.microsoft.com')) return 'MicrosoftDeliveryOptimization';
    if (under(name,'delivery.mp.microsoft.com')) return 'MicrosoftUpdateDelivery';
    if (under(name,'update.microsoft.com') || under(name,'windowsupdate.com')) return 'WindowsUpdate';
    if (match(name,/^(p[0-9]+-)?buy\.itunes\.apple\.com$/)) return 'AppleStore';
    let app=catalog_name(h);
    if (!app) {
        if (name in exactServices) return exactServices[name];
        if (match(name,/^igcdn-photos-[a-z0-9-]+\.akamaihd\.net$/)) return 'Instagram';
        if (match(name,/(^|\.)s3\.[a-z]{2}-[a-z]+-[0-9]+\.amazonaws\.com$/)) return 'AWS_S3';
        if (match(name,/^cognito-identity\.[a-z]{2}-[a-z]+-[0-9]+\.amazonaws\.com$/)) return 'AWSCognito';
        if (match(name,/^mobileanalytics\.[a-z]{2}-[a-z]+-[0-9]+\.amazonaws\.com$/)) return 'AWSMobileAnalytics';
        let y=match(name,/(^|\.)([a-z]+)\.yandex\.(ru|kz|com|by)$/);
        if (y && y[2] in yandex) return yandex[y[2]];
        return suffix(name,services);
    }
    if (lc(app)=='apple-itunes') return 'AppleiTunes';
    if (lc(app)=='microsoftonedrive') return 'MS_OneDrive';
    if (app_key(app)=='windowsupdate' || !match(app,/^[A-Za-z0-9_.-]{1,127}$/)) return null;
    return app;
};
const DIR='/tmp/anyflowqos-app-history', FILE=DIR+'/recent.json';
let session='', window_id='', offset=0, pending={}, recent={}, dirty=false, loaded=false;

function safe_dir() {
    let s=lstat(DIR);
    return s && s.type=='directory' && s.uid==0 && (s.mode & 0777)==0700;
}
export function query(t) {
    let rows=[];
    if (safe_dir()) try {
        let data=json(readfile(FILE,262144)||'[]');
        if (type(data)=='array') rows=filter(data,r=>r.last<=t && t-r.last<3600);
    } catch(e) {}
    return {as_of:t, rows};
};
function remember(ip, app, at, hosts, source) {
    let h=hosts[ip], key=(h?.mac || ip)+' '+app_key(app);
    let r=recent[key];
    if (!r || at-r.last>=3600) {
        if (length(keys(recent))>=512) {
            let oldest=null;
            for (let k,v in recent) if (!oldest || v.last<recent[oldest].last) oldest=k;
            delete recent[oldest];
        }
        r=recent[key]={app, first:at, last:at, count:0, bytes:0};
    }
    r.device=ip; r.mac=h?.mac; r.name=h?.name || ''; r.last=max(r.last,at);
    r[source]=true; r.count++; dirty=true;
    return key;
}
export function flush(t) {
    if (!dirty) return;
    for (let k,r in recent) if (t-r.last>=3600 || t<r.last) delete recent[k];
    if (!lstat(DIR)) mkdir(DIR,0700);
    if (!safe_dir()) return;
    let text=sprintf('%J',values(recent));
    if (length(text)<262144 && writefile(FILE+'.new',text)==length(text) && rename(FILE+'.new',FILE)) dirty=false;
};
export function reset() {
    session=''; window_id=''; offset=0; pending={};
};
// Incremental reads, bounded by the worker's output window. FIN/RST and new
// openings revoke previous decisions even if the same socket tuple is reused.
export function poll(dir,t,hosts) {
    if (!loaded) {
        for (let r in query(t).rows) recent[(r.mac||r.device)+' '+app_key(r.app)]=r;
        loaded=true;
    }
    if (!stat(dir+'running') || trim(readfile(dir+'stage')||'')!='Observing' ||
        stat(dir+'stop') || stat(dir+'done')) { reset(); return; }
    let raw=readfile(dir+'plan'), plan=json(raw||'{}');
    let token=trim(readfile(dir+'running/owner')||''), owner=match(token,/^(\d+) (\d+)$/);
    let proc=owner?split(readfile('/proc/'+owner[1]+'/stat')||'',' '):[];
    if (!owner || proc[21]!==owner[2] || proc[2]=='Z' || !plan.managed || plan.purpose!='observe' ||
        !(plan.brain in ['both','ndpi']) || !(plan.eye in ['nf','copy','buffered','immediate']) ||
        !plan.started || plan.started>t || (!plan.continuous && plan.started+plan.seconds<t)) { reset(); return; }
    let id=token+raw, block=readfile(dir+'block'), f=stat(dir+'labels');
    if (!f || f.size>262144 || !block) { reset(); return; }
    let win=block+':'+f.ino;
    if (session!=id || window_id!=win || offset>f.size) {
        reset(); session=id; window_id=win;
    }
    for (let k,v in pending) if (v.at<t-10) delete pending[k];
    if (offset==f.size) return;
    let fd=open(dir+'labels','r');
    if (!fd) { reset(); return; }
    fd.seek(offset);
    let text=fd.read(f.size-offset)||'';
    fd.close();
    if (block!=readfile(dir+'block')) { reset(); return; }
    let end=rindex(text,'\n');
    if (end<0) return;
    offset+=end+1;
    let all=plan.all && plan.client=='lan', clients=split(plan.client||'',',');
    let n=length(keys(pending));
    for (let line in split(substr(text,0,end),'\n')) {
        let m=match(line,/^(\d{1,5})(@[0-9.]+)? ([0-9.]+:\d{1,5}) ([a-zA-Z0-9_.-]{1,127}) (\d+)( TCP| UDP)?( open| early)?$/);
        if (!m || m[7]==' early') continue;
        let ip=m[2]?substr(m[2],1):(!all && length(clients)==1?clients[0]:null), at=int(m[5]);
        if (!ip || (!all && !(ip in clients)) || at<plan.started || at<t-10 || at>t) continue;
        let key=(m[6]==' TCP'?'tcp ':'udp ')+ip+':'+m[1]+' '+m[3];
        if (!pending[key] && ++n>2048) { reset(); return; }
        let prev=pending[key];
        if (m[4]=='-') {
            pending[key]={at,open:m[7]==' open'?at:null,closed:m[7]!=' open'};
            continue;
        }
        if (prev?.closed || prev?.conflict) continue;
        // Preserve the application component across TLS and QUIC transports.
        let app=replace(m[4],/^(TLS|QUIC|HTTP)\./,'');
        if (app in ['TLS','QUIC','HTTP','Unknown','UNKNOWN','DNS','TCP','UDP'] || !length(app)) continue;
        if (prev?.app) {
            if (prev.app!=app) { prev.conflict=true; delete prev.app; }
            continue;
        }
        pending[key]={at,app,open:prev?.open,history:remember(ip,app,at,hosts,'ndpi')};
    }
};
export function identify(st,c,t) {
    if (!session || c.v6 || c.network!='WAN' || (c.proto=='TCP' && c.state!='ESTABLISHED')) return null;
    let e=pending[c.key], old=st.direct_app;
    if (old && old.session!=session) old=st.direct_app=null;
    if (e && (e.closed || e.conflict || !e.app || (e.open && old && e.open>old.at))) old=st.direct_app=null;
    if (e?.app && !old && !st.check_opening) {
        let floor=st.first;
        if (e.open && e.open<=floor && floor-e.open<=2 && st.join_since && e.open*1000>=st.join_since) floor=e.open;
        if (e.at>=floor && e.at<=t && (!e.open || e.open>=floor) &&
            (!st.dpiReset || (e.open && e.open>st.first)))
            old=st.direct_app={session,at:e.at,app:e.app,history:e.history,bytes:0};
    }
    if (!old) return null;
    return old.app;
};
function account(old,c) {
    let r=recent[old.history], bytes=c.c[0]+c.c[2];
    if (r && bytes>old.bytes && r.first<=old.at) {
        r.bytes+=bytes-old.bytes; old.bytes=bytes; dirty=true;
    }
}

// A matching worker verdict may arrive either before or after the ClientHello.
// Merge the counters once per opening, including bytes sampled before agreement.
export function observe_native(st,c,h,t,hosts,direct) {
    let app=h?.native, n=st.native_seen;
    if (app && !st.check_opening && c.network=='WAN' &&
        (c.proto=='UDP' || (c.proto=='TCP' && c.state=='ESTABLISHED'))) {
        if (!n || n.opening!=h.id || n.app!=app)
            n=st.native_seen={opening:h.id,app,at:t,history:remember(c.src,app,t,hosts,'native'),bytes:0};
        account(n,c);
    } else app=null;
    if (direct) {
        let d=st.direct_app;
        if (n && n.history==d.history && n.opening==st.host_id) {
            let r=recent[d.history];
            if (!d.merged && r && r.first<=min(d.at,n.at)) {
                r.count=max(1,r.count-1); r.bytes-=min(n.bytes,d.bytes); dirty=true;
                d.merged=true;
            }
            d.bytes=max(d.bytes,n.bytes);
        }
        account(d,c);
        if (d.merged && n && n.history==d.history) n.bytes=d.bytes;
    }
    return app;
};
