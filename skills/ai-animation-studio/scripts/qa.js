'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync:exec}=require('node:child_process');
const {resolveRuntimeConfig}=require('./installer/config');
const {VERSION}=require('./installer/constants');
const resolveBin=(key,fallback)=>{
  try{const c=resolveRuntimeConfig({skillRoot:path.dirname(__dirname)}).executables?.[key];return c&&fs.existsSync(c)?c:fallback;}catch{return fallback;}
};
const read=p=>JSON.parse(fs.readFileSync(p));
const write=(p,v)=>fs.writeFileSync(p,JSON.stringify(v,null,2));
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const check=(ok,msg)=>{if(!ok)throw Error(msg);};
const changes='src/adjustments.json';
function audio(repair=false){
  const py=resolveBin('python',process.platform==='win32'?'python':'python3');
  const run=()=>JSON.parse(exec(py,['-B',path.join(__dirname,'verify_audio.py'),...(repair?['--repair']:[])]));
  const result=run();
  if(result.changed.length)audio(false);
  return result;
}
function validate(b){
  let next=0;
  for(const s of b.shots){
    check(s.id>0&&s.startFrame===next&&s.endFrame>s.startFrame&&Number.isInteger(s.endFrame),'Rentang shot '+s.id);
    next=s.endFrame+1;
  }
  check(next===b.video.frames&&next===b.video.fps*b.video.seconds,'Durasi storyboard');
  for(const name of ['scene',...(b.scene.sets??[]).map((_,i)=>'set-'+i),...b.scene.actors.filter(a=>a.kind==='custom').map(a=>a.id)]){
    const file='public/models/'+name+'.glb',buf=fs.readFileSync(file);
    check(buf.toString('ascii',0,4)==='glTF'&&buf.readUInt32LE(8)===buf.length,'GLB rusak '+name);
    const g=JSON.parse(buf.toString('utf8',20,20+buf.readUInt32LE(12)));
    check(g.meshes?.length&&g.meshes.every(m=>m.primitives.length&&m.primitives.every(p=>g.materials?.[p.material]&&g.accessors[p.attributes.POSITION]?.count>0)), 'Mesh/material hilang '+name);
    if(name==='scene')for(const a of b.scene.actors)check(g.nodes.filter(n=>n.name===a.id).length===1,'Model hilang/duplikat '+a.id);
  }
  return audio(true);
}
function samples(b,words){
  return b.shots.flatMap(s=>{
    const n=s.endFrame-s.startFrame;
    const points=new Set([s.startFrame,s.startFrame+Math.round(n/2),s.endFrame]);
    const moves=Object.values(s.cue.moves);
    if(moves.some(m=>m.gesture==='spin'||m.gesture==='shake')||b.direction.motion==='spring'){
      for(const t of [.25,.75])points.add(s.startFrame+Math.round(n*t));
    }
    if(s.cue.effect==='dust')points.add(Math.min(s.endFrame,s.startFrame+Math.round(b.video.fps*.4)));
    const phrases=new Map();
    for(const w of words)if(w.startFrame>=s.startFrame&&w.endFrame<=s.endFrame){
      const old=phrases.get(w.phrase);
      if(!old||old.word.length<w.word.length)phrases.set(w.phrase,w);
    }
    for(const w of phrases.values())points.add(Math.floor((w.startFrame+w.endFrame)/2));
    return [...points].sort((a,b)=>a-b).map(frame=>({shot:s.id,frame}));
  });
}
function render(list,i,env=process.env){
  const samples=list.map(({frame})=>({frame,name:'r'+i+'-f'+frame}));
  write('samples.json',{samples,first:i===0});
  exec(process.execPath,['preview.cjs'],{stdio:'inherit',env});
  return samples.map(({name},j)=>({shot:list[j].shot,name,...read('out/'+name+'.json')}));
}
module.exports={validate,audio,samples,render};

function policy(b,p){
  const ids=b.scene.actors.map(a=>a.id);
  for(const [id,o] of Object.entries(p)){
    check(b.shots.some(s=>String(s.id)===id),'Shot QA tidak dikenal '+id);
    const lead=b.shots[Number(id)-1].cue.cast?.[0]??ids[0];
    for(const [key,v] of Object.entries(o)){
      if(['airborne','grounded','crop','movable','contact'].includes(key)){
        check(Array.isArray(v)&&v.every(a=>ids.includes(a)),'Daftar aktor QA '+key);
        if(key==='movable')check(v.every(id=>['cube','sphere','cylinder','flower','tree'].includes(b.scene.actors.find(a=>a.id===id).kind)&&id!==lead&&b.shots.filter(s=>s.cue.cast?.includes(id)??s.id>=(b.scene.actors.find(a=>a.id===id).enter??1)).length===1),'Hanya dekorasi lepas dapat dipindah');
      }else check(['night','flash','hold','locked','distant','fast','silhouette'].includes(key)&&typeof v==='boolean','Opsi QA tidak valid '+key);
    }
  }
  return p;
}
function light(raw){
  let sum=0,sq=0,white=0;
  for(const y of raw){sum+=y;sq+=y*y;white+=+(y>248);}
  const mean=sum/raw.length;
  return {mean,sd:Math.sqrt(Math.max(0,sq/raw.length-mean**2)),white:white/raw.length};
}
const distance=(a,b)=>Math.hypot(...a.map((x,i)=>x-b[i]));
function inspect(b,frames,p,words){
  const issues=[],identity=new Map(),last=new Map(),ends=new Map();
  for(const m of frames){
    const {shot,frame,bodies,caption}=m,s=b.shots[shot-1],o=p[shot]??{};
    const flag=(type,actor,evidence,method='heuristic',severity='NEEDS_REVIEW')=>issues.push({shot,frame,type,actor,evidence,method,severity,
      action:advice[type]??'Inspect the frame and revise staging or declare shot intent.'});
    const ffmpeg=resolveBin('ffmpeg','ffmpeg');
    const l=m.light??=light(exec(ffmpeg,['-v','error','-i','out/'+m.name+'.jpg','-vf','scale=64:64','-pix_fmt','gray','-f','rawvideo','-']));
    if(!o.flash){
      if(l.mean<3&&l.sd<5)flag('black','',l,'pixel','FAILED');
      else if(l.mean<42&&!o.night)flag('dark','',l);
      else if(l.white>.65)flag('overexposure','',l);
      else if(l.sd<7&&!o.silhouette)flag('blank-sky','',l);
    }
    const expected=words.filter(w=>w.startFrame<=frame&&w.endFrame>=frame).map(w=>w.word);
    const active=caption.filter(c=>c.active).map(c=>c.word);
    if(JSON.stringify(expected)!==JSON.stringify(active))flag('highlight','',{expected,active},'DOM + WAV','FAILED');
    if(caption.some(({rect:[x,y,r,t]})=>x<.05||r>.95||y<.06||t>.92))flag('safe-area','',caption,'DOM');
    const prior=last.get(shot);
    if(prior&&!o.fast&&Math.max(distance(m.eye,prior.eye)/s.cue.width,distance(m.axis,prior.axis))*b.video.fps/(frame-prior.frame)>3)flag('camera-speed','',[prior.eye,m.eye]);
    last.set(shot,m);
    for(const [i,x] of bodies.entries()){
      const {id,rect,position,scale,blockers}=x,[a,t,r,h]=rect;
      const actor=b.scene.actors.find(y=>y.id===id),lead=(s.cue.cast?.[0]??bodies[0].id)===id;
      const prev=identity.get(id);
      if(b.scene.sets&&frame===s.startFrame&&ends.has(id)&&!s.cue.moves[id]?.from&&actor.kind!=='cloud'&&distance(ends.get(id),position)>.035){
        flag('discontinuity',id,[ends.get(id),position],'cut endpoints');
      }
      if(frame===s.endFrame)ends.set(id,position);
      if(prev&&JSON.stringify(prev.colors)!==JSON.stringify(x.colors))flag('material',id,[prev.colors,x.colors],'mesh','FAILED');
      if(b.scene.sets&&!o.movable?.includes(id)&&Math.abs(scale-actor.scale)>.001)flag('scale',id,[actor.scale,scale],'mesh','FAILED');
      identity.set(id,x);
      if(!o.crop?.includes(id)){
        if(x.depth>1||r<0||a>1||t>1||h<0)flag('outside',id,rect);
        else if(Math.min(a,t,1-r,1-h)<-.02)flag('clipped',id,rect);
        if(lead&&Math.max(r-a,h-t)>.93)flag('close',id,rect);
        if(lead&&!o.distant&&Math.max(r-a,h-t)<.105)flag('far',id,rect);
      }
      if(blockers.length===2&&lead&&!o.contact?.includes(id))flag('partial-occlusion',id,blockers,'raycast','WARNING');
      if(blockers.length>=3&&!o.contact?.includes(id))flag('occlusion',id,blockers,'raycast');
      const before=prior?.bodies.find(y=>y.id===id);
      if(before&&!o.fast&&distance(before.position,position)*b.video.fps/(frame-prior.frame)>Math.max(6,s.cue.width*2))flag('actor-speed',id,[before.position,position]);
      const move=s.cue.moves[id];
      const terrain=(b.scene.sets?.[s.continuity?.index]??b.scene).set?.terrain;
      const flat=!terrain||(!terrain.relief&&!terrain.features.length)||Math.hypot(position[0],position[2])<=terrain.clear;
      if(flat&&actor.kind!=='cloud'&&!o.airborne?.includes(id)){
        if(position[1]<-.075)flag('underground',id,position);
        if(position[1]>.12&&!move?.jump&&(o.grounded?.includes(id)||(!move&&['person','robot','mascot','tree','cube','flower','sphere','cylinder'].includes(actor.kind))))flag('floating',id,position);
      }
      if((lead||!o.movable?.includes(id))&&caption.some(({rect:[u,v,w,z]})=>u<r&&w>a&&v<t+.64*(h-t)&&z>t))flag('subtitle-overlap',id,rect);
      for(const y of bodies.slice(i+1)){
        const overlap=x.min.map((v,k)=>(Math.min(x.max[k],y.max[k])-Math.max(v,y.min[k]))/Math.max(.001,Math.min(x.max[k]-v,y.max[k]-y.min[k])));
        if(Math.min(...overlap)>.66&&![id,y.id].some(z=>o.contact?.includes(z)))flag('collision',id,[y.id,overlap],'AABB');
      }
    }
  }
  return issues;
}
const advice={occlusion:'Move only an approved prop or redirect the camera.',highlight:'Check the archived WAV and alignment.',floating:'Confirm support, flight or landing.',dark:'Check key light and night intent.',collision:'Inspect silhouettes and contact.',clipped:'Check the extremities and close-up intent.'};
Object.assign(module.exports,{inspect,policy,light});

function propose(b,rows,p,issues,current){
  const next=structuredClone(current);
  for(const s of b.shots){
    const id=s.id,o=p[id]??{},bad=issues.filter(x=>x.shot===id);
    if(o.locked||!bad.length)continue;
    const has=(...types)=>bad.some(i=>types.includes(i.type));
    const group=rows.filter(m=>m.shot===id),bodies=group.flatMap(m=>m.bodies);
    const main=bodies.filter(a=>!o.movable?.includes(a.id));
    const v=next[id]??{};
    if(b.direction.camera!=='fixed'&&main.length&&bad.some(i=>['outside','close','far','clipped'].includes(i.type)&&!o.movable?.includes(i.actor))){
      const lo=[0,1,2].map(k=>Math.min(...main.map(a=>a.min[k])));
      const hi=[0,1,2].map(k=>Math.max(...main.map(a=>a.max[k])));
      const aspect=b.video.width/b.video.height;
      v.aim=lo.map((x,k)=>(x+hi[k])/2);
      v.zoom=Math.max(1.5,Math.min(18,1.28*Math.max(hi[0]-lo[0],(hi[1]-lo[1])*aspect)/Math.max(1,aspect*1.15)));
    }
    for(const a of group[0].bodies){
      if(bad.some(i=>i.actor===a.id&&['underground','floating'].includes(i.type))){
        const heights=bodies.filter(x=>x.id===a.id).map(x=>x.position[1]);
        if(Math.max(...heights)-Math.min(...heights)<.01){
          const off=(v.offsets??={})[a.id]??[0,0,0];
          off[1]-=a.position[1];v.offsets[a.id]=off;
        }
      }
      if(o.movable?.includes(a.id)&&!s.cue.moves[a.id]&&bad.some(i=>i.type==='occlusion'&&i.evidence.includes(a.id))){
        const old=(v.offsets??={})[a.id]??[0,0,0];
        const origin=s.cue.target;
        v.offsets[a.id]=[old[0]+origin[0]-a.position[0],old[1],old[2]+origin[2]-1.2-a.position[2]];
        (v.sizes??={})[a.id]=Math.min(1,s.cue.width*.12/a.scale);
      }
    }
    if(has('dark','overexposure','black')&&!o.night){
      const e=v.exposure??1;
      v.exposure=e<.25||e>4?1:has('overexposure')?e*.55:e*1.8;
    }
    if(has('safe-area','subtitle-overlap')){
      v.bottom=has('subtitle-overlap')&&!v.zoom?9:17;
      const widest=Math.max(...group.map(m=>m.caption.length?m.caption.at(-1).rect[2]-m.caption[0].rect[0]:0));
      if(widest>.89)v.font=Math.min(1,(v.font??1)*.86/widest);
    }
    if(Object.keys(v).length)next[id]=v;
  }
  return next;
}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function improves(before,after){
  return after.length<before.length&&after.every(y=>before.some(x=>x.type===y.type&&x.actor===y.actor&&x.frame===y.frame&&x.severity===y.severity));
}
function repair(b,p,words,rows,history,env=process.env){
  let current=read(changes),issues=inspect(b,rows,p,words);
  for(let round=1;round<=3&&issues.length;round++){
    const next=propose(b,rows,p,issues,current);
    const affected=rows.filter(r=>!same(next[r.shot],current[r.shot]));
    if(!affected.length)break;
    let trial;
    try{
      write(changes,next);
      trial=render(affected,round,env);
    }finally{write(changes,current);}
    const candidate=rows.map(r=>trial.find(t=>t.frame===r.frame)??r);
    const findings=inspect(b,candidate,p,words);
    let accepted=false;
    for(const shot of new Set(affected.map(r=>r.shot))){
      const match=r=>r.shot===shot;
      const before=issues.filter(match),after=findings.filter(match),keep=improves(before,after)&&
        !findings.some(f=>f.type==='discontinuity'&&!issues.some(old=>same(f,old)));
      history.push({round,shot,before,after,keep,original:current[shot]??{},candidate:next[shot],
        images:rows.filter(match).map(r=>[r.name,trial.find(t=>t.frame===r.frame).name])});
      if(keep){
        accepted=true;current[shot]=next[shot];
        rows=rows.map((r,i)=>match(r)?candidate[i]:r);
      }
    }
    write(changes,current);
    if(!accepted)break;
    issues=inspect(b,rows,p,words);
  }
  return {rows,issues};
}
Object.assign(module.exports,{repair,improves,propose});

function seal(){
  const files=['storyboard.json','preview.cjs','remotion.config.ts',...['src','public'].flatMap(d=>fs.readdirSync(d,{recursive:true}).map(p=>d+'/'+p).filter(p=>fs.statSync(p).isFile()))];
  return Object.fromEntries(files.sort().map(f=>[f,hash(f)]));
}
function report(r){
  r.status=['FAILED','NEEDS_REVIEW','WARNING'].find(k=>r.issues.some(x=>x.severity===k))??'PASS';
  r.iterations=Math.max(r.timingRepair?.iterations??0,...r.history.map(x=>x.round));
  write('out/qa.json',r);
  const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const pic=n=>'<a href="'+n+'.jpg"><img src="'+n+'.jpg" loading="lazy"></a>';
  const details=v=>'<pre>'+esc(JSON.stringify(v,null,2))+'</pre>';
  fs.writeFileSync('out/qa.html',`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
  <title>Studio QA · ${esc(r.project)}</title><style>body{font:16px/1.5 system-ui;background:#121a25;color:#e4edf7;max-width:1120px;margin:auto;padding:4%}
  h2,b,a{color:#88dccb}img{max-width:100%;vertical-align:top}section{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(190px,1fr))}figure{margin:0}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#1c293b;padding:16px}summary{cursor:pointer}</style>
  STUDIO / ${r.engine} · ${esc(r.phase)} · ${r.iterations} iterasi
  <h1>${esc(r.project)} · ${r.status}</h1><a href="qa.json">JSON</a> · Batas pemeriksaan visual mengikuti sampel dan maksud shot. Luma 0–255.
  <h2>Temuan tersisa (${r.issues.length})</h2>${details(r.issues)}
  ${r.post?pic('contact')+details(r.post):''}
  <h2>Audio</h2>${details({audio:r.audio,timingRepair:r.timingRepair})}
  ${r.history.map(h=>`<h2>Shot ${h.shot} · ${h.round} · ${h.keep?'Diterapkan':'Dibatalkan'}</h2>
  ${esc([...new Set(h.before.map(x=>x.type))].join(', '))} · ${h.before.length} → ${h.after.length}
  ${details({awal:h.original,usulan:h.candidate})}<section>${h.images.map(([a,b])=>'<figure>'+pic(a)+pic(b)+'<br>'+a+' → '+b+'</figure>').join('')}</section>
  <details><summary>Pengukuran</summary>${details([h.before,h.after])}</details>`).join('')}
  <h2>Preview</h2><section>${r.rows.map(m=>`<figure>${pic(m.name)}Shot ${m.shot} · ${esc(m.location)} · f${m.frame} · Y ${m.light.mean.toFixed(1)}</figure>`).join('')}</section>`);
  console.log('QA',r.status,path.resolve('out/qa.html'));
}
function start(b){return {project:b.title,engine:VERSION,phase:'preflight',history:[],rows:[],issues:[]};}
function fail(r,error){
  r.issues.push({type:r.phase,severity:'FAILED',method:'validation',evidence:error.message,action:'Correct the indicated input and generate a fresh take.'});
  report(r);
}
function complete(r,b,p,rows,env=process.env){
  r.phase='preview';r.intent=p;
  if(r.audio?.changed.length)r.timingRepair={reason:'Mismatch with archived sample markers',before:r.audio.changed.map(f=>'before-'+f.replaceAll('/','-')),after:r.audio.changed,verified:true,iterations:1};
  const words=read('src/timeline.json');
  r.before=inspect(b,rows,p,words);
  const result=repair(b,p,words,rows,r.history,env);
  r.rows=result.rows;r.issues=result.issues;
  r.rows.forEach((m,i)=>{
    m.location=b.shots[m.shot-1].cue.location??'stage';
    fs.copyFileSync('out/'+m.name+'.jpg','out/st'+i+'.jpg');
  });
  exec(resolveBin('ffmpeg','ffmpeg'),['-loglevel','error','-y','-i','out/st%d.jpg','-vf','scale=270:-2,tile=4x'+Math.ceil(rows.length/4)+':padding=4','-frames:v','1','-q:v','2','out/preview.jpg']);
  r.seal=seal();report(r);
}
function preview(b,options,env=process.env){
  const r=start(b);
  try{
    const p=policy(b,options);
    r.audio=validate(b);
    r.phase='preview';
    complete(r,b,p,render(samples(b,read('src/timeline.json')),0,env),env);
  }catch(e){fail(r,e);throw e;}
}
function gate(){
  const r=read('out/qa.json');
  check(r.phase==='preview'&&r.status==='PASS'&&!r.issues.length&&r.rows.length,'QA belum lolos. Lihat out/qa.html.');
  try{
    check(same(r.seal,seal()),'Input, aset atau renderer berubah setelah QA.');
    audio();
  }catch(e){fail(r,e);throw e;}
  return r;
}
Object.assign(module.exports,{start,fail,gate,report,preview,complete});
