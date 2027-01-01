"use strict";
(() => {
  const history = $("autorateHistory");
  const samples = [];
  const colors = {limit:"#b7f6c8", traffic:"#92bdf2", delay:"#ecc489"};
  let timer, profile, tick = 0;

  for (const [dir, name] of Object.entries(directions)) {
    const section = document.createElement("section");
    section.innerHTML = '<h3>'+name+'</h3><strong id="'+dir+'Current"></strong>'+
      '<p id="'+dir+'Readout"></p><small id="'+dir+'Refs"></small>'+
      '<canvas id="'+dir+'Rates" role="img" aria-label="'+name+' shaping limit and throughput in Mbps"></canvas>'+
      '<small id="'+dir+'DelayLabel"></small><canvas class="delay-plot" id="'+dir+'Delay" role="img" aria-label="'+name+' added delay in milliseconds"></canvas>'+
      '<div class="axis"><span>60 seconds ago</span><span>Now</span></div>';
    $("autoratePlots").append(section);
  }
  const format = value => Number(value.toFixed(3)).toLocaleString(undefined,{maximumFractionDigits:3});
  function graph(canvas, dir, keys, max, refs = []) {
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height) return;
    const scale = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext("2d");
    ctx.scale(scale,scale);
    const y = v => height - 3 - (height - 6) * v / max;
    const end = samples.at(-1).time;
    ctx.strokeStyle = "#788782";
    ctx.setLineDash([4,4]);
    for (const value of refs) {
      ctx.beginPath(); ctx.moveTo(0,y(value)); ctx.lineTo(width,y(value)); ctx.stroke();
    }
    ctx.setLineDash([]);
    for (const key of keys) {
      ctx.strokeStyle = ctx.fillStyle = colors[key];
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (const [i,s] of samples.entries()) {
        const x = (1 - (end - s.time) / 60000) * (width-3);
        const pos = y(s[dir][key]);
        if (i === 0) ctx.moveTo(x,pos); else ctx.lineTo(x,pos);
      }
      ctx.stroke();
      ctx.fillRect(width-4,y(samples.at(-1)[dir][key])-2,4,4);
    }
  }
  function sample() {
    const point = {time:Date.now()};
    for (const dir of Object.keys(directions)) {
      const cfg = state.wan.adaptive[dir];
      const phase = (tick + (dir === "up" ? 13 : 0)) % 42;
      const last = samples.at(-1)?.[dir].limit ?? cfg.base;
      const busy = phase >= 10 && phase < 32;
      const delayed = phase >= 23 && phase < 32;
      let limit = last;
      if (!cfg.enabled) limit = state.wan[dir+"Kbps"];
      else if (delayed) limit = Math.max(cfg.min,last * .93);
      else if (busy) limit = Math.min(cfg.max,last * 1.08);
      else limit += (cfg.base - last) * .22;
      point[dir] = {limit, traffic:limit * (busy ? .91 : .16) * (.95+.05*Math.cos(tick)), delay:delayed ? 12+4*Math.sin(tick) : 1+.5*Math.sin(tick),
        condition:delayed ? "High load · excess delay" : busy ? "High load" : "Light load"};
    }
    tick++;
    samples.push(point);
    while (samples[0].time < point.time-60000) samples.shift();
    for (const dir of Object.keys(directions)) {
      const s = point[dir], cfg = state.wan.adaptive[dir];
      const max = cfg.enabled ? cfg.max : s.limit;
      const refs = cfg.enabled ? bounds.map(k=>cfg[k]) : [];
      $(dir+"Current").textContent = format(s.limit/1000)+" Mbps limit";
      $(dir+"Readout").textContent = format(s.traffic/1000)+" Mbps throughput · "+s.condition;
      $(dir+"Refs").textContent = "0–"+format(max/1000)+" Mbps"+(cfg.enabled ? " · Dashed lines: min "+format(cfg.min/1000)+" / base "+format(cfg.base/1000)+" / max "+format(cfg.max/1000) : " · Fixed limit");
      graph($(dir+"Rates"),dir,["traffic","limit"],max,refs);
      $(dir+"DelayLabel").textContent = "Added delay "+format(s.delay)+" ms · scale 0–20 ms";
      graph($(dir+"Delay"),dir,["delay"],20);
    }
  }
  function refresh() {
    // The adaptive monitor panel is not on every page build (it is removed while adaptive CAKE is not functional).
    if (!$("autoratePanel") || !$("autorateStatus") || !history) return;
    const adaptive = state.wan.mode === "adaptive";
    const triggered = flows.some(f=>resolve(f).cap);
    const active = adaptive && triggered;
    const signature = JSON.stringify([state.wan,active]);
    const changed = signature !== profile;
    if (changed) { samples.length = 0; tick = 0; profile = signature; }
    $("autoratePanel").hidden = !adaptive && $("rateMode").value !== "adaptive";
    $("autorateStatus").textContent = !adaptive ? "Apply the adaptive profile to preview its monitor." :
      !triggered ? "Waiting for an active flow in a flow group with WAN shaping on." :
      "Applied profile · Limit in green, throughput in blue, added delay in amber.";
    history.hidden = !active;
    const running = active && history.open && !$("rules").hidden && !document.hidden;
    if (!running || changed) { clearInterval(timer); timer = undefined; }
    if (running && timer === undefined) {
      samples.length = 0;
      sample(); timer = setInterval(sample,1000);
    }
  }
  for (const event of ["viewchange","visibilitychange","waneditorchange","policychange"]) document.addEventListener(event,refresh);
  history.addEventListener("toggle",refresh);
  refresh();
})();
