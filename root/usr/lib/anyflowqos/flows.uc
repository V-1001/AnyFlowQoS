#!/usr/bin/ucode
// Prints the nft marking script built from /etc/config/anyflowqos (validated by anyflowqos.lib). Exits 1 on bad config.
'use strict';
import { cursor } from 'uci';
import { nft_script, migrate_queues } from 'anyflowqos.lib';
import { writefile } from 'fs';
let cur = getenv('AFQ_CONFDIR') ? cursor(getenv('AFQ_CONFDIR')) : cursor();
try {
	// One-time move of old 'Low latency' groups to Gaming or Voice (see lib.uc). The page shows the note once.
	let moved = migrate_queues(cur);
	if (length(moved) && cur.commit('anyflowqos') && !getenv('AFQ_CONFDIR'))
		writefile('/etc/anyflowqos/queue-migration.json', sprintf('%J' + chr(10), { time: time(), groups: moved }));
	print(nft_script(cur));
} catch (e) {
	warn(`anyflowqos: invalid flow config: ${e}\n`);
	exit(1);
}
