import { resolve_scope } from 'anyflowqos.lan';
// SPDX-License-Identifier: GPL-3.0-or-later
// One procd task on service startup. No daemon or polling after launch.
import { readfile, stat } from 'fs';
import { connect } from 'ubus';

function saved() {
    let raw = readfile('/etc/anyflowqos/dpi.json');
    if (raw) try { return json(raw); } catch(e) {}
    return null;
}
function start() {
    let wanted = saved();
    if (wanted?.resume !== true) return;
    let rev = wanted.revision;
    for (let i = 0; i < 60; i++) {
        let cfg = saved();
        if (cfg?.resume !== true || cfg.revision !== rev) return;
        let bus = connect();
        if (bus && resolve_scope()) {
            let s = bus.call('anyflowqos.dpi', 'status', {probe:true});
            if (s?.ok && s.running) return;
            if (s?.ok && s.everyday?.fresh) {
                let r = bus.call('anyflowqos.dpi', 'control', {action:'resume',revision:rev});
                if (r?.ok && r.running) return;
            }
        }
        sleep(3000);
    }
    warn('AnyFlowQoS Everyday Eye could not resume. Check the DPI page for device and dependency status.\n');
}
start();
