"use strict";
// A row holds paired upload/download mean sizes and packet rates from the same interval.
const SIZE_CAP=900, PPS_CAP=600;

function percentile(values,p){
  const sorted=values.filter(Number.isFinite).sort((a,b)=>a-b);
  return sorted.length?sorted[Math.ceil(sorted.length*p)-1]:null;
}

// Keep only the timing, counts and rounded means needed for threshold replay.
function routerFitStats(bins){
  return {version:2, intervals:bins.map(([time,up,down,ub,db])=>
    [time,up,down,up?Math.ceil(ub/up):0,down?Math.ceil(db/down):0])};
}

function fitSession(s){
  if(String(s.protocol).toUpperCase()!=="UDP")return {reason:"TCP or other transport; Auto checks UDP."};
  const saved=s.routerFit;
  if(saved?.version===2 && saved.intervals?.length){
    let previous=0;
    const rows=saved.intervals.map(([time,u,d,ub,db])=>{
      const dt=time-previous; previous=time;
      return {up:ub,down:db,u:u/dt,d:d/dt,dt};
    });
    return {rows,timed:true,basis:"router samples"};
  }
  const replay=s.sizeReplay;
  if(replay?.version===2 && replay.windows?.length){
    const seconds=replay.source==="router-conntrack"?2:1;
    const rows=replay.windows.map(w=>({up:w[1],down:w[2],u:w[5]/seconds,d:w[7]/seconds}));
    return {rows,basis:"recorded size and rate windows"};
  }
  const steady=(s.steadyWindows || []).filter(w=>Array.isArray(w) && w.length>=4);
  if(steady.length)return {rows:steady.map(([up,down,u,d])=>({up,down,u,d})),basis:"10-second steady intervals"};
  const seconds=s.activeSeconds || s.durationSeconds;
  if(seconds>0 && s.packets && s.meanFrameBytes){
    return {rows:[{up:s.meanFrameBytes.up,down:s.meanFrameBytes.down,u:s.packets.up/seconds,d:s.packets.down/seconds}],basis:"session average"};
  }
  return {reason:"Missing paired directional packet sizes and rates."};
}

function rateEligible(r){
  return (r.dt===undefined || (r.dt>0 && r.dt<=3)) && [r.up,r.down,r.u,r.d].every(v=>Number.isFinite(v) && v>0) && r.u+r.d>=30;
}

// Each finite entry is the smallest size cutoff that could earn a vote here.
// For timed samples the current vote also needs two of the previous three.
function requiredSizes(session,mirror,bulk){
  const previous=[], sizes=[];
  for(const r of session.rows || []){
    if(session.timed && (r.dt<=0 || r.dt>3))previous.length=0;
    const eligible=rateEligible(r) && (!bulk || Math.max(r.u,r.d)<=bulk);
    const size=eligible?(mirror?Math.min(r.up,r.down):r.up):Infinity;
    const preceding=[...previous].sort((a,b)=>a-b);
    const needed=session.timed?Math.max(size,preceding[1] ?? Infinity):size;
    if(Number.isFinite(needed))sizes.push(needed);
    previous.push(size);
    if(previous.length>3)previous.shift();
  }
  return sizes;
}

function fitLimits(flows,mirror,bulkEnabled=true){
  const sessions=flows.flatMap(f=>f.sessions);
  const peaks=sessions.map(s=>percentile((s.rows || []).filter(rateEligible).map(r=>Math.max(r.u,r.d)),.99)).filter(Number.isFinite);
  if(!peaks.length)return null;
  const bulkNeed=Math.ceil(Math.max(...peaks)*1.3/10)*10;
  const pps=bulkEnabled?Math.min(PPS_CAP,Math.max(250,bulkNeed)):0;
  const needs=sessions.map(s=>percentile(requiredSizes(s,mirror,pps),.95)).filter(Number.isFinite);
  if(!needs.length)return null;
  const target=Math.ceil(Math.max(...needs)*1.08/50)*50;
  return {bytes:Math.min(SIZE_CAP,Math.max(64,target)),pps,capped:target>SIZE_CAP || (bulkEnabled && bulkNeed>PPS_CAP)};
}

function libraryFlows(){
  return Object.entries(state.profiles).map(([key,p])=>({
    key,name:p.name,group:p.group || "Unassigned",queue:state.groups[p.group]?.queue || "Best effort",
    sessions:observations(p).map(fitSession)
  }));
}

function recommendPacketSize(){
  const eligible=libraryFlows();
  if(!eligible.length){show("<h2>Recommend from my Flow library</h2><p>Your Flow library has no saved flows.</p>");return;}
  const lowLatency=eligible.filter(f=>isLowLatency(f.queue));
  const chosen = new Set(lowLatency.map(f => f.key));
  const draft=detectionDraft();
  // Downloads is now a sustained Mbps rule on the router, so this only fits the size limit.
  // The packet-rate cutoff below just keeps very busy samples out of the size estimate.
  const mirror=draft.autoMirror, bulkEnabled=draft.bulkDetect && draft.bulkMbps!==0;
  const groups = [...new Set(eligible.map(f => f.group))].sort((a,b) => a === "Unassigned" ? 1 : b === "Unassigned" ? -1 : a.localeCompare(b));
  const groupQueue = g => state.groups[g]?.queue || "Best effort";
  show('<h2>Recommend from my Flow library</h2>'+
    '<p>Choose the flow groups to base your recommendation on, or select individual flows below. Start with all low latency groups, then narrow to games or calls if you prefer. The suggested size limit applies to Auto-prioritize across the router.</p>'+
    '<p class="fit-bulk"><button type="button" id="fitAll">Select all</button> <button type="button" id="fitNone">Unselect all</button> <button type="button" id="fitDefault">Low latency queues only</button></p>'+
    '<fieldset class="fit-flows"><legend>Based on flow groups <span class="tip float-tip" tabindex="0" data-tip="Ticks every saved flow in that flow group. For example Gaming only, or Gaming and Voice. You can still tick or untick single flows below.">?</span></legend>'+groups.map(g =>
      '<label><input type="checkbox" data-fit-group="'+escapeText(g)+'"> '+escapeText(g)+' <small>'+escapeText(queueLabel(groupQueue(g)))+' · '+eligible.filter(f => f.group === g).length+' flow'+(eligible.filter(f => f.group === g).length === 1 ? '' : 's')+'</small></label>').join("")+'</fieldset>'+
    '<fieldset class="fit-flows"><legend>Fit these flows</legend>'+eligible.map(f =>
      '<label><input type="checkbox" data-fit="'+escapeText(f.key)+'" '+(chosen.has(f.key) ? 'checked' : '')+'> '+escapeText(f.name)+' <small>'+escapeText(f.group)+' · '+escapeText(queueLabel(f.queue))+' · '+f.sessions.length+' recording'+(f.sessions.length === 1 ? '' : 's')+'</small></label>').join("")+'</fieldset>'+
    '<div id="fitResult"></div>'+
    '<details><summary>How this is calculated</summary><p>Auto checks two-way UDP at 30 or more packets/s combined. Upload can pass the size check. With download size checking enabled, either direction can pass. New router recordings also test whether three of four samples qualify. Older recordings give estimates from the paired measurements they contain.</p>'+
    '<p>For each selected recording, the size target covers 95% of eligible measurements, with 8% headroom rounded up to 50 bytes (900 maximum). Samples busier than 250 to 600 packets/s are left out of the estimate. These estimates describe traffic patterns before your exclusion rules.</p></details>'+
    '<button id="applyFit" class="primary">Use this limit</button> <button id="closeFit">Close</button>');
  const render = () => {
    document.querySelectorAll("[data-fit]").forEach(box => box.checked = chosen.has(box.dataset.fit));
    document.querySelectorAll("[data-fit-group]").forEach(box => {
      const members = eligible.filter(f => f.group === box.dataset.fitGroup), on = members.filter(f => chosen.has(f.key)).length;
      box.checked = on === members.length; box.indeterminate = on > 0 && on < members.length;
    });
    const picked = eligible.filter(f => chosen.has(f.key));
    const fit=fitLimits(picked,mirror,bulkEnabled);
    const pps=fit?.pps ?? (state.bulkPps ?? 250);
    const rows=picked.map(f=>{
      const evidence=f.sessions.map((session,i)=>{
        let detail=session.reason;
        if(!detail){
          const sizes=requiredSizes(session,mirror,pps);
          if(!sizes.length)detail=session.timed?"No sustained two-way samples qualified at these rates.":"No measured interval met the two-way rate requirements.";
          else {
            const pass=limit=>sizes.filter(n=>n<=limit).length;
            detail=sizes.length+" eligible · "+pass(state.interactiveBytes)+" within "+state.interactiveBytes+" bytes";
            if(fit && fit.bytes!==state.interactiveBytes)detail+=" · "+pass(fit.bytes)+" within "+fit.bytes+" bytes";
          }
          detail=session.basis+" · "+detail;
        }
        return "<li>Recording "+(i+1)+" · "+escapeText(detail)+"</li>";
      });
      return "<li><strong>"+escapeText(f.name)+"</strong>"+(evidence.length?"<ul>"+evidence.join("")+"</ul>":" · No saved recordings")+"</li>";
    });
    const title=fit?"Suggested: "+fit.bytes+" bytes":
      picked.length?"Insufficient evidence for a threshold":"Pick at least one flow";
    const overlap=fit?eligible.filter(f=>!chosen.has(f.key) && !isLowLatency(f.queue) &&
      f.sessions.some(s=>requiredSizes(s,mirror,pps).some(n=>n<=fit.bytes))):[];
    const warning=overlap.length?"<p>Other saved traffic also passed this size and rate check: "+
      overlap.map(f=>escapeText(f.name)).join(", ")+". Similar unknown traffic could qualify.</p>":"";
    $("fitResult").innerHTML="<h3>"+title+"</h3>"+(fit?.capped?"<p>The estimate reached a recommendation limit. Check the coverage below.</p>":"")+'<ul class="fit-report">'+rows.join("")+"</ul>"+warning;
    $("applyFit").disabled=!fit || fit.bytes===draft.interactiveBytes;
    $("applyFit").textContent=fit?"Use "+fit.bytes+" bytes":"Use this limit";
  };
  document.querySelectorAll("[data-fit]").forEach(box => box.onchange = () => {
    if(box.checked)chosen.add(box.dataset.fit); else chosen.delete(box.dataset.fit);
    render();
  });
  document.querySelectorAll("[data-fit-group]").forEach(box => box.onchange = () => {
    for(const f of eligible)if(f.group === box.dataset.fitGroup){ if(box.checked)chosen.add(f.key); else chosen.delete(f.key); }
    render();
  });
  // Default: UDP flows in Low latency groups. Select all / Unselect all / back to the default.
  $("fitAll").onclick = () => { eligible.forEach(f => chosen.add(f.key)); render(); };
  $("fitNone").onclick = () => { chosen.clear(); render(); };
  $("fitDefault").onclick = () => { chosen.clear(); lowLatency.forEach(f => chosen.add(f.key)); render(); };
  render();
  $("closeFit").onclick = () => dialog.close();
  $("applyFit").onclick = () => {
    const fit = fitLimits(eligible.filter(f => chosen.has(f.key)),mirror,bulkEnabled);
    if(!fit)return;
    dialog.close();
    $("thresholdInput").value=fit.bytes;updateThresholdButtons();
  };
}
if(typeof document !== "undefined" && typeof $ === "function" && $("recommendSize"))$("recommendSize").onclick = recommendPacketSize;
if(typeof module !== "undefined")module.exports = {fitLimits, fitSession, routerFitStats, requiredSizes};
