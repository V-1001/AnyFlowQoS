// SPDX-License-Identifier: GPL-3.0-or-later
import { resolve_scope, eligible, dotted } from 'anyflowqos.lan';
let net=resolve_scope();
if (!net) exit(2);
let info=join(' ',[net.lan,net.wan,dotted(net.router),net.bits]);
let ips=[], seen={};
if (ARGV[1]=='lan') {
    for (let pair in [[net.start+1,net.router-1],[net.router+1,net.end-1]]) {
        if (pair[0]>pair[1]) continue;
        push(ips,dotted(pair[0])+(pair[0]==pair[1]?'':'-'+dotted(pair[1])));
    }
} else {
    for (let ip in split(ARGV[1]||'',',')) {
        if (!eligible(net,ip) || seen[ip] || length(ips)>=64) exit(2);
        seen[ip]=true;
        push(ips,ip);
    }
}
if (!length(ips)) exit(2);
if (ARGV[0]=='check') print(info,'\n');
else if (ARGV[0]=='ranges' && ARGV[3]==info && match(ARGV[2],/^[1-9][0-9]{0,2}$/) && int(ARGV[2])<=482)
    print(join(', ',map(ips,ip=>ip+' timeout '+ARGV[2]+'s')),'\n');
else exit(2);
