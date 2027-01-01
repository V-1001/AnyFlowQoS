"use strict";
// Router-side marking: saved flows -> DSCP marks on the router (tools/router_bridge.py -> router_marking.py).
// Static rules (Match endpoints, hand-added server rules) are applied with "Apply to router". Connections the
// page recognizes right now (fingerprints, cross-server matches) are sent as live entries that expire after
// 5 minutes unless refreshed. Best effort is never marked; Bulk only marks unmarked traffic; marks only go up.
(function(){
  if(!AFQ.live)return;
  const BRIDGE="http://127.0.0.1:8798";
  const APPLIED_KEY="anyflow-router-applied-config", LIVE_KEY="anyflow-router-live-marking";
  const MARKED_QUEUES=["Gaming","Voice","Low latency","Video","Buffered video","Bulk"];
  // Which endpoints the router marks, for the DSCP column's "Set by" (exact endpoints only).
  window.routerMarkingInfo={staticKeys:new Set(),liveKeys:new Set()};
  const keyOf=e=>e.ip+":"+e.port+" / "+e.protocol;
  const box=$("routerMarking");
  if(!box)return;
  box.hidden=false;
  const button=$("applyRouter"), status=$("applyStatus"), liveBox=$("liveMarking"), rulesBody=$("routerRulesBody");
  liveBox.checked=localStorage.getItem(LIVE_KEY)!=="off";
  liveBox.onchange=()=>{localStorage.setItem(LIVE_KEY,liveBox.checked?"on":"off");pushLive(true);};

  const queueOf=profile=>state.groups[profile.group]?.queue;
  // "1.2.3.4:8572 / TCP" or "2001:db8::1:443 / UDP"
  function parseEndpoint(text){
    const m=String(text).match(/^\[?([0-9a-fA-F:.]+?)\]?:(\d+)\s*\/\s*(TCP|UDP)$/i);
    return m?{ip:m[1],port:Number(m[2]),protocol:m[3].toUpperCase()}:null;
  }
  function staticRules(){
    const rules=[];
    for(const p of Object.values(state.profiles)){
      const queue=queueOf(p);
      if(p.enabled===false || !MARKED_QUEUES.includes(queue))continue;
      for(const server of p.matchingServers || []){
        const e=parseEndpoint(server);
        if(e && afqPorts.allows(p,e.protocol,e.port))rules.push({queue,net:e.ip,protocol:e.protocol,ports:[[e.port,e.port]],flow:p.name});
      }
      for(const r of p.serverRules || []){
        if(r.match===false)continue;
        for(const rule of afqPorts.intersect(p,r))
          rules.push({queue,net:r.net || "any",protocol:rule.protocol,ports:rule.ports,flow:p.name});
      }
    }
    return rules.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  // What "Apply to router" saves in the router's /etc/config/anyflowqos (rpcd set_config validates it again).
  const safeName=n=>String(n || "Flow").replace(/[^A-Za-z0-9 _.()+-]/g,"-").slice(0,32) || "Flow";
  const scopeModes=["all","include"];
  function detectorScope(source,detector){
    if(detector==="bulk" && !scopeModes.includes(source.bulkScope) && !Array.isArray(source.bulkDeviceGroups) && !Array.isArray(source.bulkDevices))
      return detectorScope(source,"auto");
    const ids=source[detector+"DeviceGroups"];
    return {mode:scopeModes.includes(source[detector+"Scope"])?source[detector+"Scope"]:Array.isArray(ids)?"include":"all",ids:ids || [],devices:source[detector+"Devices"] || []};
  }
  function deviceMacs(source,ids,devices=[]){
    return [...new Set([...devices.map(m=>m.toLowerCase()),...ids.flatMap(id=>Object.keys(source.deviceGroups?.[id]?.members || {}).map(m=>m.toLowerCase()))])].sort();
  }
  function exclusionLines(text){
    const parsed=parseExclusions(text || "");
    if(parsed.error)throw Error(parsed.error);
    return parsed.list.map(rule=>[rule.net,rule.ports.map(([lo,hi])=>lo===hi?lo:lo+"-"+hi).join(",")].filter(Boolean).join(" "));
  }
  function assignedMacs(source,group,mode){
    return deviceMacs(source,Object.entries(deviceModes(group)).filter(([,v])=>v===mode).map(([id])=>id));
  }
  function remoteMacs(g,mode){
    const old=g.match_all && (mode==="locked")===(g.exclusive===true);
    return [...new Set((g[mode] || (old?g.members:null) || []).map(m=>m.toLowerCase()))].sort();
  }
  function adoptAssignment(source,g,group,changed){
    if(!Array.isArray(g.defaults) && !Array.isArray(g.locked) && !g.match_all)return;
    const modes={...deviceModes(group)};
    let edited=false;
    for(const mode of ["defaults","locked"]){
      const wanted=remoteMacs(g,mode);
      if(JSON.stringify(assignedMacs(source,group,mode))===JSON.stringify(wanted))continue;
      source.deviceGroups??={};
      const left=new Set(wanted);
      for(const [id,value] of Object.entries(modes)){
        if(value!==mode)continue;
        const macs=deviceMacs(source,[id]);
        if(macs.every(m=>left.has(m)))macs.forEach(m=>left.delete(m));
        else delete modes[id];
      }
      if(left.size){
        const remaining=[...left].sort();
        let id=Object.keys(source.deviceGroups).find(key=>!modes[key] && JSON.stringify(deviceMacs(source,[key]))===JSON.stringify(remaining));
        if(!id){
          const base="router-"+mode+"-"+g.name;
          id=base;
          for(let n=2;Object.hasOwn(source.deviceGroups,id);n++)id=base+"-"+n;
          source.deviceGroups[id]={name:g.name+" (router devices)",members:Object.fromEntries(remaining.map(mac=>[mac,mac]))};
        }
        modes[id]=mode;
      }
      edited=true;
    }
    if(edited){
      group.deviceModes=modes;
      delete group.matchAll;
      delete group.exclusive;
      changed.push("deviceGroups");
    }
  }
  function routerConfig(source=state){
    source={...source};
    window.afqMigrateDetectorScopes(source);
    const groups=Object.entries(source.groups).map(([name,g])=>{
      const members=Array.isArray(g.deviceGroups)?deviceMacs(source,g.deviceGroups):null;
      return {name:safeName(name),queue:g.queue || "Best effort",...(g.fallback!==undefined?{fallback:g.fallback || null}:{}),
        shape:g.cap===true,match_all:false,exclusive:false,...(members?{members}:{}),
        defaults:assignedMacs(source,g,"defaults"),locked:assignedMacs(source,g,"locked")};
    });
    afqEntries.validate(source.profiles);
    const known=new Set(groups.map(g=>g.name));
    const flows=[];
    for(const p of Object.values(source.profiles)){
      const group=safeName(p.group);
      if(!known.has(group))continue;
      const endpoints=[];
      for(const server of p.matchingServers || []){
        const e=parseEndpoint(server);
        if(e)endpoints.push(e.ip+" "+e.protocol.toLowerCase()+" "+e.port);
      }
      for(const r of p.serverRules || []){
        if(r.match===false)continue;
        // "Both" (TCP and UDP) is "any" for the router.
        endpoints.push((r.net || "any")+" "+(r.protocol==="Both"?"any":String(r.protocol || "any").toLowerCase())+((r.ports || []).length?" "+r.ports.map(([lo,hi])=>lo===hi?lo:lo+"-"+hi).join(","):""));
      }
      // Recognition model inputs for the router: every server this flow was seen on, and its upload packet size.
      const refs=[...recordedServerRefs(p),...(p.servers || []).map(parseEndpoint).filter(Boolean)];
      const servers=[...new Set(refs.filter(r=>r && r.ip && r.port && /^(TCP|UDP)$/i.test(r.protocol) && !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(r.ip))
        .map(r=>r.ip+" "+String(r.protocol).toLowerCase()+" "+Number(r.port)))];
      const ups={};
      for(const r of observations(p))if(Number.isFinite(r?.meanFrameBytes?.up))(ups[String(r.protocol).toLowerCase()] ??= []).push(r.meanFrameBytes.up);
      const up_mean=Object.entries(ups).map(([proto,v])=>{v.sort((a,b)=>a-b);return proto+" "+(Math.round(v[v.length>>1]*10)/10);});
      const disabled_joins=[...new Set(p.disabledJoins || [])];
      const joins=(Array.isArray(p.joins)?p.joins:[]).filter(j=>!disabled_joins.includes(j) && typeof j==="string" && /^v1 o=[ud0-9.]+( m=[a-z0-9,]+)?$/.test(j)).slice(-256);
      flows.push({name:safeName(p.name),group,enabled:p.enabled!==false,apply:p.applyPriority!==false,endpoints:[...new Set(endpoints)],port_limits:afqPorts.wire(p),application:p.application || "",hostnames:p.hostnames || [],servers,up_mean,joins,disabled_joins});
    }
    // The WAN card owns rates and link-layer settings and submits its own partial patch.
    const global={when:source.wan.markOnly===true?"mark":source.wan.always===true?"always":"active",hold:Math.max(0,Math.min(3600,Math.round(source.wan.holdSeconds ?? 120))),
      auto_shape:source.autoShape!==false,auto:source.auto===true,interactive_bytes:Math.max(64,Math.min(1500,Math.round(source.interactiveBytes || 600))),
      hostname_memory:source.hostnameMemory ?? 15,bulk_protocol:source.bulkProtocol ?? 'both',bulk_parallel:source.bulkParallel!==false,
      bulk_connections:source.bulkConnections ?? 3,bulk_min_bytes:source.bulkMinBytes ?? 1000000,bulk_enter:source.bulkEnter ?? 6,bulk_release:source.bulkRelease ?? 10,
      bulk_detect:source.bulkDetect ?? source.auto===true,bulk_pps:Math.max(0,Math.round(source.bulkPps ?? 250)),bulk_mbps:Math.max(0,Math.min(100000,Math.round(source.bulkMbps ?? 50))),
      auto_destination:source.autoDestination ?? "automatic",auto_fallback:source.autoFallback ?? "voice",
      auto_reassess:source.autoReassess!==false,auto_mirror:source.autoMirror!==false,auto_skip_web:source.autoSkipWeb!==false,auto_skip_vpn:source.autoSkipVpn!==false,
      bulk_skip_vpn:(source.bulkSkipVpn ?? source.autoSkipVpn)!==false};
    for(const detector of ["auto","bulk"]){
      const {mode,ids,devices}=detectorScope(source,detector);
      const macs=mode==="all"?[]:deviceMacs(source,ids,devices);
      if(macs.length>256)throw Error("Select at most 256 devices for "+detector+" detection.");
      global[detector+"_scope"]=mode;
      global[detector+"_device"]=macs;
      const never=deviceMacs(source,source[detector+"NeverGroups"] || [],source[detector+"NeverDevices"] || []);
      if(never.length>512)throw Error("Select at most 512 devices to always exclude from "+detector+" detection.");
      global[detector+"_never_device"]=never;
      global[detector+"_exclude"]=exclusionLines(source[detector+"Exclude"] ?? source.autoExclude);
    }
    global.auto_limit=global.auto_scope==="include";
    return {global,groups,flows};
  }
  // Keep the library's group IDs when their MAC union agrees with the router.
  // Preserve explicit selections, then represent any remaining router addresses as individual devices.
  window.afqAdoptRouterGlobal=function(target,g){
    const changed=[], set=(key,value,obj=target)=>{if(JSON.stringify(obj[key])!==JSON.stringify(value)){obj[key]=value;changed.push(key);}};
    if(window.afqMigrateDetectorScopes(target))changed.push("detectorScopes");
    g=window.afqMigrateDetectorGlobal(g);
    target.wan ??= {};
    if(["active","always","mark"].includes(g.when)){set("always",g.when==="always",target.wan);set("markOnly",g.when==="mark",target.wan);}
    if(Number.isInteger(g.hold) && g.hold>=0 && g.hold<=3600)set("holdSeconds",g.hold,target.wan);
    for(const [key,uci] of [["auto","auto"],["bulkDetect","bulk_detect"],["autoShape","auto_shape"],["autoReassess","auto_reassess"],["autoMirror","auto_mirror"],["autoSkipWeb","auto_skip_web"],["autoSkipVpn","auto_skip_vpn"]])
      if(typeof g[uci]==="boolean")set(key,g[uci]);
    if(["automatic","gaming","voice"].includes(g.auto_destination))set("autoDestination",g.auto_destination);
    if(["gaming","voice"].includes(g.auto_fallback))set("autoFallback",g.auto_fallback);
    if(Number.isInteger(g.interactive_bytes) && g.interactive_bytes>=64 && g.interactive_bytes<=1500)set("interactiveBytes",g.interactive_bytes);
    if(Number.isInteger(g.bulk_pps) && g.bulk_pps>=0)set("bulkPps",g.bulk_pps);
    if([0,5,15,30].includes(g.hostname_memory))set("hostnameMemory",g.hostname_memory);
    if(["both","tcp","udp"].includes(g.bulk_protocol))set("bulkProtocol",g.bulk_protocol);
    if(typeof g.bulk_parallel==="boolean")set("bulkParallel",g.bulk_parallel);
    if(Number.isInteger(g.bulk_connections))set("bulkConnections",g.bulk_connections);
    if(Number.isInteger(g.bulk_min_bytes))set("bulkMinBytes",g.bulk_min_bytes);
    if(Number.isInteger(g.bulk_enter))set("bulkEnter",g.bulk_enter);
    if(Number.isInteger(g.bulk_release))set("bulkRelease",g.bulk_release);
    if(Number.isInteger(g.bulk_mbps) && g.bulk_mbps>=0 && g.bulk_mbps<=100000)set("bulkMbps",g.bulk_mbps);
    if(typeof (g.bulk_skip_vpn ?? g.auto_skip_vpn)==="boolean")set("bulkSkipVpn",g.bulk_skip_vpn ?? g.auto_skip_vpn);
    function adoptDevices(idsKey,devicesKey,prior,addresses){
      if(!Array.isArray(addresses))return;
      const want=[...new Set(addresses.map(m=>String(m).toLowerCase()))].sort();
      const ids=prior.ids.filter(id=>Object.hasOwn(target.deviceGroups || {},id) && deviceMacs(target,[id]).every(m=>want.includes(m)));
      const covered=new Set(deviceMacs(target,ids));
      const devices=new Set(prior.devices.map(m=>m.toLowerCase()).filter(m=>want.includes(m)));
      for(const mac of want)if(!covered.has(mac))devices.add(mac);
      set(idsKey,ids);
      set(devicesKey,[...devices].sort());
    }
    const previous={auto:detectorScope(target,"auto"),bulk:detectorScope(target,"bulk")};
    const legacyMode=typeof g.auto_limit==="boolean"?(g.auto_limit?"include":"all"):null;
    for(const detector of ["auto","bulk"]){
      const lines=g[detector+"_exclude"] ?? g.auto_exclude;
      if(Array.isArray(lines)){
        const key=detector+"Exclude";
        let current;
        try{current=exclusionLines(target[key]);}catch{}
        if(target[key]===undefined || JSON.stringify(current)!==JSON.stringify(lines))
          set(key,lines.map(line=>{const [net,ports]=String(line).split(" ");return net==="any"?ports || "":ports?net+" "+ports:net;}).join("\n"));
      }
      const neverGroups=detector+"NeverGroups", neverDevices=detector+"NeverDevices";
      adoptDevices(neverGroups,neverDevices,{ids:target[neverGroups] || [],devices:target[neverDevices] || []},g[detector+"_never_device"] ?? ("auto_limit" in g ? [] : undefined));
      const mode=g[detector+"_scope"] ?? g.auto_scope ?? legacyMode;
      if(!scopeModes.includes(mode))continue;
      const idsKey=detector+"DeviceGroups", devicesKey=detector+"Devices", prior=previous[detector];
      set(detector+"Scope",mode);
      if(mode==="all"){set(idsKey,prior.ids);set(devicesKey,prior.devices);continue;}
      const addresses=g[detector+"_device"] ?? (g[detector+"_scope"]==null?g.auto_device:[]);
      adoptDevices(idsKey,devicesKey,prior,addresses);
    }
    return changed;
  };
  function liveEntries(){
    const seen=new Map();
    for(const row of pcConnections){
      const p=row.profileKey && state.profiles[row.profileKey], queue=p && queueOf(p);
      if(!p || state.groups[p.group]?.deviceGroups || p.enabled===false || !MARKED_QUEUES.includes(queue) || !row.sample || !afqPorts.allows(p,row.protocol,row.sample.port))continue;
      const entry={queue,ip:row.sample.ip,protocol:row.protocol,port:row.sample.port,flow:p.name};
      if(!/^(TCP|UDP)$/.test(entry.protocol) || !entry.port || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|169\.254\.|f[cd]|fe80|::1$|22[4-9]\.|23\d\.|255\.)/i.test(entry.ip))continue;
      seen.set(entry.queue+entry.ip+entry.protocol+entry.port,entry);
    }
    return [...seen.values()];
  }
  async function post(path,body){
    // No Content-Type header: a simple request, so the browser sends no preflight.
    const response=await fetch(BRIDGE+path,{method:"POST",body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
    if(!response.ok)throw Error("HTTP "+response.status);
    return response.json();
  }
  let applied=localStorage.getItem(APPLIED_KEY), routerHasChain=null, busy=false;
  function refreshButton(){
    const now=JSON.stringify(routerConfig());
    const dirty=now!==applied || routerHasChain===false;
    button.disabled=busy || !dirty;
    if(!busy && !dirty && routerHasChain)status.textContent="✓ Saved to router · "+staticRules().length+" rule"+(staticRules().length===1?"":"s");
    else if(!busy && dirty)status.textContent=routerHasChain===false?"Not on the router yet (or the router was restarted).":"Changes not applied to the router yet.";
  }
  button.onclick=async()=>{
    busy=true;button.disabled=true;status.textContent="Applying…";
    const config=routerConfig(), rules=staticRules();
    try{
      const result=await post("/config",config);
      if(!result.ok)throw Error(result.error || result.message || "router refused it");
      applied=JSON.stringify(config);localStorage.setItem(APPLIED_KEY,applied);syncKeys();
      busy=false;await readBack();await pushLive(true);
      status.textContent="✓ Saved to router · "+rules.length+" rule"+(rules.length===1?"":"s")+" (kept across reboots)";
    }catch(error){busy=false;status.textContent="Could not apply: "+error.message+(AFQ.router?"":" (is tools\\start_router_bridge.ps1 running?)");button.disabled=false;}
  };
  async function readBack(){
    try{
      const r=await (await fetch(BRIDGE+"/marking",{signal:AbortSignal.timeout(20000)})).json();
      routerHasChain=r.ok && r.rules?.length>0;
      if(!r.ok){rulesBody.textContent="Could not read the router: "+r.error;return;}
      const sets=Object.entries(r.sets || {}).filter(([,n])=>n).map(([name,n])=>name+": "+n).join(", ") || "no entries";
      rulesBody.innerHTML='<p><small>Read back from the router (nft table inet anyflowqos). '+(r.storeActive?"Download copy (ct mark store) is active.":"<b>Download copy is not active</b>: marks only affect upload until start-down runs.")+'</small></p>'+
        (r.rules?.length?'<table><thead><tr><th>Rule</th><th>Packets marked</th></tr></thead><tbody>'+r.rules.map(x=>'<tr><td>'+escapeText(x.comment)+'</td><td>'+x.packets.toLocaleString()+'</td></tr>').join("")+'</tbody></table>':'<p>No marking rules on the router.</p>')+
        '<p><small>Entries per set: '+escapeText(sets)+'</small></p>'+recognizerHtml();
    }catch{rulesBody.textContent=AFQ.router?"Couldn’t read router marking status. Refresh to retry.":"Router bridge unavailable.";routerHasChain=null;}
    refreshButton();
  }
  let lastLive="",lastPush=0;
  async function pushLive(force){
    if(window.routerRecognize){$("liveStatus").textContent="The router recognizes connections by itself, so the page does not send its own.";return;}
    if(!liveBox.checked || !routerHasChain || !pcTableActive)return;
    const live=liveEntries(), key=JSON.stringify(live);
    if(!live.length || (!force && key===lastLive && Date.now()-lastPush<60000))return;
    try{
      const result=await post("/marking/live",{live});
      if(result.ok){lastLive=key;lastPush=Date.now();window.routerMarkingInfo.liveKeys=new Set(live.map(keyOf));$("liveStatus").textContent="Marking "+live.length+" recognized connection"+(live.length===1?"":"s")+" on the router: "+[...new Set(live.map(e=>e.flow))].join(", ")+".";}
      else $("liveStatus").textContent="Router refused the live entries: "+result.message;
    }catch{$("liveStatus").textContent=AFQ.router?"Couldn’t read router marking status. Refresh to retry.":"Router bridge unavailable.";}
  }
  function syncKeys(){
    try{
      const config=JSON.parse(applied || "{}");
      window.routerMarkingInfo.staticKeys=new Set((config.flows || []).flatMap(f=>f.endpoints || []).map(e=>e.split(" "))
        .filter(([ip,proto,port])=>!ip.includes("/") && ip!=="any" && proto!=="any" && /^\d+$/.test(port || ""))
        .map(([ip,proto,port])=>keyOf({ip,port:Number(port),protocol:proto.toUpperCase()})));
    }catch{}
  }
  syncKeys();
  // The router's own recognizer (ubus anyflowqos status -> recognizer), refreshed every 10 s.
  window.routerRecognizerState=null;
  function recognizerHtml(){
    const r=window.routerRecognizerState;
    if(!r)return '<p><small>Router recognition is off.</small></p>';
    const list=(r.recognized || []).filter(d=>d.by!=="saved endpoint");
    return '<p><small>Router recognition · shaping '+(r.shaping?.on?"on":"off")+' ('+escapeText(r.shaping?.reason || "")+')</small></p>'+
      (list.length?'<table><thead><tr><th>Connection</th><th>Flow</th><th>Queue</th><th>How</th><th>Why</th></tr></thead><tbody>'+list.map(d=>'<tr><td>'+escapeText(d.conn)+'</td><td>'+escapeText(d.flow)+'</td><td>'+escapeText(queueLabel(d.queue))+'</td><td>'+escapeText(d.how || "—")+'</td><td><small>'+escapeText(d.by)+'</small></td></tr>').join("")+'</tbody></table>':'<p><small>No connections recognized right now beyond saved endpoints.</small></p>');
  }
  async function pollStatus(){
    try{
      const s=await (await fetch(BRIDGE+"/status",{signal:AbortSignal.timeout(20000)})).json();
      // The router's watcher runs whenever QoS is on (it no longer depends on Follow saved flows to new servers).
      window.routerRecognize=s?.recognizer!=null;
      window.routerRecognizerState=s?.recognizer || null;
      if($("routerRules").open)readBack();
    }catch{}
  }
  if(AFQ.router){
    document.addEventListener("routerstatus",()=>{
      window.routerRecognizerState=window.AFQ_STATUS.recognizer || null;
      window.routerRecognize=window.routerRecognizerState!==null;
    });
  }else{
    pollStatus(); setInterval(pollStatus,10000);
  }
  $("routerRules").addEventListener("toggle",()=>{if($("routerRules").open)readBack();});
  // A browser that never pressed Apply has no record of it: compare with what the router really has instead.
  async function syncAppliedFromRouter(){
    try{
      const r=await (await fetch(BRIDGE+"/config",{signal:AbortSignal.timeout(20000)})).json();
      if(!r.groups)return;
      window.routerGlobal=r.global || null;
      const norm=c=>JSON.stringify({
        groups:(c.groups || []).map(g=>[g.name,g.queue,g.fallback || null,g.shape===true,remoteMacs(g,"defaults"),remoteMacs(g,"locked"),g.members || null]).sort(),
        flows:(c.flows || []).map(f=>[f.name,f.group,f.enabled!==false,f.apply!==false,f.application || "",[...(f.endpoints || [])].sort(),[...(f.port_limits || [])].sort(),[...(f.hostnames || [])].sort()]).sort(),
        global:[c.global?.when,c.global?.hold,c.global?.auto===true,c.global?.auto_shape!==false]});
      const mine=routerConfig();
      if(norm(r)===norm(mine)){applied=JSON.stringify(mine);localStorage.setItem(APPLIED_KEY,applied);syncKeys();refreshButton();}
    }catch{}
  }
  if(AFQ.router){
    box.hidden=true;
    let confirmed=null;
    const list=v=>Array.isArray(v)?v:(v?[v]:[]);
    // UCI MAC lists are sets. An older installation can return a different order or letter case.
    function sameSetting(key,current,desired){
      if (["auto_device","bulk_device","auto_never_device","bulk_never_device"].includes(key) && Array.isArray(current)){
        const normalize=items=>[...new Set(items.map(mac=>mac.toLowerCase()))].sort();
        return JSON.stringify(normalize(current))===JSON.stringify(normalize(desired));
      }
      return JSON.stringify(current)===JSON.stringify(desired);
    }
    function matches(current,desired){
      const specified=new Set(desired.groups.filter(g=>g.fallback!==undefined).map(g=>g.name));
      const normGroups=c=>c.groups.map(g=>[g.name,g.queue,specified.has(g.name)?g.fallback || null:null,g.shape===true,remoteMacs(g,"defaults"),remoteMacs(g,"locked"),g.members==null?null:[...new Set(g.members.map(m=>m.toLowerCase()))].sort()]).sort();
      const normFlows=c=>c.flows.map(f=>[f.name,f.group,f.enabled!==false,f.apply!==false,f.application || "",...["port_limits","endpoints","servers","up_mean","disabled_joins","joins","hostnames"].map(k=>[...list(f[k])].sort())]).sort();
      return current.applied && current.groups && current.flows &&
        Object.entries(desired.global).every(([k,v])=>sameSetting(k,current.global[k],v)) &&
        JSON.stringify(normGroups(current))===JSON.stringify(normGroups(desired)) &&
        JSON.stringify(normFlows(current))===JSON.stringify(normFlows(desired));
    }
    window.confirmRouterPolicy=async source=>{
      const config=routerConfig(source),key=JSON.stringify(config);
      if(key===confirmed)return false;
      const read=async()=>await (await fetch(BRIDGE+"/config",{cache:"no-store",signal:AbortSignal.timeout(20000)})).json();
      confirmed=null;
      let changed=false;
      const before=await read();
      if(!before.groups || !before.global)throw Error("Cannot read current router policy");
      if(!matches(before,config)){
        const result=await post("/config",config);
        if(!result.ok)throw Error(result.error || "Router declined policy");
        if(!matches(await read(),config))throw Error("Router policy read-back differs");
        changed=true;
      }
      confirmed=applied=key;syncKeys();window.routerGlobal={...window.routerGlobal,...config.global};
      return changed;
    };
    // 0.9.64.75: the router is the source of truth for every setting this page sends with the policy (When to shape, Hold,
    // Auto-prioritize and its detection options). Read them first and adopt them into the page (and so into the library),
    // then let library saves run. Before, a page whose library copy differed from the router wrote that copy back to the
    // router just by being opened (and showed it): e.g. Auto-prioritize switched off or the exclusion list emptied.
    (async()=>{
      try{
        const r=await (await fetch(BRIDGE+"/config",{cache:"no-store",signal:AbortSignal.timeout(20000)})).json();
        const changed=r.global?window.afqAdoptRouterGlobal(state,r.global):[];
        for(const g of r.groups || []){
          const group=state.groups?.[g.name];
          if(group)adoptAssignment(state,g,group,changed);
          if(group && group.queue===g.queue && g.fallback!==undefined && (group.fallback || null)!==(g.fallback || null)){
            group.fallback=g.fallback || null;
            changed.push("groupFallback");
          }
        }
        if(changed.some(k=>!k.endsWith("?"))){try{localStorage.setItem("anyflow-demo-v1",JSON.stringify(state));}catch{}}
        if(changed.length)window.afqShowAdoptedSettings?.(changed);
      }catch{}
      finally{AFQ.policyLoaded();}
    })();
    readBack();
    // Join signatures learned before a page version that sent them (or while saving failed): if the router's flows
    // differ from the library only in their join signatures, send the policy once so the router can use them.
    setTimeout(async()=>{
      try{
        if(typeof window.waitForPolicySave==="function")await window.waitForPolicySave();
        const current=await (await fetch(BRIDGE+"/config",{cache:"no-store",signal:AbortSignal.timeout(20000)})).json();
        const desired=routerConfig(state);
        const joinsOf=c=>JSON.stringify((c.flows || []).map(f=>[f.name,[...list(f.joins)].sort(),[...list(f.disabled_joins)].sort()]).sort());
        const strip=c=>({...c,flows:(c.flows || []).map(f=>({...f,joins:[],disabled_joins:[]}))});
        if(current.groups && joinsOf(current)!==joinsOf(desired) && matches(strip(current),strip(desired)))await window.confirmRouterPolicy(state);
      }catch{}
    },8000);
  }else readBack().then(syncAppliedFromRouter);
  // Network owner list (Flow library): last update, size, and Update now (runs on the router in the background).
  if(AFQ.router){
    const box=$("ownerList"), info=$("ownerListInfo"), button=$("ownerListUpdate"), status=$("ownerListStatus");
    const progress=$("ownerListProgress"), panel=$("ownerListPanel"), toggle=$("ownerListToggle");
    let polling=null;
    const when=t=>t?new Date(t*1000).toLocaleString([], {year:"numeric",month:"short",day:"numeric",hour:"numeric",minute:"2-digit"}):"unknown";
    async function showOwners(){
      try{
        const o=await AFQ.ubus("owners");
        box.hidden=false;
        info.textContent="Server names: network owner list · "+(o.updated?"synced "+when(o.updated):"included with AnyFlowQoS")+(o.ranges?" · "+Number(o.ranges).toLocaleString()+" networks":"");
        const check=$("ownerCheck"), meta=o.check, available=meta?.state==="available";
        check.hidden=!o.automatic || !meta || !!o.running;
        check.textContent=available?"Update available":meta?.state==="current"?"Up to date":meta?"Check unavailable":"";
        if(meta?.time) check.textContent+=" · Checked "+when(meta.time);
        check.title=meta?.time?"Last check · "+when(meta.time):"";
        check.classList.toggle("afq-owner-new",available);
        toggle.textContent=available && o.automatic && !o.running?"Update now…":"Update…";
        button.disabled=!!o.running;
        const u=o.update;
        // Like every save note: success shows next to the button for 10 s, errors stay until the next try.
        const fresh=u?.state==="done" && Date.now()/1000-u.time<15;
        // "unavailable": the online list is not published yet (a notice, not a failure); shown for a minute after the click.
        const notice=u?.state==="unavailable" && Date.now()/1000-u.time<60;
        status.textContent=o.running?(u?.message || "Updating…"):u?.state==="error"?"Update failed: "+u.message:notice?u.message:fresh?"✓ "+u.message:"";
        progress.hidden=!o.running;
        if(o.running){panel.hidden=false;toggle.setAttribute("aria-expanded","true");}
        if(o.running){
          if(u?.bytes>0 && u.total>=u.bytes){progress.max=u.total;progress.value=u.bytes;}
          else progress.removeAttribute("value");
          if(u?.bytes>0){
            const mb=n=>(n/1000000).toFixed(1);
            status.textContent=mb(u.bytes)+(u.total>=u.bytes?" of "+mb(u.total):"")+" MB received";
          }
          if(!polling)polling=setInterval(showOwners,3000);
        }
        if(fresh)setTimeout(()=>{ if(status.textContent==="✓ "+u.message)status.textContent=""; },10000);
        if(!o.running && polling){clearInterval(polling);polling=null;}
      }catch{ box.hidden=true; }
    }
    button.onclick=async()=>{
      button.disabled=true;status.textContent="Starting…";progress.removeAttribute("value");progress.hidden=false;
      try{
        const r=await AFQ.ubus("owners_update");
        if(r && r.ok===false){status.textContent=r.error;button.disabled=false;progress.hidden=true;return;}
        if(!polling)polling=setInterval(showOwners,3000);
      }catch(e){status.textContent="Could not start the update ("+(e.message || e)+").";button.disabled=false;progress.hidden=true;}
    };
    // Small line at the top of Connections (above Search); Update… opens the warning and the button, and stays open while an update runs.
    toggle.onclick=()=>{ panel.hidden=!panel.hidden; toggle.setAttribute("aria-expanded",String(!panel.hidden)); };
    document.addEventListener("viewchange",()=>{ if(!$("monitor").hidden)showOwners(); });
    setInterval(()=>{if(!document.hidden && !$("monitor").hidden && !polling)showOwners()},30000);
    showOwners();
  }
  // Join signatures (first-packet inspection, optional): whenever the router's RAM buffer holds the start of a
  // connection to one of a flow's servers, its join signature (sizes, order and protocol markers only, never packet
  // contents) is added to that flow. New flows get theirs when saved, existing flows keep learning while the page is
  // open. Up to 256 saved per flow (newest kept); they travel with the flow (library, backups) and the router matches new
  // connections against them.
  if(AFQ.router){
    // Saved signatures are effectively unlimited: the router indexes them by their opening (0.9.64.63), so the count
    // barely changes its cost. 256 per flow is only a guard against something runaway; the newest are kept.
    const MAX_JOINS=256;
    // Same rule as the router (anyflowqos.joinsig): first 4 opening packets identical (2 with a protocol marker), the
    // saved markers present (RTP/RTCP optional), and without markers the whole opening as a set. A signature that an
    // existing one already matches is not added again, so a flow does not churn through near-copies.
    const parseSig=s=>{const m=/^v1 o=([ud0-9.]+)( m=([a-z0-9,]+))?$/.exec(s || "");return m?{open:m[1].split("."),markers:m[3]?m[3].split(","):[]}:null;};
    function joinMatches(saved,seen){
      const a=parseSig(saved), b=parseSig(seen);
      if(!a || !b || a.open.length<4 || b.open.length<4)return false;
      if(a.markers.includes("tcp")!==b.markers.includes("tcp"))return false;
      const activity=x=>x.markers.length===1 && ["owplay","dcvoice"].includes(x.markers[0])?x.markers[0]:null;
      if(activity(a)||activity(b))return activity(a)===activity(b);   // 0.9.64.96: TCP only with TCP
      const fixed=a.markers.some(x=>x==="ipdisc" || x==="stun" || x==="wg")?2:4;
      for(let i=0;i<fixed;i++)if(a.open[i]!==b.open[i])return false;
      const need=a.markers.filter(x=>x!=="rtp" && x!=="rtcp" && x!=="tcp");
      if(need.some(x=>!b.markers.includes(x)))return false;
      if(need.length)return true;
      const n=Math.min(a.open.length,b.open.length);
      return n>=6 && [...a.open.slice(0,n)].sort().join()===[...b.open.slice(0,n)].sort().join();
    }
    // Marker words as the router's "How found" uses them (anyflowqos.evidence).
    const MARKER_WORDS={owplay:"Overwatch gameplay exchange",dcvoice:"Discord server and RTP media",dz16:"server packets start with 16 zero bytes (game server header)",uc16:"device packets share a 16-byte session header",
      dc16:"server packets share a 16-byte session header",rtp:"RTP voice or video stream",rtcp:"RTCP call control packets",
      stun:"STUN / TURN (call setup)",tcp:"TCP connection (first packets with data)",ipdisc:"Discord voice IP discovery",vka:"Discord voice keepalive",wg:"WireGuard handshake"};
    // For the "Add to observed servers" dialog (app.js): one live connection's opening, and the same dedupe and cap as
    // learnJoins below.
    window.afqJoins={
      describe(sig){
        const a=parseSig(sig);
        return a?{opening:a.open.map(x=>(x[0]==="u"?"↑":"↓")+x.slice(1)).join(" "),markers:a.markers.map(m=>MARKER_WORDS[m] || m)}:null;
      },
      // Save time (Analyze flow, quick observation): {server: sig} for each UDP server whose opening the router still
      // holds, preferring the recorded LAN connection, then the same device, then the newest from any device.
      async forServers(servers,local){
        const r=await AFQ.ubus("joins");
        if(!r?.on)return {};
        const ip=e=>String(e || "").replace(/:\d+$/,""), out={};
        for(const server of servers){
          const remote=this.remoteOf(server);
          if(!remote)continue;
          const list=(r.joins || []).filter(x=>x.sig && x.remote===remote && (x.proto || "UDP")===this.protoOf(server));
          const j=list.find(x=>local && x.local===local) || list.find(x=>local && ip(x.local)===ip(local)) || list[0];
          if(j)out[server]=j.sig;
        }
        return out;
      },
      // The router's matching rule, for the Add join signature dry run (saved signature, seen opening).
      matches:joinMatches,
      // Strong: the signature names protocol markers; weak: sizes only (the whole opening must match).
      strength(sig){const a=parseSig(sig);return !!(a && a.markers.length);},
      // This connection's opening plus every opening the router still holds, from one read: {sig, recent} / {recent} / {off}.
      async inspect(local,remote,protocol){
        const r=await AFQ.ubus("joins");
        if(!r?.on)return {off:true,recent:[]};
        const recent=(r.joins || []).filter(x=>x.sig);
        const j=recent.find(x=>x.local===local && x.remote===remote && (!protocol || (x.proto || "UDP")===protocol));
        return j?{sig:j.sig,recent}:{recent};
      },
      // {sig} when the router's first-packet buffer still has this connection, {} when not, {off:true} when inspection is off.
      async lookup(local,remote){
        const r=await AFQ.ubus("joins");
        if(!r?.on)return {off:true};
        const j=(r.joins || []).find(x=>x.local===local && x.remote===remote && x.sig);
        return j?{sig:j.sig}:{};
      },
      covered(p,sig){
        const learnedHere=p?.name!=null?(window.routerLearned?.joins?.[safeName(p.name)] || []).map(j=>j.sig):[];
        return [...(p?.joins || []),...learnedHere].find(h=>h===sig || joinMatches(h,sig)) || null;
      },
      add(p,sig){const joins=p?.joins || [];return this.covered(p,sig)?joins:[...joins,sig].slice(-MAX_JOINS);},
      // "ip:port / UDP" -> "ip:port" as the router's buffer names the remote end; null for IPv6 brackets we cannot map.
      // 0.9.64.96: TCP too (the buffer's entries carry proto, so a TCP and a UDP server on one address stay apart).
      remoteOf(server){const e=parseEndpoint(server);return e && (e.protocol==="UDP" || e.protocol==="TCP")?e.ip+":"+e.port:null;},
      protoOf(server){return parseEndpoint(server)?.protocol==="TCP"?"TCP":"UDP";},
      // Same rule as the router: join signatures are kept only for flows in a low-latency group (Gaming or Voice).
      lowLatency(p){const q=state.groups?.[p?.group]?.queue;return q==="Gaming" || q==="Voice" || q==="Low latency";},
      // Newest opening the router still holds for this server (any LAN device): {sig} or {} / {off:true}.
      async lookupServer(server){
        const remote=this.remoteOf(server);
        if(!remote)return {};
        const r=await AFQ.ubus("joins");
        if(!r?.on)return {off:true};
        const j=(r.joins || []).find(x=>x.remote===remote && (x.proto || "UDP")===this.protoOf(server) && x.sig);
        return j?{sig:j.sig}:{};
      }
    };
    // Join-signature snapshots kept with the Flow library's servers, so they outlive the router's 10-minute buffer:
    // p.serverJoins[server] for Observed servers, item.join on Potential servers; both {sig, at}.
    function snapshotServers(p,bySig){
      let changed=false;
      const serverJoins={...(p.serverJoins || {})};
      for(const server of p.servers || []){
        const ep=parseEndpoint(server);
        if(!ep||!afqPorts.allows(p,ep.protocol,ep.port))continue;
        const sig=bySig.get(window.afqJoins.remoteOf(server)+" "+window.afqJoins.protoOf(server));
        if(sig && serverJoins[server]?.sig!==sig){serverJoins[server]={sig,at:new Date().toISOString()};changed=true;}
      }
      const potentialServers=(p.potentialServers || []).map(item=>{
        const sig=item.join || !window.afqJoins.lowLatency(p)?null:bySig.get(window.afqJoins.remoteOf(item.server)+" "+window.afqJoins.protoOf(item.server));
        if(!sig)return item;
        changed=true;
        return {...item,join:{sig,at:new Date().toISOString()}};
      });
      return changed?{...p,serverJoins,potentialServers:p.potentialServers?potentialServers:p.potentialServers}:null;
    }
    // What the router learned by itself (anyflowqos.learned): join signatures (0.9.64.34), shown in each flow's Join
    // signatures, and Potential servers with join snapshots (0.9.64.35), shown in each flow's Potential servers.
    window.routerFlowName=safeName;
    window.routerLearned=null;
    const learnedShown=r=>JSON.stringify([r?.joins || {},r?.potential || {},r?.dismissed || {}]);
    async function refreshLearned(){
      let r;
      try{ r=await AFQ.ubus("learned"); }catch{ return; }
      if(!r || typeof r!=="object" || r.error)return;
      const before=learnedShown(window.routerLearned);
      window.routerLearned=r;
      if(learnedShown(r)!==before && typeof renderLibrary==="function")renderLibrary();
    }
    window.routerPotential=async(op,name,servers)=>{
      try{
        const r=await AFQ.ubus("learned_potential",{op,flow:safeName(name),servers:[...new Set(servers)].slice(0,200)});
        if(!r?.ok)throw Error(r?.error || "refused");
      }catch(error){ alert("The router could not "+op+" the selected potential servers: "+error.message); return; }
      const potential=window.routerLearned?.potential, flow=safeName(name);
      if(potential?.[flow]){
        potential[flow]=potential[flow].filter(entry=>!servers.includes(entry.server));
        if(typeof renderLibrary==="function")renderLibrary();
      }
      setTimeout(refreshLearned,2500);
    };
    window.removeRouterJoin=async(name,sig)=>{
      try{
        const r=await AFQ.ubus("learned_remove",{flow:safeName(name),sig});
        if(!r?.ok)throw Error(r?.error || "refused");
      }catch(error){ alert("The router did not remove the signature: "+error.message); return false; }
      setTimeout(refreshLearned,2500);
      return true;
    };
    setTimeout(refreshLearned,3000);
    setInterval(refreshLearned,60000);
    async function learnJoins(){
      // 0.9.64.78: the router learns the opening of every saved server itself (learned.json, with the server it came
      // from) and snapshots Potential servers, with no page open. The page only shows that and writes nothing here.
      if(!window.routerLearned)await refreshLearned();
      if(window.routerLearned?.joins)return;
      let r;
      try{ r=await AFQ.ubus("joins"); }catch{ return; }
      if(!r?.on || !Array.isArray(r.joins) || !r.joins.length)return;
      let changed=false;
      const profiles={...state.profiles};
      const bySig=new Map();
      for(const j of r.joins){const k=j.remote+" "+(j.proto || "UDP");if(j.sig && !bySig.has(k))bySig.set(k,j.sig);}   // newest first
      for(const [key,p] of Object.entries(profiles)){
        const snap=snapshotServers(p,bySig);
        if(snap){profiles[key]=snap;changed=true;}
      }
      // Router 0.9.64.34+ learns new join signatures of saved servers itself (shown as "learned by the router"), so
      // the page no longer adds them to the library; it only keeps the server snapshots above.
      if(!window.routerLearned?.joins)for(const [key,p] of Object.entries(profiles)){
        if(p.enabled===false)continue;
        const refs=[...recordedServerRefs(p),...(p.servers || []).map(parseEndpoint),...(p.matchingServers || []).map(parseEndpoint)].filter(Boolean);
        const servers=new Set(refs.filter(x=>x.ip && x.port && afqPorts.allows(p,"UDP",x.port) && /^udp$/i.test(String(x.protocol || "udp"))).map(x=>x.ip+":"+Number(x.port)));
        if(!servers.size)continue;
        const have=new Set(p.joins || []), add=[];
        for(const j of r.joins)if((j.proto||"UDP")==="UDP" && servers.has(j.remote) && !have.has(j.sig) && ![...have].some(h=>joinMatches(h,j.sig))){have.add(j.sig);add.push(j.sig);}
        if(!add.length)continue;
        const joins=[...(p.joins || []),...add].slice(-MAX_JOINS), at=new Date().toISOString(), joinInfo={};
        for(const j of joins)joinInfo[j]=p.joinInfo?.[j] || (add.includes(j)?{by:"learned",at}:undefined);
        for(const j of Object.keys(joinInfo))if(!joinInfo[j])delete joinInfo[j];
        profiles[key]={...p,joins,joinInfo};
        changed=true;
      }
      if(changed){state.profiles=profiles;persist();}
    }
    document.addEventListener("policychange",()=>setTimeout(learnJoins,1500));
    setInterval(learnJoins,60000);
    setTimeout(learnJoins,5000);
  }
  setInterval(refreshButton,2000);
  setInterval(()=>pushLive(false),15000);
})();
