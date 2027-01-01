// Display-only observations. The watcher is the sole writer. rpcd reads an atomic snapshot.
import { lstat, mkdir, readfile, rename, unlink, writefile } from 'fs';
import { hostname_pattern, valid_mac } from 'anyflowqos.lib';

const DIR='/tmp/anyflowqos-hostname-history', FILE=DIR+'/recent.json';
const SECONDS=3600, PER_DEVICE=100, TOTAL=512;
let stored=null, dirty=false;

function private_dir() {
	let dir=lstat(DIR);
	return dir && dir.type=='directory' && dir.uid==0 && (dir.mode & 0777)==0700;
}
function load_rows() {
	if (!private_dir()) return [];
	let rows=null;
	try { rows=json(readfile(FILE,262144) || '[]'); } catch (e) {}
	return type(rows)=='array' ? rows : [];
}

function identity(r) { return r.mac || r.device; }
function key(r) { return identity(r)+'|'+r.hostname; }
function fresh(r,t) { return r.last_seen<=t && t-r.last_seen<SECONDS; }

export function collect(events,t) {
	if (stored==null || (!dirty && length(stored) && !lstat(FILE))) {
		stored={};
		for (let r in load_rows()) stored[key(r)]=r;
	}
	for (let row in events) {
		if (type(row)!='object' || type(row.last_seen)!='int' || !fresh(row,t) ||
		    !(row.source in ['dns','sni']) || type(row.device)!='string') continue;
		let bytes=iptoarr(row.device), hostname=hostname_pattern(row.hostname);
		if (!bytes || !hostname || substr(hostname,0,2)=='*.') continue;
		let r={device:arrtoip(bytes),mac:valid_mac(row.mac) ? row.mac : null,
		       hostname,source:row.source,last_seen:row.last_seen};
		let k=key(r), old=stored[k];
		if (!old || r.last_seen>old.last_seen ||
		    (r.last_seen==old.last_seen && r.source=='sni' && old.source=='dns')) {
			stored[k]=r; dirty=true;
		}
	}
};

export function publish(t) {
	if (stored==null) collect([],t);
	for (let k in keys(stored)) if (!fresh(stored[k],t)) { delete stored[k]; dirty=true; }
	if (!dirty) return;
	let rows=[], counts={};
	for (let r in sort(values(stored),(a,b)=>b.last_seen-a.last_seen)) {
		let id=identity(r);
		if (length(rows)>=TOTAL || counts[id]>=PER_DEVICE) { delete stored[key(r)]; continue; }
		counts[id]=(counts[id] || 0)+1;
		push(rows,r);
	}
	mkdir(DIR,448);
	if (!private_dir()) return;
	let content=sprintf('%J',rows);
	if (writefile(FILE+'.new',content)==length(content) && rename(FILE+'.new',FILE)) dirty=false;
};

export function clear() {
	stored=null; dirty=false;
	if (private_dir()) { unlink(FILE); unlink(FILE+'.new'); }
};

export function query(enabled,device,t) {
	let reply={enabled,as_of:t,devices:[],rows:[]}, seen={};
	if (!enabled) return reply;
	let selector=device ? lc(device) : '';
	if (selector && !valid_mac(selector)) {
		let ip=iptoarr(selector);
		if (!ip) return reply;
		selector=arrtoip(ip);
	}
	let selected=null, rows=load_rows();
	for (let r in rows) {
		if (!fresh(r,t)) continue;
		let id=identity(r);
		if (!selector) {
			if (!seen[id]) { seen[id]=true; push(reply.devices,{device:r.device,mac:r.mac}); }
		} else {
			// If an address was reassigned, select only its most recent identity.
			if (!selected && (id==selector || r.device==selector)) selected=id;
		}
	}
	if (selected) for (let r in rows) if (fresh(r,t) && identity(r)==selected) push(reply.rows,r);
	return reply;
};
