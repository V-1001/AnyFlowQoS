// Join signatures: how a UDP connection starts, from its first packets (first-packet inspection, firstpkt.uc).
// 0.9.64.96: TCP too: the first packets that carry data (o = TCP payload lengths), with the marker "tcp". A TCP signature
// only ever matches a TCP connection and a UDP one only a UDP connection.
// A signature keeps only the order and sizes of the opening packets and a few protocol markers, never payload bytes
// (some replies carry the user's public address). Format, one line:
//   v1 o=u50.d50.u50.d50.d1232.u81 m=dz16,uc16
//   o = the first OPEN packets as direction (u = from the LAN device, d = to it) and UDP payload length
//   m = markers seen in the opening (sorted; see MARKERS below)
// Matching: the first 4 opening packets must be identical (the first 2 when a protocol marker names the protocol); the rest of the opening may arrive in another order
// (timing jitter), and every marker of the saved signature must be present. A saved signature without markers needs
// the whole opening to match as a set, so a bare size pattern alone is never enough.

const OPEN = 6;

function hexb(h, i) { return int(substr(h, i * 2, 2), 16); }

function markers(pkts) {
	let m = {}, up = filter(pkts, p => p[0] == 'u'), dn = filter(pkts, p => p[0] == 'd');
	// Server packets that all start with 16 zero bytes (Overwatch game servers).
	let zeros = filter(dn, p => length(p[3]) >= 32 && substr(p[3], 0, 32) == '00000000000000000000000000000000');
	if (length(dn) >= 2 && length(zeros) == length(dn)) m.dz16 = true;
	// The device's packets all start with the same 16 bytes (a per-connection session block; the value is not kept).
	for (let side in [['uc16', up], ['dc16', dn]]) {
		let list = filter(side[1], p => length(p[3]) >= 32), first = length(list) ? substr(list[0][3], 0, 32) : null;
		if (length(list) >= 3 && first != '00000000000000000000000000000000' && length(filter(list, p => substr(p[3], 0, 32) == first)) == length(list))
			m[side[0]] = true;
	}
	// RTP v2 (voice/video): only when 3+ packets of one direction share the payload type and the stream id (SSRC), so
	// random encrypted bytes that happen to start like RTP do not count.
	let rtp = {};
	for (let p in pkts) {
		let h = p[3];
		if (length(h) < 24 || p[2] < 12) continue;
		let b0 = hexb(h, 0), b1 = hexb(h, 1);
		if ((b0 & 0xc0) != 0x80 || (b1 & 0x7f) < 96 || (b1 & 0x7f) > 127) continue;
		let id = p[0] + (b1 & 0x7f) + substr(h, 16, 8);
		rtp[id] = (rtp[id] || 0) + 1;
		if (rtp[id] >= 3) m.rtp = true;
	}
	for (let p in pkts) {
		let h = p[3], len = p[2];
		if (length(h) < 8) continue;
		let b0 = hexb(h, 0), b1 = hexb(h, 1);
		// RTCP: version 2, a control packet type and a length field that matches the packet.
		if ((b0 & 0xc0) == 0x80 && b1 >= 0xc8 && b1 <= 0xcc && ((hexb(h, 2) << 8) + hexb(h, 3) + 1) * 4 <= len) m.rtcp = true;
		if (length(h) >= 16 && substr(h, 8, 8) == '2112a442') m.stun = true;                                      // STUN/TURN magic cookie
		if (len == 74 && substr(h, 0, 8) == '00010046') m.ipdisc = true;                                          // Discord voice IP discovery
		if (len == 8 && (substr(h, 0, 8) == '1337cafe' || substr(h, 0, 8) == '1337f00d')) m.vka = true;           // Discord voice keepalive
		if (len == 148 && b0 == 1) m.wg = true;                                                                    // WireGuard handshake
	}
	return sort(keys(m));
}

// conn: { pkts: [[dir, ms, len, hex]...] } from /tmp/anyflowqos-firstpkt.json
export function signature(conn) {
	let pkts = conn?.pkts || [];
	if (length(filter(pkts, p => p[0] == 'u')) < 1 || length(filter(pkts, p => p[0] == 'd')) < 1) return null;
	let open = map(slice(pkts, 0, OPEN), p => p[0] + p[2]);
	if (length(open) < 4) return null;
	let m = markers(pkts);
	if (conn.p == 'TCP') m = sort([...m, 'tcp']);
	return 'v1 o=' + join('.', open) + (length(m) ? ' m=' + join(',', m) : '');
};

// Parsed once per text (the watcher compares the same saved signatures every cycle); callers never change the result.
let parsed = {}, n_parsed = 0;
export function parse(sig) {
	if (type(sig) != 'string') return null;
	let hit = parsed[sig];
	if (hit != null) return hit || null;
	let r = match(sig, /^v1 o=([ud0-9.]+)( m=([a-z0-9,]+))?$/);
	let out = r ? { open: split(r[1], '.'), markers: r[3] ? split(r[3], ',') : [] } : false;
	if (++n_parsed > 4096) { parsed = {}; n_parsed = 1; }
	parsed[sig] = out;
	return out || null;
};
// Index key: the first two opening packets, which every match requires to be identical (see matches()).
export function key(sig) {
	let p = parse(sig);
	return p && length(p.open) >= 4 ? p.open[0] + '.' + p.open[1] : null;
};

export function valid(sig) { return type(sig) == 'string' && length(sig) <= 160 && !!parse(sig); };

function sameset(a, b) {
	if (length(a) != length(b)) return false;
	let x = sort(slice(a)), y = sort(slice(b));
	for (let i = 0; i < length(x); i++) if (x[i] != y[i]) return false;
	return true;
}

// true when the new connection's signature matches the saved one.
export function matches(saved, seen) {
	let a = parse(saved), b = parse(seen);
	if (!a || !b || length(b.open) < 4 || length(a.open) < 4) return false;
	// With a protocol marker (Discord discovery, STUN, WireGuard) the first exchange is enough to line up; otherwise the
	// first 4 packets must be identical.
	if ((index(a.markers, 'tcp') >= 0) != (index(b.markers, 'tcp') >= 0)) return false;   // TCP only with TCP
	let named = length(filter(a.markers, x => x == 'ipdisc' || x == 'stun' || x == 'wg')) > 0, fixed = named ? 2 : 4;
	for (let i = 0; i < fixed; i++) if (a.open[i] != b.open[i]) return false;
	// RTP/RTCP depend on whether someone was talking in the first packets, so they confirm but are never required.
	let need = filter(a.markers, x => x != 'rtp' && x != 'rtcp' && x != 'tcp');   // "tcp" alone names no protocol
	for (let mk in need) if (index(b.markers, mk) < 0) return false;
	if (!length(need)) {
		let n = min(length(a.open), length(b.open));
		return n >= OPEN && sameset(slice(a.open, 0, n), slice(b.open, 0, n));
	}
	return true;
};
