"use strict";
// Flow library: Back up everything / Restore from file.
// The backup is one JSON file: the whole Flow library (flows with recordings, servers and notes, flow groups, device
// groups, page settings) and, on the router, the router's AnyFlowQoS settings (rates, FlowSense, Auto-prioritize…)
// and what the router learned by itself (join signatures, Potential servers; /etc/anyflowqos/learned.json).
// Restore shows what is in the file first, then adds it to the library or replaces the library, after a confirmation.
// The master switch (Off / Monitor only / Active) is never restored: it stays as the user set it on this router.
(() => {
  const FORMAT = "anyflowqos-backup", VERSION = 1, KEY = "anyflow-demo-v1";
  // Router settings a backup may restore (rpcd set_config accepts these; "mode" is left out on purpose).
  const SETTINGS = ["enabled", "tag", "owners_auto", "core_auto", "honor_dscp", "rate_up", "rate_down", "shape_up", "shape_down", "overhead", "mpu", "framing", "rtt", "ack_filter",
    "multi_queue", "when", "hold", "recognize", "auto", "interactive_bytes", "bulk_pps", "auto_destination", "auto_fallback", "auto_reassess", "auto_mirror", "auto_skip_web", "auto_skip_vpn",
    "auto_shape", "auto_exclude", "health", "health_interval", "health_keep", "firstpkt", "hostname_recognition","hostname_memory", "bulk_protocol","bulk_parallel","bulk_connections","bulk_min_bytes","bulk_enter","bulk_release","bulk_mbps", "bulk_detect", "auto_limit", "auto_device", "firstpkt_limit", "firstpkt_group", "firstpkt_device", "firstpkt_scope", "auto_scope", "bulk_scope", "bulk_device", "bulk_exclude", "bulk_skip_vpn", "auto_never_device", "bulk_never_device",
    "rate_mode", "ar_dl", "ar_ul", "ar_dl_min", "ar_dl_base", "ar_dl_max", "ar_ul_min", "ar_ul_base", "ar_ul_max",
    "engine", "game_down", "game_up", "voice_down", "voice_up",
    "custom_sched", "custom_q_game", "custom_q_voice", "custom_q_video", "custom_q_be", "custom_q_bulk", "custom_q_buffer",
    "custom_on_game", "custom_on_voice", "custom_on_video", "custom_on_buffer", "custom_on_bulk",
    "lane_advisor", "lane_adaptive", "lane_adaptive_game", "lane_adaptive_voice", "lane_padding", "lane_hold",
    "lane_max_game_down", "lane_max_game_up", "lane_max_voice_down", "lane_max_voice_up"];
  // Page copies of router settings that every library save sends to the router (router-marking.js routerConfig()).
  const ROUTER_OWNED = ["auto", "autoShape", "interactiveBytes", "bulkPps", "hostnameMemory","bulkProtocol","bulkParallel","bulkConnections","bulkMinBytes","bulkEnter","bulkRelease","bulkMbps", "bulkDetect", "autoDestination", "autoFallback", "autoReassess", "autoMirror", "autoSkipWeb", "autoSkipVpn", "autoExclude", "autoDeviceGroups", "autoScope", "autoDevices", "bulkScope", "bulkDeviceGroups", "bulkDevices", "bulkExclude", "bulkSkipVpn", "autoNeverGroups", "autoNeverDevices", "bulkNeverGroups", "bulkNeverDevices"];
  const bar = document.querySelector("#library .heading");
  if (!bar) return;
  bar.insertAdjacentHTML("beforeend",
    '<span class="backup-actions"><button type="button" id="backupAll" class="float-tip" data-tip="Downloads one file with every flow (recordings, servers, notes), your flow groups and your AnyFlowQoS settings. Keep it somewhere safe, for example before a firmware upgrade or to move to another router.">Back up everything</button>' +
    ' <button type="button" id="restoreAll" class="float-tip" data-tip="Load a backup file. You see what is inside first, then choose to add it to your library or replace your library.">Restore from file…</button>' +
    '<input type="file" id="restoreFile" accept=".json,application/json" hidden style="display:none"></span>');

  const esc = s => typeof escapeText === "function" ? escapeText(String(s)) : String(s).replace(/[&<>"']/g, c => "&#" + c.charCodeAt(0) + ";");
  const count = (n, word) => n + " " + word + (n === 1 ? "" : "s");
  const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, "0"); return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "-" + p(d.getHours()) + p(d.getMinutes()); };

  async function routerSettings() {
    if (!(typeof AFQ !== "undefined" && AFQ.router)) return null;
    try {
      const r = await fetch("http://127.0.0.1:8798/config", { signal: AbortSignal.timeout(8000) });
      const c = await r.json(), g = c.global || {}, out = {};
      for (const k of SETTINGS) if (k in g && g[k] !== null && g[k] !== undefined) out[k] = g[k];
      return out;
    } catch { return null; }
  }

  // What the router learned by itself (rpcd "learned"), without the save time.
  async function routerLearned() {
    if (!(typeof AFQ !== "undefined" && AFQ.router && AFQ.ubus)) return null;
    try {
      const r = await AFQ.ubus("learned");
      if (!r || typeof r !== "object" || r.error) return null;
      return { joins: r.joins || {}, removed: r.removed || {}, potential: r.potential || {}, dismissed: r.dismissed || {} };
    } catch { return null; }
  }
  const learnedCount = l => l ? Object.values(l.joins || {}).flat().length + Object.values(l.potential || {}).flat().length : 0;

  $("backupAll").onclick = async () => {
    const button = $("backupAll");
    button.disabled = true;
    try {
      const library = JSON.parse(localStorage.getItem(KEY) || "null") || state;
      const settings = await routerSettings(), learned = await routerLearned();
      const file = { format: FORMAT, version: VERSION, app: "AnyFlowQoS", createdAt: new Date().toISOString(),
        summary: { flows: afqEntries.roots(library.profiles || {}).length, groups: Object.keys(library.groups || {}).length },
        library, routerSettings: settings, ...(learned ? { routerLearned: learned } : {}) };
      const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 1)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url; link.download = "AnyFlowQoS-backup-" + stamp() + ".json";
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      if (typeof announceChange === "function")
        announceChange("Backup downloaded: " + count(file.summary.flows, "flow") + ", " + count(file.summary.groups, "flow group") + (settings ? ", router settings" : "") + (learnedCount(learned) ? ", what the router learned" : ""));
    } finally { button.disabled = false; }
  };

  $("restoreAll").onclick = () => { $("restoreFile").value = ""; $("restoreFile").click(); };
  $("restoreFile").onchange = async () => {
    const f = $("restoreFile").files[0];
    if (!f) return;
    let file;
    try {
      if (f.size > 20 * 1024 * 1024) throw Error("The file is larger than 20 MB.");
      file = JSON.parse(await f.text());
      if (file?.format !== FORMAT || typeof file.library !== "object" || !file.library) throw Error("This is not an AnyFlowQoS backup file.");
      if (file.version > VERSION) throw Error("This backup was made by a newer AnyFlowQoS. Update AnyFlowQoS, then try again.");
    } catch (e) {
      show('<h2>Could not read this file</h2><p>' + esc(e.message || e) + '</p><button id="restoreClose">Close</button>');
      $("restoreClose").onclick = () => dialog.close();
      return;
    }
    preview(file, f.name);
  };

  function preview(file, name) {
    const lib = file.library, flows = Object.values(lib.profiles || {}).filter(p=>!p.entryOf), groups = Object.keys(lib.groups || {});
    const mine = state.profiles || {}, myNames = new Set(Object.values(mine).map(p => p.name));
    const same = flows.filter(p => myNames.has(p.name)).length;
    const settings = file.routerSettings && Object.keys(file.routerSettings).length ? file.routerSettings : null;
    const router = typeof AFQ !== "undefined" && AFQ.router;
    const learned = file.routerLearned && typeof file.routerLearned === "object" && learnedCount(file.routerLearned) ? file.routerLearned : null;
    show('<h2>Restore from ' + esc(name) + '</h2>' +
      '<p>Made ' + esc(file.createdAt ? new Date(file.createdAt).toLocaleString() : "at an unknown time") + '. It holds ' + count(flows.length, "flow") + ' and ' + count(groups.length, "flow group") +
      (settings ? ', plus router settings (rates, When to shape, Auto-prioritize…)' : '') +
      (learned ? ', plus what the router learned (' + count(Object.values(learned.joins || {}).flat().length, "join signature") + ', ' + count(Object.values(learned.potential || {}).flat().length, "potential server") + ')' : '') + '.</p>' +
      (flows.length ? '<details><summary>Flows in this file</summary><ul class="restore-list">' + flows.map(p => '<li>' + esc(p.name) + ' <small>' + esc(p.group || "Unassigned") + (myNames.has(p.name) ? ' · already in your library' : '') + '</small></li>').join("") + '</ul></details>' : '') +
      '<fieldset class="restore-mode"><legend>How to restore</legend>' +
      '<label><input type="radio" name="restoreMode" value="add" checked> Add to my library <small>Keeps your flows. Adds flows and flow groups you do not have' + (same ? '; ' + count(same, "flow") + ' with the same name ' + (same === 1 ? 'is' : 'are') + ' skipped' : '') + '.</small></label>' +
      '<label><input type="radio" name="restoreMode" value="replace"> Replace my library <small>Your current ' + count(Object.keys(mine).length, "flow") + ' and flow groups are replaced by the file.</small></label></fieldset>' +
      (settings && router ? '<label><input type="checkbox" id="restoreSettings"> Also restore router settings <small>Rates, framing, When to shape, Auto-prioritize and Health options. The master switch (Off / Monitor only / Active) stays as it is.</small></label>' : '') +
      (learned && router ? '<label><input type="checkbox" id="restoreLearned" checked> Also restore what the router learned <small>Join signatures and Potential servers it found by itself. Added to what this router already has; nothing is removed.</small></label>' : '') +
      '<p class="restore-actions"><button id="restoreGo" class="primary">Restore</button> <button id="restoreCancel">Cancel</button></p><p><small id="restoreStatus" role="status"></small></p>');
    $("restoreCancel").onclick = () => dialog.close();
    $("restoreGo").onclick = () => {
      const mode = document.querySelector('input[name="restoreMode"]:checked').value;
      const withSettings = !!$("restoreSettings")?.checked, withLearned = !!$("restoreLearned")?.checked;
      const what = (mode === "replace" ? "Replace your library with this backup" : "Add this backup to your library") + (withSettings ? " and restore the router settings" : "") + "?";
      show('<h2>' + esc(what) + '</h2><p>' + (mode === "replace" ? 'Your current flows and flow groups will be gone. Make a backup first if you may want them back.' : 'Your current flows stay as they are.') + '</p>' +
        '<button id="restoreConfirm" class="primary">' + (mode === "replace" ? 'Replace library' : 'Add to library') + '</button> <button id="restoreBack">Back</button><p><small id="restoreStatus" role="status"></small></p>');
      $("restoreBack").onclick = () => preview(file, name);
      $("restoreConfirm").onclick = () => apply(file, mode, withSettings, withLearned);
    };
  }

  async function apply(file, mode, withSettings, withLearned) {
    const status = $("restoreStatus"), lib = structuredClone(file.library);
    try{afqEntries.validate(lib.profiles);}catch(err){status.textContent=err.message;return;}
    window.afqMigrateDetectorScopes(lib);
    window.afqMigrateDetectorScopes(state);
    const settings = file.routerSettings && window.afqMigrateDetectorGlobal(file.routerSettings);
    $("restoreConfirm").disabled = true; $("restoreBack").disabled = true;
    let added = 0, skipped = 0, newGroups = 0;
    const router = typeof AFQ !== "undefined" && AFQ.router;
    const withRouter = router && withSettings && settings;
    // Keep group identities distinct when moving backups between routers with conflicting IDs.
    const mapped = Object.create(null);
    const currentGroups = state.deviceGroups || {};
    const groupKeys = ["autoDeviceGroups", "bulkDeviceGroups", "autoNeverGroups", "bulkNeverGroups"];
    const retained = new Set(mode === "replace" ? (!router || withRouter ? [] : groupKeys.flatMap(key => state[key] || [])) : Object.keys(currentGroups));
    // A partial settings restore may contain only Health or WAN settings.
    const keepScope = {};
    if (router && !withRouter) for (const id of window.afqFirstPacketConfig?.firstpkt_group || []) retained.add(id);
    if (withRouter && !("auto_limit" in settings)) {
      for (const detector of ["auto", "bulk"]) {
        const suffixes = [];
        if (!(detector+"_never_device" in settings)) suffixes.push("NeverGroups", "NeverDevices");
        if (!(detector+"_scope" in settings) && !(detector+"_device" in settings)) suffixes.push("Scope", "DeviceGroups", "Devices");
        for (const suffix of suffixes) {
          const key = detector+suffix;
          keepScope[key] = state[key] === undefined ? undefined : structuredClone(state[key]);
          if (suffix.endsWith("Groups")) for (const id of keepScope[key] || []) retained.add(id);
        }
      }
    }
    for (const [id, group] of Object.entries(lib.deviceGroups || {})) {
      if (!retained.has(id) || JSON.stringify(currentGroups[id]) === JSON.stringify(group)) continue;
      let suffix = 1, fresh;
      do { fresh = id + "-restored-" + suffix++; } while (fresh in currentGroups || fresh in lib.deviceGroups);
      lib.deviceGroups[fresh] = group;
      delete lib.deviceGroups[id];
      mapped[id] = fresh;
    }
    const remap = ids => ids.map(id => mapped[id] ?? id);
    for (const group of Object.values(lib.groups || {})) if (Array.isArray(group.deviceGroups)) group.deviceGroups = remap(group.deviceGroups);
    for (const group of Object.values(lib.groups || {})) if (group.deviceModes)
      group.deviceModes = Object.fromEntries(Object.entries(group.deviceModes).map(([id,mode])=>[mapped[id] ?? id,mode]));
    for (const key of groupKeys) if (Array.isArray(lib[key])) lib[key] = remap(lib[key]);
    if (mode === "replace") {
      // 0.9.64.75: the library also holds copies of router settings (When to shape, Hold, Auto-prioritize and its options)
      // and every library save sends them to the router. Keep this router's values unless "Also restore router settings"
      // is ticked; then take the file's router settings, so both copies agree. Before, replacing the library alone
      // changed those router settings to whatever the backup's library copy held.
      const keep = { wan: { always: state.wan?.always, markOnly: state.wan?.markOnly, holdSeconds: state.wan?.holdSeconds } };
      for (const k of ROUTER_OWNED) if (k in state) keep[k] = structuredClone(state[k]);
      const keepDevices = structuredClone(state.deviceGroups || {});
      for (const k of Object.keys(state)) delete state[k];
      Object.assign(state, lib);
      state.wan ??= {};
      if (!Array.isArray(state.sessions)) state.sessions = [state.profiles?.game1 ? "new" : "game1", "game2"];   // a hand-made file may lack it
      if (router && !withRouter) {
        Object.assign(state.wan, keep.wan);
        for (const k of ROUTER_OWNED) { if (k in keep) state[k] = keep[k]; else delete state[k]; }
        // Preserve each selected group and its original membership.
        for (const id of retained) if (keepDevices[id]) (state.deviceGroups ??= {})[id] = keepDevices[id];
      }
      added = afqEntries.roots(lib.profiles || {}).length;
    } else {
      state.profiles ??= {}; state.groups ??= {};
      for (const [g, def] of Object.entries(lib.groups || {})) if (!state.groups[g]) { state.groups[g] = def; newGroups++; }
      if (lib.deviceGroups) { state.deviceGroups ??= {}; for (const [k, v] of Object.entries(lib.deviceGroups)) if (!state.deviceGroups[k]) state.deviceGroups[k] = v; }
      const result=afqEntries.merge(state.profiles,lib.profiles || {});
      state.profiles=result.profiles;added=result.added;skipped=result.skipped;
      for (const p of result.parents){
        if (p.group && !state.groups[p.group]) { state.groups[p.group] = { queue: "Best effort", cap: false }; newGroups++; }
      }
    }
    if (withRouter && window.afqAdoptRouterGlobal) {
      // Use the backup's selected group IDs and direct devices to interpret its flattened UCI lists.
      for (const key of [...groupKeys, "autoScope", "autoDevices", "autoNeverDevices", "bulkScope", "bulkDevices", "bulkNeverDevices"]) {
        if (key in lib) state[key] = lib[key]; else delete state[key];
      }
      Object.assign(state, keepScope);
      for (const key of groupKeys) for (const id of keepScope[key] || [])
        if (currentGroups[id]) (state.deviceGroups ??= {})[id] = currentGroups[id];
      window.afqAdoptRouterGlobal(state, settings);
    }
    // Backups from before Gaming / Voice can hold "Low latency" groups: move them like a page load does.
    const moved = migrateLowLatencyGroups(state.groups, state.profiles);
    if (moved.length) state.queueMigration = { time: Date.now(), groups: moved };
    status.textContent = "Saving the library…";
    try {
      persist();
      if (typeof syncSessions === "function") syncSessions();
      if (typeof AFQ !== "undefined" && AFQ.router && typeof window.waitForPolicySave === "function") await window.waitForPolicySave();
      if (withSettings && settings) {
        status.textContent = "Restoring router settings…";
        const global = {};
        for (const k of SETTINGS) if (k in settings) global[k] = settings[k];
        if (Array.isArray(global.firstpkt_group)) global.firstpkt_group=remap(global.firstpkt_group);
        if (global.firstpkt_limit && !global.firstpkt_scope) global.firstpkt_scope="legacy";
        const r = await fetch("http://127.0.0.1:8798/config", { method: "POST", body: JSON.stringify({ global }), signal: AbortSignal.timeout(30000) });
        const result = await r.json();
        if (!result.ok) throw Error(result.error || "The router did not accept the settings.");
      }
      let learnedNote = "";
      if (withLearned && file.routerLearned && AFQ.ubus) {
        status.textContent = "Restoring what the router learned…";
        const l = file.routerLearned, r = await AFQ.ubus("learned_restore", { data: { joins: l.joins || {}, removed: l.removed || {}, potential: l.potential || {}, dismissed: l.dismissed || {} } });
        if (!r?.ok) throw Error(r?.error || "The router did not accept what it had learned.");
        learnedNote = r.queued ? " · learned data queued for the running watcher" : " · learned data saved";
      }
      const msg = mode === "replace" ? "Library replaced: " + count(added, "flow") : "Added " + count(added, "flow") + (newGroups ? " and " + count(newGroups, "flow group") : "") + (skipped ? " · " + skipped + " skipped (same name)" : "");
      show('<h2>Restored</h2><p>' + esc(msg + (withSettings ? " · router settings restored" : "") + learnedNote) + '.</p><button id="restoreDone" class="primary">Done</button>');
      $("restoreDone").onclick = () => { dialog.close(); location.reload(); };
      if (typeof announceChange === "function") announceChange(msg);
    } catch (e) {
      status.textContent = "Restore did not finish: " + String(e.message || e).replace(/\.+$/, "") + ". Your library in this browser was updated; reload the page to see what the router has.";
    }
  }
})();
