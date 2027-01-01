"use strict";
(()=>{
  if(!window.AFQ?.router || !$("recentHostnames"))return;
  const e=escapeText, title=app=>app==="WindowsUpdate"?"Windows Update":app;
  const appKey=app=>(app||"").toLowerCase().replace(/^windows-update$/,"windowsupdate").replace(/^apple-itunes$/,"appleitunes").replace(/^microsoftonedrive$/,"ms_onedrive");
  const keyFor=app=>Object.keys(state.profiles).find(k=>appKey(state.profiles[k]?.application)===appKey(app));
  const when=t=>new Date(t*1000).toLocaleTimeString();
  const opener=$("recentHostnames");
  const hosts=opener.onclick;
  opener.textContent="Recently seen activity";
  const tabs='<div style="display:flex;gap:.5rem;flex-wrap:wrap;margin-bottom:.8rem"><button type="button" id="appTab">Applications</button><button type="button" id="hostTab">Hostnames</button></div>';
  function switchTabs(showApps){
    const active=$(showApps?"appTab":"hostTab");
    active.classList.add("primary");
    active.setAttribute("aria-current","page");
    $("appTab").onclick=openApps;
    $("hostTab").onclick=()=>{
      hosts();
      $("recentHostDeviceLabel").insertAdjacentHTML("beforebegin",tabs);
      switchTabs(false);
    };
  }
  function openApps(){
    show('<h2>Recently seen activity</h2>'+tabs+
      '<p>Applications identified by AnyFlowDPI or nDPI in the past hour. This list stays still until you refresh. A detection does not confirm an update was installed.</p>'+
      '<div style="display:flex;flex-wrap:wrap;align-items:end;gap:.65rem"><label style="min-width:0;flex:1 1 12rem">Device<select style="width:100%" id="seenDevice"><option value="">All devices</option></select></label>'+
      '<label style="min-width:0;flex:1 1 12rem">Search<input id="seenText" type="search" style="width:100%" placeholder="Application or device"></label>'+
      '<button type="button" id="seenRefresh">Refresh</button></div>'+
      '<p id="seenStatus" role="status"></p><div id="seenList" style="overflow-wrap:anywhere"></div>');
    switchTabs(true);
    backArrow(()=>dialog.close());
    const list=$("seenList"),device=$("seenDevice"),search=$("seenText"),status=$("seenStatus"),refresh=$("seenRefresh");
    let rows=[],failed=false;
    const who=r=>[r.name,r.device].filter(Boolean).join(" · ");
    function draw(){
      const term=search.value.toLowerCase().replace(/\s/g,"");
      const selected=rows.filter(r=>(!device.value||device.value===(r.mac||r.device))&&
        [r.app,who(r),r.mac||""].some(x=>x.toLowerCase().replace(/\s/g,"").includes(term)));
      list.replaceChildren();
      status.textContent=failed?"Application history unavailable. Try Refresh.":selected.length?
        selected.length+" application and device matches · newest first":"No matching detections in the last hour.";
      if(!selected.some(r=>r.app==="WindowsUpdate")&&"windowsupdate".includes(term))
        selected.push({app:"WindowsUpdate",catalog:true});
      for(const r of selected){
        const key=keyFor(r.app),p=state.profiles[key];
        const row=document.createElement("article");
        row.style.cssText="display:flex;flex-wrap:wrap;align-items:center;gap:.6rem;border-top:1px solid var(--line);padding:.85rem 0";
        const desc=r.catalog?"Available rule · no matching recent entry":
          e(who(r))+" · "+(r.native?"AnyFlowDPI (SNI)"+(r.ndpi?" + nDPI":""):"nDPI")+"<br>First "+when(r.first)+" · Last "+when(r.last)+" · "+r.count+" detection"+(r.count===1?"":"s")+
          (r.bytes?" · "+(r.bytes/1048576).toFixed(2)+" MiB tracked":"");
        row.innerHTML='<div style="flex:1 1 14rem;min-width:0"><b>'+e(title(r.app))+'</b><br><small>'+desc+
          (p?'<br>Saved in '+e(p.name)+' · '+e(p.group)+(p.enabled===false?' · Paused':p.applyPriority===false?' · Detect only':''):'')+'</small></div>';
        const button=document.createElement("button");
        button.type="button";button.textContent=p?"Manage rule":"Add to flow…";
        button.onclick=()=>choose(r.app);
        row.append(button);list.append(row);
      }
    }
    async function load(){
      status.textContent="Reading recent applications…";refresh.disabled=true;
      try{
        const result=await AFQ.ubus("recent_applications",{},"anyflowqos",AbortSignal.timeout(8000));
        if(!list.isConnected)return;
        if(!Array.isArray(result?.rows))throw Error();
        failed=false;
        rows=result.rows.sort((a,b)=>b.last-a.last);
        const prev=device.value,opts=new Map();
        device.replaceChildren(new Option("All devices",""));
        for(const r of rows)if(!opts.has(r.mac||r.device))opts.set(r.mac||r.device,who(r));
        for(const [k,v] of opts)device.add(new Option(v,k));
        if(opts.has(prev))device.value=prev;
      }catch{rows=[];failed=true;}
      finally{if(list.isConnected){refresh.disabled=false;draw();}}
    }
    search.oninput=device.onchange=draw;refresh.onclick=load;load();
  }
  function choose(app){
    const original=keyFor(app);
    const p=state.profiles[original];
    show('<h2>'+e(title(app))+'</h2><p>Match <b>'+e(app)+'</b> when AnyFlowDPI identifies it from a TLS hostname or nDPI reports it. Enable hostname recognition for native matches. The rule follows the flow group’s device selection. It does not save server IPs or hostnames.</p>'+
      '<label>Flow<select id="seenFlow" style="width:100%"></select></label>'+
      '<label id="seenNameLabel">Flow name<input id="seenName" maxlength="32" style="width:100%"></label>'+
      '<label>Flow group<select id="seenGroup" style="width:100%"></select></label>'+
      '<p id="seenScope"></p><p id="seenError" role="alert"></p>'+
      '<div style="display:flex;gap:.6rem;flex-wrap:wrap"><button type="button" class="primary" id="seenSave">Save flow</button>'+
      (p?'<button type="button" id="seenRemove">Remove application match</button>':'')+'</div>');
    backArrow(openApps);
    const group=$("seenGroup"),flow=$("seenFlow"),name=$("seenName"),err=$("seenError");
    if(!p)flow.add(new Option("Create new flow…",""));
    for(const [id,v] of Object.entries(state.profiles))
      if(p?id===original:(!v.entryOf&&!v.application&&state.groups[v.group]))flow.add(new Option(v.name,id));
    for(const [id,g] of Object.entries(state.groups))group.add(new Option(id+" · "+(g.queue||"Best effort"),id));
    name.value=title(app).slice(0,32);
    const preferred=p?.group || (app==="WindowsUpdate"&&state.groups.Downloads?.queue==="Bulk"?"Downloads":"");
    if(!preferred)group.add(new Option("Choose a group",""),0);
    function update(){
      const current=state.profiles[flow.value];
      $("seenNameLabel").hidden=!!current;group.disabled=!!current&&!p;
      if(group.disabled)group.value=current.group;
      const g=state.groups[group.value];
      $("seenScope").textContent=g?("Applies to "+(Array.isArray(g.deviceGroups)?
        g.deviceGroups.map(k=>state.deviceGroups?.[k]?.name||k).join(", ")||"no devices":"all devices")+
        ". "+(current?.enabled===false?"This flow is paused.":current?.applyPriority===false?"This flow is detect only.":
        "Confirmed matches use "+(g.queue||"Best effort")+" without waiting for a speed threshold.")+
        (current?" Group and port settings apply to the whole flow.":"")):"Choose a flow group.";
      $("seenSave").disabled=!g;
    }
    group.value=preferred;
    flow.onchange=()=>{group.value=preferred;update();};group.onchange=update;update();
    async function save(remove){
      const current=state.profiles[flow.value],label=name.value.trim();
      if(keyFor(app)!==original || (flow.value&&!current) || (current?.application&&appKey(current.application)!==appKey(app)))
        return err.textContent="The flow changed. Reopen this application.";
      if(!remove && !state.groups[group.value])return err.textContent="Choose a group.";
      if(!current&&(!/^[A-Za-z0-9 _.()+-]{1,32}$/.test(label)||Object.values(state.profiles).some(v=>v.name.toLowerCase()===label.toLowerCase())))
        return err.textContent="Choose a unique flow name using up to 32 letters, numbers, spaces or . _ ( ) + -.";
      const next=current?{...current}:{name:label,enabled:true,applyPriority:true,samples:[],servers:[],createdByHand:new Date().toISOString()};
      if(remove)delete next.application;
      else {next.application=app;next.group=group.value;}
      $("seenSave").disabled=true;
      const message=await saveFlowEvidence(flow.value||"flow-"+crypto.randomUUID(),next,remove?"Application match removed":"Application rule saved");
      if(message&&err.isConnected){err.textContent=message;$("seenSave").disabled=false;}
    }
    $("seenSave").onclick=()=>save(false);
    if(p)$("seenRemove").onclick=()=>save(true);
  }
  opener.onclick=openApps;
  document.addEventListener("click",event=>{
    const button=event.target.closest("#library [data-app-match]");
    if(button&&keyFor(button.dataset.appMatch))choose(button.dataset.appMatch);
  });
})();
