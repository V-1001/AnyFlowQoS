// Read existing Flow Library joins only. No calls to write or apply policy.
import { cursor } from 'uci';
import { readfile, unlink, writefile, rename } from 'fs';
import { port_limits, port_allowed } from 'anyflowqos.lib';
import { signature, matches, key } from 'anyflowqos.joinsig';
import * as learned from 'anyflowqos.learned';
// SPDX-License-Identifier: GPL-3.0-or-later
// Called only by the optional end-of-recording matcher. Reuse its already
// loaded opening table. Never export the opening bytes to the application.
let review_plan=null, review_items=[], review_labels={};
try {
    let p=json(readfile('plan')||'{}');
    if (p.purpose=='discover' && p.brain in ['anyflow','both'] &&
        p.eye in ['buffered','immediate'] && p.client && p.started && !p.continuous) review_plan=p;
} catch(e) {}
// SPDX-License-Identifier: GPL-3.0-or-later
// Evidence for review only. Never modifies a Watcher decision or a saved Flow.
let stats={}, review_mac=getenv('AFQ_SCOPE_MACS');
if (review_plan && getenv('AFQ_DISCOVERY')=='1') {
    let raw=readfile('activity');
    unlink('activity');
    if (raw && length(raw)<=131072) try {
        let a=json(raw);
        if (a.started==review_plan.started && a.client==review_plan.client && type(a.totals)=='object') stats=a.totals;
    } catch(e) {}
}
function attach_activity(item,id,first) {
    let key=lc(item.proto)+' '+replace(id,'>',' '), a=stats[key];
    if (type(a)!='array' || length(a)!=9 || length(filter(a,x=>type(x)!='int'||x<0))) return;
    let secs=a[1]-a[0], n=a[2]+a[3];
    if (secs<1 || secs>603 || !n || a[0]<review_plan.started || first>a[0]+1 ||
        20*n>a[4] || a[4]>65535*n || a[5]>secs || a[6]+a[7]>secs || a[8]>a[6]) return;
    item.activity={seconds:secs,up:a[2],down:a[3],mean:int(a[4]/n),steady:a[5],media:a[6],quiet:a[7],bursts:a[8]};
}

if (review_plan?.brain=='both') {
    let text=readfile('labels')||'';
    if (length(text)<=262144) for (let line in split(text,'\n')) {
        let a=match(line,/^(\d+) ([0-9.]+:\d+) ([a-zA-Z0-9_.-]+) (\d+)( TCP( open)?)?$/);
        if (!a || length(a[3])>127 || int(a[4])<review_plan.started) continue;
        let k=(a[5]?'TCP':'UDP')+' '+a[1]+' '+a[2];
        if (!review_labels[k]) review_labels[k]=[];
        push(review_labels[k],{label:a[3],at:int(a[4]),syn:!!a[6]});
    }
}
function review_add(id,c,sig) {
    if (!review_plan || !c.n.u || !c.n.d || !c.first || int(c.first/1000)<review_plan.started) return;
    let a=match(id,/^([0-9.]+):(\d+)>([0-9.]+):(\d+)$/);
    if (!a || a[1]!=review_plan.client || match(a[3],/^(0\.|10\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|22[4-9]\.|23\d\.|24\d\.|25\d\.)/)) return;
    let proto=c.p||'UDP', entries=review_labels[proto+' '+a[2]+' '+a[3]+':'+a[4]]||[];
    let first=int(c.first/1000), last=first, label=null, ambiguous=false;
    for (let pkt in (c.pkts||[])) last=max(last,int((c.first+pkt[1])/1000));
    for (let entry in entries) {
        if (entry.at<first || entry.at>last) continue;
        if (entry.label=='-') {
            if (entry.at==first) { label=null; ambiguous=!entry.syn; }
            else break;
        } else if (label && label!=entry.label) ambiguous=true;
        else label=entry.label;
    }
    // An older parser can omit the TCP marker. Never offer a signature
    // that could be read as the other transport or cannot match itself.
    if (sig && ((index(split(split(sig,' m=')[1]||'',','),'tcp')>=0)!=(proto=='TCP') ||
                !matches(sig,sig))) sig=null;
    let item={proto,ip:a[3],port:int(a[4]),local:int(a[2]),up:c.n.u,down:c.n.d,
              sig:sig||null,label:ambiguous?null:label};
    if (c.deep?.v==1) item.deep=c.deep;
    attach_activity(item,id,first);
    push(review_items,item);
}
function review_finish() {
    if (!review_plan) return;
    function rank(x) {
        // Keep sustained exchanges and calls ahead of short-lived web openings.
        let a=x.activity;
        return (a && (a.steady>=6 || a.media>=4)?500:0)+(x.sig?100:0)+
            (a?min(90,a.seconds):0)+min(x.up,x.down);
    }
    sort(review_items,(a,b)=>rank(b)-rank(a));
    let data={started:review_plan.started,client:review_plan.client,total:length(review_items),
              items:slice(review_items,0,64)};
    if (type(review_mac)=='string' && match(review_mac,/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/)) data.device=review_mac;
    let text=sprintf('%J',data);
    while (length(text)>32768 && length(data.items)) {
        pop(data.items);
        text=sprintf('%J',data);
    }
    if (length(text)<=32768 && writefile('review.new',text)==length(text)) rename('review.new','review');
}

let memory=json(readfile('prefix.json'));
unlink('prefix.json');
let indexByKey={}, cache=learned.load(), db=cursor(), counts={}, endpoints={}, exact={};
db.foreach('anyflowqos','flow',s=>{
    if (!s.name || s.enabled == '0') return;
    let limits = null;
    try { limits=port_limits(s.port_limit); } catch(err) { return; }
    for(let entries in [s.server,s.endpoint]){
        for(let item in (type(entries)=='array'?entries:(entries?[entries]:[]))){
            let fields=split(item,' ');
            if(length(fields)<3 || !match(fields[2],/^[0-9]+$/))continue;
            if(!port_allowed(limits,uc(fields[1]),int(fields[2])))continue;
            let k=uc(fields[1])+' '+fields[0]+':'+int(fields[2]);
            if(!endpoints[k])endpoints[k]={};
            endpoints[k][s.name]=true;
        }
    }
    let saved=type(s.join)=='array'?s.join:(s.join?[s.join]:[]);
    for(let sig in learned.merged(cache,s.name,saved)){
        let k=key(sig);
        if(!k)continue;
        if(!indexByKey[k])indexByKey[k]=[];
        push(indexByKey[k],{name:s.name,sig,limits});
    }
});
for(let table in [memory.conns,memory.tcpCollisions||{}]){
    for(let id,conn in table){
        let server=(conn.p||'UDP')+' '+split(id,'>')[1];
        for(let name in keys(endpoints[server]||{})){
            if(!exact[name])exact[name]={flows:0,duplex:0};
            exact[name].flows++;
            if(conn.n.u && conn.n.d)exact[name].duplex++;
        }
        let seen=signature(conn);
        review_add(id,conn,seen);
        if(!seen)continue;
        for(let item in (indexByKey[key(seen)]||[])){
            if(item.limits && !port_allowed(item.limits,conn.p||'UDP',int(split(server,':')[-1])))continue;
            if(!matches(item.sig,seen))continue;
            counts[item.name]=(counts[item.name]||0)+1;
            break;
        }
    }
}
printf("SAVED %J\n",counts);
printf("EXACT %J\n",exact);

review_finish();
