'use strict';
import { open, readfile, writefile, unlink, stat, rename } from 'fs';

const NAMES = ['game_up','voice_up','game_down','voice_down'];
const WEEK = 604800, WINDOW = 30, SLOTS = 169, WIDTH = 64;
const PREFIX = '/tmp/anyflowqos-hfsc-advisor';

export function settings(g, wan, ifb) {
	if (g.lane_advisor != '1' || g.mode != 'active' || g.enabled != '1' || g.when == 'mark' ||
	    !(g.engine == 'hybrid' || (g.engine == 'custom' && g.custom_sched != 'htb'))) return null;
	let c = {engine:g.engine, custom_sched:g.custom_sched || 'hfsc', wan_if:wan, ifb,
		rate_up:int(g.rate_up || 900000), rate_down:int(g.rate_down || 900000),
		shape_up:g.shape_up != '0', shape_down:g.shape_down != '0',
		custom_on_game:g.custom_on_game != '0', custom_on_voice:g.custom_on_voice != '0',
		lane_padding:int(g.lane_padding ?? 25),lane_hold:int(g.lane_hold || 60)};
	for (let d in ['up','down']) {
		let rate=c['rate_'+d], ar=d=='up'?'ar_ul':'ar_dl';
		let floor=int(g[ar+'_min'] || 0) || int(rate/2);
		c['budget_'+d]=int((g.rate_mode=='adaptive' && g[ar]=='1' ? min(rate,floor) : rate)/2);
	}
	for (let k in NAMES) {
		c[k] = int(g[k] || (index(k,'game') == 0 ? 10000 : 3000));
		c['lane_max_'+k] = int(g['lane_max_'+k] ?? min(10000000,2*c[k]));
	}
	return c;
};

// Check the shaper's ownership records against the current kernel interface.
export function owned(c,dev,direction,root_prefix,sys_prefix) {
	if (!match(dev || '', /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,14}$/)) return false;
	root_prefix ??= '/tmp/anyflowqos-'; sys_prefix ??= '/sys/class/net/';
	let idx=trim(readfile(sys_prefix+dev+'/ifindex') || '');
	if (!match(idx,/^[0-9]+$/)) return false;
	let tree=split(trim(readfile(root_prefix+'tree-'+dev) || ''),' ');
	if (tree[0]!=idx || (c.engine=='hybrid' ? tree[1]!='hybrid' : index(tree[1] || '','custom-hfsc-')!=0)) return false;
	let up=direction=='up';
	return trim(readfile(root_prefix+(up?'root-':'ifb-')+dev) || '') == (up ? idx+' hfsc 1:' : idx);
};

function enabled(c,i) {
	return c[i < 2 ? 'shape_up' : 'shape_down'] && (c.engine == 'hybrid' || c[i%2 ? 'custom_on_voice' : 'custom_on_game']);
}

export function start(c, prefix) {
	if (!c) return null;
	prefix ??= PREFIX;
	let identity = sprintf('%J',[1,c.wan_if,c.ifb]);
	if (readfile(prefix+'.meta') != identity) {
		for (let i=0;i<SLOTS;i++) unlink(prefix+'.'+i);
		writefile(prefix+'.meta',identity);
	}
	return {cfg:c,prefix,prev:null,acc:null,last_report:0};
};

function counters(q) {
	let pair=[null,null];
	if (!q || q.kind != 'hfsc' || q.handle != '1:') return pair;
	for (let tin in q.tins) {
		let i = index(['1:11','1:12'],tin.lane);
		if (i >= 0 && tin.threshold_kbit > 0 && tin.sent_bytes != null && tin.drops != null && tin.backlog_bytes != null) pair[i]=tin;
	}
	return pair;
}

function finish(s) {
	let a=s.acc, values=[];
	for (let i=0;i<4;i++) push(values,a.secs[i] == WINDOW ? 1+a.peak[i]*4+a.flags[i] : 0);
	// One fixed 64-byte record: Unix seconds, four demand/flag words and four
	// observed HFSC m2 guarantees. Zero demand words indicate missing coverage.
	let record=sprintf('A%010d%07x%07x%07x%07x%06x%06x%06x%06x\n',
		a.at,values[0],values[1],values[2],values[3],a.rt[0],a.rt[1],a.rt[2],a.rt[3]);
	let name=s.prefix+'.'+(int(a.at/3600)%SLOTS);
	let f=open(name,'r+') || open(name,'w+');
	if (f) {
		if (f.seek(int((a.at%3600)/WINDOW)*WIDTH)) f.write(record);
		f.close();
	}
}

export function sample(s,t,up,down) {
	let u=counters(up), d=counters(down), cur=[u[0],u[1],d[0],d[1]], p=s.prev;
	s.prev={t,cur,rates:[null,null,null,null]};
	if (!p || t <= p.t || t-p.t > 4) { s.acc=null; return; }
	let dt=t-p.t, sustained=[0,0,0,0], flags=[0,0,0,0];
	for (let i=0;i<4;i++) {
		let a=cur[i], b=p.cur[i];
		if (!enabled(s.cfg,i) || !a || !b || a.sent_bytes<b.sent_bytes || a.drops<b.drops) continue;
		let rate=min(10000000,int(((a.sent_bytes-b.sent_bytes)*8+dt*1000-1)/(dt*1000)));
		s.prev.rates[i]=rate;
		if (p.rates[i]!=null) sustained[i]=min(rate,p.rates[i]);
		flags[i]=(a.drops>b.drops?1:0) | (a.backlog_bytes>0?2:0);
	}
	// Split the measured interval at wall-clock boundaries. Attribute the sustained
	// peak and pressure to its ending interval, never fabricate coverage in a gap.
	for (let from=p.t;from<t;) {
		let at=from-from%WINDOW, end=min(t,at+WINDOW);
		if (!s.acc || s.acc.at != at) s.acc={at,secs:[0,0,0,0],peak:[0,0,0,0],rt:[0,0,0,0],flags:[0,0,0,0]};
		for (let i=0;i<4;i++) if (s.prev.rates[i]!=null) {
			s.acc.secs[i]+=end-from;
			if (end==t) {
				s.acc.peak[i]=max(s.acc.peak[i],sustained[i]);
				s.acc.flags[i]|=flags[i];
				s.acc.rt[i]=max(s.acc.rt[i],min(10000000,int(cur[i].threshold_kbit+0.5)));
			}
		}
		if (end==at+WINDOW) { finish(s); s.acc=null; }
		from=end;
	}
};

// The collector rounds into decimal bins. Walk these bins in rate order so
// both quantiles need one pass and no comparator callbacks or sorted arrays.
function quantiles(hist,n) {
	let rank95=int((n*95+99)/100), rank99=int((n*99+99)/100), count=0, p95=null;
	for (let bin=1, step=1;bin<=10000000;bin+=step) {
		if (bin==step*1000) step*=10;
		count+=hist[bin] || 0;
		if (count>=rank95 && p95==null) p95=max(100,bin);
		if (count>=rank99) return [p95,max(100,bin)];
	}
	return [null,null];
}

function split_budget(target,bases,budget) {
	let a=max(0,target[0]-bases[0]), b=max(0,target[1]-bases[1]), free=max(0,budget-bases[0]-bases[1]);
	if (a+b<=free) return target;
	let g=int(free*a/(a+b));
	return [min(target[0],bases[0]+g),min(target[1],bases[1]+free-g)];
}

function prepare(s) {
	let streams={}, hist=[{},{},{},{}];
	for(let i=0;i<4;i++) streams[NAMES[i]]={enabled:enabled(s.cfg,i),observed_seconds:0,active_seconds:0,peak_sustained_kbps:null,peak_rt_kbps:null,rt_observed_seconds:0,
		pressure_windows:0,drop_windows:0,backlog_windows:0,static_kbps:null,adaptive_kbps:null,
		cap_kbps:s.cfg['lane_max_'+NAMES[i]],limited:false,activations:null,covered_pct:null};
	return {streams,hist,sim:[]};
}

function count_row(j,row) {
	for(let i=0;i<4;i++) {
		let val=row[i+1], st=j.streams[NAMES[i]];
		if (!st.enabled || val<0) continue;
		st.observed_seconds+=WINDOW;
		if (val%4) st.pressure_windows++;
		if (val&1) st.drop_windows++;
		if (val&2) st.backlog_windows++;
		let r=int(val/4);
		st.peak_sustained_kbps=max(st.peak_sustained_kbps || 0,r);
		if(row[5+i]>0) {
			st.peak_rt_kbps=max(st.peak_rt_kbps || 0,row[5+i]);
			st.rt_observed_seconds+=WINDOW;
		}
		if (r==0) continue;
		st.active_seconds+=WINDOW;
		// Round up by less than 1% above 100 kbit/s; bounded marginal histogram.
		let step=1;
		while(r>=step*1000) step*=10;
		let bin=int((r+step-1)/step)*step;
		j.hist[i][bin]=(j.hist[i][bin] || 0)+1;
	}
}

function fit(s,j) {
	for(let d=0;d<2;d++) {
		let budget=s.cfg[d?'budget_down':'budget_up'], bases=[], sts=[];
		for(let k=0;k<2;k++) {
			let i=2*d+k, st=j.streams[NAMES[i]];
			push(sts,st); push(bases,st.enabled?s.cfg[NAMES[i]]:0);
		}
		for(let key in ['static_kbps','adaptive_kbps']) {
			let req=[];
			for(let k=0;k<2;k++) {
				let candidate=sts[k][key];
				if(candidate==null) push(req,bases[k]);
				else push(req,min(candidate,key=='adaptive_kbps'?sts[k].cap_kbps:10000000));
			}
			let pair=split_budget(req,bases,budget);
			for(let k=0;k<2;k++) if(sts[k][key]!=null) {
				sts[k].limited ||= pair[k]<sts[k][key];
				sts[k][key]=pair[k]>=100 && bases[0]+bases[1]<=budget ? pair[k] : null;
			}
		}
		for(let k=0;k<2;k++) {
			let base=sts[k].adaptive_kbps ?? bases[k];
			push(j.sim,{base,target:base,until:0,last:null,covered:0,raised:false});
			if(sts[k].adaptive_kbps!=null) sts[k].activations=0;
		}
	}
}

function replay(s,j,row) {
	for(let d=0;d<2;d++) {
		let wanted=[], bases=[];
		for(let k=0;k<2;k++) {
			let i=d*2+k, val=row[i+1], sim=j.sim[i], st=j.streams[NAMES[i]];
			if(val<0 || sim.last!=row[0]-WINDOW) {sim.target=sim.base;sim.until=0;sim.raised=false;}
			sim.last=row[0];
			let rate=int(val/4);
			if(val>=0 && st.adaptive_kbps!=null && (rate>sim.base || val%4)) {
				let need=val%4 ? max(rate,sim.target) : rate;
				let pad=val%4 ? max(5,s.cfg.lane_padding) : s.cfg.lane_padding;
				sim.target=min(st.cap_kbps,max(sim.base,int((need*(100+pad)+99)/100)));
				sim.until=row[0]+s.cfg.lane_hold;
			} else if(row[0]>=sim.until) sim.target=sim.base;
			push(wanted,sim.target); push(bases,sim.base);
		}
		let pair=split_budget(wanted,bases,s.cfg[d?'budget_down':'budget_up']);
		for(let k=0;k<2;k++) {
			let i=d*2+k, sim=j.sim[i], st=j.streams[NAMES[i]], val=row[i+1];
			if(st.adaptive_kbps==null || val<0) continue;
			let raised=pair[k]>sim.base;
			if(raised && !sim.raised) st.activations++;
			sim.raised=raised;
			if(val>=4 && int(val/4)<=pair[k]) sim.covered++;
		}
	}
}

function scan_block(j,s) {
	let stop=min(j.offset+30*WIDTH,length(j.data));
	for (;j.offset+WIDTH<=stop;j.offset+=WIDTH) {
		let t=j.hour*3600+j.offset/WIDTH*WINDOW, tag=substr(j.data,j.offset,1);
		if(t<j.time-WEEK || t+WINDOW>j.time) continue;
		let row;
		if(tag=='A') {
			if(int(substr(j.data,j.offset+1,10),10)!=t) continue;
			row=[t];
			for(let i=0;i<4;i++) push(row,int(substr(j.data,j.offset+11+i*7,7),16)-1);
			if(j.phase==1) for(let i=0;i<4;i++) push(row,int(substr(j.data,j.offset+39+i*6,6),16));
		} else if(tag=='[') {
			// Earlier records contain demand and pressure only.
			try { row=json(substr(j.data,j.offset,WIDTH)); } catch(e) { continue; }
			if(type(row)!='array' || length(row)!=5 || row[0]!=t) continue;
		} else continue;
		if(j.phase==1) count_row(j,row); else replay(s,j,row);
	}
}

function job(s,t,background) {
	let j=prepare(s);
	j.time=t; j.first=max(0,int((t-WEEK)/3600)); j.last=int(t/3600); j.hour=j.first;
	j.phase=1; j.offset=0; j.background=background;
	return j;
}

function milliseconds() {
	let c=clock(true);
	return c[0]*1000+c[1]/1000000;
}

function advance(s,j,timed) {
	let deadline=timed ? milliseconds()+8 : 0, blocks=0, first=true;
	while (first || !timed || (blocks<32 && milliseconds()<deadline)) {
		first=false;
		if(j.phase==2) {
			let i=j.quantile++, st=j.streams[NAMES[i]], n=int(st.active_seconds/WINDOW);
			if(n>=10) {
				let pair=quantiles(j.hist[i],n);
				st.adaptive_kbps=pair[0]; st.static_kbps=pair[1];
			}
			if(j.quantile==4) {fit(s,j); j.hist=null; j.hour=j.first; j.phase=3;}
			continue;
		}
		if(j.data==null) j.data=readfile(s.prefix+'.'+(j.hour%SLOTS)) || '';
		if(length(j.data)>0) {
			scan_block(j,s);
			blocks++;
			if(j.offset+WIDTH<=length(j.data)) continue;
		}
		j.data=null; j.offset=0;
		if(++j.hour<=j.last) continue;
		if(j.phase==1) {j.phase=2; j.quantile=0; continue;}
		for(let i=0;i<4;i++) {
			let st=j.streams[NAMES[i]];
			if(st.adaptive_kbps!=null) st.covered_pct=int(1000*j.sim[i].covered/(st.active_seconds/WINDOW))/10;
		}
		return {version:1,time:j.time,window_seconds:WEEK,bucket_seconds:WINDOW,config:s.cfg,streams:j.streams};
	}
	return null;
}

export function report(s,t) {
	return advance(s,job(s,t,false),false);
};

export function publish(s,t,marker_path,output_path) {
	if (t<s.first_seen || t<s.last_report || (s.job && t<s.job.time)) {
		s.job=null; s.last_report=0; s.last_snapshot=0; s.first_seen=t;
	}
	s.first_seen ??= t;
	// An early foreground read can complete before the first full window.
	// Keep the first warmed-up report due even when that viewer has left.
	let warmed=s.last_snapshot>=s.first_seen+2*WINDOW;
	let due=warmed ? t-s.last_report>=3600 : t-s.first_seen>=2*WINDOW;
	if(!due && !s.job && s.last_report && t-s.last_report<300) return;
	if(!due && !(s.job && s.job.background)) {
		let marker=stat(marker_path || '/tmp/anyflowqos-want-hfsc-advisor');
		if(!marker || t<marker.mtime || t-marker.mtime>30) {s.job=null; return;}
	}
	s.job ??= job(s,t,due);
	let result=advance(s,s.job,true);
	if(result) {
		let path=output_path || PREFIX+'.json';
		result.generated_at=t;
		if(writefile(path+'.new',sprintf('%J',result))) rename(path+'.new',path);
		s.last_snapshot=result.time; s.job=null; s.last_report=t;
	}
};
