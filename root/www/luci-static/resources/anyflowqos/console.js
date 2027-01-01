"use strict";
// Single navigation layout for both themes.
(()=>{
  const root=document.querySelector(".afq-app");
  const header=root?.querySelector(":scope>header"), tabs=root?.querySelector("nav[aria-label=Dashboard]");
  if(!root || !header || !tabs)return;
  // Console's stylesheet next to style.css (overview.js adds it too; this covers a page opened without it).
  function ensureCss(){
    if(document.getElementById("afqConsoleCss"))return;
    const base=document.querySelector('link[href*="anyflowqos/style.css"],link[href="style.css"],link[href^="style.css?"]');
    const link=document.createElement("link");
    link.id="afqConsoleCss";link.rel="stylesheet";
    link.href=base?base.href.replace("style.css","console.css"):"console.css";
    (base?.parentNode || document.head).appendChild(link);
  }

  // Side list. Tabs are the page's own buttons: one click on the copy clicks the real one, so view switching,
  // "viewchange" listeners and links that open a tab keep working in both looks.
  const side=document.createElement("aside");
  side.className="afq-side";side.setAttribute("aria-label","AnyFlowQoS sections");
  // 0.9.64.91: brand as in the mock: the logo (a mint square with a wave that flows sideways) beside "AnyFlowQoS" and
  // "ROUTER CONSOLE". Click the logo to stop or start the wave; saved in this browser ("afq-logo-anim"). The wave is
  // off by default for people whose system asks for reduced motion.
  const ANIM="afq-logo-anim";
  const brand=document.createElement("div");brand.className="afq-brand";
  const logo=document.createElement("button");logo.type="button";logo.className="afq-logo";
  logo.innerHTML='<svg viewBox="1 0 21 24" aria-hidden="true"><path class="afq-wave" d="M-18 12 q4.5 -9 9 0 t9 0 t9 0 t9 0 t9 0 t9 0 t9 0"/></svg>';
  const names=document.createElement("div");names.className="afq-brand-t";
  names.innerHTML='<b>AnyFlowQoS</b><small>Router console</small>';
  brand.append(logo,names);side.append(brand);
  const animOn=()=>{let v=null;try{v=localStorage.getItem(ANIM);}catch{}return v?v==="on":!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;};
  function setAnim(on){
    logo.classList.toggle("afq-flowing",on);
    logo.setAttribute("aria-pressed",String(on));
    logo.setAttribute("aria-label",on?"AnyFlowQoS logo: stop the animation":"AnyFlowQoS logo: start the animation");
    logo.title=on?"Click to stop the animation":"Click to start the animation";
  }
  logo.onclick=()=>{const on=!logo.classList.contains("afq-flowing");try{localStorage.setItem(ANIM,on?"on":"off");}catch{}setAnim(on);};
  setAnim(animOn());
  const pill=document.createElement("span");
  pill.className="afq-fs";pill.setAttribute("role","status");pill.setAttribute("aria-live","polite");
  pill.innerHTML='<i class="afq-fs-dot" aria-hidden="true"></i><span>Checking…</span>';
  side.append(pill);
  const analyze=document.getElementById("analyze");
  const anl=document.createElement("button");
  anl.type="button";anl.className="afq-side-analyze";anl.textContent="+ Analyze flow";
  anl.onclick=()=>analyze?.click();
  side.append(anl);
  // 0.9.64.81: QoS settings and Flow groups are two side links on the page's one QoS settings tab ("rules"); the
  // Console look shows one part at a time (part = "settings" | "groups"). Device groups opens the page's own dialog.
  const groups=[["Live",["monitor"]],["Set up",["rules","groups","devices","library","dpi"]],["System",["hardware","health"]]];
  const rules=document.getElementById("rules");
  let part="settings";
  // 0.9.64.89: Device groups is a third part of the same tab in this look (console-devices.js); Classic keeps the dialog.
  const SIDE={rules:["rules","QoS settings"],groups:["rules","Flow groups"],devices:["rules","Device groups"]};
  const partOf=v=>v==="groups" || v==="devices"?v:"settings";
  const links={};
  for(const [title,views] of groups){
    const h=document.createElement("small");h.className="afq-side-group";h.textContent=title;side.append(h);
    for(const v of views){
      const [view,label]=SIDE[v] || [v,null];
      const real=view?tabs.querySelector('[data-view="'+view+'"]'):document.getElementById("manageDevices");
      if(!real)continue;
      const b=document.createElement("button");
      b.type="button";b.className="afq-side-link";b.dataset.side=v;
      // 0.9.64.98: the copy shows only what the real tab shows (Health's ⚠ comes and goes); before, it kept the text the
      // tab had when the page loaded, so a cleared ⚠ stayed here.
      const shown=()=>[...real.childNodes].filter(n=>!(n.nodeType===1 && n.hidden)).map(n=>n.textContent).join("").trim();
      b.textContent=label || shown();
      if(!label)new MutationObserver(()=>{const t=shown();if(b.textContent!==t)b.textContent=t;}).observe(real,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:["hidden"]});
      // Device groups: the page's own dialog, opened over Flow groups (where groups pick their devices).
      b.onclick=view?()=>{if(view==="rules")setPart(partOf(v));real.click();window.scrollTo?.(0,0);}:
        ()=>{setPart("groups");tabs.querySelector('[data-view="rules"]')?.click();real.click();};
      side.append(b);links[v]=[b,real,h];
    }
  }
  const foot=document.createElement("div");foot.className="afq-side-foot";
  // LuCI appends asset revisions to the package version for cache invalidation.
  const build=new URL(document.currentScript?.src || document.baseURI).searchParams.get("v") || "";
  const release=build.replace(/-[0-9a-f]{12}$/, "");
  const ver=document.createElement("span");ver.className="afq-side-ver";
  ver.textContent=release?"AnyFlowQoS "+release:"";
  if(build!==release)ver.title=build;
  foot.append(ver);
  side.append(foot);
  // 0.9.64.91: the network owner data credit (the page's own footer, required by the data's CC BY 4.0 license) sits at
  // the bottom of this side list in the Console look, so every page still shows it; Classic keeps it under the page.
  const credit=root.querySelector(":scope>main>footer, :scope>footer"), creditHome=document.createComment("afq-credit");
  credit?.before(creditHome);
  const placeCredit=on=>{if(!credit)return;if(on)foot.append(credit);else creditHome.after(credit);};
  root.prepend(side);

  // Keep the copies in step with the real tabs (current page, Health shown only once the router reports it).
  function syncTabs(){
    for(const [v,[b,real]] of Object.entries(links)){
      b.hidden=real.hidden;
      const here=real.getAttribute("aria-current")==="page" && (real.dataset.view!=="rules" || partOf(v)===part);
      if(here)b.setAttribute("aria-current","page");else b.removeAttribute("aria-current");
    }
    for(const h of side.querySelectorAll(".afq-side-group")){
      let n=h.nextElementSibling,any=false;
      for(;n && n.classList.contains("afq-side-link");n=n.nextElementSibling)if(!n.hidden)any=true;
      h.hidden=!any;
    }
  }
  // Which part each piece of the QoS settings tab belongs to: from the "4 Flow groups" heading on is Flow groups; the
  // save status lines show in both; everything else is QoS settings.
  const groupsHead=document.createElement("div");
  groupsHead.className="heading afq-part-groups";
  // 0.9.64.88: the mock's one-line lead; how saving works and what Match on does are in its "?" hint.
  groupsHead.innerHTML='<div><h1>Flow groups</h1><p>Each group sends its saved flows to one queue. Click a column to sort, or the funnel to filter. <span class="tip float-tip" tabindex="0" role="note" aria-label="Flow groups help" data-tip="Queue and Turns shaping on wait for Save in the bar at the bottom. Add flow group, Rename, Delete and Match on save with their own dialog&#39;s button. Flow groups match on all devices by default; to limit a group to some devices, make a device group under Device groups, then pick it under Match on. The funnels only hide rows on this page.">?</span></p></div>';
  if(rules){
    const list=rules.querySelector(":scope>.group-list");
    let inGroups=false;
    for(const el of [...rules.children]){
      if(el.matches(".policy-step") && el.nextElementSibling===list)inGroups=true;
      if(el.id==="routerSync" || el.id==="policyFeedback")continue;
      el.classList.add(inGroups?"afq-part-groups":"afq-part-settings");
    }
    rules.prepend(groupsHead);
  }
  // Shown only in the Console look's Flow groups part, also when console.css is not loaded (a Classic-only browser).
  const showGroupsHead=()=>{groupsHead.style.display=root.classList.contains("afq-console") && part==="groups"?"":"none";};
  function setPart(p){
    part=p;showGroupsHead();
    if(rules)rules.dataset.afqPart=p;
    syncTabs();
    if(p==="devices")window.afqConsoleDevices?.shown();
  }
  // Links on the page that jump to a control (go-to links, hints, "Shaping settings") open the part that holds it.
  const goTo=window.goToControl;
  if(typeof goTo==="function")window.goToControl=id=>{
    // 0.9.64.89: "Manage device groups" links open the Device groups page in this look.
    if(id==="manageDevices" && root.classList.contains("afq-console") && links.devices){links.devices[0].click();return;}
    const el=document.getElementById(id);
    if(el && rules?.contains(el))setPart(el.closest(".afq-part-groups")?"groups":"settings");
    return goTo(id);
  };
  document.addEventListener("click",e=>{if(e.target.closest?.("[data-goto-line],[data-goto-shaping]"))setPart("settings");},true);
  setPart("settings");
  new MutationObserver(syncTabs).observe(tabs,{subtree:true,attributes:true,attributeFilter:["hidden","aria-current"]});
  syncTabs();

  // FlowSense state, from the same router status the page reads (window.AFQ_STATUS, every 2 s):
  // green = shaping (active, holding, always), amber = idle (watching), red = not shaping at all, grey = unknown.
  function state(){
    const st=window.AFQ_STATUS, cfg=st?.configured;
    if(!AFQ.router)return ["grey","Simulated network","The page is not connected to a router."];
    if(!st || Date.now()-(window.AFQ_STATUS_AT || 0)>15000)return ["grey","Checking…","Waiting for the router's status."];
    if(cfg?.mode==="off")return ["red","AnyFlowQoS off","Nothing runs on the router. Choose Active at the top to shape."];
    if(cfg?.mode==="monitor")return ["red","Monitor only · not shaping","Connections and history only. Choose Active at the top to shape."];
    if(st.conflict?.length)return ["red","Not shaping: other QoS","The router found another QoS running, so AnyFlowQoS is not shaping."];
    if(!st.enabled)return ["red","Shaping is off","QoS is unticked in QoS settings."];
    if(cfg?.when==="always")return ["green","Always shaping","Your shaping rates apply all the time."];
    const rec=st.recognizer?.shaping;
    if(typeof rec?.on!=="boolean")return ["grey","FlowSense","Waiting for FlowSense."];
    if(!rec.on)return ["amber","FlowSense idle","Not shaping right now: FlowSense is watching for traffic that starts shaping."];
    const hold=/^holding (\d+)/.exec(rec.reason || "");
    return hold?["green","FlowSense holding · "+hold[1]+" s left","Still shaping: shaping stays on for the hold time after the last trigger."]:
      ["green","FlowSense active","Shaping now: traffic that starts shaping is running."];
  }
  let last="";
  function paint(){
    const [color,text,hint]=state(), key=color+text;
    if(key===last)return;
    last=key;
    pill.dataset.state=color;pill.title=hint;
    pill.lastElementChild.textContent=text;
  }
  setInterval(paint,1000);paint();

  // 0.9.64.82 Console wording, as in the mock: long notes are tucked into a "?" hint (or a hover hint on a short line),
  // and a few filters move into one row. Nothing is removed: the page's own text stays in place for Classic, and the
  // hints read it live, so a note the page rewrites (rate help, history source) stays current. Built the first time
  // the Console look is shown, so Classic-only browsers never get these extra elements.
  const HINTS=[
    // [notes that become the hint, where the "?" goes, hint name]
    [["#historyNote"],"#monitor .chart .sectionhead h2","history help"],
    // 0.9.64.87: how saving works in this look (the page's own note describes Classic, which saves most switches as clicked).
    [[],"#rules>.heading.afq-part-settings .afq-c-short","how settings are applied","In this look every setting waits for Save: a changed row gets an amber edge, and the bar at the bottom lists what is not saved yet. Save to router saves all of it; Discard puts it all back. Only the Off / Monitor only / Active switch at the top applies right away. Add, Rename and Delete flow group, Match on and Manage device groups save with their own dialog's button. Saving… stays visible while the router saves your changes."],
    [["#laneHelp"],"#hybridLanes>.lanes-title","lane sizes help"],
    [["#rateHelp","#wanEditor .rate-control>fieldset>.rate-choice-note"],"#afqRateRow .afq-l>b|#wanEditor .rate-control>fieldset>legend","rate control help"]
  ];
  const SHORT=[
    // [long line, short line shown instead (the long one is its hover hint)]
    ["#rules>.heading.afq-part-settings p","Changes wait for Save in the bar at the bottom. Only Off / Monitor only / Active at the top applies right away."],
    ["#lineSpeed>p","Best wired speed test · for reference only"],
    ["#engineChoice>label:nth-of-type(1) small","One smart queue · best for most"],
    ["#engineChoice>label:nth-of-type(2) small","Least CPU · weaker routers"],
    ["#engineChoice>label:nth-of-type(3) small","HFSC Games + Voice lanes"],
    ["#engineChoice>label:nth-of-type(4) small","Pick a queue per lane"],
    ["#wanEditor .rate-control>fieldset>label:nth-of-type(1) small","Same limits all the time"],
    ["#wanEditor .rate-control>fieldset>label:nth-of-type(2) small","Follows your line between Min and Max"]
  ];
  const HIDE=["#rules>.save-notes","#engineChoice>.rate-choice-note"];   // emptied by the hints above
  // 0.9.64.85: the Console look has one Save bar instead of the per-card Apply buttons, so its hints say so.
  const consoleWords=t=>t.replace(/(select |use )?Apply shaping changes( below)?/g,"Save in the bar at the bottom").replace(/Apply detection settings/g,"Save in the bar at the bottom");
  const clean=el=>el.textContent.replace(/\s+/g," ").trim();
  let worded=false;
  function word(){
    if(worded)return;
    worded=true;
    HIDE.forEach(sel=>root.querySelector(sel)?.classList.add("afq-c-long"));
    for(const [sel,text] of SHORT){
      const long=root.querySelector(sel);
      if(!long)continue;
      const short=document.createElement(long.tagName==="P"?"p":"small");
      short.className=(long.className+" afq-c-add afq-c-short float-tip").trim();short.tabIndex=0;short.textContent=text;
      const sync=()=>{short.dataset.tip=clean(long);};
      new MutationObserver(sync).observe(long,{childList:true,characterData:true,subtree:true});
      sync();long.classList.add("afq-c-long");long.after(short);
    }
    for(const [from,at,name,fixed] of HINTS){
      const notes=from.flatMap(s=>[...root.querySelectorAll(s)]), host=at.split("|").map(s=>root.querySelector(s)).find(Boolean);
      if((!notes.length && !fixed) || !host)continue;
      const tip=document.createElement("span");
      tip.className="tip float-tip afq-c-add";tip.tabIndex=0;tip.setAttribute("role","note");tip.setAttribute("aria-label",name);tip.textContent="?";
      const sync=()=>{tip.dataset.tip=fixed || consoleWords(notes.map(clean).filter(Boolean).join(" "));tip.hidden=!tip.dataset.tip;};
      notes.forEach(n=>{n.classList.add("afq-c-long");new MutationObserver(sync).observe(n,{childList:true,characterData:true,subtree:true});});
      sync();host.append(" ",tip);
    }
  }
  // Connections: Network, Device, View and How found sit in the filter row (like the mock) instead of the title line.
  const routerControls=document.getElementById("routerControls"), filterRow=root.querySelector("#monitor .connections .connection-filters");
  const homeMark=document.createComment("routerControls");
  routerControls?.before(homeMark);
  function placeFilters(consoleLook){
    if(!routerControls || !filterRow)return;
    if(consoleLook)(filterRow.querySelector(".conn-search") || filterRow.firstChild)?.after(routerControls);
    else homeMark.after(routerControls);
  }
  // The save pill (bottom right) is added to <body>, outside the page, so LuCI showed it unstyled: keep it in the page.
  const keepPill=()=>{const p=document.getElementById("saveIndicator");if(p && p.parentElement!==root)root.append(p);};
  new MutationObserver(keepPill).observe(document.body,{childList:true});keepPill();

  // 0.9.64.82: LuCI themes put the page in a centered box (Bootstrap about 1140 px wide). The Console look uses the
  // whole window beside LuCI's own side menu (Argon and similar), like the mock, so wide tables fit.
  function fit(){
    root.style.removeProperty("width");root.style.removeProperty("margin-left");root.style.removeProperty("max-width");
    if(!root.classList.contains("afq-console"))return;
    const home=root.parentElement?.getBoundingClientRect();
    if(!home || !home.width)return;
    const viewport=document.documentElement.clientWidth, gutter=12;
    let left=0;
    const menu=document.querySelector("#mainmenu, .main-left, aside.sidebar, .sidebar");
    if(menu && !root.contains(menu)){
      const r=menu.getBoundingClientRect();
      // Only a menu down the left side (Argon and similar), never a menu bar along the top.
      if(r.width>0 && r.height>r.width && r.left<50 && r.right<viewport/2)left=r.right;
    }
    const width=viewport-left-2*gutter;
    if(width<=home.width+1)return;
    root.style.maxWidth="none";
    root.style.width=width+"px";
    root.style.marginLeft=(left+gutter-home.left)+"px";
  }
  window.addEventListener("resize",fit);
  // 0.9.64.92: the side list stays in view while the page scrolls (like the mock). It sticks just below a theme's own
  // top bar when that bar stays on screen too (LuCI's stock Bootstrap header is sticky; Argon and others may be fixed).
  function stickTop(){
    let top=0;
    for(const el of document.querySelectorAll("body>header, body>.header, header.navbar, #header, .main-header, .navbar-fixed-top")){
      if(root.contains(el))continue;
      const cs=getComputedStyle(el), r=el.getBoundingClientRect();
      if((cs.position==="sticky" || cs.position==="fixed") && r.height>0 && r.height<200 && r.top<=1)top=Math.max(top,Math.round(r.bottom));
    }
    root.style.setProperty("--afq-stick-top",top+"px");
    stickTopPx=top;fitSide();
  }
  // 0.9.64.93: the side list is only as tall as its contents (a full-window-tall list made short pages scroll and took
  // the logo with them), capped at the space left in the window: near the bottom of the page the app's box ends above
  // the window's bottom (LuCI's footer is below it), and a list taller than that would be pushed up, logo first.
  // Capped, it scrolls on its own instead, so the logo and the links stay put.
  let stickTopPx=0;
  function fitSide(){
    if(!root.classList.contains("afq-console") || getComputedStyle(side).position!=="sticky"){side.style.maxHeight="";return;}
    const r=root.getBoundingClientRect(), cs=getComputedStyle(root);
    const boxBottom=r.bottom-parseFloat(cs.paddingBottom||0)-parseFloat(cs.borderBottomWidth||0);
    const top=Math.max(stickTopPx, side.getBoundingClientRect().top);
    const h=Math.max(160, Math.floor(Math.min(window.innerHeight, boxBottom)-top));
    if(side.style.maxHeight!==h+"px")side.style.maxHeight=h+"px";
  }
  window.addEventListener("scroll",fitSide,{passive:true});
  if(window.ResizeObserver)new ResizeObserver(()=>requestAnimationFrame(fitSide)).observe(root);
  window.addEventListener("resize",stickTop);
  setTimeout(stickTop,0);setTimeout(stickTop,1500);
  if(window.ResizeObserver && root.parentElement)new ResizeObserver(fit).observe(root.parentElement);
  ensureCss();
  root.classList.add("afq-console");
  window.afqConsoleQos?.place(true);
  window.afqConsoleGroups?.place(true);
  window.afqConsoleDevices?.place(true);
  window.afqConsoleLibrary?.place(true);
  word();
  placeFilters(true);
  placeCredit(true);
  showGroupsHead();
  // Native controls forward choices to the same draft, validation and apply logic.
  // Only watch the specific segmented controls, never the monitor or its traffic rows.
  function installLuciForms(){
    const theme=root.querySelector("#afqThemeWrap");
    if(!theme)return;
    const make=(tag,cls)=>{const el=document.createElement(tag);el.className=cls;return el};
    // One LuCI layout. Preserve the independent browser theme preference.
    root.dataset.luciLayout="compact";
    try{localStorage.removeItem("afq-luci-layout")}catch{}
    const bindings=[];
    function controls(group,radio){
      const buttons=[...group.querySelectorAll(":scope>button")];
      if(!buttons.length)return;
      const name=group.getAttribute("aria-label")||"When to shape";
      const field=make(radio?"span":"select","afq-luci-control");
      field.setAttribute("aria-label",name);
      if(radio)field.setAttribute("role","group");
      const inputs=buttons.map((button,i)=>{
        const text=button.textContent.trim();
        if(!radio){
          const option=new Option(text,String(i));
          option.title=button.dataset.tip||"";
          field.add(option);return option;
        }
        const label=document.createElement("label"),input=document.createElement("input");
        input.type="radio";input.name="afq-luci-"+bindings.length;
        input.onclick=()=>button.click();
        label.append(input," "+text);field.append(label);return input;
      });
      if(!radio)field.onchange=()=>buttons[field.selectedIndex]?.click();
      if(group.id==="afqMode"){
        const caption=make("small","afq-mode-caption");
        caption.textContent="Traffic control";
        group.before(caption);
        group.setAttribute("aria-label",caption.textContent);
        const label=make("label","afq-luci-layout");
        label.append("Mode ",field);
        group.after(label);
        const loading=new Option("Loading…","");loading.disabled=true;loading.hidden=true;field.add(loading);
      }else group.after(field);
      group.classList.add("afq-luci-original");
      function sync(){
        const current=buttons.findIndex(b=>b.getAttribute("aria-checked")==="true");
        inputs.forEach((el,i)=>{
          if(radio&&el.checked!==(i===current))el.checked=i===current;
          if(el.disabled!==buttons[i].disabled)el.disabled=buttons[i].disabled;
        });
        if(!radio){
          const pending=group.id==="afqMode"&&current<0;
          const index=pending?buttons.length:current;
          if(field.selectedIndex!==index)field.selectedIndex=index;
          field.disabled=pending||buttons.every(b=>b.disabled);
        }
        field.title=group.title||"";
        field.hidden=group.hidden;
      }
      bindings.push({group,field,sync,watch:new MutationObserver(sync)});
    }
    for(const group of root.querySelectorAll("#afqMode,#whenSeg,#rules .afq-cseg,#dpi .afq-cseg")){
      controls(group,group.id==="whenSeg"||!!group.closest("#turnOn"));
    }
    let enabled;
    function update(){
      const luci=!root.classList.contains("afq-own");
      const topNav=luci||root.classList.contains("afq-minimal");
      if(topNav&&foot.parentElement!==root)root.append(foot);
      if(!topNav&&foot.parentElement!==side)side.append(foot);
      if(enabled===luci)return;
      enabled=luci;
      
      for(const {group,field,sync,watch} of bindings){
        watch.disconnect();
        if(luci){
          sync();
          watch.observe(group,{attributes:true,subtree:true,attributeFilter:["aria-checked","disabled","hidden","title"]});
        }else field.hidden=true;
      }
      fit();stickTop();
    }
    new MutationObserver(update).observe(root,{attributes:true,attributeFilter:["class"]});
    update();
  }
  installLuciForms();

  fit();
  stickTop();
})();

// Run after activity-panel has attached the section selectors.
;(()=>{
 const root=document.querySelector(".afq-app.afq-console");
 if(!root)return;
 const find=s=>root.querySelector(s);
 function setup(){
   const rules=find("#rules"),nav=find("#rules .afq-sections"),rates=find(".afq-speeds");
   if(!nav||!rates)return false;
   const el=(name,text,cls="lc-only")=>{
     const n=document.createElement(name);n.className=cls;n.textContent=text;
     if(name==="button")n.type="button";
     return n;
   };
   const [general,shaping]=nav.children;
   const first=find("#turnOn"),when=find("#whenCard"),priority=find(".afq-priority");
   const mode=find("#afqModeWrap"),home=mode.parentElement;
   const links=[...root.querySelectorAll(".afq-side-link")];
   const heading=el("h2","WAN shaping");
   const operating=el("div","","lc-only lc-operating");
   first.prepend(heading,operating);
   const modeName=mode.querySelector(".afq-luci-layout").firstChild;
   const titles=[];
   const title=(node,text)=>{
     const old=[...node.childNodes].find(n=>n.nodeType===3&&n.textContent.trim());
     if(!old)return;
     titles.push([old,old.nodeValue,text]);
   };
   title(first.querySelector(".policy-step"),"Traffic handling");
   title(when.querySelector(".policy-step"),"Start shaping");
   title(when.querySelector(".afq-l:has(+ .afq-r #shapeHold) b"),"Keep shaping for");
   when.prepend(el("h2","When to shape"));
   for(const [id,name,caption] of [["shape_down","Download"],["shape_up","Upload"],["auto","Auto-prioritize","Games and calls"],["autoShapeOn","Start FlowSense","Allow auto-prioritized traffic to start shaping"],["bulkDetect","Bulk detection","Detect bulk transfers"]]){
     const input=find("#"+id),row=input.closest(".afq-row");
     title(row.querySelector(".afq-l b"),name);
     if(caption){
       const label=el("label",caption);
       label.htmlFor=id;row.querySelector(".afq-r").append(label);
       row.classList.add("lc-choice");
     }
   }
   const tag=first.querySelector(".afq-luci-control label:last-child");
   if(tag)tag.lastChild.textContent=" Tag traffic only";
   const ref=el("button","Line speed reference","lc-only lc-reference");
   ref.setAttribute("aria-controls","speedRef");
   function line(open){ref.setAttribute("aria-expanded",String(open));}
   line(false);ref.onclick=()=>line(ref.getAttribute("aria-expanded")!=="true");
   find("#speedRef").before(ref);
   const go=window.goToControl;
   if(go)window.goToControl=id=>{
     if(find("#speedRef").contains(document.getElementById(id)))line(true);
     return go(id);
   };
   document.addEventListener("click",e=>{if(e.target.closest?.("[data-goto-line]"))line(true)},true);
   const autoTab=el("button","Automatic priority");
   nav.append(autoTab);
   autoTab.onclick=()=>{
     general.click();
     for(const node of [first,rates,when])node.setAttribute("data-section-away","");
     general.setAttribute("aria-pressed","false");
     find("#autoAdvanced").open=true;
   };
   const help=el("div","","lc-foot cbi-page-actions");
   const status=el("span","","lc-save-status");
   status.setAttribute("role","status");
   help.append(status);
   const pill=find(".afq-fs"),analyze=find(".afq-side-analyze");
   const anchor=document.createComment("Sidebar actions");
   pill.before(anchor);
   const titleBlock=el("div","","lc-title");
   const actions=el("div","","lc-title-actions");
   titleBlock.append(el("span","AnyFlowQoS",""),actions);
   root.querySelector(":scope > header").prepend(titleBlock);
   const bar=find(".afq-savebar");
   if(bar){
     const actions=[[".primary","Save & Apply","apply"],["button:not(.primary)","Reset","reset"]].map(([selector,label,kind])=>{
       const target=bar.querySelector(selector);
       const action=el("button",label,"cbi-button cbi-button-"+kind);
       action.onclick=()=>target.click();
       help.append(action);
       return {target,action};
     });
     const reflect=()=>{
       const pending=bar.dataset.pending||"";
       const message=bar.hidden?"":bar.querySelector(".afq-bartxt").textContent;
       const text=pending&&!message.includes(pending)?message+"\n"+pending:message;
       if(status.textContent!==text)status.textContent=text;
       for(const {target,action} of actions){
         const disabled=bar.hidden||target.hidden||target.disabled;
         if(action.disabled!==disabled)action.disabled=disabled;
       }
     };
     new MutationObserver(reflect).observe(bar,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:["hidden","disabled","data-pending"]});
     reflect();
     root.append(help);
   }

      // Keep the native LuCI select bound to the original immediate mode switch.
   const control=mode.querySelector("select.afq-luci-control");
   const activeIndex=[...mode.querySelectorAll("#afqMode>button")].findIndex(b=>b.dataset.mode==="active");
   const activeOption=control.options[activeIndex];
   const oldTitle=activeOption.title, oldName=control.getAttribute("aria-label");
   const hint=el("small","","lc-control-help");
   hint.id="lcControlHelp";hint.setAttribute("role","status");operating.append(hint);
   function modeHint(){
     const value=find("#afqMode [aria-checked=true]")?.dataset.mode;
     const when=window.AFQ_STATUS?.configured?.when??window.routerGlobal?.when;
     const description=value==="off"?"Stops monitoring, tagging and shaping. Your settings are kept.":
       value==="monitor"?"Shows traffic without tagging or shaping it.":
       value!=="active"?"":when==="mark"?"Tags traffic without shaping it.":
       when==="active"?"FlowSense starts shaping when matching traffic appears.":
       when==="always"?"WAN shaping stays on.":"Uses your saved traffic handling and shaping settings.";
     const text="Applies immediately. "+description;
     if(hint.textContent!==text)hint.textContent=text;
   }
   new MutationObserver(modeHint).observe(find("#afqMode"),{subtree:true,attributes:true,attributeFilter:["aria-checked"]});
   document.addEventListener("routerstatus",()=>{if(root.classList.contains("lc-general"))modeHint()});

   // The existing radio group still owns validation, saved drafts and engine changes.
   const engines=find("#engineChoice"), engineRow=el("div","","lc-engine-row");
   const engineMenu=el("select","",""), engineDescription=el("small","","");
   const engineLabel=el("label","Engine","");
   engineLabel.htmlFor=engineMenu.id="lcEngine";
   engineDescription.id="lcEngineDescription";
   engineMenu.setAttribute("aria-describedby",engineDescription.id);
   engineRow.append(engineLabel,engineMenu,engineDescription);
   engines.before(engineRow);
   const picks=[...engines.querySelectorAll('input[name="enginePick"]')];
   for(const pick of picks){
     const label=pick.closest("label");
     engineMenu.add(new Option(label.querySelector("strong")?.textContent.trim()||pick.value,pick.value));
   }
   function syncChoice(){
     const selected=picks.find(p=>p.checked);
     if(!selected)return;
     engineMenu.value=selected.value;
     picks.forEach((p,i)=>engineMenu.options[i].disabled=p.disabled);
     engineMenu.disabled=engines.disabled||picks.every(p=>p.disabled);
     const label=selected.closest("label");
     const desc=label.querySelector(".afq-c-short")||label.querySelector("small");
     engineDescription.textContent=desc?.textContent.trim()||"";
     engineDescription.title=desc?.dataset.tip||"";
   }
   engineMenu.syncChoice=syncChoice;
   engineMenu.oninput=e=>e.stopPropagation();
   engineMenu.onchange=e=>{
     e.stopPropagation();
     const selected=picks.find(p=>p.value===engineMenu.value);
     if(selected&&!selected.disabled&&!selected.checked)selected.click();
     syncChoice();
   };
   engines.addEventListener("change",syncChoice);
   new MutationObserver(syncChoice).observe(engines,{subtree:true,attributes:true,attributeFilter:["disabled"]});
   function updateCompact(compact,on){
     modeName.nodeValue=compact?"Traffic control ":"Mode ";
     control.setAttribute("aria-label",compact?"Traffic control":oldName);
     const optionLabel=compact?"Apply saved rules":"Active";if(activeOption.textContent!==optionLabel)activeOption.textContent=optionLabel;
     activeOption.title=compact?"Use your saved traffic handling and shaping settings.":oldTitle;
     if(on)control.setAttribute("aria-describedby",hint.id);
     else control.removeAttribute("aria-describedby");
     if(compact){modeHint();syncChoice()}
   }


   // Keep a single set of live controls. Restore their exact slots on theme change.
   const down=find("#shape_down").closest(".afq-row"),up=find("#shape_up").closest(".afq-row");
   const pair=el("div","","am-pair"),pairFields=el("div","","am-fields");
   pair.append(el("b","Shaping rates",""),pairFields,el("small","Mbps · Used when WAN shaping is active.",""));
   const startRate=document.createComment("Download"),endRate=document.createComment("Upload");
   down.before(startRate);up.before(endRate);
   const extra=el("button","Advanced settings ›","am-extra");
   extra.onclick=()=>autoTab.click();
   priority.querySelector("h2").append(extra);
   const shapeLabel=el("div","When to shape","am-heading");
   when.prepend(shapeLabel);
   const headings=[],minimalNames=new Map(),mark=find(".afq-logo"),logoHome=mark.parentElement;
   for(const [query,short] of [["#whenCard .policy-step","WAN shaping"],["#whenCard .afq-l:has(+ .afq-r #shapeHold) b","Hold time"],["#whenCard .afq-l:has(#shapeTriggers) b","Shaping triggers"],["#savedRecognition .afq-l:has(+ .afq-r #rsHostname) b","Hostname recognition"],["#savedRecognition .afq-l:has(+ .afq-r #hostnameMemory) b","Remember hostnames"]]){
     const node=[...(find(query)?.childNodes||[])].find(n=>n.nodeType===3&&n.textContent.trim());
     if(node){minimalNames.set(node,short);headings.push([node,node.nodeValue,short])}
   }
   const descriptions=[];
   for(const [key,summary] of [["rsHostname","Use visible TLS names and recent DNS replies."],["hostnameMemory","Reuse confirmed matches on reconnect."],["fpRow","Inspect the start of new connections."]]){
     const sub=find("#"+key)?.closest(".afq-row")?.querySelector(".afq-l>.afq-sub");
     if(!sub)continue;
     const detail=el("details","","am-more"),head=el("summary",summary,"");
     const place=document.createComment("Full description");
     sub.before(place);detail.append(head);
     descriptions.push([sub,place,detail]);
   }
   const afterHold=el("small","Wait after the last trigger ends.","am-tip");
   find("#shapeHold").closest(".afq-row").append(afterHold);
   const startTip=el("small","","am-tip");
   when.querySelector(".policy-step").append(startTip);
   function triggerText(){
     const next=find('[data-when=always]').getAttribute('aria-checked')==='true'?'Shape traffic continuously.':'Start when a matching flow is active.';
     if(startTip.textContent!==next)startTip.textContent=next;
   }
   new MutationObserver(triggerText).observe(find("#whenSeg"),{subtree:true,attributes:true,attributeFilter:["aria-checked"]});
   triggerText();
   // Add short explanations only while Minimal is selected. Preserve native labels,
   // save handlers, disabled states and original DOM order when switching themes.
   const formChanges=[];
   function annotate(input,host,text,inline=false){
     if(!input||!host)return;
     const note=el("small",text,"mf-note");
     note.id="mf-"+input.id;
     const initial=input.getAttribute("aria-describedby");
     const label=input.closest("label");
     const tip=label?.nextElementSibling?.matches(".tip")?label.nextElementSibling:null;
     const wrap=inline?el("span","","mf-line"):null;
     const anchor=inline?document.createComment(input.id):null;
     formChanges.push(enabled=>{
       if(enabled){
         if(wrap){
           label.before(anchor,wrap);wrap.append(label,note);
           if(tip)note.append(" ",tip);
         }else host.append(note);
         input.setAttribute("aria-describedby",[initial,note.id].filter(Boolean).join(" "));
       }else{
         if(wrap){
           anchor.replaceWith(label);
           if(tip)label.after(tip);
           wrap.remove();
         }
         note.remove();
         if(initial===null)input.removeAttribute("aria-describedby");
         else input.setAttribute("aria-describedby",initial);
       }
     });
   }
   for(const [id,text] of Object.entries({
     healthOn:"Collect router readings and track problems.",
     healthEvery:"Shorter intervals catch shorter CPU spikes.",
     healthKeep:"A reboot clears the problem history.",
     dpClient:"Close unrelated apps and pause downloads and updates.",
     dpDiscovery:"Start recording before the app connects.",
     dpRecordBrain:"Choose how to identify the recorded traffic.",
     dpRecordSeconds:"The timer starts when you select Record.",
     lanCpuPort:"Choose the interface receiving traffic.",
     lanCpuMode:"Choose how to assign receive CPUs."
   })){
     const input=find("#"+id);
     annotate(input,input?.closest("label"),text,true);
   }
   for(const [id,text] of Object.entries({
     cqSched:"Controls how lanes share bandwidth.",
     cqLow:"Queue for games and voice calls.",
     cqRest:"Queue for the remaining lanes."
   })){
     const input=find("#"+id);
     annotate(input,input?.closest(".afq-row"),text);
   }
   const follow=find("#rsRecognize");
   const followRow=follow?.closest(".afq-row");
   const caption=followRow?.querySelector(".afq-l b")?.firstChild;
   if(caption?.nodeType===3){
     const original=caption.nodeValue;
     formChanges.push(enabled=>caption.nodeValue=enabled?"Follow saved flows ":original);
     annotate(follow,followRow,"Keep matching when the server changes.");
   }
   const resume=find("#dpResumeRow"),everyday=find("#dpEverydayCard .dp-fields");
   if(resume&&everyday){
     const marker=document.createComment("Start with router");
     const row=el("div","","mf-line mf-resume");
     const note=el("small","Start recognition when the router boots.","mf-note");
     formChanges.push(enabled=>{
       if(enabled){resume.before(marker);row.append(resume,note);everyday.after(row)}
       else{marker.replaceWith(resume);row.remove()}
     });
   }
   const healthSettings=find("#health .health-switch");
   const healthTitle=el("span","Monitoring settings","mf-heading");
   healthTitle.append(el("small","Changes apply immediately","mf-note"));
   const ports=find("#lanCpuRow");
   const portTitle=el("h2","Network ports","mf-heading");
   function formLayout(enabled){
     for(const change of formChanges)change(enabled);
     if(enabled){healthSettings?.prepend(healthTitle);ports?.before(portTitle)}
     else{healthTitle.remove();portTitle.remove()}
   }


   let lastMinimal=false;
   function syncMinimal(minimal){
     if(lastMinimal===minimal)return;
     lastMinimal=minimal;formLayout(minimal);if(minimal)titleBlock.firstChild.prepend(mark);else logoHome.prepend(mark);
     if(minimal){
       startRate.after(pair);pairFields.append(down,up);
     }else{
       startRate.after(down);endRate.after(up);pair.remove();
     }
     for(const [sub,place,detail] of descriptions){
       if(minimal){place.after(detail);detail.append(sub)}
       else{place.after(sub);detail.remove()}
     }
     for(const [node,original,short] of headings)node.nodeValue=minimal?short:original;
   }



   const observer=new MutationObserver(sync);
   function sync(){
     const current=links.find(b=>b.getAttribute("aria-current")==="page");
     const compact=!root.classList.contains("afq-own")&&root.dataset.luciLayout==="compact";
     const minimal=root.classList.contains("afq-minimal");
     const topNav=compact||minimal;
     const settings=compact&&current?.dataset.side==="rules";
     syncMinimal(minimal);
     let auto=general.getAttribute("aria-pressed")==="false"&&shaping.getAttribute("aria-pressed")==="false";
     if(auto&&!settings&&!(minimal&&current?.dataset.side==="rules")){general.click();auto=false}
     autoTab.setAttribute("aria-pressed",String(auto));
     const on=settings&&general.getAttribute("aria-pressed")==="true";
     for(const [node,original,short] of titles){
       const text=minimal?(minimalNames.get(node)||original):(on||auto?short:original);
       if(node.nodeValue!==text)node.nodeValue=text;
     }
     updateCompact(compact,on);
     root.classList.toggle("lc-settings",!!settings);
     root.classList.toggle("lc-general",!!on||(compact&&auto));
     // Only a theme change moves the live controls. Tabs never reparent them.
     if(topNav&&pill.parentElement!==actions)actions.append(pill,analyze);
     if(!topNav&&pill.parentElement===actions)anchor.after(pill,analyze);
     if(on&&mode.parentElement!==operating){operating.append(mode)}
     if(!on&&mode.parentElement!==home){home.append(mode)}
   }
   observer.observe(root,{attributes:true,attributeFilter:["class"]});
   observer.observe(find(".afq-side"),{attributes:true,subtree:true,attributeFilter:["aria-current","hidden"]});
   observer.observe(general,{attributes:true,attributeFilter:["aria-pressed"]});
   sync();return true;
 }
 if(!setup()){
   const wait=new MutationObserver(()=>{if(setup())wait.disconnect()});
   wait.observe(root.querySelector("#rules"),{childList:true});
 }
})();
