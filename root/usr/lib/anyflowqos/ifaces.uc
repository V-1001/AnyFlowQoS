#!/usr/bin/ucode
// Resolves the WAN and LAN devices (anyflowqos.lib resolve_ifaces), keeps them in /tmp/anyflowqos-ifaces.json and
// prints "wan lan1,lan2". Called by the service at each apply.
'use strict';
import { cursor } from 'uci';
import { writefile, rename } from 'fs';
import { resolve_ifaces } from 'anyflowqos.lib';
let r = resolve_ifaces(cursor());
r.time = time();
writefile('/tmp/anyflowqos-ifaces.json.tmp', sprintf('%J\n', r));
rename('/tmp/anyflowqos-ifaces.json.tmp', '/tmp/anyflowqos-ifaces.json');
print(r.wan, ' ', join(',', r.lans), '\n');
