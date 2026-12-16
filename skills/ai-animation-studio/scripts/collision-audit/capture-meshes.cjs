'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {createRequire}=require('node:module');
const [arg,dest,actors,range]=process.argv.slice(2);
assert.ok(arg&&dest&&actors, 'Usage: capture-meshes.cjs probe output.json ActorA,ActorB [first:last]');
const names=actors.split(',');
assert.ok(names.length===2&&names.every(Boolean)&&names[0]!==names[1], 'Choose two distinct actor IDs');
const take=path.resolve(arg);
const req=createRequire(path.join(take,'package.json'));
const board=req('./storyboard.json');
assert.ok(!range||/^\d+:\d+$/.test(range), 'Frame range must be first:last');
const [start,end]=range?range.split(':').map(Number):[0,board.video.frames-1];
assert.ok(start<=end&&end<board.video.frames, 'Frame range is outside the composition');
const shots=board.shots.filter(shot=>shot.startFrame<=end&&shot.endFrame>=start);
assert.ok(shots.length&&shots.every(shot=>shot.continuity?.index===shots[0].continuity?.index),
  'Capture a separate frame range for each location.');
const {bundle}=req('@remotion/bundler');
const {openBrowser,renderStill,selectComposition}=req('@remotion/renderer');
const {gl}=req('./src/render-config.json');
async function main(){
  const browserExecutable=process.env.STUDIO_BROWSER;
  assert.ok(browserExecutable,'Set STUDIO_BROWSER to your sandbox-preserving Chrome launcher');
  const serveUrl=await bundle({entryPoint:path.join(take,'src/index.tsx'),enableCaching:false});
  const chromiumOptions={gl};
  const browser=await openBrowser('chrome',{browserExecutable,chromiumOptions});
  try {
    const shared={serveUrl,puppeteerInstance:browser,browserExecutable,chromiumOptions,logLevel:'error'};
    const composition=await selectComposition({...shared,id:'Studio'});
    assert.equal(composition.durationInFrames,board.video.frames);
    const runs=[];
    for(const reverse of [false,true]){
      const records=new Map();
      await renderStill({...shared,composition,frame:start,imageFormat:'png',scale:0.125,
        inputProps:{meshAudit:{actors:names,start,end,reverse}},
        onBrowserLog:({text})=>{
          if(!text.startsWith('R1_MESH '))return;
          const row=JSON.parse(text.slice(8));
          records.set(row.kind==='mesh'?row.actor+':'+row.index:row.frame,row);
        }});
      const frames=Array.from({length:end-start+1},(_,i)=>records.get(start+i));
      assert.ok(frames.every(Boolean),'Some frames are missing');
      const meshes=[...records.values()].filter(x=>x.kind==='mesh').sort((a,b)=>a.actor.localeCompare(b.actor)||a.index-b.index);
      for(const name of names)assert.ok(meshes.some(x=>x.actor===name));
      runs.push({width:composition.width,height:composition.height,frameRange:[start,end],meshes,frames});
    }
    assert.deepEqual(runs[0],runs[1],'Poses depend on evaluation order');
    fs.writeFileSync(dest,JSON.stringify({...runs[0],reverseOrderMatches:true})+'\n',{flag:'wx'});
  }finally{await browser.close({silent:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
