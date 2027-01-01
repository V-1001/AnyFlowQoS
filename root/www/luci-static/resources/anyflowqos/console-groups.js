"use strict";
// 0.9.64.88 Console look, Flow groups: the mock v7 page. One card: search, "N flow groups · N protected", Shaping
// triggers Enable all / Disable all and "+ Add flow group" in its header, then the group table with a funnel filter on
// Queue, Turns shaping on and Status, switches for Turns shaping on, and "N · N active" under Saved flows.
// Built from the page's own controls: the search box, the Enable all / Disable all / Add flow group buttons, the save
// status and the table (#policies, drawn by app.js) are moved into the card while the Console look shows and put back
// for Classic, so every save is still the page's own code (and console-qos.js keeps Queue and Turns shaping on as
// drafts until Save). New here, page only: the funnel filters (they only hide rows, nothing is saved) and the active
// count, read from the router status the page already polls (recognizer.recognized). Nothing new runs on the router.
// 0.9.64.90: Match on shows "· no devices" in amber when every device group a flow group matches on is empty (the router
// then matches no device for it), and the count line says how many flow groups that is.
// console.js calls window.afqConsoleGroups.place(true|false) whenever the look changes.
(()=>{
  const root=document.querySelector(".afq-app"), list=document.querySelector("#rules>.group-list"), pol=document.getElementById("policies");
  if(!root || !list || !pol)return;
  const $=id=>document.getElementById(id);
  const h=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e;};
  const clean=el=>(el?.textContent || "").replace(/\s+/g," ").trim();
  const FUNNEL='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4h18l-7 8.5V19l-4 2v-8.5z"/></svg>';

  // The card. Real elements are moved in (slot) and back to where they were (a comment marks the spot).
  const card=h("div","afq-gcard");
  const hd=h("div","afq-ghd"), x=h("div","afq-gx");
  const count=h("span","afq-gcount");count.setAttribute("role","status");
  const chip=h("span","afq-gchip");chip.hidden=true;
  hd.append(count,x);
  card.append(hd,chip);
  const moved=[];   // [element, home marker, console-only changes undo]
  function move(el,into,before){
    if(!el)return;
    const mark=document.createComment("afq-groups:"+(el.id || el.className));
    moved.push([el,mark,into,before]);
  }
  const search=$("groupSearch");
  move(search,hd,count);
  const trig=h("span","afq-gtrig","Shaping triggers");
  x.append(trig);
  move($("enableGroupTriggers"),x);
  move($("disableGroupTriggers"),x);
  move($("groupTriggerSave"),x);
  move($("addGroup"),x);
  move($("queueMigrationNote"),card);
  move(pol,card);
  // Console-only wording on the moved controls (Classic gets its own back).
  const WORDS=[[$("enableGroupTriggers"),"Enable all"],[$("disableGroupTriggers"),"Disable all"],[$("addGroup"),"+ Add new flow group"]].filter(([el])=>el);
  const classicWords=new Map(WORDS.map(([el])=>[el,el.textContent]));

  // Funnel filters: columns 1 Queue, 2 Turns shaping on, 3 Status of the table. Each keeps the values it hides, so a
  // value that shows up later (a new queue choice, a new status) is shown until it is filtered out.
  const COLS={1:{name:"Queue",val:r=>{const s=r.querySelector("select[data-group]");return s?.selectedOptions[0]?.textContent || s?.value || "";}},
              2:{name:"Turns shaping on",val:r=>r.querySelector("input[data-cap]")?.checked?"Yes":"No"},
              3:{name:"Status",val:r=>clean(r.querySelector(".group-status"))}};
  const hidden={1:new Set(),2:new Set(),3:new Set()};
  let onlyTriggers=false;
  const rowsOf=()=>[...pol.querySelectorAll(".group-row:not(.group-head)")];
  const pop=h("div","afq-pop afq-gpop");pop.hidden=true;pop.setAttribute("role","dialog");
  let popCol=null;
  function openFilter(col,btn){
    if(!pop.hidden && popCol===col){closePop();return;}
    popCol=col;
    const vals=[...new Set(rowsOf().map(COLS[col].val))].sort((a,b)=>a.localeCompare(b));
    pop.replaceChildren(h("div","afq-gpop-t","Show only"));
    pop.setAttribute("aria-label","Filter "+COLS[col].name);
    for(const v of vals){
      const l=h("label"), c=h("input");c.type="checkbox";c.value=v;c.checked=!hidden[col].has(v);
      l.append(c," ",v);pop.append(l);
    }
    const f=h("div","afq-gpop-f"), all=h("button","afq-gbtn afq-ghost","Select all"), ok=h("button","afq-gbtn afq-pri","Apply filter");
    all.type=ok.type="button";
    all.onclick=()=>pop.querySelectorAll("input").forEach(c=>c.checked=true);
    ok.onclick=()=>{
      hidden[col]=new Set([...pop.querySelectorAll("input:not(:checked)")].map(c=>c.value));
      if(col===2)onlyTriggers=false;
      closePop();decorate();
    };
    f.append(all,ok);pop.append(f);
    pop.hidden=false;
    const r=btn.getBoundingClientRect();
    pop.style.left=Math.max(8,Math.min(r.left,innerWidth-pop.offsetWidth-8))+"px";pop.style.top=(r.bottom+6)+"px";
    pop.querySelector("input")?.focus();
  }
  function closePop(){pop.hidden=true;popCol=null;}
  document.addEventListener("click",e=>{if(!pop.hidden && !pop.contains(e.target) && !e.target.closest?.(".afq-gfi"))closePop();},true);
  document.addEventListener("keydown",e=>{if(e.key==="Escape" && !pop.hidden)closePop();});
  addEventListener("scroll",()=>{if(!pop.hidden)closePop();},{passive:true});
  function clearFilters(){for(const k in hidden)hidden[k].clear();onlyTriggers=false;decorate();}

  // Saved flows "N · N active": saved flows of the group the router recognizes right now (each flow counted once).
  function activeByGroup(){
    const st=window.AFQ_STATUS, out={};
    if(!st || Date.now()-(window.AFQ_STATUS_AT || 0)>15000)return null;
    let profiles={};try{profiles=state.profiles || {};}catch{}
    const groupOf=new Map(Object.values(profiles).map(p=>[p.name,p.group]));
    const seen=new Set();
    for(const r of st.recognizer?.recognized || []){
      const g=groupOf.get(r.flow);
      if(!g || seen.has(r.flow))continue;
      seen.add(r.flow);out[g]=(out[g] || 0)+1;
    }
    return out;
  }

  // After every redraw of the table (app.js rebuilds it): funnels in the header, switches, active counts, filters,
  // the count line. Only changes what differs, so its own changes do not start it again.
  let active=false;
  function decorate(){
    if(!active)return;
    const head=pol.querySelector(".group-head");
    if(head)for(const col of Object.keys(COLS)){
      const cell=head.children[col];
      if(!cell)continue;
      let fi=cell.querySelector(".afq-gfi");
      if(!fi){
        fi=h("button","afq-gfi");fi.type="button";fi.innerHTML=FUNNEL;
        fi.title="Filter "+COLS[col].name;fi.setAttribute("aria-label","Filter "+COLS[col].name);
        fi.onclick=e=>{e.stopPropagation();openFilter(col,fi);};
        cell.append(fi);
      }
      const on=hidden[col].size>0 || (col==="2" && onlyTriggers);
      if(fi.classList.contains("act")!==on)fi.classList.toggle("act",on);
    }
    const act=activeByGroup();
    let shown=0, prot=0, noDev=0;
    const rows=rowsOf();
    for(const r of rows){
      const keep=Object.keys(COLS).every(col=>!hidden[col].has(COLS[col].val(r))) && (!onlyTriggers || COLS[2].val(r)==="Yes");
      if(r.classList.contains("afq-gout")===keep)r.classList.toggle("afq-gout",!keep);
      if(keep)shown++;
      const flows=r.querySelector(".group-flows"), g=r.querySelector("[data-delete-group]")?.dataset.deleteGroup;
      const match=r.querySelector(".match-on");
      if(match && g){
        let ids=null;try{ids=state.groups[g]?.deviceGroups;}catch{}
        let none=false;try{none=Array.isArray(ids) && !flowMatchMembers(g)?.length;}catch{}
        if(none)noDev++;
        let w=match.querySelector(".afq-gnodev");
        if(none && !w){
          // Before the ▾ of the page's "Gaming PCs ▾".
          w=h("span","afq-gnodev"," · no devices");
          const tn=[...match.childNodes].find(n=>n.nodeType===3 && / ▾$/.test(n.data));
          if(tn){tn.data=tn.data.replace(/ ▾$/,"");match.insertBefore(document.createTextNode(" ▾"),tn.nextSibling);match.insertBefore(w,tn.nextSibling);}
          else match.append(w);
        }
        if(w)w.hidden=!none;
        // Status: a group that matches no device is not protected by anything, whatever its queue.
        const st=r.querySelector(".group-status");
        if(st && none && !r.querySelector("[data-policy-device]") && !st.classList.contains("afq-gnodevst")){
          st.classList.remove("ok");st.classList.add("afq-gnodevst","warn");
          st.textContent="⚠ No devices";
          st.dataset.tip="Match on has no devices, so this group's saved flows match nothing and get no priority. Add devices under Device groups, or choose All devices under Match on.";
        }
        const t=none?(ids.length?"The device groups this flow group matches on have no devices, so its saved flows match nothing. Add devices under Device groups, or choose All devices.":"No device group is chosen, so its saved flows match nothing. Choose All devices or a device group."):"";
        if(match.title!==t)match.title=t;
        if(match.classList.contains("afq-gwarn")!==none)match.classList.toggle("afq-gwarn",none);
      }
      if(r.querySelector(".group-status.ok"))prot++;
      if(flows && g){
        let a=flows.querySelector(".afq-gact");
        const n=act?.[g] || 0;
        if(n && !a){a=h("span","afq-gact");flows.append(a);}
        if(a){const t=n?" · ✓ "+n+" active":"";if(a.textContent!==t)a.textContent=t;a.hidden=!n;}
      }
    }
    const total=rows.length;
    const text=(shown<total?"Showing "+shown+" of "+total+" flow groups":total+" flow group"+(total===1?"":"s"))+(prot?" · "+prot+" protected":"")+(noDev?" · ⚠ "+noDev+" match"+(noDev===1?"es":"")+" no devices":"");
    if(count.dataset.text!==text){
      count.dataset.text=text;count.textContent=text.replace(/ · ⚠ .*$/,"");
      if(noDev)count.append(h("span","afq-gwarntext"," · ⚠ "+noDev+" match"+(noDev===1?"es":"")+" no devices"));
      if(shown<total){const c=h("button","afq-link afq-gclear","Clear filters");c.type="button";c.onclick=clearFilters;count.append(" · ",c);}
    }
    chip.hidden=!onlyTriggers;
  }
  chip.innerHTML='Showing: Turns shaping on <button type="button" aria-label="Show all flow groups">✕</button>';
  chip.querySelector("button").onclick=()=>{onlyTriggers=false;decorate();};
  new MutationObserver(()=>{if(active)decorate();}).observe(pol,{childList:true,subtree:true,characterData:true});
  pol.addEventListener("change",()=>setTimeout(decorate,0));
  setInterval(decorate,2000);

  let built=false;
  function build(){
    built=true;
    list.prepend(card);root.append(pop);
    for(const m of moved)m[0].before(m[1]);
  }
  function place(on){
    if(on && !built)build();
    if(!built)return;
    active=on;
    for(const [el,mark,into,before] of moved){
      if(on){if(before)into.insertBefore(el,before);else into.append(el);}
      else mark.after(el);
    }
    for(const [el,text] of WORDS)el.textContent=on?text:classicWords.get(el);
    if(search)search.placeholder=on?"Search flow groups":"Name";
    card.hidden=!on;
    if(on){
      // The page's own single-choice filters (Classic's filter row) would hide rows this look cannot show: clear them.
      let changed=false;
      for(const id of ["groupQueueFilter","groupShapeFilter","groupStatusFilter"]){const s=$(id);if(s && s.value){s.value="";changed=true;}}
      if(changed)$("groupQueueFilter")?.dispatchEvent(new Event("change"));
      decorate();
    }else closePop();
  }
  // QoS settings › When to shape › "Change in Flow groups ›": the groups that turn shaping on, like the mock.
  function showTriggers(){onlyTriggers=true;decorate();}
  window.afqConsoleGroups={place,showTriggers};
})();
