"use strict";
// QoS settings › 1 Turn it on (or off): pick one, saved to the router as soon as it is clicked.
//   QoS and shaping          – tags + CAKE shaping (FlowSense / Always). Router: enabled 1, tag 1, when active/always.
//   No QoS, tag traffic only – tags, never shapes (another device shapes). Router: enabled 1, tag 1, when 'mark'.
//   neither                  – AnyFlowQoS leaves traffic alone. Router: enabled 0.
// Without shaping, "2 Shape your speeds" (except Line speed, a reference) and "3 When to shape" are greyed out.
// With neither, Auto-prioritize (which works by tagging) is greyed out too. Flow groups › Follow saved flows saves here too.
(function(){
  if(!AFQ.live)return;
  const BRIDGE="http://127.0.0.1:8798";
  const box=$("routerShaping");
  if(!box)return;
  box.hidden=false;
  // Adaptive CAKE can be chosen and edited, but the router does not run it yet (it keeps the fixed rates); the
  // simulated autorate monitor is a PC-preview demo, so it is not shown here.
  $("autoratePanel")?.remove();
  $("multiQueue").disabled=true;
  if($("routerFollow"))$("routerFollow").hidden=false;
  const status=$("rsStatus"), tag=$("rsTag"), shape=$("rsShape"), follow=$("rsRecognize"), qos=$("rsEnabled"), firstPkt=$("rsFirstPkt"), firstPktLimit=$("rsFirstPktLimit");
  let g=null,loadSequence=0;   // the router's global settings as last read or saved
  async function load(){
    const sequence=++loadSequence,revision=routerWanRevision;
    try{
      const r=await (await fetch(BRIDGE+"/config",{signal:AbortSignal.timeout(20000)})).json();
      if(sequence!==loadSequence || revision!==routerWanRevision)return;
      if(!r.global)throw Error(r.error || "no settings");
      g=r.global;
      $("rsDscp").checked=window.afqConsoleQos?.choice("rsDscp") ?? (g.honor_dscp===true);
      $("rsDscp").disabled=typeof g.honor_dscp!=="boolean";
      $("rsCore").checked=window.afqConsoleQos?.choice("rsCore") ?? (g.core_auto===true);
      $("rsOwners").checked=window.afqConsoleQos?.choice("rsOwners") ?? (g.owners_auto===true);
      $("rsCore").disabled=typeof g.core_auto!=="boolean";
      $("rsOwners").disabled=typeof g.owners_auto!=="boolean";
      $("rsHostname").checked=window.afqConsoleQos?.choice("rsHostname") ?? (g.hostname_recognition===true);
      $("rsHostname").disabled=typeof g.hostname_recognition!=="boolean";
      window.afqAdvisorInterfaces={wan_if:g.wan_active || g.wan_if,ifb:g.ifb || "ifb-afq"};
      // The router is the source of truth for rates and link-layer settings (an upgraded router keeps its own values).
      const fromRouter={multiQueue:g.multi_queue===true,shape_down:g.shape_down!==false,shape_up:g.shape_up!==false,framing:g.framing || "noatm",
        overhead:Number.isInteger(g.overhead)?g.overhead:44,mpu:Number.isInteger(g.mpu)?g.mpu:84,ack_filter:g.ack_filter===true,rtt:g.rtt || "internet"};
      if(g.rate_down>0)fromRouter.downKbps=g.rate_down;if(g.rate_up>0)fromRouter.upKbps=g.rate_up;
      // Shaping engine and Hybrid lane sizes (routers from before the engine choice report nothing: CAKE).
      fromRouter.engine=["light","hybrid","custom"].includes(g.engine)?g.engine:"cake";
      // 0.9.64.73: When to shape (FlowSense / Always / tag only) and the FlowSense hold come from the router too. Before,
      // the page kept the browser's last copy, showed the wrong button, and the next policy save sent that copy back.
      if(["active","always","mark"].includes(g.when)){fromRouter.always=g.when==="always";fromRouter.markOnly=g.when==="mark";}
      if(Number.isInteger(g.hold) && g.hold>=0)fromRouter.holdSeconds=g.hold;
      // Custom engine: lane scheduler and the queue in each lane (Hybrid's mix until the user changes it).
      fromRouter.custom={sched:g.custom_sched==="htb"?"htb":"hfsc",q:{game:g.custom_q_game || "fq_codel",voice:g.custom_q_voice || "fq_codel",
        video:g.custom_q_video || "cake",buffer:g.custom_q_buffer || "fq_codel",be:g.custom_q_be || "cake",bulk:g.custom_q_bulk || "fq_codel"},
        on:{game:g.custom_on_game!==false,voice:g.custom_on_voice!==false,video:g.custom_on_video!==false,buffer:g.custom_on_buffer===true,bulk:g.custom_on_bulk!==false}};
      fromRouter.lanes={gameDown:g.game_down>0?g.game_down:10000,gameUp:g.game_up>0?g.game_up:10000,
        voiceDown:g.voice_down>0?g.voice_down:3000,voiceUp:g.voice_up>0?g.voice_up:3000};
      fromRouter.laneSettings=laneSettings(g,fromRouter.lanes);
      // Adaptive CAKE: Rate control and bounds as saved on the router (missing bounds keep the page's values).
      if(g.rate_mode==="adaptive" || g.rate_mode==="fixed"){
        fromRouter.mode=g.rate_mode;
        const ad=structuredClone(state.wan.adaptive || {});
        // Nothing saved on the router yet: start from the router's fixed rates (base = max = fixed rate, min = half),
        // never from whatever an old browser copy holds.
        for(const [dir,short] of [["down","dl"],["up","ul"]]){
          const rate=g["rate_"+dir];
          ad[dir]=rate>0?{enabled:true,min:Math.floor(rate/2),base:rate,max:rate}:{...ad[dir]};
          if(typeof g["ar_"+short]==="boolean" && (g.ar_dl || g.ar_ul || g.ar_dl_max || g.ar_ul_max || g.rate_mode==="adaptive"))ad[dir].enabled=g["ar_"+short];
          for(const bound of ["min","base","max"])if(g["ar_"+short+"_"+bound]>0)ad[dir][bound]=g["ar_"+short+"_"+bound];
        }
        if(JSON.stringify(ad)!==JSON.stringify(state.wan.adaptive))fromRouter.adaptive=ad;
      }
      // The router floors its implicit minimum when the fixed rate is odd.
      // Remember the displayed placeholder so a manually edited minimum takes precedence.
      const adaptive=fromRouter.adaptive || state.wan.adaptive;
      window.afqAdvisorImplicitMinimum={down:g.ar_dl_min>0?null:adaptive?.down?.min,up:g.ar_ul_min>0?null:adaptive?.up?.min};
      window.AFQ_AUTORATE_INSTALLED=g.autorate_installed;
      if(!applyingSetting && (!routerWanReady || $("discardWan").disabled) && Object.entries(fromRouter).some(([k,v])=>JSON.stringify(state.wan[k])!==JSON.stringify(v))){
        state.wan={...state.wan,...fromRouter};
        try{localStorage.setItem("anyflow-demo-v1",JSON.stringify(state));}catch{}
        if(typeof loadWanEditor==="function")loadWanEditor();
      }
      routerWanReady=true;
      renderLaneAdvisor();
      const wi=$("wanInterface");
      if(wi){
        const used=g.wan_active || g.wan_if || "eth0", os=g.wan_resolved, lans=(g.lans || []).join(", ");
        wi.textContent=(os?(os===used?(g.follow_wan?"Follows OpenWrt's WAN · ":"OpenWrt WAN · ")+used:"OpenWrt WAN is "+os+", but AnyFlowQoS shapes "+used+". Shaping may not apply to your internet traffic."):"AnyFlowQoS shapes "+used+" (OpenWrt WAN device not found)")+
          (lans?" · tags traffic from "+lans:"");
        wi.classList.toggle("field-error",!!os && os!==used);
      }
      shape.checked=g.enabled===true && g.when!=="mark";
      tag.checked=g.enabled===true && g.when==="mark";
      follow.checked=g.recognize===true;
      if(firstPkt){
        window.afqFirstPacketConfig=g;
        document.dispatchEvent(new Event("afq-first-config"));
        firstPkt.checked=g.firstpkt===true;
        firstPkt.disabled=g.firstpkt_available===false && !firstPkt.checked;
        const fs=$("rsFirstPktStatus");
        if(fs && !fs.dataset.phase)fs.textContent=g.firstpkt_available===false?"Needs tcpdump-mini on the router.":g.firstpkt?"In RAM now: "+Math.round((g.firstpkt_size || 0)/1024)+" KB of 2 MB":"";
      }
      if(firstPktLimit){
        firstPktLimit.checked=g.firstpkt_limit===true;
        firstPktLimit.disabled=!(firstPkt && firstPkt.checked);
      }
      view();
    }catch(error){status.textContent="Router settings unavailable ("+error.message+")."+(AFQ.router?" Reload the page; if it stays, check that the anyflowqos service runs.":" Is tools\\start_router_bridge.ps1 running?");}
  }
  const offNote=document.createElement("p");offNote.className="qos-off-note";offNote.hidden=true;
  status.closest("p").before(offNote);
  // Shape off: sections 2 and 3 stay visible, greyed out and locked. Line speed stays editable (a reference only).
  const shapeEls=()=>[...document.querySelectorAll("#rules article.qos-dep")].flatMap(el=>[...el.querySelectorAll("input,select,textarea,button")]).filter(el=>!el.closest("#speedRef"));
  function lock(els,on,key){
    for(const el of els){
      if(on){if(!el.disabled){el.dataset[key]="1";el.disabled=true;}}
      else if(el.dataset[key]){delete el.dataset[key];el.disabled=false;}
    }
  }
  const autoNote=document.createElement("p");autoNote.className="applies-when-on";autoNote.hidden=true;
  autoNote.textContent="Auto-prioritize works by tagging, so it needs QoS and shaping, or tag traffic only.";
  $("autoArticle")?.prepend(autoNote);
  function view(){
    const s=shape.checked, t=s || tag.checked;
    qos.checked=t;
    $("rules").classList.toggle("qos-off",!s);
    lock(shapeEls(),!s,"qosOff");
    // 0.9.64.95: Multi-queue CAKE stays greyed out (and off) with any engine but CAKE, also when this view refreshes.
    const mqBox=$("multiQueue"), mqCake=typeof pickedEngine!=="function" || pickedEngine()==="cake";
    mqBox.disabled=!s || typeof g?.multi_queue!=="boolean" || !mqCake;
    if(!mqCake && mqBox.checked){mqBox.dataset.mqWas="1";mqBox.checked=false;}
    if(!mqCake){mqBox.title="Multi-queue works with the CAKE engine only.";if(mqBox.parentElement)mqBox.parentElement.style.opacity=".5";}
    // Auto-prioritize needs tags: its checkbox and options are locked while Tag traffic is off.
    $("autoArticle").classList.toggle("tag-off",!t);
    lock([$("auto"),$("autoShapeOn"),$("bulkDetect"),$("applyThreshold"),$("discardDetection"),...$("autoArticle").querySelectorAll(".advanced input,.advanced select,.advanced textarea,.advanced button")],!t,"tagOff");
    autoNote.hidden=t;
    if(firstPktLimit)firstPktLimit.disabled=!(firstPkt && firstPkt.checked);
    offNote.hidden=t && s;
    offNote.textContent=!t?"Off: AnyFlowQoS leaves all traffic alone (no tags, no shaping, full speed). The settings below stay visible, read-only.":
      "Tag only: traffic gets AnyFlowQoS's priority tags, but AnyFlowQoS never shapes; another device does. Shaping settings below are read-only.";
    document.dispatchEvent(new Event("qosswitchchange"));
  }
  window.reloadRouterShaping=load;
  async function save(global,el,what){
    const st=el===$("rsDscp")?$("rsDscpStatus"):el===$("rsCore")?$("rsCoreStatus"):el===$("rsOwners")?$("rsOwnersStatus"):el===$("rsHostname")?$("rsHostnameStatus"):el===follow && $("rsFollowStatus") || el===firstPkt && $("rsFirstPktStatus") || el===firstPktLimit && $("rsFirstPktLimitStatus") || status;
    el.disabled=true;st.dataset.phase="busy";st.textContent="Saving…";
    try{
      const r=await (await fetch(BRIDGE+"/config",{method:"POST",body:JSON.stringify({global}),signal:AbortSignal.timeout(30000)})).json();
      if(!r.ok)throw Error(r.error || "router refused it");
      g={...(g || {}),...global};
      st.dataset.phase="done";st.textContent="✓ Saved · "+what+" on the router";
    }catch(error){st.dataset.phase="error";st.textContent="Not saved: "+error.message;load();}
    el.disabled=false;view();
  }
  async function tagShape(el){
    // The two choices exclude each other: ticking one unticks the other.
    if(el.checked)(el===shape?tag:shape).checked=false;
    const s=shape.checked, t=s || tag.checked;
    // Shape off with tags on = Mark only (when='mark'); shape on keeps the page's When to shape (FlowSense / Always).
    const when=!s && t?"mark":(state.wan.always===true?"always":"active");
    await save({enabled:t,tag:true,when},el,s?"QoS and shaping on":t?"tag traffic only":"QoS off");
    if(status.dataset.phase==="done" && state.wan.markOnly!==(!s && t)){
      state.wan={...state.wan,markOnly:!s && t};
      try{
        localStorage.setItem("anyflow-demo-v1",JSON.stringify(state));
        if(AFQ.router){status.textContent="Saving…";await window.waitForPolicySave();}
        status.textContent="✓ Applied to router";
      }catch(error){status.textContent="Save unconfirmed. "+error.message;}
      refreshPolicies();
    }
  }
  $("rsDscp").onchange=()=>save({honor_dscp:$("rsDscp").checked},$("rsDscp"),"Honor device DSCP tags "+($("rsDscp").checked?"enabled":"disabled"));
  $("rsCore").onchange=()=>save({core_auto:$("rsCore").checked},$("rsCore"),"Check for AnyFlowQoS updates daily "+($("rsCore").checked?"enabled":"disabled"));
  $("rsOwners").onchange=()=>save({owners_auto:$("rsOwners").checked},$("rsOwners"),"Check for network owner updates daily "+($("rsOwners").checked?"enabled":"disabled"));
  $("rsHostname").onchange=()=>save({hostname_recognition:$("rsHostname").checked},$("rsHostname"),"hostname recognition "+($("rsHostname").checked?"on":"off"));
  tag.onchange=()=>tagShape(tag);
  shape.onchange=()=>tagShape(shape);
  follow.onchange=()=>save({recognize:follow.checked},follow,"following saved flows "+(follow.checked?"on":"off"));
  if(firstPkt)firstPkt.onchange=()=>save({firstpkt:firstPkt.checked},firstPkt,"first-packet inspection "+(firstPkt.checked?"on":"off"));
  if(firstPktLimit)firstPktLimit.onchange=()=>save({firstpkt_limit:firstPktLimit.checked},firstPktLimit,"first packets kept "+(firstPktLimit.checked?"for chosen devices only":"for all devices"));
  load();
})();
