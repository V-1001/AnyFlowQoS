// SPDX-License-Identifier: GPL-3.0-or-later
// The observer has no write API. Explicit saves use the stock Flow Library.
"use strict";
(()=>{
  const appName=label=>window.afqApplicationView?.displayName?.(label)??label;
  const el=k=>document.getElementById("dp"+k), box=el("Review");
  if(!box)return;
  const pick=el("Connection"),dest=el("Destination"),group=el("Group"),name=el("FlowName");
  const join=el("Join"),server=el("Endpoint"),ack=el("Confirm"),save=el("SaveEvidence");
  const status=s=>el("EvidenceStatus").textContent=s;
  const port=n=>Number.isInteger(n)&&n>0&&n<=65535;
  const valid=r=>r&&["TCP","UDP"].includes(r.proto)&&typeof r.ip==="string"&&
    /^\d{1,3}(\.\d{1,3}){3}$/.test(r.ip)&&r.ip.split(".").every(x=>+x<=255)&&
    port(r.port)&&port(r.local)&&[r.up,r.down].every(n=>Number.isInteger(n)&&n>0&&n<=8)&&
    (r.sig==null||(typeof r.sig==="string"&&r.sig.length<=256&&/^v1 o=[ud]\d+(\.[ud]\d+){3,5}( m=[a-z0-9,]+)?$/.test(r.sig)))&&
    (r.label==null||(typeof r.label==="string"&&/^[a-zA-Z0-9_.-]{1,127}$/.test(r.label)));
  function sampledFields(r){
    const a=r?.deep;
    if(!a||a.v!==1||r.cachedFirst!=null||!r.sig||r.original!==r.sig||
       ![a.u,a.d].every(v=>Number.isInteger(v)&&v>=0&&v<=255)||
       ![a.samples,a.later,a.changes].every(v=>Number.isInteger(v)&&v>=0&&v<=1400)||
       a.changes>a.later||a.later>a.samples)return null;
    return {v:1,u:a.u,d:a.d,samples:a.samples,later:a.later,changes:a.changes};
  }
  function saveJoinDetails(p,r){
    const data=withJoin(p,r.sig,"discovery"),fields=sampledFields(r);
    if(fields&&data.joins.includes(r.sig)){
      data.joinInfo={...data.joinInfo,[r.sig]:{...data.joinInfo[r.sig],deep:fields}};
    }
    return data;
  }

  const endpoint=r=>r.ip+":"+r.port+" / "+r.proto;
  const usable=r=>r.sig&&window.afqJoins?.matches(r.sig,r.sig)&&
    ((r.sig.split(" m=")[1]||"").split(",").includes("tcp")===(r.proto==="TCP"));
  const profiles=()=>Object.entries(state.profiles||{});
  const available=s=>s?.ok&&!s.running&&s.plan?.purpose==="discover"&&["both","anyflow"].includes(s.plan.brain)&&
    ["Complete","Stopped","Packet limit reached"].includes(s.stage)&&s.review?.started===s.plan.started&&
    s.review?.client===s.plan.client&&Array.isArray(s.review.items)&&s.review.items.length<=64;
  let items=[],current=null,record=null,busy=false,version=0,selection=null;
  const snapshot=()=>JSON.stringify([state.profiles,state.groups,state.deviceGroups]);
  let generation=0,reading=false;
  const canLookup=s=>window.AFQ?.router&&window.afqJoins&&/^\d+\.\d+\.\d+\.\d+$/.test(s.plan.client);
  async function readOpenings(){
    try{
      const cache=await AFQ.ubus("joins",{},"anyflowqos",AbortSignal.timeout(4000));
      return cache?.on&&Array.isArray(cache.joins)?cache.joins:null;
    }catch{return null;}
  }
  // Only an exact, unambiguous tuple that predates the recording and is
  // still in the reader's live cache can supply a missing original opening.
  function resolveOpening(row,plan,cache){
    const sampled={...row,origin:"Discovery sample",original:row.sig};
    if(!cache)return sampled;
    const matches=cache.filter(j=>j.local===plan.client+":"+row.local&&j.remote===row.ip+":"+row.port&&
      (j.proto||"UDP")===row.proto);
    if(!matches.length)return sampled;
    const uncertain={...sampled,sig:null,origin:"Opening uncertain"};
    if(matches.length!==1)return uncertain;
    const j=matches[0],start=plan.started;
    if(!Number.isSafeInteger(j.first)||j.first<=0||!Number.isSafeInteger(start))return uncertain;
    const candidate={...sampled,sig:j.sig};
    if(!valid(candidate)||!usable(candidate))return uncertain;
    if(j.first<start){
      if(j.ended!==null)return uncertain;
      return {...candidate,origin:"Original join from router RAM",cachedFirst:j.first};
    }
    // A late opening can belong to a replacement on the same ports. Do
    // not use it to repair a recording or overwrite mismatched evidence.
    return usable(sampled)&&afqJoins.matches(row.sig,j.sig)&&afqJoins.matches(j.sig,row.sig)?sampled:uncertain;
  }
  // Preserve each connection as a server choice even when several openings
  // can be represented by one signature. Never modify the RPC review.
  // Keep original item indices for saving and cached-opening revalidation.
  const table=el("Results"),hide=el("HideKnown");
  let device=null,ratings=[],reviewPolicy=null;
  const visible=i=>!hide.checked||!ratings[i].known;
  function measured(r){
    const a=r.activity;
    if(!a||!["seconds","up","down","mean","steady","media","quiet","bursts"].every(k=>Number.isSafeInteger(a[k])&&a[k]>=0)||
        a.seconds<1||a.seconds>603||a.mean<20||a.mean>65535||a.up+a.down<1||
        a.steady>a.seconds||a.media+a.quiet>a.seconds||a.bursts>a.media)return null;
    return a;
  }
  function assess(r){
    const a=measured(r),server=endpoint(r),hits=[];
    const peer={ip:r.ip,port:r.port,protocol:r.proto};
    const scope=typeof device==="string"&&/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i.test(device);
    for(const [,p] of profiles()){
      if(p.enabled===false || !afqPorts.allows(p,r.proto,r.port))continue;
      if(!flowMatchEligible(p,scope?device:null))continue;
      const reasons=[];
      const exact=p.servers?.includes(server)||p.matchingServers?.includes(server)||
        recordedServerRefs(p).some(s=>s.protocol?.toUpperCase()===r.proto&&s.ip===r.ip&&Number(s.port)===r.port);
      if(exact)reasons.push("Saved server");
      const joined=usable(r)&&window.afqJoins?.covered(p,r.sig);
      if(joined)reasons.push("Join signature");
      if(p.serverRules?.some(rule=>rule.match&&ruleCovers(rule,peer)))reasons.push("Server rule");
      if(reasons.length)hits.push({joined,name:afqEntries.title(p),why:reasons.join(" + "),detect:p.applyPriority===false});
    }
    if(hits.length===1){
      const h=hits[0];
      return {title:h.name,known:h.name,joinName:h.joined?h.name:null,why:h.why+(h.detect?" · Detect only":""),kind:"known",priority:1,a};
    }
    if(hits.length>1)return {title:"Multiple matches",why:hits.map(h=>h.name).join(" / "),kind:"check",priority:2,a};
    const label=r.label||"",media=/\b(?:rtp|rtcp)\b/i.test(r.sig?.split(" m=")[1]||"")||
        /(^|[._])(?:RTP|RTCP|SRTP|Vivox|Discord|VoIP)([._]|$)/i.test(label);
    const game=/(^|[._])(?:Valorant|RiotGames|Overwatch|Blizzard|Steam|Fortnite|CounterStrike)([._]|$)/i.test(label);
    const video=/(^|[._])(?:Netflix|TikTok|YouTube|Twitch|DisneyPlus)([._]|$)/i.test(label);
    const candidate=(title,why)=>({title,why,kind:"star",priority:0,a});
    // A gateway cannot infer media from provider, ports, or opening sizes alone.
    // A quiet, spectating or one-sided interval is not proof of a different app.
    if(!video&&r.proto==="UDP"&&![53,67,68,123,443,853,8080,8443].includes(r.port)&&a&&
       a.seconds>=6&&a.up>0&&a.down>0&&a.mean<=420){
      const alternating=a.quiet>=4&&a.bursts>=2&&a.media>=6&&a.steady<6;
      if(a.media>=4&&a.mean<=240&&(media||(!game&&alternating))){
        return candidate("Likely voice",a.media+"s of small packet bursts · "+
          (media?"Media protocol or app detected":"Quiet gaps between bursts"));
      }
      if(!media&&a.steady>=6&&(game||a.media<a.steady||a.up+a.down>=140*a.seconds)){
        return candidate("Likely gameplay",a.steady+"s of steady two-way traffic · "+a.mean+" B average");
      }
    }
    return {title:"Unidentified",why:r.origin==="Opening uncertain"?"Uncertain opening":
      !a||a.seconds<6?"Too little activity measured":r.proto==="TCP"?"No saved TCP match":"No clear gameplay or voice pattern",
      kind:"other",priority:3,a};
  }
  function selectRow(){
    for(const row of table.rows){
      const on=row.dataset.id===pick.value;
      row.setAttribute("aria-selected",String(on));
      row.querySelector("button").textContent=on?"Selected":"Review";
    }
  }
  function showResults(){
    const entries=items.map((r,i)=>({r,i,...ratings[i]})).filter(v=>visible(v.i));
    const packets=v=>v.a?v.a.up+v.a.down:0;
    entries.sort((a,b)=>a.priority-b.priority||packets(b)-packets(a)||a.i-b.i);
    table.replaceChildren();
    el("ResultCount").textContent=entries.length+" of "+items.length+" shown · "+
      ratings.filter(x=>x.known).length+" recognized";
    el("Empty").hidden=!!entries.length||!items.length;
    table.closest(".dp-results-wrap").hidden=!entries.length;
    for(const {i,r,title,why,kind,a} of entries){
      const row=table.insertRow();
      row.dataset.kind=kind;row.dataset.id=String(i);
      const cell=(text,detail,bold=false)=>{
        const td=row.insertCell(),tag=document.createElement(bold?"strong":"span");
        tag.textContent=text;td.append(tag);
        if(detail){const tip=document.createElement("small");tip.textContent=detail;td.append(tip);}
      };
      cell(title,r.label?"nDPI · "+appName(r.label):"",true);
      cell(r.ip+":"+r.port,r.proto+" · local "+r.local);
      cell(why,r.times>1?"Join seen "+r.times+" times":"");
      cell(a?a.up.toLocaleString()+" / "+a.down.toLocaleString():"—",a?a.seconds+"s measured":"No counters");
      const button=document.createElement("button");
      button.type="button";button.dataset.review=String(i);
      button.setAttribute("aria-label","Review "+title+" "+endpoint(r)+" local "+r.local);
      row.insertCell().append(button);
    }
    selectRow();
  }
  table.onclick=e=>{
    const b=e.target.closest("button[data-review]");
    if(!b||busy||reading)return;
    if(pick.value!==b.dataset.review){pick.value=b.dataset.review;choose();}
    el("Editor").scrollIntoView({block:"nearest"});
    dest.focus({preventScroll:true});
  };
  hide.onchange=()=>{
    if(busy||reading){hide.checked=!hide.checked;return;}
    const before=pick.value;
    listConnections();
    if(before!==pick.value)choose();
  };

  const sightings=document.createElement("div");
  sightings.id="dpSightings";
  pick.parentElement.before(sightings);
  function tally(){
    sightings.replaceChildren();
    for(const r of items){delete r.times;delete r.pattern;}
    if(typeof joinObservations==="undefined")return;
    const rows=items.flatMap((r,i)=>usable(r)?[{...r,remote:endpoint(r),index:i}]:[]);
    const groups=joinObservations.groups(rows);
    const repeated=groups.filter(g=>g.rows.length>1 && g.rows.some(r=>visible(r.index))).sort((a,b)=>b.rows.length-a.rows.length);
    for(const [i,g] of groups.entries())for(const r of g.rows){
      items[r.index].times=g.rows.length;
      items[r.index].pattern=i+1;
    }
    if(!repeated.length)return;
    const heading=document.createElement("strong");
    heading.textContent="Repeated joins";
    sightings.append(heading);
    for(const g of repeated){
      const row=document.createElement("p"),button=document.createElement("button");
      const index=g.rows.find(r=>visible(r.index)).index;
      button.type="button";
      button.textContent="Join "+items[index].pattern;
      button.onclick=()=>{if(!busy){pick.value=String(index);choose();dest.focus();}};
      const known=[...new Set(g.rows.filter(r=>visible(r.index)).map(r=>ratings[r.index].joinName).filter(Boolean))];
      row.append(button," · Times observed · "+g.rows.length+" · "+
        (known.length?"Already known by "+known.join(", "):"New candidate"));
      sightings.append(row);
    }
  }
  function choose(){
    version++;current=pick.value===""?null:items[Number(pick.value)];
    status("");el("Editor").hidden=!current;
    selectRow();
    dest.replaceChildren(new Option("Choose a saved flow",""));
    name.value="";group.replaceChildren(new Option("Choose a group",""));
    join.checked=server.checked=ack.checked=false;
    if(!current)return;
    selection=snapshot();
    for(const [key,p] of profiles().sort((a,b)=>a[1].name.localeCompare(b[1].name)))dest.add(new Option(afqEntries.title(p),key));
    dest.add(new Option("Create new flow…","@new"));
    for(const key of Object.keys(state.groups||{}))group.add(new Option(key,key));
    el("Facts").replaceChildren(ratings[Number(pick.value)].title+" · "+(current.label?appName(current.label):"No direct app label")+" · Local port "+current.local+
      " · Recorded samples ",sampleCount("up","↑ "+current.up)," ",sampleCount("down","↓ "+current.down)," · "+current.origin+
      (current.times?" · Times observed · "+current.times+" in this review":""));
    function sampleCount(dir,text){
      const part=document.createElement("span");part.dataset.afqDirection=dir;part.textContent=text;return part;
    }
    el("Signature").textContent=current.sig||"No verified opening. Start a new recording before joining.";
    const markers=(current.sig?.split(" m=")[1]||"").split(",").filter(m=>m&&!["tcp","rtp","rtcp"].includes(m));
    el("Strength").textContent=current.sig?(markers.length?"· Includes protocol markers":"· Relies on packet sizes. Verify with another recording."):"";
    const details=sampledFields(current);
    if(details)el("Strength").textContent+=" "+details.samples+" payload samples, "+details.later+" after the opening, "+details.changes+" on traffic changes.";
    el("Server").textContent=endpoint(current);
    update();
  }
  function update(){
    save.disabled=true;
    if(!current||reading)return;
    const creating=dest.value==="@new",p=Object.hasOwn(state.profiles,dest.value)?state.profiles[dest.value]:null;
    const active=!!p&&p.enabled!==false&&p.applyPriority!==false;
    el("New").hidden=!creating;el("ConfirmRow").hidden=!active;
    el("Effect").textContent=creating?"New flows start in Detect only. Choose Active later in the Flow Library to apply priority.":
      !p?"Choose where to save the evidence.":p.enabled===false?"This flow will remain paused.":
      active?"Existing policy stays active for "+p.name+" · "+p.group+".":"This flow stays in Detect only.";
    const sig=current.sig;
    const clash=sig&&window.afqJoins&&profiles().find(([k,q])=>k!==dest.value&&
      (afqJoins.covered(q,sig)||(q.joins||[]).some(j=>afqJoins.matches(sig,j))));
    const known=sig&&p&&window.afqJoins?.covered(p,sig);
    const refresh=!!(known===sig&&sampledFields(current)&&p?.joins?.includes(sig)&&!p.disabledJoins?.includes(sig));
    join.disabled=!usable(current)||(!!known&&!refresh)||!!clash||(!refresh&&(p?.joins||[]).length>=256);
    server.disabled=!!p?.servers?.includes(endpoint(current));
    if(join.disabled)join.checked=false;
    if(server.disabled)server.checked=false;
    let message=clash?"Signature already matches "+clash[1].name+". Choose that flow or review another connection.":
      refresh?"Select the join signature to update its Discovery evidence.":known?"Signature already saved.":sig&&join.disabled?"Signature unavailable or the flow is at its limit.":"";
    if(server.disabled)message+=" Server already saved.";
    if(creating&&name.value.trim()){
      if(!/^[A-Za-z0-9 _.()+-]{1,32}$/.test(name.value.trim())){
        status("Use up to 32 letters, numbers, spaces or . _ ( ) + -");return;
      }
      if(profiles().some(([,q])=>q.name.toLowerCase()===name.value.trim().toLowerCase())){
        status("That name exists. Select the existing flow above.");return;
      }
    }
    const portHint=afqPorts.hint(p,current.proto,current.port);
    status([portHint,message].filter(Boolean).join(" "));
    save.disabled=!afqPorts.allows(p,current.proto,current.port)||busy||(!join.checked&&!server.checked)||(active&&!ack.checked)||
      (creating?(!name.value.trim()||!Object.hasOwn(state.groups,group.value)):!p);
  }
  function listConnections(){
    const previous=pick.value;
    reviewPolicy=snapshot();
    ratings=items.map(assess);
    tally();
    pick.replaceChildren(new Option("Select a connection",""));
    items.forEach((r,i)=>{if(visible(i))pick.add(new Option(ratings[i].title+" · "+(r.times>1?"Join "+r.pattern+" · ":"")+
      (r.label?appName(r.label)+" · ":"")+endpoint(r)+" · local "+r.local,i));});
    pick.value=previous;
    showResults();
  }
  function populate(s,cache){
    reading=false;
    device=s.review.device;
    items=s.review.items.filter(valid).map(r=>resolveOpening(r,s.plan,cache));
    listConnections();
    pick.disabled=busy;
    el("Evidence").hidden=!items.length;
    el("EvidenceHelp").textContent=items.length?
      (s.review.total>items.length?"Reviewing "+items.length+" of "+s.review.total+" two-way connections. ":"")+
      "Packet counts cover measured intervals. Save a Discovery join signature only if recording began before you joined.":
      "No two-way opening to review. Start Discovery just before joining, using the AnyFlow or Hybrid Brain.";
  }
  function render(s){
    const ready=available(s),next=ready?JSON.stringify(s.review):null;
    box.hidden=!s?.ok||s.running||s.plan?.purpose!=="discover";
    if(ready&&next===record)return;
    const request=++generation;
    hide.checked=false;ratings=[];table.replaceChildren();
    record=next;items=[];reading=false;
    pick.replaceChildren(new Option("Select a connection",""));
    sightings.replaceChildren();choose();
    el("Evidence").hidden=true;
    if(!ready){
      el("EvidenceHelp").textContent=s?.plan?.brain==="ndpi"?"Choose Hybrid or AnyFlowDPI for your next Discovery to collect reusable evidence.":
        "No two-way opening to review. Start Discovery just before joining, using the AnyFlow or Hybrid Brain.";
      return;
    }
    if(!canLookup(s)||!s.review.items.length){populate(s,null);return;}
    reading=true;
    el("EvidenceHelp").textContent="Checking the router’s opening cache…";
    readOpenings().then(cache=>{if(request===generation)populate(s,cache);});
  }
  pick.onchange=choose;
  dest.onchange=()=>{join.checked=server.checked=ack.checked=false;update();};
  for(const control of [join,server,ack,group,name])control.oninput=control.onchange=update;
  el("CancelEvidence").onclick=()=>{pick.value="";choose();};
  save.onclick=async()=>{
    update();if(save.disabled)return;
    const request=version,r=current;
    const controls=[pick,dest,name,group,server,join,ack,el("CancelEvidence")];
    busy=true;save.disabled=true;
    for(const control of controls)control.disabled=true;
    status("Checking the recording…");
    let feedback="",submitted=false;
    const uncertain="Router save unconfirmed. A change saved in this browser may still sync and affect active rules. Check the Flow Library before trying again.";
    try{
      const checkCache=join.checked&&r.cachedFirst!=null;
      const [reply,cache]=await Promise.all([
        window.AFQ.ubus("status",{full:false},"anyflowqos.dpi",AbortSignal.timeout(6000)),
        checkCache?readOpenings():null
      ]);
      if(request!==version)return;
      const fresh=reply.recording?.plan?reply.recording:reply;
      if(!available(fresh)||JSON.stringify(fresh.review)!==record){
        render(fresh);feedback="The recording changed. Select a connection again.";return;
      }
      if(checkCache){
        const result=resolveOpening({...r,sig:r.original,cachedFirst:null},fresh.plan,cache);
        if(result.cachedFirst!==r.cachedFirst||result.sig!==r.sig){
          for(const row of items)if(row.local===r.local&&endpoint(row)===endpoint(r)){
            row.sig=null;row.cachedFirst=null;row.origin="Cached join expired or changed";
          }
          listConnections();choose();
          feedback="The original opening changed or expired. Review this server or record another join.";return;
        }
      }
      if(selection!==snapshot()){
        choose();feedback="The library changed. Check your selection again.";return;
      }
      busy=false;update();if(save.disabled)return;
      busy=true;save.disabled=true;
      const creating=dest.value==="@new",key=creating?"flow-"+crypto.randomUUID():dest.value;
      const at=new Date().toISOString(),p=creating?{name:name.value.trim(),group:group.value,enabled:true,
        applyPriority:false,samples:[],servers:[],createdByHand:at}:state.profiles[key];
      const next={...p},address=endpoint(r);
      if(join.checked)Object.assign(next,saveJoinDetails(p,r));
      if(server.checked){
        next.servers=[...(p.servers||[]),address];
        next.manualServers=[...new Set([...(p.manualServers||[]),address])];
        next.manualServerDates={...p.manualServerDates,[address]:at};
      }
      if(join.checked&&next.servers?.includes(address))next.serverJoins={...p.serverJoins,[address]:{sig:r.sig,at}};
      let confirmed=false;
      submitted=true;
      const error=await saveFlowEvidence(key,next,"Discovery evidence saved",server.checked?address:"",()=>{confirmed=true;});
      if(confirmed){
        if(version===request){pick.value="";listConnections();choose();}
        feedback="Saved to "+next.name+".";
      }else feedback=error||uncertain;
    }catch(e){feedback=submitted?uncertain:"Could not confirm the recording. Refresh and check the library.";}
    finally{
      busy=false;
      for(const control of controls)control.disabled=false;
      update();if(feedback)status(feedback);
    }
  };
  document.addEventListener("policychange",()=>{
    if(!busy && !reading && items.length && reviewPolicy!==snapshot()){listConnections();choose();}
  });
  window.afqDiscovery={render};
})();
