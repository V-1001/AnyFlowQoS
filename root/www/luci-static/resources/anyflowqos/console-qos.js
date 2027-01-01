"use strict";
// 0.9.64.83 Console look, QoS settings: the mock v7 controls (rows with a switch or field on the right, segmented
// choices, a device group picker, Mbps fields, numbered card headers). Built from the page's own controls: each real
// checkbox, select, field and button is moved into the mock's row while the Console look shows and put back in its
// place for Classic, so every save is the page's own code (same router writes in both looks). The few new controls are
// stand-ins that only click or fill a real control: the Turn it on, Rate control and First-packet inspection choices
// click the real ticks and radios, and the Mbps fields write kbit/s (Mbps x 1000) into the real kbit/s fields.
// console.js calls window.afqConsoleQos.place(true|false) whenever the look changes.
// 0.9.64.87: every setting in this look waits for the Save bar (drafts, see buildDrafts); only the header's
// Off / Monitor only / Active switch applies right away.
(()=>{
  const root=document.querySelector(".afq-app"), rules=document.getElementById("rules");
  if(!root || !rules)return;
  const $=id=>document.getElementById(id);
  const h=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e;};
  const clean=el=>(el?.textContent || "").replace(/\s+/g," ").trim();
  // One Save bar in the Console look, so hints that name the per-card buttons point at it instead.
  const words=t=>String(t || "").replace(/(select |use )?Apply shaping changes( below)?/g,"Save in the bar at the bottom").replace(/Apply detection settings/g,"Save in the bar at the bottom");
  const tipOf=el=>el?.dataset?.tip || el?.querySelector?.("[data-tip]")?.dataset.tip || "";
  // "?" hint, same bubble as the page's own hints. text: a string or a function (read when shown).
  function hint(name,text){
    const t=h("span","tip float-tip","?");
    t.tabIndex=0;t.setAttribute("role","note");t.setAttribute("aria-label",name);
    const set=()=>{const v=words(typeof text==="function"?text():text);t.dataset.tip=v || "";t.hidden=!v;};
    set();if(typeof text==="function")t.addEventListener("pointerenter",set),t.addEventListener("focus",set);
    return t;
  }
  // Moving the page's own elements: a slot in the mock layout holds one real element while the Console look shows.
  const slots=[];
  function slot(el,cls){
    const s=h("span","afq-slot"+(cls?" "+cls:""));
    if(el){const mark=document.createComment("afq "+(el.id || el.className || el.tagName));el.before(mark);slots.push([s,el,mark]);}
    return s;
  }
  const hide=(...els)=>els.forEach(e=>e?.classList.add("afq-c-long"));
  // One mock row: title (bold) with an optional hint and a short line under it, controls on the right.
  function row(title,{tip,sub,stack,id}={}){
    const r=h("div","afq-row afq-c-add"+(stack?" afq-stack":"")), l=h("div","afq-l"), b=h("b",null,title), right=h("div","afq-r");
    if(id)r.id=id;
    if(tip)b.append(" ",typeof tip==="string" || typeof tip==="function"?hint(title+" help",tip):tip);
    l.append(b);
    if(sub!=null){const s=typeof sub==="string"?h("span","afq-sub",sub):sub;s.classList.add("afq-sub");l.append(s);}
    r.append(l,right);r.right=right;r.sub=l.querySelector(".afq-sub");
    return r;
  }
  // Segmented choice that clicks real controls. items: [label, isOn(), pick()]; disabled(): stand-in follows the real one.
  const syncers=[];
  function seg(name,items,disabled){
    const s=h("div","afq-cseg");s.setAttribute("role","radiogroup");s.setAttribute("aria-label",name);
    const bs=items.map(([label,,pick])=>{const b=h("button",null,label);b.type="button";b.setAttribute("role","radio");b.onclick=()=>{if(!b.disabled)pick();setTimeout(sync,50);};s.append(b);return b;});
    function sync(){
      const off=disabled?.();
      items.forEach(([,on],i)=>{bs[i].setAttribute("aria-checked",String(!!on()));bs[i].disabled=!!off;});
      if(off)s.title=off;else s.removeAttribute("title");
    }
    syncers.push(sync);sync();
    return s;
  }
  // Mbps field for a real kbit/s field: typing writes Mbps x 1000 there (and fires its input event); when the page
  // changes the real one (load, Discard, Restore defaults) the Mbps field follows.
  function mbps(real,label){
    const f=h("input","afq-mbps");
    f.type="number";f.min="0";f.step="any";f.inputMode="decimal";f.setAttribute("aria-label",label+" in Mbps");
    const show=()=>{if(document.activeElement===f)return;const v=real.value;f.value=v===""?"":String(Math.round(Number(v))/1000);f.placeholder=real.placeholder?String(Number(real.placeholder)/1000 || ""):"";f.disabled=real.disabled;};
    const write=e=>{e.stopPropagation();const v=f.value.trim();real.value=v===""?"":String(Math.round(Number(v)*1000));
      real.dispatchEvent(new Event("input",{bubbles:true}));real.dispatchEvent(new Event("change",{bubbles:true}));};
    f.addEventListener("input",write);f.addEventListener("change",e=>e.stopPropagation());f.addEventListener("blur",show);
    syncers.push(show);show();
    return f;
  }
  const directionText=(dir,text,cls=null)=>{
    const label=h("span",cls,text);label.dataset.afqDirection=dir;return label;
  };
  const unit=t=>t==="↓"||t==="↑"?directionText(t==="↓"?"down":"up",t,"afq-unit"):h("span","afq-unit",t);
  // Card header: the step heading moves into its card, with room on the right for the card's main choice.
  function header(card){
    let step=card?.previousElementSibling;
    while(step && !step.matches("h2.policy-step,article"))step=step.previousElementSibling;   // skips hidden notes
    if(!step?.matches("h2.policy-step"))return null;
    const right=h("span","afq-x afq-c-add");
    const s=slot(step);card.prepend(s);
    step.append(right);
    return right;
  }

  function build(){
    // 1 Turn it on
    const turnOn=$("turnOn"), shape=$("rsShape"), tag=$("rsTag"), auto=$("auto");
    const head1=header(turnOn);
    if(head1 && shape && tag){
      const tagTip=tipOf(tag.parentElement), shapeTip=tipOf(shape.parentElement);
      head1.append(seg("Turn it on",[["QoS and shaping",()=>shape.checked,()=>shape.click()],["No QoS, tag traffic only",()=>tag.checked,()=>tag.click()]],
        ()=>shape.disabled?(shape.title || "Not available right now"):""),
        hint("turn it on help",[shapeTip,tagTip,"Pick one. Click the lit choice again to turn both off: AnyFlowQoS then leaves all traffic alone."].filter(Boolean).join(" ")));
      hide(turnOn.querySelector(".rs-switches"),turnOn.querySelector("#routerShaping>.turn-on-note"));
      [shape,tag].forEach(e=>e.addEventListener("change",()=>syncers.forEach(f=>f())));
    }
    const rsDscpRow=row("Honor device DSCP tags",{sub:$("rsDscpHelp").textContent});
    $("rsDscp").setAttribute("aria-label","Honor device DSCP tags");
    rsDscpRow.right.append(slot($("rsDscpStatus")),slot($("rsDscp")));
    hide($("rsDscpRow"));
    turnOn.append(rsDscpRow);
    const rsCoreRow=row("Check for AnyFlowQoS updates daily",{sub:$("rsCoreHelp").textContent});
    const rsOwnersRow=row("Check for network owner updates daily",{sub:$("rsOwnersHelp").textContent});
    $("rsCore").setAttribute("aria-label","Check for AnyFlowQoS updates daily");
    $("rsOwners").setAttribute("aria-label","Check for network owner updates daily");
    rsCoreRow.right.append(slot($("rsCoreStatus")),slot($("rsCore")));
    rsOwnersRow.right.append(slot($("rsOwnersStatus")),slot($("rsOwners")));
    hide($("rsCoreRow"));
    hide($("rsOwnersRow"));
    turnOn.append(rsCoreRow);
    turnOn.append(rsOwnersRow);
    const art=$("autoArticle");
    if(art && auto){
      const note=art.querySelector(":scope>.turn-on-note"), help=$("autoHelp");
      const r=row("Auto-prioritize games and calls",{tip:()=>[tipOf(help),clean(note)].filter(Boolean).join(" "),sub:"For games and calls you haven't saved yet"});
      r.right.append(slot($("autoSave")),slot(auto));
      hide(auto.parentElement,help,note);
      art.prepend(r);
      const status=$("autoShapeStatus");
      if(status)r.after(slot(status));
      const adv=art.querySelector(":scope>details.advanced");
      if(adv)buildAutoOptions(adv);
    }
    // 2 Shape your speeds
    const wan=$("wanEditor");
    header(wan);
    if(wan)buildSpeeds(wan);
    // 3 When to shape
    const when=$("whenCard");
    const head3=header(when);
    if(when){
      const whenRow=when.querySelector(".when-row");
      head3?.append(slot($("whenSave")),slot($("whenSeg")),slot(whenRow?.querySelector(".tip")));
      const label=$("whenSummaryLabel");
      const triggers=row("Traffic that starts shaping",{tip:tipOf(label),sub:slot($("shapeTriggers"))});
      const change=h("button","afq-link","Change in Flow groups ›");change.type="button";
      // 0.9.64.88: opens Flow groups showing only the groups that turn shaping on (console-groups.js).
      change.onclick=()=>{document.querySelector('.afq-side [data-side="groups"]')?.click();window.afqConsoleGroups?.showTriggers();};
      triggers.right.append(change);
      const hold=$("shapeHold"), holdLabel=$("holdLabel");
      const keep=row("Keep shaping after traffic ends",{tip:tipOf(holdLabel)});
      keep.right.append(slot(hold));
      hide(whenRow,$("whenSummary"),holdLabel);
      when.append(triggers,keep);
      const mark=$("markNote");if(mark)when.append(slot(mark));
    }
    // 4 Recognize saved flows (on the router page these sit with the flow groups; the mock has them as step 4)
    const follow=$("routerFollow"), rec=$("rsRecognize"), fp=$("rsFirstPkt"), fpl=$("rsFirstPktLimit");
    if(when && follow && rec && fp && fpl){
      const card=h("article","setting afq-part-settings afq-c-add afq-card4");
      const step=h("h2","policy-step");step.append(h("span",null,"4")," Recognize saved flows");
      const r1=row("Follow saved flows to new servers",{tip:tipOf(rec.parentElement)});
      r1.right.append(slot($("rsFollowStatus")),slot(rec));
      const r2=row("First-packet inspection",{sub:"Keeps connection openings for join signatures. Everyday DPI watches devices separately."});
      r2.id="fpRow";
      const scope=h("div"),note=h("p","afq-sub"),picker=h("details"),summary=h("summary"),list=h("div"),search=h("input");
      scope.id="firstPacketScope";
      note.setAttribute("role","status");
      search.type="search";search.placeholder="Find a group or device";search.setAttribute("aria-label",search.placeholder);
      const done=h("button",null,"Done");done.type="button";
      const panel=h("div","afq-choice"),footer=h("div","ac-footer"),total=h("small","ac-count");
      list.className="ac-list";footer.append(total,done);
      panel.append(search,list,footer);picker.append(summary,panel);scope.append(picker,note);
      const close=afqPick.details(picker,summary,panel,()=>{search.value="";redraw()});
      done.onclick=close;
      let original=null,current=null,writing=false,version="";
      const sorted=xs=>[...new Set(xs)].sort();
      const dirty=()=>JSON.stringify(current)!==JSON.stringify(original);
      function load(g){
        const keep=dirty();
        original={mode:g.firstpkt?(g.firstpkt_limit?(g.firstpkt_scope||"legacy"):"all"):"off",
          ids:sorted(g.firstpkt_group||[]),macs:sorted((g.firstpkt_device||[]).map(m=>m.toLowerCase()))};
        if(!keep)current=structuredClone(original);
        version="";
      }
      function choose(mode){
        if(!current||writing)return;
        current.mode=mode;
        picker.open=mode==="selected";
        search.value="";version="";
        redraw();drafts.touch();
      }
      const buttons=seg("First-packet inspection",Object.entries({off:"Off",all:"All devices",flows:"All devices in flow groups",selected:"Selected devices"})
        .map(([k,label])=>[label,()=>current?.mode===k,()=>choose(k)]),()=>!current||writing||fp.disabled?"Loading or unavailable":"");
      r2.right.append(buttons);
      card.append(step,r1,r2,scope);fpRow=r2;
      function invalid(){
        if(!dirty()||current.mode!=="selected")return "";
        if(!current.ids.length&&!current.macs.length)return "Choose at least one device or device group.";
        if(current.ids.length>256||current.macs.length>512)return "Choose up to 256 groups and 512 individual devices.";
        return "";
      }
      function renderList(groups,known,included){
        const entries=[["Device groups","ids",groups],["Individual devices","macs",known]];
        const key=JSON.stringify([entries,current,search.value,[...included],writing]);
        if(version===key)return;
        version=key;
        const focus=list.contains(document.activeElement)?document.activeElement.dataset.fpKey:null,top=list.scrollTop;
        list.replaceChildren();
        for(const [label,field,items] of entries){
          list.append(h("strong",null,label));
          let n=0;
          for(const [id,name] of items){
            if(!(name+" "+id).toLowerCase().includes(search.value.trim().toLowerCase()))continue;
            const box=h("input"),line=h("label");
            box.type="checkbox";box.value=id;box.dataset.fpKey=field+id;
            box.checked=current[field].includes(id);
            box.disabled=writing;
            box.onchange=()=>{
              current[field]=box.checked?sorted([...current[field],id]):current[field].filter(v=>v!==id);
              redraw();drafts.touch();
            };
            const desc=h("span",null,name);
            if(field==="macs"&&included.has(id)){box.indeterminate=!box.checked;desc.append(h("small",null,"Included by "+afqPick.groups(current.ids).get(id)?.join(", ")));}
            line.append(box,desc);if(field==="ids"&&state.deviceGroups[id])line.dataset.members=Object.keys(state.deviceGroups[id].members||{}).length;list.append(line);n++;
            if(focus===box.dataset.fpKey)box.focus({preventScroll:true});
          }
          if(!n)list.append(h("small",null,search.value?"No matches":"None available"));
        }
        list.scrollTop=top;
      }
      function redraw(){
        if(!current)return;
        const mode=current.mode;
        scope.hidden=mode==="off"||mode==="all";
        picker.hidden=mode!=="selected";
        if(scope.hidden||$("dpi").hidden)return;
        let msg="";
        if(mode==="legacy")msg="Previous rule lists are still active. Choose a mode to replace them.";
        if(mode==="flows"){
          const macs=new Set(Object.keys(state.groups).flatMap(k=>flowMatchMembers(k)||[]).map(m=>m.toLowerCase()));
          msg=macs.size+" devices from explicit “Match on” selections. Groups set to “All devices” are ignored.";
          if(!macs.size)msg+=" No connection openings will be kept.";
        }
        if(mode==="selected"){
          const included=new Set(autoDeviceMacs(current.ids));
          const total=new Set([...included,...current.macs]).size;
          const title=afqPick.number(total)+" selected";
          afqPick.set(footer.firstChild,title);
          if(summary.textContent!==title)summary.textContent=title;
          const groups=state.deviceGroups||{};
          msg=invalid()||(current.ids.some(id=>!Object.hasOwn(groups,id))?"A selected group was removed. Review your selection.":!total?"No devices in the selected groups. No openings will be kept.":"Group membership updates automatically. Individual checks stay included independently.");
          if(picker.open){
            const names=new Map(current.macs.map(m=>[m,m]));
            for(const g of Object.values(groups))for(const [m,name] of Object.entries(g.members||{}))names.set(m.toLowerCase(),name&&name!==m?name+" · "+m:m);
            for(const host of AFQ.devices||[])if(host.mac){
              const m=host.mac.toLowerCase();
              names.set(m,[host.name||names.get(m)||m,host.ip].filter(Boolean).join(" · "));
            }
            const choices=sorted([...Object.keys(groups),...current.ids]).map(id=>[id,groups[id]?groups[id].name:"Removed group · "+id]);
            const order=(a,b)=>a[1].localeCompare(b[1]);
            renderList(choices.sort(order),[...names].sort(order),included);
          }
        }
        if(note.textContent!==msg)note.textContent=msg;
      }
      search.oninput=redraw;
      fpEditor={dirty,invalid,discard(){current=structuredClone(original);picker.open=false;redraw();},
        async save(){
          if(invalid())return invalid();
          const mode=current.mode;
          const patch={firstpkt:mode!=="off",firstpkt_scope:mode==="off"?"all":mode,
            firstpkt_group:current.ids,firstpkt_device:current.macs};
          writing=true;redraw();
          try{
            const res=await (await fetch("http://127.0.0.1:8798/config",{method:"POST",body:JSON.stringify({global:patch}),signal:AbortSignal.timeout(30000)})).json();
            if(!res.ok)throw Error(res.error||"Router refused the settings");
            original=structuredClone(current);
            fp.checked=patch.firstpkt;fpl.checked=mode==="flows"||mode==="selected";
            fpl.disabled=!fp.checked;picker.open=false;
            return true;
          }catch(e){return "Not saved: "+e.message;}
          finally{writing=false;redraw();}
        }};
      if(window.afqFirstPacketConfig)load(window.afqFirstPacketConfig);
      document.addEventListener("afq-first-config",()=>{load(window.afqFirstPacketConfig);redraw();});
      syncers.push(redraw);
      redraw();
      when.after(card);
      hide(follow);
      [rec,fp,fpl].forEach(e=>e.addEventListener("change",()=>syncers.forEach(f=>f())));
    }
    buildSaveBar();
  }

  function buildAutoOptions(adv){
    const summary=adv.querySelector(":scope>summary");
    const box=h("div","afq-c-add afq-rows");
    const tipText=id=>tipOf($(id)?.closest("label"));
    const r1=row("Can start FlowSense shaping",{tip:tipText("autoShapeOn"),sub:"A match turns shaping on"});
    r1.right.append(slot($("autoShapeSave")),slot($("autoShapeOn")));
    const r2=row("Low latency at or below",{tip:tipText("thresholdInput")});
    r2.right.append(slot($("recommendSize"),"afq-linkish"),slot($("thresholdInput")),unit("bytes"));
    const bulkSwitch=row("Detect bulk transfers",{sub:"Move sustained transfers to Bulk on selected devices"});
    bulkSwitch.right.append(slot($("bulkSave")),slot($("bulkDetect")));
    const r3=row("Transfer rate above",{tip:tipText("bulkInput"),sub:"0 = off"});
    r3.right.append(slot($("bulkInput")),unit("Mbps"));
    const r4=row("Also check download packet size",{tip:tipText("autoMirror"),sub:"Downloads still wins"});
    r4.right.append(slot($("autoMirror")));
    function devicePicker(k,title,exclusion=false){
      const devices=$(k+(exclusion?"NeverFields":"Devices")), r=row(title);
      const wrap=h("span","afq-pickwrap"), pickBtn=h("button","afq-picker"), pop=h("div","afq-pop");
      pickBtn.type="button";pickBtn.setAttribute("aria-haspopup","true");pickBtn.setAttribute("aria-expanded","false");
      const txt=h("span"), count=h("span","afq-unit");pickBtn.append(txt,count);
      const done=h("button","afq-done","Done");done.type="button";
      pickBtn.id=k+(exclusion?"ExcludeButton":"ScopeButton");
      pop.id=pickBtn.id+"Panel";pickBtn.setAttribute("aria-controls",pop.id);
      pop.append(slot(devices));
      if(exclusion){
        const manual=h("div","afq-exclude-manual");
        manual.append(slot($(k+"ExcludeLabel")),slot($(k+"Exclude")),slot($(k==="auto"?"excludeError":"bulkExcludeError")));
        pop.append(manual);
      }
      pop.append(done);pop.hidden=true;
      const refresh=afqPick.detector(k,exclusion,pop,pickBtn,done);
      const sync=()=>{
        const draft=detectorDeviceDraft(k), all=draft.scope==="all";
        const empty=!exclusion && autoNoDevices(draft);
        txt.textContent=refresh();
        pickBtn.setAttribute("aria-label",title+" · "+txt.textContent);
        pickBtn.classList.toggle("afq-pickwarn",empty);
        pickBtn.title=empty?"No devices match this selection.":"";
        count.textContent="▾";
      };
      devices.addEventListener("change",()=>setTimeout(sync));syncers.push(sync);
      wrap.append(pickBtn,pop);r.right.append(wrap);
      return r;
    }
    const r5=devicePicker("auto","Auto-prioritize on");
    {
      // 0.9.64.90: Auto-prioritize's status line says "✓ Protected" even when its saved device groups are all empty (it then
      // applies to no device; the page's own warning shows below). In this look it says so instead.
      const status=$("autoShapeStatus");
      if(status){
        const fix=()=>{
          if(!active || status.hidden)return;
          let none=false;try{none=state.auto && autoNoDevices();}catch{}
          if(!none)return;
          const t="⚠ Not protected · No devices match the Auto-prioritize selection.";
          if(status.textContent!==t){status.className="group-status warn afq-autonodev";status.textContent=t;}
        };
        new MutationObserver(fix).observe(status,{childList:true,characterData:true,subtree:true,attributes:true,attributeFilter:["hidden"]});
        syncers.push(fix);
      }

    }
    const web=$("autoSkipWeb"), vpn=$("autoSkipVpn");
    const skipNote=clean(web?.closest("section")?.querySelector(":scope>.option-note"));
    const r6=row("Skip web traffic",{tip:[clean(web?.closest("label")?.querySelector("small")).replace(/^\(|\)$/g,""),skipNote].filter(Boolean).join(". "),sub:"UDP 443 and 80"});
    r6.right.append(slot(web));
    const r7=row("Skip VPN tunnels",{tip:clean(vpn?.closest("label")?.querySelector("small")).replace(/^\(|\)$/g,""),sub:slot($("vpnNote"))});
    r7.right.append(slot(vpn));
    const r8=devicePicker("auto","Never auto-prioritize",true);
    const r9=h("div","afq-row afq-c-add afq-actions");
    r9.append(slot($("resetThreshold"),"afq-linkish"));   // Apply and Discard: the Save bar (0.9.64.85)
    const routingRows=[];
    for(const [id,label,sub] of [
      ["autoDestination","Destination","Automatic estimates the lane from packet rates and sizes"],
      ["autoFallback","Automatic fallback","For uncertain interactive traffic"],
      ["autoReassess","Reassess changing traffic","Switch after 6 seconds of consistent demand. Above 1.5 Mbps, use Video."]
    ]){
      const item=row(label,{sub});
      $(id).setAttribute("aria-label",label);
      item.right.append(slot($(id)));
      routingRows.push(item);
    }
    hide($("autoRouting"));
    box.append(r2,...routingRows,r4,r5,r6,r7,r8,r9);
    showAutoRouting();
    const hostnameSwitch=row("Lightweight hostname recognition",{sub:$("rsHostnameHelp").textContent});
    $("rsHostname").setAttribute("aria-label","Lightweight hostname recognition");
    hostnameSwitch.right.append(slot($("rsHostnameStatus")),slot($("rsHostname")));
    hide($("hostnameSwitchRow"));
    const memory=row("Remember hostname for reconnects",{sub:$("hostnameMemoryHelp").textContent});
    $("hostnameMemory").setAttribute("aria-label","Remember hostname for reconnects");
    memory.right.append(slot($("hostnameMemory")));
    hide($("hostnameMemoryRow"));
    const bulk=$("bulkAdvanced");
    adv.before(r1);
    bulk.before(bulkSwitch);
    bulk.after(hostnameSwitch,memory);
    const bulkVpn=$("bulkSkipVpn"), bulkList=$("bulkExclude");
    const vpnRow=row("Skip VPN tunnels",{tip:clean(bulkVpn.closest("label").querySelector("small"))});
    vpnRow.right.append(slot(bulkVpn));
    const listRow=devicePicker("bulk","Exclude from Bulk detection",true);
    const bulkPicker=devicePicker("bulk","Detect bulk transfers on");
    const options=$("bulkTransferOptions");
    const optionRows=[...options.querySelectorAll("label")].map(label=>{
      const control=label.querySelector("input,select");
      const title=label.firstChild.nodeType===3 ? label.firstChild.textContent.trim() : label.textContent.trim();
      const item=row(title);
      control.setAttribute("aria-label",title);
      item.right.append(slot(control));
      return item;
    });
    hide(options);
    bulk.querySelector("summary").after(r3,...optionRows);
    bulk.querySelector("section").after(bulkPicker,vpnRow,listRow);
    hide(bulkVpn.closest("section"),bulkList.closest("section"));
    hide($("bulkInput").closest("label"),$("bulkSwitchRow"),$("autoShapeOn").closest(".auto-shape-row"),$("applyThreshold").closest(".auto-actions"));
    summary.after(box);
    hide(...adv.querySelectorAll(":scope>section.auto-group"));
  }

  function buildSpeeds(wan){
    // "Now": what the router runs (the page's saved settings, not the fields being edited).
    const now=h("div","afq-now afq-c-add");now.append(h("b",null,"Now"),h("span"));
    const ENG={cake:"CAKE",light:"fq_codel · light",hybrid:"Hybrid · HFSC lanes, CAKE and fq_codel",custom:"Custom"};
    const showNow=()=>{
      let w;try{w=state.wan;}catch{return;}
      if(!w)return;
      const r=k=>w["shape_"+k]===false?"not shaped":Math.round((w[k+"Kbps"] || 0)/100)/10+"";
      now.lastChild.replaceChildren((ENG[w.engine || "cake"] || w.engine)+" · ",
        directionText("down","↓ "+r("down"))," / ",directionText("up","↑ "+r("up")+" Mbps"),
        " · "+(w.mode==="adaptive"?"Adaptive":"Fixed"));
    };
    syncers.push(showNow);
    // Shaping engine: one "?" (the heading's), which also gets the note about when an engine change applies.
    const engTip=$("engineHead")?.querySelector(".tip"), engNote=$("engineChoice")?.querySelector(":scope>.rate-choice-note");
    if(engTip && engNote && !engTip.dataset.tip.includes(words(clean(engNote))))engTip.dataset.tip+=" "+words(clean(engNote));
    buildCustom();
    buildAdaptiveLanes();
    const advisor=$("laneAdvisor"), title=$("advisorTitle"), toggle=$("lane_advisor");
    if(advisor && title && toggle){
      const setting=row("HFSC Lane Advisor",{sub:"7-day history"});
      hide(title);setting.right.append(slot(toggle));advisor.prepend(setting);
    }
    const speed=$("speedRef");
    speed?.before(now);
    // Engine choice: the page's cards; Rate control: Fixed | Adaptive, clicking the page's radios.
    const pickRate=v=>wan.querySelector('input[name="rateModePick"][value="'+v+'"]');
    const rateRow=row("WAN rate control",{id:"afqRateRow",sub:h("span")});
    rateRow.right.append(seg("WAN rate control",[["Fixed",()=>pickRate("fixed")?.checked,()=>pickRate("fixed")?.click()],["Adaptive",()=>pickRate("adaptive")?.checked,()=>pickRate("adaptive")?.click()]],
      ()=>pickRate("fixed")?.disabled?"Not available right now":""));
    syncers.push(()=>{rateRow.sub.textContent=pickRate("adaptive")?.checked?"Adaptive follows your line between Min and Max":"Same limits all the time";});
    const rateBox=wan.querySelector(".rate-control");
    const rateFs=rateBox?.querySelector(":scope>fieldset.rate-choice");
    hide(rateFs);
    // Shape download / upload: switch, Mbps field (writes the real kbit/s field), like the mock.
    const choose=wan.querySelector(":scope>details:not(.advanced)");
    const rows=[];
    for(const [dir,title] of [["down","Shape download"],["up","Shape upload"]]){
      const box=$("shape_"+dir), kbps=$(dir+"Kbps"), label=$(dir+"Label");
      if(!box || !kbps)continue;
      const r=row(title,{tip:dir==="down" && choose?()=>clean(choose).replace(/^How should I choose my rates\?\s*/,""):null});
      r.querySelector(".afq-l>b").dataset.afqDirection=dir;
      const field=mbps(kbps,title), u=unit("Mbps");
      syncers.push(()=>{const off=!!label?.hidden;field.style.display=u.style.display=off?"none":"";});
      r.right.append(slot(box),field,u);
      rows.push(r);
      hide(box.closest(".wan-direction"));
    }
    if(choose)hide(choose);
    // Adaptive range: Adjust switch and Min / Base / Max in Mbps per direction.
    const ad=$("adaptiveSettings");
    let adRow=null;
    if(ad){
      adRow=row("Adaptive range",{sub:"In Mbps · Adjust off keeps that direction fixed",tip:clean(ad.querySelector(":scope>p")),stack:true});
      const grid=h("div","afq-fgrid");
      const fh=(t,tipId)=>{const s=h("span","afq-fh",t);const tt=tipOf($(tipId));if(tt)s.append(" ",hint(t+" help",tt));return s;};
      grid.append(h("span"),fh("Adjust"),fh("Min, Mbps","downminHelp"),fh("Base, Mbps","downbaseHelp"),fh("Max, Mbps","downmaxHelp"));
      for(const [dir,label] of [["down","↓ Download"],["up","↑ Upload"]]){
        grid.append(directionText(dir,label,"afq-fr"),slot($(dir+"Adjust")));
        for(const k of ["min","base","max"])grid.append($(dir+k)?mbps($(dir+k),label+" "+k):h("span"));
      }
      adRow.right.append(grid);
      syncers.push(()=>{adRow.hidden=ad.hidden;});
      hide(ad);
    }
    // Multi-queue CAKE.
    const mq=$("multiQueue");
    let mqRow=null;
    if(mq){
      mqRow=row("Multi-queue CAKE",{tip:()=>tipOf($("mqHelp")),sub:slot($("mqEffective"))});
      mqRow.right.append(slot(mq));
      hide(mq.closest("label"),$("mqHelp"));
    }
    // Where they go: after the engine choice, in the mock's order.
    const anchor=$("ratePreview") || rateBox;
    anchor?.before(...rows,rateRow,...(adRow?[adRow]:[]),...(mqRow?[mqRow]:[]));
    // Link-layer compensation (the page's Advanced shaping settings).
    const adv=$("advancedWan");
    if(adv){
      const summary=adv.querySelector(":scope>summary");
      const old=h("span","afq-c-classic");old.append(...summary.childNodes);
      const sumTxt=h("span","afq-sum afq-c-add");
      const caution=adv.querySelector(".adv-caution");
      const extra=[...adv.querySelectorAll(":scope>p")].find(p=>p.id!=="wanInterface");
      summary.append(old,h("span","afq-c-add","Link-layer compensation"),h("span","afq-c-add"," "),
        Object.assign(hint("link-layer help",()=>[clean(extra),clean(caution?.querySelector("strong")),clean(caution).replace(clean(caution?.querySelector("strong")),"").replace(/Restore safe defaults.*$/,"").trim()].filter(Boolean).join(" ")),{className:"tip float-tip afq-c-add"}),sumTxt);
      const sel=id=>$(id);
      syncers.push(()=>{const p=sel("linkProfile");sumTxt.textContent=[p?.selectedOptions[0]?.textContent,"overhead "+(sel("overhead")?.value || "?"),"MPU "+(sel("mpu")?.value || "?")].filter(Boolean).join(" · ");});
      const box=h("div","afq-c-add afq-rows");
      const iface=row("Shaping interface",{sub:slot($("wanInterface"))});
      box.append(iface);
      const field=(id,title,u,tip)=>{const el=$(id);if(!el)return;const r=row(title,{tip});r.right.append(slot(el));if(u)r.right.append(unit(u));box.append(r);};
      const ackNote=[...adv.querySelectorAll(":scope>small")].pop();
      field("linkProfile","Connection profile");field("framing","Framing");
      field("overhead","Overhead","bytes",tipOf($("overhead")?.closest("label")));field("mpu","Minimum packet size (MPU)","bytes");
      field("ack_filter","ACK filter",null,clean(ackNote));field("rtt","RTT",null,clean(ackNote));
      const def=h("div","afq-row afq-c-add afq-actions");def.append(h("span","afq-grow"),slot($("advDefaults"),"afq-linkish"));
      box.append(def);
      summary.after(box);
      hide(...[...adv.children].filter(c=>c!==summary && c!==box));
    }
  }

  // 0.9.64.84 Custom engine, like the mock: its own small card with "Start from" as a dropdown, one row per choice,
  // the fit verdict and the two collapsed details. The dropdowns are the page's own (custom-engine.js listens on the
  // panel); "Start from" is a stand-in that clicks the page's preset button of the same name, and shows "Your own mix"
  // when the lanes match no preset.
  function buildAdaptiveLanes(){
    const section=$("adaptiveLaneSettings"), options=$("adaptiveLaneOptions");
    if(!section || !options)return;
    const title=section.querySelector(".lanes-title"), help=section.querySelector(":scope>small");
    const master=row(clean(title),{tip:clean(help),sub:"Adjust lane rates to measured traffic"});
    master.right.append(slot($("lane_adaptive")));
    section.prepend(master);
    hide(title,help,section.querySelector(":scope>label"));
    for(const [key,name] of [["game","Games"],["voice","Voice"]]){
      const r=row(name,{sub:"Maximum lane rate"});
      r.classList.add("afq-lane-limits");
      r.right.append(slot($("lane_adaptive_"+key)),unit("↓"),slot($("lane_max_"+key+"_down")),
        unit("↑"),slot($("lane_max_"+key+"_up")),unit("Mbps"));
      options.append(r);
    }
    for(const [id,name,suffix] of [["lane_padding","Padding","%"],["lane_hold","Peak hold window",""]]){
      const r=row(name);r.right.append(slot($(id)));if(suffix)r.right.append(unit(suffix));options.append(r);
    }
    hide(options.querySelector(".lane-grid"),...options.querySelectorAll(":scope>label"));
  }

  function buildCustom(){
    const panel=$("customEngine");
    if(!panel)return;
    const buttons=[...panel.querySelectorAll(".ce-start>.ce-preset")];
    if(!buttons.length)return;
    // The presets' lanes, as custom-engine.js defines them (sched, Games, Voice, Video, Best effort, Bulk).
    const head=h("div","afq-ce-head afq-c-add"), title=h("b",null,"Custom engine"), right=h("span","afq-ce-from");
    const pick=h("select","afq-ce-preset");pick.setAttribute("aria-label","Start from");
    for(const b of buttons){const o=h("option",null,clean(b));o.value=b.dataset.preset;pick.append(o);}
    // 0.9.64.99: "Your own mix" is a real choice (custom-engine.js's own button): your last hand-made mix, saved.
    const own=h("option",null,"Changed");own.value="";own.disabled=true;own.hidden=true;pick.append(own);
    const ownOpt=pick.querySelector('option[value="own"]');
    right.append(h("span","afq-unit","Start from"),pick);head.append(title,right);
    const sync=()=>{
      window.AFQ_CUSTOM_ENGINE?.showOwn?.();
      if(ownOpt)ownOpt.hidden=ownOpt.disabled=!window.AFQ_CUSTOM_ENGINE?.ownMix?.();
      if(document.activeElement===pick)return;
      const k=window.AFQ_CUSTOM_ENGINE?.preset?.();
      pick.value=k && buttons.some(b=>b.dataset.preset===k)?k:window.AFQ_CUSTOM_ENGINE?.isOwn?.() && ownOpt?"own":"";
    };
    pick.addEventListener("change",e=>{e.stopPropagation();buttons.find(b=>b.dataset.preset===pick.value)?.click();setTimeout(sync,50);});
    panel.addEventListener("change",()=>setTimeout(sync));
    syncers.push(sync);
    panel.prepend(head);
    hide(panel.querySelector(".ce-start"));
    // Each "label + dropdown" pair of the page's grids becomes a mock row (the dropdowns stay inside the panel).
    for(const grid of panel.querySelectorAll(".ce-grid")){
      const box=h("div","afq-c-add afq-rows");
      for(const sel of grid.querySelectorAll(":scope>select")){
        const r=row(clean(sel.previousElementSibling));
        r.right.append(slot(sel));box.append(r);
      }
      for(const controls of grid.querySelectorAll(":scope>.cq-controls")){
        const sel=controls.querySelector("select"), toggle=controls.querySelector("input"), fallback=controls.querySelector("small");
        const r=row(clean(controls.previousElementSibling),{sub:slot(fallback)});
        if(toggle)r.right.append(slot(toggle));
        r.right.append(slot(sel));
        box.append(r);
      }
      grid.before(box);hide(grid);
    }
  }

  // 0.9.64.87 Drafts: in this look every setting waits for the Save bar, so nothing reaches the router while you
  // click (Classic still saves these as clicked). A change of Turn it on, Auto-prioritize, Can start FlowSense
  // shaping, When to shape, Keep shaping, Recognize saved flows, First-packet inspection or a flow group's queue /
  // Turns shaping on is caught before the page's own handler, kept as a draft and shown in the controls. Save then
  // hands each draft to the page's own code (the same change handler, saveWhen, or applySetting for flow groups),
  // one after another, waiting for each to finish. The header's Off / Monitor only / Active switch is not touched.
  function buildDrafts(){
    const shape=$("rsShape"), tag=$("rsTag"), fp=$("rsFirstPkt"), fpl=$("rsFirstPktLimit"), hold=$("shapeHold"), whenSeg=$("whenSeg");
    const LABEL=new Map([[$("auto"),"Auto-prioritize"],[$("autoShapeOn"),"Auto-prioritize"],[$("rsRecognize"),"Recognize saved flows"],
      [$("bulkDetect"),"Detect bulk transfers"],[$("rsDscp"),"Honor device DSCP tags"],[$("rsCore"),"Check for AnyFlowQoS updates daily"],[$("rsOwners"),"Check for network owner updates daily"],[$("rsHostname"),"Lightweight hostname recognition"],[fp,"Recognize saved flows"],[fpl,"Recognize saved flows"]].filter(([el])=>el));
    const STATUS=new Map([[$("auto"),"autoSave"],[$("autoShapeOn"),"autoShapeSave"],[$("rsRecognize"),"rsFollowStatus"],[$("bulkDetect"),"bulkSave"],[$("rsHostname"),"rsHostnameStatus"],[$("rsDscp"),"rsDscpStatus"],[$("rsCore"),"rsCoreStatus"],[$("rsOwners"),"rsOwnersStatus"],[fp,"rsFirstPktStatus"],[fpl,"rsFirstPktLimitStatus"]]);
    const checks=new Map();   // checkbox -> {orig,val}
    let turnon=null, when=null, holdD=null, replaying=false;
    const groups=new Map();   // group -> {queue?,cap?} (only the fields that differ from what is saved)
    const saved=g=>{try{return state.groups[g];}catch{return null;}};
    const groupNow=g=>({...saved(g),...groups.get(g)});
    function setGroup(g,field,val){
      const cur=saved(g);if(!cur)return;
      const d={...(groups.get(g) || {})};
      if((field==="cap"?!!cur.cap:field==="fallback"?cur.fallback || null:cur.queue)===val)delete d[field];else d[field]=val;
      if(Object.keys(d).length)groups.set(g,d);else groups.delete(g);
    }
    const lowLatency=q=>{try{return isLowLatency(q);}catch{return true;}};
    const qName=q=>{try{return queueLabel(q);}catch{return q;}};
    // Same question the page asks (in Classic on click; here when the choice is made, before Save).
    function okTrigger(g,before,after){
      const cur=saved(g);
      const asks=p=>p.cap && !lowLatency(p.queue) && (!cur.cap || p.queue!==cur.queue);
      if(!asks(after) || asks(before))return true;
      return window.confirm("Let this "+qName(after.queue)+" flow group turn shaping on?\n\nWhen a flow in "+g+" is active, FlowSense can apply your shaping rates to the line. The flow keeps its "+qName(after.queue)+" queue priority.");
    }
    function showGroup(g){
      const n=groupNow(g);
      const q=root.querySelector('#policies select[data-group="'+CSS.escape(g)+'"]'), c=root.querySelector('#policies input[data-cap="'+CSS.escape(g)+'"]');
      if(q && q.value!==n.queue)q.value=n.queue;
      if(q)syncGroupFallback(q.closest(".queue-cell").querySelector("[data-fallback]"),n.queue,n.fallback);
      if(c && c.checked!==n.cap)c.checked=n.cap;
    }
    // Shows the drafts in the controls (again after the page redraws them, e.g. the flow group list).
    function show(){
      for(const [el,d] of checks)if(el.checked!==d.val)el.checked=d.val;
      if(turnon){shape.checked=turnon.val.shape;tag.checked=turnon.val.tag;}
      if(when && whenSeg){
        for(const b of whenSeg.querySelectorAll("button[data-when]"))b.setAttribute("aria-checked",String(b.dataset.when===when.val));
        if(hold)hold.disabled=when.val!=="needed";
      }
      if(holdD && hold && hold.value!==holdD.val)hold.value=holdD.val;
      // Can start FlowSense shaping follows the drafts the way the page follows saved settings (Auto-prioritize on,
      // FlowSense chosen, not tag only).
      autoOffView();
      const as=$("autoShapeOn"), au=$("auto");
      if(as && au && !as.dataset.tagOff){
        let w;try{w=state.wan;}catch{w={};}
        const always=when?when.val==="always":w.always===true, mark=turnon?(!turnon.val.shape && turnon.val.tag):w.markOnly===true;
        as.disabled=always || mark || !au.checked;
        as.title=mark?"Tag traffic only never shapes, so this does not matter":always?"Always is selected under When to shape, so this setting is unused":!au.checked?"Turn on Auto-prioritize to use this":"";
      }
      for(const g of [...groups.keys()]){
        if(!saved(g)){groups.delete(g);continue;}   // renamed or deleted meanwhile
        showGroup(g);
      }
    }
    let after=()=>{};
    const changed=()=>{show();after();};
    function setCheck(el,val,orig){
      const d=checks.get(el) || {orig};
      d.val=val;el.checked=val;
      if(d.val===d.orig)checks.delete(el);else checks.set(el,d);
    }
    root.addEventListener("change",e=>{
      if(!active || replaying)return;
      const el=e.target;
      if(el===shape || el===tag){
        const orig=turnon?.orig || {shape:el===shape?!el.checked:shape.checked,tag:el===tag?!el.checked:tag.checked};
        if(el.checked)(el===shape?tag:shape).checked=false;   // the two choices exclude each other
        const val={shape:shape.checked,tag:tag.checked};
        turnon=val.shape===orig.shape && val.tag===orig.tag?null:{orig,val};
      }else if(LABEL.has(el))setCheck(el,el.checked,!el.checked);
      else if(el===hold){
        const orig=String(state.wan.holdSeconds ?? 120);
        holdD=el.value===orig?null:{orig,val:el.value};
      }else if(el.matches?.("#policies select[data-group],#policies select[data-fallback],#policies input[data-cap]")){
        const g=el.dataset.group || el.dataset.fallback || el.dataset.cap, field=el.dataset.group?"queue":el.dataset.fallback?"fallback":"cap", val=field==="cap"?el.checked:el.value || null;
        const before=groupNow(g), next={...before,[field]:val};
        if(saved(g) && okTrigger(g,before,next)){
          setGroup(g,field,val);
          if(field==="queue" && (val==="Best effort" || val===before.fallback))setGroup(g,"fallback",null);
        }
        // A full revert removes this group from the draft map before show() runs.
        if(saved(g) && !groups.has(g))showGroup(g);
      }else return;
      e.stopImmediatePropagation();
      changed();
    },true);
    root.addEventListener("click",e=>{
      if(!active || replaying)return;
      const b=e.target.closest?.("#whenSeg button[data-when],#enableGroupTriggers,#disableGroupTriggers");
      if(!b || b.disabled)return;
      e.stopImmediatePropagation();e.preventDefault();
      if(b.dataset.when){
        const orig=$("shapeWhen").value;
        when=b.dataset.when===orig?null:{orig,val:b.dataset.when};
        if(!when)try{syncWhenSeg();}catch{}
      }else{
        const on=b.id==="enableGroupTriggers";
        let all=[];try{all=Object.keys(state.groups);}catch{}
        const affected=all.filter(g=>groupNow(g).cap!==on);
        if(!affected.length)return;
        const included=(typeof queues!=="undefined"?queues:[]).filter(q=>affected.some(g=>groupNow(g).queue===q)).map(qName).join(", ");
        if(!window.confirm(on?"Enable shaping triggers for "+affected.length+" flow group"+(affected.length===1?"":"s")+"?\n\nQueues affected: "+included+". This includes groups hidden by filters. When their flows are active, FlowSense can apply your shaping rates. Each flow keeps its queue priority."
          :"Disable shaping triggers for "+affected.length+" flow group(s), including groups hidden by filters?"))return;
        affected.forEach(g=>setGroup(g,"cap",on));
      }
      changed();
    },true);
    const pol=$("policies");
    if(pol)new MutationObserver(()=>{if(active && groups.size)show();}).observe(pol,{childList:true,subtree:true});
    syncers.push(()=>{if(active)show();});

    const names=()=>[...new Set([fpEditor?.dirty() && "Recognize saved flows",turnon && "Turn it on",...[...checks.keys()].map(el=>LABEL.get(el)),(when || holdD) && "When to shape",groups.size && "Flow groups"].filter(Boolean))];
    const pending=()=>!!(fpEditor?.dirty() || turnon || when || holdD || checks.size || groups.size);
    // Rows that get the amber edge.
    function rows(){
      const out=fpEditor?.dirty()?[fpRow]:[];
      if(turnon)out.push(shape.closest("article")?.querySelector("h2.policy-step") || root.querySelector('.afq-cseg[aria-label="Turn it on"]')?.closest("h2"));
      for(const el of checks.keys())out.push(el===fp || el===fpl?fpRow:el.closest(".afq-row"));
      if(when)out.push(whenSeg?.closest("h2"));
      if(holdD)out.push(hold?.closest(".afq-row"));
      for(const g of groups.keys())out.push(root.querySelector('#policies [data-cap="'+CSS.escape(g)+'"]')?.closest(".group-row"));
      return out.filter(Boolean);
    }
    function discard(){
      fpEditor?.discard();
      for(const [el,d] of checks)el.checked=d.orig;
      if(turnon){shape.checked=turnon.orig.shape;tag.checked=turnon.orig.tag;}
      if(holdD && hold)hold.value=holdD.orig;
      checks.clear();turnon=when=holdD=null;
      try{syncWhenSeg();}catch{}
      if(groups.size){groups.clear();try{refreshPolicies();}catch{}}
    }
    // Hands one draft to the page and waits until its status says saved (or not).
    const sleep=ms=>new Promise(r=>setTimeout(r,ms));
    const busyNow=()=>{try{return applyingSetting;}catch{return false;}};
    async function step(statusId,start,name){
      const st=$(statusId);
      if(st)delete st.dataset.phase;
      replaying=true;
      try{await start();}catch(e){return "Not saved: "+name+" ("+e.message+")";}
      finally{replaying=false;}
      const t0=Date.now();
      while(Date.now()-t0<60000){
        const text=st?.textContent || "", phase=st?.dataset.phase;
        if(phase==="error" || /^(Not saved|Save unconfirmed|Router save unconfirmed|Router settings confirmed\. Could not|Could not)/.test(text))return text || "Not saved: "+name;
        if(Date.now()-t0>300 && !busyNow() && phase!=="busy" && !/Saving|Applying/.test(text))return true;
        await sleep(150);
      }
      return "Not saved: "+name+" took too long";
    }
    const fire=el=>{el.dispatchEvent(new Event("change",{bubbles:true}));};
    async function save(){
      // Auto-prioritize, When to shape, Recognize saved flows, flow groups, and Turn it on last: turning shaping off
      // locks the controls under it, so everything drafted there is saved first.
      for(const el of [$("auto"),$("autoShapeOn"),$("bulkDetect")]){
        const d=checks.get(el);if(!d)continue;
        el.checked=d.val;
        const r=await step(STATUS.get(el),()=>fire(el),LABEL.get(el));if(r!==true)return r;
        checks.delete(el);
      }
      if(when || holdD){
        if(when)$("shapeWhen").value=when.val;
        if(holdD)hold.value=holdD.val;
        const r=await step("whenSave",()=>saveWhen(),"When to shape");
        if(r!==true){$("shapeWhen").value=when?.orig ?? $("shapeWhen").value;return r;}
        when=holdD=null;
      }
      if(fpEditor?.dirty()){const result=await fpEditor.save();if(result!==true)return result;}
      for(const el of [$("rsRecognize"),fp,fpl,$("rsHostname"),$("rsDscp"),$("rsCore"),$("rsOwners")]){
        const d=checks.get(el);if(!d)continue;
        el.checked=d.val;
        const r=await step(STATUS.get(el),()=>fire(el),LABEL.get(el));if(r!==true)return r;
        checks.delete(el);
      }
      if(groups.size){
        const next=structuredClone(state.groups);
        for(const [g,d] of groups)if(next[g])Object.assign(next[g],d);
        const r=await step("groupTriggerSave",()=>applySetting("groups",next,"Flow groups","groupTriggerSave","✓ Saved · flow groups"),"Flow groups");
        if(r!==true)return r;
        groups.clear();
      }
      if(turnon){
        shape.checked=turnon.val.shape;tag.checked=turnon.val.tag;
        const el=turnon.val.shape?shape:turnon.val.tag?tag:turnon.orig.shape?shape:tag;
        const r=await step("rsStatus",()=>fire(el),"Turn it on");if(r!==true)return r;
        turnon=null;
      }
      return true;
    }
    return {touch:changed,pending,names,rows,discard,save,show,choice:id=>checks.get($(id))?.val,set:(el,v)=>{setCheck(el,v,el.checked);changed();},onChange:f=>{after=f;}};
  }

  // 0.9.64.85 One Save bar, like the mock. Shape your speeds (line speed, engine, rates, link-layer) and the
  // Automatic detection options collect changes; a bar at the bottom says what is waiting and saves or discards all of it.
  // Saving presses the page's own buttons one after another (Save line speed, Apply detection settings, Apply shaping
  // changes) and waits for each to finish, so the router gets exactly what those buttons send.
  // 0.9.64.87: the drafts (buildDrafts) join the bar, so every setting of this look waits for Save.
  function buildSaveBar(){
    const GROUPS=[
      {name:"Line speed",apply:$("saveLine"),status:$("lineSave"),discard:()=>{
        let w;try{w=state.wan;}catch{return;}
        for(const [id,key] of [["lineDown","lineDownKbps"],["lineUp","lineUpKbps"]]){const f=$(id);if(f)f.value=w?.[key]?w[key]/1000:"";}
        $("lineDown")?.dispatchEvent(new Event("input",{bubbles:true}));}},
      {name:"Automatic detection options",apply:$("applyThreshold"),status:$("thresholdSave"),discard:()=>$("discardDetection")?.click()},
      {name:"Shape your speeds",apply:$("applyWan"),status:$("wanSave"),discard:()=>$("discardWan")?.click()}
    ].filter(g=>g.apply);
    drafts=buildDrafts();
    const bar=h("div","afq-savebar afq-c-add");bar.setAttribute("role","region");bar.setAttribute("aria-label","Unsaved changes");
    const dot=h("span","afq-dot","●"), txt=h("span","afq-bartxt");
    const discard=h("button",null,"Discard"), save=h("button","primary","Save to router");discard.type=save.type="button";
    bar.append(dot,txt,discard,save);bar.hidden=true;root.append(bar);
    let busy=false, note="", noteUntil=0;
    const pending=()=>GROUPS.filter(g=>!g.apply.disabled || g.apply.hasAttribute("data-invalid") ||
      (g.apply.id==="applyThreshold" && !$("discardDetection").disabled) ||
      (g.apply.id==="applyWan" && !$("discardWan").disabled));
    // In page order, top to bottom.
    const ORDER=["Turn it on","Auto-prioritize","Lightweight hostname recognition","Detect bulk transfers","Automatic detection options","Line speed","Shape your speeds","When to shape","Recognize saved flows","Flow groups"];
    const names=()=>[...new Set([...pending().map(g=>g.name),...drafts.names()])].sort((a,b)=>ORDER.indexOf(a)-ORDER.indexOf(b));
    const sync=()=>{
      if(busy)return;
      const p=pending(), n=names(), now=Date.now();
      const error=fpEditor?.invalid()||$("laneError").textContent ||
        ($("saveLine").hasAttribute("data-invalid") && $("lineSave").textContent) ||
        (p.some(g=>g.apply.id==="applyThreshold" && g.apply.disabled) && ($("excludeError").textContent || $("bulkExcludeError").textContent || "Check the automatic detection settings."));
      // Keep the list available even when a validation message takes precedence.
      const summary=n.length?"Not saved yet: "+n.join(", "):"";
      if(bar.dataset.pending!==summary){
        if(summary){
          if(note.startsWith("✓") || note==="Changes discarded")note="";
          const previous=$("saveIndicator");
          if(previous?.classList.contains("ok"))previous.hidden=true;
        }
        bar.dataset.pending=summary;
      }
      save.disabled=!!error;
      if(error){txt.textContent=error;bar.hidden=false;bar.classList.remove("afq-ok");}
      else if(n.length){txt.textContent=(note && now<noteUntil?note+" · ":"")+summary;bar.hidden=false;bar.classList.remove("afq-ok");}
      else if(note && now<noteUntil){txt.textContent=note;bar.hidden=false;}
      else{bar.hidden=true;note="";}
      discard.hidden=save.hidden=!n.length;
      // Nothing waiting in Shape your speeds / the options: what the fields show now is what is saved.
      if(!p.length)snapshot();
      markChanged();
    };
    drafts.onChange(()=>setTimeout(sync,0));
    const sleep=ms=>new Promise(r=>setTimeout(r,ms));
    async function run(g){
      const before=g.status?.textContent || "";
      g.apply.click();
      const t0=Date.now();
      while(Date.now()-t0<45000){
        await sleep(200);
        const said=g.status?.textContent || "";
        if(said!==before && (g.status?.dataset.phase==="error" || /^(Not saved|Save unconfirmed)/.test(said)))return said;
        if(g.apply.disabled && !/Saving|Applying|…/.test(g.status?.textContent || ""))return true;
        const s=g.status?.textContent || "";
        const working=g.status?.dataset.phase==="busy" || /Saving|Applying|Checking|Reading|…/.test(s);
        if(Date.now()-t0>1500 && !working && !g.apply.disabled)return s && s!==before?s:"Not saved: "+g.name+" needs a look";
      }
      return g.apply.disabled || "Not saved: "+g.name+" took too long";
    }
    save.onclick=async()=>{
      if(busy)return;
      busy=true;save.disabled=discard.disabled=true;txt.textContent="Saving…";
      let problem="";
      for(const g of pending()){const r=await run(g);if(r!==true){problem=r;break;}}
      if(!problem && drafts.pending()){const r=await drafts.save();if(r!==true)problem=r;}
      busy=false;save.disabled=discard.disabled=false;
      note=problem || "✓ Saved to router";noteUntil=Date.now()+(problem?12000:3000);
      bar.classList.toggle("afq-ok",!problem);
      drafts.show();sync();
    };
    discard.onclick=()=>{for(const g of pending())g.discard();drafts.discard();note="Changes discarded";noteUntil=Date.now()+2500;setTimeout(sync,100);};
    discardAll=()=>{if(drafts.pending()){drafts.discard();note="";}};
    // Changed rows get the mock's amber edge (0.9.64.86: by comparing each control with its saved value, not by
    // clicks, so clicking through the engines marks only the one picked, and going back to the saved choice clears it).
    const areas=()=>[$("wanEditor"),$("autoArticle"),document.querySelector(".afq-card4")].filter(Boolean);
    const controls=()=>areas().flatMap(a=>[...a.querySelectorAll("input,select,textarea")]);
    const keyOf=el=>el.type==="radio"?"r:"+el.name:el.id?"#"+el.id:el.getAttribute("aria-label") || "";
    const valueOf=el=>el.type==="radio"?(document.querySelector('input[type=radio][name="'+el.name+'"]:checked')?.value || ""):el.type==="checkbox"?String(el.checked):el.value;
    let saved=null;
    const snapshot=()=>{saved=new Map();for(const el of controls()){const k=keyOf(el);if(k && !saved.has(k))saved.set(k,valueOf(el));}};
    // Where the edge goes: the picked engine card; Rate control's row for its (hidden) radios; else the control's row.
    function rowOf(el){
      if(el.type==="radio" && el.name==="enginePick")return document.querySelector('input[name="enginePick"]:checked')?.closest(".rate-option");
      if(el.type==="radio" && el.name==="rateModePick")return $("afqRateRow");
      return el.closest(".afq-row,.line-block,#hybridLanes,.afq-ce-head");
    }
    function markChanged(){
      const on=new Set(drafts.rows());
      for(const btn of root.querySelectorAll(".afq-row button[data-pending-edit]"))on.add(btn.closest(".afq-row"));
      if(saved)for(const el of controls()){
        const k=keyOf(el);
        if(!k || !saved.has(k) || saved.get(k)===valueOf(el))continue;
        // Keep markers under folded details and inactive sections. Skip transient picker UI.
        if(el.closest(".afq-pop") || el.matches(".afq-ce-preset,.afq-luci-control,#lcEngine"))continue;
        const r=rowOf(el);if(r)on.add(r);
        if(el.name==="enginePick" && $("lcEngine"))on.add($("lcEngine").closest(".lc-engine-row"));
      }
      root.querySelectorAll(".afq-changed").forEach(e=>{if(!on.has(e))e.classList.remove("afq-changed");});
      on.forEach(e=>e?.classList.add("afq-changed"));
    }
    const resync=()=>setTimeout(()=>{sync();},0);
    areas().forEach(a=>{a.addEventListener("input",resync,true);a.addEventListener("change",resync,true);});
    syncers.push(sync);
    // The per-card buttons are replaced by the bar in this look (Classic keeps them).
    hide(root.querySelector("#wanEditor>.wan-actions"),$("wanSave"),$("saveLine"));
  }

  let built=false, timer=0, active=false, fpEditor=null, fpRow=null, drafts=null, discardAll=()=>{};
  function place(on){
    if(on && !built){built=true;try{build();}catch(e){console.error("Console QoS layout",e);}}
    if(!built)return;
    // Drafts belong to this look: leaving it drops them (Classic saves as clicked, so it shows what is saved).
    if(!on && active)discardAll();

    active=on;
    for(const [s,el,mark] of slots){if(on)s.append(el);else mark.after(el);}
    clearInterval(timer);
    autoOffView();

    if(on){syncers.forEach(f=>{try{f();}catch{}});timer=setInterval(()=>syncers.forEach(f=>{try{f();}catch{}}),700);}
  }
  window.afqConsoleQos={place,choice:id=>active?drafts?.choice(id):undefined};
})();
