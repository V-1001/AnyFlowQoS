// AnyFlowQoS first-packet inspection (optional, off by default: global.firstpkt = 1).
//
// The kernel copies only the first 8 packets each way of new LAN <-> WAN UDP connections (0.9.64.96: and the first 16 of
// new TCP ones, not web/mail/DNS/SSH ports; only TCP packets with data are kept, p: 'TCP') to a dummy interface
// (nft "dup" in table ip anyflowqos_fp, set up by firstpkt.sh). This reader takes those copies from tcpdump and keeps,
// per connection, packet direction, time offset, UDP payload length and the first 64 payload bytes in RAM:
//   /tmp/anyflowqos-firstpkt.json   { time, bytes, conns: { "lanip:port>remoteip:port": { first, ended, pkts: [[dir, ms, len, hex]] } } }
// A connection is kept while it exists in conntrack and 2 minutes after it ends (10 before 0.9.64.65); the whole buffer
// is capped at 2 MB (the oldest fifth goes in one pass). The first-packet scope controls which devices are retained.
// Nothing is written to flash or sent anywhere. Analyze flow / flow saving reads the
// file to attach join signatures to flows. After its first packets a connection is never inspected again.
import { stat, open, readfile, writefile, rename, chmod, readlink } from 'fs';
import * as uloop from 'uloop';
import { cursor } from 'uci';
import { lan_hosts, ifaces } from 'anyflowqos.lib';

const OUT = '/tmp/anyflowqos-firstpkt.json', TMP = OUT + '.tmp';
const PER_DIR = 8, PAYLOAD_BYTES = 64, KEEP_AFTER_END = 120, CAP = 2 * 1024 * 1024, DEV = ARGV[0] || 'afqfp0';
import { ip_number } from 'anyflowqos.lan';
let lans=[];
for (let cidr in split(ARGV[1]||'',',')) {
    let parts=split(cidr,'/'), n=ip_number(parts[0]), bits=int(parts[1]);
    if (n===null || !bits || bits>30) continue;
    let width=1<<(32-bits), base=n-n%width;
    push(lans,[base,base+width-1]);
}
if (!length(lans)) exit(1);

// A restart (service reload, new LAN prefixes) keeps the openings already captured.
let conns = {}, tcpCollisions = {}, dirty = false, lastWrite = 0, lastSweep = 0;
try { let saved=json(readfile(OUT)||'{}'); conns=saved?.conns||{}; tcpCollisions=saved?.tcpCollisions||{}; } catch (e) { conns = {}; }

function now() { return time(); }

// Resolve saved group IDs when membership changes. Only legacy settings include auto-prioritize.
let only=null, fp_cache=null, fp_members=[];
function fp_list(v) { return type(v)=='array' ? v : (v ? [v] : []); }
function fp_selected(ids) {
    if (!length(ids)) return [];
    let path='/etc/anyflowqos/library.json', st=stat(path);
    if (!st) return [];
    let key=sprintf('%J',[ids,st.inode ?? st.ino,st.mtime,st.size]);
    if (fp_cache==key) return fp_members;
    fp_members=[];
    try {
        let groups=json(readfile(path)).state.deviceGroups;
        for (let id in ids) {
            let members=groups?.[id]?.members;
            if (type(members)=='object') for (let mac in keys(members)) push(fp_members,mac);
        }
        fp_cache=key;
    } catch(e) { fp_cache=null; fp_members=[]; }
    return fp_members;
}
function load_only() {
    let cur=cursor(), g=cur.get_all('anyflowqos','global') || {};
    only=null;
    if (g.firstpkt_limit!='1') return;
    let mode=g.firstpkt_scope || 'legacy', macs={};
    let add=l=>{ for (let m in fp_list(l)) macs[lc(m)]=true; };
    if (mode=='selected') {
        add(g.firstpkt_device);
        add(fp_selected(fp_list(g.firstpkt_group)));
    } else if (mode=='flows' || mode=='legacy') {
        if (mode=='legacy' && g.auto_limit=='1') add(g.auto_device);
        cur.foreach('anyflowqos','group',s=>{ if (s.restricted=='1') add(s.member); });
        if (mode=='legacy' && !length(keys(macs))) return;
    }
    only={};
    for (let ip,h in lan_hosts(ifaces(cur).lans)) if (h.mac && macs[lc(h.mac)]) only[ip]=true;
    for (let table in [conns,tcpCollisions]) for (let k in keys(table))
        if (!only[split(k,':')[0]]) { delete table[k]; dirty=true; }
}

function parse_head(line) {
	let m = match(line, /^([0-9]+)\.([0-9]+) IP ([0-9.]+)\.([0-9]+) > ([0-9.]+)\.([0-9]+): (UDP, length|tcp) ([0-9]+)/);
	if (!m) return null;
	return { t: int(m[1]) * 1000 + int(substr(m[2], 0, 3)), src: m[3], sport: m[4], dst: m[5], dport: m[6], len: int(m[8]),
	         tcp: m[7] == 'tcp' };
}

function sweep() {
	let t = now();
	lastSweep = t;
	load_only();
	// Alive UDP connections from conntrack (original direction: LAN side first).
	let alive = {};
	for (let line in split(readfile('/proc/net/nf_conntrack') || '', '\n')) {
		if (index(line, ' udp ') < 0 && index(line, ' tcp ') < 0) continue;
		let m = match(line, /src=([0-9.]+) dst=([0-9.]+) sport=([0-9]+) dport=([0-9]+)/);
		if (m) alive[(index(line, ' tcp ')>=0?'TCP ':'UDP ')+m[1] + ':' + m[3] + '>' + m[2] + ':' + m[4]] = true;
	}
	for (let table in [conns,tcpCollisions]) for (let k in keys(table)) {
        let c=table[k];
        if (alive[(c.p||'UDP')+' '+k]) {
            // Publish a revival even if no new opening packets arrive.
            if (c.ended!=null) { c.ended=null; dirty=true; }
            continue;
        }
		if (c.ended == null) { c.ended = t; dirty = true; }
		else if (t - c.ended > KEEP_AFTER_END) { delete table[k]; dirty = true; }
	}
}

function write_out() {
    let t=now(), body;
    // Keep the same single byte budget and on-disk format for ordinary flows.
    while (true) {
        body=sprintf('%J',length(keys(tcpCollisions))?{time:t,conns,tcpCollisions}:{time:t,conns});
        if (length(body)<=CAP) break;
        let all=[];
        for (let table in [conns,tcpCollisions])
            for (let k,c in table) push(all,{table,k,first:c.first});
        if (!length(all)) return;
        sort(all,(a,b)=>a.first-b.first);
        for (let i=0;i<max(1,int(length(all)/5));i++) delete all[i].table[all[i].k];
    }
    // Preserve the last complete snapshot on failure. Retry at most once a second.
    lastWrite=t;
    if (writefile(TMP, body)!=length(body) || !chmod(TMP,384) || !rename(TMP,OUT)) {
        dirty=true;
        return;
    }
    dirty=false;
}

// tcpdump appends its text output to a RAM file; this loop reads what is new every second and empties the file once it
// has read it all (tcpdump opens it in append mode, so it keeps writing at the start).
const RAW = '/tmp/anyflowqos-firstpkt.raw';
// A tcpdump left over from an earlier run is stopped first.
system('sh /usr/lib/anyflowqos/firstpkt.sh stop-capture');
writefile(RAW, '');
chmod(RAW, 384);
load_only();
if (system('LD_LIBRARY_PATH=/usr/lib/anyflowqos/dpi/v6 tcpdump -i ' + DEV + ' -n -q -tt -x -s 200 -l "udp or tcp" >> ' + RAW + ' 2>/dev/null & echo $! > ' + RAW + '.pid') != 0)
	die('first-packet inspection: tcpdump could not start
');
write_out();
let cur = null, hex = '';
function payload_offset() {
	let ihl = (int(substr(hex, 1, 1), 16) || 5) * 4;
	let transport = cur.tcp ? (int(substr(hex, (ihl + 12) * 2, 1), 16) || 5) * 4 : 8;
	return (ihl + transport) * 2;
}
// Keep the ordinary collector snapshot at its existing cadence. Only publish compact opening
// metadata here, never packet prefixes. Replace atomically and coalesce concurrent openings.
import { signature as early_signature } from 'anyflowqos.joinsig';
let ready_batch={}, ready_count=0;
const READY_FILE='/var/run/anyflowqos-openings.json';
function note_opening(key,c) {
    if (ready_count>=32 || c.ended!=null || c.pkts[0]?.[0]!='u' ||
        length(c.pkts)<4 || c.n.u<1 || c.n.d<1 || c.pkts[-1][1]>1500) return;
    let sig=early_signature(c);
    let seventh=c.pkts[6];
    let u7=seventh && seventh[0]=='u' ? seventh[2] : null;
    if (!sig || (ready_batch[key]?.sig==sig && ready_batch[key]?.u7==u7 && ready_batch[key]?.first==c.first)) return;
    if (!ready_batch[key]) ready_count++;
    ready_batch[key]={first:c.first,sig,u7};
}
function publish_openings() {
    if (!ready_count) return;
    let data=sprintf('%J',ready_batch), tmp=READY_FILE+'.new';
    if (writefile(tmp,data)==length(data)) {
        chmod(tmp,384);
        rename(tmp,READY_FILE);
    }
    ready_batch={};ready_count=0;
}

// Inspect a bounded STUN response in the existing tcpdump buffer.
// Persist only the service and transaction type alongside normal packet prefixes.
function service_reply(c,h,n) {
    let kind=substr(h,0,4), tx=substr(h,8,32);
    if(!(kind in ['0101','0103']) || n<20 || n%4 || length(tx)!=32 ||
       substr(tx,0,8)!='2112a442' || substr(tx,8)=='000000000000000000000000' ||
       int(substr(h,4,4),16)+20!=n)return;
    let paired=false;
    for(let q in c.pkts){
        let a=q[3];
        if(q[0]=='u' && substr(a,0,4)=='00'+substr(kind,2) && substr(a,8,32)==tx &&
           q[2]>=20 && !(q[2]%4) && int(substr(a,4,4),16)+20==q[2])paired=true;
    }
    if(!paired)return;
    let end=min(length(h),160,n*2), found=null;
    for(let i=40;i+8<=end;){
        let attr=substr(h,i,4), size=int(substr(h,i+4,4),16);
        i+=8;
        if(i+size*2>n*2)return;
        if(i+size*2>end)break;
        if(attr=='8022' && size==11 && substr(h,i,22)=='646973636f72642d736675'){
            if(found)return;
            found='Discord';
        }
        i+=8*int((size+3)/4);
    }
    if(found){
        c.openingService=found;
        c.exchange=kind=='0101'?'stunpair':'turnpair';
    }
}

function finish() {
	if (!cur) return;
	let addr=ip_number(cur.src);
	let up=length(filter(lans,r=>addr>r[0] && addr<r[1]))>0;
	if (only!=null && !only[up ? cur.src : cur.dst]) { cur = null; hex = ''; return; }   // not a chosen device
	// TCP: only packets that carry data (the handshake, bare ACKs and FIN/RST are skipped).
	let freshSyn=false;
    if (cur.tcp && up && substr(hex,0,1)=='4' && substr(hex,18,2)=='06') {
        let ihl=int(substr(hex,1,1),16)*4;
        if (ihl>=20 && length(hex)>=(ihl+20)*2 &&
            int(substr(hex,(ihl+12)*2,1),16)>=5)
            freshSyn=(int(substr(hex,(ihl+13)*2,2),16)&0x12)==2;
    }
    if (cur.tcp && cur.len <= 0 && !freshSyn) { cur = null; hex = ''; return; }
	let key = up ? cur.src + ':' + cur.sport + '>' + cur.dst + ':' + cur.dport : cur.dst + ':' + cur.dport + '>' + cur.src + ':' + cur.sport;
	// The kernel copies at most eight packets per direction for UDP. More
	// copies mean port reuse between sweeps. The old socket might have sent
	// only one packet, so clearing all eight here could lose seven new ones.
	// Preserve both transports irrespective of arrival order. Keep UDP at
    // the original key so its handoff lookups cannot see an overlapping TCP.
    if (!cur.tcp && conns[key]?.p=='TCP') {
        tcpCollisions[key]=conns[key];
        delete conns[key];
    }
    if (cur.tcp && !conns[key] && tcpCollisions[key]) {
        conns[key]=tcpCollisions[key];
        delete tcpCollisions[key];
    }
    let table=cur.tcp && conns[key] && conns[key].p!='TCP'?tcpCollisions:conns;
    if (freshSyn) {
        if (table[key]?.p=='TCP') { delete table[key]; dirty=true; }
        if (cur.len<=0) { cur=null; hex=''; return; }
    }
    let prior = table[key];
	if (prior && (prior.ended != null || (prior.p == 'TCP') != !!cur.tcp)) delete table[key];
	else if (prior && !cur.tcp && prior.n[up ? 'u' : 'd'] >= PER_DIR) {
		let i = 0;
		while (i < length(prior.pkts) && prior.pkts[i][0] != (up ? 'u' : 'd')) i++;
		splice(prior.pkts, i, 1);
        delete prior.openingService; delete prior.exchange;
		prior.n[up ? 'u' : 'd']--;
		// A new LAN-originated UDP opening starts with an upload.
		while (length(prior.pkts) && prior.pkts[0][0] == 'd') { shift(prior.pkts); prior.n.d--; }
		let offset = prior.pkts[0]?.[1] || 0;
		prior.first += offset;
		for (let pkt in prior.pkts) pkt[1] -= offset;
	}
	if (!table[key]) table[key] = cur.tcp ? { first: cur.t, ended: null, pkts: [], n: { u: 0, d: 0 }, p: 'TCP' }
	                                      : { first: cur.t, ended: null, pkts: [], n: { u: 0, d: 0 } };
	let c = table[key];
	let d = up ? 'u' : 'd';
	if (c.n[d] < PER_DIR) {
		// IPv4 header length from the first byte, then the 8-byte UDP header (TCP: its own length, from the data
		// offset at byte 12 of the TCP header); keep the start of the payload.
		if (!cur.tcp && !up && !c.openingService && length(c.pkts)<8 &&
            cur.t>=c.first && cur.t-c.first<2000 && cur.len>=20)
            service_reply(c,substr(hex,payload_offset(),160),cur.len);
        push(c.pkts, [d, cur.t - c.first, cur.len, substr(hex, payload_offset(), PAYLOAD_BYTES * 2)]);
		c.n[d]++;
        if (!cur.tcp) note_opening(key,c);
		dirty = true;
	}
	cur = null; hex = '';
}
function on_line(line) {
	if (substr(line, 0, 1) == '	' || substr(line, 0, 1) == ' ') {
		let m = match(line, /0x[0-9a-f]+:\s+(.*)$/);
		if (m && cur) hex += replace(m[1], /[^0-9a-f]/g, '');
		return;
	}
	finish();
	cur = parse_head(line);
}
let offset = 0;
// uloop retains registered timers. Rearm one timer for this reader's lifetime.
let pollTimer;
let last_health=0;
function poll() {
    let size=stat(RAW)?.size;
    let f=size>offset ? open(RAW,'r') : null;
	if (f) {
		f.seek(offset);
		let data = f.read('all') || '';
		f.close();
		let end = rindex(data, '
');
		if (end >= 0) {
			for (let l in split(substr(data, 0, end), '
')) on_line(l);
			offset += end + 1;
		}
		// A read can end between the header and hex lines. Keep the pending
		// packet until its requested prefix arrives or the next header starts.
		if (cur && length(hex) >= payload_offset() + 2 * min(cur.len, cur.tcp ? PAYLOAD_BYTES : 80)) finish();
		// Everything read and the file is getting long: empty it (the next tcpdump write lands at its start).
		if (offset > 262144 && end == length(data) - 1) { writefile(RAW, ''); offset = 0; }
	}
	publish_openings();
	let t = now();
	if (t - lastSweep >= 30) sweep();
	if (dirty && t - lastWrite >= 1) write_out();
	// Stop when tcpdump is gone (firstpkt.sh down, or it failed).
	if (last_health==t) {pollTimer.set(50);return;}
    last_health=t;
    let pid = trim(readfile(RAW + '.pid') || '');
	if (!match(pid, /^[0-9]+$/) || readlink('/proc/' + pid + '/fd/1') != RAW) { finish(); write_out(); uloop.end(); return; }
	pollTimer.set(50);
}
uloop.init();
pollTimer = uloop.timer(50, poll);
if (!pollTimer) die('cannot start first-packet timer');
uloop.run();
