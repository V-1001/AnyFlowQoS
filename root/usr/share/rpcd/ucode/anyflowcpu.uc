// SPDX-License-Identifier: GPL-2.0-or-later
// Per-port RPS. Persist requested CPU IDs only, never boot-specific masks or paths.
'use strict';
import { readfile, writefile, stat, glob, basename, rename, unlink } from 'fs';

const NET = '/sys/class/net/', CPU = '/sys/devices/system/cpu/';
const STATE = '/var/run/anyflowqos-cpu-';
const SAVED = '/etc/anyflowqos/steering-';
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,14}$/;

function load(path) {
    let data = readfile(path);
    if (data) try { return json(data); } catch (e) {}
    return null;
}

function cpu_list(spec) {
    let ids = [];
    for (let part in split(trim(spec || ''), ',')) {
        if (!length(part)) continue;
        if (!match(part, /^[0-9]+(-[0-9]+)?$/)) die('Invalid CPU list');
        let ends = split(part, '-'), a = int(ends[0]), b = int(ends[1] ?? ends[0]);
        if (a > b || b >= 4096) die('Unsupported CPU range');
        for (let n = a; n <= b; n++) push(ids, n);
    }
    return ids;
}

function usable() {
    let online = cpu_list(readfile(CPU + 'online'));
    let isolated = cpu_list(readfile(CPU + 'isolated'));
    let m = match(readfile('/proc/self/status') || '', /Cpus_allowed_list:[ \t]*([0-9,-]+)/);
    let allowed = m ? cpu_list(m[1]) : online;
    return filter(online, id => !(id in isolated) && id in allowed);
}

// The kernel prints hex words in high-to-low order with varying leading zeroes.
function norm(s) {
    s = trim(s || '');
    if (!match(s, /^[0-9a-fA-F]{1,8}(,[0-9a-fA-F]{8})*$/)) die('Unreadable CPU mask');
    return replace(lc(join('', split(s, ','))), /^0+/, '') || '0';
}

function mask(ids) {
    let words = [];
    for (let id in ids) {
        let idx = id >> 5;
        while (length(words) <= idx) push(words, 0);
        words[idx] |= 1 << (id % 32);
    }
    let result = [];
    for (let i = length(words)-1; i >= 0; i--) push(result, sprintf('%08x', words[i]));
    return join(',', result);
}

function wired(name) {
    if (!match(name, NAME)) return false;
    let base = NET + name + '/';
    return !!(stat(base + 'device') && !stat(base + 'wireless') && !stat(base + 'phy80211')
        && trim(readfile(base + 'type') || '') == '1' && !length(glob(base + 'lower_*'))
        && length(glob(base + 'queues/rx-*/rps_cpus')));
}

function eligible_ports(wan) {
    let cfg = load('/tmp/anyflowqos-ifaces.json'), ports = [];
    if (!cfg?.wan || type(cfg.lans) != 'array') return ports;
    // Never guess the physical parent of a tunnel, bridge or VLAN.
    if (wan) {
        let w = cfg.wan;
        if (w in cfg.lans || !wired(w) || stat(NET+w+'/master') || length(glob(NET+w+'/upper_*'))) return [];
        return [w];
    }
    for (let lan in cfg.lans) {
        if (!match(lan, NAME) || lan == cfg.wan) continue;
        let names = map(glob(NET + lan + '/brif/*'), x => basename(x));
        if (!length(names)) names = [lan];
        for (let name in names) {
            if (!match(name, NAME) || name in ports || name == cfg.wan) continue;
            if (wired(name)) push(ports, name);
        }
    }
    return ports;
}

function read_masks(paths) {
    return map(paths, path => trim(readfile(path) || ''));
}

function same(a, b) {
    if (type(a) != 'array' || type(b) != 'array' || length(a) != length(b)) return false;
    for (let i = 0; i < length(a); i++)
        if (norm(a[i]) != norm(b[i])) return false;
    return true;
}

// Decode actual masks independently of which CPUs may be selected for a new override.
function port_default(values) {
    let unique = {}, used = [], mixed = false, first = norm(values[0]);
    for (let raw in values) {
        let v = norm(raw);
        if (v != first) mixed = true;
        if (unique[v]) continue;
        unique[v] = true;
        for (let i = 0; i < length(v); i++) {
            let bits = int('0x' + substr(v, length(v)-1-i, 1), 16);
            for (let b = 0; b < 4; b++)
                if ((bits & (1 << b)) && !(4*i+b in used)) push(used, 4*i+b);
        }
    }
    return {effective:mixed ? 'mixed' : first == '0' ? 'off' : 'custom', used:sort(used, (a,b) => a-b)};
}

// Read the policy once per snapshot. irqbalance controls IRQs, not RPS.
function steering_policy() {
    let configured = '0';
    try {
        let uci = require('uci').cursor();
        if (!uci.load('network')) return 'unknown';
        uci.foreach('network','globals',g => { configured = g.packet_steering ?? '0'; });
    } catch(e) { return 'unknown'; }
    if (configured != '0' && configured != '') return 'openwrt';
    if (stat('/usr/libexec/platform/packet-steering.sh')) return 'platform';
    return 'system';
}

function describe(name, ids, wan, policy) {
    if (policy == null) policy = steering_policy();
    let root = NET + name + '/', idx = int(readfile(root + 'ifindex'));
    let paths = sort(glob(root + 'queues/rx-*/rps_cpus'));
    if (!idx || !length(paths)) die('LAN port changed');
    let values = read_masks(paths), value = norm(values[0]);
    let receipt = load(STATE + name + '.json');
    let owned = !!(receipt && receipt.idx == idx && same(receipt.current, values)
        && length(receipt.before) == length(paths) && join(receipt.paths, ',') == join(paths, ','));
    let equal = same(values, map(values, () => values[0]));
    let used = equal ? filter(ids, id => {
        let pos = length(value)-1-(id >> 2);
        return pos >= 0 && (int('0x' + substr(value, pos, 1), 16) & (1 << (id % 4)));
    }) : [];
    let effective = !equal ? 'mixed' : value == '0' ? 'off'
        : length(used) == 1 && value == norm(mask(used)) ? 'single'
        : length(ids) > 1 && value == norm(mask(ids)) ? 'multi' : 'custom';
    let up = trim(readfile(root + 'operstate') || '') == 'up';
    let speed = up ? int(readfile(root + 'speed') || '0') : 0;
    let role = wan ? 'wan' : 'lan';
    let record = load(SAVED + name + '.json');
    let saved = record?.role == role && type(record.ids) == 'array' ? record.ids : [];
    let before = owned ? receipt.before : values;
    let changed = !!(receipt && !owned && receipt.idx == idx);
    let manager = owned ? (receipt.profile == 'smart' ? 'smart' : 'custom') : 'system';
    let trial = !!(owned && receipt.trial && length(receipt.previous)==length(paths));
    let token = sprintf('%J', [role,name,idx,ids,paths,map(values,norm),owned,saved,policy,changed,manager,trial,up]);
    // Include every queue's CPUs when port masks differ.
    if (!equal) used = port_default(values).used;
    return {info:{name, role, up, speed, count:length(paths), effective, used, owned, token, saved,
                  policy,changed,manager,trial,savedProfile:record?.profile=='smart'?'smart':'custom',
                  original:port_default(before)}, paths, values, idx, before, receipt};
}

// Interrupt counts describe the NIC's queue vectors, before software steering.
// Ignore ambiguous, shared and unlabelled lines rather than guessing a port.
function vectors(text, ports) {
    let lines = split(text || '', '\n'), ids = [], rows = [];
    for (let field in split(trim(lines[0] || ''), /\s+/)) {
        if (!match(field, /^CPU[0-9]+$/)) return null;
        push(ids, int(substr(field, 3)));
    }
    for (let line in lines) {
        let m = match(line, /\s([a-zA-Z0-9_.-]+)-(TxRx|rx|tx|Rx|Tx)-([0-9]+)\s*$/);
        if (!m || !(m[1] in ports) || index(line, ',') >= 0) continue;
        let fields = split(trim(line), /\s+/);
        if (!match(fields[0], /^[0-9]+:$/) || length(fields) < length(ids)+2) continue;
        let counts = [];
        for (let i = 1; i <= length(ids); i++) {
            if (!match(fields[i], /^[0-9]+$/)) break;
            push(counts, int(fields[i]));
        }
        if (length(counts) == length(ids))
            push(rows, {port:m[1], queue:m[2]+'-'+m[3], irq:fields[0], counts});
    }
    return {ids,rows};
}

// Optional Linux hints. Never infer CPU type from clock speed or numbering.
function optional_list(path) {
    try { return cpu_list(readfile(path)); } catch (e) { return []; }
}

function l2_peers(id) {
    for (let dir in glob(CPU + 'cpu' + id + '/cache/index*') || []) {
        if (trim(readfile(dir + '/level') || '') != '2') continue;
        let kind = trim(readfile(dir + '/type') || '');
        if (kind != 'Unified' && kind != 'Data') continue;
        let peers = optional_list(dir + '/shared_cpu_list');
        if (id in peers) return peers;
    }
    return [];
}

function topology(ids) {
    let perf = optional_list('/sys/devices/cpu_core/cpus');
    let eff = optional_list('/sys/devices/cpu_atom/cpus');
    let hybrid = length(perf) && length(eff);
    return map(ids, id => {
        let threads = optional_list(CPU + 'cpu' + id + '/topology/thread_siblings_list');
        if (!(id in threads)) threads = [id];
        let kind = '';
        if (hybrid && ((id in perf) != (id in eff))) kind = (id in eff) ? 'E' : 'P';
        return {id, core:threads[0], smt:length(threads)>1, kind, l2:l2_peers(id)};
    });
}

function status(sample) {
    let ids = usable();
    let policy = steering_policy();
    let ports = map(eligible_ports(), name => describe(name, ids, false, policy).info);
    for (let name in eligible_ports(true)) push(ports, describe(name, ids, true, policy).info);
    let result = {ok:true, cpus:ids, ports, canSample:true, canSave:!!stat('/etc/rc.d/S99anyflowqos-steering')};
    if (!sample) {
        result.topology = topology(ids);
        result.irqbalance = !!length(filter(glob('/proc/[0-9]*/comm') || [],
            path => trim(readfile(path) || '') == 'irqbalance'));
        result.policy = policy;
        // Interface counters only. Traffic-control queue drops are separate.
        for (let p in ports) {
            if (!p.up || !match(p.name, NAME)) continue;
            let tx=glob(NET+p.name+'/queues/tx-*') || [];
            p.txCount=length(tx);
            let masks=map(tx, path => trim(readfile(path+'/xps_cpus') || ''));
            if (length(tx) && !length(filter(masks, v => !length(v))))
                try { p.xps=port_default(masks); } catch(e) {}
            for (let field in ['rx_dropped','tx_dropped','rx_errors','tx_errors']) {
                let value = readfile(NET+p.name+'/statistics/'+field);
                if (value && match(trim(value),/^[0-9]+$/)) p[field]=int(trim(value));
            }
        }
    }
    if (sample === true)
        result.interrupts = vectors(readfile('/proc/interrupts'), map(ports, p => p.name));
    return result;
}

function apply(req, resuming) {
    let name = req.port, ids = usable();
    let wan = req.role == 'wan';
    if (!(name in eligible_ports(wan))) die('Choose an available wired port');
    let p = describe(name, ids, wan);
    if (req.token !== p.info.token) die('Port or CPU settings changed. Refresh first.');
    let target, selected, persist = req.persist === true;
    if (persist && !stat('/etc/rc.d/S99anyflowqos-steering')) die('Enable the steering service before saving.');
    let undo = req.mode == 'undo', trial = !persist && !resuming && req.mode!='restore' && !undo;
    let profile = req.profile=='smart' ? 'smart' : 'custom';
    if (undo) {
        if (p.info.policy != 'system') die('Review OpenWrt packet steering first');
        if (!p.info.trial || persist) die('No active test to undo');
        target = p.receipt.previous;
    } else if (req.mode == 'restore') {
        if (!p.info.owned && !length(p.info.saved)) die('No current override to restore');
        target = p.info.policy == 'system' ? p.before : p.values;
    } else {
        if (p.info.policy != 'system') die('Another steering policy may control this port. Review OpenWrt packet steering first.');
        if (resuming && p.info.changed) die('Receive CPUs changed outside AnyFlowQoS');
        if (length(ids) < 2 || !p.info.up) die('Choose an active port on a multi-core router');
        selected = ids;
        if (req.mode == 'custom') {
            if (type(req.selection) != 'string' || length(req.selection) > 20480 ||
                !match(req.selection, /^[0-9]+(,[0-9]+)*$/)) die('Choose available CPUs');
            selected = [];
            for (let part in split(req.selection, ',')) {
                let id = int(part);
                if (!(id in ids) || id in selected) die('Choose distinct available CPUs');
                push(selected, id);
            }
        } else if (req.mode == 'single') {
            if (!(req.cpu in ids)) die('Choose an available CPU');
            selected = [req.cpu];
        } else if (req.mode != 'multi') die('Unknown CPU mode');
        let value = mask(selected);
        target = map(p.paths, () => value);
    }
    let state = STATE + name + '.json', written = 0;
    // A trial can deliberately match OpenWrt's baseline while a different choice is saved.
    let reset = req.mode == 'restore' || (undo && !p.receipt.previousOwned) ||
        (same(p.before, target) && !length(p.info.saved) && !persist && !undo && !p.info.owned);
    let fileSaved = SAVED + name + '.json', oldReceipt = readfile(state);
    let clear = req.mode == 'restore' && length(p.info.saved);
    if (same(p.values, target) && !reset && trial) return status();
    try {
        for (let i = 0; i < length(p.paths); i++) {
            let file = p.paths[i];
            if (norm(readfile(file)) != norm(p.values[i])) die('CPU settings changed during apply');
            if (norm(p.values[i]) == norm(target[i])) { written++; continue; }
            let text = target[i] + '\n';
            if (writefile(file, text) != length(text)) die('Port refused CPU assignment');
            written++;
            if (norm(readfile(file)) != norm(target[i])) die('CPU assignment did not match');
        }
        if (!same(read_masks(p.paths), target)) die('CPU settings changed during verification');
        if (reset) {
            if (stat(state) && !unlink(state)) die('Could not remove CPU override');
        } else {
            let next = {idx:p.idx, paths:p.paths, before:p.before, current:target, profile};
            if (trial) {
                next.trial = true;
                next.previous = p.info.trial ? p.receipt.previous : p.values;
                next.previousOwned = p.info.trial ? p.receipt.previousOwned : p.info.owned;
                next.previousProfile = p.info.trial ? p.receipt.previousProfile : p.info.manager;
            }
            if (undo) next.profile = p.receipt.previousProfile;
            let receipt = sprintf('%J',next);
            if (writefile(state + '.new', receipt) != length(receipt)
                || readfile(state + '.new') != receipt || !rename(state + '.new', state))
                die('Could not save restore information');
        }
        // Commit flash last. A temporary test leaves any saved selection intact.
        if (clear) {
            if (!unlink(fileSaved)) die('Could not remove saved steering');
        } else if (persist && req.mode != 'restore') {
            let data = sprintf('%J', {role:p.info.role, profile, ids:sort(selected, (a,b) => a-b)});
            if (writefile(fileSaved + '.new', data) != length(data)
                || readfile(fileSaved + '.new') != data || !rename(fileSaved + '.new', fileSaved))
                die('Could not save steering');
        }
    } catch (e) {
        for (let j = 0; j < written; j++)
            if (norm(p.values[j]) != norm(target[j]) && norm(readfile(p.paths[j])) == norm(target[j])) writefile(p.paths[j], p.values[j] + '\n');
        unlink(state + '.new');
        if (persist) unlink(fileSaved + '.new');
        if (oldReceipt != null) writefile(state, oldReceipt);
        else if (stat(state)) unlink(state);
        if (!same(read_masks(p.paths), p.values)) die('Check the port. Previous masks could not be verified.');
        die(e.message || 'Could not apply the CPU setting');
    }
    return status();
}

// Called by procd after OpenWrt's own steering pass. Revalidate role, masks and
// online CPUs at every boot. Do not replace a temporary test that is still active.
function resume() {
    let errors = [];
    for (let p in status().ports) {
        if (!length(p.saved) || !p.up || p.owned || p.changed || p.policy!='system') continue;
        try {
            apply({port:p.name, role:p.role, mode:'custom', selection:join(',', p.saved), profile:p.savedProfile, token:p.token}, true);
        } catch (e) { push(errors, p.name + ': ' + e.message); }
    }
    return {ok:!length(errors), errors};
}

function safe(fn) {
    try { return fn(); } catch(e) { return {ok:false,error:e.message || 'CPU settings unavailable'}; }
}
return {'anyflowqos.cpu':{
    status:{args:{sample:false},call:function(req){ return safe(()=>status(req.args.sample)); }},
    resume:{args:{},call:function(req){ return safe(resume); }},
    apply:{args:{port:'',role:'',mode:'',cpu:0,selection:'',token:'',persist:false,profile:''},call:function(req){ return safe(()=>apply(req.args)); }}
}};

