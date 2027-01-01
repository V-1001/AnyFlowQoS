"use strict";
const recordingKey="anyflow-pending-observation";
function savedRecording(){
  return JSON.parse(sessionStorage.getItem(recordingKey) || "null");
}
async function recordingRequest(body){
  const response=await fetch("http://127.0.0.1:8797/observe",{
    method:"POST", body:JSON.stringify(body), signal:AbortSignal.timeout(10000)
  });
  if(!response.ok)throw Error(String(response.status));
  return response.json();
}
function analysisIP(row){
  return String(row.local || "").replace(/:\d+$/, "").replace(/^\[(.*)\]$/, "$1");
}
function analysisKey(row){
  const ip=analysisIP(row);
  return row.deviceMac?.toLowerCase() || (ip && AFQ.devices?.find(device=>device.ip===ip)?.mac?.toLowerCase()) || ip;
}
function configureRecording(row,back){
  if(savedRecording()){displayRecording();return;}
  show('<h2>Analyze this flow</h2><p>'+escapeText((row.source==="router"?row.device+" · ":"")+row.protocol+" · "+row.remote)+'</p>'+
    '<p>Record this peer while you play. If this connection closes or goes quiet, the timer pauses. Confirm the next peer to continue with a separate recording, or finish with the recordings already collected.</p>'+
    '<div class="hint"><p><strong>For an accurate recording</strong></p><ul>'+
    '<li><strong>Play normally, and mix it up.</strong> Move through different situations: towns, fights, busy and quiet areas. Variety matters more than length.</li>'+
    '<li><strong>Only this connection is recorded.</strong> Start once you are in the match or on the channel. The main menu and lobby usually use other connections and are not saved. If you leave the match, the recording pauses.</li>'+
    '<li><strong>Don\'t stand still or go AFK.</strong> 10 minutes in one spot teaches less than 2–3 varied minutes.</li>'+
    '<li><strong>2–3 minutes is usually enough.</strong> To strengthen a flow, record again on another channel, server or match rather than recording longer.</li>'+
    '<li><strong>Close other network apps on this device</strong> (voice chat, downloads, video) so they don\'t blend in.</li></ul></div>'+
    '<form id="recordForm"><label>Duration<select id="recordLength"><option value="2">2 minutes</option><option value="5">5 minutes</option><option value="8">8 minutes</option><option value="10">10 minutes</option><option value="custom">Custom</option></select></label>'+
    '<label id="customLength" hidden>Minutes (2–10)<input type="number" required min="2" max="10" step="1" value="3" disabled></label>'+
    (row.source==="router"?'<p class="hint"><small>The router records this connection from its own counters every 2 seconds: packets and bytes each way. It never stores packet contents.</small></p>':
    '<label><input type="checkbox" id="packetExport"> Allow packet capture export for this segment</label><p>Includes private packet contents for this peer. Held in memory up to 4 MiB. Download within one minute of capture ending.</p>')+
    '<button class="primary">Start recording</button><p role="status" id="recordError"></p></form>');
  const custom=$("customLength").querySelector("input");
  backArrow(back);
  $("recordLength").onchange=()=>{custom.disabled=$("customLength").hidden=$("recordLength").value!=="custom";};
  $("recordForm").onsubmit=async event=>{
    event.preventDefault();
    const button=event.target.querySelector("button");
    button.disabled=true;
    try{
      const seconds=60*Number(custom.disabled?$("recordLength").value:custom.value);
      const packetExport=$("packetExport")?.checked===true;
      const info=await recordingRequest({action:"start",peer:[row.protocol,row.local,row.remote],seconds,packetExport});
      sessionStorage.setItem(recordingKey,JSON.stringify({...info,trainingSession:info.id,recordingDevice:row.source==="router"?analysisKey(row):null,profileKey:row.profileKey,packetExport,remote:row.remote, local:row.local, peerId:row.id, process:row.name, device:row.device || "This PC", remaining:seconds, samples:[]}));
      if(dialog.open && button.isConnected)displayRecording();
    }catch{
      if($("recordError"))$("recordError").textContent="Could not start. Check that the peer is active and another recording is not running.";
      button.disabled=false;
    }
  };
}
let recordingTick;
function displayRecording(){
  clearTimeout(recordingTick);
  const recording=savedRecording();
  if(recording.paused){showPaused(recording);return;}
  show('<h2>Recording</h2><p>'+escapeText(recording.remote)+'</p><p id="timeLeft"></p>'+
    '<p>You can return to the game. Open Analyze flow again to review this recording.</p><button id="finishRecording">Stop and review</button>');
  const button=$("finishRecording");
  backArrow(()=>dialog.close());
  async function finish(){
    clearTimeout(recordingTick);
    button.disabled=true;
    $("dialogBack").disabled=true;
    try{
      const {sample,interrupted,stopReason}=await recordingRequest({action:"finish",id:recording.id});
      // Router recordings: keep the shape summary, drop the per-2-s bins (they would bloat the saved library).
      if(sample && Array.isArray(sample.bins)){
        if(sample.bins.length>=5 && typeof shapeStats==="function")sample.shape=shapeStats(sample.bins);
        if(sample.source==="router" && sample.protocol==="UDP"){
          const stats=routerFitStats(sample.bins);
          if(stats)sample.routerFit=stats;
        }
        delete sample.bins;
      }
      const samples=[...(recording.samples || [])];
      const joinPeers=recording.joinPeers?.slice()||samples.map(()=>null);
      if(sample&&!interrupted)joinPeers.push({local:recording.local,remote:recording.remote});
      if(sample && !interrupted)samples.push({...sample,trainingSession:recording.trainingSession || recording.id});
      const spent=stopReason || interrupted ? sample?.activeSeconds || 0 : Math.ceil(sample?.durationSeconds || 0);
      const remaining=Math.max(0,(recording.remaining || 0)-spent);
      const draft={...recording,samples,joinPeers,remaining,paused:true,
        reason:interrupted?"Collector interrupted. This segment was excluded.":stopReason || ""};
      sessionStorage.setItem(recordingKey,JSON.stringify(draft));
      function proceed(){
        if(draft.reason || !samples.length)showPaused(draft);
        else reviewSession(draft);
      }
      if(recording.packetExport){
        show('<h2>Segment finished</h2><button id="downloadSegment">Download local PCAPNG</button> <button id="reviewSegment">Continue</button><p role="status" id="exportResult"></p>');
        $("reviewSegment").onclick=proceed;
        $("downloadSegment").onclick=async()=>{
          try{
            const response=await fetch("http://127.0.0.1:8797/observe",{method:"POST",body:JSON.stringify({action:"download",id:recording.id})});
            if(!response.ok)throw Error();
            const url=URL.createObjectURL(await response.blob()), link=document.createElement("a");
            link.href=url;link.download="anyflow-"+recording.id+".pcapng";link.click();
            setTimeout(()=>URL.revokeObjectURL(url),1000);
          }catch{$("exportResult").textContent="The recording expired or was incomplete.";}
        };
      }else proceed();
    }catch(error){
      if(error.message==="404"){
        if(recording.samples?.length){
          const draft={...recording,paused:true,reason:"The collector lost the current segment. Earlier recordings are available."};
          sessionStorage.setItem(recordingKey,JSON.stringify(draft));
          showPaused(draft);
          return;
        }
        sessionStorage.removeItem(recordingKey);
        show('<h2>Recording unavailable</h2><p>The collector no longer has this recording. Open Analyze flow to start another.</p>');
        backArrow(()=>$("analyze").click());
      }else{
        $("timeLeft").textContent=(AFQ.router?"The router could not return the recording":"Collector unavailable")+" ("+(error.message || "no answer")+"). Retry to retrieve the recording.";
        button.disabled=false;
        $("dialogBack").disabled=false;
      }
    }
  }
  button.onclick=finish;
  function tick(){
    if(!dialog.open || $("finishRecording")!==button)return;
    const seconds=Math.max(0,Math.ceil(recording.end-Date.now()/1000));
    $("timeLeft").textContent=Math.floor(seconds/60)+"m "+seconds%60+"s remaining";
    if(!seconds){finish();return;}
    recordingTick=setTimeout(tick,500);
  }
  tick();
}
function reviewSession(draft){
  const recordings=draft.samples || [];
  if(!recordings.length){showPaused(draft);return;}
  const endpoints=[...new Set(recordings.map(endpoint))];
  const choices=[], profiles=state.profiles, groups=Object.keys(state.groups || {});
  show('<h2>Review recording</h2><label>Flow<select id="captureTarget"><option value="">Create new flow…</option>'+
    Object.entries(profiles).map(([key,p])=>'<option value="'+escapeText(key)+'">'+escapeText(afqEntries.title(p))+'</option>').join("")+'</select></label>'+
    '<div id="newFlowName"><label>Flow name<input id="name" maxlength="32"></label></div>'+
    '<label id="groupChoice">Flow group<select id="group">'+options(["Unassigned",...groups],"Unassigned")+'</select></label>'+
    '<div id="recordServers"></div><div id="recordJoins"></div><div id="recordSamples"></div>'+
    '<p id="recordSaveStatus" role="status"></p><button class="primary" id="saveRecording">Add selected</button>');
  const target=$("captureTarget"),name=$("name"),group=$("group"),newName=$("newFlowName"),groupChoice=$("groupChoice");
  const save=$("saveRecording"),status=$("recordSaveStatus"),joins=$("recordJoins");
  target.value=profiles[draft.profileKey]?draft.profileKey:"";
  backArrow(()=>showPaused(draft));
  function choice(parent,kind,value,label,checked){
    const wrap=document.createElement("div"),line=document.createElement("label"),box=document.createElement("input"),message=document.createElement("small");
    box.type="checkbox";box.checked=checked;box.onchange=refresh;
    line.append(box," "+label+" ",message);wrap.append(line);parent.append(wrap);
    const item={kind,value,box,message,wrap};choices.push(item);return item;
  }
  for(const server of endpoints){
    const item=choice($("recordServers"),"Server",server,"Server · "+server,true);
    item.wrap.insertAdjacentHTML("beforeend",'<details><summary>Server options</summary><label>Server note<input maxlength="240"></label><label><input type="checkbox"> Match endpoint'+matchTip()+'</label></details>');
    item.options=item.wrap.querySelector("details");
    [item.note,item.match]=item.options.querySelectorAll("input");
  }
  for(const [index,s] of recordings.entries()){
    const seconds=Math.round(s.durationSeconds || s.activeSeconds || 0);
    const label=(recordings.length>1?"Recording "+(index+1):"Recording")+" · "+Math.floor(seconds/60)+"m "+seconds%60+"s · "+endpoint(s);
    const item=choice($("recordSamples"),"Recording",s,label,true);
    item.wrap.insertAdjacentHTML("beforeend","<details><summary>View recording data</summary>"+evidence(s)+"</details>");
  }
  function reason(item,key,p){
    if(item.kind==="Server")return p?.servers?.includes(item.value)?"Already in this flow":"";
    if(item.kind==="Recording")return p && observations(p).some(s=>item.value.captureId && s.captureId===item.value.captureId || !item.value.captureId && sameQuickObservation(s,item.value))?"Already in this flow":"";
    if(p && afqJoins.covered(p,item.value))return "Already in this flow";
    return Object.entries(state.profiles).some(([k,q])=>k!==key && afqJoins.covered(q,item.value))?"Used by another flow":"";
  }
  function refresh(){
    const p=state.profiles[target.value];
    newName.hidden=!!p;groupChoice.hidden=!!p?.entryLabel || !!p?.group && p.group!=="Unassigned";
    for(const item of choices){
      const why=reason(item,target.value,p);item.message.textContent=why;item.box.disabled=!!why;
      if(item.options)item.options.hidden=!!why || !item.box.checked;
    }
    save.textContent=p?"Add selected":"Create flow and add selected";
    save.disabled=(!p && !name.value.trim()) || !choices.some(i=>i.box.checked && !i.box.disabled);
  }
  target.onchange=()=>{group.value=state.profiles[target.value]?.group || "Unassigned";status.textContent="";refresh();};
  name.oninput=refresh;target.onchange();
  joins.textContent="Join signature · "+(AFQ.router?"Reading connection openings…":"Unavailable for this recording");
  if(AFQ.router && window.afqJoins)joinObservations.recorded(draft).then(found=>{
    if(!joins.isConnected)return;
    joins.replaceChildren();
    for(const {sig,servers,count} of found){
      const item=choice(joins,"Join signature",sig,"Join signature · "+sig+" · "+joinObservations.recentText(count),false);
      item.servers=servers;
    }
    if(!joins.childElementCount)joins.textContent="Join signature · No captured opening available";
    refresh();
  },()=>{joins.textContent="Join signature · Could not read connection openings";});
  save.onclick=async()=>{
    refresh();if(save.disabled)return;
    const key=target.value || "flow-"+crypto.randomUUID(),p=state.profiles[key],flowName=p?.name || name.value.trim();
    if(!p && (!/^[A-Za-z0-9 _.()+-]{1,32}$/.test(flowName) || Object.values(state.profiles).some(q=>q.name.toLowerCase()===flowName.toLowerCase()))){
      status.textContent="Choose a unique flow name of up to 32 letters, numbers, spaces or . _ ( ) + -.";name.focus();return;
    }
    const next={...p,name:flowName,group:groupChoice.hidden?p.group:group.value,servers:[...(p?.servers || [])],samples:p?[...observations(p)]:[]};
    const result=[],at=new Date().toISOString();
    for(const item of choices){
      const {kind,value}=item,why=reason(item,key,next);
      if(why){result.push(kind+(why==="Already in this flow"?" already exists":" skipped (used by another flow)"));continue;}
      if(!item.box.checked)continue;
      if(kind==="Server"){
        next.servers.push(value);
        if(item.note.value.trim())next.serverNotes={...next.serverNotes,[value]:item.note.value.trim()};
        if(item.match.checked)next.matchingServers=[...new Set([...(next.matchingServers || []),value])];
      }else if(kind==="Recording"){next.samples.push(value);next.sample=value;}
      else{
        Object.assign(next,withJoin(next,value,"analyze"));
        for(const server of item.servers)if(next.servers.includes(server))next.serverJoins={...next.serverJoins,[server]:{sig:value,at}};
      }
      result.push(kind+" added");
    }
    save.disabled=true;
    const error=await saveFlowEvidence(key,next,result.join(" · "),null,()=>{
      if(savedRecording()?.id===draft.id)sessionStorage.removeItem(recordingKey);
    });
    if(error){refresh();status.textContent=error;}
  };
}
function continuationPeers(draft,rows){
  // Router-style: candidates are ranked by how well they fit the segments recorded so far
  // (network owner, port, traffic shape), never by process name.
  const last=draft.samples.at(-1);
  const model=typeof profileModel==="function" ? profileModel({samples:draft.samples}) : null;
  return rows.filter(row=>row.sample && (!draft.recordingDevice || analysisKey(row)===draft.recordingDevice) && row.id!==draft.peerId && !multicast(row.ip)
    && (!last || row.protocol===last.protocol))
    .map(row=>{
      const fit=model && scoreAgainst(model,row.sample,null,{samples:draft.samples});
      const score=fit && !fit.rejected ? fit.score : 0;
      const legacy=last && liveMatchReason(last,row.sample);
      return {row,score,reason:score>=RECOGNIZE_AT ? "Fits this recording ("+score+"/"+RECOGNIZE_AT+")" : legacy || (score ? "Partial fit ("+score+"/"+RECOGNIZE_AT+")" : "")};
    })
    .map(c=>({...c,same:c.row.remote===draft.remote && (!last || c.row.protocol===last.protocol) && (!draft.device || c.row.device===draft.device),
      sameIp:!!last && c.row.ip===last.ip}))
    .sort((a,b)=>(b.same-a.same) || (b.sameIp-a.sameIp) || steadySeconds(b.row)-steadySeconds(a.row) || b.score-a.score || a.row.remote.localeCompare(b.row.remote));
}
function showPaused(draft){
  const minutes=Math.floor(draft.remaining/60),seconds=draft.remaining%60;
  show('<h2>Recording paused</h2><p>'+escapeText(draft.remote)+' · '+escapeText(draft.reason || "Recording ready for review.")+'</p>'+
    '<p>'+draft.samples.length+' recording(s) held in this tab · '+minutes+'m '+seconds+'s remaining. Waiting here does not use recording time.</p>'+
    '<div id="nextPeer"></div><p id="resumeStatus" role="status"></p>'+
    '<button id="reviewSession">Finish and review</button> <button id="discardSession">Discard session</button>');
  backArrow(()=>dialog.close());
  $("reviewSession").disabled=!draft.samples.length;
  $("reviewSession").onclick=()=>reviewSession(draft);
  $("discardSession").onclick=()=>{
    show('<h2>Discard this recording?</h2><p>This removes its unsaved recordings.</p><button id="confirmDiscard">Discard session</button>');
    backArrow(()=>showPaused(draft));
    $("confirmDiscard").onclick=()=>{sessionStorage.removeItem(recordingKey);dialog.close();};
  };
  const panel=$("nextPeer");
  if(!draft.remaining)return;
  panel.innerHTML='<label>Continue on another peer<select id="resumePeer"></select></label>'+
    '<p id="peerReason"></p><button id="resumeCapture">Confirm peer and continue</button>';
  const list=$("resumePeer"),confirm=$("resumeCapture");
  list.add(new Option("Choose a connection",""));
  let busy=false,manual=null,recent=null,choices=[];
  let autoTried=false;
  function refresh(){
    if(busy)return;
    choices=continuationPeers(draft,pcConnections);
    const same=choices.find(c=>c.same);
    if(same && !autoTried && draft.remaining>=10 && pcMetricsReady){
      autoTried=true;
      manual=same.row;list.value="";
      if(![...list.options].some(o=>o.value===same.row.id))list.add(new Option(same.row.protocol+" · "+same.row.remote,same.row.id));
      list.value=same.row.id;
      $("resumeStatus").textContent="The same server reconnected on a new connection. Continuing automatically…";
      confirm.disabled=false;
      setTimeout(()=>confirm.onclick(),0);
      return;
    }
    const leaders=steadyLeaders(choices.map(c=>c.row));
    const recommended=choices.find(c=>c.same)?.row || (leaders.length===1 ? leaders[0] : null);
    if(recommended)recent={row:recommended,at:Date.now()};
    if(recent && Date.now()-recent.at>15000)recent=null;
    const options=choices.map(({row,reason})=>{
      const label=row===recommended?"Recommended":leaders.includes(row)?"Possible match":
        recent?.row.id===row.id?"Recently recommended":"";
      return [row.id,[label,row.protocol,row.remote,reason?"Fingerprint similar":""].filter(Boolean).join(" · ")];
    });
    // Keep a selected or recently recommended peer visible during a short gap.
    for(const row of [manual,recent?.row]){
      if(row && !options.some(([id])=>id===row.id))
        options.push([row.id,row.protocol+" · "+row.remote+" · No recent traffic"]);
    }
    const wanted=new Set(options.map(([id])=>id));
    for(const opt of [...list.options])if(opt.value && !wanted.has(opt.value))opt.remove();
    for(const [i,[id,label]] of options.entries()){
      let opt=[...list.options].find(item=>item.value===id);
      if(!opt)opt=new Option(label,id);
      if(opt.text!==label)opt.text=label;
      if(list.options[i+1]!==opt)list.insertBefore(opt,list.options[i+1] || null);
    }
    list.value=manual?.id || recommended?.id || (!leaders.length && recent?.row.id) || "";
    const choice=choices.find(c=>c.row.id===list.value);
    const leading=recommended?"Recommended: "+recommended.remote+" · two-way traffic in "+steadySeconds(recommended)+" of the last 10 seconds. ":
      leaders.length?"Several peers are equally steady. Select one to compare. ":"";
    $("peerReason").textContent=leading+(choice?
      (choice.row!==recommended?"Selected peer: "+steadySeconds(choice.row)+"/10 seconds two-way. ":"")+
      (choice.reason || "Fingerprint similarity is unconfirmed."):
      list.value?"Waiting for this peer to show traffic again.":
      choices.length?"Select a peer you recognize or wait for a clear recommendation.":"Watching for another active peer…");
    confirm.disabled=!choice || !pcMetricsReady;
  }
  list.onchange=()=>{
    manual=choices.find(c=>c.row.id===list.value)?.row || null;
    refresh();
  };
  confirm.onclick=async()=>{
      const choice=choices.find(c=>c.row.id===list.value);
      if(!choice || busy || !pcMetricsReady)return;
      busy=true;
      for(const el of content.querySelectorAll("button,select"))el.disabled=true;
      try{
        const row=choice.row;
        const info=await recordingRequest({action:"start",peer:[row.protocol,row.local,row.remote],seconds:draft.remaining});
        sessionStorage.setItem(recordingKey,JSON.stringify({...draft,...info,packetExport:false,local:row.local,remote:row.remote,peerId:row.id,paused:false}));
        if(dialog.open && panel.isConnected)displayRecording();
      }catch{
        if(panel.isConnected){
          $("resumeStatus").textContent="Could not start on this peer. Check that it is still active.";
          for(const el of content.querySelectorAll("button,select"))el.disabled=false;
          $("reviewSession").disabled=!draft.samples.length;

        }
      }finally{busy=false;if(panel.isConnected)refresh();}
  };
  panel.onpeerupdate=refresh;
  refresh();
}
