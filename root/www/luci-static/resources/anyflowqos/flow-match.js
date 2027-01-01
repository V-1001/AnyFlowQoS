"use strict";
// Cross-server flow recognition.
//
// One saved flow describes a game or app, not one server. Each profile is generalized from
// what the user saved (recordings plus servers in Observed servers):
//   owner  - the network owner (ASN) of its servers, weighted down for shared clouds
//   ports  - exact ports seen, the band between them, and their neighborhood
//   shape  - steady two-way traffic and the upload frame size, which comes from this client
//            (download volume depends on the match or channel population, so it is not used)
//   link   - this device was just using the same flow, so a new nearby connection is likely
//            the next match, lobby or channel
// Evidence is added up. A connection is recognized at RECOGNIZE_AT points if one profile
// clearly leads. A recognized server that is not saved yet is offered under Potential servers
// in the Flow library; it only starts counting as evidence once the user adds it.


// Process names are shown for context but never scored, so the result predicts what a router
// (which cannot see processes) will do.

const RECOGNIZE_AT = 70;
const LEAD_NEEDED = 15;
const LINK_SECONDS = 120;
const POTENTIAL_LIMIT = 50;
const WEB_PORTS = new Set([80, 443, 53, 853, 8080, 8443]);
const recentByProfile = new Map();
const ownerCache = new Map();
// Per-connection memory on a page left open for days: keep the newest entries only (Maps keep insertion order).
function trimOldest(m, max){ while(m.size > max) m.delete(m.keys().next().value); }

// Potential servers shown for a flow: the router's own list (0.9.64.35+: recorded by the router with no page open, each
// with a join-signature snapshot) merged with any this page recorded in the library (older builds, the PC page).
// Servers already saved are left out. Newest first.
function potentialOf(profile){
  const own = profile?.potentialServers || [];
  const r = window.routerLearned, name = profile && typeof window.routerFlowName === "function" ? window.routerFlowName(profile.name) : null;
  const theirs = (name && r?.potential?.[name]) || [];
  if(!theirs.length)return own;
  const hidden = new Set(profile.servers || []);
  const byServer = new Map(own.map(item => [item.server, item]));
  for(const item of theirs){
    if(!item?.server || hidden.has(item.server))continue;
    const mine = byServer.get(item.server);
    byServer.set(item.server, !mine ? item : {...mine,
      hits:Math.max(mine.hits || 0, item.hits || 0),
      firstSeen:[mine.firstSeen, item.firstSeen].filter(Boolean).sort()[0],
      lastSeen:[mine.lastSeen, item.lastSeen].filter(Boolean).sort().pop(),
      bestScore:Math.max(mine.bestScore || 0, item.bestScore || 0) || undefined,
      owner:mine.owner || item.owner, join:mine.join || item.join, by:"router"});
  }
  return [...byServer.values()].filter(item => !hidden.has(item.server))
    .sort((a, b) => String(b.lastSeen || "").localeCompare(String(a.lastSeen || ""))).slice(0, POTENTIAL_LIMIT);
}
// Tells the router about Add (take) / Dismiss for servers of one flow, so its own list follows the library.
function tellRouterPotential(op, profile, servers){
  if(typeof window.routerPotential === "function" && profile && servers.length)window.routerPotential(op, profile.name, servers);
}

function ipv4Parts(ip){
  const parts = String(ip || "").split(".").map(Number);
  return parts.length === 4 && parts.every(n => Number.isInteger(n) && n >= 0 && n <= 255) ? parts : null;
}
function prefix16(ip){
  const v4 = ipv4Parts(ip);
  if(v4)return v4[0]+"."+v4[1];
  const v6 = String(ip || "").replace(/^\[|\]$/g, "").toLowerCase();
  return v6.includes(":") ? v6.split(":").slice(0, 3).join(":") : null;
}
function ownerOf(item){
  return item?.owner || ownerCache.get(item?.ip) || null;
}
function median(values){
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if(!sorted.length)return null;
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid-1] + sorted[mid]) / 2;
}

// "ip:port / TCP" strings in profile.servers, as app.js writes them.
function parseServer(text){
  const match = /^(.*):(\d+) \/ (TCP|UDP)$/.exec(String(text));
  return match ? {ip:match[1].replace(/^\[|\]$/g, ""), port:Number(match[2]), protocol:match[3]} : null;
}
function savedServers(profile){
  return (profile.servers || []).map(text => {
    const server = parseServer(text);
    return server && {...server, owner:profile.serverOwners?.[text] || ownerCache.get(server.ip) || undefined};
  }).filter(Boolean);
}
// Recordings retain their original peer for history. A removed peer no longer supplies a saved server rule.
function recordedServerRefs(profile){
  const samples=observations(profile);
  if(!profile.removedRecordedServers?.length)return samples;
  const hidden=new Set(profile.removedRecordedServers);
  for(const server of profile.servers || [])hidden.delete(server);
  return samples.filter(sample=>!hidden.has(endpoint(sample)));
}
function profileModel(profile){
  const model = {};
  // Only what the user saved teaches the matcher: recordings plus servers in Observed servers.
  // Potential servers (recent matches) never feed back into scoring.
  const refs = [...recordedServerRefs(profile), ...savedServers(profile)];
  for(const ref of refs){
    if(!ref?.protocol || !ref.ip || !afqPorts.allows(profile,ref.protocol,ref.port) || !Number.isFinite(Number(ref.port)) || multicast(ref.ip))continue;
    const m = model[ref.protocol] ??= {ports:new Set(), ips:new Set(), prefixes:new Set(), owners:new Map(), upMeans:[], learned:0, saved:0};
    m.ports.add(Number(ref.port));
    m.ips.add(ref.ip);
    const p16 = prefix16(ref.ip);
    if(p16)m.prefixes.add(p16);
    const owner = ownerOf(ref);
    if(owner?.asn)m.owners.set(owner.asn, owner);

    ref.learnedAt ? m.learned++ : m.saved++;
  }
  for(const sample of observations(profile)){
    if(model[sample.protocol] && afqPorts.allows(profile,sample.protocol,sample.port) && Number.isFinite(sample.meanFrameBytes?.up))model[sample.protocol].upMeans.push(sample.meanFrameBytes.up);
  }
  for(const m of Object.values(model)){
    const ports = [...m.ports];
    m.minPort = Math.min(...ports);
    m.maxPort = Math.max(...ports);
    m.upMean = median(m.upMeans);
    m.margin = Math.max(25, Math.round((m.maxPort - m.minPort) / 4));
    // Games that pick ports at random give a wide, sparse set of ports. A range built from
    // them would match almost anything, so only a tight cluster counts as a port range.
    m.scattered = m.ports.size >= 2 && m.maxPort - m.minPort > Math.max(300, 100 * m.ports.size);
  }
  return model;
}

function interactive(sample){
  if(!sample || multicast(sample.ip))return false;
  if((sample.twoWaySeconds || 0) >= 5)return true;
  const seconds = sample.activeSeconds || sample.durationSeconds || 0;
  return sample.protocol === "UDP" && seconds > 0 && sample.packets?.up >= 10 && sample.packets?.down >= 10 &&
    (sample.packets.up + sample.packets.down) / seconds >= 20;
}

// Returns {score, parts:[{points, text}], rejected?}.
function deviceLink(key,sample){
  return JSON.stringify([key,sample.deviceMac||sample.device||"local"]);
}
function scoreAgainst(model, sample, key, profile){
  const m = model[sample.protocol];
  if(!m)return null;
  const port = Number(sample.port);
  if(WEB_PORTS.has(port))return {score:0, parts:[], rejected:"shared port "+port+" needs direct evidence"};
  if(!interactive(sample))return {score:0, parts:[], rejected:"no steady two-way traffic yet"};
  const parts = [];
  const add = (points, text) => { if(points)parts.push({points, text}); };

  const owner = ownerOf(sample);
  const knownOwner = owner?.asn && m.owners.get(owner.asn);
  const samePrefix = m.prefixes.has(prefix16(sample.ip));
  let networkPoints = 0;
  if(knownOwner){
    networkPoints = knownOwner.shared ? 15 : 45;
    add(networkPoints, (knownOwner.shared ? "shared host " : "network ")+knownOwner.org+" (AS"+knownOwner.asn+")");
    if(knownOwner.shared && samePrefix){ add(15, "same "+prefix16(sample.ip)+".x range"); networkPoints += 15; }
  }else if(samePrefix && !owner){
    add(15, "same "+prefix16(sample.ip)+".x range"); networkPoints = 15;
  }

  let portPoints = 0;
  // A potential server can vouch only for itself (same IP, port and protocol). It never widens
  // the port band or network list, so an unreviewed match cannot spread to other servers.
  const potentialSelf = potentialOf(profile).some(item => item.server === endpoint(sample)) && !m.ports.has(port);
  if(potentialSelf){ portPoints = 30; add(30, "this exact server matched before (in Potential servers)"); }
  else if(m.ports.has(port)){ portPoints = 30; add(30, sample.protocol+" port "+port+" seen before"); }
  else if(m.scattered){ /* ports vary too much to be evidence */ }
  else if(m.ports.size >= 2 && port >= m.minPort - m.margin && port <= m.maxPort + m.margin){ portPoints = 25; add(25, "port "+port+" inside saved port band "+m.minPort+"–"+m.maxPort); }
  else if([...m.ports].some(p => Math.abs(p - port) <= 100)){ portPoints = 15; add(15, "port "+port+" near saved ports"); }
  else if(port >= 1024 && [...m.ports].some(p => p >= 1024 && Math.floor(p/1000) === Math.floor(port/1000))){ portPoints = 10; add(10, "port "+port+" in the same range"); }

  add(15, "steady two-way traffic");
  // The older behavioral matcher (directional frame sizes and packet rates against saved
  // recording windows) is one more piece of evidence here, not a decision on its own.
  if(profile && typeof liveMatchReason === "function" && sample.captureId &&
     observations(profile).some(ref => ref.protocol === sample.protocol && liveMatchReason(ref, sample)))
    add(15, "traffic pattern matches a saved recording");
  const up = sample.meanFrameBytes?.up;
  if(Number.isFinite(up) && m.upMean){
    const ratio = up / m.upMean;
    if(ratio >= .5 && ratio <= 2)add(10, "upload packets "+Math.round(up)+" B like saved "+Math.round(m.upMean)+" B");
    else if(ratio < 1/3 || ratio > 3)add(-15, "upload packets "+Math.round(up)+" B unlike saved "+Math.round(m.upMean)+" B");
  }

  const recent = recentByProfile.get(deviceLink(key,sample));
  if(recent && Date.now() - recent.at <= LINK_SECONDS * 1000 && recent.endpoint !== endpoint(sample) && (networkPoints || portPoints))
    add(25, "this device just used this flow (likely a new match, lobby or channel)");

  return {score:parts.reduce((n, p) => n + p.points, 0), parts};
}

// Returns {key, profile, reason, score} for a confident match, or {reason} explaining why not.
function recognizeFlow(sample){
  const results = [];
  for(const [key, profile] of Object.entries(state.profiles)){
    if(profile.enabled === false || !afqPorts.allows(profile,sample.protocol,sample.port) || !flowMatchEligible(profile,sample.deviceMac))continue;
    const result = scoreAgainst(profileModel(profile), sample, key, profile);
    if(result)results.push({key, profile, ...result});
  }
  results.sort((a, b) => b.score - a.score);
  const [best, second] = results;
  const explain = r => r.parts.map(p => (p.points > 0 ? "+" : "")+p.points+" "+p.text).join(" · ");
  if(!best)return {reason:"No saved flow uses "+sample.protocol};
  if(best.score < RECOGNIZE_AT)
    return {reason:"Closest saved flow "+best.profile.name+" scored "+best.score+"/"+RECOGNIZE_AT+(best.rejected ? " ("+best.rejected+")" : best.parts.length ? " · "+explain(best) : "")};
  if(second && second.score >= RECOGNIZE_AT && best.score - second.score < LEAD_NEEDED)
    return {reason:"Matches several saved flows ("+best.profile.name+" "+best.score+", "+second.profile.name+" "+second.score+")"};
  return {key:best.key, profile:best.profile, score:best.score,
    reason:"Cross-server match "+best.score+"/"+RECOGNIZE_AT+" · "+explain(best)};
}

// Remember that this device is using the flow. A recognized server that is not saved yet is
// offered under Potential servers; it only joins Observed servers when the user adds it.
const suggestedConnections = new Set();
function noteRecognized(key, sample, score, connectionId){
  if(score==null)recentByProfile.set(deviceLink(key,sample), {at:Date.now(), endpoint:endpoint(sample)});
  // Router rows: the router keeps Potential servers itself (0.9.64.35+), so the page only shows its list.
  if(sample?.source === "router" && window.routerLearned?.potential)return;
  const profile = state.profiles[key];
  if(!profile || !connectionId || suggestedConnections.has(connectionId) || multicast(sample.ip))return;
  suggestedConnections.add(connectionId); trimOldest(suggestedConnections, 2000);
  const server = endpoint(sample);
  if(profile.servers?.includes(server) ||
     observations(profile).some(ref => endpoint(ref) === server))return;
  const now = new Date().toISOString();
  const list = (profile.potentialServers || []).slice();
  const i = list.findIndex(item => item.server === server);
  const entry = i >= 0 ? {...list[i]} : {server, protocol:sample.protocol, ip:sample.ip, port:Number(sample.port), firstSeen:now, hits:0};
  entry.lastSeen = now;
  entry.hits += 1;
  entry.owner = ownerOf(sample) || entry.owner;
  if(score != null)entry.bestScore = Math.max(entry.bestScore || 0, score);
  entry.method = score != null ? "cross-server score" : entry.method || "traffic pattern";
  if(i >= 0)list.splice(i, 1);
  list.unshift(entry);
  saveProfile(key, {...profile, potentialServers:list.slice(0, POTENTIAL_LIMIT)});
  if(!entry.join)snapshotPotentialJoin(key, server);
}
// Join-signature snapshot for a Potential server (router build): how the connection started, taken while the router
// still holds its opening, and kept with the entry so Add can put it in the flow's Join signatures later.
function snapshotPotentialJoin(key, server){
  if(!window.afqJoins || !afqJoins.remoteOf(server))return;
  if(afqJoins.lowLatency && !afqJoins.lowLatency(state.profiles[key]))return;   // 0.9.64.96: Gaming / Voice flows only
  afqJoins.lookupServer(server).then(r => {
    const profile = state.profiles[key];
    const list = (profile?.potentialServers || []).slice(), i = list.findIndex(item => item.server === server);
    if(!r.sig || i < 0 || list[i].join)return;
    list[i] = {...list[i], join:{sig:r.sig, at:new Date().toISOString()}};
    saveProfile(key, {...profile, potentialServers:list});
  }, () => {});
}
// "↑50 ↓50 … · header words" for a saved snapshot.
function joinSnapshotText(join){
  const d = join?.sig && window.afqJoins ? afqJoins.describe(join.sig) : null;
  return d ? d.opening+(d.markers.length ? ' · '+d.markers.join("; ") : '') : '';
}
function saveProfile(key, profile){
  const profiles = {...state.profiles, [key]:profile};
  try{ localStorage.setItem("anyflow-demo-v1", JSON.stringify({...state, profiles})); state.profiles = profiles; }catch{ return false; }
  refreshLibrarySoon();
  return true;
}
let libraryTimer = null;
function refreshLibrarySoon(){
  clearTimeout(libraryTimer);
  libraryTimer = setTimeout(() => { if(typeof renderLibrary === "function")renderLibrary(); }, 500);
}
// Still matched and active: keep the device link fresh.
function noteActive(key, sample){
  const recent = recentByProfile.get(deviceLink(key,sample));
  if(recent && recent.endpoint === endpoint(sample))recent.at = Date.now();
}

// Earlier builds auto-added "learned" servers. Turn those into suggestions instead.
function migrateLearned(){
  for(const [key, profile] of Object.entries(state.profiles)){
    if(!profile.learnedServers)continue;
    const {learnedServers, ...rest} = profile;
    const list = (rest.potentialServers || []).slice();
    for(const item of learnedServers){
      const server = endpoint(item);
      if(rest.servers?.includes(server) || list.some(p => p.server === server))continue;
      list.push({server, protocol:item.protocol, ip:item.ip, port:Number(item.port), owner:item.owner,
        firstSeen:item.learnedAt, lastSeen:item.learnedAt, hits:1, bestScore:item.score, method:"cross-server score"});
    }
    saveProfile(key, {...rest, potentialServers:list.slice(0, POTENTIAL_LIMIT)});
  }
}

// Moves potential servers of ONE flow into its Observed servers (optionally with a note and as Match endpoints).
function addPotentialMany(key, servers, notes = {}, match = false, withJoins = true){
  const profile = state.profiles[key];
  const items = potentialOf(profile).filter(p => servers.includes(p.server));
  if(!items.length)return false;
  const now = new Date().toISOString(), list = items.map(i => i.server);
  const owners = {...profile.serverOwners}, dates = {...profile.manualServerDates}, written = {...profile.serverNotes};
  for(const i of items){ if(i.owner)owners[i.server] = i.owner; dates[i.server] = now; if(notes[i.server])written[i.server] = notes[i.server]; }
  // The snapshot moves with the server (serverJoins) and, unless unticked, joins the flow's Join signatures.
  const serverJoins = {...profile.serverJoins};
  let joins = profile.joins, joinInfo = profile.joinInfo;
  for(const i of items)if(i.join?.sig){
    serverJoins[i.server] = i.join;
    if(withJoins && window.afqJoins){
      const next = typeof withJoin === "function" ? withJoin({joins, joinInfo}, i.join.sig, "potential") : {joins: afqJoins.add({joins}, i.join.sig)};
      joins = next.joins; if(next.joinInfo)joinInfo = next.joinInfo;
    }
  }
  const saved = saveProfile(key, {...profile, serverJoins, ...(joins ? {joins, joinInfo} : {}),
    servers:[...new Set([...(profile.servers || []), ...list])],
    manualServers:[...new Set([...(profile.manualServers || []), ...list])],
    manualServerDates:dates, serverOwners:owners, serverNotes:written,
    matchingServers:match ? [...new Set([...(profile.matchingServers || []), ...list])] : profile.matchingServers,
    potentialServers:(profile.potentialServers || []).filter(p => !list.includes(p.server))});
  if(saved)tellRouterPotential("take", profile, items.filter(i => i.by === "router").map(i => i.server));
  return saved;
}
function dismissPotential(key, servers){
  const profile = state.profiles[key];
  if(!profile)return;
  const remaining=(profile.potentialServers || []).filter(p => !servers.includes(p.server));
  if(remaining.length !== (profile.potentialServers || []).length && !saveProfile(key,{...profile,potentialServers:remaining}))return;
  tellRouterPotential("dismiss", profile, servers);
}

function learnedSummaryHtml(key, profile, opened=false){
  const model = profileModel(profile);
  const potential = potentialOf(profile);
  const safeKey = escapeText(key);
  const unusual = item => {
    const m = model[item.protocol];
    if(!m)return "new protocol";
    const notes = [];
    if(item.owner?.asn && m.owners.size && !m.owners.has(item.owner.asn))notes.push("different network owner");
    if(m.ports.size && !m.ports.has(item.port) && (item.port < m.minPort - 100 || item.port > m.maxPort + 100))notes.push("port far from saved ports");
    return notes.join(", ");
  };
  return afqServers.html(key,profile,opened,model)+
    (potential.length ? '<details open class="library-potential"><summary>Potential servers ('+potential.length+')</summary><p><small>Review recent matches before adding them to Servers.</small></p>'+
      '<div class="library-candidate library-columns"><span>Server</span><span>Matches</span><span>Best score</span><span>Last seen</span></div>'+
      '<ul class="potential-servers"><li class="potential-head"><span></span><button type="button" data-add-all-potential="'+safeKey+'">Add all ('+potential.length+')…</button><button type="button" data-dismiss-all-potential="'+safeKey+'">Dismiss all</button></li>'+
      potential.map(item => {
        const odd=unusual(item), safe=escapeText(item.server);
        const owner=item.owner ? item.owner.org+" AS"+item.owner.asn : "Owner unknown";
        const extra=[owner,item.by==="router"?"Router":"",!item.bestScore?item.method:""].filter(Boolean);
        return '<li class="library-candidate"><div><code>'+safe+'</code><small>'+escapeText(extra.join(" · "))+'</small>'+
          (odd?'<strong>Unusual · '+escapeText(odd)+'</strong>':'')+
          (item.join?.sig?'<small class="join-snap">Join signature saved · '+escapeText(joinSnapshotText(item.join)||item.join.sig)+'</small>':'')+'</div>'+
          '<span><span class="library-narrow">Matches </span>'+escapeText(item.hits)+'</span>'+
          '<span><span class="library-narrow">Best score </span>'+escapeText(item.bestScore||"—")+'</span>'+
          '<span><span class="library-narrow">Last seen </span>'+libraryTimestamp(item.lastSeen)+'</span>'+
          '<div class="library-actions"><button type="button" data-add-potential="'+safeKey+'" data-server="'+safe+'" aria-label="Add '+safe+' to Servers">Add…</button>'+
          '<button type="button" data-dismiss-potential="'+safeKey+'" data-server="'+safe+'" aria-label="Dismiss '+safe+'">Dismiss</button></div></li>';
      }).join("")+'</ul></details>' : "");
}

// Same dialog style as the rest of the preview, with the note field right there.
function openAddPotential(key, server){
  const profile = state.profiles[key];
  const item = potentialOf(profile).find(p => p.server === server);
  if(!item)return;
  const owner = item.owner || ownerCache.get(item.ip);
  show('<h2>Add server to '+escapeText(profile.name)+'</h2><p><code>'+escapeText(server)+'</code></p>'+
    '<p>'+escapeText(owner ? owner.org+" (AS"+owner.asn+")" : "Network owner unknown")+' · matched '+item.hits+(item.hits === 1 ? ' time' : ' times')+
    (item.bestScore ? ' · best score '+item.bestScore : '')+'</p>'+
    '<p>Adding it to Servers saves it as observed evidence. Your port restrictions stay unchanged.</p>'+
    '<label>Server note (optional)<input id="potentialNote" type="text" maxlength="240" placeholder="e.g. Channel 33"></label>'+
    '<label><input id="potentialMatch" type="checkbox"> Match endpoint'+(typeof matchTip === "function" ? matchTip() : '')+'</label>'+
    '<p class="hint"><small>Match endpoint: connections to exactly this server and port get this flow right away, from the first packet.</small></p>'+
    potentialJoinHtml(profile, item)+
    '<button class="primary" id="potentialSave">Add server</button> <button id="potentialCancel">Cancel</button><p role="status" id="potentialStatus"></p>');
  const field = $("potentialNote");
  field.focus();
  const save = async () => {
    const note = field.value.trim(), match = $("potentialMatch").checked, withJoin = !!$("potentialJoin")?.checked;
    if(!addPotentialMany(key, [server], note ? {[server]:note} : {}, match, withJoin)){ $("potentialStatus").textContent = "Could not save in this browser."; return; }
    if(match){ if(typeof refreshPolicies === "function")refreshPolicies(); if(typeof confirmDialogSave === "function" && !await confirmDialogSave())return; }
    show('<h2>Server added</h2><p>'+escapeText(server)+(note ? ' · '+escapeText(note) : '')+' · '+escapeText(profile.name)+(match ? ' · Match endpoint' : '')+(withJoin ? ' · join signature added' : '')+'</p><button class="primary" id="potentialDone">Done</button>');
    $("dialogBack").hidden = true;
    $("potentialDone").onclick = () => dialog.close();
    if(typeof renderLibrary === "function")renderLibrary();
  };
  $("potentialSave").onclick = save;
  field.onkeydown = e => { if(e.key === "Enter"){ e.preventDefault(); save(); } };
  $("potentialCancel").onclick = () => dialog.close();
}

// The join option in the Add dialog: ticked when a snapshot exists and the flow has no matching signature yet.
function potentialJoinHtml(profile, item){
  if(!window.afqJoins || !afqJoins.remoteOf(item.server))return '';
  if(!item.join?.sig){
    const low = !afqJoins.lowLatency || afqJoins.lowLatency(profile);
    return '<p class="hint"><small>No join signature was captured for this server. '+(low ?
      'The router keeps one only while the connection\'s opening is still in its first-packet buffer; '+(item.protocol === 'TCP' ? 'TCP openings are captured from version 0.9.64.96 on, so a TCP server found before that has none.' : 'this one was found after its opening had left the buffer, or before join signatures were kept.') :
      escapeText(profile.name)+' is not in a Games or Voice group, and the router keeps join signatures only for those.')+'</small></p>';
  }
  const have = afqJoins.covered(profile, item.join.sig);
  return '<div class="join-option"><label><input id="potentialJoin" type="checkbox"'+(have ? ' disabled' : ' checked')+'> Also add its join signature to '+escapeText(profile.name)+'</label>'+
    '<p class="hint"><small>Opening: '+escapeText(joinSnapshotText(item.join))+' (saved '+escapeText(new Date(item.join.at).toLocaleString())+')'+
    (have ? '<br><strong>'+escapeText(profile.name)+' already has a matching join signature.</strong>' : '')+'</small></p></div>';
}
// Add all: every potential server of this one flow, after a warning.
function openAddAllPotential(key){
  const profile = state.profiles[key], potential = potentialOf(profile), list = potential.map(p => p.server);
  if(!list.length)return;
  const snaps = window.afqJoins ? potential.filter(p => p.join?.sig).length : 0;
  show('<h2>Add all potential servers to '+escapeText(profile.name)+'?</h2>'+
    '<p><strong>Warning: please be sure you want to add all '+list.length+' servers.</strong> They become evidence for this flow and can widen what it recognizes. Servers marked unusual (different network owner or far-off port) are included too.</p>'+
    '<p><small>Only '+escapeText(profile.name)+' is changed. Other flows keep their own potential servers.</small></p>'+
    '<label><input id="addAllMatch" type="checkbox"> Also make them all Match endpoints</label>'+
    (snaps ? '<label><input id="addAllJoins" type="checkbox" checked> Also add their join signatures ('+snaps+' saved; duplicates are skipped)</label>' : '')+
    '<button class="primary" id="addAllSave">Add all '+list.length+'</button> <button id="addAllCancel">Cancel</button><p role="status" id="addAllStatus"></p>');
  $("addAllCancel").onclick = () => dialog.close();
  $("addAllSave").onclick = async () => {
    const match = $("addAllMatch").checked;
    if(!addPotentialMany(key, list, {}, match, !!$("addAllJoins")?.checked)){ $("addAllStatus").textContent = "Could not save in this browser."; return; }
    if(match){ if(typeof refreshPolicies === "function")refreshPolicies(); if(typeof confirmDialogSave === "function" && !await confirmDialogSave())return; }
    show('<h2>Servers added</h2><p>'+list.length+' servers added to '+escapeText(profile.name)+(match ? ' as Match endpoints' : '')+'.</p><button class="primary" id="addAllDone">Done</button>');
    $("dialogBack").hidden = true;
    $("addAllDone").onclick = () => dialog.close();
    if(typeof renderLibrary === "function")renderLibrary();
  };
}

document.addEventListener("click", e => {
  const addAll = e.target.closest?.("[data-add-all-potential]");
  if(addAll){ openAddAllPotential(addAll.dataset.addAllPotential); return; }
  const add = e.target.closest?.("[data-add-potential]");
  if(add)openAddPotential(add.dataset.addPotential, add.dataset.server);
  const dismiss = e.target.closest?.("[data-dismiss-potential]");
  if(dismiss)dismissPotential(dismiss.dataset.dismissPotential, [dismiss.dataset.server]);
  const all = e.target.closest?.("[data-dismiss-all-potential]");
  if(all && confirm("Dismiss every potential server for this flow? A server can appear again when a new connection matches this flow."))
    dismissPotential(all.dataset.dismissAllPotential, potentialOf(state.profiles[all.dataset.dismissAllPotential]).map(p => p.server));
});

// Saved observations and servers made before owner lookup existed: ask the local collector once.
async function backfillOwners(){
  migrateLearned();
  // On the router (LuCI) there is no PC collector; the router's rows already carry the network owner.
  if(window.AFQ?.router)return true;
  const missing = [...new Set(Object.values(state.profiles).flatMap(p => [...observations(p), ...savedServers(p)])
    .filter(s => s?.ip && !s.owner && !ownerCache.has(s.ip) && !multicast(s.ip)).map(s => s.ip))].slice(0, 256);
  if(!missing.length)return true;
  try{
    const response = await fetch("http://127.0.0.1:8797/owners", {method:"POST", body:JSON.stringify({ips:missing}), signal:AbortSignal.timeout(10000)});
    if(!response.ok)return false;
    const {ready, owners} = await response.json();
    if(!ready)return false;
    for(const ip of missing)ownerCache.set(ip, owners[ip] || null);
    trimOldest(ownerCache, 5000);
    const profiles = Object.fromEntries(Object.entries(state.profiles).map(([key, p]) => {
      const fill = s => s?.ip && !s.owner && owners[s.ip] ? {...s, owner:owners[s.ip]} : s;
      const samples = p.samples?.map(fill);
      return [key, {...p, ...(samples ? {samples} : {}), ...(p.sample ? {sample:fill(p.sample)} : {})}];
    }));
    localStorage.setItem("anyflow-demo-v1", JSON.stringify({...state, profiles}));
    state.profiles = profiles;
    refreshLibrarySoon();
    return true;
  }catch{ return false; }
}
let ownersFilled = false, ownersPending = null;
function ensureOwners(){
  if(ownersFilled || ownersPending)return;
  ownersPending = backfillOwners().then(done => { ownersFilled = done; ownersPending = null; });
}

// Device link survives page reloads in this tab.
try{
  for(const [key, value] of Object.entries(JSON.parse(sessionStorage.getItem("anyflow-recent-flows")) || {}))recentByProfile.set(key, value);
}catch{}
setInterval(() => {
  try{ sessionStorage.setItem("anyflow-recent-flows", JSON.stringify(Object.fromEntries(recentByProfile))); }catch{}
}, 5000);

// Recognition log: data/recognition-log.jsonl in the project folder, written by the collector.
// Records every change of decision, plus unrecognized steady two-way connections every 30 s.
const lastDecision = new Map();
const lastMissLog = new Map();
let logQueue = [];
function logDecisions(rows){
  if(window.AFQ?.router)return;   // LuCI has no collector to send the log to
  const now = Date.now();
  for(const row of rows){
    if(!row.sample)continue;
    const id = row.protocol+" "+row.local+" "+row.remote;
    const decision = row.profileKey || null;
    const steady = (row.sample.twoWaySeconds || 0) >= 7;
    const changed = lastDecision.has(id) ? lastDecision.get(id) !== decision : Boolean(decision || steady);
    const miss = !decision && steady && now - (lastMissLog.get(id) || 0) >= 30000;
    if(!changed && !miss)continue;
    lastDecision.delete(id); lastDecision.set(id, decision);
    if(miss){ lastMissLog.delete(id); lastMissLog.set(id, now); }
    trimOldest(lastDecision, 2000); trimOldest(lastMissLog, 2000);
    logQueue.push({t:new Date(now).toISOString(), process:row.name, protocol:row.protocol, local:row.local, remote:row.remote,
      owner:row.sample.owner ? row.sample.owner.org+" AS"+row.sample.owner.asn : null,
      decision:decision ? state.profiles[decision]?.name || decision : null, queue:row.queue,
      twoWaySeconds:row.sample.twoWaySeconds, up:row.sample.meanFrameBytes?.up, down:row.sample.meanFrameBytes?.down, pps:row.sample.pps,
      reason:String(row.explanation || "").split(" · Preview queue: ")[1] || row.explanation});
  }
  if(logQueue.length > 500)logQueue = logQueue.slice(-500);
}
setInterval(async () => {
  // The recognition log lives in the PC project folder (collector only); LuCI has nowhere to send it.
  if(window.AFQ?.router){ logQueue = []; return; }
  if(!logQueue.length)return;
  const events = logQueue;
  logQueue = [];
  try{
    const response = await fetch("http://127.0.0.1:8797/events", {method:"POST", body:JSON.stringify({events}), signal:AbortSignal.timeout(8000)});
    if(!response.ok)throw new Error();
  }catch{ logQueue = events.concat(logQueue).slice(-500); }
}, 5000);
