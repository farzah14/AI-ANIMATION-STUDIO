'use strict';
// Reuse one webpack bundle and Chromium process for all cut and model samples.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {bundle}=require('@remotion/bundler');
const {openBrowser,renderStill,selectComposition}=require('@remotion/renderer');
const board=require('./storyboard.json');
let renderCfg={};
try{if(fs.existsSync('src/render-config.json'))renderCfg=JSON.parse(fs.readFileSync('src/render-config.json','utf8'));}catch{}
async function preview(samples,first){
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'studio-frames-'));
  let browser;
  try{
    const serveUrl=await bundle({entryPoint:path.resolve('src/index.tsx'),outDir:path.join(tmp,'bundle')});
    const gl=process.env.STUDIO_GL||renderCfg.gl||'angle';
    const opts={browserExecutable:process.env.STUDIO_BROWSER,chromiumOptions:{gl}};
    browser=await openBrowser('chrome',opts);
    const shared={serveUrl,...opts,puppeteerInstance:browser};
    const previewMaxSide=Number(renderCfg.previewMaxSide)||360;
    const jpegQuality=Number(renderCfg.jpegQuality)||92;
    async function series(id,samples){
      if(!samples.length)return;
      const composition=await selectComposition({...shared,id});
      for(const {frame,name} of samples){
        console.log(id,frame,name);
        let evidence;
        const inspection=id==='Studio';
        const scale=inspection?Math.min(1,previewMaxSide/Math.min(board.video.width,board.video.height)):1;
        await renderStill({...shared,composition,frame,scale,inputProps:{inspection},
          onBrowserLog:({text})=>{
            if(text.startsWith('STUDIO_METRICS'))evidence=JSON.parse(text.slice(14));
          },output:'out/'+name+'.jpg',imageFormat:'jpeg',jpegQuality});
        if(inspection){
          if(evidence?.frame!==frame)throw Error('Pengukuran frame gagal '+frame);
          fs.writeFileSync('out/'+name+'.json',JSON.stringify(evidence));
        }
      }
    }
    if(first)await series('ModelReview',board.scene.actors.filter(a=>a.kind==='custom').map((a,frame)=>({frame,name:a.id+'-views'})));
    await series('Studio',samples);
  }finally{
    if(browser)await browser.close({silent:true});
    fs.rmSync(tmp,{recursive:true,force:true});
  }
}
module.exports=preview;
if(require.main===module){
  const {samples,first}=require('./samples.json');
  preview(samples,first).catch(err=>{console.error(err);process.exitCode=1;});
}
