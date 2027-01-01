const std = @import("std");
const Kdf = std.crypto.kdf.hkdf.HkdfSha256;
const Gcm = std.crypto.aead.aes_gcm.Aes128Gcm;
const Aes = std.crypto.core.aes.Aes128;
const max_size = 8192;

const Cursor = struct {
    data: []const u8,
    pos: usize = 0,

    fn take(c: *Cursor, n: usize) ![]const u8 {
        if (n > c.data.len - c.pos) return error.Truncated;
        const start = c.pos;
        c.pos += n;
        return c.data[start..c.pos];
    }
    fn byte(c: *Cursor) !u8 {
        return (try c.take(1))[0];
    }
    fn integer(c: *Cursor) !usize {
        const first = try c.byte();
        const size = @as(usize, 1) << @as(u3, @intCast(first >> 6));
        var result: usize = first & 63;
        for (try c.take(size - 1)) |b| {
            if (result > max_size) return error.OutOfRange;
            result = result * 256 + b;
        }
        return result;
    }
};

fn expand(comptime size: usize, secret: [32]u8, comptime label: []const u8) [size]u8 {
    const name = "tls13 " ++ label;
    const info = [_]u8{ 0, size, name.len } ++ name.* ++ [_]u8{0};
    var result: [size]u8 = undefined;
    Kdf.expand(&result, &info, secret);
    return result;
}

fn salt(comptime hex: []const u8) [20]u8 {
    var bytes: [20]u8 = undefined;
    _ = std.fmt.hexToBytes(&bytes, hex) catch unreachable;
    return bytes;
}

// RFC 9001 and RFC 9369. Only client Initial packets from the opening flight
// are eligible. Later encryption levels and application data have no decoder.
fn initial(packet: []const u8, plain: []u8) ![]const u8 {
    if (packet.len < 1200 or packet.len > max_size) return error.Size;
    var c = Cursor{ .data = packet };
    const first = try c.byte();
    const version = std.mem.readInt(u32, (try c.take(4))[0..4], .big);
    const v2 = version == 0x6b3343cf;
    if (!(version == 1 and first >> 4 == 12) and !(v2 and first >> 4 == 13)) return error.Version;
    const dcid_len = try c.byte();
    if (dcid_len == 0 or dcid_len > 20) return error.Cid;
    const dcid = try c.take(dcid_len);
    const scid_len = try c.byte();
    if (scid_len > 20) return error.Cid;
    _ = try c.take(scid_len);
    const token_size = try c.integer();
    _ = try c.take(token_size);
    const payload_size = try c.integer();
    const offset = c.pos;
    const body = try c.take(payload_size);
    if (body.len < 20) return error.Size;
    const initial_salt = if (v2) salt("0dede3def700a6db819381be6e269dcbf9bd2ed9") else salt("38762cf7f55934b34d179ae6a4c80cadccbb7f0a");
    const client = expand(32, Kdf.extract(&initial_salt, dcid), "client in");
    const hp = if (v2) expand(16, client, "quicv2 hp") else expand(16, client, "quic hp");
    var mask: [16]u8 = undefined;
    Aes.initEnc(hp).encrypt(&mask, body[4..20]);
    const flags = first ^ (mask[0] & 15);
    if (flags & 12 != 0) return error.Flags;
    const pn_size: usize = @as(usize, flags & 3) + 1;
    var aad: [max_size]u8 = undefined;
    @memcpy(aad[0..offset], packet[0..offset]);
    aad[0] = flags;
    var iv = if (v2) expand(12, client, "quicv2 iv") else expand(12, client, "quic iv");
    for (0..pn_size) |i| {
        const b = body[i] ^ mask[i + 1];
        aad[offset + i] = b;
        iv[iv.len - pn_size + i] ^= b;
    }
    const key = if (v2) expand(16, client, "quicv2 key") else expand(16, client, "quic key");
    const ciphertext = body[pn_size .. body.len - 16];
    try Gcm.decrypt(plain[0..ciphertext.len], ciphertext, body[body.len - 16 ..][0..16].*, aad[0 .. offset + pn_size], iv, key);
    return plain[0..ciphertext.len];
}

const Val = ?*anyopaque;
const Handler = *const fn (Val, usize) callconv(.c) Val;
extern fn uc_vm_stack_peek(Val, usize) Val;
extern fn ucv_type(Val) c_int;
extern fn _ucv_string_get(*Val) ?[*]const u8;
extern fn ucv_string_length(Val) usize;
extern fn ucv_string_new_length([*]const u8, usize) Val;
extern fn ucv_cfunction_new([*:0]const u8, Handler) Val;
extern fn ucv_object_add(Val, [*:0]const u8, Val) bool;

fn decode(vm: Val, nargs: usize) callconv(.c) Val {
    if (nargs != 1) return null;
    var value = uc_vm_stack_peek(vm, 0);
    if (ucv_type(value) != 3) return null;
    const ptr = _ucv_string_get(&value) orelse return null;
    var out: [max_size]u8 = undefined;
    const bytes = initial(ptr[0..ucv_string_length(value)], &out) catch return null;
    return ucv_string_new_length(bytes.ptr, bytes.len);
}

export fn uc_module_entry(_: Val, scope: Val) void {
    _ = ucv_object_add(scope, "initial", ucv_cfunction_new("initial", decode));
}
