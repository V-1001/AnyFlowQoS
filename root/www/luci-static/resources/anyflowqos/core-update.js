"use strict";
(() => {
  const foot=document.querySelector(".afq-side-foot");
  if(!window.AFQ?.router || !foot)return;
  const trigger=document.createElement("button");
  trigger.type="button";trigger.id="afqCheckCore";trigger.textContent="Check for updates";
  foot.querySelector(".afq-side-ver").after(trigger);
  const box=document.createElement("dialog");
  box.id="afqCoreUpdate";box.setAttribute("aria-labelledby","afqCoreHeading");
  box.innerHTML='<form method="dialog"><button value="close">Close</button></form>'+
    '<h2 id="afqCoreHeading">AnyFlowQoS updates</h2><p class="versions"></p>'+
    '<p role="status"></p><section hidden><h3>Release notes</h3><div class="notes" tabindex="0"></div>'+
    '<a target="_blank" rel="noopener noreferrer">Full release notes on GitHub ↗</a></section>'+
    '<div class="prepare" hidden><h3>Before installing</h3><ul></ul>'+
    '<p>Save edits, close other AnyFlowQoS tabs and download a backup. Your saved settings and Flow Library stay in place. LuCI may sign you out. AnyFlowQoS waits for recordings and data updates, briefly pauses QoS and Everyday recognition, then restores your previous mode automatically.</p>'+
    '<button type="button" class="backup">Download backup</button> <button type="button" class="install">Install update</button></div>'+
    '<button type="button" class="check">Check again</button>';
  document.querySelector(".afq-app").append(box);
  const el=s=>box.querySelector(s), status=el('[role=status]'), check=el('.check'), install=el('.install');
  let timer,attempt=0,offer,working=false;
  function busy(value){working=value;check.disabled=value;install.disabled=value;trigger.disabled=false;}
  // Page polling is local. Only the router's optional daily job contacts GitHub.
  async function notice(){
    if(document.hidden || box.open)return;
    try{
      const result=await AFQ.ubus("core_notice");
      const available=result?.enabled && result.version;
      trigger.textContent=available?"Update available":"Check for updates";
      trigger.title=available?"Review AnyFlowQoS "+result.version:"Check GitHub for AnyFlowQoS releases";
      trigger.classList.toggle("afq-update-ready",!!available);
    }catch{ /* The manual button remains usable after a session refresh. */ }
  }
  setTimeout(notice,1500);
  document.addEventListener("visibilitychange",()=>{if(trigger.isConnected)notice();});
  const noticeTimer=setInterval(()=>{
    if(!trigger.isConnected){clearInterval(noticeTimer);return;}
    notice();
  },60000);
  function show(data){
    const {installed,job,todo=[]}=data;
    offer=data.offer;
    const running=job?.state==="running";
    busy(running);
    el(".versions").textContent="Installed "+installed+(offer?"  ·  GitHub "+offer.version+(offer.preview?" (pre-release)":""):"");
    el("section").hidden=!offer;
    el(".prepare").hidden=true;
    status.textContent=job?.message || "";
    if(offer){
      const lines=(offer.notes||"").split(/^## New in [^\n]+\n/m).pop();
      el(".notes").textContent=lines.replace(/^#+ +/gm,"").replace(/^[-*] /gm,"• ").replace(/\[([^\]]+)\]\([^)]+\)/g,"$1").replace(/\*\*|`/g,"").trim()||"See the full release notes on GitHub.";
      el("a").href="https://github.com/V-1001/AnyFlowQoS/releases/tag/v"+encodeURIComponent(offer.version);
      if(job?.state==="checked") status.textContent=offer.newer?(offer.hash?"Update available":"No verified x86-64 installer available."):
          (installed===offer.version?"Up to date.":"Your installed build is newer than this release.");
      if(offer.newer && offer.hash && !running && job?.state==="checked"){
        el(".prepare").hidden=false;
        el("ul").replaceChildren(...todo.map(t=>{const li=document.createElement("li");li.textContent=t;return li;}));
        install.textContent="Install "+offer.version;
        install.disabled=false;
      }
    }
    if(running && box.open)timer=setTimeout(poll,1400);
  }
  async function poll(){
    try{const data=await AFQ.ubus("core_status");attempt=0;show(data);}
    catch{
      if(box.open && ++attempt<6){status.textContent="Reconnecting to LuCI…";timer=setTimeout(poll,2000);return;}
      status.textContent="Reload LuCI and sign in again to verify your installed version.";busy(false);
    }
  }
  async function start(method,args){
    if(working)return;
    clearTimeout(timer);busy(true);attempt=0;
    el(".prepare").hidden=true;
    status.textContent=method==="core_check"?"Checking GitHub…":"Starting update…";
    try{
      const r=await AFQ.ubus(method,args);
      if(!r.ok){status.textContent=r.error||"An update is already running.";busy(false);return;}
      await poll();
    }catch{busy(false);status.textContent="Request not confirmed. Check your administrator access and reload LuCI to verify the installed version.";}
  }
  trigger.onclick=async()=>{
    box.showModal();clearTimeout(timer);attempt=0;
    busy(true);
    try{
      const data=await AFQ.ubus("core_status");
      if(data.job?.state==="running"){show(data);return;}
      busy(false);
      if(data.job?.state==="installed" && !box.dataset.seen){box.dataset.seen="1";show(data);return;}
      await start("core_check");
    }catch{busy(false);status.textContent="Cannot read the installed version. Reload LuCI.";}
  };
  box.onclose=()=>{clearTimeout(timer);notice();};
  check.onclick=()=>start("core_check");
  el(".backup").onclick=async()=>{
    const button=document.getElementById("backupAll");
    if(!button || button.disabled)return;
    try{await button.onclick();status.textContent="Check your Downloads folder for the backup before continuing.";}
    catch{status.textContent="Backup failed. Save a backup from Flow Library before continuing.";}
  };
  install.onclick=()=>{
    if(working || !offer?.newer || !offer.hash)return;
    if(document.querySelector("#saveIndicator:is(.saving,.warn):not([hidden])")){
      status.textContent="Finish saving changes before updating.";return;
    }
    if(confirm("Install AnyFlowQoS "+offer.version+(offer.preview?" (pre-release)":"")+" from GitHub? QoS and recognition will pause briefly and resume automatically. LuCI will restart. Keep the router powered on."))start("core_install",{hash:offer.hash});
  };
})();
