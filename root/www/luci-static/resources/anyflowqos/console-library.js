"use strict";
// Arrange the native Flow Library controls without duplicating their save handlers.
(()=>{
  const rows=document.getElementById("libraryRows");
  if(!rows)return;
  const app=rows.closest(".afq-app");
  const on=()=>!!app?.classList.contains("afq-console");
  const CH=[["rec","Recordings"],["join","Join signatures"],["servers","Servers"],["pot","Potential servers"],
    ["ports","Port restrictions"],["hosts","Hostname patterns"],["notes","Notes"]];
  const HELP={
    ports:"Only check these remote ports for this flow. Add optional labels for gameplay, voice or other traffic.",
    rec:"Each recording is a timed capture of this flow. Its numbers build the fingerprint used to recognize it. Click a row for the full details.",
    join:"How a connection to this flow starts: sizes, order and protocol markers only. The router learns them with First-packet inspection, or you add one from a live router UDP connection in Flow monitor (Inspect, then Add join signature…).",
    servers:"Learned recognition summarizes your recordings and observed servers. Add a manual rule to match specific endpoints.",
    pot:"Recent connections that matched this flow. Review, then add them as observed servers or dismiss.",
    hosts:"Saved hostname patterns identify this flow when the router observes a matching hostname.",
    notes:"Your own notes for this flow. Saved in the library on the router."
  };
  const current=new Map();   // flow key -> open section, kept across redraws
  const esc=s=>String(s ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const tip=t=>'<span class="tip float-tip" tabindex="0" role="note" aria-label="'+esc(t)+'" data-tip="'+esc(t)+'">?</span>';
  const profiles=()=>{try{return state.profiles || {};}catch{return {};}};
  const obsOf=p=>{try{return observations(p) || [];}catch{return [];}};
  const LANE={"Gaming":"game","Voice":"voice","Video":"video","Best effort":"best","Bulk":"bulk"};
  function laneOf(group){let q="";try{q=state.groups?.[group]?.queue || "";}catch{}return LANE[q] || "best";}
  function activeFlows(){
    const st=window.AFQ_STATUS, out=new Set();
    if(!st || Date.now()-(window.AFQ_STATUS_AT || 0)>15000)return out;
    for(const r of st.recognizer?.recognized || [])if(r.flow)out.add(r.flow);
    return out;
  }
  const when=t=>{const d=new Date(t);return isNaN(d)?"":d.toLocaleString([], {year:"numeric",month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});};
  const potCount=ev=>ev?.querySelectorAll("ul.potential-servers>li:not(.potential-head)").length || 0;

  // The page's own pieces, sorted into sections in the order renderLibrary writes them.
  function sortPieces(ev){
    const out={join:[],servers:[],pot:[],hosts:[],exp:null,drop:[]};
    for(const el of [...ev.children]){
      const head=el.querySelector(":scope>summary")?.textContent.trim()||"";
      if(el.matches("details[data-observed-servers]"))out.servers.push(el);
      else if(el.matches("details[data-hostname-rules]"))out.hosts.push(el);
      else if(el.matches("details.profile-export"))out.exp=el;
      else if(el.matches("details") && /^Join signatures/.test(head))out.join.push(el);
      else if(el.matches("details") && /^Potential servers/.test(head))out.pot.push(el);
      else out.drop.push(el);
    }
    return out;
  }
  function openInside(el){
    for(const d of [el,...el.querySelectorAll("details")])if(d.matches("details") && !d.classList.contains("profile-export"))d.open=true;
    el.classList.add("afq-bopen");
  }

  function recRows(key,p){
    const list=obsOf(p).map((s,i)=>({s,i})).sort((a,b)=>String(b.s.recordedAt || "").localeCompare(String(a.s.recordedAt || "")));
    if(!list.length)return '<p class="afq-bempty">No recordings yet. Use Analyze flow on the Flow monitor to record this flow.</p>';
    return '<table class="afq-btable"><thead><tr><th>Recording</th><th>Server endpoint</th><th class="num">Avg size</th><th class="num">Rate</th><th aria-label="Actions"></th></tr></thead><tbody>'+
      list.map(({s,i})=>{
        const from=(s.source==="router" || String(s.captureId || "").startsWith("Router conntrack"))?"router":"Windows";
        let ep="";try{ep=endpoint(s);}catch{}
        const remove=libraryTrash('data-remove-observation="'+i+'"',"Remove recording "+(i+1)+" for "+ep);
        return '<tr class="afq-brec" data-afq-rec="'+i+'"><td>'+libraryTimestamp(s.recordedAt,"Recording "+(i+1))+
          '<small>'+from+' · '+esc(s.durationSeconds ?? "—")+' s</small></td><td class="num">'+esc(ep)+'</td>'+
          '<td class="num"><span class="library-narrow">Avg size </span>'+esc(s.bytes ?? "—")+' B</td>'+
          '<td class="num"><span class="library-narrow">Rate </span>'+esc(s.pps ?? "—")+' pps</td>'+
          '<td class="afq-bact"><div class="library-actions"><button type="button" data-afq-rec="'+i+'">Details</button>'+remove+'</div></td></tr>';
      }).join("")+'</tbody></table>';
  }

  function book(details){
    const key=details.dataset.profile, p=profiles()[key], article=details.closest("article");
    const ev=details.querySelector(":scope>.profile-evidence");
    if(!p || !article || !ev || article.classList.contains("afq-book"))return;
    article.classList.add("afq-book");
    const limits=ev.querySelector("details[data-port-limits]");
    limits?.remove();
    const pieces=sortPieces(ev);
    const recs=obsOf(p).length, servers=(p.servers || []).length+(p.serverRules || []).length, pot=potCount(pieces.pot[0]);
    const ids=afqEntries.members(afqEntries.rootKey(key)), parent=afqEntries.master(p);
    const active=activeFlows(), now=ids.some(id=>active.has(profiles()[id].name));
    const meta=ids.length>1?ids.length+" entries"+(now?" · active now":""):[recs?recs+(recs===1?" recording":" recordings"):"",servers?servers+(servers===1?" server":" servers"):"",
      pot?pot+" potential":"",activeFlows().has(p.name)?"active now":""].filter(Boolean).join(" · ");
    const sum=details.querySelector(":scope>summary"), group=p.group || "Unassigned";
    sum.innerHTML='<span class="afq-bchev" aria-hidden="true">▶</span><strong>'+esc(parent.name)+'</strong><span class="afq-blane" data-lane="'+laneOf(group)+'">'+esc(group)+'</span><span class="afq-bmeta">'+esc(meta)+'</span>';
    if(now)sum.querySelector(".afq-bmeta").classList.add("afq-bnow");

    const sel=current.get(key) || "rec";
    const nav=document.createElement("nav");nav.className="afq-btoc";nav.setAttribute("aria-label","Flow data for "+p.name);
    nav.innerHTML='<div class="afq-btoc-h">Flow data</div>'+CH.map(([id,label],n)=>'<button type="button" data-afq-ch="'+id+'"'+(id===sel?' class="cur" aria-current="true"':'')+'><i>'+(n+1)+'</i><span>'+label+'</span>'+(id==="pot" && pot?'<b class="afq-bbadge">'+pot+'</b>':'')+'</button>').join("");
    const body=document.createElement("div");body.className="afq-bchaps";
    const chap=(id,n,label,right)=>{
      const c=document.createElement("section");c.className="afq-bchap"+(id===sel?" cur":"");c.dataset.afqChap=id;
      c.innerHTML='<h4><i>'+n+'</i>'+label+' '+tip(HELP[id])+'<span class="afq-bright"></span></h4>';
      if(right)c.querySelector(".afq-bright").append(...[].concat(right));
      body.append(c);return c;
    };
    const txt=(t,cls="afq-bsub")=>{const s=document.createElement("span");s.className=cls;s.textContent=t;return s;};

    // 1 Recordings: short rows from the saved recordings; Remove uses the page's own button (it asks first).
    const c1=chap("rec",1,"Recordings",txt(recs+(recs===1?" recording":" recordings")));
    c1.insertAdjacentHTML("beforeend",recRows(key,p));
    // 2 Join signatures
    const c2=chap("join",2,"Join signatures",txt("To add one: Flow monitor › Inspect a connection › Add join signature…"));
    if(pieces.join.length){for(const el of pieces.join){openInside(el);c2.append(el);}}
    else c2.insertAdjacentHTML("beforeend",'<p class="afq-bempty">No join signatures yet.</p>');
    const exp=pieces.exp;
    if(exp){const title=exp.querySelector(":scope>summary");if(title)title.textContent="Export…";exp.classList.add("afq-bexport");}
    const serversChapter=chap("servers",3,"Servers",exp?[exp]:[]);
    for(const el of pieces.servers){el.open=true;el.classList.add("afq-bopen");serversChapter.append(el);}
    // 4 Potential servers: Add all / Dismiss all in the header.
    const potHead=pieces.pot[0]?.querySelector("li.potential-head");
    const c4=chap("pot",4,"Potential servers",potHead?[...potHead.querySelectorAll("button")]:[]);
    potHead?.remove();
    if(pieces.pot.length){for(const el of pieces.pot){openInside(el);c4.append(el);}}
    else c4.insertAdjacentHTML("beforeend",'<p class="afq-bempty">None right now. The router lists servers here that look like this flow.</p>');
    const ports=chap("ports",5,"Port restrictions",txt(p.portRestrictions?.enabled?"On":"Off"));
    if(limits){openInside(limits);ports.append(limits);}
    const hosts=chap("hosts",6,"Applications and hostnames",txt((p.application?p.application+" · ":"")+String((p.hostnames || []).length)+" hostnames"));
    for(const el of pieces.hosts){openInside(el);hosts.append(el);}

    // 7 Notes (new): saved in the library on the router.
    const c7=chap("notes",7,"Notes");
    c7.insertAdjacentHTML("beforeend",'<textarea class="afq-bnotes" maxlength="2000" rows="4" aria-label="Notes for '+esc(p.name)+'" placeholder="Add notes for this flow">'+esc(p.notes || "")+'</textarea><div class="afq-bnotes-bar"><button type="button" data-afq-notes-save disabled>Save notes</button><small role="status"></small></div>');

    for(const el of pieces.drop)el.remove();
    ev.replaceChildren(nav,body);
    ev.classList.add("afq-bbody");
  }

  // Search also finds servers, server notes and flow notes (the page's own search looks at names only).
  function filterMore(){
    if(!on())return;
    const term=(document.getElementById("librarySearch")?.value || "").trim().toLowerCase();
    const group=document.getElementById("libraryGroup")?.value || "";
    const all=rows.querySelectorAll("details[data-profile]");
    let count=0;
    for(const d of all){
      const p=profiles()[d.dataset.profile];
      if(!p)continue;
      const hay=afqEntries.members(afqEntries.rootKey(d.dataset.profile)).map(k=>{const p=profiles()[k];return [afqEntries.title(p),p.notes,...(p.servers || []),...(p.serverRules || []).flatMap(r=>[ruleText(r),r.note]),...Object.values(p.serverNotes || {})].join("\n");}).join("\n").toLowerCase();
      const vis=(!term || hay.includes(term)) && (!group || (p.group || "Unassigned")===group);
      d.closest("article").hidden=!vis;
      if(vis)count++;
    }
    const c=document.getElementById("libraryCount");if(c)c.textContent=count+" of "+all.length+" saved flows";
    const n=document.getElementById("noLibraryMatches");if(n)n.hidden=count>0 || all.length===0;
  }
  // Session evidence only. A short library or a shared STUN signature alone
  // never generates a flag. Treat each saved entry as a separate model.
  function recordingHint(details,active){
    const sum=details.querySelector(":scope>summary");
    if(!sum || !details.closest(".afq-book"))return;
    const matches=afqEntries.members(afqEntries.rootKey(details.dataset.profile))
      .map(k=>profiles()[k]).filter(p=>p && p.enabled!==false && active.has(p.name) &&
        obsOf(p).filter(s=>s.protocol==="UDP" && s.meanFrameBytes?.up>0 && s.meanFrameBytes?.down>0).length>=3);
    const old=sum.querySelector(".afq-recording-hint");
    if(!matches.length){old?.remove();return;}
    const names=matches.map(p=>p.entryLabel||p.name).join(", ");
    const message=names+" had two sustained changes in packet size during the same game connection. Record the game during that activity to help recognize it next time.";
    if(old?.dataset.tip===message)return;
    old?.remove();
    const flag=document.createElement("button");
    flag.type="button";
    flag.className="afq-recording-hint float-tip";
    flag.textContent="⚑";
    flag.dataset.tip=message;
    flag.setAttribute("aria-label",message);
    flag.setAttribute("aria-expanded","false");
    flag.style.cssText="color:#d59a30;background:none;border:0;padding:2px 5px;font-size:18px;line-height:1.2";
    flag.onclick=e=>{
      e.preventDefault();e.stopPropagation();
      const open=flag.getAttribute("aria-expanded")!=="true";
      flag.setAttribute("aria-expanded",String(open));
      flag.textContent=open?"⚑ "+message:"⚑";
      flag.style.fontSize=open?"13px":"18px";
      flag.style.whiteSpace="normal";flag.style.textAlign="left";
    };
    sum.querySelector("strong")?.after(flag);
  }
  function updateRecordingHints(){
    if(!on())return;
    const active=new Set();
    if(Date.now()-(window.AFQ_STATUS_AT||0)<15000)
      for(const r of window.AFQ_STATUS?.recognizer?.recognized||[])
        if(r.recordingHint && r.flowActive && !r.detect_only)active.add(r.flow);
    if(!active.size && !rows.querySelector(".afq-recording-hint"))return;
    for(const d of rows.querySelectorAll("details[data-profile]"))recordingHint(d,active);
  }
  document.addEventListener("routerstatus",updateRecordingHints);

  function decorate(){
    if(!on())return;
    for(const d of rows.querySelectorAll("details[data-profile]"))book(d);
    filterMore();
    updateRecordingHints();
  }
  new MutationObserver(decorate).observe(rows,{childList:true});
  document.getElementById("librarySearch")?.addEventListener("input",filterMore);
  document.getElementById("libraryGroup")?.addEventListener("change",filterMore);

  function recDetails(details,i){
    const p=profiles()[details.dataset.profile], s=obsOf(p)[i];
    if(!p || !s || typeof show!=="function")return;
    let body="";try{body=evidence(s);}catch{}
    show('<div class="afq-recdlg"><div class="afq-recdlg-h"><h2>Recording details</h2>'+libraryTrash('id="afqRecRemove"',"Remove recording "+(i+1)+" for "+p.name)+'</div><p><strong>'+esc(p.name)+' · '+esc(when(s.recordedAt))+'</strong></p>'+body+'</div>');
    document.getElementById("afqRecRemove").onclick=()=>{
      dialog.close();
      details.querySelector('[data-remove-observation="'+i+'"]')?.click();   // the page's own Remove: it asks first
    };
  }
  rows.addEventListener("click",async e=>{
    if(!on())return;
    const d=e.target.closest("details[data-profile]");
    if(!d)return;
    const ch=e.target.closest("[data-afq-ch]");
    if(ch){
      const id=ch.dataset.afqCh;current.set(d.dataset.profile,id);
      for(const b of d.querySelectorAll("[data-afq-ch]")){const cur=b===ch;b.classList.toggle("cur",cur);if(cur)b.setAttribute("aria-current","true");else b.removeAttribute("aria-current");}
      for(const c of d.querySelectorAll(".afq-bchap"))c.classList.toggle("cur",c.dataset.afqChap===id);
      return;
    }
    if(e.target.closest("[data-remove-observation]"))return;
    const rec=e.target.closest("[data-afq-rec]");
    if(rec){recDetails(d,Number(rec.dataset.afqRec));return;}
    const save=e.target.closest("[data-afq-notes-save]");
    if(save){
      const key=d.dataset.profile, p=profiles()[key], box=d.querySelector(".afq-bnotes");
      if(!p || !box)return;
      const notes=box.value.trim(), next={...p};
      if(notes)next.notes=notes;else delete next.notes;
      state.profiles={...state.profiles,[key]:next};
      current.set(key,"notes");
      persist();   // the same save as every library change: browser copy, then the router's library file
    }
  });
  rows.addEventListener("input",e=>{
    const box=e.target.closest(".afq-bnotes");
    if(!box)return;
    const d=box.closest("details[data-profile]"), p=profiles()[d.dataset.profile];
    const btn=d.querySelector("[data-afq-notes-save]");
    if(btn)btn.disabled=box.value.trim()===(p?.notes || "");
  });

  // Page head as in the mock: one-line lead, "+ Create flow" at the top right; search finds servers and notes.
  const head=document.querySelector("#library>.heading"), lead=head?.querySelector("p"), newBtn=document.getElementById("newManualFlow");
  const search=document.getElementById("librarySearch");
  const origLead=lead?.innerHTML, origPh=search?.placeholder, origNew=newBtn?.textContent;
  const newHome=document.createComment("afq-new-flow");newBtn?.before(newHome);
  function place(console){
    if(console){
      if(lead)lead.innerHTML='Open a flow to review its recordings, servers and join signatures.';
      if(search)search.placeholder="Search flows, servers, notes";
      if(newBtn && head){newBtn.textContent="+ Create flow";newBtn.classList.add("afq-bnew");head.append(newBtn);}
      setTimeout(decorate,0);   // the look's class is switched after this runs
    }else{
      if(lead && origLead!=null)lead.innerHTML=origLead;
      if(search && origPh!=null)search.placeholder=origPh;
      if(newBtn){newBtn.textContent=origNew;newBtn.classList.remove("afq-bnew");newHome.after(newBtn);}
      if(rows.querySelector(".afq-book") && typeof renderLibrary==="function")renderLibrary();
    }
  }
  window.afqConsoleLibrary={place};
})();
