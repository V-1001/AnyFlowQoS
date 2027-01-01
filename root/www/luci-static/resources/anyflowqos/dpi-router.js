// SPDX-License-Identifier: GPL-3.0-or-later
"use strict";
((deviceGroups)=>{
  const panel=document.getElementById("dpi");
  if(!panel||!window.AFQ?.ubus)return;
  const el=id=>document.getElementById("dp"+id);
  const text=(id,t)=>{if(el(id).textContent!==t)el(id).textContent=t;};
  const visible=()=>!panel.hidden&&!document.hidden;
  const numeric=["Packets","Ms","Slots","Capture"],fields=["Eye","Brain",...numeric];
  let saved=null,revision=0,caps={},devices={},state={},pending=false,timer,online=false;
  let applyId=null;
  let reader=null,failures=0,conflict=false,received=0;
  let identities={},selected=new Set();
  const active=s=>!!(online&&s?.running&&s.plan&&!s.interrupted&&s.stage==="Observing");
  const watching=()=>active(state)&&!!state.metrics?.ready;
  function recognitionModes(caps){
    return {anyflow:!!caps.joins,both:!!(caps.joins&&caps.ndpi)};
  }
  const hasDpi=p=>p?.brain==="ndpi"||p?.brain==="both";
  const liveDpi=()=>watching()&&state.plan.continuous&&hasDpi(state.plan);
  function lamp(id,label,on,hint=""){
    text(id,label);el(id).classList.toggle("on",!!on);el(id).title=hint;
  }
  // The stock reader can keep running with the Everyday Eye off.
  function renderStock(){
    const s=window.AFQ_STATUS,e=online&&state.everyday||{};
    const known=!!(s&&!s.error&&Date.now()-window.AFQ_STATUS_AT<=15000);
    const off=known&&s.enabled===false, fresh=!!(online&&e.fresh&&!off);
    const cfg=s?.configured, tagging=fresh&&known&&s.enabled&&cfg?.mode==="active"&&cfg.tag&&!s.conflict?.length;
    const watch=watching(), rec=active(state.recording), day=watch&&!!state.plan?.continuous;
    const dpi=(watch&&hasDpi(state.plan))||(rec&&hasDpi(state.recording.plan));
    lamp("StockState",!online?"Unavailable":off?"Off":fresh?"Running":"Waiting for status",fresh);
    lamp("DpiState",!online?"DPI unavailable":dpi?"DPI on":"DPI off",dpi,
      liveDpi()?"nDPI is identifying new connections.":dpi?"nDPI is analyzing a recording.":"nDPI is idle.");
    lamp("Wan","WAN shaping "+(!fresh||e.wan==null?"unavailable":e.wan?/holding/i.test(e.reason)?"holding":"on":"off"),fresh&&e.wan,e.reason||"");
    el("Stock").dataset.ready=String(fresh);
    const components=[
      ["Everyday Eye",day,"Continuous recognition is running"],
      ["Discovery Eye",rec,"Recording one device"],
      ["Worker",fresh||rec||watch,"Processing connections"],
      ["AnyFlowDPI",fresh&&known&&cfg?.recognize!==false,"AnyFlowQoS is checking saved flows"],
      ["nDPI Brain",dpi,"nDPI is inspecting eligible connections"],
      ["Memory",fresh,"Current connection state is available"],
      ["Decision-maker",fresh,"The Watcher is reporting queue decisions"],
      ["Hands",tagging,"QoS tagging is enabled"]
    ];
    const row=el("StockLights");
    for(const [i,[name,on,hint]] of components.entries()){
      const dot=row.children[i]||row.appendChild(document.createElement("span"));
      if(!dot.textContent){dot.textContent=name;dot.setAttribute("role","img");}
      dot.classList.toggle("on",!!on);
      dot.title=!online?"Status unavailable":on?hint:"Idle or unavailable";
      dot.setAttribute("aria-label",name+" · "+dot.title);
    }
    live.sync();
  }
  // Only request live rows while this list is visible. Never infer an app from
  // a saved flow name, a provider, a QoS mark or a previous recording.
  const live=(()=>{
    const list=el("LivePanel"),table=el("LiveTable"),body=el("StockRows");
    const liveCaption=el("StockCaption").textContent;
    const headings=[...table.querySelectorAll("th")].map(h=>h.textContent);
    let timer,expiry,reader,session="",last="";
    function clear(note){
      clearTimeout(expiry);last="";body.replaceChildren();table.hidden=true;text("LiveInfo",note);
    }
    function cancel(){
      clearTimeout(timer);reader?.abort();reader=null;session="";clear("");
    }
    function draw(data){
      const rows=[],p=state.plan;
      for(const [idx,label] of Object.entries(data.dpiLabels||{})){
        const r=data.rows[idx],t=r?.totals?.[10];
        if(r?.source!=="router"||r.network!=="WAN"||!["TCP","UDP"].includes(r.protocol)||!r.local||!r.remote)continue;
        if(!Array.isArray(t)||![t[1],t[3]].every(n=>Number.isSafeInteger(n)&&n>=0)||!(t[1]||t[3]))continue;
        const app=window.afqApplicationView?.confirmedName(label);
        if(!app)continue;
        const ip=r.local.slice(0,r.local.lastIndexOf(":"));
        if(!p.all&&!(p.selected||[p.client]).includes(ip))continue;
        rows.push([app,r.device||ip,r.protocol+" · "+r.remote,t[1].toLocaleString()+" / "+t[3].toLocaleString(),ip]);
      }
      rows.sort((a,b)=>a[0].localeCompare(b[0])||a[1].localeCompare(b[1])||a[2].localeCompare(b[2]));
      const key=JSON.stringify(rows);
      if(last===key)return;
      last=key;
      text("LiveInfo",rows.length?rows.length+" active connection"+(rows.length===1?"":"s"):"No confirmed nDPI apps with recent traffic. Try opening a new connection.");
      table.hidden=!rows.length;
      body.replaceChildren(...rows.map(row=>{
        const tr=document.createElement("tr");
        headings.forEach((h,i)=>{
          const td=document.createElement("td"),value=document.createElement(i===0?"strong":"div");
          if(i)td.dataset.field=h;
          value.textContent=row[i];
          if(i===1&&row[1]!==row[4]){
            const ip=document.createElement("small");ip.textContent=row[4];value.append(ip);
          }
          td.append(value);tr.append(td);
        });
        return tr;
      }));
    }
    function sync(){
      const available=liveDpi()&&state.everyday?.fresh;
      const hint=!online?"Waiting for router":!liveDpi()?"Everyday nDPI is off":!available?"Waiting for current data":liveCaption;
      text("StockCaption",hint);
      if(!available||!list.open||!visible()){
        cancel();
        if(list.open&&!available)text("LiveInfo",!online||liveDpi()?hint:
          "Start Everyday recognition with Hybrid to see live apps. Discovery results stay with the recording.");
        return;
      }
      const next=JSON.stringify([state.plan.started,state.plan.selected,state.plan.client,state.block,state.activeEye]);
      if(session===next)return;
      cancel();session=next;
      clear("Reading connections…");poll();
    }
    async function poll(){
      if(!session||!visible()||!list.open||!liveDpi())return;
      const op=reader=new AbortController(),limit=setTimeout(()=>op.abort(),5000);
      try{
        const data=await window.AFQ.ubus("rows",{},"anyflowqos",op.signal);
        if(op!==reader||op.signal.aborted||!visible()||!list.open||!liveDpi())return;
        const age=state.now+(Date.now()-received)/1000-data.time;
        if(!Array.isArray(data.rows)||!Number.isFinite(age)||age < -2||age>=6){
          clear("Waiting for a fresh connection sample…");return;
        }
        draw(data);
        clearTimeout(expiry);
        expiry=setTimeout(()=>clear("Waiting for fresh traffic…"),(6-Math.max(0,age))*1000);
      }catch{
        if(op===reader)clear("Connections unavailable. Retrying…");
      }finally{
        clearTimeout(limit);
        if(op===reader){reader=null;timer=setTimeout(poll,2400);}
      }
    }
    list.ontoggle=sync;
    return {sync,cancel};
  })();

  // The RPC still validates the legacy duration and capture preference. Retain
  // them unchanged, independent of the temporary device and recording timer.
  function read(){
    const p=Object.fromEntries(fields.map(id=>[id.toLowerCase(),numeric.includes(id)?Number(el(id).value):el(id).value]));
    p.scope=el("UseList").checked?[...selected].sort():null;
    p.purpose="observe";p.client="";p.discovery=saved?.discovery||"buffered";
    p.seconds=saved?.seconds??120;
    return p;
  }
  // Saved scope is a set of MAC addresses. Group checkboxes edit the same draft.
  const groupRows=new Map();
  let groupsVersion="";
  function buildGroups(){
    const source=deviceGroups(), version=JSON.stringify(source);
    if(version===groupsVersion)return;
    groupsVersion=version;
    const filter=el("GroupFilter"), previous=filter.value;
    filter.replaceChildren(new Option("All devices",""));
    groupRows.clear();
    el("Groups").replaceChildren();
    for(const [id,g] of Object.entries(source).sort((a,b)=>a[1].name.localeCompare(b[1].name))){
      const members=new Map();
      for(const [key,label] of Object.entries(g.members||{})){
        const mac=key.toLowerCase().replace(/-/g,":");
        if(/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac))members.set(mac,String(label||mac).split(" · ")[0]);
      }
      const row=document.createElement("label"),box=document.createElement("input");
      const title=document.createElement("span"),counter=document.createElement("small");
      row.className="dp-device";box.type="checkbox";
      title.textContent=g.name;title.append(counter);row.append(box,title);
      el("Groups").append(row);
      groupRows.set(id,{members,box,counter});
      if(members.size)filter.add(new Option(g.name,id));
      box.onchange=()=>{
        if(box.checked && new Set([...selected,...members.keys()]).size>64)return controls();
        for(const mac of members.keys())box.checked?selected.add(mac):selected.delete(mac);
        controls();
      };
    }
    if([...filter.options].some(o=>o.value===previous))filter.value=previous;
    el("GroupSection").hidden=!groupRows.size;
    filter.hidden=filter.options.length<2;
  }
  const scope=el("Scope"),dpiMenu=afqPick.make("div","afq-choice"),done=afqPick.make("button","afq-done","Done");
  done.type="button";
  const items=afqPick.make("div","ac-list");
  items.append(el("GroupSection"),afqPick.make("strong","","Individual devices"),el("SelectActions"),el("Devices"));
  dpiMenu.append(items);scope.append(dpiMenu);
  const ui=afqPick.setup(dpiMenu,"Find a group or device","#dpGroups label,#dpDevices label",done);
  done.onclick=afqPick.details(scope,el("Selected"),dpiMenu,()=>{ui.reset();controls()});
  ui.search.oninput=()=>controls();
  function syncGroups(lock){
    ui.filter();
    afqPick.set(ui.total,afqPick.number(selected.size)+" selected");
    for(const {members,box,counter} of groupRows.values()){
      let n=0;
      for(const mac of members.keys())if(selected.has(mac))n++;
      box.checked=n>0 && n===members.size;
      box.indeterminate=n>0 && n<members.size;
      const over=selected.size+members.size-n>64;
      box.disabled=lock||!members.size||over;
      counter.textContent=!members.size?"No devices":n+" of "+members.size+" selected"+(over?" · Over limit":"");
    }
    const filter=groupRows.get(el("GroupFilter").value);
    const listed=new Set();
    for(const input of el("Devices").querySelectorAll("input")){
      const show=!filter||filter.members.has(input.value);
      input.closest("label").hidden=!show;
      if(show&&input.value&&!input.closest("label").classList.contains("ac-away"))listed.add(input.value);
    }
    el("All").disabled=lock||!listed.size||new Set([...selected,...listed]).size>64;
    el("None").disabled=lock||![...listed].some(mac=>selected.has(mac));
    text("None",filter||ui.search.value?"Clear listed":"Clear selection");
    return listed;
  }
  el("GroupFilter").onchange=()=>controls();
  function changeListed(check){
    const listed=syncGroups(false);
    if(check&&new Set([...selected,...listed]).size>64)return controls();
    for(const mac of listed)check?selected.add(mac):selected.delete(mac);
    controls();
  }
  function refreshGroups(){
    if(saved&&visible()&&JSON.stringify(deviceGroups())!==groupsVersion){drawDevices();controls();}
  }
  document.addEventListener("policychange",refreshGroups);
  window.AFQ.policyReady?.then(refreshGroups);

  function drawDevices(){
    buildGroups();
    const rows=[], missing=new Set(selected);
    function add(mac,label,note){
      const row=document.createElement("label"),box=document.createElement("input"),
        name=document.createElement("span"),hint=document.createElement("small");
      row.className="dp-device";box.type="checkbox";box.value=mac||"";box.checked=selected.has(mac);
      name.textContent=label;hint.textContent=note;name.append(hint);
      row.append(box,name);rows.push(row);
    }
    for(const [ip,name] of Object.entries(devices).sort(([a],[b])=>a.localeCompare(b,"en",{numeric:true}))){
      const mac=identities[ip]; missing.delete(mac);
      add(mac,name||ip,(name?ip+" · ":"")+(mac||"Device ID unavailable"));
    }
    const known=new Set(Object.values(identities));
    for(const {members} of groupRows.values())for(const [mac,name] of members){
      if(known.has(mac))continue;
      known.add(mac);missing.delete(mac);
      add(mac,name,mac);
    }
    for(const mac of missing)add(mac,mac,"Saved device");
    el("Devices").replaceChildren(...rows);
  }

  el("UseList").onchange=()=>{el("Scope").open=el("UseList").checked;controls();};
  el("Devices").onchange=e=>{
    const box=e.target;
    if(!box.value)return;
    if(!box.checked)selected.delete(box.value);
    else if(selected.size<64)selected.add(box.value);
    controls();
  };
  el("All").onclick=()=>{changeListed(true);};
  el("None").onclick=()=>{changeListed(false);};
  function changed(){
    const p=read();
    return saved && Object.keys(p).some(k=>k==="scope"?JSON.stringify(p.scope)!==JSON.stringify(saved.scope??null):p[k]!==saved[k]);
  }
  // Recording controls are temporary. They never enter read(), changed() or Save.
  let pickedMac="", initialized=false;
  function loadRecording(){
    const select=el("Client"),old=select.value;
    select.replaceChildren(new Option("Choose a device…",""));
    for(const [ip,name] of Object.entries(devices).sort(([a],[b])=>a.localeCompare(b,"en",{numeric:true}))){
      const opt=new Option(name?name+" · "+ip:ip,ip);
      opt.disabled=!identities[ip];
      select.add(opt);
    }
    if(old && pickedMac && identities[old]===pickedMac)select.value=old;
    else pickedMac="";
    const brains=recognitionModes(caps);
    for(const opt of el("RecordBrain").options)opt.disabled=!brains[opt.value];
    if(!initialized){
      el("RecordSeconds").value="120";
      el("Discovery").value="buffered";
      initialized=true;
    }
    if(!brains[el("RecordBrain").value])
      el("RecordBrain").value=Object.keys(brains).find(k=>brains[k])||"";
  }
  function loadSettings(){
    previousMs=null;
    for(const id of fields)el(id).value=saved[id.toLowerCase()];
    // Existing trial presets need an explicit save before continuous use.
    if(!el("Eye").value)el("Eye").value=caps.nf||!caps.copy?"nf":"copy";
    const legacy=saved.purpose==="observe"&&saved.client&&!Array.isArray(saved.scope);
    el("UseList").checked=Array.isArray(saved.scope)||!!legacy;
    selected=new Set(saved.scope||[]);
    if(legacy && identities[saved.client])selected.add(identities[saved.client]);
    drawDevices();
  }
  for(const [id,values] of Object.entries({Packets:[4,8,12,16],Ms:[500,1000,2000,5000],Slots:[16,32,64]})){
    for(const n of values)el(id).add(new Option(n+(id==="Ms"?" ms":""),n));
  }
  const windowField=el("Ms"),windowHint=windowField.nextElementSibling;
  const managed=document.createElement("span");
  managed.id="dpManagedWindow";
  managed.textContent="5 seconds Â· Managed automatically";
  windowField.after(managed);
  const profile=el("Packets");
  for(const option of profile.options) option.textContent="Standard · "+option.value+" packets";
  profile.add(new Option("Adaptive · up to 32",32));
  profile.add(new Option("Extended · up to 64",64));
  let previousMs=null;
  function selectBudget(){
    if(Number(profile.value)>=32){
      if(previousMs===null)previousMs=el("Ms").value;
      el("Ms").value="5000";
    }else if(previousMs!==null){
      el("Ms").value=previousMs;
      previousMs=null;
    }
  }
  function budgetHint(p,tap){
    const s=p.packets>=32?
      "Inspect up to 18 packets for a partial match and 32 for stronger evidence. "+
      (p.packets===64?"Conflicting evidence can extend inspection to 64. This profile copies more traffic. ":"Recommended for everyday use. "):
      p.packets===8&&p.ms===2000&&p.slots===64&&!p.capture&&!tap&&p.brain!=="anyflow"?
      "Standard automatic settings allow up to 18 packets and five seconds for eligible nDPI calls. ":
      "Standard limits apply to nDPI. Native opening checks use their own limits. ";
    return s+(tap?"The bounded tap supplies up to 8 UDP or 16 TCP packets each way and excludes port 443.":"Available packets depend on protocol and direction.");
  }

  const clockTime=n=>Math.floor(n/60)+":"+String(n%60).padStart(2,"0");
  function recordingControls(){
    const rec=state.recording,p=rec?.plan,active=!!rec?.running,other=state.running&&!state.plan?.continuous;
    const ready=online&&rec?.ok,ip=el("Client").value, canRecord=ready&&!other&&caps.pc&&el("RecordBrain").value;
    const legacy=!p && !state.running && state.plan?.purpose==="discover";
    const result=legacy?state:rec, last=result?.plan, report=!!(ready&&!active&&last);
    const elapsed=p?Math.min(p.seconds,Math.max(0,state.now-p.started)):0;
    el("Pick").hidden=active;
    el("Recording").hidden=!active;
    el("Record").hidden=active;
    el("RecordReport").hidden=!report;
    el("RecordClear").hidden=!!legacy;
    el("RecordClear").disabled=pending||!report;
    for(const k of ["Client","Discovery","RecordSeconds","RecordBrain"])el(k).disabled=pending||active||!ready;
    el("Record").disabled=pending||!!releaseId||!!state.changing||active||!canRecord||!pickedMac||identities[ip]!==pickedMac;
    el("RecordStop").disabled=pending||!ready||rec.stage==="Stopping";
    text("RecordStop",rec?.interrupted?"Retry cleanup":"Stop recording");
    el("RecordStage").classList.toggle("on",!!ready&&active&&rec.stage==="Observing");
    text("RecordStage",!ready?"Unavailable":active?(rec.stage==="Observing"?"Recording":rec.stage):report?result.stage:"Idle");
    if(active){
      text("RecordingSummary",(p?.client||"")+" · "+clockTime(elapsed)+" / "+clockTime(p?.seconds||0));
      el("Progress").max=p?.seconds||1;el("Progress").value=elapsed;
    }
    if(report){
      const m=result.metrics, labels=Object.keys(m?.labels||{}).map(n=>window.afqApplicationView?.displayName?.(n)||n);
      text("Recorded",last.client+" · "+new Date(last.started*1000).toLocaleString());
      text("RecordStats",[m?.frames!=null?m.frames.toLocaleString()+" packets":"",m?.drops>0?m.drops+" capture drops":"",
        labels.length?"Apps seen · "+labels.slice(0,12).join(", "):"",last.brain==="ndpi"?"Labels only":""].filter(Boolean).join(" · "));
    }
    let hint=!ready?"Waiting for the recording service.":active?(rec.interrupted?"Recording interrupted. Retry cleanup before recording again.":
      "Watching for new connections until the timer ends. You can close this page and return to review the results."):
      other?"Stop the previous session to record.":!canRecord?"Discovery needs libpcap and an available Brain.":
      "For long queues, choose 10 minutes or start closer to match time. No packet capture file is saved.";
    if(!active&&canRecord&&el("Discovery").value==="immediate")hint+=" Immediate mode may use more CPU.";
    if(!active&&canRecord&&!caps.ndpi)hint+=" Install or repair nDPI to enable Hybrid.";
    if(!active&&caps.offload==="hardware")hint+=" Hardware offload may hide established traffic.";
    text("RecordHint",hint);
  }
  let availability={},releaseId=null;
  const promptKey="anyflowqos.hybrid.install";
  let answered="",hybridRequest=false;
  try{answered=localStorage.getItem(promptKey)||"";}catch{}
  function hybridReady(){
    return !!(online&&availability.six&&recognitionModes(caps).both&&saved?.brain==="anyflow"&&
      !state.release?.install?.busy&&!pending&&!applyId&&!state.changing&&!state.interrupted&&
      !conflict&&!changed()&&!state.recording?.running&&(!state.running||(watching()&&state.plan?.continuous&&state.run)));
  }
  function hybridPrompt(manual=false){
    const modal=el("HybridPrompt"),job=state.release?.install?.installed;
    const ready=hybridReady();
    const offer=el("OfferHybrid");
    offer.hidden=!availability.six||saved?.brain!=="anyflow";
    offer.disabled=!ready;
    el("UseHybrid").disabled=!ready;
    if(!ready||!visible()){
      if(modal.open)modal.close();
      return;
    }
    text("HybridEffect",state.running?"Switching restarts Everyday recognition. Your traffic shaping settings stay unchanged.":
      "Hybrid will be saved for the next time you start Everyday recognition. Recognition stays off for now.");
    if(modal.open||(!manual&&(!job||answered===job)))return;
    if(typeof modal.showModal!=="function"){
      if(!manual)return;
      if(confirm(el("HybridBody").textContent+" "+el("HybridEffect").textContent+" Switch to Hybrid?"))el("UseHybrid").click();
      return;
    }
    modal.showModal();
    if(job){
      answered=job;
      try{localStorage.setItem(promptKey,job);}catch{}
    }
  }
  el("OfferHybrid").onclick=()=>hybridPrompt(true);
  el("KeepAnyFlow").onclick=()=>el("HybridPrompt").close();
  el("UseHybrid").onclick=()=>{
    if(!hybridReady())return;
    el("HybridPrompt").close();
    el("Brain").value="both";
    controls();
    if(el("Save").disabled){
      el("Brain").value="anyflow";controls();
      text("HybridFeedback","Unable to switch now. Check Everyday recognition and try again.");
      return;
    }
    hybridRequest=true;
    text("HybridFeedback","Switching to Hybrid…");
    el("Save").click();
  };
  function releaseControls(){
    const r=state.release;
    if(!r)return;
    el("Releases").hidden=false;
    const current=r.version,up=current===5,check=r.check;
    if(typeof r.six==="boolean")availability=r;
    window.afqApplicationView?.selectRelease?.(current);
    window.afqApplicationView?.syncList?.(r,online,pending||state.changing||releaseId);
    const installed=!!availability.six, busy=!!r.install?.busy;
    const loading=!!(pending||state.changing||busy);
    const repair=!installed&&r.present;
    text("Version",installed?"Installed · 6.0":repair?"Verification failed":"Not installed");
    text("Target",busy?"Working on the router":installed&&caps.joins?"Hybrid available":"AnyFlowDPI works independently");
    text("ReleaseHint",installed?(saved?.brain==="both"?"Hybrid is selected for Everyday recognition.":
      "AnyFlowDPI is selected. Finish any recording and save or discard pending edits before switching."):
      "Downloads nDPI 6.0 from ntop on GitHub and builds it on this router. May take several minutes. Requires free storage, RAM and OpenWrt build tools.");
    text("ReleaseResult",r.install?.message||"");
    const btn=el("SwitchRelease");
    btn.hidden=installed&&!busy;
    el("ConsentRow").hidden=installed||busy;
    btn.textContent=busy?"Installing…":repair?"Repair nDPI":"Install nDPI 6.0";
    btn.classList.add("primary");
    btn.disabled=loading||!online||!el("Consent").checked;
    el("CheckRelease").disabled=loading||!online||!!check?.busy;
    el("CheckRelease").textContent=check?.busy?"Checking…":"Check upstream version";
    if(check){
      const when=check.at?new Date(check.at*1000).toLocaleString():"";
      const newer=check.tag&&check.tag.split(".").map(Number);
      const outside=newer&&(newer[0]>6||newer[0]===6&&(newer[1]>0||newer[2]>0));
      text("Upstream",check.busy?"Checking GitHub…":check.failed?"Couldn’t reach GitHub or verify its response. Try again later.":
        "GitHub · "+check.tag+" · Checked "+when+". "+(outside?"Engine locked to 6.0 until AnyFlowQoS approves a newer release.":"6.0 is the supported release."));
    }
  }
  function releaseResult(reply){
    if(reply.switchId)releaseId=reply.switchId;
    if(!reply.changing&&releaseId){
      const done=reply.changed?.id===releaseId?reply.changed:null;
      const current=reply.release?.version;
      releaseId=null;
      if(!done||done.ok&&done.message!=="nDPI "+current+".0 selected."){
        text("ReleaseResult","Refresh to confirm the selected version.");
      }else text("ReleaseResult",done.message);
    }
  }
  el("CheckRelease").onclick=()=>request("check_release");
  el("Consent").onchange=releaseControls;
  el("SwitchRelease").onclick=()=>{
    if(!el("Consent").checked||!confirm("Install nDPI from ntop and temporary compiler packages from OpenWrt? The router will build the library locally. Your current engine will stay selected."))return;
    request("install_ndpi","personal-non-revenue");
  };

  function controls(){
    releaseControls();
    hybridPrompt();
    const p=read(),group=p.scope!==null,ids=[...new Set(Object.values(identities))];
    const count=ids.filter(id=>selected.has(id)).length;
    const restarting=!!(state.changing||applyId), edited=changed();
    const canRestart=watching()&&state.plan?.continuous&&!!state.run;
    const lock=!!(pending||restarting||state.running&&!canRestart||!online);
    const nf=p.eye==="nf";
    // Our running NFLOG listener owns its group, so a second listener probe
    // reports unavailable. Show the active Eye separately from its fallback.
    const owns=state.running&&state.plan?.eye==="nf"&&!state.fallback;
    const eyes={copy:caps.copy,nf:owns||caps.nf||caps.copy};
    const brains=recognitionModes(caps);
    const blocked=!eyes[p.eye]||!brains[p.brain]||conflict;
    const useTap=!nf||(!owns&&!caps.nf);
    const available=state.everyday?.fresh&&(!useTap||state.everyday?.eye);
    const limitsChanged=saved&&numeric.some(k=>p[k.toLowerCase()]!==saved[k.toLowerCase()]);
    const empty=group&&!p.scope.length;
    el("UseList").disabled=lock;el("Scope").hidden=!group;if(!group)scope.open=false;
    text("ScopeHint",!group?"All LAN devices, including new arrivals.":selected.size?"Only checked devices are watched.":"Choose at least one device to start.");
    el("SelectActions").hidden=false;
    syncGroups(lock);
    text("Selected",afqPick.number(selected.size)+" selected");
    for(const box of el("Devices").querySelectorAll("input")){
      box.checked=selected.has(box.value);
      box.disabled=lock||!box.value||(!box.checked&&selected.size>=64);
    }
    for(const option of el("Eye").options)option.disabled=!eyes[option.value];
    for(const option of el("Brain").options)option.disabled=!brains[option.value];
    for(const id of fields)el(id).disabled=lock;
    const automatic=p.packets>=32;
    windowField.disabled=lock||automatic;
    windowField.hidden=automatic;
    managed.hidden=!automatic;
    const windowHelp=automatic?"Inspection can stop sooner once the connection is identified.":"Time allowed for identification from the first packet.";
    if(windowHint.textContent!==windowHelp)windowHint.textContent=windowHelp;
    el("Capture").disabled=lock||!nf||p.brain==="anyflow";
    text("CaptureHint",!nf||p.brain==="anyflow"?"Requires NFLOG with Hybrid.":
      state.fallback||useTap?"Applies when NFLOG is available. The fallback keeps its own limit.":
      p.capture===0?"Up to 4,096 bytes for the first four packets each way on TCP or UDP port 443. Otherwise 2,048 bytes.":
      "Maximum bytes copied per eligible packet. Packet and time limits still apply.");
    for(const id of fields){
      el(id).closest("label")?.toggleAttribute("data-pending-edit",!!edited && p[id.toLowerCase()]!==saved[id.toLowerCase()]);
    }
    el("UseList").closest("label")?.toggleAttribute("data-pending-edit",!!edited && JSON.stringify(p.scope)!==JSON.stringify(saved.scope??null));
    el("SaveBar").hidden=!edited&&!conflict;
    el("LimitsSave").hidden=el("SaveBar").hidden||!limitsChanged;
    const saving=state.running||restarting;
    const saveLabel=restarting?"Restarting…":saving?"Save & restart":"Save settings";
    text("Save",saveLabel);text("SaveLimits",saveLabel);
    el("SaveLimits").disabled=el("Save").disabled=lock||!edited||blocked||(saving&&(!available||group&&!count));
    el("UndoLimits").disabled=el("Undo").disabled=pending||restarting||(!edited&&!conflict);
    el("Refresh").disabled=pending;
    el("Follow").disabled=lock||!!edited||blocked||(group&&!count)||!available;
    el("Follow").hidden=saving;
    el("Stop").hidden=!saving;
    el("Stop").disabled=pending||restarting||!online;
    text("Stop",state.interrupted?"Retry cleanup":"Stop recognition");
    el("Resume").checked=!!state.resume;
    el("Resume").disabled=pending||restarting||!online||!!state.interrupted||conflict||!!edited||
      (!state.resume&&(empty||state.running&&!state.plan?.continuous));
    const on=watching()&&state.plan?.continuous;
    lamp("Stage",!online?"Unavailable":restarting?"Restarting…":!state.running?"Off":on?"Running":state.interrupted?"Interrupted":state.stage,on&&!restarting);
    const note=restarting?"Restarting Everyday recognition…":conflict?"Settings changed in another tab. Discard edits to reload.":
      blocked?"Choose an available Eye and Brain.":saving&&group&&!count?"Select an available device or uncheck the box for all devices.":
      saving&&!available?"Waiting for the opening reader.":saving?"Only the Everyday Eye restarts. Automatic startup stays "+(state.resume?"on.":"off."):
      empty&&state.resume?"Saving an empty selection turns off automatic startup.":"Save changes before starting recognition.";
    text("Note",note);text("LimitsNote",note);
    let hint=!online?"":state.interrupted?"Recognition was interrupted. Retry cleanup to restart.":
      state.running&&!restarting&&edited?"The current settings stay active until you save.":
      !state.running&&!restarting&&!edited?blocked?note:!available?"Waiting for the AnyFlowQoS reader.":group&&!count?"No selected devices are available.":"":"";
    if(caps.offload==="hardware"||caps.offload==="software")hint+=" Flow offload may hide some traffic.";
    text("EverydayHint",hint);
    text("ResumeHint",!online||restarting||!state.resume||state.interrupted?"":state.running?"Stop recognition also turns off automatic startup.":"Recognition will start when the router restarts.");
    text("EyeHint",state.fallback?"NFLOG unavailable. Bounded libpcap is watching new connections.":
      nf&&useTap&&online?"NFLOG unavailable. Recognition will use bounded libpcap.":
      nf?"Checks the first packets of new connections.":"Uses the existing opening reader. Fewer web apps may be identified.");
    text("BrainHint",!caps.joins?"AnyFlowDPI is unavailable. Check the installation.":
      !caps.ndpi?"Hybrid is unavailable. Install or repair nDPI, or select AnyFlowDPI.":
      p.brain==="both"?"AnyFlowDPI checks saved flows. nDPI adds app names.":"Checks saved flows without nDPI.");
    text("BudgetHint",budgetHint(p,useTap||state.fallback));
    recordingControls();
  }
  function render(){
    renderStock();
    window.afqDiscovery?.render(state.recording?.plan?state.recording:state);
  }
  async function request(action,payload=""){
    if(pending)return;
    clearTimeout(timer);
    const checking=action==="status"||action==="poll";
    // A button or tab change can preempt a read, never a control request.
    reader?.abort();
    const readOp=reader=checking?new AbortController():null;
    const deadline=checking?setTimeout(()=>readOp.abort(),6000):null;
    let reload=false;
    if(!checking){
      if(action==="apply"||action==="save")text("ChangeMessage","");
      pending=true;controls();
    }
    try {
      const args=checking?{full:action==="status",probe:action==="poll"&&!state.running,light:action==="poll"}:{action,revision,text:action==="save"?JSON.stringify(read()):payload};
      const reply=await window.AFQ.ubus(checking?"status":"control",args,"anyflowqos.dpi",readOp?.signal);
      if(readOp!==reader)return;
      if(!reply.ok)throw Error(reply.error||"Unable to reach the DPI service.");
      received=Date.now();
      text("Checked","Last checked "+new Date().toLocaleTimeString());
      if(reply.accepted)applyId=reply.accepted;
      releaseResult(reply);
      if(!reply.settings && (state.release?.install?.busy!==reply.release?.install?.busy ||
          state.release?.install?.message!==reply.release?.install?.message))reload=true;
      if(!reply.settings && reply.release?.serial!==state.release?.serial)reload=true;
      if(!reply.settings&&state.release?.install?.installed!==reply.release?.install?.installed)reload=true;
      // A full read confirms the committed revision, even after a closed tab,
      // a polling gap or a failed Worker start that restored the old plan.
      if(!reply.settings&&!reply.changing&&(applyId||state.changing||
        (reply.revision!=null&&reply.revision!==revision)))reload=true;
      let applied=false;
      if(reply.settings&&!reply.changing&&applyId){
        const result=reply.changed?.id===applyId?reply.changed:null;
        applied=!!result?.ok&&reply.revision===revision+1;
        el("ChangeMessage").dataset.error=String(!applied);
        text("ChangeMessage",applied?"Saved. Everyday recognition restarted.":result?.ok===false?result.message:"Settings changed. Check the current selection.");
        applyId=null;
      }
      const rec=reply.recording,last=state.recording;
      if(action==="poll"&&rec?.plan&&!rec.running){
        if(!last?.running&&last?.plan?.id===rec.plan.id&&last.stage===rec.stage)reply.recording=last;
        else reload=true;
      }
      if(reply.probe){
        state.release=reply.release;
        if(reply.changing!==state.changing)reload=true;
        reload=reload||last?.plan?.id!==rec?.plan?.id||last?.running!==rec?.running;
        if(!reload)state.recording=reply.recording;
        state.everyday=reply.everyday;state.now=reply.now;renderStock();
        reload=reload||reply.resume!==state.resume||reply.stage!==state.stage||reply.plan?.started!==state.plan?.started;
        return;
      }
      if(reply.settings){
        const preserve=changed()&&action!=="save"&&!applied;
        // Keep streaming status even when another tab saved a different plan.
        conflict=!!preserve&&(conflict||revision!==reply.revision);
        const draft=preserve?read():null;
        saved={capture:0,...reply.settings};revision=reply.revision;devices=reply.devices;identities=reply.identities||{};caps=reply.caps;
        if(draft){const original=saved;saved=draft;loadSettings();saved=original;}
        else loadSettings();
        loadRecording();
        if(!changed())conflict=false;
      }
      reload=reload||state.running&&!reply.running&&!reply.settings&&!reply.changing;
      if(action!=="poll"||failures)text("Error","");
      if(action==="save"){text("ChangeMessage","Settings saved.");el("ChangeMessage").dataset.error="false";}
      failures=0;online=true;state=reply;render();
      if(hybridRequest&&reply.settings&&!applyId&&!reply.changing){
        hybridRequest=false;
        text("HybridFeedback",saved.brain==="both"?"Hybrid saved for Everyday recognition.":
          "Hybrid was not applied. Check Everyday recognition.");
        if(saved.brain!=="both"){loadSettings();controls();}
      }
    } catch(e) {
      if(readOp!==reader)return;
      if(hybridRequest&&(action==="save"||action==="apply")){
        hybridRequest=false;loadSettings();reload=true;
        text("HybridFeedback",e.message||"Could not verify the switch. Refresh Everyday recognition.");
      }
      if(["apply","release","check_release"].includes(action))reload=true;
      text("Error",e.message||"Check your LuCI login and refresh.");
      if(checking){
        failures++;online=false;text("Stage","Status unavailable");text("Checked","");renderStock();
        window.afqDiscovery?.render(null);
      }
    } finally {
      clearTimeout(deadline);
      if(readOp===reader){
        reader=null;pending=false;controls();
        const delay=reload?100:failures?Math.min(30000,4000*2**(failures-1)):state.changing||state.release?.check?.busy?750:(state.running||state.recording?.running)?1500:4000;
        if(visible())timer=setTimeout(()=>request(reload||!online?"status":"poll"),delay);
      }
    }
  }
  for(const id of fields)el(id).onchange=controls;
  el("Packets").onchange=()=>{selectBudget();controls();};
  el("UndoLimits").onclick=el("Undo").onclick=()=>{conflict=false;loadSettings();text("Error","");text("ChangeMessage","");controls();};
  el("Refresh").onclick=()=>request("status");
  el("SaveLimits").onclick=el("Save").onclick=()=>state.running?
    request("apply",JSON.stringify({run:state.run,settings:read()})):request("save");
  el("EverydayCard").addEventListener("change",()=>text("ChangeMessage",""));
  el("Diagnostics").addEventListener("change",()=>text("ChangeMessage",""));
  el("Discovery").onchange=controls;
  el("Client").onchange=()=>{pickedMac=identities[el("Client").value]||"";controls();};
  el("RecordBrain").onchange=controls;
  el("Record").onclick=()=>{
    const previous=state.recording?.plan?.id||"";
    if(previous&&!confirm("Replace the last Discovery recording? Saved flows will stay in the Flow Library."))return;
    request("record",JSON.stringify({client:el("Client").value,mac:pickedMac,seconds:Number(el("RecordSeconds").value),
      eye:el("Discovery").value,brain:el("RecordBrain").value,previous}));
  };
  el("RecordStop").onclick=()=>request("stop_record",state.recording?.id||state.recording?.plan?.id||"");
  el("RecordClear").onclick=()=>{
    if(confirm("Clear this recording? Saved flows will stay in the Flow Library."))request("clear_record",state.recording.plan.id);
  };
  el("Resume").onchange=()=>request(el("Resume").checked?"remember":"forget");
  el("Follow").onclick=()=>request("follow");
  el("Stop").onclick=()=>request("stop");
  function visibility(){
    clearTimeout(timer);
    if(visible())request("status");
    else {
      if(el("HybridPrompt").open)el("HybridPrompt").close();
      live.cancel();
      if(reader){const old=reader;reader=null;old.abort();}
    }
  }
  new MutationObserver(visibility).observe(panel,{attributeFilter:["hidden"]});
  document.addEventListener("visibilitychange",visibility);
  document.addEventListener("routerstatus",()=>{if(visible())renderStock();});
  controls();visibility();
})(()=>{try{return state.deviceGroups||{};}catch{return {};}});
