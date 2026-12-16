// node test/check-cast.cjs <trusted multi-scene take>
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const dir=path.resolve(process.argv[2]);
const board=JSON.parse(fs.readFileSync(path.join(dir,'storyboard.json')));
function read(name){
  const data=fs.readFileSync(path.join(dir,'public/models',name+'.glb'));
  assert.equal(data.toString('ascii',0,4),'glTF');
  const json=JSON.parse(data.toString('utf8',20,20+data.readUInt32LE(12)));
  return json;
}
const cast=read('scene');
const ids=board.scene.actors.map(a=>a.id);
assert.deepEqual(cast.scenes[0].nodes.map(i=>cast.nodes[i].name).sort(),ids.slice().sort());
for(const actor of board.scene.actors){
  const matches=cast.nodes.filter(n=>n.name===actor.id);
  assert.equal(matches.length,1);
  if(actor.kind!=='custom')continue;
  const solo=read(actor.id);
  const parts=board.scene.models[actor.model].parts;
  for(const p of parts){
    const name=p.name==='Root'?actor.id:actor.id+'_'+p.name;
    for(const file of [solo,cast]){
      const index=file.nodes.findIndex(n=>n.name===name);
      assert.ok(index>=0);
      if(p.parent){
        const parent=p.parent==='Root'?actor.id:actor.id+'_'+p.parent;
        assert.ok(file.nodes.find(n=>n.name===parent).children.includes(index));
      }
    }
  }
  console.log(actor.id,parts.length,'pivots OK');
}
for(const [index,location] of board.scene.sets.entries()){
  const model=read('set-'+index);
  assert.ok(model.meshes.length);
  assert.ok(model.nodes.every(n=>!ids.includes(n.name)));
  console.log(location.id,model.meshes.length,'environment meshes, no actors');
}
