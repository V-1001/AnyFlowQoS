'use strict';

function raw_scope(g) {
	let mode = g.auto_scope ?? (g.auto_limit == '1' ? 'include' : 'all');
	// bulk_scope is written even for "all". Once present, an absent UCI list means empty.
	let inherit = g.bulk_scope == null;
	function as_list(v) { return type(v) == 'array' ? v : (v ? [v] : []); }
	return {
		auto_never_device: as_list(g.auto_never_device), bulk_never_device: as_list(g.bulk_never_device),
		auto_scope: mode, auto_device: as_list(g.auto_device), auto_exclude: as_list(g.auto_exclude),
		auto_skip_vpn: g.auto_skip_vpn != '0', bulk_scope: g.bulk_scope ?? mode,
		bulk_device: as_list(g.bulk_device ?? (inherit ? g.auto_device : null)),
		bulk_exclude: as_list(g.bulk_exclude ?? (inherit ? g.auto_exclude : null)),
		bulk_skip_vpn: (g.bulk_skip_vpn ?? (inherit ? g.auto_skip_vpn : null)) != '0'
	};
}

// Old Exclude selections and explicit Never lists represented two independent vetoes.
export function merged_never(devices, never) {
	let seen = {}, result = [];
	for (let list in [never, devices]) for (let mac in list) {
		let key = lc(mac);
		if (!seen[key]) { seen[key] = true; push(result, key); }
	}
	return result;
};

export function detection_scope(g) {
	let scope = raw_scope(g);
	for (let prefix in ['auto','bulk']) {
		let mode = prefix + '_scope', devices = prefix + '_device', never = prefix + '_never_device';
		if (scope[mode] != 'exclude') continue;
		scope[never] = merged_never(scope[devices], scope[never]);
		scope[mode] = 'all';
		scope[devices] = [];
	}
	return scope;
};

// Stage changes on the caller's cursor. A single commit also covers inherited Bulk filters.
export function migrate_scope(cur) {
	let g = cur.get_all('anyflowqos','global') || {};
	if (g.auto_scope != 'exclude' && g.bulk_scope != 'exclude') return false;
	let scope = detection_scope(g);
	function store(k, v) {
		if (type(v) == 'array' && !length(v)) {
			if (g[k] != null && !cur.delete('anyflowqos','global',k)) die('Could not clear ' + k);
		} else if (!cur.set('anyflowqos','global',k,v)) die('Could not set ' + k);
	}
	for (let prefix in ['bulk','auto']) {
		let mode = prefix + '_scope', devices = prefix + '_device', never = prefix + '_never_device';
		if ((g[mode] ?? (prefix == 'bulk' ? g.auto_scope : null)) != 'exclude') continue;
		store(mode, scope[mode]);
		store(devices, scope[devices]);
		store(never, scope[never]);
		if (prefix == 'auto') store('auto_limit','0');
		else if (g.bulk_scope == null) {
			store('bulk_exclude',scope.bulk_exclude);
			store('bulk_skip_vpn',scope.bulk_skip_vpn ? '1' : '0');
		}
	}
	return true;
};
