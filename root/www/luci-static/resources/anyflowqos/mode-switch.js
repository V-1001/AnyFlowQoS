"use strict";
// Master switch in the header (router only): Off | Monitor only | Active, saved to the router's global.mode at once.
(function(){
  if(!AFQ.live)return;
  const BRIDGE="http://127.0.0.1:8798";
  const wrap=$("afqModeWrap"), group=$("afqMode"), save=$("afqModeSave"), note=$("afqModeNote");
  if(!wrap)return;
  wrap.hidden=false;
  let mode=null, busy=false;
  const ONE="Use one QoS plugin at a time. Before choosing Active, turn off SQM, qosify, QoSmate or any other QoS, or they will interfere. Monitor only is safe alongside them.";
  let offDismissed=false;
  try{offDismissed=localStorage.getItem("anyflow-off-notice")==="1";}catch{}
  const NOTES={off:"AnyFlowQoS is Off: nothing runs on the router. "+ONE,
    monitor:"Monitor only: AnyFlowQoS is not shaping or tagging, so it won't interfere with other QoS. Connections and history still work. Your QoS settings apply again when you switch to Active."};
  function show(m){
    mode=m;
    for(const b of group.querySelectorAll("button"))b.setAttribute("aria-checked",String(b.dataset.mode===m));
    note.hidden=m==="active" || !NOTES[m] || (m==="off" && offDismissed);
    if(NOTES[m]){
      note.textContent=NOTES[m];
      if(m==="off"){
        const x=document.createElement("button");x.type="button";x.className="note-dismiss";x.textContent="Dismiss";
        x.onclick=()=>{offDismissed=true;note.hidden=true;try{localStorage.setItem("anyflow-off-notice","1");}catch{}};
        note.append(" ",x);
      }
    }
    window.routerMode=m;
    for(const id of ["rsTag","rsShape"]){const el=$(id);
      if(el){el.disabled=m!=="active" || busy;el.title=m!=="active"?"Switch AnyFlowQoS to Active to use this":"";}}
  }
  // Conflict safety: the router found another QoS and is not shaping (see /usr/lib/anyflowqos/conflict.sh).
  const warn=document.createElement("div");
  warn.className="afq-mode-note afq-conflict";warn.hidden=true;warn.setAttribute("role","alert");
  note.after(warn);
  let shown="";
  function conflict(){
    const list=mode==="active" && window.AFQ_STATUS?.conflict || [];
    const key=list.join("|");
    if(key===shown)return;
    shown=key;warn.hidden=!list.length;
    if(!list.length)return;
    warn.innerHTML='<b>AnyFlowQoS is not shaping: another QoS is running on this router.</b> Found: '+list.map(escapeText).join("; ")+
      '. Running two at once makes them fight over your connection. Switch to <b>Monitor only</b> to keep AnyFlowQoS read-only, '+
      'or turn the other one off and then <button type="button" class="check-again">Check again</button>';
    warn.querySelector(".check-again").onclick=async e=>{
      e.target.disabled=true;e.target.textContent="Checking…";
      try{await fetch(BRIDGE+"/config",{method:"POST",body:JSON.stringify({global:{mode:"active"}}),signal:AbortSignal.timeout(30000)});}catch{}
      shown="";window.AFQ_STATUS_AT=0;
    };
  }
  // Flow offloading warning: amber for software (CAKE shapes, but tags and live recognition stop working),
  // red for hardware (nothing is shaped). Shown whenever AnyFlowQoS is not Off.
  const offWarn=document.createElement("div");
  offWarn.className="afq-mode-note afq-offload";offWarn.hidden=true;offWarn.setAttribute("role","alert");
  warn.after(offWarn);
  let offShown="";
  const OFFLOAD={
    software:'<b>Software flow offloading is on.</b> CAKE still shapes your connection, but AnyFlowQoS cannot keep uploads in their low latency queues, and connections recognized after they start are not prioritized. Connections and FlowSense may also miss traffic. Turn it off in <b>Network › Firewall › Routing/NAT Offloading</b> (set it to None).',
    hardware:'<b>Hardware flow offloading is on: AnyFlowQoS cannot shape or prioritize.</b> Offloaded traffic skips the router\'s CPU, so CAKE and AnyFlowQoS never see it. Turn it off in <b>Network › Firewall › Routing/NAT Offloading</b> (set it to None).'};
  function offload(){
    const kind=mode && mode!=="off" ? window.AFQ_STATUS?.offload : null;
    const html=OFFLOAD[kind] || "";
    if(html===offShown)return;
    offShown=html;
    offWarn.hidden=!html;offWarn.classList.toggle("afq-conflict",kind==="hardware");
    offWarn.innerHTML=html;
    const inline=$("offloadNote");
    if(inline){inline.hidden=!html;inline.innerHTML=html;inline.className=kind==="hardware"?"line-warn danger-note":"line-warn";}
  }
  function sync(){
    if(busy)return;
    const m=window.AFQ_STATUS?.configured?.mode || window.routerGlobal?.mode;
    if(m && m!==mode)show(m);
    conflict();
    offload();
  }
  group.onclick=async e=>{
    const b=e.target.closest("button[data-mode]");
    if(!b || busy || b.dataset.mode===mode)return;
    const next=b.dataset.mode, prev=mode;
    busy=true;for(const x of group.querySelectorAll("button"))x.disabled=true;
    show(next);save.textContent="Saving…";
    try{
      const r=await (await fetch(BRIDGE+"/config",{method:"POST",body:JSON.stringify({global:{mode:next}}),signal:AbortSignal.timeout(30000)})).json();
      if(!r.ok)throw Error(r.error || "router refused it");
      if(window.routerGlobal)window.routerGlobal.mode=next;
      if(window.AFQ_STATUS?.configured)window.AFQ_STATUS.configured.mode=next;
      save.textContent="✓ Saved";setTimeout(()=>{if(save.textContent==="✓ Saved")save.textContent="";},4000);
    }catch(error){show(prev);save.textContent="Not saved: "+error.message;}
    busy=false;for(const x of group.querySelectorAll("button"))x.disabled=false;
    show(mode);
  };
  setInterval(sync,2000);sync();
})();

// Page theme (LuCI only, default "afq"): "luci" follows the LuCI theme (style.css), "afq" is our own look (theme-afq.css), which stays
// the same under any LuCI theme. Saved in this browser only (localStorage "afq-theme"); the router is not involved.
// overview.js applies the saved choice before the page is drawn; this switch changes it on the spot.
(()=>{
  const root=document.querySelector(".afq-app"), wrap=document.getElementById("afqThemeWrap");
  if(!root || !wrap)return;
  const standard=wrap.querySelector('[data-theme="afq"]');
  const minimal=standard.cloneNode(false);
  minimal.removeAttribute("id");
  minimal.dataset.theme="minimal";
  minimal.removeAttribute("data-tip");
  minimal.classList.remove("float-tip");
  minimal.textContent="Minimal";
  standard.after(minimal);
  const buttons=[...wrap.querySelectorAll("[data-theme]")];
  function show(){
    const current=root.classList.contains("afq-minimal")?"minimal":root.classList.contains("afq-own")?"afq":"luci";
    buttons.forEach(b=>b.setAttribute("aria-checked",String(b.dataset.theme===current)));
  }
  // LuCI already loads the dark stylesheet for every non-LuCI choice.
  try{root.classList.toggle("afq-minimal",root.classList.contains("afq-own")&&localStorage.getItem("afq-theme")==="minimal");}catch{}
  function ensureCss(){
    if(document.getElementById("afqThemeCss"))return;
    const base=document.querySelector('link[href*="anyflowqos/style.css"]');
    const link=document.createElement("link");
    link.id="afqThemeCss"; link.rel="stylesheet";
    link.href=base ? base.href.replace("style.css","theme-afq.css") : "theme-afq.css";
    (base?.parentNode || document.head).appendChild(link);
  }
  buttons.forEach(b=>b.onclick=()=>{
    const own=b.dataset.theme!=="luci";
    if(own)ensureCss();
    root.classList.toggle("afq-own",own);
    root.classList.toggle("afq-minimal",b===minimal);
    try{localStorage.setItem("afq-theme",b.dataset.theme);}catch{}
    show();
  });
  wrap.hidden=false;
  show();
})();
