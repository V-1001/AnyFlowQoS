'use strict';
import { open, stat } from 'fs';

const seed = '/usr/share/anyflowqos/worldwide/world.db';
const installed = '/etc/anyflowqos/world.db';
let file, identity, header, cache = {}, cached = 0;

export function world_header(path) {
    let fd = open(path);
    if (!fd) return null;
    let h;
    try { h = json(fd.read(256)); } catch(e) {}
    fd.close();
    return h && h.format == 'AFQ4-1' && h.ranges > 0 ? h : null;
};

export function reload_world(path) {
    path = path || (stat(installed) ? installed : seed);
    let st = stat(path);
    if (!st) return;
    let key = path + ':' + st.inode + ':' + st.mtime + ':' + st.size;
    if (key == identity) return;
    let fd = open(path);
    if (!fd) return;
    let h;
    try { h = json(fd.read(256)); } catch(e) {}
    if (!h || h.format != 'AFQ4-1' || h.ranges < 1 || 256 + 12*h.ranges >= st.size) {
        fd.close();
        return;
    }
    if (file) file.close();
    file = fd; header = h; identity = key; cache = {}; cached = 0;
};

function uint32(s, i) {
    return ((ord(s,i)*256 + ord(s,i+1))*256 + ord(s,i+2))*256 + ord(s,i+3);
};

export function world_owner(ip) {
    if (!file || ip == null) return null;
    let key = '' + ip;
    if (exists(cache,key)) return cache[key];
    let lo = 0, hi = header.ranges-1, owner = null;
    while (lo <= hi) {
        let mid = int((lo+hi)/2);
        file.seek(256 + 12*mid);
        let r = file.read(12);
        if (!r || length(r) != 12) break;
        if (ip < uint32(r,0)) hi = mid-1;
        else if (ip > uint32(r,4)) lo = mid+1;
        else {
            file.seek(256 + 12*header.ranges + uint32(r,8));
            let line = split(trim(file.read('line') || ''),'\t');
            if (length(line)==2) owner = { asn:int(line[0]), org:line[1], shared:true };
            break;
        }
    }
    if (cached >= 1024) { cache = {}; cached = 0; }
    cache[key] = owner; cached++;
    return owner;
};
