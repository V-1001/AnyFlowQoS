"use strict";
// crypto.randomUUID only exists on secure pages (HTTPS or localhost). LuCI may use HTTP, so
// give the page the same function from crypto.getRandomValues, which works everywhere (RFC 4122 version 4 ids).
if (window.crypto && typeof crypto.randomUUID !== "function") {
  crypto.randomUUID = function() {
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map(x => x.toString(16).padStart(2, "0")).join("");
    return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
  };
}
// Where this page runs. PC preview: http://127.0.0.1:8795 with the PC collector (8797) and router bridge (8798).
// Router (LuCI, Network › AnyFlowQoS): window.AFQ_ROUTER is set by the LuCI view, and the same page talks to the
// router's own rpcd object "anyflowqos" through the LuCI session. The page's existing PC/bridge requests are
// answered here, so the rest of the code stays the same in both places.
window.AFQ = {
  router: window.AFQ_ROUTER === true,
  live: location.origin === "http://127.0.0.1:8795" || window.AFQ_ROUTER === true
};

if (AFQ.router) (function(){
  // ubus over the LuCI session (or, for testing on the PC, over the bridge's /ubus relay).
  let id = 0, configQueue=Promise.resolve();
  AFQ.policyReady=new Promise(resolve=>AFQ.policyLoaded=resolve);
  const realFetch = window.fetch.bind(window);
  // Publish only a complete snapshot. If another tab displaced our snapshot,
  // start over once, retaining the original request's abort signal and deadline.
  async function connectionSnapshot(signal) {
    for (let attempt=0; attempt<2; attempt++) {
      const parts=[];
      let id="", count=1;
      for (let part=0; part<count; part++) {
        const page=await ubus("rows", {paged:true, snapshot:id, part}, "anyflowqos", signal);
        if (page.rowTransferError) throw Error(page.rowTransferError);
        if (page.rowTransferExpired) break;
        if (part===0 && !page.rowTransfer && Array.isArray(page.rows)) return page;
        if (part===0) { id=page.rowTransfer; count=page.total; }
        if (typeof id!=="string" || !id || !Number.isInteger(count) || count<1 || count>32 ||
            page.rowTransfer!==id || page.part!==part || page.total!==count ||
            typeof page.text!=="string" || !page.text.length || page.text.length>262144)
          throw Error("Invalid connection snapshot part");
        parts.push(page.text);
        if (parts.length===count) {
          const snapshot=JSON.parse(parts.join(""));
          if (!Array.isArray(snapshot?.rows)) throw Error("Invalid connection snapshot");
          return snapshot;
        }
      }
    }
    throw Error("Connection snapshot expired. Waiting for a fresh sample.");
  }

  async function ubus(method, args, object="anyflowqos", signal) {
    if (object === "anyflowqos" && method === "status" && !document.hidden) {
      const panel = document.getElementById("laneAdvisor");
      if (document.getElementById("lane_advisor")?.checked && panel?.getClientRects().length) args = {...args, advisor:true};
    }
    if (window.AFQ_UBUS_RELAY) {
      const r = await realFetch(window.AFQ_UBUS_RELAY, {signal,keepalive:!!args?.viewer, method:"POST", body:JSON.stringify({object, method, args:args || {}})});
      return r.json();
    }
    const L = window.L;
    const r = await realFetch((L?.env?.ubuspath || "/ubus/"), {signal,keepalive:!!args?.viewer, method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({jsonrpc:"2.0", id:++id, method:"call", params:[L?.env?.sessionid, object, method, args || {}]})});
    const j = await r.json();
    // ubus code 6 = permission denied: the LuCI login expired (for example after the router's rpcd restarted).
    window.AFQ_LOGIN_EXPIRED = r.status === 403 || (j.result && j.result[0] === 6) || /access denied/i.test(j.error?.message || "");
    if (!j.result || j.result[0] !== 0) throw Error(j.error?.message || ("ubus error " + (j.result ? j.result[0] : "")));
    return j.result[1] || {};
  }
  AFQ.ubus = ubus;

  async function saveLibrary(body) {
    const text = JSON.stringify(body?.state || {});
    const savedAt = String(Math.round(body?.savedAt || Date.now()));
    const bytes = new TextEncoder();
    if (bytes.encode(text).length > 262144)
      return {ok:false, error:"The Flow library exceeds the router's 256 KiB limit."};
    if (bytes.encode(JSON.stringify(text)).length <= 60000)
      return ubus("set_library", {savedAt, text});

    const transfer = crypto.randomUUID();
    let part = 0;
    for (let start = 0; start < text.length;) {
      // Even if every character needs six JSON escape bytes, the request fits uHTTPd.
      let end = Math.min(start + 8192, text.length);
      if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
      const last = end === text.length;
      const result = await ubus("set_library", {savedAt, transfer, part, last, text:text.slice(start,end)});
      if (!result.ok || last) return result;
      start = end;
      part++;
    }
  }

  // CAKE tins and WAN load as the bridge reports them: rates from the difference between two status reads.
  const history = [];
  const NAMES = ["Bulk","Best effort","Video","Voice"];
  function cakeAndWan(st) {
    const now = Date.now();
    history.push({at:now, st});
    while (history.length > 1 && now-history[0].at>11000) history.shift();
    const back = s => history.find(h => now - h.at <= s*1000 + 500) || history[0];
    const short = history.slice(0,-1).find(h => now-h.at<=2500) || history.at(-2) || history[0];
    const old2 = short.st, old10 = back(10).st, span2 = Math.max(.001, (now - short.at)/1000);
    function dir(key) {
      const q = st[key];
      if (!q) return null;
      const o2 = old2[key], o10 = old10[key];
      const same = o => o && o.handle === q.handle && o.kind === q.kind && o.queues === q.queues && o.tins.length === q.tins.length && q.tins.every((tin,i)=>tin.name===o.tins[i].name);
      const tins = q.tins.map((t, i) => {
        const a = same(o2) ? o2.tins[i] : t, b = same(o10) ? o10.tins[i] : t;
        return {name:q.engine ? t.name : NAMES[i] || t.name, thresholdKbps:Math.round(t.threshold_kbit),
          rateKbps:Math.round(Math.max(0, t.sent_bytes - a.sent_bytes)*8/span2/100)/10, pps:Math.round(Math.max(0, t.sent_packets - a.sent_packets)/span2*10)/10,
          packets10:Math.max(0, t.sent_packets - b.sent_packets), drops10:Math.max(0, t.drops - b.drops), marks10:Math.max(0, t.ecn_marks - b.ecn_marks), dropsTotal:t.drops, marksTotal:t.ecn_marks,
          avgDelayUs:t.avg_delay_us, peakDelayUs:t.peak_delay_us, baseDelayUs:null, backlogBytes:t.backlog_bytes, flows:0};
      });
      const wanKey=key==="upload"?"tx_bytes":"rx_bytes";
      const noCount=st.enabled && !q.unlimited && now-back(10).at>=9500 && same(o10) &&
        st.wan?.[wanKey]-old10.wan?.[wanKey]>1048576 && q.tins.length>0 &&
        q.tins.every((t,i)=>t.sent_packets===o10.tins[i]?.sent_packets);
      return {device:q.handle, engine:q.engine || null, unlimited:q.unlimited, noCount, rateKbps:Math.round(q.rate_kbit), diffserv:q.diffserv, totalKbps:tins.reduce((n, t) => n + t.rateKbps, 0), tins};
    }
    const o = old2.wan || {}, w = st.wan || {};
    const wan = (o.rx_bytes != null && w.rx_bytes != null && now > short.at) ?
      {downKbps:Math.round(Math.max(0, w.rx_bytes - o.rx_bytes)*8/span2/100)/10, upKbps:Math.round(Math.max(0, w.tx_bytes - o.tx_bytes)*8/span2/100)/10} : null;
    const up = dir("upload"), down = dir("download");
    return {measuring:now===short.at, cake:{up, down, active:Boolean(st.enabled && (up || down))}, wan};
  }

  AFQ.cakeAndWan = cakeAndWan;

  const json = (obj, status) => new Response(JSON.stringify(obj), {status:status || 200, headers:{"Content-Type":"application/json"}});
  window.fetch = async function(url, opts) {
    const m = String(url).match(/^http:\/\/127\.0\.0\.1:(8797|8798)(\/[^?#]*)/);
    if (!m) return realFetch(url, opts);
    const port = m[1], path = m[2], method = String(opts?.method || "GET").toUpperCase();
    let body = null;
    try { body = opts?.body ? JSON.parse(opts.body) : null; } catch {}
    try {
      if (port === "8798") {
        if (path === "/recent-hostnames" && method === "GET") {
          const device = new URL(String(url)).searchParams.get("device");
          return json(await ubus("recent_hostnames", device ? { device } : {}, "anyflowqos", opts?.signal));
        }
        if (path === "/connections") {
          const rows = await connectionSnapshot(opts?.signal);
          window.afqApplicationView?.indexRows(rows);
          return json({...rows, host:"this router", devices:rows.devices ?? 0});
        }
        if (path === "/config") {
          if(method!=="POST"){
            const config=await ubus("get_config",{});
            if(Array.isArray(config.devices)) AFQ.devices=config.devices;
            return json(config);
          }
          const write=configQueue.then(async()=>{
          const result=await ubus("set_config",body);
          if(!result.ok)return json(result);
          if(!result.revision)return json({ok:false,error:"Router did not acknowledge the configuration revision."});
          const until=Date.now()+18000;
          do{
            const current=await ubus("get_config",{});
            if(current.revision!==result.revision)return json({ok:false,error:"A newer change replaced this save."});
            if(current.applied)return json(result);
            await new Promise(resolve=>setTimeout(resolve,350));
          }while(Date.now()<until);
          return json({ok:false,error:"Settings saved. Router application could not be confirmed."});
          });
          configQueue=write.catch(()=>{});
          return await write;
        }
        if (path === "/status") return json(await ubus("status", {}, "anyflowqos", opts?.signal));
        if (path === "/history") return json(await ubus("history"));
        if (path === "/marking") return json(await ubus("rules"));
        if (path === "/marking/live") return json({ok:true, message:"The router recognizes connections by itself."});
      }
      // Analyze flow: the router records the selected connection from its own counters (rpcd "observe").
      // Errors come back as the collector's HTTP codes (404 unknown recording, 409 busy or not active).
      if (port === "8797" && path === "/observe") {
        // Only the fields rpcd declares (it rejects unknown arguments such as the PC's packetExport).
        const b = body || {}, args = {action: b.action};
        for (const k of ["id", "peer", "seconds"]) if (b[k] !== undefined) args[k] = b[k];
        const r = await ubus("observe", args);
        return r.error ? json(r, Number(r.error) || 500) : json(r);
      }
      if (port === "8797" && path === "/library")
        return json(method === "POST" ? await saveLibrary(body) : await ubus("get_library"));
      // Everything else lives on the PC collector (Analyze recordings, packet sizes, owner lookups).
      return json({error:"needs the AnyFlowQoS PC collector"}, 503);
    } catch (error) {
      return json({error:String(error.message || error)}, 502);
    }
  };
})();

// Flow group queues. Gaming (tagged VA 44) and Voice (EF 46) are both low latency: they share CAKE's Voice tier, and
// the Hybrid engine gives them separate lanes. "Low latency" is the old single choice (saved before the split).
function isLowLatency(q){ return /^(Gaming|Game lane|Voice|Low latency)\b/.test(String(q || "")); }
function queueLabel(q){ return ({Gaming:"Low latency (Games)", Voice:"Low latency (Voice)"})[q] || q; }
// One-time move of old "Low latency" groups: Voice when the group's name or one of its flows' names looks like a voice
// app, otherwise Gaming (same rule as the router's lib.uc migrate_queues). Changes groups in place; returns what moved.
const VOICE_APP_NAMES=/discord|teamspeak|mumble|ventrilo|zoom|\bteams\b|whatsapp|facetime|skype|webex|signal|voice|\bcalls?\b|voip/i;
function migrateLowLatencyGroups(groups, profiles){
  const moved=[];
  for(const [name,g] of Object.entries(groups || {})){
    if(g?.queue!=="Low latency")continue;
    const voice=VOICE_APP_NAMES.test(name) || Object.values(profiles || {}).some(p=>p?.group===name && VOICE_APP_NAMES.test(p.name || ""));
    g.queue=voice?"Voice":"Gaming";
    moved.push({name,queue:g.queue});
  }
  return moved;
}
