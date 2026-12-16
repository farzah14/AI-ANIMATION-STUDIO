'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const qa=require('./qa');
const {resolveRuntimeConfig,toEngineRenderConfig}=require('./installer/config');
const {verifyEngineCache,engineLockHash,copyEngineModules}=require('./installer/deps');
const {detectMemory}=require('./installer/detect');
const {checkRenderFeasibility}=require('./installer/profile');
const {resolveEngineStyleConfig}=require('./styles/registry');
const root=path.dirname(__dirname);
const resolveBin=(cfg,key,fallback)=>{
  const candidate=cfg?.executables?.[key];
  return candidate&&fs.existsSync(candidate)?candidate:fallback;
};
const run=(cmd,args,capture=false,env=process.env)=>{
  const result=spawnSync(cmd,args,{stdio:capture?['ignore','pipe','inherit']:'inherit',encoding:'utf8',env,windowsHide:true});
  if(result.error)throw result.error;
  if(result.status!==0)throw Error(`${cmd} gagal (${result.signal||result.status}). Lihat pesan di atas.`);
  return result.stdout;
};
const json=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const cli=(cfg,renderCfg,env,...args)=>run(resolveBin(cfg,'npx','npx'),['--no-install','remotion',...args,`--gl=${renderCfg.gl||'angle'}`,'--log=error'],false,env);
const tile=(cfg,input,filter,dest)=>run(resolveBin(cfg,'ffmpeg','ffmpeg'),['-hide_banner','-loglevel','error','-y','-i',input,'-vf',filter,'-frames:v','1','-q:v','2',dest]);
function ensureTimeline(board){
  const words=json('src/timeline.json');
  let index=0,end=-1;
  for(const shot of board.shots){
    for(const word of shot.narration.split(/\s+/u).filter(Boolean)){
      const w=words[index++];
      if(!w||w.word!==word||!Number.isInteger(w.startFrame)||!Number.isInteger(w.endFrame)||w.startFrame<=end||w.startFrame<shot.startFrame||w.endFrame<w.startFrame||w.endFrame>shot.endFrame||!Number.isInteger(w.phrase))throw Error(`Timestamp tidak valid di shot ${shot.id}, kata ${word}.`);
      end=w.endFrame;
    }
  }
  if(words.length!==index)throw Error('Timeline memuat kata tambahan.');
}
function warnCapacity(profile,video){
  let memory;
  try { memory=detectMemory(); } catch { /* Report unknown capacity below. */ }
  const feasibility=checkRenderFeasibility({memory},profile,video);
  for(const w of feasibility.warnings)console.warn('Peringatan perangkat:',w);
  for(const alt of feasibility.alternatives)console.warn('Alternatif:',alt);
}
function produce(board,folder,preview,recordings,audioOnly=false,allowEdge=false){
  const edge=board.audio.voice!=='silent'&&(board.audio.provider??'edge')==='edge';
  if(edge && allowEdge!==true)throw Error('Edge mengirim narasi ke Microsoft. Pilih lokal (local), rekaman (recorded), silent, atau tambahkan --allow-edge dengan persetujuan untuk proses ini.');
  if(!audioOnly&&!board.scene)throw Error('Storyboard teks saja. Tambahkan scene dan cue untuk setiap shot sebelum render.');
  const cfg=resolveRuntimeConfig({skillRoot:root});
  const styleCfg=audioOnly?null:resolveEngineStyleConfig(board.direction?.style,{skillRoot:root,studioHome:cfg.paths.studioHome});
  const renderCfg=toEngineRenderConfig(cfg.profile);
  const runEnv={...process.env};
  if(cfg.executables.browser&&!runEnv.STUDIO_BROWSER)runEnv.STUDIO_BROWSER=cfg.executables.browser;
  if(cfg.executables.python&&!runEnv.STUDIO_PYTHON)runEnv.STUDIO_PYTHON=cfg.executables.python;
  if(cfg.extraPy&&!runEnv.EXTRA_PY)runEnv.EXTRA_PY=cfg.extraPy;
  runEnv.STUDIO_GL=runEnv.STUDIO_GL||renderCfg.gl;
  runEnv.STUDIO_GEOMETRY_DETAIL=runEnv.STUDIO_GEOMETRY_DETAIL||renderCfg.geometryDetail;

  const lockHash=audioOnly?null:engineLockHash(root);
  const cached=audioOnly?null:verifyEngineCache(path.join(cfg.paths.cacheDir,'engine-deps',lockHash),lockHash);
  if(cached&&!cached.ready){
    if(runEnv.STUDIO_OFFLINE==='1')throw Error('Cache engine belum siap. Jalankan install atau repair dengan izin unduhan sebelum render offline.');
    console.warn('Cache engine belum siap. npm ci dapat mengunduh dependensi saat render pertama.');
  }
  const target=path.resolve(folder);
  if(target===root||target.startsWith(root+path.sep))throw Error('Pilih folder keluaran di luar skill.');
  fs.mkdirSync(target);
  process.chdir(target);
  if(styleCfg){
    fs.cpSync(path.join(root,'engine'),'.',{recursive:true,filter:p=>path.basename(p)!=='node_modules'});
    fs.writeFileSync('src/render-config.json',JSON.stringify(renderCfg,null,2)+'\n');
    if(styleCfg.enabled===false)console.warn(`Peringatan style: Style Pack "${styleCfg.id}" sedang dinonaktifkan untuk proyek baru, tetap digunakan untuk merender proyek ini.`);
    fs.writeFileSync('src/style-config.json',JSON.stringify(styleCfg,null,2)+'\n');
    warnCapacity(cfg.profile,board.video);
  }
  fs.cpSync(path.join(root,'assets/audio'),'public/audio',{recursive:true});
  fs.mkdirSync('public/models',{recursive:true});
  fs.mkdirSync('out');
  fs.copyFileSync('public/audio/credits.txt','out/credits.txt');
  fs.writeFileSync('storyboard.json',JSON.stringify(board,null,2));
  try{
  const audioArgs=['-B',path.join(__dirname,'audio.py'),target];
  if(edge)audioArgs.push('--allow-edge');
  if(board.audio.provider==='recorded')audioArgs.push('--recordings',recordings);
  const pyBin=resolveBin(cfg,'python',process.platform==='win32'?'python':'python3');
  const uvBin=resolveBin(cfg,'uv','uv');
  const blenderBin=resolveBin(cfg,'blender','blender');
  const npmBin=resolveBin(cfg,'npm','npm');
  if(edge)run(uvBin,['run','--no-project','--with','edge-tts==7.4.2','python',...audioArgs],false,runEnv);
  else run(pyBin,audioArgs,false,runEnv);
  if(audioOnly){
    ensureTimeline(board);
    console.log('Audio:',path.resolve('out'));
    return;
  }
  for(const location of board.scene.sets??[board.scene]){
    if(!location.set)continue;
    fs.mkdirSync('environments',{recursive:true});
    fs.writeFileSync('environments/'+location.environment.recipe+'.json',JSON.stringify(location.set,null,2));
  }
  if(board.scene.models){
    fs.mkdirSync('library');
    for(const [name,recipe] of Object.entries(board.scene.models)){
      fs.writeFileSync(`library/${name}.json`,JSON.stringify(recipe,null,2));
    }
  }
  if(!runEnv.EXTRA_PY){
    try{
      const site=run(uvBin,['run','--no-project','--python-preference','system','--python',runEnv.STUDIO_PYTHON||pyBin,'--with','numpy','python','-c','import numpy,os;print(os.path.dirname(os.path.dirname(numpy.__file__)))'],true,runEnv).trim();
      if(site)runEnv.EXTRA_PY=site;
    }catch{
      // Blender may bundle its own NumPy on macOS/Windows or official portable builds.
    }
  }
  run(blenderBin,['--background','--factory-startup','--python-exit-code','1','--python',path.join(__dirname,'build_glb.py'),'--',target],false,runEnv);
  if(cached.ready){
    copyEngineModules(cached.nodeModulesPath,'node_modules');
  }else{
    const npmCache=path.join(cfg.paths.cacheDir,'npm-cache');
    const npmArgs=['ci','--prefer-offline','--no-audit','--no-fund'];
    if(fs.existsSync(npmCache))npmArgs.push('--cache',npmCache);
    run(npmBin,npmArgs,false,runEnv);
  }
  run(npmBin,['run','typecheck'],false,runEnv);
  const options=path.resolve(recordings,'../qa-intent.json');
  qa.preview(board,fs.existsSync(options)?json(options):{},runEnv);
  }catch(e){
    if(!audioOnly&&!fs.existsSync('out/qa.json'))qa.fail(qa.start(board),e);
    throw e;
  }
  if(!preview)finish(target);
}
function finish(folder){
  process.chdir(folder);
  if(!fs.existsSync('out/preview.jpg'))throw Error('Jalankan preview dahulu.');
  if(fs.existsSync('out/video.mp4'))throw Error('Video sudah ada. Pilih proyek baru.');
  const cfg=resolveRuntimeConfig({skillRoot:root});
  const renderCfg=fs.existsSync('src/render-config.json')?json('src/render-config.json'):toEngineRenderConfig(cfg.profile);
  const runEnv={...process.env};
  if(cfg.executables.browser&&!runEnv.STUDIO_BROWSER)runEnv.STUDIO_BROWSER=cfg.executables.browser;
  runEnv.STUDIO_GL=runEnv.STUDIO_GL||renderCfg.gl||'angle';
  const ffprobeBin=resolveBin(cfg,'ffprobe','ffprobe');
  const ffmpegBin=resolveBin(cfg,'ffmpeg','ffmpeg');
  const pyBin=resolveBin(cfg,'python',process.platform==='win32'?'python':'python3');
  const report=qa.gate();
  report.phase='post-render';
  try{
  const board=json('storyboard.json');
  ensureTimeline(board);
  const {width,height,fps,frames,seconds}=board.video;
  warnCapacity(cfg.profile,board.video);
  const concurrency=Number(renderCfg.concurrency)||2;
  cli(cfg,renderCfg,runEnv,'render','src/index.tsx','Studio','out/render.mp4',`--concurrency=${concurrency}`,'--codec=h264','--audio-codec=aac');
  const probe=JSON.parse(run(ffprobeBin,['-v','error','-show_entries','stream=codec_type,codec_name,width,height,nb_frames,r_frame_rate,duration','-of','json','out/render.mp4'],true,runEnv));
  const v=probe.streams.find(s=>s.codec_type==='video');
  const a=probe.streams.find(s=>s.codec_type==='audio');
  console.log(probe.streams);
  if(v?.codec_name!=='h264'||a?.codec_name!=='aac'||v.width!==width||v.height!==height||Number(v.nb_frames)!==frames||v.r_frame_rate!==`${fps}/1`||Math.abs(v.duration-seconds)>.01||Math.abs(a.duration-seconds)>.1)throw Error('Format, jumlah frame atau durasi menyimpang dari brief.');
  run(ffmpegBin,['-hide_banner','-nostats','-i','out/render.mp4','-vn','-af','volumedetect','-f','null','-'],false,runEnv);
  tile(cfg,'out/render.mp4',`fps=12/${seconds},scale=270:-2,tile=4x3:padding=3`,'out/contact.jpg');
  const scan=JSON.parse(run(pyBin,['-B',path.join(__dirname,'scan.py'),'out/render.mp4'],true,runEnv));
  report.post={...probe,...scan};
  report.issues.push(...scan.issues);
  qa.report(report);
  if(report.status!=='PASS')throw Error('Periksa hasil decode di out/qa.html');
  fs.renameSync('out/render.mp4','out/video.mp4');
  console.log('Video:',path.resolve('out/video.mp4'));
  }catch(e){if(!report.post||report.status==='PASS')qa.fail(report,e);throw e;}
}
module.exports={produce,finish};
