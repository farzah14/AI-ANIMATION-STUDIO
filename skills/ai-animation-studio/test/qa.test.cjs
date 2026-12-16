'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const qa=require('../scripts/qa'),studio=require('../scripts/studio');
const dir=path.resolve(__dirname,'../example/astronaut');
const b=studio.storyboard(require(dir+'/benih-brief.json'),require(dir+'/benih.json'),dir+'/library');
test('include exact cuts, jump apex and spin quarters',()=>{
  const samples=qa.samples(b,[]);
  for(const s of b.shots){
    const frames=samples.filter(x=>x.shot===s.id).map(x=>x.frame);
    assert.equal(frames[0],s.startFrame);assert.equal(frames.at(-1),s.endFrame);
    assert(frames.includes(Math.round((s.startFrame+s.endFrame)/2)));
  }
  assert.equal(samples.filter(x=>x.shot===4).length,5);
});
test('reject unauthorized changes to identity and unknown shot policies',()=>{
  assert.throws(()=>qa.policy(b,{1:{movable:['Orbi']}}));
  assert.throws(()=>qa.policy(b,{10:{night:true}}));
  assert.throws(()=>qa.policy(b,{1:{night:1}}));
  assert.deepEqual(qa.policy(b,{2:{airborne:['Benih']}}),{2:{airborne:['Benih']}});
});
test('roll back equal or worse changes and newly introduced failures',()=>{
  const a={type:'clipped',frame:0},c={type:'close',frame:0};
  assert(!qa.improves([a],[a]));
  assert(!qa.improves([a,c],[{type:'dark',frame:0}]));
  assert(qa.improves([a,c],[]));
});
test('real local audio and marker based restoration',t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'qa-audio-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const request={...b.request,voice:'id',provider:'local'};
  fs.writeFileSync(folder+'/brief.json',JSON.stringify(studio.brief(request)));
  const run=spawnSync(process.execPath,[require.resolve('../scripts/studio'),'audio','brief.json',dir+'/benih-suara.json','take'],{cwd:folder});
  assert.equal(run.status,0,run.stderr.toString());
  const take=folder+'/take',file=take+'/src/timeline.json',original=fs.readFileSync(file);
  const words=JSON.parse(original);words[0].startFrame+=2;fs.writeFileSync(file,JSON.stringify(words));
  const verify=(...args)=>spawnSync('python3',['-B',path.resolve(__dirname,'../scripts/verify_audio.py'),...args],{cwd:take});
  assert.notEqual(verify().status,0);
  assert.equal(verify('--repair').status,0);
  assert.deepEqual(fs.readFileSync(file),original);
  assert.equal(verify().status,0);
  fs.unlinkSync(take+'/public/audio/vo.wav');
  assert.notEqual(verify().status,0);
});
test('missing recipe fails with an actionable report before rendering',t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'qa-model-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  fs.copyFileSync(dir+'/benih.json',folder+'/story.json');
  const run=spawnSync(process.execPath,[require.resolve('../scripts/studio'),'preview',dir+'/benih-brief.json','story.json','take'],{cwd:folder});
  assert.notEqual(run.status,0);
  const r=JSON.parse(fs.readFileSync(folder+'/take/out/qa.json'));
  assert.equal(r.status,'FAILED');assert.match(r.issues[0].evidence,/kucing-orbit/);
  assert.equal(fs.existsSync(folder+'/take/out/video.mp4'),false);
});
