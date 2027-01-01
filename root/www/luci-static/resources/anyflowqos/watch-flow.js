"use strict";
function watchCandidates(rows, watch){
  return rows.filter(row=>{
    const info=row.earlyInspection;
    if(!info?.lifetimeId || !row.sample || !(row.remote+" "+row.protocol).toLowerCase().includes(watch.term || ""))return false;
    if(row.protocol==="TCP" && info.origin!=="tcp-syn")return false;
    if(row.peerHint==="Multicast" || !row.sample.packets.up || !row.sample.packets.down)return false;
    const [generation,firstPacket]=JSON.parse(info.lifetimeId);
    return generation===watch.generation && firstPacket>=watch.start;
  });
}
if(typeof module!=="undefined")module.exports={watchCandidates};
