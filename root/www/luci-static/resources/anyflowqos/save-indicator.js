"use strict";
// One small status pill (bottom right) for every library save:
//   Saving…  ->  ✓ Saved · applies to live connections now   (fades after a few seconds)
// Pages can add what a change needs with announceChange(text, {restart:true}) when a restart really is required.
(() => {
  const pill = document.createElement("div");
  pill.id = "saveIndicator";
  pill.setAttribute("role", "status");
  pill.setAttribute("aria-live", "polite");
  pill.hidden = true;
  let hideTimer = null, extra = null;

  function render(kind, text){
    clearTimeout(hideTimer);
    pill.className = "save-indicator " + kind;
    pill.innerHTML = (kind === "saving" ? '<span class="spinner" aria-hidden="true"></span>' : kind === "warn" ? '<span aria-hidden="true">!</span>' : '<span aria-hidden="true">✓</span>') +
      '<span></span>';
    pill.lastChild.textContent = text;
    pill.hidden = false;
    if(kind === "ok")hideTimer = setTimeout(() => { pill.hidden = true; }, 10000);
  }

  // Only saves the user just caused get the pill; background saves (server suggestions, owner lookups) stay quiet.
  let lastInput = 0;
  for(const type of ["pointerdown", "keydown", "change"])document.addEventListener(type, () => { lastInput = Date.now(); }, true);
  const userCaused = () => Date.now() - lastInput < 4000;

  window.addEventListener("anyflow-save", e => {
    const phase = e.detail?.phase;
    if(phase!=="local" && !userCaused() && pill.hidden)return;
    if(phase === "saving")return render("saving", "Saving…");
    const note = extra; extra = null;
    if(phase==="local"){
      render("warn","Save unconfirmed. "+(e.detail.message || "Check the connection."));
      const retry=document.createElement("button");retry.type="button";retry.textContent="Retry";retry.onclick=()=>window.retryPolicySave?.();pill.append(retry);
      return;
    }
    const message=e.detail.message || note?.text;
    if(message)render("ok",message);
    else if(pill.classList.contains("saving"))render("ok","Save confirmed");
  });

  // Optional wording for the next save, e.g. announceChange("this server is now a hard rule").
  window.announceChange = (text, options = {}) => { extra = {text, restart:Boolean(options.restart)}; };

  if(document.body)document.body.append(pill);
  else document.addEventListener("DOMContentLoaded", () => document.body.append(pill));
})();

// Inline save notes, one behavior everywhere: a success note ("✓ Saved …", "✓ Saved to router …") fades out after 10 s;
// errors ("Not saved: …") and pending notes ("Unsaved changes") stay until the next change. Watches every element whose
// text a save writes, so each card, switch and dialog gets this without its own timer.
(() => {
  const root = document.querySelector(".afq-app") || document.body;
  const timers = new WeakMap();
  const SUCCESS = /^\s*✓ Saved/;
  function check(el){
    if(!(el instanceof HTMLElement) || el.id === "saveIndicator" || el.closest("#saveIndicator"))return;
    clearTimeout(timers.get(el));
    el.classList.remove("save-fade");
    if(!SUCCESS.test(el.textContent) || el.children.length > 1)return;
    const text = el.textContent;
    timers.set(el, setTimeout(() => {
      if(el.textContent !== text)return;
      el.classList.add("save-fade");
      timers.set(el, setTimeout(() => {
        if(el.textContent !== text)return;
        el.classList.remove("save-fade");
        el.textContent = "";
        if(el.id === "routerSync")el.hidden = true;
      }, 400));
    }, 10000));
  }
  new MutationObserver(list => {
    const seen = new Set();
    for(const m of list){
      const el = m.type === "characterData" ? m.target.parentElement : m.target;
      if(el && !seen.has(el)){seen.add(el);check(el);}
    }
  }).observe(root, {childList:true, characterData:true, subtree:true});
})();
