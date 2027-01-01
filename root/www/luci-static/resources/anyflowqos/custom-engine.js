// Custom shaping engine.
// Adds a fourth engine choice, "Custom", for people who want to pick the lane scheduler (HFSC or HTB) and the queue
// inside each lane (fq_codel, CAKE unlimited as a leaf, or FIFO for the two low latency lanes). The three presets stay
// first for most users. A hardware check reads what the router reports (CPU, cores, RAM, current load) and says whether
// the combination suits it, with the trade-offs in plain words and the numbers behind them collapsed.
// Saved by app.js (readWanEditor/saveRouterWan) as engine=custom, custom_sched=hfsc|htb,
// custom_q_game|voice|video|be|bulk=fq_codel|cake|fifo. Design: docs/custom-engine-design.md.
(function(){
  if(window.AFQ_CUSTOM_ENGINE_LOADED)return; window.AFQ_CUSTOM_ENGINE_LOADED=true;
  const $=id=>document.getElementById(id);
  const LANES=[
    {key:"game",label:"Low latency (Games)",low:true},
    {key:"voice",label:"Low latency (Voice)",low:true},
    {key:"video",label:"Video"},
    {key:"buffer",label:"Buffered video (AF31)"},
    {key:"be",label:"Best effort"},
    {key:"bulk",label:"Bulk"}];
  const QUEUES={fq_codel:"fq_codel",cake:"CAKE",fifo:"FIFO"};
  const PRESETS={
    hybrid:{name:"Like Hybrid",sched:"hfsc",q:{game:"fq_codel",voice:"fq_codel",video:"cake",be:"cake",bulk:"fq_codel"}},
    cakeRest:{name:"HFSC lanes + CAKE for the rest",sched:"hfsc",q:{game:"fq_codel",voice:"fq_codel",video:"cake",be:"cake",bulk:"cake"}},
    fqRest:{name:"HFSC lanes + fq_codel for the rest",sched:"hfsc",q:{game:"fq_codel",voice:"fq_codel",video:"fq_codel",be:"fq_codel",bulk:"fq_codel"}},
    light:{name:"Lightest",sched:"htb",q:{game:"fq_codel",voice:"fq_codel",video:"fq_codel",be:"fq_codel",bulk:"fq_codel"}}};
  for(const preset of Object.values(PRESETS))preset.q.buffer="fq_codel";
  const defaults={game:true,voice:true,video:true,buffer:false,bulk:true};
  const lanesOn=c=>({...defaults,...c?.on});
  const custom={sched:"hfsc",q:{...PRESETS.hybrid.q},on:{...defaults}};
  const copyFrom=c=>{ if(!c)return; custom.on=lanesOn(c); custom.sched=c.sched==="htb"?"htb":"hfsc"; custom.q={...PRESETS.hybrid.q,...(c.q || {})}; };
  // 0.9.64.72: app.js keeps the settings in a top-level `let state` (a script global, not window.state), so read it
  // by name. Before, the Custom dropdowns started from Hybrid's mix instead of the saved Custom choices.
  const pageWan=()=>(typeof state!=="undefined"?state:window.state)?.wan;
  copyFrom(pageWan()?.custom);
  let hw=null;
  // 0.9.64.99: "Your own mix": the last mix you set by hand that is none of the presets. Kept in the page state
  // (state.customOwn), which the Flow library sync saves on the router, so it survives reloads and other browsers.
  // Before you change anything, a saved Custom engine that matches no preset counts as your own mix.
  const LANE_KEYS=["game","voice","video","buffer","be","bulk"];
  const pageState=()=>typeof state!=="undefined"?state:window.state;
  const sameMix=(a,b)=>!!(a && b && a.sched===b.sched && LANE_KEYS.every(k=>(a.q?.[k]??PRESETS.hybrid.q[k])===(b.q?.[k]??PRESETS.hybrid.q[k]) && lanesOn(a)[k]===lanesOn(b)[k]));
  const presetOf=c=>Object.keys(PRESETS).find(k=>sameMix(PRESETS[k],c));
  function ownMix(){
    const o=pageState()?.customOwn;
    if(o && o.q && !presetOf(o))return {sched:o.sched==="htb"?"htb":"hfsc",on:lanesOn(o),q:{...PRESETS.hybrid.q,...o.q}};
    const w=pageWan()?.custom;
    return w && w.q && !presetOf({sched:w.sched==="htb"?"htb":"hfsc",on:lanesOn(w),q:{...PRESETS.hybrid.q,...w.q}})?{sched:w.sched==="htb"?"htb":"hfsc",on:lanesOn(w),q:{...PRESETS.hybrid.q,...w.q}}:null;
  }
  // Only the validated WAN submission may replace the remembered mix.
  function ownPatch(wan){
    const mix=wan.custom;
    if(wan.engine!=="custom" || !mix || presetOf(mix) || sameMix(pageState()?.customOwn,mix))return {};
    return {customOwn:{sched:mix.sched,q:{...mix.q},on:{...mix.on}}};
  }
  function showOwn(){const b=panel.querySelector('.ce-preset[data-preset="own"]');if(b)b.hidden=!ownMix();}

  const style=document.createElement("style");style.textContent='.custom-engine{margin:.2rem 0 .2rem 1.6rem;padding:.6rem .8rem;border-left:3px solid var(--mint);border-radius:4px}\n.custom-engine .ce-start{margin:0 0 .5rem}\n.custom-engine .ce-preset{font-size:13px;padding:2px 8px;margin:0 4px 4px 0}\n.custom-engine .ce-grid{display:grid;grid-template-columns:max-content minmax(12rem,20rem);gap:.35rem .8rem;align-items:center;margin-bottom:.5rem}\n.custom-engine .ce-verdict{border:1px solid var(--line);border-radius:6px;padding:.45rem .7rem;margin:.4rem 0}\n.custom-engine .ce-verdict ul{margin:.3rem 0 .2rem 1.1rem;padding:0}.custom-engine .ce-verdict li{margin:.15rem 0;line-height:1.4;color:inherit}\n.custom-engine .ce-head{margin:0}.custom-engine .ce-head small{color:var(--muted);margin-left:.4rem}\n.custom-engine .ce-ok{border-color:#2e9e5b}.custom-engine .ce-ok .ce-head b{color:#2e9e5b}\n.custom-engine .ce-warn{border-color:#c98d10}.custom-engine .ce-warn .ce-head b{color:#c98d10}\n.custom-engine .ce-bad{border-color:#d9534f}.custom-engine .ce-bad .ce-head b{color:#d9534f}\n.custom-engine li.ce-l3::marker{color:#d9534f}.custom-engine li.ce-l2::marker{color:#c98d10}\n.custom-engine .ce-more{margin:.35rem 0}.custom-engine .ce-more summary{cursor:pointer;color:var(--muted)}\n.custom-engine .ce-more small{display:block;color:var(--muted);max-width:46rem}\n.custom-engine .ce-hw{border-collapse:collapse;margin:.3rem 0}.custom-engine .ce-hw th,.custom-engine .ce-hw td{border:0!important;padding:1px 14px 1px 0!important;line-height:1.5}.custom-engine .ce-hw th{text-align:left;font-weight:500;color:var(--muted)}';document.head.append(style);
  try{ENGINE_NAMES.custom="Custom";}catch{}
  // ---------- markup ----------
  const engineChoice=$("engineChoice"), hybridLabel=engineChoice?.querySelector('input[value="hybrid"]')?.closest("label");
  if(!engineChoice || !hybridLabel)return;
  const label=document.createElement("label"); label.className="rate-option";
  label.innerHTML='<input type="radio" name="enginePick" value="custom"> <span><strong>Custom</strong> <em class="rate-badge">advanced</em>'+
    '<small>Pick the lane scheduler and the queue inside each lane yourself, for example HFSC lanes for games and calls with CAKE for everything else. The router checks whether your choice suits its hardware.</small></span>';
  hybridLabel.after(label);
  // 0.9.64.72: app.js ticks the saved engine before this button exists, so tick Custom here when it is the saved engine.
  if(pageWan()?.engine==="custom")label.querySelector("input").checked=true;
  const panel=document.createElement("div"); panel.id="customEngine"; panel.className="custom-engine"; panel.hidden=true;
  const qSelect=(lane)=>'<select id="cq_'+lane.key+'" aria-label="Queue for '+lane.label+'">'+
    Object.entries(QUEUES).filter(([k])=>lane.low || k!=="fifo").map(([k,v])=>'<option value="'+k+'">'+v+'</option>').join("")+'</select>';
  panel.innerHTML=
    '<p class="ce-start">Start from: '+Object.entries(PRESETS).map(([k,p])=>'<button type="button" class="ce-preset" data-preset="'+k+'">'+p.name+'</button>').join(" ")+
      ' <button type="button" class="ce-preset" data-preset="own" hidden>Your own mix</button></p>'+
    '<div class="ce-grid">'+
      '<span>Lane scheduler</span><select id="cqSched" aria-label="Lane scheduler"><option value="hfsc">HFSC · tightest game latency</option><option value="htb">HTB · simpler, a little lighter</option></select>'+
      '<span>Games and Voice lanes</span><select id="cqLow" aria-label="Queue for the low latency lanes"><option value="fq_codel">fq_codel (recommended)</option><option value="fifo">FIFO · simplest</option><option value="cake">CAKE</option><option value="mixed" disabled>Mixed (see per lane)</option></select>'+
      '<span>Everything else</span><select id="cqRest" aria-label="Queue for Video, Best effort and Bulk"><option value="cake">CAKE · fair per device</option><option value="fq_codel">fq_codel · lighter</option><option value="mixed" disabled>Mixed (see per lane)</option></select>'+
    '</div>'+
    '<div id="ceVerdict" class="ce-verdict" role="status"></div>'+
    '<details class="ce-more"><summary>Queue for each lane</summary><div class="ce-grid ce-lanes">'+
      LANES.map(l=>'<span class="cq-name">'+l.label+'</span><span class="cq-controls">'+
        (l.key==="be"?'':('<input type="checkbox" id="cqOn_'+l.key+'" aria-label="Enable '+l.label+' lane"> '))+qSelect(l)+
        '<small id="cqFallback_'+l.key+'"></small></span>').join("")+
    '</div><small>Low latency lanes are where flow groups set to Gaming or Voice go. Best effort stays available for unmarked traffic and disabled lanes.</small></details>'+
    '<details class="ce-more" id="ceHw"><summary>Your router and how this was judged</summary><div id="ceHwBody">Reading the router…</div></details>';
  // The panel sits under the Custom choice; the lane sizes block (shared with Hybrid) follows it.
  label.after(panel);

  // ---------- hardware ----------
  // The router's own "hardware" method (processor, cores, clock, memory, which queue types it has); Health adds how
  // busy each core is right now. An older router without the method falls back to LuCI's system board / info.
  async function readHardware(){
    const out={system:"",model:"",arch:"",cores:0,ramMB:0,load:null,busiest:null,clockMHz:null,qdiscs:null};
    try{
      const x=await AFQ.ubus("hardware");
      Object.assign(out,{system:x.cpu||"",model:x.board||"",arch:x.arch||"",cores:x.cores||0,ramMB:x.ram_mb||0,
        load:Number.isFinite(x.load)?x.load:null,clockMHz:x.clock_mhz||null,qdiscs:x.qdiscs||null});
    }catch{
      try{const b=await AFQ.ubus("board",{},"system");out.system=b.system||"";out.model=b.model||"";}catch{}
      try{const i=await AFQ.ubus("info",{},"system");out.ramMB=Math.round((i.memory?.total||0)/1048576);out.load=i.load?i.load[0]/65536:null;}catch{}
    }
    try{const h=await AFQ.ubus("health");if(h.enabled && Array.isArray(h.cpu)){out.cores=out.cores||h.cpu.length;out.busiest=Math.max(...h.cpu.map(c=>c.busy||0));}}catch{}
    return out;
  }
  // A rough single-core budget for shaping one direction with HTB + fq_codel. Shaping runs on one core per direction,
  // so the core count helps less than the per-core speed. Estimates, not measurements.
  function tierOf(h){
    const s=(h.system+" "+h.model+" "+(h.arch||"")).toLowerCase();
    if(/intel|amd|x86|i686|celeron|pentium|ryzen|atom|xeon/.test(s))return {tier:"strong",name:"x86 PC-class CPU",budget:5000};
    if(/mips|mt7621|mt7628|ath79|qca95|ar71|ar93|rt3/.test(s))return {tier:"weak",name:"MIPS router CPU",budget:400};
    if(/a72|a73|a76|bcm2711|rk35|rk3399|ipq807|ipq95|ipq60/.test(s))return {tier:"mid",name:"ARM CPU (faster cores)",budget:2500};
    if((h.cores||0)>=4)return {tier:"mid",name:"ARM CPU (4 cores)",budget:1600};
    return {tier:"weak",name:"small ARM CPU",budget:600};
  }
  const COST={sched:{hfsc:1.15,htb:1},queue:{fq_codel:1,fifo:.8,cake:1.6}};

  // ---------- the check ----------
  function rateMbps(){
    const d=$("downKbps")?.valueAsNumber||state.wan.downKbps||0, u=$("upKbps")?.valueAsNumber||state.wan.upKbps||0;
    return {down:Math.round(d/1000),up:Math.round(u/1000),max:Math.round(Math.max(d,u)/1000)};
  }
  const roughly=m=>m>=2000?"over 2 Gbps":m>=1000?"about "+(Math.round(m/100)/10)+" Gbps":"about "+Math.round(m/50)*50+" Mbps";
  function estimate(mix){
    const t=hw?tierOf(hw):{tier:"unknown",name:"unknown CPU",budget:1600};
    // Bulk traffic lands in Video, Best effort or Bulk, so the heaviest of those queues sets the per-packet cost.
    const heavy=Math.max(...["video","buffer","be","bulk"].filter(k=>lanesOn(mix)[k]!==false).map(k=>COST.queue[mix.q[k]]));
    const capacity=Math.round(t.budget/(COST.sched[mix.sched]*heavy));
    return {t,capacity,use:rateMbps().max/capacity};
  }
  function judge(){
    const q=custom.q, rate=rateMbps(), notes=[];
    const {t,capacity,use}=estimate(custom);
    const active=LANES.filter(l=>custom.on[l.key]!==false), cakes=active.filter(l=>q[l.key]==="cake").length;
    const known=!!(hw && (hw.system || hw.arch || hw.cores));
    if(!known)notes.push({lvl:1,text:"The router's hardware could not be read, so there is no processor estimate. The Health page shows the real load."});
    else if(use>1.25)notes.push({lvl:3,cpu:true,text:"Probably too heavy for "+rate.max+" Mbps on this router: the estimate is "+roughly(capacity)+" per direction with this mix. Use fq_codel for everything else, or lower the shaping rate."});
    else if(use>.8)notes.push({lvl:2,cpu:true,text:"Close to this router's limit at "+rate.max+" Mbps (estimate "+roughly(capacity)+" per direction). Watch the busiest core on the Health page during a big download."});
    if(cakes===active.length && cakes>1)notes.push({lvl:t.tier==="strong"?1:2,text:"CAKE in every active lane means "+(cakes*2)+" CAKE queues across both directions. It works, but the low latency lanes gain nothing from CAKE over fq_codel."});
    else if(custom.on.game && q.game==="cake" || custom.on.voice && q.voice==="cake")notes.push({lvl:1,text:"CAKE in a low latency lane adds work for each small game or call packet with no real gain. fq_codel is the usual choice there."});
    if(hw && hw.ramMB && hw.ramMB<256 && cakes*2>=4)notes.push({lvl:2,text:"This router has "+hw.ramMB+" MB of memory. Each CAKE queue can hold several MB under load, so keep CAKE to one or two lanes."});
    if(custom.on.game && q.game==="fifo" || custom.on.voice && q.voice==="fifo")notes.push({lvl:1,text:"FIFO doesn't take turns between devices. It suits one gaming PC or console. With several, one device's burst delays the others; fq_codel shares fairly."});
    if(q.be!=="cake")notes.push({lvl:1,text:"With fq_codel for Best effort, sharing is per connection, not per device: a device running many downloads gets a bigger share. CAKE shares per device."});
    if(custom.sched==="htb")notes.push({lvl:1,text:"HTB serves the low latency lanes first but has no real-time guarantee. HFSC holds their delay tighter when the line is full."});
    if(hw?.busiest!=null && hw.busiest>70)notes.push({lvl:2,text:"The router is busy right now (busiest core "+hw.busiest+"%). The estimate assumes the rest of the router is quiet."});
    const worst=notes.reduce((m,n)=>Math.max(m,n.lvl),0);
    return {notes:notes.sort((a,b)=>b.lvl-a.lvl),worst,capacity,use,tier:t,rate};
  }
  // When the processor is the problem, offer the first preset that fits comfortably (lightest last).
  function suggestion(r){
    if(!r.notes.some(n=>n.cpu))return "";
    const better=["hybrid","fqRest","light"].find(k=>estimate(PRESETS[k]).use<=.8 && JSON.stringify(PRESETS[k].q)+PRESETS[k].sched!==JSON.stringify(custom.q)+custom.sched);
    if(!better)return '<p class="ce-head"><small>Even the lightest mix is near this router’s limit at this rate: lower the shaping rate or pick the fq_codel (light) engine.</small></p>';
    return '<button type="button" class="ce-preset" data-preset="'+better+'">Use the suggested mix for this router: '+PRESETS[better].name+'</button>';
  }
  function render(){
    if(panel.hidden)return;
    const r=judge(), cls=["ok","ok","warn","bad"][r.worst];
    const head=r.worst>=3?"Not a good fit for this router":r.worst===2?"Works, with a trade-off":"Good fit for this router";
    const icon=r.worst>=3?"✕":r.worst===2?"!":"✓";
    const notes=r.notes.slice(0,3);
    $("ceVerdict").className="ce-verdict ce-"+cls;
    $("ceVerdict").innerHTML='<p class="ce-head"><b>'+icon+' '+head+'</b> <small>'+summaryLine()+'</small></p>'+
      (notes.length?'<ul>'+notes.map(n=>'<li class="ce-l'+n.lvl+'">'+n.text+'</li>').join("")+'</ul>':"")+suggestion(r);
    const h=hw||{};
    const rows=[
      ["Processor",(h.system||"not reported")+(h.model && h.model!==h.system?" · "+h.model:"")],
      ["Cores",h.cores?h.cores+(h.clockMHz?" · up to "+(h.clockMHz/1000).toFixed(1)+" GHz":""):"not reported (turn on Health)"],
      ["Memory",h.ramMB?(h.ramMB>=1024?(h.ramMB/1024).toFixed(1)+" GB":h.ramMB+" MB"):"not reported"],
      ["Busy now",h.busiest!=null?"busiest core "+h.busiest+"%"+(h.load!=null?" · load "+h.load.toFixed(2):""):"not reported"],
      ["Class",r.tier.name],
      ["Shaping rate",r.rate.down+" Mbps down · "+r.rate.up+" Mbps up"],
      ["Estimate",roughly(r.capacity)+" per direction with "+custom.sched.toUpperCase()+" and "+QUEUES[custom.q[heaviest()]]+" for the busy lanes ("+Math.round(r.use*100)+"% of it in use)"]];
    $("ceHwBody").innerHTML='<table class="ce-hw">'+rows.map(([k,v])=>'<tr><th>'+k+'</th><td>'+v+'</td></tr>').join("")+'</table>'+
      '<small>Shaping one direction runs on one core, so per-core speed matters more than the number of cores. The estimate scales a rough budget for the processor class by the cost of the scheduler and of the queue that carries downloads. It is a guide, not a measurement: the Health page shows the real load.</small>';
  }
  function heaviest(){ return ["video","buffer","be","bulk"].filter(k=>custom.on[k]!==false).sort((a,b)=>COST.queue[custom.q[b]]-COST.queue[custom.q[a]])[0]; }
  function summaryLine(){
    const low=same(["game","voice"]), rest=same(["video","buffer","be","bulk"].filter(k=>custom.on[k]!==false));
    return custom.sched.toUpperCase()+" · Games and Voice: "+(low?QUEUES[low]:"mixed")+" · everything else: "+(rest?QUEUES[rest]:"mixed");
  }
  function same(keys){ const v=custom.q[keys[0]]; return keys.every(k=>custom.q[k]===v)?v:null; }
  // Queue types the router's kernel lacks cannot be picked (the shaper would refuse them).
  function markMissing(){
    const has=hw?.qdiscs; if(!has)return;
    for(const sel of panel.querySelectorAll("select"))for(const o of sel.options){
      const kind={fq_codel:"fq_codel",cake:"cake",hfsc:"hfsc",htb:"htb"}[o.value];
      if(kind && has[kind]===false){o.disabled=true;o.textContent=o.textContent.replace(/ · not installed$/,"")+" · not installed";}
    }
  }
  function syncSelects(){
    $("cqSched").value=custom.sched;
    $("cqLow").value=same(["game","voice"])||"mixed";
    $("cqRest").value=same(["video","buffer","be","bulk"].filter(k=>custom.on[k]!==false))||"mixed";
    for(const l of LANES){
      const k=l.key, enabled=custom.on[k]!==false;
      $("cq_"+k).value=custom.q[k];
      if(k!=="be")$("cqOn_"+k).checked=enabled;
      $("cqFallback_"+k).textContent=enabled?(k==="be"?"Always available":""):"Uses "+(k==="buffer" && custom.on.video?"Video":"Best effort");
    }
  }

  // ---------- events ----------
  panel.addEventListener("change",e=>{
    const id=e.target.id;
    if(id==="cqSched")custom.sched=e.target.value;
    else if(id==="cqLow")for(const k of ["game","voice"].filter(k=>custom.on[k]))custom.q[k]=e.target.value;
    else if(id==="cqRest")for(const k of ["video","buffer","be","bulk"].filter(k=>custom.on[k]!==false))custom.q[k]=e.target.value;
    else if(id.startsWith("cqOn_"))custom.on[id.slice(5)]=e.target.checked;
    else if(id.startsWith("cq_"))custom.q[id.slice(3)]=e.target.value;
    else return;
    showOwn();
    syncSelects(); render(); $("wanEditor").oninput?.();
  });
  panel.addEventListener("click",e=>{
    const p=e.target.closest(".ce-preset"); if(!p)return;
    const pre=p.dataset.preset==="own"?ownMix():PRESETS[p.dataset.preset]; if(!pre)return; copyFrom(pre); syncSelects(); render(); $("wanEditor").oninput?.();
  });
  function show(){
    const on=document.querySelector('input[name="enginePick"]:checked')?.value==="custom";
    panel.hidden=!on;
    if(on)showOwn();
    if(on){ $("hybridLanes").hidden=false; panel.after($("hybridLanes")); }
    else if($("hybridLanes").previousElementSibling===panel) hybridLabel.after($("hybridLanes"));
    // 0.9.64.97: leaving Custom hides the lane sizes at once unless Hybrid (which uses them) is picked.
    if(!on)$("hybridLanes").hidden=document.querySelector('input[name="enginePick"]:checked')?.value!=="hybrid";
    if(on && !hw)readHardware().then(h=>{hw=h;markMissing();render();});
    render();
  }
  for(const r of document.querySelectorAll('input[name="enginePick"]'))r.addEventListener("change",show);
  for(const id of ["downKbps","upKbps"])$(id)?.addEventListener("input",render);
  // Only while Custom is the picked engine (the panel itself may not be hidden yet when another engine was just picked).
  document.addEventListener("waneditorchange",()=>{if(document.querySelector('input[name="enginePick"]:checked')?.value==="custom")$("hybridLanes").hidden=false;});
  syncSelects();
  window.AFQ_CUSTOM_ENGINE={ownPatch,custom,judge,show,PRESETS,preset:()=>presetOf(custom),setHardware:h=>{hw=h;render();},
    value:()=>({sched:custom.sched,q:{...custom.q},on:{...custom.on}}),ownMix,isOwn:()=>!presetOf(custom) && sameMix(custom,ownMix()),showOwn,
    load:c=>{copyFrom(c);syncSelects();show();showOwn();if(typeof showEngineFields==="function")showEngineFields();}};
  if(typeof showEngineFields==="function")showEngineFields();   // 0.9.64.98: the Queues line, now that Custom's picks exist
  show();
})();
