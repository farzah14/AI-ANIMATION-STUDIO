'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const [from,target]=process.argv.slice(2).map(p=>path.resolve(p));
fs.mkdirSync(target);
for(const entry of ['public','node_modules','package.json','tsconfig.json','storyboard.json','remotion.config.ts']){
  fs.symlinkSync(path.join(from,entry),path.join(target,entry));
}
const ownSource=path.join(target,'src');
fs.cpSync(fs.realpathSync(path.join(from,'src')),ownSource,{recursive:true});
assert.ok(fs.lstatSync(ownSource).isDirectory());
fs.copyFileSync(path.join(__dirname,'mesh-probe.ts'),path.join(ownSource,'mesh-probe.ts'),fs.constants.COPYFILE_EXCL);
const file=path.join(ownSource,'world.tsx');
assert.ok(fs.lstatSync(file).isFile(), 'Expected a regular source file');
const mark='    set.animate(camera as T.PerspectiveCamera,frame);';
const world=fs.readFileSync(file,'utf8');
assert.equal(world.split(mark).length,2);
fs.writeFileSync(file,"import {captureMeshes} from './mesh-probe';\n"+
  world.replace(mark,mark+'\n    captureMeshes(set,camera as T.PerspectiveCamera,frame);'));
