#!/usr/bin/ucode
import { open, popen, readfile, writefile, rename } from 'fs';
import * as uloop from 'uloop';
import { observe, expire, snapshot, tracked, retain, set_devices, loss, dns_overflow } from './hostname-observer.uc';

const lan=ARGV[0], out=ARGV[1], dir=ARGV[2], pid=int(ARGV[3]);
if (!match(lan,/^[A-Za-z0-9_.-]+$/) || pid<2) die('invalid capture parameters');
let lastWrite=0, lastBody='', lastSweep=0, drops=0;
// Read blocking stdio in a uloop task. Some shipped fs versions discard a short fread()
// on EAGAIN, so an O_NONBLOCK FIFO can silently lose an entire sparse packet.
function read_capture(pipe) {
	let stream=open(dir+'/packets','r');
	if (!stream) { pipe.send({error:'cannot open capture pipe'}); return; }
	let header=stream.read(24);
	let magic=hexenc(substr(header,0,4)), little=magic=='d4c3b2a1';
	function pcint(s,p) {
		let a=ord(s,p), b=ord(s,p+1), c=ord(s,p+2), d=ord(s,p+3);
		return little ? a+b*256+c*65536+d*16777216 : d+c*256+b*65536+a*16777216;
	}
	if (length(header)!=24 || (!little && magic!='a1b2c3d4') || pcint(header,20)!=1) {
		pipe.send({error:'invalid Ethernet capture stream'}); return;
	}
	for (let h=stream.read(16); length(h)==16; h=stream.read(16)) {
		let cap=pcint(h,8);
		if (cap<14 || cap>9216) break;
		let frame=stream.read(cap);
		if (length(frame)!=cap) break;
		pipe.send({ts:pcint(h,0),ip:hexenc(substr(frame,14))});
	}
	pipe.send({error:'capture stream ended'});
}
function consume(record) {
	if (!record || record.error) { uloop.end(); return; }
	let t=time();
	if (record.ts<t-3 || record.ts>t+1) loss(t);
	else observe(hexdec(record.ip),record.ts);
}
function neighbors() {
	let f=popen('ip neigh show dev '+lan,'r'), map={};
	if (!f) return;
	for (let s=f.read('line'); s; s=f.read('line')) {
		let m=match(s,/^([0-9a-fA-F:.]+) .*lladdr ([a-fA-F0-9:]{17})/);
		if (!m) continue;
		if (length(map)>=2048) { dns_overflow(time()); break; }
		map[m[1]]=lc(m[2]);
	}
	f.close(); set_devices(map,time());
}
function connections() {
	let live={}, wanted={};
	for (let k in tracked()) wanted[k]=true;
	if (!length(wanted)) return;
	let rows=0, f=open('/proc/net/nf_conntrack','r');
	if (!f) { retain({}); return; }
	for (let s=f.read('line'); s; s=f.read('line')) {
		if (++rows>16384) break; // Unverified entries expire if the sweep budget is exhausted.
		let proto=match(s,/ (tcp|udp) /);
		// Only the original tuple is useful. nft copies are made before outbound NAT.
		if (!proto) continue;
		let orig=match(s,/src=([0-9a-fA-F:.]+) dst=([0-9a-fA-F:.]+) sport=([0-9]+) dport=([0-9]+)/);
		if (!orig) continue;
		let k=join('|',[proto[1],arrtoip(iptoarr(orig[1])),orig[3],arrtoip(iptoarr(orig[2])),orig[4]]);
		if (wanted[k]) live[k]=true;
	}
	f.close(); retain(live);
}
// uloop retains registered timers. Rearm one timer for this reader's lifetime.
let tickTimer;
function tick() {
	let t=time();
	expire(t);
	if (t-lastSweep>=5) {
		neighbors(); connections(); lastSweep=t;
		let status=readfile(dir+'/status',8192) || '';
		if (length(status)) {
			for (let line in split(status,'\n')) {
				let m=match(line,/([0-9]+) packets? dropped by kernel/);
				if (m && int(m[1])>drops) { drops=int(m[1]); loss(t); }
			}
			writefile(dir+'/status','');
		}
		if (system('kill -USR1 '+pid+' 2>/dev/null')!=0) { uloop.end(); return; }
	}
	let state=snapshot(t), body=sprintf('%J',state.flows);
	if (t-lastWrite>=5 || body!=lastBody) {
		if (writefile(dir+'/snapshot',sprintf('%J',state))==null || !rename(dir+'/snapshot',out)) die('cannot publish hostname evidence');
		lastWrite=t; lastBody=body;
	}
	tickTimer.set(1000);
}
uloop.init();
loss(time()); // In the first freshness window the observer may have missed a competing DNS answer.
let worker=uloop.task(read_capture,consume);
if (!worker) die('cannot start capture reader');
tickTimer = uloop.timer(1000, tick);
if (!tickTimer) die('cannot start hostname timer');
uloop.run();
