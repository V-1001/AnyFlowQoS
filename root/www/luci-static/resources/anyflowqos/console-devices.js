"use strict";
// 0.9.64.89 Console look, Device groups page (mock v8): one card with a table, one row per device group (name, devices,
// what uses it). Click a row to open its devices: name, MAC, IP, other groups it is in,
// and an ✕ to remove it. "+ Add devices" lists the devices the router sees (DHCP leases and LAN neighbours, the same
// list as the old Manage device groups dialog) and also takes an IP or MAC address typed in; an IP becomes the MAC the
// router sees for it, since the router matches devices by MAC. New, Rename, Delete, Add devices and ✕ save right away
// with the page's own saveDevicePolicy (the same save as the old dialog: browser copy, library and router config).
// 0.9.64.90: a device group with no devices that something uses gets an amber warning line (always shown, also when the
// row is closed), and the Device groups side link gets an amber "!" while any such group exists.
// Page only: nothing new runs on the router. console.js calls window.afqConsoleDevices.place(on) when the look changes
// and show() for the Device groups side link. Classic keeps the old dialog.
(()=>{
  const root=document.querySelector(".afq-app"), rules=document.getElementById("rules");
  if(!root || !rules)return;
  const h=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!=null)e.textContent=text;return e;};
  const esc=v=>String(v ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
  const PEN='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-6"/><path d="M18.5 2.5a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z"/></svg>';
  const BIN='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>';
  const MAC=/^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i, IP=/^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
  const S=()=>{try{return state;}catch{return null;}};
  const groupsOf=()=>S()?.deviceGroups || {};
  const busy=()=>{try{return applyingSetting===true;}catch{return false;}};

  // Devices now (get_config devices: DHCP leases + LAN neighbours), by MAC.
  let seen=new Map(), seenAt=0, seenOk=false, pendingSeen=null;
  function loadSeen(force=false){
    if(pendingSeen)return pendingSeen;
    if(!force && Date.now()-seenAt<15000)return Promise.resolve();
    pendingSeen=readDevices().finally(()=>{pendingSeen=null;});
    return pendingSeen;
  }
  const linkLocal=ip=>/^169\.254\./.test(ip);
  function pickerDevices(rows){
    const result=new Map();
    for(const d of rows){
      if(!d || !MAC.test(d.mac || "") || linkLocal(d.ip))continue;
      const mac=d.mac.toLowerCase().replace(/-/g,":"), prev=result.get(mac);
      const ip=d.ip || "", rank=ip?(d.preference || 0):-1;
      // Older routers send leases first. Keep that order for equal preferences.
      if(!prev || rank>prev.rank)result.set(mac,{ip,rank,name:d.name || prev?.name || ""});
      else if(!prev.name && d.name)prev.name=d.name;
    }
    return result;
  }
  async function readDevices(){
    seenAt=Date.now();
    try{
      const r=await fetch("http://127.0.0.1:8798/config",{signal:AbortSignal.timeout(8000)});
      const cfg=await r.json();
      if(Array.isArray(cfg.devices)){seen=pickerDevices(cfg.devices);seenOk=true;}
    }catch{}
    if(visible())render();
  }
  // A saved member label is "name · ip" (old dialog) or "name"; the name/ip the router reports now win.
  function info(mac,label){
    const now=seen.get(mac.toLowerCase());
    const [n,ip]=String(label || "").split(" · ");
    const savedIp=IP.test(n)?n:ip || "";
    const name=now?.name || (IP.test(n) || MAC.test(n)?"":n) || "";
    return {name:name || "Unnamed device",named:!!name,ip:now?.ip || (linkLocal(savedIp)?"":savedIp)};
  }
  const labelFor=(mac,i)=>(i.named?i.name:"")+(i.ip?(i.named?" · ":"")+i.ip:"") || mac;
  function usedBy(id){
    const s=S(), flows=Object.entries(s?.groups || {}).filter(([,p])=>p.deviceGroups?.includes(id)).map(([g])=>g);
    const detectors=[];
    for(const [key,name] of [["auto","Auto-prioritize"],["bulk","Bulk detection"]]){
      const legacy=key==="bulk" && s?.bulkScope===undefined && s?.bulkDeviceGroups===undefined;
      const field=legacy?"auto":key, ids=s?.[field+"DeviceGroups"] || [];
      const mode=s?.[field+"Scope"] ?? (Array.isArray(s?.[field+"DeviceGroups"])?"include":"all");
      if(mode!=="all" && ids.includes(id))detectors.push({name,mode});
      if(s?.[key+"NeverGroups"]?.includes(id))detectors.push({name,mode:"always exclude"});
    }
    return {flows,detectors,assigned:deviceAssignment(id).name};
  }
  function affectedByEmpty(id,u){
    const parts=[];
    if(u.assigned)parts.push("No devices will use "+u.assigned+" as their default");
    for(const g of u.flows){
      const others=(S().groups[g].deviceGroups || []).some(k=>k!==id && Object.keys(groupsOf()[k]?.members || {}).length);
      parts.push("Flow group "+g+(others?" still matches its other devices":" will match no devices"));
    }
    for(const {name,mode} of u.detectors)
      parts.push(name+" will "+(mode==="include"?"include":"exclude")+" no devices through this group");
    return parts.join(". ");
  }
  function emptyWarning(id,usage){
    const d=groupsOf()[id];
    return d && !Object.keys(d.members || {}).length?affectedByEmpty(id,usage||usedBy(id)):"";
  }
  const emptyUsed=()=>Object.keys(groupsOf()).filter(id=>emptyWarning(id));
  // The Device groups side link (console.js makes it): amber "!" while a used group is empty.
  function sideBadge(){
    const link=document.querySelector('.afq-side [data-side="devices"]');
    if(!link)return;
    const n=emptyUsed().length;
    let b=link.querySelector(".afq-dbadge");
    if(n && !b){b=h("span","afq-dbadge","!");b.setAttribute("aria-hidden","true");link.append(b);}
    if(b)b.hidden=!n;
    const t=n?(n===1?"1 device group in use has no devices":n+" device groups in use have no devices"):"";
    if(link.title!==t)link.title=t;
  }
  // The first read and policy edits can change the badge, packet polls cannot.

  // The page part.
  const part=h("section","afq-part-devices");part.setAttribute("aria-labelledby","afqDevTitle");
  part.innerHTML='<div class="heading"><div><h1 id="afqDevTitle">Device groups</h1><p>Select a group to view or change its devices. Use Traffic policy to choose how their connections are handled. '+
    '<span class="tip float-tip" tabindex="0" role="note" aria-label="Device groups help" data-tip="The router gets each group as MAC addresses, so a device keeps its group when its IP changes. A device can be in more than one group. New, Rename, Delete, and ✕ save to the router right away. Use Save members to confirm edits in the device picker (no Save bar needed). Deleting a group never deletes devices or saved flows.">?</span></p></div></div>'+
    '<div class="afq-dcard"><div class="afq-ghd"><input type="search" class="afq-dsearch" placeholder="Search groups or devices" aria-label="Search device groups or devices"><span class="afq-gcount afq-dcount" role="status"></span>'+
    '<div class="afq-gx"><button type="button" class="afq-dall" data-all="1">Expand all</button><button type="button" class="afq-dall" data-all="0">Collapse all</button><button type="button" class="afq-dnew">+ Add new device group</button></div></div>'+
    '<table class="afq-dtable"><thead><tr><th><button type="button" class="afq-dsort">Device group ↑</button></th><th>Devices</th><th><span class="afq-dhead"><span>Traffic policy</span><span>Flow group</span></span></th><th>Used by <span class="tip float-tip" tabindex="0" role="note" aria-label="Used by help" data-tip="Shows which flow groups explicitly select this group and which detectors include or exclude it.">?</span></th><th>Actions</th></tr></thead><tbody></tbody></table>'+
    '<p class="afq-dempty" hidden>No device groups yet. Select <b>+ Add new device group</b> to make one, then add devices to it.</p></div>';
  const body=part.querySelector("tbody"), search=part.querySelector(".afq-dsearch"), countEl=part.querySelector(".afq-dcount");
  const open=new Set(), collapsedHits=new Set();
  const displayName=name=>esc(name).replace(/([a-z])([A-Z])/g,"$1<wbr>$2").replace(/Switchesand/g,"Switches<wbr>and");
  const examples=new Set(), drafts=new Map();
  let desc=false;

  // Example labels describe hypothetical activity, never evidence for the Brain.
  // The optional queue picks an eligible saved-flow example. A scope-only example
  // requires a flow group explicitly selected for those devices, so e.g. a PC
  // download is never presented as a camera upload just because both use Bulk.
  const scenarios={
    gaming:[["Online match","Gaming"],["Team voice chat","Voice"],["Game update","Bulk"],["Launcher menu"]],
    phones:[["Voice call","Voice"],["Video call","Video"],["App download","Bulk",true],["Photo sync"]],
    cameras:[["Live camera view","Video",true],["Cloud recording","Bulk",true],["Motion alert"]],
    smart:[["Light switch command"],["Oven status"],["Robot vacuum update","Bulk",true]],
    sticks:[["Movie playback","Buffered video"],["Browsing titles"],["Streaming stick update","Bulk",true]]
  };
  const keyOf=name=>String(name).toLowerCase().replace(/\s+/g,"");
  const exampleKinds=new Map([["gamingpcs","gaming"],["smartswitches","smart"]]);
  for(const [id,d] of Object.entries(starterDeviceGroups()))exampleKinds.set(keyOf(d.name),id.slice("devices-".length));
  const kindOf=d=>exampleKinds.get(keyOf(d?.name));

  function preview(editor){
    const id=editor.dataset.policyId;
    if(!examples.has(id))return;
    const d=groupsOf()[id], rows=scenarios[kindOf(d)];
    const box=editor.closest("tr").nextElementSibling?.querySelector(".afq-examples");
    if(!box || !rows)return;
    const {name,mode}=devicePolicyValue(editor), group=state.groups[name];
    if(mode&&!group){box.textContent="Choose a flow group to preview the policy.";return;}
    const macs=Object.keys(d.members||{}).map(m=>m.toLowerCase());
    const locked=mode==="locked", ordinary=group||{queue:"Best effort",cap:false};
    const why=locked?"Enforced policy":group?"Device default":"No match";
    const notes=["Examples only. A saved flow must match the connection."];
    if(locked)notes[0]="Examples only. All traffic uses the enforced flow group.";
    if(editor.dataset.dirty==="1")notes.push("Unsaved selection.");
    if(!macs.length)notes.push("No devices yet.");
    if(Object.entries(groupsOf()).some(([key,other])=>key!==id && deviceAssignment(key).name &&
        Object.keys(other.members||{}).some(m=>macs.includes(m.toLowerCase()))))
      notes.push("Some devices have another group policy. Examples show this group alone.");

    // Resolve each relevant flow group at most once, even with many profiles.
    const saved=new Map(), seen=new Set();
    if(!locked)for(const p of Object.values(state.profiles||{})){
      if(p.enabled===false || p.applyPriority===false || seen.has(p.group) || !Object.hasOwn(state.groups,p.group))continue;
      seen.add(p.group);
      const policy=state.groups[p.group], ids=policy.deviceGroups, queue=policy.queue;
      if(saved.has(queue)||!rows.some(([,role,scoped])=>role===queue&&(!scoped||ids?.includes(id))))continue;
      const eligible=ids?new Set(flowMatchMembers(p.group)):null;
      const count=eligible?macs.filter(mac=>eligible.has(mac)).length:macs.length;
      if(ids && !count && (macs.length||!ids.includes(id)))continue;
      saved.set(queue,{policy,reason:"If matched · "+p.name,count});
    }
    let autoCount=0;
    if(!mode && state.bulkDetect && macs.length && !saved.has("Bulk") && kindOf(d)!=="cameras"){
      const cfg=detectorSettings("bulk");
      const selected=new Set([...autoDeviceMacs(cfg.ids),...cfg.macs.map(m=>m.toLowerCase())]);
      const excluded=new Set([...autoDeviceMacs(cfg.neverIds),...cfg.neverMacs.map(m=>m.toLowerCase())]);
      autoCount=macs.filter(m=>!excluded.has(m)&&(cfg.scope==="all"||selected.has(m)===(cfg.scope==="include"))).length;
    }
    const line=cells=>'<div>'+cells.map(x=>'<span>'+esc(x)+'</span>').join("")+'</div>';
    const html='<small>'+esc(notes.join(" "))+'</small>'+
      line(["Example traffic","Decided by","Queue","Can start shaping?"])+rows.map(([traffic,role])=>{
        const hit=saved.get(role)||(role==="Bulk"&&autoCount?{policy:{queue:"Bulk"},reason:"If Auto Bulk qualifies",count:autoCount}:null);
        const policy=hit?.policy||ordinary;
        const subset=hit && hit.count<macs.length?" ("+hit.count+" of "+macs.length+" devices)":"";
        return line([traffic,(hit?.reason||why)+subset,deviceQueueText(policy),policy.cap?"Yes":"No"]);
      }).join("");
    if(box.innerHTML!==html)box.innerHTML=html;
  }
  body.addEventListener("afq-policy-preview",e=>preview(e.target));

  function render(){
    if(!active)return;
    for(const set of [drafts,examples,open])for(const id of set.keys())if(!groupsOf()[id])set.delete(id);
    for(const id of examples)if(!kindOf(groupsOf()[id]))examples.delete(id);
    const groups=Object.entries(groupsOf()).sort(([,a],[,b])=>(desc?-1:1)*String(a.name).localeCompare(String(b.name)));
    const q=search.value.trim().toLowerCase();
    const allMacs=new Set(groups.flatMap(([,d])=>Object.keys(d.members || {}).map(m=>m.toLowerCase())));
    countEl.textContent=groups.length+" device group"+(groups.length===1?"":"s")+" · "+allMacs.size+" device"+(allMacs.size===1?"":"s");
    const nEmpty=emptyUsed().length;
    if(nEmpty){const w=h("span","afq-dwarn"," · ⚠ "+nEmpty+(nEmpty===1?" group in use has":" groups in use have")+" no devices");countEl.append(w);}
    sideBadge();
    part.querySelector(".afq-dsort").textContent="Device group "+(desc?"↓":"↑");
    part.querySelector(".afq-dempty").hidden=groups.length>0;
    part.querySelector(".afq-dtable").hidden=!groups.length;
    const inGroups=mac=>groups.filter(([,d])=>Object.keys(d.members || {}).some(m=>m.toLowerCase()===mac)).map(([,d])=>d.name);
    let html="";
    for(const [id,d] of groups){
      const members=Object.entries(d.members || {}).map(([mac,label])=>[mac,info(mac,label)]).sort((a,b)=>a[1].name.localeCompare(b[1].name));
      const hitName=!q || String(d.name).toLowerCase().includes(q);
      const hitMembers=q?members.filter(([mac,i])=>(i.name+" "+mac+" "+i.ip).toLowerCase().includes(q)):[];
      if(!hitName && !hitMembers.length)continue;
      const isOpen=open.has(id) || (hitMembers.length>0 && !collapsedHits.has(id));
      const u=usedBy(id), warn=emptyWarning(id,u);
      const used=[u.flows.length?"Flow groups: "+u.flows.map(esc).join(", "):"",...u.detectors.map(d=>d.name+" ("+d.mode+")")].filter(Boolean).join(" · ");
      const names=members.slice(0,2).map(([,i])=>esc(i.name)).join(", ")+(members.length>2?" +"+(members.length-2):"");
      html+='<tr class="afq-drow" data-id="'+esc(id)+'" data-open="'+isOpen+'"><td>'+
        '<button type="button" class="afq-dtoggle" aria-expanded="'+isOpen+'" aria-label="'+(isOpen?'Hide devices in ':'View devices in ')+esc(d.name)+'">'+
        '<strong>'+displayName(d.name)+'</strong></button>'+
        (kindOf(d)?'<button type="button" class="profile-link afq-ex-toggle" data-examples="'+esc(id)+'" aria-label="Traffic examples for '+esc(d.name)+'" aria-expanded="'+examples.has(id)+'">'+(examples.has(id)?"Hide examples ▴":"Examples ▾")+'</button>':'')+'</td>'+
        '<td>'+(members.length?'<button type="button" class="profile-link afq-dnum" aria-expanded="'+isOpen+'">'+(isOpen?'Hide ':'View ')+members.length+(members.length===1?' device':' devices')+'</button><span class="afq-dnames afq-dmute">'+names+'</span>':
          !isOpen && !warn?'<button type="button" class="afq-dadd" data-add="'+esc(id)+'">+ Add devices</button>':'<span class="afq-dmute">No devices</span>')+'</td>'+
        '<td>'+devicePolicyEditor(id,d.name)+'</td>'+
        '<td class="afq-dmute afq-dused">'+(used || (u.assigned?'—':'<span class="afq-dwarn">Not used yet</span>'))+'</td>'+
        '<td class="afq-dact"><button type="button" class="afq-dibtn" data-rename="'+esc(id)+'" title="Rename '+esc(d.name)+'" aria-label="Rename '+esc(d.name)+'">'+PEN+'</button>'+
        '<button type="button" class="afq-dibtn afq-ddel" data-delete="'+esc(id)+'" title="Delete '+esc(d.name)+'" aria-label="Delete '+esc(d.name)+'">'+BIN+'</button></td></tr>';
      if(examples.has(id))html+='<tr class="afq-ex-row"><td colspan="5"><div aria-live="polite" class="afq-examples"></div></td></tr>';
      if(warn)html+='<tr class="afq-dwarnrow"><td colspan="5" class="afq-din" role="status">⚠ <b>No devices in '+esc(d.name)+'.</b> '+esc(warn)+' <button type="button" class="afq-dadd" data-add="'+esc(id)+'">+ Add devices</button></td></tr>';
      if(!isOpen)continue;
      for(const [mac,i] of (q && !hitName?hitMembers:members)){
        const also=inGroups(mac.toLowerCase()).filter(n=>n!==d.name);
        html+='<tr class="afq-dkid"><td class="afq-din">'+esc(i.name)+'</td><td class="afq-dmute afq-dmac">'+esc(mac.toLowerCase())+(i.ip?' · '+esc(i.ip):'')+
          '</td>'+
          '<td colspan="2" class="afq-dmute"><button type="button" class="afq-dadd" title="Edit application label" data-app-label="'+esc(mac.toLowerCase())+'" data-device-name="'+esc(i.name)+'">'+
          esc(S()?.applicationLabels?.[mac.toLowerCase()] || "+ Application label")+'</button>'+(also.length?' · Also in '+also.map(esc).join(", "):'')+'</td>'+
          '<td class="afq-dact"><button type="button" class="afq-dibtn afq-ddel" data-remove="'+esc(id)+'" data-mac="'+esc(mac)+'" title="Remove from '+esc(d.name)+'" aria-label="Remove '+esc(i.name)+' from '+esc(d.name)+'">✕</button></td></tr>';
      }
      html+='<tr class="afq-dkid afq-dfoot"><td colspan="5" class="afq-din"><button type="button" class="afq-dadd" data-add="'+esc(id)+'">+ Add devices</button> <span class="afq-dmute">Matched by MAC address, so a device keeps its group when its IP changes. </span></td></tr>';
    }
    if(!html && groups.length)html='<tr><td colspan="5" class="afq-dmute">No device group or device matches “'+esc(search.value.trim())+'”.</td></tr>';
    // The queue summary is populated after rendering. A queue or shaping
    // change can leave every dropdown option and group name unchanged.
    const routes=JSON.stringify(Object.entries(S()?.groups || {}).map(([name,g])=>[name,g.queue,!!g.cap]));
    if(body.dataset.html!==html || body.dataset.routes!==routes){
      body.dataset.routes=routes;
      body.dataset.html=html;body.innerHTML=html;
      for(const editor of body.querySelectorAll(".afq-device-policy"))bindDevicePolicyEditor(editor,render,drafts);
    }else if(examples.size)for(const editor of body.querySelectorAll(".afq-device-policy"))preview(editor);
  }

  // Saving: the page's own save (browser copy + router library and config).
  function save(changes){
    if(busy() || typeof saveDevicePolicy!=="function")return false;
    return saveDevicePolicy(changes)===true;
  }
  function membersOf(id){return {...(groupsOf()[id]?.members || {})};}
  function setMembers(id,members){
    const d=groupsOf()[id];if(!d)return;
    const u=usedBy(id);
    if(!Object.keys(members).length && Object.keys(d.members || {}).length && (u.flows.length || u.detectors.length || u.assigned) &&
       !window.confirm("“"+d.name+"” will have no devices. "+affectedByEmpty(id,u)+".\n\nSave anyway?"))return false;
    const ok=save({deviceGroups:{...groupsOf(),[id]:{...d,members}}});
    render();
    return ok;
  }
  const nameTaken=(name,except)=>Object.entries(groupsOf()).some(([k,d])=>k!==except && String(d.name).toLowerCase()===name.toLowerCase());
  function askName(title,button,current,exceptId,done){
    if(busy())return;
    show('<h2>'+esc(title)+'</h2><form id="afqDevName"><label>Device group name<input id="afqDevNameIn" type="text" maxlength="48" required></label>'+
      '<p><button class="primary">'+esc(button)+'</button> <button type="button" id="afqDevNameCancel">Cancel</button></p><p role="status" id="afqDevNameErr"></p></form>');
    const input=document.getElementById("afqDevNameIn");input.value=current || "";input.select();
    document.getElementById("afqDevNameCancel").onclick=()=>dialog.close();
    document.getElementById("afqDevName").onsubmit=e=>{
      e.preventDefault();
      const name=input.value.trim(), err=document.getElementById("afqDevNameErr");
      if(!name){err.textContent="Type a name.";return;}
      if(nameTaken(name,exceptId)){err.textContent="A device group with this name already exists.";input.focus();return;}
      done(name);
    };
  }
  function editApplicationLabel(mac,name){
    if(busy() || !MAC.test(mac))return;
    show('<h2>'+esc(name)+'</h2><form id="afqAppLabelForm">'+
      '<label for="afqAppLabelInput">Application label</label>'+
      '<input style="display:block;width:100%;box-sizing:border-box;margin-top:4px" id="afqAppLabelInput" maxlength="48" type="text">'+
      '<p>Use this name for every connection from this device across all groups. Flow matches and queue settings stay separate. Clear the field to remove the label.</p>'+
      '<button class="primary" type="submit">Save label</button> <button type="button" id="afqAppLabelCancel">Cancel</button></form>');
    const input=document.getElementById("afqAppLabelInput");
    input.value=S().applicationLabels?.[mac] || "";
    input.select();
    document.getElementById("afqAppLabelCancel").onclick=()=>dialog.close();
    document.getElementById("afqAppLabelForm").onsubmit=e=>{
      e.preventDefault();
      const applicationLabels={...S().applicationLabels}, label=input.value.trim();
      if((applicationLabels[mac] || "")===label)return dialog.close();
      if(label)applicationLabels[mac]=label;
      else delete applicationLabels[mac];
      if(save({applicationLabels}))render();
    };
  }
  function newGroup(){
    askName("New device group","Create device group","",null,name=>{
      const id="devices-"+Date.now().toString(36);
      if(save({deviceGroups:{...groupsOf(),[id]:{name,members:{}}}})){open.add(id);search.value="";render();setTimeout(()=>{const b=body.querySelector('[data-add="'+CSS.escape(id)+'"]');if(b)openAdd(id,b);},50);}
    });
  }
  function rename(id){
    const d=groupsOf()[id];if(!d)return;
    askName("Rename device group","Save name",d.name,id,name=>{
      if(name===d.name){dialog.close();return;}
      save({deviceGroups:{...groupsOf(),[id]:{...d,name}}});render();
    });
  }
  // Same clean-up as the old dialog, plus Auto-prioritize: a deleted group is taken out of its device list too.
  function remove(id){
    const s=S(), d=groupsOf()[id];if(!s || !d || busy())return;
    const nextGroups={...s.groups}, empty=[], used=[];
    for(const [name,p] of Object.entries(nextGroups)){
      if(!p.deviceGroups?.includes(id))continue;
      used.push(name);
      const rest=p.deviceGroups.filter(k=>k!==id);
      nextGroups[name]={...p,deviceGroups:rest};
      if(!rest.length)empty.push(name);
    }
    const scopes={};
    for(const key of ["autoDeviceGroups","bulkDeviceGroups","autoNeverGroups","bulkNeverGroups"]){
      if(s[key]?.includes(id))scopes[key]=s[key].filter(k=>k!==id);
    }
    const msg=["Delete device group “"+d.name+"”?"],usage=usedBy(id);
    if(usage.assigned)msg.push("Remove the device policy for "+usage.assigned+".");
    if(used.length)msg.push("It is taken out of Match on for "+used.join(", ")+".");
    if(empty.length)msg.push("These flow groups will match no devices until you change Match on: "+empty.join(", ")+".");
    for(const {name,mode} of usage.detectors)
      msg.push(name+" will "+(mode==="include"?"include":"exclude")+" no devices through this group.");
    msg.push("Devices and saved flows are kept.");
    if(!window.confirm(msg.join("\n\n")))return;
    const nextDevices={...groupsOf()};delete nextDevices[id];
    const changes={deviceGroups:nextDevices,groups:nextGroups,...scopes};
    if(save(changes)){open.delete(id);render();}
  }
  function removeMember(id,mac){
    const d=groupsOf()[id];if(!d)return;
    const i=info(mac,d.members?.[mac]);
    if(!window.confirm("Remove "+i.name+" ("+mac.toLowerCase()+") from “"+d.name+"”?"))return;
    const m=membersOf(id);delete m[mac];
    setMembers(id,m);
  }

  // Include saved devices from all groups, keyed by MAC.
  function choices(){
    const devices=new Map(seen);
    for(const group of Object.values(groupsOf())){
      for(const [key,label] of Object.entries(group.members||{})){
        const mac=key.toLowerCase();
        if(MAC.test(mac)&&!devices.get(mac)?.name){
          const device=info(mac,label);
          devices.set(mac,{name:device.named?device.name:"",ip:seen.get(mac)?.ip||""});
        }
      }
    }
    return devices;
  }
  const pop=h("div","afq-pop afq-gpop afq-dpop afq-choice");pop.hidden=true;pop.setAttribute("role","dialog");
  let popId=null;
  function openAdd(id,btn){
    if(!pop.hidden && popId===id){closeAdd();return;}
    popId=id;
    const members=membersOf(id), have=new Set(Object.keys(members).map(m=>m.toLowerCase()));
    const extra=new Map();   // typed in: mac -> label
    const d=groupsOf()[id];
    pop.setAttribute("aria-label","Add devices to "+(d?.name || ""));
    pop.innerHTML='<input type="search" class="afq-dpsearch" placeholder="Search devices" aria-label="Search devices"><div class="afq-gpop-t">Devices'+(seenOk?'':' (loading…)')+'</div><div class="afq-dplist"></div>'+
      '<div class="afq-gpop-t afq-dpsep">Or add by IP or MAC address</div><form class="afq-dpman"><input class="afq-dpin" placeholder="IPv4 or MAC address" aria-label="IP or MAC address"><button type="submit" class="afq-gbtn">Add</button></form><p class="afq-dperr" role="status"></p>'+
      '<div class="afq-gpop-f"><button type="button" class="afq-gbtn afq-ghost afq-dpall">Select all</button><button type="button" class="afq-gbtn afq-pri afq-dpsave">Save members</button></div>';
    const list=pop.querySelector(".afq-dplist"), err=pop.querySelector(".afq-dperr");
    const total=h("small","ac-count");
    pop.querySelector(".afq-gpop-f").prepend(total);
    function count(){
      const selected=new Set(have);
      for(const [mac,on] of ticks)on?selected.add(mac):selected.delete(mac);
      const dirty=[...ticks].some(([mac,on])=>on!==have.has(mac));
      for(const box of list.querySelectorAll("input"))box.toggleAttribute("data-pending-edit",box.checked!==have.has(box.value));
      total.textContent=afqPick.number(selected.size)+(dirty?" · Not saved yet":"");
    }
    const ticks=new Map();   // mac -> checked
    function fill(){
      const q=pop.querySelector(".afq-dpsearch").value.trim().toLowerCase();
      const devices=choices();
      const rows=[...[...devices].map(([mac,s])=>({mac,name:s.name || "Unnamed device",ip:s.ip})),...[...extra].filter(([mac])=>!devices.has(mac)).map(([mac,label])=>({mac,name:label,ip:""}))]
        .sort((a,b)=>a.name.localeCompare(b.name) || a.ip.localeCompare(b.ip));
      list.innerHTML=rows.filter(r=>!q || (r.name+" "+r.mac+" "+r.ip).toLowerCase().includes(q)).map(r=>{
        const on=ticks.has(r.mac)?ticks.get(r.mac):have.has(r.mac);
        return '<label title="'+esc(r.mac)+'"><input type="checkbox" value="'+esc(r.mac)+'"'+(on?' checked':'')+'> <span class="afq-dpn">'+esc(r.name)+'</span><span class="afq-dmute">'+esc(r.ip || r.mac)+'</span></label>';
      }).join("") || '<p class="afq-dmute afq-dpnone">'+(seenOk?(q?"No device matches.":"No devices listed. Add one by IP or MAC address below."):"Reading the router's devices…")+'</p>';
      count();
    }
    list.addEventListener("change",e=>{if(e.target.type==="checkbox")ticks.set(e.target.value,e.target.checked);count();});
    pop.querySelector(".afq-dpsearch").oninput=fill;
    pop.querySelector(".afq-dpall").onclick=()=>{list.querySelectorAll("input").forEach(c=>{c.checked=true;ticks.set(c.value,true);});count()};
    pop.querySelector(".afq-dpman").onsubmit=e=>{
      e.preventDefault();
      const input=pop.querySelector(".afq-dpin"), v=input.value.trim();
      err.textContent="";
      let mac=null;
      if(MAC.test(v))mac=v.toLowerCase().replace(/-/g,":");
      else if(IP.test(v)){
        mac=[...seen].find(([,s])=>s.ip===v)?.[0] || null;
        if(!mac){err.textContent="No MAC address found for "+v+". Enter the device’s MAC address instead.";return;}
      }else{err.textContent="Type a valid IPv4 or MAC address.";return;}
      if(!seen.has(mac) && !extra.has(mac))extra.set(mac,"Added by MAC ("+mac+")");
      ticks.set(mac,true);input.value="";
      pop.querySelector(".afq-dpsearch").value="";fill();
      list.querySelector('input[value="'+CSS.escape(mac)+'"]')?.closest("label")?.scrollIntoView({block:"nearest"});
    };
    pop.querySelector(".afq-dpsave").onclick=()=>{
      const next=membersOf(id), devices=choices();
      for(const [mac,on] of ticks){
        const key=Object.keys(next).find(k=>k.toLowerCase()===mac) || mac;
        if(!on){delete next[key];continue;}
        if(next[key])continue;
        const s=devices.get(mac);
        next[key]=s?labelFor(mac,{named:!!s.name,name:s.name,ip:s.ip}):mac;
      }
      if(setMembers(id,next)!==false)closeAdd();
    };
    fill();
    afqPick.open(pop,btn,closeAdd);
    pop.querySelector(".afq-dpsearch").focus();
    if(!seenOk)loadSeen(true).then(()=>{
      if(popId!==id || pop.hidden || !list.isConnected)return;
      pop.querySelector(".afq-gpop-t").textContent=seenOk?"Devices":"Device list unavailable";
      fill();
    });
  }
  function closeAdd(){
    afqPick.hide(pop);
    pop.hidden=true;popId=null;pop.replaceChildren();pop.removeAttribute("aria-label");
  }
  document.addEventListener("pointerdown",e=>{if(!pop.hidden && !pop.contains(e.target) && !e.target.closest?.(".afq-dadd"))closeAdd();},true);
  document.addEventListener("keydown",e=>{if(e.key==="Escape" && !pop.hidden)closeAdd();});
  addEventListener("scroll",()=>{if(!pop.hidden)closeAdd();},{passive:true});

  part.addEventListener("click",e=>{
    const t=e.target;
    const labelButton=t.closest("[data-app-label]");
    if(labelButton)return editApplicationLabel(labelButton.dataset.appLabel,labelButton.dataset.deviceName);
    if(t.closest(".afq-device-policy"))return;
    const toggle=t.closest("[data-examples]");
    if(toggle){
      const id=toggle.dataset.examples;
      examples.has(id)?examples.delete(id):examples.add(id);
      render();body.querySelector('[data-examples="'+CSS.escape(id)+'"]')?.focus({preventScroll:true});
      return;
    }
    if(t.closest(".afq-dnew"))return newGroup();
    const all=t.closest(".afq-dall");
    if(all){
      collapsedHits.clear();
      for(const id of Object.keys(groupsOf())){
        if(all.dataset.all==="1")open.add(id);
        else {open.delete(id);if(search.value)collapsedHits.add(id);}
      }
      return render();
    }
    if(t.closest(".afq-dsort")){desc=!desc;return render();}
    const b=t.closest("[data-rename],[data-delete],[data-remove],[data-add]");
    if(b){
      if(b.dataset.rename)return rename(b.dataset.rename);
      if(b.dataset.delete)return remove(b.dataset.delete);
      if(b.dataset.remove)return removeMember(b.dataset.remove,b.dataset.mac);
      return openAdd(b.dataset.add,b);
    }
    const row=t.closest(".afq-drow");
    if(row){
      const id=row.dataset.id;
      if(row.dataset.open==="true"){open.delete(id);if(search.value)collapsedHits.add(id);}
      else {open.add(id);collapsedHits.delete(id);}
      render();
      const target=t.closest(".afq-dnum")?".afq-dnum":".afq-dtoggle";
      body.querySelector('[data-id="'+CSS.escape(id)+'"] '+target)?.focus({preventScroll:true});
    }
  });
  search.addEventListener("input",()=>{collapsedHits.clear();render();});
  // Saves elsewhere (Match on, Auto-prioritize, the router's copy arriving) change "Used by" and the members.
  function policyUpdated(){
    if(visible())render();else sideBadge();
  }
  document.addEventListener("policychange",policyUpdated);
  window.AFQ?.policyReady?.then(policyUpdated);

  let built=false, active=false, timer=0;
  function place(on){
    if(on && !built){built=true;rules.append(part);root.append(pop);}
    if(!built)return;
    active=on;
    if(!on)stop();else sideBadge();
  }
  // Shown: read the router's devices again (at most every 15 s), and every 30 s while the page stays open.
  function visible(){return active && !document.hidden && !rules.hidden && rules.dataset.afqPart==="devices";}
  function stop(){
    clearInterval(timer);timer=0;closeAdd();
  }
  function shown(){
    if(!active || document.hidden)return;
    render();loadSeen();
    if(!timer)timer=setInterval(()=>visible()?loadSeen():stop(),30000);
  }
  function syncView(){if(!visible())stop();else if(!timer)shown();}
  document.addEventListener("viewchange",syncView);
  document.addEventListener("visibilitychange",syncView);
  function focusPolicy(id){
    if(!groupsOf()[id])return;
    search.value="";root.querySelector('.afq-side [data-side="devices"]')?.click();
    render();
    const field=body.querySelector('[data-policy-id="'+CSS.escape(id)+'"] [data-policy-mode]');
    field?.focus({preventScroll:true});field?.scrollIntoView({block:"nearest"});
  }
  window.afqConsoleDevices={place,shown,newGroup,focusPolicy,hasDrafts:()=>drafts.size>0};
})();
