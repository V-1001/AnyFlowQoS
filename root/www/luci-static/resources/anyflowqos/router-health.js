"use strict";
// Health tab: how the router itself is doing. Live readings from rpcd (anyflowqos.health) every 2 s while the tab is
// open, plus an optional 30-minute recording kept in router RAM only (anyflowqos.health_record).
(function(){
  const box=$("health");
  if(!box)return;
  if(!AFQ.router || !AFQ.ubus){
    box.innerHTML='<div class="heading"><div><h1>Health</h1><p>Router health is shown on the router page in LuCI (Network › AnyFlowQoS).</p></div></div>';
    return;
  }
  const esc=escapeText;
  const tabWarning=document.createElement("span");
  tabWarning.hidden=true;
  tabWarning.textContent=" ⚠️";
  tabWarning.setAttribute("role","img");
  tabWarning.setAttribute("aria-label","Recent problems");
  tabWarning.title="Recent problems in the selected retention period";
  document.querySelector('[data-view="health"]').append(tabWarning);
  let clearedAt=0, clearing=false;
  function updateTabWarning(){
    const st=window.AFQ_STATUS;
    if(st && (st.health_cleared || 0)>=clearedAt)tabWarning.hidden=!st.recent_problem;
  }
  document.addEventListener("routerstatus",updateTabWarning);
  updateTabWarning();
  box.innerHTML='<div class="heading"><div><h1>Health</h1><p>Live router readings · Refreshes every 2 seconds</p></div></div>'+
    '<p class="health-switch"><label><input type="checkbox" id="healthOn"> <span class="label-tip float-tip" tabindex="0" data-tip="Turn Health off on weaker routers that need every bit of memory and CPU. Off: the router takes no readings and keeps no recording at all, and this page stays empty. Turn it back on any time.">Health monitoring</span></label> <label class="health-every">Check every <select id="healthEvery"><option value="2">2 seconds</option><option value="5">5 seconds</option><option value="10">10 seconds</option></select></label> <span class="tip float-tip" tabindex="0" role="note" aria-label="check interval help" data-tip="How often the router checks its own CPU, memory and temperature. Each check averages the CPU over the time since the last one, so shorter checks catch shorter spikes. 2 s (default): catches a core hitting 100% for just a couple of seconds, for example at the start of a big download. 5 s: catches spikes of about 5 seconds or more; a 2-second spike averages out below the alarm line. 10 s: only longer problems. Each check reads two small system files and adds almost no CPU load (about 1 ms on an x86 router, a few ms on a 4-core ARM router like a GL.iNet Flint 2). Choose 5 or 10 s only on very slow routers, or turn Health monitoring off.">?</span> <label class="health-every">Keep problems for <select id="healthKeep"><option value="1">1 hour</option><option value="6">6 hours</option><option value="12">12 hours</option><option value="24">24 hours</option></select></label> <span class="tip float-tip" tabindex="0" role="note" aria-label="keep time help" data-tip="How long the router keeps problems it found. Only problems are kept, never the quiet periods, so even 24 hours usually takes just a few KB of router memory (at most 200 problems, about 100 KB). Use a longer time to leave it running and look back later, for example over half a day. Kept in memory only: a reboot clears it.">?</span>  <small id="healthOnSave" role="status" class="save-state"></small></p>'+
    '<p id="healthOff" class="muted" hidden>Health monitoring is off. The router takes no readings and keeps no recording.</p><div id="healthBody">'+
    // 0.9.64.97: the problems behind the tab's ⚠, up front (the list itself sits below the CPU, memory and temperature cards).
    '<p id="healthAlert" class="health-alert" role="status" hidden style="margin:0 0 12px;padding:8px 12px;border:1px solid rgba(230,170,40,.55);border-radius:8px;background:rgba(230,170,40,.1)"></p>'+
    '<article class="setting health-card" id="healthContext"></article>'+
    '<article class="setting health-card"><h3 class="sub-head">CPU <span class="tip float-tip" tabindex="0" role="note" aria-label="CPU help" data-tip="Busy: how much of each core is in use. Interrupt time includes hardware interrupts and softirqs from networking and other system work. It is part of the busy time.">?</span></h3><div id="healthCpu" class="health-cpu"></div></article>'+
    '<div class="health-row"><article class="setting health-card"><h3 class="sub-head">Memory</h3><div id="healthMem"></div></article>'+
    '<article class="setting health-card"><h3 class="sub-head">Temperatures</h3><div id="healthTemps"></div></article></div>'+
    '<article class="setting health-card" id="healthRecent"><h3 class="sub-head">Recent problems <small class="muted" id="healthKeepLabel">· last hour</small> <span class="tip float-tip" tabindex="0" role="note" aria-label="recent problems help" data-tip="Always on while Health monitoring is on. The router checks itself at the interval you choose above (every 2 seconds by default) and keeps only notable events for the time you choose (1 hour by default): a very busy CPU core, high network processing, low memory or high temperature. CPU alerts from the same owner sync are grouped across cores when the gap is 10 seconds or less. Other CPU alerts on the same core within 10 seconds are labeled nearby. Each alert keeps its own timing. Expand a group for individual readings. A short spike is a burst; 30 seconds or more is sustained. Each event shows which core or sensor, when it started and recovered, and what was happening (internet traffic, shaping, and the busiest connections).">?</span> <button type="button" id="clearHealthEvents" disabled>Clear recent problems</button></h3><small id="healthClearNote" role="status"></small><div id="healthEvents"></div></article>'+
    '<article class="setting health-card" id="healthRecord"><h3 class="sub-head">Recording <span class="tip float-tip" tabindex="0" role="note" aria-label="recording help" data-tip="Optional, for troubleshooting. Keeps one reading every 10 seconds (CPU, network processing, memory, temperature, traffic and shaping) for 10 minutes, 30 minutes or 1 hour, not just the problems. Kept in the router&#39;s memory only: nothing is written to storage, and a reboot clears it.">?</span></h3>'+
    '<p><button type="button" id="healthRec10" data-min="10">Record 10 minutes</button> <button type="button" id="healthRec30" data-min="30">Record 30 minutes</button> <button type="button" id="healthRec60" data-min="60">Record 1 hour</button> <button type="button" id="healthRecStop" hidden>Stop recording</button> <small id="healthRecState" class="muted"></small> <small id="healthRecSave" role="status"></small></p></article></div>';
  let timer=null, busy=false, last=null, wanPrev=null;
  const pct=v=>v==null?"–":(Math.round(v*10)/10)+"%";
  const bar=(v,warn)=>'<span class="health-bar'+(v>=warn?' hot':'')+'"><span style="width:'+Math.max(0,Math.min(100,v || 0))+'%"></span></span>';
  const clock=t=>new Date(t*1000).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit",second:"2-digit"});
  const span=s=>s<90?Math.round(s)+" s":Math.round(s/60)+" min";
  function context(){
    // Internet traffic from the WAN byte counters in the router status (two reads, ~2 s apart).
    const st=window.AFQ_STATUS, w=st?.wan, now=Date.now();
    let rate="–";
    if(w && w.rx_bytes!=null){
      if(wanPrev && now>wanPrev.at){const s=(now-wanPrev.at)/1000;rate="↓ "+formatRate(Math.max(0,w.rx_bytes-wanPrev.rx)*8/s/1000)+" · ↑ "+formatRate(Math.max(0,w.tx_bytes-wanPrev.tx)*8/s/1000);}
      if(!wanPrev || w.rx_bytes!==wanPrev.rx)wanPrev={at:now,rx:w.rx_bytes,tx:w.tx_bytes};
    }
    if(rate==="–" && window.routerWan)rate="↓ "+formatRate(routerWan.downKbps)+" · ↑ "+formatRate(routerWan.upKbps);
    const shaping=$("cap")?.textContent.replace("?","").trim() || "–";
    $("healthContext").innerHTML='<div><small>WAN shaping</small><b>'+esc(shaping)+'</b></div><div><small>Internet traffic</small><b>'+esc(rate).replace(/([↓↑]) ([^·]+)/g,(text,arrow)=>'<span data-afq-direction="'+(arrow==="↓"?"down":"up")+'">'+text+'</span>')+
      '</b></div><button type="button" class="profile-link" data-goto="tierCard">See CAKE tier use</button>';
  }
  function healthAlert(h){
    const el=$("healthAlert");
    if(!el)return;
    const ev=h.enabled===false?[]:(h.events || []);
    el.hidden=!ev.length;
    if(!ev.length){el.textContent="";return;}
    const kinds=new Map();
    for(const e of ev){const k=e.text || e.kind;kinds.set(k,(kinds.get(k) || 0)+1);}
    const bursts=ev.filter(e=>e.sustained===false).length;
    const what=[...kinds].map(([t,n])=>esc(t)+(n>1?" ("+n+"×)":"")).join(" · ");
    el.innerHTML="⚠ <b>"+ev.length+" recent problem"+(ev.length===1?"":"s")+"</b> "+esc($("healthKeepLabel").textContent.replace(/^·\s*/,"in the "))+": "+what+
      (bursts===ev.length?' <span class="muted">· all short bursts</span>':bursts?' <span class="muted">· '+bursts+' short bursts</span>':"")+
      ' · <button type="button" class="profile-link" id="healthAlertGo">See recent problems</button>';
    $("healthAlertGo").onclick=()=>$("healthRecent")?.scrollIntoView({behavior:"smooth",block:"start"});
  }
  let savingHealth=false;
  function lockHealthSettings(saving){
    savingHealth=saving;
    $("healthOn").disabled=saving;
    const off=saving || !$("healthOn").checked;
    $("healthEvery").disabled=$("healthKeep").disabled=off;
  }
  function showOn(on){$("healthOn").checked=on;$("healthBody").hidden=!on;$("healthOff").hidden=on;$("healthEvery").disabled=!on;$("healthKeep").disabled=!on;}
  // Live tab only. Count observations, since intervals can vary between readers.
  let samples=[],receivePorts=null;
  function labelPorts(){
    for(const cell of box.querySelectorAll("[data-receive-cpu]")){
      const ports=receivePorts?.get(Number(cell.dataset.receiveCpu));
      cell.replaceChildren();
      if(!ports?.length){
        cell.textContent=receivePorts?"—":"…";
        cell.title=receivePorts?"No active receive port":"Port assignments unavailable";
        continue;
      }
      cell.removeAttribute("title");
      for(const p of ports){
        const badge=document.createElement("small");
        badge.className="health-port";
        badge.textContent=p.name+(p.effective==="mixed"?"*":"");
        badge.title=(p.role==="wan"?"WAN":"LAN")+(p.effective==="mixed"?" · varies by receive queue":"");
        cell.append(badge);
      }
    }
    const note=$("healthPortNote");
    if(note)note.textContent=receivePorts?"Active receive ports only. CPUs can also run other work."+
      ([...receivePorts.values()].some(ports=>ports.some(p=>p.effective==="mixed"))?" * Varies by receive queue.":""):"Receive port assignments unavailable.";
  }
  box.addEventListener("afq-receive-ports",({detail:ports})=>{
    receivePorts=Array.isArray(ports)?new Map():null;
    for(const port of ports||[]){
      if(!port.up||port.effective==="off"||!Array.isArray(port.used))continue;
      for(const id of new Set(port.used)){
        if(!receivePorts.has(id))receivePorts.set(id,[]);
        receivePorts.get(id).push(port);
      }
    }
    labelPorts();
  });
  const metric=(value,warn)=>'<span class="health-metric">'+bar(value,warn)+'<span>'+pct(value)+'</span></span>';
  function saturation(h){
    const t=h.time;
    if(!Number.isFinite(t))return "";
    const last=samples.at(-1);
    if(last&&(last.cpu.length!==h.cpu.length||t<last.time||t-last.time>6))samples=[];
    samples=samples.filter(s=>s.time>t-60&&s.time<t);
    samples.push({time:t,cpu:h.cpu});
    const stats=h.cpu.map((_,id)=>{
      const rows=samples.map(s=>s.cpu[id]).filter(c=>Number.isFinite(c.busy));
      const hot=rows.filter(c=>c.busy>=95);
      return {id,n:rows.length,high:rows.filter(c=>c.busy>=85).length,hot:hot.length,
        irq:hot.filter(c=>c.net>=50).length,peak:Math.max(...rows.map(c=>c.busy)),
        avg:rows.reduce((n,c)=>n+c.busy,0)/rows.length};
    }).filter(c=>c.n);
    box.dispatchEvent(new CustomEvent("afq-cpu-window",{detail:stats}));
    if(!stats.length)return "<p>Waiting for CPU readings…</p>";
    const worst=[...stats].sort((a,b)=>b.hot-a.hot||b.peak-a.peak||b.avg-a.avg)[0];
    const title=worst.hot?"CPU "+worst.id+" near saturation in "+worst.hot+" of "+worst.n+" readings":
      "Highest peak · CPU "+worst.id+" at "+pct(worst.peak);
    const ports=receivePorts?.get(worst.id)||[];
    const hint=worst.irq>=3 && worst.n>=5 && ports.length?
      " High interrupt time on a CPU receiving traffic from "+ports.map(p=>esc(p.name)).join(", ")+
      ". Measure interrupts under the same load. If it repeats, try another receive CPU and retest latency and speed.":
      worst.irq?" Interrupt time reached 50% in "+worst.irq+" of those readings.":"";
    return '<p><b>'+title+'</b>'+hint+'</p><details id="cpuWindow"'+($("cpuWindow")?.open?' open':'')+
      '><summary>CPU history · last minute in this tab</summary><p class="muted">Counts show busy readings at or above each threshold. Interrupt time includes non-network work.</p>'+
      '<div class="cpu-stats"><b>CPU</b><b>Mean</b><b>Peak</b><b>≥85%</b><b>≥95%</b>'+
      stats.map(c=>'<b>'+c.id+'</b><span>'+pct(c.avg)+'</span><span>'+pct(c.peak)+'</span><span>'+c.high+'/'+c.n+'</span><span>'+c.hot+'/'+c.n+'</span>').join("")+'</div></details>';
  }
  function render(h){
    if(clearing || (h.enabled!==false && (h.health_cleared || 0)<clearedAt))return;
    last=h;
    clearedAt=Math.max(clearedAt,h.health_cleared || 0);
    tabWarning.hidden=h.enabled===false || !h.events?.length;
    healthAlert(h);
    $("clearHealthEvents").disabled=tabWarning.hidden;
    if(!savingHealth)showOn(h.enabled!==false);
    if(h.enabled===false){samples=[];box.dispatchEvent(new CustomEvent("afq-cpu-window",{detail:[]}));$("healthCpu").replaceChildren();return;}
    if(h.events?.length && $("healthClearNote").textContent==="Recent problems cleared.")$("healthClearNote").textContent="";
    context();
    const focusedHistory=document.activeElement?.closest("#cpuWindow");
    $("healthCpu").innerHTML='<div class="health-cpu-head"><span>CPU</span><span>Receive ports</span><span>Busy</span><span>Interrupt time</span></div>'+
      h.cpu.map((c,i)=>'<div class="health-cpu-row"><b>'+i+'</b><span data-receive-cpu="'+i+'"></span>'+metric(c.busy,85)+metric(c.net,50)+'</div>').join("")+
      '<small class="muted" id="healthPortNote"></small>'+saturation(h);
    labelPorts();
    if(focusedHistory)$("cpuWindow")?.querySelector("summary").focus({preventScroll:true});
    const m=h.memory, gb=kb=>(kb/1048576).toFixed(1)+" GB", free=m.total_kb?100*m.available_kb/m.total_kb:0;
    $("healthMem").innerHTML='<p><b>'+gb(m.available_kb)+'</b> available of '+gb(m.total_kb)+' ('+Math.round(free)+'%)</p>'+bar(100-free,90)+
      '<p class="muted">AnyFlowQoS uses '+(h.process_kb/1024).toFixed(1)+' MB.</p>';
    // Fixed order (by sensor, then name with numbers in order: Core 2 before Core 10) so nothing jumps around as values change.
    const temps=[...h.temps].sort((a,b)=>a.sensor.localeCompare(b.sensor)||a.label.localeCompare(b.label,undefined,{numeric:true}));
    $("healthTemps").innerHTML=temps.length?'<ul class="health-temps">'+temps.map(t=>'<li'+(t.c>=85?' class="hot"':'')+'><span>'+esc(t.label)+(t.label!==t.sensor?' <small class="muted">'+esc(t.sensor)+'</small>':'')+'</span><b>'+t.c.toFixed(1)+' °C</b></li>').join("")+'</ul>':
      '<p class="muted">This router exposes no temperature sensors.</p>';
    const rec=h.recording || {}, log=rec.log;
    $("healthRec10").hidden=$("healthRec30").hidden=$("healthRec60").hidden=!!rec.on;$("healthRecStop").hidden=!rec.on;
    $("healthRecState").textContent=rec.on?"Recording · "+Math.ceil(rec.remaining/60)+" min left · "+(log?.points?.length || 0)+" checks so far":
      log?.points?.length?"Last recording: "+log.points.length+" checks, started "+clock(log.started):"Record a timeline to compare traffic, CPU load, memory and temperatures.";
    renderEvents(h.events || []);
  }

  function groupEvents(events){
    const groups=[], latest=new Map();
    for(const event of [...events].sort((a,b)=>a.start-b.start)){
      const key=JSON.stringify([event.kind,event.ownerSync || "",event.kind==="cpu" && event.ownerSync?"":event.where]);
      let group=latest.get(key);
      const previous=group?.at(-1);
      if(event.kind!=="cpu" || !previous?.end || event.start-previous.end>10){
        group=[];
        groups.push(group);
        latest.set(key,group);
      }
      group.push(event);
    }
    return groups.sort((a,b)=>b.at(-1).start-a.at(-1).start);
  }

  let previousEvents="";
  function renderEvents(events){
    const label=$("healthKeepLabel").textContent, signature=JSON.stringify([label,events]);
    if(previousEvents===signature)return;
    previousEvents=signature;
    const panel=$("healthEvents");
    const expanded=new Set(Array.from(panel.querySelectorAll("details[open]"),d=>d.dataset.group));
    const focusKey=document.activeElement?.closest("#healthEvents summary")?.parentElement.dataset.group;
    const groups=groupEvents(events);
    panel.innerHTML=groups.length?'<ul class="health-events">'+groups.map(group=>{
      if(group.length===1)return eventRow(group[0]);
      const first=group[0],last=group.at(-1),peak=group.reduce((a,e)=>first.kind==="mem"?Math.min(a,e.peak):Math.max(a,e.peak),first.peak);
      const key=esc(first.kind+"-"+first.start);
      const where=[...new Set(group.map(e=>e.where).filter(Boolean))].join(", ");
      return '<li><details data-group="'+key+'"'+(expanded.has(key)?' open':'')+'><summary><b>'+(first.ownerSync?'CPU activity during owner sync':'Nearby CPU alerts')+'</b> · '+(where?esc(where)+' · ':'')+
        clock(first.start)+(last.end?' – '+clock(last.end):' · still going')+' · '+(first.kind==="mem"?'lowest ':'peak ')+peak+(first.kind==="temp"?' °C':'%')+
        ' · '+group.length+' alerts'+'</summary><ul>'+group.map(eventRow).join("")+'</ul></details></li>';
    }).join("")+'</ul>':'<p class="muted">No problems '+esc(label.replace(/^· /,"in the "))+'.</p>';
    if(focusKey)panel.querySelector('details[data-group="'+CSS.escape(focusKey)+'"] > summary')?.focus({preventScroll:true});
  }
  function eventRow(e){
      const unit=e.kind==="temp"?" °C":"%", peak=(e.kind==="mem"?"lowest ":"peak ")+e.peak+unit;
      const kind=e.sustained===false?'<span class="health-tag">burst</span>':'<span class="health-tag sustained">sustained</span>';
      const when=clock(e.start)+(e.end?' – '+clock(e.end)+' ('+span(e.end-e.start)+')':' · still going');
      const c=e.ctx || {}, w=c.wan?'<span data-afq-direction="down">↓ '+esc(String(c.wan[0]))+'</span> · <span data-afq-direction="up">↑ '+esc(String(c.wan[1]))+' Mbps</span>':'';
      const trafficRate=x=>x.kbps!=null?(x.kbps<1?"&lt;1 kbps":esc(formatRate(x.kbps))):x.mbps===0?"&lt;0.1 Mbps":esc(x.mbps+" Mbps");
      const top=(c.top || []).map(x=>esc(x.device)+' → '+esc(x.app || x.remote)+' <small class="muted">'+esc(x.remote)+' '+esc(x.proto)+'</small> '+trafficRate(x)).join('<br>');
      const during=[e.ownerSync?"owner database sync":"",w?'Internet '+w:'',c.shaping!=null?'shaping '+(c.shaping?'on':'off'):''].filter(Boolean).join(' · ');
      const advice=telltale(e);
      return '<li class="'+(e.end?'':'open')+'">'+kind+' <b>'+esc(e.text)+'</b>'+(e.where?' ('+esc(e.where)+')':'')+' · '+when+' · '+peak+(e.cores>1?' · '+e.cores+' of '+e.ncores+' cores':'')+
        (advice?'<div class="health-advice">💡 '+esc(advice)+'</div>':'')+
        ((during || top)?'<div class="health-ctx">'+(during?'During this: '+during:'')+(top?'<div>Highest LAN traffic at the start of this alert:<br>'+top+'</div>':'')+'</div>':'')+'</li>';
  }
  // Tell-tales: plain-language hints when an event matches a known pattern. Only shown for sustained CPU/network events.
  function telltale(e){
    if(e.kind==="cpu" && e.ownerSync)return "An owner database sync overlapped this alert. Health records total core usage, so the sync’s share is unknown.";
    if(!e.sustained || (e.kind!=="cpu" && e.kind!=="net"))return "";
    const c=e.ctx || {}, down=c.wan?.[0] || 0, up=c.wan?.[1] || 0, fast=Math.max(down,up), single=e.cores===1 && e.ncores>1;
    if(single && c.shaping && fast>=200)return "One CPU stayed busy while shaping about "+Math.round(fast)+" Mbps. If it repeats, lower the shaping rate slightly and retest latency and speed. Restore the previous rate if that doesn’t help.";
    if(single && fast>=200)return "One core was busy during about "+Math.round(fast)+" Mbps of traffic with shaping off. Check interrupt time on that core during a repeat test.";
    if(fast>=200)return "Several cores were busy during about "+Math.round(fast)+" Mbps of traffic. The router is working hard but spreading the load.";
    return "WAN traffic was low. Health did not measure which process used this core.";
  }
  async function poll(){
    if(busy || box.hidden || document.hidden)return;
    busy=true;
    try{const h=await AFQ.ubus("health");if(h && h.enabled===false){render(h);busy=false;return;}if(!h || !Array.isArray(h.cpu))throw Error(h?.error || "no readings");render(h);}catch(e){samples=[];box.dispatchEvent(new CustomEvent("afq-cpu-window",{detail:[]}));$("healthCpu").textContent="Health readings unavailable: "+e.message;}
    busy=false;
  }
  $("clearHealthEvents").onclick=async()=>{
    if(clearing || !window.confirm("Clear the recent problems log for everyone viewing this router?"))return;
    const button=$("clearHealthEvents"),note=$("healthClearNote");
    clearing=true;button.disabled=true;note.textContent="Clearing…";
    try{
      const result=await AFQ.ubus("health_clear");
      if(!result?.ok)throw Error(result?.error || "Router did not confirm");
      clearedAt=result.cleared;tabWarning.hidden=true;if($("healthAlert"))$("healthAlert").hidden=true;
      renderEvents([]);note.textContent="Recent problems cleared.";
    }catch(e){
      button.disabled=false;note.textContent="Could not clear recent problems: "+(e.message || e);
    }finally{clearing=false;}
  };
  const recordButtons=["healthRec10","healthRec30","healthRec60","healthRecStop"].map($);
  for(const button of recordButtons)button.addEventListener("click",async()=>{
    const on=button.id!=="healthRecStop", note=$("healthRecSave");
    for(const control of recordButtons)control.disabled=true;
    note.textContent=on?"Starting recording…":"Stopping recording…";
    try{
      const result=await AFQ.ubus("health_record",on?{on,minutes:Number(button.dataset.min)}:{on});
      if(!result?.ok)throw Error(result?.error || "Router did not confirm the change");
      note.textContent="";
    }catch(err){note.textContent="Recording not changed: "+err.message;}
    await poll();
    for(const control of recordButtons)control.disabled=false;
  });
  $("healthOn").onchange=async e=>{
    const on=e.target.checked;lockHealthSettings(true);$("healthOnSave").textContent="Saving…";
    try{
      const r=await (await fetch("http://127.0.0.1:8798/config",{method:"POST",body:JSON.stringify({global:{health:on}}),signal:AbortSignal.timeout(30000)})).json();
      if(!r.ok)throw Error(r.error || "router refused it");
      $("healthOnSave").textContent="✓ Saved · Health monitoring "+(on?"on":"off");showOn(on);
    }catch(err){e.target.checked=!on;$("healthOnSave").textContent="Not saved: "+err.message;}
    lockHealthSettings(false);poll();
  };
  // Check interval (global.health_interval): read once from the router, saved as soon as it is changed.
  // 0.9.64.75: remember what the router has, so a refused change puts the list back (before, it kept the refused value).
  let routerEvery=$("healthEvery").value, routerKeep=$("healthKeep").value;
  (async()=>{try{const r=await (await fetch("http://127.0.0.1:8798/config",{signal:AbortSignal.timeout(20000)})).json();
    if([2,5,10].includes(r?.global?.health_interval))$("healthEvery").value=routerEvery=String(r.global.health_interval);
    if([1,6,12,24].includes(r?.global?.health_keep))$("healthKeep").value=routerKeep=String(r.global.health_keep);keepLabel();}catch{}})();
  function keepLabel(){const h=Number($("healthKeep").value);$("healthKeepLabel").textContent="· last "+(h===1?"hour":h+" hours");}
  $("healthKeep").onchange=async e=>{
    const v=Number(e.target.value);lockHealthSettings(true);$("healthOnSave").textContent="Saving…";
    try{
      const r=await (await fetch("http://127.0.0.1:8798/config",{method:"POST",body:JSON.stringify({global:{health_keep:v}}),signal:AbortSignal.timeout(30000)})).json();
      if(!r.ok)throw Error(r.error || "router refused it");
      $("healthOnSave").textContent="✓ Saved · keeps problems for "+(v===1?"1 hour":v+" hours");keepLabel();routerKeep=String(v);
    }catch(err){$("healthOnSave").textContent="Not saved: "+err.message;e.target.value=routerKeep;keepLabel();}
    lockHealthSettings(false);
  };
  $("healthEvery").onchange=async e=>{
    const v=Number(e.target.value);lockHealthSettings(true);$("healthOnSave").textContent="Saving…";
    try{
      const r=await (await fetch("http://127.0.0.1:8798/config",{method:"POST",body:JSON.stringify({global:{health_interval:v}}),signal:AbortSignal.timeout(30000)})).json();
      if(!r.ok)throw Error(r.error || "router refused it");
      $("healthOnSave").textContent="✓ Saved · checks every "+v+" seconds";routerEvery=String(v);
    }catch(err){$("healthOnSave").textContent="Not saved: "+err.message;e.target.value=routerEvery;}
    lockHealthSettings(false);
  };
  function start(){clearInterval(timer);timer=null;if(!box.hidden && !document.hidden){poll();timer=setInterval(poll,2000);}}
  document.addEventListener("viewchange",start);document.addEventListener("visibilitychange",start);
  // The Health tab and the "Router health" link on the WAN shaping card are shown on the router page.
  document.querySelector('[data-view="health"]')?.removeAttribute("hidden");
})();
