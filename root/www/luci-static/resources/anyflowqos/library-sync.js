"use strict";
// Keeps the browser's Flow library in step with data/flow-library.json in the project folder,
// through the local collector. The file survives browser, profile and address changes.
// On load the newest copy wins: a newer file replaces browser storage (one reload), and a newer
// browser copy is written to disk. Saves made by page start-up code never overwrite a file that
// holds flows. After the check, every save is mirrored to disk.
// First-install device groups. A saved library replaces this entire list,
// including any groups the user renamed or deleted. No policies are assigned.
function starterDeviceGroups(){
  const names={
    gaming:"Gaming Devices",phones:"Phones",cameras:"Security Cameras",
    smart:"SmartSwitchesandDevices",sticks:"Streaming Sticks"
  };
  return Object.fromEntries(Object.entries(names).map(([id,name])=>["devices-"+id,{name,members:{}}]));
}

(() => {
  const KEY = "anyflow-demo-v1";
  const STAMP = "anyflow-library-saved-at";
  const LIBRARY_URL = "http://127.0.0.1:8797/library";
  const originalSet = Storage.prototype.setItem;
  const startStamp = Number(localStorage.getItem(STAMP)) || 0;
  const startText = localStorage.getItem(KEY);
  let ready = false, startupDone = false, reloading = false;
  // Tells save-indicator.js what is happening: "saving", "saved" (browser + project folder) or "local" (browser only).
  const announce=(phase,message)=>window.dispatchEvent(new CustomEvent("anyflow-save",{detail:{phase,message}}));
  // A saved empty list can mean "the last group was deleted". Conversely, a
  // browser with only untouched starter groups must never replace a populated
  // router library just because it has a more recent timestamp.
  function hasLibrary(text,fromRouter=false){
    try{
      const s=JSON.parse(text);
      if(Object.keys(s?.profiles||{}).length)return true;
      if(AFQ.router && fromRouter && s?.groups && s?.profiles)return true;
      const devices=Object.entries(s?.deviceGroups||{});
      if(!devices.length)return false;
      if(!AFQ.router || fromRouter)return true;
      const defaults=starterDeviceGroups();
      return devices.length!==Object.keys(defaults).length ||
        devices.some(([k,d])=>defaults[k]?.name!==d.name || Object.keys(d.members||{}).length>0);
    }catch{return false;}
  }
  let serial=Promise.resolve(), revision=0, confirmedText=null, failed=null;
  const initialSave=Promise.resolve();
  let latest=initialSave;
  let finishStartup;
  const initialized=new Promise(resolve=>finishStartup=resolve);
  // WAN editor fields are read back from OpenWrt. A change to those fields alone
  // does not revise the Flow Library. Existing library snapshots remain readable.
  function sameLibrary(a,b,ignoreMix=false){
    if(a===b)return true;
    if(!AFQ.router || !a || !b)return false;
    const left=JSON.parse(a), right=JSON.parse(b);
    delete left.wan;
    delete right.wan;
    if(ignoreMix){delete left.customOwn;delete right.customOwn;}
    return JSON.stringify(left)===JSON.stringify(right);
  }
  async function push(text,savedAt,quiet=false){
    const seq=++revision;

    const run=serial.then(async()=>{
      await initialized;
      if(seq!==revision)return;
      if(!ready)throw Error("Library could not be loaded. Reload to reconnect.");
      const source=JSON.parse(text);
      const libraryChanged=!sameLibrary(text,confirmedText);
      const mixOnly=libraryChanged && sameLibrary(text,confirmedText,true);
      const routerOnly=AFQ.router && !libraryChanged && text!==confirmedText;
      if(!quiet && (libraryChanged || routerOnly || failed))announce("saving");
      if(libraryChanged){
        const response=await fetch(LIBRARY_URL,{method:"POST",body:JSON.stringify({savedAt,state:source}),signal:AbortSignal.timeout(20000)});
        if(!response.ok){
          const detail=await response.json().catch(()=>null);
          throw Error("Library save failed ("+(detail?.error || "HTTP "+response.status)+")");
        }
        if(AFQ.router){
          const result=await response.json();
          if(!result.ok)throw Error(result.error || "Router declined the library save");
        }
      }
      confirmedText=text;
      let applied=false;
      if(AFQ.router){
        await AFQ.policyReady;
        // 0.9.64.75: a newer save (for example the page adopting the router's own settings) replaces this one.
        if(seq!==revision)return;
        if(!window.confirmRouterPolicy)throw Error("Router policy controls unavailable");
        applied=await window.confirmRouterPolicy(source);
      }
      if(seq===revision){
        const retried=!!failed;
        failed=null;
        if(!quiet)announce("saved",mixOnly?"Saved to router":libraryChanged?(applied?"Saved to Flow Library and applied to router":"Saved to Flow Library"):
          routerOnly || applied?"Saved to router":retried?"Save confirmed":"");
      }
    });
    serial=run.catch(error=>{
      if(seq===revision){failed=text;announce("local",error.message);}
    });
    return run;
  }
  function schedule(text){
    const stamp=Date.now();
    if(!sameLibrary(text,confirmedText))originalSet.call(localStorage,STAMP,String(stamp));
    latest=push(text,stamp);
    latest.catch(()=>{});
  }
  window.waitForPolicySave=async()=>{
    await initialized;
    if(!ready)throw Error("Library unavailable. Reload to reconnect.");
    if(latest===initialSave && localStorage.getItem(KEY)!==confirmedText)schedule(localStorage.getItem(KEY));
    let observed;
    do{observed=latest;await observed;}while(observed!==latest);
  };
  window.retryPolicySave=()=>{if(!ready){failed=null;location.reload();return;}if(failed)schedule(localStorage.getItem(KEY) || failed);};
  let unsettled=0;
  Storage.prototype.setItem=function(key,value){
    // 0.9.64.79: once the router's library has been put in this browser and the page is reloading, start-up code still
    // running on this page (app.js writing its default flow groups) must not replace it, or the reloaded page starts
    // from the defaults and its first save sends them to the router (flows lost).
    if(reloading && this===localStorage && key===KEY)return;
    originalSet.call(this,key,value);
    if(this!==localStorage || key!==KEY || (!ready && !startupDone))return;
    schedule(String(value));unsettled++;
    latest.then(()=>unsettled--,()=>unsettled--);
  };
  window.addEventListener("beforeunload",e=>{if(unsettled || failed){e.preventDefault();e.returnValue="";}});
  (async () => {
    let library;
    try{
      const response = await fetch(LIBRARY_URL, {signal:AbortSignal.timeout(8000)});
      if(!response.ok)throw new Error();
      library = (await response.json()).library;
    }catch{
      window.librarySyncStatus = "Collector not running; library is only in this browser";
      startupDone = true;finishStartup();
      return;   // stay unsynced; a later page load retries
    }
    const fileText = library?.state ? JSON.stringify(library.state) : null;
    confirmedText=fileText;
    const fileHas = fileText && hasLibrary(fileText,true);
    const localHad = startText && hasLibrary(startText);
    if(fileHas && (!localHad || library.savedAt > startStamp)){
      const current = localStorage.getItem(KEY);
      if(current !== fileText && sessionStorage.getItem("anyflow-library-restored") !== String(library.savedAt)){
        sessionStorage.setItem("anyflow-library-restored", String(library.savedAt));
        originalSet.call(localStorage, KEY, fileText);
        originalSet.call(localStorage, STAMP, String(library.savedAt));
        reloading = true;
        location.reload();
        return;
      }
    }
    if(localHad || !fileHas || localStorage.getItem(KEY)===fileText){
      const current = localStorage.getItem(KEY);
      if(current)push(current, startStamp || Date.now(), true).catch(()=>{});
    }
    ready = true;finishStartup();
    window.librarySyncStatus = "Synced with project folder";
  })();
})();
