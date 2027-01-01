import { resolve_scope, eligible } from 'anyflowqos.lan';
import { valid_catalog } from 'anyflowqos.catalog';
// AnyFlowQoS rpcd backend: ubus object "anyflowqos" with five narrow methods. No shell from callers' input:
// set_config validates every field (anyflowqos.lib, same rules as the service) before writing UCI.
'use strict';
import { cursor } from 'uci';
import { detection_scope, merged_never, migrate_scope } from 'anyflowqos.scope';
import { popen, readfile, writefile, stat, mkdir, unlink, open, rename } from 'fs';
import * as lib from 'anyflowqos.lib';
import { read_cake } from 'anyflowqos.cake';
import { world_header } from 'anyflowqos.world';
import * as health from 'anyflowqos.health';
import * as joinsig from 'anyflowqos.joinsig';
import * as learned from 'anyflowqos.learned';
import * as applications from 'anyflowqos.app_history';
import * as hostname_history from 'anyflowqos.hostname_history';

const NAME = /^[A-Za-z0-9 _.()+-]{1,32}$/;

function cmd_json(c) {
	let p = popen(c, 'r');
	if (!p) return null;
	let out = p.read('all');
	p.close();
	try { return json(out); } catch (e) { return null; }
}

// Master switch: global.mode = active (normal), monitor (read-only, nothing that touches traffic) or off.
function mode_of(g) { return g.mode in ['monitor', 'active'] ? g.mode : 'off'; }   // missing = off (new installs)
// Whether the router's watcher (recognize.uc) runs: in Monitor only and Active (read-only while QoS is unticked).
function watcher_on(g) { return mode_of(g) != 'off'; }

// The WAN device OpenWrt itself uses (netifd's wan interface), shown next to the one AnyFlowQoS shapes.
function wan_resolved() {
	let st = cmd_json('ubus call network.interface.wan status 2>/dev/null');
	return st ? (st.l3_device || st.device || null) : null;
}

function applied_revision(g) {
    let rev=g.apply_revision;
    if (!rev) return true;
    return trim(readfile('/tmp/anyflowqos-applied-rev') || '')==rev &&
        (mode_of(g)=='off' || trim(readfile('/tmp/anyflowqos-watcher-rev') || '')==rev);
}

function lane_max(g, lane, direction) {
	let key = lane + '_' + direction;
	let fallback = 2 * int(g[key] || (lane == 'game' ? 10000 : 3000));
	return int(g['lane_max_' + key] ?? (fallback > 10000000 ? 10000000 : fallback));
}


// Only resolve ties for the device picker. Keep all IPs available to flow recognition.
function picker_devices(cur, lans) {
	let hosts = lib.lan_hosts(lans), seen = {}, duplicate = false;
	let rows = filter(values(hosts), h => !match(h.ip, /^169\.254\./));
	for (let h in rows) {
		if (seen[h.mac]) duplicate = true;
		seen[h.mac] = true;
	}
	if (!duplicate) return rows;

	function prefer(ip, mac, rank) {
		let h = hosts[ip];
		if (h && h.mac == lc(mac) && (h.preference || 0) < rank) h.preference = rank;
	}
	cur.foreach('dhcp', 'host', h => {
		if (type(h.ip) != 'string') return;
		let macs = type(h.mac) == 'array' ? h.mac : split(trim(h.mac || ''), /[ \t]+/);
		for (let m in macs) if (type(m) == 'string') prefer(h.ip, m, 1);
	});
	let p = popen('/sbin/ip -4 neigh show nud reachable 2>/dev/null', 'r');
	if (p) {
		let neighbors = p.read('all') || '';
		p.close();
		for (let line in split(neighbors, '\n')) {
			let w = split(trim(line), /[ \t]+/);
			if (length(w) >= 6 && w[1] == 'dev' && w[2] in lans && w[3] == 'lladdr' && w[5] == 'REACHABLE')
				prefer(w[0], w[4], 2);
		}
	}
	for (let line in split(readfile('/tmp/dhcp.leases') || '', '\n')) {
		let w = split(trim(line), /[ \t]+/);
		if (length(w) >= 4 && (!int(w[0]) || int(w[0]) > time())) prefer(w[2], w[1], 3);
	}
	return rows;
}

function fp_list(v) { return type(v)=='array' ? v : (v ? [v] : []); }
function get_config() {
	let cur = cursor(), g = cur.get_all('anyflowqos', 'global') || {}, groups = [], flows = [], ifs = lib.ifaces(cur);
	let scope = detection_scope(g);
	cur.foreach('anyflowqos', 'group', s => {
		let whole = s.restricted == '1' && s.match_all == '1';
		push(groups, { name:s.name, queue:s.queue, fallback:s.fallback || null, shape:s.shape == '1',
		               members:lib.group_macs(s), match_all:whole, exclusive:whole && s.exclusive == '1',
		               ...lib.device_scopes(s) });
	});
	cur.foreach('anyflowqos', 'flow', s => {
		push(flows, { name: s.name, group: s.group,
                      port_limits: type(s.port_limit) == 'array' ? s.port_limit : (s.port_limit ? [s.port_limit] : []), enabled: s.enabled != '0', apply: s.apply != '0',
		              application:s.application || '', hostnames: type(s.hostname) == 'array' ? s.hostname : (s.hostname ? [s.hostname] : []), servers: s.server || [], up_mean: s.up_mean || [], disabled_joins: s.disabled_join || [], joins: type(s.join) == 'array' ? s.join : (s.join ? [s.join] : []), endpoints: type(s.endpoint) == 'array' ? s.endpoint : (s.endpoint ? [s.endpoint] : []) });
	});
	return {
		global: { enabled: g.enabled == '1', rate_up: int(g.rate_up), rate_down: int(g.rate_down), overhead: int(g.overhead),
		          mpu: int(g.mpu), when: g.when, mode: mode_of(g), tag: g.tag != '0', hold: int(g.hold), wan_if: g.wan_if, lan_if: g.lan_if, wan_active: ifs.wan, ifb: g.ifb || 'ifb-afq', lans: ifs.lans, follow_wan: ifs.follow_wan, recognize: g.recognize == '1',
		          interactive_bytes: int(g.interactive_bytes || 600), bulk_pps: int(g.bulk_pps || 250),
		          // 0.9.64.65: Downloads rate in Mbps (0 = off), and auto-prioritize / first-packet capture for chosen devices only
		          hostname_memory:int(g.hostname_memory ?? 15), bulk_protocol:g.bulk_protocol || 'both', bulk_parallel:g.bulk_parallel != '0', bulk_connections:int(g.bulk_connections || 3), bulk_min_bytes:int(g.bulk_min_bytes || 1000000), bulk_enter:int(g.bulk_enter || 6), bulk_release:int(g.bulk_release || 10),
                  bulk_detect: (g.bulk_detect ?? g.auto) == '1', bulk_mbps: g.bulk_mbps != null ? int(g.bulk_mbps) : 50, auto_limit: scope.auto_scope == 'include',
		          auto_scope: scope.auto_scope, bulk_scope: scope.bulk_scope, bulk_skip_vpn: scope.bulk_skip_vpn,
		          auto_never_device: scope.auto_never_device, bulk_never_device: scope.bulk_never_device,
		          bulk_device: scope.bulk_device, bulk_exclude: scope.bulk_exclude,
		          auto_device: scope.auto_device, firstpkt_limit: g.firstpkt_limit == '1',
                  firstpkt_scope: g.firstpkt_limit == '1' ? (g.firstpkt_scope || 'legacy') : 'all',
                  firstpkt_group: fp_list(g.firstpkt_group), firstpkt_device: fp_list(g.firstpkt_device),
		          auto_destination:g.auto_destination || 'automatic', auto_fallback:g.auto_fallback || 'voice',
                  auto_reassess:g.auto_reassess != '0', auto_mirror: g.auto_mirror != '0', auto_skip_web: g.auto_skip_web != '0', auto_skip_vpn: scope.auto_skip_vpn,
		          auto_exclude: scope.auto_exclude, auto: g.auto == '1', auto_shape: g.auto_shape != '0',
		          // Per-direction shaping and link-layer settings (defaults keep an upgraded router's current behavior)
		          multi_queue: g.multi_queue == '1', shape_down: g.shape_down != '0', shape_up: g.shape_up != '0', framing: g.framing || 'noatm',
		          ack_filter: g.ack_filter == '1', rtt: g.rtt || 'internet', wan_resolved: wan_resolved(),
		          rate_mode: g.rate_mode == 'adaptive' ? 'adaptive' : 'fixed', ar_dl: g.ar_dl == '1', ar_ul: g.ar_ul == '1',
		          ar_dl_min: int(g.ar_dl_min || 0) || null, ar_dl_base: int(g.ar_dl_base || 0) || null, ar_dl_max: int(g.ar_dl_max || 0) || null,
		          engine: g.engine in ['light', 'hybrid', 'custom'] ? g.engine : 'cake',
		          custom_sched: g.custom_sched == 'htb' ? 'htb' : 'hfsc', custom_q_game: g.custom_q_game || 'fq_codel', custom_q_voice: g.custom_q_voice || 'fq_codel',
		          custom_on_game: g.custom_on_game != '0', custom_on_voice: g.custom_on_voice != '0', custom_on_video: g.custom_on_video != '0',
		          custom_on_buffer: g.custom_on_buffer == '1', custom_on_bulk: g.custom_on_bulk != '0', custom_q_buffer: g.custom_q_buffer || 'fq_codel',
		          custom_q_video: g.custom_q_video || 'cake', custom_q_be: g.custom_q_be || 'cake', custom_q_bulk: g.custom_q_bulk || 'fq_codel',
		          lane_advisor: g.lane_advisor == '1', lane_adaptive: g.lane_adaptive == '1', lane_adaptive_game: g.lane_adaptive_game != '0', lane_adaptive_voice: g.lane_adaptive_voice != '0',
		          lane_padding: int(g.lane_padding ?? 25), lane_hold: int(g.lane_hold ?? 60),
		          lane_max_game_up: lane_max(g,'game','up'), lane_max_game_down: lane_max(g,'game','down'),
		          lane_max_voice_up: lane_max(g,'voice','up'), lane_max_voice_down: lane_max(g,'voice','down'),
		          game_down: int(g.game_down || 10000), game_up: int(g.game_up || 10000), voice_down: int(g.voice_down || 3000), voice_up: int(g.voice_up || 3000),
		          ar_ul_min: int(g.ar_ul_min || 0) || null, ar_ul_base: int(g.ar_ul_base || 0) || null, ar_ul_max: int(g.ar_ul_max || 0) || null,
		          honor_dscp: g.honor_dscp != '0', owners_auto: g.owners_auto == '1', core_auto: g.core_auto == '1',
		          hostname_recognition: g.hostname_recognition == '1', firstpkt: g.firstpkt == '1', firstpkt_available: !!stat('/usr/sbin/tcpdump') || !!stat('/usr/bin/tcpdump'),
		          firstpkt_size: (stat('/tmp/anyflowqos-firstpkt.json') || {}).size || 0,
		          autorate_installed: !!stat('/usr/lib/anyflowqos/autorate/cake-autorate.sh') && !!(stat('/bin/bash') || stat('/usr/bin/bash')) && !!(stat('/usr/bin/fping') || stat('/usr/sbin/fping')), health: g.health != '0', health_interval: int(g.health_interval || 2), health_keep: int(g.health_keep || 1) },
		revision:g.apply_revision, applied:applied_revision(g), groups, flows, devices: picker_devices(cur, ifs.lans),
		// What the one-time 'Low latency' -> Gaming / Voice move did (the page shows it once).
		queue_migration: (() => { try { return json(readfile('/etc/anyflowqos/queue-migration.json') || 'null'); } catch (e) { return null; } })()   // obs_read is declared further down
	};
}

function check_int(v, lo, hi, what) {
	if (type(v) != 'int' || v < lo || v > hi) die(`${what} must be a whole number from ${lo} to ${hi}`);
	return v;
}


function check_mac_list(k, list, limit) {
	if (type(list) != 'array' || length(list) > limit) die(k + ' must contain at most ' + limit + ' entries');
	for (let mac in list) if (!lib.valid_mac(mac)) die('Invalid device address in ' + k);
}

function set_config(req) {
	let a = req.args, cur = cursor(), out = [];
	let previous = readfile('/etc/config/anyflowqos');
	let prior_rev = cur.get('anyflowqos','global','apply_revision') || '';
	if (a.global != null) {
		let g = a.global;
		if (type(g) != 'object') die('global must be an object');
		for (let k in keys(g))
			if (!(k in ['multi_queue', 'health', 'health_interval', 'health_keep', 'shape_down', 'shape_up', 'framing', 'ack_filter', 'rtt', 'mode', 'enabled', 'tag', 'rate_up', 'rate_down', 'overhead', 'mpu', 'when', 'hold', 'recognize', 'auto', 'interactive_bytes',
			            'bulk_pps', 'auto_destination', 'auto_fallback', 'auto_reassess', 'auto_mirror', 'auto_skip_web', 'auto_skip_vpn', 'auto_shape','auto_exclude',
			            'hostname_memory', 'bulk_protocol', 'bulk_parallel', 'bulk_connections', 'bulk_min_bytes', 'bulk_enter', 'bulk_release', 'bulk_mbps', 'honor_dscp', 'owners_auto', 'core_auto', 'hostname_recognition', 'bulk_detect', 'bulk_scope', 'bulk_device', 'bulk_exclude', 'bulk_skip_vpn', 'auto_scope', 'auto_limit', 'auto_device', 'auto_never_device', 'bulk_never_device', 'firstpkt_limit', 'firstpkt_scope', 'firstpkt_device', 'firstpkt_group',
			            'rate_mode', 'ar_dl', 'ar_ul', 'ar_dl_min', 'ar_dl_base', 'ar_dl_max', 'ar_ul_min', 'ar_ul_base', 'ar_ul_max', 'firstpkt',
			            'lane_advisor', 'lane_adaptive', 'lane_adaptive_game', 'lane_adaptive_voice', 'lane_padding', 'lane_hold',
			            'lane_max_game_up', 'lane_max_game_down', 'lane_max_voice_up', 'lane_max_voice_down',
			            'engine', 'game_down', 'game_up', 'voice_down', 'voice_up',
			            'custom_on_game', 'custom_on_voice', 'custom_on_video', 'custom_on_buffer', 'custom_on_bulk', 'custom_sched', 'custom_q_game', 'custom_q_voice', 'custom_q_video', 'custom_q_buffer', 'custom_q_be', 'custom_q_bulk'])) die(`unknown setting "${k}"`);
		// Snapshot the old shared filters before applying even a one-field Auto edit.
		let legacy = cur.get_all('anyflowqos','global') || {};
		if (g.hostname_recognition === true && legacy.hostname_recognition != '1') {
			if (!stat('/usr/lib/anyflowqos/hostnames.sh')) die('Hostname recognition observer is missing.');
			let check = popen('sh /usr/lib/anyflowqos/hostnames.sh --check 2>&1','r');
			if (!check) die('Could not check hostname recognition support.');
			let reason = trim(check.read('all') || '');
			if (check.close() != 0 || reason != 'ok')
				die('Hostname recognition unavailable: ' + (reason || 'observer capability check failed'));
		}
		// A restored old file can be edited before the deployment migration runs.
		for (let prefix in ['auto','bulk']) {
			let mode = prefix + '_scope', devices = prefix + '_device';
			if (!(mode in g) && devices in g && !(prefix == 'auto' && 'auto_limit' in g) &&
			    (legacy[mode] ?? (prefix == 'bulk' ? legacy.auto_scope : null)) == 'exclude') g[mode] = 'exclude';
		}
		let previous = detection_scope(legacy);
		migrate_scope(cur);
		let prior = cur.get_all('anyflowqos', 'global') || {}, scope = detection_scope(prior);
		if (prior.bulk_scope == null) {
			let changed = false;
			for (let k in keys(g)) {
				if (k in scope && sprintf('%J', g[k]) != sprintf('%J', scope[k])) changed = true;
				if (k == 'auto_limit' && !('auto_scope' in g) && g[k] !== (scope.auto_scope == 'include')) changed = true;
			}
			for (let k in ['bulk_scope', 'bulk_device', 'bulk_exclude', 'bulk_skip_vpn']) {
				if (changed && !(k in g)) g[k] = scope[k];
				else if (!changed) delete g[k];
			}
		}
		if ('auto_limit' in g && type(g.auto_limit) != 'bool') die('auto_limit must be true or false');
		if ('auto_limit' in g && !('auto_scope' in g)) g.auto_scope = g.auto_limit ? 'include' : 'all';
		for (let prefix in ['auto','bulk']) {
			let mode = prefix + '_scope', devices = prefix + '_device', never = prefix + '_never_device';
			if (g[mode] != 'exclude') continue;
			let stored_mode = legacy[mode] ?? (prefix == 'bulk' ? legacy.auto_scope : null);
			let raw_devices = legacy[devices] ?? (prefix == 'bulk' && legacy.bulk_scope == null ? legacy.auto_device : null);
			function list(v) { return type(v) == 'array' ? v : (v ? [v] : []); }
			let selected = devices in g ? g[devices] : stored_mode == 'exclude' ? list(raw_devices) : previous[devices];
			let denied = never in g ? g[never] : stored_mode == 'exclude' ? list(legacy[never]) : previous[never];
			check_mac_list(devices, selected, 256);
			check_mac_list(never, denied, 512);
			g[never] = merged_never(selected, denied);
			g[devices] = [];
			g[mode] = 'all';
		}
		for (let k in ['auto_scope','bulk_scope']) if (k in g) {
			if (!(g[k] in ['all','include'])) die(k + ' must be all or include');
			cur.set('anyflowqos','global',k,g[k]);
		}
		if ('auto_scope' in g) g.auto_limit = g.auto_scope == 'include';
		if ('enabled' in g) { if (type(g.enabled) != 'bool') die('enabled must be true or false'); cur.set('anyflowqos', 'global', 'enabled', g.enabled ? '1' : '0'); }
		if ('rate_up' in g) cur.set('anyflowqos', 'global', 'rate_up', '' + lib.parse_rate(g.rate_up));
		if ('rate_down' in g) cur.set('anyflowqos', 'global', 'rate_down', '' + lib.parse_rate(g.rate_down));
		if ('overhead' in g) cur.set('anyflowqos', 'global', 'overhead', '' + check_int(g.overhead, 0, 256, 'overhead'));
		if ('mpu' in g) cur.set('anyflowqos', 'global', 'mpu', '' + check_int(g.mpu, 0, 256, 'mpu'));
		if ('hold' in g) cur.set('anyflowqos', 'global', 'hold', '' + check_int(g.hold, 0, 3600, 'hold'));
		for (let b in ['custom_on_game', 'custom_on_voice', 'custom_on_video', 'custom_on_buffer', 'custom_on_bulk', 'lane_advisor', 'lane_adaptive', 'lane_adaptive_game', 'lane_adaptive_voice', 'multi_queue', 'health', 'shape_down', 'shape_up', 'ack_filter', 'tag', 'recognize', 'auto', 'honor_dscp', 'owners_auto', 'core_auto', 'hostname_recognition', 'bulk_detect', 'bulk_parallel', 'auto_reassess', 'auto_mirror', 'auto_skip_web', 'auto_skip_vpn', 'bulk_skip_vpn', 'auto_shape', 'auto_limit', 'firstpkt_limit'])
			if (b in g) { if (type(g[b]) != 'bool') die(`${b} must be true or false`); cur.set('anyflowqos', 'global', b, g[b] ? '1' : '0'); }
		for (let k in ['auto_exclude', 'bulk_exclude', 'auto_device', 'bulk_device', 'auto_never_device', 'bulk_never_device']) if (k in g) {
			let list = g[k];
			if (k == 'auto_exclude' || k == 'bulk_exclude') {
				if (type(list) != 'array' || length(list) > 256) die(k + ' must contain at most 256 entries');
				for (let item in list) lib.exclusion(item);
			} else check_mac_list(k, list, (k == 'auto_never_device' || k == 'bulk_never_device') ? 512 : 256);
			if (length(list)) cur.set('anyflowqos','global',k,list);
			else cur.delete('anyflowqos','global',k);
		}
		if ('interactive_bytes' in g) cur.set('anyflowqos', 'global', 'interactive_bytes', '' + check_int(g.interactive_bytes, 64, 1500, 'interactive_bytes'));
		if ('bulk_pps' in g) cur.set('anyflowqos', 'global', 'bulk_pps', '' + check_int(g.bulk_pps, 0, 100000, 'bulk_pps'));
		if ('hostname_memory' in g) {
            if (type(g.hostname_memory)!='int' || !(g.hostname_memory in [0,5,15,30])) die('Hostname memory must be off, 5, 15 or 30 minutes');
            cur.set('anyflowqos','global','hostname_memory',''+g.hostname_memory);
        }
        for (let key in ['auto_destination','auto_fallback']) {
            if (!(key in g)) continue;
            if (!(g[key] in ['gaming','voice']) && !(key == 'auto_destination' && g[key] == 'automatic'))
                die('Invalid auto-prioritize lane');
            cur.set('anyflowqos','global',key,g[key]);
        }
        if ('bulk_protocol' in g) {
            if (!(g.bulk_protocol in ['both','tcp','udp'])) die('Invalid Bulk protocol');
            cur.set('anyflowqos','global','bulk_protocol',g.bulk_protocol);
        }
        if ('bulk_connections' in g) cur.set('anyflowqos','global','bulk_connections',''+check_int(g.bulk_connections,2,64,'bulk_connections'));
        if ('bulk_min_bytes' in g) cur.set('anyflowqos','global','bulk_min_bytes',''+check_int(g.bulk_min_bytes,1,1000000000,'bulk_min_bytes'));
        if ('bulk_enter' in g) cur.set('anyflowqos','global','bulk_enter',''+check_int(g.bulk_enter,2,300,'bulk_enter'));
        if ('bulk_release' in g) cur.set('anyflowqos','global','bulk_release',''+check_int(g.bulk_release,2,600,'bulk_release'));
        if ('bulk_mbps' in g) cur.set('anyflowqos', 'global', 'bulk_mbps', '' + check_int(g.bulk_mbps, 0, 100000, 'bulk_mbps'));
		if ('health_keep' in g) { if (!(g.health_keep in [1, 6, 12, 24])) die('health_keep must be 1, 6, 12 or 24 hours'); cur.set('anyflowqos', 'global', 'health_keep', '' + g.health_keep); }
		if ('health_interval' in g) { if (!(g.health_interval in [2, 5, 10])) die('health_interval must be 2, 5 or 10'); cur.set('anyflowqos', 'global', 'health_interval', '' + g.health_interval); }
		if ('framing' in g) { if (!(g.framing in ['noatm', 'atm', 'ptm'])) die('framing must be noatm, atm or ptm'); cur.set('anyflowqos', 'global', 'framing', g.framing); }
		if ('rtt' in g) { if (!(g.rtt in ['datacentre', 'lan', 'metro', 'regional', 'internet', 'oceanic', 'satellite', 'interplanetary'])) die('rtt must be a CAKE RTT preset'); cur.set('anyflowqos', 'global', 'rtt', g.rtt); }
		if ('mode' in g) { if (!(g.mode in ['off', 'monitor', 'active'])) die('mode must be off, monitor or active'); cur.set('anyflowqos', 'global', 'mode', g.mode); }
		if ('when' in g) { if (!(g.when in ['always', 'active', 'mark'])) die('when must be always, active or mark'); cur.set('anyflowqos', 'global', 'when', g.when); }
		// Adaptive CAKE (cake-autorate): Rate control and per-direction min / base / max in kbit/s.
		if ('rate_mode' in g) { if (!(g.rate_mode in ['fixed', 'adaptive'])) die('rate_mode must be fixed or adaptive'); cur.set('anyflowqos', 'global', 'rate_mode', g.rate_mode); }
		// Shaping engine and Hybrid lane sizes (kbit/s). Game + Voice must stay at or under half of each direction's rate.
		if ('engine' in g) { if (!(g.engine in ['cake', 'light', 'hybrid', 'custom'])) die('engine must be cake, light, hybrid or custom'); cur.set('anyflowqos', 'global', 'engine', g.engine); }
		// Custom engine: lane scheduler and the queue in each lane. FIFO only for the Game and Voice lanes.
		if ('custom_sched' in g) { if (!(g.custom_sched in ['hfsc', 'htb'])) die('custom_sched must be hfsc or htb'); cur.set('anyflowqos', 'global', 'custom_sched', g.custom_sched); }
		for (let b in ['custom_q_game', 'custom_q_voice', 'custom_q_video', 'custom_q_buffer', 'custom_q_be', 'custom_q_bulk'])
			if (b in g) {
				let ok = (b in ['custom_q_game', 'custom_q_voice']) ? ['fq_codel', 'cake', 'fifo'] : ['fq_codel', 'cake'];
				if (!(g[b] in ok)) die(`${b} must be one of ${join(', ', ok)}`);
				cur.set('anyflowqos', 'global', b, g[b]);
			}
		if ('lane_padding' in g) cur.set('anyflowqos', 'global', 'lane_padding', '' + check_int(g.lane_padding, 0, 100, 'lane_padding'));
		if ('lane_hold' in g) {
			if (type(g.lane_hold) != 'int' || !(g.lane_hold in [15,30,60,120])) die('lane_hold must be 15, 30, 60 or 120 seconds');
			cur.set('anyflowqos', 'global', 'lane_hold', '' + g.lane_hold);
		}
		for (let b in ['lane_max_game_up', 'lane_max_game_down', 'lane_max_voice_up', 'lane_max_voice_down', 'game_down', 'game_up', 'voice_down', 'voice_up'])
			if (b in g) cur.set('anyflowqos', 'global', b, '' + check_int(g[b], 100, 10000000, b));
		for (let b in ['ar_dl', 'ar_ul']) if (b in g) { if (type(g[b]) != 'bool') die(`${b} must be true or false`); cur.set('anyflowqos', 'global', b, g[b] ? '1' : '0'); }
		for (let d in ['dl', 'ul']) {
			let r = {};
			for (let b in ['min', 'base', 'max']) if (('ar_' + d + '_' + b) in g) r[b] = lib.parse_rate(g['ar_' + d + '_' + b]);
			if (r.min != null && r.max != null && r.min > r.max) die(`adaptive ${d}: minimum is above maximum`);
			if (r.base != null && ((r.min != null && r.base < r.min) || (r.max != null && r.base > r.max))) die(`adaptive ${d}: base must be between minimum and maximum`);
			for (let b in keys(r)) cur.set('anyflowqos', 'global', 'ar_' + d + '_' + b, '' + r[b]);
		}
		let cfg = cur.get_all('anyflowqos','global');
		if (cfg.lane_adaptive == '1' && (cfg.engine == 'hybrid' || (cfg.engine == 'custom' && cfg.custom_sched != 'htb')))
			for (let lane in ['game','voice']) for (let d in ['down','up']) {
				let base = int(cfg[lane + '_' + d] || (lane == 'game' ? 10000 : 3000));
				if ((cfg.engine != 'custom' || cfg['custom_on_' + lane] != '0') && cfg['lane_adaptive_' + lane] != '0' && lane_max(cfg,lane,d) < base)
					die(`${lane} ${d}load maximum must be at least the saved lane size`);
			}
		for (let d in ['down', 'up']) {
			let rate = int(cur.get('anyflowqos', 'global', 'rate_' + d) || 900000);
			let lanes = 0;
			for (let lane in ['game', 'voice'])
				if (cfg.engine != 'custom' || cfg['custom_on_' + lane] != '0')
					lanes += int(cfg[lane + '_' + d] || (lane == 'game' ? 10000 : 3000));
			if ((cur.get('anyflowqos', 'global', 'engine') || 'cake') in ['hybrid', 'custom'] && lanes * 2 > rate)
				die(`${d}load: Game + Voice lanes (${lanes} kbit/s) must be at most half the ${d}load rate (${rate} kbit/s)`);
			let ar = d == 'down' ? 'ar_dl' : 'ar_ul';
			if (cfg.rate_mode != 'adaptive' || cfg[ar] != '1' || cfg['shape_'+d] == '0') continue;
			// Single-field updates use the same effective defaults as autorate.sh.
			// A legacy range can still be disabled or repaired independently.
			let range_changed = 'rate_mode' in g || ar in g || ('rate_'+d) in g || ('shape_'+d) in g ||
				(ar+'_min') in g || (ar+'_base') in g || (ar+'_max') in g;
			let minimum = int(cfg[ar+'_min']) || int(rate/2);
			let base = int(cfg[ar+'_base']) || rate, maximum = int(cfg[ar+'_max']) || rate;
			if (range_changed && (minimum > base || base > maximum))
				die(`adaptive ${d}load: minimum, base and maximum must be in ascending order`);
			let floor_changed = 'engine' in g || 'custom_on_game' in g || 'custom_on_voice' in g ||
				('game_'+d) in g || ('voice_'+d) in g;
			if ((range_changed || floor_changed) && cfg.engine in ['hybrid','custom'] && lanes*2 > minimum)
				die(`${d}load: Game + Voice lanes (${lanes} kbit/s) must be at most half the adaptive minimum (${minimum} kbit/s)`);
		}
		if ((cur.get('anyflowqos', 'global', 'engine') || 'cake') != 'cake' && cur.get('anyflowqos', 'global', 'multi_queue') == '1')
			die('Multi-queue CAKE works with the CAKE engine only');
		if ('firstpkt_scope' in g) {
            let mode=g.firstpkt_scope;
            if (!(mode in ['legacy','all','flows','selected'])) die('Unknown first-packet scope');
            if ('firstpkt_limit' in g && g.firstpkt_limit != (mode!='all')) die('Conflicting first-packet settings');
            cur.set('anyflowqos','global','firstpkt_limit',mode=='all'?'0':'1');
            cur.set('anyflowqos','global','firstpkt_scope',mode);
        }
        for (let k in ['firstpkt_device','firstpkt_group']) if (k in g) {
            let items=g[k];
            if (k=='firstpkt_device') check_mac_list(k,items,512);
            else {
                if (type(items)!='array' || length(items)>256) die('Invalid first-packet groups');
                for (let id in items) if (type(id)!='string'||!match(id,/^[a-zA-Z0-9_.-]{1,128}$/)) die('Invalid device group ID');
            }
            if (length(items)) cur.set('anyflowqos','global',k,items);
            else cur.delete('anyflowqos','global',k);
        }
        let fp_cfg=cur.get_all('anyflowqos','global');
        if (('firstpkt_scope' in g || 'firstpkt_device' in g || 'firstpkt_group' in g || 'firstpkt' in g) &&
            fp_cfg.firstpkt=='1' && fp_cfg.firstpkt_limit=='1' && fp_cfg.firstpkt_scope=='selected' &&
            !length(fp_list(fp_cfg.firstpkt_device)) && !length(fp_list(fp_cfg.firstpkt_group)))
            die('Choose a device or device group for first-packet inspection');
        if ('firstpkt' in g) { if (type(g.firstpkt) != 'bool') die('firstpkt must be true or false'); cur.set('anyflowqos', 'global', 'firstpkt', g.firstpkt ? '1' : '0'); }
		push(out, 'global');
	}
	if (a.groups != null || a.flows != null) {
		if (type(a.groups) != 'array' || type(a.flows) != 'array') die('groups and flows must be sent together, as lists');
		if (length(a.groups) > lib.LIMITS.groups || length(a.flows) > lib.LIMITS.flows) die('too many groups or flows');
		let names = {}, total = 0, prior_apps = {}, app_names = {}, prior_names = {}, prior_limits = {}, prior_disabled = {};
		cur.foreach('anyflowqos', 'flow', s => {
            prior_apps[s.name] = s.application || '';
            prior_disabled[s.name] = s.disabled_join || [];
            prior_limits[s.name] = type(s.port_limit) == 'array' ? s.port_limit : (s.port_limit ? [s.port_limit] : []);
            prior_names[s.name] = type(s.hostname) == 'array' ? s.hostname : (s.hostname ? [s.hostname] : []); });
		// A legacy client can replace the group list without knowing about fallback.
		// null explicitly clears a selection on clients that expose the control.
		let previous = {}, device_defaults = {};
		cur.foreach('anyflowqos', 'group', s => { previous[s.name] = { fallback:s.fallback, match_all:s.restricted == '1' && s.match_all == '1', exclusive:s.exclusive == '1', ...lib.device_scopes(s) }; });
		for (let g in a.groups) {
			if (type(g) != 'object' || type(g.name) != 'string' || !match(g.name, NAME)) die('each group needs a simple name (letters, digits, spaces)');
			if (!(g.queue in lib.QUEUES)) die(`group "${g.name}" has unknown queue "${g.queue}"`);
			if (!('fallback' in g)) {
				let old = previous[g.name]?.fallback;
				g.fallback = old != g.queue && g.queue != 'Best effort' ? old : null;
			}
			if (g.fallback != null &&
			    (type(g.fallback) != 'string' || !(g.fallback in lib.QUEUES) ||
			     g.fallback == 'Low latency' || g.fallback == g.queue || g.queue == 'Best effort'))
				die(`group "${g.name}" needs one fallback different from its primary, or Automatic`);
			if (g.members != null) {
                if (type(g.members) != 'array' || length(g.members) > 256) die('Invalid FlowMatch selection');
                for (let mac in g.members) if (!lib.valid_mac(mac)) die('Invalid FlowMatch device');
            }
            if (!('match_all' in g)) g.match_all = g.members != null && previous[g.name]?.match_all == true;
            if (type(g.match_all) != 'bool') die('Match all traffic must be true or false');
            if (!('exclusive' in g)) g.exclusive = g.match_all && previous[g.name]?.exclusive == true;
            if (type(g.exclusive) != 'bool' || (g.exclusive && !g.match_all))
                die('Exclusive queue requires Match all traffic from these devices');
            if (g.match_all && g.members == null) die('Select device groups before matching all their traffic');
            let explicit = ('defaults' in g) || ('locked' in g), old = previous[g.name];
            if (explicit && (!('defaults' in g) || !('locked' in g))) die('Incomplete device assignments');
            for (let mode in ['defaults','locked']) {
                let legacy = g.match_all && (mode == 'locked') == g.exclusive ? g.members : [];
                if (!explicit) g[mode] = g.match_all || old?.match_all ? legacy : (old?.[mode] || []);
                if (type(g[mode]) != 'array' || length(g[mode]) > 256) die('Invalid device assignment list');
                if (g.match_all && sprintf('%J',g[mode]) != sprintf('%J',legacy)) die('Conflicting device assignments');
                for (let address in g[mode]) {
                    if (!lib.valid_mac(address)) die('Invalid device assignment address');
                    let mac = lc(address);
                    if (device_defaults[mac]) die(`Device ${mac} already has a queue from "${device_defaults[mac]}"`);
                    device_defaults[mac] = g.name;
                }
            }
            names[g.name] = true;
		}
		for (let f in a.flows) {
			if (type(f) != 'object' || type(f.name) != 'string' || !match(f.name, NAME)) die('each flow needs a simple name (letters, digits, spaces)');
			if (!names[f.group]) die(`flow "${f.name}" uses unknown group "${f.group}"`);
			if ('apply' in f && type(f.apply) != 'bool') die(`flow "${f.name}": apply must be true or false`);
			// Older clients may update other settings without knowing this field.
            if (!('port_limits' in f)) f.port_limits = prior_limits[f.name] || [];
            if (type(f.port_limits) != 'array') die('port_limits must be a list');
            lib.port_limits(f.port_limits);
            if (!('application' in f)) f.application=prior_apps[f.name] || '';
            if (type(f.application)!='string' || (length(f.application) &&
                (!match(f.application,/^[a-zA-Z0-9_.-]{1,127}$/) || f.application in ['TLS','QUIC','HTTP','DNS','TCP','UDP','UNKNOWN','Unknown'])))
                die('Invalid application');
            if (length(f.application)) {
                let id=applications.app_key(f.application);
                if (app_names[id]) die('An application can only belong to one flow');
                app_names[id]=true;
            }
            if (!('hostnames' in f)) f.hostnames = prior_names[f.name] || [];
			if (type(f.hostnames) != 'array' || length(f.hostnames)>32) die('hostnames must be a list of up to 32 patterns');
			f.hostnames = map(f.hostnames, h => {
				let pattern = lib.hostname_pattern(h);
				if (!pattern) die('Invalid exact or wildcard hostname');
				return pattern;
			});
			if (type(f.endpoints) != 'array') die(`flow "${f.name}" needs an endpoints list`);
			for (let e in f.endpoints) {
				if (type(e) != 'string') die('endpoints must be text');
				lib.parse_endpoint(e);
				if (++total > lib.LIMITS.endpoints) die('too many endpoints');
			}
			// Recognition model inputs: exact servers seen for this flow ("ip proto port") and upload sizes ("tcp 111.2").
			for (let e in (f.servers || [])) {
				if (type(e) != 'string' || !match(e, /^[0-9a-fA-F:.]+ (tcp|udp) [0-9]+$/)) die(`server "${e}" must be "ip tcp|udp port"`);
				lib.parse_endpoint(e);
				if (++total > lib.LIMITS.endpoints) die('too many endpoints');
			}
			// Join signatures (first-packet inspection): how this flow's connections start. Text only, no packet contents.
			if (!('disabled_joins' in f)) f.disabled_joins = prior_disabled[f.name] || [];
			if (f.disabled_joins != null && (type(f.disabled_joins) != 'array' || length(f.disabled_joins) > 288)) die('invalid disabled signature list');
			for (let j in (f.disabled_joins || [])) if (!joinsig.valid(j)) die('invalid disabled signature');
			if (f.joins != null && (type(f.joins) != 'array' || length(f.joins) > 256)) die(`flow "${f.name}": joins must be a list of at most 256`);
			for (let j in (f.joins || [])) if (!joinsig.valid(j)) die(`flow "${f.name}": invalid join signature`);
			for (let u in (f.up_mean || []))
				if (type(u) != 'string' || !match(u, /^(tcp|udp) [0-9]{1,4}(\.[0-9])?$/)) die(`up_mean "${u}" must be "tcp|udp bytes"`);
		}
		cur.foreach('anyflowqos', 'group', s => { cur.delete('anyflowqos', s['.name']); });
		cur.foreach('anyflowqos', 'flow', s => { cur.delete('anyflowqos', s['.name']); });
		for (let g in a.groups) {
			let id = cur.add('anyflowqos', 'group');
			cur.set('anyflowqos', id, 'name', g.name);
			cur.set('anyflowqos', id, 'queue', g.queue);
			if (g.fallback != null) cur.set('anyflowqos', id, 'fallback', g.fallback);
			if (g.members != null) {
                if (g.match_all) cur.set('anyflowqos', id, 'match_all', '1');
                if (g.exclusive) cur.set('anyflowqos', id, 'exclusive', '1');
                cur.set('anyflowqos', id, 'restricted', '1');
                if (length(g.members)) cur.set('anyflowqos', id, 'member', g.members);
            }
            if (!g.match_all) for (let mode in ['defaults','locked'])
                if (length(g[mode])) cur.set('anyflowqos', id, mode + '_mac', g[mode]);
            if (g.shape === true) cur.set('anyflowqos', id, 'shape', '1');
		}
		for (let f in a.flows) {
			let id = cur.add('anyflowqos', 'flow');
			cur.set('anyflowqos', id, 'name', f.name);
			cur.set('anyflowqos', id, 'group', f.group);
			if (f.enabled === false) cur.set('anyflowqos', id, 'enabled', '0');
			if (f.apply === false) cur.set('anyflowqos', id, 'apply', '0');
			if (length(f.port_limits)) cur.set('anyflowqos', id, 'port_limit', f.port_limits);
            if (length(f.application)) cur.set('anyflowqos', id, 'application', f.application);
            if (length(f.hostnames)) cur.set('anyflowqos', id, 'hostname', f.hostnames);
			if (length(f.endpoints)) cur.set('anyflowqos', id, 'endpoint', f.endpoints);
			if (length(f.servers || [])) cur.set('anyflowqos', id, 'server', f.servers);
			if (length(f.up_mean || [])) cur.set('anyflowqos', id, 'up_mean', f.up_mean);
			if (length(f.disabled_joins || [])) cur.set('anyflowqos', id, 'disabled_join', f.disabled_joins);
			if (length(f.joins || [])) cur.set('anyflowqos', id, 'join', f.joins);
		}
		// An older page or an old backup can still send 'Low latency': move it to Gaming or Voice like the service does.
		let moved = lib.migrate_queues(cur);
		if (length(moved)) writefile('/etc/anyflowqos/queue-migration.json', sprintf('%J' + chr(10), { time: time(), groups: moved }));
		push(out, `${length(a.groups)} groups, ${length(a.flows)} flows, ${total} endpoints`);
	}
	if (!length(out)) die('nothing to change');
	// Validate the complete nft batch before committing. Keep Off accessible even if nft is broken.
	let rules = lib.nft_script(cur);
	let rev=trim(readfile('/proc/sys/kernel/random/uuid') || '');
	if (!match(rev, /^[a-f0-9-]{36}$/)) die('Cannot create apply revision');
	let path = '/etc/config/anyflowqos', dir = '/tmp/afq-save-' + rev;
	let staged = function() { let f = stat('/tmp/.uci/anyflowqos'); return f && f.size > 0; };
	if (!length(previous) || staged()) die('Check for missing or pending AnyFlowQoS UCI settings before saving.');
	if (system('mkdir -m 700 ' + dir)) die('Cannot prepare settings backup.');
	let clean = function() {
		unlink(dir + '/rules');
		unlink(dir + '/previous');
		system('rmdir ' + dir);
	};
	if (mode_of(cur.get_all('anyflowqos','global')) == 'active' &&
	    (writefile(dir + '/rules', rules) != length(rules) ||
	     system('nft -c -f ' + dir + '/rules >/dev/null 2>&1'))) {
		clean();
		die('Firewall validation failed. Settings have not been saved.');
	}
	if (system('cp -p ' + path + ' ' + dir + '/previous') ||
	    readfile(dir + '/previous') !== previous || staged() || readfile(path) !== previous) {
		clean();
		die('Could not verify the previous settings. Refresh and try again.');
	}
	if (!cur.set('anyflowqos','global','apply_revision',rev) || !cur.commit('anyflowqos')) {
		clean();
		die('Could not commit the AnyFlowQoS settings.');
	}
	// rc.common can return success after start_service failed. The watcher acknowledges separately.
	let reload = function(expected) {
		if (system('/etc/init.d/anyflowqos reload >/dev/null 2>&1')) return false;
		let ack = readfile('/tmp/anyflowqos-applied-rev');
		return ack != null && trim(ack) == expected;
	};
	let committed = readfile(path);
	if (!reload(rev)) {
		let tmp = '/etc/.afq-restore-' + rev;
		if (!length(committed) || staged() || readfile(path) !== committed ||
		    cursor().get('anyflowqos','global','apply_revision') != rev ||
		    system('cp -p ' + dir + '/previous ' + tmp + ' && mv -f ' + tmp + ' ' + path)) {
			unlink(tmp);
			unlink(dir + '/rules');
			die('Apply failed. Automatic restore was unsafe or failed. Previous settings are in ' + dir + '/previous');
		}
		let restored = reload(prior_rev);
		clean();
		die(restored ? 'Apply failed. Previous settings restored and reapplied.' :
		    'Previous settings restored on disk. The service could not confirm them. Check Health.');
	}
	clean();
	return { ok: true, saved: out, revision:rev };
}

// Analyze flow on the router: the PC collector's /observe actions (watch, unwatch, start, finish, status),
// answered from the recognizer's 2-second connection counters. One recording at a time, RAM only (/tmp),
// at most 10 minutes. Errors use the collector's HTTP codes: 404 unknown recording, 409 busy or not active.
const OBS_REQ = '/tmp/anyflowqos-observe.json', OBS_DATA = '/tmp/anyflowqos-observe-data.json';
const PEER = /^[0-9A-Fa-f.:]{3,45}:[0-9]{1,5}$/;
function rnd_id() { return hexenc(readfile('/dev/urandom', 12) || ('' + time())); }
function iso(t) {
	let g = gmtime(t);
	return sprintf('%04d-%02d-%02dT%02d:%02d:%02dZ', g.year, g.mon, g.mday, g.hour, g.min, g.sec);
}
function obs_read(path) { try { return json(readfile(path) || 'null'); } catch (e) { return null; } }
// Same shape as the PC recorder's result(): 10-second windows with two-way traffic in at least 8 of 10 s are "steady".
function obs_sample(req, data, peer) {
	let bins = (data && data.id == req.id && type(data.bins) == 'array') ? data.bins : [];
	let ub = 0, up = 0, db = 0, dp = 0, active = 0;
	for (let b in bins) { ub += b[1]; up += b[2]; db += b[3]; dp += b[4]; if (b[2] || b[4]) active++; }
	if (!(up + dp)) return null;
	let act_s = active * 2, windows = [];
	for (let i = 0; i + 5 <= length(bins); i += 5) {
		let c = slice(bins, i, i + 5), both = 0, a = 0, u = 0, p = 0, d = 0, q = 0;
		for (let b in c) { if (b[2] && b[4]) both++; if (b[2] || b[4]) a++; u += b[1]; p += b[2]; d += b[3]; q += b[4]; }
		if (both >= 4 && p && q) push(windows, [int(u / p * 10 + 0.5) / 10, int(d / q * 10 + 0.5) / 10, p / (a * 2), q / (a * 2)]);
	}
	let last = length(bins) ? bins[length(bins) - 1][0] : 0, duration = max(2, last + 2);
	let r1 = v => int(v * 10 + 0.5) / 10;
	let ep = split(peer[2], ':'), port = int(pop(ep)), ip = join(':', ep);
	return { protocol: peer[0], ip: ip, port: port, source: 'router', owner: data.owner || null,
		advanced: { version: 1, source: 'Router conntrack counters (2 s)', protocolEvidence: { transport: peer[0] } },
		recordedAt: iso(req.start), captureId: 'Router conntrack ' + req.id, durationSeconds: duration,
		packets: { up: up, down: dp }, bytes: r1((ub + db) / (up + dp)),
		meanFrameBytes: { up: up ? r1(ub / up) : null, down: dp ? r1(db / dp) : null },
		pps: r1((up + dp) / max(1, act_s)), activeSeconds: act_s, rateBasis: 'activeSeconds',
		stopReason: data.stop_reason || null, steadyWindows: windows, sizeReplay: null,
		bins: map(bins, b => [b[0], b[2], b[4], b[1], b[3]]) };
}
function observe(a) {
	let action = a.action, t = time(), req = obs_read(OBS_REQ);
	if (action == 'watch') {
		let rows = obs_read('/tmp/anyflowqos-rows.json');
		return { id: rnd_id(), generation: rows ? rows.generation : null, start: t };
	}
	if (action == 'unwatch') return { ok: true };
	if (action == 'status') {
		let data = obs_read(OBS_DATA);
		return { id: req ? req.id : null, done: !!(data && req && data.id == req.id && data.done), stopReason: data ? data.stop_reason : null };
	}
	if (action == 'start') {
		let peer = a.peer, seconds = a.seconds;
		if (type(peer) != 'array' || length(peer) != 3 || !(peer[0] in ['UDP', 'TCP']) || !match(peer[1], PEER) || !match(peer[2], PEER))
			return { error: '400', message: 'peer must be [UDP|TCP, local ip:port, remote ip:port]' };
		if (type(seconds) != 'int' || seconds < 10 || seconds > 600) return { error: '400', message: 'seconds must be 10-600' };
		if (req && req.end > t) {
			let data = obs_read(OBS_DATA);
			if (!(data && data.id == req.id && data.done)) return { error: '409', message: 'another recording is running' };
		}
		let rows = obs_read('/tmp/anyflowqos-rows.json'), found = false;
		for (let r in (rows && rows.rows) || []) if (r.protocol == peer[0] && r.local == peer[1] && r.remote == peer[2] && r.totals) found = true;
		if (!found) return { error: '409', message: 'the connection is not active' };
		let id = rnd_id();
		unlink(OBS_DATA);
		writefile(OBS_REQ, sprintf('%J', { id: id, key: lc(peer[0]) + ' ' + peer[1] + ' ' + peer[2], peer: peer, start: t, end: t + seconds }));
		return { id: id, end: t + seconds };
	}
	if (action == 'finish') {
		if (!req || req.id != a.id) return { error: '404' };
		let data = obs_read(OBS_DATA), sample = obs_sample(req, data || {}, req.peer);
		unlink(OBS_REQ); unlink(OBS_DATA);
		return { sample: sample, interrupted: !data, stopReason: (data && data.stop_reason) || null };
	}
	return { error: '400', message: 'unknown action' };
}

// Only the rows response, never the Watcher or a stored profile. Do not
// expose the label file or an endpoint absent from the stock response.
let dpi_carry=null;
function dpi_row_labels(data, dir, now) {
    if (!stat(dir+'running')) { dpi_carry=null; return null; }
    if (!data.time || !data.generation || data.time>now || now-data.time>6 ||
        trim(readfile(dir+'stage')||'')!='Observing' || stat(dir+'stop') || stat(dir+'done')) return null;
    let raw=readfile(dir+'plan'), plan=json(raw||'{}'), block=readfile(dir+'block');
    let all=plan.all===true && plan.client=='lan' && plan.purpose=='observe' &&
        plan.managed && !plan.selected && plan.eye in ['buffered','immediate','copy','nf'];
    let net=resolve_scope();
    function allowed(ip) { return eligible(net,ip); }
    let token=trim(readfile(dir+'running/owner')||'');
    if (token || plan.managed) {
        let owner=match(token,/^([1-9]\d*) (\d+)$/);
        if (!owner) return null;
        let proc=split(readfile('/proc/'+owner[1]+'/stat')||'',' ');
        if (proc[2]=='Z' || proc[21]!==owner[2]) { dpi_carry=null;return null; }
    }
    if (!(plan.brain in ['ndpi','both']) || !(plan.eye in ['copy','nf','buffered','immediate','bpf','tc']) ||
        (plan.eye=='tc' && (plan.brain!='both' || plan.seconds!=18 || plan.continuous)) ||
        type(plan.started)!='int' || plan.started>data.time || type(plan.seconds)!='int' ||
        (!plan.continuous && now>plan.started+plan.seconds) ||
        (!all && (plan.all || !match(plan.client||'',/^[0-9.]+(,[0-9.]+)*$/)))) return null;
    let clients=split(plan.client,',');
    if (length(clients)>64 || (length(clients)>1 &&
        (!(plan.eye in ['buffered','immediate','copy','nf']) || type(plan.selected)!='array' ||
         join(',',plan.selected)!=plan.client))) return null;
    let file=stat(dir+'labels');
    if (!file || (!file.size && !plan.continuous)) return null;
    let text;
    if (file.size>262144) {
        // Compatibility with pre-window Workers. Drop a possibly partial
        // first row, and keep the usual checks on every remaining record.
        let f=open(dir+'labels','r');
        if (!f) die('Cannot open live labels');
        f.seek(file.size-131072);
        text=f.read(131072)||'';
        f.close();
        let cut=index(text,'\n');
        if (cut<0) return null;
        text=substr(text,cut+1);
    } else text=readfile(dir+'labels');
    if (text==null) die('Cannot read live labels');
    if (length(text)>262144) return null;
    let keep=plan.continuous && (plan.eye in ['copy','nf']) && token && block;
    let same=keep && dpi_carry && dpi_carry.plan==raw && dpi_carry.token==token &&
        dpi_carry.generation==data.generation;
    let candidates={}, ports={}, ambiguous={}, result={}, visible={};
    for (let i,row in data.rows) {
        if (same && data.hidden>0 && row.protocol && row.local && row.remote)
            visible[lc(row.protocol)+' '+row.local+' '+row.remote]=true;
        if (row.source!='router' || row.network!='WAN' || !(row.protocol in ['TCP','UDP']) ||
            (row.protocol=='TCP' && row.conntrackState!='ESTABLISHED') ||
            !(all?allowed(split(row.local||'',':')[0]):split(row.local||'',':')[0] in clients)) continue;
        let lifetime=match(row.tcpStream||'',/^router:(\d+):(.+)$/);
        let key=lc(row.protocol)+' '+row.local+' '+row.remote;
        if (!lifetime || lifetime[2]!=key) continue;
        if (key in candidates) ambiguous[key]=true;
        ports[split(row.local,':')[1]]=true;
        let first=int(lifetime[1]), opening=data.dpiOpenings?.[''+i];
        // The Eye can observe an opener one poll before the Watcher. Only
        // accept that earlier time if the Watcher confirmed the same lifetime.
        if (type(opening)=='int' && opening<first && opening>=first-2) first=opening;
        let old=same?dpi_carry.rows[row.tcpStream]:null;
        let cutoff=old?.cutoff||0;
        if (type(opening)=='int' && opening>int(lifetime[1]) && opening<=data.time)
            cutoff=max(cutoff,opening);
        let since=data.dpiSince?.[''+i];
        // The Watcher bounds the interval by the previous poll and one cycle.
        // Only an ordered, device-specific web opener can use this interval.
        if (type(since)!='int' || since<first-2 || since>=first || opening!=null ||
            split(row.remote,':')[1]!='443' || !(plan.eye in ['nf','buffered','immediate']))
            since=null;
        candidates[key]={i,first:max(first,cutoff),base:first,since,cutoff,old};
    }
    // Keep checking revocations for temporarily hidden rows. Otherwise a new
    // opener could disappear with its block before the row becomes visible.
    let hidden={};
    if (same && data.hidden>0) for (let stream,old in dpi_carry.rows) {
        if (visible[old.key]) continue;
        hidden[old.key]=old;
        ports[split(split(old.key,' ')[1],':')[1]]=true;
    }
    // Skip partial writes and labels older than the exact connection lifetime.
    if (!length(keys(candidates)) && !(same && data.hidden>0)) { dpi_carry=null;return null; }
    let lines=split(text,'\n');
    for (let j=0;j<length(lines)-1;j++) {
        let end=index(lines[j],' ');
        if (end<1 || end>21) continue;
        let line=lines[j], owner=plan.client;
        if (all || length(clients)>1) {
            let parts=split(substr(line,0,end),'@');
            if (length(parts)!=2 || !(all?allowed(parts[1]):parts[1] in clients)) continue;
            owner=parts[1]; line=parts[0]+substr(line,end); end=length(parts[0]);
        }
        if (end>5 || !(substr(line,0,end) in ports)) continue;
        let a=match(line,/^(\d+) ([0-9.]+:\d+) ([a-zA-Z0-9_.-]+) (\d+)( TCP( early| open)?| UDP open)?$/);
        if (!a || length(a[3])>127) continue;
        let udp=a[5]==' UDP open';
        if (udp && (plan.eye!='nf' || a[3]!='-' || split(a[2],':')[1]!='443')) continue;
        let key=(a[5]&&!udp?'tcp ':'udp ')+owner+':'+a[1]+' '+a[2], c=candidates[key], stamp=int(a[4]);
        if (!c && hidden[key] && a[5] && a[3]=='-' && a[6]!=' early' &&
            (hidden[key].origin<int(block) || stamp>=hidden[key].at)) visible[key]=true;
        if (c && a[5] && a[3]=='-') {
            delete c.early;
            if (a[6]==' early') continue;
            delete c.label;
            // An ordered bare SYN starts this lifetime. FIN/RST and TC's
            // cross-CPU events retain the strict same-second ambiguity rule.
            c.closed=stamp;
            let start=udp || (a[6]==' open' && plan.eye!='tc');
            c.first=max(c.base,c.cutoff);
            if (start && c.since!=null && stamp>=c.since && stamp<c.base &&
                stamp>=plan.started && stamp>=data.generation && stamp>=c.cutoff) c.first=stamp;
            c.opened=start && stamp==c.first;
            delete c.conflict;
            continue;
        }
        if (!c || ambiguous[key] || stamp<c.first || stamp<plan.started ||
            stamp<data.generation || stamp>data.time || a[3]=='-' ||
            (c.closed && (c.opened?stamp<c.closed:c.first<=c.closed || stamp<=c.closed))) continue;
        if (a[6]==' early') {
            let maxAge=int((min(5000,plan.ms||2000)+999)/1000);
            if (length(a[3])<=121 && now-stamp<=maxAge) c.early='Early.'+a[3];
            continue;
        }
        if (c.label && c.label!=a[3]) { c.conflict=true; continue; }
        c.label=a[3];
    }
    // Keep only final badges already displayed on this exact stock lifetime.
    // A new recording, new Watcher generation, ambiguity or revocation clears them.
    let retained={}, count=0;
    for (let k,c in candidates) {
        if (ambiguous[k] || c.conflict) continue;
        let stream=data.rows[c.i].tcpStream;
        let old=c.old;
        if (old?.label && old.cutoff==c.cutoff && old.origin<int(block) && !c.closed && !c.label && !c.early)
            c.label=old.label;
        if (keep && (c.label || c.cutoff) && count<2048) {
            retained[stream]={key:k,label:c.label,cutoff:c.cutoff,misses:0,at:data.time,
                origin:old && old.cutoff==c.cutoff && old.label==c.label?old.origin:int(block)};
            count++;
        }
        if (c.label||c.early) result[''+c.i]=c.label||c.early;
    }
    // A truncated top-400 list may omit a quiet call. Only carry a missing
    // item for two distinct snapshots. Never publish it without the row.
    if (same && data.hidden>0) for (let stream,old in dpi_carry.rows) {
        if (count>=2048) break;
        if (visible[old.key] || data.time<old.at || data.time-old.at>6) continue;
        let misses=old.misses+(data.time!=dpi_carry.time?1:0);
        if (misses>2) continue;
        retained[stream]={...old,misses};
        count++;
    }
    if (!stat(dir+'running') || stat(dir+'stop') || stat(dir+'done') ||
        token!=trim(readfile(dir+'running/owner')||'') ||
        trim(readfile(dir+'stage')||'')!='Observing' || raw!=readfile(dir+'plan') || block!=readfile(dir+'block'))
        return null;
    dpi_carry=keep?{plan:raw,token,generation:data.generation,time:data.time,rows:retained}:null;
    return length(keys(result))?result:null;
}


let dpiReadFault=false;
// Histories contain many tiny integers. Their ubus encoding can be much
// larger than JSON. Keep small replies native and bound larger replies by bytes.
const ROW_PART = 262144, ROW_PARTS = 32;
let rowTransfers = [];
// Drop abandoned transfers on the next poll, including small native polls.
function expire_row_transfers() {
    let t=time();
    rowTransfers=filter(rowTransfers, entry=>t>=entry.at && t-entry.at<=10);
}
function row_page(id, part) {
    for (let i, entry in rowTransfers) {
        if (entry.id!=id) continue;
        if (type(part)!='int' || part!=entry.next || part>=length(entry.chunks)) break;
        let total=length(entry.chunks);
        let reply={rowTransfer:id, part, total, text:entry.chunks[part]};
        entry.chunks[part]=null;
        entry.next++;
        if (part==total-1) splice(rowTransfers,i,1);
        return reply;
    }
    return {rowTransferExpired:true};
}
function row_reply(data, paged) {
    // Existing CLI callers still use the original native rows contract.
    if (!paged) return data;
    let text=sprintf('%J',data);
    if (length(text)<=65536) return data;
    if (length(text)>ROW_PART*(ROW_PARTS-1))
        return {rowTransferError:'Connection history exceeds the dashboard transfer limit.'};
    let chunks=[];
    for (let pos=0;pos<length(text);) {
        let end=min(pos+ROW_PART,length(text));
        // A JSON string fragment must end between UTF-8 characters.
        while (end>pos && end<length(text) && (ord(text,end)&192)==128) end--;
        if (end==pos) return {rowTransferError:'Invalid connection snapshot.'};
        push(chunks,substr(text,pos,end-pos));
        pos=end;
    }
    let id=trim(readfile('/proc/sys/kernel/random/uuid') || '');
    if (!length(id)) return {rowTransferError:'Could not start a connection snapshot.'};
    if (length(chunks)==1) return {rowTransfer:id, part:0, total:1, text:chunks[0]};
    if (length(rowTransfers)>=2) shift(rowTransfers);
    push(rowTransfers,{id,at:time(),chunks,next:0});
    return row_page(id,0);
}

function rows(args) {
	expire_row_transfers();
	// The recognizer writes rows only while this file is fresh, so an idle router does no extra work.
	writefile('/tmp/anyflowqos-want-rows', '' + time());
	let st = stat('/tmp/anyflowqos-rows.json'), cfg = cursor().get_all('anyflowqos', 'global') || {};
	if (mode_of(cfg) == 'off') return { status: 'AnyFlowQoS is Off: switch it to Monitor only or Active to see connections here', rows: [] };
	if (!watcher_on(cfg)) return { status: 'QoS is unticked: tick QoS, or use Monitor only, to see connections here', rows: [] };
	if (args?.snapshot) return row_page(args.snapshot,args.part);
	if (!st || time() - st.mtime > 6) return { status: 'Starting router connections', rows: [] };
	let data = null;
	try { data = json(readfile('/tmp/anyflowqos-rows.json') || 'null'); } catch (e) { data = null; }
	if (!data) return { status: 'Starting router connections', rows: [] };
	data.status = 'Listening on router';
	data.host = 'router';
    // A missing or incompatible optional test must never block Connections.
    try {
        let hints=dpi_row_labels(data,'/var/run/anyflow-dpi/',time());
        if (hints) data.dpiLabels=hints;
        dpiReadFault=false;
    } catch (e) {
        if (!dpiReadFault) system('logger -t anyflowqos "Live application labels unavailable. Connections still active."');
        dpiReadFault=true;
    }
    delete data.dpiOpenings;
    delete data.dpiSince;

	// Analyze flow: tell the page when the recorder stopped by itself (connection closed or went quiet).
	let oreq = obs_read(OBS_REQ), odata = oreq ? obs_read(OBS_DATA) : null;
	if (odata && odata.id == oreq.id && odata.done) data.stoppedObservation = oreq.id;
	return row_reply(data,args?.paged);
}

function rules() {
	let t = cmd_json('nft -j list table inet anyflowqos 2>/dev/null'), out = [], sets = {}, store = false;
	for (let item in ((t && t.nftables) || [])) {
		if (item.rule && item.rule.chain == 'mark_flows') {
			let packets = 0;
			for (let e in (item.rule.expr || [])) if (e.counter) packets = e.counter.packets;
			push(out, { comment: item.rule.comment || '', packets });
		}
		if (item.rule && item.rule.chain == 'postrouting') store = true;
		if (item.set) sets[item.set.name] = length(item.set.elem || []);
	}
	return { ok: true, present: length(out) > 0, storeActive: store, rules: out, sets };
}

const LIBRARY = '/etc/anyflowqos/library.json';



// Only display applied HFSC lanes from the current owned interface.
function effective_lanes(dev) {
	if (!dev || !match(dev, /^[a-zA-Z0-9_.:-]+$/)) return null;
	let path = '/tmp/anyflowqos-tree-' + dev, tree = split(trim(readfile(path) || ''), ' ');
	if (tree[0] != trim(readfile('/sys/class/net/' + dev + '/ifindex') || '-') ||
	    !match(tree[1] || '', /^(hybrid$|custom-hfsc-)/)) return null;
	let override = match(trim(readfile(path + '.adaptive') || ''), /^([0-9]+) ([0-9]+)$/);
	if (override) return { game: int(override[1]), voice: int(override[2]) };
	let classes = readfile(path + '.classes');
	if (!classes) return null;
	let pair = { game: 0, voice: 0 };
	for (let line in split(classes, '\n')) {
		let m = match(line, /classid 1:(11|12) hfsc rt .* m2 ([0-9]+)kbit/);
		if (m) pair[m[1] == '11' ? 'game' : 'voice'] = int(m[2]);
	}
	return pair;
}

function advisor_status(cfg, conflict) {
    if (cfg.lane_advisor != '1' || conflict || cfg.enabled != '1' || mode_of(cfg) != 'active' || cfg.when == 'mark' ||
        !(cfg.engine == 'hybrid' || (cfg.engine == 'custom' && cfg.custom_sched != 'htb'))) return null;
    // A visible advisor requests a fresher report between scheduled background reports.
    let marker = '/tmp/anyflowqos-want-hfsc-advisor', last = stat(marker), now = time();
    if (!last || last.mtime > now || now - last.mtime >= 15) writefile(marker, '');
    return obs_read('/tmp/anyflowqos-hfsc-advisor.json');
}

function health_cutoff() { return int(readfile('/tmp/anyflowqos-health-cleared') || '0'); }
function health_window(cfg) { return 3600 * (int(cfg.health_keep || 1) || 1); }
// Read completed seconds only. A cursor makes normal updates incremental.
function adaptive_history(args) {
    let now=time(), dir='/tmp/anyflowqos-autorate/';
    let pid=int(trim(readfile(dir+'pid') || '0')), rows=[];
    if (!(pid>0) || !stat('/proc/'+pid)) return {now:now,pid:0,rows:rows};
    let first=now-60;
    if (args.pid==pid && args.since>=first && args.since<=now) first=args.since;
    for (let sec=first; sec<now; sec++) {
        let file=dir+'probes.'+(sec%64);
        let s=stat(file);
        if (!s || s.size>24576) continue;
        for (let line in split(trim(readfile(file)||''), '\n')) {
            if (!line) continue;
            let row;
            try { row=json(line); } catch(e) { continue; }
            if (type(row)=='array' && length(row)==14 && row[0]==pid && int(row[1]/1000)==sec) push(rows,row);
        }
    }
    return {now:now,pid:pid,rows:rows};
}

// history RPC viewer registration. Each page owns only its own entry.
// Expiry covers suspended pages, broken networks and browsers killed without pagehide.
function graph_view(args) {
    let path='/tmp/anyflowqos-graph-viewers', t=time(), id=args.viewer;
    if (!match(id || '',/^[a-f0-9-]{36}$/) || args.graphs<0 || args.graphs>7) return {error:'Invalid graph request'};
    let views={};
    try { views=json(readfile(path)||'{}'); } catch(e) {}
    for (let key in keys(views)) if (views[key][0]<=t || views[key][0]>t+110) delete views[key];
    if (!args.graphs) delete views[id];
    else if (id in views || length(keys(views))<32) views[id]=[t+(args.background?105:30),args.graphs];
    else return {error:'Too many viewers'};
    if (length(keys(views))) {
        if (writefile(path+'.new',sprintf('%J',views))) rename(path+'.new',path);
    } else unlink(path);
    let result={now:t};
    if (args.read && (args.graphs & 1)) {
        try {result.mini=json(readfile('/tmp/anyflowqos-mini.json')||'[]');} catch(e) {}
    }
    return result;
}

const methods = {
    adaptive_history: {args:{pid:0,since:0},call:function(req){return adaptive_history(req.args);}},
	status: {
		args: { advisor: false },
		call: function(req) {
			let cfg = cursor().get_all('anyflowqos', 'global') || {};
			let wan = lib.ifaces(cursor()).wan, ifb = cfg.ifb || 'ifb-afq';
			let rec = null;
			if (watcher_on(cfg)) { try { rec = json(readfile('/tmp/anyflowqos-state.json') || 'null'); } catch (e) { rec = null; } }
			let rx = readfile(`/sys/class/net/${wan}/statistics/rx_bytes`), tx = readfile(`/sys/class/net/${wan}/statistics/tx_bytes`);
			let cf = readfile('/tmp/anyflowqos-conflict'), conflict = cf ? filter(split(trim(cf), /[\r\n]+/), l => length(l)) : null;
			let ex = readfile('/tmp/anyflowqos-external'), external = ex ? filter(split(trim(ex), /[\r\n]+/), l => length(l)) : null;
			// Flow offloading (Network > Firewall > Routing/NAT Offloading): software skips our tagging step for
			// established connections; hardware skips CAKE entirely. Reported so the page can warn; never changed here.
			let offload = 'off';
			cursor().foreach('firewall', 'defaults', s => {
				if (s.flow_offloading_hw == '1') offload = 'hardware';
				else if (s.flow_offloading == '1' && offload == 'off') offload = 'software';
			});
			let cleared = health_cutoff();
            let summary = obs_read('/tmp/anyflowqos-health-summary.json');
            let recentProblem = cfg.health != '0' && summary && summary.newestStart > cleared && summary.latest >= time()-health_window(cfg);
            return { recent_problem: !!recentProblem, health_cleared: cleared, enabled: cfg.enabled == '1', conflict: conflict, external: external, offload: offload, configured: { mode: mode_of(cfg), tag: cfg.tag != '0', multi_queue: cfg.multi_queue == '1', shape_down: cfg.shape_down != '0', shape_up: cfg.shape_up != '0', rate_up: int(cfg.rate_up), rate_down: int(cfg.rate_down), when: cfg.when, recognize: cfg.recognize == '1', auto: cfg.auto == '1' },
			         lane_availability: cfg.engine == 'custom' && !conflict && cfg.mode == 'active' && cfg.enabled == '1' && cfg.when != 'mark'
			             ? obs_read('/tmp/anyflowqos-group-lanes.json') : null,
			         hfsc_advisor: req.args.advisor === true ? advisor_status(cfg, conflict) : null,
			         lane_rates: { up: effective_lanes(wan), down: effective_lanes(ifb) },
			         upload: read_cake(wan), download: read_cake(ifb), recognizer: rec, time: time(),
			         wan: { rx_bytes: rx ? int(trim(rx)) : null, tx_bytes: tx ? int(trim(tx)) : null } };
		}
	},
	rows: { args: { paged:false, snapshot:'', part:0 }, call: function(req) { return rows(req.args || {}); } },
	recent_applications: { call:function() { return applications.query(time()); } },
    recent_hostnames: {
		args:{device:''},
		call:function(req) {
			let g=cursor().get_all('anyflowqos','global') || {};
			return hostname_history.query(watcher_on(g) && g.hostname_recognition=='1',req.args.device,time());
		}
	},
	observe: { args: { action: 'watch', id: '', peer: [], seconds: 0 }, call: function(req) { return observe(req.args || {}); } },
	// First-packet inspection: the join signature of each connection in the RAM buffer (newest first). Only the
	// signatures (sizes, order, markers) leave this call, never packet contents.
	joins: {
		call: function() {
			let buf = json(readfile('/tmp/anyflowqos-firstpkt.json') || '{}') || {}, out = [];
			for (let entries in [buf.conns||{},buf.tcpCollisions||{}]) for (let k in keys(entries)) {
				let c = entries[k], s = joinsig.signature(c);
				if (!s) continue;
				let w = split(k, '>');
				push(out, { key: k, local: w[0], remote: w[1], proto: c.p == 'TCP' ? 'TCP' : 'UDP', first: int(c.first / 1000), ended: c.ended, sig: s });   // proto: 0.9.64.96
			}
			out = sort(out, (a, b) => b.first - a.first);
			return { on: !!stat('/tmp/anyflowqos-firstpkt.json'), joins: slice(out, 0, 300) };
		}
	},
	// What the router learned by itself (anyflowqos.learned): join signatures per flow, the ones the user removed, and
	// Potential servers its own recognition found (with join snapshots) plus the ones dismissed on the router.
	learned: {
		call: function() {
			let d = learned.load();
			return { joins: d.joins, removed: d.removed, potential: d.potential, dismissed: d.dismissed,
			         saved: (stat(learned.SAVED) || {}).mtime || null };
		}
	},
	// Remove a join signature from a flow: drops a router-learned one and stops the router learning it again (also used
	// for signatures removed from the page's list). The watcher applies it within 2 s and saves at once.
	learned_remove: {
		args: { flow: '', sig: '' },
		call: function(req) {
			let a = req.args || {};
			if (type(a.flow) != 'string' || !match(a.flow, NAME)) return { ok: false, error: 'flow name is required' };
			if (!joinsig.valid(a.sig)) return { ok: false, error: 'invalid join signature' };
			let line = sprintf('%J', { op: 'remove', flow: a.flow, sig: a.sig }) + '\n';
			let f = open(learned.CMD, 'a');
			if (!f) return { ok: false, error: 'could not queue the change' };
			f.write(line); f.close();
			return { ok: true };
		}
	},
	// Potential servers the router recorded (0.9.64.36): op 'take' after the page added them to the flow's Observed
	// servers (the router drops them), op 'dismiss' (dropped and never suggested again). Applied by the watcher within 2 s.
	learned_potential: {
		args: { op: '', flow: '', servers: [] },
		call: function(req) {
			let a = req.args || {};
			if (!(a.op in ['take', 'dismiss'])) return { ok: false, error: 'op must be take or dismiss' };
			if (type(a.flow) != 'string' || !match(a.flow, NAME)) return { ok: false, error: 'flow name is required' };
			let list = type(a.servers) == 'array' ? filter(a.servers, s => learned.valid_server(s)) : [];
			if (!length(list) || length(list) > 200) return { ok: false, error: 'servers must be 1 to 200 "ip:port / UDP" entries' };
			let text = '';
			for (let s in list) text += sprintf('%J', { op: a.op, flow: a.flow, server: s }) + '\n';
			let f = open(learned.CMD, 'a');
			if (!f) return { ok: false, error: 'could not queue the change' };
			f.write(text); f.close();
			return { ok: true, queued: length(list) };
		}
	},
	// Restore from a page backup: what the router learned is merged in (never replaced). The watcher checks every field.
	learned_restore: {
		args: { data: {} },
		call: function(req) {
			let a = req.args || {};
			if (type(a.data) != 'object') return { ok: false, error: 'data is required' };
			let line = sprintf('%J', { op: 'restore', data: { joins: a.data.joins, removed: a.data.removed,
				potential: a.data.potential, dismissed: a.data.dismissed } }) + '\n';
			if (length(line) > 1048576) return { ok: false, error: 'too large' };
			// Off has no watcher to consume a RAM-only command. Write the
            // validated merge to persistent storage before reporting success.
            if (!watcher_on(cursor().get_all('anyflowqos','global') || {})) {
                let svc = cmd_json("ubus call service list '{\"name\":\"anyflowqos\"}'");
                if (!svc || svc.anyflowqos?.instances?.recognize?.running)
                    return {ok:false,error:'Wait for recognition to stop and retry.'};
                let data = learned.load();
                learned.merge_in(data, a.data);
                if (!learned.flush(data))
                    return {ok:false,error:'Could not save learned data. Check storage.'};
                if (stat(learned.TMP) && !unlink(learned.TMP))
                    return {ok:false,error:'Could not refresh the learned cache.'};
                return {ok:true};
            }
            let f = open(learned.CMD, 'a');
			if (!f) return { ok: false, error: 'could not queue the change' };
			let written = f.write(line); f.close();
            if (written != length(line)) return {ok:false,error:'Could not queue all learned data.'};
            return { ok: true, queued:true };
		}
	},
	// Network owner list (Connections names): when it was last refreshed, how big, and a running update's state.
	owners: {
		call: function() {
			let installed = '/etc/anyflowqos/world.db', st = stat(installed);
            let meta = world_header(st ? installed : '/usr/share/anyflowqos/worldwide/world.db') || {};
            let upd = obs_read('/tmp/anyflowqos-owners-update.json'), running = !!stat('/tmp/anyflowqos-owners-update.lock');
            if (running && upd && upd.state == 'running') {
                let stage = stat(installed + '.new'), manifest = obs_read('/tmp/anyflowqos-owners-update.lock/manifest');
                if (stage && manifest) { upd.bytes = stage.size; upd.total = manifest.size; }
            }
            return { updated: st ? st.mtime : null, version: meta.version, ranges: meta.ranges, source: meta.source,
                     update: upd, running: running,
                         check: obs_read('/tmp/anyflowqos-owners-check.json'),
                         automatic: cursor().get('anyflowqos','global','owners_auto') == '1' };
		}
	},
    core_notice: {
        call: function() {
            let enabled=cursor().get('anyflowqos','global','core_auto')=='1';
            let found=enabled ? obs_read('/var/run/afq-core/daily') : null;
            return { enabled, version:found?.newer && found?.hash ? found.version : '' };
        }
    },
    core_status: {
        call: function() {
            let result=obs_read('/var/run/afq-core/status');
            if (result && result.state=='running' && time()-result.time>480)
                result={state:'error',message:'No response. Check the installed version before retrying.'};
            let todo=[], pid=trim(readfile('/var/run/afq-ndpi/pid')||'');
            if (stat('/var/run/anyflow-dpi/running') && !obs_read('/var/run/anyflow-dpi/plan')?.continuous) push(todo,'Waiting for timed recognition.');
            if (stat('/var/run/anyflow-dpi/discovery/running')) push(todo,'Waiting for Discovery.');
            if (stat('/tmp/anyflowqos-owners-update.lock')) push(todo,'Waiting for the network owner update.');
            if (match(pid,/^[0-9]+$/) && stat('/proc/'+pid)) push(todo,'Waiting for the nDPI installation.');
            return { installed:trim(readfile('/usr/share/anyflowqos/version')), job:result, todo:todo,
                offer:obs_read('/var/run/afq-core/offer'), mode:cursor().get('anyflowqos','global','mode') };
        }
    },
    core_check: {
        call: function() {
            return { ok:system('sh /usr/lib/anyflowqos/core-update.sh check')==0 };
        }
    },
    core_install: {
        args:{hash:''},
        call: function(req) {
            let hash=req.args.hash, offer=obs_read('/var/run/afq-core/offer');
            if (length(hash)!=64 || !match(hash,/^[0-9a-f]+$/) || !offer || !offer.newer || hash!=offer.hash || time()-offer.checked>3600)
                return {ok:false,error:'Check for updates again before installing.'};
            return { ok:system('sh /usr/lib/anyflowqos/core-update.sh install '+hash)==0 };
        }
    },
	owners_update: {
		call: function() {
			if (stat('/tmp/anyflowqos-owners-update.lock')) return { ok: false, error: 'An update is already running' };
			writefile('/tmp/anyflowqos-owners-update.json', sprintf('%J', { state: 'running', time: time(), message: 'Starting…' }));
			system('(sh /usr/lib/anyflowqos/owners-update.sh >/dev/null 2>&1 &)');
			return { ok: true };
		}
	},
    history: {
        args:{viewer:'',graphs:0,background:false,read:false,compact:false},
        call:function(req){
            if (req.args.viewer) return graph_view(req.args);
            if (req.args.compact) {
                let h;
                try { h=json(readfile('/tmp/anyflowqos-wan-short.json')||'null'); } catch(e) {}
                if (h && time()-h.time<8) return {ready:true,now:time(),short:h.short};
                return {ready:false,short:[]};
            }
            writefile('/tmp/anyflowqos-want-history', '' + time());
			let st = stat('/tmp/anyflowqos-history.json');
			if (!st || time() - st.mtime > 8) return { ready: false, short: [], long: [] };
			try { let h = json(readfile('/tmp/anyflowqos-history.json') || 'null'); if (h) { h.ready = true; return h; } } catch (e) {}
			return { ready: false, short: [], long: [] };
		}
	},
	rules: { call: function() { return rules(); } },
	// Health page: live readings. CPU percentages are measured since the previous call (the page asks every 2 s).
	// What the router is built from, for the Custom engine's hardware check. Read on request only, nothing kept.
	hardware: {
		call: function() {
			let cpu = readfile('/proc/cpuinfo') || '', mem = readfile('/proc/meminfo') || '';
			let model = match(cpu, /(model name|cpu model|Processor|Hardware)[ 	]*: *([^
]+)/);
			let cores = length(match(cpu, /(^|
)processor[ 	]*:/g) || []);
			let mhz = int(trim(readfile('/sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq') || '0')) / 1000;
			let ram = match(mem, /MemTotal: +([0-9]+)/), load = split(readfile('/proc/loadavg') || '', ' ');
			let rel = trim(readfile('/proc/sys/kernel/osrelease') || ''), arch = trim(readfile('/proc/sys/kernel/arch') || '');
			let builtin = readfile(`/lib/modules/${rel}/modules.builtin`) || '';
			let has = m => !!stat(`/lib/modules/${rel}/sch_${m}.ko`) || !!stat(`/sys/module/sch_${m}`) || index(builtin, `sch_${m}.ko`) >= 0;
			return { cpu: model ? trim(model[2]) : null, board: trim(readfile('/tmp/sysinfo/model') || '') || null, arch: arch || null,
			         cores: cores || null, clock_mhz: mhz > 0 ? mhz : null, ram_mb: ram ? int(int(ram[1]) / 1024) : null,
			         load: +load[0], qdiscs: { cake: has('cake'), hfsc: has('hfsc'), htb: has('htb'), fq_codel: has('fq_codel') } };
		}
	},
	health: {
		call: function() {
			// Health can be switched off completely (weaker routers): then nothing is read or kept.
			let cfg = cursor().get_all('anyflowqos', 'global') || {};
			if (cfg.health == '0') return { enabled: false };
			let cur = health.cpu_raw(), prev = null;
			try { prev = json(readfile('/tmp/anyflowqos-health-prev.json') || 'null'); } catch (e) { prev = null; }
			writefile('/tmp/anyflowqos-health-prev.json', sprintf('%J', cur));
			let until = int(trim(readfile('/tmp/anyflowqos-health-until') || '0')), log = null;
			try { log = json(readfile('/tmp/anyflowqos-health.json') || 'null'); } catch (e) { log = null; }
			let recent = null;
			try { recent = json(readfile('/tmp/anyflowqos-health-events.json') || 'null'); } catch (e) { recent = null; }
			let cleared = health_cutoff(), t = time();
			return { enabled: true, time: t, cpu: health.cpu_pct(prev, cur), memory: health.memory(), process_kb: health.process_kb(),
			         temps: health.temps(), health_cleared: cleared, events: filter(recent ? recent.events : [], e => e.start > cleared && (e.end || t) >= t - health_window(cfg)), recording: { on: until > time(), remaining: max(0, until - time()), log: log } };
		}
	},
	// Optional recording: the watcher samples every 10 s into RAM (/tmp) for 30 minutes, then stops by itself.
    health_clear: {
        call: function() {
            let cleared = time();
            if (!writefile('/tmp/anyflowqos-health-cleared', '' + cleared))
                return { ok:false, error:'Could not clear recent problems' };
            return { ok:true, cleared };
        }
    },
    health_record: {
		args: { on: true, minutes: 30 },
		call: function(req) {
			if (type(req.args.on) != 'bool') return { ok: false, error: 'on must be true or false' };
			if (req.args.on && cursor().get('anyflowqos', 'global', 'health') == '0') return { ok: false, error: 'Health is switched off' };
			if (req.args.on) {
				writefile('/tmp/anyflowqos-health.json', sprintf('%J', { started: time(), minutes: req.args.minutes in [10, 30, 60] ? req.args.minutes : 30, points: [] }));
				let mins = req.args.minutes in [10, 30, 60] ? req.args.minutes : 30;
				writefile('/tmp/anyflowqos-health-until', '' + (time() + mins * 60));
			} else writefile('/tmp/anyflowqos-health-until', '0');
			return { ok: true };
		}
	},
	get_library: {
		call: function() {
			// Only a missing file means first use. An empty or damaged file
			// must fail the read, otherwise startup can post starter groups
			// over the user's saved library before they can restore it.
			let text = readfile(LIBRARY), saved = null;
			if (text == null && !stat(LIBRARY)) return { library: null };
			try { saved = json(text); } catch (e) {}
			if (type(saved) != 'object' || type(saved.state) != 'object' ||
			    type(saved.state.profiles) != 'object' || type(saved.state.groups) != 'object')
				die('Could not read the saved Flow library');
			return { library: saved };
		}
	},
	set_library: {
		// The library travels as JSON text: ubus messages cannot carry JSON null, and the library has some.
		args: { savedAt: '', text: '', transfer: '', part: 0, last: false },
		call: function(req) {
			let a = req.args, state = null;
			// One bounded scratch file in RAM. Each RPC completes before the next part.
			// A superseded or incomplete transfer cannot publish a partial library.
			if (a.transfer) {
				let scratch = '/tmp/anyflowqos-library-upload.json';
				if (!match(a.transfer, /^[0-9a-f-]{36}$/) || type(a.text) != 'string' ||
				    type(a.part) != 'int' || a.part < 0 || a.part > 64 || type(a.last) != 'bool')
					return {ok:false, error:'Invalid library transfer'};
				let pending = {id:a.transfer, next:0, text:''};
				if (a.part > 0) {
					try { pending = json(readfile(scratch) || 'null'); } catch (e) { pending = null; }
					if (!pending || pending.id != a.transfer || pending.next != a.part)
						return {ok:false, error:'Library transfer interrupted. Retry the save.'};
				}
				a.text = pending.text + a.text;
				if (length(a.text) > 262144) return {ok:false, error:'Flow library exceeds 256 KiB'};
				if (!a.last) {
					let data = sprintf('%J', {id:a.transfer, next:a.part + 1, text:a.text});
					if (writefile(scratch, data) != length(data)) return {ok:false, error:'Could not stage library'};
					return {ok:true};
				}
				unlink(scratch);
			}
			if (type(a.text) != 'string' || length(a.text) > 262144) return { ok: false, error: 'text (JSON, 256 KB max) is required' };
			try { state = json(a.text); } catch (e) { return { ok: false, error: 'text is not valid JSON' }; }
			if (type(state) != 'object' || type(state.profiles) != 'object' || type(state.groups) != 'object')
				return {ok:false, error:'Missing Flow Library profiles or groups'};
			if ('applicationCatalog' in state && !valid_catalog(state.applicationCatalog))
				return {ok:false, error:'Invalid application definitions'};
			mkdir('/etc/anyflowqos');
			let payload=sprintf('{"savedAt":%s,"state":%s}', match('' + (a.savedAt || ''), /^[0-9]{1,16}$/) ? a.savedAt : '0', a.text);
            writefile(LIBRARY + '.new', payload);
            if (readfile(LIBRARY + '.new') != payload || system('mv ' + LIBRARY + '.new ' + LIBRARY)!=0 || readfile(LIBRARY)!=payload)
                return { ok:false,error:'Could not verify the saved library' };
            return { ok: true, path: LIBRARY };
		}
	},
	get_config: { call: function() { return get_config(); } },
	set_config: {
		args: { global: {}, groups: [], flows: [] },
		call: function(req) {
			try { return set_config(req); }
			catch (e) { return { ok: false, error: type(e) == 'object' ? e.message : '' + e }; }
		}
	},
	apply: {
		call: function() {
			let rc = system('/etc/init.d/anyflowqos reload >/dev/null 2>&1');
			return { ok: rc == 0 };
		}
	}
};

return { anyflowqos: methods };
