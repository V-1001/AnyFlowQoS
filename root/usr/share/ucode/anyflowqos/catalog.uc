// Static hostname evidence. No queue, endpoint or device policy is imported.
import { readfile, stat } from 'fs';
let exact={}, starter={}, roots={}, loaded=false, previous=null;
function valid_name(s) {
    if (type(s)!='string' || length(s)>253 || !match(s,/\.[a-z]+$/)) return false;
    for(let part in split(s,'.'))
        if(!length(part) || length(part)>63 || match(part,/[^a-z0-9-]|^-|-$/)) return false;
    return true;
}
let pairs={}, native={}, proofs={}, enabled=false, epoch=0;
const proof_keys=['echo8','turn4002','spotudp','realmSignal','realmTelegram',
    'tcpWow','tcpWhatsApp','tcpTorrent','tcpMqtt','rakConnect','sourceQuery','tsInit','mumbleProbe','sipSetup',
    'tcpOw','owSession','tcpGnutella','gnd','armQuery','armOpen'];
function valid_label(s) {
    return type(s)=='string' && length(s)>0 && length(s)<=48 &&
        !match(s,/[^A-Za-z0-9 .+_-]/) && match(s,/^[A-Za-z0-9]/) && !match(s,/ $/);
}
export function valid_catalog(d) {
    if(type(d)!='object' || d.kind!=='anyflow.hosts' ||
       type(d.rules)!='object' || length(keys(d.rules))>4096) return false;
    if(d.version===2 && length(keys(d))==4 && type(d.pairs)=='array' && length(d.pairs)<=128) {
        for(let p in d.pairs) {
            if(type(p)!='object' || !valid_label(p.app) || !(p.source in ['ndpi','netify','user']))return false;
            if(length(keys(p))==3 && p.proof in proof_keys)continue;
            if(length(keys(p))!=5 || type(p.offset)!='int' || p.offset<2 || p.offset>52 ||
               type(p.up)!='string' || type(p.down)!='string' || p.up==p.down ||
               !match(p.up,/^[0-9a-f]{4}$/) || !match(p.down,/^[0-9a-f]{4}$/)) return false;
        }
    } else if(d.version!==1 || length(keys(d))!=3) return false;
    for(let host,label in d.rules) if(!valid_name(host) || !valid_label(label)) return false;
    return length(sprintf('%J',d))<=131072;
};
export function reload_catalog(path,defaults) {
    if (!loaded) {
        try {
            let builtin=json(readfile(defaults,114689));
            if (builtin.schema===1 && builtin.mode==='evidence-only' && type(builtin.hints)=='object') {
                roots=builtin.hints;
                if(valid_catalog(builtin.starter)) starter=builtin.starter.rules;
                for(let k in proof_keys)
                    if(valid_label(builtin.native?.[k]))native[k]=builtin.native[k];
                proofs={...native};
                enabled=length(keys(native))>0;
            }
        } catch(e) {}
        loaded=true;
    }
    let s=stat(path);
    if (!s) {
        if(previous!=null){exact={}; pairs={}; proofs={...native}; enabled=length(keys(native))>0; previous=null; epoch++;}
        return;
    }
    let generation=join('/',[s.inode ?? s.ino,s.mtime,s.size]);
    if(previous==generation)return;
    if(s.size>2097152)return;
    try {
        let library=json(readfile(path));
        if(type(library.state)!='object')return;
        let d=library.state.applicationCatalog;
        if(d!=null && !valid_catalog(d))return;
        exact=d?.rules ?? {};
        pairs={};
        proofs={...native};
        let overrides={};
        epoch++;
        enabled=length(keys(native))>0 || length(d?.pairs ?? [])>0;
        for(let p in d?.pairs ?? []) {
            if(p.proof) {
                proofs[p.proof]=(p.proof in overrides && proofs[p.proof]!=p.app) ? false : p.app;
                overrides[p.proof]=true;
                continue;
            }
            pairs[p.up] ??= [];
            push(pairs[p.up],p);
        }
        previous=generation;
    } catch(e) {}
};
export function pair_enabled() { return enabled; };
// Join observed prefixes by direction. Do not append after a known truncated
// segment. The opening format cannot prove TCP sequence continuity.
function tcp_proof(o) {
    let up='',down='',cut={},count=0;
    for(let r in o.pkts) {
        if(++count>8 || r[1]>5000)break;
        let dir=r[0];
        if(cut[dir] || !r[2])continue;
        if(dir=='u')up+=r[3];
        else if(dir=='d')down+=r[3];
        if(length(r[3])!=r[2]*2)cut[dir]=true;
    }
    // Explicit V2 client and server greetings. Either direction can speak first.
    let server='574f524c44204f4620574152435241465420434f4e4e454354494f4e202d2053455256455220544f20434c49454e54202d2056320a';
    let client='574f524c44204f4620574152435241465420434f4e4e454354494f4e202d20434c49454e5420544f20534552564552202d2056320a';
    if((substr(up,0,106)==server && substr(down,0,106)==client) ||
       (substr(down,0,106)==server && substr(up,0,106)==client))return 'tcpWow';
    if(substr(up,0,34)=='48454c4c4f2050524f20434c49454e5400' &&
       substr(down,0,34)=='48454c4c4f2050524f2053455256455200')return 'tcpOw';
    if(substr(up,0,34)=='474e5554454c4c4120434f4e4e4543542f')return 'tcpGnutella';
    if(match(up,/^4544000100000[24]08[0-9a-f]{6}5741/))
        return 'tcpWhatsApp';
    if(match(up,/^574101050000[0-9a-f]{2}f8/) && match(down,/^000005f8/))return 'tcpWhatsApp';
    if(substr(up,0,40)=='13426974546f7272656e742070726f746f636f6c' && length(up)>=56)return 'tcpTorrent';
    // MQTT CONNECT type, variable-length remaining length, protocol name and version.
    if(substr(up,0,2)=='10'){
        let n=0,mul=1;
        for(let i=2;i<=8 && i+2<=length(up);i+=2){
            let v=int(substr(up,i,2),16);
            n+=(v&127)*mul;mul*=128;
            if(v&128)continue;
            let head=substr(up,i+2);
            if(n>=12 && (match(head,/^00044d5154540[45][0-9a-f][02468ace][0-9a-f]{4}/) ||
               match(head,/^00064d514973647003[0-9a-f][02468ace][0-9a-f]{4}/)))return 'tcpMqtt';
            break;
        }
    }
    return null;
}
// A four-message game opening. Only invariant fields from multiple recordings.
// The per-session value is compared in memory and is never part of the rule.
function game_open(o) {
    let zero='00000000000000000000000000000000', token=substr(o.pkts[0][3],0,32);
    if(token==zero)return false;
    let u=0,d=0;
    for(let j=0;j<length(o.pkts) && j<5;j++){
        let r=o.pkts[j],h=r[3];
        if(r[1]>2000)return false;
        if(r[0]=='u' && u==2 && r[2]==79)continue;
        if(r[2]!=50 || length(h)!=100)return false;
        if(r[0]=='u'){
            if(substr(h,0,32)!=token || u!=d)return false;
            if(!u && substr(h,96)!='01ad')return false;
            if(u && (substr(h,96)!='02ad' || substr(h,64,2)!='02' || substr(h,72,2)!='01' || substr(h,80,2)!='01'))return false;
            u++;
        }else{
            if(substr(h,0,32)!=zero || u!=d+1)return false;
            if(!d && (substr(h,96)!='03ad' || substr(h,72,2)!='01' || substr(h,80,2)!='01'))return false;
            if(d && (substr(h,96)!='02ad' || substr(h,64,2)!='02' || substr(h,72,2)!='03' || substr(h,80,2)!='05'))return false;
            if(++d==2)return true;
        }
    }
    return false;
}
// Recognition of a server query or a voice probe does not imply gameplay or media.
function setup_proof(o,a,n) {
    if(n==50 && game_open(o))return 'owSession';
    if(n>=9 && substr(a,0,8)=='474e4410' && substr(a,12,4)=='0101')return 'gnd';
    if(n>8 && n<=64 && length(a)==2*n && substr(a,0,8)=='000b0000' &&
       int(substr(a,8,4),16)*2+8==n && substr(a,-4)=='0000')return 'armOpen';
    if(a=='0035000000000000' && n==8){
        for(let r in o.pkts)
            if(r[0]=='d' && r[1]<=5000 && substr(r[3],0,8)=='00330000' &&
               int(substr(r[3],8,4),16)*2+8==r[2])return 'armQuery';
    }
    if(n==25 && a=='ffffffff54536f7572636520456e67696e6520517565727900')return 'sourceQuery';
    if(n==34 && substr(a,0,16)=='545333494e495431')return 'tsInit';
    let magic='00ffff00fefefefefdfdfdfd12345678';
    let rak=n>=18 && substr(a,0,34)=='05'+magic;
    let mumble=n==12 && length(a)==24 && substr(a,0,8)=='00000000' && substr(a,8)!='0000000000000000';
    let sip=match(a,/^(494e56495445|5245474953544552)20736970(73)?3a/);
    if(!rak && !mumble && !sip)return null;
    for(let j=1;j<length(o.pkts) && j<12;j++){
        let r=o.pkts[j],b=r[3];
        if(r[1]>5000)break;
        if(r[0]!='d')continue;
        if(rak && r[2]>=28 && substr(b,0,34)=='06'+magic)return 'rakConnect';
        if(mumble && r[2]==24 && substr(b,8,16)==substr(a,8))return 'mumbleProbe';
        if(sip && match(b,/^5349502f322e30203[1-6]3[0-9]3[0-9]20/))return 'sipSetup';
    }
    return null;
}
// Protocol fields, never a generic STUN transaction or an IP/port shortcut.
function packet_proof(o,a) {
    if(o.openingService=='Signal' || o.openingService=='Telegram')return 'realm'+o.openingService;
    let n=o.pkts[0][2];
    let setup=setup_proof(o,a,n);
    if(setup)return setup;
    if((n==40 || n==44) && substr(a,0,16)=='53706f7455647030')return 'spotudp';
    let echo=n==8 && length(a)==16 && substr(a,0,8)=='1337cafe' && substr(a,8)!='00000000';
    let turn=length(a)>=48 && substr(a,0,4)=='0003' && substr(a,8,8)=='2112a442' &&
        int(substr(a,4,4),16)+20==n && (substr(a,40,4) in ['4000','4001']) &&
        int(substr(a,44,4),16)>0 && int(substr(a,44,4),16)+24<=n &&
        substr(a,16,24)!='000000000000000000000000';
    if(!echo && !turn)return null;
    for(let j=1;j<length(o.pkts) && j<18;j++){
        let r=o.pkts[j], b=r[3];
        if(r[1]>5000)break;
        if(r[0]!='d')continue;
        if(echo && r[2]==8 && b==a)return 'echo8';
        if(turn && length(b)>=88 && substr(b,0,4)=='0103' && int(substr(b,4,4),16)+20==r[2] &&
           substr(b,8,32)==substr(a,8,32) && substr(b,40,8)=='00200008' &&
           substr(b,64,8)=='40020008')return 'turn4002';
    }
    return null;
}
export function pair_name(o,since,ct) {
    if(!o || o.ended!=null || (o.p && !(o.p in ['TCP','UDP'])) || type(o.first)!='int' || o.first<since ||
       (o.ctId && (!ct || o.ctId!=ct)) || !o.pkts?.[0]) return null;
    if(o.p=='TCP'){
        let k=tcp_proof(o);
        return k && proofs[k] ? proofs[k] : null;
    }
    if(o.pkts[0][0]!='u')return null;
    let a=o.pkts[0][3];
    if(type(a)!='string')return null;
    let proof=packet_proof(o,a), found=proof ? proofs[proof] : null;
    if(found===false)return null;
    if(substr(a,8,8)=='2112a442' || substr(a,0,8)=='00010046')return found;
    let possible=pairs[substr(a,0,4)];
    if(!possible)return found;
    for(let p in possible) {
        let i=2*p.offset, token=substr(a,i,24);
        if(length(token)!=24 || !match(token,/^[0-9a-f]+$/) ||
           substr(token,0,8)==substr(token,8,8) || substr(token,8,8)==substr(token,16,8)) continue;
        for(let j=1;j<length(o.pkts) && j<18;j++) {
            let r=o.pkts[j];
            if(r[1]>5000)break;
            if(r[0]!='d' || substr(r[3],0,4)!=p.down || substr(r[3],i,24)!=token)continue;
            if(found && found!=p.app)return null;
            found=p.app;
            break;
        }
    }
    return found;
};
// Require a named, correlated negotiation and media or media control.
// A shared STUN cookie or a 74-byte discovery probe alone is insufficient.
function discord_media(o) {
    if(o.openingService!='Discord' || !(o.exchange in ['stunpair','turnpair']))return false;
    let seq={},client=false,server=false;
    for(let r in slice(o.pkts,0,18)){
        let h=r[3];
        if(r[1]>5000)break;
        if(r[2]>=25 && match(h,/^16fe(ff|fd)0000/) && int(substr(h,22,4),16)+13<=r[2]){
            if(r[0]=='u' && substr(h,26,2)=='01')client=true;
            if(client && r[0]=='d' && substr(h,26,2)=='02')server=true;
        }
        // One RTCP receiver report with a single report block, including muted calls.
        if(server && r[0]=='d' && r[2]>=32 && substr(h,0,8)=='81c90007' && length(h)>=64)return true;
        if(r[2]<24 || !match(h,/^(80|90)(78|f8|6d|ed)[0-9a-f]{20}/))continue;
        let k=r[0]+substr(h,16,8), n=int(substr(h,4,4),16), ts=int(substr(h,8,8),16);
        if(seq[k] && n==(seq[k][0]+1)%65536 && ts!=seq[k][1])return true;
        seq[k]=[n,ts];
    }
    return false;
}
export function observe_pair(st,ct,o) {
    let saved=st.packetIdentity;
    if(saved && (saved.epoch!=epoch || !enabled || saved.ct!=ct || saved.since!=st.join_since ||
        (o && (o.first!=saved.first || o.ended!=null || (o.ctId && o.ctId!=ct)))))
        delete st.packetIdentity;
    if(!enabled || st.packetIdentity || !o || o.ended!=null || type(o.first)!='int' ||
       o.first<st.join_since || (o.ctId && o.ctId!=ct) || !o.pkts?.[0])return;
    let app=pair_name(o,st.join_since,ct);
    let marker=null;
    if((o.p ?? 'UDP')=='UDP' && length(o.pkts)>=4 && o.pkts[0][0]=='u'){
        if(app=='Overwatch' && game_open(o))marker='owplay';
        else if(!app && discord_media(o)){app='Discord';marker='dcvoice';}
    }
    if(app){
        st.packetIdentity={app,ct,epoch,first:o.first,since:st.join_since};
        if(marker)st.packetIdentity.activityJoin='v1 o='+join('.',map(slice(o.pkts,0,4),r=>r[0]+r[2]))+' m='+marker;
    }
};
export function observe_protocol(st,c,buf) {
    let key=c.src+':'+c.sport+'>'+c.dst+':'+c.dport;
    let o=(c.proto=='TCP' ? buf?.tcpCollisions?.[key] : null) || buf?.conns?.[key];
    if(o && (o.p ?? 'UDP')!=c.proto)o=null;
    observe_pair(st,c.ct_id,o);
};
export function catalog_name(h) {
    if (!h || !h.id || h.hostname_source!='sni' || !valid_name(h.hostname)) return null;
    let name=h.hostname;
    if (name in exact) return exact[name];
    if (name in starter) return starter[name];
    while (name) {
        if (name in roots) {
            let v=roots[name];
            return v && v[1]=='service' ? v[0] : null;
        }
        let i=index(name,'.');
        if (i<0) break;
        name=substr(name,i+1);
    }
    return null;
};
