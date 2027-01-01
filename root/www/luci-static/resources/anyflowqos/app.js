"use strict";
// Reuse the original form inputs and their save handlers. A top-layer panel
// stays inside the form in the DOM without moving the surrounding settings.
window.afqPick=(()=>{
  const make=(tag,cls,text)=>{
    const node=document.createElement(tag);node.className=cls;
    if(text!=null)node.textContent=text;
    return node;
  };
  const set=(node,value)=>{if(node.textContent!==value)node.textContent=value};
  let active=null;
  function position(panel,button){
    const r=button.getBoundingClientRect(),w=document.documentElement.clientWidth,h=innerHeight;
    const width=panel.offsetWidth,height=panel.offsetHeight;
    panel.style.left=Math.max(8,Math.min(w-width-8,r.right-width))+"px";
    panel.style.top=Math.max(8,Math.min(h-height-8,r.bottom+6+height<=h-8?r.bottom+6:r.top-height-6>=8?r.top-height-6:h-height-8))+"px";
  }
  // Follow the trigger, including scrollable tables. Native popovers live in
  // the top layer and do not move with their trigger automatically.
  function follow(panel,trigger,close){
    let button,stopped=false;
    const visible=new IntersectionObserver(entries=>{
      const last=entries[entries.length-1];
      if(!stopped&&last.target===button&&!last.isIntersecting){
        if(trigger()!==button)move();
        else close();
      }
    });
    const size=new ResizeObserver(move);
    function move(){
      if(stopped)return;
      const next=trigger();
      if(!next?.isConnected||!next.getClientRects().length||!panel.isConnected){close();return}
      if(next!==button){
        if(button){visible.unobserve(button);size.unobserve(button)}
        button=next;
        visible.observe(button);size.observe(button);
      }
      position(panel,button);
    }
    const scroll=e=>{if(!panel.contains(e.target))move()};
    document.addEventListener("scroll",scroll,true);
    window.addEventListener("resize",move);
    size.observe(panel);
    const stop=()=>{
      stopped=true;
      size.disconnect();visible.disconnect();
      document.removeEventListener("scroll",scroll,true);
      window.removeEventListener("resize",move);
    };
    return {move,stop};
  }
  function hide(panel){
    if(active?.panel!==panel)return;
    active.tracking.stop();
    active.button.setAttribute("aria-expanded","false");
    active=null;
    if(panel.matches(":popover-open"))panel.hidePopover();
    panel.hidden=true;
  }
  function open(panel,button,dismiss){
    if(active&&active.panel!==panel)active.dismiss();
    if(active)hide(active.panel);
    panel.popover="manual";panel.hidden=false;
    panel.showPopover();
    button.setAttribute("aria-expanded","true");
    const cancel=()=>{hide(panel);dismiss()};
    const tracking=follow(panel,()=>button,cancel);
    active={panel,button,dismiss:cancel,tracking};
    tracking.move();
    const input=panel.querySelector('input[type=search]');
    if(input&&!input.hidden)input.focus({preventScroll:true});
  }
  document.addEventListener("pointerdown",e=>{
    if(active&&!active.panel.contains(e.target)&&!active.button.contains(e.target))active.dismiss();
  },true);
  document.addEventListener("keydown",e=>{
    if(active&&e.key==="Escape"){
      const {button,dismiss}=active;e.preventDefault();e.stopPropagation();dismiss();button.focus({preventScroll:true});
    }
  },true);
  function setup(panel,placeholder,selector,done){
    panel.classList.add("afq-choice");
    const search=make("input","ac-find"),empty=make("small","ac-empty","No matches");
    search.type="search";search.placeholder=placeholder;search.setAttribute("aria-label",placeholder);
    panel.prepend(search);empty.hidden=true;
    const foot=make("div","ac-footer"),total=make("small","ac-count");
    total.setAttribute("aria-live","polite");
    foot.append(total,done);panel.append(empty,foot);
    function filter(){
      const term=search.value.trim().toLowerCase();
      let n=0;
      for(const row of panel.querySelectorAll(selector)){
        const box=row.querySelector("input");
        const visible=!term||(row.textContent+" "+(box?.value||"")).toLowerCase().includes(term);
        row.classList.toggle("ac-away",!visible);if(visible&&!row.hidden)n++;
      }
      empty.hidden=!term||!!n;
    }
    search.oninput=filter;
    return {search,total,filter,reset(){search.value="";filter()}};
  }
  function groups(ids){
    const covered=new Map();
    for(const id of ids){
      const g=state.deviceGroups?.[id];
      for(const addr of Object.keys(g?.members||{})){
        const mac=addr.toLowerCase();
        if(!covered.has(mac))covered.set(mac,[]);
        covered.get(mac).push(g.name);
      }
    }
    return covered;
  }
  function number(n){return n+" device"+(n===1?"":"s")}
  function detector(k,exclude,box,btn,done){
    const ui=setup(box,"Find a group or device",".auto-device-choices label",done);
    const body=make("div","ac-list");
    for(const child of [...box.children])if(child.matches(".afq-slot,.afq-exclude-manual"))body.append(child);
    ui.search.after(body);
    const close=()=>{hide(box);btn.focus({preventScroll:true})};
    done.onclick=close;
    function update(){
      const d=detectorDeviceDraft(k), all=!exclude&&d.scope==="all";
      const ids=exclude?d.neverIds:d.ids,covered=groups(ids),blocked=groups(d.neverIds);
      const members=new Set([...covered.keys(),...(exclude?d.neverMacs:d.macs).map(m=>m.toLowerCase())]);
      if(!exclude)for(const mac of [...blocked.keys(),...d.neverMacs])members.delete(mac.toLowerCase());
      const rules=exclude?document.getElementById(k+"Exclude").value.split(String.fromCharCode(10)).filter(s=>s.trim()).length:0;
      const label=all?"All devices":number(members.size)+(exclude?" excluded":" selected")+(rules?" · "+rules+" rule"+(rules===1?"":"s"):"");
      set(ui.total,label);
      if(!box.hidden){
        const container=box.querySelector(".auto-device-choices");
        container.hidden=all;ui.search.hidden=all;
        for(const el of container.querySelectorAll("[data-group]")){
          const row=el.closest("label");
          row.dataset.members=Object.keys(state.deviceGroups?.[el.value]?.members||{}).length;
        }
        for(const el of container.querySelectorAll("[data-mac]")){
          const mac=el.value.toLowerCase(),row=el.closest("label");
          let info=row.querySelector(".ac-info");
          if(!info){
            info=make("small","ac-info");const name=make("span","ac-name");
            for(const child of [...row.childNodes])if(child.nodeType===3){name.append(child);break}
            name.append(info);row.append(name);
          }
          const denied=!exclude&&(blocked.has(mac)||d.neverMacs.includes(mac));
          const via=denied?blocked.get(mac):covered.get(mac);
          set(info,via?(denied||exclude?"Excluded by ":"Included by ")+via.join(", "):denied?"Excluded":"");
          el.indeterminate=!!via&&!denied&&!detectorDirectChoice(el);
        }
        ui.filter();
      }
      return label;
    }
    btn.onclick=()=>{
      if(!box.hidden)return close();
      box.hidden=false;ui.reset();update();open(box,btn,()=>{box.hidden=true});
    };
    box.addEventListener("change",update);
    return update;
  }
  function match(box,anchor){
    const ui=setup(box,"Find a device group","#matchChoices label",box.lastElementChild);
    function sync(){
      const ids=[];
      for(const el of box.querySelectorAll("#matchChoices input")){
        el.closest("label").dataset.members=Object.keys(state.deviceGroups?.[el.value]?.members||{}).length;
        if(el.checked)ids.push(el.value);
      }
      const all=box.querySelector("#matchChoices").disabled;
      ui.search.hidden=all;
      set(ui.total,all?"All devices":number(groups(ids).size)+" matched");
      ui.filter();
    }
    box.addEventListener("change",sync);sync();
    box.reopen=button=>{sync();open(box,button,()=>{button.setAttribute("aria-expanded","false");box.remove()})};
    box.reopen(anchor);
  }
  function details(container,button,panel,refresh){
    panel.classList.add("afq-choice");panel.hidden=true;
    button.classList.add("ac-trigger");
    container.addEventListener("toggle",()=>{
      if(container.open&&!container.hidden){
        refresh();
        open(panel,button,()=>{container.open=false});
      }else hide(panel);
    });
    return ()=>{hide(panel);container.open=false;button.focus({preventScroll:true})};
  }
  return {open,hide,position,follow,setup,detector,match,details,groups,number,make,set};
})();


"use strict";
// SPDX-License-Identifier: GPL-3.0-or-later
// Labels are local annotations on an already-recognized flow. Only the
// protocol and remote port intervals belong in the router policy.
"use strict";
window.afqPorts=(()=>{
  const compiled=new WeakMap();
  function parse(rows){
    if(!Array.isArray(rows)||!rows.length||rows.length>32)throw Error("Enter at least one range, up to 32 in total.");
    const spans=[];
    const clean=rows.map((r,i)=>{
      const protocol=r?.protocol,label=(r?.label??"").trim(),prefix="Row "+(i+1)+" · ";
      if(!["UDP","TCP"].includes(protocol))throw Error(prefix+"Choose UDP or TCP.");
      if(label.length>40||/[\x00-\x1f]/.test(label))throw Error(prefix+"Use up to 40 characters for the label.");
      if(typeof r.ports!=="string"||r.ports.length>400)throw Error(prefix+"Enter a port or a comma-separated list of ranges.");
      const ports=r.ports.split(",").map(part=>{
        const m=/^(\d{1,5})(?:\s*[-–]\s*(\d{1,5}))?$/.exec(part.trim());
        if(!m)throw Error(prefix+"Use port numbers or ranges, e.g. 7000-8000, 8180-8181.");
        const lo=Number(m[1]),hi=Number(m[2]??m[1]);
        if(lo<1||hi>65535||hi<lo)throw Error(prefix+"Use 1 to 65535, lowest port first.");
        if(spans.length>=32)throw Error("Use up to 32 port ranges in total.");
        for(const s of spans){
          if(protocol!==s.protocol||s.hi<lo||s.lo>hi)continue;
          if(s.lo===lo&&s.hi===hi)throw Error(prefix+"That range is already listed.");
          if(!((lo>=s.lo&&hi<=s.hi)||(s.lo>=lo&&s.hi<=hi)))
            throw Error(prefix+"Split overlapping ranges or put the smaller range entirely inside the larger one.");
        }
        spans.push({protocol,lo,hi,label});
        return lo===hi?String(lo):lo+"-"+hi;
      }).join(",");
      return {protocol,ports,label};
    });
    return {rows:clean,spans:spans.sort((a,b)=>(a.hi-a.lo)-(b.hi-b.lo))};
  }
  function rules(profile){
    const value=profile?.portRestrictions;
    if(value==null||value.enabled===false)return null;
    if(value.enabled!==true)throw Error("Invalid port restriction setting.");
    if(!compiled.has(value))compiled.set(value,parse(value.rows));
    return compiled.get(value);
  }
  function wire(profile){
    return rules(profile)?.rows.map(r=>r.protocol.toLowerCase()+" "+r.ports)||[];
  }
  function lookup(p,proto,port){
    let active;
    try{active=rules(p);}catch{return false;}
    if(!active)return null;
    const n=Number(port);
    return Number.isInteger(n)&&active.spans.find(s=>s.protocol===proto&&s.lo<=n&&n<=s.hi)||false;
  }
  const allows=(p,proto,port)=>lookup(p,proto,port)!==false;
  function intersect(p,rule){
    const protocol=rule.protocol==="Both"?"any":rule.protocol||"any";
    const active=rules(p);
    if(!active)return [{protocol,ports:rule.ports||[]}];
    const out=[];
    for(const transport of ["TCP","UDP"]){
      if(protocol!=="any"&&protocol.toUpperCase()!==transport)continue;
      const ports=[];
      for(const [a,b] of rule.ports?.length?rule.ports:[[1,65535]]){
        for(const s of active.spans){
          if(s.protocol!==transport)continue;
          const lo=Math.max(a,s.lo),hi=Math.min(b,s.hi);
          if(lo<=hi)ports.push([lo,hi]);
        }
      }
      if(ports.length)out.push({protocol:transport,ports});
    }
    return out;
  }
  function hint(p,proto,port){
    const hit=lookup(p,proto,port);
    if(hit===false)return "Outside this flow’s port restrictions. This connection cannot match it.";
    if(!hit)return "";
    return (hit.label?"Port label · "+hit.label+" · ":"")+"Allowed port. Check the connection evidence before saving.";
  }
  function summary(key,p){
    const enabled=p.portRestrictions?.enabled===true;
    let rows=[];
    try{rows=rules(p)?.rows||[];}catch{}
    const lines=rows.map(r=>'<div>'+escapeText(r.protocol+' '+r.ports+(r.label?' · '+r.label:''))+'</div>').join("");
    return '<details data-port-limits><summary>Port restrictions · '+(enabled?'On':'Off')+'</summary>'+
      '<p>'+(enabled?'Only these remote ports can match. Other evidence is still required.':'Any remote port can be checked against this flow.')+'</p>'+
      lines+'<button type="button" data-edit-ports="'+escapeText(key)+'">Edit port restrictions</button></details>';
  }
  function edit(key){
    const p=state.profiles[key];if(!p)return;
    const before=JSON.stringify(p.portRestrictions);
    show('<h2>Port restrictions</h2><p>'+escapeText(p.name)+'</p>'+
      '<label><input type="checkbox" id="restrictPorts"> Only recognize this flow on the ports below</label>'+
      '<p>Use the server’s port. A port alone never identifies the flow. Only the protocols listed can match.</p>'+
      '<div id="portChoices"><table id="portRanges" aria-label="Allowed port ranges">'+
        '<thead><tr><th scope="col" id="portProtocol">Protocol</th><th scope="col" id="portNumbers">Remote ports</th>'+
        '<th scope="col" id="portLabel">Label (optional)</th><th scope="col" aria-label="Remove"></th></tr></thead>'+
        '<tbody id="portRows"></tbody></table><button type="button" id="addPortRow">Add range</button>'+
      '<p>Optional labels are notes for reviewing evidence. The narrowest matching range supplies the note. Connections shows the saved flow name.</p></div>'+
      '<p id="portsStatus" role="status"></p><button class="primary" type="button" id="savePortRows">Save port restrictions</button> '+
      '<button type="button" id="cancelPortRows">Cancel</button>');
    const enabled=$("restrictPorts"),list=$("portRows"),message=$("portsStatus"),save=$("savePortRows");
    enabled.checked=p.portRestrictions?.enabled===true;
    $("cancelPortRows").onclick=()=>dialog.close();
    const update=()=>{
      $("portChoices").hidden=!enabled.checked;
      $("addPortRow").disabled=list.childElementCount>=32;
      list.querySelectorAll("button").forEach((button,i)=>button.setAttribute("aria-label","Remove range "+(i+1)));
      message.textContent=enabled.checked?"This also limits saved servers, manual rules and join signatures.":"This flow can match any remote port using its usual evidence.";
    };
    function add(row={}){
      const line=document.createElement("tr");
      line.innerHTML='<td><select aria-labelledby="portProtocol"><option>UDP</option><option>TCP</option></select></td>'+
        '<td><input aria-labelledby="portNumbers" type="text" maxlength="400" placeholder="7000-8000, 8180-8181"></td>'+
        '<td class="port-label"><input aria-labelledby="portLabel" type="text" maxlength="40" placeholder="In-game voice"></td>'+
        '<td><button type="button" class="group-delete" title="Remove range">'+
          '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/></svg></button></td>';
      const [proto,ports,label,remove]=line.querySelectorAll("select,input,button");
      proto.value=row.protocol||"UDP";ports.value=row.ports||"";label.value=row.label||"";
      remove.onclick=()=>{
        const neighbor=line.nextElementSibling||line.previousElementSibling;
        line.remove();update();
        (neighbor?.querySelector("button")||$("addPortRow")).focus();
      };
      list.append(line);update();
    }
    const previous=p.portRestrictions?.rows;
    if(Array.isArray(previous)&&previous.length)previous.forEach(add);else add();
    enabled.onchange=update;$("addPortRow").onclick=()=>add();
    save.onclick=async()=>{
      const current=state.profiles[key];
      if(!current||current.name!==p.name||JSON.stringify(current.portRestrictions)!==before){
        message.textContent="This flow changed. Reopen it to review the current settings.";return;
      }
      let rows=Array.isArray(previous)?previous:[];
      if(enabled.checked){
        try{rows=parse([...list.children].map(line=>{
          const [protocol,ports,label]=line.querySelectorAll("select,input");
          return {protocol:protocol.value,ports:ports.value,label:label.value};
        })).rows;}catch(err){message.textContent=err.message;return;}
      }
      save.disabled=true;
      const profile={...current,portRestrictions:{enabled:enabled.checked,rows}};
      if(typeof saveFlowEvidence==="function"){
        const error=await saveFlowEvidence(key,profile,"Port restrictions saved");
        if(error){message.textContent=error;save.disabled=false;}
      }else{
        const profiles={...state.profiles,[key]:profile};
        try{localStorage.setItem("anyflow-demo-v1",JSON.stringify({...state,profiles}));}
        catch{message.textContent="Could not save in this browser.";save.disabled=false;return;}
        state.profiles=profiles;refreshPolicies();
        if(await confirmDialogSave())dialog.close();
      }
    };
  }
  document.addEventListener("click",e=>{
    const button=e.target.closest?.("button[data-edit-ports]");
    if(button&&button.closest("#libraryRows"))edit(button.dataset.editPorts);
  });
  return {parse,wire,allows,intersect,hint,summary,edit};
})();

// Review-only metadata. Never put sightings, device addresses or ports into the saved signature.
const joinObservations=(()=>{
  const device=address=>String(address||"").replace(/:\d+$/,"");
  const same=(a,b)=>a===b||!!(window.afqJoins?.matches(a,b)&&afqJoins.matches(b,a));
  // Match in both directions. A broad signature covering a stronger one
  // does not make the two interchangeable when selecting evidence to save.
  function groups(rows){
    const list=[],seen=new Set();
    for(const row of rows){
      if(!row.sig||!row.local||!row.remote||!row.proto)continue;
      const id=JSON.stringify([row.proto,row.local,row.remote,row.first??null]);
      if(seen.has(id))continue;
      seen.add(id);
      let group=list.find(g=>g.proto===row.proto&&same(g.sig,row.sig));
      if(!group){
        group={sig:row.sig,proto:row.proto,rows:[]};
        list.push(group);
      }
      group.rows.push(row);
    }
    return list;
  }
  function count(recent,local,proto,sig){
    const rows=recent.filter(x=>x.sig&&device(x.local)===device(local)&&(x.proto||"UDP")===proto&&same(sig,x.sig));
    return new Set(rows.map(x=>JSON.stringify([x.local,x.remote,x.first]))).size;
  }
  // The cache holds the most recent lifetime for a tuple. Require that
  // the selected opening was already present at the start of the segment.
  function opening(recent,peer){
    const rows=recent.filter(x=>x.local===peer.local&&x.remote===peer.remote&&
      (x.proto||"UDP")===peer.proto&&x.sig&&Number.isInteger(x.first)&&x.first>0&&
      x.first<=peer.start&&(x.ended==null||x.ended>=peer.start));
    return rows.length===1?rows[0]:null;
  }
  async function recorded(draft){
    const peers=draft.joinPeers||[];
    const result=await AFQ.ubus("joins");
    if(!result?.on||!Array.isArray(result.joins))return [];
    const found=[];
    for(const [i,s] of draft.samples.entries()){
      const peer=peers[i]||(!peers.length&&draft.samples.length===1?{local:draft.local,remote:draft.remote}:null);
      if(!peer?.local||device(peer.local)!==device(draft.local))continue;
      const server=endpoint(s),remote=afqJoins.remoteOf(server);
      if(!remote||remote!==peer.remote)continue;
      const start=Math.floor(Date.parse(s.recordedAt)/1000);
      const item=opening(result.joins,{...peer,proto:s.protocol,start});
      if(item)found.push({...item,server,proto:s.protocol});
    }
    return groups(found).map(g=>({sig:g.sig,servers:[...new Set(g.rows.map(x=>x.server))],
      count:count(result.joins,draft.local,g.proto,g.sig)}));
  }
  const recentText=n=>"Times observed · "+n+" in recent openings on this device";
  return {groups,count,opening,recorded,recentText};
})();

// SPDX-License-Identifier: GPL-3.0-or-later
// One server view for both layouts. The existing evidence and manual-rule
// handlers still own all profile changes. View state stays in this page.
"use strict";
const afqServers=(()=>{
  const views=new Map();
  const esc=value=>escapeText(String(value??""));
  function matchHelp(manual=false){
    const text=manual?"Match the listed addresses, protocol and ports immediately. Flow port restrictions still apply.":
      "Match this exact server, protocol and port immediately. Flow port restrictions still apply.";
    return `<span class="tip float-tip" tabindex="0" role="note" aria-label="${text}" data-tip="${text}">?</span>`;
  }
  function view(key){
    if(!views.has(key))views.set(key,{source:"all",collapsed:false});
    return views.get(key);
  }
  function ownerText(owner){
    if(!owner)return "";
    if(typeof owner==="string")return owner;
    return [owner.org||owner.name,owner.asn?"AS"+owner.asn:""].filter(Boolean).join(" · ")+(owner.shared?" (shared host)":"");
  }
  function serverOwner(server,p){
    const ref=parseServer(server);
    const owner=p.serverOwners?.[server]||observations(p).find(s=>endpoint(s)===server)?.owner||
      p.potentialServers?.find(s=>s.server===server)?.owner||(ref&&ownerOf(ref));
    return ownerText(owner);
  }
  function caption(server,p){
    return [serverOwner(server,p),p.serverNotes?.[server]].filter(Boolean).join(" · ");
  }
  function refreshNote(form,p){
    const address=form.closest("[data-server-source]")?.querySelector(".afqs-address");
    if(!address)return;
    const text=caption(form.dataset.serverNote,p);
    let label=address.querySelector("small");
    if(!text){label?.remove();return;}
    if(!label)label=address.appendChild(document.createElement("small"));
    label.textContent=text;
  }
  function summary(model,p,prefs){
    const entries=Object.entries(model);
    const blocks=entries.map(([proto,m])=>{
      const ports=m.ports.size===1?String(m.minPort):m.scattered?
        `${m.ports.size} distinct · No range inferred`:`${m.minPort}–${m.maxPort} (${m.ports.size} seen)`;
      const fields=[
        [proto+" ports seen",ports],
        ["Network owner",[...m.owners.values()].map(ownerText).join(", ")||"Unknown"],
        ["Typical upload",m.upMean?Math.round(m.upMean)+" B / packet":"No sample"]
      ];
      return '<dl>'+fields.map(([k,v])=>`<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")+'</dl>';
    }).join("");
    return `<details class="afqs-learned" ${prefs.collapsed?"":"open"}>
      <summary>Learned recognition</summary>
      <div class="afqs-evidence">
        ${blocks||'<p>No saved recordings or observed servers in scope yet.</p>'}
        <div class="afqs-foot"><small>Port restrictions ${p.portRestrictions?.enabled?"on":"off"}${entries.length?" · Recordings and observed servers inform recognition. They don’t set port limits.":""}</small>
        ${entries.length?'<button type="button" data-copy-learned aria-label="Copy learned recognition">Copy</button>':""}</div>
      </div></details>`;
  }
  function row(source,server,secondary,match,details,remove,hidden){
    const observed=source==="observed";
    return `<li data-server-source="${source}" ${hidden?"hidden":""}>
      <div class="afqs-line">
        <div class="afqs-address"><code>${esc(server)}</code>${secondary?`<small>${esc(secondary)}</small>`:""}</div>
        <span class="afqs-source">${observed?"Observed":"Manual"}</span>
        ${match}
        <span class="library-actions"><button type="button" data-server-more aria-expanded="false" aria-label="Details for ${esc(server)}">Details</button>${remove}</span>
      </div>
      <div class="afqs-extra" hidden>${details}</div>
    </li>`;
  }
  function html(key,p,opened,model){
    const id=esc(key),prefs=view(key),observed=p.servers||[],manual=p.serverRules||[];
    const total=observed.length+manual.length;
    const sources=[["all","All",total],["observed","Observed",observed.length],["manual","Manual",manual.length]];
    // Reveal new entries if the current filter would hide them after saving.
    if((prefs.source==="observed"&&manual.length>prefs.manual)||
       (prefs.source==="manual"&&observed.length>prefs.observed))prefs.source="all";
    prefs.observed=observed.length;
    prefs.manual=manual.length;
    if(!sources.some(([s,,n])=>s===prefs.source&&n))prefs.source="all";
    const hidden=s=>prefs.source!=="all"&&prefs.source!==s;
    const selected=endpointSelection(key,p);
    const observedRows=observed.map(server=>{
      const safe=esc(server),note=esc(p.serverNotes?.[server]);
      const match=`<label><input type="checkbox" data-match-server="${safe}" ${selected.has(server)!==(p.matchingServers||[]).includes(server)?"data-pending-edit":""} aria-label="Match endpoint ${safe}" ${selected.has(server)?"checked":""}><span class="afqs-local">Match endpoint${matchHelp()}</span></label>`;
      const details=`${serverHistory(p,server)}${serverJoinHtml(id,p,server)}
        <form data-server-note="${safe}">
          <input type="text" maxlength="240" aria-label="Note for ${safe}" placeholder="Add a note" value="${note}">
          <button type="submit" disabled>Save note</button><small role="status"></small>
        </form>`;
      const remove=libraryTrash('data-remove-server="'+safe+'"',"Remove observed server "+server);
      return row("observed",server,caption(server,p),match,details,remove,hidden("observed"));
    }).join("");
    const manualRows=manual.map(rule=>{
      const rid=esc(rule.id),text=ruleText(rule);
      const match=`<label><input type="checkbox" data-rule-match="${id}" data-rule="${rid}" aria-label="Match rule ${esc(text)}" ${rule.match?"checked":""}><span class="afqs-local">Match endpoint${matchHelp(true)}</span></label>`;
      const details='<small>Manual rule · Changes to Match endpoint save immediately.</small>';
      const remove=libraryTrash('data-remove-rule="'+id+'" data-rule="'+rid+'"',"Remove manual rule "+text);
      return row("manual",text,rule.note,match,details,remove,hidden("manual"));
    }).join("");
    const filters=sources.map(([source,title,n])=>`<button type="button" data-source-filter="${source}" aria-pressed="${prefs.source===source}" ${n?"":"disabled"}>${title} (${n})</button>`).join("");
    const disabled=endpointDrafts.has(key)?"":"disabled";
    return `<details class="afqs" data-observed-servers="${id}" ${opened?"open":""}>
      <summary>Servers (${total})</summary>
      ${summary(model,p,prefs)}
      <div class="afqs-bar"><strong>Saved servers (${total})</strong>
        <button type="button" data-add-rules="${id}">+ Add server</button></div>
      ${total?`<div class="afqs-filters" role="group" aria-label="Filter servers by source">${filters}</div>
        <small class="afqs-help">${[observed.length?"Use Apply to save observed endpoint changes.":"",manual.length?"Manual rules save immediately.":""].filter(Boolean).join(" ")}</small>
        <div class="afqs-actions" ${!observed.length||hidden("observed")?"hidden":""}>
          ${matchAllHtml(key,p)}
          <button type="button" data-apply-endpoints="${id}" ${disabled}>Apply endpoint changes</button>
          <button type="button" data-discard-endpoints="${id}" ${disabled}>Discard</button>
        </div>
        <div class="afqs-line library-columns"><span>Server</span><span>Source</span><span>Match endpoint ${matchHelp(true)}</span></div>
        <ul class="afqs-list">${observedRows}${manualRows}</ul>`:'<p>No saved servers. Add a rule or review a connection in Potential servers.</p>'}
    </details>`;
  }
  function filter(section,source){
    view(section.dataset.observedServers).source=source;
    for(const button of section.querySelectorAll("[data-source-filter]"))
      button.setAttribute("aria-pressed",String(button.dataset.sourceFilter===source));
    for(const item of section.querySelectorAll("[data-server-source]"))
      item.hidden=source!=="all"&&source!==item.dataset.serverSource;
    section.querySelector(".afqs-actions").hidden=source==="manual"||!section.querySelector("[data-match-server]");
  }
  async function copy(button){
    const box=button.closest(".afqs-evidence");
    const text=[...box.querySelectorAll("dl")].map(block=>[...block.querySelectorAll("div")].map(field=>
      field.querySelector("dt").textContent+" · "+field.querySelector("dd").textContent).join("\n")).join("\n\n");
    let ok=false;
    try{await navigator.clipboard.writeText(text);ok=true;}catch{
      // The router may be accessed over HTTP without the Clipboard API.
      const area=document.createElement("textarea");
      area.value=text;area.setAttribute("aria-label","Learned recognition to copy");area.readOnly=true;
      box.querySelector("textarea")?.remove();box.append(area);area.select();
      try{ok=document.execCommand("copy");}catch{}
      if(ok){area.remove();button.focus();}
    }
    button.textContent=ok?"Copied":"Select and copy below";
    setTimeout(()=>{button.textContent="Copy";},1800);
  }
  const rows=document.getElementById("libraryRows");
  rows?.addEventListener("toggle",e=>{
    if(e.target.matches(".afqs-learned")&&e.target.isConnected)
      view(e.target.closest(".afqs").dataset.observedServers).collapsed=!e.target.open;
  },true);
  rows?.addEventListener("click",e=>{
    const button=e.target.closest("button");
    const section=button?.closest(".afqs");
    if(!section)return;
    if(button.hasAttribute("data-source-filter"))filter(section,button.dataset.sourceFilter);
    if(button.hasAttribute("data-copy-learned"))copy(button);
    if(button.hasAttribute("data-server-more")){
      const panel=button.closest("li").querySelector(".afqs-extra");
      panel.hidden=!panel.hidden;
      button.setAttribute("aria-expanded",String(!panel.hidden));
      button.textContent=panel.hidden?"Details":"Close";
    }
  });
  return {html,refreshNote};
})();

const endpointDrafts=new Map();
const joinDrafts=new Map();
function syncJoinSelection(section){
  const key=section.dataset.joinSettings,p=state.profiles[key];
  if(!p)return;
  const saved=new Set(p.disabledJoins || []),changes=joinDrafts.get(key);
  const boxes=[...section.querySelectorAll("[data-match-join]")];
  const present=new Set(boxes.map(box=>box.dataset.matchJoin));
  if(changes){
    for(const [sig,on] of changes)if(!present.has(sig)||on===!saved.has(sig))changes.delete(sig);
    if(!changes.size)joinDrafts.delete(key);
  }
  let count=0;
  for(const box of boxes){
    const sig=box.dataset.matchJoin;
    box.checked=changes?.get(sig) ?? !saved.has(sig);
    box.toggleAttribute("data-pending-edit",box.checked===saved.has(sig));
    if(box.checked)count++;
  }
  const all=section.querySelector("[data-join-all]");
  if(all){
    all.checked=count===boxes.length;
    all.indeterminate=count>0 && count<boxes.length;
  }
  for(const button of section.querySelectorAll("[data-apply-joins],[data-discard-joins]"))button.disabled=!joinDrafts.has(key);
}
function stageJoinSelection(box){
  const section=box.closest("[data-join-settings]"),key=section.dataset.joinSettings;
  const changes=joinDrafts.get(key) || new Map();
  const targets=box.hasAttribute("data-join-all")?section.querySelectorAll("[data-match-join]"):[box];
  for(const target of targets)changes.set(target.dataset.matchJoin,box.checked);
  joinDrafts.set(key,changes);
  syncJoinSelection(section);
}
function finishJoinSelection(action){
  const section=action.closest("[data-join-settings]"),key=section.dataset.joinSettings;
  const p=state.profiles[key],changes=joinDrafts.get(key);
  if(!p||!changes)return;
  if(action.hasAttribute("data-discard-joins")){
    joinDrafts.delete(key);syncJoinSelection(section);return;
  }
  const disabled=new Set(p.disabledJoins || []);
  for(const [sig,on] of changes)on?disabled.delete(sig):disabled.add(sig);
  const profiles={...state.profiles,[key]:{...p,disabledJoins:[...disabled]}};
  try{localStorage.setItem("anyflow-demo-v1",JSON.stringify({...state,profiles}));}
  catch{show("<h2>Could not save signature settings</h2>");return;}
  state.profiles=profiles;joinDrafts.delete(key);
  refreshPolicies();
  const current=[...$("libraryRows").querySelectorAll("[data-join-settings]")].find(el=>el.dataset.joinSettings===key);
  if(current)current.open=true;
}

// Flow groups view (QoS settings › Flow groups): sort column and search, remembered in this browser.
const groupView={sort:"queue",desc:false,q:""};
try{Object.assign(groupView,JSON.parse(localStorage.getItem("anyflow-group-view")) || {});}catch{}
const $ = id => document.getElementById(id);
const devices = ["Gaming PC", "Second PC"];
const queues = ["Gaming", "Voice", "Video", "Buffered video", "Best effort", "Bulk"];
const initial = {
  auto: false,
  // First-install flow groups. Gaming -> Gaming (Low Latency), Voice -> Voice (Low Latency), Streaming -> Video,
  // Everything else -> Best effort, Downloads -> Bulk (gives way to everything else).
  groups: {Gaming: {queue: "Gaming", cap: true}, Voice: {queue: "Voice", cap: true}, Streaming: {queue: "Video", cap: false},
           "Everything else": {queue: "Best effort", cap: false}, Downloads: {queue: "Bulk", cap: false}},
  deviceGroups: typeof starterDeviceGroups==="function" ? starterDeviceGroups() : {},
  profiles: {},
  groupSchemaVersion: 2
};
// SPDX-License-Identifier: GPL-3.0-or-later
// A Flow's original profile is its first entry, preserving existing opening
// evidence and Watcher identity. Other entries have separate observation stores.
// The Library links them by key. The router still sees its normal named models.
const afqEntries=(()=>{
  const selected=new Map();
  const rootKey=(k,list=state.profiles)=>list[k]?.entryOf || k;
  const master=p=>p?.entryOf?state.profiles[p.entryOf]||p:p;
  const members=(key,list=state.profiles)=>[key,...Object.keys(list).filter(k=>list[k].entryOf===key)];
  const roots=(list=state.profiles)=>Object.entries(list).filter(([,p])=>!p.entryOf);
  const title=p=>p?.entryLabel?master(p).name+" · "+p.entryLabel:p?.name;
  const current=k=>state.profiles[selected.get(k)]?.entryOf===k?selected.get(k):k;
  function select(k){
    if(!state.profiles[k])return;
    const owner=rootKey(k);
    if(k===owner)selected.delete(owner);else selected.set(owner,k);
  }
  // Keep independent, simple names for the existing 32-character Watcher format.
  // Leave room for the entry on long titles. Never silently merge collisions.
  function modelName(parent,label){
    const short=label.slice(0,Math.min(25,Math.max(16,29-parent.length))).trimEnd();
    return parent.slice(0,29-short.length).trimEnd()+" ("+short+")";
  }
  function inherited(parent,child){
    return {...child,group:parent.group,enabled:parent.enabled!==false,applyPriority:parent.applyPriority!==false};
  }
  function policy(key,next,list=state.profiles){
    const profiles={...list,[key]:next};
    for(const child of members(key,list).slice(1)){
      const p=list[child];
      profiles[child]=inherited(next,p);
      if(list[key].name!==next.name)profiles[child].name=modelName(next.name,p.entryLabel);
    }
    return profiles;
  }
  const valid=s=>typeof s==="string" && /^[A-Za-z0-9 _.()+-]{1,32}$/.test(s) && !!s.trim();
  function issue(profiles,key){
    const ids=members(key,profiles), labels=new Set(), names=new Set();
    const family=new Set(ids);
    const normalized=n=>String(n).replace(/[^A-Za-z0-9 _.()+-]/g,"-").slice(0,32).toLowerCase();
    for(const [k,p] of Object.entries(profiles))if(!family.has(k))names.add(normalized(p.name));
    for(const k of ids){
      const p=profiles[k],n=normalized(p.name);
      if(names.has(n))return "That name conflicts with another Flow or entry. Try a shorter or more distinctive name.";
      names.add(n);
      if(ids.length===1 && !p.entryLabel)continue;
      if(!valid(p.entryLabel))return "Use up to 32 letters, numbers, spaces or . _ ( ) + - for each entry.";
      const label=p.entryLabel.toLowerCase();
      if(labels.has(label))return "Give each entry a different name.";
      labels.add(label);
    }
    return "";
  }
  function validate(list){
    for(const [key,p] of Object.entries(list||{})){
      if(!p?.entryOf)continue;
      const parent=Object.hasOwn(list,p.entryOf)&&list[p.entryOf];
      if(!parent || parent.entryOf || !parent.entryLabel || !p.entryLabel || parent.group!==p.group ||
        (parent.enabled!==false)!==(p.enabled!==false) || (parent.applyPriority!==false)!==(p.applyPriority!==false))
        throw Error("Invalid recognition entry or inconsistent Flow policy. Check the Flow Library backup.");
    }
    for(const [key,p] of roots(list||{}))if(p.entryLabel){
      const problem=issue(list,key);if(problem)throw Error(problem);
    }
  }
  function strip(owner,k){
    const ids=members(owner),p=state.profiles[k],esc=escapeText;
    const choices=ids.length===1 && !p.entryLabel?"":ids.map(id=>
      '<button type="button" data-entry-select="'+esc(id)+'" aria-pressed="'+(id===k)+'">'+esc(state.profiles[id].entryLabel)+'</button>').join("");
    return '<div class="afq-entries"><div class="afq-entry-row"><strong>Recognition</strong>'+
      choices+'<button type="button" data-entry-action="add">+ Add entry</button>'+
      (p.entryLabel?'<button type="button" data-entry-action="rename">Rename entry</button>':"")+
      (p.entryOf?libraryTrash('data-entry-action="remove"',"Remove "+p.entryLabel):"")+'</div>'+
      '<small>'+(choices?"Each entry has its own evidence and port restrictions. All use this Flow’s group and priority settings.":
      "Add an entry to recognize another part of this Flow, such as in-game voice.")+'</small></div>';
  }
  function reopen(k){
    select(k);
    renderLibrary();
    const d=Array.from($("libraryRows").querySelectorAll("details[data-profile]")).find(el=>el.dataset.profile===k);
    if(!d)return;
    if(d.closest("article").hidden)$("resetLibrary").click();
    d.open=true;
    (d.querySelector('[data-entry-select][aria-pressed="true"]')||d.querySelector("summary")).focus({preventScroll:true});
  }
  function edit(k,action){
    const owner=rootKey(k),parent=state.profiles[owner],p=state.profiles[k];
    if(!p||!parent)return;
    const add=action==="add",remove=action==="remove",first=add&&!parent.entryLabel;
    if(remove&&k===owner)return;
    const heading=add?"Add recognition entry":remove?"Remove recognition entry?":"Rename recognition entry";
    const button=add?"Add entry":remove?"Remove entry":"Save name";
    const field=(id,label,value)=>'<label>'+label+'<input type="text" id="'+id+'" maxlength="32" required value="'+escapeText(value)+'"></label>';
    show('<h2>'+heading+'</h2><form id="entryForm"><p><strong>'+escapeText(parent.name)+'</strong> · '+escapeText(parent.group||"Unassigned")+'</p>'+
      (remove?'<p>This deletes the evidence and port restrictions for <strong>'+escapeText(p.entryLabel)+'</strong>. The other entries stay in this Flow.</p>':
      (first?field("entryFirst","Existing evidence",parent.group==="Gaming"?"Gameplay":"Main"):"")+field("entryLabel",add?"New entry name":"Entry name",add?"":p.entryLabel)+
      (add?'<p>The new entry starts empty. Add its own evidence from Connections, Discovery or the Flow Library. Existing evidence stays where it is.</p>':""))+
      '<button class="primary">'+button+'</button> <button type="button" id="entryCancel">Cancel</button><p role="status" id="entryMessage"></p></form>');
    $("entryCancel").onclick=()=>dialog.close();
    if(!remove){$("entryLabel").placeholder="Voice chat";$("entryLabel").select();}
    $("entryForm").onsubmit=async ev=>{
      ev.preventDefault();
      const message=$("entryMessage");
      if(state.profiles[k]!==p||state.profiles[owner]!==parent){message.textContent="This Flow changed. Reopen the entry to continue.";return;}
      let target=k;
      const profiles={...state.profiles};
      if(remove){
        delete profiles[k];target=owner;
      }else{
        const label=$("entryLabel").value.trim();
        if(first)profiles[owner]={...parent,entryLabel:$("entryFirst").value.trim()};
        if(add){
          target="entry-"+crypto.randomUUID();
          profiles[target]=inherited(parent,{entryOf:owner,samples:[],servers:[],createdByHand:new Date().toISOString()});
        }
        profiles[target]={...profiles[target],entryLabel:label,name:target===owner?parent.name:modelName(parent.name,label)};
      }
      const problem=issue(profiles,owner);
      if(problem){message.textContent=problem;return;}
      const sessions=remove?state.sessions.map(s=>s===k?"new":s):state.sessions;
      try{localStorage.setItem("anyflow-demo-v1",JSON.stringify({...state,profiles,sessions}));}
      catch{message.textContent="Could not save this change in this browser.";return;}
      if(remove){endpointDrafts.delete(k);selected.delete(owner);}
      Object.assign(state,{profiles,sessions});
      select(target);syncSessions();refreshPolicies();
      if(await confirmDialogSave()){dialog.close();reopen(target);}
    };
  }
  function handle(event){
    const button=event.target.closest("[data-entry-select],[data-entry-action]");
    if(!button)return false;
    const d=button.closest("[data-profile]"),k=d.dataset.profile;
    if(d.querySelector(".afq-bnotes") && d.querySelector("[data-afq-notes-save]:not(:disabled)") &&
        !confirm("Discard unsaved notes and continue?"))return true;
    if(button.dataset.entrySelect)reopen(button.dataset.entrySelect);
    else edit(k,button.dataset.entryAction);
    return true;
  }
  // Import a whole family or skip it. Never attach imported children to a
  // different local Flow that happened to use the same key or name.
  function merge(existing,incoming){
    const profiles={...existing},parents=[];
    const names=new Set(Object.values(existing).map(p=>p.name.toLowerCase()));
    let skipped=0;
    for(const [root,p] of roots(incoming)){
      const ids=members(root,incoming);
      if(ids.some(id=>names.has(incoming[id].name.toLowerCase()))){skipped++;continue;}
      let target;
      for(const id of ids){
        const key=id in profiles?"flow-"+crypto.randomUUID():id;
        if(id===root)target=key;
        profiles[key]=id===root?p:{...incoming[id],entryOf:target};
        names.add(profiles[key].name.toLowerCase());
      }
      parents.push(p);
    }
    return {profiles,parents,added:parents.length,skipped};
  }
  return {roots,rootKey,master,members,title,modelName,inherited,current,select,strip,handle,policy,issue,validate,merge};
})();

let state = structuredClone(initial);
try { state = JSON.parse(localStorage.getItem("anyflow-demo-v1")) || state; } catch {}
window.afqMigrateDetectorScopes(state);
// Once migrated, the stored group list is authoritative, including an empty list.
if(!state.groupSchemaVersion){
  state.groups ??= structuredClone(initial.groups);
  if(!state.groups.Other && !state.groups["Everything else"])state.groups["Everything else"] = structuredClone(initial.groups["Everything else"]);
  const downloads=state.groups.Downloads;
  if(downloads?.queue==="Bulk" && downloads.cap===false &&
     !Object.values(state.profiles).some(p=>p.group==="Downloads"))delete state.groups.Downloads;
  state.groupSchemaVersion=1;
  try{localStorage.setItem("anyflow-demo-v1",JSON.stringify(state));}catch{}
}
state.wan ??= {mode:"fixed", multiQueue:false, condition:"clear"};
// "Low latency" became two choices, Gaming and Voice: move old groups once and keep a note to show in Flow groups.
{
  const moved=migrateLowLatencyGroups(state.groups, state.profiles);
  if(moved.length){
    state.queueMigration={time:Date.now(), groups:moved};
    try{localStorage.setItem("anyflow-demo-v1",JSON.stringify(state));}catch{}
  }
}
// Shaping engine (cake | light | hybrid) and the Hybrid lane sizes in kbit/s. The router's values win once read.
state.wan.engine ??= "cake";
state.wan.lanes ??= {gameDown:10000, gameUp:10000, voiceDown:3000, voiceUp:3000};
state.wan.laneSettings=laneSettings(state.wan.laneSettings || {},state.wan.lanes);
state.wan.downKbps ??= 900000;
const wanDefaults={shape_down:true,shape_up:true,framing:"noatm",overhead:44,mpu:84,ack_filter:false,rtt:"internet",multiQueue:false};
for(const [key,value] of Object.entries(wanDefaults))state.wan[key] ??= value;
// Auto-prioritize defaults for games and voice (qosify-style rules; see docs/auto-prioritize.md).
// 600 B covers game download directions (a shooter's p95 is about 565 B) while video, QUIC and downloads stay above it.
// 250 packets/s sits well above 128-tick game rates; downloads run in the thousands.
const AUTO_DEFAULTS={bytes:600,pps:250,mbps:50};
const GAME_MAX_KBPS=1500;   // a game or call stays under this each way (router: recognize.uc GAME_MAX_KBPS)
const qosifyDefaultBytes=AUTO_DEFAULTS.bytes;
if(state.autoDefaultsVersion!==2){
  // Move untouched old defaults (500 B, bulk 100) to the gaming defaults once.
  if(state.interactiveBytes===undefined || state.interactiveBytes===500)state.interactiveBytes=AUTO_DEFAULTS.bytes;
  if(state.bulkPps===undefined || state.bulkPps===100)state.bulkPps=AUTO_DEFAULTS.pps;
  state.autoDefaultsVersion=2;
}
state.autoSkipWeb ??= true;
state.autoDestination ??= "automatic";
state.autoFallback ??= "voice";
state.autoReassess ??= true;
state.autoMirror ??= true;
state.autoShape ??= true;
state.autoSkipVpn ??= true;
state.autoExclude ??= "";
// 0.9.64.65: Downloads (Bulk) is a speed in Mbps held for about 30 s (bulkPps stays only for the interest score), and
// auto-prioritize can be limited to device groups (autoDeviceGroups: list of device group ids; absent = all devices).
state.bulkDetect ??= state.auto===true;
state.hostnameMemory ??= 15;
state.bulkProtocol ??= 'both';
state.bulkParallel ??= true;
state.bulkConnections ??= 3;
state.bulkMinBytes ??= 1000000;
state.bulkEnter ??= 6;
state.bulkRelease ??= 10;
state.bulkMbps ??= AUTO_DEFAULTS.mbps;
function detectorSettings(k){
  const inherit=k==="bulk" && state.bulkScope==null && !Array.isArray(state.bulkDeviceGroups) && !Array.isArray(state.bulkDevices);
  const source=inherit?"auto":k, ids=state[source+"DeviceGroups"];
  return {scope:state[source+"Scope"] ?? (Array.isArray(ids)?"include":"all"),
    ids:ids ?? [],macs:state[source+"Devices"] ?? [],skipVpn:state[k+"SkipVpn"] ?? (state.autoSkipVpn!==false),
    neverIds:state[k+"NeverGroups"] ?? [],neverMacs:state[k+"NeverDevices"] ?? [],
    exclude:state[k+"Exclude"] ?? state.autoExclude ?? ""};
}
function autoDeviceMacs(ids){
  return [...new Set(ids.flatMap(id=>Object.keys(state.deviceGroups?.[id]?.members || {}).map(m=>m.toLowerCase())))].sort();
}
function autoNoDevices(settings=detectorSettings("auto")){
  if(settings.scope!=="include")return false;
  const excluded=new Set([...settings.neverMacs.map(m=>m.toLowerCase()),...autoDeviceMacs(settings.neverIds)]);
  return ![...settings.macs,...autoDeviceMacs(settings.ids)].some(mac=>!excluded.has(mac.toLowerCase()));
}
const VPN_PORTS=new Set([51820,1194,500,4500,1701,1723]);
// "Never auto-prioritize" lines -> [{net, ports}] using the server rule parsers. Returns {list} or {error}.
function parseExclusions(text){
  const list=[];
  for(const [n,raw] of String(text).split(/\n/).entries()){
    const line=raw.trim();
    if(!line)continue;
    let tokens=line.split(/[\s,]+/);
    const v4port=/^(\d{1,3}(?:\.\d{1,3}){3}(?:\/\d+)?):(\d+(?:-\d+)?)$/.exec(line);
    if(v4port)tokens=[v4port[1],v4port[2]];
    const nets=tokens.filter(t=>/[.:\/]/.test(t) && !/^\d+(-\d+)?$/.test(t)),portText=tokens.filter(t=>/^\d+(-\d+)?$/.test(t)).join(",");
    if(tokens.some(t=>!nets.includes(t) && !/^\d+(-\d+)?$/.test(t)))return {error:"Line "+(n+1)+": enter an IP, a range or a port."};
    if(nets.length>1)return {error:"Line "+(n+1)+": use one IP or range per line."};
    const ports=parsePorts(portText);
    if(ports.error)return {error:"Line "+(n+1)+": "+ports.error};
    let net="any";
    if(nets.length){
      // Broad ranges are fine here: excluding more can only make auto-prioritize more careful.
      const parsed=parseNet(nets[0],{allowBroad:true});
      if(parsed.error)return {error:"Line "+(n+1)+": "+parsed.error};
      net=parsed.text;
    }else if(!ports.ports.length)return {error:"Line "+(n+1)+": enter an IP, a range or a port."};
    list.push({net,ports:ports.ports,protocol:"Both"});
  }
  return list.length>256?{error:"Use at most 256 exclusions."}:{list};
}
const detectorExclusions={};
function refreshDetectorExclusions(){
  for(const k of ["auto","bulk"]){
    const rules=parseExclusions(detectorSettings(k).exclude).list || [];
    detectorExclusions[k]=rules.map(rule=>({...rule,network:rule.net==="any"?null:parseNet(rule.net,{allowBroad:true})}));
  }
}
refreshDetectorExclusions();
function exclusionCovers(rule,peer){
  if(rule.ports.length && !rule.ports.some(([lo,hi])=>peer.port>=lo && peer.port<=hi))return false;
  if(!rule.network)return true;
  const ip=ipToBig(peer.ip),network=rule.network;
  if(!ip || ip.v!==network.v)return false;
  const shift=BigInt((ip.v===4?32:128)-network.bits);
  return (ip.n>>shift)===(network.base>>shift);
}
function autoSkipped(sample,local="",mac=null,forBulk=false){
  if(sample.protocol!=="UDP" && !(forBulk && sample.protocol==="TCP"))return true;
  const k=forBulk?"bulk":"auto", settings=detectorSettings(k);
  const key=String(mac || "").toLowerCase();
  if(settings.neverMacs.some(m=>m.toLowerCase()===key) || autoDeviceMacs(settings.neverIds).includes(key))return "on the device exclusion list";
  if(settings.scope!=="all"){
    const selected=settings.macs.some(m=>m.toLowerCase()===key) || autoDeviceMacs(settings.ids).includes(key);
    if(selected!==(settings.scope==="include"))return "outside the selected device scope";
  }
  if(!forBulk && state.autoSkipWeb!==false && [443,80].includes(sample.port))return "web traffic";
  if(settings.skipVpn && VPN_PORTS.has(sample.port))return "VPN tunnel";
  const m=/^\[?(.+?)\]?:(\d+)$/.exec(local),device=m && {protocol:sample.protocol,ip:m[1],port:Number(m[2])};
  if(detectorExclusions[k].some(rule=>exclusionCovers(rule,sample) || (device && exclusionCovers(rule,device))))return "on the detector exclusion list";
  return false;
}
state.wan.upKbps ??= 900000;
const directions={down:"Download",up:"Upload"};
// Adaptive CAKE starts from the fixed rates: base = maximum = the fixed rate, minimum = half of it. (The old placeholder
// values, 5 / 20 / 80 Mbps, would throttle a fast line, so they are replaced once.)
function adaptiveFromFixed(kbps){ const r=Math.max(1000,Math.round(kbps || 900000)); return {enabled:true,min:Math.round(r/2),base:r,max:r}; }
// Placeholder or unsafe bounds: the old 5 / 20 Mbps placeholders (whatever the maximum), or a base or minimum far below
// the fixed rate (under 25 % / 10 %), which would throttle the line the moment Adaptive starts.
const oldAdaptive=a=>!a || (a.min===5000 && a.base===20000) || !(a.base>0 && a.min>0 && a.max>0);
state.wan.adaptive ??= {down:adaptiveFromFixed(state.wan.downKbps),up:adaptiveFromFixed(state.wan.upKbps)};
for(const d of ["down","up"])if(oldAdaptive(state.wan.adaptive[d]))state.wan.adaptive[d]=adaptiveFromFixed(state.wan[d+"Kbps"]);
const fixtures = [
  {id:"game1", device:devices[0], name:"Unrecognized UDP", port:32014, bytes:116, pps:62},
  {id:"game2", device:devices[1], protocol:"UDP", port:7152, bytes:138, pps:74},
  {id:"voice", device:devices[0], port:50012, bytes:102, pps:50},
  {id:"patch", device:devices[0], port:443, bytes:1430, pps:4200}
];
// These starter observations stand in for router database records. Live connections
// get their application and policy from the same profiles the library edits.
const starterProfiles={game2:["Valorant","Gaming"],voice:["Discord Voice","Voice"],patch:["Steam download","Downloads"]};
if(!state.starterProfilesLoaded && !AFQ.live){
  loadStarterProfiles();
  state.starterProfilesLoaded=true;
  try{localStorage.setItem("anyflow-demo-v1",JSON.stringify(state));}catch{}
}
function loadStarterProfiles(){
 for(const f of fixtures){
  const starter=starterProfiles[f.id];
  if(!starter || state.profiles[f.id] || state.hiddenDefaults?.includes(f.id))continue;
  const sample=sampleOf(f);
  if(Object.values(state.profiles).some(p=>observations(p).some(s=>matchesSample(s,sample))))continue;
  const [name,group]=starter;
  state.profiles[f.id]={name,group:state.groups[group]?group:"Unassigned",sample,samples:[sample],servers:[endpoint(sample)]};
 }
}
const gameFixtures=fixtures.slice(0,2);
const flows=fixtures.slice(2);
state.sessions ??= [state.profiles.game1 ? "new" : "game1", "game2"];
function gameSession(device){
  const index=devices.indexOf(device);
  const key=state.sessions[index];
  if(key==="idle")return null;
  const base=gameFixtures.find(f=>f.id===key) || gameFixtures[0];
  const sample=state.profiles[key]?.sample;
  const nextServer=Object.values(state.profiles).reduce((n,p)=>n+observations(p).length,0);
  const port=sample?.port ?? (key==="new" ? 33000+nextServer%30000 : base.port);
  const variation=key==="new"?nextServer%7:0;
  return {...base, device, port, bytes:sample?.bytes ?? base.bytes+variation*2, pps:sample?.pps ?? base.pps+variation, id:"session-"+index, profileKey:key};
}
function syncSessions(initialLoad=false){
  for(const device of devices){
    const i=flows.findIndex(f=>f.profileKey && f.device===device);
    const previous=i>=0?flows.splice(i,1)[0]:null;
    const game=gameSession(device);
    if(game){
      game.openedAt=previous?.profileKey===game.profileKey ? previous.openedAt : initialLoad?undefined:Date.now();
      flows.unshift(game);
    }
  }
}
syncSessions(true);
function setDownloadOpen(open){
  const index=flows.findIndex(f=>f.id==="patch");
  if(open && index===-1)flows.push({...fixtures.find(f=>f.id==="patch"),openedAt:Date.now()});
  if(!open && index>=0)flows.splice(index,1);
  $("downloadOpen").checked=open;
  refreshPolicies();
}
function sampleOf(flow){
  if(flow.liveSample)return flow.liveSample;
  const udp=!!flow.profileKey || flow.id==="voice" || flow.id.startsWith("Voice call");
  return {protocol:flow.protocol || (udp?"UDP":"TCP"),port:flow.port,bytes:flow.bytes,pps:flow.pps,
    ip:"192.0.2."+(1+(flow.port+devices.indexOf(flow.device))%250)};
}
function observations(p){return p.samples || (p.sample?[p.sample]:[]);}
function withoutObservedServer(profile,server){
  const next={...profile};
  for(const field of ["servers","manualServers","matchingServers"])
    if(profile[field])next[field]=profile[field].filter(value=>value!==server);
  for(const field of ["serverNotes","serverJoins","serverOwners","manualServerDates"])
    if(profile[field]){next[field]={...profile[field]};delete next[field][server];}
  if(observations(profile).some(s=>endpoint(s)===server))
    next.removedRecordedServers=[...new Set([...(profile.removedRecordedServers || []),server])];
  return next;
}
function multicast(ip){
  if(!ip)return false;
  if(ip.includes(":"))return /^ff/i.test(ip);
  const first=Number(ip.split(".")[0]);
  return first>=224 && first<=239;
}
function liveMatchReason(ref,sample){
  if(!ref.captureId || !sample.captureId || ref.protocol!==sample.protocol)return "";
  const near=(value,base,fraction)=>base>0 && Math.abs(value-base)<=base*fraction;
  const seconds=s=>ref.rateBasis==="activeSeconds" ? s.activeSeconds || s.durationSeconds : s.durationSeconds;
  if(ref.protocol==="TCP" && ref.steadyWindows?.length && sample.twoWaySeconds>=7 &&
     !multicast(ref.ip) && !multicast(sample.ip) && sample.durationSeconds>0){
    const current=[sample.meanFrameBytes?.up,sample.meanFrameBytes?.down,
      sample.packets.up/seconds(sample),sample.packets.down/seconds(sample)];
    if(ref.ip===sample.ip && ref.port===sample.port && sample.packets.up>=10 && sample.packets.down>=10 &&
       ref.steadyWindows.some(window=>[0,1].every(i=>current[i]>=window[i]/2 && current[i]<=window[i]*2)))
      return "Saved TCP server and port, steady two-way traffic and compatible directional frame sizes";
    const agreeing=ref.steadyWindows.filter(window=>window.every((base,i)=>near(current[i],base,i<2 ? .15 : .25)));
    if(agreeing.length>=Math.max(3,Math.ceil(ref.steadyWindows.length/2)))
      return "Probable TCP fingerprint · two-way cadence, directional sizes and rates match multiple recorded intervals";
    // A recurring gameplay pattern may occupy only part of the training session.
    // Keep all four measurements paired, then require corroboration over time.
    if(ref.steadyWindows.length>=3 && sample.recentWindows?.length===2 &&
       sample.recentWindows.every(live=>ref.steadyWindows.filter(saved=>
         saved.every((base,i)=>near(live[i],base,i<2 ? .20 : .30))).length>=2))
      return "Probable TCP fingerprint · two consecutive live intervals each match recurring recorded frame sizes and packet rates in both directions";
  }
  // Keep ordinary endpoint matching for sparse or non-gameplay observations.
  if(ref.protocol!=="UDP" || multicast(ref.ip) || multicast(sample.ip) ||
     ![ref,sample].every(s=>s.durationSeconds>=4 && s.packets?.up>=10 && s.packets?.down>=10)){
    const rate=ref.rateBasis==="activeSeconds" ? (sample.packets.up+sample.packets.down)/seconds(sample) : sample.pps;
    return ref.port===sample.port && ref.ip===sample.ip && near(sample.bytes,ref.bytes,.12) &&
      near(rate,ref.pps,.15) ? "Endpoint, transport, size and rate match" : "";
  }
  if(!near(sample.bytes,ref.bytes,.35))return "";
  for(const dir of ["up","down"]){
    if(!near(sample.packets[dir]/seconds(sample),ref.packets[dir]/seconds(ref),.35))return "";
  }
  const directional=ref.meanFrameBytes && sample.meanFrameBytes;
  if(directional && !["up","down"].every(dir=>near(sample.meanFrameBytes[dir],ref.meanFrameBytes[dir],.45)))return "";
  if(!directional && ref.port!==sample.port)return "";
  return (directional?"Directional frame sizes and packet rates":"Frame size and directional packet rates")+
    (ref.port===sample.port?" agree; server port also matches":" agree across a changed server port");
}
function matchesSample(p,s){
  if(p.captureId || s.captureId)return Boolean(liveMatchReason(p,s));
  return p.protocol===s.protocol && p.port===s.port && Math.abs(p.bytes-s.bytes)<=p.bytes*.12 && Math.abs(p.pps-s.pps)<=p.pps*.15;
}
function savedProfile(flow){
  const s=sampleOf(flow);
  const matches=Object.values(state.profiles).filter(profile=>profile.enabled!==false && afqPorts.allows(profile,s.protocol,s.port) && observations(profile).some(p=>matchesSample(p,s)));
  if(matches.length===1)return matches[0];
  const legacy=state.profiles[flow.profileKey || flow.id];
  return matches.length===0 && legacy && legacy.enabled!==false && afqPorts.allows(legacy,s.protocol,s.port) && !legacy.sample && !legacy.samples ? legacy : undefined;
}
const escapeText = value => String(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const options = (values, value) => values.map(v => '<option'+(v===value?' selected':'')+'>'+escapeText(v)+'</option>').join("");
// Keep the saved queue keys stable across UI versions and shaping engines.
const queueGuide = {
  Gaming:["Gaming (VA)","For real-time gameplay where each input counts."],
  Voice:["Voice (EF)","For voice calls and in-game chat."],
  Video:["Live video (AF41)","For video calls and live broadcasts."],
  "Buffered video":["Buffered video (AF31)","For on-demand playback that can buffer ahead."],
  "Best effort":["Best effort (CS0)","For everyday traffic and smart devices."],
  Bulk:["Bulk (CS1)","For downloads and backups that can wait."]
};
const queueOptions = value => queues.map(v => '<option value="'+escapeText(v)+'"'+(v===value?' selected':'')+'>'+escapeText(queueGuide[v][0])+'</option>').join("");
// What a queue really does with the engine in use (the saved one, not one picked but not applied yet).
function laneSize(kind){
  const l=state.wan.lanes || {}, d=l[kind+"Down"] ?? (kind==="game"?10000:3000), u=l[kind+"Up"] ?? (kind==="game"?10000:3000);
  const mb=v=>String(Math.round(v/100)/10);
  return d===u?mb(d)+" Mbps":"↓ "+mb(d)+" / ↑ "+mb(u)+" Mbps";
}
function freshCustomLanes(){
  return Date.now()-window.AFQ_STATUS_AT<15000?window.AFQ_STATUS?.lane_availability:null;
}
function customQueueFallback(queue,custom,fallback,live=freshCustomLanes()){
  const primary={"Low latency (Games)":"Gaming","Low latency (Voice)":"Voice","Low latency":"Voice"}[queue] || queue;
  const keys={Gaming:"game",Voice:"voice",Video:"video","Buffered video":"buffer",Bulk:"bulk"};
  const available=q=>{
    if(q==="Best effort")return true;
    if(typeof live?.[q]==="boolean")return live[q];
    const k=keys[q];
    return k==="buffer"?custom?.on?.buffer===true:custom?.on?.[k]!==false;
  };
  if(!keys[primary] || available(primary))return null;
  const target=fallback || (primary==="Buffered video"?"Video":"Best effort");
  return target!==primary && queues.includes(target) && available(target)?target:"Best effort";
}
function groupFallbackOptions(queue){
  const automatic=queue==="Buffered video"?"Video":"Best effort";
  return '<option value="">Auto · '+queueGuide[automatic][0]+'</option>'+queues.filter(q=>q!==queue).map(q=>'<option value="'+q+'">'+queueGuide[q][0]+'</option>').join("");
}
function syncGroupFallback(select,queue,fallback){
  if(!select)return;
  const hint=select.closest(".queue-cell")?.querySelector(".queue-hint");
  if(hint){
    const [status,detail]=queueHint(queue,fallback);
    const text=(queueGuide[queue]?.[1] || "")+(/fallback/i.test(status)?" "+status:"");
    const tip=status+" · "+detail;
    if(hint.textContent!==text)hint.textContent=text;
    if(hint.dataset.tip!==tip)hint.dataset.tip=tip;
  }
  if(select.dataset.primary!==queue){
    select.innerHTML=groupFallbackOptions(queue);
    select.dataset.primary=queue;
  }
  const hidden=queue==="Best effort";
  select.closest("label").hidden=hidden;
  select.value=hidden || fallback===queue?"":fallback || "";
}
function queueHint(q,groupFallback){
  const engine=state.wan.engine || "cake";
  // Custom keeps Hybrid's five lanes (separate Games and Voice lanes); only the queue inside each lane differs.
  if(engine==="custom"){
    const c=state.wan.custom || {sched:"hfsc",q:{}}, kind=k=>({fq_codel:"fq_codel",cake:"CAKE",fifo:"FIFO"})[c.q?.[k]] || "fq_codel";
    const sched=c.sched==="htb"?"HTB":"HFSC", fallback=customQueueFallback(q,c,groupFallback);
    if(fallback)return [(freshCustomLanes()?"Live fallback · ":"Configured fallback · ")+queueLabel(fallback),
      "The primary "+queueLabel(q)+" lane is unavailable. "+(freshCustomLanes()?"The router reports ":"The saved Custom settings select ")+queueLabel(fallback)+"."];
    if(q==="Buffered video")return ["Buffered video ("+kind("buffer")+")","Buffered video marked AF31 uses its own lane."];
    return q==="Gaming"?[queueLabel("Gaming")+" · "+laneSize("game"),"Custom engine: its own "+sched+" lane with "+kind("game")+" inside. The sustained rate is set under [[Shaping engine|engineHead]]."]:
      q==="Voice" || q==="Low latency"?[queueLabel("Voice")+" · "+laneSize("voice"),"Custom engine: its own "+sched+" lane with "+kind("voice")+" inside. Apps’ own voice marks also use this lane."]:
      q==="Video"?["Video lane ("+kind("video")+")","Custom Video has its own share of the shaping rate and can use bandwidth left idle by other lanes."]:
      q==="Bulk"?["Bulk lane ("+kind("bulk")+")","Custom engine: a small share that borrows when the line is quiet and gives way first."]:
      ["Best effort ("+kind("be")+")","Custom engine: shared after the two low latency lanes."];
  }
  if(engine==="hybrid" && q==="Buffered video")return ["Video lane (AF31)","Buffered video shares the Video lane."];
  if(engine==="hybrid")return q==="Gaming"?[queueLabel("Gaming")+" · "+laneSize("game"),"The sustained rate for this queue is set under [[Shaping engine|engineHead]]."]:
    q==="Voice" || q==="Low latency"?[queueLabel("Voice")+" · "+laneSize("voice"),"Apps’ own voice marks also use this lane. Set its sustained rate under [[Shaping engine|engineHead]]."]:
    q==="Video"?["Video lane (AF41)","Hybrid gives Video twice the share of Best effort when both are busy. Either lane can use spare bandwidth."]:
    q==="Bulk"?["Bulk lane","Hybrid engine: a small share that borrows when the line is quiet and gives way first."]:
    ["Best effort (CAKE)","Hybrid engine: shared fairly through CAKE after the two low latency lanes."];
  if(engine==="light")return isLowLatency(q)?["Low latency class","fq_codel (light) engine: The two low latency queues share the Low latency class. Only the Hybrid and Custom engines separate them."]:
    q==="Bulk"?["Bulk class","fq_codel (light) engine: gives way first."]:["Normal class","fq_codel (light) engine: shared fairly."];
  const share="The two low latency queues share CAKE's Voice tier. Only the Hybrid and Custom engines give them separate lanes.";
  return q==="Gaming"?["CAKE Voice tier (VA 44)",share]:q==="Voice" || q==="Low latency"?["CAKE Voice tier (EF 46)",share]:
    q==="Buffered video"?["CAKE Video tier (AF31 26)","Buffered video uses CAKE’s Video tier."]:
    q==="Video"?["CAKE Video tier (AF41 34)","Ahead of Best effort while under half of your speed."]:
    q==="Bulk"?["CAKE Bulk tier (CS1 8)","Gives way to everything else."]:["CAKE Best effort tier","No tag: shared fairly."];
}
// Hybrid panel: which flow groups use the Game lane and which the Voice lane.
function renderLaneGroups(){
  const el=$("laneGroups");
  if(!el)return;
  const list=q=>Object.entries(state.groups).filter(([,g])=>q==="Voice"?g.queue==="Voice" || g.queue==="Low latency":g.queue===q).map(([n])=>n);
  const fmt=names=>names.length?names.map(n=>'<b>'+escapeText(n)+'</b>').join(", "):"no flow groups yet";
  el.innerHTML=queueLabel("Gaming")+" · "+fmt(list("Gaming"))+"<br>"+queueLabel("Voice")+" · "+fmt(list("Voice"))+" <small>(also accepts apps’ own voice marks)</small>";
}
function resolve(flow) {
  const matched=savedProfile(flow);
  const profile = matched || {name:"Unrecognized connection"};
  const group = state.groups[profile.group];
  const heuristic = !matched && state.auto && sampleOf(flow).protocol==="UDP" && flow.bytes<=state.interactiveBytes;
  return {autoPrioritized:heuristic,profileKey:Object.keys(state.profiles).find(key=>state.profiles[key]===profile),name:profile.name,group:profile.group || "Unassigned",queue:group?.queue || (heuristic ? "Gaming" : "Best effort"),cap:group?.cap,
    reason:group ? "Inherited from "+profile.group : heuristic ? "Unknown UDP · "+flow.bytes+" bytes average ≤ "+state.interactiveBytes+"-byte threshold" : "Default policy"};
}
function persist() {
  try {
    localStorage.setItem("anyflow-demo-v1",JSON.stringify(state));
  } catch {}
  refreshPolicies();
}
function refreshPolicies(){
  render();
  document.dispatchEvent(new Event("policychange"));
  scheduleCounterRefresh();
}
let counterTimer;
function scheduleCounterRefresh(){
  clearTimeout(counterTimer);
  if(document.hidden || $("monitor").hidden || !flows.some(f=>Date.now()-f.openedAt<statPrefs.windowSeconds*1000))return;
  counterTimer=setTimeout(()=>{
    renderConnectionStats(flows);
    scheduleCounterRefresh();
  },1000);
}
// CAKE diffserv4 tiers: each keeps priority only under its share of the shaped WAN speed.
const CAKE_TIERS=[["Voice","Low latency",.25],["Video","Video",.5],["Best effort","Best effort",1],["Bulk","Bulk",.0625]];
function shapingKbps(dir){
  const cfg=state.wan.adaptive?.[dir];
  return state.wan.mode==="adaptive" && cfg?.enabled ? cfg.base : state.wan[dir+"Kbps"];
}
function lineKbps(dir){return state.wan["line"+(dir==="down"?"Down":"Up")+"Kbps"] || null;}
// CAKE's tier shares are fractions of the rate CAKE is shaping to. Not shaping -> no tiers; show the speed test as a reference.
let shapingNow=false;
function wanBaseKbps(dir){return shapingNow ? shapingKbps(dir) : (lineKbps(dir) || shapingKbps(dir));}
function formatRate(kbps){return kbps>=1000000?(kbps/1000000).toFixed(2)+" Gbps":kbps>=1000?(kbps/1000).toFixed(kbps>=100000?0:1)+" Mbps":Math.round(kbps)+" kbps";}
// Router source: the tier card shows CAKE's own counters from the router instead of the page's estimate.
const ROUTER_TIER_TIP={
  live:"Live from router: read once a second from CAKE on the router (tc -s qdisc). Rates are the last 2 seconds; drops and ECN marks the last 10 seconds. Nothing here is estimated.",
  delay:"Average wait in this tier's queue right now (CAKE's running average). Under 1 ms means packets go straight through. A few ms is normal while a big download or upload runs; game traffic in Voice should stay far below that.",
  drops:"Drops count discarded packets. ECN marks tell a compatible sender to slow down while the packet continues to its destination. Both counters cover the last 10 seconds."};
const LINE_TIP={
  use:"All traffic through the router's WAN port right now (last 2 seconds), from every device behind it, compared with the [[line speed|lineDown]] saved under QoS settings › Shape your speeds. Devices plugged into the ISP router (R3) are not counted.",
  off:"Without shaping, every packet waits in one first-come, first-served line. While the line is nearly full, game and call packets wait behind downloads, which is what lag under load feels like.",
  cmd:"The page does not switch the router's shaping yet. For now it is started, changed and stopped with tools\\router\\anyflowqos-shape.sh (start-up, start-down, rate, stop). A router service and a button come later."};
// Live WAN load bars (router source). compact: one line for the top of the live tier card.
function lineUseHtml(compact,tip){
  const wan=routerWan;
  if(!wan)return compact?"":'<p class="option-note">Waiting for the router\'s line counters…</p>';
  const parts=[["down","Download","↓"],["up","Upload","↑"]].map(([dir,label,arrow])=>{
    const value=wan[dir+"Kbps"], line=lineKbps(dir), pct=line?value/line*100:null;
    return {dir,label,arrow,value,line,pct,level:pct==null?"":pct>=100?" over":pct>=75?" near":""};
  });
  if(compact){
    const readings=parts.map(p=>{
      const [number,unit]=formatRate(p.value).split(" ");
      const percent=p.pct<1 && p.value>0?"&lt;1":Math.round(p.pct);
      const capacity=p.line?' of '+formatRate(p.line)+' <span class="line-percent">('+percent+'%)</span>':'';
      return '<span class="line-reading"><span data-afq-direction="'+p.dir+'">'+p.arrow+' <span class="line-number">'+number+'</span> <span class="line-unit">'+unit+'</span></span>'+capacity+'</span>';
    });
    return '<p class="line-use"><span>'+tip(LINE_TIP.use,'Router traffic')+':</span> '+readings.join(' ')+'</p>';
  }
  return '<div class="tier-col line-col">'+parts.map(p=>
    '<div class="tier-row'+p.level+'"><div class="tier-label">'+'<span data-afq-direction="'+p.dir+'">'+tip(LINE_TIP.use,p.label+' line use')+'</span>'+
    '<small>'+formatRate(p.value)+(p.line?' of '+formatRate(p.line)+' · '+(p.pct<1 && p.value>0?'<1':Math.round(p.pct))+'%':'')+'</small></div>'+
    (p.line?'<div class="tier-bar" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="'+Math.min(100,Math.round(p.pct))+'" aria-label="'+p.label+' line use"><span style="width:'+Math.min(100,p.pct)+'%"></span></div>':
      '<small><button type="button" class="profile-link" data-goto-line>Enter your line speed</button> to see how full it is.</small>')+'</div>').join("")+'</div>';
}
// Why Voice is rarely exactly 0: CAKE honors priority marks the sender set, so marked app traffic and stray internet packets count here.
const VOICE_TRICKLE_TIP="A few kbps here with no game or call running is normal. CAKE honors the priority marks that apps and other senders put on their own packets, and some of them, including stray internet traffic your firewall blocks, use a voice mark. Only a sustained rate here means something is really using Voice.";
function renderRouterTierUse(policyOn){
  const grid=$("tierGrid"), cake=routerCake;
  const fmtDelay=us=>us==null?"—":us>=1000?(us/1000).toFixed(1)+" ms":us+" µs";
  const tip=(text,html)=>'<span class="float-tip" tabindex="0" data-tip="'+escapeText(text)+'">'+html+'</span>';
  const liveTag=' · '+tip(ROUTER_TIER_TIP.live,'<span class="live-tag">Live from router</span> <span class="tip">?</span>');
  if(!cake || !cake.active){
    $("tierBadge").replaceChildren();
    $("tierBase").innerHTML=(cake?"Shaping is off on the router":(AFQ.router?"Reading router statistics…":"Waiting for the router bridge…"))+liveTag;
    if(!cake){grid.innerHTML="";$("tierNote").textContent="";return;}
    const full=["down","up"].map(d=>routerWan && lineKbps(d)?routerWan[d+"Kbps"]/lineKbps(d)*100:0);
    const worst=Math.max(...full);
    const policy=policyOn?"your settings currently call for shaping":"nothing prioritized is active in your policies";
    const routerMode=window.routerMode;
    grid.innerHTML=lineUseHtml(false,tip)+(routerMode==="monitor" || routerMode==="off"?
      '<div class="tier-col"><p class="off-reason">'+(routerMode==="monitor"?"Monitor only: AnyFlowQoS is not shaping, so the tiers are idle. Switch to Active in the header to shape again.":"AnyFlowQoS is Off.")+'</p></div>':
      '<div class="tier-col"><p class="off-reason">'+tip(LINE_TIP.off,'Off: not running on the router')+'. '+(policyOn?'<b>Note:</b> ':'')+'Page side: '+policy+'.</p>'+
      '<p class="off-reason">With FlowSense, matching traffic can start shaping. See <a href="#shapeTriggers" data-goto="shapeTriggers">Traffic that starts shaping</a> for your triggers, or select Always under <a href="#whenSeg" data-goto="whenSeg">When to shape</a>.</p>'+
      (worst>=75?'<p class="line-warn">Line is '+Math.round(worst)+'% full and shaping is off. Games and calls may lag. <button type="button" class="profile-link" data-goto-shaping>Shaping settings</button></p>':'')+'</div>');
    $("tierNote").textContent="";
    return;
  }
  const st=window.AFQ_STATUS, cfg=st?.configured, rec=st?.recognizer?.shaping;
  const running=cfg?.mode==="active" && st.enabled && !st.error && !st.conflict?.length && Date.now()-window.AFQ_STATUS_AT<15000;
  let badge="", hint="", idle=false;
  if(running && cfg.when==="active" && typeof rec?.on==="boolean"){
    idle=!rec.on;
    const hold=rec.on && /^holding (\d+)/.exec(rec.reason || "");
    badge=idle?"FlowSense idle":hold?"FlowSense holding · "+hold[1]+" s left":"FlowSense active";
    hint=idle?"[[FlowSense|whenSeg]] is watching for [[traffic that starts shaping|shapeTriggers]].":
      hold?"Shaping stays on for another "+hold[1]+" s after the last trigger. See [[Hold|shapeHold]].":
      "[[FlowSense|whenSeg]] is applying your [[shaping rates|shapingRates]].";
  }else if(running && cfg.when==="always"){
    badge="Always shaping";
    hint="Your [[shaping rates|shapingRates]] apply all the time. See [[When to shape|whenSeg]].";
  }
  // Light and Hybrid engines report lanes, not CAKE tiers: name the card after what it shows.
  const laneEngine=cake.down?.engine || cake.up?.engine, h2=$("tierCard")?.querySelector("h2");
  if(h2?.firstChild?.nodeType===3){
    h2.firstChild.textContent=laneEngine?"Lane use ":"CAKE tier use ";
    const help=h2.querySelector("[data-tip]");
    if(help){
      help.dataset.cakeTip ??= help.dataset.tip;
      help.dataset.tip=laneEngine==="hybrid"?"The two low latency queues each have a separate HFSC lane for download and upload. Their meters show use of each sustained lane rate. Video, Best effort and Bulk show use of the shared link.":laneEngine==="light"?"Each row shows traffic measured in a scheduling class on the router.":help.dataset.cakeTip;
    }
    const small=h2.querySelector("small");
    if(small)small.textContent=laneEngine==="hybrid"?(state.wan.engine==="custom"?"· Custom engine":"· Hybrid (HFSC + CAKE + fq_codel)"):laneEngine==="light"?"· fq_codel (light)":"· diffserv4";
  }
  const allUncapped=["down","up"].every(d=>!cake[d] || cake[d].unlimited);
  $("tierBase").textContent=laneEngine?"Rates show traffic measured in each lane on the router."+(allUncapped?" Shaping is off: lanes are counted, not limited.":""):
    "Rates show traffic measured by CAKE on the router."+(allUncapped?" Shaping is off: tiers are counted, not limited.":"");
  $("tierBadge").innerHTML=badge?'<span class="tier-state'+(idle?' idle':'')+'">'+tip(hint,badge)+'</span>':"";
  const over=[];
  grid.innerHTML=lineUseHtml(true,tip)+[["down","Download"],["up","Upload"]].map(([dir,label])=>{
    const q=cake[dir];
    if(!q)return '<div class="tier-col"><h3><span data-afq-direction="'+(label==="Download"?"down":"up")+'">'+label+'</span>'+'</h3><p class="option-note">Not shaped on the router.</p></div>';
    const byName=Object.fromEntries(q.tins.map(t=>[t.name,t]));
    const referenceRate=window.AFQ_STATUS?.configured?.["rate_"+dir] || (routerWanReady && state.wan[dir+"Kbps"]);
    if(q.engine)return laneColumnHtml(q,label,tip,lineKbps(dir),referenceRate);
    // Two views. Shaping on: each tier against its real CAKE limit (its share of the shaping rate; with an adaptive rate
    // the limits follow the rate CAKE has right now). Shaping off ("Uncapped"): CAKE still sorts packets into tiers but
    // limits nothing. Bars then fill against the line speed (the speed test result, else the shaping rate), so a full bar
    // really means a full line; each tier's share of the current traffic is in the text, the would-be limit in the hover.
    // Adaptive CAKE running (router status): the limit moves. Show it calm: rounded (5 Mbps steps from 100 Mbps up,
    // else 1 Mbps) and only changed when the rate moved by more than 5 %. Exact value in the hover.
    const ar=rec?.autorate, adaptive=ar?.running===true;
    let rateShown=q.rateKbps;
    if(adaptive && q.rateKbps>0){
      const step=q.rateKbps>=100000?5000:1000, prev=(window.__afqRateShown ??= {})[dir];
      rateShown=prev && Math.abs(q.rateKbps-prev)/prev<=0.05?prev:Math.round(q.rateKbps/step)*step;
      window.__afqRateShown[dir]=rateShown;
    }else if(window.__afqRateShown)delete window.__afqRateShown[dir];
    const arCfg=state.wan?.adaptive?.[dir], arRange=adaptive && arCfg?.enabled?" ("+formatRate(arCfg.min)+"–"+formatRate(arCfg.max)+")":"";
    const cap=q.unlimited?"Uncapped":q.rateKbps?formatRate(rateShown)+(adaptive?" limit now · adaptive"+arRange:ar?.fallback?" limit · adaptive stopped, fixed rate":" limit"):"";
    const flowing=q.tins.reduce((n,t)=>n+(t.rateKbps || 0),0), lineRef=lineKbps(dir) || referenceRate || 0;
    let note=adaptive?"Bars show use against each tier’s limit right now. With an adaptive rate the limits move with the rate CAKE is using.":"Bars show use against each tier’s CAKE limit.";
    if(q.unlimited){
      note=(cfg?.["shape_"+dir]===false?label+" shaping is turned off.":label+" is uncapped: shaping is off, so CAKE counts the tiers but limits nothing.")+
        (lineRef>0?" Best effort and Bulk use your "+formatRate(lineRef)+(lineKbps(dir)?" line speed":" configured rate")+" as their reference.":"")+
        (referenceRate>0?" When shaping turns on, the tiers get their shares of your "+formatRate(referenceRate)+" [[shaping rate|shapingRates]]. Yellow marks show 75% of the configured Voice and Video shares.":"");
    }else note+=" The yellow marks show 75% of the Voice and Video limits.";
    return '<div class="tier-col"><h3><span data-afq-direction="'+(label==="Download"?"down":"up")+'">'+label+'</span>'+(cap?' <small>· '+cap+'</small>':'')+' '+tip(note,'<span class="tip" aria-label="'+label+' meter help">?</span>')+'</h3>' +CAKE_TIERS.map(([tier,queue,share])=>{
      const t=byName[tier];
      if(!t)return "";
      // Share = tier fraction of the configured rate. Multi-queue CAKE splits the rate across its busy queues, so a
      // child queue's own threshold (what tc reports) moves with how many are busy; the tier's total share does not.
      const limit=q.unlimited?0:(q.rateKbps?rateShown*share:t.thresholdKbps), value=t.rateKbps;
      const priority=tier==="Voice" || tier==="Video";
      const guide=q.unlimited?referenceRate*share:limit;
      const guidePct=guide>0?100*value/guide:0;
      const useShare=priority && guide>0;
      const level=!priority?"":guidePct>=100?" over":guidePct>=75?" near":"";
      if(!q.unlimited && level===" over")over.push(tier+" "+label.toLowerCase());
      const flag=q.unlimited && level?" "+tip("Traffic is "+(level===" over"?"at or above the configured tier share":"at or above 75% of the configured tier share")+". This direction is uncapped.",'<span class="tier-flag">⚠</span>'):level===" over"?' <span class="tier-flag float-tip" tabindex="0" data-tip="Over its share. Everything in this tier, your game included, has lost its head start until use drops below the line.">⛔</span>':
        level===" near"?' <span class="tier-flag float-tip" tabindex="0" data-tip="Over 75% of its share. If it passes 100%, this tier loses its priority.">⚠</span>':'';
      const congestion=t.drops10+" dropped · "+t.marks10+" ECN-marked";
      // No packets in this tier in the last 10 s: CAKE's average wait is left over from the last packets it saw (or 0 if it
      // never had any), so showing a number would compare an idle tier with a busy one. Say it is idle instead.
      const idleTier=t.packets10===0;
      const waitText=idleTier?"wait 0 µs (no traffic)":"wait "+fmtDelay(t.avgDelayUs);
      const flowPct=flowing>0?100*value/flowing:0;
      const shownRate=value>0 && value<1?"<1 kbps":formatRate(value);   // a trickle is not "0 kbps"
      const meterLimit=useShare?guide:q.unlimited?lineRef:limit;
      const meterPct=meterLimit>0?100*value/meterLimit:0;
      const meterLabel=tier+" "+label+(useShare?" use of its tier share":q.unlimited?" use of the line":" use of its limit");
      const wouldBe=q.unlimited && referenceRate>0?formatRate(referenceRate*share):"";
      const detail="Right now: "+formatRate(value)+", "+t.pps+" packets/s"+(q.unlimited && flowing>0?" ("+(flowPct<1 && value>0?"<1":Math.round(flowPct))+"% of the "+label.toLowerCase()+" traffic flowing now)":"")+(limit?". Limit: "+formatRate(limit)+(adaptive?" (adaptive, right now)":""):wouldBe?". Not limited while shaping is off; limit when shaping is on: "+wouldBe:"")+
        (idleTier?". No packets in this tier in the last 10 s, so there is no wait to show":". Wait: average "+fmtDelay(t.avgDelayUs)+", peak "+fmtDelay(t.peakDelayUs))+". Last 10 s: "+t.drops10+" dropped, "+t.marks10+" ECN-marked. Since CAKE started: "+t.dropsTotal+" dropped.";
      const trickle=tier==="Voice"?' '+tip(VOICE_TRICKLE_TIP,'<span class="tip">?</span>'):'';
      return '<div class="tier-row'+level+'" data-queue-tone="'+queueTone(queue)+'"><div class="tier-label"><span>'+tip(detail,tier+(queue!==tier?' <small>('+(queue==="Low latency"?"both Game and Voice low latency queues":queue)+')</small>':''))+trickle+flag+'</span>'+
        '<small>'+meterReading(shownRate,value,meterLimit,(!q.unlimited || useShare)?"tier share":lineKbps(dir)?"line speed":"configured rate")+'</small></div>'+
        (meterLimit>0?'<div class="tier-bar'+(useShare?' priority-meter':'')+(q.unlimited?' share':'')+(level?'':' marked')+'" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="'+Math.min(100,Math.round(meterPct))+'" aria-label="'+meterLabel+'"><span style="width:'+Math.min(100,meterPct)+'%"></span></div>':'<span aria-hidden="true"></span>')+
        '<div class="tier-stats'+(idleTier?' idle':'')+'">'+tip(idleTier?"0 µs because nothing used this tier in the last 10 s: no packets, so nothing waited.":ROUTER_TIER_TIP.delay,waitText)+' · '+tip(ROUTER_TIER_TIP.drops,congestion+' /10 s')+'</div></div>';
    }).join("")+'</div>';
  }).join("");
  const notes=over.length?["Over its share: "+over.join(", ")+". Traffic in that tier is losing priority."]:[];
  for(const [dir,label] of [["down","Download"],["up","Upload"]]){
    if(cake[dir]?.noCount)notes.push(label+" traffic is crossing the WAN, but CAKE counted no packets in the last 10 seconds. Check the shaping interface and flow offloading.");
  }
  $("tierNote").textContent=notes.join(" ");
}
function meterReading(shown,rate,reference,kind){
  if(!(reference>0))return shown;
  const percent=100*rate/reference;
  return shown+" of "+formatRate(reference)+" "+kind+" · "+(percent>0 && percent<1?"&lt;1":Math.floor(percent))+"%";
}
// Light and Hybrid engines show one row per lane. Hybrid real-time lanes have their own sustained rate;
// the others share what is left of the shaping rate.
function laneColumnHtml(q,label,tip,lineRate,configuredRate){
  const cap=q.unlimited?"Uncapped":q.rateKbps?formatRate(q.rateKbps)+" limit":"";
  const engine=q.engine==="hybrid"?(state.wan.engine==="custom"?"Custom":"Hybrid"):"fq_codel (light)";
  const note=q.engine==="hybrid" && state.wan.engine==="custom"?"Each row shows an active Custom lane. Game and Voice use their sustained rates when enabled. The sharing lanes can borrow unused bandwidth.":q.engine==="hybrid"?"The two low latency queues each have a sustained lane rate in this direction. The yellow mark shows 75% of that rate. Short bursts can exceed 100%. Video, Best effort and Bulk share available bandwidth with weights of 60%, 30% and 10% when all three are busy. Their bars show how much of this direction’s total capacity each lane is using.":
    "fq_codel (light) engine. Low latency goes first; Normal and Bulk share the rest; Bulk gives way first.";
  const order=["Game lane","Voice lane","Video","Buffered video","Best effort","Bulk"];
  const rank=t=>{const i=order.indexOf(t.name==="Everything else"?"Best effort":t.name);return i<0?order.length:i;};
  const tins=q.engine==="hybrid"?[...q.tins].sort((a,b)=>rank(a)-rank(b)):q.tins;
  return '<div class="tier-col"><h3><span data-afq-direction="'+(label==="Download"?"down":"up")+'">'+label+'</span>'+' <small>· '+engine+(cap?' · '+cap:'')+'</small> '+tip(note,'<span class="tip">?</span>')+'</h3>'+tins.map(t=>{
    const name=q.engine==="hybrid"?({"Game lane":queueLabel("Gaming"),"Voice lane":queueLabel("Voice"),"Everything else":"Best effort"}[t.name] || t.name):t.name;
    const dedicated=q.engine==="hybrid" && (t.name==="Game lane" || t.name==="Voice lane");
    const limit=dedicated?t.thresholdKbps:q.unlimited?(lineRate || configuredRate):q.rateKbps;
    const scale=dedicated?"lane rate":q.unlimited?(lineRate?"line speed":"configured rate"):"shaped rate";
    const pct=limit?100*t.rateKbps/limit:0;
    const marked=dedicated && limit>0;
    const level=marked && pct>=100?" over":marked && pct>=75?" near":"";
    const warning=level===" over"?"At or above the sustained lane rate. Short bursts are expected. If this persists, review the flows assigned to this lane and its size in [[Shape your speeds|shapingRates]].":
      level===" near"?"Using at least 75% of the sustained lane rate.":"";
    const flag=warning?" "+tip(warning,'<span class="tier-flag" role="img" aria-label="Lane usage warning">'+(level===" over"?"⛔":"⚠")+'</span>'):"";
    const shown=t.rateKbps>0 && t.rateKbps<1?"<1 kbps":formatRate(t.rateKbps);
    const reading=meterReading(shown,t.rateKbps,limit,scale)+(dedicated && !limit?" · lane rate unavailable":"");
    const detail=name+": "+shown+(limit?" of "+formatRate(limit)+" "+scale:"")+". Last 10 s: "+t.drops10+" dropped. Since the shaper started: "+t.dropsTotal+" dropped."+
      (level?" Traffic is "+(level===" over"?"at or above":"near")+" the sustained lane rate.":"");
    return '<div class="tier-row'+level+'" data-queue-tone="'+queueTone(t.name)+'"><div class="tier-label"><span>'+tip(detail,escapeText(name))+flag+'</span><small>'+reading+'</small></div>'+
      (limit?'<div class="tier-bar'+(marked?' priority-meter':'')+'" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="'+Math.min(100,Math.round(pct))+'" aria-label="'+escapeText(name+' '+label)+'"><span style="width:'+Math.min(100,pct)+'%"></span></div>':'<span aria-hidden="true"></span>')+
      '<div class="tier-stats">'+t.drops10+' dropped /10 s</div></div>';
  }).join("")+'</div>';
}
function renderTierUse(active,on){
  const grid=$("tierGrid");
  if(!grid)return;
  if(pcTableActive && liveSource==="router"){renderRouterTierUse(on);return;}
  const adaptive=state.wan.mode==="adaptive";
  shapingNow=on;
  const hasLine=lineKbps("down") || lineKbps("up");
  $("tierBadge").replaceChildren();
  $("tierBase").textContent=(shapingNow
    ?"Shaping now · shares of ↓ "+formatRate(wanBaseKbps("down"))+" / ↑ "+formatRate(wanBaseKbps("up"))+(adaptive?" (adaptive, current rate varies)":" (fixed limit)")+(state.wan.always===true?" · always on":"")
    :"Not shaping now · reference: "+(hasLine?"your speed test":"your shaping limits")+" ↓ "+formatRate(wanBaseKbps("down"))+" / ↑ "+formatRate(wanBaseKbps("up")))+" · QoS settings › Shape your speeds";
  const used={down:{},up:{}};
  for(const row of active){
    if(!row.dirQueue || !row.rateKbps)continue;
    ["up","down"].forEach((dir,i)=>{
      // Gaming and Voice both use CAKE's Voice tier (the "Low latency" row of CAKE_TIERS).
      const q=isLowLatency(row.dirQueue[i])?"Low latency":row.dirQueue[i] || "Best effort";
      used[dir][q]=(used[dir][q] || 0)+row.rateKbps[dir];
    });
  }
  const over=[];
  grid.innerHTML=[["down","Download"],["up","Upload"]].map(([dir,label])=>{
    const base=wanBaseKbps(dir);
    return '<div class="tier-col"><h3><span data-afq-direction="'+(label==="Download"?"down":"up")+'">'+label+'</span>'+'</h3>'+CAKE_TIERS.map(([tier,queue,share])=>{
      const limit=base*share, value=used[dir][queue] || 0, pct=limit?value/limit*100:0;
      const level=tier==="Bulk" || tier==="Best effort"?"":pct>=100?" over":pct>=75?" near":"";
      if(level===" over")over.push(tier+" "+label.toLowerCase());
      const tierTip={Voice:"Traffic from Low latency (Games) and Low latency (Voice). Goes first while it stays under 25% of your speed.",Video:"Video queue. Ahead of Best effort while under 50% of your speed.","Best effort":"Everything without a mark. Shares fairly between connections and devices.",Bulk:"Downloads and updates. Gives way to everything else; it can still use spare bandwidth."}[tier];
      const flag=level===" over"?' <span class="tier-flag float-tip" tabindex="0" data-tip="Over its share. Everything in this tier, your game included, has lost its head start until use drops below the line.">⛔</span>':
        level===" near"?' <span class="tier-flag float-tip" tabindex="0" data-tip="Over 75% of its share. If it passes 100%, this tier loses its priority. Check the [[Connections table|connectionHead]] for big flows in Low latency.">⚠</span>':'';
      return '<div class="tier-row'+level+'" data-queue-tone="'+queueTone(queue)+'"><div class="tier-label"><span class="float-tip" tabindex="0" data-tip="'+tierTip+'">'+tier+(queue!==tier?' <small>('+(queue==="Low latency"?"both Game and Voice low latency queues":queue)+')</small>':'')+flag+'</span><small>'+formatRate(value)+' of '+formatRate(limit)+' · '+(pct<1 && value>0?'<1':Math.round(pct))+'%</small></div>'+
        '<div class="tier-bar'+(tier==='Voice' || tier==='Video'?' priority-meter':'')+(level?'':' marked')+'" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="'+Math.min(100,Math.round(pct))+'" aria-label="'+tier+' '+label+' use"><span style="width:'+Math.min(100,pct)+'%"></span></div></div>';
    }).join("")+'</div>';
  }).join("");
  $("tierNote").textContent=over.length
    ?"Over its share: "+over.join(", ")+". Traffic in that tier is losing its priority. Check which connections are in Low latency and move big ones out."
    :(shapingNow?"":"Tiers only take effect while CAKE is shaping (a flow group set to “Shape while this group is active” has an active flow). Until then the bars show what the shares would be. "+(hasLine?"":"Add your speed test under QoS settings › Shape your speeds for an accurate reference. "))+
     (pcTableActive && liveSource!=="router"?"This PC only. On the router this covers the whole network. ":"")+"Bars fill toward each tier’s share; amber at 75%, red when over.";
}
// One shaping decision for the cards: on while a WAN-shaping flow is active, then held for holdSeconds
// so a channel change or reconnect (new IP/port) never runs unshaped.
let lastShapingFlow=null;
function shapingDecision(active){
  const triggers=[...new Set(active.filter(row=>state.groups[row.group]?.cap || (state.auto && state.autoShape!==false && (row.autoBoost || row.autoPrioritized)))
    .map(row=>row.autoBoost || row.autoPrioritized?"auto-prioritized traffic":row.activity || row.name))];
  const now=Date.now(), hold=(state.wan.holdSeconds ?? 120)*1000;
  if(triggers.length)lastShapingFlow={at:now,names:triggers};
  const holdingMs=!triggers.length && lastShapingFlow && hold>0 ? Math.max(0,hold-(now-lastShapingFlow.at)) : 0;
  if(state.wan.markOnly===true)return {triggers,always:false,holdingMs:0,on:false,markOnly:true};
  return {triggers,always:state.wan.always===true,holdingMs,on:state.wan.always===true || triggers.length>0 || holdingMs>0};
}
// Tells the user, per flow group, whether its flows are actually protected (needs Low latency AND shaping).
// One hold for every trigger (flow groups with Shape while active, and auto-prioritize).
function holdText(){
  const s=state.wan.holdSeconds ?? 120;
  return s===0?"stops right away":s<60?s+" s":(s/60)+" min";
}
function shapeTriggers(){
  const el=$("shapeTriggers");
  if(!el)return;
  const groups=Object.entries(state.groups).filter(([,g])=>g.cap).map(([name])=>name);
  // The groups that turn shaping on are set per group in Flow groups: listed here with a link, next to When to shape.
  const autoOn=state.auto && state.autoShape!==false;
  // Mark only: say whether another shaper uses the tags (the router reports what it found), or that nothing does.
  const mark=$("markNote");
  if(mark){
    const ext=window.AFQ_STATUS?.external || [];
    mark.hidden=state.wan.markOnly!==true;
    mark.textContent=ext.length?"Another shaper found: "+ext.join("; ")+". For AnyFlowQoS's tags to count, it must use diffserv4 (or similar tiers) and must not wash (clear) DSCP marks.":
      "No other shaper found on this router. Tags are applied (you can see them in the Flow monitor), but with nothing shaping they don't lower your ping on the internet line.";
  }
  // The line under the When-to-shape choice: what switches shaping on (FlowSense), or that it never turns off (Always).
  const lab=$("whenSummaryLabel");
  if(lab)lab.textContent=(state.wan.markOnly===true?"Shaping":state.wan.always===true?"Always on":"Traffic that starts shaping");
  // Each name is a small chip that jumps to where it is set (Flow groups, or Auto-prioritize).
  const chip=(text,target,tip)=>'<button type="button" class="trigger-chip" data-goto="'+target+'" title="'+escapeText(tip)+'">'+escapeText(text)+'</button>';
  el.innerHTML=state.wan.markOnly===true?"off: tag traffic only is chosen, so AnyFlowQoS never shapes.":
    state.wan.always===true?"CAKE shapes all traffic, all the time; flow groups and Auto-prioritize don't switch it on or off.":
    (groups.length?groups.map(g=>chip(g,"policies","Go to Flow groups to change this")).join(" "):"none yet "+chip("Choose in Flow groups","policies","Go to Flow groups"))+
    (autoOn?' <span class="trigger-and">and</span> '+chip("Auto-prioritized games and calls","auto","Go to Auto-prioritize to change this"):"");
  const box=$("autoShapeOn");
  if(box){box.checked=state.autoShape!==false;box.disabled=state.wan.always===true || state.wan.markOnly===true || !state.auto;
    box.title=state.wan.markOnly===true?"Tag traffic only never shapes, so this does not matter":state.wan.always===true?"Always is selected under When to shape, so this setting is unused":!state.auto?"Turn on Auto-prioritize to use this":"";}
}
function autoShapeStatus(){
  shapeTriggers();
  const el=$("autoShapeStatus");
  if(!el)return;
  el.hidden=!state.auto;
  if(el.hidden)return;
  const shapingOff=state.wan.markOnly===true || $("rules").classList.contains("qos-off");
  el.className="group-status";
  if(shapingOff){
    el.textContent="Auto-prioritize can tag matching connections when tagging is enabled. Traffic shaping is off.";
  }else if(state.wan.always===true){
    el.classList.add("ok");
    el.textContent="✓ Protected · Matching UDP traffic gets Low latency. Shaping is always on.";
  }else if(state.autoShape!==false){
    el.classList.add("ok");
    const timer=$("shapeHold");
    const duration=timer.querySelector('option[value="'+Number(state.wan.holdSeconds ?? 120)+'"]')?.textContent || holdText();
    const timing=state.wan.holdSeconds===0?"stops right away":"stays on for "+duration;
    el.innerHTML='✓ Protected · Matching UDP traffic gets Low latency and start shaping. After the last trigger ends, shaping <a href="#shapeHold" class="status-jump" data-goto="shapeHold">'+escapeText(timing)+'</a>.';
  }else{
    el.classList.add("warn");
    el.innerHTML='Matching UDP traffic gets Low latency. Enable <a href="#autoShapeOn" class="status-jump" data-goto="autoShapeOn">Can turn shaping on</a> to let them start FlowSense.';
  }
}
function groupStatus(group,policy){
  if(state.wan.markOnly===true)return {cls:"",icon:"",short:policy.queue==="Best effort"?"Not prioritized":"Tagged only",text:"Tag only: "+queueLabel(policy.queue)+" tag, but AnyFlowQoS never shapes (tag traffic only). It helps only if another shaper uses the tags."};
  const shaped=policy.cap || state.wan.always===true;
  const how=state.wan.always===true?"shaping is always on":"shapes while active";
  const fallback=state.wan.engine==="custom" && customQueueFallback(policy.queue,state.wan.custom,policy.fallback);
  if(fallback)return {cls:"",icon:"",short:queueLabel(fallback)+" lane",text:queueHint(policy.queue,policy.fallback)[1]};
  if(policy.queue==="Buffered video")return {cls:"",icon:"",short:"Buffered video",text:queueHint(policy.queue,policy.fallback).join(" · ")};
  if(isLowLatency(policy.queue))return shaped
    ?{cls:"ok",icon:"✓",short:"Protected",text:"Protected · "+queueLabel(policy.queue)+" + "+how}
    :{cls:"warn",icon:"⚠",short:"Not protected",text:"This group gets "+queueLabel(policy.queue)+". To let it start shaping, enable [[Turns shaping on|policies]]. To shape all traffic continuously, select Always under [[When to shape|whenSeg]]."};
  if(policy.queue==="Bulk")return {cls:"",icon:"",short:"Gives way",text:"Bulk · gives way to everything else"+(policy.cap?" · also turns shaping on":"")};
  if(policy.queue==="Video")return {cls:"",icon:"",short:"Video tier",text:"Video tier · ahead of Best effort, behind both low latency queues"+(policy.cap?" · turns shaping on while active":" · only takes effect while something shapes")};
  return {cls:"",icon:"",short:policy.cap?"Shapes":"Not prioritized",text:policy.queue+(policy.cap?" · turns shaping on while active":" · not prioritized")};
}
// Mini trends use one point per connection snapshot, independent of table redraws.
const monitorTrends=(()=>{
  const samples=[],span=60000;
  const preference="anyflow-monitor-mini-trends";
  let source,previous,toggle,enabled=true;
  try{enabled=localStorage.getItem(preference)!=="off"}catch{}
  function syncToggle(){
    toggle.setAttribute("aria-pressed",String(enabled));
    toggle.title=enabled?"Hide both mini graphs":"Show both mini graphs";
  }
  function addToggle(){
    toggle=document.createElement("button");
    toggle.type="button";toggle.id="metricTrendToggle";
    toggle.setAttribute("aria-label","Mini graphs for active connections and low latency flows");
    toggle.innerHTML='<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 2v12h12 M4 10l3-4 3 2 4-5"/><path class="trend-off" d="M2 1l13 13"/></svg>';
    toggle.onclick=()=>{
      enabled=!enabled;
      try{localStorage.setItem(preference,enabled?"on":"off")}catch{}
      syncToggle();
      samples.length=0;previous=null;
      for(const id of ["countTrend","lowTrend"])$(id)?.remove();
    };
    syncToggle();
    toggle.append("Mini graphs");
    $("monitor").querySelector(":scope > .heading").append(toggle);
  }
  const gap=5500;
  function repaint(now){
    const last=samples.at(-1)?.at;
    const end=now-last<=gap?last:now,cut=end-span;
    // Keep one preceding point only if its line crosses the window boundary.
    while(samples.length&&samples[0].at<cut&&
      (!samples[1]||samples[1].at<=cut||samples[1].at-samples[0].at>gap))samples.shift();
    paint("count","count",end);paint("low","low",end);
  }
  function paint(id,key,now){
    const value=$(id);
    let graph=$(id+"Trend");
    if(!graph){
      graph=document.createElement("span");
      graph.id=id+"Trend";graph.className="metric-trend";
      graph.setAttribute("role","img");
      value.after(graph);
    }
    graph.hidden=!samples.length;
    if(!samples.length)return;
    const values=samples.map(s=>s[key]),cut=now-span;
    const observed=samples[0].at<cut?values.slice(1):values;
    const description="Last 60 seconds · observed range "+Math.min(...observed)+"–"+Math.max(...observed);
    if(samples[0].at<cut){
      const fraction=(cut-samples[0].at)/(samples[1].at-samples[0].at);
      values[0]+=(values[1]-values[0])*fraction;
    }
    const peak=Math.max(1,...values);
    graph.title=description;graph.setAttribute("aria-label",description);
    let line="",area="",start=0;
    for(let i=0;i<samples.length;i++){
      const x=100*Math.max(0,samples[i].at-cut)/span,y=31-28*values[i]/peak;
      if(i===start){line+="M"+x+","+y;area+="M"+x+",34"}
      else line+="L"+x+","+y;
      area+="L"+x+","+y;
      if(!samples[i+1]||samples[i+1].at-samples[i].at>gap){
        if(i===start)line+="h-1";
        area+="L"+x+",34Z";start=i+1;
      }
    }
    graph.innerHTML='<svg aria-hidden="true" viewBox="0 0 100 34" preserveAspectRatio="none"><path fill="currentColor" opacity=".10" d="'+area+'"/><path vector-effect="non-scaling-stroke" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" fill="none" d="'+line+'"/></svg>';
  }
  // Use router timestamps only for missing intervals. Keep real local points
  // and do not bridge a true outage or mix the PC and router sources.
  window.afqRestoreMini=({now,mini})=>{
    if(!enabled||!pcTableActive||liveSource!=="router"||source!=="router"||
       document.hidden||$("monitor").hidden||!Number.isFinite(now)||!Array.isArray(mini))return;
    // Both timestamps are whole router seconds. A half-second correction
    // would push a sample at exactly 60 seconds outside the window.
    const end=Date.now(),offset=end-now*1000;
    for(const point of mini){
      if(!Array.isArray(point)||point.length!==3||!point.every(Number.isFinite))continue;
      const [t,count,low]=point,at=t*1000+offset;
      if(at>end||at<end-span-gap||count<0||low<0||low>count||samples.some(s=>Math.abs(s.at-at)<1000))continue;
      samples.push({at,count,low});
    }
    samples.sort((a,b)=>a.at-b.at);
    repaint(end);
  };

  return (active,low)=>{
    if(!toggle)addToggle();
    const now=Date.now(),kind=pcTableActive?liveSource:"demo";
    if(source!==kind||now<samples.at(-1)?.at){
      samples.length=0;source=kind;previous=null;
    }
    if(!active){
      for(const id of ["countTrend","lowTrend"])if($(id))$(id).hidden=true;
      previous=null;return;
    }
    if(kind==="router"){
      const devices=new Set(active.map(r=>r.deviceMac||r.device).filter(Boolean));
      $("activeScope").textContent=devices.size?"Across "+devices.size+(devices.size===1?" device":" devices"):active.length?"All LAN devices":"No active devices";
      let games=0,voice=0;
      for(const r of low){
        if(/^(Gaming|Game lane)\b/.test(r.queue))games++;
        else if(/^Voice\b/.test(r.queue))voice++;
      }
      const other=low.length-games-voice;
      $("lowScope").textContent=[games&&games+" Gaming",voice&&voice+" Voice",other&&other+" Low latency"].filter(Boolean).join(" · ")||"No low latency traffic";
    }
    if(!enabled||document.hidden||$("monitor").hidden||pcTableActive&&previous===pcSockets)return;
    previous=pcSockets;
    if(now-samples.at(-1)?.at<1000)samples.pop();
    samples.push({at:now,count:active.length,low:low.length});
    repaint(now);
  };
})();
function renderMonitorMetrics(snapshot){
  $("wanLabel").textContent=pcTableActive?"WAN shaping · your policies":"WAN shaping";
  // Short card notes: one line on a normal width, wrapping only when the cards get narrow. Full wording in the hover text.
  const scopeNote=pcTableActive?(liveSource==="router"?["All LAN devices","Active saved connections and other WAN connections with recent traffic, across all devices"]:["This PC · last 10 s","This PC · traffic in the last 10 seconds"]):["Simulated network","Simulated network"];
  $("activeScope").textContent=scopeNote[0]; $("activeScope").title=scopeNote[1];
  const lowNote=pcTableActive?(liveSource==="router"?["Active · either direction","Active connections assigned to low latency. Two players can count here while sharing one entry in Active Flows."]:["Preview queue · either direction","Preview queue, in either direction"]):["Simulated queue","Simulated queue"];
  $("lowScope").textContent=lowNote[0]; $("lowScope").title=lowNote[1];
  if(pcTableActive && !pcMetricsReady){
    if(liveSource==="router")renderRouterTierUse();
    for(const id of ["count","low"])$(id).textContent="—";
    monitorTrends(null);
    if(!window.renderShapingStatus?.()){$("cap").textContent="—";$("trigger").textContent="Waiting for live traffic measurements";}
    return;
  }
  // A recognized endpoint can still have counter history after gameplay stops.
  // Use the watcher's session flag when available, independent of table filters.
  const router=pcTableActive && liveSource==="router";
  const active=pcTableActive?snapshot.filter(row=>row.sample &&
    (!router || row.routerDecision?.flowActive!==false)):snapshot;
  const applied=router?active.filter(row=>!row.routerDecision?.detectOnly):active;
  const shaping=router && window.AFQ_STATUS?.recognizer?.shaping;
  const decision=typeof shaping?.on==="boolean"
    ? {on:shaping.on,triggers:[],holdingMs:0} : shapingDecision(applied);
  renderTierUse(active,decision.on);
  $("count").textContent=active.length;
  const lowRows=applied.filter(row=>isLowLatency(row.queue));
  $("low").textContent=lowRows.length;
  monitorTrends(active,lowRows);
  const {triggers,holdingMs}=decision;
  const adaptive = state.wan.mode==="adaptive";
  const settings=state.wan.adaptive;
  const monitoring=adaptive && !settings.down.enabled && !settings.up.enabled;
  function displayRate(dir){
    const cfg=settings[dir];
    return adaptive && cfg.enabled ? cfg.min/1000+"–"+cfg.max/1000 : state.wan[dir+"Kbps"]/1000;
  }
  if(window.renderShapingStatus?.())return;
  const always=state.wan.always===true;
  if(decision.on){
    const rateLabel=(dir,arrow)=>{
      const el=document.createElement("span");el.dataset.afqDirection=dir;
      el.textContent=arrow+" "+displayRate(dir);return el;
    };
    $("cap").replaceChildren(rateLabel("down","↓")," / ",rateLabel("up","↑")," Mbps");
  }else $("cap").textContent=pcTableActive?"Off":"Uncapped";
  const mode=monitoring?"Monitor only · fixed limits":adaptive?"Adaptive bounds":"Fixed";
  const engine=state.wan.multiQueue?(AFQ.live?"cake_mq requested":"cake_mq"):"CAKE";
  $("trigger").textContent = always ? mode+" · "+engine+" · Always on"+(triggers.length?" · "+triggers.join(", "):"") :
    triggers.length ? mode+" · "+engine+" · "+triggers.join(", ") :
    holdingMs ? mode+" · "+engine+" · holding "+Math.ceil(holdingMs/1000)+" s after "+lastShapingFlow.names.join(", ")+" went quiet" : "No active flow needs WAN shaping";
}
// Auto-prioritize unticked: its own settings are greyed out (still viewable), like QoS does for its sections.
function autoOffView(){
  const tagOff=$("autoArticle").classList.contains("tag-off");
  const autoOff=tagOff || !(window.afqConsoleQos?.choice("auto") ?? state.auto);
  const bulkOff=tagOff || !$("bulkDetect").checked;
  // Disabling a native fieldset covers its radios and newly discovered devices.
  // The Console picker stays openable so the saved selection can be inspected.
  for(const [off,ids] of [[autoOff,["thresholdInput","recommendSize","autoDestination","autoFallback","autoReassess","autoMirror","autoSkipWeb","autoDevices","autoNeverFields","autoSkipVpn","autoExclude","resetThreshold"]],
    [bulkOff,["bulkProtocol","bulkParallel","bulkConnections","bulkMinBytes","bulkEnter","bulkRelease","bulkInput","bulkDevices","bulkNeverFields","bulkSkipVpn","bulkExclude","resetBulk"]]]){
    for(const id of ids){
      const el=$(id);
      if(el.disabled!==off)el.disabled=off;
    }
  }
}
function render() {
  renderEffectiveLaneRates();
  renderLibrary();
  const games=new Map([["idle","No game running"],["new","New unidentified game / server"],["game2","Unidentified game session"]]);
  for(const [key,profile] of Object.entries(state.profiles)){
    if(key.startsWith("game"))games.set(key,profile.name);
  }
  if($("sessions"))$("sessions").innerHTML=devices.map((device,i)=>'<label>'+device+'<select data-pc="'+i+'">'+Array.from(games,([key,name])=>'<option value="'+key+'" '+(key===state.sessions[i] || (key==="new" && state.sessions[i]==="game1" && !state.profiles.game1)?"selected":"")+'>'+escapeText(name)+'</option>').join("")+'</select></label>').join("");
  renderConnectionStats(flows);
  $("auto").checked=window.afqConsoleQos?.choice("auto") ?? state.auto;
  $("bulkDetect").checked=window.afqConsoleQos?.choice("bulkDetect") ?? state.bulkDetect;
  setTimeout(autoOffView);
  if($("applyThreshold")?.onclick)updateThresholdButtons();
  if($("autoNoDevices"))$("autoNoDevices").hidden=!(state.auto && autoNoDevices());
  autoShapeStatus();
  const shapeTip="With [[FlowSense|whenSeg]], traffic in this group starts shaping at your [[shaping rates|shapingRates]]. After the last trigger ends, the [[timer|shapeHold]] determines when shaping stops. This timer is shared with [[Auto-prioritize|auto]].";
  const gv=groupView, all=Object.entries(state.groups);
  const statusTip="Protected: this group is assigned to a low latency queue and the router shapes while it is active, so its traffic really goes first when the line is busy. Not protected: it is assigned to a low latency queue, but nothing shapes while it is active, so a big download in the house can still raise its ping.";
  const flowsOf=group=>Object.values(state.profiles).filter(p=>!p.entryOf && p.group===group).length;
  $("groupTools").hidden=false;
  $("enableGroupTriggers").disabled=all.every(([,p])=>p.cap);
  $("disableGroupTriggers").disabled=all.every(([,p])=>!p.cap);
  for(const [id,values] of [["groupQueueFilter",queues],["groupStatusFilter",[...new Set(all.map(([g,p])=>groupStatus(g,p).short))].sort()]]){
    const sel=$(id),cur=sel.value;
    sel.replaceChildren(sel.options[0],...values.map(v=>new Option(id==="groupQueueFilter"?queueGuide[v][0]:v,v)));
    sel.value=values.includes(cur)?cur:"";
  }
  const shown=all.filter(([g,p])=>((!gv.q || g.toLowerCase().includes(gv.q.toLowerCase())) &&
      (!$("groupQueueFilter").value || p.queue===$("groupQueueFilter").value) &&
      (!$("groupShapeFilter").value || (p.cap?"yes":"no")===$("groupShapeFilter").value) &&
      (!$("groupStatusFilter").value || groupStatus(g,p).short===$("groupStatusFilter").value)))
    .sort(([a,pa],[b,pb])=>{
      const key={name:[a,b],queue:[queues.indexOf(pa.queue),queues.indexOf(pb.queue)],shape:[pa.cap?1:0,pb.cap?1:0],status:[groupStatus(a,pa).short,groupStatus(b,pb).short],flows:[flowsOf(a),flowsOf(b)]}[gv.sort] || [0,0];
      const d=typeof key[0]==="number"?key[0]-key[1]:String(key[0]).localeCompare(String(key[1]));
      return (gv.desc?-d:d) || (gv.sort==="queue"?flowsOf(b)-flowsOf(a):0) || a.localeCompare(b);
    });
  const notProtected=all.filter(([g,p])=>groupStatus(g,p).cls==="warn").length;
  renderLaneGroups();
  // One-time note after "Low latency" was split into Gaming and Voice.
  const mig=state.queueMigration, migEl=$("queueMigrationNote");
  if(migEl){
    migEl.hidden=!mig || mig.dismissed===true || !mig.groups?.length;
    if(!migEl.hidden)migEl.innerHTML='<b>Choose Low latency (Games) or Low latency (Voice).</b> Your flow groups moved: '+
      mig.groups.map(m=>escapeText(m.name)+' → '+escapeText(queueLabel(m.queue))).join(", ")+
      '. Both still go first with CAKE; the Hybrid engine gives them separate lanes. Change any of them below. <button type="button" id="queueMigrationOk">OK</button>';
  }
  $("groupCount").textContent=(shown.length<all.length?"Showing "+shown.length+" of "+all.length+" flow groups":all.length+" flow group"+(all.length===1?"":"s"))+(notProtected?" · "+notProtected+" not protected":"");
  const head=(key,label,tip)=>'<span><button type="button" class="group-sort" data-gsort="'+key+'"'+(tip?' data-tip="'+escapeText(tip)+'"':'')+'>'+label+(gv.sort===key?(gv.desc?' ↓':' ↑'):'')+'</button></span>';
  const panel=$("policies").querySelector(".afq-match-panel");
  $("policies").innerHTML='<div class="group-row group-head">'+head("name","Flow group")+head("queue","Queue")+head("shape","Turns shaping on",shapeTip)+head("status","Status",statusTip)+'<span>Match saved flows on <span class="tip float-tip" tabindex="0" role="note" aria-label="Match on help" data-tip="Choose which devices can match saved flows in this group. For example, select Gaming PCs so only those PCs can match a saved Valorant flow, even on a shared server. Device defaults and enforced queues are managed in Device groups. Edit your lists in [[Manage device groups|manageDevices]].">?</span></span>'+head("flows","Saved flows")+'<span></span></div>'+
    shown.map(([group,policy])=>{
    const g=escapeText(group), st=groupStatus(group,policy);
    const names=Object.values(state.profiles).filter(p=>!p.entryOf && p.group===group).map(p=>p.name);
    return '<div class="group-row"><span class="group-name"><strong>'+g+'</strong>'+devicePolicyLinks(policy)+'</span><span class="queue-cell"><span class="group-queue-options"><label>Primary<select data-group="'+g+'" aria-label="Queue for '+g+'">'+queueOptions(policy.queue)+'</select></label>'+
      '<label class="group-fallback">Fallback<select data-fallback="'+g+'" title="Used by the Custom engine when the primary lane is unavailable." aria-label="Fallback queue for '+g+'"></select></label></span>'+
      (h=>'<small class="queue-hint float-tip" tabindex="0" data-tip="'+escapeText(h[1])+'">'+escapeText(h[0])+'</small>')(queueHint(policy.queue,policy.fallback))+'</span>'+
      '<label class="group-cap"><input type="checkbox" data-cap="'+g+'" '+(policy.cap?'checked':'')+' aria-label="Shape while '+g+' is active"></label>'+
      '<span class="group-status float-tip '+st.cls+'" tabindex="0" data-tip="'+escapeText(st.text)+'">'+(st.icon?st.icon+' ':'')+st.short+'</span>'+
      '<button type="button" class="profile-link match-on" data-match-group="'+g+'" aria-expanded="false" aria-label="Match saved flows on devices for '+g+'">'+escapeText(policy.deviceGroups ? policy.deviceGroups.map(id=>state.deviceGroups?.[id]?.name).filter(Boolean).join(", ") || "No devices" : "All devices")+' ▾</button>'+
      '<span class="group-flows'+(names.length?' float-tip':'')+'" tabindex="0"'+(names.length?' data-tip="'+escapeText(names.join(", "))+'"':'')+'>'+names.length+'</span>'+
      '<span class="group-actions">'+
      // Same pencil icon as Rename in the Flow library.
      '<button type="button" class="group-delete group-rename" data-rename-group="'+g+'" title="Rename flow group" aria-label="Rename '+g+' flow group"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M13 4H5v16h14v-8M11 13l1-4 7-7 3 3-7 7-4 1ZM17 4l3 3M8 16h5"/></svg></button>'+
      '<button type="button" class="group-delete" data-delete-group="'+g+'" title="Delete flow group" aria-label="Delete '+g+' flow group"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/></svg></button></span></div>';
  }).join("");
  restoreMatchPanel(panel);
  for(const el of $("policies").querySelectorAll("[data-group]")){
    const group=state.groups[el.dataset.group];
    syncGroupFallback(el.closest(".queue-cell").querySelector("[data-fallback]"),group.queue,group.fallback);
    const badge=document.createElement("span");
    badge.className="save-state";
    badge.id="save-"+el.dataset.group;
    el.closest(".group-row").querySelector(".group-name").append(badge);
    const previous=groupFeedback.get(badge.id);
    if(previous){
      badge.textContent=previous.text;
      badge.dataset.phase=previous.phase;
    }
  }
}
const dialog=$("dialog"),content=$("content");
function prepareDialog(){
  const title=content.querySelector("h2");
  if(title){
    if(!title.id)title.id="afqDialogTitle";
    dialog.setAttribute("aria-labelledby",title.id);
  }else dialog.removeAttribute("aria-labelledby");
  // Only group the known action pairs. Preserve the actual nodes, submit
  // behavior, and tab order when a nested dialog returns to its parent.
  for(const cancel of content.querySelectorAll("#cancelRename,#cancelGroupRename,#cancelGroup,#cancelMove,#cancelDelete,#cancelRemoval,#cancelPortRows,#afqDevNameCancel")){
    if(cancel.closest(".afq-dialog-actions"))continue;
    const save=cancel.previousElementSibling;
    const action=save?.matches("button.primary")?save:cancel.nextElementSibling;
    if(!action?.matches("button"))continue;
    const row=document.createElement(cancel.parentElement.tagName==="P"?"span":"div");
    row.className="afq-dialog-actions";
    cancel.before(row);
    row.append(cancel,action);
  }
  dialog.scrollTop=0;
}
function show(html){
  const previous=dialog.open ? Array.from(content.childNodes) : [];
  const priorFocus=dialog.open ? document.activeElement : null;
  const priorScroll=dialog.scrollTop;
  const priorAction=$("dialogBack").onclick;
  content.innerHTML=html;
  prepareDialog();
  if(!dialog.open)dialog.showModal();
  backArrow(previous.length ? ()=>{
    clearTimeout(timer);
    content.replaceChildren(...previous);
    prepareDialog();
    backArrow(priorAction);
    if(priorFocus?.isConnected)priorFocus.focus({preventScroll:true});
    dialog.scrollTop=priorScroll;
  } : ()=>dialog.close());
}
async function confirmDialogSave(){
  if(!AFQ.router)return true;
  show('<h2 role="status">Saving…</h2>');
  const pending=content.firstElementChild;
  $("dialogBack").hidden=true;
  try{await window.waitForPolicySave();return dialog.open && content.firstElementChild===pending;}
  catch(error){
    if(dialog.open && content.firstElementChild===pending){
      show('<h2>Save unconfirmed</h2><p>'+escapeText(error.message)+'</p>');
      backArrow(()=>dialog.close());
    }
    return false;
  }
}
function backArrow(action){
  const button=$("dialogBack");
  button.hidden=false;
  button.disabled=false;
  button.onclick=action;
}
// Join signatures: the library's own list plus the ones the router learned by itself (window.routerLearned, router build),
// each removable. Removing either kind also tells the router not to learn it again.
function routerLearnedJoins(p){
  const name=typeof window.routerFlowName==="function"?routerFlowName(p.name):p.name;
  return (window.routerLearned?.joins?.[name] || []).filter(j=>!(p.joins || []).includes(j.sig));
}
// How each saved join signature came about (p.joinInfo[sig] = {by, at}); older ones have none and show "Saved by you".
const JOIN_BY={discovery:"DPI Discovery",analyze:"Analyze flow",quick:"Quick observation",inspect:"Add join signature",server:"From observed server",
  potential:"With a potential server",learned:"Learned by the page"};
function withJoin(p,sig,by){
  const joins=window.afqJoins?afqJoins.add(p,sig):[...new Set([...(p.joins || []),sig])];
  const info={};
  for(const j of joins)if(p.joinInfo?.[j])info[j]=p.joinInfo[j];
  if(!p.joinInfo?.[sig] && joins.includes(sig))info[sig]={by,at:new Date().toISOString()};
  return {joins,joinInfo:info};
}
// Flow Library rows. Compact local dates retain the full timestamp on hover.
const libraryClock=new Intl.DateTimeFormat("en-US",{hour:"numeric",minute:"2-digit"});
const libraryFullDate=new Intl.DateTimeFormat(undefined,{dateStyle:"medium",timeStyle:"medium"});
const libraryDate=new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric"});
const libraryYear=new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",year:"numeric"});
function libraryTimestamp(value,fallback="—"){
  const date=new Date(value);
  if(!value || isNaN(date))return escapeText(fallback);
  const fmt=date.getFullYear()===new Date().getFullYear()?libraryDate:libraryYear;
  return '<time class="library-stamp" datetime="'+date.toISOString()+'" title="'+escapeText(libraryFullDate.format(date))+'">'+
    fmt.format(date)+', '+libraryClock.format(date)+'</time>';
}
// Callers supply fixed attribute names and escaped values, as in the flow action buttons.
function libraryTrash(attrs,label){
  const name=escapeText(label);
  return '<button type="button" class="group-delete library-trash" '+attrs+' title="'+name+'" aria-label="'+name+'">'+
    '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/></svg></button>';
}
function joinListHtml(id,p){
  const own=p.joins || [], learnedHere=routerLearnedJoins(p), total=own.length+learnedHere.length;
  const sources={inspect:"Flow monitor",server:"Saved server",potential:"Potential server"};
  if(!total)return '';
  function row(sig,source,at,attrs,index,server){
    return '<li class="library-join"><code>'+escapeText(sig.replace(/^v1 /,""))+'</code>'+
      '<span class="library-origin"><span>'+escapeText(source)+(server?'<small>'+escapeText(server)+'</small>':'')+'</span>'+
      '<span>'+libraryTimestamp(at)+'</span></span>'+
      '<label class="join-match"><input type="checkbox" data-match-join="'+escapeText(sig)+'" data-key="'+id+'" aria-label="Match join signature '+(index+1)+' for '+escapeText(p.name)+'"><span class="afqs-local">Match signature</span></label>'+
      libraryTrash(attrs+' data-key="'+id+'"',"Remove join signature "+(index+1)+" for "+p.name)+'</li>';
  }
  return '<details class="library-joins" data-join-settings="'+id+'"><summary>Join signatures ('+total+')</summary>'+
    '<small class="afqs-help">Use Apply to save changes. Unchecked signatures stay saved.</small>'+
    '<div class="afqs-actions">'+
    (total>1?'<label class="match-all"><input type="checkbox" data-join-all> Match all '+total+' join signatures</label>':'')+
    '<button type="button" data-apply-joins disabled>Apply signature changes</button>'+
    '<button type="button" data-discard-joins disabled>Discard</button></div>'+
    '<div class="library-join library-columns"><span>Signature</span><span>Source</span><span>Added</span><span class="join-heading">Match signature</span></div>'+
    '<ul class="join-list">'+own.map((sig,i)=>{
      const info=p.joinInfo?.[sig];
      return row(sig,sources[info?.by]||JOIN_BY[info?.by]||"Saved by you",info?.at,'data-remove-join="'+i+'"',i);
    }).join("")+learnedHere.map((j,i)=>row(j.sig,"Router",j.at?j.at*1000:null,
      'data-remove-learned="'+escapeText(j.sig)+'"',own.length+i,j.server)).join("")+'</ul></details>';
}
// Join-signature snapshot kept with an Observed server (p.serverJoins), and whether the flow's list already covers it.
function serverJoinHtml(id,p,server){
  // 0.9.64.78: the router's own record (a join signature it learned from this server, with no page open) comes first;
  // an older page-made snapshot is still shown when the router has none.
  const remote=window.afqJoins?.remoteOf?.(server), learnedJoin=remote && routerLearnedJoins(p).find(j=>j.server===remote);
  if(learnedJoin && window.afqJoins){
    const d=afqJoins.describe(learnedJoin.sig);
    return '<small class="join-snap">Join signature learned by the router: '+escapeText(d?d.opening+(d?.markers.length?' · '+d.markers.join("; "):''):learnedJoin.sig)+' · in Join signatures</small>';
  }
  const snap=p.serverJoins?.[server];
  if(!snap?.sig || !window.afqJoins)return '';
  const d=afqJoins.describe(snap.sig), have=afqJoins.covered(p,snap.sig);
  return '<small class="join-snap">Join signature saved: '+escapeText(d?d.opening+(d?.markers.length?' · '+d.markers.join("; "):''):snap.sig)+
    (have?' · in Join signatures':' <button type="button" class="profile-link" data-add-server-join="'+escapeText(server)+'" data-key="'+id+'">Add to Join signatures</button>')+'</small>';
}
async function saveFlowEvidence(key,profile,title,server,onConfirmed,base=state.profiles){
  const profiles={...base,[key]:profile};
  try{localStorage.setItem("anyflow-demo-v1",JSON.stringify({...state,profiles}));}
  catch{return "Could not save this in this browser.";}
  state.profiles=profiles;
  refreshPolicies();
  if(!await confirmDialogSave())return null;
  onConfirmed?.();
  show('<h2>'+escapeText(title)+'</h2><p>'+escapeText(profile.name)+(server?' · '+escapeText(server):'')+'</p>'+
    '<button class="primary" id="serverDone">Done</button> <button id="serverLibrary">View flow library</button>');
  $("dialogBack").hidden=true;
  $("serverDone").onclick=()=>dialog.close();
  $("serverLibrary").onclick=()=>{dialog.close();openLibraryProfile(key);};
  return null;
}
// Add any available evidence from this connection in one library save.
function normalizeHostnamePattern(raw){
  const pattern=String(raw || "").trim().toLowerCase().replace(/\.$/,"");
  const domain=pattern.startsWith("*.")?pattern.slice(2):pattern;
  const labels=domain.split(".");
  if(domain.length>253 || /^(?:\d{1,3}\.){3}\d{1,3}$/.test(domain) || labels.length<2 || !labels.every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))return "";
  return pattern;
}
function matchingHostnameFlows(profiles,hostname){
  const name=normalizeHostnamePattern(hostname);
  if(!name || name.startsWith("*."))return [];
  return Object.entries(profiles).filter(([,p])=>(p.hostnames || []).some(raw=>{
    const pattern=normalizeHostnamePattern(raw);
    return pattern.startsWith("*.")?name.endsWith(pattern.slice(1)):name===pattern;
  }));
}
function hostnameSuggestion(row,groups){
  const host=normalizeHostnamePattern(row?.hostname);
  if(!host || host.startsWith("*.") || !["sni","dns"].includes(row.hostname_source))return null;
  const video=row.hostname_activity==="Likely video delivery";
  const suffix=row.hostname_service==="Netflix" && ["nflxvideo.net","nflximg.net","netflix.com"].find(domain=>host.endsWith("."+domain));
  const preferred=video?"buffered streaming":"best effort", queue=video?"Buffered video":"Best effort";
  const group=Object.keys(groups).find(k=>k.toLowerCase()===preferred) || Object.keys(groups).find(k=>groups[k].queue===queue) || "Unassigned";
  const name=row.hostname_service==="Netflix"?(video?"Netflix video":row.hostname_activity==="Likely images or static assets"?"Netflix images":"Netflix services"):host.slice(0,32);
  return {pattern:suffix?"*."+suffix:host,name,group};
}
function observedHostnameLabel(row){
  if(!row.hostname || !["sni","dns"].includes(row.hostname_source))return "";
  return (row.hostname_source==="sni"?(row.protocol==="UDP"?"QUIC hostname":"TLS SNI"):"DNS")+" · "+row.hostname;
}
function hostnameDetail(text){
  return '<small class="conn-sub" style="overflow-wrap:anywhere">'+escapeText(text)+'</small>';
}
function hostnameLine(row){
  const label=observedHostnameLabel(row);
  if(!label)return "";
  const activity=row.hostname_service?'<small class="conn-sub">'+escapeText([row.hostname_service,row.hostname_activity].filter(Boolean).join(" · "))+'</small>':"";
  return activity+hostnameDetail(label);
}
function groupedHostnames(rows){
  const counts=new Map();
  for(const row of rows){
    const label=observedHostnameLabel(row);
    if(label)counts.set(label,(counts.get(label) || 0)+1);
  }
  const labels=[...counts].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0]));
  const lines=labels.slice(0,2).map(([label,n])=>hostnameDetail(label+" ("+n+" of "+rows.length+")"));
  if(labels.length>2)lines.push(hostnameDetail("Show connections for "+(labels.length-2)+" more"));
  return lines.join("");
}
function hostnameEvidence(row){
  if(!row.hostname || !["sni","dns"].includes(row.hostname_source))return "";
  const fields=[["Observed hostname",row.hostname],["Evidence source",row.hostname_source==="sni"?(row.protocol==="UDP"?"QUIC hostname (TLS ClientHello SNI)":"TLS ClientHello SNI"):"Recent DNS answer for this device"]];
  if(row.tlsProfile)fields.push(["TLS client fingerprint",row.tlsProfile]);
  if(row.tlsHint)fields.push(["Handshake similarity",row.tlsHint]);
  if(row.tlsCertificate)fields.push(["Leaf certificate (unverified)",row.tlsCertificate]);
  if(row.hostname_service)fields.push(["Service",row.hostname_service]);
  if(row.hostname_activity)fields.push(["Inferred activity",row.hostname_activity]);
  return '<dl>'+fields.map(([label,value])=>'<dt>'+label+'</dt><dd>'+escapeText(value)+'</dd>').join("")+'</dl>';
}
function observedServerAction(server,matchedKey,row){
  if(!server && !row)return;
  const bar=document.createElement("p");
  bar.className="inspect-adds";
  const add=document.createElement("button");
  add.type="button";
  add.textContent="Add to flow…";
  bar.append(add);
  const slot=document.getElementById("inspectAdds");
  if(slot){bar.className="inspect-adds-inline";slot.replaceWith(...bar.childNodes);}
  else content.append(bar);
  add.onclick=()=>openEvidenceForm(server,matchedKey,row);
}
function flowWithState(p,v){return v==="paused"?{...p,enabled:false}:{...p,enabled:true,applyPriority:v==="active"};}
// Connection evidence belongs to one recognition entry. Build the family
// changes in memory so cancelling or rejecting evidence never creates a row.
function connectionDestination(initial,changed){
  const flow=$("inspectFlow"),sub=$("inspectSub"),label=$("inspectSubName"),first=$("inspectOriginal");
  const snapshot=new Map(Object.entries(state.profiles));
  const mode=$("inspectFlowState"),hint=$("inspectStateHint");
  function describeState(){
    const family=adding()||sub.options.length>2;
    hint.textContent=(family?"Applies to the entire flow and all sub-flows. ":"")+
      ({active:"Use the flow group’s priority.",detect:"Recognize traffic without applying priority or triggering shaping.",
        paused:"Keep the evidence and skip recognition."})[mode.value];
  }
  mode.onchange=describeState;
  const adding=()=>!!flow.value&&flow.value!=="@new"&&sub.value==="@entry";
  const key=()=>flow.value==="@new"?"@new":adding()?"":sub.value;
  function showFields(){
    $("inspectSubNew").hidden=!adding();
    $("inspectFirstField").hidden=!!snapshot.get(flow.value)?.entryLabel;
    describeState();
  }
  function load(selected){
    const parent=snapshot.get(flow.value);
    $("inspectStateField").hidden=!flow.value;
    mode.value=parent?.enabled===false?"paused":parent?.applyPriority===false?"detect":"active";
    sub.replaceChildren();
    $("inspectSubField").hidden=!parent;
    label.value="";
    if(parent){
      first.value=parent.group==="Gaming"?"Gameplay":"Main";
      for(const id of afqEntries.members(flow.value)){
        const p=snapshot.get(id);
        if(p)sub.add(new Option(p.entryLabel||"Main flow",id));
      }
      sub.add(new Option("+ New sub-flow…","@entry"));
      sub.value=selected||flow.value;
    }
    showFields();
  }
  flow.value=snapshot.has(initial)?afqEntries.rootKey(initial):initial;
  load(initial);
  flow.onchange=()=>{load();changed();if(flow.value==="@new")$("inspectName").focus();};
  sub.onchange=()=>{showFields();changed();if(adding())label.focus();};
  first.oninput=label.oninput=changed;
  function error(){
    const owner=flow.value,parent=snapshot.get(owner);
    if(!parent)return "";
    if(state.profiles[owner]!==parent||(!adding()&&state.profiles[sub.value]!==snapshot.get(sub.value)))
      return "This flow changed. Reopen Add to flow.";
    if(!adding())return "";
    if(!parent.entryLabel&&!first.value.trim())return "Name the existing evidence.";
    if(!label.value.trim())return "Enter a sub-flow name.";
    return afqEntries.issue(draft("@entry"),owner);
  }
  function draft(id){
    const owner=flow.value,parent=snapshot.get(owner),title=label.value.trim();
    const profiles={...state.profiles};
    if(!parent.entryLabel)profiles[owner]={...parent,entryLabel:first.value.trim()};
    profiles[id]=afqEntries.inherited(parent,{name:afqEntries.modelName(parent.name,title),
      entryOf:owner,entryLabel:title,samples:[],servers:[],createdByHand:new Date().toISOString()});
    return profiles;
  }
  function withState(id,next,list){
    const root=flow.value==="@new"?id:flow.value;
    const profiles={...list,[id]:next},parent=profiles[root];
    const old=parent.enabled===false?"paused":parent.applyPriority===false?"detect":"active";
    if(old===mode.value&&flow.value!=="@new")return profiles;
    return afqEntries.policy(root,flowWithState(parent,mode.value),profiles);
  }
  return {key,adding,error,draft,withState};
}

function openEvidenceForm(server,matchedKey,row,fromHistory=false){
  const entries=Object.entries(state.profiles).sort((a,b)=>afqEntries.title(a[1]).localeCompare(afqEntries.title(b[1])));
  // Join signature: only for a router connection (the router's first-packet buffer is keyed by LAN and remote endpoint).
  // 0.9.64.96: TCP connections too.
  const joinable=!!(row && row.source==="router" && (row.protocol==="UDP" || row.protocol==="TCP") && window.afqJoins);
  function signaturePreview(key,p,sig,recent){
    const d=afqJoins.describe(sig), strong=afqJoins.strength(sig), have=p && afqJoins.covered(p,sig);
    // Dry run against openings still held by the first-packet reader.
    const others=recent.filter(x=>x.sig && !(x.local===row.local && x.remote===row.remote) && afqJoins.matches(sig,x.sig));
    const ip=e=>String(e || "").replace(/:\d+$/,"");
    const mine=others.filter(x=>ip(x.local)===ip(row.local)), elsewhere=others.filter(x=>ip(x.local)!==ip(row.local));
    const servers=[...new Set(others.map(x=>x.remote))];
    // Other flows that already hold a matching signature: the router skips a connection two flows both claim.
    const clash=entries.filter(([k,q])=>k!==key && afqJoins.covered(q,sig)).map(([,q])=>q.name);
    const lines=[];
    lines.push('<p><strong>Opening:</strong> '+escapeText(d?.opening || sig)+' <small>(bytes, ↑ from the device)</small>'+
      (d?.markers.length?'<br><strong>Markers:</strong> '+escapeText(d.markers.join("; ")):'')+'</p>');
    lines.push('<p><span class="join-strength '+(strong?'strong':'weak')+'">'+(strong?'Strong':'Weak')+'</span> '+
      (strong?'It has protocol markers, so the first packets plus the markers must match.':'Sizes only. It matches only when the whole opening matches, packet for packet. Loose for apps with fixed-size handshakes.')+'</p>');
    lines.push('<p><strong>Dry run</strong> against '+recent.length+' recent opening'+(recent.length===1?'':'s')+' on the router: '+
      (others.length?'it would also match '+others.length+' other connection'+(others.length===1?'':'s')+
        ' ('+mine.length+' from this device, '+elsewhere.length+' from other devices) to '+servers.length+' server'+(servers.length===1?'':'s')+'.':
        'it matches no other connection.')+
      (others.length?'<br><small>'+servers.slice(0,4).map(s=>escapeText(s)).join(", ")+(servers.length>4?' …':'')+'</small>':'')+
      (elsewhere.length?'<br><small><strong>Check this:</strong> matches on other devices may be a different app, unless they play the same game.</small>':
        mine.length?'<br><small>Matches from this device are usually the same game on other servers, which is what a signature is for.</small>':'')+'</p>');
    if(clash.length)lines.push('<p><strong>Already in '+escapeText(clash.join(", "))+'.</strong> <small>When two flows match the same opening the router uses neither, so adding it here would stop it working for both.</small></p>');
    if(have)lines.push('<p><strong>'+escapeText(p.name)+' · Join signature already exists.</strong></p>');
    else if(p)lines.push('<p><small>'+escapeText(p.name)+' has '+(p.joins?.length || 0)+' saved join signature'+((p.joins?.length || 0)===1?'':'s')+'.</small></p>');
    return lines.join("");
  }
    const groups=Object.keys(state.groups || {});
    const currentPeer=()=>fromHistory?null:row?.id?pcConnections.find(peer=>peer.id===row.id && peer.source===row.source && peer.tcpStream===row.tcpStream):row;
    const initialPeer=currentPeer() || row;
    const inspectedHostname=initialPeer?.hostname;
    let latestHostname=inspectedHostname;
    const suggestion=hostnameSuggestion(initialPeer,state.groups);
    const existing=suggestion?matchingHostnameFlows(state.profiles,initialPeer.hostname):[];
    show('<h2>Add to flow</h2><label>Flow<select id="inspectFlow"><option value="">Choose a flow</option>'+
      entries.filter(([,p])=>!p.entryOf).map(([key,p])=>'<option value="'+escapeText(key)+'">'+escapeText(p.name)+'</option>').join("")+
      '<option value="@new">Create new flow…</option></select></label>'+
      '<div id="inspectSubField" hidden><label>Sub-flow<select id="inspectSub"></select></label>'+
      '<div id="inspectSubNew" hidden><div id="inspectFirstField"><label>Existing evidence name<input type="text" id="inspectOriginal" maxlength="32"></label></div>'+
      '<label>New sub-flow name<input type="text" id="inspectSubName" placeholder="Menu" maxlength="32"></label>'+
      '<small>Uses the same group and priority as the parent flow.</small></div></div>'+
      '<div id="inspectNew" hidden><label>Flow name<input type="text" id="inspectName" maxlength="32"></label>'+
      '<label>Flow group<select id="inspectGroup">'+options(["Unassigned",...groups],groups.includes("Gaming")?"Gaming":"Unassigned")+'</select></label></div>'+
      '<div id="inspectStateField" hidden><label>Flow state<select id="inspectFlowState" aria-describedby="inspectStateHint">'+
      '<option value="active">Active</option><option value="detect">Detect only</option><option value="paused">Paused</option></select></label>'+
      '<small id="inspectStateHint"></small></div>'+
      (suggestion?'<label><input type="checkbox" id="inspectHostname" checked> Recognize by hostname</label>'+
        '<label>Hostname pattern<input type="text" id="inspectPattern" maxlength="255" value="'+escapeText(suggestion.pattern)+'"></label>'+
        '<small>Use an exact hostname or *.domain.example for subdomains. Other evidence can still match independently.</small>'+
        (existing.length?'<p>Existing matching flows: '+existing.map(([,p])=>escapeText(p.name)).join(", ")+'</p>':''):'')+
      (fromHistory?'<div hidden>':'')+
      '<label><input type="checkbox" id="inspectServer" checked> Server · <code>'+escapeText(server || "Unavailable")+'</code> <small id="inspectKnownServer"></small></label>'+
      '<div id="inspectServerOptions"><label>Server note (optional)<input type="text" id="newServerNote" maxlength="240"></label>'+
      '<label><input id="newServerMatch" type="checkbox"> Match endpoint'+matchTip()+'</label></div>'+
      '<label><input id="inspectJoin" type="checkbox" disabled> Join signature · <code id="inspectSig"></code> <small id="inspectKnownJoin"></small></label>'+
      '<details id="inspectPreview" hidden><summary>Signature match preview</summary><div id="joinDetails"></div></details>'+
      '<label><input id="inspectObservation" type="checkbox" disabled> 10-second observation · <small id="inspectWindow"></small> <small id="inspectKnownObservation"></small></label>'+
      '<details id="inspectData" hidden><summary>View observation data</summary><div></div></details>'+
      (fromHistory?'</div>':'')+
      '<p role="status" id="inspectStatus"></p><button class="primary" id="inspectSave">Add selected</button>');
    const fields=$("inspectNew"),name=$("inspectName"),group=$("inspectGroup");
    const note=$("newServerNote"),match=$("newServerMatch"),signature=$("inspectSig");
    const preview=$("inspectPreview"),details=$("joinDetails"),status=$("inspectStatus"),save=$("inspectSave");
    const srv=$("inspectServer"),join=$("inspectJoin"),obs=$("inspectObservation"),data=$("inspectData"),progress=$("inspectWindow"),serverOptions=$("inspectServerOptions");
    const knownServer=$("inspectKnownServer"),knownJoin=$("inspectKnownJoin"),knownObservation=$("inspectKnownObservation");
    let sig=null,recent=[],sample=null;
    const routerMatch=!row?.devicePolicyGroup && row?.routerDecision?.flow;
    const inferred=routerMatch && entries.find(([,p])=>(window.routerFlowName?routerFlowName(p.name):p.name)===routerMatch);
    let initial=matchedKey && state.profiles[matchedKey]?matchedKey:inferred?inferred[0]:entries.length?"":"@new";
    const hostBox=$("inspectHostname"),pattern=$("inspectPattern");
    if(suggestion){
      initial=existing[0]?.[0] || (inferred?inferred[0]:matchedKey && state.profiles[matchedKey]?matchedKey:"@new");
      name.value=suggestion.name;group.value=suggestion.group;srv.checked=false;
      hostBox.onchange=pattern.oninput=update;
    }
    const activity=window.afqHostCatalog?.activity(row);
    if(activity){
      const note=document.createElement("p");
      note.id="activityEvidence";
      note.textContent=activity.reason+" Save the join signature to match this activity. Server and hostname rules can also match other traffic.";
      srv.closest("label").before(note);
      srv.checked=false;
      if(hostBox)hostBox.checked=false;
      if(!inferred && !matchedKey){
        initial="@new"; name.value=activity.name;
        group.value=groups.includes(activity.group)?activity.group:"Unassigned";
      }
    }
    const dest=connectionDestination(initial,()=>{refreshPreview();update();});
    signature.textContent=joinable?"Reading the connection opening…":"Unavailable for this connection.";
    function hasSample(p){
      return p && sample && observations(p).some(s=>sameQuickObservation(s,sample));
    }
    function update(){
      const livePeer=currentPeer();
      if(livePeer)latestHostname=livePeer.hostname;
      const creating=dest.key()==="@new",p=creating?null:state.profiles[dest.key()];
      fields.hidden=!creating;
      const known=p?.servers?.includes(server),have=sig && p && afqJoins.covered(p,sig),seen=hasSample(p);
      srv.disabled=!server || !!known;
      const conflict=sig&&entries.some(([k,q])=>k!==dest.key()&&afqJoins.covered(q,sig));
      join.disabled=!sig || !!have || !!conflict;
      if(join.disabled)join.checked=false;
      obs.disabled=!sample || !!seen;
      serverOptions.hidden=srv.disabled || !srv.checked;
      knownServer.textContent=known?"Already in this flow":"";
      knownJoin.textContent=sig?[joinObservations.recentText(joinObservations.count(recent,row.local,row.protocol,sig)),
        have?"Already in this flow":conflict?"Already in another flow":""].filter(Boolean).join(" · "):"";
      knownObservation.textContent=seen?"Already in this flow":"";
      let hostReady=false;
      status.textContent="";
      if(hostBox){
        pattern.disabled=!hostBox.checked;
        if(hostBox.checked){
          const normalized=normalizeHostnamePattern(pattern.value);
          const duplicates=Object.values(state.profiles).filter(flow=>(flow.hostnames || []).some(value=>normalizeHostnamePattern(value)===normalized));
          if(latestHostname!==inspectedHostname)status.textContent="Hostname evidence changed. Reopen Inspect to review the current connection.";
          else if(!normalized)status.textContent="Enter an exact hostname or a wildcard such as *.example.com.";
          else if(duplicates.length)status.textContent="Hostname pattern already saved in "+duplicates.map(flow=>flow.name).join(", ")+".";
          else if((p?.hostnames?.length || 0)>=32)status.textContent="This flow already has 32 hostname patterns.";
          else hostReady=true;
        }
      }
      if(!status.textContent){
        if(srv.checked && !srv.disabled)status.textContent="A server match can also include other apps using this endpoint.";
        else if(join.checked && !join.disabled)status.textContent="A matching connection opening can identify this flow on another server.";
        else if(obs.checked && !obs.disabled)status.textContent="A short traffic sample can resemble other apps.";
        else if(hostReady)status.textContent=fromHistory?"This flow can match when the router sees the hostname on a connection.":livePeer?"The hostname can match across different server IPs.":"You can save the observed hostname while this connection is idle.";
      }
      const remotePort=Number(server?.match(/:(\d+) \/ (UDP|TCP)$/)?.[1]);
      const transport=row?.protocol||server?.split(" / ")[1];
      const checkPort=remotePort&&p&&afqPorts.hint(p,transport,remotePort);
      if(checkPort){
        status.textContent=[checkPort,status.textContent].filter(Boolean).join(" ");
        if(!afqPorts.allows(p,transport,remotePort)){save.disabled=true;return;}
      }
      save.disabled=(hostBox?.checked && !hostReady) ||(!creating && !p && !dest.adding()) || (creating && !name.value.trim()) ||
        !hostReady && ![srv,join,obs].some(box=>box.checked && !box.disabled);
      const problem=dest.error();
      if(problem){status.textContent=problem;save.disabled=true;}
      save.textContent=dest.adding()?"Create sub-flow and add selected":creating?"Create flow and add selected":"Add selected";
    }
    function refreshPreview(){
      preview.hidden=!sig;
      if(sig)details.innerHTML=signaturePreview(dest.key(),state.profiles[dest.key()],sig,recent);
    }
    function readSample(current){
      if(sample)return;
      const s=current?.sample;
      if(s?.durationSeconds>=10 && Number.isFinite(s.pps) && s.pps>0 && Number.isFinite(s.bytes)){
        sample=s;
        progress.textContent=s.pps+" packets/s · "+s.bytes+" bytes/packet";
        data.querySelector("div").innerHTML=evidence(s);
        data.hidden=false;
      }else{
        progress.textContent=!row?"Unavailable":!current?"Connection no longer visible":s?.durationSeconds>=10?"Waiting for traffic":Math.floor(s?.durationSeconds || 0)+" of 10 seconds";
      }
      update();
    }
    progress.onpeerupdate=()=>{
      if(!sample && row)readSample(currentPeer());
      else if(suggestion)update();
    };
    readSample(row);

    name.oninput=srv.onchange=join.onchange=obs.onchange=update;
    if(activity){
      sig=row.activityJoin; signature.textContent=sig;
      join.checked=true; refreshPreview(); update();
    }else if(joinable)afqJoins.inspect(row.local,row.remote,row.protocol).then(r=>{
      sig=r.sig || null;recent=r.recent || [];
      signature.textContent=sig || (r.off?"First-packet inspection is off.":"No opening captured for this connection.");
      refreshPreview();update();
    },()=>{signature.textContent="Could not read the connection opening.";update();});
    save.onclick=async()=>{
      update();
      if(save.disabled)return;
      const creating=dest.key()==="@new",flowName=name.value.trim();
      if(creating){
        if(!/^[A-Za-z0-9 _.()+-]{1,32}$/.test(flowName)){
          status.textContent="Use up to 32 letters, numbers, spaces or . _ ( ) + -.";name.focus();return;
        }
        if(Object.values(state.profiles).some(p=>p.name.toLowerCase()===flowName.toLowerCase())){
          status.textContent="A flow with this name already exists.";name.focus();return;
        }
      }
      const key=creating?"flow-"+crypto.randomUUID():dest.adding()?"entry-"+crypto.randomUUID():dest.key();
      const base=dest.adding()?dest.draft(key):state.profiles;
      const p=creating?{name:flowName,group:group.value,samples:[],servers:[],createdByHand:new Date().toISOString()}:base[key];
      const at=new Date().toISOString(),addingServer=srv.checked && !srv.disabled;
      const addingJoin=join.checked && !join.disabled, addingObservation=obs.checked && !obs.disabled;
      const next={...p};
      if(hostBox?.checked)next.hostnames=[...(p.hostnames || []),normalizeHostnamePattern(pattern.value)];
      if(addingServer){
        next.servers=[...(p.servers || []),server];
        next.manualServers=[...new Set([...(p.manualServers || []),server])];
        next.manualServerDates={...p.manualServerDates,[server]:at};
        if(note.value.trim())next.serverNotes={...p.serverNotes,[server]:note.value.trim()};
        if(match.checked)next.matchingServers=[...new Set([...(p.matchingServers || []),server])];
      }
      if(addingJoin)Object.assign(next,withJoin(p,sig,"inspect"));
      if(addingObservation){next.sample=sample;next.samples=[...observations(p),sample];}
      if(addingJoin && next.servers?.includes(server))next.serverJoins={...p.serverJoins,[server]:{sig,at}};
      save.disabled=true;
      const title=[hostBox?.checked?"Hostname pattern added":"",addingServer?"Server added":p.servers?.includes(server)?"Server already exists":"",
        addingJoin?"Join signature added":sig && afqJoins.covered(p,sig)?"Join signature already exists":"",
        addingObservation?"Observation added":hasSample(p)?"Observation already exists":""].filter(Boolean).join(" · ");
      const profiles=dest.withState(key,next,base);
      const error=await saveFlowEvidence(key,profiles[key],title,server,null,profiles);
      if(error){update();status.textContent=error;}
    };
}
function inspect(id,back=()=>dialog.close()){
  if(pcTableActive){
    const row=pcConnections.find(r=>r.id===id);
    if(!row){back();return;}
    if(row.network==="LAN"){
      const fields=[["Device",row.device],["Protocol",row.protocol],["Local endpoint",row.local],["Peer endpoint",row.remote],["State",row.conntrackState || row.status]];
      show("<h2>LAN connection</h2><dl>"+fields.map(([label,value])=>"<dt>"+label+"</dt><dd>"+escapeText(value)+"</dd>").join("")+"</dl><p>This connection stays on the monitored LAN and bypasses WAN shaping.</p>");
      backArrow(back);
      return;
    }
    const sample=row.sample;
    const viaRouter=row.source==="router";
    const routerFlow=!row.devicePolicyGroup && row.routerDecision?.flow && row.routerDecision.flow!=="Auto-prioritized"?row.routerDecision.flow:"";
    // Keep recording separate from saving evidence already available for this connection.
    const found=row.routerDecision?.found;
    const status=!viaRouter?"":row.devicePolicyGroup?escapeText(row.queueWhy):found?'Found as <strong>'+escapeText((p=>p?.entryLabel?afqEntries.master(p).name+" - "+p.entryLabel:p?.name)(state.profiles[row.profileKey]) || routerFlow || row.routerDecision.flow || found.label)+'</strong>'+(window.foundEvidence?foundEvidence.chip({...row}).replace(' float-tip',''):''):
      row.routerDecision?escapeText(row.routerDecision.by || "Identified by the router"):row.routerNear?'Not identified · closest saved flow '+escapeText(row.routerNear.flow)+' ('+escapeText(row.routerNear.score)+' points)':'Not identified yet';
    const matchTime=row.routerDecision?.matchedAt;
    const when=viaRouter && Number.isFinite(matchTime) && matchTime>0?
      '<br><small>'+escapeText((row.routerDecision.retained?"Match retained since ":"Matched ")+new Date(matchTime*1000).toLocaleString())+'</small>':"";
    const tagLine=viaRouter?(row.dscpUp>0?escapeText(row.tag):"Best effort · not prioritized"):"";
    const fields=[["Protocol",row.protocol],[viaRouter?"LAN device endpoint":"Local endpoint",row.local],["Remote endpoint",row.remote],["State",row.status],
       ...(viaRouter?[["Conntrack state",row.conntrackState || "—"],["Connection mark",row.mark ?? "—"],
         ["Router tag (both directions)",(row.dscpUp>0?row.tag+" · set by "+row.tagSetBy:"CS0 (0) · not prioritized, Best effort")]]:[])]
      .map(([label,value])=>'<dt>'+label+'</dt><dd>'+escapeText(value)+'</dd>').join("");
    const how=viaRouter && window.foundEvidence?foundEvidence.section(row).replace('<h3>How it was found</h3>',''):"";
    show('<h2>'+escapeText(viaRouter?row.activity || routerFlow || (row.devicePolicyGroup && (row.owner?.org || routerOrg(row))) || row.remote:row.name)+'</h2>'+
      '<p class="inspect-summary">'+escapeText(viaRouter?row.device:"This PC")+' · '+escapeText(row.protocol)+' '+escapeText(row.remote)+(tagLine?' · '+tagLine:'')+'</p>'+
      (viaRouter?'<div id="inspectWindow">'+hostnameEvidence(row)+'</div>':"")+
      (status?'<p class="inspect-status">'+status+when+'</p>':'')+
      '<div class="inspect-actions">'+(sample?'<button class="primary" id="timeLive">Analyze this flow…</button>':'')+'<span id="inspectAdds"></span></div>'+
      (how?'<details class="inspect-more"><summary>How it was found</summary>'+how+'</details>':'')+
      '<details class="inspect-more"><summary>Connection details</summary><dl>'+fields+'</dl></details>'+
      (sample?'<details class="inspect-more"><summary>Traffic sample · last 10 s</summary>'+evidence(sample)+'<p>'+escapeText(row.explanation)+'</p>'+
        (viaRouter?'<p class="hint"><small>Sizes are averages from the router’s byte and packet counters (plus 14 B per packet for the Ethernet header).</small></p>':'')+'</details>':''));
    backArrow(back);
    const decisionKey=r=>JSON.stringify([r.routerDecision?.flow,r.routerDecision?.by,r.routerDecision?.group,
      r.routerDecision?.queue,r.routerDecision?.matchedAt,r.routerDecision?.retained,r.routerDecision?.detectOnly,
      r.routerNear?.flow,r.routerNear?.score,r.mark]);
    if(viaRouter)$("inspectWindow").onpeerupdate=()=>{
      const peer=pcConnections.find(r=>r.id===row.id && r.tcpStream===row.tcpStream);
      if(peer && (row.hostname!==peer.hostname || row.hostname_source!==peer.hostname_source || decisionKey(row)!==decisionKey(peer)))inspect(id,back);
      else if(!peer && row.hostname)$("inspectWindow").textContent="Connection no longer visible.";
    };
    const peer=sample?endpoint(sample):/^(?:\[[^\]]+\]|[\d.]+):[1-9]\d*$/.test(row.remote)?row.remote.replace(/^\[([^\]]+)\]/,"$1")+" / "+row.protocol:null;
    observedServerAction(peer,row.profileKey,row);
    const returnToPeer=()=>inspect(id,back);
    if(sample)$("timeLive").onclick=()=>configureRecording(row,returnToPeer);
    return;
  }
  const f=flows.find(f=>f.id===id), p=resolve(f);
  const stats=connectionStats(f);
  const s=sampleOf(f), deviceIndex=devices.indexOf(f.device);
  const profile=savedProfile(f);
  const reference=profile && observations(profile).find(ref=>matchesSample(ref,s));
  const identity=reference
    ? 'Matched <strong>'+escapeText(profile.name)+'</strong>. Its saved observation uses '+reference.protocol+' port '+reference.port+', averages '+reference.bytes+' bytes and runs at '+reference.pps+' packets/s. This sample is within the demo’s size and rate tolerances.'
    : profile ? 'This connection uses an older saved label without recorded fingerprint measurements.' : 'No unique saved fingerprint matched this connection. You can name it if you recognize the activity.';
  const local="192.168.1."+(10+deviceIndex)+":"+(49152+(s.port+deviceIndex)%16384);
  const usageTable='<table><caption>Simulated usage · '+counterWindowLabel()+'</caption><thead><tr><th>Traffic</th><th data-afq-direction="down">Download</th><th data-afq-direction="up">Upload</th></tr></thead><tbody>'+
    ["bytes","packets"].map(k=>'<tr><th scope="row">'+(k==="bytes"?"Bytes":"Packets")+'</th><td>'+stats.usage.down[k].toLocaleString()+'</td><td>'+stats.usage.up[k].toLocaleString()+'</td></tr>').join("")+'</tbody></table>';
  show('<h2>'+escapeText(p.name)+'</h2><p>'+f.device+' · Simulated connection</p><button class="primary" id="teachFlow">'+(profile?'Add recording to '+escapeText(profile.name):'Teach this flow')+'</button><h3>Application identity</h3><p>'+identity+'</p>'+usageTable+
    '<dl><dt>Device endpoint</dt><dd>'+local+'</dd><dt>Transport</dt><dd>'+s.protocol+'</dd></dl>'+evidence(s)+
    '<h3>Assigned treatment</h3><dl><dt>Flow group</dt><dd>'+escapeText(p.group)+'</dd><dt>Assigned queue</dt><dd>'+escapeText(queueLabel(p.queue))+'</dd><dt>Assigned DSCP</dt><dd>'+stats.tag+'</dd><dt>Priority rule</dt><dd>'+escapeText(p.reason)+'</dd></dl>'+
    '<h3>Observed treatment</h3><p>Unavailable in the preview. Router measurements are needed to verify packet markings in each direction.</p>'+
    '<h3>Interest · '+stats.interest+'/100</h3><p>'+stats.explanation+'</p>');
  observedServerAction(endpoint(s),p.profileKey);
  $("teachFlow").onclick=()=>teachSelectedFlow(f);
}
function sameQuickObservation(p,s){
  return endpoint(p)===endpoint(s) && p.bytes===s.bytes && p.pps===s.pps && JSON.stringify(p.meanFrameBytes)===JSON.stringify(s.meanFrameBytes) && JSON.stringify(p.sizeReplay)===JSON.stringify(s.sizeReplay);
}
function endpoint(s){return s.ip+":"+s.port+" / "+s.protocol;}
// Hover or focus tip for Match endpoint checkboxes.
const MATCH_TIP="Hard rule: any connection to this server gets this flow’s priority right away. The other checks are skipped.";
function matchTip(text=MATCH_TIP){return '<span class="tip" tabindex="0" role="note" aria-label="'+escapeText(text)+'" data-tip="'+escapeText(text)+'">?</span>';}
// A tip inside a checkbox label must not toggle the checkbox.
document.addEventListener("click",e=>{if(e.target.closest?.(".tip"))e.preventDefault();});
// Library removal confirmation. Keep the existing storage handlers and their scope.
// A redraw invalidates a pending button, particularly a signature indexed by position.
let approvedLibraryRemoval=null;
$("libraryRows").addEventListener("click",event=>{
  const button=event.target.closest("[data-remove-join],[data-remove-learned],[data-remove-rule]");
  if(!button || button===approvedLibraryRemoval)return;
  event.stopImmediatePropagation();
  const d=button.dataset,manual=d.removeRule!==undefined;
  const key=manual?d.removeRule:d.key, p=state.profiles[key];
  const subject=()=>manual?state.profiles[key]?.serverRules?.find(r=>r.id===d.rule):
    d.removeLearned??state.profiles[key]?.joins?.[Number(d.removeJoin)];
  const target=subject();
  if(!target||!p)return;
  const item=manual?"manual rule":"join signature";
  const value=manual?ruleText(target):target;
  show('<h2>Remove '+item+'?</h2><p>'+escapeText(p.name)+'</p><p class="library-target"><code>'+escapeText(value)+'</code></p>'+
    '<button type="button" id="cancelRemoval">Cancel</button> <button type="button" id="confirmRemoval">Remove '+item+'</button>');
  $("cancelRemoval").onclick=()=>dialog.close();
  $("confirmRemoval").onclick=()=>{
    if(!button.isConnected||subject()!==target||state.profiles[key]?.name!==p.name){
      show('<h2>Flow changed</h2><p>Review the current entry before removing it.</p>');
      backArrow(()=>dialog.close());
      return;
    }
    dialog.close();
    approvedLibraryRemoval=button;
    try{button.click();}finally{approvedLibraryRemoval=null;}
  };
},true);
function evidence(s,recordingIndex){
  const fromRouter=s.source==="router" || String(s.captureId || "").startsWith("Router conntrack");
  const source=(s.captureId ? '<p>Recorded on '+(fromRouter?'the router':'Windows')+' · '+escapeText(s.captureId)+'</p><p>'+s.packets.up+' outbound and '+s.packets.down+' inbound packets over '+s.durationSeconds+' seconds. '+
    (fromRouter?'Sizes are 2-second averages from the router’s connection counters plus 14 B per packet (Ethernet header); merged (GRO) packets make bulk transfers look larger. Packet contents are never stored.':'Sizes are Ethernet frame lengths.')+'</p>' : '<p>Simulated recording</p>')+
    (s.steadyWindows?'<p>'+s.activeSeconds+' seconds with traffic · '+s.steadyWindows.length+' steady two-way 10-second intervals.</p>':'')+
    (s.rateBasis==='activeSeconds'?'<p>Packet rates use only seconds with traffic.</p>':'')+
    (s.advanced && !fromRouter?'<p>Transport evidence · '+escapeText(s.protocol)+' · '+(s.advanced.earlyPrefix?.sequence?.length || 0)+' early data segments · '+escapeText(s.advanced.earlyPrefix?.origin || "start unavailable")+'</p><p>Directional size and timing distributions saved. '+Number(s.advanced.training?.excludedRetransmissions ?? 0)+' flagged retransmissions excluded from these distributions.</p>':'')+
    (s.stopReason?'<p>Partial observation · '+escapeText(s.stopReason)+'</p>':'')+
    (()=>{const v=typeof looksLike==="function" && looksLike(s);return v?'<p><strong>'+escapeText(v.text.replace(/^./,c=>c.toUpperCase()))+'</strong> · '+escapeText(v.why)+'. A guess from the traffic shape only.</p>':'';})();
  const directional=s.meanFrameBytes ? '<dt>Mean frame bytes (up / down)</dt><dd>'+[s.meanFrameBytes.up,s.meanFrameBytes.down].map(n=>n??"—").join(" / ")+'</dd>' : "";
  const peer=escapeText(endpoint(s));
  const value=Number.isInteger(recordingIndex)?'<span class="library-recording">'+peer+
    libraryTrash('data-remove-observation="'+recordingIndex+'"',"Remove recording "+(recordingIndex+1)+" for "+endpoint(s))+'</span>':peer;
  return source+'<dl>' +directional+'<dt>Server endpoint</dt><dd>'+value+'</dd><dt>Average packet size</dt><dd>'+s.bytes+' bytes</dd><dt>Packet rate</dt><dd>'+s.pps+' packets/s</dd><dt>Mean packet interval</dt><dd>≈ '+(1000/s.pps).toFixed(2)+' ms</dd></dl>';
}
const serverFields=["IP","Port","Protocol","Note"];
function serverHistory(profile, server){
  const samples=observations(profile).filter(s=>endpoint(s)===server && s.recordedAt);
  const dates=samples.map(s=>s.recordedAt).concat(profile.manualServerDates?.[server] || []).sort();
  if(!dates.length)return "";
  const sessions=new Set(samples.map(s=>s.trainingSession || s.captureId)).size;
  return '<small>First observed '+escapeText(new Date(dates[0]).toLocaleString())+' / last '+escapeText(new Date(dates.at(-1)).toLocaleString())+' / '+sessions+' dated recording sessions</small>';
}
function endpointList(profile,fields=["IP","Port"]){
  if(!fields.length)return "";
  const lines=[];
  for(const server of profile.servers || []){
    const [address,protocol]=server.split(" / ");
    const split=address.lastIndexOf(":");
    const ip=address.slice(0,split).replace(/^\[|\]$/g,""), port=address.slice(split+1);
    const parts=[];
    if(fields.includes("IP") && fields.includes("Port"))parts.push((ip.includes(":")?"["+ip+"]":ip)+":"+port);
    else if(fields.includes("IP"))parts.push(ip);
    else if(fields.includes("Port"))parts.push(port);
    if(fields.includes("Protocol"))parts.push(protocol || "");
    if(fields.includes("Note"))parts.push((profile.serverNotes?.[server] || "").replace(/[\t\r\n]+/g," "));
    const line=parts.join("\t");
    if(line.trim())lines.push(line);
  }
  return [...new Set(lines)].join("\n");
}
function refreshServerExport(panel,profile){
  if(!panel?.querySelector("textarea"))return;
  const fields=Array.from(panel.querySelectorAll("[data-field]:checked"),el=>el.value);
  const list=endpointList(profile,fields);
  panel.querySelector("textarea").value=list;
  for(const button of panel.querySelectorAll('[data-export="copy"],[data-export="txt"]'))button.disabled=!list;
  panel.querySelector("small").textContent=fields.length?(list?"":"No values for these fields."):"Select a field.";
}
function filterLibrary(){
  const term=$("librarySearch").value.trim().toLowerCase(), group=$("libraryGroup").value;
  const rows=$("libraryRows").querySelectorAll("details[data-profile]");
  let count=0;
  for(const row of rows){
    const p=state.profiles[row.dataset.profile];
    const visible=afqEntries.members(afqEntries.rootKey(row.dataset.profile)).some(k=>afqEntries.title(state.profiles[k]).toLowerCase().includes(term)) && (!group || (p.group || "Unassigned")===group);
    row.closest("article").hidden=!visible;
    if(visible)count++;
  }
  $("libraryCount").textContent=count+" of "+rows.length+" saved flows";
  $("noLibraryMatches").hidden=count>0 || rows.length===0;
  $("resetLibrary").disabled=!$("librarySearch").value && !group;
}
$("librarySearch").oninput=filterLibrary;
$("libraryGroup").onchange=filterLibrary;
$("resetLibrary").onclick=()=>{
  $("librarySearch").value="";
  $("libraryGroup").value="";
  filterLibrary();
};
function openLibraryProfile(key){
  if(!state.profiles[key])return;
  if(afqEntries.current(afqEntries.rootKey(key))!==key){afqEntries.select(key);renderLibrary();}
  document.querySelector('[data-view="library"]').click();
  const row=$("libraryRows").querySelector('[data-profile="'+CSS.escape(key)+'"]');
  if(!row)return;
  if(row.closest("article").hidden)$("resetLibrary").click();
  row.open=true;
  row.querySelector("summary").focus();
}
function renderLibrary(){
  const select=$("libraryGroup"), selected=select.value;
  const groups=new Set([...Object.keys(state.groups),...Object.values(state.profiles).map(p=>p.group || "Unassigned")]);
  select.replaceChildren(new Option("All flow groups",""),...[...groups].sort((a,b)=>a.localeCompare(b)).map(g=>new Option(g,g)));
  select.value=groups.has(selected)?selected:"";
  const rows=$("libraryRows");
  const expanded=new Set(Array.from(rows.querySelectorAll("details[data-profile][open]"),el=>el.dataset.profile));
  const openServers=new Set(Array.from(rows.querySelectorAll("details[data-observed-servers][open]"),el=>el.dataset.observedServers));
  rows.innerHTML=afqEntries.roots().map(([owner,parent])=>{
    const key=afqEntries.current(owner),p=state.profiles[key],rootId=escapeText(owner);
    const inactive=parent.enabled===false, id=escapeText(key), name=escapeText(parent.name);
    function iconButton(attr,label,shape){
      return '<button type="button" data-'+attr+'="'+rootId+'" title="'+label+'" aria-label="'+label+' '+name+'"><svg aria-hidden="true" viewBox="0 0 24 24">'+shape+'</svg></button>';
    }
    return '<article class="profile-row'+(inactive?' inactive':'')+'"><details data-profile="'+id+'" '+(expanded.has(key)?'open':'')+'><summary><strong>'+name+'</strong> <span>'+escapeText(p.group)+' · '+(inactive?'Paused':p.applyPriority===false?'Detect only':'Active')+'</span></summary>'+afqEntries.strip(owner,key)+'<div class="profile-evidence">'+
      (p.sample?'<h3>Latest recording</h3>'+evidence(p.sample)+'<details><summary>Recordings ('+observations(p).length+')</summary>'+observations(p).map((s,i)=>'<div>'+evidence(s,i)+'</div>').join("")+'</details>':p.application?'':'<p>Analyze this flow again to record its evidence.</p>')+
      // Join signatures from first-packet inspection: how this flow's connections start (sizes, order, protocol markers).
      joinListHtml(id,p)+
      (p.application?'<details data-hostname-rules><summary>Application · '+escapeText(p.application)+'</summary><button type="button" data-app-match="'+escapeText(p.application)+'">Manage application rule</button></details>':'')+
      '<details data-hostname-rules><summary>Hostname patterns ('+(p.hostnames?.length || 0)+')</summary>'+
      (p.hostnames || []).map(value=>'<p><code>'+escapeText(value)+'</code></p>').join("")+
      '<button type="button" data-edit-hostnames="'+id+'">Edit hostname patterns</button></details>'+
      learnedSummaryHtml(key,p,openServers.has(key))+
      afqPorts.summary(key,p)+
      '<details class="profile-export"><summary>Copy or export</summary>'+
      (p.servers?.length?'<fieldset><legend>Observed server fields</legend>'+serverFields.map(f=>'<label><input type="checkbox" data-field value="'+f+'" '+(["IP","Port"].includes(f)?"checked":"")+'>'+f+'</label>').join("")+'</fieldset><label>Observed server preview<textarea readonly rows="4">'+escapeText(endpointList(p))+'</textarea></label><button data-export="copy">Copy list</button> <button data-export="txt">Download .txt</button> ':'')+
      '<button data-export="json">Download full flow backup (.json)</button><small role="status"></small></details>'+
      '</div></details><div class="profile-actions"><div class="flow-state" role="radiogroup" aria-label="'+name+' state">'+[['active','Active','Active: recognized and given its flow group&#39;s queue and priority tag; it can turn shaping on.'],['detect','Detect only','Detect only: still recognized and labeled in the Flow monitor, but gets no tag and never turns shaping on. Useful for testing recognition.'],['paused','Paused','Paused: ignored completely, as if it were not saved. Your recordings and servers are kept.']].map(([v,l,t])=>'<button type="button" role="radio" data-flow-state="'+v+'" data-key="'+rootId+'" aria-checked="'+((inactive?'paused':p.applyPriority===false?'detect':'active')===v)+'" class="float-tip" data-tip="'+t+'">'+l+'</button>').join('')+'</div>'+iconButton("rename","Rename",'<path d="M13 4H5v16h14v-8M11 13l1-4 7-7 3 3-7 7-4 1ZM17 4l3 3M8 16h5"/>')+iconButton("move","Move to another flow group",'<path d="M3 7h6l2 2h10v10H3Z"/><path d="M10 14h7m-3-3 3 3-3 3"/>')+iconButton("delete","Delete",'<path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/>')+'</div></article>';
  }).join("") || '<p>No saved flows yet. Use Analyze flow on the Flow monitor to record and name one.</p>';
  rows.querySelectorAll("[data-match-all]").forEach(syncMatchAll);
  for(const key of joinDrafts.keys())if(!state.profiles[key])joinDrafts.delete(key);
  rows.querySelectorAll("[data-join-settings]").forEach(syncJoinSelection);
  filterLibrary();
}
// "Match endpoint for all" header checkbox: checked when all are on, a dash when some are.
function endpointSelection(key,p){return endpointDrafts.get(key) || new Set(p.matchingServers || []);}
function stageEndpoints(key,selection){
  const saved=state.profiles[key].matchingServers || [];
  if(saved.length===selection.size && saved.every(x=>selection.has(x)))endpointDrafts.delete(key);
  else endpointDrafts.set(key,selection);
  const card=[...$("libraryRows").querySelectorAll("[data-profile]")].find(el=>el.dataset.profile===key);
  if(!card)return;
  for(const box of card.querySelectorAll("[data-match-server]")){
    box.checked=selection.has(box.dataset.matchServer);
    box.toggleAttribute("data-pending-edit",box.checked!==saved.includes(box.dataset.matchServer));
  }
  const all=card.querySelector("[data-match-all]");
  if(all)syncMatchAll(all);
  for(const button of card.querySelectorAll("[data-apply-endpoints],[data-discard-endpoints]"))button.disabled=!endpointDrafts.has(key);
}
function matchAllHtml(key,p){
  return p.servers.length>1?'<label class="match-all"><input type="checkbox" data-match-all="'+escapeText(key)+'"> Match all '+p.servers.length+' observed servers</label>':'';
}
function syncMatchAll(box){
  const p=state.profiles[box.dataset.matchAll];
  if(!p)return;
  const on=(p.servers || []).filter(s=>endpointSelection(box.dataset.matchAll,p).has(s)).length;
  box.checked=on>0 && on===p.servers.length;
  box.indeterminate=on>0 && on<p.servers.length;
}
function manageProfile(key,remove){
  const profiles={...state.profiles}, p=profiles[key];
  if(!p)return;
  const hiddenDefaults=new Set(state.hiddenDefaults);
  const sessions=state.sessions.slice();
  if(remove){
    const removed=new Set(afqEntries.members(key,profiles));
    for(const id of removed){delete profiles[id];endpointDrafts.delete(id);}
    if(["game2","voice","patch"].includes(key))hiddenDefaults.add(key);
    sessions.forEach((value,i)=>{if(removed.has(value))sessions[i]="new";});
  }else Object.assign(profiles,afqEntries.policy(key,{...p,enabled:p.enabled===false}));
  const changes={profiles,sessions,hiddenDefaults:[...hiddenDefaults]};
  try{localStorage.setItem("anyflow-demo-v1",JSON.stringify({...state,...changes}));}
  catch{show("<h2>Could not save this change</h2><p>Browser storage is unavailable.</p>");return;}
  Object.assign(state,changes);
  syncSessions();refreshPolicies();dialog.close();
}
$("libraryRows").addEventListener("change",e=>{
  if(e.target.matches("[data-match-all]")){
    const key=e.target.dataset.matchAll,p=state.profiles[key],selection=new Set(endpointSelection(key,p));
    for(const server of p.servers)e.target.checked?selection.add(server):selection.delete(server);
    stageEndpoints(key,selection);return;
  }
  if(e.target.matches("[data-apply-priority]")){
    const key=e.target.dataset.applyPriority,p=state.profiles[key];
    if(!p)return;
    state.profiles={...state.profiles,[key]:{...p,applyPriority:e.target.checked}};
    persist();
    return;
  }
  if(e.target.matches("[data-match-join],[data-join-all]")){
    stageJoinSelection(e.target);return;
  }
  if(e.target.matches("[data-match-server]")){
    const box=e.target,key=box.closest("[data-profile]").dataset.profile,server=box.dataset.matchServer;
    const matching=new Set(endpointSelection(key,state.profiles[key]));
    if(box.checked)matching.add(server);else matching.delete(server);
    stageEndpoints(key,matching);
    return;
  }
  if(e.target.matches("[data-field]")){
    const key=e.target.closest("[data-profile]").dataset.profile;
    refreshServerExport(e.target.closest(".profile-export"),state.profiles[key]);
  }
});
$("libraryRows").addEventListener("input",e=>{
  const form=e.target.closest("form[data-server-note]");
  if(!form || e.target.type!=="text")return;
  const p=state.profiles[form.closest("[data-profile]").dataset.profile];
  form.querySelector('button[type="submit"]').disabled=e.target.value.trim()===(p.serverNotes?.[form.dataset.serverNote] || "");
  form.querySelector("small").textContent="";
});
$("libraryRows").addEventListener("submit",e=>{
  const form=e.target.closest("form[data-server-note]");
  if(!form)return;
  e.preventDefault();
  const key=form.closest("[data-profile]").dataset.profile,server=form.dataset.serverNote;
  const p=state.profiles[key],input=form.querySelector('input[type="text"]'),status=form.querySelector("small");
  if(!p?.servers?.includes(server))return;
  const note=input.value.trim(),serverNotes={...p.serverNotes};
  if(note)serverNotes[server]=note;else delete serverNotes[server];
  const profiles={...state.profiles,[key]:{...p,serverNotes}};
  try{localStorage.setItem("anyflow-demo-v1",JSON.stringify({...state,profiles}));}
  catch{status.textContent="Could not save note.";return;}
  state.profiles=profiles;
  input.value=note;
  form.querySelector('button[type="submit"]').disabled=true;
  refreshServerExport(form.closest("[data-profile]").querySelector(".profile-export"),profiles[key]);
  afqServers.refreshNote(form,profiles[key]);
  status.textContent="";
});
$("libraryRows").onclick=async e=>{
  if(afqEntries.handle(e))return;
  const editHosts=e.target.closest("[data-edit-hostnames]");
  if(editHosts){
    const key=editHosts.dataset.editHostnames, profile=state.profiles[key];
    if(!profile)return;
    show('<h2>Hostname patterns for '+escapeText(profile.name)+'</h2>'+
      '<label>One exact hostname or wildcard per line<textarea id="hostnameRules" rows="5" placeholder="*.example.com">'+escapeText((profile.hostnames || []).join("\n"))+'</textarea></label>'+
      '<small>*.example.com matches its subdomains. Add example.com separately to match the domain itself.</small>'+
      '<p id="hostnameRuleMessage" role="status"></p><button id="hostnameRuleSave" class="primary">Save patterns</button>');
    $("hostnameRuleSave").onclick=async()=>{
      const lines=$("hostnameRules").value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
      const patterns=[...new Set(lines.map(normalizeHostnamePattern))];
      const message=$("hostnameRuleMessage");
      if(patterns.includes("")){message.textContent="Invalid hostname pattern: "+lines.find(s=>!normalizeHostnamePattern(s));return;}
      if(patterns.length>32){message.textContent="Use up to 32 patterns per flow.";return;}
      const clash=Object.entries(state.profiles).find(([k,p])=>k!==key && (p.hostnames || []).some(raw=>patterns.includes(normalizeHostnamePattern(raw))));
      if(clash){message.textContent="A pattern already belongs to "+clash[1].name+".";return;}
      const current=state.profiles[key];
      if(!current){message.textContent="This flow has been removed.";return;}
      $("hostnameRuleSave").disabled=true;
      const error=await saveFlowEvidence(key,{...current,hostnames:patterns},"Hostname patterns saved");
      if(error){message.textContent=error;$("hostnameRuleSave").disabled=false;}
    };
    return;
  }
  const addSnap=e.target.closest("[data-add-server-join]");
  if(addSnap){
    const key=addSnap.dataset.key,p=state.profiles[key],snap=p?.serverJoins?.[addSnap.dataset.addServerJoin];
    if(!p || !snap?.sig || !window.afqJoins || afqJoins.covered(p,snap.sig))return;
    state.profiles={...state.profiles,[key]:{...p,...withJoin(p,snap.sig,"server")}};
    persist();
    return;
  }
  const rmLearned=e.target.closest("[data-remove-learned]");
  if(rmLearned){
    const p=state.profiles[rmLearned.dataset.key];
    const {key,removeLearned:sig}=rmLearned.dataset;
    if(p && typeof window.removeRouterJoin==="function" && await window.removeRouterJoin(p.name,sig)){
      const current=state.profiles[key];
      if(current?.disabledJoins?.includes(sig)){
        state.profiles[key]={...current,disabledJoins:current.disabledJoins.filter(j=>j!==sig)};
        persist();
      }
    }
    return;
  }
  const rmJoin=e.target.closest("[data-remove-join]");
  if(rmJoin){
    const key=rmJoin.dataset.key,p=state.profiles[key];
    if(!p)return;
    const gone=(p.joins || [])[Number(rmJoin.dataset.removeJoin)];
    if(!gone)return;
    if(typeof window.removeRouterJoin==="function" && !await window.removeRouterJoin(p.name,gone))return;
    const current=state.profiles[key];
    if(!current)return;
    const joins=(current.joins || []).filter(sig=>sig!==gone), joinInfo={...current.joinInfo};
    delete joinInfo[gone];
    const profiles={...state.profiles,[key]:{...current,joins,joinInfo,disabledJoins:(current.disabledJoins||[]).filter(j=>j!==gone)}};
    try{localStorage.setItem("anyflow-demo-v1",JSON.stringify({...state,profiles}));}
    catch{show("<h2>Could not save signature removal</h2>");return;}
    state.profiles=profiles;refreshPolicies();
    return;
  }
  const stateButton=e.target.closest("[data-flow-state]");
  if(stateButton){
    const key=stateButton.dataset.key,p=state.profiles[key],v=stateButton.dataset.flowState;
    if(!p || stateButton.getAttribute("aria-checked")==="true")return;
    const next=flowWithState(p,v);
    const profiles=afqEntries.policy(key,next);
    try{localStorage.setItem("anyflow-demo-v1",JSON.stringify({...state,profiles}));}
    catch{show("<h2>Could not save this change</h2><p>Browser storage is unavailable.</p>");return;}
    state.profiles=profiles;
    if(typeof announceChange==="function")announceChange(p.name+": "+stateButton.textContent);
    syncSessions();refreshPolicies();
    $("libraryRows").querySelector('[data-flow-state="'+v+'"][data-key="'+CSS.escape(key)+'"]')?.focus();
    return;
  }
  const joinAction=e.target.closest("[data-apply-joins],[data-discard-joins]");
  if(joinAction){finishJoinSelection(joinAction);return;}
  const action=e.target.closest("[data-apply-endpoints],[data-discard-endpoints]");
  if(action){
    const key=action.dataset.applyEndpoints || action.dataset.discardEndpoints;
    if(action.hasAttribute("data-apply-endpoints") && endpointDrafts.has(key)){
      const profiles={...state.profiles,[key]:{...state.profiles[key],matchingServers:[...endpointDrafts.get(key)]}};
      try{localStorage.setItem("anyflow-demo-v1",JSON.stringify({...state,profiles}));}
      catch{show("<h2>Could not save endpoint changes</h2>");return;}
      state.profiles=profiles;
    }
    endpointDrafts.delete(key);refreshPolicies();return;
  }

  const button=e.target.closest("button");
  if(!button)return;
  if(button.hasAttribute("data-remove-server")){
    const key=button.closest("[data-profile]").dataset.profile, server=button.dataset.removeServer;
    const profile=state.profiles[key];
    if(!profile?.servers?.includes(server))return;
    show('<h2>Remove observed server?</h2><p>'+escapeText(profile.name)+' · '+escapeText(server)+'</p><p>This removes the saved endpoint, its note and its Match endpoint setting. Recordings and flow-level join signatures stay in the library.</p><button id="cancelRemoval">Cancel</button> <button id="confirmRemoval">Remove server</button>');
    $("cancelRemoval").onclick=()=>dialog.close();
    $("confirmRemoval").onclick=async()=>{
      const current=state.profiles[key];
      if(!current?.servers?.includes(server)){dialog.close();return;}
      const profiles={...state.profiles,[key]:withoutObservedServer(current,server)};
      try{localStorage.setItem("anyflow-demo-v1",JSON.stringify({...state,profiles}));}
      catch{show("<h2>Could not save server removal</h2>");return;}
      state.profiles=profiles;
      const draft=endpointDrafts.get(key);
      if(draft){draft.delete(server);stageEndpoints(key,draft);}
      refreshPolicies();
      if(await confirmDialogSave())dialog.close();
    };
    return;
  }
  if(button.dataset.removeObservation!==undefined){
    const key=button.closest("[data-profile]").dataset.profile;
    const profile=state.profiles[key];
    const index=Number(button.dataset.removeObservation);
    const sample=observations(profile)[index];
    if(!sample)return;
    show('<h2>Remove recording?</h2><p>'+escapeText(profile.name)+' · '+escapeText(endpoint(sample))+'</p>'+evidence(sample)+
      '<button id="cancelRemoval">Cancel</button> <button id="confirmRemoval">Remove recording</button>');
    $("cancelRemoval").onclick=()=>dialog.close();
    $("confirmRemoval").onclick=async()=>{
      const current=state.profiles[key];
      if(!current || !observations(current).includes(sample)){dialog.close();return;}
      const samples=observations(current).filter(s=>s!==sample);
      const latest=samples.find(s=>JSON.stringify(s)===JSON.stringify(current.sample)) ?? samples.at(-1) ?? null;
      const profiles={...state.profiles,[key]:{...current,samples,sample:latest}};
      try{localStorage.setItem("anyflow-demo-v1",JSON.stringify({...state,profiles}));}
      catch{show("<h2>Could not remove recording</h2><p>Browser storage is unavailable.</p>");return;}
      state.profiles=profiles;
      syncSessions();refreshPolicies();if(!await confirmDialogSave())return;dialog.close();
      $("libraryRows").querySelector('[data-profile="'+CSS.escape(key)+'"] > summary')?.focus();
    };
    return;
  }
  if(button.dataset.export){
    const profile=state.profiles[button.closest("[data-profile]").dataset.profile];
    const panel=button.closest(".profile-export"), kind=button.dataset.export;
    if(kind==="copy"){
      const field=panel.querySelector("textarea");
      try{
        await navigator.clipboard.writeText(field.value);
        panel.querySelector("small").textContent="Server list copied.";
      }catch{
        field.focus();field.select();
        panel.querySelector("small").textContent="List selected. Use your device’s Copy command.";
      }
      return;
    }
    const full=kind==="json";
    const owner=afqEntries.rootKey(button.closest("[data-profile]").dataset.profile);
    const base=state.profiles[owner], extra=afqEntries.members(owner).slice(1);
    const data=full?JSON.stringify({...base,enabled:base.enabled!==false,samples:observations(base),
      ...(extra.length?{recognitionEntries:extra.map(id=>state.profiles[id])}:{})},null,2):panel.querySelector("textarea").value;
    const url=URL.createObjectURL(new Blob([data+"\n"],{type:full?"application/json":"text/plain;charset=utf-8"}));
    const link=document.createElement("a");
    link.href=url;link.download="AnyFlowQoS-"+(full?base:profile).name.replace(/[^\p{L}\p{N}_-]+/gu,"-")+(full?".json":"-servers.txt");
    link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    return;
  }
  if(button.dataset.move!==undefined){
    const key=button.dataset.move, p=state.profiles[key];
    if(!p)return;
    const current=p.group || "Unassigned";
    const targets=["Unassigned",...Object.keys(state.groups)];
    show('<h2>Move '+escapeText(p.name)+'</h2><p>A saved flow is in one flow group at a time. Moving it keeps all of its recordings, fingerprint and servers. It takes the new flow group’s queue right away.</p>'+
      '<form id="moveForm"><label>Flow group<select id="moveGroup">'+targets.map(g=>'<option value="'+escapeText(g)+'"'+(g===current?' selected':'')+'>'+escapeText(g)+(g===current?' (current)':state.groups[g]?' · '+escapeText(queueLabel(state.groups[g].queue)):' · Best effort')+'</option>').join("")+'</select></label>'+
      '<button class="primary" id="confirmMove">Move flow</button> <button id="cancelMove" type="button">Cancel</button><p role="status" id="moveStatus"></p></form>');
    const pick=$("moveGroup");
    const sync=()=>{$("confirmMove").disabled=pick.value===current;};
    pick.onchange=sync;sync();
    $("cancelMove").onclick=()=>dialog.close();
    $("moveForm").onsubmit=event=>{
      event.preventDefault();
      const group=pick.value;
      if(group===current)return;
      const profiles=afqEntries.policy(key,{...p,group});
      try{localStorage.setItem("anyflow-demo-v1",JSON.stringify({...state,profiles}));}
      catch{$("moveStatus").textContent="Could not save the move in this browser.";return;}
      if(typeof announceChange==="function")announceChange(p.name+" moved to "+group);
      state.profiles=profiles;
      refreshPolicies();
      dialog.close();
      $("libraryRows").querySelector('[data-move="'+CSS.escape(key)+'"]')?.focus();
    };
    return;
  }
  if(button.dataset.rename!==undefined){
    const key=button.dataset.rename;
    show('<h2>Rename flow</h2><form id="renameForm"><label>Flow name<input id="renameName" type="text" maxlength="32" required></label><button class="primary">Save name</button> <button id="cancelRename" type="button">Cancel</button><p role="status" id="renameStatus"></p></form>');
    const input=$("renameName");
    input.value=state.profiles[key].name;
    input.select();
    $("cancelRename").onclick=()=>dialog.close();
    $("renameForm").onsubmit=event=>{
      event.preventDefault();
      const name=input.value.trim();
      if(!name){$("renameStatus").textContent="Enter a flow name.";input.focus();return;}
      if(!/^[A-Za-z0-9 _.()+-]{1,32}$/.test(name)){$("renameStatus").textContent="Use letters, numbers, spaces and . _ ( ) + - (up to 32).";input.focus();return;}
      const profiles=afqEntries.policy(key,{...state.profiles[key],name});
      const issue=afqEntries.issue(profiles,key);
      if(issue){$("renameStatus").textContent=issue;return;}
      try{localStorage.setItem("anyflow-demo-v1",JSON.stringify({...state,profiles}));}
      catch{$("renameStatus").textContent="Could not save the name in this browser.";return;}
      state.profiles=profiles;
      refreshPolicies();
      dialog.close();
      $("libraryRows").querySelector('[data-rename="'+CSS.escape(key)+'"]')?.focus();
    };
    return;
  }
  const key=button.dataset.toggle ?? button.dataset.delete;
  if(!state.profiles[key])return;
  if(button.dataset.toggle!==undefined){
    manageProfile(key,false);
    if(!dialog.open)$("libraryRows").querySelector('[data-toggle="'+CSS.escape(key)+'"]')?.focus();
    return;
  }
  show('<h2>Delete '+escapeText(state.profiles[key].name)+'?</h2><p>This removes this Flow and all its recognition entries, recordings, saved servers and rules. To add it again, analyze another flow.</p><button id="cancelDelete">Cancel</button> <button id="confirmDelete">Delete flow</button>');
  $("cancelDelete").onclick=()=>dialog.close();
  $("confirmDelete").onclick=()=>manageProfile(key,true);
};
const activities = {
  Gaming: {prompt:"Did you just join a match?", evidence:"Small packets are moving regularly in both directions.", group:"Gaming", example:"Overwatch"},
  "Video streaming": {prompt:"Did you just start playback?", evidence:"Large bursts of incoming data alternate with short pauses.", group:"Streaming", example:"Netflix", port:443, bytes:1320, pps:810},
  "Voice call": {prompt:"Did you just start a call?", evidence:"Small packets are arriving at regular intervals in both directions.", group:"Voice", example:"Discord Voice", port:50102, bytes:108, pps:50},
  Download: {prompt:"Did you just start a download?", evidence:"Large packets are arriving in a sustained transfer.", group:"Downloads", example:"Game update", port:443, bytes:1430, pps:3900},
  "Other activity": {prompt:"Did you just start the activity?", evidence:"A connection became more active during the observation window.", group:"Everything else", example:"My application", port:443, bytes:615, pps:35}
};
function mockCandidate(activity, device){
  if(activity==="Gaming") return gameSession(device) || {...gameFixtures[0], device, id:"session-"+devices.indexOf(device), profileKey:"new"};
  if(activity==="Voice call" && device===devices[0]) return flows.find(f=>f.id==="voice");
  if(activity==="Download" && device===devices[0]) return fixtures.find(f=>f.id==="patch");
  const spec=activities[activity];
  return {id:activity+"-"+devices.indexOf(device),device,name:"Unrecognized connection",port:spec.port,bytes:spec.bytes,pps:spec.pps};
}
// Restore demo connections previously labeled on either device.
for(const activity of Object.keys(activities).filter(a=>a!=="Gaming")){
  for(const device of devices){
    const f=mockCandidate(activity,device);
    if((state.profiles[f.id] || activity==="Video streaming") && !flows.some(existing=>existing.id===f.id)) flows.push(f);
  }
}
let candidate, duration, timer, spec;
const captureDurations=["2 minutes","5 minutes","8 minutes","10 minutes"];
function teachSelectedFlow(flow){
  candidate=flow;
  spec=activities["Other activity"];
  show('<h2>Teach this flow</h2><p>'+escapeText(flow.device)+' · '+escapeText(endpoint(sampleOf(flow)))+'</p><p>Keep the activity running while recording. You can name it or add the sample to a saved flow after review.</p><label>Recording duration<select id="duration">'+options(captureDurations,"2 minutes")+'</select></label><p>Each recording minute takes one second in this demo.</p><button class="primary" id="captureSelected">Start recording</button> <button id="backInspect">Back to Inspect</button>');
  $("captureSelected").onclick=()=>{duration=parseInt($("duration").value,10);startSample();};
  $("backInspect").onclick=()=>inspect(flow.id);
}
function discover(){
  show('<h2>Analyze flow</h2><form id="setup"><label>What are you trying to identify?<select id="activity" required><option value="" disabled selected>Choose an activity</option>'+options(Object.keys(activities))+'</select></label><label>Device<select id="device">'+options(devices,devices[0])+'</select></label><label>Recording duration<select id="duration">'+options(captureDurations,"2 minutes")+'</select></label><p>Each recording minute takes one second in this demo.</p><button class="primary" value="active">Already running</button> <button value="start">Watch for start</button></form>');
  $("setup").onsubmit=e=>{
    e.preventDefault();
    const activity=$("activity").value;
    spec=activities[activity];
    candidate=mockCandidate(activity,$("device").value);
    duration=parseInt($("duration").value,10);
    const alreadyRunning=e.submitter?.value==="active";
    show('<h2>Prepare your device</h2><p>For the best chance of identifying the right connection, close other apps that use the network on <strong>'+escapeText(candidate.device)+'</strong> and pause unrelated downloads. Leave the app you want to identify open.</p><p>You can also continue with other apps running. You may see more than one possible match.</p><button class="primary" id="ready">I closed other apps</button> <button id="skipPrep">Find the flow anyway</button>');
    function begin(){
      if(alreadyRunning){showActiveCandidates(activity,candidate.device);return;}
      if(candidate.id==="patch")setDownloadOpen(true);
      if(activity==="Gaming" && !gameSession(candidate.device)){state.sessions[devices.indexOf(candidate.device)]="new";syncSessions();candidate=gameSession(candidate.device);persist();}
      waitForActivity();
      timer=setTimeout(confirmActivity,1200);
    }
    $("ready").onclick=begin;
    $("skipPrep").onclick=begin;
  };
}
function waitForActivity(){
  show('<h2>Watching for activity</h2><p>Start the selected activity on '+candidate.device+'.</p><button id="started">I just started it</button>');
  $("started").onclick=confirmActivity;
}
function confirmActivity(){
  clearTimeout(timer);
  const excluded=flows.find(f=>f.device===candidate.device && f.id==="voice" && f.id!==candidate.id && savedProfile(f));
  show('<h2>'+spec.prompt+'</h2><p>'+candidate.device+' · '+spec.evidence+'</p>'+(excluded?'<p>'+escapeText(resolve(excluded).name)+' matched a saved flow and was excluded.</p>':'')+'<button class="primary" id="confirm">Yes, analyze this flow</button> <button id="retry">Not yet</button>');
  $("retry").onclick=waitForActivity;
  $("confirm").onclick=startSample;
}
function showActiveCandidates(activity,device){
  const local=flows.filter(f=>f.device===device);
  function matches(f){
    if(activity==="Video streaming" || activity==="Download") return f.bytes>=1000;
    if(activity==="Gaming" || activity==="Voice call") return f.bytes<200;
    return true;
  }
  const candidates=local.filter(matches);
  const entries=candidates.map((f,index)=>{
    const saved=savedProfile(f);
    const identity=saved ? "Saved flow · "+saved.name : "Unidentified connection";
    // These are authored demo observations, not measurements of the user's traffic.
    const pattern=f.id.startsWith("Video streaming-")?"Incoming data in bursts":
      f.id==="patch"?"Sustained incoming transfer":"Regular packet exchange";
    return '<label><input type="radio" name="activeFlow" required value="'+index+'"> '+escapeText(identity)+' · remote port '+f.port+'<br><small>'+pattern+' · '+f.bytes+' bytes/packet · '+f.pps+' packets/s</small></label>';
  }).join("");
  show('<h2>Select a connection to analyze</h2><p>These connections on '+device+' have traffic patterns consistent with '+escapeText(activity.toLowerCase())+'. Select one to sample. You can name it after reviewing the sample.</p><form id="choose">'+entries+
    (entries?'<button class="primary">Analyze selected flow</button>':'<p>No matching active connections.</p>')+
    '</form><button id="back">Back to setup</button>');
  $("back").onclick=discover;
  $("choose").onsubmit=e=>{
    e.preventDefault();
    const selected=new FormData(e.currentTarget).get("activeFlow");
    if(selected===null)return;
    candidate=candidates[Number(selected)];
    startSample();
  };
}
function startSample(){
  show('<h2>Analyzing flow</h2><p>Sampling packet sizes and timing over '+duration+' simulated minutes.</p><button id="finish">Finish sample now</button>');
  $("finish").onclick=review;
  timer=setTimeout(review,duration*1000);
}
function review(){
  clearTimeout(timer);
  const current=savedProfile(candidate) || candidate;
  const s=sampleOf(candidate);
  const sessionSamples=candidate.sessionSamples;
  const report=sessionSamples?.length>1 ? '<p>'+sessionSamples.length+' separate recordings will be saved under this flow.</p>'+
    sessionSamples.map((obs,index)=>'<details><summary>Observation '+(index+1)+' · '+escapeText(endpoint(obs))+'</summary>'+evidence(obs)+'</details>').join("") : evidence(s);
  const note=s.protocol==="UDP" && s.bytes<200 && s.pps>=30 ? "Frequent small UDP packets fit gaming or voice. Confirm the application before saving." : "Port and packet shape can be shared by several applications. Confirm which one generated this sample.";
  show('<h2>Review recording</h2><p>'+(candidate.liveSample?'Measured connection from ':'Simulated recordings from ')+escapeText(candidate.device)+'</p>'+report+'<p>'+note+'</p><form id="save"><p id="existingGroup" hidden></p><div id="newFlowName"><label>Flow name<input type="text" maxlength="48" required id="name" placeholder="Enter a flow name"></label></div><div id="groupChoice"><label>Flow group (optional)<select id="group">'+options(["Unassigned",...Object.keys(state.groups)],current.group || spec.group)+'</select></label></div><button class="primary">Save flow</button></form>');
  const profiles=Object.entries(state.profiles);
  $("save").insertAdjacentHTML("afterbegin",'<label>Save recording to<select id="captureTarget"><option value="">New flow</option>'+profiles.map(([k,p])=>'<option value="'+escapeText(k)+'">'+escapeText(afqEntries.title(p))+(p.enabled===false?' (inactive)':'')+'</option>').join("")+'</select></label>');
  const matched=savedProfile(candidate);
  $("captureTarget").value=profiles.find(([,p])=>p===matched)?.[0] || "";
  function selectTarget(){
    const p=state.profiles[$("captureTarget").value];
    const hasGroup=!!p?.entryLabel || !!p?.group && p.group!=="Unassigned";
    $("newFlowName").hidden=$("name").disabled=!!p;
    $("groupChoice").hidden=$("group").disabled=hasGroup;
    $("existingGroup").hidden=!hasGroup;
    $("existingGroup").textContent=hasGroup?"Current flow group · "+p.group:"";
    $("group").value=p ? p.group || "Unassigned" : (state.groups[spec.group]?spec.group:"Unassigned");
    $("save").querySelector("button").textContent=p?"Add recording":"Save flow";
  }
  $("captureTarget").onchange=selectTarget;selectTarget();
  $("save").onsubmit=async e=>{e.preventDefault();const target=state.profiles[$("captureTarget").value];
    const name=target?.name ?? $("name").value.trim();if(!name){$("name").focus();return;}
    if(!target && !/^[A-Za-z0-9 _.()+-]{1,32}$/.test(name)){$("name").setCustomValidity("Use letters, numbers, spaces and . _ ( ) + - (up to 32).");$("name").reportValidity();$("name").oninput=()=>$("name").setCustomValidity("");return;}
    let key=$("captureTarget").value;
    if(!key){
      key=candidate.profileKey || candidate.id;
      if(key==="new" || state.profiles[key])key=(candidate.profileKey?"game-":"flow-")+crypto.randomUUID();
    }
    const sessions=state.sessions.slice();
    if(candidate.profileKey)sessions[devices.indexOf(candidate.device)]=key;
    const previous=state.profiles[key];
    const samples=previous?[...observations(previous)]:[];
    if(sessionSamples){
      for(const obs of sessionSamples)if(!samples.some(p=>p.captureId===obs.captureId))samples.push(obs);
    }else if(!samples.some(p=>sameQuickObservation(p,s)))samples.push(s);
    const group=target?.entryLabel || target?.group && target.group!=="Unassigned" ? target.group : $("group").value;
    const profile={...previous,name,group,sample:s,samples,servers:[...new Set([...(previous?.servers || []),...(sessionSamples || [s]).map(endpoint)])]};
    // Join signatures right away (router build): the router still holds how these connections started (while they run
    // and briefly after), so save each one with its server and add it to the flow's Join signatures, unless the flow
    // already covers it or another flow does (the router would then use neither).
    let joinNote="";
    if(AFQ.router && window.afqJoins){
      try{
        const found=await afqJoins.forServers((sessionSamples || [s]).map(endpoint),candidate.joinLocal);
        const at=new Date().toISOString();
        let added=0,clash=0;
        for(const [server,sig] of Object.entries(found)){
          profile.serverJoins={...profile.serverJoins,[server]:{sig,at}};
          if(afqJoins.covered(profile,sig))continue;
          if(Object.entries(state.profiles).some(([k,q])=>k!==key && afqJoins.covered(q,sig))){clash++;continue;}
          Object.assign(profile,withJoin(profile,sig,candidate.joinBy || "analyze"));added++;
        }
        joinNote=(added?' · '+added+' join signature'+(added===1?'':'s')+' added':'')+(clash?' · '+clash+' join signature'+(clash===1?'':'s')+' skipped (another flow has it)':'');
      }catch{}
    }
    try{localStorage.setItem("anyflow-demo-v1",JSON.stringify({...state,sessions,profiles:{...state.profiles,[key]:profile}}));}
    catch{show('<h2>Could not save recording</h2><p>Browser storage is unavailable.</p><button id="retrySave">Review sample</button>');$("retrySave").onclick=review;return;}
    state.sessions=sessions;
    if(!candidate.liveSample && !flows.some(f=>f.id===candidate.id)) flows.push(candidate);
    state.profiles[key]=profile;syncSessions();refreshPolicies();
    if(!await confirmDialogSave())return;
    if(candidate.recordingId && savedRecording()?.id===candidate.recordingId)sessionStorage.removeItem(recordingKey);
    show('<h2>Flow saved</h2><p>'+escapeText(name)+' · '+samples.length+' distinct recording(s) · '+profile.servers.length+' server endpoint(s)'+joinNote+' · '+(profile.enabled===false?'Inactive':'Active')+'</p><button class="primary" id="finishSave">Done</button> <button id="openLibrary">View flow library</button>');
    $("dialogBack").hidden=true;
    $("finishSave").onclick=()=>dialog.close();
    $("finishSave").focus();
    $("openLibrary").onclick=()=>{dialog.close();openLibraryProfile(key);};};
}
dialog.addEventListener("close",()=>clearTimeout(timer));
document.querySelector("nav[aria-label=Dashboard]").onclick=e=>{const view=e.target.dataset.view;if(!view)return;for(const id of ["monitor","rules","library","dpi","hardware","health"])$(id).hidden=id!==view;
  document.querySelectorAll("[data-view]").forEach(b=>{if(b.dataset.view===view)b.setAttribute("aria-current","page");else b.removeAttribute("aria-current");});document.dispatchEvent(new Event("viewchange"));};
$("rows").onclick=e=>{
  const process=e.target.closest("[data-process]")?.dataset.process;
  if(pcTableActive && process){
    if(expandedProcesses.has(process))expandedProcesses.delete(process);else expandedProcesses.add(process);
    renderConnectionStats(flows);
    return;
  }
  const analyze=e.target.closest("[data-analyze-peer]");
  if(analyze){
    const row=pcConnections.find(r=>r.id===analyze.dataset.analyzePeer);
    if(row?.sample)configureRecording(row,()=>dialog.close());
    return;
  }
  const teach=e.target.closest("[data-teach-id]");
  if(teach){
    const flow=flows.find(f=>f.id===teach.dataset.teachId);
    if(flow)teachSelectedFlow(flow);
    return;
  }
  if(e.target.dataset.id)inspect(e.target.dataset.id);
  const key=e.target.dataset.openProfile;
  if(key)openLibraryProfile(key);
};
let applyingSetting=false;
const groupFeedback=new Map();
// Save notes live next to the control or card that was saved (never in a bar at the top of the page).
// A success note clears itself after 10 s; "Saving…" and errors stay until the next change.
const SAVED_NOTE_MS=10000, savedNoteTimers=new Map();
async function applySetting(key,value,label,target,confirmation){
  if(applyingSetting || JSON.stringify(state[key])===JSON.stringify(value))return;
  applyingSetting=true;
  const feedback=$("policyFeedback"), status=$("policyStatus");
  const controls=[$("wanEditor"),$("policies"),$("auto").closest("article")];

  function report(phase,text){
    status.textContent=label+" · "+text;   // screen-reader status only; the bar itself stays hidden
    const badge=$(target);
    if(badge){badge.textContent=text;badge.dataset.phase=phase;}
    if(key==="groups")groupFeedback.set(target,{phase,text});
    clearTimeout(savedNoteTimers.get(target));
    if(phase==="saved")savedNoteTimers.set(target,setTimeout(()=>{
      const el=$(target);
      if(el && el.dataset.phase==="saved"){el.textContent="";delete el.dataset.phase;}
      groupFeedback.delete(target);
      if(status.textContent===label+" · "+text)status.textContent="";
    },SAVED_NOTE_MS));
  }
  controls.forEach(el=>el.inert=true);
  feedback.hidden=true;
  report("busy","Saving changes…");
  let saved=false,routerSaved=false;
  try{
    if(target==="wanSave" && AFQ.live){
      await saveRouterWan(value);
      routerSaved=true;
    }
    const mix=target==="wanSave"?window.AFQ_CUSTOM_ENGINE?.ownPatch?.(value) || {}:{};
    localStorage.setItem("anyflow-demo-v1",JSON.stringify({...state,...mix,[key]:value}));
    Object.assign(state,mix);
    saved=true;
    state[key]=value;
    report("busy","Applying saved setting…");
    if(AFQ.router)await window.waitForPolicySave();
    const restored=JSON.parse(localStorage.getItem("anyflow-demo-v1"));
    if(JSON.stringify(restored?.[key])!==JSON.stringify(value))throw new Error("Setting changed during reload");
    state[key]=restored[key];
    if(target==="wanSave")loadWanEditor();
    report("saved",confirmation);
  }catch(error){
    if(target==="wanSave" && AFQ.live){
      report("error",routerSaved?"Router settings confirmed. Could not confirm the saved copy. "+error.message:"Router save unconfirmed. "+error.message);
    }else report("error",saved ? "Save unconfirmed. "+error.message : "Could not save in this browser. Try again.");
  }finally{
    controls.forEach(el=>el.inert=false);
    applyingSetting=false;
    refreshPolicies();
  }
}
// Rename a flow group: keeps its place in the list, queue, "turns shaping on", device groups and every saved flow in it.
function renameGroup(group){
  if(!state.groups[group])return;
  const count=Object.values(state.profiles).filter(p=>!p.entryOf && p.group===group).length;
  show('<h2>Rename flow group</h2><form id="renameGroupForm"><label>Flow group name<input id="renameGroupName" type="text" maxlength="32" required></label>'+
    '<p><small>Its queue, shaping trigger, device groups'+(count?' and '+count+' saved flow'+(count===1?'':'s'):'')+' stay with it.</small></p>'+
    '<button class="primary">Save name</button> <button type="button" id="cancelGroupRename">Cancel</button><p role="status" id="renameGroupStatus"></p></form>');
  const input=$("renameGroupName");
  input.value=group;input.select();
  $("cancelGroupRename").onclick=()=>dialog.close();
  $("renameGroupForm").onsubmit=event=>{
    event.preventDefault();
    const name=input.value.trim(), status=$("renameGroupStatus");
    if(name===group){dialog.close();return;}
    if(!/^[A-Za-z0-9 _.()+-]{1,32}$/.test(name)){status.textContent="Use letters, numbers, spaces and . _ ( ) + - (up to 32).";input.focus();return;}
    if(name.toLowerCase()==="unassigned" || Object.keys(state.groups).some(g=>g!==group && g.toLowerCase()===name.toLowerCase())){status.textContent="A flow group with this name already exists.";input.focus();return;}
    const groups=Object.fromEntries(Object.entries(state.groups).map(([g,policy])=>[g===group?name:g,policy]));
    const profiles=Object.fromEntries(Object.entries(state.profiles).map(([key,p])=>[key,p.group===group?{...p,group:name}:p]));
    if(typeof announceChange==="function")announceChange(group+" renamed to "+name);
    groupFeedback.delete("save-"+group);
    saveGroupList(groups,profiles);
  };
}
function saveGroupList(groups,profiles){
  try{localStorage.setItem("anyflow-demo-v1",JSON.stringify({...state,groups,profiles}));}
  catch{show("<h2>Could not save flow groups</h2><p>Browser storage is unavailable.</p>");return;}
  Object.assign(state,{groups,profiles});
  dialog.close();
  refreshPolicies();
  document.dispatchEvent(new Event("grouplistchange"));
}
// Flow groups view: sort column, search and filters, remembered in this browser.
function saveGroupView(){try{localStorage.setItem("anyflow-group-view",JSON.stringify(groupView));}catch{}render();}
$("policies").addEventListener("click",e=>{
  const b=e.target.closest("[data-gsort]");
  if(!b)return;
  groupView.desc=groupView.sort===b.dataset.gsort?!groupView.desc:b.dataset.gsort==="flows";groupView.sort=b.dataset.gsort;saveGroupView();
});
$("groupSearch").value=groupView.q || "";
$("groupSearch").oninput=e=>{groupView.q=e.target.value;saveGroupView();};
for(const id of ["groupQueueFilter","groupShapeFilter","groupStatusFilter"])$(id).onchange=()=>render();
$("groupFiltersReset").onclick=()=>{groupView.q="";$("groupSearch").value="";for(const id of ["groupQueueFilter","groupShapeFilter","groupStatusFilter"])$(id).value="";saveGroupView();};
function flowMatchMembers(group){
  const ids=state.groups[group]?.deviceGroups;
  if(!Array.isArray(ids))return null;
  return [...new Set(ids.flatMap(id=>Object.keys(state.deviceGroups?.[id]?.members || {})))].sort();
}
// The saved-flow filter is independent of the devices assigned a default queue.
// Read old whole-device selections in place until the user edits a policy.
function deviceModes(group){
  return group.deviceModes || (group.matchAll ? Object.fromEntries((group.deviceGroups || []).map(id=>[id,group.exclusive?"locked":"defaults"])) : {});
}
function withDeviceModes(group,modes){
  const {matchAll,exclusive,...rest}=group;
  return {...rest,deviceModes:modes};
}
function deviceAssignment(id,source=state){
  for(const [name,group] of Object.entries(source.groups)){
    const mode=deviceModes(group)[id];
    if(mode==="defaults" || mode==="locked")return {name,mode};
  }
  return {name:"",mode:""};
}
function setDeviceAssignment(groups,id,name,locked){
  if(name && !Object.hasOwn(groups,name))throw Error("This flow group no longer exists.");
  const next={...groups};
  for(const [key,g] of Object.entries(groups)){
    const modes={...deviceModes(g)};
    if(key===name)modes[id]=locked?"locked":"defaults";
    else if(Object.hasOwn(modes,id))delete modes[id];
    else continue;
    next[key]=withDeviceModes(g,modes);
  }
  return next;
}
// Display and edit the existing deviceModes mapping. No changes to the router
// until Save. A device assignment and the saved-flow scope are independent.
function devicePolicyEditor(id,label,inline=true){
  const current=deviceAssignment(id), safe=escapeText(label);
  const modes=[["","Normal recognition"],["locked","Always use one group"],["defaults","Default with saved flow exceptions"]];
  const option=(value,title,selected)=>`<option value="${escapeText(value)}"${value===selected?" selected":""}>${escapeText(title)}</option>`;
  return `<div class="afq-device-policy" data-policy-id="${escapeText(id)}">
    <label>Traffic policy<select data-policy-mode aria-label="Traffic policy for ${safe}">${modes.map(([v,t])=>option(v,t,current.mode)).join("")}</select></label>
    <label data-policy-destination>Flow group<select data-policy-group aria-label="Flow group for ${safe}">
      ${option("","Choose a group…",current.name)}${Object.keys(state.groups).map(name=>option(name,name,current.name)).join("")}
    </select></label><span data-policy-normal>Per connection</span>
    <small data-policy-info></small>
    ${inline?'<div data-policy-actions hidden><button type="button" data-assign>Save</button> <button type="button" data-revert>Cancel</button></div>':""}
  </div>`;
}
function devicePolicyValue(box){
  const mode=box.querySelector("[data-policy-mode]").value;
  return {mode,name:mode?box.querySelector("[data-policy-group]").value:""};
}
function deviceQueueText(group){
  const fallback=state.wan.engine==="custom" && customQueueFallback(group.queue,state.wan.custom,group.fallback);
  const queue=fallback || group.queue;
  return (queueGuide[queue]?.[0] || queue)+(fallback?" · fallback":"");
}
function devicePolicyLinks(policy){
  return Object.entries(deviceModes(policy)).map(([id,mode])=>{
    const name=state.deviceGroups?.[id]?.name;
    return name?`<button class="profile-link afq-policy-link" type="button" data-policy-device="${escapeText(id)}">${escapeText(name)} · ${mode==="locked"?"Enforced":"Default"}</button>`:"";
  }).join("");
}
function devicePolicyHint(value){
  if(!value.mode)return "Active saved flows and eligible Auto rules can assign queues.";
  const group=state.groups[value.name];
  if(!group)return "Choose a flow group before saving.";
  const locked=value.mode==="locked";
  const trigger=group.cap?(locked?"Any traffic can start WAN shaping.":"Unmatched traffic can start WAN shaping."):"";
  return [deviceQueueText(group),locked?"All traffic. Saved flows and Auto rules cannot override.":"Only active saved flows can override. Auto rules are skipped.",trigger].filter(Boolean).join(" · ");
}
function bindDevicePolicyEditor(box,refresh,drafts){
  const id=box.dataset.policyId,mode=box.querySelector("[data-policy-mode]"),target=box.querySelector("[data-policy-group]");
  const actions=box.querySelector("[data-policy-actions]"),saved=deviceAssignment(id);
  const pending=drafts?.get(id);
  // Never restore an outdated draft over a policy that changed elsewhere.
  if(pending && pending.was===saved.name && pending.before===saved.mode &&
     (!pending.name || Object.hasOwn(state.groups,pending.name))){
    mode.value=pending.mode;target.value=pending.name;
  }else drafts?.delete(id);
  const update=()=>{
    const value=devicePolicyValue(box), dirty=value.name!==saved.name || value.mode!==saved.mode;
    target.closest("label").hidden=!value.mode;
    box.querySelector("[data-policy-normal]").hidden=!!value.mode;
    target.disabled=!value.mode;target.required=!!value.mode;
    const help=box.querySelector("[data-policy-info]");
    help.textContent=devicePolicyHint(value);
    help.hidden=!!actions&&!value.mode;
    if(!actions)return;
    actions.hidden=!dirty;
    actions.querySelector("[data-assign]").disabled=!!value.mode&&!value.name;
    if(dirty)drafts?.set(id,{...value,was:saved.name,before:saved.mode});
    else drafts?.delete(id);
    box.dataset.dirty=dirty?"1":"0";
    box.dispatchEvent(new Event("afq-policy-preview",{bubbles:true}));
  };
  mode.onchange=target.onchange=update;
  update();
  if(!actions)return;
  actions.querySelector("[data-revert]").onclick=()=>{
    mode.value=saved.mode;target.value=saved.name;update();
  };
  actions.querySelector("[data-assign]").onclick=async()=>{
    if(applyingSetting || !state.deviceGroups?.[id])return;
    const value=devicePolicyValue(box);
    if(value.mode&&!Object.hasOwn(state.groups,value.name))return;
    const now=deviceAssignment(id);
    if(now.name!==saved.name||now.mode!==saved.mode){refresh();return;}
    const groups=setDeviceAssignment(state.groups,id,value.name,value.mode==="locked");
    if(!saveDevicePolicy({groups},false))return;
    drafts?.delete(id);
    if(await confirmDialogSave() && dialog.open)dialog.close();
    refresh();
  };
}

function showPolicyDevice(id){
  if($("policies").closest(".afq-console") && window.afqConsoleDevices?.focusPolicy)
    return window.afqConsoleDevices.focusPolicy(id);
  manageDeviceGroups(null,id);
}

function pickMatchGroups(group,ids=state.groups[group].deviceGroups,anchor=null){
  const list=Object.entries(state.deviceGroups||{});
  const inline=anchor?.closest(".afq-console") && list.length;
  const previous=$("policies").querySelector(".afq-match-panel");
  if(previous){
    const same=previous.dataset.flow===group;
    previous.closest(".group-row").querySelector("[data-match-group]").setAttribute("aria-expanded","false");
    previous.remove();
    if(inline&&same)return;
  }
  const html='<fieldset><legend>Match saved flows on</legend>'+
    '<label><input type="radio" name="matchMode" value="all" '+(!ids?'checked':'')+'> All devices</label>'+
    '<label><input type="radio" name="matchMode" value="selected" '+(ids?'checked':'')+'> Selected device groups</label></fieldset>'+
    '<fieldset id="matchChoices"><legend>Device groups</legend>'+list.map(([id,d])=>'<label><input type="checkbox" value="'+escapeText(id)+'" '+(ids?.includes(id)?'checked':'')+'> '+escapeText(d.name)+'</label>').join("")+
    (!list.length?'<button type="button" id="createFirstDevices">Create your first device group</button>':'')+'</fieldset>'+
    '<small data-match-note></small><div><button type="button" id="matchSave" class="primary">Save selection</button> <button type="button" id="matchCancel">Cancel</button></div>';
  const box=inline?document.createElement("div"):content;
  if(inline){
    box.dataset.flow=group;box.className="afq-match-panel";box.innerHTML=html;
    anchor.closest(".group-row").append(box);
    anchor.setAttribute("aria-expanded","true");
  }else show('<h2>'+escapeText(group)+' · Saved flow matching</h2>'+html);
  const inputs=()=>Array.from(box.querySelectorAll("#matchChoices input:checked"),el=>el.value);
  const all=()=>box.querySelector('[name="matchMode"]:checked').value==="all";
  function update(){
    const any=all(), selected=inputs();
    box.querySelector("#matchChoices").disabled=any;
    box.querySelector("#matchSave").disabled=!any&&!selected.length;
    const locked=list.filter(([id])=>(any||selected.includes(id))&&deviceAssignment(id).mode==="locked").map(([,d])=>d.name);
    box.querySelector("[data-match-note]").textContent=locked.length?"Enforced device policies take precedence on "+locked.join(", ")+".":"This limits saved flow matching. Set device defaults and enforced queues in Device groups.";
  }
  for(const el of box.querySelectorAll("input"))el.onchange=update;
  update();
  if(inline)afqPick.match(box,anchor);
  if(!list.length)$("createFirstDevices").onclick=()=>manageDeviceGroups(group);
  box.querySelector("#matchCancel").onclick=()=>{
    if(!inline)return dialog.close();
    const toggle=box.closest(".group-row")?.querySelector("[data-match-group]");
    box.remove();toggle?.setAttribute("aria-expanded","false");toggle?.focus();
  };
  box.querySelector("#matchSave").onclick=async()=>{
    if(applyingSetting)return;
    const current=state.groups[group];
    if(!current)return;
    const next=withDeviceModes(current,deviceModes(current));
    if(all())delete next.deviceGroups;else next.deviceGroups=inputs();
    if(inline)box.remove();
    if(saveDevicePolicy({groups:{...state.groups,[group]:next}},false) && await confirmDialogSave() && dialog.open)dialog.close();
  };
}

function restoreMatchPanel(panel){
  if(!panel || !$("policies").closest(".afq-console"))return;
  const toggle=$("policies").querySelector('[data-match-group="'+CSS.escape(panel.dataset.flow)+'"]');
  if(!toggle)return;
  const current=Object.keys(state.deviceGroups||{});
  const choices=[...panel.querySelectorAll("#matchChoices input")];
  if(current.length!==choices.length || choices.some(el=>!current.includes(el.value)))return;
  for(const choice of choices)choice.nextSibling.textContent=" "+state.deviceGroups[choice.value].name;
  toggle.closest(".group-row").append(panel);panel.reopen?.(toggle);
  toggle.setAttribute("aria-expanded","true");
}

function flowMatchEligible(profile,mac){
  if(!profile)return false;
  const key=String(mac || "").toLowerCase();
  for(const name in state.groups){
    const g=state.groups[name];
    if(!g.deviceModes && !g.exclusive)continue;
    const modes=deviceModes(g);
    for(const id in modes)if(modes[id]==="locked" && Object.hasOwn(state.deviceGroups?.[id]?.members || {},key))return false;
  }
  const members=flowMatchMembers(profile.group);
  return members===null || members.includes(key);
}
function devicePolicyConflict(groups,deviceGroups){
  const owners=new Map();
  for(const [name,group] of Object.entries(groups)){
    for(const [id,mode] of Object.entries(deviceModes(group))){
      for(const mac of Object.keys(deviceGroups[id]?.members || {})){
        const key=mac.toLowerCase(),owner=owners.get(key);
        if(owner && (owner.name!==name || owner.mode!==mode))
          return (deviceGroups[id].members[mac] || key)+" belongs to both "+deviceGroups[owner.id].name+" and "+deviceGroups[id].name+". Choose one default flow group and the same exclusive setting for this device.";
        owners.set(key,{name,mode,id});
      }
    }
  }
  return "";
}
function saveDevicePolicy(changes,close=true){
  if(changes.deviceGroups){
    for(const id of Object.keys(state.deviceGroups || {}))
      if(!changes.deviceGroups[id])changes.groups=setDeviceAssignment(changes.groups || state.groups,id,"",false);
  }
  const conflict=devicePolicyConflict(changes.groups || state.groups,changes.deviceGroups || state.deviceGroups || {});
  if(conflict){show("<h2>Conflicting device groups</h2><p>"+escapeText(conflict)+"</p>");return false;}
  try{localStorage.setItem("anyflow-demo-v1",JSON.stringify({...state,...changes}));}
  catch{show("<h2>Could not save device selection</h2>");return;}
  Object.assign(state,changes);
  if(close)dialog.close();
  for(const k of ["auto","bulk"])renderDetectorDevices(k,detectorDeviceDraft(k));
  updateThresholdButtons();
  refreshPolicies();
  return true;
}
async function manageDeviceGroups(returnGroup,initialId){
  if(applyingSetting)return;
  show("<h2>Manage device groups</h2><p>Reading router devices…</p>");
  const loading=content.firstElementChild;
  let hosts=[],available=false;
  try{
    const res=await fetch("http://127.0.0.1:8798/config",{signal:AbortSignal.timeout(8000)});
    const cfg=await res.json();hosts=cfg.devices || [];available=Array.isArray(cfg.devices);
  }catch{}
  if(!dialog.open || content.firstElementChild!==loading)return;
  const groups=state.deviceGroups || {};
  function edit(id){
    const existing=groups[id], devices=new Map(Object.entries(existing?.members || {}));
    for(const h of hosts)devices.set(h.mac,(h.name?h.name+" · ":"")+h.ip);
    const used=Object.entries(state.groups).filter(([,p])=>p.deviceGroups?.includes(id)).map(([g])=>g);
    show('<h2>Manage device groups</h2><label>Device group <select id="editDeviceGroup">'+
      Object.entries(groups).map(([k,d])=>'<option value="'+escapeText(k)+'" '+(id===k?'selected':'')+'>'+escapeText(d.name)+'</option>').join("")+
      '<option value="" '+(!id?'selected':'')+'>New group…</option></select></label>'+
      '<form id="deviceMembers"><label>Group name <input id="deviceGroupName" maxlength="48" required value="'+escapeText(existing?.name || "")+'"></label>'+
      '<fieldset><legend>Members</legend>'+[...devices].sort((a,b)=>a[1].localeCompare(b[1])).map(([mac,name])=>'<label><input type="checkbox" value="'+escapeText(mac)+'" '+(Object.hasOwn(existing?.members || {},mac)?'checked':'')+'> '+escapeText(name)+' <small>'+escapeText(mac)+'</small></label>').join("")+
      (!devices.size?'<p>'+ (available?'No devices discovered yet.':'Router device list unavailable.')+'</p>':'')+
      '</fieldset><p>Used by '+escapeText(used.join(", ") || "no flow groups")+'</p><button class="primary">Save members</button> <button type="button" id="devicesClose">Cancel</button>'+(existing?' <button type="button" class="danger" id="deleteDeviceGroup">Delete device group</button>':'')+'</form>');
    const memberForm=$("deviceMembers");
    memberForm.insertAdjacentHTML("afterbegin",'<strong>Traffic policy</strong>'+devicePolicyEditor(id || "",existing?.name || "new group",false));
    const editor=memberForm.querySelector(".afq-device-policy");
    bindDevicePolicyEditor(editor);
    const dirty=()=>[...editor.querySelectorAll("select")].some(el=>el.value!==[...el.options].find(o=>o.defaultSelected)?.value) || [...memberForm.querySelectorAll("input")].some(el=>el.type==="checkbox"?el.checked!==el.defaultChecked:el.value!==el.defaultValue);
    $("editDeviceGroup").onchange=e=>{
      if(dirty() && !window.confirm("Discard the unsaved device group edits?")){e.target.value=id;return;}
      edit(e.target.value);
    };
    const cancel=()=>{dialog.close();if(returnGroup)pickMatchGroups(returnGroup,[]);};
    $("devicesClose").onclick=cancel;
    if(existing)$("deleteDeviceGroup").onclick=()=>{
      const nextGroups={...state.groups}, empty=[];
      for(const [name,policy] of Object.entries(nextGroups)){
        if(!policy.deviceGroups?.includes(id))continue;
        const remaining=policy.deviceGroups.filter(key=>key!==id);
        nextGroups[name]={...policy,deviceGroups:remaining};
        if(!remaining.length)empty.push(name);
      }
      const message=["Delete device group “"+existing.name+"”?"];
      if(used.length)message.push("Remove this list from "+used.join(", ")+".");
      if(empty.length)message.push("These flow groups will match no devices until you update Match on: "+empty.join(", ")+".");
      const auto=state.autoDeviceGroups?.includes(id), bulk=state.bulkDeviceGroups?.includes(id);
      if(auto)message.push("Remove this group from Auto-prioritize's selected devices.");
      if(bulk)message.push("Remove this group from Bulk detection’s selected devices.");
      const neverKeys=["autoNeverGroups","bulkNeverGroups"].filter(key=>state[key]?.includes(id));
      if(neverKeys.length)message.push("Remove this group from "+neverKeys.map(key=>key==="autoNeverGroups"?"Auto-prioritize":"Bulk detection").join(" and ")+" exclusions.");
      message.push("Your saved flows will be kept.");
      if(!window.confirm(message.join("\n\n")))return;
      const nextDevices={...state.deviceGroups};
      delete nextDevices[id];
      const changes={deviceGroups:nextDevices,groups:nextGroups};
      for(const key of neverKeys)changes[key]=state[key].filter(group=>group!==id);
      if(auto)changes.autoDeviceGroups=state.autoDeviceGroups.filter(key=>key!==id);
      if(bulk)changes.bulkDeviceGroups=state.bulkDeviceGroups.filter(key=>key!==id);
      saveDevicePolicy(changes);
    };
    backArrow(cancel);
    $("deviceMembers").onsubmit=e=>{
      e.preventDefault();const name=$("deviceGroupName").value.trim();
      if(!name || Object.entries(groups).some(([k,d])=>k!==id && d.name.toLowerCase()===name.toLowerCase())){alert("Choose a unique device group name.");return;}
      const members=Object.fromEntries([...e.target.querySelectorAll("input:checked:not(.afq-device-policy input)")].map(el=>[el.value,devices.get(el.value)]));
      const key=id || "devices-"+Date.now().toString(36);
      const choice=devicePolicyValue(editor);
      if(choice.mode&&!choice.name)return;
      const policies=setDeviceAssignment(state.groups,key,choice.name,choice.mode==="locked");
      if(saveDevicePolicy({deviceGroups:{...groups,[key]:{name,members}},groups:policies}) && returnGroup)pickMatchGroups(returnGroup,[key]);
    };
  }
  edit(initialId && groups[initialId]?initialId:Object.keys(groups)[0] || "");
}
$("manageDevices").onclick=()=>manageDeviceGroups();
$("addGroup").textContent="+ Add new flow group";
$("addGroup").onclick=()=>{
  if(applyingSetting)return;
  show('<h2>Add flow group</h2><form id="groupForm"><label>Flow group name<input id="newGroupName" type="text" required maxlength="32"></label><button class="primary">Add flow group</button> <button type="button" id="cancelGroup">Cancel</button><p id="groupError" role="status"></p></form>');
  $("cancelGroup").onclick=()=>dialog.close();
  $("groupForm").onsubmit=e=>{
    e.preventDefault();
    const name=$("newGroupName").value.trim();
    if(!name || name in Object.prototype || ["Unassigned",...Object.keys(state.groups)].some(g=>g.toLowerCase()===name.toLowerCase())){
      $("groupError").textContent="Choose a unique flow group name.";
      return;
    }
    // 0.9.64.75: the router keeps names of up to 32 letters, digits, spaces and . _ ( ) + - (same rule as Rename).
    if(!/^[A-Za-z0-9 _.()+-]{1,32}$/.test(name)){$("groupError").textContent="Use letters, numbers, spaces and . _ ( ) + - (up to 32).";return;}
    saveGroupList({...state.groups,[name]:{queue:"Best effort",cap:false}},state.profiles);
  };
};
$("policies").onclick=e=>{
  const link=e.target.closest("[data-policy-device]");
  if(link){if(!applyingSetting)showPolicyDevice(link.dataset.policyDevice);return;}
  const match=e.target.closest("[data-match-group]");
  if(match){if(!applyingSetting)pickMatchGroups(match.dataset.matchGroup,undefined,match);return;}
  const renaming=e.target.closest("[data-rename-group]")?.dataset.renameGroup;
  if(renaming){if(!applyingSetting)renameGroup(renaming);return;}
  const group=e.target.closest("[data-delete-group]")?.dataset.deleteGroup;
  if(!group || applyingSetting)return;
  const members=Object.values(state.profiles).filter(p=>!p.entryOf && p.group===group);
  const others=["Unassigned",...Object.keys(state.groups).filter(g=>g!==group)];
  const assigned=Object.keys(deviceModes(state.groups[group])).map(id=>state.deviceGroups?.[id]?.name).filter(Boolean);
  show('<h2>Delete '+escapeText(group)+'?</h2>'+(assigned.length?'<p>This also removes the device policy for '+escapeText(assigned.join(", "))+'.</p>':'')+(members.length
    ?'<p><strong>Are you sure? This flow group has '+members.length+' saved flow'+(members.length===1?'':'s')+':</strong> '+members.map(p=>escapeText(p.name)).join(", ")+'.</p>'+
     '<fieldset class="group-delete-choice"><legend>What should happen to '+(members.length===1?'it':'them')+'?</legend>'+
     '<label><input type="radio" name="groupFate" value="move" checked> Move '+(members.length===1?'it':'them')+' to <select id="groupTarget">'+others.map(g=>'<option value="'+escapeText(g)+'">'+escapeText(g)+(state.groups[g]?' · '+escapeText(queueLabel(state.groups[g].queue)):' · Best effort')+'</option>').join("")+'</select></label>'+
     '<small>Recordings, fingerprints and servers are kept. Only the flow group changes.</small>'+
     '<label><input type="radio" name="groupFate" value="remove"> No, remove all flows inside this flow group</label>'+
     '<small id="removeWarning" class="danger-note" hidden>This permanently deletes '+members.map(p=>escapeText(p.name)).join(", ")+' with all '+(members.length===1?'its':'their')+' recordings, fingerprints and servers. '+(members.length===1?'It':'They')+' cannot be recovered. Download a backup from the Flow library first if you might want '+(members.length===1?'it':'them')+' later.</small></fieldset>'
    :'<p>This flow group has no saved flows.</p>')+
    '<button id="cancelGroup">Cancel</button> <button id="deleteGroup">'+(members.length?'Move flows and delete':'Delete flow group')+'</button>');
  $("cancelGroup").onclick=()=>dialog.close();
  const fate=()=>document.querySelector('input[name="groupFate"]:checked')?.value || "move";
  document.querySelectorAll('input[name="groupFate"]').forEach(r=>r.onchange=()=>{
    const remove=fate()==="remove";
    $("removeWarning").hidden=!remove;
    $("groupTarget").disabled=remove;
    $("deleteGroup").textContent=remove?"Delete flow group and "+members.length+" flow"+(members.length===1?"":"s"):"Move flows and delete";
    $("deleteGroup").classList.toggle("danger",remove);
  });
  $("deleteGroup").onclick=()=>{
    const remove=members.length && fate()==="remove";
    const target=$("groupTarget")?.value || "Unassigned";
    const groups={...state.groups};
    delete groups[group];
    const gone=new Set(Object.keys(state.profiles).filter(k=>state.profiles[k].group===group));
    const profiles=Object.fromEntries(Object.entries(state.profiles).flatMap(([key,p])=>p.group!==group?[[key,p]]:remove?[]:[[key,{...p,group:target}]]));
    if(remove){
      // Same clean-up as deleting a single flow: starter flows stay hidden, simulated sessions forget them.
      state.hiddenDefaults=[...new Set([...(state.hiddenDefaults || []),...[...gone].filter(k=>["game2","voice","patch"].includes(k))])];
      state.sessions=state.sessions.map(v=>gone.has(v)?"new":v);
    }
    if(typeof announceChange==="function")announceChange(!members.length?group+" deleted":remove?group+" and "+members.length+" flow"+(members.length===1?"":"s")+" deleted":group+" deleted · "+members.length+" flow"+(members.length===1?"":"s")+" moved to "+target);
    groupFeedback.delete("save-"+group);
    saveGroupList(groups,profiles);
  };
};
function setGroupTriggers(enabled){
  if(applyingSetting)return;
  const groups=structuredClone(state.groups);
  const affected=Object.values(groups).filter(p=>Boolean(p.cap)!==enabled);
  if(!affected.length)return;
  if(!enabled && !window.confirm("Disable shaping triggers for "+affected.length+" flow group(s), including groups hidden by filters?"))return;
  if(enabled){
    const included=queues.filter(q=>affected.some(p=>p.queue===q)).map(queueLabel).join(", ");
    if(!window.confirm("Enable shaping triggers for "+affected.length+" flow group"+(affected.length===1?"":"s")+"?\n\nQueues affected: "+included+". This includes groups hidden by filters. When their flows are active, FlowSense can apply your shaping rates. Each flow keeps its queue priority."))return;
  }
  for(const p of affected)p.cap=enabled;
  applySetting("groups",groups,"Flow group triggers","groupTriggerSave","✓ Saved · all group triggers "+(enabled?"enabled":"disabled"));
}
$("enableGroupTriggers").onclick=()=>setGroupTriggers(true);
$("disableGroupTriggers").onclick=()=>setGroupTriggers(false);
$("policies").onchange=e=>{
  const el=e.target, group=el.dataset.group || el.dataset.fallback || el.dataset.cap;
  if(!group)return;
  const groups=structuredClone(state.groups);
  if(el.dataset.group){
    groups[group].queue=el.value;
    if(el.value==="Best effort" || groups[group].fallback===el.value)groups[group].fallback=null;
  }else if(el.dataset.fallback)groups[group].fallback=el.value || null;
  else groups[group].cap=el.checked;
  const next=groups[group];
  if(next.cap && !isLowLatency(next.queue) && (!state.groups[group].cap || next.queue!==state.groups[group].queue)){
    if(!window.confirm("Let this "+queueLabel(next.queue)+" flow group turn shaping on?\n\nWhen a flow in "+group+" is active, FlowSense can apply your shaping rates to the line. The flow keeps its "+queueLabel(next.queue)+" queue priority.")){
      el.dataset.group?el.value=state.groups[group].queue:el.checked=state.groups[group].cap;
      return;
    }
  }
  const setting=el.dataset.fallback ? "Fallback: "+(el.value?queueLabel(el.value):"Automatic") : el.dataset.group ? "Queue: "+queueLabel(el.value) : "Turns shaping on "+(el.checked?"enabled":"disabled");
  applySetting("groups",groups,group,"save-"+group,"✓ Saved · "+setting);
};
$("auto").onchange=e=>applySetting("auto",e.target.checked,"Auto-prioritization","autoSave","✓ Saved · auto-prioritize "+(e.target.checked?"on":"off"));
$("autoSkipWeb").checked=state.autoSkipWeb;
$("autoMirror").checked=state.autoMirror;
$("autoShapeOn").checked=state.autoShape!==false;
$("autoShapeOn").onchange=e=>applySetting("autoShape",e.target.checked,"Auto-prioritize shaping","autoShapeSave","✓ Saved · auto-prioritized traffic "+(e.target.checked?"turns shaping on":"is tagged only"));
document.addEventListener("click",e=>{const b=e.target.closest("[data-goto]:not(.tip-link)");if(b && window.goToControl){e.preventDefault();goToControl(b.dataset.goto);}});
$("bulkDetect").onchange=e=>{
  const enabled=e.target.checked;
  autoOffView();
  return applySetting("bulkDetect",enabled,"Detect bulk transfers","bulkSave","✓ Saved · bulk detection "+(enabled?"on":"off"));
};
const detectionChecks=["autoReassess","autoMirror","autoSkipWeb"];
// Group and exclusion switches display effective coverage while retaining the saved individual choice.
function detectorDirectChoice(input){
  return input.dataset.directChoice===undefined ? input.checked : input.dataset.directChoice==="true";
}
function detectorDeviceDraft(k){
  const selected=(suffix,type)=>[...$(k+suffix).querySelectorAll("[data-"+type+"]")].filter(detectorDirectChoice).map(el=>el.value);
  return {scope:document.querySelector('[name="'+k+'DeviceMode"]:checked')?.value || "all",
    ids:selected("DeviceChoices","group"),macs:selected("DeviceChoices","mac"),
    neverIds:selected("NeverChoices","group"),neverMacs:selected("NeverChoices","mac")};
}
let detectorHosts=[];
function renderDetectorDevices(k,{scope,ids,macs,neverIds,neverMacs}){
  const list=Object.entries(state.deviceGroups || {});
  for(const r of document.querySelectorAll('[name="'+k+'DeviceMode"]'))r.checked=r.value===scope;
  const known=new Map([...macs,...neverMacs].map(m=>[m.toLowerCase(),""]));
  for(const [,group] of list)for(const [mac,name] of Object.entries(group.members || {}))known.set(mac.toLowerCase(),name);
  for(const host of detectorHosts)if(host.mac)known.set(host.mac.toLowerCase(),[host.name,host.ip].filter(Boolean).join(" · "));
  const choice=(type,key,name,checked)=>'<label><input type="checkbox" data-'+type+' value="'+escapeText(key)+'" '+(checked?'checked':'')+'> '+escapeText(name)+'</label>';
  function renderChoices(container,groups,devices){
    const checkedMacs=new Set(devices.map(m=>m.toLowerCase()));
    container.innerHTML='<div><strong>Device groups</strong> '+(list.map(([id,d])=>choice("group",id,d.name,groups.includes(id))).join(" ") || "None")+'</div>'+
      '<div><strong>Individual devices</strong> '+([...known].map(([mac,name])=>choice("mac",mac,name||mac,checkedMacs.has(mac))).join(" ") || "None discovered")+'</div>';
  }
  renderChoices($(k+"DeviceChoices"),ids,macs);
  renderChoices($(k+"NeverChoices"),neverIds,neverMacs);
  if(k==="bulk"){
    for(const input of $("bulkDeviceChoices").querySelectorAll("[data-mac]")){
      input.closest("label").append(Object.assign(document.createElement("small"),{className:"coverage-original"}));
    }
    showBulkGroupCoverage({scope,ids,neverIds,neverMacs});
  }
  $(k+"Devices").oninput=$(k+"NeverFields").oninput=updateThresholdButtons;
}
function showBulkGroupCoverage({scope,ids,neverIds,neverMacs}){
  function membership(groupIds){
    const groupsByMac=new Map();
    for(const id of groupIds){
      const group=state.deviceGroups?.[id];
      for(const key of Object.keys(group?.members || {})){
        const mac=key.toLowerCase();
        if(!groupsByMac.has(mac))groupsByMac.set(mac,[]);
        groupsByMac.get(mac).push(group.name || id);
      }
    }
    return groupsByMac;
  }
  const included=membership(ids), excluded=membership(neverIds);
  const directExclusions=new Set(neverMacs.map(mac=>mac.toLowerCase()));
  for(const input of $("bulkDeviceChoices").querySelectorAll("[data-mac]")){
    const mac=input.value.toLowerCase();
    const groups=included.get(mac), blocked=excluded.get(mac);
    let status="";
    if(directExclusions.has(mac))status="Excluded";
    else if(blocked)status="Excluded via "+blocked.join(", ");
    else if(scope==="include" && groups)status="Included via "+groups.join(", ");
    const direct=detectorDirectChoice(input);
    const isExcluded=!!blocked || directExclusions.has(mac);
    const managed=scope==="all" || !!groups || isExcluded;
    if(managed)input.dataset.directChoice=String(direct);
    else delete input.dataset.directChoice;
    input.checked=!isExcluded && (scope==="all" || !!groups || direct);
    input.disabled=managed;
    input.closest("label").querySelector(".coverage-original").textContent=status?" ("+status+")":"";
  }
}
function detectionDraft(){
  const draft={autoDestination:$("autoDestination").value,autoFallback:$("autoFallback").value,hostnameMemory:Number($("hostnameMemory").value),bulkProtocol:$("bulkProtocol").value,bulkParallel:$("bulkParallel").checked,
    bulkConnections:$("bulkConnections").valueAsNumber,bulkMinBytes:$("bulkMinBytes").valueAsNumber,bulkEnter:$("bulkEnter").valueAsNumber,bulkRelease:$("bulkRelease").valueAsNumber,
    interactiveBytes:$("thresholdInput").valueAsNumber,bulkMbps:$("bulkInput").valueAsNumber,
    ...Object.fromEntries(detectionChecks.map(k=>[k,$(k).checked]))};
  for(const k of ["auto","bulk"]){
    const {scope,ids,macs,neverIds,neverMacs}=detectorDeviceDraft(k);
    draft[k+"NeverGroups"]=neverIds;draft[k+"NeverDevices"]=neverMacs;
    draft[k+"Scope"]=scope;draft[k+"DeviceGroups"]=ids;draft[k+"Devices"]=macs;
    draft[k+"SkipVpn"]=$(k+"SkipVpn").checked;draft[k+"Exclude"]=$(k+"Exclude").value.trim();
  }
  return draft;
}
let detectionSaving=false, detectionSaveError="";
function showAutoRouting(){
  for(const id of ["autoFallback","autoReassess"]){
    const control=$(id);
    const row=control.closest(".afq-row") || control.closest("label");
    if(row)row.hidden=$("autoDestination").value!=="automatic";
  }
}
function updateThresholdButtons(){
  showAutoRouting();
  autoOffView();
  const draft=detectionDraft(),saved={...state};
  let invalid=false;
  for(const k of ["auto","bulk"]){
    const {scope,ids,macs,neverIds,neverMacs,skipVpn,exclude}=detectorSettings(k);
    saved[k+"NeverGroups"]=neverIds;saved[k+"NeverDevices"]=neverMacs.map(m=>m.toLowerCase());
    const count=draft[k+"NeverGroups"].length+draft[k+"NeverDevices"].length;
    $(k+"NeverCount").textContent=count?count+" selected":"None selected";
    saved[k+"Scope"]=scope;saved[k+"DeviceGroups"]=ids;saved[k+"Devices"]=macs.map(m=>m.toLowerCase());saved[k+"SkipVpn"]=skipVpn;saved[k+"Exclude"]=exclude;
    const error=parseExclusions(draft[k+"Exclude"]).error || "";
    $(k==="auto"?"excludeError":"bulkExcludeError").textContent=error;
    invalid ||= !!error;
    for(const el of $(k+"DeviceChoices").querySelectorAll("input"))el.disabled=draft[k+"Scope"]==="all";
    if(k==="bulk")showBulkGroupCoverage(detectorDeviceDraft(k));
    $(k+"DeviceWarn").hidden=!autoNoDevices(detectorDeviceDraft(k));
  }
  const changes=Object.keys(draft).filter(k=>Array.isArray(draft[k])?JSON.stringify([...saved[k]].sort())!==JSON.stringify([...draft[k]].sort()):saved[k]!==draft[k]);
  const dirty=changes.length>0;
  for(const k of ["auto","bulk"]){
    const diff=keys=>keys.some(s=>changes.includes(k+s));
    $(k+"ScopeButton")?.toggleAttribute("data-pending-edit",diff(["Scope","DeviceGroups","Devices"]));
    $(k+"ExcludeButton")?.toggleAttribute("data-pending-edit",diff(["NeverGroups","NeverDevices","Exclude"]));
  }
  $("applyThreshold").disabled=detectionSaving || (!dirty && !detectionSaveError) || invalid || !$("thresholdInput").validity.valid || !$("bulkInput").validity.valid || ["bulkConnections","bulkMinBytes","bulkEnter","bulkRelease"].some(k=>!$(k).validity.valid);
  $("discardDetection").disabled=detectionSaving || !dirty;
  if(!detectionSaving && (dirty || detectionSaveError))$("thresholdSave").textContent=detectionSaveError || "Unapplied detection changes.";
  $("vpnNote").textContent=draft.autoSkipVpn?"VPN tunnels are skipped during Low latency detection.":"VPN tunnels can qualify for Low latency.";
}
function loadDetection(){
  $("autoDestination").value=state.autoDestination;
  $("autoFallback").value=state.autoFallback;
  $("hostnameMemory").value=String(state.hostnameMemory ?? 15);
  $("bulkProtocol").value=state.bulkProtocol;$("bulkParallel").checked=state.bulkParallel;
  $("bulkConnections").value=state.bulkConnections;
  $("bulkMinBytes").value=state.bulkMinBytes;
  $("bulkEnter").value=state.bulkEnter;
  $("bulkRelease").value=state.bulkRelease;
  $("thresholdInput").value=state.interactiveBytes;$("bulkInput").value=state.bulkMbps;
  for(const k of detectionChecks)$(k).checked=state[k]!==false;
  for(const k of ["auto","bulk"]){
    const settings=detectorSettings(k);
    renderDetectorDevices(k,settings);$(k+"SkipVpn").checked=settings.skipVpn;$(k+"Exclude").value=settings.exclude;
  }
  updateThresholdButtons();
}
for(const id of ["autoDestination","autoFallback","hostnameMemory","bulkProtocol","bulkParallel","bulkConnections","bulkMinBytes","bulkEnter","bulkRelease",...detectionChecks,"thresholdInput","bulkInput","autoExclude","bulkExclude","autoSkipVpn","bulkSkipVpn"])$(id).oninput=updateThresholdButtons;
$("discardDetection").onclick=()=>{loadDetection();$("thresholdSave").textContent=detectionSaveError || "Changes discarded.";};
$("resetThreshold").onclick=()=>{
  $("thresholdInput").value=qosifyDefaultBytes;
  $("autoMirror").checked=$("autoSkipWeb").checked=true;
  updateThresholdButtons();
};
$("resetBulk").onclick=()=>{$("bulkInput").value=AUTO_DEFAULTS.mbps;updateThresholdButtons();};
$("applyThreshold").onclick=async()=>{
  if(detectionSaving || $("applyThreshold").disabled)return;
  const changes=detectionDraft();
  detectionSaving=true;
  const card=$("applyThreshold").closest("details") || $("applyThreshold").closest("article");
  card.inert=true;updateThresholdButtons();$("thresholdSave").textContent="Saving…";
  try{
    const next={...state,...changes};
    localStorage.setItem("anyflow-demo-v1",JSON.stringify(next));
    Object.assign(state,changes);refreshDetectorExclusions();
    if(AFQ.router)await window.waitForPolicySave();
    detectionSaveError="";
    $("thresholdSave").textContent=AFQ.router?"✓ Applied to router":"✓ Saved detection settings";
    refreshPolicies();
  }catch(err){detectionSaveError="Save unconfirmed. "+err.message+" Retry Apply.";}
  finally{detectionSaving=false;card.inert=false;updateThresholdButtons();}
};
loadDetection();
for(const k of ["auto","bulk"])$(k+"Advanced").addEventListener("toggle",async e=>{
  if(!e.target.open)return;
  try{
    const res=await fetch("http://127.0.0.1:8798/config",{signal:AbortSignal.timeout(8000)});
    const cfg=await res.json();
    if(Array.isArray(cfg.devices)){
      detectorHosts=cfg.devices;
      for(const detector of ["auto","bulk"])renderDetectorDevices(detector,detectorDeviceDraft(detector));
      updateThresholdButtons();
    }
  }catch{}
});
const rateTips={
  min:"Lowest shaping rate the adaptive controller may use for this direction.",
  base:"During light traffic, the controller moves the limit toward Base. With heavy traffic and low delay it can raise the limit toward Maximum. When it detects excess delay it can lower the limit toward Minimum.",
  max:"Highest shaping rate the adaptive controller may use for this direction."
};
// Former "i" popups: now the same opaque hint bubble as every "?" (connection-stats.js tooltip).
function infoTip(id,label,description){
  return '<span class="tip float-tip" tabindex="0" role="note" id="'+id+'" aria-label="About '+escapeText(label)+'" data-tip="'+escapeText(description)+'">?</span>';
}
$("multiQueue").parentElement.insertAdjacentHTML("afterend",infoTip("mqHelp","multi-queue CAKE","Request cake_mq to distribute shaping across transmit queues. Each direction can fall back to ordinary CAKE. The router reports the scheduler and queue count it actually uses below."));
$("auto").parentElement.insertAdjacentHTML("afterend",infoTip("autoHelp","interactive flows","Looks for game- and call-like patterns in two-way UDP traffic. [[Flow groups|policies]] take priority when a saved flow matches."));
for(const [dir,title] of Object.entries(directions)){
  const panel=document.createElement("fieldset");
  panel.innerHTML='<legend>'+title+'</legend><label><input type="checkbox" id="'+dir+'Adjust"> Adjust '+title.toLowerCase()+' rate</label><div class="connection-filters">'+
    Object.entries({min:"Minimum",base:"Base (low-traffic shaping rate)",max:"Maximum"}).map(([bound,label])=>
      '<div class="rate-field"><label for="'+dir+bound+'">'+label+' (kbit/s)</label> '+infoTip(dir+bound+"Help",title+" "+bound,rateTips[bound])+'<input type="number" min="1" step="1" required aria-describedby="'+dir+bound+'Help" id="'+dir+bound+'"></div>').join("")+'</div>';
  $("adaptiveDirections").append(panel);
}
const bounds=["min","base","max"];
// Rate control as two described options instead of a dropdown, so both can be read before picking one. The hidden
// #rateMode select stays the source the rest of the editor reads; nothing is saved until Apply shaping changes.
function syncRatePick(){ for(const r of document.querySelectorAll('input[name="rateModePick"]'))r.checked=r.value===$("rateMode").value; }
for(const r of document.querySelectorAll('input[name="rateModePick"]'))r.addEventListener("change",()=>{
  if(!r.checked)return;
  if(r.value==="adaptive" && !$("downAdjust").checked && !$("upAdjust").checked){
    $("downAdjust").checked=true;
    $("upAdjust").checked=true;
  }
  $("rateMode").value=r.value;
  $("rateMode").dispatchEvent(new Event("change",{bubbles:true}));
  $("rateMode").dispatchEvent(new Event("input",{bubbles:true}));
});
const ENGINE_NAMES={cake:"CAKE",light:"fq_codel (light)",hybrid:"Hybrid (HFSC + CAKE + fq_codel)",custom:"Custom"};
const LANE_FIELDS={gameDown:"gameDown",gameUp:"gameUp",voiceDown:"voiceDown",voiceUp:"voiceUp"};
// 0.9.64.72: nothing ticked keeps the saved engine (never falls back to CAKE, which Apply would then send to the router).
function laneSettings(g, lanes){
  const settings={lane_advisor:g.lane_advisor===true, lane_adaptive:g.lane_adaptive===true, lane_adaptive_game:g.lane_adaptive_game!==false,
    lane_adaptive_voice:g.lane_adaptive_voice!==false, lane_padding:g.lane_padding??25, lane_hold:g.lane_hold??60};
  for(const lane of ["game","voice"])for(const dir of ["down","up"]){
    const key="lane_max_"+lane+"_"+dir, base=lanes[lane+(dir==="up"?"Up":"Down")];
    settings[key]=g[key]??Math.min(10000000,2*base);
  }
  return settings;
}
function laneSettingsError(settings, lanes, on={}){
  if(!Number.isInteger(settings.lane_padding) || settings.lane_padding<0 || settings.lane_padding>100)
    return "Lane padding must be a whole percentage from 0 to 100.";
  if(![15,30,60,120].includes(settings.lane_hold))return "Choose a lane hold of 15, 30, 60 or 120 seconds.";
  for(const lane of ["game","voice"])for(const dir of ["down","up"]){
    const value=settings["lane_max_"+lane+"_"+dir], base=lanes[lane+(dir==="up"?"Up":"Down")];
    const label=(lane==="game"?"Games":"Voice")+" "+dir+"load";
    if(!Number.isSafeInteger(value) || value<100 || value>10000000)return label+" maximum must be between 0.1 and 10000 Mbps.";
    if(on[lane]!==false && settings.lane_adaptive && settings["lane_adaptive_"+lane] && value<base)return label+" maximum must be at least the saved baseline.";
  }
  return "";
}
function advisorMatches(config, wan, checkBaselines){
  if(!config || !window.afqAdvisorInterfaces)return false;
  const expected={...window.afqAdvisorInterfaces, engine:wan.engine, custom_sched:wan.custom?.sched || "hfsc",
    custom_on_game:wan.custom?.on?.game!==false, custom_on_voice:wan.custom?.on?.voice!==false,
    lane_padding:wan.laneSettings.lane_padding, lane_hold:wan.laneSettings.lane_hold};
  for(const dir of ["down","up"]){
    const rate=wan[dir+"Kbps"], adaptive=wan.adaptive?.[dir];
    const adjusted=wan.mode==="adaptive" && adaptive?.enabled;
    const implicit=adaptive?.min===window.afqAdvisorImplicitMinimum?.[dir];
    const minimum=implicit || !adaptive?.min?Math.floor(rate/2):adaptive.min;
    expected["budget_"+dir]=Math.floor((adjusted?Math.min(rate,minimum):rate)/2);
    expected["rate_"+dir]=rate;
    expected["shape_"+dir]=wan["shape_"+dir]!==false;
    for(const lane of ["game","voice"]){
      const max="lane_max_"+lane+"_"+dir;
      expected[max]=wan.laneSettings[max];
      if(checkBaselines)expected[lane+"_"+dir]=wan.lanes[lane+(dir==="up"?"Up":"Down")];
    }
  }
  return Object.entries(expected).every(([key,value])=>config[key]===value);
}
function renderLaneAdvisor(){
  const panel=$("laneAdvisor");
  panel.hidden=$("adaptiveLaneSettings").hidden || !window.afqAdvisorInterfaces;
  for(const host of document.querySelectorAll(".advisor-field > span"))host.hidden=panel.hidden || !state.wan.laneSettings.lane_advisor || !$("lane_advisor").checked;
  if(panel.hidden)return;
  const saved=state.wan, report=window.AFQ_STATUS?.hfsc_advisor;
  const enabled=saved.laneSettings.lane_advisor, current=$("lane_advisor").checked;
  const body=$("advisorRows"), summary=$("advisorSummary");
  const received=window.AFQ_STATUS_AT, elapsed=(Date.now()-received)/1000;
  const now=window.AFQ_STATUS?.time>0?window.AFQ_STATUS.time+elapsed:Date.now()/1000;
  const age=Math.floor(now-(report?.generated_at ?? report?.time)), present=report?.version===1 && report.streams && Number.isFinite(age);
  const recent=elapsed>=0 && elapsed<15 && age>=0 && age<=2*60*60;
  const status=window.AFQ_STATUS;
  const paused=status?.enabled===false || status?.configured?.when==="mark" ||
    (status?.configured?.mode && status.configured.mode!=="active") || status?.conflict?.length ||
    $("rules").classList.contains("qos-off");
  const usable=enabled && current && present && !paused;
  const pending=usable?readWanEditor():null;
  const matches=usable && advisorMatches(report.config,saved,true) && advisorMatches(report.config,pending,false);
  const ageText=age<60?"less than a minute ago":Math.floor(age/60)+" min ago";
  summary.textContent=!enabled?(current?"Save to start collecting lane history.":"Collection is off.") :
    !current?"Save to stop collecting lane history.":paused?
    "Collection paused. Active QoS and AnyFlowQoS shaping are required.":!present?"Waiting for the first lane report.":
    "Last report "+(age<0?"has a future timestamp":ageText)+". "+
    (!recent?"Waiting for a fresh report.":!matches?"Settings differ from this report. Save or discard pending changes and wait for an updated report.":"");
  // Keep focus on the same button during status polls and ordinary edits.
  const lock=$("rules").classList.contains("qos-off");
  const signature=JSON.stringify([usable?report:null,!!recent,!!matches,lock]);
  if(body.dataset.rendered===signature)return;
  body.dataset.rendered=signature;body.replaceChildren();
  for(const field of Object.keys(LANE_FIELDS)){
    const stream=usable && report.streams[field.replace(/(Up|Down)$/,d=>"_"+d.toLowerCase())];
    const label=$(field).getAttribute("aria-label").replace(" in Mbps","");
    for(const button of $(field+"Advice").children){
      const value=stream?.[button.dataset.advisorRate];
      const valid=stream?.enabled && stream.active_seconds>=300 && Number.isSafeInteger(value) && value>=100 && value<=10000000;
      button.disabled=!valid || lock || !matches || !recent;
      const action="Recommend "+button.textContent.toLowerCase()+" rate for "+label;
      button.title=valid ? action+" · "+value/1000+" Mbps" : action+" · "+(usable?"Recommendation unavailable. See How rates are calculated.":summary.textContent);
      button.setAttribute("aria-label",button.title);
      button.onclick=()=>{
        renderLaneAdvisor();
        if(button.disabled || button.closest("[hidden]"))return;
        $(field).value=value/1000;
        $(field).dispatchEvent(new Event("input",{bubbles:true}));
        $(field).focus();
      };
    }
  }
  if(!usable)return;
  function node(tag,value){const n=document.createElement(tag);n.textContent=value;return n;}
  function duration(seconds){
    const minutes=Math.round(seconds/60);
    return minutes<60?minutes+" min":(minutes/60).toFixed(1)+" h";
  }
  for(const [lane,label] of [["game","Games"],["voice","Voice"]])for(const [dir,title] of [["down","download"],["up","upload"]]){
    const stream=report.streams[lane+"_"+dir], row=node("div",""), labelText=label+" "+title;
    row.className="advisor-row";
    row.append(node("strong",labelText));
    body.append(row);
    if(!stream || !stream.enabled){row.append(node("small",stream?"Lane or direction disabled.":"No samples."));continue;}
    row.append(node("small",duration(stream.active_seconds)+" in active 30-second windows / "+duration(stream.observed_seconds)+" observed · "+
      stream.pressure_windows+" windows under pressure ("+stream.drop_windows+" with drops, "+stream.backlog_windows+" with backlog)."));
    const peaks=[];
    if(Number.isSafeInteger(stream.peak_sustained_kbps))peaks.push("Peak sustained traffic "+stream.peak_sustained_kbps/1000+" Mbps");
    if(Number.isSafeInteger(stream.peak_rt_kbps))peaks.push("Highest guarantee "+stream.peak_rt_kbps/1000+" Mbps");
    if(peaks.length)row.append(node("small",peaks.join(" · ")+"."));
    if(stream.active_seconds<300){
      row.append(node("small","Waiting for 10 active sample windows."));continue;
    }
    const field=lane+(dir==="up"?"Up":"Down");
    row.append(node("small",(stream.observed_seconds<604800?"Provisional · ":"")+"Saved baseline "+saved.lanes[field]/1000+" Mbps"+
      (Number.isSafeInteger(stream.cap_kbps)?" · Adaptive maximum "+stream.cap_kbps/1000+" Mbps":"")+"."));
    if(Number.isSafeInteger(stream.adaptive_kbps))row.append(node("small","Adaptive estimate · "+stream.activations+" activations · "+stream.covered_pct+"% of active windows covered."));
    if(stream.limited)row.append(node("small","A lane maximum or the shared shaping budget limits this estimate."));
    if(!Number.isSafeInteger(stream.static_kbps) || !Number.isSafeInteger(stream.adaptive_kbps))
      row.append(node("small","A recommendation is unavailable within the current budget."));
  }
}

document.addEventListener("qosswitchchange",renderLaneAdvisor);
document.addEventListener("routerstatus",renderLaneAdvisor);
function renderEffectiveLaneRates(){
  renderLaneAdvisor();
  const el=$("effectiveLaneRates");
  if(!el || $("adaptiveLaneSettings").hidden)return;
  const current=window.AFQ_STATUS?.lane_rates, fresh=Date.now()-window.AFQ_STATUS_AT<15000;
  const describe=(key,label)=>{
    const p=fresh && current?.[key];
    return label+" "+(p?"Games "+(p.game/1000)+" / Voice "+(p.voice/1000)+" Mbps":"unavailable");
  };
  el.textContent=AFQ.live?"Effective rates · "+describe("down","Download")+ " · "+describe("up","Upload"):"";
}
function pickedEngine(){ return document.querySelector('input[name="enginePick"]:checked')?.value || state.wan.engine || "cake"; }
for(const r of document.querySelectorAll('input[name="enginePick"]'))r.addEventListener("change",()=>$("wanEditor").oninput());
// Multi-queue CAKE needs the CAKE engine. Adaptive rate works with every engine (0.9.64.76): on Light, Hybrid and Custom
// the router moves the tree's total instead of a root CAKE's bandwidth.
function showEngineFields(){
  const engine=pickedEngine(), cake=engine==="cake";
  $("hybridLanes").hidden=engine!=="hybrid" && engine!=="custom";
  const savedHfsc=state.wan.engine==="hybrid" || (state.wan.engine==="custom" && state.wan.custom?.sched!=="htb");
  $("adaptiveLaneSettings").hidden=!savedHfsc || !(engine==="hybrid" || (engine==="custom" && ($("cqSched")?.value || state.wan.custom?.sched || "hfsc")==="hfsc"));
  $("adaptiveLaneOptions").hidden=!$("lane_adaptive").checked;
  renderEffectiveLaneRates();
  renderLaneGroups();
  // 0.9.64.97: which queue each lane uses with the picked engine (Custom lists its own per lane in its panel).
  let qmap=$("engineQueues");
  if(!qmap && $("engineChoice")){qmap=document.createElement("p");qmap.id="engineQueues";qmap.className="hint engine-queues";$("engineChoice").append(qmap);}
  if(qmap){
    const L=q=>typeof queueLabel==="function"?queueLabel(q):q;
    const MAPS={
      cake:"Queues: one CAKE shaper. "+L("Gaming")+" and "+L("Voice")+" share CAKE's Voice tin; Video, Best effort and "+"Downloads (Bulk)"+" get their own tins.",
      light:"Queues: HTB with three classes, each with fq_codel: Low latency ("+L("Gaming")+" and "+L("Voice")+" together) · Normal (Video and Best effort) · Downloads (Bulk).",
      hybrid:"Queues: HFSC lanes. "+L("Gaming")+": fq_codel · "+L("Voice")+": fq_codel · Video: CAKE · Best effort: CAKE · "+"Downloads (Bulk)"+": fq_codel."};
    // 0.9.64.98: Custom too, from its own picks.
    const ce=engine==="custom"?window.AFQ_CUSTOM_ENGINE?.value?.():null;
    if(ce?.q){
      const n=k=>({fq_codel:"fq_codel",cake:"CAKE",fifo:"FIFO"})[ce.q[k]] || ce.q[k] || "?";
      const descriptions=Object.entries({game:L("Gaming"),voice:L("Voice"),video:"Video",buffer:"Buffered video",be:"Best effort",bulk:"Downloads (Bulk)"}).map(([k,label])=>{
        const off=k==="buffer"?ce.on?.buffer!==true:ce.on?.[k]===false;
        return label+": "+(off?"uses "+(k==="buffer" && ce.on?.video!==false?"Video":"Best effort"):n(k));
      });
      MAPS.custom="Queues: "+String(ce.sched || "hfsc").toUpperCase()+" lanes. "+descriptions.join(" · ")+".";
    }
    qmap.textContent=MAPS[engine] || "";
    qmap.hidden=!MAPS[engine];
  }
  const fixed=document.querySelector('input[name="rateModePick"][value="fixed"]')?.closest("label")?.querySelector("strong");
  if(fixed)fixed.textContent=cake?"Fixed CAKE":"Fixed rate";
  const adaptiveName=document.querySelector('input[name="rateModePick"][value="adaptive"]')?.closest("label")?.querySelector("strong");
  if(adaptiveName)adaptiveName.textContent=cake?"Adaptive CAKE":"Adaptive rate";
  // 0.9.64.77: any other engine greys Multi-queue out and shows it off (it would do nothing there). A tick is remembered
  // and comes back if CAKE is picked again before Apply.
  const mqBox=$("multiQueue");
  if(!cake){
    if(mqBox.checked){mqBox.dataset.mqWas="1";mqBox.checked=false;}
    mqBox.disabled=true;mqBox.title="Multi-queue works with the CAKE engine only.";
  }else if(mqBox.title){
    mqBox.title="";if(!mqBox.dataset.qosOff)mqBox.disabled=false;
    if(mqBox.dataset.mqWas){mqBox.checked=true;delete mqBox.dataset.mqWas;}
  }
  if(mqBox.parentElement)mqBox.parentElement.style.opacity=cake?"":".5";
}
function showWanFields(){
  const adaptive=$("rateMode").value==="adaptive";
  for(const dir of ["down","up"]){const on=$("shape_"+dir).checked;$(dir+"Kbps").disabled=!on;$(dir+"Kbps").title=on?"":"Not shaped: this direction is uncapped. The rate is kept for when you tick it again.";}
  $("adaptiveSettings").hidden=!adaptive;
  // cake-autorate changes one root CAKE per interface, so it cannot drive multi-queue CAKE.
  const mq=$("multiQueue").checked, pick=document.querySelector('input[name="rateModePick"][value="adaptive"]');
  if(pick){pick.disabled=mq && !adaptive;pick.closest("label").title=pick.disabled?"Turn off Multi-queue CAKE to use Adaptive CAKE.":"";}
  showEngineFields();
  $("downLabel").hidden=adaptive;
  $("upLabel").hidden=adaptive;
  $("rateHelp").textContent=adaptive
    ? (pickedEngine()==="cake"
      ? "Adaptive CAKE runs cake-autorate while shaping is on: it starts each adjusted direction at Base and moves between Minimum and Maximum from measured delay. If it stops working, AnyFlowQoS goes back to your fixed rates. Adaptive CAKE adjusts limits using measured load and delay. It suits links with variable capacity. On stable fiber, a well-tuned fixed limit may work just as well. CAKE still manages queues and shares bandwidth among flows."
      : "Adaptive rate runs cake-autorate while shaping is on: it starts each adjusted direction at Base and moves the "+ENGINE_NAMES[pickedEngine()]+" engine's total limit between Minimum and Maximum from measured delay. The lanes inside are sized for Minimum and share whatever is above it. If it stops working, AnyFlowQoS goes back to your fixed rates."+(pickedEngine()==="light"?"":" Minimum must be at least twice the two low latency lanes combined."))
    : pickedEngine()!=="cake"
    ? "Fixed rate: the "+ENGINE_NAMES[pickedEngine()]+" engine shapes to the limits below. Start around 90 to 95% of a speed you reach in each direction. Enter 900000 kbit/s for 900 Mbps."
    : "Fixed CAKE keeps your configured limits while managing queues and sharing bandwidth among flows. Start here for stable connections such as fiber. Enter 900000 kbit/s for 900 Mbps.";
  document.dispatchEvent(new Event("waneditorchange"));
  for(const dir of Object.keys(directions)){
    for(const bound of bounds) $(dir+bound).disabled=!$(dir+"Adjust").checked;
  }
  $("ratePreview").textContent=Object.entries(directions).map(([dir,label])=>{
    const adjusting=adaptive && $(dir+"Adjust").checked;
    const rate=$(dir+(adjusting?"max":"Kbps")).valueAsNumber;
    const formatted=rate>=1000000 ? rate/1000000+" Gbps" : rate/1000+" Mbps";
    return label+(adjusting?" maximum":" limit")+" "+(rate>0?formatted:"—");
  }).join(" · ");
}
function loadWanEditor(){
  showLaneError("");
  const wan=state.wan;
  $("rateMode").value=wan.mode;
  syncRatePick();
  $("shapeWhen").value=wan.markOnly?"mark":wan.always?"always":"needed";
  ensureHoldOption(wan.holdSeconds ?? 120);
  $("shapeHold").value=String(wan.holdSeconds ?? 120);
  syncWhenSeg();
  $("multiQueue").checked=wan.multiQueue;delete $("multiQueue").dataset.mqWas;
  for(const r of document.querySelectorAll('input[name="enginePick"]'))r.checked=r.value===(wan.engine || "cake");
  window.AFQ_CUSTOM_ENGINE?.load(wan.custom);
  document.getElementById("lcEngine")?.syncChoice?.();
  for(const [key,value] of Object.entries(wan.laneSettings)){
    if(typeof value==="boolean")$(key).checked=value;
    else $(key).value=key.startsWith("lane_max_")?value/1000:value;
  }
  for(const [key,id] of Object.entries(LANE_FIELDS))$(id).value=(wan.lanes?.[key] ?? 10000)/1000;
  for(const dir of Object.keys(directions)){
    $(dir+"Kbps").value=wan[dir+"Kbps"];
    $(dir+"Adjust").checked=wan.adaptive[dir].enabled;
    for(const bound of bounds) $(dir+bound).value=wan.adaptive[dir][bound];
  }
  // Per-direction shaping and link-layer compensation (router: shape_down/up, framing, overhead, mpu, ack_filter, rtt).
  $("shape_down").checked=wan.shape_down!==false;$("shape_up").checked=wan.shape_up!==false;
  $("framing").value=wan.framing || "noatm";$("overhead").value=wan.overhead ?? 44;$("mpu").value=wan.mpu ?? 84;
  $("ack_filter").value=wan.ack_filter===true?"on":"off";$("rtt").value=wan.rtt || "internet";
  syncLinkProfile();
  showWanFields();
  $("applyWan").disabled=$("discardWan").disabled=true;
}
// Connection profiles fill framing, overhead and minimum packet size; "Current settings (custom)" keeps what is there.
// Fiber: Ethernet framing plus VLAN headroom, slightly conservative (44 B); with PPPoE 8 B more (50 B).
// Cable: DOCSIS shapers count from the Ethernet frame (18 B, minimum 64 B), like CAKE's "docsis" keyword.
const LINK_PROFILES={fiber:["noatm",44,84],fiberPppoe:["noatm",50,84],docsis:["noatm",18,64],ethernet:["noatm",38,84],vlan:["noatm",42,84],pppoePtm:["ptm",30,0],pppoeAtm:["atm",40,0]};
function syncLinkProfile(){
  const cur=[$("framing").value,$("overhead").valueAsNumber,$("mpu").valueAsNumber];
  $("linkProfile").value=Object.entries(LINK_PROFILES).find(([,p])=>p.every((v,i)=>v===cur[i]))?.[0] || "custom";
}
$("linkProfile").onchange=()=>{
  const p=LINK_PROFILES[$("linkProfile").value];
  if(p){[$("framing").value,$("overhead").value,$("mpu").value]=p;}
  $("wanEditor").oninput();
};
for(const id of ["framing","overhead","mpu"])$(id).addEventListener("input",syncLinkProfile);
// Advanced shaping settings: back to the install defaults (wanDefaults). Like every field here, nothing is saved until Apply.
$("advDefaults").onclick=()=>{
  $("framing").value=wanDefaults.framing;$("overhead").value=wanDefaults.overhead;$("mpu").value=wanDefaults.mpu;
  $("ack_filter").value=wanDefaults.ack_filter?"on":"off";$("rtt").value=wanDefaults.rtt;
  syncLinkProfile();
  $("wanEditor").oninput();
};
function readWanEditor(){
  const next=structuredClone(state.wan);
  next.mode=$("rateMode").value;
  next.multiQueue=$("multiQueue").checked;
  next.engine=pickedEngine();
  // Custom engine choices come from custom-engine.js (scheduler and per-lane queues).
  if(next.engine==="custom" && window.AFQ_CUSTOM_ENGINE)next.custom=AFQ_CUSTOM_ENGINE.value();
  for(const [key,value] of Object.entries(next.laneSettings)){
    const input=$(key);
    next.laneSettings[key]=typeof value==="boolean"?input.checked:key.startsWith("lane_max_")?Math.round(input.valueAsNumber*1000):input.value===""?NaN:Number(input.value);
  }
  next.lanes={...(next.lanes || {})};
  for(const [key,id] of Object.entries(LANE_FIELDS)){const v=$(id).valueAsNumber;next.lanes[key]=Number.isFinite(v)?Math.round(v*1000):NaN;}
  for(const dir of Object.keys(directions)){
    next[dir+"Kbps"]=$(dir+"Kbps").valueAsNumber;
    next.adaptive[dir].enabled=$(dir+"Adjust").checked;
    for(const bound of bounds) next.adaptive[dir][bound]=$(dir+bound).valueAsNumber;
  }
  next.shape_down=$("shape_down").checked;next.shape_up=$("shape_up").checked;
  next.framing=$("framing").value;next.overhead=$("overhead").valueAsNumber;next.mpu=$("mpu").valueAsNumber;
  next.ack_filter=$("ack_filter").value==="on";next.rtt=$("rtt").value;
  return next;
}
// Line speed is a reference only (speed test result), saved on its own with a visible confirmation.
function lineFieldKbps(id){const v=$(id).valueAsNumber;return Number.isFinite(v) && v>0?Math.round(v*1000):null;}
function loadLineSpeed(){
  for(const [id,key] of [["lineDown","lineDownKbps"],["lineUp","lineUpKbps"]])$(id).value=state.wan[key]?state.wan[key]/1000:"";
  syncLineSpeed();
}
function syncLineSpeed(){
  const bad=["lineDown","lineUp"].some(id=>$(id).value!=="" && !(lineFieldKbps(id)>0));
  const dirty=lineFieldKbps("lineDown")!==(state.wan.lineDownKbps || null) || lineFieldKbps("lineUp")!==(state.wan.lineUpKbps || null);
  $("saveLine").disabled=bad || !dirty;
  $("saveLine").toggleAttribute("data-invalid",bad);
  if(bad)$("lineSave").textContent="Enter a positive number in Mbps, or leave it empty.";
  else if(dirty)$("lineSave").textContent="Not saved yet.";
  else if($("lineSave").textContent==="Not saved yet." || $("lineSave").textContent.startsWith("Enter"))$("lineSave").textContent="";
}
$("lineForm").oninput=e=>{e.stopPropagation();syncLineSpeed();};
$("lineForm").onsubmit=async e=>{
  e.preventDefault();
  const next={...state.wan,lineDownKbps:lineFieldKbps("lineDown"),lineUpKbps:lineFieldKbps("lineUp")};
  const fmt=k=>k?k/1000+" Mbps":"not set";
  await applySetting("wan",next,"Line speed","lineSave","✓ Saved · ↓ "+fmt(next.lineDownKbps)+" / ↑ "+fmt(next.lineUpKbps));
  syncLineSpeed();
};
loadLineSpeed();
// 0.9.64.75: a Hold the router has that is not one of the list's choices (set by hand or by a backup) is shown as it is,
// instead of an empty list.
function ensureHoldOption(seconds){
  const sel=$("shapeHold"), v=String(seconds);
  if(!Number.isInteger(+seconds) || [...sel.options].some(o=>o.value===v))return;
  sel.add(new Option(seconds+" seconds",v),[...sel.options].find(x=>+x.value>+seconds) || null);
}
// 0.9.64.75: the router's own settings were adopted at page load (router-marking.js): show them in every control.
window.afqShowAdoptedSettings=changed=>{
  refreshDetectorExclusions();
  if($("discardWan").disabled){
    ensureHoldOption(state.wan.holdSeconds ?? 120);
    $("shapeWhen").value=state.wan.markOnly?"mark":state.wan.always?"always":"needed";
    $("shapeHold").value=String(state.wan.holdSeconds ?? 120);
    syncWhenSeg();
  }
  if($("discardDetection").disabled)loadDetection();
  refreshPolicies();
};
// When to shape: three buttons, saved as soon as one is picked (Hold too). Rates keep Apply / Discard.
function syncWhenSeg(){
  const v=$("shapeWhen").value;
  for(const b of $("whenSeg").querySelectorAll("button"))b.setAttribute("aria-checked",String(b.dataset.when===v));
  $("shapeHold").disabled=v!=="needed";
  $("holdLabel").title=v!=="needed"?"This timer applies when FlowSense is selected":"";
}
async function saveWhen(){
  const v=$("shapeWhen").value, next={...state.wan,always:v==="always",markOnly:v==="mark",holdSeconds:Number($("shapeHold").value)};
  syncWhenSeg();
  const label={needed:"FlowSense",always:"Always",mark:"Tag traffic only"}[v];
  const duration=$("shapeHold").selectedOptions[0]?.textContent;
  const timing=next.holdSeconds===0?"Shaping stops when the last trigger ends.":"Shaping stays on for "+duration+" after the last trigger ends.";
  await applySetting("wan",next,"When to shape","whenSave","✓ Saved · "+label+(v==="needed"?" · "+timing:""));
}
$("whenSeg").onclick=e=>{
  const b=e.target.closest("button[data-when]");
  if(!b || b.dataset.when===$("shapeWhen").value)return;
  $("shapeWhen").value=b.dataset.when;saveWhen();
};
$("shapeHold").onchange=()=>saveWhen();
function laneInputError(next){
  if(next.mode==="adaptive" && !["down","up"].some(d=>next["shape_"+d]!==false && next.adaptive[d].enabled))
    return "Turn on Adjust for a shaped direction under Adaptive range, or choose Fixed.";
  if(next.engine!=="hybrid" && next.engine!=="custom")return "";
  for(const id of Object.keys(LANE_FIELDS)){
    const field=$(id), label=(id.startsWith("game")?"Gaming":"Voice")+(id.endsWith("Down")?" download":" upload");
    if(!Number.isFinite(field.valueAsNumber) || field.validity.rangeUnderflow)return label+" must be at least 0.1 Mbps.";
    if(field.validity.rangeOverflow)return label+" must be at most 10,000 Mbps.";
    if(field.validity.stepMismatch)return label+" supports up to three decimal places in Mbps.";
  }
  if(next.engine==="hybrid" || (next.engine==="custom" && next.custom?.sched==="hfsc")){
    const error=laneSettingsError(next.laneSettings,next.lanes,next.engine==="custom"?next.custom?.on:undefined);
    if(error)return error;
  }
  if(next.engine==="hybrid" || next.engine==="custom"){
    for(const [dir,title] of Object.entries(directions)){
      const key=dir==="down"?"Down":"Up", game=next.lanes["game"+key], voice=next.lanes["voice"+key];
      
      const on=next.engine==="custom"?next.custom?.on:{};
      const total=(on?.game===false?0:game)+(on?.voice===false?0:voice);
      if(total>next[dir+"Kbps"]/2)return title+": The two low latency rates combined ("+formatRate(total)+") must be at most half the "+formatRate(next[dir+"Kbps"])+" shaping rate.";
      const ar=next.adaptive[dir];
      if(next.mode==="adaptive" && ar.enabled && total>ar.min/2)return title+": The two low latency rates combined ("+formatRate(total)+") must be at most half the adaptive Minimum ("+formatRate(ar.min)+"). Raise Minimum to "+formatRate(total*2)+" or more, or make the lanes smaller.";
    }
  }
  return "";
}
function showLaneError(message){
  const el=$("laneError");
  el.textContent=message;el.hidden=!message;
}
$("wanEditor").oninput=()=>{
  delete $("wanSave").dataset.phase;
  showWanFields();
  const next=readWanEditor(),dirty=JSON.stringify(next)!==JSON.stringify(state.wan);
  const error=dirty?laneInputError(next):"";
  showLaneError(error);
  $("discardWan").disabled=!dirty;
  $("applyWan").disabled=!dirty || !!error;
  $("wanSave").textContent=error || (dirty?"Unapplied WAN changes.":"No pending WAN changes.");
};
$("applyWan").onclick=()=>{
  const next=readWanEditor();
  const validRate=value=>Number.isSafeInteger(value) && value>0;
  for(const [dir,title] of Object.entries(directions)){
    if(!validRate(next[dir+"Kbps"])){
      $("wanSave").textContent=title+" fixed rate must be a positive whole number in kbit/s.";
      return;
    }
    const cfg=next.adaptive[dir];
    if(!bounds.every(key=>validRate(cfg[key])) || cfg.min>cfg.base || cfg.base>cfg.max){
      $("wanSave").textContent=title+" adaptive rates must be positive whole numbers with minimum ≤ base ≤ maximum.";
      return;
    }
  }
  if(next.engine!=="cake" && next.multiQueue){$("wanSave").textContent="Multi-queue works with the CAKE engine only. Untick it, or pick the CAKE engine.";return;}
  const laneError=laneInputError(next);
  if(laneError){showLaneError(laneError);$("wanSave").textContent=laneError;return;}
  for(const [id,label] of [["overhead","Overhead"],["mpu","Minimum packet size"]]){
    const v=next[id];
    if(!Number.isInteger(v) || v<0 || v>256){$("wanSave").textContent=label+" must be a whole number from 0 to 256 bytes.";return;}
  }
  applySetting("wan",next,"WAN profile","wanSave",AFQ.live?"✓ Settings saved to router":"✓ WAN settings saved");
};
let routerWanReady=false,routerWanRevision=0;
async function saveRouterWan(next){
  if(!routerWanReady)throw Error("Reload the router settings before applying changes.");
  const keys={multiQueue:"multi_queue",downKbps:"rate_down",upKbps:"rate_up",shape_down:"shape_down",shape_up:"shape_up",
    framing:"framing",overhead:"overhead",mpu:"mpu",ack_filter:"ack_filter",rtt:"rtt"};
  const patch={};
  for(const [field,key] of Object.entries(keys)){
    if(next[field]!==state.wan[field])patch[key]=next[field];
  }
  for(const [key,value] of Object.entries(next.laneSettings || {}))
    if(value!==state.wan.laneSettings?.[key])patch[key]=value;
  // Adaptive CAKE: Rate control and the per-direction bounds (kbit/s). Sent whenever they differ from what is saved.
  if(next.mode!==state.wan.mode)patch.rate_mode=next.mode==="adaptive"?"adaptive":"fixed";
  if((next.engine || "cake")!==(state.wan.engine || "cake"))patch.engine=next.engine || "cake";
  if(next.engine==="custom" && next.custom){
    const was=state.wan.custom || {q:{}};
    if(next.custom.sched!==was.sched)patch.custom_sched=next.custom.sched;
    for(const lane of ["game","voice","video","buffer","be","bulk"])if(next.custom.q[lane]!==was.q?.[lane])patch["custom_q_"+lane]=next.custom.q[lane];
    for(const lane of ["game","voice","video","buffer","bulk"]){
      const enabled=next.custom.on?.[lane]??(lane!=="buffer");
      if(enabled!==(was.on?.[lane]??(lane!=="buffer")))patch["custom_on_"+lane]=enabled;
    }
  }
  for(const [key,uci] of [["gameDown","game_down"],["gameUp","game_up"],["voiceDown","voice_down"],["voiceUp","voice_up"]])
    if(next.lanes?.[key]!==state.wan.lanes?.[key])patch[uci]=next.lanes[key];
  for(const [dir,short] of [["down","dl"],["up","ul"]]){
    const a=next.adaptive?.[dir], b=state.wan.adaptive?.[dir];
    if(!a)continue;
    // Browser defaults are not necessarily persisted on the router.
    const entering=patch.rate_mode==="adaptive";
    if(entering || a.enabled!==b?.enabled)patch["ar_"+short]=!!a.enabled;
    for(const bound of ["min","base","max"])if(entering || a[bound]!==b?.[bound])patch["ar_"+short+"_"+bound]=a[bound];
  }
  if(!Object.keys(patch).length)return;
  routerWanRevision++;
  const url="http://127.0.0.1:8798/config";
  const result=await (await fetch(url,{method:"POST",body:JSON.stringify({global:patch}),signal:AbortSignal.timeout(30000)})).json();
  if(!result.ok)throw Error(result.error || "Router declined the changes.");
  const current=await (await fetch(url,{cache:"no-store",signal:AbortSignal.timeout(20000)})).json();
  if(!Object.entries(patch).every(([k,v])=>current.global?.[k]===v))throw Error("Settings read back from the router differ. Retry Apply.");
  // Implicit lane maxima follow the saved baselines. Refresh their effective values after a save.
  next.laneSettings=laneSettings(current.global,next.lanes);
}
$("discardWan").onclick=()=>{
  loadWanEditor();
  $("wanSave").textContent="Pending WAN changes discarded.";
};
loadWanEditor();
$("counterDirection").onchange=()=>{
  valueFilters.delete("bytes");valueFilters.delete("packets");valueFilters.delete("pps");
  renderConnectionStats(flows);
};
windowPicker.onchange=()=>{
  statPrefs.windowSeconds=Number(windowPicker.value);
  valueFilters.delete("bytes");valueFilters.delete("packets");valueFilters.delete("pps");
  storeStatPrefs();scheduleCounterRefresh();
};
$("connectionNetwork").onchange=()=>render();
$("connSearch").oninput = e => { connSearch=e.target.value.trim(); render(); };
$("clearFilters").onclick = () => {
  if(pcTableActive && liveSource==="router" && routerDevices!==null)$("deviceSelectAll").click();
  $("connectionNetwork").value="WAN";
  $("connSearch").value=""; connSearch="";
  $("counterDirection").value="both";
  valueFilters.clear();
  setInterestFilter(INTEREST_DEFAULT);
  render();
};
$("sessions").onchange=e=>{
  state.sessions[Number(e.target.dataset.pc)]=e.target.value;
  syncSessions();persist();
};
$("analyze").onclick=discover;
$("downloadOpen").onchange=e=>setDownloadOpen(e.target.checked);
render();
for(const event of ["visibilitychange","viewchange"])document.addEventListener(event,()=>{
  if(!document.hidden && !$("monitor").hidden)renderConnectionStats(flows);
  scheduleCounterRefresh();
});
// Router tier card links: open QoS settings at the line speed field or the shaping settings.
$("tierGrid")?.addEventListener("click",e=>{
  const target=e.target.closest("[data-goto-line],[data-goto-shaping]");
  if(!target)return;
  document.querySelector('nav[aria-label=Dashboard] [data-view="rules"]')?.click();
  const field=target.hasAttribute("data-goto-line")?$("lineDown"):$("wanEditor");
  field?.scrollIntoView({block:"center"});
  if(target.hasAttribute("data-goto-line"))field?.focus();
});

// Leaving with unsaved edits in a card (its Save/Apply button is enabled) asks first.
addEventListener("beforeunload",e=>{
  const pending=["discardWan","discardDetection","saveLine"].some(id=>$(id) && !$(id).disabled);
  if(pending || joinDrafts.size || endpointDrafts.size || window.afqConsoleDevices?.hasDrafts?.()){e.preventDefault();e.returnValue="";}
});

// The WAN shaping note shows its text on hover too, like the other card notes.
(()=>{const t=document.getElementById("trigger");if(!t)return;const sync=()=>{t.title=t.textContent;};new MutationObserver(sync).observe(t,{childList:true,characterData:true,subtree:true});sync();})();

// Dismiss the one-time Gaming / Voice note (kept in the library, so it stays dismissed on other browsers).
document.addEventListener("click",e=>{
  if(e.target?.id!=="queueMigrationOk" || !state.queueMigration)return;
  state.queueMigration.dismissed=true;
  try{localStorage.setItem("anyflow-demo-v1",JSON.stringify(state));}catch{}
  $("queueMigrationNote").hidden=true;
});
