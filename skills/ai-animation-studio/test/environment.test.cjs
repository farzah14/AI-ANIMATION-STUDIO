const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const root=path.resolve(__dirname,'..');
const {brief,storyboard}=require(root+'/scripts/studio');
const dir=root+'/example/astronaut',story=require(dir+'/pendaratan.json');
const plan=brief(require(dir+'/bulan.json'));
test('reuse both sets outside skill; reject bad or excessive input',t=>{
 const dest=fs.mkdtempSync(path.join(os.tmpdir(),'studio-'));
 t.after(()=>fs.rmSync(dest,{recursive:true,force:true}));
 for(const folder of ['library','environments'])fs.cpSync(dir+'/'+folder,dest+'/'+folder,{recursive:true});
 const copy=structuredClone(story);
 const run=()=>storyboard(plan,copy,dest+'/library').scene.set;
 for(const recipe of ['serambi','regolit']){
   copy.scene.environment.recipe=recipe;
   assert.deepEqual(run(),require(dir+'/environments/'+recipe+'.json'));
 }
 const original=run(),file=dest+'/environments/regolit.json';
 for(const change of [v=>v.seed=-1,v=>v.sky.orbs[0].at=[1],v=>v.light.power=10,v=>v.terrain.features[0].radius=0,v=>v.groups[0].scatter.count=301,v=>v.groups[0].rotation=null,v=>v.groups[0].shapes[0].script='x',v=>v.groups[0].shapes[0].size=[0,1,1]]){
  const data=structuredClone(original);change(data);
  fs.writeFileSync(file,JSON.stringify(data));assert.throws(run);
 }
 fs.unlinkSync(file);fs.symlinkSync(dir+'/environments/regolit.json',file);assert.throws(run);
 copy.scene.environment.recipe='../regolit';assert.throws(run);
});
test('budget counts mirrored shapes across all copies',t=>{
 const dest=fs.mkdtempSync(path.join(os.tmpdir(),'studio-'));
 t.after(()=>fs.rmSync(dest,{recursive:true,force:true}));
 fs.cpSync(dir+'/library',dest+'/library',{recursive:true});
 fs.mkdirSync(dest+'/environments');
 const data=structuredClone(require(dir+'/environments/regolit.json'));
 data.groups.forEach(g=>{g.scatter.count=120;g.shapes[0].mirror=true});
 fs.writeFileSync(dest+'/environments/regolit.json',JSON.stringify(data));
 assert.throws(()=>storyboard(plan,story,dest+'/library'),/900/);
});
test('scatter alignment is an optional boolean independent of height snapping',t=>{
 const dest=fs.mkdtempSync(path.join(os.tmpdir(),'studio-grid-'));
 t.after(()=>fs.rmSync(dest,{recursive:true,force:true}));
 for(const folder of ['library','environments'])fs.cpSync(dir+'/'+folder,dest+'/'+folder,{recursive:true});
 const data=structuredClone(require(dir+'/environments/regolit.json'));
 const group=data.groups[0],file=dest+'/environments/regolit.json';
 group.snap=false;
 const compile=value=>{
  group.scatter.alignToGrid=value;
  fs.writeFileSync(file,JSON.stringify(data));
  return storyboard(plan,story,dest+'/library').scene.set.groups[0];
 };
 for(const value of [true,false]){
  const compiled=compile(value);
  assert.equal(compiled.scatter.alignToGrid,value);
  assert.equal(compiled.snap,false);
 }
 for(const value of [null,1,'true'])assert.throws(()=>compile(value),/scatter\.alignToGrid/);
});
test('optional voxel sky controls preserve validated recipe values', t => {
 const dest=fs.mkdtempSync(path.join(os.tmpdir(),'studio-sky-'));
 t.after(()=>fs.rmSync(dest,{recursive:true,force:true}));
 for(const folder of ['library','environments'])fs.cpSync(dir+'/'+folder,dest+'/'+folder,{recursive:true});
 const data=structuredClone(require(dir+'/environments/regolit.json'));
 const file=dest+'/environments/regolit.json';
 const controls={isometricElevation:13.2,fogRange:[21,43],squareStars:true};
 const compile=patch=>{
  fs.writeFileSync(file,JSON.stringify({...data,sky:{...data.sky,...controls,...patch}}));
  return storyboard(plan,story,dest+'/library').scene.set.sky;
 };
 assert.deepEqual(compile({}),{...data.sky,...controls});
 for(const invalid of [{isometricElevation:0},{fogRange:[43,21]},{fogRange:[1]},{squareStars:'true'}]){
  assert.throws(()=>compile(invalid),/sky\./);
 }
});
test('enter and dust require valid shot and actor references',()=>{
 for(const change of [s=>s.scene.actors[0].enter=4,s=>s.shots[1].cue.source='Unknown']){
   const bad=structuredClone(story);change(bad);
   assert.throws(()=>storyboard(plan,bad,dir+'/library'),/masuk|sumber/);
 }
});
test('all four legacy settings still compile with the astronaut rigs',()=>{
 const copy=structuredClone(story);
 for(const env of ['garden','studio','town','coast']){
   copy.scene.environment=env;
   assert.equal(storyboard(plan,copy,dir+'/library').scene.environment,env);
 }
});
test('custom models can opt in individual root feet for voxel terrain contact',t=>{
 const dest=fs.mkdtempSync(path.join(os.tmpdir(),'studio-foot-'));
 t.after(()=>fs.rmSync(dest,{recursive:true,force:true}));
 for(const folder of ['library','environments'])fs.cpSync(dir+'/'+folder,dest+'/'+folder,{recursive:true});
 const file=dest+'/library/kucing-orbit.json';
 const model=JSON.parse(fs.readFileSync(file,'utf8'));
 const foot=model.parts.find(p=>p.name==='Boots');
 const compile=()=>storyboard(plan,structuredClone(story),dest+'/library').scene.models['kucing-orbit'];
 foot.groundFoot=true;
 fs.writeFileSync(file,JSON.stringify(model));
 assert.equal(compile().parts.find(p=>p.name===foot.name).groundFoot,true);
 for(const patch of [{groundFoot:'true'},{groundFoot:true,parent:'Head'}]){
   const invalid=structuredClone(model);
   Object.assign(invalid.parts.find(p=>p.name===foot.name),patch);
   fs.writeFileSync(file,JSON.stringify(invalid));
   assert.throws(compile,/groundFoot/);
 }
});
