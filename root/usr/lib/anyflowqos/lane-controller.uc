#!/usr/bin/ucode
'use strict';
import { readfile, popen, stat } from 'fs';

function unit(value, units) {
	let m = match(value || '', /^([0-9.]+)([A-Za-z]+)$/);
	return m && m[2] in units ? +m[1] * units[m[2]] : null;
}

// Read bytes, backlog, and the effective guarantees from a single tc class dump.
function parse_classes(text, direction) {
	let out = {}, lane = null;
	let scales = { bit: 0.001, Kbit: 1, Mbit: 1000, Gbit: 1000000 };
	for (let line in split(text || '', '\n')) {
		let w = split(trim(line), /\s+/);
		if (w[0] == 'class') {
			lane = null;
			if (w[2] == '1:1') {
				let ul = index(w, 'ul');
				if (ul >= 0) out.top = unit(w[ul + 6], scales);
			}
			if (w[2] != '1:11' && w[2] != '1:12') continue;
			let curve = index(w, 'rt');
			if (curve < 0) curve = index(w, 'sc');
			if (w[1] != 'hfsc' || curve < 0) continue;
			lane = { rate: unit(w[curve + 6], scales) };
			out[w[2] == '1:11' ? 'game' : 'voice'] = lane;
		} else if (lane && w[0] == 'Sent' && match(w[1] || '', /^[0-9]+$/)) {
			lane.bytes = +w[1];
			let drops = match(line, /\(dropped ([0-9]+),/);
			if (drops) lane.drops = +drops[1];
		} else if (lane && w[0] == 'backlog') {
			lane.backlog = unit(w[1], { b: 1, Kb: 1024, Mb: 1048576, Gb: 1073741824 });
		}
	}
	for (let key in ['game', 'voice']) {
		if (!out[key] && direction && direction[key].base == 0) {
			out[key] = { rate: 0, bytes: 0, drops: 0, backlog: 0 };
			continue;
		}
		let l = out[key];
		if (!l || !l.rate || l.bytes == null || l.drops == null || l.backlog == null) return null;
	}
	return out.top > 0 ? out : null;
}

function new_lane(base, cap) {
	return { base: base, cap: max(base, cap), target: base, previous: null, peaks: [] };
}

function decide(lane, at, demand, queued, effective, padding, hold) {
	// A standing backlog can conceal offered demand behind a saturated guarantee.
	// Probe by at least 5% in that case, even when the configured padding is zero.
	let required = queued ? max(demand, effective) : demand;
	// Pad the saved baseline as demand approaches it. Using the saved rate
	// keeps steady traffic from repeatedly raising its own guarantee.
	if (lane.base > 0 && demand >= lane.base * 0.70) required = max(required, lane.base);
	let target = required >= lane.base || queued
		? min(lane.cap, int((required * (100 + (queued ? max(5, padding) : padding)) + 99) / 100))
		: lane.base;
	// Confirm only the demand present in two consecutive samples. Keep peaks
	// in descending order: a newer equal or larger peak outlasts an older one.
	let confirmed = lane.previous == null ? lane.base : min(lane.previous, target);
	lane.previous = target;
	let peaks = lane.peaks;
	while (length(peaks) && at - peaks[0].at >= hold) shift(peaks);
	if (confirmed > lane.base) {
		while (length(peaks) && peaks[length(peaks)-1].rate <= confirmed) pop(peaks);
		push(peaks, { at: at, rate: confirmed });
	}
	let peak = length(peaks) ? peaks[0].rate : lane.base;
	let margin = max(min(50, lane.base * 0.10), lane.target * 0.03);
	if (peak == lane.base || peak == lane.cap || peak - lane.target >= margin || lane.target - peak >= margin)
		lane.target = peak;
	return lane.target;
}

function observe(lane, cur, last, at, interval, padding, hold) {
	let served = (cur.bytes - last.bytes) * 8 / (1000 * interval);
	let offered = max(0, served + (cur.backlog - last.backlog) * 8 / (1000 * interval));
	let busy_pressure = served >= 0.90 * cur.rate && (cur.backlog > 0 || cur.drops > last.drops);
	return decide(lane, at, offered, cur.backlog > 0 || busy_pressure, cur.rate, padding, hold);
}

function run(cmd) {
	let p = popen(cmd, 'r');
	if (!p) return null;
	let out = p.read('all');
	return p.close() == 0 ? out : null;
}

function setting(key, fallback, lo, hi) {
	let raw = getenv(key);
	return match(raw || '', /^[0-9]+$/) && +raw >= lo && +raw <= hi ? +raw : fallback;
}

function monotime() {
	let t = clock(true);
	return t[0] + t[1] / 1e9;
}

function marked(d) {
	return stat(d.marker + '.adaptive') || stat(d.marker + '.pending');
}

function apply_pair(d, g, v) {
	let script = getenv('AFQ_LANE_SHAPE') || '/usr/lib/anyflowqos/shape.sh';
	if (!match(script, /^\/[A-Za-z0-9_./-]+$/)) return null;
	let result = run('sh ' + script + ' lane-rate ' + d.name + ' ' + int(g) + ' ' + int(v));
	if (result == null || !match(trim(result), /^[0-9]+ [0-9]+$/)) return null;
	let pair = split(trim(result), ' ');
	return [+pair[0], +pair[1]];
}

function clear_samples(d) {
	d.prev = null;
	d.request = null;
	for (let key in ['game', 'voice']) {
		let lane = d[key];
		lane.previous = null; lane.peaks = []; lane.target = lane.base;
	}
}

function restore(d) {
	clear_samples(d);
	return !marked(d) || apply_pair(d, 0, 0) != null;
}

function matches_rate(a, b) { return a - b < 1 && b - a < 1; }

function tick(d, padding, hold) {
	let sample = parse_classes(run('tc -s class show dev ' + d.dev), d);
	let at = monotime();
	if (!sample) return restore(d);
	let prev = d.prev;
	if (prev && (at - prev.at > 2.5 || at <= prev.at ||
	    sample.game.bytes < prev.game.bytes || sample.voice.bytes < prev.voice.bytes ||
	    sample.game.drops < prev.game.drops || sample.voice.drops < prev.voice.drops)) {
		if (!restore(d)) return false;
		prev = null;
	}
	sample.at = at; d.prev = sample;
	if (!prev) return true;
	for (let key in ['game', 'voice']) {
		let lane = d[key], cur = sample[key], last = prev[key];
		if (lane.cap == lane.base) continue;
		observe(lane, cur, last, at, at - prev.at, padding, hold);
	}
	let g = d.game.target, v = d.voice.target;
	// A shared budget can clamp both requests. Retry after a change in demand, parent
	// rate or effective class rates, including when autorate restores the baseline.
	let req = g + ' ' + v + ' ' + sample.top;
	if (d.request == req && matches_rate(sample.game.rate, d.actual[0]) && matches_rate(sample.voice.rate, d.actual[1]))
		return true;
	let actual = (matches_rate(g, sample.game.rate) && matches_rate(v, sample.voice.rate)) ?
		[g, v] : apply_pair(d, g == d.game.base ? 0 : g, v == d.voice.base ? 0 : v);
	if (!actual) return false;
	d.actual = actual; d.request = req;
	return true;
}

function worker() {
	let dirs = [], padding = setting('PADDING', 25, 0, 100), hold = setting('HOLD', 60, 1, 3600);
	let generation_file = getenv('AFQ_LANE_GENERATION_FILE') || '/tmp/anyflowqos-lane-generation';
	for (let name in ['up', 'down']) {
		if (getenv('SHAPE_' + uc(name)) != '1') continue;
		let dev = getenv(name == 'up' ? 'DEV' : 'IFB');
		if (!match(dev || '', /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,14}$/)) die('invalid device\n');
		let d = { name: name, dev: dev, marker: '/tmp/anyflowqos-tree-' + dev };
		for (let key in ['game', 'voice']) {
			let suffix = uc(key) + '_' + uc(name);
			let base = setting(suffix, key == 'game' ? 10000 : 3000, 0, 10000000);
			let cap = setting('MAX_' + suffix, min(10000000, base * 2), 1, 10000000);
			d[key] = new_lane(base, getenv('ENABLE_' + uc(key)) == '1' ? cap : base);
		}
		push(dirs, d);
	}
	let stopping = false;
	signal('SIGTERM', () => { stopping = true; });
	signal('SIGINT', () => { stopping = true; });
	let ok = true;
	try {
		for (let d in dirs) if (!restore(d)) ok = false;
		while (ok && !stopping && length(dirs) &&
		       trim(readfile(generation_file) || '') == getenv('GENERATION')) {
			let start = monotime();
			let conflict = stat('/tmp/anyflowqos-conflict');
			for (let d in dirs) {
				if (stopping) break;
				if (!(conflict ? restore(d) : tick(d, padding, hold))) { ok = false; break; }
			}
			if (ok && !stopping) sleep(max(10, int(1000 * (1 + start - monotime()))));
		}
	} catch (e) { warn('adaptive lanes: ', e, '\n'); ok = false; }
	for (let d in dirs) if (!restore(d)) ok = false;
	return ok ? 0 : 1;
}

if (ARGV[0] != '--test') exit(worker());
