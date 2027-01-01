#!/usr/bin/ucode
// AnyFlowQoS recognition on the router. Run by procd (second instance of the anyflowqos service) when
// global.recognize = 1. Every 2 s it reads conntrack via Netlink or /proc, keeps per-connection deltas in memory,
// and puts recognized connections into the live nft sets (5 min timeout). Port of the page's flow-match.js
// (cross-server scoring) and pc-rows.js (auto-prioritize). Also drives "Only while needed" (global.when = active).
//
// Not ported: the "traffic pattern matches a saved recording" evidence (+15; needs per-packet windows) and
// per-packet EWMA sizes (the router only has byte/packet counters, so sizes are per-cycle averages + 14 B).
// Owner lookups use /etc/anyflowqos/owners4.tsv (IPv4 ranges of the saved flows' network owners, written by
// the bridge on "Apply to router"); without it, the /16 range is the only network evidence.
//
// Test mode (no nft, no tc): ucode recognize.uc --test <snapshot file> [confdir]
'use strict';
import { reload_world, world_owner } from 'anyflowqos.world';
import { cursor } from 'uci';
import { reload_catalog, catalog_name, pair_enabled, observe_protocol } from 'anyflowqos.catalog';
import { detection_scope } from 'anyflowqos.scope';
import { port_allowed, port_limits, hostname_pattern, hostname_matches, valid_mac, exclusion, excluded_peer, group_macs, device_scopes, lan_hosts, ifaces, resolve_ifaces, lane_availability, group_route, confirmed_group_lanes } from 'anyflowqos.lib';
import { read_cake, valid_device } from 'anyflowqos.cake';
import { readfile, writefile, popen, stat, rename, unlink } from 'fs';
import { supports, usable_fields } from 'anyflowqos.discovery_fields';
import { signature as join_signature, matches as join_matches, parse as join_parse, key as join_key } from 'anyflowqos.joinsig';
import * as learned from 'anyflowqos.learned';
import * as advisor from 'anyflowqos.advisor';
import * as evidence from 'anyflowqos.evidence';
import * as applications from 'anyflowqos.app_history';
import * as hostname_history from 'anyflowqos.hostname_history';

const CYCLE = 2, WINDOW = 5;                       // 5 cycles = 10 s, like the page's 10 s window
const RECOGNIZE_AT = 70, LEAD_NEEDED = 15, LINK_SECONDS = 120, LIVE_REFRESH = 60;
const RECHECK_FAST = 60, RECHECK_SLOW = 30;   // seconds: re-check every cycle for the first minute, then every 30 s
let recheck_gen = 0;                          // bumped by a settings save: open connections are checked again
let recheck_saved_at = null;                  // 0.9.64.69: time of the last settings save (see the re-check below)
const WEB_PORTS = { '80': 1, '443': 1, '53': 1, '853': 1, '8080': 1, '8443': 1 };
const VPN_PORTS = { '51820': 1, '1194': 1, '500': 1, '4500': 1, '1701': 1, '1723': 1 };
// Auto-prioritize (0.9.64.65). A game or call stays well under GAME_MAX_KBPS each way; a camera upload or a video
// stream goes over it, so it never gets the Game lane. Downloads (Bulk) needs the per-connection rate above the Downloads threshold
// normally for BULK_SUSTAIN s (three consecutive two-second samples) and is released after BULK_RELEASE s back under it, so a
// call, cloud game or stream upload that bursts at the start is not parked in Downloads for its whole life.
const GAME_MAX_KBPS = 1500, BULK_SUSTAIN = 6, BULK_RELEASE = 10, BULK_MBPS_DEFAULT = 50;
const TCP_STATES = { ESTABLISHED: 1, SYN_SENT: 1, SYN_RECV: 1, FIN_WAIT: 1, CLOSE_WAIT: 1, LAST_ACK: 1, TIME_WAIT: 1, CLOSE: 1 };
// nft set prefix per group queue (lib.uc QUEUES). 'Low latency' is the old single choice, tagged like Voice.
const QUEUE_SET = { 'Gaming': 'gm', 'Voice': 'll', 'Low latency': 'll', 'Video': 'vi', 'Buffered video': 'bv', 'Bulk': 'bk' };
const TEST = ARGV[0] == '--test';
// Router-learned join signatures (anyflowqos.learned): RAM copy, saved to flash on change at most every 10 min.
let lrn = TEST ? learned.empty() : learned.load(), lrn_dirty = false, lrn_flushed = 0;
// Potential servers (0.9.64.35): cycle() notes them in lrn; the main loop writes the RAM copy once per cycle.
let pot_changed = false, pot_log = [];

let cfg, flows, owners4 = [], groups = {}, cfg_gen = 0;   // cfg_gen: bumps on every config read (server rule cache)
let known4 = [], known4_mtime = null, owners4_mtime = false;   // well-known network owners (see load_known)
// Shared read-only zero interval. Age the window even when no traffic moves.
const IDLE_DELTA = [0, 0, 0, 0, CYCLE];
let conns = {};          // key -> {hist:[...], last:[ob,op,rb,rp], seen, decided:{...}}
let originalDSCP = {}, wanDSCP = {};
function wan_tags(viewing) {
    let result={};
    if (!viewing || !cfg.wan || !match(cfg.wan,/^[A-Za-z0-9_.:-]+$/)) return result;
    let h=popen('/usr/lib/anyflowqos/dpi/adaptive/extra --wan-dscp '+cfg.wan+' 2>/dev/null','r');
    if (!h) return result;
    let data=h.read('all');
    if (h.close()!=0) return result;
    for (let line in split(data || '', '\n')) {
        let pos=rindex(line,' ');
        if(pos<0) continue;
        let code=int(substr(line,pos+1));
        if(code!=null && code>=0 && code<=63)result[substr(line,0,pos)]=code;
    }
    return result;
}
let lan_rows = {};       // display-only deltas, discarded when Flow Monitor closes
let recent = {};         // flow name + '|' + device -> time of last use
let pending_remove = {}; // old auto tags awaiting retirement after a named match
let pushed = {};         // set element -> time pushed
let route_candidate = null, apply_seq = '';
let shaping = { on: true, quiet_since: null, reason: 'starting' };
// Adaptive CAKE supervisor state: whether cake-autorate should run, failures in the last 10 minutes, and the fallback.
let autorate = { running: false, fails: [], fallback: false, since: null };
let hosts = {}, leases = {}, started = time(), hosts_gen = 0;
const LONG = 150;
// Traffic history in RAM only: every cycle for 10 minutes, per-minute averages for 24 hours.
// Each point: [time, wan down kbit/s, wan up kbit/s, shaping on 1/0, down tins Bulk..Voice (4), up tins Bulk..Voice (4)].
let device_ring=[], device_delta=null, device_overflow=false, traffic_start=null;
let hist_short = [], hist_long = [], hist_prev = null, minute_acc = null;   // 150 cycles = 5 minutes of history per connection, for the page's 10/30/60/300 s counters
let test_clock = 0;
let pcache = {}, pcache_next = {};   // parse_line(): last cycle's parsed lines
function now() { return TEST ? test_clock : time(); }

function ip4num(ip) { let a = iptoarr(ip); return (a && length(a) == 4) ? a[0] * 16777216 + a[1] * 65536 + a[2] * 256 + a[3] : null; }
function prefix16(ip) { let m = match(ip, /^([0-9]+)\.([0-9]+)\./); return m ? m[1] + '.' + m[2] : null; }
function owner_in(list, n) {
	let lo = 0, hi = length(list) - 1;
	while (lo <= hi) {
		let mid = (lo + hi) >> 1, r = list[mid];
		if (n < r[0]) hi = mid - 1; else if (n > r[1]) lo = mid + 1; else return { asn: r[2], shared: r[3], org: r[4] };
	}
	return null;
}
// Saved flows' owners first (owners4.tsv), then the shipped list of well-known networks (games, voice, clouds).
function owner_of(ip) {
	let n = ip4num(ip);
	if (n == null) return null;
	return owner_in(owners4, n) || owner_in(known4, n);
}
// The worldwide directory supplies display names only. Recognition still uses its existing evidence.
function display_owner(ip) {
    let w = world_owner(ip4num(ip));
    return w || owner_of(ip);
}
function abs(v) { return v < 0 ? -v : v; }
function median(list) { let s = sort(filter(list, v => v != null), (a, b) => a - b), n = length(s); return n ? (n % 2 ? s[n >> 1] : (s[(n >> 1) - 1] + s[n >> 1]) / 2) : null; }

// Resolve the monitored interface's on-link IPv4 networks once per config load.
function lan_networks(dev) {
	let ranges = [];
	if (TEST || !valid_device(dev)) return ranges;
	let p = popen('ip -4 addr show dev ' + dev, 'r');
	if (!p) return ranges;
	let lines = split(p.read('all') || '', '\n'); p.close();
	for (let line in lines) {
		let m = match(line, /inet ([0-9.]+)\/([0-9]+)/);
		if (!m || !int(m[2]) || int(m[2]) > 32) continue;
		let size = 1 << (32 - int(m[2])), n = ip4num(m[1]);
		if (n == null) continue;
		let start = n - n % size;
		push(ranges, [start, start + size - 1, int(m[2]) == 24 ? replace(m[1], /[0-9]+$/, '') : null]);
	}
	return ranges;
}
function on_lan(ip) {
	if (!ip) return false;
	if (!length(cfg.lan_ranges)) return !!cfg.lan_prefix && index(ip, cfg.lan_prefix) == 0;
	let n;
	for (let r in cfg.lan_ranges) {
		if (r[2]) { if (index(ip, r[2]) == 0) return true; continue; }
		if (n == null) n = ip4num(ip);
		if (n != null && n >= r[0] && n <= r[1]) return true;
	}
	return false;
}

// 0.9.64.71: the once-a-minute conflict check. `found` is what conflict.sh printed. Another QoS found: write the flag
// (the watcher then stops touching traffic and the page shows it). Nothing found while the flag is still there (for
// example SQM was tried for a minute and stopped): remove the flag, so the watcher resumes and the page clears without
// a save. If the apply had found the conflict, our shaping was never loaded; self_repair then sees the missing table
// and re-applies. Returns 'found', 'cleared' or null (no change).
function conflict_update(flag, found) {
	let had = !!stat(flag);
	if (length(trim(found || ''))) {
		if (had) return null;
		writefile(flag, found);
		if (!TEST) system('logger -t anyflowqos "recognizer: other QoS found, not changing shaping"');
		return 'found';
	}
	if (!had) return null;
	unlink(flag);
	if (!TEST) system('logger -t anyflowqos "recognizer: other QoS gone, resuming"');
	return 'cleared';
}

// Self-repair (once a minute): our nft tables are separate from fw4, so a firewall reload never touches them, but
// `nft flush ruleset` or a third-party script can remove them, and the WAN or LAN devices can change without an
// interface event. Re-apply the service then (at most every 5 minutes); the reload is in place.
let repaired_at = 0;
function self_repair() {
	let why = null;
	if (cfg.qos && !stat('/tmp/anyflowqos-conflict') && system('nft list chain inet anyflowqos mark_flows >/dev/null 2>&1') != 0)
		why = 'tagging table missing';
	else if (cfg.firstpkt && stat('/sys/class/net/afqfp0') && system('nft list chain ip anyflowqos_fp joins >/dev/null 2>&1') != 0)
		why = 'first-packet table missing';
	else {
		let now = resolve_ifaces(cursor()), was = ifaces(cursor());
		if (now.wan != was.wan || join(',', now.lans) != join(',', was.lans))
			why = 'network devices changed (WAN ' + now.wan + ', LAN ' + join(' ', now.lans) + ')';
	}
	if (!why || time() - repaired_at < 300) return;
	repaired_at = time();
	system('logger -t anyflowqos "self-repair: ' + why + ', re-applying"');
	system('/etc/init.d/anyflowqos reload >/dev/null 2>&1 &');
}

// Join-signature index: every flow's signatures filed by their first two opening packets, which a match needs to be
// identical. A young connection is compared only with the few filed under its own opening, so the number of saved
// signatures barely changes the cost. Rebuilt when the config or the learned list changes.
let join_index = {}, join_count = 0;
let flows_by_name = {}, match_generation = 0;
// A STUN cookie identifies a protocol shared across unrelated services.
function shared_opening(sig) {
    let m=join_parse(sig)?.markers || [];
    return index(m,'stun')>=0 && index(m,'ipdisc')<0 && index(m,'wg')<0 && index(m,'tcp')<0;
}
function confirmed_join(item,c,sig) {
    if (item.shared && (length(item.fl.pacing) ||
        !item.fl.model.UDP?.observed?.[c.dst+'|'+c.dport])) return false;
    return join_matches(item.sig,sig);
}
function confident_score(points,runner) {
    return points>=RECOGNIZE_AT && points-runner>=LEAD_NEEDED;
}
// No new packet reads. Index explicit game
// signatures once, and try this path only when ordinary matching missed.
let direction_keys={};
function direction_key(sig) {
    let p=join_parse(sig);
    if(!p || length(p.open)!=6 || length(p.markers)!=2 ||
        index(p.markers,'uc16')<0 ||
        (index(p.markers,'dz16')<0 && index(p.markers,'dc16')<0))return null;
    let a=p.open, order='';
    for(let token in a)order+=substr(token,0,1);
    // Only allow the third upload to move across the reply pair.
    if(!(order in ['ududdu','uduudd','ududud']))return null;
    let u=filter(a,t=>substr(t,0,1)=='u'), d=filter(a,t=>substr(t,0,1)=='d');
    // The two larger packets have distinct roles. Require the third reply
    // exactly. The expected upload may follow a smaller intervening upload.
    if(int(substr(d[2],1))<=max(int(substr(d[0],1)),int(substr(d[1],1))) ||
       int(substr(u[2],1))<=max(int(substr(u[0],1)),int(substr(u[1],1))))return null;
    return {key:join('.', [u[0],d[0],u[1],d[1],d[2],...p.markers]),size:int(substr(u[2],1))};
}
function direction_add(f,sig,key) {
    if(f.queue!='Gaming' || index(f.saved_joins || [],sig)<0)return;
    let fingerprint=direction_key(sig);
    if(!fingerprint)return;
    let bucket=direction_keys[key] ??= {};
    let entry=bucket[fingerprint.key] ??= [];
    push(entry,{fl:f,sig,size:fingerprint.size});
}

function activity_key(sig) {
    let m=join_parse(sig)?.markers;
    return length(m || [])==1 && (m[0] in ['owplay','dcvoice']) ? 'activity.'+m[0] : null;
}
function build_join_index() {
    direction_keys={};
    match_generation++;
	join_index = {}; join_count = 0;
	for (let fl in flows)
		for (let j in fl.joins) {
			let k = activity_key(j) || join_key(j);
			if (k == null) continue;
			push(join_index[k] ??= [], { fl, sig:j, shared:shared_opening(j) });
			direction_add(fl,j,k);
            join_count++;
		}
}

function auto_mac_set(list) {
	let set = {};
	for (let m in (type(list) == 'array' ? list : (list ? [list] : []))) if (match(lc(m), /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/)) set[lc(m)] = true;
	return set;
}

function detector_filter(mode, devices, rules, skip_vpn, never_devices) {
	return { mode, macs: auto_mac_set(devices), never_macs: auto_mac_set(never_devices), exclusions: map(rules, line => exclusion(line)), skip_vpn };
}
let advisor_state = null;
// Compare each protocol's inputs only at config load. Store a revision
// number on live decisions, never a second copy of a Flow's observations.
let peers={},score_models={},opening_ports={};
function index_models() {
    peers={};score_models={};opening_ports={};
    for(let f in flows) {
        for(let e in f.endpoints){
            let key=e.src+'|'+e.proto+'|'+e.ip+'|'+e.port;
            push(peers[key] ??= [],[f,e]);
        }
        for(let proto in f.model)push(score_models[proto] ??= [],f);
        if(f.apply && f.queue=='Gaming' && f.model.UDP)
            for(let port in f.model.UDP.ports)push(opening_ports[port] ??= [],f);
    }
    let previous = flows_by_name;
    flows_by_name = {};
    for (let f in flows) {
        flows_by_name[f.name] = f;
        let before = previous[f.name];
        for (let proto, m in f.model) {
            let old = before?.model?.[proto];
            let rev = old?.revision;
            m.revision = cfg_gen;
            if (!old) continue;
            // Evaluate an evidence edit even when two servers share a prefix.
            let prev = filter(before.endpoints, e => e.proto == proto);
            let next = filter(f.endpoints, e => e.proto == proto);
            if (sprintf('%J', [prev, old.up, old.owners]) == sprintf('%J', [next, m.up, m.owners]))
                m.revision = rev;
        }
    }
    // A removed direct match cannot lend its prior-use bonus to a new one.
    for (let key in recent) {
        let name = split(key, '|')[0], old = previous[name], f = flows_by_name[name];
        if (!f || !old || sprintf('%J', [old.endpoints,old.joins,old.hostnames,old.limits,old.group]) !=
                           sprintf('%J', [f.endpoints,f.joins,f.hostnames,f.limits,f.group])) delete recent[key];
    }
}
function recent_key(name, c) {
    return name + '|' + c.src + '|' + (hosts[c.src]?.mac || '');
}

// Supplement the configured recognition model from its saved observations. Never
// introduce a flow, rule, endpoint or permission from the browser library.
function early_refs() {
    for(let f in flows){f.pacing=[];f.field_refs={};}
    try {
        let path=TEST?'/tmp/early-config/library.json':'/etc/anyflowqos/library.json';
        let size=stat(path)?.size;
        if(!size || size>2097152)return;
        let profiles=json(readfile(path))?.state?.profiles;
        if(type(profiles)!='object')return;
        let seen={};
        for(let id,p in profiles){
            if(type(p?.name)!='string' || type(p.group)!='string')continue;
            let name=substr(replace(p.name,/[^A-Za-z0-9 _.()+-]/g,'-'),0,32);
            let f=flows_by_name[name];
            if(!f)continue;
            if(seen[name]){f.pacing=[];f.field_refs={};continue;}
            seen[name]=true;
            if(p.enabled===false || p.group!=f.group)continue;
            for(let j in f.saved_joins||[]){
                let data=p.joinInfo?.[j]?.deep;
                if(usable_fields(data))f.field_refs[j]=data;
            }
            let samples=p.samples || (p.sample?[p.sample]:[]);
            if(type(samples)!='array')continue;
            for(let s in slice(samples,max(0,length(samples)-16))){
                if(s?.protocol!='UDP')continue;
                let sec=s.rateBasis=='activeSeconds'?(s.activeSeconds || s.durationSeconds):s.durationSeconds;
                let u=s.packets?.up,d=s.packets?.down,um=s.meanFrameBytes?.up,dm=s.meanFrameBytes?.down;
                if(type(sec)!='int' || sec<10 || type(u)!='int' || type(d)!='int' ||
                   u<sec || d<sec || u+d<10*sec || (s.twoWaySeconds!=null && s.twoWaySeconds<6) ||
                   index(['int','double'],type(um))<0 || index(['int','double'],type(dm))<0 || um<=0 || dm<=0)continue;
                push(f.pacing,{ip:s.ip,port:s.port,up:u*1.0/sec,down:d*1.0/sec,um,dm});
            }
        }
    }catch(e){for(let f in flows){f.pacing=[];f.field_refs={};}}
}

function active_signatures(name,saved,disabled) {
    return filter(learned.merged(lrn,name,saved), j => index(disabled,j)<0);
}
function low_latency(f) { return !!f && (f.queue == 'Gaming' || f.queue == 'Voice' || f.queue == 'Low latency'); }
/* Only recordings tied to configured servers can qualify. No IP ranges or ownership
 * guesses here. Derive direction from recordings, never from the assigned class. */
let stream_hosts={};
function index_streams(){
    stream_hosts={};
    for(let f in flows){
        f.streams=null;
        if(low_latency(f) || length(f.saved_joins) || !f.model.UDP || !length(f.pacing))continue;
        let refs={};
        for(let r in f.pacing){
            if(!r.ip || !f.model.UDP.observed[r.ip+'|'+r.port])continue;
            let up=r.up*r.um,down=r.down*r.dm;
            if(max(up,down)<8*min(up,down) || max(up,down)<32768)continue;
            if((up>down?r.um:r.dm)<900 || (up>down?r.dm:r.um)>320)continue;
            r.upload=up>down;
            push(refs[r.ip]??=[],r);
        }
        // Mixed-use profiles continue using their existing scorer.
        let n=0;
        for(let ip,rs in refs)n+=length(rs);
        if(n!=length(f.pacing))continue;
        f.streams=refs;
        for(let ip in keys(refs))stream_hosts[ip]=true;
    }
}
function stream_window(r,d){
    let up=d[1],down=d[3];
    if(!up || !down)return false;
    let u=d[0]+14*up,v=d[2]+14*down;
    if((r.upload?u:v)<8*(r.upload?v:u))return false;
    // Keep both rates within 50% and both mean sizes within one third of one recording.
    return abs(up-r.up*CYCLE)*2<=r.up*CYCLE && abs(down-r.down*CYCLE)*2<=r.down*CYCLE &&
        abs(u-r.um*up)*3<=r.um*up && abs(v-r.dm*down)*3<=r.dm*down;
}
function stream_agrees(f,c,hist,count){
    if(length(hist)<count)return false;
    for(let r in f.streams[c.dst] || []){
        let ok=true;
        for(let i=1;i<=count;i++)if(!stream_window(r,hist[-i])){ok=false;break;}
        if(ok)return true;
    }
    return false;
}
function stream_score(f,c,hist){
    if(!stream_agrees(f,c,hist,3))return null;
    let parts=[],total=0;
    function credit(points,label,kind){
        total+=points;push(parts,evidence.part(points,label,kind));
    }
    credit(20,'same recorded server IP','network');
    credit(15,'both packet sizes match one recording','size');
    credit(15,'both packet rates match that recording','traffic');
    credit(10,'same dominant direction and byte imbalance','traffic');
    credit(20,'three consecutive matching samples','traffic');
    return {flow:f,score:total,parts,why:join(', ',map(parts,p=>p.t)),stream:true};
}

// Only settings consumed by the controller and its parent shapers belong here.
function autorate_profile(g, wan, ifb) {
	return sprintf('%J', [wan, ifb, g.engine, g.custom_sched, g.shape_down, g.shape_up,
		g.rate_down, g.rate_up, g.ar_dl, g.ar_ul, g.ar_dl_min, g.ar_dl_base, g.ar_dl_max,
		g.ar_ul_min, g.ar_ul_base, g.ar_ul_max, g.custom_on_game, g.custom_on_voice,
		g.game_down, g.game_up, g.voice_down, g.voice_up]);
}
function load_config() {
	reload_catalog(TEST?'/tmp/early-config/library.json':'/etc/anyflowqos/library.json','/usr/share/anyflowqos/signatures.json');
	let cur = TEST && ARGV[2] ? cursor(ARGV[2]) : cursor();
	let g = cur.get_all('anyflowqos', 'global') || {};
	let scope = detection_scope(g);
	let ifs = TEST ? { wan: g.wan_if || 'eth0', lans: [g.lan_if || 'br-lan'] } : ifaces(cur);
	cfg = {
		engine:g.engine || 'cake', scheduler:g.custom_sched || 'hfsc',
		revision:g.apply_revision, when: g.when || 'always', hold: int(g.hold || 120), up: int(g.rate_up || 900000), down: int(g.rate_down || 900000),
		shape_up: g.shape_up != '0', shape_down: g.shape_down != '0',
		reconnect_seconds: 60 * int(g.hostname_memory ?? 15), hostname_recognition: g.hostname_recognition == '1', lan: ifs.lans[0], lans: ifs.lans, wan: ifs.wan, firstpkt: g.firstpkt == '1', ifb: g.ifb || 'ifb-afq', lan_prefix: g.lan_prefix || null,
		auto: g.auto == '1', bulk: (g.bulk_detect ?? g.auto) == '1', bytes: int(g.interactive_bytes || 600),
		// Downloads rate in Mbps (0 = off). bulk_pps (packets/s, before 0.9.64.65) is no longer used.
		bulk_kbps: g.bulk_mbps != null && match(g.bulk_mbps, /^[0-9]+$/) ? int(g.bulk_mbps) * 1000 : BULK_MBPS_DEFAULT * 1000,
		bulk_protocol:g.bulk_protocol || 'both', bulk_parallel:g.bulk_parallel != '0',
        bulk_connections:int(g.bulk_connections || 3), bulk_min_bytes:int(g.bulk_min_bytes || 1000000),
        bulk_enter:int(g.bulk_enter || BULK_SUSTAIN), bulk_release:int(g.bulk_release || BULK_RELEASE),
        game_filter: detector_filter(scope.auto_scope, scope.auto_device, scope.auto_exclude, scope.auto_skip_vpn, scope.auto_never_device),
		bulk_filter: detector_filter(scope.bulk_scope, scope.bulk_device, scope.bulk_exclude, scope.bulk_skip_vpn, scope.bulk_never_device),
		mirror: g.auto_mirror != '0', skip_web: g.auto_skip_web != '0',
		auto_destination:g.auto_destination || 'automatic', auto_fallback:g.auto_fallback || 'voice',
        auto_reassess:g.auto_reassess != '0', auto_shape: g.auto_shape != '0', mode: g.mode in ['monitor', 'active'] ? g.mode : 'off', qos: g.enabled == '1',
		tag: g.tag != '0', health: g.health != '0', health_every: g.health_interval in ['5', '10'] ? int(g.health_interval) : 2,
		health_keep: g.health_keep in ['6', '12', '24'] ? int(g.health_keep) : 1,
        follow: g.recognize == '1',   // "Follow saved flows to new servers"; auto-prioritize and Only while needed run either way
		// Adaptive rate (cake-autorate), every engine. CAKE: it changes the root CAKE's bandwidth. Light, Hybrid, Custom:
		// autorate.sh turns that change into the 1:1 total of the HTB/HFSC tree. Not with multi-queue CAKE: cake-autorate
		// changes one root CAKE per interface, and cake_mq has one per queue.
		adaptive: g.rate_mode == 'adaptive' && (g.ar_dl == '1' || g.ar_ul == '1') && !(g.multi_queue == '1' && (g.engine || 'cake') == 'cake'),
		ar_down_base: int(g.ar_dl_base || g.rate_down || 900000), ar_up_base: int(g.ar_ul_base || g.rate_up || 900000),
		ar_dl: g.ar_dl == '1', ar_ul: g.ar_ul == '1',
		ar_profile: autorate_profile(g, ifs.wan, g.ifb || 'ifb-afq')
	};
	let ac = !TEST && advisor.settings(g,cfg.wan,cfg.ifb);
	if (sprintf('%J',ac || null) != sprintf('%J',(advisor_state && advisor_state.cfg) || null)) {
		advisor_state=advisor.start(ac);
		unlink('/tmp/anyflowqos-hfsc-advisor.json');
	}
	cfg.lan_ranges = [];
	for (let d in cfg.lans) for (let r in lan_networks(d)) push(cfg.lan_ranges, r);
	pcache = {};   // parsed lines depend on the LAN ranges
	groups = {}; cfg_gen++;
	cfg.confirmed_lanes = !TEST && cfg.engine == 'custom' ? confirmed_group_lanes() : null;
	let available = lane_availability(g, cfg.confirmed_lanes);
    cfg.auto_lanes = available;
	cfg.device_groups = {};
	cfg.locked_macs = {};
	let sections = [];
	cur.foreach('anyflowqos', 'group', s => {
		push(sections, s);
		for (let mode, addresses in device_scopes(s)) for (let member in addresses) {
			let mac = lc(member);
			let old = cfg.device_groups[mac];
			if (!(mac in cfg.device_groups)) {
				cfg.device_groups[mac] = s.name;
				cfg.locked_macs[mac] = mode=='locked';
			} else if (old != s.name || cfg.locked_macs[mac] != (mode=='locked')) cfg.device_groups[mac] = null;
		}
	});
	cfg.has_defaults = length(keys(cfg.device_groups)) > 0;
	for (let s in sections) {
		groups[s.name] = { queue:s.queue, route:group_route(s, g, available, cfg.has_defaults), shape:s.shape == '1', members:group_macs(s) };
	}
	flows = [];
	cfg.port_limits = {}; cfg.apps = {};
	cur.foreach('anyflowqos', 'flow', s => {
		if (s.enabled == '0') return;
		let model = {}, refs = [], limits = null;
        try { limits = port_limits(s.port_limit); }
        catch (err) {
            // A malformed hand-edited entry cannot become an unrestricted flow.
            cfg.port_limits[s.name] = {};
            return;
        }
        if (limits) cfg.port_limits[s.name] = limits;
		let lists = [[s.endpoint, 'endpoint'], [s.server, 'server']], rules = [];
		for (let l in lists)
			for (let e in (type(l[0]) == 'array' ? l[0] : (l[0] ? [l[0]] : []))) {
				let w = split(e, ' ');
				if (length(w) >= 3 && match(w[2], /^[0-9]+$/) && !match(w[0], /\//) && w[0] != 'any' && port_allowed(limits, uc(w[1]), int(w[2]))) push(refs, { ip: w[0], proto: uc(w[1]), port: int(w[2]), src: l[1] });
				if (l[1] == 'endpoint') { let r = evidence.rule_parse(e); if (r) push(rules, r); }   // ranges / any server: evidence only
			}
		for (let r in refs) {
			let m = model[r.proto];
			if (!m) m = model[r.proto] = { ports: {}, prefixes: {}, owners: {}, up: [], observed:{} };
			m.ports['' + r.port] = r.port;
            if(r.src=='server')m.observed[r.ip+'|'+r.port]=true;
			let p = prefix16(r.ip); if (p) m.prefixes[p] = true;
			let o = owner_of(r.ip); if (o) m.owners['' + o.asn] = o;
		}
		for (let u in (type(s.up_mean) == 'array' ? s.up_mean : (s.up_mean ? [s.up_mean] : []))) {
			let w = split(u, ' ');
			if (model[uc(w[0])]) push(model[uc(w[0])].up, +w[1]);
		}
		for (let proto in keys(model)) {
			let m = model[proto], ports = values(m.ports);
			m.min = ports[0]; m.max = ports[0]; for (let v in ports) { if (v < m.min) m.min = v; if (v > m.max) m.max = v; } m.size = length(ports);
			m.margin = max(25, int((m.max - m.min) / 4));
			m.scattered = m.size >= 2 && m.max - m.min > max(300, 100 * m.size);
			m.up_mean = median(m.up);
		}
		let disabled = type(s.disabled_join)=='array' ? s.disabled_join : (s.disabled_join ? [s.disabled_join] : []);
		let saved_joins = type(s.join) == 'array' ? s.join : (s.join ? [s.join] : []);
		push(flows, { name: s.name, group: s.group, queue: groups[s.group] ? groups[s.group].queue : null,
		              shape: groups[s.group] ? groups[s.group].shape : false, apply: s.apply != '0', model, endpoints: refs, rules, limits,
		              hostnames: filter(map(type(s.hostname) == 'array' ? s.hostname : (s.hostname ? [s.hostname] : []), hostname_pattern), p => !!p),
		              application:s.application, disabled, saved_joins: filter(saved_joins,j=>index(disabled,j)<0), joins: active_signatures(s.name,saved_joins,disabled) });
	});
	for (let f in flows) if (f.application && f.queue) cfg.apps[applications.app_key(f.application)]=f;
    for (let f in flows)
        f.only_shared=length(f.saved_joins)>0 && !length(filter(f.saved_joins,j=>!shared_opening(j)));
    index_models(); early_refs(); index_streams();
	build_join_index();
}

// Well-known network owners shipped with AnyFlowQoS (tools/build_known_owners.py), so Connections can name servers
// without a saved flow. About 13k sorted ranges: parsed once at start (~30 ms, ~3 MB), again only if the file changes.
function load_known() {
	let path = '/usr/share/anyflowqos/owners-known.tsv', st = stat(path);
	if (!st || st.mtime == known4_mtime) return;
	known4_mtime = st.mtime; known4 = [];
	for (let line in split(readfile(path) || '', '\n')) {
		let w = split(line, '\t');
		if (length(w) >= 4 && match(w[0], /^[0-9]+$/)) push(known4, [int(w[0]), int(w[1]), int(w[2]), w[3] == '1', w[4] || null]);
	}
}
function load_owners() {
	if (!TEST) { load_known(); reload_world(); }
	// Parsed again only when the file changes (it was re-read and re-sorted every minute).
	let path = TEST && ARGV[3] ? ARGV[3] : '/etc/anyflowqos/owners4.tsv', st = stat(path), mt = st ? st.mtime : null;
	if (!TEST && mt === owners4_mtime) return;
	owners4_mtime = mt;
	owners4 = [];
	let text = readfile(path) || '';
	for (let line in split(text, '\n')) {
		let w = split(line, '\t');
		if (length(w) >= 4 && match(w[0], /^[0-9]+$/)) push(owners4, [int(w[0]), int(w[1]), int(w[2]), w[3] == '1', w[4] || null]);
	}
	owners4 = sort(owners4, (a, b) => a[0] - b[0]);
}

// One conntrack line -> {key, proto, src, sport, dst, dport, c:[ob,op,rb,rp], mark}
// 0.9.64.65: reads the fields by position instead of tokenizing every word and running a regex for the TCP state
// (about 96 -> 7 us per line on the Topton). Output is identical to the old reader.
function dir_fields(text) {   // "src=a dst=b sport=c dport=d packets=e bytes=f" (one direction) -> {src, dst, ...}
	let w = split(text, ' ', 7);
	// The usual layout (conntrack accounting on): fixed order, checked word by word.
	if (length(w) >= 6 && substr(w[0], 0, 4) == 'src=' && substr(w[1], 0, 4) == 'dst=' && substr(w[2], 0, 6) == 'sport=' &&
	    substr(w[3], 0, 6) == 'dport=' && substr(w[4], 0, 8) == 'packets=' && substr(w[5], 0, 6) == 'bytes=')
		return { src: substr(w[0], 4), dst: substr(w[1], 4), sport: substr(w[2], 6), dport: substr(w[3], 6), packets: substr(w[4], 8), bytes: substr(w[5], 6) };
	let f = {};
	for (let t in w) {
		let i = index(t, '=');
		if (i > 0 && f[substr(t, 0, i)] == null) f[substr(t, 0, i)] = substr(t, i + 1);
	}
	return f;
}
// Only a current per-LAN snapshot can authorize hostname policy.
let host_evidence = {};
// Volatile, device-scoped endpoint memory. Only direct evidence updates timestamps.
let conflicting_endpoints={}, remembered_hosts={}, reconnect_blocked_until=0, hostname_feed_ok=false;
function reconnect_key(src,dst,proto,dport) {
    let mac=hosts[src]?.mac;
    return valid_mac(mac) ? join('|',[mac,src,dst,lc(proto),dport]) : null;
}
function observe_reconnect_hosts(t) {
    let window=cfg.reconnect_seconds;
    if (!cfg.hostname_recognition || !window || !hostname_feed_ok) {
        remembered_hosts={}; reconnect_blocked_until=0; return;
    }
    for (let k in keys(remembered_hosts)) if (t-remembered_hosts[k].seen>=window) delete remembered_hosts[k];
    if (t<reconnect_blocked_until) return;
    for (let tuple,h in host_evidence) {
        if (!h) continue;
        let k=reconnect_key(h.src,h.dst,h.proto,h.dport);
        if (!k) continue;
        let e=remembered_hosts[k];
        if (!e) {
            if (length(remembered_hosts)>=1024) {
                remembered_hosts={}; reconnect_blocked_until=t+window; return;
            }
            e=remembered_hosts[k]={name:h.hostname, since:t};
        } else if (e.name!=h.hostname) {
            e.conflict=t; e.name=h.hostname; e.since=t; e.flow=null;
        }
        e.sj_dns=h.hostname_source=="dns"; e.seen=t;
    }
    for (let k in conflicting_endpoints) {
        if (!remembered_hosts[k] && length(remembered_hosts)>=1024) {
            remembered_hosts={}; reconnect_blocked_until=t+window; return;
        }
        let e=remembered_hosts[k] ??= {since:t};
        e.conflict=t; e.seen=t; e.flow=null;
    }
}

let history_enabled=false;
function address_text(ip) {
	let bytes = iptoarr(ip);
	return bytes ? arrtoip(bytes) : null;
}
function evidence_key(proto, src, sport, dst, dport) {
	return proto + ' ' + src + ':' + sport + ' ' + dst + ':' + dport;
}
function read_hostnames(t) {
	// Only canonical strings are shared within this scan. Each flow still
	// checks its own tuple, age, source, opening ID and conflicts.
	let checked={};
	let out = {}; conflicting_endpoints={}; hostname_feed_ok=length(cfg.lans)>0;
	for (let dev in cfg.lans) {
		if (!valid_device(dev)) { hostname_feed_ok=false; continue; }
		let data, path='/tmp/anyflowqos-hostnames-'+dev+'.json';
		try { data=json(readfile(path, 1048576) || 'null'); } catch(e) { hostname_feed_ok=false; continue; }
		if (!data || type(data.updated)!='int' || data.updated>t || t-data.updated>15 || type(data.flows)!='array') { hostname_feed_ok=false; continue; }
		if (type(data.recent)=='array') hostname_history.collect(data.recent,t);
		for (let row in data.flows) {
			let raw=row.hostname;
			if (type(raw)!='string') continue;
			let name=checked[raw];
			if (!name || name!==raw) {
				name=hostname_pattern(raw);
				if (name && name===raw && length(checked)<256) checked[raw]=name;
			}
			if (type(row.id)!='string' || !length(row.id) || length(row.id)>96) continue;
			if (!name || substr(name,0,2)=='*.' || !(row.source in ['dns','sni']) || !(row.proto in ['udp','tcp'])) continue;
			let src=address_text(row.src), dst=address_text(row.dst);
			if (!src || !dst || !(row.sport>0 && row.sport<=65535 && row.dport>0 && row.dport<=65535)) continue;
			let key=evidence_key(row.proto,src,row.sport,dst,row.dport);
			let opening=dev+'/'+row.id;
			if (!(key in out)) out[key]={hostname:name,hostname_source:row.source,fp:row.fp,hint:row.hint,cert:row.cert,id:opening,src,dst,proto:row.proto,dport:row.dport};
			else if (out[key]?.hostname!=name || out[key]?.id!=opening) {
                let endpoint=reconnect_key(src,dst,row.proto,row.dport);
                if (endpoint) conflicting_endpoints[endpoint]=true;
                out[key]=null;
            }
			else if (row.source=='sni') out[key].hostname_source='sni';
		}
	}
	let labels={};
    for (let key,row in out) if (row && row.hostname_source=='sni') {
        let name=row.hostname;
        if (!(name in labels)) labels[name]=applications.native_name(row);
        row.native=labels[name];
    }
    hostname_history.publish(t);
	return out;
}
const HOST_ACTIVITIES = {
	'*.nflxvideo.net':'Likely video delivery', '*.nflximg.net':'Likely images or static assets', '*.netflix.com':'General services'
};
function annotate_host(base, h) {
	if (!h) return;
	let service=h.native;
    if (h.hostname_source=='sni' && base.network=='WAN') {
        if (type(h.fp)=='string' && length(h.fp)<=32) base.tlsProfile=h.fp;
        if (h.hint=='Tor-like handshake (unconfirmed)') base.tlsHint=h.hint;
        if (type(h.cert)=='string' && length(h.cert)<=48) base.tlsCertificate=h.cert;
    }
    if (!service && base.network=='WAN') base.nativeProvider=applications.provider_name(h);
	if (service && base.network=='WAN') base.catalogApplication=service;
	base.hostname=h.hostname; base.hostname_source=h.hostname_source;
	for (let suffix,activity in HOST_ACTIVITIES) if (hostname_matches(h.hostname,suffix)) {
		base.hostname_service='Netflix'; base.hostname_activity=activity; break;
	}
}
function device_group(ip) {
	let name = cfg.device_groups?.[hosts[ip]?.mac];
	return name ? groups[name] : null;
}
function device_decision(c, device, mac) {
	let name = cfg.device_groups[mac];
	return {conn:c.key, flow:name, group:name, queue:device.route.effective, by:'device group',
	        found:{how:'device',label:cfg.locked_macs?.[mac] ? 'Exclusive device queue' : 'All traffic from this device',
	               strength:'strong',parts:[evidence.part(null, mac, 'device')]}};
}
// The kernel lists both the router's own IPv6 addresses and the subnet lengths of its LAN interfaces.
function local_device_peer(ip) {
	if (hosts[ip] || match(ip, /^(ff|fe[89ab])/)) return true;
	let bytes = iptoarr(ip);
	for (let r in cfg.local6 || []) {
		let i = 0;
		while (i < (r.bits >> 3) && bytes[i] == r.bytes[i]) i++;
		if (i == (r.bits >> 3) && (!(r.bits % 8) || !((bytes[i] ^ r.bytes[i]) >> (8-r.bits%8)))) return true;
	}
	return false;
}
// Use the installed conntrack client for a full IPv4 + IPv6 Netlink dump.
// Keep /proc for independent confirmation and routers without conntrack.
let ct_source='proc', ct_failures=0, ct_retry=0, ct_replacements=0;
function ct_dump_valid(data,status) {
    if (status != 0 || !data || substr(data,-1)!='\n') return false;
    let lines=split(data,'\n');
    pop(lines);
    for (let line in lines) {
        if ((index(line,'ipv4 ')!=0 && index(line,'ipv6 ')!=0) ||
            index(line,' src=')==rindex(line,' src=')) return false;
        let pos=rindex(line,' id=');
        if (pos<0) return false;
        let id=trim(substr(line,pos+4)), number=int(id);
        if (number==null || number<0 || number>4294967295 || (''+number)!==id) return false;
        if (index(line,' tcp ')>=0 || index(line,' udp ')>=0) {
            if (index(line,' sport=')==rindex(line,' sport=') ||
                index(line,' dport=')==rindex(line,' dport=')) return false;
            if (index(line,' packets=')>=0 || index(line,' bytes=')>=0) {
                if (index(line,' packets=')==rindex(line,' packets=') ||
                    index(line,' bytes=')==rindex(line,' bytes=')) return false;
            }
        }
    }
    return lines;
}
function ct_snapshot() {
    let t=time();
    if (t>=ct_retry) {
        if (stat('/usr/sbin/conntrack')) {
            let h=popen('exec /usr/sbin/conntrack -L -o extended,id 2>/dev/null','r');
            if (h) {
                let data=h.read('all');
                let lines=ct_dump_valid(data,h.close());
                if (lines) {
                    ct_source='netlink';
                    return lines;
                }
            }
            ct_failures++;
        }
        ct_retry=t+60;
    }
    ct_source='proc';
    return split(readfile('/proc/net/nf_conntrack') || '', '\n');
}

// Retain only the five minutes that the longest display window can use.
function trim_samples(st,t) {
    let a=st.long;
    if (!length(a)) return;
    if (t-a[-1][4]>=300 || t<a[-1][4]) { st.long=[]; return; }
    while (length(a) && t-a[0][4]>=300) shift(a);
}

// Prioritize current, applied interactive sessions only when a display
// limit would otherwise hide them. Neither the policy nor counters change.
function active_priority(d) {
    return d?.flowActive && !d.detectOnly && !d.detect_only &&
           (d.queue=='Gaming' || d.queue=='Voice' || d.queue=='Low latency');
}
function summary_rows(decisions) {
    let rec=[];
    // Preserve scan order for small lists. Only a capped list needs two passes.
    let capped=length(decisions)>64;
    for (let pass=0;pass<=(capped?1:0);pass++) {
        for (let d in decisions) {
            if (d.label_only || (capped && !!active_priority(d)!=(pass==0))) continue;
            push(rec, { conn: d.conn, flowActive:d.flowActive, ...(d.recordingHint?{recordingHint:true}:{}), ...(d.pendingConfirmation?{pendingConfirmation:true}:{}), flow: d.flow, queue: d.queue, by: d.by, detect_only: d.detect_only, how: d.found ? d.found.label : null });
            if (length(rec)>=64) return rec;
        }
    }
    return rec;
}

function parse(line) {
	let v6 = index(line, 'ipv6 ') == 0, display_only = false;
	if (v6 ? !(cfg.hostname_recognition || cfg.has_defaults || length(originalDSCP) || length(lan_rows)) : index(line, 'ipv4 ') != 0) return null;
	let a = index(line, ' src=');
	if (a < 0) return null;
	let head = substr(line, 0, a + 1), proto = index(head, ' tcp ') > 0 ? 'tcp' : (index(head, ' udp ') > 0 ? 'udp' : null);
	if (!proto) return null;
	let b = index(substr(line, a + 5), ' src=');   // the reply direction (ucode's index() has no start offset)
	if (b >= 0) b += a + 5;
	let o = dir_fields(b > 0 ? substr(line, a + 1, b - a - 1) : substr(line, a + 1));
	// Only TCP/UDP from the LAN.
	if (v6) {
		o.src=address_text(o.src); o.dst=address_text(o.dst);
		let key=evidence_key(proto,o.src,o.sport,o.dst,o.dport);
		if (!host_evidence[key] && !conns[key] && !device_group(o.src)) {
            // The sample proves this tuple crossed LAN to WAN. Keep monitor-only
            // observations out of recognition, shaping triggers and learned rules.
            if (!(key in originalDSCP)) {
                let previous=lan_rows[key];
                if (!previous?.c?.display_only || previous.gap) return null;
            }
            display_only = true;
        }
	} else if (!on_lan(o.src)) return null;
	let r = b > 0 ? dir_fields(substr(line, b + 1)) : {};
	let id_pos = rindex(line,' id=');
	let m = index(line, ' mark='), mark = m > 0 ? int(split(substr(line, m + 6, 12), ' ')[0]) : 0;
	let state = '';
	if (proto == 'tcp') { let hw = split(substr(line, 0, a), ' '), last = hw[length(hw) - 1]; if (TCP_STATES[last]) state = last; }
	// Broadcast and multicast never leave the LAN.
	let first = int(split(o.dst || '0', '.')[0]);
	let local_peer = v6 ? (cfg.has_defaults && local_device_peer(o.dst)) : (on_lan(r.src || o.dst) || o.dst == '255.255.255.255' || (first >= 224 && first <= 239));
	// Use conntrack's reply tuple on the wire, including the translated port.
    let wire=r.src && r.dst && r.sport && r.dport ? evidence_key(proto,v6?address_text(r.src):r.src,r.sport,v6?address_text(r.dst):r.dst,r.dport) : null;
    return { v6, wire, display_only, key: proto + ' ' + o.src + ':' + o.sport + ' ' + o.dst + ':' + o.dport, proto: uc(proto), src: o.src, sport: int(o.sport),
	         state, ct_id: id_pos>=0 ? trim(substr(line,id_pos+4)) : null, network: local_peer ? 'LAN' : 'WAN', dst: o.dst, dport: int(o.dport),
	         c: [int(o.bytes), int(o.packets), int(r.bytes), int(r.packets)], mark: int(mark || 0) };
}
// Lines that did not change since the last cycle (an idle connection: same counters, same TCP state) reuse the last
// result. The key starts 12 characters before "src=", so it includes the TCP state; a UDP line's changing timeout
// makes it miss, which is only slower, never wrong. Cleared on every config load.
function parse_line(line) {
	if (index(line, 'ipv6 ') == 0) return parse(line);
	let a = index(line, ' src=');
	if (a < 12) return parse(line);
	let k = substr(line, a - 12), hit = pcache[k];
	if (hit == null) hit = parse(line) || false;
	pcache_next[k] = hit;
	return hit || null;
}

// Window stats over the last WINDOW cycles, like the page's 10 s sample.
function sample(c) {
	let up_p = 0, up_b = 0, dn_p = 0, dn_b = 0, both = 0, span = 0;
	for (let h in c.hist) { up_b += h[0]; up_p += h[1]; dn_b += h[2]; dn_p += h[3]; span += h[4]; if (h[1] && h[3]) both++; }
	return { up_p, dn_p, span: max(span, 1), two_way_s: both * CYCLE, pps: (up_p + dn_p) / max(span, 1),
	         up_pps: up_p / max(span, 1), dn_pps: dn_p / max(span, 1),
	         up_kbps: up_b * 8 / max(span, 1) / 1000, dn_kbps: dn_b * 8 / max(span, 1) / 1000,
	         up_mean: up_p ? up_b / up_p + 14 : null, dn_mean: dn_p ? dn_b / dn_p + 14 : null };
}
function interactive(s, proto) {
	if (s.two_way_s >= 5) return true;
	return proto == 'UDP' && s.up_p >= 10 && s.dn_p >= 10 && s.pps >= 20;
}

// flow-match.js scoreAgainst(), router edition.
function pace_matches(r,d) {
    let up=d[1], down=d[3], expected=(r.up+r.down)*CYCLE;
    if ((up+down)*4<expected || (up+down)*2>expected*3) return false;
    // Speakers can exchange roles. Require meaningful traffic on both sides.
    if (r.up && r.down) {
        if (min(up,down)<max(2,min(r.up,r.down)*CYCLE*0.25)) return false;
    } else if ((r.up && down) || (r.down && up)) return false;
    return (!r.up || abs(d[0]+14*up-r.um*up)*4<=r.um*up) &&
           (!r.down || abs(d[2]+14*down-r.dm*down)*4<=r.dm*down);
}
// Apply continuous activity checks only to behavior-based UDP profiles
// trained on paired observations. Signature and explicit matches bypass it.

function guarded(f,c) {
    return c.proto=='UDP' && length(f.pacing) && (!length(f.saved_joins) || f.only_shared);
}
function needs_voice_activity(f,c) {
    return f.queue=='Voice' && guarded(f,c);
}
function current_pace(f,d) {
    if(!d[1] || !d[3])return false;
    for(let ref in f.pacing)if(pace_matches(ref,d))return true;
    return false;
}

function score_context(c) {
    return {owner:owner_of(c.dst), prefix:prefix16(c.dst), addr:c.dst+'|'+c.dport};
}
// A port on a shared provider is weak evidence. Require two separate
// data exchanges before identifying a new TCP game by behavior alone.
function tcp_exchange(d) {
    return d && d[1]>=2 && d[3]>=2 && d[1]+d[3]>=5;
}
function tcp_pattern(hist) {
    let n=0;
    for(let h in hist) if(tcp_exchange(h) && ++n>=2) return true;
    return false;
}
// After discovery, only a transition to substantial traffic merits a
// short retry window. Never renew the window on every busy sample.
function tcp_wake(st,c,d,t) {
    if(c.proto!='TCP' || st.decided || !cfg.follow || !score_models.TCP || c.state!='ESTABLISHED' ||
       t-st.first<=RECHECK_FAST || WEB_PORTS[''+c.dport] || !tcp_exchange(d)) return false;
    if(!tcp_exchange(st.hist[-2])) st.tcp_retry=t+2*CYCLE;
    return t<=(st.tcp_retry || 0);
}
function score(flow, c, s, delta, ctx, compact, hist) {
	let m = flow.model[c.proto];
	if (!m) return null;
    let observed=!!m.observed[ctx.addr];
    if(!cfg.follow && !observed)return null;
    if(delta && guarded(flow,c)){
        if(!current_pace(flow,delta))return null;
        s=sample({hist:[delta]});
    }
    if(observed && delta && (!delta[1] || !delta[3]))return null;
    if(c.proto=='UDP' && low_latency(flow)){
        // A short exchange of probes or a bulk transfer must not win on address points.
        if(min(s.up_p,s.dn_p)<10 || s.pps<20)return null;
        if(m.up_mean && (s.up_mean>3*m.up_mean || 3*s.up_mean<m.up_mean))return null;
        if(length(flow.pacing)){
            let plausible=false;
            for(let ref in flow.pacing)
                if(s.up_mean<=3*ref.um && s.up_mean*3>=ref.um &&
                   s.dn_mean<=3*ref.dm && s.dn_mean*3>=ref.dm){plausible=true;break;}
            if(!plausible)return null;
        }
    }
    let port = c.dport, parts = [];
	// Common service ports need direct evidence. Explicit rules, exact
    // checked endpoints, hostnames and joins are evaluated outside this scorer.
    if (WEB_PORTS['' + port]) return null;
	if (!interactive(s, c.proto)) return { score: 0, why: 'no steady two-way traffic yet' };
	let total = 0, add = (p, t, k) => { if (p) { total += p; if(!compact)push(parts, evidence.part(p, t, k)); } };
	let owner = ctx.owner, known = owner ? m.owners['' + owner.asn] : null, same16 = m.prefixes[ctx.prefix];
	if (c.proto=='TCP' && !observed && (flow.queue=='Gaming' || flow.group=='Gaming') &&
        (known?.shared || (!owner && same16)) && !tcp_pattern(hist)) return null;
    let net = 0;
	if (known) {
		net = known.shared ? 15 : 45; add(net, (known.shared ? 'shared host AS' : 'network AS') + known.asn, 'network');
		if (known.shared && same16) { add(15, 'same ' + prefix16(c.dst) + '.x', 'network'); net += 15; }
	} else if (same16 && !owner) { add(15, 'same ' + prefix16(c.dst) + '.x', 'network'); net = 15; }
	let portp = 0;
	if (m.ports['' + port]) { portp = 30; add(30, 'port ' + port + ' seen before', 'port'); }
	else if (m.scattered) {}
	else if (m.size >= 2 && port >= m.min - m.margin && port <= m.max + m.margin) { portp = 25; add(25, 'port in band ' + m.min + '-' + m.max, 'port'); }
	else if (filter(values(m.ports), p => abs(p - port) <= 100)[0]) { portp = 15; add(15, 'port near saved ports', 'port'); }
	else if (port >= 1024 && filter(values(m.ports), p => p >= 1024 && int(p / 1000) == int(port / 1000))[0]) { portp = 10; add(10, 'port in same range', 'port'); }
	if(observed)add(20,'previously observed server','network');
    add(15, 'steady two-way traffic', 'traffic');
	if (s.up_mean != null && m.up_mean) {
		let ratio = (1.0 * s.up_mean) / m.up_mean;
		if (ratio >= 0.5 && ratio <= 2) add(10, 'upload size like saved', 'size');
		else if (ratio < 1 / 3 || ratio > 3) add(-15, 'upload size unlike saved', 'size');
	}
    // Nearby ports and a weak network match are not enough to import
    // another socket's recent-use bonus. Keep genuine handoffs and observed peers.
    let r = recent[recent_key(flow.name, c)];
    let weak_tcp = c.proto=='TCP' && net<=15 && portp<=15 && !observed;
    if (r && now()-r<=LINK_SECONDS && (net || portp)) {
        let supported=true;
        if (weak_tcp) {
            // The first normal 6 s decision can still qualify. A short burst
            // padded by sparse traffic should not import a recent game.
            supported=length(hist)>=3 && m.up_mean && s.pps>=6 &&
                min(s.up_pps,s.dn_pps)>=2 && s.up_mean*2>=m.up_mean && s.up_mean<=2*m.up_mean;
            for (let i=length(hist)-1; supported && i>=length(hist)-3; i--) {
                let h=hist[i];
                supported=tcp_exchange(h) && min(h[1],h[3])>=2*CYCLE &&
                    h[1]+h[3]>=6*CYCLE &&
                    (h[0]+14*h[1])*2>=m.up_mean*h[1] && h[0]+14*h[1]<=2*m.up_mean*h[1];
            }
        }
        if (supported) add(25, 'device just used this flow', 'device');
    }
	if(compact)return {score:total};
    return { score: total, why: join(', ', map(parts, x => (x.p > 0 ? '+' : '') + x.p + ' ' + x.t)), parts };
}

function eligible(group, c) {
    let members = groups[group] ? groups[group].members : null;
    return members == null || (hosts[c.src] && hosts[c.src].mac in members);
}
function flow_eligible(f, c) {
    return (!f.limits || port_allowed(f.limits, c.proto, c.dport)) && eligible(f.group, c);
}
function directional_game(c,sig,key,u7) {
    if(c.proto!='UDP' || c.network!='WAN' || c.v6 || !key || !direction_keys[key])return null;
    let fingerprint=direction_key(sig);
    if(!fingerprint)return null;
    let found=null;
    for(let ref in direction_keys[key][fingerprint.key] || []){
        let f=ref.fl;
        if(!flow_eligible(f,c))continue;
        // An unchecked variant must not come back through a sibling.
        for(let off in f.disabled || [])
            if(direction_key(off)?.key==fingerprint.key)return null;
        if(found && found.fl!=f)return null;
        if(!found || ref.size==fingerprint.size || ref.size==u7)found=ref;
    }
    if(!found || (fingerprint.size!=found.size &&
       !(fingerprint.size<found.size && u7==found.size)))return null;
    return found;
}

function hostname_flow(h,c) {
	if (!h) return null;
	let best=null, selected=null, tied=false;
	for (let f in flows) {
		if (!flow_eligible(f,c) || (!QUEUE_SET[f.queue] && f.queue!='Best effort')) continue;
		for (let pattern in f.hostnames || []) {
			if (!hostname_matches(h.hostname,pattern)) continue;
			let rank=substr(pattern,0,2)=='*.' ? length(pattern) : 1000;
			if (best==null || rank>best) { selected=f; best=rank; tied=false; }
			else if (rank==best && selected!=f) tied=true;
		}
	}
	return tied ? null : selected;
}
// src 'endpoint': Match endpoints (nft tags them itself). src 'server': observed servers from the flow's recordings, which
// are only supporting evidence in the scorer.
function static_match(c, src) {
    for(let pair in peers[src+'|'+c.proto+'|'+c.dst+'|'+c.dport])
        if(flow_eligible(pair[0],c))return pair;
    return null;
}
// Server rules (ranges, any server with ports): nft tags these itself, the watcher only names them ("how it was found").
// Checked once per connection and config read.
function rule_match(st, c) {
	if (st.rule_gen === cfg_gen && st.rule_hosts === hosts_gen) return st.rule_hit;
	st.rule_hosts = hosts_gen; st.rfound_gen = null; st.ofound_gen = null;
	st.rule_gen = cfg_gen; st.rule_hit = null;
	for (let f in flows) {
		if (!length(f.rules) || !flow_eligible(f, c)) continue;
		for (let r in f.rules) if (evidence.rule_hits(r, c.dst, c.proto, c.dport)) { st.rule_hit = [f, r]; return st.rule_hit; }
	}
	return null;
}

// Possible later: the server name in a TLS ClientHello (TCP 443) as a naming hint only. It would never decide a
// queue on its own; game and voice recognition stays on UDP traffic evidence (servers, ports, sizes, timing, join packets).
// pc-rows.js auto-prioritize, per connection (router: per-cycle average sizes).
// Which connections auto-prioritize may look at: UDP, not web or VPN ports, not excluded, and (with auto_limit) only
// from the chosen devices. 0.9.64.67: TCP too, for the Downloads (Bulk) rule only (auto_queue); the Game lane stays
// UDP. "Skip web traffic" is UDP 443/80 (QUIC), so it does not skip TCP: Steam and Battle.net download over TCP 80/443.
// 0.9.64.70: "Skip web traffic" keeps QUIC out of the Game lane only. A QUIC download over the Downloads rate for
// the configured entry period (YouTube, Google Drive, some game CDNs) can reach Downloads like a TCP one.
function quic_web(c) { return cfg.skip_web && c.proto == 'UDP' && (c.dport == 443 || c.dport == 80); }
function scope_allows(c, scope) {
	if (scope.skip_vpn && VPN_PORTS['' + c.dport]) return false;
	let mac = hosts[c.src]?.mac;
	if (mac && scope.never_macs[mac]) return false;
	let listed = mac && scope.macs[mac];
	if ((scope.mode == 'include' && !listed) || (scope.mode == 'exclude' && listed)) return false;
	for (let rule in scope.exclusions)
		if (excluded_peer(rule, c.src, c.sport) || excluded_peer(rule, c.dst, c.dport)) return false;
	return true;
}
// One window's verdict: 'Bulk' when either direction is over the Downloads rate, 'Gaming' for small two-way UDP that
// stays under GAME_MAX_KBPS both ways, else null. auto_candidate adds the timing (Gaming votes and the Bulk entry timer).
// Fast admission is optional evidence for the ordinary TCP Bulk decision.
// Require a full poll, substantial bytes in one direction and traffic both ways.
function bulk_contributor(up, down, elapsed) {
    return elapsed >= CYCLE && elapsed <= CYCLE + 1 &&
           max(up,down) >= max(5000000, cfg.bulk_min_bytes || 0) &&
           max(up,down) >= 10 * min(up,down);
}

function accelerated_bulk(st, c, d, t, elapsed, single, parallel) {
    let previous = st.bulk_peak;
    delete st.bulk_peak;
    if (!single || st.decided || (cfg.bulk_enter || BULK_SUSTAIN) != BULK_SUSTAIN ||
        c.state != 'ESTABLISHED' || !bulk_contributor(d[0],d[2],elapsed) ||
        rule_match(st,c)?.[0]?.apply) return null;

    let rate = max(single.up_kbps, single.dn_kbps);
    let threshold = max(200000, 4 * cfg.bulk_kbps);
    let direction = d[0] > d[2] ? 'upload' : 'download';
    let why, detail;
    if (parallel && parallel.strong >= max(3,cfg.bulk_connections) &&
        parallel.strong_kbps >= threshold) {
        why = 'parallel ' + direction + ' (' + parallel.strong + ' TCP connections, ' +
              int(parallel.strong_kbps / 1000) + ' Mbps combined)';
        detail = 'This connection transferred ' + int(rate / 1000) + ' Mbps over ' + elapsed + ' s.';
    } else if (rate >= threshold) {
        // Two consecutive high-rate windows, never bridge a pause or direction change.
        st.bulk_peak = { at:t, elapsed, direction };
        if (previous?.at != t - elapsed || previous.direction != direction) return null;
        why = 'sustained TCP ' + direction + ' (' + (previous.elapsed + elapsed) + ' s)';
        detail = 'Two consecutive samples at or above ' + int(threshold / 1000) + ' Mbps.';
    } else return null;

    let found = evidence.make('auto', null, [
        evidence.part(null, why, 'traffic'), evidence.part(null, detail, 'limit')
    ]);
    found.queue = 'Bulk';
    return { queue:'Bulk', stats:single, by:why, found };
}

function bulk_protocol(c) {
    return (c.proto == 'TCP' || c.proto == 'UDP') && (!cfg.bulk_protocol || cfg.bulk_protocol == 'both' || lc(c.proto) == cfg.bulk_protocol);
}

// Aggregate only active, byte-qualified streams in the same dominant direction.
// Membership and totals live for one sample. Each stream keeps its own sustain timer.
function parallel_services(rows,t) {
    let services={}, members={};
    for (let c in rows) {
        if (!c || c.v6 || c.network != 'WAN' || members[c.key] || !bulk_protocol(c)) continue;
        let st=conns[c.key];
        if (!st || (st.decided && (!st.decided.auto || st.decided.queue != 'Bulk'))) continue;
        let elapsed=t-(st.sample_at ?? st.first);
        if (elapsed <= 0 || elapsed > CYCLE+1) continue;
        let up=c.c[0]-st.last[0], down=c.c[2]-st.last[2];
        let up_p=c.c[1]-st.last[1], down_p=c.c[3]-st.last[3];
        if (up < 0 || down < 0 || up_p <= 0 || down_p <= 0 || up_p+down_p < 30*elapsed) continue;
        let upload=up>down;
        if (c.c[upload ? 0 : 2] < cfg.bulk_min_bytes || device_group(c.src) || !scope_allows(c,cfg.bulk_filter)) continue;
        if (st.sm || rule_match(st,c) || st.host_match) continue;
        // This pass runs before the first per-connection policy lookup.
        if (st.sm_gen !== cfg_gen + '/' + hosts_gen && static_match(c,'endpoint')) continue;
        let h=host_evidence[c.key];
        if (h && (h.hostname!=st.host?.hostname || st.host_cfg!=cfg_gen || st.host_devices!=hosts_gen) &&
            hostname_flow(h,c)) continue;
        let subnet=substr(c.dst,0,rindex(c.dst,'.'));
        let key=join('|',[c.src,subnet,c.dport,c.proto,upload]);
        let group=services[key] ??= { count:0,kbps:0,strong:0,strong_kbps:0 };
        let rate=max(up,down)*8/elapsed/1000;
        group.count++; group.kbps+=rate;
        if (c.proto=='TCP' && c.state=='ESTABLISHED' && rate>cfg.bulk_kbps &&
            !(st.last_ct_id && c.ct_id && st.last_ct_id!=c.ct_id) &&
            bulk_contributor(up,down,elapsed)) {
            group.strong++;
            group.strong_kbps+=rate;
        }
        members[c.key]=group;
    }
    return members;
}
function auto_queue(c, s) {
	if (c.proto != 'UDP' && c.proto != 'TCP') return null;
	if (!(s.up_p > 0 && s.dn_p > 0 && s.pps >= 30)) return null;
	if (cfg.bulk && bulk_protocol(c) && cfg.bulk_kbps > 0 && (s.up_kbps > cfg.bulk_kbps || s.dn_kbps > cfg.bulk_kbps) && scope_allows(c, cfg.bulk_filter)) return 'Bulk';
	if (!cfg.auto || c.proto != 'UDP' || quic_web(c) || !scope_allows(c, cfg.game_filter)) return null;   // TCP and skipped QUIC: Downloads only, never the Game lane
	if (s.up_kbps > GAME_MAX_KBPS || s.dn_kbps > GAME_MAX_KBPS) return null;   // camera upload, one-way video
	let up_fits = s.up_mean != null && s.up_mean <= cfg.bytes, dn_fits = s.dn_mean != null && s.dn_mean <= cfg.bytes;
	if (up_fits || (dn_fits && cfg.mirror)) return 'Gaming';   // small two-way UDP: game-like, so the Game lane on Hybrid
	return null;
}

// Admission still requires small packets. Reassessment only routes an admitted flow.
function available_auto_lane(q) {
    if (cfg.auto_lanes?.[q] !== false) return q;
    for (let lane in ['Voice','Gaming'])
        if (cfg.auto_lanes[lane] !== false) return lane;
    return 'Best effort';
}

function interactive_lane(st, s, elapsed) {
    if (cfg.auto_destination == 'gaming') return available_auto_lane('Gaming');
    if (cfg.auto_destination == 'voice') return available_auto_lane('Voice');
    let previous = st.decided?.auto && st.decided.queue != 'Bulk' ? st.decided.queue : null;
    if (previous && !cfg.auto_reassess) return available_auto_lane(previous);
    let fast = max(s.up_pps, s.dn_pps), slow = min(s.up_pps, s.dn_pps);
    let target = cfg.auto_fallback == 'gaming' ? 'Gaming' : 'Voice';
    // Traffic shape is a hint. Balanced small packets near 50 Hz are common for voice.
    if (max(s.up_kbps,s.dn_kbps) > GAME_MAX_KBPS)
        target = 'Video';
    else if (slow >= 35 && fast <= 55 && max(s.up_mean,s.dn_mean) <= 300)
        target = 'Voice';
    else if (fast >= 55 && slow >= 8 && (fast >= 1.5 * slow || fast >= 60))
        target = 'Gaming';
    target = available_auto_lane(target);
    if (!previous || previous == target || cfg.auto_lanes?.[previous] === false) {
        st.pending_lane = null;
        return target;
    }
    if (st.pending_lane != target) {
        st.pending_lane = target;
        st.lane_seconds = 0;
    }
    st.lane_seconds += elapsed;
    return st.lane_seconds >= 6 ? target : previous;
}

function keeps_interactive(c, s) { return cfg.auto && c.proto == 'UDP' && scope_allows(c, cfg.game_filter) && !quic_web(c) && s.up_p > 0 && s.dn_p > 0 && s.pps >= 30; }

// Each vote uses a separate counter delta. A burst cannot vote again in overlapping windows.
function retire_tag(tag) {
	// Even a failed destroy needs no retry after the kernel's 300-second timeout.
	pending_remove[join(' ', tag)] = { tag, until:now()+300 };
}
function release_auto(st) {
	if (st.auto_tag) retire_tag(st.auto_tag);
	if (st.decided?.auto && st.decided.queue != 'Bulk') {
		st.auto_votes = 0; st.auto_good = null; st.auto_mac = null;
	}
	st.auto_tag = null; st.live_key = null; st.decided = null;
    st.pending_lane = null; st.lane_seconds = 0;
}
function retire_group_tag(st) {
	if (st.group_tag) {
		retire_tag(st.group_tag);
		st.group_tag = null; st.live_key = null;
	}
}
// Only an admitted UDP connection may coast through silence. Never turn
// continuation traffic into an admission vote or artificial WAN activity.
const AUTO_QUIET_SECONDS = 180, AUTO_DROPOUT_SECONDS = 10;
const CONTINUE_BOTH_PPS = 10, CONTINUE_ONE_PPS = 15, CONTINUE_MEAN_BYTES = 900;
function update_interactive(st, c, d, t, elapsed, current) {
	let admitted = st.decided?.auto && st.decided.queue != 'Bulk';
	if (!current && !admitted && !st.auto_votes) return;
	let mac = hosts[c.src]?.mac;
	if (mac && st.auto_mac && mac != st.auto_mac) {
		// This delta straddles two devices. An empty neighbour read alone
		// must neither release the lane nor erase the last known identity.
		if (admitted) release_auto(st);
		st.auto_votes = 0; st.auto_good = null; st.auto_mac = null;
		return;
	}
	if (mac) st.auto_mac = mac;
	if (current || st.auto_votes)
		st.auto_votes = (((elapsed > CYCLE + 1 ? 0 : st.auto_votes || 0) << 1) | (current ? 1 : 0)) & 15;
	if (current) { st.auto_good = t; return; }
	if (!admitted) return;
	let lane = st.decided.queue;
	if (cfg.auto_lanes?.[lane] === false) { release_auto(st); return; }
	let age = t - st.auto_good;
	let realtime = c.proto == 'UDP' && (lane == 'Gaming' || lane == 'Voice');
	if (!realtime || age >= AUTO_QUIET_SECONDS) {
		if (age >= AUTO_DROPOUT_SECONDS) release_auto(st);
		return;
	}
	if (elapsed <= 0 || elapsed > CYCLE + 1) return;
	let packets = d[1] + d[3];
	if (packets < elapsed * CONTINUE_BOTH_PPS) return;
	// A new one-way download should still lose priority promptly. Ordinary
	// small keepalives can use the quiet interval, but cannot renew it.
	if (max(d[0], d[2]) * 8 > GAME_MAX_KBPS * 1000 * elapsed ||
	    d[0] > CONTINUE_MEAN_BYTES * d[1] || d[2] > CONTINUE_MEAN_BYTES * d[3]) {
		if (age >= AUTO_DROPOUT_SECONDS) release_auto(st);
		return;
	}
	if ((d[1] && d[3]) || packets >= elapsed * CONTINUE_ONE_PPS) st.auto_good = t;
}

function auto_candidate(c, st, d, t, parallel) {
	let elapsed = t - (st.sample_at ?? st.first);
	st.sample_at = t;
	let single = null, current_queue = null, current = null, interactive = st.decided?.auto && st.decided.queue != 'Bulk';
	if (d[1] && d[3] && elapsed > 0 && elapsed <= CYCLE + 1) {
		single = sample({ hist: [[d[0], d[1], d[2], d[3], elapsed]] });
		current_queue = auto_queue(c, single);
		if (current_queue == 'Gaming' || (interactive && keeps_interactive(c, single))) current = single;
	}
	if (!current) st.pending_lane = null;
	update_interactive(st, c, d, t, elapsed, current);
	// Downloads: heavy (consecutive samples over the rate) for BULK_SUSTAIN s; released BULK_RELEASE s after it slows down.
	let heavy = !interactive && (current_queue == 'Bulk' || (single && parallel));   // a Game connection is not moved to Downloads
	if (heavy) { if (st.heavy_since == null) st.heavy_since = t - elapsed; st.light_since = null; }
	else { st.heavy_since = null; if (st.light_since == null) st.light_since = t; }
	if (st.decided?.auto && st.decided.queue == 'Bulk' && !heavy && t - st.light_since >= (cfg.bulk_release || BULK_RELEASE)) release_auto(st);
	if (heavy && c.proto == 'TCP' && current_queue == 'Bulk' && !st.decided) {
        let early = accelerated_bulk(st,c,d,t,elapsed,single,parallel);
        if (early) return early;
    } else if (st.bulk_peak) delete st.bulk_peak;
    if (heavy && t - st.heavy_since >= (cfg.bulk_enter || BULK_SUSTAIN)) return { queue: 'Bulk', stats: single, parallel: current_queue == 'Bulk' ? null : parallel };
	if (current && st.auto_votes in [7,11,13,14,15])
		return { queue: interactive_lane(st, current, elapsed), stats: current };
	return null;
}

// Adaptive CAKE: cake-autorate runs only while CAKE is actually shaping (FlowSense on, or Always) with Rate control =
// Adaptive. It starts from the base rates and moves between min and max; when shaping goes back to idle it is stopped
// first, so the uncapped setting is not undone. Three failures within 10 minutes: back to the fixed rates until the
// settings change or the service restarts (logged, and shown on the page).
function autorate_cmd(c) { return system('sh /usr/lib/anyflowqos/autorate.sh ' + c + ' >/dev/null 2>&1') == 0; }

// Alive check without starting a shell every 2 s: the pid file and /proc.
function autorate_alive() { let p = trim(readfile('/tmp/anyflowqos-autorate/pid') || ''); return match(p, /^[0-9]+$/) && !!stat('/proc/' + p); }
function autorate_failure(t) {
    autorate.running = false;
    autorate.since = null;
    push(autorate.fails, t);
    autorate.fails = filter(autorate.fails, x => t - x < 600);
    if (length(autorate.fails) < 3) return false;
    autorate.fallback = true;
    system('logger -t anyflowqos "Adaptive rate failed three times in ten minutes. Restoring fixed limits."');
    let up = cfg.shape_up ? cfg.up + 'kbit' : 'unlimited';
    let down = cfg.shape_down ? cfg.down + 'kbit' : 'unlimited';
    if (!valid_device(cfg.wan) || !valid_device(cfg.ifb) ||
        system('DEV=' + cfg.wan + ' IFB=' + cfg.ifb + ' sh /usr/lib/anyflowqos/shape.sh flow-rate ' + up + ' ' + down + ' >/dev/null 2>&1') != 0) {
        shaping.error = 'Fixed rate restore failed. Retrying both directions.';
        shaping.on = null;
        shaping.reason = shaping.error;
    }
    return true;
}
function supervise_autorate(can_shape) {
	// A watcher restart (settings change) adopts a controller that is still running instead of losing track of it.
	if (!autorate.checked) { autorate.checked = true; autorate.running = autorate_alive(); if (autorate.running) autorate.since = time(); }
	let want = can_shape && cfg.adaptive && shaping.on === true && !autorate.fallback;
	if (!want) {
		if (autorate.running) { autorate_cmd('stop'); autorate.running = false; autorate.since = null;
			if (!can_shape) return;
			// Back to what FlowSense wants now: fixed rates while on (fallback), unlimited while idle.
			let up = shaping.on && cfg.shape_up ? cfg.up + 'kbit' : 'unlimited', down = shaping.on && cfg.shape_down ? cfg.down + 'kbit' : 'unlimited';
			if (valid_device(cfg.wan) && valid_device(cfg.ifb))
				system('DEV=' + cfg.wan + ' IFB=' + cfg.ifb + ' sh /usr/lib/anyflowqos/shape.sh flow-rate ' + up + ' ' + down + ' >/dev/null 2>&1');
		}
		return;
	}
	// A saved profile can change while Always or a FlowSense hold stays active.
	// Remember the profile per PID in RAM so a new watcher can also detect drift.
	let dir = '/tmp/anyflowqos-autorate/';
	if (autorate.running && autorate_alive()) {
		if (autorate.profile == null) {
			let id = trim(readfile(dir+'pid') || '');
			let saved = readfile(dir+'profile') || '';
			if (index(saved, id+' ') == 0) autorate.profile = substr(saved, length(id)+1);
		}
		if (autorate.profile == cfg.ar_profile) return;
		// A planned reload must not count toward the controller crash limit.
		if (!autorate_cmd('stop') || autorate_alive()) return;
		autorate.running = false;
		autorate.since = null;
	}
	let t = time();
	if (autorate.running && autorate_failure(t)) return;
	// Start from the base rates (each adjusted direction), then hand the rates to cake-autorate.
	let up = cfg.shape_up ? (cfg.ar_ul ? cfg.ar_up_base : cfg.up) + 'kbit' : 'unlimited';
	let down = cfg.shape_down ? (cfg.ar_dl ? cfg.ar_down_base : cfg.down) + 'kbit' : 'unlimited';
	if (valid_device(cfg.wan) && valid_device(cfg.ifb))
		system('DEV=' + cfg.wan + ' IFB=' + cfg.ifb + ' sh /usr/lib/anyflowqos/shape.sh flow-rate ' + up + ' ' + down + ' >/dev/null 2>&1');
	if (autorate_cmd('start')) {
		autorate.running = true; autorate.since = t;
		autorate.profile = cfg.ar_profile;
		let id = trim(readfile(dir+'pid') || '');
		if (match(id, /^[0-9]+$/)) writefile(dir+'profile', id+' '+cfg.ar_profile);
	}
	else autorate_failure(t);
}

// First-packet inspection: a young UDP connection whose join signature matches one saved with a flow is recognized
// right away, before the usual traffic statistics have built up. The buffer is read at most once per cycle.
let joinbuf = null, joinbuf_mtime = null, joinbuf_inode = null;
function load_joinbuf() {
	let st = stat('/tmp/anyflowqos-firstpkt.json');
	if (!st) {
		joinbuf=null; joinbuf_mtime=null; joinbuf_inode=null;
		return null;
	}
	if (st.mtime != joinbuf_mtime || st.inode != joinbuf_inode) {
		joinbuf_mtime=st.mtime; joinbuf_inode=st.inode;
		try { joinbuf=json(readfile('/tmp/anyflowqos-firstpkt.json') || 'null'); }
		catch(e) { joinbuf=null; }
	}
	return joinbuf;
}
function join_lookup(c) {
	if (c.proto != 'UDP' && c.proto != 'TCP') return null;   // 0.9.64.96: TCP openings too
	if (!load_joinbuf()) return null;
	let openingKey=c.src+':'+c.sport+'>'+c.dst+':'+c.dport;
    let e=(c.proto=='TCP'?joinbuf.tcpCollisions?.[openingKey]:null) || joinbuf.conns?.[openingKey];
	// The Eye keeps closed openings for the library. A replacement socket
	// must provide its own evidence, even during the Eye's 30 s sweep interval.
	if (!e || e.ended != null || (e.p == 'TCP') != (c.proto == 'TCP')) return null;
	let since = conns[c.key]?.join_since;
	if (e.first < since) {
		let fresh = filter(e.pkts || [], pkt => e.first + pkt[1] >= since);
		return fresh[0]?.[0] == 'u' ? join_signature({p:e.p,pkts:fresh}) : null;
	}
	return join_signature(e);
}

// A busy replacement can exceed BOTH old counters between two samples.
// The Hands clear its inherited tag on packet one. A return to our valid
// Best Effort mark (0x80) is a reason to check the Eye, never proof alone.
function replacement_opening(st, c, since, t) {
	if (c.proto != 'UDP' || !st) return null;
	if (st.decided?.pot != 'join signature') {
		// A rule or membership change can retire the decision mid-check.
		if (st.check_opening) delete st.check_opening;
		return null;
	}
	if (st.live_key && c.mark == 128 && st.c.mark > 128 && st.c.mark < 192 &&
	    c.c[1] > st.last[1])
		st.check_opening = { since, until:t + 2 * CYCLE };
	if (!st.check_opening) return null;
	let e = load_joinbuf()?.conns?.[c.src + ':' + c.sport + '>' + c.dst + ':' + c.dport];
	if (e && e.ended == null && e.p != 'TCP' && e.first >= st.check_opening.since)
		return st.check_opening.since;
	if (t >= st.check_opening.until || c.mark != 128) delete st.check_opening;
	return null;
}

// "How it was found" for a decided connection. A server rule of a tagged flow wins in nft (saved rules come last),
// so it is what the page shows, with the watcher's own decision as an "also" line.
function rule_found(st, rh) {
	if (st.rfound_gen !== cfg_gen) { st.rfound_gen = cfg_gen; st.rfound = evidence.server_rule(rh[0], rh[1]); }
	return st.rfound;
}
function shown_found(st, c, dd) {
	let rh = rule_match(st, c);
	if (!rh || !rh[0].apply || rh[0].name == dd.flow) return dd.found;
	if (st.ofound_gen !== cfg_gen || st.ofound_for !== dd) {
		st.ofound_gen = cfg_gen; st.ofound_for = dd;
		let f = evidence.server_rule(rh[0], rh[1]);
		push(f.parts, evidence.part(null, 'Also: ' + (dd.found ? dd.found.label : dd.by) + (dd.auto ? '' : ' (' + dd.flow + ')') + ', but the server rule sets the tag', 'also'));
		f.flow = rh[0].name; f.group = rh[0].group; f.queue = cfg.has_defaults ? groups[rh[0].group]?.route?.effective : rh[0].queue;
		st.ofound = f;
	}
	return st.ofound;
}

// Potential servers with no page open: a connection matched to a flow by join signature or traffic score, on a server
// the flow has not saved (UCI endpoints/servers, the page library's servers and dismissed ones, router-dismissed).
// Noted once per connection.

function private4(ip) { return !!match(ip, /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|127\.|169\.254\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.)/); }
function note_potential(dd, c) {
	let f = filter(flows, x => x.name == dd.flow)[0];
	if (!f || private4(c.dst)) return;
	let server = c.dst + ':' + c.dport + ' / ' + c.proto;
	for (let e in f.endpoints) if (e.ip == c.dst && e.port == c.dport && e.proto == c.proto) return;
	if (learned.dismissed(lrn, f.name, server)) return;
	let skip = learned.library_skip(TEST ? (ARGV[4] || '/nonexistent') : null);
	if (skip[f.name]?.[server]) return;
	// 0.9.64.96: a join signature is kept with the potential server only when the flow is in a low-latency group
	// (Gaming or Voice); the server itself is listed for any flow, as before.
	let sig = low_latency(f) ? dd.pot_sig : null;
	if (!sig && low_latency(f)) sig = join_lookup(c);
	if (sig && length(join_parse(sig)?.open || []) < 6) sig = null;   // a complete opening only
	let added = learned.note(lrn, f.name, { ip: c.dst, port: c.dport, protocol: c.proto, owner: owner_of(c.dst),
	                                        score: dd.pot_score, method: dd.pot, join: sig }, now());
	pot_changed = true;
	if (added) push(pot_log, f.name + ' | ' + server + ' | ' + dd.pot + (sig ? ' | join ' + sig : ''));   // logged once per new server
}

// Sample the original LAN upload before the marking chain. Keep only the first
// packet per short window, with no packet data or extra conntrack mark bits.
let sampleIfs = null;
function original_tags(viewing) {
    let result = {}, family = ['4','6'];
    let watching = viewing && cfg.wan && length(cfg.lans);
    let ifs = watching ? sprintf('%J',[cfg.lans,cfg.wan]) : '';
    if (ifs !== sampleIfs) {
        system('nft delete table inet afq_original 2>/dev/null');
        sampleIfs = '';
        if (!watching) return result;
        for (let dev in [cfg.wan,...cfg.lans])
            if (!match(dev,/^[A-Za-z0-9_.:-]+$/)) return result;
        let rules = ['table inet afq_original {'];
        for (let f in family)
            // IPv6 DSCP straddles two bytes. On OpenWrt an ip6 dscp map value
            // can read as zero even for EF. Save the network-order word instead.
            push(rules,f=='6' ? 'map orig6 { typeof ip6 saddr . ip6 daddr . meta l4proto . th sport . th dport : @nh,0,16; flags dynamic,timeout; size 2048; timeout 6s; }' : 'map orig'+f+' { type ipv'+f+'_addr . ipv'+f+'_addr . inet_proto . inet_service . inet_service : dscp; flags dynamic,timeout; size 2048; timeout 6s; }');
        push(rules,'chain sample { type filter hook forward priority -151; policy accept;');
        for (let f in family) {
            let ip = f=='4' ? 'ip' : 'ip6';
            let key = ip+' saddr . '+ip+' daddr . meta l4proto . th sport . th dport';
            let value = f=='4' ? 'ip dscp' : '@nh,0,16';
            let head = 'iifname { "'+join('", "',cfg.lans)+'" } oifname "'+cfg.wan+'" meta nfproto ipv'+f+' meta l4proto { tcp, udp } ct direction original ';
            push(rules,head+'ct original packets 1 delete @orig'+f+' { '+key+' : '+value+' }');
            push(rules,head+'add @orig'+f+' { '+key+' : '+value+' }');
        }
        push(rules,'}','}');
        let cmd=popen('nft -f - 2>/dev/null','w');
        if (!cmd) return result;
        cmd.write(join('\n',rules)+'\n');
        if (cmd.close()!=0) return result;
        sampleIfs=ifs;
        return result;
    }
    if (!watching) return result;
    let cmd=popen('nft -jn list table inet afq_original 2>/dev/null','r');
    if (!cmd) return result;
    let data=cmd.read('all');
    if (cmd.close()!=0) { sampleIfs=null; return result; }
    try {
        for (let item in json(data).nftables) for (let pair in (item.map?.elem || [])) {
            let a=pair[0]?.elem?.val?.concat, val=pair[1];
            if (item.map.name=='orig6') {
                val=int(val);
                if (val==null || (val>>12)!=6) continue;
                val=(val>>6)&63;
            }
            if (length(a)!=5 || type(val)!='int' || val<0 || val>63) continue;
            let proto=a[2]==6?'tcp':a[2]==17?'udp':null;
            if (proto) result[proto+' '+a[0]+':'+a[3]+' '+a[1]+':'+a[4]]=val;
        }
    } catch(e) { return {}; }
    return result;
}



function want_rows() {
	let s = stat('/tmp/anyflowqos-want-rows');
	return s && time() - s.mtime < 10;
}

let last_snapshot = null;

// The stock AnyFlow Brain must have already approved this device and call.
// Keep the SSRC only in short-lived local state, never in the Flow Library.
let dc_keys='', dc_until=0;
function dc_track(out, st, c, mac, busy, t) {
    if (!match(mac||'',/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/) || c.proto!='UDP' || c.v6 ||
        c.dport in [53,123,443,853] || st.check_opening) return;
    if (!st.dc_id) {
        let opening=load_joinbuf()?.conns?.[c.src+':'+c.sport+'>'+c.dst+':'+c.dport];
        if (!opening || opening.ended!=null || opening.first < st.join_since) return;
        let a=opening.pkts[0], b=opening.pkts[1];
        if (a?.[0]!='u' || a[2]!=74 || b?.[0]!='d' || b[2]!=74 ||
            !match(a[3],/^00010046[0-9a-f]{8}0+$/) || substr(b[3],0,8)!='00020046' ||
            substr(a[3],8,8)!=substr(b[3],8,8) || substr(a[3],8,8)=='00000000') return;
        st.dc_id=substr(a[3],8,8);
    }
    if (busy) st.dc_active=t;
    if (!st.dc_active || t-st.dc_active>10) return;
    let key=join(' . ',[mac,c.src,c.dst,c.dport]);
    if (key in out && out[key]!=st.dc_id) out[key]=null;
    else if (length(keys(out))<32) out[key]=st.dc_id;
}

function dc_commit(streams, t, cold, cleanup) {
    let names=sort(filter(keys(streams), k=>streams[k]!=null));
    let key=join(',',map(names,k=>k+' '+streams[k]));
    let changed=cold || key!=dc_keys;
    if (!changed && !cleanup && (!length(names) || t<dc_until)) return true;
    let script=cleanup+'flush set inet anyflowqos dc_stream4\n';
    if (changed)
        script+='flush chain inet anyflowqos dc_match4\n';
    if (cold)
        script+='flush set inet anyflowqos dc_pending4\nflush set inet anyflowqos dc_bridge4\n';
    for (let k in names) {
        script+='add element inet anyflowqos dc_stream4 { '+k+' timeout 20s }\n';
        if (!changed) continue;
        let id='0x'+streams[k];
        let head='add rule inet anyflowqos dc_match4 meta l4proto udp ether saddr . ip saddr . ip daddr . udp dport { '+k+' } ';
        script+=head+'ct original packets 1 udp length 82 @th,64,32 0x00010046 @th,96,32 '+id+
            ' @th,128,64 0 add @dc_pending4 { ether saddr . ip saddr . ip daddr . udp sport . udp dport } counter\n';
        head+='ct original packets 2-8 ct reply packets > 0 ether saddr . ip saddr . ip daddr . udp sport . udp dport @dc_pending4 ';
        let accept=' add @dc_bridge4 { ether saddr . ip saddr . ip daddr . udp sport . udp dport } delete @dc_pending4 { ether saddr . ip saddr . ip daddr . udp sport . udp dport } counter\n';
        // Observed Opus (PT 120), RTCP sender/receiver report or initial keepalive.
        script+=head+'udp length 21-520 @th,64,16 { 0x9078, 0x90f8, 0x8078, 0x80f8 } @th,128,32 '+id+accept;
        script+=head+'udp length 16-520 @th,64,16 { 0x80c8, 0x80c9 } @th,96,32 '+id+accept;
        // The last four bytes count keepalives across port changes.
        script+=head+'udp length 16 @th,64,32 0x1337cafe'+accept;
    }
    // Fail independently. An optional handoff failure cannot roll back stock rules.
    let p=popen('nft -f - 2>&1','w');
    if (!p) return false;
    p.write(script);
    if (p.close()!=0) return false;
    dc_keys=key; dc_until=t+10;
    return true;
}
// The outside gate must close before cleaning a retired owner's short-lived
// tuples. An unrelated pending probe or bridge keeps its original kernel TTL.
let dc_owners=null, dc_retired={}, dc_faults={}, dc_retry=0;

function dc_notice(kind, failed) {
    if (!failed) { delete dc_faults[kind]; return; }
    if (dc_faults[kind]) return;
    dc_faults[kind]=true;
    // Fixed messages only. Do not log LAN addresses or identifiers.
    system(kind=='cleanup' ?
        'logger -t anyflowqos "Discord handoff cleanup deferred. Retired streams remain excluded."' :
        'logger -t anyflowqos "Discord handoff update failed. Stock recognition continues."');
}

function dc_update(streams,t,cold,del) {
    let ok=dc_commit(streams,t,cold,del);
    dc_notice('commit',!ok);
    if (ok) dc_owners=streams;
    return ok;
}

function dc_parse(name,text) {
    if (!text || !match(text,name=='dc_pending4'?/\bset\s+dc_pending4\s*\{/:/\bset\s+dc_bridge4\s*\{/)) return null;
    // A successful exit with truncated text is not proof of an empty set.
    if (index(text,'elements')<0) return match(text,/\}\s*$/) ? '' : null;
    let body=match(text,/elements\s*=\s*\{([^}]*)\}/);
    if (!body || !match(text,/\}\s*\}\s*(\}\s*)?$/)) return null;
    let del='';
    for (let line in split(body[1],',')) {
        line=trim(line);
        if (!line) continue;
        let m=match(line,/^([0-9a-fA-F:]{17})\s+\.\s+([0-9.]+)\s+\.\s+([0-9.]+)\s+\.\s+([0-9]+)\s+\.\s+([0-9]+)(\s|$)/);
        if (!m || !match(m[1],/^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$/)) return null;
        for (let ip in [m[2],m[3]]) {
            let parts=split(ip,'.');
            if (length(parts)!=4) return null;
            for (let n in parts) if (!length(n) || int(n)>255 || ''+int(n)!==n) return null;
        }
        for (let port in [m[4],m[5]]) if (int(port)>65535 || ''+int(port)!==port) return null;
        let key=join(' . ',[lc(m[1]),m[2],m[3],m[5]]);
        if (!(key in dc_retired)) continue;
        // Generate only from validated fields. Never copy counter/timeout text.
        del+='destroy element inet anyflowqos '+name+' { '+join(' . ',[lc(m[1]),m[2],m[3],int(m[4]),int(m[5])])+' }\n';
    }
    return del;
}

function dc_cleanup() {
    let del='';
    for (let name in ['dc_pending4','dc_bridge4']) {
        let p=popen('nft -n list set inet anyflowqos '+name,'r');
        if (!p) return null;
        let text=p.read('all');
        if (p.close()!=0) return null;
        let commands=dc_parse(name,text);
        if (commands==null) return null;
        del+=commands;
    }
    return del;
}

function dc_sync(streams,t) {
    let next={}, keep={}, retired={};
    for (let k in streams)
        if (streams[k]!=null) next[k]=streams[k];
    if (dc_owners)
        for (let k in dc_owners)
            if (next[k]==dc_owners[k]) keep[k]=next[k];
            else retired[k]=true;

    // Cold start, policy reset or no continuing calls. Nothing can be inherited.
    if (!dc_owners || !length(keys(keep))) {
        if (dc_owners && !length(keys(dc_owners)) && !length(keys(next))) return;
        if (dc_update(next,t,true,'')) { dc_retired={}; dc_retry=0; dc_notice('cleanup',false); }
        return;
    }
    if (length(keys(retired))) {
        // No old port can create a pending element after this transaction.
        if (!dc_update(keep,t,false,'')) return;
        for (let k in retired) dc_retired[k]=true;
    }
    if (!length(keys(dc_retired))) { dc_update(next,t,false,''); return; }
    // While parsing is unavailable, keep admitting unrelated callers and
    // refreshing verified owners without repeatedly listing both nft sets.
    let retry=length(keys(retired))>0 || t>=dc_retry || dc_retry-t>30;
    let del=retry?dc_cleanup():null;
    if (del!=null && dc_commit(next,t,false,del)) {
        dc_owners=next; dc_retired={}; dc_retry=0; dc_notice('cleanup',false); dc_notice('commit',false);
        return;
    }
    // Never reopen a retired tuple, including a new stream using that key.
    // Other verified callers do not depend on removal of this owner's tuples.
    dc_notice('cleanup',true);
    if (retry) dc_retry=t+30;
    let safe={};
    for (let k in next) if (!(k in dc_retired)) safe[k]=next[k];
    dc_update(safe,t,false,'');
}


// Only re-check the sources a decision actually used. A settings save or
// periodic reload must not require a still-open call to repeat its handshake.
function refresh_saved_decision(st, c) {
    if (st.match_generation === match_generation) return;
    st.match_generation = match_generation;
    let d = st.decided;
    if (!d || d.auto) return;
    let f = flows_by_name[d.flow];
    let keep = f && (QUEUE_SET[f.queue] || f.queue == 'Best effort') && flow_eligible(f, c);
    if(keep && d.stream && !f.streams)keep=false;
    if (keep && d.pot == 'cross-server score')
        keep = (cfg.follow || f.model[c.proto]?.observed[c.dst+'|'+c.dport]) && !WEB_PORTS['' + c.dport] && f.model[c.proto]?.revision === d.score_revision;
    else if (keep && d.pot == 'join signature')
        keep = index(f.joins, d.saved_signature) >= 0 &&
            (!shared_opening(d.saved_signature) || (!length(f.pacing) && f.model.UDP?.observed?.[c.dst+'|'+c.dport]));
    else if (keep && d.found?.how == 'observed')
        keep = static_match(c, 'server')?.[0]?.name == f.name;
    // Hostname evidence is checked separately on every connection update.
    if (keep) {
        d.group = f.group; d.queue = f.queue; d.shape = f.shape && f.apply; d.detect_only = !f.apply;
        return;
    }
    retire_group_tag(st);
    st.decided = null;
    st.recheck_gen = null;
    st.near = null;
    st.potted = false;
    st.ofound_for = null;
}

// A quiet UDP socket can become interactive without a new opening. This
// schedules scoring only. The ordinary evidence and policy checks still decide.
function activity_wake(st,c,d,t) {
    if(c.proto!='UDP' || (!st.observed && !cfg.follow) || WEB_PORTS[''+c.dport] ||
       !score_models.UDP || (st.decided && !st.decided.auto))return false;
    if(stream_hosts[c.dst] && d[1] && d[3] && max(d[0],d[2])>=32768){
        let prev=st.hist[-2];
        if(!prev || max(prev[0],prev[2])<32768)st.wake_until=t+3*CYCLE;
        if(t<=(st.wake_until||0))return true;
    }
    if(min(d[1],d[3])<2 || d[1]+d[3]<40)return false;
    // Preserve the existing direct recheck for an observed peer.
    if(st.observed)return true;
    if(t-st.first<=RECHECK_FAST)return false;
    // The current window is already in hist. Retry the next two samples
    // when the first is split between signaling and sustained traffic.
    let prev=st.hist[-2];
    if(!prev || min(prev[1],prev[3])<2 || prev[1]+prev[3]<40)
        st.wake_until=t+2*CYCLE;
    return t<=(st.wake_until || 0);
}

// Saved gaming identity and recent gameplay are separate. Use non-overlapping
// counter deltas, never the rolling dashboard totals. State belongs to this socket.
// A confirmed TCP game can have long pauses between real exchanges.
const TCP_GAME_GAP = 16;
// Recheck an existing decision only. This cannot score a new connection, learn
// a join, or move the strict match timestamp forward on a relaxed sample.
function maintain_pace(st,f,c,d,t) {
    let a=st.decided, g=st.game;
    if (a.stream ? (f.streams && stream_agrees(f,c,st.hist,1)) : current_pace(f,d)) {
        a.last_good=t;
        delete a.drift_start;
        delete a.drift_counted;
        return true;
    }
    let start=a.drift_start;
    delete a.drift_start;
    if (c.proto!='UDP' || a.stream || a.pot_score<85 || a.detect_only ||
        !g?.active || g.name!=a.flow || g.method!='cross-server score' ||
        t-g.last>2*CYCLE || t-g.started<10 || st.check_opening ||
        t-(a.last_good ?? a.matched_at ?? t)>=48 ||
        !f.model.UDP?.observed?.[c.dst+'|'+c.dport] ||
        min(d[1],d[3])<8 || d[1]+d[3]<40 ||
        d[0]+d[2]>1000000*CYCLE || d[0]>498*d[1] || d[2]>498*d[3])return false;
    for (let r in f.pacing) {
        if (r.ip!=c.dst || r.port!=c.dport || !r.up || !r.down)continue;
        let expected=(r.up+r.down)*CYCLE;
        if ((d[1]+d[3])*2<expected || (d[1]+d[3])*2>expected*3 ||
            min(d[1],d[3])<min(r.up,r.down)*CYCLE*0.25)continue;
        // One direction must still fit the original 25% size range.
        let u=r.um*d[1],v=r.dm*d[3];
        let du=abs(d[0]+14*d[1]-u),dv=abs(d[2]+14*d[3]-v);
        if ((du*4<=u && dv*2<=v) || (dv*4<=v && du*2<=u)) {
            a.drift_start=start ?? t;
            if (!a.drift_counted && t-a.drift_start>=16) {
                a.drift_counted=true;
                a.drift_runs=min(2,(a.drift_runs || 0)+1);
            }
            return true;
        }
    }
    return false;
}

function game_session(st,c,d,t,name,group,queue,method) {
    if ((queue!='Gaming' && group!='Gaming') || !(c.proto in ['UDP','TCP']) ||
        !(method in ['endpoint','join signature','cross-server score'])) return null;
    let tcp=c.proto=='TCP', g=st.game;
    if (!g || g.name!=name || g.group!=group || g.method!=method || t<g.seen || t-g.seen>2*CYCLE)
        g=st.game={name,group,method,active:false,opened:t};
    g.seen=t;
    g.renew=false;
    g.closed=tcp && c.state!='ESTABLISHED';
    let packets=d[1]+d[3];
    // Shorten grace only after sustained high-rate play. A single slow poll
    // cannot prove silence. Count fresh deltas and check elapsed time as well.
    if (!tcp) {
        if (min(d[1],d[3])>=8 && packets>=40) {
            g.run=min(3,(g.run || 0)+1);
            if (g.run==3) g.fast=t;
        } else g.run=0;
        if (packets==0 && d[0]==0 && d[2]==0)
            g.silent=min(2,(g.silent || 0)+1);
        else {
            g.silent=0;
            g.lastTraffic=t;
        }
        g.quiet=packets<=4 ? min(3,(g.quiet || 0)+1) : 0;
    }
    let stopped=!tcp && g.fast!=null && t-g.fast<=12 &&
        ((g.silent>=2 && t-g.lastTraffic>=4) || (g.quiet>=3 && t-g.last>=6));
    if (g.closed || (g.active && (stopped || t-g.last>(tcp?30:10)))) {
        g.active=false;
        g.previous=null;
        g.exchange=null;
        g.fast=null;
    }
    if (g.closed || st.check_opening || !d[1] || !d[3]) return g;
    let paired=g.previous!=null && t>g.previous && t-g.previous<=2*CYCLE;
    // Only extend an already confirmed session. Two substantive exchanges
    // on this socket are required. A periodic ping cannot form this pair.
    if (tcp && min(d[1],d[3])>=2 && packets>=5) {
        if (g.active && g.exchange!=null && t>g.exchange && t-g.exchange<=TCP_GAME_GAP)
            paired=true;
        g.exchange=t;
    }
    // A single poll with substantial traffic can qualify immediately. A slow
    // TCP game may instead demonstrate repeated small exchanges. One periodic
    // ping must not keep resetting the WAN hold, even on a known endpoint.
    if ((min(d[1],d[3])>=2 && packets>=12) ||
        (paired && (tcp || (packets>4 && packets+g.packets>=12)))) {
        if (!g.active) g.started=t;
        g.active=true;
        g.renew=true;
        g.last=t;
    }
    g.previous=t;
    g.packets=packets;
    return g;
}

let recovered_rows=0;
// A /proc scan can miss a live tuple. Only verify disappearance of tracked
// sessions, and share one additional snapshot across the entire cycle.
function session_missing(st,verify) {
    let c=st.c;
    if (!c || c.v6 || !(st.game || st.decided?.queue in ['Gaming','Voice','Low latency'] ||
        st.sm?.[0]?.queue in ['Gaming','Voice','Low latency'])) return false;
    if (!verify.checked) {
        verify.checked=true;
        verify.text=readfile('/proc/net/nf_conntrack');
    }
    if (!verify.text) return false;
    let tuple=' src='+c.src+' dst='+c.dst+' sport='+c.sport+' dport='+c.dport+' ';
    // An address/port substring alone can belong to another protocol or
    // to a reply tuple. Only feed a matching original WAN row to the watcher.
    if (index(verify.text,tuple)<0) return true;
    verify.lines ??= split(verify.text,'\n');
    for (let line in verify.lines) {
        if (index(line,tuple)<0) continue;
        let fresh=parse(line);
        if (!fresh || fresh.key!=c.key || fresh.network!='WAN') continue;
        if ((c.proto=='TCP' && !fresh.state) ||
            !match(line,/ packets=[0-9]+ bytes=[0-9]+ .* packets=[0-9]+ bytes=[0-9]+( |$)/))
            return false;
        push(verify.recovered,fresh);
        delete st.missing;
        return false;
    }
    return true;
}

// Consume the confirmation scan in this cycle. Never replay old counters,
// and never process a connection already observed in the primary scan.
function recover_sessions(seen,t) {
	// Confirm missing interactive connections before retiring their exact tags.
	let verify={recovered:[]};
	for (let k in keys(conns)) {
		if (seen[k]) { delete conns[k].missing; continue; }
		let st=conns[k];
		if (st.missing == null) st.missing = t;
		if (session_missing(st,verify) || (st.missing!=null && t-st.missing>10)) {
			let tag = conns[k].group_tag || conns[k].auto_tag;
			if (tag) retire_tag(tag);
			delete conns[k];
		}
	}
    if (length(verify.recovered)) recovered_rows+=length(verify.recovered);
    return verify.recovered;
}

// One activity result per saved flow and device. Per-connection identity stays independent.
// Keep timing in RAM while the dashboard is closed. Never change decisions.
let display_sessions = {}, display_flows = [];
// A direct hostname can expire between the first two refills. Remember the
// display identity independently of playback. Never feed it into policy or DNS.
let playing_sockets = {};
// A TLS verdict may accompany an unclassified UDP opening. No address cache:
// use one pair of openings, once, and keep only the UDP lifetime for display.
let video_candidates={}, video_test_labels=null;
function video_openings(t) {
    let text=TEST ? video_test_labels : readfile('/var/run/anyflow-dpi/labels',262145);
    let pairs={};
    if (!text || length(text)>262144 || substr(text,-1)!='\n') return pairs;
    for (let line in split(text,'\n')) {
        if (index(line,':443 ')<0) continue;
        let a=split(line,' '), at=int(a[3]);
        if (at<t-16 || at>t) continue;
        let from=split(a[0],'@');
        if (length(from)!=2) continue;
        let key=from[1]+' '+a[1], p=pairs[key] ??= {};
        if (a[4]=='TCP') {
            if (a[5]=='open' && a[2]=='-' && !p.tcp) {
                p.tcp=from[0]; p.start=at;
            } else if (p.tcp==from[0] && a[2]=='TLS.YouTube' && at>=p.start &&
                       at-p.start<=2 && (length(a)==5 || a[5]=='early')) {
                if (length(a)==5) p.final=true;
            } else p.reject=true;
        } else if (a[4]=='UDP' && a[5]=='open' && a[2]=='-' && !p.udp) {
            p.udp=from[0]; p.opened=at;
        } else p.reject=true; // ambiguous, revoked, or already labeled independently
    }
    return pairs;
}
function video_window(st,t) {
    let up=0,down=0,n=0,replies=0;
    for (let i=length(st.long)-1;i>=0;i--) {
        let h=st.long[i];
        if (t-h[4]>=10) break;
        up+=h[0]; replies+=h[1]; down+=h[2]; n+=h[3];
    }
    return replies>=3 && n>=256 && down>=524288 && down>=8*up && down>=1000*n ? down : 0;
}
function video_display(result,buffered,t) {
    if (!length(video_candidates)) return;
    for (let d in result.decisions) delete video_candidates[d.conn];
    let pairs=null;
    for (let conn,p in video_candidates) {
        let st=conns[conn], c=st?.c;
        if (!cfg.hostname_recognition || !c || st!==p.st || p.gen!=recheck_gen ||
            st.missing!=null || st.check_opening || st.host_id || conn in host_evidence ||
            p.id!=c.ct_id || hosts[c.src]?.mac!=p.mac || t<p.seen || t-p.seen>3*CYCLE ||
            (!p.ready && t-st.first>75) || (p.last!=null && t-p.last>30)) {
            delete video_candidates[conn]; continue;
        }
        p.seen=t;
        if (!p.flow) {
            if (t-st.first<6) continue;
            let f=null;
            for (let candidate in flows) {
                if (!('*.googlevideo.com' in (candidate.hostnames || [])) || !flow_eligible(candidate,c)) continue;
                if (f) { f=null; break; }
                f=candidate;
            }
            if (!f || f.queue!='Buffered video' || t-st.first>9) {
                delete video_candidates[conn]; continue;
            }
            pairs ??= video_openings(t);
            let pair=pairs[c.src+' '+c.dst+':443'];
            if (!pair?.final || pair.reject || pair.udp!=''+c.sport ||
                pair.opened<pair.start || pair.opened-pair.start>2 ||
                pair.opened<int(st.join_since/1000) || pair.opened>st.first) {
                delete video_candidates[conn]; continue;
            }
            p.flow=f.name;
        }
        let f=null;
        for (let candidate in flows) if (candidate.name==p.flow) { f=candidate; break; }
        if (!f || f.queue!='Buffered video' || !flow_eligible(f,c)) {
            delete video_candidates[conn]; continue;
        }
        // Two non-overlapping download windows. A single large response,
        // steady-rate transfer or ACK/keepalive cannot establish playback.
        let h=st.long[-1], bytes=video_window(st,t);
        if (bytes && h && h[4]==t && h[2]>=32768 && h[3]>=16 && h[2]>h[0]*8) {
            if (!p.start) { p.start=t; p.initial=bytes; }
            if (t-p.start<10) p.initial=max(bytes,p.initial);
            if (t-p.start>=20 && (bytes*4<=p.initial*3 || bytes*3>=p.initial*4))
                p.ready=true;
            p.last=t;
        }
        if (!p.ready) continue;
        let k=sprintf('%J',[p.mac,f.name,f.group,f.queue]);
        if (!buffered[k] || p.start<buffered[k].start)
            buffered[k]={start:p.start,device:leases[c.src] || c.src,flow:f};
        push(result.pendingDisplay ??= [],{conn,flow:f.name,group:f.group,queue:f.queue,
            by:'Inferred from YouTube TLS and video traffic',detect_only:true,flowActive:true});
    }
}
// A buffered transfer can be silent longer than the ordinary 10 s row window.
// Keep evidence on this conntrack lifetime only. A replacement ID or opening
// creates a fresh st in the collector, even for a reused address and port.
function buffered_playback(st, f, t) {
    if (st.missing!=null || st.check_opening ||
        (st.c.proto=='TCP' && st.c.state!='ESTABLISHED')) {
        delete st.playback;
        return null;
    }
    let b=st.playback, h=length(st.long) ? st.long[-1] : null;
    if (b && (b.name!=f.name || b.gen!=recheck_gen || b.opening!=st.host_id ||
              t<b.seen || t-b.seen>3*CYCLE ||
              t-b.last>b.grace || (b.id && st.last_ct_id && b.id!=st.last_ct_id))) {
        delete st.playback;
        b=null;
    }
    // Only fresh download data advances playback. Neither the existence of an
    // ASSURED entry nor a trickle of control packets renews the deadline.
    if (h && h[4]==t && h[2]>=32768 && h[3]>=16 && h[2]>h[0] && (!b || b.last!=t)) {
        if (!b) b=st.playback={name:f.name,gen:recheck_gen,id:st.last_ct_id,opening:st.host_id,
            start:t,last:t,seen:t,count:0,bytes:0,grace:12};
        let gap=t-b.last;
        if (gap>=6 && gap<=30) {
            // Follow longer gaps promptly, but shrink slowly through shorter ones.
            b.interval=b.interval ? max(gap,int((2*b.interval+gap+1)/3)) : gap;
            b.grace=min(36,max(12,b.interval+3*CYCLE));
        }
        b.last=t;
        b.count++;
        b.bytes+=h[2];
        // Allow a second distinct large refill or sustained download samples.
        // One isolated download cannot establish an active stream.
        if (h[2]>=262144) {
            if (b.large!=null && t-b.large>=6 && t-b.large<=30) b.ready=true;
            if (b.large==null || t-b.large>=6) b.large=t;
            if (!b.interval) b.grace=30;
        }
        if (b.count>=3 && t-b.start>=6 && b.bytes>=524288) b.ready=true;
        // A series of short initial chunks can precede a full buffer.
        if (b.ready) b.grace=max(30,b.grace);
    }
    if (!b) return null;
    b.seen=t;
    return b.ready ? b : null;
}

// A hostname belongs to the observed connection. Only a later connection
// can reuse it. Repeated confirmations must not move that lower bound.
function remember_confirmed_host(e,flow,t) {
    if (e.flow!=flow || e.confirmed==null || t<e.confirmed ||
        t-e.confirmed>=cfg.reconnect_seconds)
        e.first_confirmed=t;
    e.flow=flow;
    e.confirmed=t;
}

function reconnect_decision(st,c,t) {
    if (!cfg.hostname_recognition || !cfg.reconnect_seconds || !hostname_feed_ok ||
        t<reconnect_blocked_until || st.host_id || c.key in host_evidence) return null;
    let k=reconnect_key(c.src,c.dst,c.proto,c.dport), e=k ? remembered_hosts[k] : null;
    if (!e?.flow || st.first<e.since || e.first_confirmed==null || st.first<e.first_confirmed ||
        t<e.confirmed || t-e.confirmed>=cfg.reconnect_seconds ||
        (e.conflict!=null && t-e.conflict<cfg.reconnect_seconds)) return null;
    let f=hostname_flow({hostname:e.name},c);
    if (!f || f.name!=e.flow || rule_match(st,c)) return null;

    let apply=f.apply, shape=f.shape, provisional=false;
    if (f.queue=='Buffered video') {
        // Share the existing playback evidence. A large first refill may be
        // displayed as likely, but cannot tag traffic or start a shaping hold.
        let b=buffered_playback(st,f,t);
        if (!b) {
            if (st.playback?.large==null) return null;
            provisional=true;
            apply=false;
        }
        // An idle socket may stay visible between refills. Only a fresh
        // qualifying sample may ask for more shaping time.
        shape=shape && b?.last==t;
    }
    return {flow:f.name,group:f.group,queue:f.queue,shape:shape && apply,detect_only:!apply,
            by:'recent hostname',hostname:true,inferred:true,found:{how:'recent-hostname',
            label:'Likely '+f.name+(provisional?' (recent hostname, awaiting playback)':' (recent hostname)'),strength:'inferred',
            parts:[evidence.part(null,e.name+' previously confirmed on this device and '+c.dst+':'+c.dport+' / '+c.proto,'hostname')]}};
}

function update_display_flows(result) {
    if (result.activityDone) return;
    result.activityDone=true;
    let t = result.sampledAt ?? now(), batch = {}, index = {}, buffered = {};
    // Paused flows are excluded at load time. Detect-only still identifies activity.
    for (let f in flows) index[f.name] = f;
    let previous=playing_sockets;
    playing_sockets={};
    for (let d in result.decisions) {
        if (d.conn in previous) delete previous[d.conn];
        if (d.by == 'device group' && !d.monitorFlow) continue;
        let f = index[d.monitorFlow || d.found?.flow || d.flow], st = conns[d.conn];
        if (!f || !st?.c) continue;
        if (f.queue=='Buffered video' && d.flow==f.name &&
            (d.by=='saved hostname' || d.by=='recent hostname')) {
            let b=d.by=='recent hostname' && st.playback?.seen==t ?
                (st.playback.ready ? st.playback : null) : buffered_playback(st,f,t);
            if (d.by=='saved hostname' && st.host?.id && st.c.ct_id &&
                st.missing==null && !st.check_opening &&
                (st.c.proto!='TCP' || st.c.state=='ESTABLISHED'))
                playing_sockets[d.conn]={st, name:f.name, id:st.c.ct_id, gen:recheck_gen,
                    opening:st.host.id, device:hosts[st.c.src]?.mac || st.c.src};
            // A quiet homepage must not inherit the media socket's activity.
            // Before confirmation let Connections use normal traffic thresholds.
            if (b) {
                d.flowActive=true;
                let src=st.c.src, k=sprintf('%J',[hosts[src]?.mac || src,f.name,f.group,f.queue]);
                if (!buffered[k] || b.start<buffered[k].start)
                    buffered[k]={start:b.start,device:leases[src] || src,flow:f};
            }
            continue;
        }
        if (d.by=='recent hostname') continue;
        let ip = st.c.src, device = hosts[ip]?.mac || ip;
        let key = sprintf('%J', [device, f.name, f.group, f.queue]);
        d.activityKey=key;
        let game=st.game;
        // Gameplay has already been validated by the watcher. Never readmit
        // it through a separate volume gate or expire it on a second clock.
        if (game && game.name==f.name && game.seen==t) {
            if (game.active && !game.closed && !st.check_opening) {
                let prior=display_sessions[key];
                if (!prior?.game || prior.socket==d.conn || prior.seen!=t) {
                    display_sessions[key]={game:true,ready:true,start:game.started,seen:t,
                        name:f.name,group:f.group,queue:f.queue,device:leases[ip] || ip,
                        socket:d.conn,first:st.first};
                }
            }
            continue;
        }
        if (!length(st.long)) continue;
        let delta=st.long[length(st.long)-1];
        if (delta[4]!=t || (st.c.proto=='TCP' && st.c.state!='ESTABLISHED')) continue;
        if (!batch[key]) batch[key] = { name:f.name, group:f.group, queue:f.queue, device:leases[ip] || ip,
            bytes:0, packets:0, down:0 };
        let a = batch[key];
        // Require both directions on this same socket, before combining a device's rows.
        if (delta[1] && delta[3] && (f.queue in ['Gaming','Voice','Low latency'] || f.group in ['Gaming','Voice']) &&
            ((d.found?.how == 'endpoint' && d.found.strength == 'certain') ||
             (d.found?.how == 'join-signature' && d.found.strength == 'strong') ||
             (d.found?.score >= 90 && d.found.strength == 'strong'))) {
            a.exchange = max(a.exchange || 0,delta[1]+delta[3]);
            if (st.c.proto=='UDP' && (f.queue=='Voice' || f.queue=='Low latency') &&
                min(delta[1],delta[3])>=8 && delta[1]+delta[3]>=40) a.strong_voice=true;
            if ((st.c.proto=='TCP' && (f.queue=='Gaming' || f.group=='Gaming')) || st.c.proto=='UDP') {
                a.socket = d.conn;
                a.first = st.first;
            }
        }
        a.bytes += delta[0]+delta[2];
        a.down += delta[2];
        a.packets += delta[1]+delta[3];
    }
    for (let key in keys(batch)) {
        let a = batch[key], video = a.queue == 'Buffered video', live = a.queue == 'Video';
        let volume = live ? max(a.bytes-a.down,a.down) : a.down;
        if ((video || live) ? volume < 32768 : (!a.exchange && a.bytes < 1024 && a.packets < 10)) continue;
        let s = display_sessions[key];
        if (s?.game && s.seen==t) continue;
        if (s?.game) s=null;
        let grace = video ? 12 : (a.exchange ? 10 : 6);
        let resumed=s?.ready && a.socket && a.socket==s.socket && a.first==s.first &&
            t-s.last<=s.grace+CYCLE && (a.queue=='Voice' || a.queue=='Low latency');
        if (!s || t < s.last || (t-s.last > s.grace && !resumed))
            s = display_sessions[key] = { start:t, last:t, grace, video, bins:[], name:a.name,
                group:a.group, queue:a.queue, device:a.device };
        if (length(s.bins) && s.last == t) continue;
        s.last = t;
        if (a.exchange) s.grace = 10;
        if (a.strong_voice && !video && !live) s.ready=true;
        if (a.socket) { s.socket=a.socket; s.first=a.first; }
        push(s.bins,[t,volume,a.exchange || 0,a.bytes]);
    }
    let out = [], names = {}, groups_started = {};
    // Carry the original timer through overlapping devices, even with the page closed.
    for (let row in display_flows) {
        names[row.name] = row.flowStart;
        groups_started[row.group] = row.groupStart;
    }
    for (let key in keys(display_sessions)) {
        let s = display_sessions[key], f = index[s.name];
        let peer = s.socket ? conns[s.socket] : null;
        let ended = s.socket && (!peer || peer.first!=s.first ||
            (peer.c.proto=='TCP' && peer.c.state!='ESTABLISHED'));
        if (s.game) {
            // A partial /proc read is verified by the connection watcher.
            if (ended || !f || f.group!=s.group || f.queue!=s.queue ||
                !peer.game?.active || (s.seen!=t && peer.missing==null)) {
                delete display_sessions[key];
                continue;
            }
        } else {
            if (!f || f.group != s.group || f.queue != s.queue || ended || t < s.last || t-s.last > s.grace) {
                delete display_sessions[key];
                continue;
            }
            let horizon = s.video ? 30 : 18;
            while (length(s.bins) && t-s.bins[0][0] > horizon) shift(s.bins);
            if (!s.ready) {
                let age = s.last-s.start, count = length(s.bins), bytes = 0, exchanges = 0, packets = 0, bulk = 0;
                for (let bin in s.bins) {
                    bytes += bin[1];
                    if (bin[2] && t-bin[0]<=8) { exchanges++; packets+=bin[2]; }
                    if (bin[3]>=65536) bulk++;
                }
                if (s.video) s.ready = age>=6 && count>=3 && bytes>=524288;
                else if (s.queue=='Video') s.ready = age>=4 && count>=3;
                else if (s.queue=='Bulk' || s.group=='Downloads') s.ready = age>=2 && bulk>=2;
                else s.ready = (exchanges>=2 && packets>=12) || (exchanges>=3 && packets>=8) ||
                               (age>=10 && count>=6);
                if (!s.ready) continue;
            }
            if (peer?.c?.proto=='TCP') s.grace = 30;
        }
        if (peer?.missing!=null && s.lastDisplay?.conn==s.socket && s.cfg==cfg_gen &&
            s.recheck==recheck_gen && s.first==peer.first && s.lastDisplay.flowActive) {
            push(result.pendingDisplay ??= [], {...s.lastDisplay, pendingConfirmation:true});
        }
        names[s.name] = min(names[s.name] ?? s.start,s.start);
        groups_started[s.group] = min(groups_started[s.group] ?? s.start,s.start);
        push(out,{name:s.name,group:s.group,queue:s.queue,device:s.device,seconds:t-s.start});
    }
    for (let d in result.decisions) {
        let a=d.activityKey ? display_sessions[d.activityKey] : null;
        if (!d.activityKey) continue;
        delete d.activityKey;
        let g=conns[d.conn]?.game;
        d.flowActive=!!a?.ready && (!a.game || (g?.name==a.name && g.active && g.seen==t));
        conns[d.conn].session_active=d.flowActive && a.socket==d.conn;
        if (conns[d.conn].session_active) {
            a.lastDisplay=d; a.cfg=cfg_gen; a.recheck=recheck_gen;
        }
        if (!d.flowActive || d.detect_only || d.label_only || d.flow!=a.name) continue;
        let f=index[a.name];
        if (f?.apply && f.shape && shaping.last==a.group+' ('+a.name+')')
            result.continuing=shaping.last;
    }
    // Display only. Never let inferred playback extend the WAN shaping hold.
    for (let conn,p in previous) {
        let st=conns[conn], f=index[p.name];
        if (!cfg.hostname_recognition || !st?.c || st!==p.st || p.gen!=recheck_gen ||
            st.missing!=null || st.check_opening || (st.c.proto=='TCP' && st.c.state!='ESTABLISHED') ||
            st.c.ct_id!=p.id || st.host_id!=p.opening || conn in host_evidence ||
            f?.queue!='Buffered video' || (hosts[st.c.src]?.mac || st.c.src)!=p.device)
            continue;
        let b=buffered_playback(st,f,t);
        playing_sockets[conn]=p;
        if (b || (length(st.long) && t-st.long[-1][4]<10))
            push(result.pendingDisplay ??= [],{conn,flow:f.name,group:f.group,queue:f.queue,
                by:'Earlier hostname on this connection',detect_only:true,flowActive:!!b});
        if (!b) continue;
        let k=sprintf('%J',[p.device,f.name,f.group,f.queue]);
        if (!buffered[k] || b.start<buffered[k].start)
            buffered[k]={start:b.start,device:leases[st.c.src] || st.c.src,flow:f};
    }
    video_display(result,buffered,t);
    for (let key in keys(buffered)) {
        let b=buffered[key], f=b.flow;
        if (display_sessions[key]?.ready) continue;
        names[f.name]=min(names[f.name] ?? b.start,b.start);
        groups_started[f.group]=min(groups_started[f.group] ?? b.start,b.start);
        push(out,{name:f.name,group:f.group,queue:f.queue,device:b.device,seconds:t-b.start});
    }
    for (let row in out) {
        row.flowStart = names[row.name];
        row.groupStart = groups_started[row.group];
        row.flowSeconds = t-row.flowStart;
        row.groupSeconds = t-row.groupStart;
    }
    display_flows = out;
}

// Local comparison only. This module never writes policy or learned signatures.
let sj_index={}, sj_generation=-1, sj_shapes={};
function sj_shape(sig) {
    let p=join_parse(sig);
    if (!p || !length(p.open) || substr(p.open[0],0,1)!='u' || length(p.open)>6) return null;
    for (let m in p.markers) if (m in ['tcp','stun','ipdisc','wg']) return null;
    let v={u:[],d:[],m:p.markers};
    for (let token in p.open) {
        if (!match(token,/^[ud][0-9]{1,5}$/)) return null;
        if (!length(v.d) && length(v.u)==3 && substr(token,0,1)=='u') v.burst=true;
        push(v[substr(token,0,1)],int(substr(token,1)));
    }
    if (!length(v.d)) return null;
    v.key=v.u[0]+'/'+v.d[0];
    return v;
}
function sj_add(idx,k,item) {
    if (idx[k]===false) return;
    let bucket=idx[k] ??= [];
    if (length(bucket)>=12) idx[k]=false;
    else push(bucket,item);
}
// One variable position, bounded by observed sizes. No inferred labels feed this.
function sj_profiles(bucket) {
    let groups_by_shape={};
    for (let row in bucket) {
        let a=row.a;
        if (a.burst || length(a.u)!=3 || length(a.d)!=3 ||
            index(a.m,'uc16')<0 || index(a.m,'dz16')<0) continue;
        let k=sprintf('%J',[row.f.name,a.m]);
        let g=groups_by_shape[k] ??= {first:row,seen:{},lo:[...a.u,...a.d],hi:[...a.u,...a.d]};
        let sizes=[...a.u,...a.d];
        g.seen[join(',',sizes)]=true;
        for (let i,n in sizes) { g.lo[i]=min(g.lo[i],n); g.hi[i]=max(g.hi[i],n); }
    }
    for (let k,g in groups_by_shape) {
        let varying=0;
        for (let i,n in g.lo) if (n!=g.hi[i]) varying++;
        if (length(g.seen)>=3 && varying==1) g.first.range={lo:g.lo,hi:g.hi};
    }
}
function sj_stable(r,b) {
    if (!r || length(b.u)<3 || length(b.d)<3) return false;
    for (let i,n in [...slice(b.u,0,3),...slice(b.d,0,3)])
        if (n<r.lo[i] || n>r.hi[i]) return false;
    return true;
}
function sj_build() {
    sj_index={}; sj_shapes={};
    for (let f in flows) for (let sig in f.saved_joins || []) {
        if (index(f.disabled || [],sig)>=0) continue;
        let a=sj_shape(sig);
        if (!a) continue;
        if (a.burst) sj_add(sj_index,'burst/'+a.d[0],{f,a});
        else sj_add(sj_index,a.key,{f,a});
    }
    for (let k,bucket in sj_index) if (bucket && length(bucket)>=3) sj_profiles(bucket);
    sj_generation=match_generation;
}
function sj_direction(a,b) {
    if (min(length(a.u),length(a.d))<2) return false;
    for (let side in ['u','d'])
        for (let i=0;i<length(a[side]);i++)
            if (a[side][i]!==b[side][i]) return false;
    return true;
}
// Shadow-only burst filter. Three exact sizes with multiplicity, then one
// near size. Compare the two unmatched lengths symmetrically, with a 16 B cap.
function sj_burst(a,b) {
    if (!a.burst || !b.burst || length(a.u)<4 || length(b.u)<4 || a.d[0]!=b.d[0]) return false;
    let seen={}, delta=0, extra=null;
    for (let i=0;i<4;i++) {
        let n=a.u[i];
        seen[n]=(seen[n] || 0)+1;
        delta+=n-b.u[i];
    }
    for (let i=0;i<4;i++) {
        let n=b.u[i];
        if (seen[n]>0) seen[n]--;
        else if (extra!=null) return false;
        else extra=n;
    }
    if (extra==null) return true;
    let smaller=min(extra,extra+delta);
    return smaller>0 && abs(delta)<=16 && 8*abs(delta)<=smaller;
}

// The watcher already produced sig from this exact opening. Retain its markers.
// A saved signature still goes through sj_shape() during indexing.
function sj_observed(sig,eye,count) {
    let p=join_parse(sig);
    if (!p || count<4 || eye.pkts[0]?.[0]!='u') return null;
    for (let m in p.markers) if (m in ['tcp','stun','ipdisc','wg']) return null;
    let b={u:[],d:[],m:p.markers};
    for(let i=0;i<count;i++) {
        let q=eye.pkts[i];
        if (type(q)!='array' || !(q[0] in ['u','d']) ||
            type(q[2])!='int' || q[2]<0 || q[2]>65535) return null;
        push(b[q[0]],q[2]);
        if(i==3 && !length(b.d)) b.burst=true;
    }
    if (!length(b.d)) return null;
    b.key=b.u[0]+'/'+b.d[0];
    return b;
}

function sj_markers(a,b) {
    let strong=false;
    for (let m in a.m) {
        if (m in ['rtp','rtcp']) continue;
        if (index(b.m,m)<0) return -1;
        if (m in ['uc16','dz16']) strong=true;
    }
    return strong ? 1 : 0;
}
// Reuse the observer's device-scoped cache. Never use a hint to break ties.
function sj_dns(st,c,t,h) {
    if (!cfg.hostname_recognition || !cfg.reconnect_seconds || !hostname_feed_ok ||
        t<reconnect_blocked_until || h || st.host_id || c.key in host_evidence) return null;
    let k=reconnect_key(c.src,c.dst,c.proto,c.dport), e=k ? remembered_hosts[k] : null;
    if (!e?.sj_dns || !e.name || st.first<e.since || t<e.seen ||
        t-e.seen>=min(cfg.reconnect_seconds,15) || k in conflicting_endpoints ||
        (e.conflict!=null && t-e.conflict<cfg.reconnect_seconds)) return null;
    return e.name;
}
// Cache packet comparisons only. Never share client restrictions, DNS or decisions.
function sj_candidates(sig,eye,count) {
    if (count<=6 && sig in sj_shapes) return sj_shapes[sig];
    // Fast negative for unmarked openings. Include the reply-only burst
    // index even when the first upload size has changed.
    if (index(sig,' m=')<0) {
        let reply=0;
        while (reply<count && eye.pkts[reply][0]=='u') reply++;
        if (!reply || reply==count) return null;
        let n=eye.pkts[reply][2];
        if (!((eye.pkts[0][2]+'/'+n) in sj_index) &&
            !(reply>=4 && ('burst/'+n) in sj_index)) return [];
    }
    let b=sj_observed(sig,eye,count);
    if (!b) return null;
    let rows=[];
    let buckets=[sj_index[b.key]];
    if (b.burst) push(buckets,sj_index['burst/'+b.d[0]]);
    if (index(buckets,false)>=0) return null;
    for (let bucket in buckets) for (let row in bucket || []) {
        let f=row.f,a=row.a;
        let exact=a.burst ? sj_burst(a,b) : sj_direction(a,b);
        if (!exact && !sj_stable(row.range,b)) continue;
        let mark=sj_markers(a,b);
        push(rows,{f,a,mark,exact});
    }
    if (count<=6 && length(rows) && length(sj_shapes)<128) sj_shapes[sig]=rows;
    return rows;
}
function shadow_check(st,c,sig,eye,t,h) {
    if (c.proto!='UDP' || st.decided || t-st.first>30 || eye.ended!=null) return null;
    let dns=sj_dns(st,c,t,h);
    let count=min(length(eye.pkts),8), last=st.shadow;
    if (last && last.gen==match_generation && last.hosts==hosts_gen && last.first==eye.first &&
        last.sig==sig && last.count==count &&
        (count<7 || (last.u7==eye.pkts[6][0] && last.n7==eye.pkts[6][2])) &&
        (count<8 || (last.u8==eye.pkts[7][0] && last.n8==eye.pkts[7][2])) && last.id==c.ct_id && last.dns==dns && last.host==h?.hostname && last.source==h?.hostname_source) return last;
    delete st.shadow;
    if (sj_generation!=match_generation) sj_build();
    let rows=sj_candidates(sig,eye,count);
    if (!rows) return null;
    let result={gen:match_generation,hosts:hosts_gen,first:eye.first,sig,count,id:c.ct_id,dns,dnsAgrees:false,host:h?.hostname,source:h?.hostname_source,supported:false,name:null,kind:'unknown'};
    if (count>=7) { result.u7=eye.pkts[6][0]; result.n7=eye.pkts[6][2]; }
    if (count>=8) { result.u8=eye.pkts[7][0]; result.n8=eye.pkts[7][2]; }
    for (let row in rows) {
        let f=row.f,a=row.a,mark=row.mark,exact=row.exact;
        if (!flow_eligible(f,c) || needs_voice_activity(f,c) || (!QUEUE_SET[f.queue] && f.queue!='Best effort')) continue;
        if (mark<0 || (h?.hostname_source=='sni' && length(f.hostnames) &&
            !length(filter(f.hostnames,p=>hostname_matches(h.hostname,p))))) {
            if (!result.name) result.kind='contradiction';
            continue;
        }
        if (result.name && result.name!=f.name) {
            result.name=null; result.dnsAgrees=false; result.supported=false; result.kind='conflict'; st.shadow=result; return result;
        }
        if (mark>0 && !a.burst && length(a.u)+length(a.d)>=6) result.supported=true;
        if (dns && length(f.hostnames)) {
            if (!length(filter(f.hostnames,p=>hostname_matches(dns,p)))) {
                result.name=null; result.supported=false; result.kind='dns-conflict';
                result.dnsAgrees=false; st.shadow=result; return result;
            }
            result.dnsAgrees=true;
        }
        result.name=f.name;
        if (exact || result.kind!='direction') result.kind=a.burst?'burst':(exact?'direction':'stable');
    }
    st.shadow=result;
    return result;
}

// One-day, RAM-only shadow comparison. No endpoint identifiers leave the watcher.
const SJ_DIR='/var/run/anyflowqos-join-review/';
let sj_on=false, sj_until=0, sj_events=[], sj_batch=[], sj_seq=0;
let sj_stats={scans:0,checks:0,exact:0,ambiguous:0,candidates:0,conflicts:0,skipped:0,errors:0};
function sj_begin() {
    sj_batch=[];
    let t=time(), stamp=stat(SJ_DIR+'enabled')?.mtime;
    sj_on=stamp!=null && t>=stamp && t-stamp<86400;
    if (sj_on) { sj_until=stamp+86400; sj_stats.scans++; }
    else if (sj_until) {
        sj_events=[]; sj_until=0; sj_index={}; sj_generation=-1; sj_shapes={};
        unlink(SJ_DIR+'report.json');
    }
}
function sj_review(st,c,sig,eye,t,h,jf,ambiguous) {
    if (jf) {
        delete st.shadow;
        if (ambiguous) sj_stats.ambiguous++;
        else sj_stats.exact++;
        if (length(sj_batch)<64) push(sj_batch,{key:c.key,kind:ambiguous?'ambiguous':'exact',name:ambiguous?null:jf.name});
        else sj_stats.skipped++;
        return;
    }
    if (!eye || eye.first<st.join_since || eye.pkts?.[0]?.[0]!='u') { delete st.shadow; return; }
    let previous=st.shadow;
    let suggestion=shadow_check(st,c,sig,eye,t,h);
    if (previous===suggestion) return;
    sj_stats.checks++;
    if (!suggestion?.name && !(suggestion?.kind in ['conflict','dns-conflict','contradiction'])) return;
    if (suggestion.name) sj_stats.candidates++;
    else sj_stats.conflicts++;
    if (length(sj_batch)<64) push(sj_batch,{key:c.key,kind:suggestion.kind,name:suggestion.name,
        structural:suggestion.supported,dns:suggestion.dnsAgrees});
    else sj_stats.skipped++;
}
function sj_report(r) {
    if (!sj_on) return;
    let t=time(), live={};
    if (length(sj_batch)) for (let d in r.decisions) live[d.conn]=d;
    for (let item in sj_batch) {
        let d=live[item.key];
        push(sj_events,{seq:++sj_seq,at:t,kind:item.kind,name:item.name,structural:item.structural,
            dns:item.dns,actual:d?.flow,method:d?.by,detectOnly:d?.detect_only});
    }
    sj_batch=[];
    if (length(sj_events)>64) sj_events=slice(sj_events,length(sj_events)-64);
    let path=SJ_DIR+'report.json';
    if (!writefile(path+'.new',sprintf('%J',{at:t,until:sj_until,firstpkt:!!cfg.firstpkt,
        signatures:join_count,stats:sj_stats,events:sj_events})) || !rename(path+'.new',path)) sj_stats.errors++;
}

let field_cache=null, field_checked=false;
function support_discovery(st,c,t) {
    let d=st.decided;
    if(!d || d.pot!='join signature' || d.deep || !c.ct_id || !int(c.ct_id) || !d.saved_signature || !d.found)return;
    let fl=flows_by_name[d.flow], data=fl?.field_refs?.[d.saved_signature];
    if(!data || index(fl.joins,d.saved_signature)<0)return;
    if(!field_checked){
        field_checked=true;
        let path='/var/run/anyflow-dpi/fields.json', info=stat(path);
        if(info && info.size<=131072 && info.mtime>=t-15 && stat('/var/run/anyflow-dpi/running')){
            try { field_cache=json(readfile(path,131073)); } catch(e) { field_cache=null; }
        }
    }
    let row=field_cache?.[c.ct_id+'/'+c.proto+'/'+c.src+':'+c.sport+'>'+c.dst+':'+c.dport];
    if(supports(data,row,d.saved_signature,st.join_since,t*1000)){
        evidence.support(d.found,'NFLOG confirmed the saved Discovery payload pattern');
        d.deep=true;
    }
}

// Conntrack IP bytes. Never use the rolling throughput fields as counters.
function add_transfer(c,d) {
    if (!device_delta || c.network!='WAN' || (!d[0] && !d[2])) return;
    let name=leases[c.src] || c.src;
    if (!(name in device_delta)) {
        if (length(device_delta)>=48) { device_overflow=true; return; }
        device_delta[name]=[0,0];
    }
    device_delta[name][0]+=max(0,d[2]);
    device_delta[name][1]+=max(0,d[0]);
}
function cycle(lines, check_openings) {
    field_checked=false;field_cache=null;
    let adir='/var/run/anyflow-dpi/', feedback=!TEST && stat(adir+'adaptive-active') && stat(adir+'running'), confirmed=[];
    let acknowledge=function(st,c,t){
        if(!feedback || !c.ct_id || c.v6 || t-st.first>5 || length(confirmed)>=128)return;
        push(confirmed,sprintf('%d %s %d %s %d %s %d',t*1000,c.ct_id,c.proto=='UDP'?17:6,c.src,c.sport,c.dst,c.dport));
    };
    try { sj_begin(); } catch(e) { sj_on=false; sj_stats.errors++; }
    let dc={};
	device_delta=hist_prev ? {} : null;
    device_overflow=false;
    let t = now(), seen = {}, decisions = [], active_shape = null, elements = [];
	// The opening can precede the first sighting by a polling interval. On
	// startup allow existing connections to recover from the live Eye buffer.
	let join_since = last_snapshot != null && last_snapshot <= t ? last_snapshot * 1000 : 0;
	last_snapshot = t;
    try { applications.poll(adir,t,hosts); } catch(e) { applications.reset(); }
	host_evidence = cfg.hostname_recognition ? read_hostnames(t) : {};
	if (history_enabled && !cfg.hostname_recognition) hostname_history.clear();
	history_enabled=cfg.hostname_recognition;
    observe_reconnect_hosts(t);
	let collect_lan = !TEST && want_rows(), next_lan = {};
	let tagging = cfg.mode == 'active' && cfg.qos && cfg.tag !== false && !stat('/tmp/anyflowqos-conflict');
	let aggregate=cfg.bulk && cfg.bulk_parallel && cfg.bulk_kbps>0;
    let rows=aggregate ? map(lines,parse_line) : lines;
    let membership=aggregate ? parallel_services(rows,t) : {};
    let processed=0;
    let primary=length(rows), retry=null;
    for (let pos=0; ; pos++) {
        if (pos==primary) retry=recover_sessions(seen,t);
        if (pos>=primary && pos-primary>=length(retry)) break;
        if(check_openings && (++processed % 128)==0) check_openings();
        let c=pos<primary ? (aggregate ? rows[pos] : parse_line(rows[pos])) : retry[pos-primary];
		if (!c) continue;
		if (c.network == 'LAN' || c.display_only) {
			if (collect_lan && !next_lan[c.key]) {
				let st = lan_rows[c.key];
                // A six-second sample may expire between packets. Allow one
                // scan with fresh counters but leave Original DSCP unknown.
                if (c.display_only && st && st.c.ct_id && c.ct_id && st.c.ct_id!=c.ct_id) st=null;
                if (c.display_only && !(c.key in originalDSCP) &&
                    (!st || st.gap || c.c[1]<st.c.c[1] || c.c[3]<st.c.c[3])) continue;
				if (!st || c.c[1] < st.c.c[1] || c.c[3] < st.c.c[3]) st = { first: t, long: [], c };
				trim_samples(st,t);
				let prev = st.c.c, up = c.c[1] - prev[1], down = c.c[3] - prev[3];
				if (up || down) push(st.long, [c.c[0]-prev[0]+14*up, up, c.c[2]-prev[2]+14*down, down, t]);
				if (length(st.long) > LONG) shift(st.long);
				if (c.display_only) st.gap=!(c.key in originalDSCP);
                st.c = c; next_lan[c.key] = st;
			}
			continue;
		}
		if (seen[c.key]) continue;  // A repeated row is not a second observation.
		seen[c.key] = true;
		let st = conns[c.key];
		let h = host_evidence[c.key];
		let replacement = replacement_opening(st, c, join_since, t);
        // Compare IDs only within the same original tuple. A /proc recovery
        // lacks an ID and must not erase the last verified one.
        if (st?.last_ct_id && c.ct_id && st.last_ct_id!=c.ct_id) {
            ct_replacements++;
            replacement ??= join_since;
        }
		// Some accounting clients zero conntrack counters on read. Only
        // bridge adjacent matching identities with no evidence of a new opening.
        let fell=st && (c.c[1]<st.last[1] || c.c[3]<st.last[3] ||
                        c.c[0]<st.last[0] || c.c[2]<st.last[2]);
        if (fell && replacement==null && c.ct_id && st.c.ct_id==c.ct_id &&
            st.missing==null && !st.check_opening && st.c.mark==c.mark &&
            (c.proto=='UDP' || (st.c.state=='ESTABLISHED' && c.state=='ESTABLISHED'))) {
            st.last=c.c;  // zero this uncertain interval, never invent traffic
            fell=false;
        }
        if (!st || replacement != null || fell) {
            if (!st && device_delta && pos<primary) add_transfer(c,c.c);
			// The observer and conntrack are sampled independently. A counter reset
			// can precede the snapshot carrying the new opening on this same tuple.
			let blocked = st?.host_id;
			if (st?.group_tag) retire_group_tag(st);
			if (st?.auto_tag) release_auto(st);
			conns[c.key] = { hist:[], long:[], last:c.c, last_ct_id:c.ct_id, first:t, join_since:replacement ?? join_since, decided:null, c,
			                 host_id:h?.id, blocked_host_id:blocked };
            if (!st && c.proto=='UDP' && c.dport==443 && c.ct_id && !c.v6 && join_since &&
                cfg.hostname_recognition && !h && valid_mac(hosts[c.src]?.mac) &&
                length(video_candidates)<32 && (TEST || stat('/var/run/anyflow-dpi/running')))
                video_candidates[c.key]={st:conns[c.key],id:c.ct_id,mac:hosts[c.src].mac,gen:recheck_gen,seen:t};
			if (st && c.dport==443) conns[c.key].dpiReset=true;
            // A verdict can already be available at the first conntrack poll.
            st=conns[c.key];
            if (!h?.native && (!length(cfg.apps) || !applications.identify(st,c,t))) continue;
		}
		if (h && h.id == st.blocked_host_id) h=null;
		if (h) st.host_id=h.id;
		if (c.ct_id) st.last_ct_id=c.ct_id;
		st.c = c;
		if (c.network=='WAN' && (c.proto=='UDP' || c.proto=='TCP') && (pair_enabled() || st.packetIdentity))
			observe_protocol(st,c,load_joinbuf());
		let d = c.c === st.last || (c.c[0] == st.last[0] && c.c[1] == st.last[1] &&
            c.c[2] == st.last[2] && c.c[3] == st.last[3]) ? IDLE_DELTA :
            [c.c[0] - st.last[0], c.c[1] - st.last[1], c.c[2] - st.last[2], c.c[3] - st.last[3], CYCLE];
		trim_samples(st,t);
		st.last = c.c; push(st.hist, d); if (length(st.hist) > WINDOW) shift(st.hist);
		if (device_delta && d!==IDLE_DELTA) add_transfer(c,d);
        if (d[1] || d[3]) { push(st.long, [d[0] + 14 * d[1], d[1], d[2] + 14 * d[3], d[3], t]); if (length(st.long) > LONG) shift(st.long); }
		// The 10 s window is needed for UDP (auto-prioritize) and for a re-check; idle TCP skips it (0.9.64.65).
		// 0.9.64.67: TCP also needs it for the Downloads rule: a TCP connection auto put in Downloads (so it can be
		// released), one already timing as heavy, or one moving over a fifth of the Downloads rate this cycle. Slow
		// and idle TCP is skipped, so many idle connections cost nothing.
		refresh_saved_decision(st, c);
		let service=membership[c.key];
        let parallel=service && service.count>=cfg.bulk_connections && service.kbps>cfg.bulk_kbps ? service : null;
        let tcp_bulk = c.proto == 'TCP' && cfg.bulk && bulk_protocol(c) && (parallel || st.decided?.auto ||
			(cfg.bulk_kbps > 0 && (st.heavy_since != null || max(d[0], d[2]) * 8 / CYCLE / 1000 > cfg.bulk_kbps / 5)));
		let busy = !st.check_opening && d[1] + d[3] > 0;
		let host_changed = h?.hostname != st.host?.hostname || h?.hostname_source != st.host?.hostname_source;
		st.host=h;
		let device = device_group(c.src), mac = hosts[c.src]?.mac;
        let direct=applications.identify(st,c,t);
        let local_app=applications.observe_native(st,c,h,t,hosts,direct);
        let native_rule=local_app ? cfg.apps[applications.app_key(local_app)] : null;
        let app_id=native_rule ? local_app : direct;
        let app_flow=native_rule || (direct ? cfg.apps[applications.app_key(direct)] : null);
		if (device && cfg.locked_macs?.[mac]) {
			// Keep connection counters and app evidence. Retire prior policy state
			// even when this device joined the group mid-connection.
			retire_group_tag(st);
			release_auto(st);
			st.sm_gen = null; st.sm = null; st.recheck_gen = null; st.near = null;
			st.host_cfg = null; st.host_match = null; st.member_mac = mac;
			st.auto_votes = 0; st.heavy_since = null; st.sample_at = t;
			let decision = device_decision(c, device, mac);
			if (busy && device.shape) active_shape = decision.group + ' (all device traffic)';
			push(decisions, decision);
			continue;
		}
		let s=null;
		if (h && (host_changed || st.host_cfg != cfg_gen || st.host_devices != hosts_gen)) {
			st.host_match = hostname_flow(h,c); st.host_cfg = cfg_gen; st.host_devices = hosts_gen;
		}
		let hf = h ? st.host_match : null;
		if (st.decided?.hostname && (!hf || hf.name!=st.decided.flow || host_changed)) {
			retire_group_tag(st); st.decided=null; st.recheck_gen=null;
		}
		// Saved endpoint (already marked by the static sets): only counts for "Only while needed" and the device link.
		// Saved endpoints only change with the config or the device list: checked once per connection and change.
		if (st.sm_gen !== cfg_gen + '/' + hosts_gen) { st.sm_gen = cfg_gen + '/' + hosts_gen; st.sm = static_match(c, 'endpoint'); st.observed = !!static_match(c, 'server'); }
		let membership_changed = mac != st.member_mac;
		st.member_mac = mac;
		let rule = device ? rule_match(st, c) : null;
		let fe = st.sm, f = fe ? fe[0] : null;
		// An applied static rule overrides a MAC default in nft. A detection-only match leaves the device policy in effect.
		if (device && !f?.apply && rule?.[0]?.apply) {
			let rf = rule[0];
			retire_group_tag(st);
			if (st.auto_tag || st.decided?.auto) release_auto(st);
			if (busy && rf.shape) active_shape = rf.group + ' (' + rf.name + ')';
			push(decisions, {conn:c.key, flow:rf.name, group:rf.group, queue:groups[rf.group].route.effective,
			                 by:'server rule', found:rule_found(st, rule)});
			continue;
		}
		if (f && (!device || f.apply)) {
            acknowledge(st,c,t);
			retire_group_tag(st);
			if (st.auto_tag) release_auto(st);
			let game=game_session(st,c,d,t,f.name,f.group,f.queue,'endpoint');

			if (busy && (!game || game.renew)) { recent[recent_key(f.name, c)] = t; if (f.shape && f.apply) active_shape = f.group + ' (' + f.name + ')'; }
			if (st.sfound_gen !== st.sm_gen) { st.sfound_gen = st.sm_gen; st.sfound = evidence.endpoint(f, fe[1]); }
			push(decisions, { conn: c.key, flow: f.name, group:f.group, queue: cfg.has_defaults ? groups[f.group]?.route?.effective : f.queue, by: f.apply ? 'saved endpoint' : 'saved endpoint - detect only', detect_only: !f.apply, found: st.sfound });
			continue;
		}
		// A recognized connection stays recognized for its lifetime (like the page's retained identities).
		if (st.decided && !st.decided.auto && (!eligible(st.decided.group,c) ||
            (cfg.port_limits?.[st.decided.flow] && !port_allowed(cfg.port_limits[st.decided.flow], c.proto, c.dport)))) {
            retire_group_tag(st);
            st.decided = null;
            st.recheck_gen = null;
        }
		if (st.shadow && (st.decided || t-st.first>30 || st.shadow.gen!=match_generation)) delete st.shadow;
        let young = (c.proto == 'UDP' || c.proto == 'TCP') && t - st.first <= 30;   // 0.9.64.96: TCP join signatures
		let candidate = null;
		if (st.decided?.auto) {
			let allowed = st.decided.queue == 'Bulk' ? cfg.bulk && bulk_protocol(c) && (!st.decided.parallel || cfg.bulk_parallel) && cfg.bulk_kbps && scope_allows(c, cfg.bulk_filter)
				: cfg.auto && !quic_web(c) && scope_allows(c, cfg.game_filter);
			if (device || !allowed || rule_match(st,c)?.[0]?.apply) { release_auto(st); st.auto_votes = 0; st.heavy_since = null; }
		}
		if (!device && !c.v6 && (cfg.auto || cfg.bulk) && (c.proto == 'UDP' || tcp_bulk) && (!st.decided || st.decided.auto))
			candidate = auto_candidate(c, st, d, t, parallel);
		else {
			st.sample_at = t;
			st.heavy_since = null;
			if (device) st.auto_votes = 0;
		}
		// A lane change must also reach established flows beyond the initial recognition window.
        let moved = candidate && st.decided?.auto && candidate.queue != st.decided.queue && st.decided.queue != 'Bulk';
        if (moved) st.decided = null;
        let was_auto = st.decided && st.decided.auto;
		// Re-check backoff (0.9.64.64): every cycle during a connection's first minute. After that an unmatched one is
		// re-checked every RECHECK_SLOW s, and one auto-prioritize placed is left alone; both are checked again right
		// away after a settings save (a new flow, server or signature).
		// 0.9.64.69: for a minute after a save, an open connection auto-prioritize has just qualified is checked that
		// same cycle, like a new connection. Before, a game already running when auto-prioritize was turned on waited
		// for the next 30 s re-check (its samples only start after the save).
		let scored=st.decided?.pot=='cross-server score' ? flows_by_name[st.decided.flow] : null;
        let quiet=false;
        if(scored && guarded(scored,c)){
            if(maintain_pace(st,scored,c,d,t))quiet=false;
            else if(t-(st.decided.last_good ?? st.decided.matched_at ?? t)>=(st.decided.stream?6:16)){
                retire_group_tag(st);
                st.decided=null; st.recheck_gen=null; st.near=null;
            }else quiet=true;
        }
        let age = t - st.first, fresh = tcp_wake(st,c,d,t) || activity_wake(st,c,d,t) || membership_changed || host_changed || st.recheck_gen !== recheck_gen;
		let after_save = candidate && recheck_saved_at != null && t - recheck_saved_at <= RECHECK_FAST;
		// A fresh third vote on an old socket should not wait for the slow
		// profile scan. Four consecutive votes need no extra scan.
		let qualified = candidate && (candidate.queue == 'Bulk' || st.auto_votes != 15);
        // One pass on apply, even after the 30-second discovery window.
        // No retained behavioral match is discarded just because settings changed.
        let review_opening = st.recheck_gen !== recheck_gen && cfg.firstpkt && join_count &&
            (!st.decided || st.decided.auto || st.decided.pot == 'cross-server score') &&
            (c.proto == 'UDP' || (c.proto == 'TCP' && c.state == 'ESTABLISHED'));
        if (review_opening || (!st.decided ? (moved || age <= RECHECK_FAST || fresh || after_save || qualified || t - (st.checked || 0) >= RECHECK_SLOW) : (was_auto && (age <= RECHECK_FAST || fresh)))) {
			st.checked = t; st.recheck_gen = recheck_gen;
			// Defer statistics until explicit, hostname and signature checks have failed.
			let best = null, second = null;
			if (hf && (!st.decided || st.decided.auto)) {
				st.decided={flow:hf.name, group:hf.group, queue:hf.queue, shape:hf.shape && hf.apply, detect_only:!hf.apply,
					by:'saved hostname', hostname:true, found:{how:'hostname',label:'Saved hostname',strength:h.hostname_source=='sni'?'strong':'good',parts:[evidence.part(null,h.hostname,'hostname')]}};
			}
			// Saved endpoints and hostname decisions keep precedence.
            let jf = null, jsig = null, ambiguous = false;
            let replacing = st.decided?.pot == 'cross-server score';
            if ((cfg.firstpkt && young && (!st.decided || st.decided.auto)) ||
                (review_opening && (!st.decided || st.decided.auto || replacing))) {
                let sig = join_count ? join_lookup(c) : null, k = sig ? join_key(sig) : null;
                let activity=st.packetIdentity?.activityJoin, ak=activity ? activity_key(activity) : null;
                for(let e in (ak ? join_index[ak] : null) || []) {
                    let fl=e.fl;
                    if(fl==jf || !flow_eligible(fl,c) || (!QUEUE_SET[fl.queue] && fl.queue!='Best effort'))continue;
                    if(jf){ambiguous=true; break;}
                    jf=fl; jsig=[activity,e.sig];
                }
				for (let e in (k != null ? join_index[k] : null) || []) {
					let fl = e.fl;
					if (fl == jf || needs_voice_activity(fl,c) || !flow_eligible(fl, c) || (!QUEUE_SET[fl.queue] && fl.queue != 'Best effort')) continue;
					if (!confirmed_join(e,c,sig)) continue;
					if (jf) { ambiguous = true; break; }
					jf = fl; jsig = [sig, e.sig];
                }
                if (!jf && !ambiguous && !replacing && young && sig && direction_keys[k] && c.proto=='UDP') {
                    let eye=joinbuf?.conns?.[c.src+':'+c.sport+'>'+c.dst+':'+c.dport];
                    let p7=eye?.pkts?.[6];
                    let same=eye && eye.first>=st.join_since && (!eye.ctId || !c.ct_id || eye.ctId==c.ct_id);
                    let extra=same && eye.pkts[5]?.[1]<=1500 &&
                        directional_game(c,sig,k,p7 && p7[0]=='u' && p7[1]<=1500 ? p7[2] : null);
                    if (extra) { jf=extra.fl; jsig=[sig,extra.sig]; }
                }
                if (sj_on && !replacing && young && sig && c.proto=='UDP') {
                    try {
                        let eye=joinbuf?.conns?.[c.src+':'+c.sport+'>'+c.dst+':'+c.dport];
                        sj_review(st,c,sig,eye,t,h,jf,ambiguous);
                    } catch(e) { delete st.shadow; sj_stats.errors++; }
                } else if (st.shadow) delete st.shadow;
			}
			// A prefix match can identify a new socket, but must not evict
            // an established decision. Require the entire saved opening.
            if (jf && !ambiguous && (!replacing || (jf.apply && jsig[0] == jsig[1]))) {
                if (replacing) {
                    retire_group_tag(st);
                    st.potted = false; st.ofound_for = null; st.near = null;
                    if (st.decided.flow != jf.name) delete st.game;
                }
                st.decided = { flow: jf.name, group: jf.group, queue: jf.queue, shape: jf.shape && jf.apply, detect_only: !jf.apply,
				               by: 'join signature' + (jf.apply ? '' : ' - detect only'), found: evidence.join_sig(jf, jsig[0], jsig[1]),
				               pot: 'join signature', saved_signature: jsig[1], pot_sig: jsig[0] };
            }
			else if ((!st.decided || st.decided.auto) && (cfg.follow || st.observed) &&
                     !WEB_PORTS[''+c.dport] && score_models[c.proto] && d[1]+d[3]>0) {
                s=sample(st);
                let viable=interactive(s,c.proto) || (c.proto=='UDP' && min(d[1],d[3])>=10 && d[1]+d[3]>=40);
                let compact=length(score_models[c.proto])>4;
                let ctx=viable?score_context(c):null,stream=null,conflict=false;
                if(viable)for(let fl in score_models[c.proto]) {
                    if (!flow_eligible(fl,c)) continue;
					if (!QUEUE_SET[fl.queue] && fl.queue != 'Best effort') continue;
					if(c.proto=='UDP' && fl.streams){
                        if((cfg.follow || fl.model.UDP.observed[ctx.addr]) && fl.streams[c.dst]){
                            let v=stream_score(fl,c,st.hist);
                            if(v){if(stream)conflict=true;stream=v;}
                        }
                        continue;
                    }
                    let r = score(fl, c, s, d, ctx, compact,st.hist);
					if (!r) continue;
					r.flow = fl;
					if (!best || r.score > best.score) { second = best; best = r; } else if (!second || r.score > second.score) second = r;
				}
				if(compact && best && best.score>0){
                    for(let item in [best,second])if(item && item.score>0){
                        let details=score(item.flow,c,s,d,ctx,false,st.hist);
                        item.parts=details.parts; item.why=details.why;
                    }
                }
                // Never displace a qualifying standard match or resolve a tie by order.
                if(stream && !conflict && !ambiguous && !st.decided && (!best || best.score<RECOGNIZE_AT)){
                    second=best;best=stream;
                }
                if (best && confident_score(best.score,second?.score || 0))
					st.decided = { flow: best.flow.name, group: best.flow.group, queue: best.flow.queue, shape: best.flow.shape && best.flow.apply, detect_only: !best.flow.apply,
					               by: 'recognized ' + best.score + ' (' + best.why + ')' + (best.flow.apply ? '' : ' - detect only'),
					               found: evidence.flow_match(best, second, RECOGNIZE_AT, LEAD_NEEDED),
					               pot: 'cross-server score', stream:best.stream, score_revision: best.flow.model[c.proto].revision, pot_score: best.score };
			}
			if (!st.decided) {
				let q = candidate?.queue;
				if (q && !rule_match(st,c)?.[0]?.apply) st.decided = { flow: 'Auto-prioritized', queue: q, shape: cfg.auto_shape && q != 'Bulk' && q != 'Best effort', by: candidate.by || (candidate.parallel ? 'parallel transfer (' + candidate.parallel.count + ' connections, ' + int(candidate.parallel.kbps/1000) + ' Mbps combined)' : q == 'Bulk' ? 'auto (over the transfer rate for ' + (cfg.bulk_enter || BULK_SUSTAIN) + ' s)' : 'auto (' + (cfg.auto_destination || 'automatic') + ' â†’ ' + q + ')'), auto: true, parallel: !!candidate.parallel,
				                      found: candidate.found || evidence.auto(q, candidate.stats, cfg, c.proto,candidate.parallel) };
			}
			// Not identified: keep the closest saved flow and its points, so the page can show why not.
			st.near = !st.decided && best && best.score > 0 ? evidence.near(best, second, RECOGNIZE_AT, LEAD_NEEDED) : null;
		}
		// Explicit endpoint, server, hostname, signature and locked-device choices win.
        // Bind this decision only to this tuple, never the CDN address or a sibling.
        let app_decision=null;
        if (app_flow && flow_eligible(app_flow,c) && (!st.decided || st.decided.auto) &&
            !rule_match(st,c)?.[0]?.apply && (app_flow.apply || !st.decided)) {
            if (st.decided?.auto) release_auto(st);
            app_decision={flow:app_flow.name, group:app_flow.group, queue:app_flow.queue,
                shape:app_flow.shape && app_flow.apply, detect_only:!app_flow.apply,
                hostname:!!c.v6,
                by:(native_rule?'AnyFlow Brain SNI':'nDPI')+' · '+app_id,
                matched_at:native_rule?st.native_seen.at:st.direct_app.at};
        }
        if (device && (!app_decision || app_decision.detect_only) && (!st.decided || st.decided.detect_only || (c.v6 && !st.decided.hostname))) {
			retire_group_tag(st);
			let decision = device_decision(c, device, mac);
			// Keep passive recognition separate from the applied device decision.
			if (f && !f.apply) {
                decision.monitorFlow = f.name;
                game_session(st,c,d,t,f.name,f.group,f.queue,'endpoint');
            }
			else if (rule && !rule[0].apply) decision.monitorFlow = rule[0].name;
			else if (st.decided?.detect_only) decision.monitorFlow = st.decided.flow;
			if (busy && device.shape) active_shape = decision.group + ' (all device traffic)';
			push(decisions, decision);
			continue;
		}
        if(young && st.decided?.saved_signature){acknowledge(st,c,t);support_discovery(st,c,t);}
        let dd=app_decision || st.decided;
        if (dd && !dd.auto && dd.matched_at == null) dd.matched_at=t;
        if (!app_decision && dd?.hostname && h && busy && cfg.reconnect_seconds) {
            let k=reconnect_key(c.src,c.dst,c.proto,c.dport), e=k ? remembered_hosts[k] : null;
            if (e && e.name==h.hostname && h.id!=st.blocked_host_id) remember_confirmed_host(e,dd.flow,t);
        }
        if (!dd && !device) dd=reconnect_decision(st,c,t);
        if (!dd) {
            retire_group_tag(st);
			let rh = rule_match(st, c);
			if (rh) push(decisions, { conn: c.key, flow: rh[0].name, queue: rh[0].queue, by: 'server rule' + (rh[0].apply ? '' : ' - detect only'),
			                          detect_only: !rh[0].apply, found: rule_found(st, rh), label_only: true });
		}
		if (dd) {
			let game=dd.auto ? null : game_session(st,c,d,t,dd.flow,dd.group,dd.queue,dd.pot);

			if (busy && !quiet && (!game || game.renew)) { if (!dd.auto && !dd.inferred && dd.pot != 'cross-server score') recent[recent_key(dd.flow, c)] = t; if (dd.shape) active_shape = dd.auto ? 'auto-prioritized (' + c.dst + ':' + c.dport + ')' : dd.group + ' (' + dd.flow + ')'; }   // auto counts when auto_shape is on
			push(decisions, { conn: c.key, flow: dd.flow, group:dd.group, queue: cfg.has_defaults && !dd.auto ? groups[dd.group]?.route?.effective : dd.queue, by: dd.by, ...(dd.drift_runs>=2?{recordingHint:true}:{}), matchedAt:dd.matched_at, detect_only: dd.detect_only == true, found: shown_found(st, c, dd) });
			if (dd.pot && !st.potted) { st.potted = true; note_potential(dd, c); }
			let routed_group = (cfg.engine == 'custom' || cfg.has_defaults) && !dd.auto && groups[dd.group];
			let pre = !tagging || dd.detect_only ? null : dd.hostname ? groups[dd.group]?.route?.prefix : c.v6 ? null : routed_group ? routed_group.route.prefix : QUEUE_SET[dd.queue];
			if (game && (game.closed || (c.proto=='UDP' && !game.active && (game.last!=null || t-game.opened>10)))) pre=null;
			let direct_be = routed_group?.route?.primary == 'Best effort';
			if (routed_group && (!eligible(dd.group, c) || (!device && direct_be))) pre = null;
			let previous_tag = st.group_tag || st.auto_tag;
			st.auto_tag = null; st.group_tag = null;
			st.live_key = null;
			if (pre) {
				let el, set;
				if (dd.auto && dd.queue=='Bulk') {
                    set='auto_bulk4';
                    el=join(' . ',[c.src,c.dst,lc(c.proto),c.sport,c.dport]);
                } else if (dd.auto) {
                    set = 'gp_' + pre + '_conn4';
                    el = join(' . ', [c.src,c.dst,lc(c.proto),c.sport,c.dport]);
                } else if (dd.hostname) {
					let scoped=direct_be || groups[dd.group].members!=null;
					set='hn_'+pre+(scoped?'_mac':'_conn')+(c.v6?'6':'4')+'_'+lc(c.proto);
					el=(scoped ? hosts[c.src].mac+' . ' : '')+c.src+' . '+c.dst+' . '+c.sport+' . '+c.dport;
				} else if (routed_group && (cfg.has_defaults || routed_group.route.effective != routed_group.route.primary)) {
					let scoped = direct_be || routed_group.members != null;
					set = 'gp_' + pre + (scoped ? '_mac4_' + lc(c.proto) : '_conn4');
					el = (scoped ? hosts[c.src].mac + ' . ' : '') + c.src + ' . ' + c.dst +
					     (scoped ? '' : ' . ' + lc(c.proto)) + ' . ' + c.sport + ' . ' + c.dport;
				} else {
					// A sibling socket can share both IPs and the server port.
					// Keep the client port for detected flows and Auto alike.
					let scoped = dd.group && groups[dd.group] && groups[dd.group].members != null;
					set = pre + (scoped ? '_macflow4_' + lc(c.proto) : '_flow4');
					el = (scoped ? hosts[c.src].mac + ' . ' : '') + c.src + ' . ' + c.dst +
					     (scoped ? '' : ' . ' + lc(c.proto)) + ' . ' + c.sport + ' . ' + c.dport;
				}
				st.live_key = set + ' ' + el;
                if (cfg.follow && cfg.firstpkt && cfg.engine=='custom' && dd.by=='join signature' &&
                    lc(dd.flow||'')=='discord' && routed_group?.route?.effective=='Voice' &&
                    routed_group.route.primary=='Voice' && !dd.auto && !dd.detect_only)
                    dc_track(dc, st, c, mac, busy, t);

				if (dd.auto) st.auto_tag = [set, el];
				else st.group_tag = [set, el];
				if (!pushed[set + ' ' + el] || t - pushed[set + ' ' + el] >= LIVE_REFRESH) { push(elements, [set, el]); pushed[set + ' ' + el] = t; }
			}
			if (previous_tag) {
				let old_key = join(' ', previous_tag);
				if (old_key != st.live_key) retire_tag(previous_tag);
			}
		}
	}
	// A conntrack dump can also skip one live tuple. Preserve only
    // a previously sampled display row still present in the WAN map.
    // No invented traffic delta, no promotion to classification.
    if (collect_lan) for (let key, st in lan_rows) {
        if (!st.c.display_only || st.gap || next_lan[key] || seen[key] || !(key in originalDSCP)) continue;
        st.gap=true;
        next_lan[key]=st;
    }
    lan_rows = next_lan;
	pcache = pcache_next; pcache_next = {};
	for (let key in recent) if (t - recent[key] > LINK_SECONDS) delete recent[key];
	for (let k in keys(pushed)) if (t - pushed[k] > 300) delete pushed[k];
	// "Only while needed": keep CAKE at the configured rates while a shaping flow is active, plus hold.
    try { applications.flush(t); } catch(e) {}
    let activity={decisions,sampledAt:t};
    try { update_display_flows(activity); }
    catch (e) { display_sessions={}; display_flows=[]; activity.continuing=null; }
    let want = true, reason = 'always';
	if (cfg.mode != 'active') { want = false; reason = 'monitor only: nothing touches traffic'; }
	else if (!cfg.qos) { want = false; reason = 'QoS is unticked: not shaping'; }
	else if (cfg.when == 'mark') { want = false; reason = 'mark only: tagging, no shaping'; }
	else if (!cfg.shape_up && !cfg.shape_down) { want = false; reason = 'both directions are uncapped'; }
	else if (cfg.when == 'active') {
		if (active_shape) { shaping.quiet_since = null; shaping.last = active_shape; reason = 'active: ' + active_shape; }
		else {
			if (shaping.quiet_since == null) shaping.quiet_since = t;
			// Hold only after something that turns shaping on was really active since the watcher started; at boot
			// (nothing seen yet) shaping goes off at once instead of holding for nothing.
			let left = shaping.last ? cfg.hold - (t - shaping.quiet_since) : 0;
			let what = shaping.last ? split(shaping.last, ' (')[0] : 'the last prioritized flow';
			want = left > 0; reason = want ? 'holding ' + left + ' s after ' + what + ' went quiet' : 'nothing that turns shaping on is active';
            // An already active session can bridge the gap within this hold.
            // Only qualifying traffic above can renew the actual WAN deadline.
            if (want && shaping.on && activity.continuing) reason='active: '+activity.continuing;
		}
	}
	let change = shaping.on == null || want != shaping.on;
	shaping.on = want; shaping.reason = reason;
	let removals = [];
	if (length(pending_remove)) {
		// Several local source ports can share one nft element. Keep it while another connection uses it.
		let unused = {};
		for (let k, entry in pending_remove) {
			if (t >= entry.until) delete pending_remove[k];
			else unused[k] = entry.tag;
		}
		for (let key in conns) if (conns[key].live_key) delete unused[conns[key].live_key];
		removals = values(unused);
	}
	if(feedback && length(confirmed)){
        let payload=join('\n',confirmed)+'\n';
        if(writefile(adir+'confirmed.new',payload)==length(payload))rename(adir+'confirmed.new',adir+'confirmed');
    }
    return { activityDone:true, elements, removals, decisions,
        displayDecisions:activity.pendingDisplay ? [...decisions,...activity.pendingDisplay] : decisions, change, dc, sampledAt:t };
}


// Connection rows in the PC bridge's format, written only while a page asks for them (rpcd "rows" touches the
// want-file). Sizes are frame bytes (+14 B per packet), like the PC collector.
function load_leases() {
	hosts = lan_hosts(cfg.lans); hosts_gen++;
	cfg.local6 = [];
	if (cfg.has_defaults) for (let line in split(readfile('/proc/net/if_inet6') || '', '\n')) {
		let w = split(trim(line), /[ \t]+/);
		if (length(w) != 6 || length(w[0]) != 32) continue;
		let bytes = [];
		for (let i = 0; i < 32; i += 2) push(bytes, int(substr(w[0], i, 2), 16));
		push(cfg.local6, {bytes, bits:w[5] in cfg.lans ? int(w[2], 16) : 128});
	}
	if (cfg.hostname_recognition || cfg.has_defaults) for (let dev in cfg.lans) {
		if (!valid_device(dev)) continue;
		let cmd=popen('ip -6 neigh show dev '+dev,'r');
		if (!cmd) continue;
		for (let line in split(cmd.read('all') || '', '\n')) {
			let m=match(line,/^([0-9a-f:]+) lladdr ([0-9a-f:]+) (REACHABLE|STALE|DELAY|PROBE|PERMANENT)/);
			if (m && valid_mac(m[2])) hosts[address_text(m[1])]={mac:m[2],ip:m[1]};
		}
		cmd.close();
	}
    leases = {};
    for (let ip in keys(hosts)) leases[ip] = hosts[ip].name || ip;
}
// 0.9.64.65: connections with no traffic in the last 10 s are only counted per device (a full house keeps thousands of
// idle keep-alives open), and at most ROWS_MAX active rows get detailed histories per cycle.
// Two-second watcher cycle. No persistent storage and no separate sampler.
let graph_mask=-1, mini_points=[];
function graph_viewers() {
    let t=time(), mask=0, data=readfile('/tmp/anyflowqos-graph-viewers');
    if (data) try {
        for (let id,v in json(data)) if (v[0]>t && v[0]<=t+110) mask=mask|v[1];
    } catch(e) {}
    if (mask==graph_mask) return;
    graph_mask=mask;
    if (!(mask & 1)) {
        mini_points=[];
        unlink('/tmp/anyflowqos-mini.json');
    }
    if (!(mask & 2)) {
        traffic_start=null; device_ring=[]; device_delta=null; hist_prev=null; hist_short=[]; hist_long=[]; minute_acc=null;
        unlink('/tmp/anyflowqos-history.json');
        unlink('/tmp/anyflowqos-wan-short.json');
        unlink('/tmp/anyflowqos-want-history');
    }
    let marker='/tmp/anyflowqos-graph-probes';
    if (mask & 4) writefile(marker,'1');
    else if (stat(marker) || stat('/tmp/anyflowqos-autorate/probes.0')) {
        unlink(marker);
        for(let i=0;i<64;i++) unlink('/tmp/anyflowqos-autorate/probes.'+i);
    }
}
function record_mini(visible,by,t) {
    let count=0,low=0;
    for (let item in visible) {
        let c=item.st.c,d=by[item.key];
        if (c.network=='LAN' || d?.flowActive===false) continue;
        count++;
        if (d?.detectOnly) continue;
        let q=d?.queue;
        if (!d) {
            let mark=int(c.mark);
            if (!(mark & 128)) continue;
            let ds=mark & 63;
            q=ds==44?'Gaming':ds in [46,32,40,48,56]?'Voice':null;
        }
        if (!match(q||'',/^(Gaming|Game lane|Voice|Low latency)\b/)) continue;
        if (cfg.engine=='custom' && cfg.auto_lanes?.[q]===false) continue;
        low++;
    }
    push(mini_points,[t,count,low]);
    while (length(mini_points)>32 || t-mini_points[0][0]>60) shift(mini_points);
    let path='/tmp/anyflowqos-mini.json';
    if(writefile(path+'.new',sprintf('%J',mini_points))) rename(path+'.new',path);
}

const ROWS_MAX = 400;
function rows_json(decided_by, full) {
    let t=now(), out=[], idle=0, idle_dev={}, devices={}, hidden=0, visible=[];
    // Decide which rows fit before constructing owners, replay windows or JSON.
    for (let table in [conns,lan_rows]) for (let key in keys(table)) {
        let st=table[key], c=st.c;
        if (!c) continue;
        let last=st.long[-1], dev=leases[c.src] || c.src;
        if ((!last || t-last[4]>=10) && !(decided_by[key]?.flowActive &&
            (st.game?.active || st.session_active || video_candidates[key]?.ready || (st.playback?.ready &&
             st.playback.name==decided_by[key].flow && t-st.playback.seen<=CYCLE)))) {
            if (c.network=='LAN' || (c.proto=='TCP' && c.state=='ESTABLISHED')) {
                idle++; idle_dev[dev]=(idle_dev[dev] || 0)+1;
            }
            continue;
        }
        devices[dev]=true;
        push(visible,{key,st,dev});
    }
    if (length(visible)>ROWS_MAX) {
        for (let item in visible) {
            let st=item.st, bytes=0;
            for (let i=length(st.long)-1; i>=0; i--) {
                let sample=st.long[i];
                if (t-sample[4]>=10) break;
                bytes+=sample[0]+sample[2];
            }
            item.busy=bytes;
            item.priority=st.c.network!='LAN' && !!active_priority(decided_by[item.key]);
        }
        hidden=length(visible)-ROWS_MAX;
        visible=slice(sort(visible,(x,y)=>x.priority==y.priority ?
            y.busy-x.busy : (x.priority ? -1 : 1)),0,ROWS_MAX);
    }
    if (graph_mask & 1) record_mini(visible,decided_by,t);
    if (!full) return;
    for (let item in visible) {
        let key=item.key, st=item.st, dev=item.dev, c=st.c;
		let two = 0, act = 0;
		let base = {
			network: c.network, name: dev, device: dev, deviceMac: hosts[c.src] ? hosts[c.src].mac : null, source: 'router', protocol: c.proto, local: c.src + ':' + c.sport, remote: c.dst + ':' + c.dport,
			ip: c.dst, port: c.dport, tcpStream: 'router:' + st.first + ':' + key, conntrackState: c.state, mark: '' + c.mark
		};
		if (c.network=='WAN' && key in originalDSCP) base.originalDscp=originalDSCP[key];
        if (c.network=='WAN' && c.wire) {
            if (c.wire in wanDSCP) st.wanSample={at:t,code:wanDSCP[c.wire],wire:c.wire,id:c.ct_id};
            let sample=st.wanSample;
            if (sample && sample.wire==c.wire && sample.id==c.ct_id && t>=sample.at && t-sample.at<6)
                base.originalDscpDown=sample.code;
        }
		annotate_host(base,st.host);
		if (st.packetIdentity && (!base.catalogApplication || base.catalogApplication==st.packetIdentity.app))
			base.pairApplication=st.packetIdentity.app;
		if (base.pairApplication && st.packetIdentity.activityJoin) base.activityJoin=st.packetIdentity.activityJoin;
		let totals = {};
		// The 10/30/60/300 s counters in one pass over the history (was one pass per window).
		let t10 = [0, 0, 0, 0], t30 = [0, 0, 0, 0], t60 = [0, 0, 0, 0], t300 = [0, 0, 0, 0];
		for (let h in st.long) {
			let age = t - h[4];
			if (age >= 300) continue;
			let a = h[0], b = h[1], c2 = h[2], d2 = h[3];
			t300[0] += a; t300[1] += b; t300[2] += c2; t300[3] += d2;
			if (age >= 60) continue;
			t60[0] += a; t60[1] += b; t60[2] += c2; t60[3] += d2;
			if (age >= 30) continue;
			t30[0] += a; t30[1] += b; t30[2] += c2; t30[3] += d2;
			if (age >= 10) continue;
			if (traffic_start!=null && h[4]>traffic_start && c.network=='WAN') {
                if (!base.transfer) base.transfer=[];
                push(base.transfer,[h[4],max(0,c2-14*d2),max(0,a-14*b)]);
            }
            act++; if (b && d2) two++;
			t10[0] += a; t10[1] += b; t10[2] += c2; t10[3] += d2;
		}
		totals = { '10': t10, '30': t30, '60': t60, '300': t300 };
		base.status = act ? 'Observed traffic' : 'Idle';
		base.totals = totals;
		base.dscp = null;
		base.span = min(10, max(1, t - st.first));
		base.twoWaySeconds = min(10, two * CYCLE);
		base.activeSeconds = min(10, act * CYCLE);
		if (c.network == 'LAN') { push(out, base); continue; }
		// Owner name per connection, looked up again after a settings load or every 5 min (a worldwide lookup reads the
		// owner file; most rows repeat every 2 s).
		let og = cfg_gen + '/' + int(t / 300);
		if (st.own_g !== og) { st.own = display_owner(c.dst); st.own_g = og; }
		let o = st.own;
		if (o) base.owner = { asn: o.asn, org: o.org || ('AS' + o.asn), shared: o.shared };
		if (c.proto == 'UDP') {
			let win = [], u10 = totals['10'];
			for (let h in st.long) if (t - h[4] <= 120) {
				let um = h[1] ? int(h[0] / h[1]) : null, dm = h[3] ? int(h[2] / h[3]) : null;
				push(win, [h[4], um, dm, (h[1] + h[3]) ? int((h[0] + h[2]) / (h[1] + h[3])) : null,
				           um != null && um <= 500 ? h[1] : 0, h[1], dm != null && dm <= 500 ? h[3] : 0, h[3]]);
			}
			base.sizeReplay = { version: 2, source: 'router-conntrack', windows: win,
			                    latest: [u10[1] ? int(u10[0] / u10[1]) : null, u10[3] ? int(u10[2] / u10[3]) : null] };
		} else if (base.twoWaySeconds >= 7) {
			let w = [];
			for (let start in [t - 20, t - 10]) {
				let chunk = filter(st.long, h => h[4] > start && h[4] <= start + 10), ub = 0, up = 0, db = 0, dp = 0, both = 0;
				for (let h in chunk) { ub += h[0]; up += h[1]; db += h[2]; dp += h[3]; if (h[1] && h[3]) both++; }
				if (both * CYCLE >= 7 && up && dp) push(w, [int(ub / up * 10) / 10, int(db / dp * 10) / 10, up / 10, dp / 10]);
			}
			base.recentWindows = w;
		}
		if (decided_by[key]) base.routerDecision = decided_by[key];
		else if (st.near) base.routerNear = st.near;
		push(out, base);
	}
	let clock = {};
    if (stat('/var/run/anyflow-dpi/running')) {
        let times = {}, since = {};
        for (let i,r in out) {
            if (r.network != 'WAN' || !(r.protocol in ['TCP','UDP'])) continue;
            let st = conns[lc(r.protocol)+' '+r.local+' '+r.remote];
            if (!st || !st.join_since) continue;
            if (r.port==443 && !st.dpiReset && !st.check_opening) {
                let prev=int(st.join_since/1000);
                // Poll processing and whole-second clocks can turn a
                // two-second sleep into a three-second interval. Never
                // extend the acceptable opening age beyond one cycle.
                if (prev>=st.first-CYCLE-1 && prev<st.first)
                    since[''+i]=max(prev,st.first-CYCLE);
            }
            if (!joinbuf?.conns) continue;
            let e = (r.protocol=='TCP'?joinbuf.tcpCollisions?.[r.local+'>'+r.remote]:null) || joinbuf.conns[r.local+'>'+r.remote];
            if (!e || e.ended != null || (e.p || 'UDP') != r.protocol ||
                type(e.first) != 'int' || e.first < st.join_since) continue;
            let first = int(e.first/1000);
            // A later opening invalidates only a display badge, even when the
            // stock policy has not established a new lifetime on this tuple.
            if (first > st.first || (!st.check_opening && first < st.first && first >= st.first-CYCLE))
                times[''+i] = first;
        }
        if (length(keys(times))) clock.dpiOpenings = times;
        if (length(keys(since))) clock.dpiSince = since;
    }
    writefile('/tmp/anyflowqos-rows.json.new', sprintf('%J', { time: time(), ...clock, generation: started, traffic:slice(device_ring,max(0,length(device_ring)-4)), activeFlows:display_flows, rows: out, devices: length(keys(devices)),
		idle: { count: idle, devices: idle_dev }, hidden }));
	rename('/tmp/anyflowqos-rows.json.new', '/tmp/anyflowqos-rows.json');
}


// History preserves its four original tier columns per direction. Hybrid Game is appended separately.
function history_counters(q) {
	if (!q) return null;
	let bytes;
	if (q.engine == 'hybrid') {   // Hybrid, or Custom (HFSC or HTB) with the same five lanes
		let slots = { '1:15':0, '1:13':1, '1:14':2, '1:12':3, '1:11':4, '1:16':5 };
		bytes = [0, 0, 0, 0, 0, 0];
		for (let t in q.tins) if (t.lane in slots) bytes[slots[t.lane]] = t.sent_bytes;
	} else {
		if (length(q.tins) != 4) return null;
		bytes = map(q.tins, t => t.sent_bytes);
		push(bytes, 0, 0);
	}
	return { handle: q.handle, kind: q.kind, queues: q.queues, bytes };
}
function kernel_lanes(up, down, scheduler) {
	let present = {};
	let ids = {Gaming:'1:11',Voice:'1:12',Video:'1:14','Buffered video':'1:16',Bulk:'1:15'};
	for (let q in [up, down]) {
		if (!q || q.kind != scheduler || q.handle != '1:' || q.engine != 'hybrid') return null;
		let found = {};
		for (let t in q.tins) found[t.lane] = true;
		if (!found['1:13']) return null;
		for (let name, id in ids) present[name] = present[name] !== false && !!found[id];
	}
	return present;
}
function owns_custom(dev, direction) {
	if (!valid_device(dev)) return false;
	let idx = trim(readfile('/sys/class/net/' + dev + '/ifindex') || '');
	if (!match(idx, /^[0-9]+$/)) return false;
	let tag = split(trim(readfile('/tmp/anyflowqos-tree-' + dev) || ''), ' ');
	if (tag[0] != idx || index(tag[1] || '', 'custom-' + cfg.scheduler + '-') != 0) return false;
	let owner = direction == 'up' ? '/tmp/anyflowqos-root-' : '/tmp/anyflowqos-ifb-';
	return trim(readfile(owner + dev) || '') == (direction == 'up' ? idx + ' ' + cfg.scheduler + ' 1:' : idx);
}
function lane_change(up, down) {
	if (cfg.engine != 'custom' || cfg.mode != 'active' || !cfg.qos || cfg.when == 'mark') { route_candidate = null; return null; }
	let lanes = kernel_lanes(up, down, cfg.scheduler);
	if (!lanes) { route_candidate = null; return null; }
	let signature = sprintf('%J', lanes);
	if (signature == sprintf('%J', cfg.confirmed_lanes)) { route_candidate = null; return null; }
	if (route_candidate != signature) { route_candidate = signature; return null; }
	route_candidate = null;
	return lanes;
}
function observe_group_lanes(up, down) {
	let lanes = lane_change(up, down);
	if (!lanes) return;
	if (!match(apply_seq || '', /^[0-9.]+ [0-9]+$/) ||
	    trim(readfile('/tmp/anyflowqos-apply-seq') || '') != apply_seq ||
	    !owns_custom(cfg.wan,'up') || !owns_custom(cfg.ifb,'down') || stat('/tmp/anyflowqos-conflict')) return;
	let pending = '/tmp/anyflowqos-group-lanes.pending';
	if (writefile(pending + '.new', sprintf('%J',lanes)) && rename(pending + '.new', pending) &&
	    system("/etc/init.d/anyflowqos refresh_group_routes '" + apply_seq + "'") == 0)
		cfg.confirmed_lanes = lanes;
}
function record_history() {
	let t = time();
	let recording=!!(graph_mask & 2);
    if (!recording && !advisor_state && !(cfg.engine=='custom' && cfg.mode=='active' && cfg.qos && cfg.when!='mark')) return;
    let down_q = read_cake(cfg.ifb,!!advisor_state), up_q = read_cake(cfg.wan,!!advisor_state);
	if (advisor_state) {
		let ok = !shaping.error && !stat('/tmp/anyflowqos-conflict');
		advisor.sample(advisor_state,t,
			ok && cfg.shape_up && advisor.owned(cfg,cfg.wan,'up') ? up_q : null,
			ok && cfg.shape_down && advisor.owned(cfg,cfg.ifb,'down') ? down_q : null);
		advisor.publish(advisor_state,t);
	}
	observe_group_lanes(up_q, down_q);
	if (!recording) return;
    let rx = int(trim(readfile('/sys/class/net/' + cfg.wan + '/statistics/rx_bytes') || '0'));
	let tx = int(trim(readfile('/sys/class/net/' + cfg.wan + '/statistics/tx_bytes') || '0'));
	let down = history_counters(down_q), up = history_counters(up_q);
	let cur = { t, rx, tx, down, up };
	if (hist_prev && t > hist_prev.t && rx >= hist_prev.rx && tx >= hist_prev.tx) {
		let dt = t - hist_prev.t, k = v => int(v * 8 / dt / 100) / 10;
		let tins = (a, b) => (a && b && a.handle == b.handle && a.kind == b.kind && a.queues == b.queues)
			? map(a.bytes, (v, i) => max(0, v - b.bytes[i])) : [0, 0, 0, 0, 0, 0];
		let pt = [t, k(rx - hist_prev.rx), k(tx - hist_prev.tx), shaping.on ? 1 : 0];
		let dl = tins(down, hist_prev.down), ul = tins(up, hist_prev.up);
		let raw=[...slice(dl,0,4),...slice(ul,0,4),dl[4],ul[4],dl[5],ul[5]];
        for (let v in raw) push(pt,k(v));
        for (let v in raw) push(pt,v);
        // Pre-encode once. The connection feed carries only recent buckets.
        let bucket=sprintf('%J',[t,pt[1],pt[2],pt[3],dt,device_delta || {},device_overflow]);
        if (length(bucket)>2048) bucket=sprintf('%J',[t,pt[1],pt[2],pt[3],dt,{},true]);
        push(device_ring,bucket);
        push(hist_short, pt);
		while (length(hist_short) && t - hist_short[0][0] > 600) shift(hist_short);
		while (length(device_ring)>length(hist_short)) shift(device_ring);
        // Rates are averaged, byte deltas are summed.
		let minute = t - t % 60;
		if (!minute_acc || minute_acc.minute != minute) {
			if (minute_acc && minute_acc.n) push(hist_long, map(minute_acc.sum, (v, i) => i>=16 ? v : i == 0 ? minute_acc.minute : (i == 3 ? (v / minute_acc.n >= 0.5 ? 1 : 0) : int(v / minute_acc.n * 10) / 10)));
			while (length(hist_long) > 1440) shift(hist_long);
			minute_acc = { minute, n: 0, sum: map(pt, () => 0) };
		}
		minute_acc.n++;
		for (let i = 1; i < length(pt); i++) minute_acc.sum[i] += pt[i];
	}
	if (!hist_prev) traffic_start=t;
    hist_prev = cur;
	let path='/tmp/anyflowqos-wan-short.json';
    if(writefile(path+'.new',sprintf('{"time":%d,"short":[%s]}',t,join(',',device_ring)))) rename(path+'.new',path);
    let s2 = stat('/tmp/anyflowqos-want-history');
	if (s2 && time() - s2.mtime < 15) {
		writefile('/tmp/anyflowqos-history.json.new', sprintf('%J', { time: t, cycle: CYCLE,
			columns: ['time', 'down_kbps', 'up_kbps', 'shaping', 'down_bulk', 'down_besteffort', 'down_video', 'down_voice', 'up_bulk', 'up_besteffort', 'up_video', 'up_voice', 'down_game', 'up_game', 'down_buffer', 'up_buffer',
            'bytes_down_bulk','bytes_down_besteffort','bytes_down_video','bytes_down_voice',
            'bytes_up_bulk','bytes_up_besteffort','bytes_up_video','bytes_up_voice',
            'bytes_down_game','bytes_up_game','bytes_down_buffer','bytes_up_buffer'],
			short: hist_short, long: minute_acc?.n ?
                [...slice(hist_long,max(0,length(hist_long)-1439)),map(minute_acc.sum,(v,i)=>
                    i>=16 ? v : i==0 ? minute_acc.minute : i==3 ? (v/minute_acc.n>=0.5 ? 1 : 0) : v/minute_acc.n)] : hist_long }));
		rename('/tmp/anyflowqos-history.json.new', '/tmp/anyflowqos-history.json');
	}
}

// /tmp/anyflowqos-flowsense-on exists while FlowSense keeps the cap on. init.d reads it so a save applies the capped
// rates instead of unlimited, and a restarted watcher adopts it (holding as after a quiet flow) instead of switching
// shaping off on its first cycle, before any connection has a baseline.
const FS_FILE = '/tmp/anyflowqos-flowsense-on';
let fs_noted = null;
function note_flowsense() {
	let on = cfg.when == 'active' && shaping.on === true;
	if (on === fs_noted) return;
	if (on) writefile(FS_FILE, '' + time()); else unlink(FS_FILE);
	fs_noted = on;
}
function apply(result) {
	// Monitor only: read and report, but never touch traffic (no live sets, no CAKE rate changes).
	// Another QoS found (init.d or the check below wrote /tmp/anyflowqos-conflict): same, so we never change their qdiscs.
	let can_apply=cfg.mode=='active' && cfg.qos && !stat('/tmp/anyflowqos-conflict');
	if (!can_apply) { result.elements = []; result.removals = []; result.change = false; }
	if (cfg.when == 'mark') result.change = false;
	if (!cfg.tag) { result.elements = []; result.removals = []; }   // "Tag traffic" unticked: shaping may run, but no tags   // mark only: tags still go out, CAKE is never touched
	if (can_apply && cfg.tag) dc_sync(result.dc, now());
	if (length(result.elements) || length(result.removals)) {
		let script = '';
		// "add" does not restart the timeout of an element that is already in the set, so the 60 s refresh never extended it:
		// a still-active connection (Discord voice) fell out of its queue for up to a minute every 5 min.
		// destroy (no error when absent, nft >= 1.0.8) + add restarts the 300 s timer, in one batch.
		for (let e in result.removals)
			script += 'destroy element inet anyflowqos ' + e[0] + ' { ' + e[1] + ' }\n';
		for (let e in result.elements)
			script += 'destroy element inet anyflowqos ' + e[0] + ' { ' + e[1] + ' }\nadd element inet anyflowqos ' + e[0] + ' { ' + e[1] + ' timeout 300s }\n';
		let p = popen('nft -f - 2>&1', 'w');
		if (p) {
			p.write(script);
			if (p.close() == 0) {
				for (let e in result.removals) { let key = join(' ', e); delete pending_remove[key]; delete pushed[key]; }
			} else {
				for (let e in result.elements) delete pushed[join(' ', e)];
			}
		}
	}
	if (result.change) {
		let up = shaping.on && cfg.shape_up ? cfg.up + 'kbit' : 'unlimited';
		let down = shaping.on && cfg.shape_down ? cfg.down + 'kbit' : 'unlimited';
		// A periodic reassert (not a FlowSense decision) needs no shell when shape.sh last set exactly these rates.
		// shape.sh records them per device; a rebuild or another tool's change removes or rewrites the record.
		if (result.reassert && readfile('/tmp/anyflowqos-rate-' + cfg.wan) == up && readfile('/tmp/anyflowqos-rate-' + cfg.ifb) == down)
			result.change = false;
	}
	if (result.change) {
		let up = shaping.on && cfg.shape_up ? cfg.up + 'kbit' : 'unlimited';
		let down = shaping.on && cfg.shape_down ? cfg.down + 'kbit' : 'unlimited';
		let ok = valid_device(cfg.wan) && valid_device(cfg.ifb) &&
			system('DEV=' + cfg.wan + ' IFB=' + cfg.ifb + ' sh /usr/lib/anyflowqos/shape.sh flow-rate ' + up + ' ' + down + ' >/dev/null 2>&1') == 0;
		if (!ok) {
			if (!shaping.error) system('logger -t anyflowqos "FlowSense rate update failed; retrying both directions"');
			shaping.error = 'Rate update failed. Retrying both directions.';
			shaping.on = null; // one side may have succeeded; the next cycle must reconcile both
			shaping.reason = shaping.error;
		} else {
			delete shaping.error;
			if (shaping.logged != shaping.on) {
				shaping.logged = shaping.on;
				system('logger -t anyflowqos "recognizer: shaping ' + (shaping.on ? 'on' : 'off (unlimited)') + '"');
			}
		}
	}
	if (!TEST && !shaping.error) note_flowsense();
	if (!TEST) supervise_autorate(can_apply && cfg.when != 'mark');
	shaping.autorate = cfg.adaptive ? { running: autorate.running, fallback: autorate.fallback, since: autorate.since } : null;
	let shownDecisions=result.displayDecisions || result.decisions;
    let rec = summary_rows(shownDecisions);
	writefile('/tmp/anyflowqos-state.json', sprintf('%J', { time: time(), shaping, recognized: rec, recoveredRows:recovered_rows, collector:ct_source, collectorFailures:ct_failures, idChanges:ct_replacements }));
	let full_rows=!TEST && want_rows();
    if (!TEST && (full_rows || (graph_mask & 1))) {
		let by = {};
		for (let d in shownDecisions) {
			let f = d.found, shown = f && f.flow ? f : null;   // a server rule shown over the watcher's own decision
			by[d.conn] = { flowActive:d.flowActive, ...(d.pendingConfirmation?{pendingConfirmation:true}:{}), flow: shown ? shown.flow : d.flow, queue: shown ? shown.queue : d.queue, group:shown ? shown.group : d.group, by: d.by, detectOnly: shown ? false : d.detect_only == true, found: f };
            if(d.monitorFlow)by[d.conn].monitorFlow=d.monitorFlow;
		}
        for (let d in shownDecisions) if (d.matchedAt && !d.found?.flow) {
            by[d.conn].matchedAt = d.matchedAt;
            by[d.conn].retained = d.matchedAt < result.sampledAt;
        }
        if (full_rows && !TEST) wanDSCP=wan_tags(true);
        rows_json(by, full_rows);
	}
}

// Health (while global.health is on), every cycle (2 s, so CPU spikes are averaged over 2 s only), RAM only:
//  - always: notable events of the last 1/6/12/24 h (/tmp/anyflowqos-health-events.json). Under 30 s = burst, else sustained;
//  - optional: a detailed recording (one point per 10 s) while /tmp/anyflowqos-health-until is in the future (10/30/60 min).
import * as health from 'anyflowqos.health';
let hprev = null, hopen = {}, hwan = null, hevents = null, hlastpoint = 0, hlastcheck = 0, htemp = [0, 0, null];
// Health: CPU counters from the previous check, open problems, WAN byte baseline, and the rolling event log.
// Internet traffic (Mbps down/up) from the WAN byte counters since the previous check.
function wan_rate(t) {
	let rx = int(trim(readfile('/sys/class/net/' + cfg.wan + '/statistics/rx_bytes') || '0')),
	    tx = int(trim(readfile('/sys/class/net/' + cfg.wan + '/statistics/tx_bytes') || '0'));
	let wan = null;
	if (hwan && t > hwan[0]) wan = [int((rx - hwan[1]) * 8 / (t - hwan[0]) / 1e5) / 10, int((tx - hwan[2]) * 8 / (t - hwan[0]) / 1e5) / 10];
	hwan = [t, rx, tx];
	return wan;
}
// What was going on when a problem started: internet traffic, shaping, and the busiest connections (last 10 s).
function health_context(t, wan) {
	let top = [];
	for (let k in keys(conns)) {
		let st = conns[k], c = st.c;
		if (!c) continue;
		let b = 0;
		// Samples are ordered. trim_samples clears the buffer on clock rollback.
        for (let i=length(st.long)-1; i>=0; i--) {
            let h = st.long[i];
            if (t - h[4] >= 10) break;
            b += h[0] + h[2];
        }
		if (b <= 0) continue;
		let o = display_owner(c.dst);
		push(top, { device: leases[c.src] || c.src, remote: c.dst + ':' + c.dport, proto: c.proto, kbps: b * 8 / 10000, mbps: int(b * 8 / 10 / 1e5) / 10,
		            app: st.decided ? st.decided.flow : (o ? (o.org || 'AS' + o.asn) : null) });
	}
	top = slice(sort(top, (a, b) => b.kbps - a.kbps), 0, 3);
	return { wan: wan, shaping: shaping ? shaping.on : false, top: top };
}
const HEALTH_RULES = { cpu: ['A CPU core is very busy', 85], net: ['Network processing is high on a core', 50],
                       mem: ['Router memory is low', 10], temp: ['The router is running hot', 85] };
function record_health(t) {
	let until = int(trim(readfile('/tmp/anyflowqos-health-until') || '0'));
	if (!cfg.health) {   // switched off: stop everything and free the logs
		if (until > 0 || hevents || stat('/tmp/anyflowqos-health-prev.json')) { writefile('/tmp/anyflowqos-health-until', '0'); system('rm -f /tmp/anyflowqos-health-summary.json /tmp/anyflowqos-health.json /tmp/anyflowqos-health-events.json /tmp/anyflowqos-health-prev.json'); }
		hprev = null; hopen = {}; hevents = null; hwan = null; return;
	}
	// Always on while Health is on: a cheap check every 10 s that keeps only notable events from the last hour.
	let firstCheck = !hevents;
	if (!hevents) { try { hevents = json(readfile('/tmp/anyflowqos-health-events.json') || 'null'); } catch (e) { hevents = null; } }
	if (!hevents) hevents = { events: [] };
	let changed = firstCheck;
    if (firstCheck) {
        let file = stat('/tmp/anyflowqos-health-events.json');
        for (let e in hevents.events) if (!e.end) e.end = max(e.start, file ? file.mtime : t);
    }
    let cleared = int(readfile('/tmp/anyflowqos-health-cleared') || '0');
    let cur = health.cpu_raw(), pct = health.cpu_pct(hprev, cur); hprev = cur;
	let wan = wan_rate(t);
	let busy = 0, net = 0, hotc = 0, hotn = 0, cbusy = null, cnet = null, ncores = length(pct);
	for (let i = 0; i < ncores; i++) {
		let c = pct[i];
		if (c.busy > busy) { busy = c.busy; cbusy = i; }
		if (c.net > net) { net = c.net; cnet = i; }
		if (c.busy >= HEALTH_RULES.cpu[1]) hotc++; if (c.net >= HEALTH_RULES.net[1]) hotn++;
	}
	let m = health.memory(), memp = m.total_kb ? int(1000 * m.available_kb / m.total_kb) / 10 : 100;
	// Temperature sensors are slow to read (~17 ms for all of them) and change slowly: read them every 10 s only.
	if (t - htemp[0] >= 10) { let hot = 0, name = null; for (let s in health.temps()) if (s.c > hot) { hot = s.c; name = s.label; } htemp = [t, hot, name]; }
	let hot = htemp[1], hotname = htemp[2];
	let now = { cpu: busy >= HEALTH_RULES.cpu[1], net: net >= HEALTH_RULES.net[1], mem: memp <= HEALTH_RULES.mem[1], temp: hot >= HEALTH_RULES.temp[1] };
	let value = { cpu: busy, net: net, mem: memp, temp: hot };
	let where = { cpu: cbusy != null ? 'core ' + cbusy : null, net: cnet != null ? 'core ' + cnet : null, mem: null, temp: hotname };
	for (let k in keys(now)) {
		let o = hopen[k];
		if (now[k]) {
			// The busiest connections are looked up only when a problem starts, so quiet periods cost almost nothing.
			if (!o) o = hopen[k] = { since: t, peak: value[k], ev: null, where: where[k], ctx: health_context(t, wan) };
			if (k == 'cpu' && !o.ownerSync) {
                let sync = readfile('/tmp/anyflowqos-owners-update.lock/start');
                if (sync) {
                    o.ownerSync = trim(sync);
                    if (o.ev) { o.ev.ownerSync = o.ownerSync; changed = true; }
                }
            }
            if (k == 'cpu' || k == 'net') { o.cores = max(o.cores || 0, k == 'cpu' ? hotc : hotn); o.ncores = ncores; }
			if (k == 'mem' ? value[k] < o.peak : value[k] > o.peak) { o.peak = value[k]; o.where = where[k] || o.where; }
			if (!o.ev && t - o.since >= 30) {
				o.ev = { kind: k, text: HEALTH_RULES[k][0], start: o.since, end: null, peak: o.peak, where: o.where, sustained: true, ctx: o.ctx, ownerSync:o.ownerSync, cores: o.cores, ncores: o.ncores };
				push(hevents.events, o.ev); changed = true;
			}
			if (o.ev && (o.ev.peak != o.peak || o.ev.cores != o.cores)) { o.ev.peak = o.peak; o.ev.where = o.where; o.ev.cores = o.cores; changed = true; }
		} else if (o) {
			if (o.ev) o.ev.end = t;
			else push(hevents.events, { kind: k, text: HEALTH_RULES[k][0], start: o.since, end: t, peak: o.peak, where: o.where, sustained: false, ctx: o.ctx, ownerSync:o.ownerSync, cores: o.cores, ncores: o.ncores });
			delete hopen[k]; changed = true;
		}
	}
	// Keep problems for the chosen time (1, 6, 12 or 24 hours), at most 200 events (a few hundred bytes each).
	let keep = filter(hevents.events, e => e.start > cleared && (e.end || t) >= t - cfg.health_keep * 3600);
	if (length(keep) != length(hevents.events)) { hevents.events = keep; changed = true; }
	while (length(hevents.events) > 200) { shift(hevents.events); changed = true; }
	if (changed) writefile('/tmp/anyflowqos-health-events.json', sprintf('%J', hevents));
    if (changed || length(keys(hopen))) {
        let latest = 0, newestStart = 0;
        for (let e in hevents.events) { latest = max(latest, e.end || t); newestStart = max(newestStart, e.start); }
        writefile('/tmp/anyflowqos-health-summary.json', sprintf('%J', { latest, newestStart }));
    }
	// Optional detailed recording (Record 10/30/60 minutes): every check is kept as a point while it runs.
	if (until > t && t - hlastpoint >= 10) {
		hlastpoint = t;
		let log = null;
		try { log = json(readfile('/tmp/anyflowqos-health.json') || 'null'); } catch (e) { log = null; }
		if (!log) log = { started: t, points: [] };
		push(log.points, [t, busy, net, memp, hot, shaping && shaping.on ? 1 : 0, wan ? wan[0] : null, wan ? wan[1] : null]);
		while (length(log.points) > 360) shift(log.points);
		writefile('/tmp/anyflowqos-health.json', sprintf('%J', log));
	}
}

// Analyze flow on the router: one selected connection at a time, sampled every cycle (2 s) into RAM while
// /tmp/anyflowqos-observe.json (written by rpcd "observe") asks for it. Counters only, never packet contents:
// bytes (+14 B Ethernet header per packet, like the rows) and packets each way, from the connection's first packet.
// The recording ends at its end time, when the connection closes or is replaced, or after 10 s without packets.
let obs = null;
function record_observation(t) {
	let req = null;
	try { req = json(readfile('/tmp/anyflowqos-observe.json') || 'null'); } catch (e) { req = null; }
	if (!req || type(req.id) != 'string' || type(req.key) != 'string') { obs = null; return; }
	let st = conns[req.key];
	if (!obs || obs.id != req.id) {
		let o = st ? owner_of(st.c.dst) : null;
		obs = { id: req.id, key: req.key, start: req.start, first: st ? st.first : null, prev: st ? st.last : null,
		        bins: [], last_packet: t, stop_reason: st ? null : 'The selected connection is not active.', done: false,
		        owner: o ? { asn: o.asn, org: o.org || ('AS' + o.asn), shared: o.shared } : null };
	}
	if (obs.done) return;
	if (!obs.stop_reason && t < req.end) {
		if (!st || (st.missing != null && t - st.missing >= 4)) obs.stop_reason = 'The selected connection closed.';
		else if (st.first != obs.first) obs.stop_reason = 'The connection changed.';
		else {
			let c = st.last, d = [c[0] - obs.prev[0], c[1] - obs.prev[1], c[2] - obs.prev[2], c[3] - obs.prev[3]];
			// An accounting reset must never create negative training data.
            if (min(d[0],d[1],d[2],d[3])<0) d=[0,0,0,0];
            obs.prev = c;
			push(obs.bins, [t - obs.start, d[0] + 14 * d[1], d[1], d[2] + 14 * d[3], d[3]]);
			if (length(obs.bins) > 330) shift(obs.bins);
			if (d[1] || d[3]) obs.last_packet = t;
			else if (t - obs.last_packet >= 10) obs.stop_reason = 'No packets from the selected connection for 10 seconds.';
		}
	}
	if (obs.stop_reason || t >= req.end) obs.done = true;
	writefile('/tmp/anyflowqos-observe-data.json', sprintf('%J', { id: obs.id, start: obs.start, end: obs.done ? t : null,
		bins: obs.bins, stop_reason: obs.stop_reason, owner: obs.owner, done: obs.done }));
}

// The regular two-second watcher remains the only owner of durable decisions.
// New qualifying openings may bridge just the exact IPv4 UDP tuple until that pass.
const OPEN_FILE='/var/run/anyflowqos-openings.json';
let early_wait={}, early_seen={}, early_scan=0, early_sweep=0;
function wall_ms() {let c=clock();return c[0]*1000+int(c[1]/1000000);}
function early_ms() {let c=clock(true);return c[0]*1000+c[1]/1e6;}
function early_flow(c,sig,u7) {
    let k=join_key(sig),hit=null;
    for(let item in (k?join_index[k]:null)){
        if(needs_voice_activity(item.fl,c) || !flow_eligible(item.fl,c) || !confirmed_join(item,c,sig))continue;
        if(hit && hit.name!=item.fl.name)return false;
        hit=item.fl;
    }
    return hit || directional_game(c,sig,k,u7)?.fl || null;
}
function early_candidate(c,flow) {
    if(!flow?.apply || !low_latency(flow) || !flow_eligible(flow,c))return false;
    let route=groups[flow.group]?.route;
    return route && route.effective==flow.queue && !!route.prefix;
}
function early_behavior(c,elapsed,precheck) {
    if(WEB_PORTS[''+c.dport] || (!cfg.follow && !static_match(c,'server')))return null;
    let s=null;
    if(!precheck){
        if(elapsed<1000 || elapsed>1600 || min(c.c[1],c.c[3])<10)return null;
        s={up_p:c.c[1],dn_p:c.c[3],pps:(c.c[1]+c.c[3])*1000.0/elapsed,
           up_mean:c.c[0]*1.0/c.c[1]+14,dn_mean:c.c[2]*1.0/c.c[3]+14,two_way_s:0};
    }
    let best=null,second=0,ctx=precheck?null:score_context(c);
    for(let f in (precheck?opening_ports[''+c.dport]:score_models.UDP)){
        let m=f.model.UDP;
        if(!m || !flow_eligible(f,c))continue;
        if(precheck){
            if(f.queue=='Gaming' && f.apply && length(f.pacing) && m.ports[''+c.dport] &&
                (m.prefixes[prefix16(c.dst)] || m.owners[''+owner_of(c.dst)?.asn]))return f;
            continue;
        }
        let v=score(f,c,s,null,ctx,true);
        if(!v)continue;
        if(!best || v.score>best.points){second=best?.points||0;best={flow:f,points:v.score};}
        else second=max(second,v.score);
    }
    let f=best?.flow;
    if(!f || f.queue!='Gaming' || !confident_score(best.points,second) ||
       !f.model.UDP.ports[''+c.dport] || !early_candidate(c,f))return null;
    let m=f.model.UDP;
    if(!m.prefixes[prefix16(c.dst)] && !m.owners[''+owner_of(c.dst)?.asn])return null;
    for(let r in f.pacing){
        if(!r.up || !r.down || abs(s.up_mean-r.um)*4>r.um || abs(s.dn_mean-r.dm)*4>r.dm)continue;
        let u=c.c[1]*1000.0/elapsed, d=c.c[3]*1000.0/elapsed;
        if(abs(u-r.up)<=0.35*r.up && abs(d-r.down)<=0.35*r.down)return f;
    }
    return null;
}
function early_block(c) {
    let st=conns[c.key];
    return c.network!='WAN' || c.v6 || c.proto!='UDP' || st?.decided || st?.live_key ||
        st?.host_match || cfg.locked_macs?.[hosts[c.src]?.mac] ||
        static_match(c,'endpoint') || rule_match({},c);
}
function early_notice(batch,ms) {
    if(type(batch)!='object')return;
    let count=0;
    for(let key,e in batch){
        if(++count>32 || type(e?.first)!='int' || type(e.sig)!='string' || length(e.sig)>160 ||
           ms-e.first<0 || ms-e.first>1500 || !match(key,/^[0-9.]{7,15}:[0-9]{1,5}>[0-9.]{7,15}:[0-9]{1,5}$/))continue;
        let a=split(replace(key,'>',':'),':');
        let c={key:'udp '+a[0]+':'+a[1]+' '+a[2]+':'+a[3],src:a[0],dst:a[2],sport:int(a[1]),dport:int(a[3]),proto:'UDP',network:'WAN'};
        if(early_seen[c.key] || !on_lan(c.src) || on_lan(c.dst) || !c.sport || !c.dport ||
           length(early_wait)>=64 || early_block(c))continue;
        delete early_wait[c.key];
        let f=early_flow(c,e.sig,e.u7);
        if(f===false || (f && !early_candidate(c,f))){delete early_wait[c.key];continue;}
        if(!f && !early_behavior(c,0,true))continue;
        let needle=' src='+c.src+' dst='+c.dst+' sport='+c.sport+' dport='+c.dport+' ';
        early_wait[c.key]={sig:e.sig,u7:e.u7,first:e.first,due:f?ms:e.first+1000,needle};
    }
}
// Search the buffer in native code. Parse only the matching line and still
// validate protocol, direction and full tuple. Unusual formatting falls back.
function early_lookup(data,needle) {
    let at=index(data,needle);
    if(at<0)return null;
    let left=max(0,at-128), prefix=substr(data,left,at-left);
    let start=rindex(prefix,'\n')+1;
    if(!start && left)return null;
    let line=split(substr(data,left+start,768),'\n',2)[0];
    if(index(line,'ipv4 ')!=0 || index(line,' udp ')<0)return null;
    return parse(line);
}
function early_requests(ms,fixture) {
    let need={},requests=[];
    if(ms-early_scan<200)return requests;
    for(let k,e in early_wait){
        if(ms-e.first>1600 || ms<e.first)delete early_wait[k];
        else if(ms>=e.due){need[k]=e;delete early_wait[k];}
    }
    if(!length(need))return requests;
    early_scan=ms;
    let data=fixture ?? readfile('/proc/net/nf_conntrack');
    if(!data)return requests;
    let budget=16;
    for(let key,e in need){
        if(--budget<0)break;
        let c=early_lookup(data,e.needle);
        if(!c || c.key!=key || early_block(c))continue;
        if(!c.c[1] || !c.c[3] || c.c[1]+c.c[3]<4)continue;
        let f=early_flow(c,e.sig,e.u7);
        if(f===false)continue;
        let by=f?'signature':'behavior';
        if(!f)f=early_behavior(c,ms-e.first,false);
        if(!early_candidate(c,f))continue;
        let route=groups[f.group].route, scoped=groups[f.group].members!=null;
        let gp=cfg.has_defaults || (cfg.engine=='custom' && route.primary!=route.effective);
        let set=(gp?'gp_':'')+route.prefix+(scoped?(gp?'_mac4_udp':'_macflow4_udp'):(gp?'_conn4':'_flow4'));
        let el=(scoped?hosts[c.src].mac+' . ':'')+c.src+' . '+c.dst+(scoped?'':' . udp')+' . '+c.sport+' . '+c.dport;
        if(pushed[set+' '+el] || length(early_seen)>=128)continue;
        early_seen[c.key]=ms;
        push(requests,{set,el,by,flow:f.name,age:ms-e.first});
    }
    return requests;
}
function early_tick(){
    let ms=wall_ms();
    if(ms-early_sweep>2000){
        for(let k,t in early_seen)if(ms-t>6000)delete early_seen[k];
        early_sweep=ms;
    }
    if(stat(OPEN_FILE)){
        let claim=OPEN_FILE+'.taken';
        if(rename(OPEN_FILE,claim)){
            let raw=readfile(claim);unlink(claim);
            if(raw && length(raw)<16384)early_notice(json(raw),ms);
        }
    }
    if(!length(early_wait) || stat('/tmp/anyflowqos-conflict'))return;
    let requests=early_requests(ms,null);
    if(!length(requests))return;
    let text='';
    for(let r in requests)
        text+='add element inet anyflowqos '+r.set+' { '+r.el+' timeout 6s }\n';
    let p=popen('nft -f - 2>/dev/null','w');
    if(p){p.write(text);p.close();}
}
let early_checked=0;
function early_enabled(){
    if(TEST || !cfg.firstpkt || !cfg.tag || !cfg.qos || cfg.mode!='active' || (!join_count && !length(opening_ports)))return false;
    return true;
}
function early_yield(){
    if(!early_enabled())return;
    let ms=early_ms();
    if(ms-early_checked<50)return;
    early_checked=ms;
    try {early_tick();}catch(e){early_wait={};}
}
function early_sleep(){
    if(!early_enabled()){
        sleep(CYCLE*1000);return;
    }
    let until=early_ms()+CYCLE*1000;
    while(true){
        try {early_tick();}catch(e){early_wait={};}
        let remaining=until-early_ms();
        if(remaining<=0)break;
        sleep(max(1,int(min(50,remaining))));
    }
}

load_config(); load_owners(); load_config(); load_leases();   // owners first, then the model can use them

if (TEST) {
	// Replay a snapshot file: "__SNAP__ <uptime>" blocks of conntrack lines.
	let text = readfile(ARGV[1]) || '', blocks = split(text, '__SNAP__'), out = {};
	for (let b in blocks) {
		let lines = split(b, '\n');
		test_clock = int(+split(lines[0] || '0', ' ')[1] || test_clock + CYCLE);
		let r = cycle(slice(lines, 1));
		for (let d in r.decisions) out[d.conn] = d;
		if (r.change) print('shaping -> ' + (shaping.on ? 'on' : 'off') + ' (' + shaping.reason + ')\n');
	}
	for (let k in sort(keys(out))) {
		let f = out[k].found;
		print(out[k].queue + ' | ' + out[k].flow + ' | ' + k + ' | ' + out[k].by + (f ? ' | found: ' + f.label + ' - ' + f.strength + ' - ' + join(' - ', map(f.parts, x => x.t)) : '') + '\n');
	}
	for (let k in sort(keys(conns))) if (conns[k].near) print('near | ' + k + ' | ' + conns[k].near.flow + ' ' + conns[k].near.score + ' (' + conns[k].near.why + ')\n');
	for (let l in pot_log) print('potential | ' + l + '\n');
	print('final shaping: ' + (shaping.on ? 'on' : 'off') + ' (' + shaping.reason + ')\n');
	exit(0);
}

// Learning with no page open: once a minute, openings of a flow's saved UDP servers (Observed servers, Match endpoints)
// that none of its join signatures matches yet are added to the router's own list (32 per flow, newest kept).
function lrn_refresh() { for (let f in flows) f.joins = active_signatures(f.name,f.saved_joins,f.disabled); build_join_index(); }
function lrn_save(now_too) {
	learned.write_tmp(lrn); lrn_dirty = true;
	if (now_too || time() - lrn_flushed >= learned.FLUSH_EVERY) { if (learned.flush(lrn)) { lrn_dirty = false; lrn_flushed = time(); } }
}
// Learning and Potential server examples must obey the same device
// and port restrictions as live matching. The Eye tracks IPv4 openings.
// A signature learned on one device may later be used on any device and
// port eligible for that flow. Compare full scopes, including learned rules.
function join_scope_overlap(a,b,proto) {
    let x=groups[a.group]?.members, y=groups[b.group]?.members;
    if (x!=null || y!=null) {
        let found=false;
        for (let mac in keys(x ?? y))
            if (!cfg.locked_macs?.[mac] && (y==null || mac in y)) { found=true; break; }
        if (!found) return false;
    }
    if (!a.limits && !b.limits) return true;
    let left=a.limits?.[proto] ?? [[1,65535]], right=b.limits?.[proto] ?? [[1,65535]];
    for (let i in left) for (let j in right)
        if (i[0]<=j[1] && j[0]<=i[1]) return true;
    return false;
}
function join_collision(target,other,sig,ref,proto) {
    return target.name!=other.name && (join_matches(ref,sig) || join_matches(sig,ref)) &&
        join_scope_overlap(target,other,proto);
}


function learn_openings(buffer) {
    let selected=filter(flows,low_latency), by_name={};
    for (let f in selected) by_name[f.name]=f;
    function allowed(name,key,proto) {
        let f=by_name[name], pair=split(key,'>');
        if (!f || length(pair)!=2) return false;
        let src=split(pair[0],':')[0], port=int(split(pair[1],':')[1]);
        if (!src || !port || cfg.locked_macs?.[hosts[src]?.mac]) return false;
        return flow_eligible(f,{src,proto,dport:port});
    }
    let targets=map(selected,f=>({name:f.name,joins:[...f.saved_joins,...f.disabled],endpoints:f.endpoints}));
    let js={signature:join_signature,matches:join_matches,parse:join_parse};
    let added=0,filled=0,t=time();
    // Check new proposals before changing the library. This also prevents
    // competing proposals from being resolved by the order of a scan.
    let pending={}, buckets={}, ready=0;
    function propose(name,sig,proto) {
        let target=by_name[name], k=join_key(sig);
        if (!target || k==null) return false;
        let mine=pending[name] ??= {};
        if (sig in mine) return false;
        let item={fl:target,sig,ok:false};
        mine[sig]=item;
        for (let ref in join_index[k] || [])
            if (join_collision(target,ref.fl,sig,ref.sig,proto)) return false;
        let bucket=buckets[k] ??= [];
        item.ok=true; ready++;
        for (let other in bucket) {
            if (!join_collision(target,other.fl,sig,other.sig,proto)) continue;
            if (other.ok) { other.ok=false; ready--; }
            if (item.ok) { item.ok=false; ready--; }
        }
        push(bucket,item);
        return false;
    }
    js.admit=propose;
    let tables=[buffer.conns,buffer.tcpCollisions];
    for (let table in tables) if (table && length(table))
        learned.learn(lrn,targets,table,js,t,allowed);
    if (ready>0) {
        js.admit=(name,sig,proto)=>pending[name]?.[sig]?.ok;
        for (let table in tables) if (table && length(table))
            added+=learned.learn(lrn,targets,table,js,t,allowed);
    }
    delete js.admit;

    filled=learned.snapshots(lrn,buffer.conns,js,t,name=>!!by_name[name],allowed,buffer.tcpCollisions);
    return {added,filled};
}
function learn_tick(minute) {
	if (learned.apply_commands(lrn)) { lrn_refresh(); lrn_save(true); }
	if (minute && load_joinbuf()) {
		// 0.9.64.96: only flows in a low-latency group (Gaming or Voice) learn join signatures.
		let result=learn_openings(joinbuf), added=result.added, filled=result.filled;
		if (added) {
			lrn_refresh(); lrn_save(false);
			system('logger -t anyflowqos "recognizer: learned ' + added + ' join signature' + (added == 1 ? '' : 's') + '"');
		}
		// Potential servers: fill missing join snapshots; drop ones saved or dismissed since (UCI or the page library).
		let skip = learned.library_skip();
		let pruned = learned.prune(lrn, (flow, server) => {
			if (skip[flow]?.[server] || learned.dismissed(lrn, flow, server)) return true;
			let f = filter(flows, x => x.name == flow)[0];
			return f ? length(filter(f.endpoints, e => e.ip + ':' + e.port + ' / ' + e.proto == server)) > 0 : false;
		});
		if (filled || pruned) pot_changed = true;
	}
	if (pot_changed) {
		pot_changed = false; lrn_save(false);
		if (length(pot_log)) system('logger -t anyflowqos "recognizer: new potential server ' + replace(split(pot_log[0], ' | join v1')[0], /[^A-Za-z0-9 :.\/|()+_-]/g, '') + (length(pot_log) > 1 ? ' (+' + (length(pot_log) - 1) + ' more)' : '') + '"');
		pot_log = [];
	}
	if (lrn_dirty && time() - lrn_flushed >= learned.FLUSH_EVERY) { if (learned.flush(lrn)) { lrn_dirty = false; lrn_flushed = time(); } }
}
// procd stops the watcher with SIGTERM (service stop, config change, reboot): keep what was learned.
function lrn_stop() { if (lrn_dirty) learned.flush(lrn); exit(0); }
signal('SIGTERM', lrn_stop);
signal('SIGINT', lrn_stop);

let prof_on = false, prof = null;
function prof_ms() { let c = clock(true); return c[0] * 1000 + c[1] / 1e6; }
function own_jiffies() { let f = split(readfile('/proc/self/stat') || '', ' '); return int(f[13]) + int(f[14]); }
function prof_add(ms, nconns) {
	if (!prof) prof = { cycles: 0, ms: [0, 0, 0, 0, 0, 0], max: [0, 0, 0, 0, 0, 0], conns: 0, start: time(), cpu0: own_jiffies() };
	prof.cycles++; prof.conns = nconns;
	for (let i = 0; i < 6; i++) { prof.ms[i] += ms[i]; if (ms[i] > prof.max[i]) prof.max[i] = ms[i]; }
	if (prof.cycles < 30) return;
	let names = ['read conntrack', 'recognize (cycle)', 'apply + state/rows', 'history (tc reads)', 'analyze recorder', 'health'], out = {};
	for (let i = 0; i < 6; i++) out[names[i]] = { avg_ms: int(prof.ms[i] / prof.cycles * 100) / 100, max_ms: int(prof.max[i] * 100) / 100 };
	writefile('/tmp/anyflowqos-profile.json', sprintf('%J', { cycles: prof.cycles, seconds: time() - prof.start, connections: prof.conns,
		cpu_jiffies: own_jiffies() - prof.cpu0, phases: out }));
	prof = null;
}
let n = 0, reassert = true, acknowledged=null;
// init.d writes "<uptime> <flow-marking generation>" after every apply (see start_service).
apply_seq = trim(readfile('/tmp/anyflowqos-apply-seq') || '');
let flows_gen = split(apply_seq, ' ')[1];
if (cfg.when == 'active' && stat(FS_FILE)) {
	// Shaping was on when the previous watcher stopped: hold it like after a quiet flow.
	shaping = { on: true, quiet_since: time(), last: 'the flows active before the restart', reason: 'restarted while shaping' };
	fs_noted = true;
}
function settings_changed() {
	let seq = trim(readfile('/tmp/anyflowqos-apply-seq') || '');
	if (seq == apply_seq) return;
	apply_seq = seq;
    dc_until=0; dc_keys=''; dc_owners=null; dc_retired={};
	route_candidate = null;
	load_config(); load_leases(); reassert = true; recheck_gen++; recheck_saved_at = now();
	fs_noted = null;   // re-check the FlowSense file against the new settings on the next apply
	let gen = split(seq, ' ')[1];
	let flushed = gen != flows_gen;
	if (flushed) {
		// The marking was reloaded and its live sets flushed: forget what was pushed, so every tagged connection is
		// pushed again next cycle. Re-check the evidence before re-tagging.
		flows_gen = gen;
		pushed = {}; pending_remove = {}; recent = {};
	}
	let byname = {};
	for (let f in flows) byname[f.name] = f;
	for (let k, st in conns) {
		if (flushed) { st.live_key = null; st.auto_tag = null; st.group_tag = null; }
		let d = st.decided;
		if (d?.auto) { st.pending_lane = null; d.shape = cfg.auto_shape && d.queue != 'Bulk' && d.queue != 'Best effort'; }
		if (!d || d.auto) continue;
		let f = byname[d.flow];
		if (!f || (!QUEUE_SET[f.queue] && f.queue != 'Best effort') ||
            (f.limits && !port_allowed(f.limits, st.c.proto, st.c.dport))) {
            retire_group_tag(st);
            st.decided = null;
            continue;
        }
		d.group = f.group; d.queue = f.queue; d.shape = f.shape && f.apply; d.detect_only = !f.apply;
	}
}
while (true) {
	settings_changed();
	if (++n % 30 == 0) {
		load_owners(); load_config(); load_leases(); reassert = true;
		// Another QoS started after us, or has gone again? Set or clear the flag (once a minute, read-only check).
		if (cfg.mode == 'active' && cfg.qos && cfg.when != 'mark' && valid_device(cfg.wan) && valid_device(cfg.ifb)) {
			let p = popen('sh /usr/lib/anyflowqos/conflict.sh ' + cfg.wan + ' ' + cfg.ifb, 'r'), found = p ? p.read('all') : null;
			if (p) { p.close(); conflict_update('/tmp/anyflowqos-conflict', found); }
		}
		if (!TEST && cfg.mode == 'active') self_repair();
	}   // every ~60 s; a service reload may have reset the rates
	// Opt-in profiling (touch /tmp/anyflowqos-profile): wall time per phase and own CPU, written every 30 cycles to
	// /tmp/anyflowqos-profile.json. Checked once a minute, so it costs nothing while the file is absent.
	if (n % 30 == 1) prof_on = !!stat('/tmp/anyflowqos-profile');
	let p0 = prof_on ? prof_ms() : 0;
	if (!TEST) {
        let viewing=want_rows();
        originalDSCP=original_tags(viewing);
        wanDSCP={};
    }
	let snapshot_lines=ct_snapshot();
	let p1 = prof_on ? prof_ms() : 0;
	let r = cycle(snapshot_lines,early_yield);
	let p2 = prof_on ? prof_ms() : 0;
	if (reassert && cfg.when == 'active' && !stat('/tmp/anyflowqos-conflict')) { if (!r.change) r.reassert = true; r.change = true; reassert = false; }
	graph_viewers();
	apply(r);
    try { sj_report(r); } catch(e) { sj_stats.errors++; }
	if (cfg.revision && acknowledged!=cfg.revision && !shaping.error) {
		writefile('/tmp/anyflowqos-watcher-rev',cfg.revision); acknowledged=cfg.revision;
	}
	let p3 = prof_on ? prof_ms() : 0;
	record_history();
	let p4 = prof_on ? prof_ms() : 0;
	record_observation(now());
	let p5 = prof_on ? prof_ms() : 0;
	// Health check every 2 s by default (5 or 10 s on slower routers): CPU is averaged over that interval.
	if (time() - hlastcheck >= cfg.health_every) { hlastcheck = time(); record_health(hlastcheck); }
	learn_tick(n % 30 == 15);
	if (prof_on) prof_add([p1 - p0, p2 - p1, p3 - p2, p4 - p3, p5 - p4, prof_ms() - p5], length(keys(conns)));
	early_sleep();
}
