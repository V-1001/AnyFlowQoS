// "How it was found": shows the router's evidence record for each identified connection (router source only).
// The router builds the record (recognize.uc + evidence.uc) when it decides a connection, and sends it with the row as
// routerDecision.found; for a connection it did not identify it sends routerNear (the closest saved flow and its points).
// Connections table: a small chip next to the name. Detailed = chip with the evidence on hover, Simple = chip only,
// Off = no chips. Inspect always shows the full list. Interest is still computed on this page and shown as support.
(function(){
  const KEY="anyflow-found-detail";
  const SHORT={"endpoint":"Endpoint","observed":"Saved server","server-rule":"Server rule","join-signature":"Join signature","flow-match":"Flow match","auto":"Auto"};
  const STRENGTH={certain:"certain",strong:"strong",good:"good",traffic:"from traffic shape"};
  const RANK={certain:0,strong:1,good:2,traffic:3};
  const esc=v=>typeof escapeText==="function"?escapeText(v):String(v ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
  function detail(){
    const v=localStorage.getItem(KEY);
    return v==="simple" || v==="off" ? v : "detailed";
  }
  const pts=p=>p.p==null?"":(p.p>0?"+":"")+p.p+" ";
  function lines(found){ return (found.parts || []).map(p=>pts(p)+p.t); }
  function headline(found){
    return found.label+(found.score!=null?" "+found.score+(found.need?" (needs "+found.need+")":""):"")+" · "+(STRENGTH[found.strength] || found.strength);
  }
  function chipText(found){
    return (SHORT[found.how] || found.label)+(found.how==="flow-match" && found.score!=null?" "+found.score:"");
  }
  function chip(row){
    const mode=detail();
    if(mode==="off" || row?.source!=="router")return "";
    const found=row.routerDecision?.found;
    if(found){
      const scored=found.how==="flow-match" && Number.isFinite(found.score);
      const why=scored?found.score+" match points"+(found.need?" (minimum "+found.need+")":"")+". "+lines(found).join(" · "):
        "How it was found: "+headline(found)+". "+lines(found).join(" · ")+". Inspect lists the evidence.";
      const tip=mode==="detailed"||scored?' tabindex="0" data-tip="'+esc(why)+'"':"";
      return ' <span class="found-chip '+esc(found.strength)+(tip?" float-tip":"")+'"'+tip+'>'+esc(chipText(found))+'</span>';
    }
    const near=row.routerNear;
    if(near && mode==="detailed")
      return ' <span class="found-chip near float-tip" tabindex="0" data-tip="'+esc("Not identified. Closest saved flow: "+near.flow+", "+near.score+" points ("+near.why+"). "+lines(near).join(" · "))+'">'+esc("Near "+near.flow+" "+near.score)+'</span>';
    return "";
  }
  // Program row with several connections: the strongest evidence among them.
  function bestChip(children){
    const found=children.filter(r=>r.source==="router" && r.routerDecision?.found);
    if(!found.length)return "";
    found.sort((a,b)=>(RANK[a.routerDecision.found.strength] ?? 9)-(RANK[b.routerDecision.found.strength] ?? 9));
    return chip(found[0]);
  }
  function list(parts){
    return '<ul class="found-parts">'+parts.map(p=>'<li>'+(p.p!=null?'<span class="found-points'+(p.p<0?' minus':'')+'">'+esc((p.p>0?"+":"")+p.p)+'</span> ':'')+
      (p.k==="support" || p.k==="also"?'<span class="muted">'+esc(p.t)+'</span>':esc(p.t))+'</li>').join("")+'</ul>';
  }
  function section(row){
    if(row?.source!=="router")return "";
    const found=row.routerDecision?.found, near=row.routerNear;
    let html='<h3>How it was found</h3>';
    if(found){
      html+='<p><span class="found-chip '+esc(found.strength)+'">'+esc(chipText(found))+'</span> '+esc(headline(found))+
        (row.routerDecision.flow && found.how!=="auto"?' · '+esc(row.routerDecision.flow):'')+'</p>'+list(found.parts || []);
    }else if(row.routerDecision){
      html+='<p>'+esc(row.routerDecision.by || "Identified by the router")+'</p>';
    }else if(near){
      html+='<p>Not identified. Closest saved flow: <strong>'+esc(near.flow)+'</strong>, '+esc(near.score)+' points ('+esc(near.why)+').</p>'+list(near.parts || []);
    }else{
      html+='<p>The router has not identified this connection: no Match endpoint, server rule, join signature or saved flow matched it, and auto-prioritize did not pick it.</p>';
    }
    if(Number.isFinite(row.interest))
      html+='<p class="hint"><small>Supporting: Interest '+row.interest+'/100 (how game- or call-like the traffic looks, worked out on this page). It never decides the queue.</small></p>';
    return html;
  }
  window.foundEvidence={chip,bestChip,section,detail,KEY};
  // Setting next to View (router source). Saved per browser.
  function wire(){
    const sel=document.getElementById("foundDetail");
    if(!sel)return;
    sel.value=detail();
    sel.addEventListener("change",()=>{
      try{localStorage.setItem(KEY,sel.value);}catch{}
      if(typeof renderConnectionStats==="function" && typeof flows!=="undefined")renderConnectionStats(flows);
    });
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",wire);else wire();
})();
