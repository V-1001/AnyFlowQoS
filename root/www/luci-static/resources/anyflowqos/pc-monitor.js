"use strict";
(async function () {
  if (!AFQ.live) return;
  const picker = $("monitorSource");
  // On the router (LuCI) only real router data: no PC collector, no simulated network or simulation panel, so the
  // Connection source menu (one choice) stays hidden.
  $("sourceLabel").hidden = AFQ.router;
  if (AFQ.router) {
    for (const o of [...picker.options]) if (o.value === "pc" || o.value === "demo") o.remove();
    document.querySelector(".game-sim")?.remove();
  }
  picker.value = localStorage.getItem("anyflow-monitor-source") || (AFQ.router ? "router" : "pc");
  if (AFQ.router && picker.value === "pc") picker.value = "router";
  let timer, generation = 0, routerSeen = null, routerSeenAt = 0;
  const filters = {pc:new Map(), router:new Map(), demo:valueFilters};
  let chosenPeer="",watch=null,watchAttempt=0;
  // Router Device filter and View, kept across reloads. Devices stay listed for 5 minutes after their last connection.
  const deviceList=$("deviceChoices"), viewMenu=$("routerGroupBy"), seenDevices=new Map();
  const deviceKey="anyflow-router-devices";
  try{
    const stored=localStorage.getItem(deviceKey);
    if(stored===null){
      const oldDevice=localStorage.getItem("anyflow-router-device");
      if(oldDevice)routerDevices=new Set([oldDevice]);
    }else{
      const picks=JSON.parse(stored);
      if(Array.isArray(picks) && picks.every(name=>typeof name==="string"))routerDevices=new Set(picks);
    }
  }catch{}
  try{
    const view=localStorage.getItem("anyflow-router-view");
    if(["app","app-device","device","none"].includes(view))routerGroupBy=view;
  }catch{}
  viewMenu.value=routerGroupBy;
  let deviceListKey="";
  function refreshDeviceMenu(rows){
    const now=Date.now();
    for(const row of rows)if(row.device)seenDevices.set(row.device,now);
    for(const [name,seen] of seenDevices)if(now-seen>300000)seenDevices.delete(name);
    const names=[...new Set([...seenDevices.keys(),...(routerDevices || [])])].sort((a,b)=>a.localeCompare(b));
    const key=JSON.stringify(names.map(name=>[name,seenDevices.has(name)]));
    if(key!==deviceListKey){
      const focused=deviceList.contains(document.activeElement)?document.activeElement.value:null;
      deviceList.replaceChildren(...names.map(name=>{
        const label=document.createElement("label"), input=document.createElement("input");
        input.type="checkbox";input.value=name;
        label.append(input,name+(seenDevices.has(name)?"":" (not seen recently)"));
        return label;
      }));
      if(focused!==null)[...deviceList.querySelectorAll("input")].find(input=>input.value===focused)?.focus();
      deviceListKey=key;
    }
    for(const input of deviceList.querySelectorAll("input"))input.checked=routerDevices===null || routerDevices.has(input.value);
    counts();

  }
  function selectDevices(picks){
    routerDevices=picks;
    try{localStorage.setItem(deviceKey,JSON.stringify(picks===null?null:[...picks]));}catch{}
    refreshDeviceMenu([]);
    renderConnectionStats(flows);
  }
  $("deviceSelectAll").onclick=()=>selectDevices(null);
  $("deviceClearAll").onclick=()=>selectDevices(new Set());
  deviceList.onchange=()=>selectDevices(new Set([...deviceList.querySelectorAll("input:checked")].map(input=>input.value)));
  const devicePanel=$("devicePanel");
  const filterUI=afqPick.setup(devicePanel,"Find a device","#deviceChoices label",devicePanel.lastElementChild);
  function counts(){
    if(!devicePanel.matches(":popover-open"))return;
    filterUI.filter();
    afqPick.set(filterUI.total,routerDevices===null?"All devices":afqPick.number(routerDevices.size)+" selected");
  }
  devicePanel.addEventListener("toggle",()=>{
    trackConnectionPicker(devicePanel,"device");
    const button=$("connectionHead").querySelector('[popovertarget="devicePanel"]');
    if(button && devicePanel.matches(":popover-open")){filterUI.reset();counts();filterUI.search.focus({preventScroll:true})}
  });
  refreshDeviceMenu([]);
  viewMenu.onchange=()=>{
    routerGroupBy=viewMenu.value;
    try{localStorage.setItem("anyflow-router-view",routerGroupBy);}catch{}
    renderConnectionStats(flows);
  };
  const dismissedPrompts=new Set();
  const baseTitle=document.title;
  function alertTitle(on){ document.title=on?"● New connection found · "+baseTitle:baseTitle; }
  function stopWatch(){
    watchAttempt++;
    alertTitle(false);
    dismissedPrompts.clear();
    if(watch)recordingRequest({action:"unwatch",id:watch.id}).catch(()=>{});
    watch=null;
  }
  dialog.addEventListener("close",stopWatch);
  let analysisDevice="";
  const analysisDevices=new Map();
  function deviceControl(){
    return liveSource==="router"?'<label>Device<select id="analysisDevice"></select></label>':"";
  }
  function refreshAnalysisDevices(){
    const select=$("analysisDevice");
    if(!select || !dialog.open)return;
    for(const device of AFQ.devices || []){
      const key=device.mac?.toLowerCase() || device.ip;
      if(key)analysisDevices.set(key,[device.name,device.ip].filter(Boolean).join(" · ") || key);
    }
    for(const row of pcSockets){
      const key=analysisKey(row);
      if(key && !analysisDevices.has(key)){
        const ip=analysisIP(row);
        analysisDevices.set(key,row.device && row.device!==ip?row.device+" · "+ip:ip || key);
      }
    }
    const choices=[...analysisDevices].sort((a,b)=>a[1].localeCompare(b[1]));
    const signature=JSON.stringify(choices);
    if(select.dataset.choices!==signature){
      select.replaceChildren(new Option("Any",""),...choices.map(([key,label])=>new Option(label,key)));
      select.value=analysisDevice;
      select.dataset.choices=signature;
    }
  }
  function bindAnalysisDevice(){
    const select=$("analysisDevice");
    if(!select)return;
    refreshAnalysisDevices();
    select.onchange=()=>{
      analysisDevice=select.value;
      chosenPeer="";
      dismissedPrompts.clear();
      updateAnalysis();
    };
  }
  function matchesDevice(row){
    return liveSource!=="router" || !analysisDevice || analysisKey(row)===analysisDevice;
  }
  function openEntry(){
    stopWatch();
    show('<h2>Analyze flow · '+(liveSource==="router"?"This router":"This PC")+'</h2><p>Pick how to find the game connection. For best accuracy, close unrelated network apps, then play normally through different situations while recording. A varied 2–3 minutes beats a long idle one.</p>'+
      deviceControl()+'<div class="flow-options">'+
        '<section class="flow-option"><h3>Not in a match yet</h3><p>Click Watch while you are in the menu, then join a match or channel. Give it about 10 seconds after you join: AnyFlowQoS waits for a steady two-way connection, then asks you to confirm it.</p>'+
          '<button class="primary" id="armFlow">Watch for a new connection</button><p id="watchStatus" class="option-status" role="status"></p></section>'+
        '<section class="flow-option"><h3>Already in a match</h3><p>Pick from the connections running right now. The steadiest two-way connection is listed first and marked ★.</p>'+
          '<button id="existingFlow">Choose an active connection</button></section>'+
      '</div>');
    backArrow(()=>dialog.close());
    bindAnalysisDevice();
    $("existingFlow").onclick=()=>openPicker("");
    $("armFlow").onclick=async()=>{
      const button=$("armFlow"),term="",attempt=++watchAttempt;
      button.disabled=true;
      $("watchStatus").textContent=liveSource==="router"?"Starting the router watch…":"Starting the Ethernet monitor…";
      try{
        let info;
        for(let i=0;i<12;i++){
          if(attempt!==watchAttempt || !button.isConnected || !dialog.open)return;
          if(liveSource!=="router")await fetch("http://127.0.0.1:8797/connections",{signal:AbortSignal.timeout(10000)});
          try{info=await recordingRequest({action:"watch"});break;}
          catch(error){if(error.message!=="409" || i===11)throw error;}
          await new Promise(resolve=>setTimeout(resolve,500));
        }
        if(attempt!==watchAttempt || !button.isConnected || !dialog.open){
          if(info)recordingRequest({action:"unwatch",id:info.id}).catch(()=>{});
          return;
        }
        watch={...info,term};
        openPicker(term,"",true);
        update();
      }catch{
        if(button.isConnected){button.disabled=false;$("watchStatus").textContent=liveSource==="router"?"Could not start the watch on the router. Check that AnyFlowQoS is in Monitor only or Active, then try again.":"Could not start the watch. Check the local Ethernet collector and try again.";}
      }
    };
  }
  function updateAnalysis(){
    refreshAnalysisDevices();
    const list=$("liveCandidates");
    if(!list || !dialog.open)return;
    // Router-style: connections are found by address, never by process name.
    const term=$("processFilter").value.trim().toLowerCase();
    const source=watch?watchCandidates(pcConnections,watch):pcConnections;
    const rows=source.filter(r=>matchesDevice(r) && r.sample && (r.remote+" "+r.protocol).toLowerCase().includes(term))
      .sort((a,b)=>steadySeconds(b)-steadySeconds(a) || (b.sample.pps||0)-(a.sample.pps||0) || a.remote.localeCompare(b.remote));
    const leaders=steadyLeaders(rows);
    // Equally steady peers: prefer the clearly busier one (rows are sorted by packet rate within a tie).
    // A single connection that looks like a game or a call (traffic shape) wins the recommendation; otherwise the
    // steadiest, clearly busiest one does.
    const likely=typeof looksLike==="function" ? rows.filter(r=>["game","voice"].includes(looksLike(r)?.kind)) : [];
    const games=likely.filter(r=>looksLike(r)?.kind==="game");
    const recommended=games.length===1 ? games[0] : likely.length===1 ? likely[0] : leaders.length===1 ? leaders[0] :
      leaders.length>1 && (leaders[0].sample.pps||0)>=1.5*(leaders[1].sample.pps||0) ? leaders[0] : null;
    list.replaceChildren(...rows.map(r=>new Option(
      (r===recommended?"★ Recommended · ":leaders.includes(r)?"Possible match · ":"")+(liveSource==="router"?r.device+" · ":"")+r.protocol+" · "+r.remote+
      (typeof looksLike==="function" && looksLike(r)?" · "+looksLike(r).text:"")+
      (typeof routerOrg==="function" && routerOrg(r)?" · "+routerOrg(r):r.sample.owner?" · "+r.sample.owner.org:"")+(r.activity?" · matches "+r.activity:""),r.id)));
    if(chosenPeer || recommended)list.value=chosenPeer || recommended.id;
    else list.selectedIndex=-1;
    $("inspectCandidate").disabled=!list.value;
    describeSelection();
    const prompt=$("joinPrompt");
    if(prompt){
      const found=watch && recommended && !dismissedPrompts.has(recommended.id) ? recommended : null;
      prompt.hidden=!found;
      alertTitle(Boolean(found));
      if(found){
        $("joinPromptText").textContent=(liveSource==="router"?found.device+" · ":"")+found.protocol+" · "+found.remote+(found.sample.owner?" · "+found.sample.owner.org:"")+
          " · two-way traffic in "+steadySeconds(found)+" of the last 10 seconds"+(found.activity?" · matches saved flow "+found.activity:"");
        prompt.dataset.peer=found.id;
      }
    }
    if(watch && !rows.length && pcMetricsReady){
      $("candidateStatus").textContent="Watching. Join the match or channel now. New connections will appear here within a few seconds.";
      return;
    }
    if(watch && !recommended && !leaders.length && rows.length && pcMetricsReady){
      const best=rows[0],seen=Math.min(steadySeconds(best),7);
      $("candidateStatus").textContent="New connection found: "+best.protocol+" · "+best.remote+". Checking that it is steady ("+seen+" of 7 seconds)… Keep playing, this takes about 10 seconds.";
      return;
    }
    $("candidateStatus").textContent=!pcMetricsReady?(liveSource==="router"?"Waiting for router connections":"Waiting for the Ethernet collector"):
      recommended?"Recommended for inspection: "+recommended.remote+" exchanged packets in both directions in "+steadySeconds(recommended)+" of the last 10 seconds. Any listed peer can be selected.":
      leaders.length?"Several peers show equally steady two-way traffic. Select one to inspect.":
      rows.length?"No clear recommendation yet. Look for traffic in both directions in at least 7 of the last 10 seconds, or select any peer.":"Waiting for matching traffic…";
  }
  function describeSelection(){
    const row=pcConnections.find(r=>r.id===$("liveCandidates").value);
    $("peerDetail").textContent=row?row.protocol+" · "+row.remote+(row.sample.owner?" · "+row.sample.owner.org:"")+" · ↑ "+row.sample.packets.up+" / ↓ "+row.sample.packets.down+" packets · two-way in "+row.twoWaySeconds+" of the last 10 seconds":"";
  }
  $("analyze").onclick=()=>{
    if(!pcTableActive){discover();return;}
    if(savedRecording()){displayRecording();return;}
    analysisDevices.clear();
    analysisDevice="";
    openEntry();
  };
  function openPicker(term="",selected="",watching=false){
    show((watching?'<h2>Watching for a new connection</h2><p>Join the match or channel now. After you join, allow about 10 seconds: AnyFlowQoS waits until the new connection shows steady two-way traffic before asking you to confirm it. Watching lasts up to 10 minutes.</p>':'<h2>Choose an active connection</h2>')+
      deviceControl()+(watching?'<div id="joinPrompt" class="hint" hidden><p><strong>New steady two-way connection found. Did you just join a match or server?</strong></p><p id="joinPromptText"></p>'+
        '<button class="primary" id="joinYes">Yes, record this connection</button> <button id="joinNo">Not yet, keep watching</button></div>':'')+
      '<label>Filter by server IP or port (optional)<input id="processFilter" type="text" placeholder="e.g. 166.117 or 8572"></label>'+
      '<label>Observed connections<select id="liveCandidates" size="5"></select></label><p id="peerDetail"></p><p id="candidateStatus" role="status"></p>'+
      '<button class="primary" id="inspectCandidate" disabled>'+(watching?'Confirm and set recording time':'Inspect selected connection')+'</button>');
    backArrow(openEntry);
    bindAnalysisDevice();
    chosenPeer=selected;
    $("processFilter").value=term;
    $("processFilter").oninput=()=>{chosenPeer="";if(watch)watch.term=$("processFilter").value.trim().toLowerCase();updateAnalysis();};
    if(watching){
      $("joinYes").onclick=()=>{
        const row=pcConnections.find(r=>r.id===$("joinPrompt").dataset.peer);
        if(!row || !matchesDevice(row) || !watch || !watchCandidates([row],watch).length){updateAnalysis();return;}
        stopWatch();configureRecording(row,openEntry);
      };
      $("joinNo").onclick=()=>{dismissedPrompts.add($("joinPrompt").dataset.peer);updateAnalysis();};
    }
    $("liveCandidates").onchange=()=>{chosenPeer=$("liveCandidates").value;$("inspectCandidate").disabled=!chosenPeer;describeSelection();};
    $("inspectCandidate").onclick=()=>{
      const filter=$("processFilter").value, peer=$("liveCandidates").value;
      if(watching){
        const row=pcConnections.find(r=>r.id===peer);
        if(!row || !matchesDevice(row) || !watch || !watchCandidates([row],watch).length){updateAnalysis();return;}
        stopWatch();configureRecording(row,openEntry);
      }else if(pcConnections.some(row=>row.id===peer && matchesDevice(row)))inspect(peer,()=>openPicker(filter,peer));
    };
    updateAnalysis();
    $("processFilter").focus();
  }
  function update() {
    const live = picker.value === "pc" || picker.value === "router";
    const router = picker.value === "router";
    // A watch belongs to one connection source: switching source ends it.
    if (watch && liveSource !== (router ? "router" : "pc")) stopWatch();
    liveSource = router ? "router" : "pc";
    pcTableActive = live;
    pcMetricsReady = false;
    valueFilters = live ? filters[liveSource] : filters.demo;
    $("pcView").hidden = !live;
    $("routerControls").hidden = !router;
    renderConnectionStats(flows);
    $("demoLabel").hidden = AFQ.router === true;
    $("demoLabel").textContent = router ? "Preview · live router connections (read-only)" : live ? "Preview · live PC connections" : "Simulated network";
    const version = ++generation;
    clearTimeout(timer);
    if (!live || (document.hidden && !watch) || $("monitor").hidden) return;
    if (AFQ.router) $("pcStatus").textContent = "Updating connections…";
    async function poll() {
      try {
        const response = await fetch(router ? "http://127.0.0.1:8798/connections" : "http://127.0.0.1:8797/connections", {signal:AbortSignal.timeout(15000)});
        if (!response.ok) throw Error();
        const snapshot = await response.json();
        if (version !== generation) return;
        if (router) {
          interestHistory.begin(snapshot);
          window.afqActivity?.receive(snapshot);
          if(snapshot.traffic?.length) document.dispatchEvent(new CustomEvent("afqtraffic",{detail:snapshot}));
          if(snapshot.status==="Starting router connections"){
            pcMetricsReady=false;
            $("recentHostList")?.onpeerupdate?.();
            $("pcStatus").textContent="Waiting for a fresh router sample…";
            timer=setTimeout(poll,1000);
            return;
          }
          // Analyze flow on the router: a connection's "lifetime" is the watcher run (generation) plus the time the
          // router first saw it, so Watch for a new connection only offers connections opened after the watch began.
          for (const row of snapshot.rows || []) {
            const m = /^router:(\d+):/.exec(row.tcpStream || "");
            if (m) row.earlyInspection = {lifetimeId: JSON.stringify([snapshot.generation, Number(m[1])]), origin: row.protocol === "TCP" ? "tcp-syn" : "udp"};
          }
          if(watch && (watch.generation!==snapshot.generation || Date.now()/1000-watch.start>=600)){
            openEntry();
            $("watchStatus").textContent="The watch ended. Start another watch before opening a new connection.";
          }
          pcSockets = snapshot.rows;
          pcMetricsReady = snapshot.status === "Listening on router";
          refreshDeviceMenu(snapshot.rows);
          if (!AFQ.router) {
            routerCake = snapshot.cake || {active:false};
            // Debug: ?simulate=cake-off shows the shaping-off card without touching the router.
            if (new URLSearchParams(location.search).get("simulate") === "cake-off") routerCake = {active:false};
            routerWan = snapshot.wan || null;
          }
          $("pcStatus").textContent = (AFQ.router ? "This router" : "Router "+snapshot.host)+" · "+snapshot.status+" · "+snapshot.devices+" LAN device"+(snapshot.devices===1?"":"s")+" active · "+
            // The router lists busy connections in full and only counts idle ones (at most 400 rows).
            (snapshot.idle?.count?snapshot.idle.count+" idle connection"+(snapshot.idle.count===1?"":"s")+" not listed · ":"")+
            (snapshot.hidden?snapshot.hidden+" quieter connection"+(snapshot.hidden===1?"":"s")+" over the 400-row limit not listed · ":"")+new Date().toLocaleTimeString();
          renderConnectionStats(flows);
          updateAnalysis();
          $("nextPeer")?.onpeerupdate?.();
        $("inspectWindow")?.onpeerupdate?.();
        $("recentHostList")?.onpeerupdate?.();
          if(snapshot.stoppedObservation && snapshot.stoppedObservation===savedRecording()?.id)
            $("finishRecording")?.click();
          timer = setTimeout(poll, 2000);   // the router refreshes connections every 2 s; polling faster only loads rpcd
          return;
        }
        if(watch && (watch.generation!==snapshot.generation || Date.now()/1000-watch.start>=600)){
          openEntry();
          $("watchStatus").textContent="The watch ended. Start another watch before opening a new connection.";
        }
        pcSockets = snapshot.rows;
        interestHistory.begin(null);
        pcMetricsReady = snapshot.status==="Listening on Ethernet";
        // Is the router bridge running? Then point at the router view, which shows the tags the router applies.
        if (routerSeen === null || Date.now() - routerSeenAt > 60000) {
          routerSeenAt = Date.now();
          fetch("http://127.0.0.1:8798/connections", {signal:AbortSignal.timeout(3000)}).then(r => {routerSeen = r.ok;}).catch(() => {routerSeen = false;});
        }
        $("pcStatus").textContent = snapshot.status+" · "+new Date().toLocaleTimeString()+(routerSeen?" · Router detected: switch the source to This router to see the tags the router applies.":"");
        renderConnectionStats(flows);
        updateAnalysis();
        $("nextPeer")?.onpeerupdate?.();
        $("inspectWindow")?.onpeerupdate?.();
        $("recentHostList")?.onpeerupdate?.();
        if(snapshot.stoppedObservation && snapshot.stoppedObservation===savedRecording()?.id)
          $("finishRecording")?.click();
      } catch {
        if (version !== generation) return;
        pcMetricsReady = false;
        pcSockets = [];
        if (router && !AFQ.router) routerCake = null;
        renderConnectionStats(flows);
        updateAnalysis();
        $("nextPeer")?.onpeerupdate?.();
        $("inspectWindow")?.onpeerupdate?.();
        $("recentHostList")?.onpeerupdate?.();
        $("pcStatus").textContent = router ? (AFQ.router ? (window.AFQ_LOGIN_EXPIRED ? "Your LuCI login has expired. Reload this page (Ctrl+F5) and log in again." : "Couldn’t read router statistics. Retrying automatically…") : "Router bridge unavailable. Start it with tools\\start_router_bridge.ps1.") : "Local Windows collector unavailable";
      }
      if (version === generation) timer = setTimeout(poll, 3000);
    }
    poll();
  }
  picker.onchange = () => {
    localStorage.setItem("anyflow-monitor-source", picker.value);
    update();
  };
  document.addEventListener("viewchange", update);
  document.addEventListener("visibilitychange", update);
  update();
  if (AFQ.router) return;   // the archived capture import below is PC preview only (ow-range.json is not shipped)
  const importing=new URLSearchParams(location.search).get("import")==="ow-range";
  const archivedSamples=Object.values(state.profiles).flatMap(p=>[p.sample,...observations(p)])
    .filter(s=>s?.captureId==="ow-range-20261125-114311" && s.sizeReplay?.version!==2);
  if(!importing && !archivedSamples.length)return;
  const result = await fetch("ow-range.json", {cache:"no-store"});
  if (!result.ok) throw Error("Capture import unavailable");
  const sample = await result.json();
  if(archivedSamples.length){
    for(const ref of archivedSamples)Object.assign(ref,{meanFrameBytes:sample.meanFrameBytes,process:sample.process,sizeReplay:sample.sizeReplay});
    localStorage.setItem("anyflow-demo-v1",JSON.stringify(state));
    refreshPolicies();
  }
  if(!importing)return;
  if (!state.captureImports?.includes(sample.captureId)) {
    const entry = Object.entries(state.profiles).find(([,p]) => p.name.toLowerCase() === "overwatch");
    const key = entry?.[0] || "capture-" + sample.captureId;
    const profile = entry?.[1] || {name:"Overwatch",group:state.groups.Gaming?"Gaming":"Unassigned"};
    state.profiles[key] = {...profile, sample, samples:[...observations(profile),sample],
      servers:[...new Set([...(profile.servers || []),endpoint(sample)])]};
    state.captureImports = [...(state.captureImports || []),sample.captureId];
    localStorage.setItem("anyflow-demo-v1",JSON.stringify(state));
    refreshPolicies();
  }
  const url = new URL(location.href);
  url.searchParams.delete("import");
  history.replaceState(null,"",url);
})();
