// What the router learns by itself, with no page open (0.9.64.34: join signatures of saved servers; 0.9.64.35: Potential
// servers, i.e. new servers its own recognition matched to a flow, each with a join-signature snapshot).
// Kept apart from the page-owned flow library and from UCI, so a policy send or library save never wipes it.
//   /tmp/anyflowqos-learned.json       working copy (RAM), rewritten on every change
//   /etc/anyflowqos/learned.json       saved copy (flash): on change, at most every 10 minutes, on stop, and at once
//                                      after a removal
//   /tmp/anyflowqos-learned-cmd        requests from rpcd, one JSON object per line: {"op":"remove","flow":..,"sig":..},
//                                      {"op":"dismiss"|"take","flow":..,"server":..}; the watcher is the only writer of
//                                      the two files above
// Format: { version: 1, joins: { "<flow name>": [ { sig, at, server } ] }, removed: { "<flow name>": [ sig ] },
//           potential: { "<flow name>": [ entry ] }, dismissed: { "<flow name>": [ "ip:port / UDP" ] } }
// A potential entry has the page's potentialServers shape: { server: "ip:port / UDP", protocol, ip, port, firstSeen,
// lastSeen (ISO), hits, owner: {asn, org, shared}, bestScore, method, join: {sig, at}, by: "router" }; newest first.
'use strict';
import { readfile, writefile, rename, stat, unlink, mkdir } from 'fs';

export const TMP = '/tmp/anyflowqos-learned.json', SAVED = '/etc/anyflowqos/learned.json', CMD = '/tmp/anyflowqos-learned-cmd';
export const MAX_JOINS = 32, MAX_REMOVED = 32, FLUSH_EVERY = 600, MAX_POTENTIAL = 50;
const SERVER = /^([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+):([0-9]+) \/ (UDP|TCP)$/;
export function valid_server(s) { return type(s) == 'string' && !!match(s, SERVER); };

function parse(text) {
	let d = null;
	try { d = json(text || 'null'); } catch (e) { d = null; }
	if (type(d) != 'object') return null;
	if (type(d.joins) != 'object') d.joins = {};
	if (type(d.removed) != 'object') d.removed = {};
	if (type(d.potential) != 'object') d.potential = {};
	d.dismissed = {}; // Older releases stored permanent server dismissals.
	d.version = 1;
	return d;
}
export function empty() { return { version: 1, joins: {}, removed: {}, potential: {}, dismissed: {} }; };

// The newer of the RAM copy (a respawned watcher) and the saved copy (after a reboot).
export function load(tmp, saved) {
	tmp ??= TMP; saved ??= SAVED;
	let a = stat(tmp), b = stat(saved);
	let d = (a && (!b || a.mtime >= b.mtime)) ? parse(readfile(tmp)) : null;
	return d || parse(readfile(saved)) || empty();
};

function atomic(path, text) {
	if (writefile(path + '.new', text) != length(text)) return false;
	return !!rename(path + '.new', path);
}
export function write_tmp(d, tmp) { return atomic(tmp ?? TMP, sprintf('%J', d)); };
export function flush(d, saved) {
	saved ??= SAVED;
	mkdir(substr(saved, 0, rindex(saved, '/')));
	return atomic(saved, sprintf('%J', d));
};

// conns: the first-packet buffer ({ "lan:port>ip:port": {first, ended, pkts} }); flows: [{name, joins, endpoints:[{ip,proto,port}]}]
// (joins = UCI joins only). Adds new openings of a flow's saved UDP servers (0.9.64.96: and TCP ones; the caller passes
// only flows in a low-latency group, Gaming or Voice). Returns the number added.
export function learn(d, flows, conns, js, t, allow) {
	let by_remote = {}, added = 0;
	for (let f in flows)
		for (let e in (f.endpoints || []))
			if ((e.proto == 'UDP' || e.proto == 'TCP') && e.ip && e.port) {
                let bucket=by_remote[e.ip+':'+e.port+' '+e.proto] ??= {};
                bucket[f.name]=f;
            }
    if (!length(by_remote)) return 0;
    for (let key,c in (conns || {})) {
        let remote=split(key,'>')[1], proto=c?.p=='TCP'?'TCP':'UDP';
        let list=by_remote[remote+' '+proto];
        if (!list || length(c?.pkts || [])<6) continue;
        // Shared hosts can serve unrelated apps. Only learn when this
        // origin and transport resolve to one eligible flow.
        let f=null;
        for (let name,target in list) {
            if (allow && !allow(name,key,proto)) continue;
            if (f) { f=null; break; }
            f=target;
        }
        if (!f) continue;
        let sig=js.signature(c);
        if (!sig || length(js.parse(sig)?.open || [])<6) continue;
        let mine=d.joins[f.name] || [], removed=d.removed[f.name] || [];
        if (index(removed,sig)>=0) continue;
        // The same buffer is scanned repeatedly. A full library must never
        // evict a newer capture to relearn an old one from the same buffer.
        // Entries without an opening time retain their FIFO order.
        let stamp=type(c.first)=='int' && c.first>0 ? c.first : 0, oldest=0;
        if (stamp && length(mine)>=MAX_JOINS) {
            for (let i=1;i<length(mine);i++)
                if ((mine[i].opened || 0)<(mine[oldest].opened || 0)) oldest=i;
            let watermark=mine[oldest].opened || 0;
            if (watermark>=stamp && watermark<=t*1000+1000) continue;
        }
        let have=[...(f.joins || []),...map(mine,j=>j.sig)];
        let known=false;
        for (let h in have) if (h==sig || js.matches(h,sig)) { known=true; break; }
        if (known || (js.admit && !js.admit(f.name,sig,proto))) continue;
        if (length(mine)>=MAX_JOINS) splice(mine,oldest,1);
        push(mine,{sig,at:t,server:remote,opened:stamp});
        d.joins[f.name]=slice(mine,-MAX_JOINS);
        added++;
    }
    return added;
};

function drop_potential(d, flow, server) {
	let list = d.potential[flow];
	if (!list) return false;
	let kept = filter(list, e => e.server != server);
	if (length(kept) == length(list)) return false;
	if (length(kept)) d.potential[flow] = kept; else delete d.potential[flow];
	return true;
}

// Restore from a page backup (0.9.64.36): merged into what the router has, never replacing it. Every field is checked,
// since the file came from the user's computer. Returns true when something was added.
const FLOW = /^[A-Za-z0-9 _.()+-]{1,32}$/, SIG = /^v1 o=[ud0-9.]+( m=[a-z0-9,]+)?$/;
function sig_ok(s) { return type(s) == 'string' && length(s) <= 160 && !!match(s, SIG); }
function text_ok(s, n) { return type(s) == 'string' && length(s) <= n ? s : null; }
function clean_entry(e) {
	if (type(e) != 'object' || !valid_server(e.server)) return null;
	let m = match(e.server, SERVER), out = { server: e.server, protocol: m[3], ip: m[1], port: int(m[2]),
		firstSeen: text_ok(e.firstSeen, 40), lastSeen: text_ok(e.lastSeen, 40), hits: max(1, int(e.hits || 1)),
		method: text_ok(e.method, 40) || 'traffic pattern', by: 'router' };
	if (type(e.owner) == 'object' && e.owner.asn != null)
		out.owner = { asn: int(e.owner.asn), org: text_ok(e.owner.org, 120) || '', shared: e.owner.shared == true };
	if (type(e.bestScore) in ['int', 'double']) out.bestScore = int(e.bestScore);
	if (type(e.join) == 'object' && sig_ok(e.join.sig)) out.join = { sig: e.join.sig, at: text_ok(e.join.at, 40) };
	return out;
}
export function merge_in(d, x) {
	if (type(x) != 'object') return false;
	let changed = false;
	for (let flow, list in (type(x.joins) == 'object' ? x.joins : {})) {
		if (!match(flow, FLOW) || type(list) != 'array') continue;
		let mine = d.joins[flow] || [], have = map(mine, j => j.sig), rm = d.removed[flow] || [];
		for (let j in list)
			if (type(j) == 'object' && sig_ok(j.sig) && index(have, j.sig) < 0 && index(rm, j.sig) < 0) {
				let entry = { sig: j.sig, at: type(j.at) == 'int' ? j.at : 0, server: text_ok(j.server, 64) };
                if (type(j.opened) == 'int' && j.opened >= 0) entry.opened = j.opened;
                push(mine, entry); push(have, j.sig); changed = true;
			}
		if (length(mine)) d.joins[flow] = slice(mine, -MAX_JOINS);
	}
	for (let flow, list in (type(x.removed) == 'object' ? x.removed : {})) {
		if (!match(flow, FLOW) || type(list) != 'array') continue;
		let rm = d.removed[flow] || [];
		for (let s in list) if (sig_ok(s) && index(rm, s) < 0) { push(rm, s); changed = true; }
		if (length(rm)) d.removed[flow] = slice(rm, -MAX_REMOVED);
	}
	for (let flow, list in (type(x.potential) == 'object' ? x.potential : {})) {
		if (!match(flow, FLOW) || type(list) != 'array') continue;
		let mine = d.potential[flow] || [], have = map(mine, e => e.server);
		for (let e in list) {
			let c = clean_entry(e);
			if (c && index(have, c.server) < 0) { push(mine, c); push(have, c.server); changed = true; }
		}
		if (length(mine)) d.potential[flow] = slice(mine, 0, MAX_POTENTIAL);
	}
	return changed;
};

// Requests from rpcd. Returns true when something changed (the caller saves at once).
export function apply_commands(d, cmdfile) {
	cmdfile ??= CMD;
	// Take the file away first, so a request rpcd appends meanwhile lands in a new file for the next cycle.
	if (!stat(cmdfile) || !rename(cmdfile, cmdfile + '.work')) return false;
	let text = readfile(cmdfile + '.work') || '';
	unlink(cmdfile + '.work');
	let changed = false;
	for (let line in split(text, '\n')) {
		let r = null;
		try { r = json(line); } catch (e) { r = null; }
		if (type(r) == 'object' && r.op == 'restore') { if (merge_in(d, r.data)) changed = true; continue; }
		if (type(r) != 'object' || type(r.flow) != 'string') continue;
		if ((r.op == 'dismiss' || r.op == 'take') && valid_server(r.server)) {
			// take: the page added the server to the flow's Observed servers. dismiss: drop this sighting. A new connection may suggest it again.
			if (drop_potential(d, r.flow, r.server)) changed = true;
			continue;
		}
		if (type(r.sig) != 'string') continue;
		if (r.op == 'remove') {
			d.joins[r.flow] = filter(d.joins[r.flow] || [], j => j.sig != r.sig);
			if (!length(d.joins[r.flow])) delete d.joins[r.flow];
			let rm = d.removed[r.flow] || [];
			if (index(rm, r.sig) < 0) { push(rm, r.sig); d.removed[r.flow] = slice(rm, -MAX_REMOVED); }
			changed = true;
		}
	}
	return changed;
};

// The watcher's flow list with learned signatures appended (exact duplicates dropped).
export function merged(d, name, saved_joins) {
	let out = [...(saved_joins || [])];
	for (let j in (d.joins[name] || [])) if (index(out, j.sig) < 0) push(out, j.sig);
	return out;
};

// ---- Potential servers (0.9.64.35) ----

// "2026-12-03T20:07:38.000Z", like the page's toISOString().
export function iso(t) {
	let g = gmtime(t);
	return sprintf('%04d-%02d-%02dT%02d:%02d:%02d.000Z', g.year, g.mon, g.mday, g.hour, g.min, g.sec);
};

export function dismissed(d, flow, server) { return index(d.dismissed[flow] || [], server) >= 0; };

// A connection the watcher matched to a flow by join signature or traffic score, on a server the flow does not have.
// info: { ip, port, protocol, owner, score, method, join }. Newest first, MAX_POTENTIAL per flow. Returns true for a
// server not listed before.
export function note(d, flow, info, t) {
	let server = info.ip + ':' + info.port + ' / ' + info.protocol, now = iso(t);
	let list = d.potential[flow] || [], i = -1;
	for (let k = 0; k < length(list); k++) if (list[k].server == server) { i = k; break; }
	let e = i >= 0 ? list[i] : { server, protocol: info.protocol, ip: info.ip, port: info.port, firstSeen: now, hits: 0 };
	e.lastSeen = now;
	e.hits = (e.hits || 0) + 1;
	if (info.owner) e.owner = { asn: info.owner.asn, org: info.owner.org, shared: !!info.owner.shared };
	if (info.score != null) e.bestScore = max(e.bestScore || 0, info.score);
	e.method = info.method || e.method || 'traffic pattern';
	if (!e.join && info.join) e.join = { sig: info.join, at: now };
	e.by = 'router';
	if (i >= 0) splice(list, i, 1);
	unshift(list, e);
	d.potential[flow] = slice(list, 0, MAX_POTENTIAL);
	return i < 0;
};

// Once a minute: potential servers with no snapshot yet take the newest complete opening (6 packets) the
// first-packet buffer holds for that ip:port. Returns the number filled. 0.9.64.96: UDP and TCP, and only for flows
// ok(flow) accepts (a low-latency group, Gaming or Voice); the snapshot stays with the entry until it is added or dismissed.
export function snapshots(d, conns, js, t, ok, allow, extra) {
	let want = {}, filled = 0;
	for (let flow, list in d.potential) {
		if (ok && !ok(flow)) continue;
		for (let e in list)
			if (!e.join && (e.protocol == 'UDP' || e.protocol == 'TCP')) push(want[e.ip + ':' + e.port + ' ' + e.protocol] ??= [], {flow,entry:e});
	}
	if (!length(want)) return 0;
    // A server may be shared across groups. Pick the newest eligible
    // opening separately per flow, never the newest on the entire router.
    for (let table in [conns,extra]) for (let key, c in (table || {})) {
        let proto=c?.p=='TCP' ? 'TCP' : 'UDP';
        let list=want[split(key,'>')[1]+' '+proto];
        if (!list || length(c?.pkts || [])<6) continue;
        for (let item in list) {
            if (item.best && (item.best.first || 0)>=(c.first || 0)) continue;
            if (!allow || allow(item.flow,key,proto)) item.best=c;
        }
    }
    for (let list in values(want)) for (let item in list) {
        if (!item.best) continue;
        let sig=js.signature(item.best);
        if (!sig || length(js.parse(sig)?.open || [])<6) continue;
        item.entry.join={sig,at:iso(t)};
        filled++;
    }
	return filled;
};

// Drops entries skip(flow, server) says are now saved or dismissed elsewhere. Returns true when something changed.
export function prune(d, skip) {
	let changed = false;
	for (let flow in keys(d.potential)) {
		let list = d.potential[flow], kept = filter(list, e => !skip(flow, e.server));
		if (length(kept) == length(list)) continue;
		changed = true;
		if (length(kept)) d.potential[flow] = kept; else delete d.potential[flow];
	}
	return changed;
};

// The page's flow library (/etc/anyflowqos/library.json): per router flow name (the page's safeName), the servers the
// user already saved there, so the router never suggests them. Re-read only when the file changes.
let lib_cache = { identity: null, skip: {} };
function safe_name(n) {
	let s = substr(replace('' + (n ?? 'Flow'), /[^A-Za-z0-9 _.()+-]/g, '-'), 0, 32);
	return length(s) ? s : 'Flow';
}
export function library_skip(path) {
	path ??= '/etc/anyflowqos/library.json';
	let st = stat(path);
	if (!st) { lib_cache = { identity:null, skip:{} }; return lib_cache.skip; }
	let identity = path + ':' + st.inode + ':' + st.mtime + ':' + st.size;
	if (identity == lib_cache.identity) return lib_cache.skip;
	let lib = null;
	try { lib = json(readfile(path) || 'null'); } catch (e) { lib = null; }
	let skip = {};
	for (let key, p in (lib?.state?.profiles || {})) {
		if (type(p) != 'object') continue;
		let m = skip[safe_name(p.name)] ??= {};
		for (let s in (p.servers || [])) if (type(s) == 'string') m[s] = true;
		for (let r in [...(p.samples || []), ...(p.sample ? [p.sample] : [])])
			if (type(r) == 'object' && r.ip && r.port && r.protocol) m[r.ip + ':' + r.port + ' / ' + uc(r.protocol)] = true;
	}
	lib_cache = { identity, skip };
	return skip;
};
