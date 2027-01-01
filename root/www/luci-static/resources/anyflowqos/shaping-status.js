"use strict";
(function(){
  if(!AFQ.live)return;
  const TIP="Active means your [[shaping rates|shapingRates]] are applied. Holding means the last game or call went quiet, and shaping stops when the [[timer|shapeHold]] runs out. Idle means the line runs at full speed until a match. With [[FlowSense|whenSeg]], matching traffic turns shaping on by itself. [[Auto-prioritize|auto]] can assign a queue to traffic you haven’t saved.";
  function view(){
    const st=window.AFQ_STATUS;
    if(!st || st.error || !st.configured)return null;
    const cfg=st.configured;
    const auto=("auto" in cfg?cfg.auto===true:window.routerGlobal?window.routerGlobal.auto===true:state.auto===true)?"Auto-prioritize on":"Auto-prioritize off";
    if(cfg.mode==="off")return {cls:"off", head:"QoS off", detail:[]};
    if(cfg.mode==="active" && st.conflict?.length)return {cls:"hold", head:"Paused", detail:["Another QoS is running on the router"]};
    if(cfg.mode==="monitor")return {cls:"off", head:"Monitor only", detail:["Not shaping or tagging · full speed"]};
    if(st.enabled && cfg.when==="mark")return {cls:"off", head:"Tag only", detail:[auto]};
    if(!st.enabled)return {cls:"off", head:"QoS off", detail:[]};
    if(!(st.upload || st.download))return {cls:"off", head:"Shaper unavailable", detail:[auto]};
    // FlowSense: the headline says whether shaping is on right now. Green only while shaping; the hold countdown is shown
    // after the last game or call goes quiet; idle is amber (full speed, fixed rate ready).
    const rec=st.recognizer?.shaping;
    if(cfg.when==="active" && typeof rec?.on==="boolean"){
      const hold=rec.on && /^holding (\d+)/.exec(rec.reason || "");
      if(!rec.on)return {cls:"off", idle:true, head:"Idle · full speed", detail:["FlowSense ready, fixed rate",auto]};
      if(hold)return {cls:"hold", holding:true, head:"Holding · "+hold[1]+" s", detail:["FlowSense stops shaping in "+hold[1]+" s",auto]};
      return {cls:"on", active:true, head:"Shaping", detail:["FlowSense · fixed rate",auto]};
    }
    if(cfg.when==="always")return {cls:"on", active:true, head:"Shaping", detail:["Always · fixed rate",auto]};
    return {cls:"on", head:"Fixed rate", detail:[auto]};
  }
  function render(){
    const mq=$("mqEffective"),st=window.AFQ_STATUS;
    if(mq){
      mq.hidden=false;
      if(!st?.configured || st.error || Date.now()-window.AFQ_STATUS_AT>15000){
        mq.textContent="Queue status unavailable.";
      }else{
        const cfg=st.configured, requested=cfg.multi_queue===true;
        const active=cfg.mode==="active" && st.enabled && cfg.when!=="mark" && !st.conflict?.length;
        mq.textContent=["download","upload"].map(dir=>{
          const q=st[dir],label=dir==="download"?"Download":"Upload";
          if(!active || !q)return label+" · no active AnyFlowQoS shaper";
          if(state.wan?.engine==="custom" && ["hfsc","htb"].includes(q.kind))return label+" · Custom ("+q.kind.toUpperCase()+" lanes)";
          if(q.kind==="hfsc")return label+" · Hybrid (HFSC + CAKE + fq_codel)";
          if(q.kind==="htb")return label+" · fq_codel (light) engine, 1 queue";
          if(!["cake","cake_mq"].includes(q.kind))return label+" · queue type unavailable";
          const count=Number.isInteger(q.queues) && q.queues>0?q.queues+(q.queues===1?" queue":" queues"):"queue count unavailable";
          const kind=q.kind==="cake_mq"?"cake_mq":requested?"CAKE (fallback)":"CAKE";
          return label+" · "+kind+", "+count;
        }).join("  /  ");
      }
    }
    const v=view(), cap=$("cap"), trigger=$("trigger");
    if(!v || !cap)return false;
    const {idle,active,holding}=v;
    const mode=active||idle||holding?(st.configured.when==="always"?"Always on":"FlowSense"):"";
    cap.className="shaping-state "+(idle?"idle":v.cls);
    cap.innerHTML='<span class="shaping-dot" aria-hidden="true"></span>'+escapeText(active?"Active":idle?"Idle":v.head)+
      ' <span class="tip float-tip" tabindex="0" role="note" aria-label="WAN shaping status help" data-tip="'+escapeText(TIP)+'">?</span>';
    const label=$("wanLabel");
    label.textContent="WAN shaping";
    if(mode){
      const hint=document.createElement("span");
      hint.className="metric-mode";hint.textContent=mode;label.append(hint);
    }
    trigger.title=v.detail.join(" · ");
    trigger.textContent=idle?"Full speed · waiting for a match":trigger.title;
    if(active||holding){
      const parts=[];
      for(const [dir,queue,arrow] of [["down",st.download,"↓"],["up",st.upload,"↑"]]){
        if(!queue||queue.unlimited||st.configured["shape_"+dir]===false)continue;
        const speed=Number(queue.rate_kbit)/1000;
        if(!Number.isFinite(speed)||speed<=0)continue;
        const rate=document.createElement("span");
        rate.dataset.afqDirection=dir;rate.textContent=arrow+" "+Number(speed.toFixed(3));
        parts.push(rate," ");
      }
      if(parts.length)trigger.replaceChildren(...parts,"Mbps cap");
    }
    return true;
  }
  window.renderShapingStatus=render;
  if(!AFQ.router){
    async function poll(){
      try{window.AFQ_STATUS=await (await fetch("http://127.0.0.1:8798/status",{signal:AbortSignal.timeout(15000)})).json();window.AFQ_STATUS_AT=Date.now();}catch{}
      render();
    }
    setInterval(poll,5000);
    poll();
    return;
  }

  let timer, request;
  function refreshLabel(message){
    for(const id of ["wanRefresh","tierRefresh"]){
      const label=$(id);
      label.hidden=!message;
      if(label.textContent!==message)label.textContent=message;
    }
  }
  function restart(){
    clearTimeout(timer);
    request?.abort();
    request=null;
    if(document.hidden)return;
    const monitorVisible=!$("monitor").hidden;
    if(monitorVisible)refreshLabel("Updating…");
    async function poll(){
      const controller=new AbortController();
      request=controller;
      const deadline=setTimeout(()=>controller.abort(),15000);
      try{
        const st=await AFQ.ubus("status",{},"anyflowqos",controller.signal);
        if(controller!==request || controller.signal.aborted)return;
        if(st.error || !st.configured)throw Error("Incomplete router status");
        const sample=AFQ.cakeAndWan(st);
        window.AFQ_STATUS=st;
        window.AFQ_STATUS_AT=Date.now();
        routerCake=new URLSearchParams(location.search).get("simulate")==="cake-off"?{active:false}:sample.cake;
        routerWan=sample.wan;
        document.dispatchEvent(new Event("routerstatus"));
        render();
        if(monitorVisible){
          renderRouterTierUse(st.configured.when==="always" || st.recognizer?.shaping?.on===true);
          refreshLabel("");
          if(sample.measuring && routerCake.active){
            $("tierRefresh").hidden=false;
            $("tierRefresh").textContent="Measuring rates…";
          }
        }
      }catch{
        if(controller===request && monitorVisible)refreshLabel("Status unavailable · retrying…");
      }finally{
        clearTimeout(deadline);
        if(controller===request && !document.hidden)timer=setTimeout(poll,monitorVisible?2000:8000);
      }
    }
    poll();
  }
  document.addEventListener("viewchange",restart);
  document.addEventListener("visibilitychange",restart);
  restart();
})();
