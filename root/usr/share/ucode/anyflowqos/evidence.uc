// "How it was found": one small evidence record per router decision, so the page can show which evidence
// identified a connection (Match endpoint, server rule, join signature, flow match, auto-prioritize) and,
// for a connection that came close, why it was not identified.
//
//   found = { how, label, strength, score, need, parts: [{ p: points or null, t: text, k: kind }] }
//
// Kinds: network, port, traffic, size, device (flow-match points), endpoint, rule, signature, marker, opening,
// limit, lead, also, support. "support" is evidence that never decides anything on its own (reserved for a
// later TLS site name chip, see support()).
//
// Built once when a connection is decided, kept with the connection in RAM and written only into the rows file
// (which exists only while a page is open). Pure functions, no I/O.
// Written in the subset that ucode and JavaScript share, so experiments/found_evidence_test.cjs runs it in Node.

const LABELS = {
	'endpoint':       'Match endpoint',
	'observed':       'Saved server',
	'server-rule':    'Server rule',
	'join-signature': 'Join signature',
	'flow-match':     'Flow match',
	'auto':           'Auto-prioritized',
};
const MAX_PARTS = 10;
const MARKERS = {
	'tcp':    'TCP connection (first packets with data)',
	'dz16':   'server packets start with 16 zero bytes (game server header)',
	'uc16':   'device packets share a 16-byte session header',
	'dc16':   'server packets share a 16-byte session header',
	'rtp':    'RTP voice or video stream',
	'rtcp':   'RTCP call control packets',
	'stun':   'STUN / TURN (call setup)',
	'ipdisc': 'Discord voice IP discovery',
	'vka':    'Discord voice keepalive',
	'wg':     'WireGuard handshake',
};

export function label(how) {
	return LABELS[how] || how;
};

// Hard rules are certain. Join signatures need an identical opening, so they are strong.
// Flow matches are strong well above the line (90+), good at it.
export function strength(how, score) {
	if (how === 'endpoint' || how === 'observed' || how === 'server-rule') return 'certain';
	if (how === 'join-signature') return 'strong';
	if (how === 'auto') return 'traffic';
	if (score != null && score >= 90) return 'strong';
	return 'good';
};

export function part(points, text, kind) {
	return { p: points, t: text, k: kind };
};

export function make(how, score, parts) {
	let p = [];
	for (let i = 0; i < length(parts || []) && length(p) < MAX_PARTS; i++)
		if (parts[i]) push(p, parts[i]);
	return { how: how, label: label(how), strength: strength(how, score), score: score, parts: p };
};

// Supporting evidence (never decides): adds one line to an existing record. A later TLS site name would come
// in here as support(found, 'TLS name: *.example.com') for TCP connections.
export function support(found, text) {
	if (found && length(found.parts) < MAX_PARTS) push(found.parts, part(null, text, 'support'));
	return found;
};

export function endpoint(flow, e) {
	return make('endpoint', null, [part(null, 'Saved as a Match endpoint of ' + flow.name + ': ' + e.ip + ':' + e.port + ' / ' + e.proto, 'endpoint')]);
};

// A server from the flow's recordings (Flow library, Observed servers) that is not a Match endpoint.
export function observed(flow, e) {
	return make('observed', null, [part(null, e.ip + ':' + e.port + ' / ' + e.proto + ' is an observed server of ' + flow.name + ' (not a Match endpoint)', 'endpoint')]);
};

export function server_rule(flow, rule) {
	return make('server-rule', null, [part(null, 'Server rule of ' + flow.name + ': ' + rule.text, 'rule')]);
};

// sig: the live connection's signature; saved: the flow's signature it matched ("v1 o=u50.d50... m=dz16,uc16").
export function join_sig(flow, sig, saved) {
	let parts = [part(null, 'Opening packets match a saved join signature of ' + flow.name, 'signature')];
	let m = match(sig || '', /o=([ud0-9.]+)/);
	if (m) {
		let o = split(m[1], '.'), words = [];
		for (let i = 0; i < length(o); i++) push(words, (substr(o[i], 0, 1) == 'u' ? '↑' : '↓') + substr(o[i], 1));
		push(parts, part(null, 'Opening: ' + join(' ', words) + ' (bytes, ↑ from the device)', 'opening'));
	}
	let mk = match(saved || '', /m=([a-z0-9,]+)/);
	if (mk) {
		let list = split(mk[1], ',');
		for (let i = 0; i < length(list); i++) push(parts, part(null, 'Marker: ' + (MARKERS[list[i]] || list[i]), 'marker'));
	}
	let f = make('join-signature', null, parts);
	f.sig = saved;
	return f;
};

// best / second: score() results ({ score, parts, flow }). need: score needed; lead: lead needed over the runner-up.
export function flow_match(best, second, need, lead) {
	let parts = [];
	for (let i = 0; i < length(best.parts || []); i++) push(parts, best.parts[i]);
	if (second && second.score > 0)
		push(parts, part(null, 'Next best: ' + second.flow.name + ' ' + second.score + ' (a lead of ' + lead + ' is needed)', 'lead'));
	let f = make('flow-match', best.score, parts);
	f.need = need;
	return f;
};

// q: 'Gaming' or 'Bulk' from auto_queue(); s: sample(); cfg: watcher config (bytes, bulk, mirror).
export function auto(q, s, cfg, proto, parallel) {
	let parts = [], pps = int(s.pps * 10) / 10;
	let mbps = v => int((v || 0) / 100) / 10;   // kbit/s -> Mbps, one decimal
	if (parallel) {
        push(parts,part(null, parallel.count+' active '+proto+' connections to the same service transferred '+mbps(parallel.kbps)+' Mbps combined (limit '+mbps(cfg.bulk_kbps)+' Mbps for '+cfg.bulk_enter+' s)', 'limit'));
    } else if (q == 'Bulk') {
		push(parts, part(null, 'Rate ↑ ' + mbps(s.up_kbps) + ' / ↓ ' + mbps(s.dn_kbps) + ' Mbps stayed over the Downloads limit of ' + mbps(cfg.bulk_kbps) + ' Mbps for '+(cfg.bulk_enter || 6)+' s', 'limit'));
	} else {
		let lim = cfg.bytes;
        push(parts, part(null, 'Destination: ' + (cfg.auto_destination || 'automatic') + ' → ' + q + ' · ↑ ' + int(s.up_pps) + ' / ↓ ' + int(s.dn_pps) + ' packets/s', 'traffic'));
		push(parts, part(null, 'Rate ↑ ' + mbps(s.up_kbps) + ' / ↓ ' + mbps(s.dn_kbps) + ' Mbps', 'limit'));
		if (s.up_mean != null) push(parts, part(null, '↑ average ' + int(s.up_mean) + ' B ' + (s.up_mean <= lim ? 'within' : 'over') + ' the ' + lim + ' B limit', 'size'));
		if (s.dn_mean != null) push(parts, part(null, '↓ average ' + int(s.dn_mean) + ' B ' + (s.dn_mean <= lim ? 'within' : 'over') + ' the ' + lim + ' B limit' +
			(s.dn_mean > lim && cfg.mirror ? ' (download follows the upload)' : ''), 'size'));
	}
	push(parts, part(null, 'Two-way ' + (proto || 'UDP') + ' at ' + pps + ' packets/s (needs 30)', 'traffic'));
	let f = make('auto', null, parts);
	f.queue = q;
	return f;
};

// Not identified, but a saved flow scored above 0: the closest one, its points and what was missing.
export function near(best, second, need, lead) {
	let tie = second && best.score - second.score < lead;
	let why = best.score >= need
		? (tie ? 'too close to ' + second.flow.name + ' (' + second.score + '); needs a lead of ' + lead : 'identified')
		: 'needs ' + need;
	let parts = [];
	for (let i = 0; i < length(best.parts || []) && i < MAX_PARTS; i++) push(parts, best.parts[i]);
	return { flow: best.flow.name, score: best.score, need: need, why: why, parts: parts };
};

// Server rules from a flow's endpoint list: "<ip | range | any> <tcp | udp | any> [ports]". Exact single-server
// entries are Match endpoints and are left to the endpoint check. Returns null for those and for anything unreadable
// (rpcd has validated the list already).
export function rule_parse(text) {
	let w = split(trim(text || ''), ' ');
	if (length(w) < 2 || length(w) > 3) return null;
	let proto = lc(w[1]);
	if (proto != 'tcp' && proto != 'udp' && proto != 'any') return null;
	let exact = w[0] != 'any' && !match(w[0], /\//) && proto != 'any' && length(w) == 3 && match(w[2], /^[0-9]+$/);
	if (exact) return null;
	let addr = null, bits = 0;
	if (w[0] != 'any') {
		let m = match(w[0], /^([0-9a-fA-F:.]+)(\/([0-9]+))?$/);
		addr = m ? iptoarr(m[1]) : null;
		if (!addr) return null;
		bits = m[3] != null ? int(m[3]) : length(addr) * 8;
	}
	let ports = [];
	if (length(w) == 3) {
		let list = split(w[2], ',');
		for (let i = 0; i < length(list); i++) {
			let m = match(list[i], /^([0-9]+)(-([0-9]+))?$/);
			if (!m) return null;
			push(ports, [int(m[1]), m[3] != null ? int(m[3]) : int(m[1])]);
		}
	}
	return { addr: addr, bits: bits, proto: proto, ports: ports, text: text };
};

export function rule_hits(rule, ip, proto, port) {
	if (rule.proto != 'any' && rule.proto != lc(proto)) return false;
	if (length(rule.ports)) {
		let ok = false;
		for (let i = 0; i < length(rule.ports); i++) if (port >= rule.ports[i][0] && port <= rule.ports[i][1]) ok = true;
		if (!ok) return false;
	}
	if (rule.addr) {
		let a = iptoarr(ip);
		if (!a || length(a) != length(rule.addr)) return false;
		for (let i = 0; i * 8 < rule.bits; i++) {
			let keep = rule.bits - i * 8 >= 8 ? 8 : rule.bits - i * 8, shift = 8 - keep;
			if ((a[i] >> shift) != (rule.addr[i] >> shift)) return false;
		}
	}
	return true;
};
