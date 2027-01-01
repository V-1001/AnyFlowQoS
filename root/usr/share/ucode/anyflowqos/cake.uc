'use strict';
import { popen, stat } from 'fs';

export function valid_device(dev) {
	return type(dev) == 'string' && match(dev, /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,14}$/);
};

// A cake_mq root owns the configuration. Its direct cake children own the tin counters.
export function summarize(qdiscs) {
	if (type(qdiscs) != 'array') return null;
	let root = filter(qdiscs, q => q.root == true || q.parent == 'root')[0];
	if (!root || !(root.kind in ['cake', 'cake_mq'])) return null;
	let queues = [root];
	if (root.kind == 'cake_mq') {
		let major = split(root.handle || '0:', ':')[0] || '0';
		queues = filter(qdiscs, q => {
			let parent = split(q.parent || '', ':');
			return q.kind == 'cake' && length(parent) == 2 && length(parent[1]) &&
			       (parent[0] || '0') == major;
		});
	}
	let options = root.options || {}, rate = options.bandwidth;
	let summary = { kind: root.kind, queues: length(queues), handle: root.handle,
		diffserv: options.diffserv, unlimited: rate == 'unlimited', rate_kbit: type(rate) in ['int', 'double'] ? rate * 8 / 1000 : 0, tins: [] };
	let count = length(queues[0]?.tins);
	if (root.kind == 'cake_mq')
		summary.children = map(queues, q => ({ id:q.parent, bytes:q.bytes }));
	if (!count || length(filter(queues, q => length(q.tins) != count))) return summary;
	let names = count == 4 ? ['Bulk', 'Best effort', 'Video', 'Voice'] :
	            count == 3 ? ['Bulk', 'Best effort', 'Voice'] : count == 1 ? ['Best effort'] : [];
	for (let i = 0; i < count; i++) {
		let total = { name: names[i] || ('Tin ' + (i + 1)), sent_bytes: 0, sent_packets: 0,
			drops: 0, ecn_marks: 0, backlog_bytes: 0, threshold_kbit: 0, avg_delay_us: 0, peak_delay_us: 0 };
		let weighted = 0;
		for (let q in queues) {
			let tin = q.tins[i];
			for (let k in ['sent_bytes', 'sent_packets', 'drops', 'backlog_bytes']) total[k] += tin[k] || 0;
			total.ecn_marks += tin.ecn_mark || 0;
			total.peak_delay_us = max(total.peak_delay_us, tin.peak_delay_us || 0);
			weighted += (tin.avg_delay_us || 0) * (tin.sent_packets || 0);
			// Each queue advertises the shared tin threshold. Adding them multiplies the link speed.
			total.threshold_kbit = max(total.threshold_kbit, (tin.threshold_rate || 0) * 8 / 1000);
		}
		total.avg_delay_us = total.sent_packets ? int(weighted / total.sent_packets) : (queues[0].tins[i].avg_delay_us || 0);
		push(summary.tins, total);
	}
	return summary;
};

// Light (htb) and Hybrid (hfsc) engines: the lanes are classes, read from `tc -s class show` (text, stable across tc
// versions). Each lane is returned in the same shape as a CAKE tin, so the page can show "Game lane: 1.2 of 10 Mbps".
const LANES = {
	hfsc: { '1:11': 'Game lane', '1:12': 'Voice lane', '1:13': 'Best effort', '1:14': 'Video', '1:15': 'Bulk', '1:16': 'Buffered video' },
	htb: { '1:10': 'Low latency', '1:20': 'Normal', '1:30': 'Bulk' }
};
export function rate_kbit(text) {
	let m = match(text || '', /^([0-9.]+)([KMGT]?)bit$/);
	if (!m) return 0;
	return +m[1] * ({ '': 0.001, K: 1, M: 1000, G: 1000000, T: 1000000000 }[m[2]]);
};
export function summarize_classes(kind, handle, text, pressure) {
	// A Custom engine on HTB uses the five Hybrid lanes (1:11 to 1:15), so those names apply to either root kind.
	let names = LANES[kind], tins = [], top = 0, cls = null, last_tin = null;
	for (let line in split(text || '', '\n')) {
		let w = split(trim(line), /\s+/);
		if (w[0] == 'class') {
			last_tin = null;
			cls = { id: w[2], words: w };
			if (w[2] == '1:1') {
				// htb: "rate X ceil Y"; hfsc: "ls m1 .. d .. m2 X ul m1 .. d .. m2 Y". The limit is ceil / ul m2.
				let i = index(w, kind == 'htb' ? 'ceil' : 'ul');
				if (i >= 0) top = rate_kbit(kind == 'htb' ? w[i + 1] : w[i + 6]);
			}
		} else if (w[0] == 'Sent' && cls) {
			let name = names[cls.id] || LANES.hfsc[cls.id];
			if (name) {
				// Real-time lanes are capped at their size: rt m1 .. d .. m2 SIZE.
				// HTB Game and Voice lanes (Custom) are capped at their size: ceil SIZE.
				let rt = index(cls.words, 'rt'), size = rt >= 0 ? rate_kbit(cls.words[rt + 6]) : 0;
				let ceil = index(cls.words, 'ceil');
				if (kind == 'htb' && cls.id in ['1:11', '1:12'] && ceil >= 0) size = rate_kbit(cls.words[ceil + 1]);
				let drops = match(line, /dropped ([0-9]+)/);
				push(tins, { name: name, lane: cls.id, sent_bytes: +w[1], sent_packets: +w[3], drops: drops ? +drops[1] : (pressure ? null : 0),
					ecn_marks: 0, backlog_bytes: pressure ? null : 0, threshold_kbit: size, avg_delay_us: null, peak_delay_us: null });
				if (pressure && kind=='hfsc' && cls.id in ['1:11','1:12']) last_tin=tins[-1];
			}
			cls = null;
		} else if (last_tin && w[0] == 'backlog') {
			let m=match(w[1] || '', /^([0-9.]+)(b|Kb|Mb|Gb)$/);
			if (m) last_tin.backlog_bytes=+m[1]*({ b:1, Kb:1024, Mb:1048576, Gb:1073741824 }[m[2]]);
			last_tin=null;
		}
	}
	tins = sort(tins, (a, b) => a.lane < b.lane ? -1 : 1);
	let custom_or_hybrid = length(filter(tins, t => t.lane == '1:13')) > 0;
	return { kind: kind, engine: (kind == 'hfsc' || custom_or_hybrid) ? 'hybrid' : 'light', lanes: length(tins), queues: 1, handle: handle, diffserv: null,
		unlimited: top >= 10000000, rate_kbit: top >= 10000000 ? 0 : top, tins: tins };
};
function run(cmd) {
	let p = popen(cmd, 'r');
	if (!p) return null;
	let out = p.read('all');
	return p.close() == 0 ? out : null;
}
export function read_cake(dev, pressure) {
	if (!valid_device(dev)) return null;
	// A tree marker is only a hint. Confirm the live parent and counter data
	// from the same dump so a removed tree still falls back to root discovery.
	if (stat('/tmp/anyflowqos-tree-' + dev)) {
		let classes = run('tc -s class show dev ' + dev + ' 2>/dev/null');
		let parent = match(classes || '', /(^|\n)class (hfsc|htb) 1:1 (parent 1:|root) /);
		if (parent) {
			let tree = summarize_classes(parent[2], '1:', classes, pressure);
			if (tree.lanes && (tree.unlimited || tree.rate_kbit > 0)) return tree;
		}
	}
	let out = run('tc -s -j qdisc show dev ' + dev + ' 2>/dev/null');
	if (out == null) return null;
	// HTB / HFSC: tc's JSON for an hfsc root is not valid JSON ("options":{default 13 }). Take the kind and handle
	// from the JSON text itself, so a Light / Hybrid read costs two tc runs instead of three and no parse exception.
	let head = match(out, /"kind":"(htb|hfsc)","handle":"([0-9a-f]+:)","root":true/);
	if (!head) {
		let qdiscs = null;
		try { qdiscs = json(out); } catch (e) { }
		let root = qdiscs ? filter(qdiscs, q => q.root == true || q.parent == 'root')[0] : null;
		if (root && !(root.kind in ['htb', 'hfsc'])) {
			try { return summarize(qdiscs); } catch (e) { return null; }
		}
		head = match(run('tc qdisc show dev ' + dev + ' root 2>/dev/null') || '', /^qdisc (htb|hfsc) ([0-9a-f]+:) root/);
	}
	if (!head) return null;
	try { return summarize_classes(head[1], head[2], run('tc -s class show dev ' + dev + ' 2>/dev/null'), pressure); } catch (e) { return null; }
};
