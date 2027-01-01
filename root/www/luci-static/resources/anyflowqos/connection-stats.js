"use strict";
const statLabels={name:"Application",networkOwner:"Network Owner",device:"Device",protocol:"Protocol",group:"Flow group",queue:"Queue",interest:"Interest",priority:"Priority",bytes:"Bytes",packets:"Packets",pps:"PPS",avgSize:"Avg Pkt Size",originalDscp:"Original DSCP",dscp:"Applied DSCP"};
const numericStats=["interest","priority","bytes","packets","pps","avgSize","originalDscp","dscp"];
const AVG_SIZE_HELP="Average packet size over the selected time range, for the Traffic counters direction (Both: upload / download). Voice is usually under 200 B; video and screen share usually 900–1200 B. Over about 1500 B means the router merged several packets of a big TCP transfer before counting them (normal for downloads and uploads). With Both it sorts by the average of both directions.";
let valueFilters=new Map();
let pcMetricsReady=false, pcTableActive=false, pcConnections=[], pcSockets=[];
// Which live source fills the table: "pc" (Windows Ethernet collector) or "router" (conntrack via tools/router_bridge.py).
let liveSource="pc";
// Router source only: show one LAN device ("" = all). Set by the Device menu in pc-monitor.js.
// null follows all devices, including newly discovered ones. An empty set shows none.
let routerDevices=null;
// Connections search: every space-separated word must appear in the row (IP:port, app, device, owner, group, queue).
let connSearch="";
function searchMatches(row){
  if(!connSearch)return true;
  const hay=[row.name,row.application,row.routerDecision?.monitorFlow,row.entry,row.entry?row.appTitle+" - "+row.entry:"",row.dpiName,row.networkOwner,row.device,row.local,row.remote,row.ip,row.protocol,row.activity,row.owner?.org,row.owner?.asn?"AS"+row.owner.asn:"",row.group,row.queue,row.peerHint].filter(Boolean).join(" ").toLowerCase();
  return connSearch.toLowerCase().split(/\s+/).filter(Boolean).every(word=>hay.includes(word));
}
// Router source only: "app" (by application, default), "device" or "none" (flat list). Set by the View menu.
let routerGroupBy="app";
// Router source only: live CAKE counters from tools/router_bridge.py ({active, up, down}); null until the first poll.
let routerCake=null;
// Router source only: live WAN load in kbit/s, {downKbps, upKbps}; null when unknown.
let routerWan=null;
const ROUTER_DSCP_TIP="Tag the router uses for CAKE. Upload tag is cleared before it leaves for your ISP; the download keeps it on the way to the device.";
const ROUTER_NO_TAG_TIP="Not prioritized: Best effort. The router has no priority tag stored for this connection.";
let connectionSnapshot=[], editingColumn;
let lastHeaderMarkup;
const windowPicker=document.getElementById("counterWindow");
const statPrefs={order:Object.keys(statLabels),widths:{},visible:Object.keys(statLabels),sort:"interest",descending:true,version:8,windowSeconds:60,interestMin:1,interestMax:null};
// Interest filter is one inclusive range (0–100). The dropdown presets just fill From/To;
// typing in From/To shows the matching preset or "Custom range".
const INTEREST_PRESETS={all:[null,null],"1":[1,null],"20":[20,null],"60":[60,null]};
const INTEREST_DEFAULT="1";
const INTEREST_HELP="Interest estimates gameplay and voice from rolling 10-second samples. Scores ease down after brief pauses. Labels are estimates. It does not set priority. Active downloads and streams earn up to 45 points by transfer rate. Quiet web connections earn at most 5. Hover a number for its breakdown. Queue shows how the router treats the connection.";
const PRIORITY_HELP="Priority (0–100) reflects active traffic. Low latency adds 60 points, a saved flow adds 20 and small two-way traffic adds up to 20. Inactive and Detect only matches score zero. Queue shows the assignment even when a saved connection goes quiet. Hover a score for details.";
const QUEUE_HELP="Low latency is shared by games and calls on CAKE and Light. Hybrid separates Low latency (Games) and Low latency (Voice). Auto recognizes an interactive traffic pattern and uses Low latency (Games) on Hybrid. Only a saved match can identify a specific flow. Hover a queue to see why, for example which auto-prioritize limit it went over.";
// Priority = what AnyFlowQoS already does with the connection (classification), the old Interest formula.
function priorityScore(m){
  const parts=[];
  if(m.lowLatency)parts.push([60,"Low latency queue"+(m.auto?" (auto-prioritized)":"")]);
  if(m.saved)parts.push([20,"saved flow"+(m.savedName?" "+m.savedName:"")]);
  const traffic=m.smallUdp?20:Math.min(20,Math.max(m.active?1:0,2*(m.twoWay || 0)));
  if(traffic)parts.push([traffic,m.smallUdp?"small two-way UDP":"two-way traffic "+(m.twoWay || 0)+" s"]);
  const score=parts.reduce((n,[v])=>n+v,0);
  return {score,text:"Priority "+score+"/100"+(parts.length?" · "+parts.map(([v,l])=>"+"+v+" "+l).join(" · "):" · not prioritized, no saved flow")};
}
// Column widths: limited so a column can't vanish or take over the table.
const COL_MAX=480;
function colMin(key){return key==="name"?94:key==="interest"?54:50;}
let columnDrag=null;
const connectionWidths={name:168,networkOwner:145,device:100,protocol:92,group:104,queue:86,interest:90,priority:82,bytes:74,packets:84,pps:58,avgSize:112,originalDscp:122,dscp:122};
const autoWidths={}, connectionFitLimits={name:218,networkOwner:196,device:136,protocol:120,group:150,queue:162,interest:104,priority:114,bytes:116,packets:114,pps:100,avgSize:126,originalDscp:144,dscp:144};
const fitCanvas=document.createElement("canvas").getContext("2d");
function fitConnectionColumns(keys){
  if(columnDrag || !fitCanvas || !$("connectionTable").offsetWidth)return;
  const rows=Array.from($("rows").rows).slice(0,32).filter(r=>r.cells.length===keys.length+1);
  const head=$("connectionHead").querySelectorAll("th");
  if(!rows.length || head.length!==keys.length+1)return;
  const cell=getComputedStyle(rows[0].cells[0]);
  const padding=Math.ceil(parseFloat(cell.paddingLeft)+parseFloat(cell.paddingRight))+5;
  keys.forEach((k,i)=>{
    if(statPrefs.widths[k])return;
    const button=head[i].querySelector("[data-sort]"), font=getComputedStyle(button);
    fitCanvas.font=font.fontWeight+" "+font.fontSize+" "+font.fontFamily;
    let width=fitCanvas.measureText(statLabels[k]).width+36+(statPrefs.sort===k?11:0);
    fitCanvas.font=cell.fontWeight+" "+cell.fontSize+" "+cell.fontFamily;
    for(const r of rows){
      const td=r.cells[i], text=td.textContent.trim();
      const parts=k==="device"?[td.firstElementChild?.textContent || text]:k==="interest"?[text.split(/[^0-9]/)[0]]:k==="dscp"||k==="originalDscp"||k==="avgSize"?text.split(/ · |(?=↓)/):[text];
      for(const value of parts)width=Math.max(width,fitCanvas.measureText(value).width+padding+(k==="name"?32:k==="device"?10:k==="queue"?20:0));
    }
    // Grow only within the live view, so counters don't move the headers back and forth.
    autoWidths[k]=Math.max(autoWidths[k]||0,Math.min(connectionFitLimits[k],Math.ceil(width)));
  });
  applyColumnWidths(keys);
}
let columnLayout="";
function applyColumnWidths(visible){
  const widths=visible.map(k=>statPrefs.widths[k] || autoWidths[k] || connectionWidths[k]);
  widths.push(124); // Inspect and Analyze sit side by side for a measured peer.
  const layout=widths.join(",");
  if(layout===columnLayout)return;
  columnLayout=layout;
  const table=document.getElementById("connectionTable");
  const width=widths.reduce((total,w)=>total+w,0)+"px";
  table.style.width=width;
  table.style.setProperty("min-width","0","important");
  table.classList.toggle("compact-interest",visible.includes("interest") && widths[visible.indexOf("interest")]<82);
  sizeWideConnections();
  document.getElementById("connectionCols").innerHTML=widths.map(w=>'<col style="width:'+w+'px">').join("");
}

const widenButton=document.getElementById("expandConnections");
const connectionsCard=widenButton.closest(".connections");
let wideConnections=true;
try{wideConnections=localStorage.getItem("anyflow-connections-width")!=="compact";}catch{}
function sizeWideConnections(){
  if(!wideConnections)return;
  const home=connectionsCard.parentElement.getBoundingClientRect();
  if(!home.width)return;
  const viewport=document.documentElement.clientWidth;
  let leftEdge=Math.min(12,home.left);
  const sidebar=document.querySelector("#mainmenu, .main-left");
  if(sidebar){
    const nav=sidebar.getBoundingClientRect();
    if(nav.height>0 && nav.right<=home.left && nav.right>0)leftEdge=Math.max(leftEdge,nav.right);
  }
  const rightEdge=Math.max(home.right,viewport-12);
  const wanted=parseFloat(document.getElementById("connectionTable").style.width) || home.width;
  const style=getComputedStyle(connectionsCard);
  const padding=parseFloat(style.paddingLeft)+parseFloat(style.paddingRight)+parseFloat(style.borderLeftWidth)+parseFloat(style.borderRightWidth);
  const width=Math.min(parseFloat(style.maxWidth)||Infinity,rightEdge-leftEdge,Math.max(home.width,wanted+padding));
  const left=Math.max(leftEdge,Math.min(home.left+(home.width-width)/2,rightEdge-width));
  connectionsCard.style.width=width+"px";
  connectionsCard.style.marginLeft=(left-home.left)+"px";
}
function applyConnectionView(){
  widenButton.lastChild.textContent=wideConnections?" Compact view":" Widen table";
  if(wideConnections)sizeWideConnections();
  else{
    connectionsCard.style.removeProperty("width");
    connectionsCard.style.removeProperty("margin-left");
  }
}
applyConnectionView();
widenButton.onclick=()=>{
  wideConnections=!wideConnections;
  applyConnectionView();
  try{localStorage.setItem("anyflow-connections-width",wideConnections?"wide":"compact");}catch{}
};
new ResizeObserver(sizeWideConnections).observe(connectionsCard.parentElement);
window.addEventListener("resize",sizeWideConnections);
function interestShown(row){
  const v=row.interest ?? 0;
  return (statPrefs.interestMin==null || v>=statPrefs.interestMin) && (statPrefs.interestMax==null || v<=statPrefs.interestMax);
}
function interestPreset(){
  return Object.keys(INTEREST_PRESETS).find(k=>INTEREST_PRESETS[k][0]===statPrefs.interestMin && INTEREST_PRESETS[k][1]===statPrefs.interestMax) || "custom";
}
// Only the scoring part of a row explanation, for the Interest tooltip.
function interestBreakdown(row){
  const text=String(row.explanation || "");
  return text.split(" · Preview queue")[0] || ("Interest "+row.interest);
}
try{
  const p=JSON.parse(localStorage.getItem("anyflow-connection-columns"));
  if(Array.from(windowPicker.options).some(o=>Number(o.value)===p?.windowSeconds))statPrefs.windowSeconds=p.windowSeconds;
  if(Array.isArray(p?.visible))statPrefs.visible=Object.keys(statLabels).filter(k=>k==="name" || p.visible.includes(k) || (k==="originalDscp" && (p.version||0)<8 && p.visible.includes("dscp")) || (k==="pps" && (p.version||0)<7 && p.visible.includes("packets")) || (k==="networkOwner" && (p.version||0)<6) || (k==="protocol" && !p.version) || (k==="priority" && (p.version||0)<3) || (k==="device" && (p.version||0)<4) || (k==="avgSize" && (p.version||0)<5));
  if(Array.isArray(p?.order)){
    const known=p.order.filter(k=>k in statLabels);
    if(!known.includes("originalDscp") && known.includes("dscp"))known.splice(known.indexOf("dscp"),0,"originalDscp");
    if(!known.includes("pps") && known.includes("packets"))known.splice(known.indexOf("packets")+1,0,"pps");
    if(!known.includes("networkOwner") && known.includes("name"))
      known.splice(known.indexOf("name")+1,0,"networkOwner");
    statPrefs.order=[...new Set([...known,...Object.keys(statLabels)])];
  }
  if(p?.widths && typeof p.widths==="object")for(const [k,v] of Object.entries(p.widths))
    if(k in statLabels && Number.isFinite(v))statPrefs.widths[k]=Math.min(COL_MAX,Math.max(colMin(k),Math.round(v)));
  if(statPrefs.visible.includes(p?.sort)){statPrefs.sort=p.sort;statPrefs.descending=p.descending===true;}
  const okBound=v=>v===null || (Number.isInteger(v) && v>=0 && v<=100);
  if(p && "interestMin" in p && okBound(p.interestMin) && okBound(p.interestMax ?? null)){statPrefs.interestMin=p.interestMin;statPrefs.interestMax=p.interestMax ?? null;}
}catch{}
if(!statPrefs.visible.includes(statPrefs.sort))statPrefs.sort="name";
windowPicker.value=String(statPrefs.windowSeconds);
// Divide by the full window, including silent seconds. Sum packet counts before rounding.
function counterPps(packets){return packets==null?null:packets/statPrefs.windowSeconds;}
function ppsLabel(n){return n>0 && n<0.1?"<0.1":n.toLocaleString(undefined,{maximumFractionDigits:1});}
function counterWindowLabel(){return windowPicker.selectedOptions[0].textContent.toLowerCase();}

function simulatedDownloadShare(flow){return flow.bytes>=1000 ? 0.96 : 0.56;}

// Interest = how much a connection LOOKS like a game or voice call (0–100), from its traffic alone.
// It does not depend on saved flows or auto-prioritize, so a new game scores high before you save it.
//   steady two-way traffic   4 per second of the last 10 (max 40); 2 per second when under 10 packets/s
//   game-like packet rate    10–300 packets/s each way: 15 (one way only: 7)
//   small packets            upload ≤ 250 B and download ≤ the size limit: 20 (one side: 10)
//   steady timing            per-second packet counts vary little: 15 (UDP), 8 when only steadiness is known
//   UDP                      10 (most games and voice use UDP)
//   known game               20 (game company network, or a known TCP game port: WoW, FFXIV, RuneScape, MapleStory…)
//   long session             10 after 5 min, 20 after 30 min of steady two-way traffic (any game, no list)
// Transfer rate ranks streams and downloads below the game or call hint (60).
// Game companies' own networks (network owner list) and well-known TCP game ports. Used only for Interest.
const GAME_OWNER=/blizzard|riot games|valve|epic games|electronic arts|activision|ubisoft|take-two|rockstar|bungie|nintendo|sony interactive|mojang|roblox|jagex|wargaming|krafton|nexon|netease|square enix|bandai|garena|ncsoft|pearl abyss|hoyoverse|mihoyo|supercell|gameserverkings|multiplay|i3d\.net/i;
const GAME_TCP_PORTS=[[1119,1119],[3724,3724],[6112,6112],[8484,8600],[9339,9339],[43594,43595],[54992,55551]];   // Battle.net/WoW, GW2, MapleStory, Supercell, RuneScape, FFXIV
// Long-lived but not games or calls: SSH, remote desktop (RDP, VNC), mail, push channels (Apple, Google), MQTT.
const LONG_SESSION_SKIP=[22,3389,5900,5938,143,993,110,995,587,465,25,5223,5228,1883,8883];
function knownGameOwner(org){ return !!org && GAME_OWNER.test(org); }
function knownGame(m){
  if(knownGameOwner(m.owner))return true;
  return m.protocol==="TCP" && GAME_TCP_PORTS.some(([a,b])=>m.port>=a && m.port<=b);
}
// Live table hints use the same recent observations as Interest. Never change a queue.
function trafficEvidence(m){
  const u=m.upPps||0,d=m.downPps||0,a=m.upBytes||0,b=m.downBytes||0;
  const total=u+d,tw=m.twoWay||0,udp=m.protocol==="UDP";
  const left=u*a,right=d*b,heavy=Math.max(left,right),light=Math.min(left,right);
  const media=heavy>=8*Math.max(light,1) && (left>right?a:b)>=800 && Math.max(u,d)>=10;
  if(media || a>=1000 || b>=1000 || (m.bulkPps>0 && Math.max(u,d)>m.bulkPps))
    return {transfer:true,media};
  if(!total || !u || !d || !tw || !a || !b || [80,443,8080,8443].includes(m.port))return {};
  const small=a<=300 && b<=300;
  const voiceService=udp && m.owner && typeof knownService==="function" &&
    knownService({protocol:m.protocol,port:m.port,owner:{org:m.owner}})==="Discord voice";
  if(voiceService && small && total>=5 && tw>=2 && Math.min(u,d)>=1)
    return {kind:"voice",why:"Small two-way packets on a likely voice service",min:70};
  if(tw>=8 && total>=20 && a<=300 && b<800 && (knownGame(m) ||
     (udp && u>=30 && d>=15 && (b>300 || Math.max(u,d)>=65))))
    return {kind:"game",why:"Sustained two-way traffic with small uploads and "+(knownGame(m)?"a game network or port":"a gameplay-like packet rate")};
  if(!udp || total<10 || tw<2)return {};
  const fast=Math.max(u,d),slow=Math.min(u,d);
  const mediaBytes=u>d?a:b;
  if(small && fast>=8 && fast<=65 && slow>=0.5 && fast>=3*slow && mediaBytes>=100)
    return {kind:"voice",why:"Small UDP packets with one direction much more active",min:65};
  if(slow<1)return {};
  if(small && tw<=6 && Math.max(u,d)>=8 && Math.max(u,d)<=65 && Math.min(u,d)>=2)
    return {kind:"voice",why:"Small packets in both directions with pauses",min:62};
  if(tw>=4 && a<=350 && b<800 && Math.min(u,d)>=2)
    return {kind:"either",why:"Two-way traffic could fit gameplay or voice",min:60};
  return {};
}

// Display only. Each timestamp contributes once, even if sorting or filtering redraws the table.
const interestHistory=(()=>{
  let previous=new Map(),current=new Map(),stamp=null,generation;
  function begin(snapshot){
    const t=snapshot?.time;
    if(Number.isFinite(t) && stamp===t && generation===snapshot.generation)return;
    previous=Number.isFinite(t) && stamp!=null && generation===snapshot.generation && t>stamp && t-stamp<=5?current:new Map();
    current=new Map();
    stamp=Number.isFinite(t)?t:null;
    generation=snapshot?.generation;
  }
  function review(socket,m,raw){
    const key=socket.tcpStream;
    if(socket.source!=="router" || !key || stamp==null)return raw;
    const cached=current.get(key);
    if(cached)return cached.result;
    if(current.size>=400)return raw;
    const last=previous.get(key);
    const u=m.upPps||0,d=m.downPps||0,a=m.upBytes||0,b=m.downBytes||0;
    const e={...raw.evidence};
    const web=[80,443,8080,8443].includes(Number(m.port));
    const blocked=e.transfer || web || m.protocol!=="UDP" && !knownGame(m);
    if(blocked)return raw;
    const sample={t:stamp,u,d,a,b};
    const series=(last?.series||[]).filter(x=>stamp-x.t<=12).slice(-6);
    const prior=series.slice(-4);
    series.push(sample);
    const active=u+d,fast=Math.max(u,d),slow=Math.min(u,d);
    const compact=m.protocol==="UDP" && a>0 && a<=300 && b>0 && b<=300 && m.twoWay>=2;
    const steady=(k,min)=>prior.length>=3 && sample[k]>=min &&
      prior.every(x=>x[k]>=min && Math.abs(x[k]-sample[k])<=0.35*sample[k]);
    const stableGame=m.protocol==="UDP" && m.twoWay>=8 && a<=300 && b<800 &&
      steady("u",30) && steady("d",15) && steady("a",40) && steady("b",40) &&
      (fast>=60 || b>300 || u>=1.6*d);
    const burst=compact && fast>=6 && fast<=65 && slow>=0.4 && (u>d?a:b)>=100 &&
      prior.some(x=>x.u+x.d<=Math.min(5,active/2)) && active>=7;
    const repeating=compact && fast>=5 && fast<=65 && slow>=0.4 && active>=7 &&
      last?.voiceAt!=null && stamp-last.voiceAt<=8;
    let score=raw.score,reason="";
    if(stableGame && e.kind!=="voice"){
      e.kind="game";reason="Consistent upload and download rates and mean packet sizes across recent samples";
      score=Math.min(100,score+6);
    } else if((burst||repeating) && e.kind!=="game"){
      e.kind="voice";
      reason=(burst?"Small UDP packets picked up after a quiet period":"Small two-way UDP packets following a voice-like burst")+
        (u>=2*d?" · mostly sending":d>=2*u?" · mostly receiving":" · both directions active");
      score=Math.max(score,burst?70:65);
    }
    const voiceAt=e.kind==="voice" && (burst || raw.evidence?.kind==="voice")?stamp:last?.voiceAt;
    // Decay only from genuine, recent evidence. Never refresh the timestamp on held scores.
    const signal=e.kind?stamp:last?.signal;
    const kind=e.kind||last?.kind;
    if(last && signal!=null && stamp-signal<=8){
      const step=(stamp-last.t)*(kind==="game"?6:9);
      score=Math.max(score,last.result.score-step);
    }
    score=Math.max(0,Math.min(100,Math.round(score)));
    if(!e.kind && score>raw.score && score>=60)e.recent=kind;
    if(reason)e.why=reason;
    const tip=[e.why,score!==raw.score?"Displayed Interest "+score+" · "+(score>raw.score && !reason?"easing down after recent activity":"recent pattern included"):"",raw.text].filter(Boolean).join(" · ");
    const result={score,evidence:e,text:tip};
    current.set(key,{series,t:stamp,signal,kind,voiceAt,result});
    return result;
  }
  return {begin,review};
})();
function interestCell(row){
  const e=row.trafficEvidence||{};
  const label=e.recent?"Recent":({game:"Likely game",voice:"Likely voice",either:"Game or voice"})[e.kind];
  const hint=label?(e.recent?"Recent activity, now quieter":label)+" · ":"";
  const tip=hint+interestBreakdown(row)+(row.looksRealtime?" · Outside low latency. Inspect this connection to review it.":"");
  return '<span class="float-tip interest-value afq-interest" tabindex="0" data-tip="'+escapeText(tip)+'">'+row.interest+
    (label?'<span class="afq-interest-label">'+label+'</span>':"")+'</span>';
}

function realtimeScore(m){
  const evidence=trafficEvidence(m);
  const parts=[], add=(points,label)=>{if(points)parts.push([points,label]);};
  const twoWay=Math.max(0,Math.min(10,m.twoWay || 0));
  // Steady but very light traffic (under 10 packets/s, like a chat socket) earns half.
  const busy=(m.upPps || 0)+(m.downPps || 0)>=10;
  add((busy?4:2)*twoWay,"two-way traffic in "+twoWay+" of the last 10 seconds"+(busy?"":" (light)"));
  const inRange=pps=>pps>=10 && pps<=300;
  const rate=inRange(m.upPps)&&inRange(m.downPps)?15:inRange(m.upPps)||inRange(m.downPps)?7:0;
  add(rate,rate===15?"game-like packet rate both ways":"game-like packet rate one way");
  const sizeLimit=m.sizeLimit ?? 600;
  // Size only counts for a direction that is actually busy (5+ packets/s); idle keep-alives are small too.
  const smallUp=m.upPps>=5 && m.upBytes>0 && m.upBytes<=250, smallDown=m.downPps>=5 && m.downBytes>0 && m.downBytes<=sizeLimit;
  add(smallUp&&smallDown?20:smallUp||smallDown?10:0,smallUp&&smallDown?"small packets both ways":"small packets one way");
  let timing=0;
  const counts=(m.counts || []).filter(Number.isFinite);
  if(counts.length>=5){
    const mean=counts.reduce((a,b)=>a+b,0)/counts.length;
    const sd=Math.sqrt(counts.reduce((a,b)=>a+(b-mean)**2,0)/counts.length);
    const cv=mean?sd/mean:1;
    timing=cv<=.25?15:cv<=.5?8:0;
  }else if(twoWay>=8 && busy)timing=8;
  add(timing,timing===15?"very steady timing":"steady timing");
  add(m.protocol==="UDP"?10:0,"UDP");
  // Known game network or game port: +20, once (+15 left a quiet MMO connection just under the badge). Helps TCP games (WoW, FFXIV,
  // RuneScape, MapleStory…) that miss the UDP bonus and go quiet in town reach the "looks like a game or call" badge (60).
  // The web-port and download caps below still apply after it, so a game company's launcher/CDN on 443 is not boosted.
  // To tweak: GAME_OWNER / GAME_TCP_PORTS below and the points here. To undo: delete this line.
  // Long session (works for new games with no list to maintain): a game or
  // call keeps one connection open for a long time with steady two-way traffic, even when quiet (WoW in town), and a
  // server switch on the same port continues the session (see sessionMinutes in pc-rows.js). Needs two-way traffic in
  // 5+ of the last 10 s; 5+ min = +10, 30+ min = +20. Not for long-lived non-game ports (remote desktop, SSH, mail,
  // push, MQTT); web ports are capped to 30 below anyway. To tweak: LONG_SESSION_SKIP and the minutes/points here.
  // To undo: delete this line (and the sessionMinutes argument in pc-rows.js).
  const sessionMin=m.sessionMinutes || 0, longOk=(m.twoWay || 0)>=5 && !LONG_SESSION_SKIP.includes(m.port);
  add(longOk && sessionMin>=30?20:longOk && sessionMin>=5?10:0,"long session ("+Math.floor(sessionMin)+" min)");
  const webPort=[80,443,8443,8080].includes(m.port);
  if(!webPort || (busy && twoWay>=5)) add(knownGame(m)?20:0,"known game "+(knownGameOwner(m.owner)?"network ("+m.owner+")":"port ("+m.protocol+" "+m.port+")"));
  let score=Math.min(100,parts.reduce((n,[p])=>n+p,0)), cap="";
  const bulky=evidence.transfer;
  if(bulky){
    const bytesPerSecond=(m.upPps || 0)*(m.upBytes || 0)+(m.downPps || 0)*(m.downBytes || 0);
    const kbps=bytesPerSecond*8/1000;
    // Four points per doubling of transfer rate, below the game/call hint threshold.
    const activity=Math.min(45,Math.round(4*Math.log2(1+kbps/8)));
    return {score:activity,evidence,text:"Interest "+activity+"/100 · Transfer activity at "+Math.round(kbps)+" kbps (up to 45 points)"};
  }
  if(evidence.min && score<evidence.min){
    add(evidence.min-score,evidence.why);
    score=evidence.min;
  }
  if(!evidence.kind && !webPort && score>=60){
    score=55;cap="limited to 55 without a clear game or voice pattern";
  }
  if(!busy && !evidence.kind && score>35){score=35;cap="limited to 35 for light traffic";}
  if(webPort && !busy && score>5){score=5;cap="capped at 5: light web traffic";}
  else if(m.protocol==="UDP" && [443,80].includes(m.port) && score>30){score=30;cap="capped at 30: web traffic (UDP "+m.port+")";}
  // TCP web-port cap: a long streamed reply over TCP 443 scores high (steady, two-way, small packets) and would show
  // "looks like a game or call". Web and app traffic over TCP (HTTPS, chat apps, live updates, streamed replies) can look like that, while games on TCP (MapleStory, WoW,
  // FFXIV) use their own ports, and fast games and voice use UDP. 30 keeps it below the badge threshold (60, pc-rows.js
  // looksRealtime).
  // Trade-off: a game that really runs over TCP 443 (browser or some mobile games) loses only the hint; Inspect, Analyze
  // flow and saved flows still work. This only changes Interest and the hint, never what the router prioritizes.
  // To tweak: edit the port list or the cap below. To undo: delete this else-if (UDP 443/80 cap above is older and separate).
  else if(m.protocol==="TCP" && [443,80,8443,8080].includes(m.port) && score>30){score=30;cap="capped at 30: web traffic (TCP "+m.port+")";}
  const text="Interest "+score+"/100"+(parts.length?" · "+parts.map(([p,l])=>"+"+p+" "+l).join(" · "):" · no game-like traffic")+(cap?" · "+cap:"");
  return {score,text,evidence};
}
function connectionStats(flow,direction="both"){
  const policy=resolve(flow);
  const reasons=[];
  const protocol=sampleOf(flow).protocol;
  // Simulated flows only have a mean size and rate; assume steady two-way traffic split across directions.
  const share=simulatedDownloadShare(flow);
  const rt=realtimeScore({protocol,port:sampleOf(flow).port,twoWay:10,upPps:flow.pps*(1-share),downPps:flow.pps*share,
    upBytes:flow.bytes,downBytes:flow.bytes,bulkPps:state.bulkPps,sizeLimit:state.interactiveBytes});
  const interest=rt.score;
  const pr=priorityScore({lowLatency:isLowLatency(policy.queue),auto:policy.autoPrioritized,saved:!!policy.profileKey,savedName:policy.profileKey?policy.name:"",
    smallUdp:protocol==="UDP" && flow.bytes<200 && flow.pps>=30,active:flow.pps>0,twoWay:10});
  reasons.push(rt.text,"Queue: "+queueLabel(policy.queue)+(policy.profileKey?" · saved flow":""));
  const tags={Gaming:["VA",44],Voice:["EF",46],"Low latency":["EF",46],Video:["AF41",34],"Buffered video":["AF31",26],"Best effort":["CS0",0],Bulk:["CS1",8]};
  const [tag,dscp]=tags[policy.queue];
  const seconds=flow.openedAt===undefined?statPrefs.windowSeconds:Math.min(statPrefs.windowSeconds,Math.max(0,(Date.now()-flow.openedAt)/1000));
  const packets=Math.floor(flow.pps*seconds);
  const downPackets=Math.round(packets*simulatedDownloadShare(flow));
  const count=n=>({packets:n,bytes:n*flow.bytes});
  const usage={both:count(packets),down:count(downPackets),up:count(packets-downPackets)};
  return {...policy,name:policy.autoPrioritized?"Unidentified · auto-prioritized":policy.name,device:flow.device,id:flow.id,protocol,interest,dirQueue:[policy.queue,policy.queue],
    rateKbps:{up:flow.bytes*8*flow.pps*(1-share)/1000,down:flow.bytes*8*flow.pps*share/1000},priority:pr.score,priorityText:pr.text,explanation:reasons.join(" · ") || "No interest criteria matched.",
    tag:tag+" ("+dscp+")",dscp,usage,...usage[direction],avgSize:flow.bytes,avgUp:flow.bytes,avgDown:flow.bytes};
}
// DSCP shown for the Traffic counters direction: ↑ only, ↓ only, or both.
function dirTag(tag){
  const dir=$("counterDirection")?.value, text=String(tag ?? "");
  if(dir!=="up" && dir!=="down" || !/↑.*↓/.test(text))return text;
  const m=dir==="up"?/↑[^·↓]*/.exec(text):/↓.*$/.exec(text);
  return m?m[0].trim():text;
}
// Whether the router applies tags and queues right now (Active, QoS ticked, no other QoS found).
function routerApplying(){
  const st=window.AFQ_STATUS;
  return !st || !st.configured || (st.configured.mode==="active" && st.enabled===true && !(st.conflict && st.conflict.length));
}
// Why this row's queue is shown but not applied: QoS off on the router, or a "detect only" flow. "" = applied.
function notAppliedWhy(row){
  const p=row.profileKey && state.profiles[row.profileKey];
  if(p && p.applyPriority===false)return "Detect only: "+p.name+" is set to Detect only in the Flow library, so it gets no tag and does not turn shaping on.";
  if(row.routerDecision?.detectOnly)return "Detect only: this flow is recognized but gets no tag.";
  if(pcTableActive && liveSource==="router" && !routerApplying())return "QoS is off, so no tags or queues are applied. This is the queue it would get.";
  return "";
}
// 0.9.64.97: the ↑ / ↓ in DSCP and Avg Pkt Size cells drawn smaller and narrower (text only, never inside a tooltip).
(function(){const st=document.createElement("style");st.textContent=".afq-dir{display:inline-block;font-size:.78em;transform:scaleX(.72);margin:0 -.12em;opacity:.8}";document.head.append(st);})();
function queueTone(queue){
  switch(queue){
    case "Gaming": case "Voice": case "Low latency": case "Low latency (Games)":
    case "Low latency (Voice)": case "Game lane": case "Voice lane": return "latency";
    case "Video": return "video";
    case "Buffered video": return "buffered";
    case "Best effort": case "Everything else": case "Normal": return "standard";
    case "Bulk": return "bulk";
    default: return "neutral";
  }
}
function queuePill(queue,html,why,inactive=false){
  const tone=inactive?"neutral":queueTone(queue);
  const hint=why?' tabindex="0" data-tip="'+escapeText(why)+'"':'';
  return '<span class="pill float-tip queue-pill'+(inactive?' not-applied':'')+'" data-queue-tone="'+tone+'"'+hint+'>'+html+'</span>';
}
const ORIGINAL_HELP="↑ Upload shows the priority your device sent. ↓ Download shows what reached the WAN before router marking. Providers may change or clear tags. CS0 (0) means unmarked. A missing arrow or dash means no recent sample for that direction. Compare with Applied DSCP to see how the router handled it.";
function originalLabel(row){
  const dir=$("counterDirection").value;
  const up=row.originalMixed?"Mixed":row.originalDscp==null?"":dscpName(row.originalDscp);
  const down=row.originalDownMixed?"Mixed":row.originalDscpDown==null?"":dscpName(row.originalDscpDown);
  return [dir!=="down"&&up?"↑ "+up:"",dir!=="up"&&down?"↓ "+down:""].filter(Boolean).join(" · ")||"—";
}
function statCell(key,row){
  let html=statCellBase(key,row);
  if(key==="dscp" || key==="originalDscp" || key==="avgSize")html=html.replace(/>([^<]*) · ↓/g,">$1<br>↓");
  return key==="originalDscp" || key==="dscp" || key==="avgSize"?html.replace(/>([^<]*)</g,(m,t)=>">"+t.replace(/[↑↓]/g,a=>'<span class="afq-dir" data-afq-direction="'+(a==="↓"?"down":"up")+'">'+a+'</span>')+"<"):html;
}
function statCellBase(key,row){
  if(key==="networkOwner"){
    const owner=escapeText(row.networkOwner||"—");
    return '<span style="white-space:normal;overflow-wrap:anywhere" title="'+owner+'">'+owner+'</span>';
  }
  if(key==="protocol" && row.network)return escapeText(row.protocol)+' <small class="muted">'+escapeText(row.network)+'</small>';
  if(key==="originalDscp"){
    const label=originalLabel(row);
    return '<span class="float-tip" tabindex="0" data-tip="'+escapeText(ORIGINAL_HELP)+'">'+escapeText(label)+'</span>';
  }
  if(key==="dscp" && row.network==="LAN")return "—";
  if(key==="dscp" && row.source==="router" && !routerApplying())return '<span class="float-tip muted" tabindex="0" data-tip="QoS is off, so the router applies no tags.">—</span>';
  if(key==="dscp" && row.source==="router"){
    if(!row.connectionCount && !(Number(row.mark)&128))return "—";
    const tagged=row.dscpUp!=null && row.dscpUp>0;
    const why=(row.dscpWhy?row.dscpWhy+" ":"")+(tagged?ROUTER_DSCP_TIP:ROUTER_NO_TAG_TIP)+(row.tagSetBy?" Set by: "+row.tagSetBy+".":"");
    return '<span class="float-tip interest-value" tabindex="0" data-tip="'+escapeText(why)+'">'+escapeText(dirTag(row.tag || "CS0 (0)"))+'</span>';
  }
  if(row[key]===null)return '<span title="No measurement or per-process assignment">—</span>';
  if(key==="name" && row.autoPrioritized)return '<button type="button" class="teach-candidate" data-teach-id="'+escapeText(row.id)+'" title="'+escapeText(row.reason)+'"><strong>'+escapeText(row.name)+'</strong><small>Teach this flow →</small></button>';
  if(key==="name" && row.profileKey)return '<button class="profile-link" data-open-profile="'+escapeText(row.profileKey)+'">'+escapeText(row.name)+'</button>'+(state.profiles[row.profileKey]?.applyPriority===false?' <small class="muted">· detect only</small>':'');
  if(key==="queue"){
    const label=escapeText(queueLabel(row.queue));
    const why=notAppliedWhy(row);
    if(why&&!String(row.queue).startsWith("Best effort"))
      return queuePill(row.queue,"would be "+label+" · not applied",why,true);
    return queuePill(row.queue,label,row.queueWhy);
  }
  if(key==="interest")return interestCell(row);
  if(key==="priority")return '<span class="float-tip interest-value" tabindex="0" data-tip="'+escapeText(row.priorityText || ("Priority "+row.priority))+'">'+row.priority+'</span>';
  if(key==="dscp")return pcTableActive?'<span class="float-tip interest-value" tabindex="0" data-tip="'+(row.dscpWhy?escapeText(row.dscpWhy)+' ':'')+'Latest DSCP mark seen in the last 10 seconds, as this PC sends and receives it: ↑ before the router, ↓ after the router. The router may raise the upload tag; switch the [[Connection source|monitorSource]] to This router to see the tags the router applies. On the router, CAKE diffserv4 puts EF (46), CS4 and CS5 in its Voice tier, AF41 and CS2/CS3 in Video, CS0 and AF1x in Best effort, and CS1 in Bulk.">'+escapeText(dirTag(row.tag))+'</span>':row.tag;
  if(key==="pps"){
    if(row.pps==null)return "—";
    const direction=$("counterDirection").selectedOptions[0].textContent;
    const tip=direction+" · "+row.packets.toLocaleString()+" packets ÷ "+statPrefs.windowSeconds+" s · "+row.pps.toLocaleString(undefined,{maximumFractionDigits:3})+" packets/s";
    return '<span title="'+escapeText(tip)+'">'+escapeText(ppsLabel(row.pps))+'</span>';
  }
  if(key==="avgSize"){
    const size=v=>v==null?"–":v<999.5?Math.round(v)+" B":(v/1000).toFixed(1)+" kB";
    const dir=$("counterDirection").value;
    const text=dir==="up"?"↑ "+size(row.avgUp):dir==="down"?"↓ "+size(row.avgDown):"↑ "+size(row.avgUp)+" · ↓ "+size(row.avgDown);
    return '<span class="avg-size" title="'+escapeText("Average packet size · "+counterWindowLabel()+": upload "+size(row.avgUp)+" · download "+size(row.avgDown))+'">'+text+'</span>';
  }
  if(key==="bytes" || key==="packets"){
    const units=key==="bytes"?[" B"," kB"," MB"," GB"," TB"," PB"]:["","k","M","B","T","Q"];
    let value=row[key],unit=0;
    while(value>=999.95 && unit<units.length-1){value/=1000;unit++;}
    const compact=value.toLocaleString(undefined,{maximumFractionDigits:unit?1:0})+units[unit];
    return '<span title="'+row[key].toLocaleString()+' '+key+' · '+counterWindowLabel()+'">'+compact+'</span>';
  }
  if(numericStats.includes(key))return row[key].toLocaleString();
  return escapeText(row[key]);
}
// Keep the actual text nodes in place from pointer-down through copying the selection.
const connectionBody=document.getElementById("rows");
let selectionPointer=null, rowsPending=false;
function selectingConnectionText(){
  if(selectionPointer!==null)return true;
  const selection=window.getSelection();
  return selection && !selection.isCollapsed && selection.rangeCount &&
    selection.getRangeAt(0).intersectsNode(connectionBody);
}
function resumeConnectionRows(){
  if(!rowsPending || selectingConnectionText())return;
  rowsPending=false;
  renderConnectionStats(flows);
}
connectionBody.addEventListener("pointerdown",e=>{
  if(e.isPrimary && e.button===0 && !e.target.closest("button,a,input,select"))selectionPointer=e.pointerId;
});
function endSelectionPointer(e){
  if(e.pointerId!==selectionPointer)return;
  selectionPointer=null;
  requestAnimationFrame(resumeConnectionRows);
}
window.addEventListener("pointerup",endSelectionPointer,true);
window.addEventListener("pointercancel",endSelectionPointer,true);
window.addEventListener("blur",()=>{selectionPointer=null;});
document.addEventListener("selectionchange",resumeConnectionRows);

function renderConnectionStats(flows){
  const {sort,descending}=statPrefs;
  const visible=statPrefs.order.filter(k=>statPrefs.visible.includes(k));
  applyColumnWidths(visible);
  if(pcTableActive)pcConnections=measuredRows(pcSockets);
  connectionSnapshot=pcTableActive ? monitorApplicationRows(pcConnections,visible.includes("networkOwner")) : flows.map(flow=>connectionStats(flow,$("counterDirection").value));
  for(const row of connectionSnapshot)row.pps=counterPps(row.packets);
  renderMonitorMetrics(connectionSnapshot.filter(row=>row.network!=="LAN"));
  if(selectingConnectionText()){
    rowsPending=true;
    return;
  }
  rowsPending=false;
  const network=$("connectionNetwork").value;
  const byColumns=connectionSnapshot.filter(row=>(!pcTableActive || liveSource!=="router" || network==="all" || (row.network || "WAN")===network) && !(pcTableActive && liveSource==="router" && routerDevices!==null && !routerDevices.has(row.device)) && Array.from(valueFilters).every(([key,selected])=>selected.has(key==="originalDscp"?originalLabel(row):String(row[key]))) && searchMatches(row));
  const activeRows=window.afqActivity?.filter(byColumns,!!connSearch) ?? byColumns;
  const hiddenByActivity=byColumns.length-activeRows.length;
  const defaultInterest=interestPreset()===INTEREST_DEFAULT;
  const rows=activeRows.filter(row=>connSearch || interestShown(row) ||
    (defaultInterest && (row.network==="LAN" || (row.routerDecision?.flowActive && row.routerDecision.queue==="Buffered video")))).sort((a,b)=>{
    if(sort==="pps" && (a.pps==null)!==(b.pps==null))return a.pps==null?1:-1;
    const diff=sort==="originalDscp"?originalLabel(a).localeCompare(originalLabel(b),undefined,{numeric:true}):numericStats.includes(sort)?a[sort]-b[sort]:String(a[sort]).localeCompare(String(b[sort]));
    return (descending?-diff:diff) || a.id.localeCompare(b.id);
  });
  const hiddenByInterest=activeRows.length-rows.length;
  $("matchCount").textContent=rows.length+" of "+connectionSnapshot.length+" connections"+(connSearch?" · matching “"+connSearch+"”":"")+
    (hiddenByActivity?" · "+hiddenByActivity+" below activity threshold":"")+(hiddenByInterest?" · "+hiddenByInterest+" hidden by the Interest filter":"");
  $("clearFilters").disabled=(!window.afqActivity||window.afqActivity.isDefault()) && (!(pcTableActive && liveSource==="router") || routerDevices===null) && network==="WAN" && !connSearch && !valueFilters.size && $("counterDirection").value==="both" && interestPreset()===INTEREST_DEFAULT;
  if(!columnDrag){
    const markup=visible.map(key=>{
    const active=key===sort;
    const routerDevice=key==="device" && pcTableActive && liveSource==="router";
    const selection=routerDevice?routerDevices:valueFilters.get(key);
    const filtered=selection!=null;
    const pickerTarget=routerDevice?'popovertarget="devicePanel" aria-controls="devicePanel"':'aria-controls="valuePicker" aria-expanded="false"';
    const filterTitle="Filter "+statLabels[key]+(filtered?" ("+selection.size+" selected)":"");
    const helpText=key==="originalDscp"?ORIGINAL_HELP:key==="pps"?"Packets per second, averaged over the "+counterWindowLabel()+" for the selected direction. Includes quiet time. Both adds download and upload.":key==="interest"?INTEREST_HELP:key==="priority"?PRIORITY_HELP:key==="avgSize"?AVG_SIZE_HELP:key==="queue"&&pcTableActive?QUEUE_HELP:"";
    // Compact header: the label is the sort button and, for columns with help, the hint itself (dotted underline);
    // the filter is a small funnel that shows a dot when a filter is set. Nothing extra widens the column.
    const help=helpText?' class="has-help" data-tip="'+escapeText(helpText)+'"':'';
    return '<th scope="col" draggable="true" data-col="'+key+'" title="Drag to move this column"'+(active?' aria-sort="'+(descending?'descending':'ascending')+'"':'')+'>'+'<button data-sort="'+key+'"'+help+'>'+statLabels[key]+(active?(descending?' ↓':' ↑'):'')+'</button><button class="column-filter'+(filtered?' active':'')+'" data-filter="'+key+'" '+pickerTarget+' aria-label="'+filterTitle+'" title="'+filterTitle+'"><svg viewBox="0 0 10 10" width="9" height="9" aria-hidden="true"><path d="M0 1h10L6 5.5V9L4 8V5.5z" fill="currentColor"/></svg></button><span class="col-resize" data-resize="'+key+'" title="Drag to resize · double-click to fit" aria-hidden="true"></span></th>';
  }).join("")+'<th scope="col">Details</th>';
    if(markup!==lastHeaderMarkup){
      $("connectionHead").innerHTML=markup;
      lastHeaderMarkup=markup;
      for(const tracking of connectionTrackers.values())tracking.move();
      if($("valuePicker").matches(":popover-open"))$("connectionHead").querySelector('[data-filter="'+editingColumn+'"]')?.setAttribute("aria-expanded","true");
    }
  }
  const body=pcTableActive ? groupedPcRows(rows,visible,sort,descending) : rows.map(row=>'<tr>'+visible.map(k=>'<td>'+statCell(k,row)+'</td>').join("")+
    '<td><button class="inspect" data-id="'+escapeText(row.id)+'">Inspect</button></td></tr>').join("");
  $("rows").innerHTML=body ||
    '<tr><td colspan="'+(visible.length+1)+'">No connections match these filters.</td></tr>';
  fitConnectionColumns(visible);
}
function storeStatPrefs(){
  try{localStorage.setItem("anyflow-connection-columns",JSON.stringify(statPrefs));}catch{}
  render();
}
const columnPicker=document.getElementById("statColumns");
for(const [key,label] of Object.entries(statLabels)){
  if(key==="name")continue;
  columnPicker.insertAdjacentHTML("beforeend",'<label><input type="checkbox" value="'+key+'" '+(statPrefs.visible.includes(key)?"checked":"")+'>'+label+'</label> ');
}
columnPicker.onchange=()=>{
  statPrefs.visible=["name",...Array.from(columnPicker.querySelectorAll("input:checked"),el=>el.value)];
  for(const key of valueFilters.keys())if(!statPrefs.visible.includes(key))valueFilters.delete(key);
  if(!statPrefs.visible.includes(statPrefs.sort)){statPrefs.sort="name";statPrefs.descending=false;}
  storeStatPrefs();
};
document.getElementById("connectionHead").onclick=e=>{
  const button=e.target.closest("button[data-filter]");
  if(button){if(!button.hasAttribute("popovertarget"))openValuePicker(button);return;}
  const key=e.target.dataset.sort;
  if(!key)return;
  statPrefs.descending=key===statPrefs.sort?!statPrefs.descending:numericStats.includes(key);
  statPrefs.sort=key;storeStatPrefs();
  $("connectionHead").querySelector('[data-sort="'+key+'"]').focus();
};
// Header cells can be rebuilt while a live filter is open.
const connectionTrackers=new Map();
function trackConnectionPicker(panel,key){
  connectionTrackers.get(panel)?.stop();
  connectionTrackers.delete(panel);
  if(!panel.matches(":popover-open"))return;
  const tracking=afqPick.follow(panel,
    ()=>$("connectionHead").querySelector('[data-filter="'+key+'"]'),
    ()=>{if(panel.matches(":popover-open"))panel.hidePopover()});
  connectionTrackers.set(panel,tracking);
  tracking.move();
}
function openValuePicker(button){
  editingColumn=button.dataset.filter;
  const selected=valueFilters.get(editingColumn);
  const values=new Map(connectionSnapshot.map(row=>{
    if(editingColumn==="originalDscp")return [originalLabel(row),originalLabel(row)];
    const v=row[editingColumn];
    return [String(v),v==null?"Unavailable":editingColumn==="pps"?v.toLocaleString(undefined,{maximumFractionDigits:3}):editingColumn==="originalDscp"?dscpName(v):editingColumn==="dscp"?row.tag:editingColumn==="queue"?queueLabel(v):v.toLocaleString()];
  }));
  for(const v of selected || [])if(!values.has(v))values.set(v,v);
  const sorted=[...values].sort(([a],[b])=>editingColumn!=="originalDscp" && numericStats.includes(editingColumn)?Number(a)-Number(b):a.localeCompare(b));
  $("valueTitle").textContent="Filter "+statLabels[editingColumn];
  $("valueChoices").innerHTML=sorted.map(([v,label])=>'<label><input type="checkbox" value="'+escapeText(v)+'" '+(!selected || selected.has(v)?'checked':'')+'> '+escapeText(label)+'</label>').join("");
  const picker=$("valuePicker");
  if(!picker.ac){
    const actions=document.createElement("div");
    actions.append($("applyValues"),$("cancelValues"));
    picker.ac=afqPick.setup(picker,"Find a value","#valueChoices label",actions);
    picker.ac.update=()=>afqPick.set(picker.ac.total,$("valueChoices").querySelectorAll("input:checked").length+" selected");
    picker.addEventListener("change",picker.ac.update);
    for(const id of ["pickAll","pickNone"])$(id).addEventListener("click",picker.ac.update);
  }
  picker.ac.search.placeholder="Find "+statLabels[editingColumn].toLowerCase();
  picker.ac.search.setAttribute("aria-label",picker.ac.search.placeholder);
  picker.ac.reset();picker.ac.update();
  picker.showPopover();
  trackConnectionPicker(picker,editingColumn);
  button.setAttribute("aria-expanded","true");
  picker.ac.search.focus({preventScroll:true});
}
const picker=document.getElementById("valuePicker");
picker.addEventListener("toggle",()=>{
  if(!picker.matches(":popover-open"))trackConnectionPicker(picker,editingColumn);
  if(!picker.matches(":popover-open"))document.querySelector('[data-filter="'+editingColumn+'"]')?.setAttribute("aria-expanded","false");
});
for(const [id,checked] of [["pickAll",true],["pickNone",false]]){
  document.getElementById(id).onclick=()=>{for(const box of $("valueChoices").querySelectorAll("input"))box.checked=checked;};
}
function closePicker(){
  picker.hidePopover();
  document.querySelector('[data-filter="'+editingColumn+'"]')?.focus();
}
document.getElementById("cancelValues").onclick=closePicker;
document.getElementById("applyValues").onclick=()=>{
  const boxes=[...$("valueChoices").querySelectorAll("input")];
  const selected=boxes.filter(box=>box.checked).map(box=>box.value);
  if(selected.length===boxes.length)valueFilters.delete(editingColumn);
  else valueFilters.set(editingColumn,new Set(selected));
  renderConnectionStats(flows);
  closePicker();
};

// Interest filter controls (saved with the column preferences).
function syncInterestControls(){
  document.getElementById("interestFilter").value=interestPreset();
  document.getElementById("interestMin").value=statPrefs.interestMin ?? "";
  document.getElementById("interestMax").value=statPrefs.interestMax ?? "";
  document.getElementById("interestError").textContent=
    statPrefs.interestMin!=null && statPrefs.interestMax!=null && statPrefs.interestMin>statPrefs.interestMax ? "From is higher than To, so nothing matches." : "";
}
function saveInterest(){try{localStorage.setItem("anyflow-connection-columns",JSON.stringify(statPrefs));}catch{}}
function setInterestFilter(preset){
  [statPrefs.interestMin,statPrefs.interestMax]=INTEREST_PRESETS[preset] || INTEREST_PRESETS[INTEREST_DEFAULT];
  syncInterestControls();saveInterest();
}
document.getElementById("interestFilter").onchange=e=>{
  if(e.target.value==="custom"){document.getElementById("interestMin").focus();return;}   // keep the current range, ready to edit
  setInterestFilter(e.target.value);
  render();
};
for(const id of ["interestMin","interestMax"])document.getElementById(id).oninput=()=>{
  // Empty means no limit; values are clamped to 0–100 and rounded.
  const read=el=>{
    if(el.value==="" || !Number.isFinite(el.valueAsNumber))return null;
    const v=Math.min(100,Math.max(0,Math.round(el.valueAsNumber)));
    return v;
  };
  statPrefs.interestMin=read(document.getElementById("interestMin"));
  statPrefs.interestMax=read(document.getElementById("interestMax"));
  document.getElementById("interestFilter").value=interestPreset();
  document.getElementById("interestError").textContent=
    statPrefs.interestMin!=null && statPrefs.interestMax!=null && statPrefs.interestMin>statPrefs.interestMax ? "From is higher than To, so nothing matches." : "";
  saveInterest();render();
};
for(const id of ["interestMin","interestMax"])document.getElementById(id).onchange=syncInterestControls;   // show the clamped value
syncInterestControls();

// One floating tooltip for [data-tip].float-tip elements, so tips are never clipped by scrolling tables.
(()=>{
  // Every hint uses this one bubble: [data-tip] elements, and ".tip" icons that only carry an aria-label.
  // It lives inside the app (so its styles apply inside LuCI too), is fixed-position (never clipped by a
  // scrolling table) and sits above LuCI's header. Mouse hover, keyboard focus and tap all open it.
  // The bubble stays open while the mouse is over the hint or the bubble (300 ms close delay), so its text can be
  // selected and copied. "[[words|elementId]]" in a hint becomes a "Go to" link to that control.
  const tip=document.createElement("div");
  tip.className="float-tooltip";tip.setAttribute("role","tooltip");tip.hidden=true;
  (document.querySelector(".afq-app") || document.body).append(tip);
  let pinned=null, current=null, closeTimer=null;
  const textOf=el=>el.dataset.tip || el.getAttribute("aria-label") || "";
  const render=text=>{
    const parts=String(text).split(/\[\[([^\]|]+)\|([^\]]+)\]\]/);
    return parts.map((part,i)=>i%3===0?escapeText(part):i%3===1?'<a href="#" class="tip-link" data-goto="'+escapeText(parts[i+1])+'" title="Go to '+escapeText(part)+'">'+escapeText(part)+'</a>':"").join("");
  };
  const showFor=el=>{
    const text=textOf(el);
    if(!text)return;
    const host=el.closest("dialog[open]") || document.querySelector(".afq-app") || document.body;
    if(tip.parentElement!==host)host.append(tip);
    clearTimeout(closeTimer);current=el;
    tip.innerHTML=render(text);tip.hidden=false;
    const r=el.getBoundingClientRect(),w=tip.offsetWidth,h=tip.offsetHeight;
    tip.style.left=Math.max(8,Math.min(r.left+r.width/2-w/2,innerWidth-w-8))+"px";
    tip.style.top=(r.top-h-6>8?r.top-h-6:r.bottom+6)+"px";
  };
  const hide=()=>{tip.hidden=true;current=null;pinned=null;};
  const closeSoon=()=>{clearTimeout(closeTimer);closeTimer=setTimeout(()=>{if(!pinned && !tip.matches(":hover") && !tip.contains(document.activeElement))hide();},300);};
  const target=e=>e.target.closest?.("[data-tip], .tip[aria-label]");
  document.addEventListener("mouseover",e=>{
    if(tip.contains(e.target)){clearTimeout(closeTimer);return;}
    const el=target(e);if(el && !pinned && el!==current)showFor(el);else if(el)clearTimeout(closeTimer);
  });
  document.addEventListener("focusin",e=>{const el=target(e);if(el)showFor(el);});
  document.addEventListener("mouseout",e=>{
    const to=e.relatedTarget;
    if((target(e) || tip.contains(e.target)) && !(to && (tip.contains(to) || (current && current.contains(to)))))closeSoon();
  });
  document.addEventListener("focusout",e=>{if(target(e) && !pinned)closeSoon();});
  // Touch: a tap opens the hint and keeps it open; a tap elsewhere closes it.
  document.addEventListener("pointerup",e=>{
    if(e.pointerType==="mouse" || tip.contains(e.target))return;
    const el=target(e);
    if(el){pinned=el;showFor(el);e.preventDefault();}
    else if(pinned)hide();
  });
  tip.addEventListener("click",e=>{
    const link=e.target.closest(".tip-link");
    if(!link)return;
    e.preventDefault();hide();goToControl(link.dataset.goto);
  });
  addEventListener("scroll",e=>{if(!pinned && !tip.contains(e.target))hide();},true);
  // Switch tab if needed, open a collapsed section, scroll to the control and flash it for 2 seconds.
  window.goToControl=id=>{
    const el=document.getElementById(id);
    if(!el)return;
    const view=el.closest("#monitor,#rules,#library");
    if(view && view.hidden)document.querySelector('[data-view="'+view.id+'"]')?.click();
    for(let d=el.closest("details");d;d=d.parentElement.closest("details"))d.open=true;
    const box=el.matches("input,select,textarea")?(el.closest("label") || el):el;
    setTimeout(()=>{
      box.scrollIntoView({behavior:"smooth",block:"center"});
      box.classList.remove("goto-flash");void box.offsetWidth;box.classList.add("goto-flash");
      setTimeout(()=>box.classList.remove("goto-flash"),2000);
      if(el.matches("input,select,textarea,button"))el.focus({preventScroll:true});
    },60);
  };
})();

// Drag a header to reorder; drag its right edge to resize (saved with the other column settings).
(function(){
  const head=document.getElementById("connectionHead");
  const visibleKeys=()=>statPrefs.order.filter(k=>statPrefs.visible.includes(k));
  head.addEventListener("pointerdown",e=>{
    const handle=e.target.closest("[data-resize]");
    if(!handle)return;
    e.preventDefault();e.stopPropagation();
    const key=handle.dataset.resize, th=handle.closest("th"), startX=e.clientX, startW=th.getBoundingClientRect().width;
    columnDrag="resize";th.draggable=false;document.body.classList.add("resizing-column");
    const move=ev=>{statPrefs.widths[key]=Math.min(COL_MAX,Math.max(colMin(key),Math.round(startW+ev.clientX-startX)));applyColumnWidths(visibleKeys());};
    const up=()=>{window.removeEventListener("pointermove",move);window.removeEventListener("pointerup",up);
      columnDrag=null;document.body.classList.remove("resizing-column");storeStatPrefs();};
    window.addEventListener("pointermove",move);window.addEventListener("pointerup",up);
  });
  head.addEventListener("dblclick",e=>{
    const handle=e.target.closest("[data-resize]");
    if(!handle)return;
    delete autoWidths[handle.dataset.resize];delete statPrefs.widths[handle.dataset.resize];storeStatPrefs();
  });
  head.addEventListener("click",e=>{if(e.target.closest("[data-resize]"))e.stopPropagation();},true);
  let dragged=null;
  const clearMarks=()=>head.querySelectorAll(".drop-before,.drop-after").forEach(th=>th.classList.remove("drop-before","drop-after"));
  head.addEventListener("dragstart",e=>{
    const th=e.target.closest?.("th[data-col]");
    if(!th || columnDrag==="resize"){e.preventDefault();return;}
    dragged=th.dataset.col;columnDrag="move";th.classList.add("dragging");
    e.dataTransfer.effectAllowed="move";e.dataTransfer.setData("text/plain",dragged);
  });
  head.addEventListener("dragover",e=>{
    const th=e.target.closest("th[data-col]");
    if(!dragged || !th)return;
    e.preventDefault();clearMarks();
    if(th.dataset.col===dragged)return;
    const r=th.getBoundingClientRect();
    th.classList.add(e.clientX<r.left+r.width/2?"drop-before":"drop-after");
  });
  head.addEventListener("drop",e=>{
    const th=e.target.closest("th[data-col]");
    if(!dragged || !th || th.dataset.col===dragged)return;
    e.preventDefault();
    const r=th.getBoundingClientRect(), after=e.clientX>=r.left+r.width/2;
    const order=statPrefs.order.filter(k=>k!==dragged);
    order.splice(order.indexOf(th.dataset.col)+(after?1:0),0,dragged);
    statPrefs.order=order;
  });
  head.addEventListener("dragend",()=>{
    clearMarks();head.querySelector(".dragging")?.classList.remove("dragging");
    dragged=null;columnDrag=null;storeStatPrefs();
  });
  document.getElementById("resetColumns").onclick=()=>{
    statPrefs.order=Object.keys(statLabels);statPrefs.widths={};for(const k of Object.keys(autoWidths))delete autoWidths[k];storeStatPrefs();
  };
})();
