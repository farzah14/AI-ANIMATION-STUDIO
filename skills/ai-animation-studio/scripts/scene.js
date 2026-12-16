'use strict';
const valid=(ok,msg)=>{ if(!ok) throw Error(msg); };
const number=(n,min,max)=>Number.isFinite(n)&&n>=min&&n<=max;
const point=p=>Array.isArray(p)&&p.length===3&&p.every(v=>number(v,-20,20));
function keys(value,names,where) {
  valid(value&&typeof value==='object'&&!Array.isArray(value),`Perlu objek ${where}.`);
  for(const k of Object.keys(value))valid(names.includes(k),`${where}: ${k} tidak dikenal.`);
}
const color=c=>typeof c==='string'&&/^#[\da-f]{6}$/i.test(c);
const identifier=s=>typeof s==='string'&&/^[A-Z][a-zA-Z0-9]{0,23}$/.test(s);
const positive=n=>number(n,.001,10);
function shapes(items,label){
  let count=0;
    valid(Array.isArray(items)&&items.length>0,`${label}: bagian kosong.`);
    for(const shape of items){
      const type=shape?.type;
      valid(['ball','box','rod','stone'].includes(type),`${label}: bentuk tidak dikenal.`);
      const extra={stone:['size','angle'],ball:['size','angle'],box:['size','angle','edge'],rod:['to','radius','end']}[type];
      keys(shape,['type','at','color','mirror','surface',...extra],label);
      valid(point(shape.at)&&(shape.color==='main'||color(shape.color))&&[true,false,undefined].includes(shape.mirror)&&(shape.surface===undefined||['clay','satin','matte','metal','toon','paper','glass'].includes(shape.surface)),`${label}: posisi, warna, surface atau mirror tidak valid.`);
      if(type==='rod'){
        valid(point(shape.to)&&shape.to.some((x,i)=>Math.abs(x-shape.at[i])>=.001)&&positive(shape.radius)&&(shape.end===undefined||number(shape.end,0,10)),`${label}: batang tidak valid.`);
      }else{
        valid(point(shape.size)&&shape.size.every(positive)&&(shape.angle===undefined||number(shape.angle,-360,360))&&(shape.edge===undefined||number(shape.edge,0,10)),`${label}: dimensi atau sudut tidak valid.`);
      }
      count+=shape.mirror?2:1;
    }
  return count;
}
function loadModel(library,name){
  const fs=require('node:fs'), path=require('node:path');
  valid(library&&typeof name==='string'&&/^[a-z][a-z0-9-]{0,47}$/.test(name),'Nama model harus berupa slug di library.');
  const file=path.join(library,name+'.json');
  const stat=fs.lstatSync(file);
  valid(stat.isFile()&&stat.size<=256*1024,`${name}: harus file JSON biasa hingga 256 KiB.`);
  const model=JSON.parse(fs.readFileSync(file,'utf8'));
  keys(model,['parts'],name);
  valid(Array.isArray(model.parts)&&model.parts.length>0&&model.parts.length<=48,`${name}: perlu 1–48 bagian.`);
  const parents=new Set();
  let count=0;
  for(const part of model.parts){
    keys(part,['name','parent','at','shapes','rigid','groundFoot'],name);
    const label=`${name}/${part.name}`;
    if('rigid' in part)valid(typeof part.rigid==='boolean'&&part.parent==='Root',`${label}: rigid harus boolean pada anak langsung Root`);
    if('groundFoot' in part)valid(typeof part.groundFoot==='boolean'&&part.parent==='Root',`${label}: groundFoot harus boolean pada anak langsung Root`);
    valid(identifier(part.name)&&!parents.has(part.name),`${label}: nama pivot tidak valid atau duplikat.`);
    if(!parents.size)valid(part.name==='Root'&&part.parent===undefined&&part.at===undefined,`${name}: mulai dengan Root.`);
    else valid(parents.has(part.parent)&&point(part.at),`${label}: parent harus didefinisikan dulu dan at harus titik lokal.`);
    parents.add(part.name);
    count+=shapes(part.shapes,label);
  }
  valid(count<=256,`${name}: maksimum 256 bentuk setelah pencerminan.`);
  return model;
}
module.exports=function attach(plan,story,library) {
  const {scene}=story;
  const multi=scene?.locations!==undefined;
  keys(scene,[multi?'locations':'environment','actors'],'scene');
  let set;
  if(!multi){
    if(typeof scene.environment==='object')set=require('./environment')(scene.environment,library,{keys,number,point,color,valid,shapes});
    else valid(['garden','town','studio','coast'].includes(scene.environment),'Lingkungan tidak dikenal.');
  }
  valid(Array.isArray(scene.actors)&&scene.actors.length>0&&scene.actors.length<=24,'Perlu 1–24 aktor.');
  const ids=new Set(),models=Object.create(null),rigs=new Map();
  for(const a of scene.actors){
    if(a?.enter!==undefined)valid(Number.isInteger(a.enter)&&number(a.enter,1,plan.shots.length),'Shot masuk salah.');
    const allowed=['enter','id','kind','color','position','scale'];
    if(a?.kind==='custom')allowed.push('model');
    keys(a,allowed,'aktor');
    valid(identifier(a.id)&&!ids.has(a.id),`ID aktor tidak valid atau duplikat: ${a.id}`);
    ids.add(a.id);
    if(a.kind==='custom'){
      valid(typeof a.model==='string','Perlu nama model untuk aktor custom.');
      const model=models[a.model]??=loadModel(library,a.model);
      rigs.set(a.id,model.parts.slice(1).map(p=>p.name));
    }else valid(['robot','cloud','person','mascot','tree','flower','cube','sphere','cylinder'].includes(a.kind),`Model tidak dikenal: ${a.kind}`);
    valid(color(a.color)&&point(a.position)&&number(a.scale,.05,6),`Periksa warna, posisi dan skala ${a.id}.`);
  }
  plan.scene=rigs.size?{...scene,models}:{...scene};
  if(set)plan.scene={...plan.scene,set};
  for (const shot of plan.shots){
    const cue=story.shots[shot.id-1].cue;
    const label=`cue shot ${shot.id}`;
    keys(cue,[...(multi?['location','cast']:[]),'moves','target','width','effect','source','sound','mood'],label);
    valid(point(cue.target)&&number(cue.width,1.5,18),`${label}: target atau lebar salah.`);
    valid(['playful','tense'].includes(cue.mood)&&['pop','whoosh','chime','none'].includes(cue.sound),`${label}: periksa musik / efek suara.`);
    valid(['rain','spark','dust','none'].includes(cue.effect)&&(cue.effect==='none'?cue.source===undefined:ids.has(cue.source)),`${label}: sumber efek salah.`);
    keys(cue.moves,[...ids],label);
    valid(Object.keys(cue.moves).length,`${label}: perlu gerak aktor.`);
    for (const [id,m] of Object.entries(cue.moves)){
      keys(m,[...(multi?['from']:[]),'to','yaw','jump','tilt','scale','scaleDelay','gesture','pose'],id);
      if('scaleDelay' in m)valid(number(m.scaleDelay,0,.95)&&number(m.scale,.05,6),`${label}: scaleDelay perlu scale dan jeda 0–0.95.`);
      if(multi)valid(m.yaw!==null&&m.tilt!==null&&m.jump!==null&&m.gesture!==null,'Gerak tidak boleh null.');
      if(m.pose!==undefined){
        keys(m.pose,rigs.get(id)??[],`${label}: pivot ${id}`);
        for(const [joint,angles] of Object.entries(m.pose)){
          valid(Array.isArray(angles)&&angles.length===3&&angles.every(v=>number(v,-360,360)),`${label}: rotasi ${joint} tidak valid.`);
        }
      }
      valid(point(m.to)&&number(m.yaw??0,-180,180)&&number(m.jump??0,0,8)&&number(m.tilt??0,-90,90)&&number(m.scale??1,.05,6)&&['idle','wave','nod','shake','spin','pour'].includes(m.gesture??'idle'),`${label}: gerak ${id} salah.`);
    }
    shot.cue=cue;
  }
  if(multi)require('./sequence')(plan,story,library,{keys,number,point,color,valid,shapes,identifier});
};
