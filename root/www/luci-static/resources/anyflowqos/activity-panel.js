"use strict";
// Display-only controls. Never feed filtered rows back to recognition or history.
(()=>{
  const get=id=>document.getElementById(id),root=get("monitor");
  if(!root||get("afqLivePanel"))return;
  const table=root.querySelector(".connections"),metrics=root.querySelector(".metrics");
  const filters=table?.querySelector(".connection-filters"),history=root.querySelector(".chart");
  if(!filters||!metrics||!history)return;
  const defaults={burst:32,bytes:4,packets:40,seconds:4};
  const specs=[["burst","Burst (KiB)",1048576],["bytes","Transfer (KiB)",1048576],["packets","Packets",10000000],["seconds","Active seconds",10]];
  const pref="anyflow-monitor-activity-v1";
  let settings={...defaults},mode="active",view="flows",scope="library";
  try{
    const p=JSON.parse(localStorage.getItem(pref));
    if(["active","custom","all"].includes(p?.mode))mode=p.mode;
    if(["library","latency","apps","both"].includes(p?.scope))scope=p.scope;
    if(p?.view==="groups"||p?.view==="entries")view=p.view;
    for(const [k,,max] of specs)if(Number.isInteger(p?.[k])&&p[k]>0&&p[k]<=max)settings[k]=p[k];
  }catch{}
  const save=()=>{try{localStorage.setItem(pref,JSON.stringify({...settings,mode,view,scope}));}catch{}};
  const css=document.createElement("style");
  css.textContent=`
  #afqSummary{box-sizing:border-box;display:grid;grid-template-columns:minmax(0,1fr);gap:16px;margin:0 auto 16px}
  #afqSummary.split{grid-template-columns:minmax(0,1fr) clamp(324px,26%,458px);align-items:stretch}
  #afqSummary.split.narrow #afqSummaryLeft .metrics{grid-template-columns:1fr 1fr}
  #afqSummary.split.narrow #afqSummaryLeft .metrics article:last-child{grid-column:1/-1}
  #afqSummaryLeft{min-width:0;display:flex;flex-direction:column;gap:16px}
  #afqSummaryLeft>:is(.metrics,.tiers),#afqSummary>.chart{margin:0;width:100%;min-width:0;box-sizing:border-box;max-width:none}
  #afqSummary>.chart{grid-column:1/-1}
  #afqLivePanel{min-width:0;margin:0;box-sizing:border-box;padding:18px;display:flex;flex-direction:column;gap:12px}
  #afqLivePanel h2{font-size:18px;margin:0}
  #afqLivePanel .live-heading,#afqActivityField,#afqLivePanel .live-row{display:flex;align-items:center;gap:8px}
  #afqLiveView{min-width:0;max-width:100%}
  #afqLivePanel .live-heading{justify-content:space-between;flex-wrap:wrap}
  #afqLivePanel small{color:var(--muted);font-size:13px;line-height:1.4}
  #afqLivePanel .live-rows{min-height:0;max-height:550px;overflow:auto;scrollbar-width:thin}
  #afqSummary.split .live-rows{flex:1 1 0;height:0;max-height:none}
  #afqLivePanel .live-row{border-top:1px solid var(--line);padding:5px 0;min-height:32px;box-sizing:border-box}
  #afqLivePanel .live-info{flex:1;min-width:0}
  #afqLivePanel .live-info>*{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  #afqLivePanel .live-name{font-weight:600;font-size:14px}
  #afqLivePanel .live-duration{font-size:14px;font-variant-numeric:tabular-nums;white-space:nowrap}
  #afqLivePanel .live-dot{height:8px;width:8px;flex:none;border-radius:50%;background:var(--mint,#38b67b)}
  #afqLivePanel .live-footer{margin-top:auto;padding-top:10px;border-top:1px solid var(--line)}
  #monitor #afqLivePanel #afqLiveToggle,#monitor #afqLiveFilters select{
    min-width:0;max-width:100%;width:auto;min-height:28px;height:auto;margin:0;background:transparent;border:0;
    box-shadow:none;color:var(--muted);font:inherit;font-size:13px;cursor:pointer}
  #monitor #afqLivePanel #afqLiveToggle{display:inline-flex;align-items:center;gap:6px;padding:3px}
  #monitor #afqLivePanel #afqLiveToggle:is(:hover,[aria-expanded=true]){color:var(--mint,currentColor)}
  #afqLiveFilters[hidden]{display:none!important}
  #afqLiveFilters{display:flex;align-items:center;flex-wrap:wrap;gap:4px 18px}
  #afqLiveFilters .live-choice{position:relative;max-width:100%;color:var(--muted)}
  #afqLiveFilters .live-choice::after{content:"";position:absolute;right:4px;top:40%;width:5px;height:5px;border:solid currentColor;border-width:0 1px 1px 0;transform:rotate(45deg);pointer-events:none}
  #monitor #afqLiveFilters select{appearance:none;field-sizing:content;display:block;padding:3px 17px 3px 0}
  #monitor #afqLiveFilters select:hover{text-decoration:underline}
  #monitor #afqLiveFilters select:focus-visible,#monitor #afqLiveToggle:focus-visible{outline:2px solid currentColor;outline-offset:1px}
  #afqLiveFilters option{color:CanvasText;background:Canvas}
  @media(pointer:coarse){#monitor #afqLivePanel #afqLiveToggle,#monitor #afqLiveFilters select{min-height:44px}}
  #afqActivityField{flex-wrap:wrap;align-items:flex-end}
  #afqActivityField label,#afqActivityDialog label{display:grid;gap:5px;min-width:0;margin:0}
  #afqActivityDialog{width:min(92vw,430px);box-sizing:border-box;margin:auto;padding:20px;border-radius:14px}
  #afqActivityDialog input{width:100%;box-sizing:border-box;min-width:0;margin:0}
  #afqActivityDialog .thresholds{display:grid;grid-template-columns:1fr 1fr;gap:14px}
  #afqActivityDialog .actions{display:flex;justify-content:flex-end;align-items:center;gap:8px;flex-wrap:wrap;margin-top:18px}
  #afqActivityField [hidden]{display:none!important}
  `;
  document.head.append(css);
  const top=document.createElement("div");top.id="afqSummary";
  metrics.before(top);
  top.innerHTML=`<div id="afqSummaryLeft"></div><article id="afqLivePanel">
    <div class="live-heading"><h2>Active flows</h2>
      <button type="button" id="afqLiveToggle" aria-expanded="false" aria-controls="afqLiveFilters">
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true">
          <path d="M2 5h3m3 0h6M2 11h7m3 0h2"/><circle cx="6.5" cy="5" r="1.5"/><circle cx="10.5" cy="11" r="1.5"/>
        </svg>Filters
      </button>
    </div>
    <div id="afqLiveFilters" hidden>
      <span class="live-choice"><select id="afqLiveView" aria-label="Active flows view">
        <option value="flows">Main flows</option><option value="entries">Main + subflows</option><option value="groups">Flow groups</option>
      </select></span>
      <span class="live-choice"><select id="afqLiveScope" aria-label="Show active flows from">
        <option value="latency">Low latency only</option><option value="library">Flow library</option>
        <option value="apps">nDPI apps</option><option value="both">Everything</option>
      </select></span>
    </div>
    <small>Gaming and voice first, then longest active.</small>
    <div class="live-rows" id="afqLiveRows"></div>
    <small class="live-footer" id="afqLiveCount"></small></article>`;
  const toggle=get("afqLiveToggle"),liveFilters=get("afqLiveFilters");
  toggle.onclick=()=>{
    liveFilters.hidden=!liveFilters.hidden;
    toggle.setAttribute("aria-expanded",String(!liveFilters.hidden));
  };
  liveFilters.onkeydown=e=>{
    if(e.key==="Escape"){toggle.click();toggle.focus();}
  };
  for(const el of [metrics,get("tierCard")])if(el)get("afqSummaryLeft").append(el);
  top.append(history);
  const field=document.createElement("div");field.id="afqActivityField";
  field.innerHTML=`<label>Activity<select id="afqActivityMode"><option value="active">Active</option><option value="all">All connections</option><option value="custom">Custom</option></select></label>
    <button type="button" id="afqTune">Adjust</button>`;
  const search=filters.querySelector(".conn-search");
  if(search)search.after(field);else filters.prepend(field);
  const box=document.createElement("dialog");box.id="afqActivityDialog";box.setAttribute("aria-labelledby","afqTuneTitle");
  box.innerHTML=`<form><h2 id="afqTuneTitle">Connection activity</h2>
    <p>Count both directions over 10 seconds. Show a connection when it reaches the burst size, or when it reaches the active time and either the transfer or packet threshold.</p>
    <div class="thresholds">${specs.map(([k,label,max])=>'<label>'+label+'<input type="number" required min="1" max="'+max+'" step="1" name="'+k+'"></label>').join("")}</div>
    <p class="muted">Lower values show more connections. This only filters the table. Search includes quiet connections.</p>
    <div class="actions"><button type="button" id="afqPreset">Reset thresholds</button><button type="button" id="afqCancel">Cancel</button><button type="submit" class="primary">Apply</button></div></form>`;
  root.append(box);
  const pick=get("afqActivityMode"),tune=get("afqTune"),list=get("afqLiveRows"),by=get("afqLiveView");
  function sync(){
    pick.value=mode;by.value=view;tune.hidden=mode==="all";
    const q=mode==="custom"?settings:defaults;
    pick.title=mode==="active"?"Shows large transfers and sustained traffic. Keeps active connections visible through short pauses.":
      mode==="all"?"No activity threshold":q.burst+" KiB burst or "+q.seconds+" active seconds and either "+q.bytes+" KiB or "+q.packets+" packets in 10 seconds";
  }
  function fill(values){for(const [k] of specs)box.querySelector('[name="'+k+'"]').value=values[k];}
  function adjust(){fill(mode==="custom"?settings:defaults);box.showModal();}
  tune.onclick=adjust;
  get("afqCancel").onclick=()=>box.close();
  get("afqPreset").onclick=()=>fill(defaults);
  box.onclose=sync;
  box.querySelector("form").onsubmit=e=>{
    e.preventDefault();
    for(const [k] of specs)settings[k]=Number(e.target.elements[k].value);
    mode="custom";box.close();save();sync();render();
  };
  pick.onchange=()=>{
    if(pick.value==="custom"){fill(settings);box.showModal();return;}
    mode=pick.value;
    if(mode==="all"&&interestPreset()===INTEREST_DEFAULT)setInterestFilter("all");
    save();sync();render();
  };
  get("clearFilters").addEventListener("click",()=>{mode="active";sync();save();render();});
  // Only router samples advance the display clock. Keep deadlines for present streams only.
  let holds=new Map(),sampleTime=0,sampleGeneration;
  // A display hint only. TCP ACKs can make a one-way transfer look bidirectional.
  function steadyTCP(r,c){
    if(!(r.port>=1024) || r.port===8080 || r.port===8443 || !(r.twoWaySeconds>=6))return false;
    const up=c[1],down=c[3];
    if(Math.min(up,down)<8 || up+down<20 || Math.max(up,down)>3*Math.min(up,down))return false;
    const a=c[0]/up,b=c[2]/down;
    return Math.min(a,b)>=60 && Math.max(a,b)>=80 && Math.max(a,b)<=400;
  }
  function activity(r,c){
    const bytes=c[0]+c[2],packets=c[1]+c[3],sustained=r.activeSeconds>=4;
    // Quiet game and voice sessions can exchange only a handful of packets.
    // Detect-only matches have the same display evidence as prioritized ones.
    const decision=r.routerDecision,match=decision?.found;
    if((r.protocol==="TCP" || r.protocol==="UDP") && r.twoWaySeconds>=4 &&
       c[1]>0 && c[3]>0 &&
       ((match?.how==="endpoint" && match.strength==="certain") ||
        (match?.how==="join-signature" && match.strength==="strong")) &&
       (decision.queue==="Gaming" || decision.queue==="Voice" ||
        decision.group==="Gaming" || decision.group==="Voice"))return 2;
    if(!decision && r.protocol==="TCP" && steadyTCP(r,c))return 2;
    const interactive=r.protocol==="UDP" && c[1]>0 && c[3]>0 && packets>=40;
    if(interactive && sustained)return 2;
    if(bytes>=128*1024 || (sustained && (bytes>=32*1024 || packets>=200)) ||
       (interactive && bytes>=32*1024))return 1;
    return 0;
  }
  function track(snapshot){
    const now=snapshot?.time,next=new Map();
    if(!Number.isFinite(now) || now<sampleTime || snapshot.generation!==sampleGeneration)holds.clear();
    sampleTime=Number.isFinite(now)?now:0;
    sampleGeneration=snapshot?.generation;
    if(Number.isFinite(now))for(const r of snapshot.rows||[]){
      const id=r.tcpStream,c=r.totals?.[10];
      if(!id || !c || typeof r.routerDecision?.flowActive==="boolean")continue;
      const level=activity(r,c),hold=holds.get(id)||{};
      if(level)hold.until=now+6;
      if(level===2)hold.twoWayUntil=now+14;
      if(hold.until>=now || hold.twoWayUntil>=now)next.set(id,hold);
    }
    holds=next;
  }
  function qualifies(r,custom){
    if(!custom && r.source==="router" && typeof r.routerDecision?.flowActive==="boolean")
      return r.routerDecision.flowActive;
    const c=r.totals?.[10];
    if(!c)return r.source!=="router";
    if(!custom && r.source==="router"){
      const hold=holds.get(r.tcpStream);
      return activity(r,c)>0 || hold?.until>=sampleTime ||
        (c[1]>0 && c[3]>0 && hold?.twoWayUntil>=sampleTime);
    }
    const q=custom||defaults,b=c[0]+c[2];
    return b>=q.burst*1024 || (r.activeSeconds>=q.seconds && (b>=q.bytes*1024 || c[1]+c[3]>=q.packets));
  }
  const isActive=r=>qualifies(r,null);
  function filter(rows,searching){
    if(searching||mode==="all")return rows;
    return rows.filter(mode==="custom"?r=>qualifies(r,settings):isActive);
  }
  function priority(item){
    const group=String(item.group||"").toLowerCase();
    if(item.queue==="Gaming"||group==="gaming")return 0;
    if(item.queue==="Voice"||item.queue==="Low latency"||group==="voice")return 1;
    return 2;
  }
  // Watcher names can be shortened. Only a saved entryOf link identifies a parent.
  function flowTitles(main=view==="flows"){
    const titles=new Map();
    const profiles=typeof state==="undefined"?null:state?.profiles;
    if(!profiles)return titles;
    for(const child of Object.values(profiles)){
      if(!child?.entryOf)continue;
      const parent=profiles[child.entryOf];
      if(!parent?.name)continue;
      titles.set(child.name,main?parent.name:
        child.entryLabel?parent.name+" · "+child.entryLabel:child.name);
    }
    return titles;
  }
  function ranked(items,grouped){
    const titles=grouped||!items.length?null:flowTitles();
    const rows=new Map();
    for(const item of items){
      if(!item.name || !(item.seconds>0 || (item.seconds===0 && Number.isFinite(item.flowStart))))continue;
      const key=grouped?(item.group||"Unassigned"):item.application?item.name:(titles?.get(item.name)??item.name);
      let row=rows.get(key);
      if(!row){row={title:key,rank:priority(item),seconds:0};rows.set(key,row);}
      row.seconds=Math.max(row.seconds,(grouped?item.groupSeconds:item.flowSeconds)??item.seconds);
      row.rank=Math.min(row.rank,priority(item));
    }
    return [...rows.values()].sort((a,b)=>a.rank-b.rank||b.seconds-a.seconds||a.title.localeCompare(b.title));
  }
  const duration=s=>s<60?s+" s":s<3600?Math.floor(s/60)+" min":Math.floor(s/3600)+" h "+Math.floor(s/60)%60+" min";
  const source=get("afqLiveScope");
  source.value=scope;
  const hints={library:"Active saved flows, including Detect only",latency:"Saved flows in Gaming, Voice or Low latency queues",
    apps:"Confirmed active nDPI applications. Time starts when observed.",both:"Saved flows and confirmed nDPI apps. Saved names take precedence."};
  let last=null,expiry,latest,starts=new Map(),generation;
  const appKey=name=>name.toLowerCase().replace(/[ ._-]/g,"");
  function confirmed(label){
    if(window.afqApplicationView?.confirmedName)return window.afqApplicationView.confirmedName(label);
    if(typeof label!=="string"||!(/^[a-z0-9_.-]{1,127}$/i).test(label)||/^Early\./i.test(label))return "";
    const name=label.replace(/^(?:(?:TLS|DTLS|SSL|QUIC|HTTP[23]?|DNS|MDNS|STUN|RTP|RTCP|SRTP)\.)+/i,"");
    return /^(Unknown|TLS|DTLS|SSL|QUIC|HTTP[23]?|HTTP_Connect|HTTP_Proxy|DNS|MDNS|STUN|RTP|RTCP|SRTP)$/i.test(name)?"":name;
  }
  function visibleItems(){
    const saved=last||[];
    if(scope==="library")return saved;
    if(scope==="latency")return saved.filter(f=>["Gaming","Voice","Low latency"].includes(f.queue));
    // Use only confirmed labels from this snapshot. Never join rows across polls.
    const apps=new Map(),next=new Map(),now=latest?.time;
    if(!Number.isFinite(now))return scope==="apps"?[]:saved;
    if(generation!==latest?.generation)starts.clear();
    generation=latest?.generation;
    const names=new Map(saved.map(f=>[f.name,f]));
    const seen=new Set(),aliases=new Set(),parents=flowTitles(true);
    for(const f of saved){
      seen.add(appKey(f.name));
      if(parents.has(f.name))seen.add(appKey(parents.get(f.name)));
    }
    for(const [idx,label] of Object.entries(latest?.dpiLabels||{})){
      const r=latest.rows?.[idx];
      if(r?.source!=="router"||r.network!=="WAN"||!["TCP","UDP"].includes(r.protocol)||!r.tcpStream)continue;
      const name=confirmed(label);
      if(!name||!isActive(r))continue;
      const d=r.routerDecision;
      const match=names.get(d?.monitorFlow||d?.found?.flow||d?.flow)||names.get(name);
      const id=appKey(name);
      if(match)aliases.add(id);
      const start=Math.min(starts.get(id)??now,now);
      next.set(id,start);
      if(!apps.has(id)||match)apps.set(id,{name,group:match?.group||"Unassigned",queue:match?.queue||d?.queue,
        seconds:now-start,flowStart:start,device:r.device,application:true});
    }
    starts=next;
    return scope==="apps"?[...apps.values()]:saved.concat([...apps].filter(([id])=>!aliases.has(id)&&!seen.has(id)).map(([,app])=>app));
  }
  function draw(){
    source.title=hints[scope];
    const grouped=view==="groups",rows=ranked(visibleItems(),grouped);
    list.replaceChildren();
    for(const r of rows.slice(0,10)){
      const line=document.createElement("div");line.className="live-row";
      line.innerHTML='<span class="live-dot"></span><div class="live-info"><span class="live-name"></span></div><span class="live-duration"></span>';

      line.querySelector(".live-name").textContent=r.title;
      line.querySelector(".live-duration").textContent=duration(r.seconds);
      line.title=r.title+" \u00b7 "+r.seconds+" s";
      list.append(line);
    }
    if(!rows.length)list.textContent=last?"No sustained activity yet.":"Waiting for router activity…";
    const noun=grouped?"group":scope==="apps"?"app":"flow";
    get("afqLiveCount").textContent=(rows.length>10?"10 of ":"")+rows.length+" active "+noun+(rows.length===1?"":"s");
  }
  source.onchange=()=>{scope=source.value;if(scope==="library"||scope==="latency")starts.clear();save();draw()};
  by.onchange=()=>{view=by.value;save();draw();};
  function receive(snapshot){
    track(snapshot);
    clearTimeout(expiry);
    latest=snapshot;
    last=Array.isArray(snapshot?.activeFlows)?snapshot.activeFlows:null;
    draw();
    expiry=setTimeout(()=>{last=latest=null;starts.clear();draw();},10000);
  }
  function size(){
    const rect=table.getBoundingClientRect();
    if(!rect.width)return;
    for(const block of [top,root.querySelector(":scope > .heading"),root.querySelector(":scope > .game-sim")]){
      if(!block)continue;
      block.style.maxWidth="none";
      block.style.boxSizing="border-box";
      block.style.width=rect.width+"px";
      block.style.marginLeft=(rect.left-top.parentElement.getBoundingClientRect().left)+"px";
    }
    top.classList.toggle("split",rect.width>=960);
    top.classList.toggle("narrow",rect.width<1160);
  }
  window.afqActivity={filter,isActive,receive,isDefault:()=>mode==="active",ranked};
  const observer=new ResizeObserver(size);
  observer.observe(table);observer.observe(root);
  window.addEventListener("resize",size);
  sync();size();draw();
})();

;
// Passive Flow Library review. Check saved and learned examples, never draft settings.
(() => {
  "use strict";
  const rows=document.getElementById("libraryRows");
  if(!rows)return;
  const title=p=>typeof afqEntries==="undefined"?p.name:afqEntries.title(p);
  const root=k=>typeof afqEntries==="undefined"?k:afqEntries.rootKey(k);
  function parse(sig){
    const m=/^v1 o=([ud]\d{1,5}(?:\.[ud]\d{1,5}){3,5})(?: m=([a-z0-9,]+))?$/.exec(sig);
    if(!m)return null;
    const open=m[1].split("."), markers=m[2]?.split(",") || [];
    const protocol=markers.includes("tcp")?"TCP":"UDP";
    const required=markers.filter(x=>!["tcp","rtp","rtcp"].includes(x));
    // STUN alone is conditional on a known peer and the absence of trained pacing.
    if(required.includes("stun")&&!required.some(x=>x==="ipdisc"||x==="wg"))return null;
    if(!required.length && open.length!==6)return null;
    return {sig,protocol,markers,required,head:open.slice(0,2).join("."),
      four:open.slice(0,4).join("."),sizes:open.sort().join("."),
      short:required.some(x=>["ipdisc","stun","wg"].includes(x))};
  }
  // Entries in one bucket already share the transport and first two tokens.
  function accepts(a,b){
    if(!a.short && a.four!==b.four)return false;
    return a.required.length?a.required.every(x=>b.markers.includes(x)):a.sizes===b.sizes;
  }
  function ports(p,protocol){
    if(!p.portRestrictions?.enabled)return [[1,65535]];
    try{return afqPorts.intersect(p,{protocol}).flatMap(r=>r.ports);}catch{return [];}
  }
  function overlaps(){
    const locked=new Set(),index=new Map(),pairs=new Map();
    for(const [id,g] of Object.entries(state.deviceGroups||{})){
      if(typeof deviceAssignment==="function" && deviceAssignment(id).mode==="locked")
        for(const mac of Object.keys(g.members||{}))locked.add(mac.toLowerCase());
    }
    for(const [key,p] of Object.entries(state.profiles)){
      const parent=state.profiles[root(key)];
      if(!parent||parent.enabled===false||p.enabled===false||!state.groups[parent.group])continue;
      const members=flowMatchMembers(parent.group);
      const devices=members && new Set(members.map(x=>x.toLowerCase()).filter(x=>!locked.has(x)));
      if(devices && !devices.size)continue;
      const disabled=new Set(p.disabledJoins||[]);
      const owner={key,devices,UDP:ports(p,"UDP"),TCP:ports(p,"TCP")};
      const signatures=new Set([...(p.joins||[]),...routerLearnedJoins(p).map(j=>j.sig)]);
      for(const sig of signatures){
        if(disabled.has(sig))continue;
        const a=parse(sig);
        if(!a||!owner[a.protocol].length)continue;
        const bucket=a.protocol+"/"+a.head;
        if(!index.has(bucket))index.set(bucket,new Map());
        const byOwner=index.get(bucket);
        if(!byOwner.has(owner))byOwner.set(owner,[]);
        byOwner.get(owner).push(a);
      }
    }
    for(const bucket of index.values()){
      const entries=[...bucket];
      for(let i=0;i<entries.length;i++)for(let j=i+1;j<entries.length;j++){
        const [a,xs]=entries[i],[b,ys]=entries[j],proto=xs[0].protocol;
        const id=JSON.stringify([a.key,b.key,proto]);
        if(a.devices&&b.devices&&![...a.devices].some(mac=>b.devices.has(mac)))continue;
        if(!a[proto].some(([lo,hi])=>b[proto].some(([l,h])=>lo<=h&&l<=hi)))continue;
        for(const x of xs)for(const y of ys){
          if(!accepts(x,y)&&!accepts(y,x))continue;
          if(!pairs.has(id))pairs.set(id,{a:a.key,b:b.key,proto,matches:new Map([[a.key,new Set()],[b.key,new Set()]])});
          const {matches}=pairs.get(id);
          matches.get(a.key).add(x.sig);
          matches.get(b.key).add(y.sig);
        }
      }
    }
    return [...pairs.values()];
  }
  const panel=document.createElement("details");
  panel.className="afq-overlap";panel.hidden=true;rows.before(panel);
  function render(){
    const pairs=overlaps(),affected=new Set(),labels=new Map();
    for(const badge of rows.querySelectorAll(".afq-overlap-tag,.afq-shared-with"))badge.remove();
    panel.hidden=!pairs.length;
    panel.replaceChildren();
    if(!pairs.length)return;
    const header=document.createElement("summary");
    header.textContent=pairs.length===1?"1 potential flow conflict":pairs.length+" potential flow conflicts";
    const help=document.createElement("p");
    help.textContent="These flows can match the same opening on the same device and port. Choose a flow to review the shared signatures.";
    panel.append(header,help);
    for(const {a,b,proto,matches} of pairs){
      const line=document.createElement("div");
      line.append(proto);
      for(const key of [a,b]){
        affected.add(root(key));
        if(!labels.has(key))labels.set(key,new Map());
        const names=labels.get(key);
        for(const sig of matches.get(key)){
          if(!names.has(sig))names.set(sig,new Set());
          names.get(sig).add(title(state.profiles[key===a?b:a]));
        }
        const button=document.createElement("button");
        button.type="button";
        button.textContent=title(state.profiles[key]);
        button.onclick=()=>{
          openLibraryProfile(key);
          queueMicrotask(()=>{
            const card=[...rows.querySelectorAll("details[data-profile]")].find(d=>d.dataset.profile===key);
            card?.querySelector('[data-afq-ch="join"]')?.click();
            const section=card?.querySelector("[data-join-settings]");
            if(!section)return;
            section.open=true;
            const hit=[...section.querySelectorAll("[data-match-join]")].find(box=>matches.get(key).has(box.dataset.matchJoin));
            const target=hit?.closest("li") || section;
            target.tabIndex=-1;
            target.focus({preventScroll:true});
            target.scrollIntoView({block:"nearest"});
          });
        };
        line.append(button);
      }
      panel.append(line);
    }
    for(const card of rows.querySelectorAll("details[data-profile]")){
      if(!affected.has(root(card.dataset.profile)))continue;
      const badge=document.createElement("small");
      badge.className="afq-overlap-tag";
      badge.textContent="Shared opening";
      card.querySelector(":scope > summary strong")?.append(badge);
      const names=labels.get(card.dataset.profile);
      if(!names)continue;
      for(const box of card.querySelectorAll("[data-match-join]")){
        const others=names.get(box.dataset.matchJoin);
        if(!others)continue;
        const note=document.createElement("small");
        note.className="afq-shared-with";
        note.textContent="Shared with "+[...others].join(", ");
        box.closest("li")?.querySelector(".library-origin")?.append(note);
      }
    }
  }
  // The console view rebuilds the summaries in its own mutation callback.
  new MutationObserver(()=>queueMicrotask(render)).observe(rows,{childList:true});
  if(rows.childElementCount)queueMicrotask(render);
})();

// Attach after the console has placed its original inputs. Preserve the native
// hidden flags for controls whose availability depends on router state.
;(() => {
  const $=id=>document.getElementById(id);
  const saved=document.querySelector("#rules .afq-card4");
  if(!saved || !$("hardware") || !$("lanCpuPanel"))return;
  const selectors=new Map();
  function sections(anchor, label, groups){
    const bar=document.createElement("div");
    bar.className="afq-sections"+(anchor.closest("#rules")?" afq-part-settings":"");
    bar.setAttribute("role","group");
    bar.setAttribute("aria-label",label);
    anchor.after(bar);
    function select(index){
      groups.forEach(([,nodes],i)=>{
        bar.children[i].setAttribute("aria-pressed",String(i===index));
        nodes.forEach(el=>el.toggleAttribute("data-section-away",i!==index));
      });
    }
    groups.forEach(([name,nodes],i)=>{
      const b=document.createElement("button");
      b.type="button";
      b.textContent=name;
      b.onclick=()=>select(i);
      bar.append(b);
      nodes.forEach(el=>selectors.set(el,()=>select(i)));
    });
    select(0);
    return select;
  }

  const title=(node,label)=>{
    for(const child of node.childNodes)
      if(child.nodeType===3 && child.textContent.trim())child.textContent=" "+label;
  };
  title($("turnOn").querySelector(".policy-step"),"QoS mode");
  const priority=document.createElement("article");
  priority.className="setting afq-part-settings afq-priority";
  const priorityTitle=document.createElement("h2");
  priorityTitle.textContent="Automatic priority";
  priority.append(priorityTitle,$("autoArticle"));
  $("whenCard").after(priority);

  // Keep all rate and engine fields inside the original editor so input
  // events, validation and the native inert state still apply across cards.
  const editor=$("wanEditor");
  const rates=document.createElement("article");
  rates.className="setting afq-speeds";
  const connection=document.createElement("article");
  connection.className="setting afq-connection";
  const engine=document.createElement("article");
  engine.className="setting afq-engine";
  title(editor.querySelector(".policy-step"),"Shaping engine");
  const help=$("engineHead").querySelector(".tip");
  if(help)editor.querySelector(".policy-step").append(help);
  $("engineHead").hidden=true;
  const heading=document.createElement("h2");
  heading.textContent="Shape your speeds";
  rates.append(heading,$("speedRef"));
  const linkHeading=document.createElement("h2");
  linkHeading.textContent="Connection details";
  connection.append(linkHeading,$("advancedWan"));
  let target=engine;
  for(const item of [...editor.children]){
    if(item.id==="shapingRates")target=rates;
    target.append(item);
  }
  editor.append(engine,rates,connection);
  const qos=sections(document.querySelector("#rules>.heading.afq-part-settings"),"QoS settings",[
    ["General",[$("turnOn"),rates,$("whenCard"),priority]],
    ["Traffic shaping",[engine,connection]]
  ]);
  const mq=$("multiQueue").closest(".afq-row");
  if(mq)engine.append(mq);
  const cake=$("ack_filter").closest(".afq-row");
  const advanced=document.createElement("details");
  advanced.className="ce-more";
  advanced.innerHTML="<summary>Advanced CAKE settings</summary>";
  advanced.append(cake,$("rtt").closest(".afq-row"));
  engine.append(advanced);
  advanced.classList.add("afq-cake-options");
  saved.id="savedRecognition";
  saved.classList.add("dp-panel","dp-card");
  const note=document.createElement("p");
  note.className="muted";
  note.textContent="AnyFlowDPI can recognize saved flows even when nDPI is off. Use Save to router below to apply changes to this card.";
  saved.querySelector("h2").after(note);
  for(const id of ["rsHostname","hostnameMemory"])saved.append($(id).closest(".afq-row"));
  $("dpEverydayCard").before(saved);
  sections($("dpi").querySelector(".heading"),"DPI & recognition",[
    ["Recognition",[saved,$("dpEverydayCard"),$("dpDiagnostics")]],
    ["Discovery",[$("dpDiscoveryCard")]],["nDPI",[$("dpLivePanel"),$("dpReleases")]]
  ]);
  const checks=sections($("health").querySelector(".heading"),"Health",[
    ["System overview",[$("healthAlert"),$("healthContext"),$("healthCpu").closest("article"),$("healthBody").querySelector(".health-row")]],
    ["Checks & reports",[$("health").querySelector(".health-switch"),$("healthRecent"),$("healthRecord")]]
  ]);
  const hardware=document.createElement("button");
  hardware.type="button";
  hardware.className="profile-link";
  hardware.textContent="Hardware settings";
  hardware.onclick=()=>document.querySelector('[data-side="hardware"]').click();
  $("healthCpu").after(hardware);
  const watch=$("lanCpuWatch");
  const moveWarning=()=>($("health").hidden?$("lanCpuAssignments"):hardware).after(watch);
  new MutationObserver(moveWarning).observe($("health"),{attributeFilter:["hidden"]});
  moveWarning();
  document.addEventListener("click",e=>{
    if(e.target.closest("[data-goto-line]"))qos(0);
    if(e.target.closest("[data-goto-shaping]"))qos(1);
    if(e.target.closest("#healthAlertGo"))checks(1);
  },true);
  const go=window.goToControl;
  window.goToControl=id=>{
    if(id==="engineHead" || id==="wanEditor")id="engineChoice";
    const el=$(id);
    for(let node=el;node;node=node.parentElement)if(selectors.has(node)){selectors.get(node)();break;}
    const view=el?.closest("#dpi,#health,#hardware");
    if(view?.hidden)document.querySelector('[data-view="'+view.id+'"]').click();
    return go(id);
  };
})();

;(() => {
  const $=id=>document.getElementById(id);
  const history=$("historyBody")?.closest("article");
  if (!history || !window.AFQ?.router) return;
  const card=document.createElement("article");
  card.id="wanMonitor";
  card.hidden=true;
  card.innerHTML=`
    <div class="sectionhead"><h2>Adaptive WAN monitor</h2>
    <span id="wmStatus"></span><button type="button" aria-controls="wmBody" aria-expanded="true">Hide graph</button></div>
    <div id="wmBody">
      <div class="wmLegend">
        <span>↓ Download target <b id="wmDl"></b></span>
        <span>↑ Upload target <b id="wmUl"></b></span>
        <span><i></i> Probe RTT <b id="wmRtt"></b></span>
        <small id="wmApplied"></small>
      </div>
      <div id="wmPlot"><canvas tabindex="0" role="img" aria-label="60 seconds of WAN targets in Mbps and probe round-trip times in milliseconds. Use arrow keys to inspect samples."></canvas><output hidden></output></div>
      <div id="wmStates" role="group" aria-label="Adaptive rate decisions">
        <button type="button" aria-expanded="false" aria-controls="wmDetail"><strong>↓ Download</strong><i aria-hidden="true"></i><span></span></button>
        <button type="button" aria-expanded="false" aria-controls="wmDetail"><strong>↑ Upload</strong><i aria-hidden="true"></i><span></span></button>
      </div>
      <div id="wmDetail" hidden></div>
      <div id="wmNote"></div>
    </div>`;
  history.after(card);
  const canvas=card.querySelector("canvas"),ctx=canvas.getContext("2d"),tip=card.querySelector("output"),toggle=card.querySelector("button");
  const row=$("afqRateRow");
  const link=(parent,label,action)=>{
    const button=document.createElement("button");
    button.type="button";button.className="afq-link";button.textContent=label;
    button.onclick=action;parent.append(button);return button;
  };
  function visit(view,target){
    document.querySelector('[data-side="'+view+'"]').click();
    if(view==="rules")document.querySelector("#rules .afq-sections button").click();
    requestAnimationFrame(()=>{
      target.tabIndex=-1;target.focus({preventScroll:true});target.scrollIntoView({block:"center"});
    });
  }
  const settings=link(card.querySelector(".sectionhead"),"WAN rate control",()=>visit("rules",row));
  const preference="anyflow-adaptive-graph-hidden";
  try{if(localStorage.getItem(preference)==="1"){
    toggle.textContent="Show graph";toggle.setAttribute("aria-expanded","false");
  }}catch{}
  if(row){
    const view=link(row.querySelector(".afq-l"),"View Adaptive WAN monitor",()=>visit("monitor",card));
    const sync=()=>{view.hidden=$("adaptiveSettings").hidden;};
    new MutationObserver(sync).observe($("adaptiveSettings"),{attributeFilter:["hidden"]});
    sync();
  }
  let rows=[],pid=0,since=0,busy=false,focus=null,epoch=0;
  const rate=v=>v>0?+(v/1000).toFixed(3)+" Mbps":"—";
  const throughput=v=>v===0?"0 Mbps":rate(v);
  const delay=v=>+(v/1000).toFixed(2)+" ms";
  const color=i=>getComputedStyle(card).getPropertyValue(i===2?"--afq-download":"--afq-upload").trim()||(i===2?"#39bd91":"#579ff2");
  const nice=v=>{const f=10**Math.floor(Math.log10(v||1));return [1,2,2.5,5,10].find(m=>m*f>=v)*f;};
  const bounds=()=>[44,canvas.clientWidth-42];
  const stamp=t=>new Date(t).toLocaleTimeString(undefined,{hour12:false,hour:"2-digit",minute:"2-digit",second:"2-digit"})+"."+String(t%1000).padStart(3,"0");
  function draw(){
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(!w||!h||!rows.length)return;
    const scale=window.devicePixelRatio||1;
    canvas.width=w*scale;canvas.height=h*scale;ctx.scale(scale,scale);
    tip.hidden=true;
    const [a,b]=bounds(),top=24,bottom=h-26;
    const x=t=>a+(b-a)*(1+(t-since*1000)/60000);
    const y=(v,max)=>bottom-(bottom-top)*v/max;
    const maxRate=nice(rows.reduce((m,r)=>Math.max(m,r[2],r[3]),1000)/1000);
    const maxMs=nice(rows.reduce((m,r)=>Math.max(m,r[5]),10000)/1000);
    const muted=getComputedStyle(card).getPropertyValue("--muted").trim()||getComputedStyle(card).color;
    ctx.font="11px system-ui";ctx.fillStyle=muted;ctx.strokeStyle=muted;
    function label(t,xx,yy,align){ctx.textAlign=align;ctx.fillText(t,xx,yy);}
    label("Mbps",a-7,12,"right");label("ms",b+7,12,"left");
    for(let i=0;i<=4;i++){
      const yy=y(i,4);
      ctx.globalAlpha=.17;ctx.fillRect(a,yy,b-a,1);ctx.globalAlpha=1;
      label(+(i*maxRate/4).toPrecision(3),a-7,yy+4,"right");
      label(+(i*maxMs/4).toPrecision(3),b+7,yy+4,"left");
      if(w>440||i%2===0)label(i===4?"Now":(60-i*15)+"s ago",a+(b-a)*i/4,h-5,i===0?"left":i===4?"right":"center");
    }
    ctx.fillStyle=getComputedStyle(card.querySelector("i")).backgroundColor;
    ctx.globalAlpha=.63;ctx.beginPath();
    for(const r of rows){const xx=x(r[1]),yy=y(r[5]/1000,maxMs);ctx.moveTo(xx+1.3,yy);ctx.arc(xx,yy,1.3,0,Math.PI*2);}
    ctx.fill();ctx.globalAlpha=1;
    for(const i of [2,3]){
      ctx.strokeStyle=color(i);ctx.lineWidth=2;ctx.beginPath();let prev=null;
      if(i===3)ctx.setLineDash([6,3]);
      for(const r of rows){
        if(!r[i]){prev=null;continue;}
        const xx=x(r[1]),yy=y(r[i]/1000,maxRate);
        if(prev&&r[1]-prev[1]<1500){ctx.lineTo(xx,y(prev[i]/1000,maxRate));ctx.lineTo(xx,yy);}
        else ctx.moveTo(xx,yy);
        prev=r;
      }
      ctx.stroke();ctx.setLineDash([]);
    }
    if(focus===null||!rows.length)return;
    const r=rows.reduce((best,row)=>Math.abs(row[1]-focus)<Math.abs(best[1]-focus)?row:best);
    if(Math.abs(r[1]-focus)>800)return;
    const xx=x(r[1]);ctx.fillStyle=getComputedStyle(card.querySelector("i")).backgroundColor;
    ctx.beginPath();ctx.arc(xx,y(r[5]/1000,maxMs),4,0,Math.PI*2);ctx.fill();
    ctx.strokeStyle=muted;ctx.lineWidth=1;ctx.setLineDash([2,4]);ctx.beginPath();ctx.moveTo(xx,top);ctx.lineTo(xx,bottom);ctx.stroke();
    tip.textContent=[stamp(r[1]),r[4]+" · RTT "+delay(r[5]),"Baseline "+delay(r[6]),"Late above "+delay(r[6]+r[11])+" RTT","↓ "+rate(r[2])+"   ↑ "+rate(r[3]),"Traffic ↓ "+throughput(r[9])+"   ↑ "+throughput(r[10]),"Late replies out of 6   ↓ "+r[7]+"   ↑ "+r[8]].join("\n");
    tip.hidden=false;tip.style.left=Math.max(0,Math.min(w-tip.offsetWidth,xx>w/2?xx-tip.offsetWidth-12:xx+12))+"px";
  }
  const decisions=[...$("wmStates").querySelectorAll("button")];
  let open=-1;
  function explain(){
    decisions.forEach((b,j)=>b.setAttribute("aria-expanded",String(open===j)));
    $("wmDetail").hidden=open<0;
    $("wmDetail").textContent=decisions[open]?.dataset.reason||"";
  }
  decisions.forEach((b,j)=>b.onclick=()=>{open=open===j?-1:j;explain();});
  function decision(j,last,status){
    const d=j?"up":"down",a=state.wan?.adaptive?.[d],i=j+2;
    if(state.wan?.["shape_"+d]===false)return ["idle","Uncapped","Shaping is disabled for this direction."];
    if(!a?.enabled)return ["idle","Fixed rate","Adjust is off for this direction."];
    if(status==="Fallback · fixed rates")return ["error","Controller issue","Adaptive stopped after repeated failures. The router switched to fixed rates."];
    if(status==="Waiting for FlowSense")return ["idle","Waiting for FlowSense","Adaptive starts when a flow triggers WAN shaping."];
    if(!last||!last[i])return ["idle","Waiting",status||"Waiting for fresh probe replies. No current rate decision is available."];
    const target=last[i],load=last[i+10],info=" Target "+rate(target)+" · Traffic "+throughput(last[i+7])+".";
    // Only describe a recent, contiguous transition. Older decisions belong in the change log.
    let change=null;
    for(let k=rows.length-1;k>0;k--){
      const r=rows[k],p=rows[k-1];
      if(last[1]-r[1]>2000||r[1]-p[1]>=1500||!p[i])break;
      if(p[i]!==target){change=r;break;}
    }
    const late=load.endsWith("_bb")?last:change?.[i+10].endsWith("_bb")?change:null;
    if(late)return ["warn",target===a.min?"At minimum rate":change?"Reducing rate":"Elevated latency",
      late[i+5]+" of 6 replies arrived late. "+(target===a.min?"The configured minimum prevents further reductions.":"Adaptive is protecting latency.")+info];
    if(target===a.max&&a.max!==a.base)return ["ok","Maximum rate reached","The target reached the configured ceiling. Actual throughput depends on demand."+info];
    if(target===a.base)return ["ok","Holding base rate","The target is at the configured base rate."+info];
    if(change?.[i+10].endsWith("_high"))return ["rise","Increasing rate","High demand triggered a rate increase."+info];
    if(change)return ["idle","Returning to base","Demand eased. The target is moving toward "+rate(a.base)+"."+info];
    return ["idle","Holding rate","The target is steady between adjustments."+info];
  }
  function render(status){
    const last=rows.at(-1),live=last&&since*1000-last[1]<3000;
    $("wmStatus").textContent=status||(live?"Live · 60 seconds":"Waiting for probe replies");
    decisions.forEach((b,j)=>{
      const [tone,label,reason]=decision(j,live?last:null,status);
      b.dataset.tone=tone;b.dataset.reason=reason;
      if(b.lastElementChild.textContent!==label)b.lastElementChild.textContent=label;
    });
    explain();
    $("wmDl").textContent=rate(live&&last[2]);$("wmUl").textContent=rate(live&&last[3]);
    $("wmRtt").textContent=live?delay(last[5]):"—";
    const st=window.AFQ_STATUS;
    $("wmApplied").textContent=live&&Date.now()-window.AFQ_STATUS_AT<5000?"Router limits  ↓ "+rate(st?.download?.rate_kbit)+"   ↑ "+rate(st?.upload?.rate_kbit):"";
    let note=live?"Each dot represents one probe reply. Hover or tap to inspect.":"";
    for(let j=rows.length-1;j>0;j--){
      const cur=rows[j],prev=rows[j-1];
      if(cur[1]-prev[1]>=1500)continue;
      const changes=[];
      for(const i of [2,3]){
        if(cur[i]===prev[i]||!cur[i]||!prev[i])continue;
        const why=cur[i+10].endsWith("_bb")?cur[i+5]+" of 6 replies late":cur[i+10].endsWith("_high")?"high demand":"returning toward base";
        changes.push((i===2?"↓ ":"↑ ")+rate(prev[i])+" → "+rate(cur[i])+" · "+why);
      }
      if(changes.length){note="Last change at "+new Date(cur[1]).toLocaleTimeString()+"   "+changes.join("   /   ");break;}
    }
    $("wmNote").textContent=note;
    $("wmPlot").hidden=!rows.length;draw();
  }
  function clear(status){rows=[];since=pid=0;focus=null;render(status);}
  async function refresh(){
    const enabled=state.wan?.mode==="adaptive";
    const adjusting=enabled&&["down","up"].some(d=>state.wan["shape_"+d]!==false&&state.wan.adaptive?.[d]?.enabled);
    card.hidden=false;
    settings.hidden=adjusting||!row;
    toggle.hidden=!adjusting;
    $("wmBody").hidden=!adjusting||toggle.getAttribute("aria-expanded")==="false";
    if(!adjusting){
      epoch++;
      const status=enabled?"Inactive · Turn on Adjust for a shaped direction and save":
        $("rateMode")?.value==="adaptive"?"Save Adaptive in QoS settings to start monitoring":"Inactive · Fixed rates";
      if(rows.length||$("wmStatus").textContent!==status)clear(status);
      return;
    }
    if($("wmBody").hidden){epoch++;if($("wmStatus").textContent!=="Paused")clear("Paused");return;}
    if($("monitor").hidden||document.hidden){epoch++;return;}
    const st=window.AFQ_STATUS,shaping=st?.recognizer?.shaping,ar=shaping?.autorate;
    if(!(Date.now()-window.AFQ_STATUS_AT<15000)){epoch++;clear("Waiting for router status");return;}
    if(!ar?.running||ar.fallback){
      const idle=shaping?.on===false&&st?.configured?.when==="active"&&st?.enabled!==false;
      epoch++;clear(ar?.fallback?"Fallback · fixed rates":idle?"Waiting for FlowSense":"Waiting for adaptive shaping");return;
    }
    if(busy)return;
    busy=true;const ticket=epoch;
    try{
      const data=await AFQ.ubus("adaptive_history",{pid,since},"anyflowqos",AbortSignal.timeout(4500));
      if(ticket!==epoch)return;
      if(!Array.isArray(data.rows)||!Number.isFinite(data.now))throw Error();
      if(!data.pid){clear("Waiting for controller");return;}
      if(data.pid!==pid||data.now<since){rows=[];focus=null;}
      since=data.now;pid=data.pid;
      rows=rows.concat(data.rows).filter(r=>r[1]>=(since-60)*1000&&r[1]<since*1000);
      render();
    }catch{if(ticket===epoch)clear("Probe history unavailable");}finally{busy=false;}
  }
  toggle.onclick=()=>{
    const hidden=$("wmBody").hidden=!$("wmBody").hidden;
    toggle.textContent=hidden?"Show graph":"Hide graph";toggle.setAttribute("aria-expanded",String(!hidden));
    try{localStorage.setItem(preference,hidden?"1":"0")}catch{}
    if(hidden){open=-1;clear("Paused");canvas.width=canvas.height=0;}
    resume();
  };
  canvas.onpointermove=canvas.onpointerdown=e=>{
    const [a,b]=bounds();focus=since*1000-60000*(b-e.offsetX)/(b-a);draw();
  };
  canvas.onpointerleave=canvas.onblur=()=>{focus=null;draw();};
  canvas.onkeydown=e=>{
    if(e.key==="Escape"){focus=null;draw();return;}
    if(!rows.length||!["ArrowLeft","ArrowRight"].includes(e.key))return;
    e.preventDefault();let j=rows.findIndex(r=>r[1]>=focus);
    if(focus===null||j<0)j=rows.length-1;else j+=e.key==="ArrowLeft"?-1:1;
    focus=rows[Math.max(0,Math.min(rows.length-1,j))][1];draw();
  };
  new ResizeObserver(draw).observe(canvas);
  let timer;
  function resume(){
    clearInterval(timer);
    refresh();
    if(!document.hidden&&!$("monitor").hidden&&!$("wmBody").hidden)timer=setInterval(refresh,1000);
  }
  document.addEventListener("viewchange",resume);document.addEventListener("visibilitychange",resume);
  document.addEventListener("routerstatus",()=>{
    const wanted=state.wan?.mode==="adaptive"&&["down","up"].some(d=>state.wan["shape_"+d]!==false&&state.wan.adaptive?.[d]?.enabled);
    if(wanted===toggle.hidden)resume();
  });
  window.addEventListener("pagehide",()=>{clearInterval(timer);epoch++});
  window.addEventListener("pageshow",resume);
  resume();
})();

// Each open console tab renews only the charts that are switched on. Background
// tabs collect on the router and fetch the small ring when the monitor returns.
;(()=>{
  if(!window.AFQ?.router)return;
  const viewer=crypto.randomUUID(), el=id=>document.getElementById(id);
  let timer,closed=false,last=0,seq=0;
  function mask(){
    return (el("metricTrendToggle")?.getAttribute("aria-pressed")==="true"?1:0)|
      (el("historyBody")&&!el("historyBody").hidden?2:0)|
      (state.wan?.mode==="adaptive"&&el("wanMonitor")&&!el("wanMonitor").hidden&&
       el("wmBody")&&!el("wmBody").hidden?4:0);
  }
  function renew(read=false){
    clearTimeout(timer);
    const graphs=closed?0:mask(),ticket=++seq;
    if(!graphs&&!last)return;
    last=graphs;
    const visible=!document.hidden&&!el("monitor").hidden;
    AFQ.ubus("history",{viewer,graphs,background:document.hidden,read:!!(read&&visible&&(graphs&1))},"anyflowqos",AbortSignal.timeout(8000))
      .then(data=>{
        if(ticket===seq&&data?.mini&&visible&&(mask()&1))window.afqRestoreMini?.(data);
      }).catch(()=>{});
    if(graphs)timer=setTimeout(renew,document.hidden?25000:12000);
  }
  const resume=()=>renew(true);
  document.addEventListener("visibilitychange",resume);
  document.addEventListener("viewchange",resume);
  window.addEventListener("pagehide",()=>{closed=true;renew()});
  window.addEventListener("pageshow",()=>{closed=false;resume()});
  const observer=new MutationObserver(()=>{if(mask()!==last)resume()});
  for(const id of ["metricTrendToggle","historyBody","wanMonitor","wmBody"])
    if(el(id))observer.observe(el(id),{attributes:true,attributeFilter:["hidden","aria-pressed"]});
  resume();
})();
