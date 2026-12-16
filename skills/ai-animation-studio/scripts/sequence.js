'use strict';
// Compile the edit into absolute starting poses, including actors off camera.
// Never use the order in which Remotion requests frames as a state machine.
module.exports=function sequence(plan,story,library,checks){
  const {valid,identifier,point}=checks;
  const {locations,actors}=story.scene;
  valid(locations&&typeof locations==='object'&&!Array.isArray(locations),'Perlu objek locations.');
  const entries=Object.entries(locations);
  valid(entries.length>=1&&entries.length<=6,'Perlu 1–6 lokasi.');
  const sets=entries.map(([id,environment])=>{
    valid(identifier(id),'ID lokasi salah.');
    if(typeof environment==='string'){
      valid(['garden','studio','coast','town'].includes(environment),'Lokasi bawaan salah.');
      return {id,environment};
    }
    return {id,environment,set:require('./environment')(environment,library,checks)};
  });
  const used=new Set(),seen=new Set();
  const state=new Map(actors.map(a=>{
    valid(a.enter===undefined,'Gunakan cast untuk kemunculan aktor multi-adegan.');
    return [a.id,{position:a.position,yaw:0,tilt:0,pose:{}}];
  }));
  let previous;
  for(const shot of plan.shots){
    const {location,cast,moves,source}=shot.cue;
    const index=sets.findIndex(s=>s.id===location);
    const label='Shot '+shot.id;
    valid(index>=0,label+' perlu lokasi terdaftar.');
    valid(Array.isArray(cast)&&cast.length>0&&new Set(cast).size===cast.length&&cast.every(id=>state.has(id)),label+' cast salah.');
    valid(source===undefined||cast.includes(source),label+' sumber efek tidak tampil.');
    const starts=Object.fromEntries(state);
    for(const [id,m] of Object.entries(moves)){
      valid(cast.includes(id),label+' aktor tidak tampil: '+id);
      valid(m.scale===undefined,label+' skala terkunci. Ubah framing kamera.');
      if(m.from!==undefined){
        valid(point(m.from)&&previous&&(previous.location!==location||!previous.cast.includes(id)),label+' posisi masuk tidak valid.');
        starts[id]={...starts[id],position:m.from};
      }
      const old=starts[id];
      state.set(id,{position:m.to,yaw:m.yaw??old.yaw,tilt:m.tilt??old.tilt,pose:{...old.pose,...m.pose}});
    }
    shot.continuity={index,cast,starts};
    previous=shot.cue;
    used.add(index);
    cast.forEach(id=>seen.add(id));
  }
  valid(used.size===sets.length&&seen.size===actors.length,'Ada lokasi atau aktor yang tidak digunakan.');
  plan.scene.sets=sets;
};
