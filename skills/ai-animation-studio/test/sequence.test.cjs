const test=require('node:test'),assert=require('node:assert/strict');
const {brief,storyboard}=require('../scripts/studio');
const dir=__dirname+'/../example/astronaut';
const request=require(dir+'/benih-request.json'),original=require(dir+'/benih.json');
const compile=(story=structuredClone(original),r=request)=>storyboard(brief(r),story,dir+'/library');
test('four cuts share one cast, three sets and contiguous frames',()=>{
 const plan=compile();
 assert.deepEqual(plan.shots.map(s=>s.continuity.index),[0,1,2,0]);
 assert.equal(plan.scene.actors.length,3);
 assert.equal(plan.scene.sets.length,3);
 assert.equal(plan.shots.at(-1).endFrame,389);
 for(let i=1;i<4;i++)assert.equal(plan.shots[i].startFrame,plan.shots[i-1].endFrame+1);
 assert.deepEqual(compile(),plan);
});
test('a hidden actor holds its pose, relocation only changes its position',()=>{
 const s=structuredClone(original);
 s.shots[1].cue.moves.Luna.pose={FinL:[0,0,18]};
 const shots=compile(s).shots;
 assert.deepEqual(shots[3].continuity.starts.Luna,{position:[1.16,0,-.33],yaw:-18,tilt:0,pose:{FinL:[0,0,18]}});
 assert.deepEqual(shots[3].continuity.starts.Orbi.pose.Tail,[0,0,18]);
 assert.deepEqual(shots[2].continuity.starts.Orbi.position,shots[1].cue.moves.Orbi.to);
});
test('reject identity changes, ambiguous layouts, unknown locations, hidden sources and teleports',()=>{
 for(const change of [
  s=>s.scene.environment='town',s=>s.scene.locations.Rumah.recipe='../bad',s=>s.shots[0].cue.location='Moon',
  s=>s.shots[0].cue.moves.Orbi.model='bad',s=>s.shots[0].cue.moves.Orbi.color='#111111',
  s=>s.shots[2].cue.moves.Orbi.scale=2,s=>s.shots[0].cue.cast.push('Orbi'),
  s=>s.shots[2].cue.cast=['Benih'],s=>s.shots[2].cue.source='Luna',
  s=>s.shots[0].cue.moves.Orbi.from=[0,0,0],s=>s.shots[3].cue.moves.Luna.from=[0,0],
  s=>{s.shots[1].cue.location='Rumah';s.shots[1].cue.moves.Orbi.from=[0,0,0];s.shots[2].cue.location='Bulan';delete s.scene.locations.Kebun}
 ]){
  const s=structuredClone(original);change(s);assert.throws(()=>compile(s));
 }
});
test('multiple shots at one location and multi-location planning in all modes',()=>{
 for(const mode of ['automatic','guided','advanced']){
  const r=mode==='automatic'?{idea:request.idea}:mode==='guided'?{idea:request.idea,seconds:13,mode,voice:'silent'}:request;
  const s=structuredClone(original);
  while(s.shots.length<brief(r).shots.length){
   const shot=structuredClone(s.shots[0]);shot.id=s.shots.length+1;s.shots.push(shot);
  }
  if(mode==='automatic')for(const shot of s.shots)shot.narration='Orbi berpetualang.';
  assert.equal(compile(s,r).scene.sets.length,3);
 }
});
