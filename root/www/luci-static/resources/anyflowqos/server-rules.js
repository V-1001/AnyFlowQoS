"use strict";
// Hand-added server rules: single IPs or IP ranges, optional port ranges, per flow.
// A rule with match:true is a hard rule, checked right after exact Match endpoint rules.
// Stored on the profile as serverRules: [{id, net, ports:[[lo,hi]], protocol, note, match, added}].

const RULE_MIN_PREFIX = {4:12, 6:32};   // broader ranges than this are refused
const ANY = "any";                       // port-only rule: any server
const ANY_MAX_PORTS = 5000;
// Port-only rules are less precise, so they need real game ports: no well-known ports, limited span.
function anyServerProblem(ports){
  if(!ports.length)return "Enter servers, ports, or both.";
  if(ports.some(([lo]) => lo < 1024))return "Port-only rules cannot include ports below 1024 (web, DNS and other common services use them). Add server IPs too.";
  const span = ports.reduce((sum, [lo, hi]) => sum + hi - lo + 1, 0);
  if(span > ANY_MAX_PORTS)return "Port-only rules can cover at most "+ANY_MAX_PORTS+" ports. Narrow the range or add server IPs.";
  return "";
}
const RULE_TIP = "Hard rule: any connection to these servers and ports gets this flow’s priority right away. The other checks are skipped.";

function ipToBig(ip){
  ip = String(ip).trim().replace(/^\[|\]$/g, "");
  if(/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)){
    const parts = ip.split(".").map(Number);
    if(parts.some(p => p > 255))return null;
    return {v:4, n:parts.reduce((acc, p) => (acc << 8n) + BigInt(p), 0n)};
  }
  if(!ip.includes(":") || !/^[0-9a-f:.]+$/i.test(ip))return null;
  let [head, tail = null] = ip.split("::");
  if(ip.split("::").length > 2)return null;
  const groups = s => s ? s.split(":") : [];
  let left = groups(head), right = tail === null ? [] : groups(tail);
  const fixV4 = list => {
    const last = list[list.length-1];
    if(last && last.includes(".")){
      const v4 = ipToBig(last);
      if(!v4 || v4.v !== 4)return null;
      list.splice(-1, 1, (v4.n >> 16n).toString(16), (v4.n & 0xffffn).toString(16));
    }
    return list;
  };
  if(tail === null){ if(!fixV4(left))return null; } else if(!fixV4(right))return null;
  const missing = 8 - left.length - right.length;
  if(tail === null ? missing !== 0 : missing < 1)return null;
  const all = [...left, ...Array(tail === null ? 0 : missing).fill("0"), ...right];
  if(all.some(g => !/^[0-9a-f]{1,4}$/i.test(g)))return null;
  return {v:6, n:all.reduce((acc, g) => (acc << 16n) + BigInt(parseInt(g, 16)), 0n)};
}

// "1.2.3.4", "1.2.3.0/24", "2001:db8::/48" -> {v, base, bits, text}
function parseNet(text, {allowBroad = false} = {}){
  const [ipText, bitsText, extra] = String(text).trim().split("/");
  if(extra !== undefined)return {error:"Use one / per range, like 198.51.100.0/24."};
  const ip = ipToBig(ipText);
  if(!ip)return {error:"\""+String(text).trim()+"\" is not an IP address or range."};
  const max = ip.v === 4 ? 32 : 128;
  const bits = bitsText === undefined ? max : Number(bitsText);
  if(!Number.isInteger(bits) || bits < 0 || bits > max)return {error:"\""+String(text).trim()+"\" has an invalid range size."};
  if(!allowBroad && bits < RULE_MIN_PREFIX[ip.v])
    return {error:"\""+String(text).trim()+"\" is too broad. Use /"+RULE_MIN_PREFIX[ip.v]+" or narrower"+(ip.v === 4 ? " (about one million addresses at most)." : ".")};
  const shift = BigInt(max - bits);
  const base = (ip.n >> shift) << shift;
  return {v:ip.v, base, bits, text:bitsText === undefined ? ipText.trim() : ipText.trim()+"/"+bits};
}

// "" -> [] (any port); "7000-8000, 2099" -> [[7000,8000],[2099,2099]]
function parsePorts(text){
  const out = [];
  for(const part of String(text).split(/[,\s]+/).filter(Boolean)){
    const m = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(part);
    const lo = m && Number(m[1]), hi = m && Number(m[2] ?? m[1]);
    if(!m || lo < 1 || hi > 65535 || lo > hi)return {error:"\""+part+"\" is not a port or port range (1-65535)."};
    out.push([lo, hi]);
  }
  return {ports:out};
}

function portsText(ports){
  return ports?.length ? ports.map(([lo, hi]) => lo === hi ? String(lo) : lo+"-"+hi).join(", ") : "any port";
}
function ruleText(rule){
  return (rule.net === ANY ? "Any server" : rule.net)+" · "+(rule.protocol === "Both" ? "TCP/UDP" : rule.protocol)+" · "+portsText(rule.ports);
}

function ruleCovers(rule, sample){
  if(rule.protocol !== "Both" && rule.protocol !== sample.protocol)return false;
  if(rule.net === ANY)return rule.ports?.length > 0 && rule.ports.some(([lo, hi]) => sample.port >= lo && sample.port <= hi);
  const net = parseNet(rule.net), ip = ipToBig(sample.ip);
  if(net.error || !ip || ip.v !== net.v)return false;
  const shift = BigInt((net.v === 4 ? 32 : 128) - net.bits);
  if(((ip.n >> shift) << shift) !== net.base)return false;
  return !rule.ports?.length || rule.ports.some(([lo, hi]) => sample.port >= lo && sample.port <= hi);
}

// Hard-rule lookup used by the live table: every active flow with a ticked rule covering this connection.
function matchServerRules(sample){
  const hits = [];
  for(const [key, profile] of Object.entries(state.profiles)){
    if(profile.enabled === false)continue;
    const covering = (profile.serverRules || []).filter(r => r.match && ruleCovers(r, sample));
    const rule = covering.find(r => r.net !== ANY) || covering[0];
    if(rule)hits.push({key, profile, rule});
  }
  // A rule naming servers beats a port-only rule on another flow.
  return hits.some(h => h.rule.net !== ANY) ? hits.filter(h => h.rule.net !== ANY) : hits;
}

function serverRulesHtml(key, profile){
  const id = escapeText(key), rules = profile.serverRules || [];
  return '<h3>Server rules added by hand</h3>'+
    (rules.length ? '<ul class="server-notes server-rules">'+rules.map(rule => {
      const rid = escapeText(rule.id);
      return '<li><code>'+escapeText(ruleText(rule))+'</code>'+(rule.note ? ' <span class="rule-note">'+escapeText(rule.note)+'</span>' : '')+
        ' <label><input type="checkbox" data-rule-match="'+id+'" data-rule="'+rid+'" '+(rule.match ? 'checked' : '')+'> Match endpoint'+matchTip(RULE_TIP)+'</label>'+
        ' <button type="button" data-remove-rule="'+id+'" data-rule="'+rid+'">Remove</button></li>';
    }).join("")+'</ul>' : '<p>Add servers a game maker publishes, without waiting for them to show up.</p>')+
    '<p><button type="button" data-add-rules="'+id+'">Add servers by hand…</button>'+
'</p>';
}

function openAddRules(key){
  const profile = state.profiles[key];
  if(!profile)return;
  show('<h2>Add servers by hand · '+escapeText(profile.name)+'</h2>'+
    '<p>Enter servers the game maker publishes. Use one per line: a single IP (<code>198.51.100.1</code>) or a range (<code>198.51.100.0/24</code>).</p>'+
    '<label>IPs or ranges (optional)<textarea id="ruleNets" rows="4" placeholder="198.51.100.0/24 · leave empty to match these ports on any server"></textarea></label>'+
    '<label>Ports (optional)<input id="rulePorts" type="text" placeholder="e.g. 7000-8000, 2099 · leave empty for any port"></label>'+
    '<label>Protocol<select id="ruleProtocol"><option>UDP</option><option>TCP</option><option value="Both">TCP and UDP</option></select></label>'+
    '<label>Note (optional)<input id="ruleNote" type="text" maxlength="240" placeholder="e.g. Riot published game servers"></label>'+
    '<label><input id="ruleMatch" type="checkbox" checked> Match endpoint'+matchTip(RULE_TIP)+'</label>'+
    '<p class="hint"><small><strong>Most precise:</strong> servers and ports. <strong>Servers only:</strong> everything from those servers. <strong>Ports only:</strong> least precise, because other apps can use the same ports, so it is limited to ports 1024 and up and at most '+ANY_MAX_PORTS+' ports. Ranges larger than /12 are refused.</small></p>'+
    '<button class="primary" id="saveRules">Add servers</button><p role="status" id="ruleStatus"></p>');
  $("ruleNets").focus();
  $("saveRules").onclick = async () => {
    const status = $("ruleStatus");
    const nets = $("ruleNets").value.split(/[\n,;]+/).map(s => s.trim()).filter(Boolean);
    const ports = parsePorts($("rulePorts").value);
    if(ports.error){ status.textContent = ports.error; return; }
    if(!nets.length){
      const problem = anyServerProblem(ports.ports);
      if(problem){ status.textContent = problem; return; }
    }
    const parsed = nets.length ? nets.map(parseNet) : [{text:ANY}], bad = parsed.find(n => n.error);
    if(bad){ status.textContent = bad.error; return; }
    const protocol = $("ruleProtocol").value, note = $("ruleNote").value.trim(), match = $("ruleMatch").checked;
    const existing = profile.serverRules || [];
    const fresh = parsed.map(n => ({id:Date.now().toString(36)+Math.random().toString(36).slice(2, 7), net:n.text, ports:ports.ports,
      protocol, note, match, added:new Date().toISOString()}))
      .filter(r => !existing.some(e => ruleText(e) === ruleText(r)));
    if(!fresh.length){ status.textContent = "These servers are already in this flow."; return; }
    const others = Object.entries(state.profiles).filter(([k, p]) => k !== key && (p.serverRules || []).some(e => fresh.some(r => ruleText(r) === ruleText(e))));
    if(!saveProfile(key, {...profile, serverRules:[...existing, ...fresh]})){ status.textContent = "Could not save in this browser."; return; }
    if(!await confirmDialogSave())return;
    show('<h2>Servers added</h2><p>'+fresh.length+' rule'+(fresh.length === 1 ? '' : 's')+' added to '+escapeText(profile.name)+'.</p>'+
      (others.length ? '<p class="hint"><small>The same rule is also on '+others.map(([, p]) => escapeText(p.name)).join(", ")+'. Matching connections will not be assigned until only one flow has it.</small></p>' : '')+
      '<button class="primary" id="rulesDone">Done</button>');
    $("dialogBack").hidden = true;
    $("rulesDone").onclick = () => dialog.close();
  };
}

// New flow by hand: no recording needed. Name, group, servers and/or ports, protocol, note, Match endpoint.
function openManualFlow(){
  const groups = Object.keys(state.groups || {});
  show('<h2>Create flow</h2>'+
    '<p>Enter a hostname pattern or add an IP and port rule. Either can match this flow.</p>'+
    '<div class="manual-flow-fields"><label>Flow name<input id="manualName" type="text" maxlength="32" placeholder="e.g. Valorant"></label>'+
    '<label>Flow group<select id="manualGroup">'+['Unassigned', ...groups].map(g => '<option'+(g === 'Gaming' ? ' selected' : '')+'>'+escapeText(g)+'</option>').join('')+'</select></label>'+
    '<label>Hostname patterns (optional)<textarea id="manualHostnames" rows="2" placeholder="One per line, e.g. *.googlevideo.com"></textarea></label>'+
    '<details id="manualEndpoints"><summary>IP and port rules (optional)</summary><div class="manual-flow-fields">'+
    '<label>IPs or ranges (optional)<textarea id="ruleNets" rows="3" placeholder="198.51.100.1 or 198.51.100.0/24, one per line"></textarea></label>'+
    '<label>Ports (optional)<input id="rulePorts" type="text" placeholder="e.g. 7000-8000, 2099"></label>'+
    '<label>Protocol<select id="ruleProtocol"><option>UDP</option><option>TCP</option><option value="Both">TCP and UDP</option></select></label>'+
    '<label>Note (optional)<input id="ruleNote" type="text" maxlength="240" placeholder="e.g. Published game server ranges"></label>'+
    '<label class="manual-match"><input id="ruleMatch" type="checkbox" checked> Match endpoint'+matchTip(RULE_TIP)+'</label>'+
    '<p class="hint"><small><strong>Be careful:</strong> wide port ranges or big IP ranges can catch other apps too. Ports only (no IPs) are limited to ports 1024 and up and at most '+ANY_MAX_PORTS+' ports. Ranges larger than /12 are refused.</small></p></div></details></div>'+
    '<button class="primary" id="saveManual">Create flow</button><p role="status" id="ruleStatus"></p>');
  function updateEndpointFields(){
    const hasEndpoint=$("ruleNets").value.trim() || $("rulePorts").value.trim();
    for(const id of ["ruleProtocol","ruleNote","ruleMatch"])$(id).disabled=!hasEndpoint;
  }
  for(const id of ["ruleNets","rulePorts"])$(id).oninput=updateEndpointFields;
  updateEndpointFields();
  $("manualName").focus();
  $("saveManual").onclick = async () => {
    const status = $("ruleStatus"), name = $("manualName").value.trim();
    if(!/^[A-Za-z0-9 _.()+-]{1,32}$/.test(name)){ status.textContent = "Enter a flow name (letters, numbers, spaces and . _ ( ) + -, up to 32)."; $("manualName").focus(); return; }
    if(Object.values(state.profiles).some(p => p.name.toLowerCase() === name.toLowerCase())){ status.textContent = "A flow with this name already exists. Open it in the Flow library and use Add servers by hand."; return; }
    const lines=$("manualHostnames").value.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
    const hostnames=[...new Set(lines.map(normalizeHostnamePattern))];
    if(hostnames.includes("")){status.textContent="Invalid hostname pattern: "+lines.find(line=>!normalizeHostnamePattern(line));return;}
    if(hostnames.length>32){status.textContent="Use up to 32 patterns per flow.";return;}
    const clash=Object.values(state.profiles).find(p=>(p.hostnames || []).some(value=>hostnames.includes(normalizeHostnamePattern(value))));
    if(clash){status.textContent="Hostname pattern already saved in "+clash.name+".";return;}
    const nets = $("ruleNets").value.split(/[\n,;]+/).map(s => s.trim()).filter(Boolean);
    const ports = parsePorts($("rulePorts").value);
    if(ports.error){ status.textContent = ports.error; return; }
    if(!nets.length && !ports.ports.length && !hostnames.length){ status.textContent = "Enter a hostname pattern, servers, or ports."; return; }
    if(!nets.length && ports.ports.length){ const problem = anyServerProblem(ports.ports); if(problem){ status.textContent = problem; return; } }
    const parsed = nets.length ? nets.map(parseNet) : ports.ports.length ? [{text:ANY}] : [], bad = parsed.find(n => n.error);
    if(bad){ status.textContent = bad.error; return; }
    const protocol = $("ruleProtocol").value, note = $("ruleNote").value.trim(), match = $("ruleMatch").checked, group = $("manualGroup").value;
    const rules = parsed.map(n => ({id:Date.now().toString(36)+Math.random().toString(36).slice(2, 7), net:n.text, ports:ports.ports,
      protocol, note, match, added:new Date().toISOString()}));
    const key = "flow-"+crypto.randomUUID();
    if(!saveProfile(key, {name, group, hostnames, samples:[], servers:[], serverRules:rules, createdByHand:new Date().toISOString()})){ status.textContent = "Could not save in this browser."; return; }
    if(typeof refreshPolicies === "function")refreshPolicies();
    if(!await confirmDialogSave())return;
    show('<h2>Flow created</h2><p>'+escapeText(name)+' · '+escapeText(group)+' · '+[hostnames.length && (hostnames.length+' hostname pattern'+(hostnames.length===1?'':'s')),rules.length && (rules.length+' server rule'+(rules.length===1?'':'s'))].filter(Boolean).join(' · ')+'</p>'+
      '<p>To add recordings later, use Analyze flow and pick <strong>'+escapeText(name)+'</strong> under "Save recording to".</p><button class="primary" id="manualDone">Done</button>');
    $("dialogBack").hidden = true;
    $("manualDone").onclick = () => { dialog.close(); if(typeof openLibraryProfile === "function")openLibraryProfile(key); };
  };
}

document.addEventListener("click", e => {
  if(e.target.closest?.("#newManualFlow")){ openManualFlow(); return; }
  const add = e.target.closest?.("[data-add-rules]");
  if(add){ openAddRules(add.dataset.addRules); return; }
  const remove = e.target.closest?.("[data-remove-rule]");
  if(remove){
    const key = remove.dataset.removeRule, p = state.profiles[key];
    if(p)saveProfile(key, {...p, serverRules:(p.serverRules || []).filter(r => r.id !== remove.dataset.rule)});
    return;
  }

});
document.addEventListener("change", e => {
  const box = e.target.closest?.("[data-rule-match]");
  if(!box)return;
  const key = box.dataset.ruleMatch, p = state.profiles[key];
  if(p)saveProfile(key, {...p, serverRules:(p.serverRules || []).map(r => r.id === box.dataset.rule ? {...r, match:box.checked} : r)});
});

if(typeof module !== "undefined")module.exports = {ipToBig, parseNet, parsePorts, ruleCovers, ruleText, anyServerProblem};
