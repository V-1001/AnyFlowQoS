"use strict";
// Policies: a label with its own "?" becomes a label-as-tip (dotted underline on the label text) to save space.
// Tips with no label to attach to (headings, notes) keep their "?". Clicking a label-tip never toggles its checkbox.
(function(){
  const root=$("rules");
  if(!root)return;
  function convert(){
    for(const icon of root.querySelectorAll("label > .tip[data-tip]")){
      const label=icon.parentElement;
      if(label.querySelector(".label-tip"))continue;
      const text=[...label.childNodes].find(n=>n.nodeType===3 && n.textContent.trim());
      if(!text)continue;
      const span=document.createElement("span");
      span.className="label-tip float-tip";span.tabIndex=0;span.dataset.tip=icon.dataset.tip;
      span.textContent=text.textContent.trim();
      const lead=text.textContent.match(/^\s*/)[0], tail=text.textContent.match(/\s*$/)[0];
      text.replaceWith(document.createTextNode(lead),span,document.createTextNode(tail || " "));
      icon.remove();
    }
  }
  root.addEventListener("click",e=>{if(e.target.closest("label .label-tip"))e.preventDefault();},true);
  convert();
  new MutationObserver(()=>{clearTimeout(convert.t);convert.t=setTimeout(convert,50);}).observe(root,{childList:true,subtree:true});
})();
