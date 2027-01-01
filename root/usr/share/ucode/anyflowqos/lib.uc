// AnyFlowQoS shared library: strict validation of the UCI config and the nft marking script.
// Used by the init script (via /usr/lib/anyflowqos/flows.uc) and the rpcd backend, so both apply the same rules.
'use strict';
import { readfile } from 'fs';
import { cursor } from 'uci';

export function hostname_pattern(value) {
	if (type(value) != 'string') return null;
	let name = replace(lc(trim(value)), /\.$/, ''), wildcard = substr(name,0,2) == '*.';
	let host = wildcard ? substr(name,2) : name;
	if (length(host)>253 || index(host,'.')<0 || iptoarr(host)) return null;
	// Keep the DNS length limit out of the regex. Bounded repetition is
	// expensive on OpenWrt when every label of every flow is rechecked.
	for (let label in split(host,'.'))
		if (!length(label) || length(label)>63 || substr(label,0,1)=='-' ||
		    substr(label,-1)=='-' || match(label,/[^a-z0-9-]/)) return null;
	return name;
};

export function hostname_matches(name, pattern) {
	if (!name || !pattern) return false;
	if (substr(pattern,0,2) != '*.') return name == pattern;
	let suffix = substr(pattern,1);
	return length(name)>length(suffix) && substr(name,-length(suffix)) == suffix;
};

export function valid_mac(mac) {
    return type(mac) == 'string' && match(mac, /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/) && mac != '00:00:00:00:00:00';
};
// Network devices AnyFlowQoS works on. follow_wan (default on): the device OpenWrt's wan interface uses now
// (pppoe-wan, eth1, ...), else wan_if. LAN: lan_if plus, with follow_lan (default on), every interface that is up in a
// firewall zone without masquerading (lan, guest, IoT VLANs). The service resolves this at each apply and keeps it in
// /tmp/anyflowqos-ifaces.json; the watcher re-checks it once a minute.
const IFNAME = /^[A-Za-z0-9_.@-]{1,15}$/;
function if_words(v) { return filter(type(v) == 'array' ? v : split(v || '', /[ ,]+/), x => match(x, IFNAME)); }
export function resolve_ifaces(cur, offline) {
    let g = cur.get_all('anyflowqos', 'global') || {};
    let wan = match(g.wan_if || '', IFNAME) ? g.wan_if : 'eth0', lans = if_words(g.lan_if || 'br-lan');
    if (!length(lans)) lans = ['br-lan'];
    let follow_wan = g.follow_wan != '0', follow_lan = g.follow_lan != '0', byname = {}, dump = null;
    if (!offline && (follow_wan || follow_lan)) {
        let conn = require('ubus').connect();
        if (conn) { dump = conn.call('network.interface', 'dump'); conn.disconnect(); }
        for (let i in (dump ? dump.interface : null) || []) byname[i.interface] = i;
    }
    if (follow_wan && byname.wan) {
        let w = byname.wan, d = (w.up && w.l3_device) || w.device;
        if (d && match(d, IFNAME)) wan = d;
    }
    if (follow_lan && dump)
        cur.foreach('firewall', 'zone', z => {
            if (z.masq == '1') return;
            for (let n in if_words(z.network)) {
                let i = byname[n], d = i && i.up ? i.l3_device || i.device : null;
                if (d && d != wan && d != 'lo' && match(d, IFNAME) && !(d in lans)) push(lans, d);
            }
        });
    return { wan, lans, follow_wan, follow_lan };
};
// What the service applied (falls back to the config when the service has not resolved it yet).
export function ifaces(cur) {
    if (!getenv('AFQ_CONFDIR')) {
        let f = null;
        try { f = json(readfile('/tmp/anyflowqos-ifaces.json') || 'null'); } catch (e) { f = null; }
        if (f && f.wan && length(f.lans)) return f;
    }
    return resolve_ifaces(cur, true);
};

export function lan_hosts(lan) {
    let hosts = {}, devs = type(lan) == 'array' ? lan : [lan];
    for (let line in split(readfile('/tmp/dhcp.leases') || '', '\n')) {
        let w = split(trim(line), /[ \t]+/);
        if (length(w) >= 4 && valid_mac(lc(w[1])) && (!int(w[0]) || int(w[0]) > time()))
            hosts[w[2]] = { mac: lc(w[1]), name: w[3] == '*' ? '' : w[3], ip: w[2] };
    }
    for (let line in split(readfile('/proc/net/arp') || '', '\n')) {
        let w = split(trim(line), /[ \t]+/);
        if (length(w) < 6 || !(w[5] in devs) || w[2] != '0x2' || !valid_mac(lc(w[3]))) continue;
        if (!hosts[w[0]] || hosts[w[0]].mac != lc(w[3]))
            hosts[w[0]] = { mac: lc(w[3]), name: '', ip: w[0] };
    }
    // 0.9.64.97: names from OpenWrt's static DHCP hosts (Network > DHCP > Static leases) win, as in LuCI. A device with
    // a fixed address often has no lease line (or asks with no hostname), so before this it showed as unnamed.
    let named = {};
    try {
        let cur = cursor();
        cur.foreach('dhcp', 'host', h => {
            let name = type(h.name) == 'string' ? trim(h.name) : '';
            if (!length(name)) return;
            let macs = type(h.mac) == 'array' ? h.mac : split(trim(h.mac || ''), /[ 	]+/);
            for (let m in macs) if (valid_mac(lc(m))) named[lc(m)] = { name, ip: type(h.ip) == 'string' ? h.ip : '' };
        });
    } catch (e) { named = {}; }
    for (let ip, h in hosts) if (named[h.mac]) h.name = named[h.mac].name;
    return hosts;
};
export function group_macs(s) {
    if (s.restricted != '1') return null;
    let macs = type(s.member) == 'array' ? s.member : (s.member ? [s.member] : []);
    for (let mac in macs) if (!valid_mac(mac)) die('Invalid FlowMatch device address');
    return macs;
};

// FlowMatch membership and the two device policies are independent sets.
// Older profiles used the same member list for both purposes.
export function device_scopes(s) {
	let result = { defaults:[], locked:[] };
	if (s.match_all == '1') {
		let scope = group_macs(s);
		if (scope == null) die('Whole-device groups require a restricted device list');
		result[s.exclusive == '1' ? 'locked' : 'defaults'] = scope;
	}
	for (let key in ['defaults','locked']) {
		let value = s[key + '_mac'];
		if (value == null) continue;
		if (s.match_all == '1') die('Mixed device assignment formats');
		result[key] = type(value) == 'array' ? value : [value];
		for (let mac in result[key]) if (!valid_mac(mac)) die('Invalid device assignment address');
	}
	return result;
};

// Group queues: [nft set prefix, DSCP]. Gaming = VA (44) and Voice = EF (46): both land in CAKE's Voice tin; the Hybrid
// engine gives Gaming the Game lane and Voice the Voice lane. 'Low latency' is the old single choice, still accepted
// (same tag as Voice) until migrate_queues() rewrites it.
export const QUEUES = { 'Gaming': ['gm', 44], 'Voice': ['ll', 46], 'Low latency': ['ll', 46], 'Buffered video': ['bv', 26], 'Video': ['vi', 34], 'Bulk': ['bk', 8], 'Best effort': null };
const MARKED = ['Bulk', 'Buffered video', 'Video', 'Voice', 'Gaming'];   // rule order: later rules win for Gaming
const PREFIXES = ['gm', 'll', 'vi', 'bv', 'bk'];
const LANE_OPTIONS = { Gaming:'game', Voice:'voice', Video:'video', 'Buffered video':'buffer', Bulk:'bulk' };
export function lane_availability(g, observed) {
	let available = { 'Best effort':true };
	for (let name, option in LANE_OPTIONS) {
		let v = g['custom_on_' + option];
		let enabled = option == 'buffer' ? (v == '1' || v === true) : (v != '0' && v !== false);
		available[name] = enabled && observed?.[name] !== false;
	}
	return available;
};
export function confirmed_group_lanes() {
	if (getenv('AFQ_CONFDIR')) return null;
	try {
		let v = json(readfile('/tmp/anyflowqos-group-lanes.json') || 'null');
		return type(v) == 'object' ? v : null;
	} catch (e) { return null; }
};
export function group_route(group, g, available, device_defaults) {
	let primary = group.queue == 'Low latency' ? 'Voice' : group.queue;
	let fallback = group.fallback || (primary == 'Buffered video' ? 'Video' : 'Best effort');
	let effective = primary;
	if (g.engine == 'custom' && primary != 'Best effort' && !available[primary])
		effective = available[fallback] ? fallback : 'Best effort';
	let mark = QUEUES[effective];
	// Direct Best effort groups have always left the endpoint's DSCP alone.
	// An exhausted Custom route must explicitly send even a premarked packet to CS0.
	if (effective == 'Best effort' && (primary != 'Best effort' || device_defaults || group.match_all == '1')) mark = ['be', 0];
	return { primary, fallback, effective, prefix:mark?.[0], dscp:mark?.[1] };
};
export function is_low_latency(q) { return q == 'Gaming' || q == 'Voice' || q == 'Low latency'; };
const VOICE_NAMES = /discord|teamspeak|mumble|ventrilo|zoom|teams|whatsapp|facetime|skype|webex|signal|voice|calls?|voip/i;
// One-time move from 'Low latency' to Gaming or Voice: Voice when the group's name or one of its saved flows' names
// looks like a voice app, otherwise Gaming. Changes the cursor only (the caller commits). Returns [{name, queue}].
export function migrate_queues(cur) {
	let names = {}, moved = [];
	cur.foreach('anyflowqos', 'flow', s => {
		if (!s.group) return;
		if (!names[s.group]) names[s.group] = [];
		push(names[s.group], s.name || '');
	});
	cur.foreach('anyflowqos', 'group', s => {
		if (s.queue != 'Low latency') return;
		let voice = match(s.name || '', VOICE_NAMES) || length(filter(names[s.name] || [], n => match(n, VOICE_NAMES)));
		let q = voice ? 'Voice' : 'Gaming';
		cur.set('anyflowqos', s['.name'], 'queue', q);
		push(moved, { name: s.name, queue: q });
	});
	return moved;
};
const VOICE = '{ 32, 40, 44, 46, 48, 56 }';
const VIDEO_OR_VOICE = '{ 16, 18, 20, 22, 24, 26, 28, 30, 34, 36, 38, 32, 40, 44, 46, 48, 56 }';
const MIN_PREFIX = { '4': 12, '6': 32 };
export const LIMITS = { flows: 64, endpoints: 500, groups: 16, port_ranges: 32, rate_min: 1000, rate_max: 10000000 };

function fail(msg) { die(msg); }

// Public internet address? Rejects private, loopback, link-local, CGNAT, multicast, reserved.
function is_public(a) {
	if (length(a) == 4) {
		let x = a[0], y = a[1];
		return !(x == 0 || x == 10 || x == 127 || x >= 224 || (x == 100 && y >= 64 && y < 128) ||
		         (x == 169 && y == 254) || (x == 172 && y >= 16 && y < 32) || (x == 192 && y == 168));
	}
	let first = a[0];
	return !(first == 0 || (first & 0xfe) == 0xfc || first == 0xff || (first == 0xfe && (a[1] & 0xc0) == 0x80));
};

// "1.2.3.4", "1.2.3.0/24", "2001:db8::/48" or "any" -> { fam, text } (fam null for any)
export function parse_net(text) {
	if (text == 'any')
		return { fam: null, text: null };
	let m = match(text, /^([0-9a-fA-F:.]+)(\/([0-9]+))?$/);
	if (!m) fail(`"${text}" is not an IP address or range`);
	let a = iptoarr(m[1]);
	if (!a) fail(`"${text}" is not an IP address or range`);
	let fam = length(a) == 4 ? '4' : '6', max = fam == '4' ? 32 : 128;
	let bits = m[3] != null ? int(m[3]) : max;
	if (bits < MIN_PREFIX[fam] || bits > max) fail(`"${text}" is too broad (/${MIN_PREFIX[fam]} or narrower)`);
	if (!is_public(a)) fail(`"${text}" is not a public internet address`);
	return { fam, text: bits == max ? m[1] : `${m[1]}/${bits}` };
};

// "8572" | "8500-8600" | "8500-8600,9000" | "" -> [[lo, hi], ...]
export function parse_ports(text, any_server) {
	if (text == null || text == '') {
		if (any_server) fail('a rule for any server needs ports');
		return [[1, 65535]];
	}
	let out = [], span = 0;
	for (let part in split(text, ',')) {
		let m = match(part, /^([0-9]+)(-([0-9]+))?$/);
		if (!m) fail(`"${part}" is not a port or port range`);
		let lo = int(m[1]), hi = m[3] != null ? int(m[3]) : lo;
		if (lo < 1 || hi > 65535 || lo > hi) fail(`port range ${part} is out of bounds`);
		push(out, [lo, hi]);
		span += hi - lo + 1;
	}
	if (length(out) > LIMITS.port_ranges) fail('too many port ranges');
	if (any_server && (span > 5000 || length(filter(out, r => r[0] < 1024))))
		fail('port-only rules need ports >= 1024 and at most 5000 ports');
	return out;
};

// "<ip|cidr|any> <tcp|udp|any> [ports]" -> { fam, net, protos, ports };
export function parse_endpoint(text) {
	let w = split(trim(text), /[ \t]+/);
	if (length(w) < 2 || length(w) > 3) fail(`endpoint "${text}" must be "<ip or range or any> <tcp|udp|any> [ports]"`);
	let net = parse_net(w[0]);
	let proto = lc(w[1]);
	if (!(proto in ['tcp', 'udp', 'any'])) fail(`protocol must be tcp, udp or any, not "${w[1]}"`);
	return { fam: net.fam, net: net.text, protos: proto == 'any' ? ['tcp', 'udp'] : [proto], ports: parse_ports(w[2], net.fam == null) };
};

// An optional per-flow restriction only removes candidates. Never turn a
// permitted port into an endpoint. Use the original remote port both ways.
export function port_limits(lines) {
	if (lines == null) return null;
	if (type(lines) == 'string') lines = [lines];
	if (type(lines) != 'array' || length(lines) > LIMITS.port_ranges) fail('Invalid port restrictions');
	if (!length(lines)) return null;
	let out = { UDP: [], TCP: [] }, count = 0;
	for (let line in lines) {
		if (type(line) != 'string' || length(line) > 400 || !match(line, /^(udp|tcp) [0-9,-]+$/))
			fail('Expected udp or tcp followed by remote ports');
		let fields = split(line, ' '), spans = out[uc(fields[0])];
		for (let interval in parse_ports(fields[1], false)) {
			if (++count > LIMITS.port_ranges) fail('Too many restricted port ranges');
			push(spans, interval);
		}
	}
	return out;
};

export function port_allowed(limits, proto, remote) {
	if (!limits) return true;
	for (let span in (limits[proto] || []))
		if (remote >= span[0] && remote <= span[1]) return true;
	return false;
};

// Static endpoint/range rules can bypass the Watcher. Intersect their
// original transport and ports with the restriction before emitting nft.
function restricted_ports(limits, proto, ports) {
	if (!limits) return ports;
	let out = [];
	for (let a in ports) for (let b in limits[uc(proto)]) {
		let lo = max(a[0], b[0]), hi = min(a[1], b[1]);
		if (lo <= hi) push(out, [lo, hi]);
	}
	return out;
}

export function parse_rate(v) {
	let n = int(v);
	if (type(v) == 'string' && !match(v, /^[0-9]+$/)) fail(`rate "${v}" must be a number of kbit/s`);
	if (n < LIMITS.rate_min || n > LIMITS.rate_max) fail(`rate ${v} kbit/s is out of range`);
	return n;
};

// Canonical detection exclusion: network (or "any"), optionally followed by UDP ports.
export function exclusion(line) {
    if (type(line) != 'string' || length(line)>512) die('Invalid detection exclusion');
    let parts=split(line,' '), net=parts[0], addr=null, bits=0;
    if (length(parts)>2 || !length(net)) die('Invalid detection exclusion');
    if (net!='any') {
        let m=match(net,/^([0-9a-fA-F:.]+)(\/([0-9]+))?$/);
        addr=m ? iptoarr(m[1]) : null;
        if (!addr) die('Invalid excluded address');
        bits=m[3]!=null ? int(m[3]) : length(addr)*8;
        if (bits>length(addr)*8) die('Invalid excluded prefix');
    }
    if (net=='any' && !parts[1]) die('Missing excluded port');
    return {addr,bits,ports:parse_ports(parts[1],false)};
};
export function excluded_peer(rule,ip,port) {
    if (rule.addr) {
        let addr=iptoarr(ip);
        if (!addr || length(addr)!=length(rule.addr)) return false;
        for (let i=0;i*8<rule.bits;i++) {
            let shift=max(0,8-rule.bits+i*8);
            if ((addr[i] >> shift)!=(rule.addr[i] >> shift)) return false;
        }
    }
    for (let range in rule.ports) if (port>=range[0] && port<=range[1]) return true;
    return false;
};
// Read groups + flows from a uci cursor -> { prefix_fam: [elements] };
function group_routes(cur, g, observed) {
	let routes = {}, available = lane_availability(g, observed), owners = {}, groups = [];
	cur.foreach('anyflowqos', 'group', s => {
		if (!(s.queue in QUEUES)) fail(`group "${s.name}" has unknown queue "${s.queue}"`);
		let scope = group_macs(s);
		let devices = device_scopes(s);
		for (let mode, addresses in devices) {
			for (let address in addresses) {
				let mac = lc(address), owner = s['.name'] + '/' + mode;
				if (mac in owners && owners[mac] != owner) fail(`Device ${mac} has overlapping whole-device groups`);
				owners[mac] = owner;
			}
		}
		push(groups, { s, scope, devices });
	});
	let defaults = length(keys(owners)) > 0;
	for (let group in groups) {
		let s = group.s;
		let route = group_route(s, g, available, defaults);
		// Direct Best effort endpoints only clear a premark where they override a device default.
		let scope = route.primary == 'Best effort' && defaults
			? filter(keys(owners), mac => group.scope == null || mac in group.scope) : group.scope;
		routes[s.name] = { ...route, scope, devices: group.devices };
	}
	return routes;
}
// nft interval sets reject intersecting tuples. Under each MAC/protocol,
// emit only the ports a broader network or an earlier interval has not covered.
function network_at(addr, bits) {
	let bytes = slice(addr);
	for (let i = int(bits / 8); i < length(bytes); i++)
		bytes[i] &= (255 << (8 - min(8, max(0, bits - 8 * i)))) & 255;
	return arrtoip(bytes);
}
function disjoint_endpoints(elements) {
	let groups = {}, out = {};
	for (let tuple in keys(elements)) {
		let fields = split(tuple, ' . '), ports = split(pop(fields), '-'), proto = pop(fields);
		let net = split(pop(fields), '/'), addr = iptoarr(net[0]), width = length(addr) * 8;
		let bits = net[1] == null ? width : int(net[1]), base = network_at(addr, bits);
		let scope = length(fields) ? fields[0] + ' . ' : '', key = scope + proto;
		if (!groups[key]) groups[key] = {};
		if (!groups[key][bits]) groups[key][bits] = {};
		if (!groups[key][bits][base]) groups[key][bits][base] = [];
		push(groups[key][bits][base], [int(ports[0]), int(ports[1] ?? ports[0])]);
	}
	for (let key, levels in groups) {
		let prefix = split(key, ' . '), proto = pop(prefix), mac = length(prefix) ? prefix[0] + ' . ' : '';
		let broader = [];
		for (let level in sort(keys(levels), (a,b) => int(a)-int(b))) {
			for (let base, ranges in levels[level]) {
				let addr = iptoarr(base), covered = [];
				for (let ancestor in broader)
					for (let range in levels[ancestor][network_at(addr,int(ancestor))] || []) push(covered,range);
				sort(covered, (a,b) => a[0]-b[0]);
				sort(ranges, (a,b) => a[0]-b[0]);
				let previous = 0, net = int(level)==length(addr)*8 ? base : base+'/'+level;
				for (let range in ranges) {
					let lo = max(previous+1, range[0]), hi = range[1];
					previous = max(previous, hi);
					let emit = (a,b) => { out[mac+net+' . '+proto+' . '+(a==b ? a : a+'-'+b)] = true; };
					for (let other in covered) {
						if (other[0]>hi || lo>hi) break;
						if (lo<other[0]) emit(lo,other[0]-1);
						lo = max(lo,other[1]+1);
					}
					if (lo<=hi) emit(lo,hi);
				}
			}
			push(broader,level);
		}
	}
	return out;
}
export function rule_sets(cur, routes) {
	let sets = {}, n = 0;
	if (cur.get('anyflowqos', 'global', 'tag') == '0') return sets;
	if (!routes) routes = group_routes(cur, cur.get_all('anyflowqos', 'global') || {}, confirmed_group_lanes());
	cur.foreach('anyflowqos', 'flow', s => {
		if (s.enabled == '0' || s.apply == '0') return;   // paused, or detect only (recognized but never tagged)
		let route = routes[s.group];
		if (!route?.prefix) return;
		let limits = port_limits(s.port_limit);
		for (let ep in (type(s.endpoint) == 'array' ? s.endpoint : (s.endpoint ? [s.endpoint] : []))) {
			let e = parse_endpoint(ep);
			if (++n > LIMITS.endpoints) fail('too many endpoints');
			for (let fam in (e.fam ? [e.fam] : ['4', '6'])) {
				let addr = e.net != null ? e.net : (fam == '4' ? '0.0.0.0/0' : '::/0');
				for (let p in e.protos)
					for (let r in restricted_ports(limits, p, e.ports)) {
						let key = route.prefix + '_rules' + fam;
						let port = r[0] == r[1] ? ('' + r[0]) : (r[0] + '-' + r[1]);
						if (!sets[key]) sets[key] = {};
						let elem = addr + ' . ' + p + ' . ' + port;
                        if (route.scope == null) sets[key][elem] = true;
                        else {
                            let scoped = route.prefix + '_members' + fam;
                            if (!sets[scoped]) sets[scoped] = {};
                            for (let mac in route.scope) sets[scoped][mac + ' . ' + elem] = true;
                        }
					}
			}
		}
	});
	for (let key in keys(sets)) if (length(sets[key]) > 1) sets[key] = disjoint_endpoints(sets[key]);
	return sets;
};

// Atomic nft script for table inet anyflowqos: declare, flush mark_flows + static sets, refill. Live sets are kept.
export function nft_script(cur) {
	let ifs = ifaces(cur), wan = ifs.wan;
	// One LAN device keeps the plain match (same script as before); several become a set.
	let lan = length(ifs.lans) == 1 ? `"${ifs.lans[0]}"` : `{ ${join(', ', map(ifs.lans, d => `"${d}"`))} }`;
	let g = cur.get_all('anyflowqos', 'global') || {};
	let routes = g.tag == '0' ? {} : group_routes(cur, g, g.engine == 'custom' ? confirmed_group_lanes() : null);
	let sets = rule_sets(cur, routes), out = ['table inet anyflowqos {'];
	let exact = {}, prefixes = [...PREFIXES], names = [...MARKED];
	let device_rules = [], exclusive_rules = [], defaults = false;
	for (let id, route in routes) for (let mode, addresses in route.devices) {
		if (!length(addresses)) continue;
		defaults = true;
		let rules = mode == 'locked' ? exclusive_rules : device_rules;
		let members = '{ ' + join(', ', addresses) + ' }';
		for (let fam in ['4','6']) {
			let ip = fam == '4' ? 'ip' : 'ip6';
			let head = `add rule inet anyflowqos mark_flows iifname ${lan} oifname "${wan}" meta nfproto ipv${fam} ether saddr ${members}`;
			push(rules, `${head} ${ip} dscp set ${route.dscp} counter comment "device default v${fam}"`);
			// shape.sh stores TCP/UDP and other protocols in postrouting. ICMP errors
			// can belong to another connection; store only the echo request's own mark.
			let echo = fam == '4' ? 'icmp type echo-request' : 'icmpv6 type echo-request';
			push(rules, `${head} ${echo} ct direction original ct mark & 0xffffff00 == 0 ct mark set ${ip} dscp or 0x80 counter comment "device echo v${fam}"`);
			if (mode == 'locked') push(rules, `${head} counter return comment "exclusive device queue v${fam}"`);
		}
	}
	for (let id, route in routes)
		if (route.prefix && (defaults || (g.engine == 'custom' && route.primary != route.effective)))
			exact[route.prefix] = route.dscp;
	// Auto publishes exact tuples even with an empty Flow Library. Only
	// group policy needs the extra per-protocol MAC lookups.
	let group_exact = keys(exact);
	if (g.tag != '0' && g.auto == '1')
		for (let lane in ['Voice','Gaming','Video'])
			exact[QUEUES[lane][0]] = QUEUES[lane][1];
	let host_sets = {};
	if (g.hostname_recognition == '1' && g.tag != '0')
		cur.foreach('anyflowqos','flow', f => {
			let route = routes[f.group];
			if (f.hostname && f.enabled != '0' && f.apply != '0' && route?.prefix)
				host_sets[route.prefix + (route.scope == null ? '_conn' : '_mac')] = route;
		});
	let host_rules = [], host_flush = [];
	for (let id in sort(keys(host_sets))) {
		let route = host_sets[id], scoped = route.scope != null;
		for (let fam in ['4','6']) for (let proto in ['tcp','udp']) {
			let name = `hn_${id}${fam}_${proto}`, addr = fam == '4' ? 'ipv4_addr' : 'ipv6_addr', ip = fam == '4' ? 'ip' : 'ip6';
			let fields = (scoped ? 'ether_addr . ' : '') + `${addr} . ${addr} . inet_service . inet_service`;
			push(out,`  set ${name} { type ${fields}; flags timeout; timeout 5m; }`);
			push(host_flush,`flush set inet anyflowqos ${name}`);
			let tuple = (scoped ? 'ether saddr . ' : '') + `${ip} saddr . ${ip} daddr . th sport . th dport`;
			push(host_rules,`add rule inet anyflowqos mark_flows iifname ${lan} oifname "${wan}" meta nfproto ipv${fam} meta l4proto ${proto} ${tuple} @${name} ${ip} dscp set ${route.dscp} counter comment "saved hostname"`);
		}
	}
	if ('be' in exact) { push(prefixes, 'be'); push(names, 'Best effort'); }
	for (let pre in prefixes)
		for (let fam in ['4', '6']) {
			let t = fam == '4' ? 'ipv4_addr' : 'ipv6_addr';
			push(out, `  set ${pre}_rules${fam} { type ${t} . inet_proto . inet_service; flags interval; }`);
			push(out, `  set ${pre}_live${fam} { type ${t} . inet_proto . inet_service; flags timeout; timeout 5m; }`);
		}
	for (let pre in prefixes) {
        for (let fam in ['4','6']) {
            let t = fam == '4' ? 'ipv4_addr' : 'ipv6_addr';
            push(out, `  set ${pre}_members${fam} { type ether_addr . ${t} . inet_proto . inet_service; flags interval; }`);
        }
        // New names let a running installation replace the old four-field
        // lookups without changing the type of an existing nft set.
        push(out, `  set ${pre}_flow4 { type ipv4_addr . ipv4_addr . inet_proto . inet_service . inet_service; flags timeout; timeout 5m; }`);
        for (let proto in ['tcp','udp'])
            push(out, `  set ${pre}_macflow4_${proto} { type ether_addr . ipv4_addr . ipv4_addr . inet_service . inet_service; flags timeout; timeout 5m; }`);
    }
	// nft encodes at most five concatenated datatypes on this router. Scoped
	// tags keep the MAC and both IP addresses; separate TCP/UDP sets carry protocol.
	for (let pre in sort(keys(exact))) {
		push(out, `  set gp_${pre}_conn4 { type ipv4_addr . ipv4_addr . inet_proto . inet_service . inet_service; flags timeout; timeout 5m; }`);
		if (!(pre in group_exact)) continue;
		for (let proto in ['tcp','udp'])
			push(out, `  set gp_${pre}_mac4_${proto} { type ether_addr . ipv4_addr . ipv4_addr . inet_service . inet_service; flags timeout; timeout 5m; }`);
	}
    push(out,'  set auto_bulk4 { type ipv4_addr . ipv4_addr . inet_proto . inet_service . inet_service; flags timeout; timeout 5m; }');

    push(out,
        '  set dc_stream4 { type ether_addr . ipv4_addr . ipv4_addr . inet_service; flags timeout; timeout 20s; }',
        '  set dc_pending4 { type ether_addr . ipv4_addr . ipv4_addr . inet_service . inet_service; flags dynamic,timeout; size 256; timeout 5s; }',
        '  set dc_bridge4 { type ether_addr . ipv4_addr . ipv4_addr . inet_service . inet_service; flags dynamic,timeout; size 256; timeout 8s; }',
        '  chain dc_open4 { }', '  chain dc_match4 { }');
    push(out, '  chain forget_reused4 { }', '  chain mark_flows { type filter hook forward priority mangle; policy accept; }', '}');
	push(out, 'flush chain inet anyflowqos mark_flows', 'flush chain inet anyflowqos forget_reused4', ...host_flush);
	// Both kinds are flushed on every apply: a live tag from before a change (e.g. auto Gaming on a flow just saved
	// as Video) must not outlive it. The watcher refills the live sets within one 2 s cycle.
	for (let pre in prefixes)
		for (let fam in ['4', '6'])
			push(out, `flush set inet anyflowqos ${pre}_rules${fam}`, `flush set inet anyflowqos ${pre}_live${fam}`);
	for (let pre in prefixes)
        for (let suffix in ['members4','members6','flow4','macflow4_tcp','macflow4_udp'])
            push(out, `flush set inet anyflowqos ${pre}_${suffix}`);
	for (let pre in sort(keys(exact))) for (let kind in (pre in group_exact ? ['conn4','mac4_tcp','mac4_udp'] : ['conn4']))
		push(out, `flush set inet anyflowqos gp_${pre}_${kind}`);
    for (let key in sort(keys(sets))) if (length(keys(sets[key])))
		push(out, `add element inet anyflowqos ${key} { ${join(', ', sort(keys(sets[key])))} }`);
	// 1. Live tags (recognized on new servers, auto-prioritized) only raise a mark.
	// 2. Saved endpoints come last and set their queue exactly, so a saved flow's queue always wins, even when it
	//    is lower than a live tag or than the device's own mark.
	// The first original packet starts a fresh conntrack lifetime. Clear
	// matching temporary decisions before marking even if the watcher has not
	// seen the old row disappear. Leave saved rules and device defaults alone.
	push(out, `add rule inet anyflowqos mark_flows iifname ${lan} oifname "${wan}" meta nfproto ipv4 meta l4proto { tcp, udp } ct direction original ct original packets 1 counter jump forget_reused4`);
	// Only leave our marking chain. Postrouting still stores the selected DSCP for replies.
	// Clear untrusted device tags before classification. DSCP excludes the ECN bits.
	let honor = g.honor_dscp != '0';
	if (!honor && g.tag != '0') for (let ip in ['ip','ip6'])
		push(out, 'add rule inet anyflowqos mark_flows iifname '+lan+' oifname "'+wan+'" '+ip+' dscp != 0 '+ip+' dscp set 0 counter comment "ignore device DSCP"');
	push(out, ...exclusive_rules);
	let reset = 'add rule inet anyflowqos forget_reused4';
	let tuple4 = 'ip saddr . ip daddr . meta l4proto . th sport . th dport';
	let mac4 = 'ether saddr . ip saddr . ip daddr . th sport . th dport';
	for (let pre in prefixes) {
		push(out, `${reset} delete @${pre}_flow4 { ${tuple4} }`);
		for (let proto in ['tcp','udp'])
			push(out, `${reset} meta l4proto ${proto} delete @${pre}_macflow4_${proto} { ${mac4} }`);
	}
	for (let pre in sort(keys(exact))) {
		push(out, `${reset} delete @gp_${pre}_conn4 { ${tuple4} }`);
		if (!(pre in group_exact)) continue;
		for (let proto in ['tcp','udp'])
			push(out, `${reset} meta l4proto ${proto} delete @gp_${pre}_mac4_${proto} { ${mac4} }`);
	}
	// 1. Live tags (recognized on new servers, auto-prioritized) only raise a mark.
	// 2. Saved endpoints come last and set their queue exactly, so a saved flow's queue always wins, even when it
	//    is lower than a live tag or than the device's own mark.
	push(out, `${reset} delete @auto_bulk4 { ${tuple4} }`);
	push(out,'flush set inet anyflowqos auto_bulk4',
        `add rule inet anyflowqos mark_flows iifname ${lan} oifname "${wan}" meta nfproto ipv4 ip dscp 0 ip saddr . ip daddr . meta l4proto . th sport . th dport @auto_bulk4 ip dscp set cs1 counter comment "automatic Bulk connection"`);

    // No provisional decision survives a policy reload or a tuple's reuse.
    for (let k in ['dc_open4','dc_match4']) push(out,'flush chain inet anyflowqos '+k);
    for (let k in ['dc_stream4','dc_pending4','dc_bridge4']) push(out,'flush set inet anyflowqos '+k);
    if (g.enabled=='1' && g.mode=='active' && g.engine=='custom' && g.firstpkt=='1' && g.recognize=='1' && g.tag!='0') {
        for (let k in ['dc_pending4','dc_bridge4'])
            push(out,reset+' meta l4proto udp delete @'+k+' { ether saddr . ip saddr . ip daddr . udp sport . udp dport }');
        let h='add rule inet anyflowqos mark_flows iifname '+lan+' oifname "'+wan+'" meta nfproto ipv4 meta l4proto udp ct direction original ';
        // Normal exact, device and manual policy rules below retain precedence.
        push(out,h+'ether saddr . ip saddr . ip daddr . udp dport @dc_stream4 jump dc_open4');
        let gate='add rule inet anyflowqos dc_open4 meta l4proto udp ';
        push(out,gate+'ct original packets 1-8 jump dc_match4');
        push(out,gate+'ether saddr . ip saddr . ip daddr . udp sport . udp dport @dc_bridge4 ip dscp 0 ip dscp set 46 counter comment "Discord voice handoff"');
    }
    for (let kind in ['live','flow','macflow','rules','members']) {
		if (kind == 'rules') push(out, ...device_rules, ...host_rules);
		if (kind == 'rules') for (let pre in sort(keys(exact))) {
			let head = `add rule inet anyflowqos mark_flows iifname ${lan} oifname "${wan}" meta nfproto ipv4`;
			push(out, `${head} ip saddr . ip daddr . meta l4proto . th sport . th dport @gp_${pre}_conn4 ip dscp set ${exact[pre]} counter comment "saved group conn"`);
			if (!(pre in group_exact)) continue;
			for (let proto in ['tcp','udp'])
				push(out, `${head} meta l4proto ${proto} ether saddr . ip saddr . ip daddr . th sport . th dport @gp_${pre}_mac4_${proto} ip dscp set ${exact[pre]} counter comment "saved group mac"`);
		}
		for (let name in names) {
			if (name == 'Best effort' && !(kind in ['rules','members'])) continue;
			let mark = QUEUES[name] || ['be',0], pre = mark[0], dscp = mark[1];
			for (let fam in ['4', '6']) {
				let ipk = fam == '4' ? 'ip' : 'ip6';
				if (fam == '6' && kind in ['flow','macflow']) continue;
                // Trusted nonzero device marks bypass live guesses. Explicit rules still run last.
                // Otherwise live tags only raise a mark: Bulk only from 0, Video and Voice never over a voice-class mark. Gaming moves
                // anything that isn't VA yet to VA (a game's own EF too), so Hybrid puts it in the Game lane.
                let guard = kind in ['members','rules'] ? '' : (honor || name == 'Bulk' ? `${ipk} dscp 0 ` : name == 'Gaming' ? `${ipk} dscp != 44 ` :
                            `${ipk} dscp != ${name in ['Video', 'Buffered video'] ? VIDEO_OR_VOICE : VOICE} `);
				let head = `add rule inet anyflowqos mark_flows iifname ${lan} oifname "${wan}" meta nfproto ipv${fam} ${guard}`;
				let action = `${ipk} dscp set ${dscp} counter comment "${name} ${kind} v${fam}"`;
				if (kind == 'macflow') {
					for (let proto in ['tcp','udp'])
						push(out, `${head}meta l4proto ${proto} ether saddr . ip saddr . ip daddr . th sport . th dport @${pre}_macflow4_${proto} ${action}`);
				} else if (kind == 'flow') {
					push(out, `${head}ip saddr . ip daddr . meta l4proto . th sport . th dport @${pre}_flow4 ${action}`);
				} else {
					let source = kind == 'members' ? 'ether saddr . ' : '';
					push(out, `${head}${source}${ipk} daddr . meta l4proto . th dport @${pre}_${kind}${fam} ${action}`);
				}
			}
		}
	}
	return join('\n', out) + '\n';
};
