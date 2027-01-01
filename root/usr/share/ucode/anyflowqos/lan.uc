// SPDX-License-Identifier: GPL-3.0-or-later
// A single primary LAN per recognition session. Reject ambiguous topologies.
'use strict';
import { connect } from 'ubus';
import { cursor } from 'uci';
import { stat } from 'fs';

export function ip_number(s) {
    if (type(s) != 'string' || length(s)>15 || match(s,/[^0-9.]/)) return null;
    let parts=split(s,'.'), v=0;
    if (length(parts)!=4) return null;
    for (let x in parts) {
        if (!match(x,/^(0|[1-9][0-9]{0,2})$/) || int(x)>255) return null;
        v=256*v+int(x);
    }
    return v;
};
export function dotted(n) {
    return sprintf('%d.%d.%d.%d',(n>>24)&255,(n>>16)&255,(n>>8)&255,n&255);
};
function valid_device(d) {
    return type(d)=='string' && !!match(d,/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,14}$/) &&
        !match(d,/[^a-zA-Z0-9_.-]/) && d!='lo' && !!stat('/sys/class/net/'+d);
}
export function resolve_scope() {
    let bus=connect();
    if (!bus) return null;
    let lan=bus.call('network.interface.lan','status'), wan=bus.call('network.interface.wan','status');
    bus.disconnect();
    let g=cursor().get_all('anyflowqos','global')||{};
    let input=lan?.l3_device, output=g.follow_wan=='0'?g.wan_if:wan?.l3_device;
    if (!lan?.up || !valid_device(input) || !valid_device(output) || input==output ||
        length(lan['ipv4-address']||[])!=1) return null;
    if (g.follow_lan=='0' && g.lan_if!=input) return null;
    let a=lan['ipv4-address'][0], bits=a.mask, router=ip_number(a.address);
    if (router===null || type(bits)!='int' || bits<8 || bits>30) return null;
    let width=1<<(32-bits), start=router-router%width, end=start+width-1;
    if (router<=start || router>=end) return null;
    return {lan:input,wan:output,router,bits,start,end};
};
export function eligible(net,ip) {
    let n=ip_number(ip);
    return !!net && n!==null && n>net.start && n<net.end && n!=net.router;
};
