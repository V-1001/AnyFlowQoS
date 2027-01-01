'use strict';
// AnyFlowQoS Health readings, shared by rpcd (the Health page) and the watcher (optional 30-minute recording).
// Read-only: /proc and /sys only. CPU percentages need two samples; callers keep the previous one.
import { readfile, glob } from 'fs';

// Per core: [total, idle (idle+iowait), network (softirq), irq] jiffies from /proc/stat.
export function cpu_raw() {
	let out = [];
	for (let line in split(readfile('/proc/stat') || '', '\n')) {
		let m = match(line, /^cpu([0-9]+) +(.*)$/);
		if (!m) continue;
		let v = map(split(trim(m[2]), / +/), x => int(x)), total = 0;
		for (let x in v) total += x;
		push(out, [total, (v[3] || 0) + (v[4] || 0), v[6] || 0, v[5] || 0]);
	}
	return out;
};

// Busy and network-processing percent per core between two cpu_raw() samples.
export function cpu_pct(prev, cur) {
	let out = [];
	for (let i = 0; i < length(cur); i++) {
		let p = prev && prev[i], c = cur[i];
		let dt = p ? c[0] - p[0] : 0;
		if (dt <= 0) { push(out, { busy: null, net: null }); continue; }
		let busy = 100 * (dt - (c[1] - p[1])) / dt, net = 100 * ((c[2] - p[2]) + (c[3] - p[3])) / dt;
		push(out, { busy: int(busy * 10 + 0.5) / 10, net: int(net * 10 + 0.5) / 10 });
	}
	return out;
};

export function memory() {
	let total = 0, avail = 0;
	for (let line in split(readfile('/proc/meminfo') || '', '\n')) {
		let m = match(line, /^(MemTotal|MemAvailable): +([0-9]+)/);
		if (m && m[1] == 'MemTotal') total = int(m[2]);
		else if (m) avail = int(m[2]);
	}
	return { total_kb: total, available_kb: avail };
};

// Resident memory of AnyFlowQoS's own processes, in kB: the watcher (recognize.uc), the first-packet reader
// (firstpkt.uc) and its tcpdump on afqfp0.
export function process_kb() {
	let kb = 0;
	for (let d in glob('/proc/[0-9]*')) {
		let cmd = readfile(d + '/cmdline');
		if (!cmd || !(index(cmd, '/usr/lib/anyflowqos/') >= 0 || (index(cmd, 'tcpdump') == 0 && index(cmd, 'afqfp0') >= 0))) continue;
		let m = match(readfile(d + '/status') || '', /VmRSS:\s+([0-9]+)/);
		if (m) kb += int(m[1]);
	}
	return kb;
};

// Every temperature sensor the kernel exposes: hwmon (CPU package/cores, NVMe) and thermal zones, in °C.
export function temps() {
	let out = [];
	for (let h in glob('/sys/class/hwmon/hwmon*')) {
		let name = trim(readfile(h + '/name') || 'sensor');
		for (let f in glob(h + '/temp*_input')) {
			let v = int(trim(readfile(f) || ''));
			if (!v) continue;
			let label = trim(readfile(replace(f, '_input', '_label')) || '');
			push(out, { sensor: name, label: label || name, c: int(v / 100 + 0.5) / 10 });
		}
	}
	for (let z in glob('/sys/class/thermal/thermal_zone*')) {
		let v = int(trim(readfile(z + '/temp') || ''));
		if (v) push(out, { sensor: 'thermal', label: trim(readfile(z + '/type') || 'zone'), c: int(v / 100 + 0.5) / 10 });
	}
	return out;
};
