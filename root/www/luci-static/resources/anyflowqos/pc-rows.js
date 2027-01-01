"use strict";
const expandedProcesses = new Set();

function steadySeconds(row){
  return multicast(row.ip) ? 0 : row.twoWaySeconds || 0;
}

function steadyLeaders(rows){
  const best=rows.reduce((score,row)=>Math.max(score,steadySeconds(row)),0);
  return best>=7 ? rows.filter(row=>steadySeconds(row)===best) : [];
}

// Recognized connections stay recognized for their whole lifetime. Cross-server decisions are kept
// in browser storage so a reload or a reopened tab does not drop them (10 min max), and survive up to HOLD_GRACE_MS of absence.
const HELD_KEY="anyflow-held-connections";
const HOLD_GRACE_MS=60000;
const tcpIdentities=new Map();
try{
  for(const [id,held] of Object.entries(JSON.parse(localStorage.getItem(HELD_KEY)) || {}))
    if(held.ref==="cross-server" && Date.now()-(held.seen || 0)<600000)tcpIdentities.set(id,held);
}catch{}
function saveHeld(){
  try{
    localStorage.setItem(HELD_KEY,JSON.stringify(Object.fromEntries(
      [...tcpIdentities].filter(([,held])=>held.ref==="cross-server"))));
  }catch{}
}
const exhausted=new Set();
// PC rows already in Low latency (Games) by auto (router 0.9.64.66): any two-way sample at 30+ packets/s keeps them there,
// even over the size limit, the 1.5 Mbps cap or the Downloads limit (a Discord call that adds a screen share).
const autoGameRows=new Set();
const RECOGNITION_SECONDS=60;
// Router rows: the DSCP the router applies is stored in the conntrack mark (bits 0-5 = DSCP, 0x80 = valid).
// It is the same tag for both directions: upload is set or kept by the router, download is restored by ctinfo.
function routerTagged(socket){
  if(socket.source!=="router")return socket;
  const mark=Number(socket.mark);
  const dscp=Number.isFinite(mark) && (mark & 0x80) ? mark & 0x3f : null;
  const key=socket.ip+":"+socket.port+" / "+socket.protocol;
  const info=window.routerMarkingInfo;
  const rd=socket.routerDecision;
  const setBy=!dscp?"":rd && rd.by==="saved endpoint"?"router rule (saved endpoint)":
    rd?.by==="device group"?"device group ("+(rd.group || rd.flow)+")":rd?"router recognition ("+rd.flow+")":info?.staticKeys?.has(key)?"router rule (saved endpoint)":info?.liveKeys?.has(key)?"router live (recognized connection)":"the device itself (no router rule matched)";
  return {...socket,originalDscp:socket.originalDscp??null,dscp,dscpUp:dscp,dscpDown:dscp,tagSetBy:setBy};
}
// Long session (see realtimeScore): how long this device has been talking to this kind of server. The router reports
// when it first saw the connection (tcpStream "router:<seconds>:…"; the watcher's start time for older ones). A game
// that moves you to another server (new continent, new zone) opens a new connection on the same port, so a new
// connection from the same device, protocol and port within 2 minutes of the last one continues the session.
// Kept in memory only: it starts over when the page is reloaded, the router's own age is the floor.
const sessionStarts=new Map();
function sessionMinutes(socket){
  if(socket.source!=="router")return 0;
  const first=Number(String(socket.tcpStream || "").split(":")[1]);
  if(!Number.isFinite(first) || first<=0)return 0;
  const now=Date.now()/1000, key=[socket.deviceMac || socket.device,socket.protocol,socket.port].join("|");
  const prev=sessionStarts.get(key);
  const start=prev && now-prev.seen<=120 ? Math.min(prev.start,first) : first;
  sessionStarts.set(key,{start,seen:now});
  if(sessionStarts.size>2000)for(const [k,v] of sessionStarts)if(now-v.seen>600)sessionStarts.delete(k);
  return Math.max(0,(now-start)/60);
}
function measuredRows(sockets){
  if(typeof ensureOwners==="function")ensureOwners();
  const now=Date.now();
  const present=new Set(sockets.map(socket=>socket.tcpStream || socket.earlyInspection?.lifetimeId).filter(Boolean));
  // Held decisions are keyed by the connection's addresses, not the collector's stream id, so they
  // survive the collector pausing its capture (for example while this tab is in the background).
  const connections=new Set(sockets.map(socket=>JSON.stringify([socket.protocol,socket.local,socket.remote])));
  let changed=false;
  for(const [id,held] of tcpIdentities){
    if(connections.has(id)){ held.seen=now; continue; }
    if(now-(held.seen || now)>HOLD_GRACE_MS){ tcpIdentities.delete(id); changed=true; }
    else held.seen ??= now;
  }
  for(const id of autoGameRows)if(!connections.has(id))autoGameRows.delete(id);
  for(const id of exhausted)if(!present.has(id))exhausted.delete(id);
  // The WAN destination owner heads the row. Keep any matched application in its detail line.
  // The router View menu only changes the grouping key: by application (default), by device, or none (one row each).
  const profilesByName=new Map();
  for(const entry of Object.entries(state.profiles)){
    const p=entry[1];
    if(p.enabled===false)continue;
    const key=window.routerFlowName?routerFlowName(p.name):p.name;
    profilesByName.set(key,profilesByName.has(key)?null:entry);
  }
  const rows=sockets.map(routerTagged).map(socket=>measuredRow(socket,profilesByName)).map(row=>{
    if(row.source!=="router")return row;
    // The router's own identification names the row when this page has not matched it itself.
    const rd=row.routerDecision, routerName=rd && !row.devicePolicyGroup && rd.flow && rd.flow!=="Auto-prioritized" ? rd.flow : "";
    const owner=destinationOwner(row);
    const app=owner || row.activity || routerName || (typeof routerOrg==="function" && routerOrg(row)) || row.remote;
    if(routerName)row.activity=routerName;
    return routerGroupBy==="device"?{...row,name:row.device,groupKey:"device:"+row.device}:
      routerGroupBy==="none"?{...row,name:app,groupKey:"row:"+row.id}:{...row,name:app,groupKey:"app:"+app};
  });
  if(changed || rows.some(r=>r.heldChanged))saveHeld();
  if(typeof logDecisions==="function")logDecisions(rows);
  return rows;
}

// DSCP per direction. ↑ is what this PC marks on packets it sends; ↓ is what arrives (usually 0, ISPs often clear it).
const DSCP_NAMES={0:"CS0",8:"CS1",10:"AF11",18:"AF21",24:"CS3",26:"AF31",32:"CS4",34:"AF41",40:"CS5",44:"VA",46:"EF",48:"CS6",56:"CS7"};
function dscpName(v){return v==null?"—":(DSCP_NAMES[v] || "DSCP")+" ("+v+")";}
function dscpTag(socket){
  if(socket.dscpUp===undefined && socket.dscpDown===undefined)return String(socket.dscp ?? "");
  return "↑ "+dscpName(socket.dscpUp)+" · ↓ "+dscpName(socket.dscpDown);
}
function measuredRow(socket,profilesByName) {
  const {name,protocol,local,remote,status,totals} = socket;
  const row = {...socket, device:socket.device || "This PC", id:JSON.stringify([name,protocol,local,remote]),
    interest:null, priority:null, bytes:null, packets:null, avgSize:null, queue:null, group:null, dscp:socket.dscp ?? null,
    tag:dscpTag(socket), dscpUp:socket.dscpUp, dscpDown:socket.dscpDown, explanation:"No recent Ethernet observations"};
  const rd=socket.source==="router" ? socket.routerDecision : null;
  const deviceGroup=rd?.by==="device group" && (rd.group || rd.flow);
  if(deviceGroup){
    row.devicePolicyGroup=row.group=deviceGroup;
    row.queue=rd.queue;
    row.dirQueue=[rd.queue,rd.queue];
    row.queueWhy="Flow group "+deviceGroup+" assigns "+queueLabel(rd.queue)+" to all traffic from this device.";
  }
  if(socket.network==="LAN"){
    const [ub,up,db,dp]=totals?.[statPrefs.windowSeconds] || [0,0,0,0];
    const dir=$("counterDirection").value;
    row.bytes=(dir==="down"?0:ub)+(dir==="up"?0:db);
    row.packets=(dir==="down"?0:up)+(dir==="up"?0:dp);
    row.avgUp=up?ub/up:null; row.avgDown=dp?db/dp:null;
    row.avgSize=row.packets?row.bytes/row.packets:null;
    row.explanation="Local connection observed by the router.";
    return row;
  }
  const stream=socket.tcpStream || socket.earlyInspection?.lifetimeId;
  const holdKey=JSON.stringify([protocol,local,remote]);
  let held=socket.source==="router"?null:tcpIdentities.get(holdKey);
  if(held && (!(flowMatchEligible(state.profiles[held.key],socket.deviceMac) && afqPorts.allows(state.profiles[held.key],protocol,socket.port)) || held.owner!==JSON.stringify([protocol,local,remote]) || !state.profiles[held.key] || state.profiles[held.key].enabled===false ||
      (held.ref!=="cross-server" && !observations(state.profiles[held.key]).includes(held.ref)))){
    tcpIdentities.delete(holdKey);
    row.heldChanged=true;
    held=null;
  }
  if (!totals){
    // An established connection may have a confirmed match before its first rate sample.
    if(rd?.flow && rd.flow!=="Auto-prioritized" && !deviceGroup){
      const matches=Object.entries(state.profiles).filter(([,p])=>p.name===rd.flow);
      if(matches.length===1)row.profileKey=matches[0][0];
    }
    if(held && !deviceGroup){row.profileKey=held.key;row.activity=state.profiles[held.key].name;}
    return row;
  }
  const [ub,up,db,dp] = totals[statPrefs.windowSeconds];
  const dir = $("counterDirection").value;
  row.bytes = (dir==="down"?0:ub) + (dir==="up"?0:db);
  row.packets = (dir==="down"?0:up) + (dir==="up"?0:dp);
  // Average packet size over the selected window (not since the connection started), per direction.
  row.avgUp = up ? ub/up : null; row.avgDown = dp ? db/dp : null;
  row.avgSize = dir==="up" ? row.avgUp : dir==="down" ? row.avgDown : up+dp ? (ub+db)/(up+dp) : null;
  const [sendBytes,sendPackets,getBytes,getPackets] = totals[10];
  const count = sendPackets + getPackets;
  const avg = count?Math.round((sendBytes+getBytes)/count*10)/10:0;
  const rate = Math.round(count/socket.span*10)/10;
  row.sample = {deviceMac:socket.deviceMac,protocol, ip:socket.ip, port:socket.port, bytes:avg, pps:rate,
    owner:socket.owner || undefined, sizeReplay:socket.sizeReplay, recentWindows:socket.recentWindows, captureId:(socket.source==="router"?"Router conntrack · ":"Windows Ethernet · ")+new Date().toISOString(), process:name, source:socket.source,
    meanFrameBytes:{up:sendPackets?Math.round(sendBytes/sendPackets*10)/10:null,
      down:getPackets?Math.round(getBytes/getPackets*10)/10:null},
    packets:{up:sendPackets,down:getPackets}, activeSeconds:socket.activeSeconds, twoWaySeconds:steadySeconds(row), durationSeconds:Math.round(socket.span*10)/10};
  let profileKey,profile,reason,ruleHits;
  const server=endpoint(row.sample);
  const assigned=socket.source==="router"?[]:Object.entries(state.profiles).filter(([,p])=>(flowMatchEligible(p,socket.deviceMac) && afqPorts.allows(p,protocol,socket.port)) && p.enabled!==false && p.matchingServers?.includes(server));
  if(deviceGroup){
    reason=row.queueWhy;
  }else if(socket.source==="router"){
    // Only the router knows whether a saved decision still applies. A browser
    // preview or retained desktop fingerprint must never resurrect it.
    reason=rd?.by || "No current saved-flow match from the router.";
    if(rd?.flow && rd.flow!=="Auto-prioritized"){
      [profileKey,profile]=profilesByName.get(rd.flow) || [];
    }
  }else if(assigned.length){
    if(assigned.length===1){
      [profileKey,profile]=assigned[0];
      reason="Explicit endpoint rule · "+server;
      noteRecognized(profileKey,row.sample,null);
    }else reason="Endpoint assigned to multiple active flows";
  }else if((ruleHits=typeof matchServerRules==="function"?matchServerRules(row.sample).filter(hit=>(flowMatchEligible(hit.profile,socket.deviceMac) && afqPorts.allows(hit.profile,protocol,socket.port))):[]).length){
    // Hand-added server rules (IP or range, optional ports): hard rules, no further inspection.
    if(new Set(ruleHits.map(hit=>hit.key)).size===1){
      ({key:profileKey,profile}=ruleHits[0]);
      reason="Server rule · "+ruleText(ruleHits[0].rule);
      noteRecognized(profileKey,row.sample,null);
    }else reason="Server rule matches multiple active flows";
  }else if(socket.earlyInspection?.state==="RECOGNIZED" && state.profiles[socket.earlyInspection.applicationId]?.enabled!==false && (flowMatchEligible(state.profiles[socket.earlyInspection.applicationId],socket.deviceMac) && afqPorts.allows(state.profiles[socket.earlyInspection.applicationId],protocol,socket.port))){
    profileKey=socket.earlyInspection.applicationId;
    profile=state.profiles[profileKey];
    reason=socket.earlyInspection.reason;
    noteRecognized(profileKey,row.sample,null);
  }else if(held){
    profileKey=held.key;
    profile=state.profiles[profileKey];
    reason="Fingerprint retained for this "+protocol+" connection - "+held.reason;
    noteActive(profileKey,row.sample);
  }else if(stream && (()=>{
    // Cross-server scoring is cheap, so it keeps trying for the whole connection lifetime.
    const cross=recognizeFlow(row.sample);
    if(cross.key){
      profileKey=cross.key;
      profile=cross.profile;
      reason=cross.reason;
      tcpIdentities.set(holdKey,{key:profileKey,owner:holdKey,ref:"cross-server",reason,seen:Date.now()});
      row.heldChanged=true;
      noteRecognized(profileKey,row.sample,cross.score,holdKey);
    }else reason=cross.reason;
    return Boolean(profileKey);
  })()){
    // recognized above
  }else if(stream && socket.earlyInspection && !exhausted.has(stream) && socket.earlyInspection.ageSeconds<=RECOGNITION_SECONDS){
    const matches=[];
    for(const [key,p] of Object.entries(state.profiles)){
      if(p.enabled===false || !(flowMatchEligible(p,socket.deviceMac) && afqPorts.allows(p,protocol,socket.port)))continue;
      for(const ref of observations(p)){
        const evidence=liveMatchReason(ref,row.sample);
        if(evidence){matches.push({key,ref,evidence});break;}
      }
    }
    if(!profileKey && matches.length===1){
      const match=matches[0];
      profileKey=match.key;
      profile=state.profiles[profileKey];
      reason=match.evidence;
      tcpIdentities.set(holdKey,{key:profileKey,owner:holdKey,ref:match.ref,reason,seen:Date.now()});
      noteRecognized(profileKey,row.sample,null,holdKey);
    }
  }else if(stream){
    exhausted.add(stream);
  }
  const interactive = protocol==="UDP" && sendPackets>0 && getPackets>0 && rate>=30;
  row.group = deviceGroup || rd?.group || profile?.group || "Unassigned";
  const sizes=socket.sizeReplay?.latest || [];
  // Web (QUIC 443/80), VPN tunnels and the user's Never auto-prioritize list are left alone.
  const skipReason=!profile && state.auto && typeof autoSkipped==="function" ? autoSkipped(row.sample,local,socket.deviceMac) : false;
  const fallback=!deviceGroup && !profile && interactive && state.auto && !skipReason;
  // qosify rules for unrecognized traffic, per direction: over the Downloads speed -> Bulk (wins; the router waits about
  // 6 s before it moves the connection), else running average size at or below the size limit -> Gaming (Low Latency),
  // like the router. Nothing over 1.5 Mbps either way gets Low latency (camera uploads, video).
  const dirPps=[sendPackets/socket.span,getPackets/socket.span];
  const dirKbps=[sendBytes*8/socket.span/1000,getBytes*8/socket.span/1000];
  // 0.9.64.71: Downloads like the router, TCP or UDP, and Skip web traffic only keeps QUIC out of Low latency.
  const bulkProtocolOk=!state.bulkProtocol || state.bulkProtocol==="both" || protocol===state.bulkProtocol.toUpperCase();
  const bulkSkip=!profile && state.bulkDetect && typeof autoSkipped==="function" ? autoSkipped(row.sample,local,socket.deviceMac,true) : false;
  const bulkDir=dirKbps.map(kbps=>bulkProtocolOk && !deviceGroup && !profile && state.bulkDetect && (protocol==="UDP" || protocol==="TCP") && !bulkSkip && state.bulkMbps>0 && kbps>state.bulkMbps*1000);
  const tooFast=dirKbps.some(kbps=>kbps>GAME_MAX_KBPS);
  const boostUp=fallback && !tooFast && !bulkDir[0] && Number.isFinite(sizes[0]) && sizes[0]<=state.interactiveBytes;
  const downFits=Number.isFinite(sizes[1]) && sizes[1]<=state.interactiveBytes;
  // Download follows upload (on the router: the upload's mark is copied to the same connection via conntrack). Bulk still wins.
  const mirrored=state.autoMirror!==false && boostUp && !downFits;
  const boostDown=fallback && !tooFast && !bulkDir[1] && (downFits || mirrored);
  let dirQueue=[bulkDir[0]?"Bulk":boostUp?"Gaming":"Best effort",bulkDir[1]?"Bulk":boostDown?"Gaming":"Best effort"];
  row.autoBoost=fallback && (boostUp || boostDown);
  const keptGame=socket.source!=="router" && fallback && !row.autoBoost && autoGameRows.has(holdKey);
  if(keptGame){ dirQueue=["Gaming","Gaming"]; row.autoBoost=true; }
  if(socket.source!=="router"){ if(row.autoBoost)autoGameRows.add(holdKey); else autoGameRows.delete(holdKey); }
  const groupQueue=state.groups[row.group]?.queue;
  row.dirQueue=groupQueue?[groupQueue,groupQueue]:dirQueue;
  row.rateKbps={up:sendBytes*8/socket.span/1000,down:getBytes*8/socket.span/1000};
  row.queue=state.groups[row.group]?.queue ?? (dirQueue[0]===dirQueue[1] ? dirQueue[0] :
    dirQueue[1]==="Best effort" ? dirQueue[0]+" ↑ only" : dirQueue[0]==="Best effort" ? dirQueue[1]+" ↓ only" : "↑ "+dirQueue[0]+" · ↓ "+dirQueue[1]);
  // Plain-language reason for the Queue cell: why auto-prioritize did or did not pick this connection.
  row.queueWhy=(()=>{
    const groupQueue=state.groups[row.group]?.queue;
    if(profile)return "Saved flow "+profile.name+" · queue comes from flow group "+row.group+(groupQueue?" ("+queueLabel(groupQueue)+")":" (no queue set)")+". Auto-prioritize only handles unrecognized traffic.";
    if(groupQueue)return "Flow group "+row.group+" sets the queue to "+queueLabel(groupQueue)+".";
    if(!state.auto && state.bulkDetect)return !bulkProtocolOk?"This protocol is excluded from Bulk detection.":bulkSkip?"Bulk detection excluded this connection.":"Bulk detection checks for "+(state.bulkEnter || 6)+" seconds above the Downloads rate. Gaming Auto-prioritize is off.";
    if(!state.auto)return "Auto-prioritize is off. Turn it on under QoS settings, or Analyze this flow and save it.";
    const bulkReason=!state.bulkDetect || !state.bulkMbps?"Bulk detection is off.":!bulkProtocolOk?"This protocol is excluded from Bulk detection.":bulkSkip?"Bulk detection excludes this connection.":
      "Bulk detection can assign Downloads after "+(state.bulkEnter || 6)+" seconds above the [[transfer rate|bulkInput]].";
    if(protocol!=="UDP")return "Low latency detection applies to UDP. "+bulkReason;
    if(typeof skipReason==="string")return "Auto-prioritize skipped this connection ("+skipReason+"). "+bulkReason;
    if(keptGame)return "Low latency (Games): already auto-prioritized and still two-way at 30 or more packets/s, so it stays even though it is now bigger or faster.";
    if(!interactive)return "Auto-prioritize needs traffic in both directions at 30 or more packets/s in total. Now: ↑ "+Math.round(dirPps[0])+" · ↓ "+Math.round(dirPps[1])+" packets/s.";
    const limit=state.interactiveBytes,bulk=state.bulkMbps;
    const mbps=v=>Math.round(v/100)/10;
    const side=(i,arrow)=>bulkDir[i]?arrow+" Downloads: "+mbps(dirKbps[i])+" Mbps is over the "+bulk+" Mbps Downloads limit (after "+(state.bulkEnter || 6)+" s)":
      !Number.isFinite(sizes[i])?arrow+" Best effort: no size measured yet":
      tooFast?arrow+" Best effort: "+mbps(Math.max(...dirKbps))+" Mbps is more than the 1.5 Mbps a game or call uses":
      i===1 && mirrored?arrow+" Low latency (Games): follows the upload (its own running size "+sizes[i]+" B is over the "+limit+" B limit)":
      sizes[i]>limit?arrow+" Best effort: running average size "+sizes[i]+" B is over the "+limit+" B limit"+(i===1 && state.autoMirror!==false?" and the upload does not qualify":""):
      arrow+" Low latency (Games): running average size "+sizes[i]+" B, "+Math.round(dirPps[i])+" packets/s";
    return "Auto-prioritize, checked per direction · "+side(0,"↑")+" · "+side(1,"↓")+". See [[Low latency at or below|thresholdInput]] for the packet-size limit and [[Downloads above|bulkInput]] for the speed limit.";
  })();
  // Router rows: the router's own recognizer decision is what is actually applied (it is sticky for the connection's
  // lifetime), so it wins over the page's per-second preview. Otherwise the cards could say 0 Low latency while the
  // router is prioritizing (and shaping for) a connection that briefly dipped below the auto-prioritize rate.
  if(socket.source==="router")row.autoBoost=!deviceGroup && rd?.flow==="Auto-prioritized" && ["Gaming","Voice"].includes(rd.queue);
  if(rd?.detectOnly){
    row.queue="Best effort";
    row.dirQueue=[row.queue,row.queue];
    row.queueWhy="Detect only · "+rd.flow+" does not assign a queue or start WAN shaping.";
  }else if(rd?.queue){
    row.queue=rd.queue; row.dirQueue=[rd.queue,rd.queue];
    row.queueWhy=deviceGroup?reason:row.autoBoost?"Auto-prioritized · "+queueLabel(rd.queue)+" · "+rd.by:
      rd.found?.how==="flow-match" && rd.flow ? "Matched "+rd.flow+" with a score of "+rd.found.score+". Assigned to "+queueLabel(rd.queue)+". See Inspect for the evidence.":
      "Set by the router: "+(rd.flow || "recognized")+" ("+(rd.by || "recognizer")+").";
  }
  // Router rows the router did not judge itself (Discord opens a new socket to the same server about once a minute):
  // the router's rule matches the server, so these are tagged too. Show the tag the router really applied (conntrack
  // mark, CAKE diffserv4 tins) instead of the page's second-by-second preview, which says Best effort whenever a call goes quiet.
  else if(socket.source==="router" && (!rd || rd.detectOnly)){
    const mark=Number(socket.mark), dscp=Number.isFinite(mark) && (mark & 0x80) ? mark & 0x3f : 0;
    const tin=dscp===44?"Gaming":[46,32,40,48,56].includes(dscp)?"Voice":dscp===26?"Buffered video":[34,36,38,28,30,24,18,20,22,16].includes(dscp)?"Video":[8,1].includes(dscp)?"Bulk":null;
    if(!tin){
      row.queue="Best effort"; row.dirQueue=[row.queue,row.queue];
      row.queueWhy="No router priority mark or recognized flow for this connection.";
    }else{
      row.queue=tin; row.dirQueue=[tin,tin];
      row.queueWhy=tin==="Bulk"
        ?"Last stored mark on this connection: "+dscpName(dscp)+". No active Auto Bulk decision is shown. An idle connection can keep its last mark until the device sends another packet."
        :"Last stored mark on this connection: "+dscpName(dscp)+" ("+queueLabel(tin)+").";
    }
  }
  if(socket.source==="router" && !deviceGroup && state.wan.engine==="custom"){
    const fallbackPolicy=state.groups[row.group];
    const fallback=customQueueFallback(row.queue,state.wan.custom,fallbackPolicy?.queue===row.queue?fallbackPolicy.fallback:null);
    if(fallback){row.queueWhy+=" The dedicated lane is off. This traffic uses "+fallback+".";row.queue=fallback;}
    row.dirQueue=row.dirQueue?.map(q=>customQueueFallback(q,state.wan.custom,fallbackPolicy?.queue===q?fallbackPolicy.fallback:null) || q);
  }
  if(socket.source==="router" && isLowLatency(row.queue)){
    const hybrid=state.wan.engine==="hybrid" || state.wan.engine==="custom";   // both have separate Games and Voice lanes
    row.queue=hybrid?queueLabel(row.queue==="Voice" || row.queue==="Low latency"?"Voice":"Gaming"):"Low latency";
  }
  row.activity=profile?.name || (!deviceGroup && rd?.flow!=="Auto-prioritized" ? rd?.flow : undefined);
  row.peerHint=multicast(socket.ip) ? "Multicast" : interactive ? "Two-way UDP" : "";
  row.profileKey=profileKey;
  // Interest: game-likeness from traffic alone (see realtimeScore). Queue and saved flow are shown separately.
  const windows=socket.sizeReplay?.windows || [];
  const metrics={protocol,port:socket.port,owner:socket.owner?.org,sessionMinutes:sessionMinutes(socket),twoWay:steadySeconds(row),
    upPps:dirPps[0],downPps:dirPps[1],upBytes:row.sample.meanFrameBytes.up || 0,downBytes:row.sample.meanFrameBytes.down || 0,
    counts:windows.slice(-10).map(w=>(w[5] || 0)+(w[7] || 0)),bulkPps:state.bulkPps,sizeLimit:state.interactiveBytes};
  const rt=interestHistory.review(socket,metrics,realtimeScore(metrics));
  row.interest=rt.score;
  row.trafficEvidence=rt.evidence;
  const pr=rd?.detectOnly?{score:0,text:"Detect only · no priority applied by this flow."}:
    rd?.flowActive===false?{score:0,text:"Inactive · the saved queue assignment remains visible."}:
    priorityScore({lowLatency:isLowLatency(row.queue),auto:row.autoBoost,saved:!!row.activity,savedName:row.activity,
    smallUdp:interactive && avg<200,active:rate>0,twoWay:steadySeconds(row)});
  row.priority=pr.score;
  row.priorityText=rd?.pendingConfirmation?"Last confirmed priority · waiting for the next router sample. "+pr.text:pr.text;
  if(rd?.pendingConfirmation)row.queueWhy="Last confirmed queue · waiting for the next router sample. "+row.queueWhy;
  row.looksRealtime=!!rt.evidence?.kind && rt.score>=60 && !isLowLatency(row.queue);
  row.explanation=rt.text+
    " · Preview queue: "+queueLabel(row.queue)+" · "+(reason || "No unique saved match")+
    (typeof skipReason==="string"?" · Auto-prioritize skipped: "+skipReason:"")+
    (fallback && sizes.length?" · Latest rolling size ↑ "+sizes[0]+" B / ↓ "+sizes[1]+" B":"")+
    (bulkDir[0] || bulkDir[1]?" · Downloads: over "+state.bulkMbps+" Mbps ("+(bulkDir[0]?"↑ "+Math.round(dirKbps[0]/100)/10:"")+(bulkDir[0]&&bulkDir[1]?" / ":"")+(bulkDir[1]?"↓ "+Math.round(dirKbps[1]/100)/10:"")+" Mbps)":"")+
    " · "+avg+" mean frame bytes · "+rate+" packets/s";
  return row;
}

// High Interest but not prioritized: point the user at saving it.
// Small "traffic shape" line under a connection: two-way traffic (packets both directions in most of the last 10 s) is what
// games and calls look like; one-way is a download, upload or stream. From activeSeconds/twoWaySeconds and the window's packet counts.
// "Looks like" verdict from traffic shape only (never names a game: identity comes from server, port and network).
// Tuned on a typical shooter (about 66 packets/s each way, steady) and a voice call (bursty, silent most seconds):
//   game  = UDP, two-way in >=90% of the time, upload >=20 packets/s, steady upload, small upload packets
//   voice = UDP, small packets (<=250 B), upload silent in >=40% of the time (comes and goes with talking)
//   video = big packets (>=800 B) mostly in one direction
// Input: a recording (sample with 2-s bins [t, up packets, down packets, up bytes, down bytes]) or a live row.
// Shape summary of a router recording's 2-s bins: two-way share, packets/s each way, upload variation, quiet share.
function shapeStats(bins){
  const n=bins.length, ups=bins.map(v=>v[1]/2), upPps=ups.reduce((a,v)=>a+v,0)/n;
  const sd=Math.sqrt(ups.reduce((a,v)=>a+(v-upPps)**2,0)/n), r=v=>Math.round(v*100)/100;
  return {n, both:r(bins.filter(v=>v[1] && v[2]).length/n), upPps:r(upPps), downPps:r(bins.reduce((a,v)=>a+v[2]/2,0)/n),
    cv:upPps?r(sd/upPps):null, quiet:r(ups.filter(v=>v<5).length/n)};
}
function looksLike(x){
  const s=x.sample || x, proto=s.protocol || x.protocol;
  const size=s.meanFrameBytes || {}, up=size.up, down=size.down;
  let both, upPps, downPps, cv=null, quiet=null;
  if(s.shape && s.shape.n>=5)({both,upPps,downPps,cv,quiet}=s.shape);
  else if(Array.isArray(s.bins) && s.bins.length>=5){
    const b=s.bins, n=b.length, ups=b.map(v=>v[1]/2);
    both=b.filter(v=>v[1] && v[2]).length/n;
    upPps=ups.reduce((a,v)=>a+v,0)/n; downPps=b.reduce((a,v)=>a+v[2]/2,0)/n;
    const sd=Math.sqrt(ups.reduce((a,v)=>a+(v-upPps)**2,0)/n);
    cv=upPps?sd/upPps:null; quiet=ups.filter(v=>v<5).length/n;
  }else{
    const span=Math.max(1,x.activeSeconds || s.activeSeconds || 10);
    both=(x.twoWaySeconds ?? s.twoWaySeconds ?? 0)/10;
    upPps=(s.packets?.up || 0)/span; downPps=(s.packets?.down || 0)/span;
  }
  const big=Math.max(up || 0,down || 0), heavy=Math.max(upPps,downPps), light=Math.min(upPps,downPps);
  if(big>=800 && heavy>=4*Math.max(light,0.5))return {kind:"video",text:"looks like video or a download",why:"big packets ("+Math.round(big)+" B), mostly one way"};
  if(proto!=="UDP")return null;
  // A known voice service port beats the shape guess (talking continuously looks game-like for a while).
  const svc=typeof knownService==="function" ? knownService({...s,port:s.port ?? x.port,protocol:proto,owner:x.owner || s.owner}) : "";
  if(svc==="Discord voice" && upPps+downPps>=5)return {kind:"voice",text:"looks like voice",why:"Discord voice port"};
  if(both>=0.9 && upPps>=20 && (cv==null || cv<=0.3) && (up==null || up<=300))
    return {kind:"game",text:"looks like a game",why:"steady tick both ways, ~"+Math.round(upPps)+" packets/s up"+(cv!=null?", upload varies "+Math.round(cv*100)+"%":"")};
  const small=(up==null || up<=250) && (down==null || down<=250);
  // A keep-alive (about 1 small packet a second) is not a call: voice needs at least ~5 packets/s.
  if(small && (quiet!=null ? quiet>=0.4 : (both<0.9 || upPps<20)) && upPps+downPps>=5)
    return {kind:"voice",text:"looks like voice",why:"small packets that come and go"+(quiet!=null?" (upload quiet "+Math.round(quiet*100)+"% of the time)":"")};
  return null;
}
function trafficShape(row){
  const tw=row.twoWaySeconds || 0, act=row.activeSeconds || 0, p=row.sample?.packets || {}, proto=row.protocol || "";
  if(!act)return "";
  if(row.trafficEvidence?.kind || row.trafficEvidence?.recent)return "";
  const verdict=row.trafficEvidence?(row.trafficEvidence.transfer && row.trafficEvidence.media?
    {kind:"a transfer",text:"looks like video or a download",why:"large packets carry most bytes in one direction"}:null):looksLike(row);
  const text=(tw>=7?"steady two-way "+proto:tw>=1?"two-way "+proto+", on and off":
    p.up && !p.down?"one-way "+proto+" ↑ upload only":!p.up && p.down?"one-way "+proto+" ↓ download only":"one-way "+proto)+(verdict?" · "+verdict.text:"");
  const tip=(tw?"Packets went both ways in "+tw+" of the last 10 seconds":"No second in the last 10 had packets both ways")+
    ". Online games and voice calls are usually steady two-way UDP: small packets both ways, all the time. Downloads, uploads and video streams are mostly one-way."+
    (verdict?" Looks like "+verdict.kind+": "+verdict.why+". This is a guess from the traffic shape only; which game or app it is comes from the server, port and network.":"");
  return '<small class="conn-sub shape-tag"><span class="float-tip" tabindex="0" data-tip="'+escapeText(tip)+'">'+escapeText(text)+'</span></small>';
}
// Who a server belongs to, in plain words: well-known ports first where the owner alone is ambiguous
// (Discord voice runs on Cloudflare; Battle.net on several clouds), then the network owner without legal suffixes.
function friendlyOrg(org){
  return String(org || "").replace(/,?\s+(Inc\.?|LLC|L\.L\.C\.|Ltd\.?|Limited|Corporation|Corp\.?|B\.V\.?|GmbH|ApS|PBC|S\.A\.?|AG|Pty|Co\.)$/i,"").replace(/,\s*$/,"").trim();
}
function destinationOwner(row){
  return row.network==="LAN" ? "" : friendlyOrg(row.owner?.org || row.sample?.owner?.org);
}
function knownService(row){
  const port=Number(row.port), proto=row.protocol, org=row.owner?.org || row.sample?.owner?.org || "";
  if(proto==="UDP" && ((port>=19294 && port<=19344) || (port>=50000 && port<=50100)) && (!org || /cloudflare|discord/i.test(org)))return "Discord voice";
  if(proto==="TCP" && (port===1119 || port===3724))return "Battle.net";
  return "";
}
function routerOrg(row){ if(row.network==="LAN")return ""; return knownService(row) || friendlyOrg(row.owner?.org || row.sample?.owner?.org); }
// Router source Device cell: one device -> its name with the LAN IP underneath; several -> "3 devices" with a tip listing them.
function routerDeviceCell(row,children=[row]){
  if(row)return escapeText(row.device)+'<small class="conn-sub">'+escapeText(String(row.local).replace(/:\d+$/,"").replace(/^\[(.*)\]$/,"$1"))+'</small>';
  const names=[...new Set(children.map(r=>r.device))].sort();
  if(names.length===1)return escapeText(names[0])+'<small class="conn-sub">'+children.length+' connections</small>';
  return '<span class="float-tip interest-value" tabindex="0" data-tip="'+escapeText("Used by "+names.join(", ")+". Select Show to see each device's connections, or pick one device in the Device menu.")+'">'+names.length+' devices</span>';
}
function liveConnectionActions(row){
  const id=escapeText(row.id);
  const analyze=row.sample?'<button type="button" class="analyze-peer" data-analyze-peer="'+id+'" aria-label="Analyze Flow" data-tip="Analyze Flow"><span aria-hidden="true">∿</span></button>':'';
  return '<button class="inspect" data-id="'+id+'">Inspect</button>'+analyze;
}
// Summaries describe only the visible children. Do not feed aggregate values
// into individual decisions, filters, or the inspect/analyze actions.
function summarizeConnectionGroup(summary,children,columns){
  const count=children.length;
  function breakdown(values){
    const counts=new Map();
    for(const value of values)counts.set(value,(counts.get(value)||0)+1);
    const items=[...counts].sort((a,b)=>b[1]-a[1]);
    const tip=items.slice(0,8).map(([what,n])=>what+" on "+n+" of "+count).join(", ")+
      (items.length>8?" and "+(items.length-8)+" more":"");
    return {mixed:items.length>1,label:items[0][0],tip};
  }
  for(const key of ["networkOwner","group"]){
    if(!columns.includes(key))continue;
    const values=breakdown(children.map(r=>r[key]||"—"));
    summary[key]=values.mixed?"Multiple":values.label;
    if(values.mixed)summary[key+"Tip"]=values.tip;
  }
  const queues=breakdown(children.map(r=>{
    if(!r.queue)return "—";
    const label=queueLabel(r.queue);
    return notAppliedWhy(r)&&!label.startsWith("Best effort")?label+" · not applied":label;
  }));
  summary.lowCount=children.filter(r=>isLowLatency(r.queue)&&!notAppliedWhy(r)).length;
  summary.queue=queues.mixed?(summary.lowCount?"Low latency":"Mixed"):queues.label;
  summary.queueMixed=queues.mixed;
  summary.queueWhy=queues.tip;
  const direction=$("counterDirection").value;
  const side=key=>breakdown(children.map(r=>r.network==="LAN"?"—":dscpName(r[key])));
  const original=side("originalDscp");
  summary.originalMixed=original.mixed;
  const incoming=side("originalDscpDown");
  summary.originalDownMixed=incoming.mixed;
  summary.originalDscpDown=incoming.mixed?null:children[0]?.originalDscpDown??null;
  summary.originalDscp=original.mixed?null:children[0]?.originalDscp??null;
  const up=side("dscpUp"),down=side("dscpDown");
  const both=direction!=="up" && direction!=="down";
  const mixed=direction==="up"?up.mixed:direction==="down"?down.mixed:up.mixed||down.mixed;
  summary.tag=mixed?"Mixed":direction==="up"?"↑ "+up.label:direction==="down"?"↓ "+down.label:
    "↑ "+up.label+" · ↓ "+down.label;
  summary.dscpWhy=both && children.every(r=>r.dscpUp===r.dscpDown)
    ?"Both directions · "+up.tip
    :[direction!=="down"?"Upload · "+up.tip:"",direction!=="up"?"Download · "+down.tip:""].filter(Boolean).join(". ");
  // Sort by the highest visible code, without representing it as a group mark.
  const codes=children.flatMap(r=>r.network==="LAN"?[]:direction==="up"?[r.dscpUp]:
    direction==="down"?[r.dscpDown]:[r.dscpUp,r.dscpDown]).filter(v=>v!=null);
  summary.dscp=codes.length?Math.max(...codes):null;
  summary.connectionCount=count;
}

function connectionGroupCell(key,row){
  if(!row.connectionCount)return statCell(key,row);
  const detail=(text,tip)=>'<span class="float-tip interest-value" tabindex="0" data-tip="'+escapeText(tip)+'">'+escapeText(text)+'</span>';
  if((key==="networkOwner"||key==="group")&&row[key+"Tip"])return detail(row[key],row[key+"Tip"]);
  if(key==="queue"){
    if(row.queue==="—")return "—";
    const partial=row.queueMixed && row.lowCount;
    const text=partial?'<strong>'+row.lowCount+' of '+row.connectionCount+'</strong><br>Low latency':escapeText(row.queue);
    return queuePill(row.queueMixed?"Mixed":row.queue,text,row.queueWhy,String(row.queue).endsWith(" · not applied"));
  }
  if(key==="dscp"){
    if(row.source==="router" && !routerApplying())return statCell(key,row);
    if(row.dscp==null)return "—";
    return statCell(key,row);
  }
  return statCell(key,row);
}

function monitorApplicationRows(rows,showOwner){
  // Resolve the parent application before separating devices. Keep the original
  // row IDs for Inspect, filters and individual connection actions.
  const view=routerGroupBy==="app-device"?"app":routerGroupBy;
  return window.afqApplicationView?.monitorRows?.(rows,view,showOwner) ?? rows;
}
function connectionGroupKey(row){
  const key=row.groupKey ?? row.name;
  if(routerGroupBy!=="app-device" || row.source!=="router")return key;
  const mac=String(row.deviceMac||"").trim().toLowerCase();
  const host=String(row.local||"").replace(/:\d+$/,"").replace(/^\[(.*)\]$/,"$1");
  const device=mac && mac!=="00:00:00:00:00:00"?"mac:"+mac:host?"host:"+host:"name:"+row.device;
  return "app-device:"+JSON.stringify([key,device]);
}
function groupedPcRows(rows, columns, sort, descending) {
  const groups=new Map();
  for(const row of rows){
    const key=connectionGroupKey(row);
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(row);
  }
  const summaries=Array.from(groups,([key,children])=>{
    const name=children[0].name;
    const measured=children.filter(r=>r.sample);
    const counted=children.filter(r=>r.bytes!=null);
    const deviceNames=[...new Set(children.map(r=>r.device || "This PC"))];
    const network=[...new Set(children.map(r=>r.network).filter(Boolean))].sort().join("/");
    const leader=measured.reduce((a,r)=>!a || r.interest>a.interest?r:a,null);
    const summary={name,network,trafficEvidence:leader?.trafficEvidence,looksRealtime:leader?.looksRealtime,
      device:deviceNames.length===1?deviceNames[0]:deviceNames.length+" devices",source:children[0].source,protocol:[...new Set(children.map(r=>r.protocol))].join(", "),
      group:null,queue:null,dscp:null,interest:measured.length?Math.max(...measured.map(r=>r.interest)):null,
      priority:measured.length?Math.max(...measured.map(r=>r.priority)):null,
      priorityText:(()=>{const b=measured.reduce((a,r)=>!a || r.priority>a.priority?r:a,null);return b?(children.length>1?"Highest of "+children.length+" connections · ":"")+b.priorityText:"";})(),
      explanation:(()=>{
        const best=leader;
        if(!best)return "No measured connections";
        return (children.length>1?"Highest of "+children.length+" connections · ":"")+interestBreakdown(best);
      })(),
      bytes:counted.length?counted.reduce((n,r)=>n+r.bytes,0):null,
      packets:counted.length?counted.reduce((n,r)=>n+r.packets,0):null};
    {
      const win=counted.map(r=>r.totals?.[statPrefs.windowSeconds]).filter(Boolean);
      const t=win.reduce((a,w)=>a.map((v,i)=>v+w[i]),[0,0,0,0]);
      summary.avgUp=t[1]?t[0]/t[1]:null; summary.avgDown=t[3]?t[2]/t[3]:null;
      const d=$("counterDirection").value;
      summary.avgSize=d==="up"?summary.avgUp:d==="down"?summary.avgDown:t[1]+t[3]?(t[0]+t[2])/(t[1]+t[3]):null;
    }
    summary.pps=counterPps(summary.packets);
    if(children.length>1)summarizeConnectionGroup(summary,children,columns);
    // A program with one connection shows that connection's own values on its row.
    return {summary:children.length===1?{...children[0],name}:summary,children,key};
  });
  summaries.sort((a,b)=>{
    const x=a.summary[sort],y=b.summary[sort];
    if(x==null && y!=null)return 1;
    if(y==null && x!=null)return -1;
    const diff=numericStats.includes(sort)?x-y:String(x).localeCompare(String(y));
    return (descending?-diff:diff) || a.summary.name.localeCompare(b.summary.name);
  });
  return summaries.map(({summary,children,key})=>{
    const open=expandedProcesses.has(key);
    const first=children[0];
    const title=window.afqApplicationView?.heading?.(first)??escapeText(summary.name);
    const entryTitle=r=>(r.deviceLabel && state.profiles[r.profileKey]?afqEntries.master(state.profiles[r.profileKey]).name:r.appTitle)+" - "+r.entry;
    const entryLine=r=>r.entry?'<span class="afq-entry-label"><button type="button" class="profile-link" data-open-profile="'+escapeText(r.profileKey)+'">'+escapeText(entryTitle(r))+'</button></span>':"";
    const toggle=children.length===1
      ?(first.entry&&!first.deviceLabel&&first.name===first.appTitle?entryLine(first):title)+(window.foundEvidence?foundEvidence.chip(children[0]):"")+'<small class="conn-sub">'+escapeText(children[0].source==="router"
        ?[children[0].remote===summary.name?"":children[0].remote,!first.deviceLabel && children[0].activity && children[0].activity!==summary.name?children[0].activity:"",
          first.appTitle===undefined&&routerOrg(first)!==summary.name?routerOrg(first):""].filter(Boolean).join(" · ")
        :children[0].remote)+'</small>'+hostnameLine(children[0])+trafficShape(children[0])
      :'<button class="profile-link" data-process="'+escapeText(key)+'" aria-expanded="'+open+'">'+
        (open?'▾ ':'▸ ')+title+' ('+children.length+')</button>'+
        (!open && summary.source==="router"?groupedHostnames(children):"");
    const matches=new Map(), other=[];
    for(const child of children){
      const decision=child.source==="router" && child.routerDecision;
      const savedName=decision && decision.by!=="device group" && !decision.auto && decision.flow!=="Auto-prioritized" && decision.flow;
      const name=decision?.monitorFlow || savedName || (!child.devicePolicyGroup && child.profileKey && child.activity);
      if(!name){other.push(child);continue;}
      if(!matches.has(name))matches.set(name,[]);
      matches.get(name).push(child);
    }
    const labels=[];
    for(const [name,matched] of matches){
      const passive=matched.every(r=>r.routerDecision?.monitorFlow || r.routerDecision?.detectOnly);
      const suffix=passive?' · Detect only':'';
      // A router-only match may arrive before a local profile or any packet counters.
      const key=matched.find(r=>r.profileKey && state.profiles[r.profileKey]?.name===name)?.profileKey ||
        Object.keys(state.profiles).find(k=>state.profiles[k].name===name);
      const entry=matched[0].entry;
      const localTitle=entry && !matched[0].deviceLabel && summary.name===matched[0].appTitle;
      const caption=entry?entryTitle(matched[0]):name;
      const link=key?'<button class="profile-link" data-open-profile="'+escapeText(key)+'">'+escapeText(caption)+'</button>':escapeText(caption);
      if(children.length>1){
        const chip=window.foundEvidence?foundEvidence.bestChip(matched):"";
        labels.push('<div class="process-matches">'+(localTitle?"":"Matched ")+link+' ('+matched.length+')'+suffix+chip+'</div>');
      }else if((key||first.deviceLabel)&&!localTitle){
        labels.push('<div class="process-matches">Matched '+link+suffix+'</div>');
      }
    }
    if(children.length>1 && other.length && window.foundEvidence){
      const chip=foundEvidence.bestChip(other);
      if(chip)labels.push('<div class="process-matches">'+chip+'</div>');
    }
    if(children[0].source==="router" && routerGroupBy==="app-device" && !columns.includes("device"))
      labels.push('<small class="conn-sub">'+escapeText(summary.device)+'</small>');
    const matchedFlows=labels.join("");
    // Details: one connection -> Inspect it directly; several -> a visible Show/Hide that expands the program.
    const details=children.length===1
      ?liveConnectionActions(children[0])
      :'<button class="inspect show-connections" data-process="'+escapeText(key)+'" aria-expanded="'+open+'">'+(open?'Hide':'Show '+children.length)+'</button>';
    const viaRouter=children[0].source==="router";
    const head='<tr class="process-row">'+columns.map(k=>'<td>'+(k==="name"?toggle+matchedFlows+(children.length===1?(window.afqApplicationView?.badge(children[0])||""):open?"":window.afqApplicationView?.groupBadge?.(children)||""):k==="device" && viaRouter?routerDeviceCell(children.length===1?children[0]:null,children):(k==="queue" || k==="dscp" || k==="originalDscp") && open && children.length>1?'<small>Per connection below</small>':connectionGroupCell(k,summary))+'</td>').join("")+'<td>'+details+'</td></tr>';
    if(!open || children.length===1)return head;
    return head+children.map(r=>{
      // Router child rows: the server endpoint is the label; the matched flow or network owner goes underneath when it differs from the group name.
      const owner=viaRouter && destinationOwner(r);
      const hasAppCell=viaRouter && r.appTitle!==undefined;
      const hints=hasAppCell?[r.remote!==r.appTitle?r.remote:"",r.peerHint].filter(Boolean):
        viaRouter?[owner?r.remote:"",r.activity && r.activity!==summary.name?r.activity:"",routerOrg(r)!==summary.name && routerOrg(r)!==owner?routerOrg(r):"",r.peerHint].filter(Boolean):[r.activity?r.remote:"",r.peerHint].filter(Boolean);
      const childTitle=hasAppCell?window.afqApplicationView.heading(r,true):
        statCell("name",{...r,name:viaRouter?(owner || r.remote):r.activity || r.remote});
      const label=(r.entry&&!r.deviceLabel?entryLine(r):childTitle)+(r.deviceLabel&&r.entry?entryLine(r):"")+(r.routerDecision?.monitorFlow?'<div class="process-matches">Matched '+escapeText(r.routerDecision.monitorFlow)+' · Detect only</div>':"")+(viaRouter && window.foundEvidence?foundEvidence.chip(r):"")+(hints.length?'<small class="conn-sub">'+escapeText(hints.join(" · "))+'</small>':"")+hostnameLine(r)+trafficShape(r);
      return '<tr class="child-row">'+columns.map(k=>'<td>'+(k==="name"?label+(window.afqApplicationView?.badge(r,true)||""):k==="device" && viaRouter?routerDeviceCell(r):statCell(k,r))+'</td>').join("")+
        '<td>'+liveConnectionActions(r)+'</td></tr>';
    }).join("");
  }).join("");
}
