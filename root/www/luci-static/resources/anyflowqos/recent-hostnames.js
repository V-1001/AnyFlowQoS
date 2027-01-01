(() => {
  if (!AFQ.router) return;
  const opener = $("recentHostnames");
  opener.hidden = false;
  opener.onclick = () => openHistory();

  function sameDevice(record, ip, mac) {
    if (record.mac) return !!mac && record.mac.toLowerCase() === mac.toLowerCase();
    return !!ip && ip === record.device;
  }

  function clientIP(peer) {
    return String(peer.local || "").replace(/:\d+$/, "").replace(/^\[(.*)\]$/, "$1");
  }

  function deviceConnections(device) {
    const peers = new Map();
    if (pcMetricsReady && pcTableActive && !document.hidden) {
      for (const peer of pcConnections) {
        if (peer.source !== "router" || !["sni", "dns"].includes(peer.hostname_source)) continue;
        if (sameDevice(device, clientIP(peer), peer.deviceMac)) peers.set(normalizeHostnamePattern(peer.hostname), peer);
      }
    }
    return peers;
  }

  async function history(device) {
    const query = device ? "?device=" + encodeURIComponent(device) : "";
    const reply = await fetch("http://127.0.0.1:8798/recent-hostnames" + query, {signal: AbortSignal.timeout(8000)});
    if (!reply.ok) throw Error("Could not read recent hostnames.");
    return reply.json();
  }

  function openHistory(preferred) {
    show('<h2>Recently seen hostnames</h2><p>Hostnames this router observed in the past hour. A saved rule applies when the router identifies a connection by hostname.</p>' +
      '<label id="recentHostDeviceLabel" hidden>Device <select id="recentHostDevice"></select></label> ' +
      '<button type="button" id="recentHostRefresh">Refresh</button><p id="recentHostStatus" role="status"></p><div id="recentHostList"></div>');
    backArrow(() => dialog.close());
    const select = $("recentHostDevice"), list = $("recentHostList"), status = $("recentHostStatus");
    const label = $("recentHostDeviceLabel");
    let request = 0;
    const current = seq => seq === request && dialog.open && list.isConnected;
    function clear(message) {
      status.textContent = message;
      list.replaceChildren();
      list.onpeerupdate = null;
    }
    function render(rows, asOf) {
      clear(rows.length ? "" : "No hostnames seen for this device in the past hour.");
      const loadedAt = performance.now();
      const links = [];
      function action(text, callback) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = text;
        button.onclick = callback;
        return button;
      }
      for (const record of rows) {
        const box = document.createElement("p"), host = document.createElement("strong"), meta = document.createElement("small");
        host.textContent = record.hostname;
        host.style.overflowWrap = "anywhere";
        const seen = new Date(record.last_seen * 1000);
        meta.textContent = (record.source === "sni" ? "TLS SNI" : "DNS") + " · Last seen " + seen.toLocaleTimeString();
        box.append(host, document.createElement("br"), meta, document.createElement("br"));
        const matches = matchingHostnameFlows(state.profiles, record.hostname);
        for (const [key, flow] of matches) {
          const view = action(matches.length === 1 ? "View flow" : "View " + flow.name, () => {
            dialog.close();
            openLibraryProfile(key);
          });
          view.title = flow.name;
          box.append(view, " ");
        }
        if (!matches.length) box.append(action("Add to flow…", () => {
          openEvidenceForm(null, null, {hostname: record.hostname, hostname_source: record.source}, true);
          backArrow(() => openHistory(select.value));
        }), " ");
        const view = action("View connection", () => {
          const peer = deviceConnections(record).get(record.hostname);
          if (peer) inspect(peer.id, () => openHistory(select.value));
          else view.hidden = true;
        });
        box.append(view);
        list.append(box);
        links.push({view, record, box});
      }
      list.onpeerupdate = () => {
        if (!dialog.open || !list.isConnected) return;
        const expired = asOf + (performance.now() - loadedAt) / 1000 - 3600;
        const peers = rows.length ? deviceConnections(rows[0]) : new Map();
        for (const {view, record, box} of links) {
          if (record.last_seen <= expired) box.remove();
          else view.hidden = !peers.has(record.hostname);
        }
        if (!list.childElementCount) clear("No hostnames seen for this device in the past hour.");
      };
      list.onpeerupdate();
    }
    async function loadDevice() {
      const seq = ++request, device = select.value;
      clear(device ? "Loading hostnames…" : "Choose a device to see its hostnames.");
      if (!device) return;
      try {
        const data = await history(device);
        if (!current(seq)) return;
        if (!data.enabled) { clear("Hostname recognition is off."); return; }
        render(data.rows, data.as_of);
      } catch {
        if (current(seq)) clear("Couldn’t read recent hostnames. Try Refresh.");
      }
    }
    async function loadDirectory() {
      const seq = ++request, previous = select.value || preferred;
      clear("Loading devices…");
      label.hidden = true;
      select.replaceChildren();
      try {
        const data = await history();
        if (!current(seq)) return;
        if (!data.enabled) { clear("Hostname recognition is off."); return; }
        for (const device of data.devices) {
          const peer = pcSockets.find(p => sameDevice(device, clientIP(p), p.deviceMac));
          const known = AFQ.devices?.find(d => sameDevice(device, d.ip, d.mac));
          const name = peer?.device || known?.name || device.device;
          if (routerDevices && ![name, known?.name, device.device].some(n => routerDevices.has(n))) continue;
          select.add(new Option(name === device.device ? name : name + " · " + device.device, device.mac || device.device));
        }
        if (!select.length) {
          clear(routerDevices ? "No hostnames seen for the selected devices in the past hour." : "No hostnames seen in the past hour.");
          return;
        }
        if (select.length > 1) select.add(new Option("Choose a device", ""), 0);
        select.value = Array.from(select.options).some(o => o.value === previous) ? previous : select.options[0].value;
        label.hidden = false;
        await loadDevice();
      } catch {
        if (current(seq)) clear("Couldn’t read recent hostnames. Try Refresh.");
      }
    }
    select.onchange = loadDevice;
    $("recentHostRefresh").onclick = loadDirectory;
    loadDirectory();
  }
})();
