import * as evidence from 'anyflowqos.tls_evidence';
let replies={};
import { initial } from 'afqquic';
// Parse only connection openings and DNS packets copied by hostnames.sh.
// Buffers and DNS names stay in process memory. The published snapshot holds attributed tuples only.
const FRESH = 60, DNS_CAP = 512, QUERY_CAP = 256, HELLO_CAP = 64, FLOW_CAP = 1024;
const BYTE_CAP = 8192, PACKET_CAP = 16, HELLO_TIME = 5;
let queries = {}, answers = {}, pending = {}, flows = {}, devices = {}, blocked = 0, lastSweep = -1, serial=0;
const generation=time();
let quarantine={}, dnsStreams={};
// A short journal gives the watcher time to collect openings that close between its polls.
const JOURNAL_LIMIT=256, JOURNAL_SECONDS=15;
let journal={}, journal_ids=[], journal_next=0;

function device(ip) { return devices[ip] || ip; }
function byte(s, i) { return ord(s, i); }
function word(s, i) { return byte(s,i)*256 + byte(s,i+1); }
function uint(s, i) { return word(s,i)*65536 + word(s,i+2); }
function address(s, i, n) {
	let a = [];
	for (let j=0; j<n; j++) push(a, byte(s,i+j));
	return arrtoip(a);
}
function valid(name) {
	if (!name || length(name)>253 || index(name, '.')<0 || iptoarr(name)) return false;
	for (let l in split(name,'.'))
		if (!length(l) || length(l)>63 || !match(l,/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/)) return false;
	return true;
}
function disable_dns(t) {
	answers = {}; queries = {}; blocked = t+FRESH;
	for (let id in keys(journal)) if (journal[id].source=='dns') delete journal[id];
	for (let k in keys(flows)) if (flows[k].source=='dns') delete flows[k];
}
export function dns_overflow(t) { disable_dns(t); dnsStreams={}; };
export function loss(t) { disable_dns(t); pending={}; replies={}; flows={}; dnsStreams={}; quarantine={}; };
function suppress(id,t) {
	if (!quarantine[id] && length(quarantine)>=DNS_CAP) { disable_dns(t); quarantine={}; }
	quarantine[id]=t+FRESH;
	let prefix=id+'|';
	for (let key in keys(queries)) if (index(key,prefix)==0) delete queries[key];
	for (let key in keys(answers)) if (index(key,prefix)==0) delete answers[key];
	for (let key in keys(journal)) if (journal[key].source=='dns' && (journal[key].mac || journal[key].device)==id) delete journal[key];
	for (let key in keys(flows)) {
		let f=flows[key];
		if (f.source=='dns' && index(f.dk,prefix)==0) delete flows[key];
	}
}
export function set_devices(map,t) {
	let changes={};
	for (let ip,mac in devices) if (map[ip]!=mac) changes[ip]=true;
	for (let ip,mac in map) if (devices[ip]!=mac) changes[ip]=true;
	let affected={}, evidence={};
	for (let key in keys(queries)) evidence[split(key,'|')[0]]=true;
	for (let key in keys(answers)) evidence[split(key,'|')[0]]=true;
	for (let key,f in flows) if (f.source=='dns') evidence[split(f.dk,'|')[0]]=true;
	for (let id,until in quarantine) if (until>t) evidence[id]=true;
	// A newly learned address may have competing names under its former identity.
	for (let ip in keys(changes)) {
		let before=device(ip), after=map[ip] || ip;
		if (evidence[before] || evidence[after]) { affected[before]=true; affected[after]=true; }
	}
	if (length(affected)>32) dns_overflow(t);
	else for (let id in keys(affected)) suppress(id,t);
	for (let key in keys(dnsStreams)) if (changes[dnsStreams[key].client]) delete dnsStreams[key];
	devices=map;
};
// DNS pointers only point backwards. Track the consumed wire length independently of expanded length.
function dnsname(s, start) {
	let p=start, end=0, labels=[], size=0;
	for (let step=0; step<128 && p<length(s); step++) {
		let n=byte(s,p++);
		if (!n) return { name:lc(join('.',labels)), end:end || p };
		if (n>=192) {
			if (p>=length(s)) break;
			let off=(n-192)*256+byte(s,p++);
			if (off>=p-2) break;
			end ||= p; p=off; continue;
		}
		if (n>63 || p+n>length(s) || size+n+1>254) break;
		let label=substr(s,p,n);
		if (!match(label,/^[A-Za-z0-9_-]+$/)) break;
		push(labels,label); size+=n+1; p+=n;
	}
	return null;
}
function dns(s, client, server, port, reply, t, transport) {
	let id=device(client);
	if (length(s)<12) { if (reply) suppress(id,t); return; }
	let flags=word(s,2), count=word(s,6);
	if (!!(flags & 32768) != reply || (flags & 30720)) return;
	let q=dnsname(s,12);
	if (word(s,4)!=1 || !q || q.end+4>length(s)) { if(reply) suppress(id,t); return; }
	let typ=word(s,q.end), cls=word(s,q.end+2);
	if ((typ!=1 && typ!=28 && typ!=255) || cls!=1) return;
	let key=join('|',[id,transport,client,server,port,word(s,0),typ,q.name]);
	if (!reply) {
		if (length(queries)>=QUERY_CAP && !queries[key]) { disable_dns(t); return; }
		queries[key]=t+5; return;
	}
	if (flags & 512) { delete queries[key]; return; }
	if ((flags & 15) || !count) { delete queries[key]; return; }
	if (!queries[key] || queries[key]<=t || count>64) { suppress(id,t); return; }
	delete queries[key];
	let p=q.end+4, aliases={}, ips=[];
	for (let i=0;i<count;i++) {
		let owner=dnsname(s,p);
		if (!owner || owner.end+10>length(s)) { suppress(id,t); return; }
		p=owner.end;
		let kind=word(s,p), rc=word(s,p+2), ttl=uint(s,p+4), size=word(s,p+8);
		p+=10;
		if (p+size>length(s)) { suppress(id,t); return; }
		if (rc==1 && kind==5) {
			let alias=dnsname(s,p);
			if (!alias || alias.end!=p+size || aliases[owner.name]) { suppress(id,t); return; }
			aliases[owner.name]={ name:alias.name, ttl };
		}
		if (rc==1 && (kind==typ || typ==255) && ((kind==1 && size==4) || (kind==28 && size==16)))
			push(ips,{owner:owner.name,ip:address(s,p,size),ttl});
		p+=size;
	}
	let owner=q.name, ttl=FRESH;
	for (let i=0;aliases[owner];i++) {
		if (i>=16) { suppress(id,t); return; }
		ttl=min(ttl,aliases[owner].ttl); owner=aliases[owner].name;
	}
	let introduced={};
	for (let rr in ips) {
		if (rr.owner!=owner) continue;
		let k=device(client)+'|'+rr.ip;
		if (!answers[k] && length(answers)>=DNS_CAP) { suppress(id,t); return; }
		answers[k] ||= {};
		if (length(answers[k])>=8 && answers[k][q.name]==null) { suppress(id,t); return; }
		let lifetime=min(ttl,rr.ttl);
		if (lifetime>0 && !(answers[k][q.name]>t)) introduced[k]=true;
		answers[k][q.name]=t+lifetime;
	}
	// All records in this response have the same queried name.
	// Check live DNS hints once per response, including every new address.
	if (length(introduced)) for (let fk in keys(flows)) {
		let f=flows[fk];
		if (f.source=='dns' && introduced[f.dk] && f.hostname!=q.name) {
			delete journal[f.id]; delete flows[fk];
		}
	}
}
function unique(k,t) {
	if (t<blocked || quarantine[split(k,'|')[0]]>t) return null;
	let result=null;
	for (let name, deadline in answers[k]) {
		if (deadline<=t) continue;
		if (result!=null) return null;
		result=name;
	}
	return valid(result) ? result : null;
}
function hello_body(s,meta) {
	let n=length(s), p=34;
	if (p>=n) return false;
	p+=1+byte(s,p);
	if (p+2>n) return false;
	let suites=word(s,p);
	if (!suites || suites%2 || p+2+suites>=n) return false;
	p+=2+suites;
	p+=1+byte(s,p);
	if (p+2>n || p+2+word(s,p)!=n) return false;
	p+=2;
	let name=null, seen=false;
	while (p<n) {
		if (p+4>n) return false;
		let typ=word(s,p), end=p+4+word(s,p+2); p+=4;
		if (end>n || typ==65037) return false; // ECH outer name
		if (typ==0) {
			if (seen || p+2>end || p+2+word(s,p)!=end) return false;
			seen=true; p+=2;
			while (p<end) {
				if (p+3>end) return false;
				let kind=byte(s,p), len=word(s,p+1); p+=3;
				if (p+len>end) return false;
				if (kind==0) {
					if (name!=null) return false;
					name=lc(substr(s,p,len));
					if (!valid(name)) return false;
				}
				p+=len;
			}
		}
		p=end;
	}
	if (name && meta) meta.profile=evidence.profile(s,name);
    return name || false;
}
// null means the record or handshake needs more bytes. false is a terminal negative.
function tls(s,meta) {
	let p=0, hs='';
	while (p<length(s)) {
		if (byte(s,p)!=22) return false;
		if (p+5>length(s)) return null;
		let len=word(s,p+3);
		if (byte(s,p+1)!=3 || !len || p+5+len>BYTE_CAP) return false;
		if (p+5+len>length(s)) return null;
		hs+=substr(s,p+5,len); p+=5+len;
		if (byte(hs,0)!=1) return false;
		if (length(hs)>=4) {
			let size=byte(hs,1)*65536+word(hs,2);
			if (size>BYTE_CAP) return false;
			if (length(hs)>=4+size) return hello_body(substr(hs,4,size),meta);
		}
	}
	return null;
}
function tuple(proto,src,sport,dst,dport) { return join('|',[proto,src,sport,dst,dport]); }
function save(k,f,hostname,source,dk,t) {
	if (!flows[k] && length(flows)>=FLOW_CAP) return;
	flows[k]={...f, hostname, source, dk};
	if (!journal[f.id]) {
		let oldest=journal_ids[journal_next];
		if (oldest) delete journal[oldest];
		journal_ids[journal_next]=f.id;
		journal_next=(journal_next+1)%JOURNAL_LIMIT;
	}
	journal[f.id]={device:f.src, mac:devices[f.src] || null, hostname, source, last_seen:t};
}
function segment(h, data, off) {
	if (++h.packets>PACKET_CAP || off+length(data)>BYTE_CAP) return false;
	// Merge overlapping ranges, reject conflicting retransmissions, retain each byte only once.
	let end=off+length(data), parts=[];
	for (let part in h.parts) {
		let a=part.off, b=a+length(part.data);
		if (b<off || a>end) { push(parts,part); continue; }
		let lo=max(a,off), hi=min(b,end);
		if (substr(data,lo-off,hi-lo)!=substr(part.data,lo-a,hi-lo)) return false;
		if (a<off) data=substr(part.data,0,off-a)+data;
		if (b>end) data+=substr(part.data,end-a);
		off=min(off,a); end=max(end,b);
	}
	push(parts,{off,data}); h.parts=parts;
	return off==0 ? data : null;
}
// DNS over TCP is a stream of two-byte-length-prefixed messages in each direction.
// Retire a broken stream and suppress DNS inference for that device for a full freshness window.
function tcp_dns(s,p,n,src,dst,sport,dport,t) {
	let reply=sport==53, client=reply?dst:src, server=reply?src:dst, port=reply?dport:sport;
	let key=tuple('tcp',src,sport,dst,dport), seq=uint(s,p+4), flags=byte(s,p+13);
	let header=(byte(s,p+12)>>4)*4;
	if (header<20 || p+header>n) { suppress(device(client),t); return; }
	if (flags & 2) {
		let first=(seq+1)%4294967296;
		if (!dnsStreams[key] || dnsStreams[key].first!=first) {
			if (length(dnsStreams)>=HELLO_CAP && !dnsStreams[key]) { suppress(device(client),t); return; }
			dnsStreams[key]={first,base:first,parts:[],packets:0,end:t+FRESH,client};
		}
		seq=first;
	}
	let h=dnsStreams[key], data=substr(s,p+header,n-p-header);
	if (length(data)) {
		if (!h || h.end<=t) { delete dnsStreams[key]; suppress(device(client),t); return; }
		let off=(seq-h.base+4294967296)%4294967296;
		if (off>=2147483648) {
			let consumed=4294967296-off;
			if (consumed>=length(data)) return;
			data=substr(data,consumed); off=0;
		}
		let prefix=segment(h,data,off);
		if (prefix===false) { delete dnsStreams[key]; suppress(device(client),t); return; }
		let used=0;
		while (type(prefix)=='string' && used+2<=length(prefix)) {
			let size=word(prefix,used);
			if (size<12 || size>BYTE_CAP-2) { delete dnsStreams[key]; suppress(device(client),t); return; }
			if (used+2+size>length(prefix)) break;
			dns(substr(prefix,used+2,size),client,server,port,reply,t,'tcp');
			used+=2+size;
		}
		if (used) {
			let remaining=[];
			for (let part in h.parts) {
				if (part.off+length(part.data)<=used) continue;
				push(remaining,{off:max(0,part.off-used),data:substr(part.data,max(0,used-part.off))});
			}
			h.parts=remaining; h.base=(h.base+used)%4294967296; h.packets=0;
		}
		h.end=t+(length(h.parts)?HELLO_TIME:FRESH);
	}
	if (flags & 5) {
		if (h && length(h.parts)) suppress(device(client),t);
		delete dnsStreams[key];
	}
}
// Only opening packets reach this module. Reject unsupported frames and
// oversized offsets instead of scanning plaintext for hostname-like strings.
let budget_second=-1, attempts=0;
function qint(data, c) {
	if (c.pos>=length(data)) return null;
	let b=byte(data,c.pos++), n=1<<(b>>6), value=b&63;
	if (c.pos+n-1>length(data)) return null;
	for (let i=1;i<n;i++) {
		if (value>BYTE_CAP) return null;
		value=value*256+byte(data,c.pos++);
	}
	return value;
}
function quic_name(data,h) {
	let c={pos:0};
	while (c.pos<length(data)) {
		let kind=qint(data,c);
		if (kind==null) return false;
		if (kind==0 || kind==1) continue; // PADDING or PING
		if (kind==2 || kind==3) {
			if (qint(data,c)==null || qint(data,c)==null) return false;
			let ranges=qint(data,c);
			if (ranges==null || ranges>64 || qint(data,c)==null) return false;
			for (let i=0;i<2*ranges+(kind==3?3:0);i++) if (qint(data,c)==null) return false;
			continue;
		}
		if (kind!=6) return false;
		let offset=qint(data,c), size=qint(data,c);
		if (offset==null || size==null || c.pos+size>length(data)) return false;
		let prefix=segment(h,substr(data,c.pos,size),offset);
		c.pos+=size;
		if (prefix===false) return false;
		if (prefix==null || length(prefix)<4) continue;
		if (byte(prefix,0)!=1) return false;
		let len=byte(prefix,1)*65536+word(prefix,2);
		if (len+4>BYTE_CAP) return false;
		if (length(prefix)>=len+4) return hello_body(substr(prefix,4,len));
	}
	return null;
}
export function observe(s,t) {
	let n=length(s);
	if (n<20) return;
	let ver=byte(s,0)>>4, p, src,dst,proto;
	if (ver==4) {
		p=(byte(s,0)&15)*4;
		if (p<20 || word(s,6)&16383) return;
		n=min(n,word(s,2)); proto=byte(s,9); src=address(s,12,4); dst=address(s,16,4);
	} else if (ver==6 && n>=40) {
		p=40; n=min(n,40+word(s,4)); proto=byte(s,6); src=address(s,8,16); dst=address(s,24,16);
		for (let i=0;i<6 && (proto==0 || proto==43 || proto==60);i++) {
			if (p+2>n) return;
			let len=(byte(s,p+1)+1)*8; proto=byte(s,p); p+=len;
		}
	} else return;
	if ((proto!=17 && proto!=6) || p+(proto==17?8:20)>n) return;
	let sport=word(s,p), dport=word(s,p+2);
	if (sport==53 || dport==53) {
		let reply=sport==53;
		if (proto==6) { tcp_dns(s,p,n,src,dst,sport,dport,t); return; }
		if (p+word(s,p+4)>n || word(s,p+4)<8) { suppress(device(reply?dst:src),t); return; }
		dns(substr(s,p+8,word(s,p+4)-8),reply?dst:src,reply?src:dst,reply?dport:sport,reply,t,'udp');
		return;
	}
	let f={src,dst,sport,dport,proto:proto==17?'udp':'tcp'};
	let k=tuple(f.proto,src,sport,dst,dport);
	let isTcp=proto==6, flags=isTcp?byte(s,p+13):0, seq=isTcp?uint(s,p+4):0;
	if (isTcp && sport==443) {
        let key=tuple('tcp',dst,dport,src,sport), r=replies[key];
        if (r) {
            let live=flows[key], hdr=(byte(s,p+12)>>4)*4;
            if (!live || live.id!=r.id || t>=r.end || (flags&7) || hdr<20) { delete replies[key]; return; }
            if (p+hdr>=n) return;
            if (!(flags&16) || uint(s,p+8)!=r.ack) return;
            let delta=(seq-r.seq+4294967296)%4294967296;
            let data=segment(r,substr(s,p+hdr,n-p-hdr),delta);
            let proof=type(data)=='string'?evidence.certificate(data,live.hostname):data;
            if (proof!=null) {
                if (proof) live.cert=proof;
                delete replies[key];
            }
            return;
        }
        if (!pending[k] && !flows[k] && (flags&18)!=2) return;
    }
    if (isTcp && (flags & 5)) { delete replies[k]; delete pending[k]; delete flows[k]; return; }
	let syn=isTcp && ((flags & 18)==2);
	let cid=null, datagram=null;
	if (!isTcp && dport==443 && n-p>=1208 && p+word(s,p+4)<=n && word(s,p+4)>=1208) {
		let q=p+8, ver=uint(s,q+1), typ=byte(s,q)>>4, cidlen=byte(s,q+5);
		if (((typ==12 && ver==1) || (typ==13 && ver==0x6b3343cf)) && cidlen>0 && cidlen<=20) {
			cid=hexenc(substr(s,q+1,5+cidlen)); datagram=substr(s,q,word(s,p+4)-8);
		}
	}
	if (cid && flows[k]?.quic==cid && t-flows[k].start<=HELLO_TIME) return;
	let continuation=cid && pending[k]?.quic==cid && pending[k].end>t;
	if ((!isTcp && !continuation) || syn) {
		if (!isTcp || !pending[k] || pending[k].seq!=seq) {
			if (syn && flows[k] && flows[k].syn==seq && t-flows[k].start<=HELLO_TIME) return;
			delete replies[k]; delete pending[k]; delete flows[k];
			f.id=join('-',[generation,t,++serial]); f.syn=seq; f.start=t;
			let dk=device(src)+'|'+dst, name=unique(dk,t);
			if (name) save(k,f,name,'dns',dk,t);
			if ((syn || cid) && length(pending)<HELLO_CAP)
				pending[k]={id:f.id,start:t,seq,quic:cid,parts:[],packets:0,end:t+HELLO_TIME};
		}
	}
	let h=pending[k];
	if (!h) return;
	if (!isTcp) {
		if (!cid || h.end<=t) return;
		if (budget_second!=t) { budget_second=t; attempts=0; }
		if (attempts>=64) return;
		attempts++;
		let plain=initial(datagram);
		if (plain==null) return;
		let name=quic_name(plain,h);
		if (name!=null) {
			delete pending[k];
			if (name) { f.id=h.id; f.start=h.start; f.quic=cid; save(k,f,name,'sni',null,t); }
		}
		return;
	}
	if (h.end<=t) { delete pending[k]; return; }
	let header=(byte(s,p+12)>>4)*4;
	if (header<20 || p+header>=n) return;
	let off=(seq+(syn?1:0)-h.seq-1+4294967296)%4294967296;
	let prefix=segment(h,substr(s,p+header,n-p-header),off);
	let result=type(prefix)=='string' ? tls(prefix,f) : prefix;
	if (result!=null) {
		delete pending[k];
		if (result) { f.id=h.id; f.syn=h.seq; f.start=h.start; save(k,f,result,'sni',null,t);
            if (dport==443 && (flags&16) && flows[k]?.id==h.id && length(replies)<32)
                replies[k]={id:h.id,seq:uint(s,p+8),ack:(h.seq+1+length(prefix))%4294967296,end:h.end,parts:[],packets:0}; }
	}
};
export function expire(t) {
	if (lastSweep==t) return;
	lastSweep=t;
    for (let k in keys(replies)) if (replies[k].end<=t || flows[k]?.id!=replies[k].id) delete replies[k];
	for (let id in keys(journal)) if (t-journal[id].last_seen>=JOURNAL_SECONDS) delete journal[id];
	for (let k in keys(quarantine)) if (quarantine[k]<=t) delete quarantine[k];
	for (let k in keys(dnsStreams)) if (dnsStreams[k].end<=t) {
		let h=dnsStreams[k];
		if (length(h.parts)) suppress(device(h.client),t);
		delete dnsStreams[k];
	}
	for (let k in keys(queries)) if (queries[k]<=t) delete queries[k];
	for (let k in keys(pending)) if (pending[k].end<=t) delete pending[k];
	for (let k in keys(answers)) {
		for (let name in keys(answers[k])) if (answers[k][name]<=t) delete answers[k][name];
		if (!length(answers[k])) delete answers[k];
	}
};
export function tracked() { return keys(flows); };
export function retain(alive) {
	for (let k in keys(flows)) if (!alive[k]) delete flows[k];
};
export function snapshot(t) {
	let out=[];
	for (let k,f in flows) {
		push(out,{id:f.id,src:f.src,dst:f.dst,sport:f.sport,dport:f.dport,proto:f.proto,hostname:f.hostname,source:f.source,fp:f.profile?.key,hint:f.profile?.hint,cert:f.cert});
	}
	// A TCP opening can acquire SNI for five seconds. Let it supersede tentative DNS first.
	let recent=filter(values(journal), r => r.source=='sni' || t-r.last_seen>=HELLO_TIME);
	return {updated:t,flows:out,recent};
};
