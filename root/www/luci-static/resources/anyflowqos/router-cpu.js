"use strict";
// Independent of the DPI Worker and of the active shaping engine.
(()=>{
  const health=document.getElementById("health");
  if(!health || !window.AFQ?.router || !AFQ.ubus)return;
  const panel=document.createElement("article");
  panel.className="setting health-card";
  panel.id="lanCpuPanel";
  panel.innerHTML=`
    <h3 class="sub-head">Network ports</h3>
    <div id="lanCpuAssignments"></div>
    <p id="lanCpuWatch" role="status" hidden></p>
    <details><summary>Interrupts, receive steering and DPI</summary>
    <p class="muted">An IRQ signals hardware activity. Receive steering (RPS) chooses where Linux continues processing each flow. Measure during traffic to compare the two. A low overlap alone does not indicate a problem.</p>
    <p id="lanCpuDpi" class="muted"></p></details>
    <button id="lanCpuMeasure" hidden type="button">Measure interrupts for 5 seconds</button>
    <div id="lanCpuReport" role="status" style="overflow-wrap:anywhere;margin:.6rem 0"></div>
    <dialog id="lanCpuControls" aria-labelledby="lanCpuTitle" style="width:min(38rem,92vw);max-height:85vh;overflow:auto;box-sizing:border-box;padding:1.25rem;border:1px solid var(--line);border-radius:12px;margin:auto">
    <div style="display:flex;justify-content:space-between;align-items:center"><h3 id="lanCpuTitle" class="sub-head">Packet steering</h3><button type="button" id="lanCpuClose">Close</button></div>
    <p class="muted">Choose CPUs for incoming packets. Other services can still use them.</p>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr));gap:.8rem;align-items:end;margin:1rem 0 .6rem">
      <label style="display:grid;gap:.35rem;min-width:0;margin:0">Port<select id="lanCpuPort" style="width:100%;min-width:0;margin:0"></select></label>
      <label style="display:grid;gap:.35rem;min-width:0;margin:0">Management mode<select id="lanCpuMode" style="width:100%;min-width:0;margin:0">
        <option value="restore">Choose a port first</option>
        <option value="smart">Recommended</option>
        <optgroup label="Custom">
        <option value="local">Shared L2</option>
        <option value="single">1 CPU</option>
        <option value="custom">Custom · pick CPUs</option>
        </optgroup>
      </select></label>
    </div>
    <label id="lanCpuChoice" hidden style="gap:.35rem">CPU<select id="lanCpuId" style="width:100%"></select></label>
    <div id="lanCpuSet" role="group" aria-label="CPUs to use" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,12rem),1fr));gap:.5rem;margin-bottom:.75rem"></div>
    <div id="lanCpuPreview" class="muted" aria-live="polite"></div>
    <p class="muted" id="lanCpuHelp"></p>
    <p id="lanCpuCurrent" style="border-top:1px solid var(--line);padding-top:.8rem"></p>
    <details id="lanCpuHardware"><summary>Hardware and steering details</summary><p class="muted" id="lanCpuDetails" style="overflow-wrap:anywhere"></p></details>
    <p class="muted" id="lanCpuLifetime"></p>
    <p id="lanCpuResult" role="status" aria-live="polite"></p>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,10rem),1fr));gap:.6rem;border-top:1px solid var(--line);padding-top:1rem">
      <button type="button" id="lanCpuRead" style="margin:0">Refresh</button>
      <button type="button" id="lanCpuApply" style="margin:0;white-space:normal">Apply temporarily</button>
      <button type="button" id="lanCpuSave" class="primary" style="margin:0;white-space:normal">Save &amp; apply</button>
    </div>
    <button type="button" id="lanCpuUndo" hidden>Undo temporary test</button></dialog>`;
  const hardwareView=document.getElementById("hardware");
  hardwareView.append(panel);
  const el=id=>document.getElementById("lanCpu"+id);
  const controls=el("Controls"),editor=document.getElementById("wanEditor");
  if(editor){
    // Keep temporary steering outside the shaping form and its save/disable handlers.
    hardwareView.append(controls);
    const row=document.createElement("div");
    row.id="lanCpuRow";
    row.className="afq-row";
    row.style.cssText="width:100%;display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:.75rem;padding:.8rem 0;border-top:1px solid var(--line)";
    row.innerHTML=`<div class="afq-l" style="flex:1 1 14rem"><b>Packet steering</b>
      <small style="display:block" class="muted">Select a port to change its receive CPUs. Works with every shaping engine.</small></div>
      <button type="button" id="lanCpuOpen" aria-haspopup="dialog">All ports</button>
      <div id="lanCpuPorts" style="grid-column:1/-1;width:100%;min-width:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr));gap:.6rem"></div>`;
    document.getElementById("steeringCard").append(row);
    panel.insertAdjacentHTML("beforeend",'<button type="button" id="lanCpuReview" aria-haspopup="dialog">Review packet steering</button>');
    el("Review").onclick=()=>{panel.append(controls);controls.showModal();request();};
    controls.onclose=()=>{if(panel.contains(controls))hardwareView.append(controls);};
  }else{
    panel.insertAdjacentHTML("beforeend",'<button type="button" id="lanCpuOpen">Packet steering</button>');
  }
  const port=el("Port"),mode=el("Mode"),cpu=el("Id"),apply=el("Apply"),read=el("Read");
  const status=el("Result"),current=el("Current"),save=el("Save");
  const measure=el("Measure"),report=el("Report");
  const label=p=>(p.role==="wan"?"WAN":"LAN")+" · "+p.name;
  const speed=p=>!p.up?"Offline":p.speed>=1000?p.speed/1000+" Gbps":p.speed>0?p.speed+" Mbps":"Up";
  const blocked=p=>!!p?.policy&&p.policy!=="system";
  const owner=p=>({openwrt:"OpenWrt packet steering",platform:"Platform steering script",unknown:"Unknown steering policy"})[p.policy]||"System managed";
  const stateLabel=p=>p.changed?"Outside change detected":blocked(p)?owner(p)+(p.saved?.length?" · Saved choice paused":""):
    !p.owned?"System managed"+(p.saved?.length?" · Saved choice inactive":""):
    (p.manager==="smart"?"Recommended":"Custom")+(isSaved(p)?" · Saved":" · Temporary");
  const isSaved=p=>p.owned&&!p.trial&&p.saved?.length&&p.saved.join()===p.used.join()&&p.effective!=="mixed";
  function portList(){
    const list=el("Ports");
    if(!list)return;
    list.replaceChildren();
    const active=(data?.ports||[]).filter(p=>p.up).sort((a,b)=>Number(b.role==="wan")-Number(a.role==="wan"));
    for(const p of active){
      const btn=document.createElement("button");
      btn.type="button";btn.dataset.port=p.name;btn.setAttribute("aria-haspopup","dialog");
      btn.style.cssText="display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:.3rem .5rem;text-align:left;height:auto;min-width:0;margin:0;padding:.7rem .85rem;white-space:normal;overflow-wrap:anywhere";
      const title=document.createElement("strong"),link=document.createElement("small");
      title.textContent=label(p);link.textContent=speed(p);
      const ids=document.createElement("span"),state=document.createElement("small");
      ids.style.gridColumn=state.style.gridColumn="1/-1";state.className=link.className="muted";
      ids.textContent=p.used.length&&p.effective!=="mixed"?(p.used.length===1?"CPU ":"CPUs ")+p.used.join(", "):assignment(p);
      state.textContent=stateLabel(p);
      btn.append(title,link,ids,state);
      btn.onclick=()=>{port.value=p.name;render();controls.showModal();request();};
      list.append(btn);
    }
    if(!active.length)list.textContent=data?"No active supported ports":"Port status unavailable. Open All ports to retry.";
  }
  function assignment(p){
    if(p.effective==="off")return "Receive steering off";
    if(p.effective==="mixed"&&!p.used.length)return "Varies by receive queue";
    if(!p.used.length)return "Custom CPU mask";
    const ids=p.used;
    const count=ids.length===1?"1 CPU (CPU "+ids[0]+")":ids.length+" CPUs (IDs "+ids.join(", ")+")";
    return count+(p.effective==="mixed"?" · Varies by queue":"");
  }
  // Require two distinct busy intervals in the same Health visit. A counter
  // reset, refresh gap or disconnected port starts a new baseline.
  const portSamples=new Map();
  function portHealth(ports,now){
    const note=el("Watch"),changes=[];
    const live=ports.filter(p=>p.up);
    for(const key of portSamples.keys())if(!live.some(p=>p.name===key))portSamples.delete(key);
    for(const p of live){
      const prev=portSamples.get(p.name);
      if(prev && now-prev.at<25000)continue;
      const next={at:now};
      for(const dir of ["rx","tx"]){
        const drop=p[dir+"_dropped"],errors=p[dir+"_errors"];
        if(!Number.isSafeInteger(drop)||!Number.isSafeInteger(errors))continue;
        const last=prev?.[dir],valid=last && now-prev.at<65000 && drop>=last.drop && errors>=last.errors;
        const elevated=valid && (errors>last.errors || drop-last.drop>=10);
        next[dir]={drop,errors,elevated};
        if(elevated && last.elevated)changes.push(p.name+" "+dir.toUpperCase());
      }
      portSamples.set(p.name,next);
    }
    note.hidden=!changes.length;
    note.textContent=changes.length?changes.join(", ")+" — interface drops or errors kept increasing. Repeat the same load. If it continues, check the cable and link speed, then retest.":"";
  }
  function assignments(){
    portList();
    const box=el("Assignments");
    box.replaceChildren();
    for(const p of data?.ports||[]){
      if(!p.up)continue;
      const row=document.createElement("p"),name=document.createElement("b");
      name.textContent=label(p);
      const ids=p.used.length&&p.effective!=="mixed"&&p.effective!=="off";
      row.append(name," · ",ids?(p.used.length===1?"CPU ":"CPUs ")+p.used.join(", "):assignment(p)," · "+stateLabel(p));box.append(row);
    }
    if(!box.childElementCount)box.textContent="No active supported ports";
    const occupied=new Set(data.ports.filter(p=>p.up).flatMap(p=>p.used).map(core));
    const free=physical(data.cpus).filter(id=>!occupied.has(core(id)));
    const candidates=free.filter(id=>topology.get(id)?.kind==="E");
    el("Dpi").textContent=physical(data.cpus).length<=4||free.length<2?
      "FlowSense · Keep automatic scheduling so DPI can share available CPU time.":
      "FlowSense · Possible DPI test CPUs outside active receive selections: "+(candidates.length?candidates:free).join(", ")+
      ". Check interrupt activity and CPU load first. No CPU is reserved.";
  }
  function showActivity(a,b){
    const first=a.interrupts,last=b.interrupts;
    if(!first?.ids?.length||first.ids.join()!==last?.ids?.join())throw Error("CPU readings unavailable or changed.");
    const share=counts=>{
      const total=counts.reduce((x,y)=>x+y,0);
      if(!total)return "No interrupts";
      return counts.map((n,i)=>({n,id:last.ids[i]})).filter(x=>x.n).sort((x,y)=>y.n-x.n)
        .map(({n,id})=>"CPU "+id+" · "+(n*1000<total?"<0.1":(n*100/total).toFixed(1))+"%").join(" / ");
    };
    report.textContent="Share of hardware interrupts during the sample. These percentages measure interrupt counts only.";
    for(const p of b.ports.filter(p=>p.up)){
      const rows=last.rows.filter(r=>r.port===p.name);
      const old=first.rows.filter(r=>r.port===p.name);
      const totals=last.ids.map(()=>0),details=document.createElement("details");
      const summary=document.createElement("summary");details.append(summary);
      const valid=old.length===rows.length&&a.ports.some(x=>x.up&&x.token===p.token&&x.name===p.name)
        &&rows.every(r=>{
          const before=old.find(x=>x.queue===r.queue&&x.irq===r.irq);
          if(!before||r.counts.length!==totals.length)return false;
          const delta=r.counts.map((v,i)=>v-before.counts[i]);
          if(delta.some(n=>!Number.isSafeInteger(n)||n<0))return false;
          delta.forEach((n,i)=>totals[i]+=n);
          const row=document.createElement("p");
          row.textContent=r.queue+" · IRQ "+r.irq+" · "+share(delta);details.append(row);
          return true;
        });
      if(!valid||!rows.length){
        const note=document.createElement("p");
        note.textContent=label(p)+(valid?" · No labelled queue interrupts":" · Counters changed. Measure again.");
        report.append(note);continue;
      }
      summary.textContent=label(p)+" · "+share(totals);
      const total=totals.reduce((a,b)=>a+b,0);
      if(total&&p.used.length&&p.effective!=="mixed"){
        const overlap=totals.reduce((n,v,i)=>n+(p.used.includes(last.ids[i])?v:0),0);
        summary.append(" · "+total+" interrupts · "+Math.round(100*overlap/total)+"% on selected receive CPUs ("+p.used.join(", ")+")");
      }
      summary.style.cursor="pointer";report.append(details);
    }
  }
  let sampling=false;
  measure.onclick=async()=>{
    if(busy||sampling)return;
    sampling=true;lock();report.textContent="Measuring…";
    const sample=async()=>{
      const r=await AFQ.ubus("status",{sample:true},"anyflowqos.cpu",AbortSignal.timeout(10000));
      if(!r?.ok||!r.interrupts)throw Error("Interrupt readings unavailable.");
      return r;
    };
    try{
      const a=await sample(),start=Date.now();
      await new Promise(resolve=>setTimeout(resolve,5000));
      if(hardwareView.hidden||document.hidden){report.textContent="";return;}
      const b=await sample();
      if(Date.now()-start>8000)throw Error("Sample interrupted. Measure again.");
      showActivity(a,b);
    }catch(e){report.textContent=e.message||"Could not measure interrupts.";}
    finally{sampling=false;lock();}
  };
  const chosen=()=>Array.from(el("Set").querySelectorAll("input:checked"),x=>Number(x.value));
  let busy=false,data=null;
  const selected=()=>data?.ports.find(x=>x.name===port.value);
  let topology=new Map();
  const core=id=>topology.get(id)?.core??id;
  function cacheLabel(id){
    const ids=topology.get(id)?.l2;
    if(!ids?.length)return "";
    if(ids.length===1)return "Private L2";
    const ranges=[];
    for(let i=0;i<ids.length;i++){
      const first=ids[i];
      while(ids[i+1]===ids[i]+1)i++;
      ranges.push(first===ids[i]?String(first):first+"–"+ids[i]);
    }
    return "Shared L2 · CPUs "+ranges.join(", ");
  }
  function cacheSummary(ids){
    const groups=new Set(ids.map(cacheLabel));
    if(!ids.length||groups.has(""))return "";
    if(groups.size===1&&!groups.has("Private L2"))return cacheLabel(ids[0]);
    const count=new Set(ids.map(id=>topology.get(id).l2.join(","))).size;
    return count===1?"Private L2":count+" separate L2 caches";
  }
  function cpuLabel(id){
    const t=topology.get(id);
    return "CPU "+id+(t?.kind?" · "+t.kind+"-core":"")+(t?.smt?(t.kind==="P"?" · HT":" · SMT"):"");
  }
  // The first ranked thread represents its physical core.
  function physical(ids){
    const seen=new Set();
    return ids.filter(id=>{
      if(seen.has(core(id)))return false;
      seen.add(core(id));return true;
    });
  }
  // Keep the displayed selection stable while new Health readings arrive.
  let windowStats=[],windowTime=0,pressure=new Set(),sampled=false;
  health.addEventListener("afq-cpu-window",event=>{
    windowStats=event.detail;windowTime=Date.now();
  });
  function snapshot(){
    const rows=Date.now()-windowTime<60000?windowStats.filter(c=>c.n>=5&&data?.cpus.includes(c.id)):[];
    sampled=rows.length>0;
    pressure=new Set(rows.filter(c=>c.high>=Math.ceil(c.n/2)).map(c=>core(c.id)));
  }
  function hardware(p){
    el("Hardware").hidden=!p;
    if(!p)return;
    const ids=data.cpus,cores=physical(ids);
    const text=el("Details");
    const xps=p.xps?.effective==="off"?"off":p.xps?assignment(p.xps):"unknown";
    text.textContent=ids.length+" available logical CPUs · "+cores.length+" distinct cores reported or inferred · "+
      (p.count??"?")+" RX / "+(p.txCount??"?")+" TX queues · "+speed(p)+". Queue count alone cannot confirm RSS.";
    text.append(document.createElement("br"),"XPS · "+xps+". "+(data.irqbalance?"irqbalance detected. ":"")+"Only receive steering changes here.");
    for(const id of ids)text.append(document.createElement("br"),[cpuLabel(id),cacheLabel(id),pressure.has(core(id))?"Busy core":""].filter(Boolean).join(" · "));
  }
  function recommend(p,local){
    const others=data.ports.filter(x=>x.up&&x.name!==p.name).map(x=>new Set(x.used.map(core)));
    const load=id=>others.filter(set=>set.has(core(id))).length;
    const count=physical(data.cpus).length;
    // Link speed is a ceiling. Limit fan-out on small systems and leave room for other ports.
    const limit=p.speed>=10000&&count>=8?3:p.speed>=1000&&count>=3?2:1;
    const rank=id=>Number(pressure.has(core(id)))*32+load(id)*16+Number(!p.used.includes(id))*4+
      Number(topology.get(id)?.kind==="P")*2+Number(core(id)!==id);
    const order=physical([...data.cpus].sort((a,b)=>rank(a)-rank(b)||a-b));
    const free=order.filter(id=>!load(id));
    const candidates=free.length?free:order;
    const cool=candidates.filter(id=>!pressure.has(core(id)));
    const pool=!local&&cool.length?cool:candidates;
    const size=free.length?Math.min(limit,pool.length):1;
    const groups=new Map();
    for(const id of pool){
      const peers=topology.get(id)?.l2;
      if(!peers?.includes(id))continue;
      const key=peers.join();
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(id);
    }
    // Prefer a complete cache group among equally ranked choices. Explicit L2 can use fewer cores.
    const cost=ids=>ids.reduce((s,id)=>s+rank(id),0);
    const width=local?Math.max(2,size):size;
    const sets=[...groups.values()].map(g=>g.slice(0,width)).filter(g=>g.length>1)
      .sort((a,b)=>b.length-a.length||cost(a)-cost(b));
    const best=sets[0],base=pool.slice(0,size);
    const ids=local?(best||[]):best?.length===size&&cost(best)<=cost(base)?best:base;
    const overlap=ids.some(load);
    const reason=(local?"One shared L2 cache":(p.speed>0?speed(p)+" link":"Unknown link speed")+" · "+count+" available "+(count===1?"core":"cores"))+
      (overlap?" · Shares cores with other active ports.":" · Avoids cores selected by other active ports.")+
      (pressure.size?" Health found cores at 85% or higher in at least half of recent readings.":
       sampled?" No sustained CPU pressure observed.":" Check Health during traffic before tuning.")+
      (!cool.length?" All candidates look busy. Keep current settings and retest.":
       !pressure.size&&p.count>=count?" Multiple receive queues may already spread the load. Keep system settings unless tests show a benefit.":
       " Compare a temporary test under the same load.");
    return {ids:ids.sort((a,b)=>a-b),reason};
  }
  // A saved or tested recommendation is a fixed set, even when load has changed.
  let fixedRecommendation=false;
  const suggested=()=>mode.value==="smart"||mode.value==="local";
  function previewIds(){
    const p=selected();
    if(fixedRecommendation&&mode.value==="smart")return p.used;
    if(suggested())return recommend(p,mode.value==="local").ids;
    const shared=new Set(data.ports.filter(x=>x.up&&x.name!==p.name).flatMap(x=>x.used));
    const count=mode.value==="single"?1:Number(mode.value.slice(6));
    if(data.cpus.some(id=>topology.get(id)?.smt||topology.get(id)?.kind)){
      const occupied=new Set([...shared].map(core)), taken=new Set(), ids=[];
      // Prefer separate, unused physical cores. Use E-cores first among equals.
      const rank=id=>Number(occupied.has(core(id)))*16+
        (topology.get(id)?.kind==="P"?8:0)+Number(shared.has(id))*4+
        Number(!p.used.includes(id))*2+Number(core(id)!==id);
      const order=[...data.cpus].sort((a,b)=>rank(a)-rank(b)||a-b);
      for(const id of order){
        if(taken.has(core(id)))continue;
        ids.push(id);taken.add(core(id));
        if(ids.length===count)break;
      }
      for(const id of order)if(ids.length<count&&!ids.includes(id))ids.push(id);
      return ids.sort((a,b)=>a-b);
    }
    const order=[...new Set([...p.used,...data.cpus.filter(id=>!shared.has(id)),...data.cpus])];
    return order.slice(0,count).sort((a,b)=>a-b);
  }
  function lock(){
    const p=selected(), single=mode.value==="single", restore=mode.value==="restore";
    const canSet=!!p?.up && !blocked(p) && data.cpus.length>1;
    el("Undo").hidden=!p?.trial||blocked(p);
    el("Undo").disabled=busy||sampling||!p?.trial||blocked(p);
    measure.disabled=busy||sampling||!data?.ports.some(p=>p.up);
    read.disabled=busy||sampling;
    port.disabled=busy||!data?.ports.length;
    const canRestore=p?.owned||p?.saved?.length;
    mode.disabled=busy||(!canSet&&!canRestore);
    for(const option of mode.options)if(option.value!=="restore")option.disabled=!canSet;
    const local=mode.querySelector('[value="local"]');
    local.hidden=local.disabled=!canSet||!recommend(p,true).ids.length;
    el("Choice").hidden=!single;
    el("Choice").style.display=single?"grid":"none";
    cpu.disabled=busy||!single||!canSet;
    const preset=!!p&&(suggested()||mode.value.startsWith("count-")),custom=mode.value==="custom",ids=preset?previewIds():chosen();
    el("Preview").textContent=preset?"Selected · "+ids.map(cpuLabel).join(", "):custom&&p?
      (ids.length?ids.length+" selected":"Select at least one CPU."):"";
    const summary=p&&(custom||preset)?cacheSummary(ids):"";
    if(summary)el("Preview").append(document.createElement("br"),summary);
    if(p&&suggested())el("Preview").append(document.createElement("br"),fixedRecommendation&&mode.value==="smart"?
      "Showing the active CPU IDs. Choose a different mode and return to Recommended for a fresh preview.":recommend(p,mode.value==="local").reason);
    el("Set").style.display=custom?"grid":"none";
    for(const input of el("Set").querySelectorAll("input"))input.disabled=busy||!canSet;
    const same=custom||preset?!ids.length||(p?.effective!=="mixed"&&p?.used.join()===ids.join()):p && p.effective===mode.value && (!single||p.used[0]===Number(cpu.value));
    const target=single?[Number(cpu.value)]:ids;
    if(p&&!restore&&!suggested()){
      const overlap=data.ports.filter(x=>x.up&&x!==p&&x.used.some(id=>target.some(t=>core(t)===core(id))));
      if(overlap.length)el("Preview").append(" Shares cores with "+overlap.map(x=>x.name).join(", ")+". Sharing can be normal.");
    }
    const alreadySaved=p&&isSaved(p)&&p.saved.join()===target.join()&&(p.manager==="smart")===(mode.value==="smart");
    save.style.display=data?.canSave&&!restore?"":"none";
    save.disabled=busy||sampling||!canSet||restore||!data?.canSave||!target.length||(same&&alreadySaved);
    apply.textContent=restore?(blocked(p)||p?.changed?"Clear override":"Use system settings"):"Apply temporarily";
    apply.disabled=busy||sampling||!p||(restore?!canRestore:(!canSet||same));
    el("Lifetime").textContent=restore&&canRestore?(blocked(p)||p.changed?"Clear AnyFlowQoS selections and keep the live masks.":"Restore the previous masks and clear saved and temporary selections."):
      restore?"System managed leaves receive CPU placement to the router.":
      data?.canSave?"Tests end at reboot. Saving fixes these CPU IDs for startup when available. Recommendations never retune automatically.":
      "Temporary changes end at reboot or a network reset.";
  }
  function render(){
    const p=selected();
    snapshot();hardware(p);
    fixedRecommendation=!!p?.owned&&!blocked(p)&&p.manager==="smart";
    mode.querySelector('[value="restore"]').textContent=p?"System managed":"Choose a port first";
    status.textContent="";
    el("Help").textContent=!p?"Choose a wired port.":p.role==="wan"?
      "Applies to incoming internet traffic for all devices.":
      "Applies to traffic from every device on this port, including devices behind a switch.";
    el("Set").replaceChildren();
    if(!p){
      mode.value="restore";
      current.textContent=data?.ports.length?"Choose a port to see its current CPU assignment.":"No supported wired port is available.";
      lock();return;
    }
    const saved=isSaved(p);
    current.textContent="Active · "+assignment(p)+" · "+stateLabel(p);
    if(p.saved?.length&&!saved)current.append(document.createElement("br"),"Saved · "+assignment({used:p.saved}));
    if(p.owned&&p.original)current.append(document.createElement("br"),"Before override · "+assignment(p.original));
    mode.value=!p.owned||blocked(p)?"restore":fixedRecommendation?"smart":p.effective==="single"?"single":
      p.used.length>=2&&p.used.length<=4?"count-"+p.used.length:"custom";
    if(mode.value.startsWith("count-")&&previewIds().join()!==p.used.join())mode.value="custom";
    for(const id of data.cpus){
      const label=document.createElement("label"),input=document.createElement("input");
      label.style.cssText="display:flex;align-items:center;gap:.4rem;margin:0;min-height:2rem";
      input.type="checkbox";input.value=id;input.checked=p.used.includes(id);
      const text=document.createElement("span"),cache=cacheLabel(id);
      text.textContent=cpuLabel(id);
      if(cache){
        const hint=document.createElement("small");
        hint.className="muted";hint.style.display="block";hint.textContent=cache;
        text.append(hint);
      }
      label.append(input,text);el("Set").append(label);
    }
    cpu.value=String(p.used[0]??data.cpus[0]);
    if(blocked(p))el("Help").textContent=owner(p)+" detected. Changes are paused to avoid competing with the router. Review OpenWrt network settings first.";
    else if(p.changed)el("Help").textContent="Receive CPUs changed outside AnyFlowQoS. Automatic reapply paused. Check other services before overriding.";
    if(!p.up)status.textContent="This port is offline.";
    else if(data.cpus.length<2)status.textContent="This router has fewer than two available CPUs.";
    lock();
  }
  async function request(write=false,persist=false,background=false,undo=false){
    if(busy)return;
    const p=selected(),before=port.value;
    if(write&&(!p||(undo?el("Undo"):persist?save:apply).disabled))return;
    const args=write?{port:p.name,role:p.role||"lan",mode:mode.value,cpu:Number(cpu.value),token:p.token}:{};
    if(write&&persist)args.persist=true;
    if(write&&mode.value==="custom")args.selection=chosen().join(",");
    if(write&&(suggested()||mode.value.startsWith("count-"))){
      args.mode="custom";args.selection=previewIds().join(",");
    }
    if(write&&mode.value==="smart")args.profile="smart";
    if(undo)args.mode="undo";
    busy=true;lock();status.textContent=write?"Applying…":"Checking ports…";
    try{
      const r=await AFQ.ubus(write?"apply":"status",args,"anyflowqos.cpu",AbortSignal.timeout(10000));
      if(!r?.ok)throw Error(r?.error||"CPU settings unavailable");
      data=r;topology=new Map((r.topology||[]).map(t=>[t.id,t]));assignments();if(!background)report.replaceChildren();
      health.dispatchEvent(new CustomEvent("afq-receive-ports",{detail:r.ports}));
      if(!document.hidden&&(!hardwareView.hidden||(!health.hidden&&!healthBody?.hidden)))portHealth(r.ports,Date.now());
      measure.hidden=r.canSample!==true;
      for(const option of [...mode.options])if(option.value.startsWith("count-"))option.remove();
      const custom=mode.querySelector('[value="custom"]');
      for(let n=2;n<=Math.min(4,r.cpus.length);n++)custom.before(new Option(n+" CPUs","count-"+n));
      port.replaceChildren(new Option("Choose a port",""),...r.ports.map(x=>new Option(label(x)+" · "+speed(x),x.name)));
      const active=r.ports.find(x=>x.name===before)||r.ports.find(x=>x.owned);
      if(active)port.value=active.name;
      cpu.replaceChildren(...r.cpus.map(i=>new Option([cpuLabel(i),cacheLabel(i)].filter(Boolean).join(" · "),String(i))));
      render();
      if(write)status.textContent=undo?"Test undone.":args.mode==="restore"?"Override cleared.":(persist?"Saved and applied on ":"Temporarily applied on ")+p.name+".";
    }catch(e){
      health.dispatchEvent(new CustomEvent("afq-receive-ports",{detail:null}));
      portSamples.clear();el("Watch").hidden=true;
      data=null;mode.value="restore";el("Set").replaceChildren();el("Help").textContent="";hardware(null);portList();current.textContent="";el("Assignments").replaceChildren();el("Dpi").textContent="";report.replaceChildren();
      status.textContent=(e.message||"Could not verify CPU settings")+" Refresh to check the active setting.";
    }finally{busy=false;lock();}
  }
  port.onchange=render;
  cpu.onchange=el("Set").onchange=()=>{status.textContent="";lock();};
  mode.onchange=()=>{
    fixedRecommendation=false;
    if(mode.value==="single"&&selected())cpu.value=String(previewIds()[0]);
    status.textContent="";lock();
  };
  read.onclick=()=>request();
  el("Undo").onclick=()=>request(true,false,false,true);
  apply.onclick=()=>request(true);
  save.onclick=()=>request(true,true);
  el("Open").onclick=()=>{controls.showModal();request();};
  el("Close").onclick=()=>controls.close();
  const rules=document.getElementById("rules");
  function refresh(){if(!controls.open&&(!hardwareView.hidden||!health.hidden||(rules&&!rules.hidden))&&!document.hidden)request();}
  if(rules)new MutationObserver(refresh).observe(rules,{attributeFilter:["hidden"]});
  new MutationObserver(refresh).observe(health,{attributeFilter:["hidden"]});
  new MutationObserver(refresh).observe(hardwareView,{attributeFilter:["hidden"]});
  function refreshHealth(){
    if(!document.hidden&&!controls.open&&!sampling&&(!hardwareView.hidden||(!health.hidden&&!healthBody?.hidden)))
      request(false,false,true);
  }
  document.addEventListener("visibilitychange",refreshHealth);
  const resetWatch=()=>{portSamples.clear();el("Watch").hidden=true;};
  document.addEventListener("visibilitychange",resetWatch);
  new MutationObserver(resetWatch).observe(health,{attributeFilter:["hidden"]});new MutationObserver(resetWatch).observe(hardwareView,{attributeFilter:["hidden"]});
  const healthBody=document.getElementById("healthBody");
  if(healthBody)new MutationObserver(()=>{if(healthBody.hidden)resetWatch();}).observe(healthBody,{attributeFilter:["hidden"]});
  setInterval(refreshHealth,30000);
  refresh();
})();
