// SPDX-License-Identifier: GPL-3.0-or-later
// Two-second evidence windows. TCP rows are visibility only. Never mark.
'use strict';
import { readfile, writefile, rename, stat, open } from 'fs';
let client=ARGV[0], brain=ARGV[1], seconds=int(ARGV[2]);
let old={}, recent={}, serial=0, cursor=0, last=0;
let labelInode=null;
const GAMING_MARK=0x80|44; // Guarded against the pinned stock QUEUES in review_checks.py.
function label_delta() {
    let s=stat('labels');
    if (!s || !s.size) { cursor=0; labelInode=null; return ''; }
    if (labelInode!=s.inode || cursor>s.size) cursor=0;
    labelInode=s.inode;
    if (cursor==s.size) return '';
    let f=open('labels','r');
    if (!f) return '';
    let pos=max(cursor,s.size-262144);
    f.seek(pos);
    let text=f.read(s.size-pos)||'';
    f.close();
    let after=stat('labels');
    if (!after || after.inode!=s.inode || after.size<s.size) {
        labelInode=null;cursor=0;return '';
    }
    if (!length(text)) return '';
    let end=rindex(text,'\n')+1;
    if (!end) return '';
    let start=pos>cursor?index(text,'\n')+1:0;
    cursor=pos+end;
    return substr(text,start,end-start);
}
function local_peer(ip) {
    return !!match(ip,/^(0\.|10\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|22[4-9]\.|23\d\.|24\d\.|25\d\.)/);
}
// SPDX-License-Identifier: GPL-3.0-or-later
// Discovery only. Reuse the preview's conntrack scan. Retain a few counters
// per tuple, never a packet trace. Only complete consecutive deltas count.
let recording=null, samples={}, sample_count=0, serial_window=0;
if (getenv('AFQ_DISCOVERY')=='1' && brain!='ndpi') {
    try {
        let p=json(readfile('plan')||'{}');
        if (p.purpose=='discover' && p.client==client && p.started && !p.continuous) recording=p.started;
    } catch(e) {}
}
function record_activity(rows,stamp) {
    if (!recording) return;
    serial_window++;
    for (let r in rows) {
        let k=r.key, a=samples[k];
        if (!a) {
            if (sample_count>=512) continue;
            sample_count++;
            a=samples[k]={first:stamp,up:0,down:0,bytes:0,secs:0,run:0,steady:0,
                media:0,quiet:0,bursts:0,gap:0};
        } else if (a.skip) continue;
        else {
            let dt=stamp-a.last, u=r.u-a.u, d=r.d-a.d, ub=r.ub-a.ub, db=r.db-a.db, n=u+d;
            // A gap, counter reset or new opening can be a new connection.
            // Never attribute an older conversation to a reused tuple.
            if (dt<1 || dt>3 || r.reset || a.window+1!=serial_window ||
                u<0 || d<0 || ub<0 || db<0 || ub<20*u || db<20*d || ub>65535*u || db>65535*d) {
                samples[k]={skip:true};
                continue;
            }
            a.up+=u; a.down+=d; a.bytes+=ub+db; a.secs+=dt;
            let small=n>0 && ub+db<=420*n && ub<=480*u && db<=480*d;
            let fast=small && u>=12*dt && d>=12*dt && n>=80*dt;
            a.run=fast?a.run+dt:0;
            a.steady=max(a.run,a.steady);
            // Sustained small media-sized packets, including listening-only intervals.
            let stream=n>0 && ub+db<=240*n && ub<=300*u && db<=300*d &&
                max(u,d)>=15*dt && max(u,d)<=70*dt;
            if (stream) {
                // Count a second burst only after quiet between media intervals.
                if (!a.bursts || a.gap>=2) a.bursts++;
                a.media+=dt; a.gap=0;
            } else if (n<=4*dt) {
                a.quiet+=dt; a.gap+=dt;
            } else a.gap=0;
        }
        a.u=r.u; a.d=r.d; a.ub=r.ub; a.db=r.db; a.last=stamp; a.window=serial_window;
    }
}
function finish_activity() {
    if (!recording) return;
    let totals={};
    for (let k,a in samples) {
        if (a.skip || !a.secs || !(a.up+a.down)) continue;
        totals[k]=[a.first,a.last,a.up,a.down,a.bytes,a.steady,a.media,a.quiet,a.bursts];
    }
    let text=sprintf('%J',{started:recording,client,totals});
    if (length(text)<=131072 && writefile('activity.new',text)==length(text)) rename('activity.new','activity');
}

let applications=[], appPolicy=null;
function decide(rows,now,stamp,wan,policy) {
    if (policy!=appPolicy) { applications=[]; appPolicy=policy; }

    let dt=now-last, fresh=type(stamp)=='int' && now>=stamp && now-stamp<=6;
    if (!fresh || dt<1 || dt>3) { old={}; recent={}; }
    last=now;
    for (let id,r in recent) if (now-r.time>8) delete recent[id];
    let current={}, output=[], peers={};
    for (let row in rows) {
        let k=row.key, prev=old[k];
        if (prev && (row.reset || row.u<prev.u || row.d<prev.d || row.ub<prev.ub || row.db<prev.db)) prev=null;
        let id=prev?prev.id:++serial;
        let label=row.label || prev?.label, lane=row.stock, name=row.name;
        if (brain=='ndpi') lane=null;
        // Display the stock lane even for Auto and device rules. A proposal
        // needs an applied Flow Library match on this exact connection.
        let saved=row.how in ['Join signature','Flow match','Match endpoint','Saved server','Server rule'];
        let trusted=!row.tcp && fresh && saved && name && lane in ['Gaming','Voice'] && !(row.port in [53,123,443,853]);
        let up=prev?row.u-prev.u:0, down=prev?row.d-prev.d:0, n=up+down;
        let small=n>0 && row.ub+row.db-prev.ub-prev.db+14*n<=450*n;
        let fast=!row.tcp && small && up>=16 && down>=16 && n>=60;
        let ongoing=small && up>0 && down>0 && n>=30*dt;
        // The Watcher and this preview read conntrack independently. Only an
        // active saved match with a real Gaming mark can cover one absent row.
        // An explicit stock decision (including detect-only) always wins.
        let carry=!!(fresh && brain!='ndpi' && row.missing && row.gamingMark &&
            prev?.active && prev.confirmed && policy && prev.policy==policy &&
            fast && ongoing && (!row.label || row.label==prev.label));
        if (carry) { lane='Gaming'; name=prev.name; }
        let identity=(trusted || carry)?lane+' '+name:null, same=prev && prev.identity==identity;
        if (prev && !same && prev.identity) delete recent[prev.identity];
        let hits=(trusted && fast)?(same?prev.hits:0)+1:0;
        let held=same && prev.active;
        let misses=held && !ongoing ? prev.misses+1:0;
        let active=false, reason=prev?'No verified match':'Waiting for counters';
        if (carry) {
            active=true;
            reason='Gaming mark · last saved match';
            peers[identity]=(peers[identity]||0)+1;
        } else if (trusted && lane=='Voice') {
            active=!!(prev && (held || n));
            reason=active?(n?'Stock Voice':'Stock Voice · quiet'):'Waiting for activity';
        } else if (trusted) {
            active=!!(hits>=3 || (held && misses<2));
            reason=active?(fast?'Two-way exchange':'Rate change'):(held?'Released':fast?'Checking '+hits+'/3':'Insufficient exchange');
            if (fast) peers[identity]=(peers[identity]||0)+1;
        }
        // A carried sample cannot cover another miss or refresh handoff Memory.
        let confirmed=!!(trusted && lane=='Gaming' && row.gamingMark);
        current[k]={id,identity,label,hits,misses,active,name,confirmed,policy,u:row.u,d:row.d,ub:row.ub,db:row.db};
        // Retain only named evidence, never an address, port or raw packet.
        if (brain=='both' && policy && fresh && saved && row.name && !row.missing &&
            label && (row.label || (prev && prev.policy==policy && prev.pairedLabel==label)) &&
            match(label,/^[A-Za-z0-9_.-]{1,127}$/) && length(applications)<64) {
            if (!length(filter(applications,x=>x.label==label && x.name==row.name && x.how==row.how)))
                push(applications,{label,name:row.name,how:row.how});
        }
        current[k].pairedLabel=row.label || (prev && prev.policy==policy?prev.pairedLabel:null);
        if (name || label || fast || held) push(output,{key:k,id,proto:row.tcp?'TCP':'UDP',port:row.port,name,label,stock:carry?lane:row.stock,
            up:prev?int(up/dt):null,down:prev?int(down/dt):null,proposed:active?lane:null,
            reason:row.tcp?'TCP · observation only':carry?reason:brain=='ndpi'?'Labels only':row.how=='Auto-prioritized'?'Stock Auto only':
                !saved && label?'Label only':!saved && lane?'Stock rule only':reason});
    }
    for (let r in output) {
        let k=r.key, s=current[k], ident=s.identity;
        delete r.key;
        if (!ident || index(ident,'Gaming ')!=0) continue;
        let prior=recent[ident];
        if (peers[ident]>1) { delete recent[ident]; continue; }
        if (s.hits==2 && prior && prior.key!=k && !current[prior.key]?.active) {
            s.active=true; r.proposed='Gaming'; r.reason='New connection verified';
        }
        if (s.active && s.hits) recent[ident]={key:k,time:now};
    }
    old=current;
    sort(output,(a,b)=>a.proposed && !b.proposed?-1:b.proposed && !a.proposed?1:
        (b.up||0)+(b.down||0)-(a.up||0)-(a.down||0));
    return {time:now,wan:fresh?wan:null,fresh,total:length(output),rows:slice(output,0,24),applications};
}
function collect() {
    let data=readfile('/proc/net/nf_conntrack');
    if (!data) return;
    let state={};
    try { state=json(readfile('/tmp/anyflowqos-state.json')); } catch(e) {}
    let names={}, direct={}, reset={}, rows=[], tcpRows=[], capped=false, now=time();
    for (let line in split(label_delta(),'\n')) {
        let a=match(line,/^([0-9]+) ([0-9.]+:[0-9]+) ([A-Za-z0-9_.-]+) (\d+)( TCP( open)?| UDP open)?$/);
        if (!a || length(a[3])>127) continue;
        if (a[5]==' UDP open' && a[3]!='-') continue;
        let k=(a[5] && a[5]!=' UDP open'?'tcp ':'udp ')+client+':'+a[1]+' '+a[2];
        if (a[5] && a[3]=='-') { reset[k]=true; delete direct[k]; continue; }
        if (a[3]!='-' && int(a[4])<=now && now-int(a[4])<=4) direct[k]=a[3];
    }
    let complete=type(state?.recognized)=='array';
    if (complete) for (let r in state.recognized) names[r.conn]=r;
    let policy=trim(readfile('/tmp/anyflowqos-apply-seq')||'');
    if (!match(policy,/^[0-9.]+ [0-9]+$/)) policy=null;
    for (let line in split(data,'\n')) {
        if (index(line,'src='+client+' ')<0 && index(line,'src='+client+'\t')<0) continue;
        let m=match(line,/^\s*ipv4\s+\d+\s+(udp\s+\d+\s+\d+|tcp\s+\d+\s+\d+\s+ESTABLISHED)\s+src=([0-9.]+)\s+dst=([0-9.]+)\s+sport=(\d+)\s+dport=(\d+)\s+packets=(\d+)\s+bytes=(\d+).*\s+packets=(\d+)\s+bytes=(\d+)/);
        if (!m) continue;
        shift(m);
        let tcp=index(m[0],'tcp')==0;
        if (m[1]!=client || local_peer(m[2]) || int(m[3])>65535 || int(m[4])>65535) continue;
        if (length(rows)>=512) { capped=true; break; }
        let k=(tcp?'tcp ':'udp ')+client+':'+m[3]+' '+m[2]+':'+m[4], d=names[k];
        if (!recording && tcp && !d?.flow && !direct[k] && !old[k]?.label) continue;
        if (tcp && length(tcpRows)>=512) { capped=true; continue; }
        let mark=tcp?null:match(line,/\smark=(\d+|0x[0-9a-fA-F]+)(\s|$)/);
        push(tcp?tcpRows:rows,{key:k,tcp,reset:reset[k],u:int(m[5]),ub:int(m[6]),d:int(m[7]),db:int(m[8]),port:int(m[4]),
            missing:complete && !(k in names),
            gamingMark:!!mark && int(mark[1],0)==GAMING_MARK,
            name:d?.flow,how:d?.how,stock:d?.detect_only===false?d.queue:null,label:direct[k]});
    }
    // Preserve the UDP comparison's capacity when many TCP transfers exist.
    if (length(rows)+length(tcpRows)>512) capped=true;
    for (let row in slice(tcpRows,0,512-length(rows))) push(rows,row);
    if (recording) record_activity(rows,now);
    let result=decide(rows,time(),state?.time,state?.shaping?.on,policy);
    if (capped) result.capped=true;
    if (writefile('preview.new',sprintf('%J',result))) rename('preview.new','preview');
}
for (let i=0;i<=seconds && !stat('done') && !stat('stop');i+=2) {
    collect();
    sleep(2000);
}

finish_activity();
