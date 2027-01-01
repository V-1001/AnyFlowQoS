"use strict";
// Keep the existing one-second page sampler and on-demand router history.
// All selection, aggregation and pointer inspection happen in this browser.
(()=>{
  const body=$("historyBody"),rangeMenu=$("histRange");
  if(!body||!rangeMenu)return;
  const card=body.closest(".chart"),actions=$("toggleHistory").parentElement;
  card.classList.add("afq-history");
  actions.classList.add("hist-actions");
  rangeMenu.setAttribute("aria-label","Traffic history range");
  const filterButton=document.createElement("button");
  filterButton.type="button";filterButton.id="histToggleFilters";
  filterButton.setAttribute("aria-controls","histFilters");
  actions.prepend(rangeMenu,filterButton);
  body.innerHTML=`
    <div id="histFilters" hidden><button id="resetHistoryFilters" type="button">Reset filters</button></div>
    <div id="histChips"></div>
    <div class="hist-toolbar">
      <div id="histDirections" role="group" aria-label="Traffic direction">
        <button type="button" data-dir="both" aria-pressed="true">Both</button>
        <button type="button" data-dir="down" aria-pressed="false">Download</button>
        <button type="button" data-dir="up" aria-pressed="false">Upload</button>
      </div>
      <label id="histBy">Breakdown <select id="histSplit"></select></label>
    </div>
    <div class="hist-layout">
      <div>
        <div class="hist-readings">
          <div id="histDown">↓ Download<strong></strong></div>
          <div id="histUp">↑ Upload<strong></strong></div>
          <span id="histTime"></span>
        </div>
        <div class="hist-plot">
          <div id="histScale" aria-hidden="true"></div>
          <canvas id="plot" role="img" aria-label="Traffic over time in Mbps"></canvas>
          <div id="histGuide" hidden></div>
        </div>
        <div id="histAxis"></div><small id="histRecovery" hidden></small>
      </div>
      <div class="hist-side">
        <div class="hist-caption"><h3 id="shareTitle"></h3><small>Transferred</small></div>
        <div id="shareList"></div>
        <div class="hist-caption hist-total"><span id="shareScope">Total transferred</span><strong id="shareTotal"></strong></div>
      </div>
    </div>
    <p id="historyNote" class="option-note"></p>`;
  const fields=[
    ["histDevice","device","Device","All devices","Top devices"],
    ["histApplication","name","Application","All applications","Applications"],
    ["histFlow","flow","Flow","All flows","Flows"],
    ["histGroup","group","Flow group","All flow groups","Flow groups"],
    ["histQueue","queue","Queue","All queues","Queues"],
    ["histOwner","networkOwner","Network owner","All network owners","Network owners"]
  ];
  const select=$("histSplit"),reset=$("resetHistoryFilters"),filters=$("histFilters");
  function field(id,label){
    const wrap=document.createElement("label"),menu=document.createElement("select");
    menu.id=id;wrap.append(label,menu);reset.before(wrap);menu.onchange=draw;
    return menu;
  }
  const options=new Map();
  for(const [id,key,label,all] of fields){
    field(id,label).add(new Option(all,""));
    select.add(new Option(label,key));options.set(id,new Map());
  }
  const activity=field("histActivity","Activity");
  activity.add(new Option("All connections","all"));activity.add(new Option("Active","active"));
  select.onchange=draw;
  const samples=[],liveKeepMs=600000;
  const live=()=>AFQ.live&&typeof pcTableActive!=="undefined"&&pcTableActive;
  const range=()=>rangeMenu.value;
  const routerRange=()=>["r10","r24"].includes(range());
  const labelFor=(key,v)=>key==="queue"?queueLabel(v):v;
  const fmt=x=>x>=1?x.toFixed(x>=10?1:2)+" Mbps":(x>0&&x<.001?"<1":Math.round(x*1000))+" kbps";
  let interval=null,collapsed=false,routerHistory=null,routerFetched=0;
  let direction="both",expanded=false,hover=null,frame=null;
  try{collapsed=localStorage.getItem("anyflow-history-hidden")==="1";}catch{}
  function toolbar(){
    const router=routerRange();
    filterButton.hidden=collapsed||router;
    filters.hidden=router||!expanded;
    filterButton.setAttribute("aria-expanded",String(!filters.hidden));
    $("histBy").hidden=router;
    select.disabled=router;
    activity.disabled=router||!live();
    $("histDown").hidden=direction==="up";
    $("histUp").hidden=direction==="down";
    const chosen=fields.filter(([id])=>$(id).value);
    if(live()&&activity.value==="active")chosen.push(["histActivity","","Activity"]);
    filterButton.textContent="Filters"+(chosen.length?" · "+chosen.length:"");
    reset.disabled=!chosen.length;
    const chips=$("histChips"),key=JSON.stringify([router,chosen.map(([id])=>[id,$(id).value])]);
    if(chips.dataset.key===key)return;
    chips.dataset.key=key;chips.replaceChildren();
    if(!router)for(const [id,,label] of chosen){
      const menu=$(id),b=document.createElement("button");b.type="button";
      b.textContent=label+" · "+menu.selectedOptions[0].text+" ×";
      b.setAttribute("aria-label","Remove "+label+" filter");
      b.onclick=()=>{menu.selectedIndex=0;draw()};chips.append(b);
    }
  }
  reset.onclick=()=>{for(const [id] of fields)$(id).selectedIndex=0;activity.selectedIndex=0;draw()};
  filterButton.onclick=()=>{expanded=!expanded;toolbar()};
  for(const b of $("histDirections").children)b.onclick=()=>{
    direction=b.dataset.dir;
    for(const other of $("histDirections").children)other.setAttribute("aria-pressed",String(other===b));
    draw();
  };
  rangeMenu.onchange=()=>{
    hover=null;routerFetched=0;
    if(routerRange()){draw();tick()}
    else if(samples.length&&Date.now()-samples.at(-1).now<1000)draw();
    else tick();
  };
  // Use the saved parent relationship, never name fragments or a device policy.
  function flowName(r){
    if(r.recognition)return r.recognition.parent||"Unassigned";
    if(r.devicePolicyGroup||r.routerDecision?.by==="device group")return "Unassigned";
    const p=state.profiles?.[r.profileKey];
    return (p?.entryOf?state.profiles[p.entryOf]?.name:null)||p?.name||"Unassigned";
  }
  function liveRows(){
    if(!window.afqActivity?.isActive)return [];
    return connectionSnapshot.filter(r=>r.rateKbps).map(r=>{
      const name=r.source==="router"?(r.application??r.activity):r.activity||r.name;
      const owner="networkOwner" in r?r.networkOwner:r.network==="LAN"?"":r.owner?.org||r.sample?.owner?.org;
      return {active:window.afqActivity.isActive(r),flow:flowName(r),group:r.group||"Unassigned",
        device:r.device||"This PC",queue:queues.find(q=>queueLabel(q)===r.queue)||r.queue||"Best effort",
        name:name||"Unknown application",networkOwner:owner||"Unknown network owner",
        transfer:r.transfer,down:r.rateKbps.down/1000,up:r.rateKbps.up/1000};
    });
  }
  function demoRows(now){
    return flows.map((f,i)=>{
      const id=resolve(f),rate=f.bytes*f.pps*8/1e6*(.88+.12*Math.sin(now/1000+i*7)),share=simulatedDownloadShare(f);
      return {...id,name:id.name||f.name,flow:flowName(id),networkOwner:f.owner?.org||"Unknown network owner",
        device:f.device,down:rate*share,up:rate*(1-share)};
    });
  }
  const buckets=new Map();
  let offsetMs=null,watermark=0;
  function clearBytes(){buckets.clear();offsetMs=null;watermark=0}
  function ingest(rows,clock,full=false){
    if(collapsed||!clock||!Array.isArray(rows))return;
    const now=Date.now();
    // The compact snapshot owns its entire time span, including any holes.
    if(full&&rows[0]?.length>=6){
      for(const t of buckets.keys())if(t>=rows[0][0]&&t<=rows.at(-1)[0])buckets.delete(t);
    }
    for(let row of rows){
      if(typeof row==="string"){try{row=JSON.parse(row)}catch{continue}}
      if(!Array.isArray(row))continue;
      const [t,,,,dt,devices,partial]=row;
      if(!devices||!(dt>0)||!Number.isFinite(t))continue;
      if(offsetMs==null)offsetMs=now-clock*1000;
      if(buckets.has(t))continue;
      buckets.set(t,{now:t*1000+offsetMs,dt,devices,partial});
      const known=options.get("histDevice");
      for(const name of Object.keys(devices)){
        if(!known.has(name)){
          const option=new Option(name,name);
          $("histDevice").add(option);known.set(name,{option});
        }
        known.get(name).seen=now;
      }
    }
    const latest=Math.max(...buckets.keys())*1000+offsetMs;
    for(const [t,b] of buckets)if(b.now<=latest-liveKeepMs)buckets.delete(t);
  }
  document.addEventListener("afqtraffic",({detail:s})=>{
    if(collapsed)return;
    const prev=buckets.size?Math.max(...buckets.keys()):0;
    ingest(s.traffic,s.time);
    // A stalled connection feed can skip all four piggybacked intervals.
    if(prev&&!document.hidden&&!$("monitor").hidden){
      const next=Math.min(...[...buckets.keys()].filter(t=>t>prev));
      if(Number.isFinite(next)&&next-buckets.get(next).dt>prev)restoreDevices();
    }
  });
  async function restoreDevices(){
    const ticket=sequence,h=await requestHistory(true);
    if(ticket!==sequence||collapsed||!h?.ready)return;
    ingest(h.short,h.now,true);draw();
  }
  function sample(){
    const now=Date.now(),previous=samples.at(-1);
    const router=AFQ.router&&live()&&liveSource==="router";
    // Start recovery on navigation, independently of the slower connection feed.
    while(gaps.length&&gaps[0].end<now-liveKeepMs)gaps.shift();
    if(router&&previous?.router&&now-previous.now>3000){
      let gap=gaps.at(-1);
      if(gap?.start!==previous.now){
        gap={start:previous.now,end:now,points:[]};
        gaps.push(gap);
        recover();
      }else gap.end=now;
    }
    if(router&&!pcMetricsReady)return;
    const rows=live()?liveRows():AFQ.live?[]:demoRows(now);
    // Only count new conntrack deltas once, even when polls repeat a snapshot.
    let newest=watermark;
    for(const r of rows){
      if(router){
        r.transfer=(r.transfer||[]).filter(([t])=>t>watermark);
        for(const [t] of r.transfer)newest=Math.max(newest,t);
      }else if(!AFQ.live){
        const ms=Math.min(1500,now-(previous?.now??now));
        r.transfer=[[now/1000,r.down*ms*125,r.up*ms*125]];
      }
    }
    watermark=newest;
    samples.push({now,router,rows});
    while(samples.length&&samples[0].now<now-liveKeepMs)samples.shift();
    for(const [id,key] of fields){
      const known=options.get(id),menu=$(id);
      for(const row of rows){
        const value=row[key];if(!value)continue;
        let entry=known.get(value);
        if(!entry){
          const option=new Option(labelFor(key,value),value);
          menu.add(option);known.set(value,entry={option});
        }
        entry.seen=now;
      }
      for(const [key,e] of known)if(!e.option.selected&&now-e.seen>liveKeepMs){
        e.option.remove();known.delete(key);
      }
    }
  }
  // WAN counters are aggregate measurements. Keep them out of connection
  // samples so filters and breakdowns never attribute them to a device.
  const gaps=[],intervals=[];
  let baseline;
  // The shell already reads status on every view. Store the measured interval
  // for each delta so we can distinguish a slow status cadence from lost data.
  document.addEventListener("routerstatus",()=>{
    if(collapsed||!AFQ.router)return;
    const wan=window.AFQ_STATUS?.wan,now=window.AFQ_STATUS_AT;
    const prev=baseline;
    baseline={now,rx:wan?.rx_bytes,tx:wan?.tx_bytes};
    if(!prev)return;
    const dt=now-prev.now,rx=baseline.rx-prev.rx,tx=baseline.tx-prev.tx;
    if(dt<250||dt>12000||![prev.rx,prev.tx,baseline.rx,baseline.tx].every(Number.isFinite)||rx<0||tx<0)return;
    intervals.push({from:prev.now,now,down:rx*.008/dt,up:tx*.008/dt,wan:true});
    while(intervals.length&&intervals[0].now<now-liveKeepMs)intervals.shift();
    if(gaps.at(-1)?.end>=prev.now&&!routerRange())draw();
  });
  function gapReadings(gap,cut){
    const left=Math.max(cut,gap.start),right=gap.end;
    const fine=gap.points.filter(p=>p.now>left&&p.now<right);
    const result=[];
    let i=0;
    for(const sample of intervals){
      if(sample.now<=left||sample.from>=right)continue;
      const end=Math.min(sample.now,right);
      while(i<fine.length&&fine[i].now<=end)result.push(fine[i++]);
      // Only use the coarser average where router history lacks resolution.
      const last=result.at(-1)?.now??left;
      if(end-last>1500&&!(fine[i]?.now-end<=1000))
        result.push({...sample,until:end,now:end===right?(Math.max(sample.from,last)+end)/2:end});
    }
    return result.concat(fine.slice(i));
  }
  let retry,sequence=0;
  async function requestHistory(compact=false){
    if(collapsed)return null;
    if(compact&&AFQ.router&&AFQ.ubus){
      try{return await AFQ.ubus("history",{compact:true},"anyflowqos",AbortSignal.timeout(5000))}catch{return null}
    }
    try{return await (await fetch("http://127.0.0.1:8798/history",{signal:AbortSignal.timeout(15000)})).json()}
    catch{return null}
  }
  function cancelRecovery(){
    clearTimeout(retry);sequence++;
  }
  async function recover(second=false){
    cancelRecovery();
    const id=sequence,last=gaps.at(-1);
    last.pending=true;
    const h=await requestHistory(true);
    if(id!==sequence)return;
    if(h?.ready&&Array.isArray(h.short)){
      ingest(h.short,h.now,true);
      // History time is the last counter sample, not the current router clock.
      // Pair status generation with its browser receipt, even for small offsets.
      const at=window.AFQ_STATUS_AT,seconds=window.AFQ_STATUS?.time;
      const offset=h.now?Date.now()-(h.now*1000+500):Number.isFinite(at)&&Number.isFinite(seconds)&&seconds>0
        ? at-(seconds*1000+500) : 0; // midpoint of a whole-second timestamp
      for(const gap of gaps){
        const points=[];
        for(const row of h.short){
          if(!Array.isArray(row))continue;
          const [t,d,u]=row,now=t*1000+offset;
          if(now>gap.start&&now<gap.end&&Number.isFinite(d)&&Number.isFinite(u)&&d>=0&&u>=0)
            points.push({now,down:d/1000,up:u/1000,wan:true});
        }
        if(points.length>gap.points.length)gap.points=points;
      }
    }
    // The first read may only wake the router's snapshot publisher.
    if(!second&&h&&(!last.points.length||last.points.at(-1).now<last.end-2500))
      retry=setTimeout(()=>recover(true),3000);
    else last.pending=false;
    draw();
  }
  async function fetchRouter() {
    if (Date.now() - routerFetched < 5000) return;
    routerFetched = Date.now();
    const ticket=sequence,data=await requestHistory();
    if(ticket===sequence&&!collapsed)routerHistory=data;
  }
  async function tick() {
    if (routerRange()) await fetchRouter(); else sample();
    draw();
  }

  const canvas=$("plot"),guide=$("histGuide");
  const dark=()=>!!card.closest(".afq-own")||(!card.closest(".afq-app")&&matchMedia("(prefers-color-scheme: dark)").matches);
  function connected(a,b,step){
    if(a.measured&&b.measured)return b.from<=a.now;
    return b.now-a.now<=step*3||b.from<=a.now+1500||a.until>=b.now;
  }
  function coversGap(gap,cut,readings){
    let prev={now:Math.max(cut,gap.start)};
    for(const point of readings){
      if(!connected(prev,point,1000))return false;
      prev=point;
    }
    return readings.length>0&&connected(prev,{now:gap.end},1000);
  }
  function inspect(){
    if(frame?.holding)return;
    const points=frame?.points||[],end=points.at(-1);
    let point=end;
    guide.hidden=hover==null||!end;
    if(!guide.hidden){
      const target=frame.latest-(1-hover)*frame.span;
      let lo=0,hi=points.length-1;
      while(lo<hi){
        const mid=(lo+hi)>>1;
        if(points[mid].now<target)lo=mid+1;else hi=mid;
      }
      point=points[lo];
      if(lo&&target-points[lo-1].now<point.now-target)point=points[lo-1];
      if(point.measured&&(target<points[0].now||target>end.now||
        (lo&&target>points[lo-1].now&&target<points[lo].now&&points[lo].from>points[lo-1].now))){
        point=null;
      }else if(Math.abs(target-point.now)>frame.step*1.6){
        const interval=points[lo];
        point=interval.from<=target?interval:points[lo-1]?.until>=target?points[lo-1]:null;
      }
      guide.style.left=hover*100+"%";
    }
    const lag=point?.measured?Math.floor((Date.now()-point.now)/1000):0;
    $("histTime").textContent=!point?"No sample":hover==null?(routerRange()?"Latest":point.wan?"WAN · Latest":lag>=2?"Latest · "+lag+"s ago":"Now"):(point.wan?"WAN · ":"")+new Date(point.now).toLocaleTimeString();
    for(const [id,key] of [["histDown","down"],["histUp","up"]]){
      const text=point?fmt(point[key]):"—";
      const el=$(id).querySelector("strong");
      if(el.textContent!==text)el.textContent=text;
    }
  }
  canvas.onpointermove=canvas.onpointerdown=e=>{
    if(frame?.holding)return;
    const rect=canvas.getBoundingClientRect();
    hover=Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width));inspect();
  };
  canvas.onpointerleave=canvas.onpointercancel=()=>{hover=null;inspect()};
  function plot(points,span,latest=points.at(-1)?.now){
    const step=routerRange()?(range()==="r24"?60000:2000):1000;
    // A measured rate covers the entire interval. Draw its starting edge
    // once per segment, without adding anything to the transfer counters.
    if(points[0]?.measured){
      const edges=[];
      for(const p of points){
        const from=Math.max(latest-span,p.from);
        if(from<p.now&&(!edges.length||from>edges.at(-1).now))
          edges.push({...p,now:from,from});
        edges.push(p);
      }
      points=edges;
    }
    frame={points,span,step,latest};inspect();
    const width=canvas.clientWidth,height=canvas.clientHeight,dpr=window.devicePixelRatio||1;
    if(!width||!height)return;
    canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);
    const ctx=canvas.getContext("2d");ctx.scale(dpr,dpr);
    const keys=direction==="both"?["down","up"]:[direction];
    const max=Math.max(.01,...points.map(p=>Math.max(...keys.map(key=>p[key]))));
    const base=10**Math.floor(Math.log10(max));
    const cap=base*[1,2,2.5,4,5,8,10].find(v=>v*base>=max);
    const scale=$("histScale"),axis=$("histAxis");
    scale.replaceChildren();axis.replaceChildren();
    for(let i=0;i<=4;i++){
      const y=1+(height-2)*i/4;
      ctx.strokeStyle="rgba(128,145,139,.22)";ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(width,y);ctx.stroke();
      if(i%2===0){
        const tick=document.createElement("span");tick.style.top=i*25+"%";
        tick.textContent=String(Number((cap*(1-i/4)).toPrecision(4)));scale.append(tick);
      }
      const t=document.createElement("span"),ms=span*(1-i/4);
      t.textContent=!ms?(routerRange()||points[0]?.measured?"Latest":"Now"):span===60000?ms/1000+"s ago":span===600000?ms/60000+"m ago":ms/3600000+"h ago";
      t.style.left=i*25+"%";
      axis.append(t);
    }
    if(!points.length)return;
    const x=p=>(1-(latest-p.now)/span)*width;
    if(routerRange()){
      ctx.fillStyle="rgba(128,145,139,.16)";
      for(const p of points)if(!p.on)ctx.fillRect(x(p)-step*width/span,0,Math.max(1,step*width/span),height);
    }
    const style=getComputedStyle(card);
    const ink=[style.getPropertyValue("--afq-download").trim()||(dark()?"#60deb0":"#14815f"),
      style.getPropertyValue("--afq-upload").trim()||(dark()?"#78bdff":"#216ebe")];
    for(const key of keys){
      const color=ink[key==="down"?0:1],fill=ctx.createLinearGradient(0,0,0,height);
      fill.addColorStop(0,color+"50");fill.addColorStop(1,color+"06");
      ctx.lineWidth=2;ctx.strokeStyle=color;ctx.fillStyle=fill;ctx.lineJoin="round";
      let start=0;
      for(let i=0;i<points.length;i++){
        const p=points[i],y=height-2-p[key]/cap*(height-4);
        if(i===start){ctx.beginPath();ctx.moveTo(x(p),y)}else ctx.lineTo(x(p),y);
        const next=points[i+1];
        if(!next||!connected(p,next,step)){
          if(i===start)ctx.lineTo(x(p)-2,y);
          ctx.stroke();ctx.lineTo(x(p),height);ctx.lineTo(x(points[start]),height);ctx.closePath();ctx.fill();
          start=i+1;
        }
      }
    }
  }
  function bytes(n){
    const i=Math.min(4,Math.floor(Math.log10(Math.max(1,n))/3));
    return Number((n/1000**i).toFixed(2))+" "+["B","kB","MB","GB","TB"][i];
  }
  function amounts(el,d,u){
    el.replaceChildren();
    for(const [dir,arrow,n,color] of [["down","↓",d,"var(--hist-down)"],["up","↑",u,"var(--hist-up)"]]){
      if(direction!=="both"&&direction!==dir)continue;
      const part=document.createElement("span");
      part.style.color=color;part.style.whiteSpace="nowrap";
      part.textContent=arrow+" "+bytes(n);
      if(el.childNodes.length)el.append("  ");
      el.append(part);
    }
  }
  function breakdown(totals,count,key){
    const list=$("shareList"),router=routerRange();
    const [id,,,,title]=fields.find(f=>f[1]===key);
    $("shareTitle").textContent=title;
    const rows=Array.from(count?totals:[],([name,[d,u]])=>{
      const down=direction==="up"?0:d,up=direction==="down"?0:u;
      return {name,down,up,rate:down+up};
    }).filter(r=>r.rate>0).sort((a,b)=>b.rate-a.rate);
    const total=rows.reduce((sum,r)=>sum+r.rate,0);
    if(count)amounts($("shareTotal"),rows.reduce((n,r)=>n+r.down,0),rows.reduce((n,r)=>n+r.up,0));
    else $("shareTotal").textContent="—";
    $("shareScope").textContent=router?"Lane totals":"Total transferred";
    // Don't replace focused buttons or move the scroll position on each tick.
    const old=new Map(Array.from(list.children,el=>[el.dataset.name,el]));
    if(!rows.length){list.textContent=count?"No matching traffic":"No samples yet";return}
    if(!list.children.length)list.replaceChildren();
    rows.forEach(({name,down,up,rate},i)=>{
      let el=old.get(name);
      if(el?.dataset.key!==key||el?.tagName!==(router?"DIV":"BUTTON")){el?.remove();el=null}
      if(!el){
        el=document.createElement(router?"div":"button");
        el.className="hist-item";el.dataset.key=key;el.dataset.name=name;
        el.innerHTML='<span class="hist-caption"><span></span><b></b></span><span class="hist-rail"><i></i><i></i></span>';
        el.firstChild.firstChild.textContent=labelFor(key,name);
        if(!router){
          el.type="button";el.setAttribute("aria-label","Filter by "+labelFor(key,name));
          el.onclick=()=>{const menu=$(id);menu.value=menu.value===name?"":name;draw()};
        }
      }
      old.delete(name);
      if(list.children[i]!==el)list.insertBefore(el,list.children[i]||null);
      if(!router)el.setAttribute("aria-pressed",String($(id).value===name));
      amounts(el.firstChild.lastChild,down,up);
      el.lastChild.firstChild.style.width=down*100/rows[0].rate+"%";
      el.lastChild.lastChild.style.width=up*100/rows[0].rate+"%";
      el.title="↓ "+down.toLocaleString()+" B · ↑ "+up.toLocaleString()+" B · "+(100*rate/total).toFixed(1)+"%";
      if(!router)el.setAttribute("aria-label","Filter by "+labelFor(key,name)+" · "+el.title);
    });
    for(const el of old.values())el.remove();
  }
  function draw(){
    if(collapsed||document.hidden||$("monitor").hidden)return;
    toolbar();
    const router=routerRange(),points=[],totals=new Map();
    const note=$("histRecovery");
    note.hidden=true;
    if($("historyMode"))$("historyMode").textContent=router?"· Router":AFQ.live?"· Live":"· Simulated";
    if(router){
      const long=range()==="r24",pts=routerHistory?.ready?(long?routerHistory.long:routerHistory.short):[];
      // Router format is four down, four up, then paired Gaming and Buffered video.
      const lanes=[["Bulk",0,4],["Best effort",1,5],["Video",2,6],["Voice",3,7],["Gaming",8,9],["Buffered video",10,11]];
      for(const [name] of lanes)totals.set(name,[0,0]);
      for(const [t,d,u,on,...tins] of pts||[]){
        if(t<=(pts.at(-1)[0]-(long?86400:600)))continue;
        points.push({now:t*1000,down:d/1000,up:u/1000,on});
        for(const [name,a,b] of lanes){
          const row=totals.get(name);row[0]+=tins[12+a]||0;row[1]+=tins[12+b]||0;
        }
      }
      plot(points,long?86400000:600000);breakdown(totals,pts?.some(p=>p.length>=28),"queue");
      $("historyNote").textContent=points.length?"WAN · Mbps scale · Shading marks periods without shaping. Connection filters apply to live and page history.":routerHistory?.ready===false?"Collecting router history…":"Router history unavailable";
      return;
    }
    const active=live()&&activity.value==="active",key=select.value,span=range()==="600"?600000:60000;
    const checks=fields.map(([id,k])=>[k,$(id).value]).filter(([,value])=>value);
    if(AFQ.router&&liveSource==="router"&&buckets.size&&!active&&key==="device"&&checks.every(([k])=>k==="device")){
      const selected=$("histDevice").value;
      const ordered=[...buckets.values()].sort((a,b)=>a.now-b.now);
      const latest=ordered.at(-1).now,cut=latest-span;
      let covered=0,limited=false;
      for(const b of ordered){
        if(b.now<=cut)continue;
        if(b.partial&&(!selected||!Object.hasOwn(b.devices,selected))){limited=true;continue}
        let d=0,u=0;
        for(const [name,[rx,tx]] of Object.entries(b.devices)){
          if(selected&&selected!==name)continue;
          const pair=totals.get(name)||[0,0];
          pair[0]+=rx;pair[1]+=tx;totals.set(name,pair);
          d+=rx;u+=tx;
        }
        const from=b.now-b.dt*1000;
        covered+=b.now-Math.max(cut,from);
        points.push({now:b.now,from,measured:true,down:d*8e-6/b.dt,up:u*8e-6/b.dt});
      }
      plot(points,span,latest);breakdown(totals,points.length,key);
      note.hidden=!limited&&covered>=span;
      note.textContent=(limited?"Device limit reached. ":"")+"Recorded "+Math.round(covered/1000)+" of "+span/1000+" seconds. Totals include recorded intervals only.";
      $("historyNote").textContent="WAN traffic by device · IP bytes include protocol headers.";
      return;
    }
    const cut=(samples.at(-1)?.now??Date.now())-span;
    let measured=false;
    for(const sample of samples){
      if(sample.now<cut)continue;
      let down=0,up=0;
      for(const r of sample.rows){
        if((active&&!r.active)||checks.some(([field,value])=>r[field]!==value))continue;
        down+=r.down;up+=r.up;
        const name=r[key]||"Unassigned";
        let row=totals.get(name);
        if(!row)totals.set(name,row=[0,0]);
        for(const [t,d,u] of r.transfer||[]){
          if(t*1000+(sample.router?(offsetMs??0):0)<=cut)continue;
          measured=true;row[0]+=d;row[1]+=u;
        }
      }
      points.push({now:sample.now,down,up});
    }
    const count=points.length;
    const visible=gaps.filter(g=>g.end>cut);
    if(visible.length){
      if(!checks.length){
        for(const gap of visible){
          const readings=gapReadings(gap,cut);
          // A snapshot may be nonempty but still missing the newest seconds.
          // Hold only during recovery, never conceal missing data after the retry.
          if(gap.pending&&frame?.points.length&&frame.span===span&&!coversGap(gap,cut,readings)){
            if(!frame.holding){
              hover=null;
              inspect();
              frame.holding=true;
            }
            note.hidden=false;
            note.textContent="Loading WAN history…";
            $("histTime").textContent="Updating…";
            guide.hidden=true;
            return;
          }
          points.push(...readings);
        }
        points.sort((a,b)=>a.now-b.now);
      }
      note.hidden=false;
      note.textContent=checks.length?"Filtered details are unavailable for time away from Flow monitor.":
        points.length>count?"Time away shows WAN totals. The breakdown uses live samples only.":
        visible.some(g=>g.pending)?"Loading WAN history…":"No WAN samples available for time away.";
    }
    plot(points,span);breakdown(totals,measured,key);
    $("historyNote").textContent=(!AFQ.live?"Simulated network":active?"Active connections":"All connections, including keep-alives")+" · Totals include observed WAN connections only.";
  }
  function updateVisibility() {
    clearInterval(interval); interval = null;
    cancelRecovery();
    for(const gap of gaps)gap.pending=false;
    hover=null;rangeMenu.hidden=collapsed;toolbar();
    $("historyBody").hidden = collapsed;
    $("refreshHistory").hidden = collapsed;
    $("toggleHistory").textContent = collapsed ? "Show history" : "Hide history";
    $("toggleHistory").setAttribute("aria-expanded", String(!collapsed));
    if (!collapsed && !document.hidden && !$("monitor").hidden) {
      const prior=sequence;
      tick();
      if(AFQ.router&&prior===sequence&&!routerRange())restoreDevices();
      interval=setInterval(tick,1000);
    }
  }
  $("refreshHistory").onclick = () => { routerFetched = 0; updateVisibility(); };
  $("toggleHistory").onclick = () => {
    collapsed = !collapsed;
    if(collapsed){
      clearBytes();
      samples.length=gaps.length=intervals.length=0;
      frame=routerHistory=baseline=null;routerFetched=0;
      canvas.width=canvas.height=0;
      $("shareList").replaceChildren();
      for(const menu of options.values())for(const [k,v] of menu)if(!v.option.selected){v.option.remove();menu.delete(k)}
    }
    try { localStorage.setItem("anyflow-history-hidden", collapsed ? "1" : "0"); } catch {}
    updateVisibility();
  };
  document.addEventListener("visibilitychange", updateVisibility);
  document.addEventListener("viewchange", updateVisibility);
  window.addEventListener("resize", draw);
  updateVisibility();
})();
