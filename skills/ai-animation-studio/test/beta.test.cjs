'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {spawnSync}=require('node:child_process');
const cli=require.resolve('../scripts/studio'), studio=require(cli);
const idea='Kelinci menemukan bunga';
function sandbox(t){
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'studio-beta-'));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  const env={...process.env,STUDIO_HOME:cwd,HOME:cwd};
  const write=(name,data)=>fs.writeFileSync(path.join(cwd,name),JSON.stringify(data));
  const run=(...args)=>spawnSync(process.execPath,[cli,...args],{env,cwd,encoding:'utf8'});
  return {cwd,env,write,run};
}

test('CLI route and brief apply saved voice only on creation, including Automatic',t=>{
  const {run,write}=sandbox(t);
  for(const defaultProvider of ['silent','local','recorded','edge']){
    write('preferences.json',{schemaVersion:1,voiceover:{defaultProvider,defaultLanguage:'en'}});
    for(const provider of [undefined,'local','recorded','edge']){
      write('input.json',{idea,provider});
      const prompt={local:'suara lokal',recorded:'rekaman WAV',edge:'Edge TTS'};
      const route=JSON.parse(run('route',idea,prompt[provider]||'').stdout);
      const plan=JSON.parse(run('brief','input.json').stdout);
      assert.deepEqual(plan.audio,route.brief.audio);
      const wanted=provider||defaultProvider;
      if(wanted==='silent'){
        assert.deepEqual(plan.audio,{voice:'silent',captions:'none'});
        assert(plan.shots.every(s=>s.maxWords===0));
      }else assert.deepEqual(plan.audio,{voice:'en',provider:wanted,captions:'word-sync'});
    }
    assert.equal(JSON.parse(run('route',idea,'tanpa narasi').stdout).brief.audio.voice,'silent');
  }
});

test('Edge consent per invocation, no child on denial, no fallback after failure',t=>{
  const {cwd,env,write,run}=sandbox(t);
  write('preferences.json',{schemaVersion:1,privacy:{allowExternalServices:true},voiceover:{defaultProvider:'edge'}});
  // Stub every child, including uv and Python. Never run a network-capable client.
  const marker=path.join(cwd,'calls');
  fs.writeFileSync(path.join(cwd,'block.cjs'),`
    require('node:child_process').spawnSync=(cmd,args)=>{
      require('node:fs').appendFileSync('' + process.env.STUDIO_HOME + '/calls',JSON.stringify({cmd,args})+'\\n');
      return {status:71};
    };
  `);
  // Exercise the online branch with all subprocesses intercepted.
  env.STUDIO_OFFLINE='0';
  env.NODE_OPTIONS='--require "'+path.join(cwd,'block.cjs')+'"';
  const story=require.resolve('../example/cerita.json');
  const input=require('../example/request.json');
  let n=0;
  for(const provider of [undefined,'edge','local','recorded']){
    write('brief.json',studio.brief(provider?{...input,provider}:input));
    for(const cmd of ['audio','preview','render']){
      const result=run(cmd,'brief.json',story,'take'+(++n));
      assert.equal(result.status,1);
      if(!provider||provider==='edge'){
        assert.match(result.stderr,/--allow-edge/);
        assert(!fs.existsSync(marker));
        const allowed=run(cmd,'brief.json',story,'take'+(++n),'--allow-edge');
        assert.equal(allowed.status,1);
        assert.match(allowed.stderr,/71/);
      }
      const call=JSON.parse(fs.readFileSync(marker,'utf8'));
      assert.equal(call.args.includes('--allow-edge'),!provider||provider==='edge');
      assert.equal(call.args.includes('--recordings'),provider==='recorded');
      assert.match(call.cmd,!provider||provider==='edge'?/uv$/:/python3?$/);
      fs.unlinkSync(marker);
    }
  }
  write('storyboard.json',{audio:{voice:'id'},shots:[],video:{}});
  const py=spawnSync('python3',['-B',path.join(path.dirname(cli),'audio.py'),cwd],{env,cwd,encoding:'utf8'});
  assert.equal(py.status,1);
  assert.match(py.stderr,/--allow-edge/);
});

test('offline catalog matches all eight manifests, strict checks reject missing and disabled packs',()=>{
  const offline=require('node:vm').runInNewContext(fs.readFileSync(cli,'utf8')+';studio');
  const registry=require('../scripts/styles/registry').loadRegistry();
  assert.equal(Object.keys(offline.choices.style).length,8);
  for(const style of Object.keys(offline.choices.style)){
    const request={idea,style};
    const plan=JSON.parse(JSON.stringify(offline.newBrief(request)));
    assert.deepEqual(plan,studio.newBrief(request,{},registry));
    assert.throws(()=>studio.newBrief(request,{}, {styles:[]}),/tidak terpasang/);
    assert.throws(()=>studio.newBrief(request,{}, {styles:[{...registry.byId[style],enabled:false}]}),/dinonaktifkan/);
  }
});

test('ambiguous installs return before preparation, even with --yes',async t=>{
  const {cwd,env}=sandbox(t);
  const opts={homeDir:cwd,studioHome:path.join(cwd,'studio'),env:{...env,PATH:'',XDG_CONFIG_HOME:cwd},yes:true,json:true};
  for(const count of [0,2]){
    if(count) for(const name of ['.codex','.claude']) fs.mkdirSync(path.join(cwd,name));
    const res=await require('../scripts/installer/lifecycle').runInstall(opts);
    assert.equal(res.detectedAgents.length,count);
    assert.equal(res.ok,false);
    assert.equal(res.readyForProduction,false);
    assert.match(res.nextStepNote,/--agent/);
    assert(!fs.existsSync(opts.studioHome));
  }
});

test('low, normal and unknown memory keep requested quality',()=>{
  const spec=Object.freeze({width:1080,height:1920,fps:30,quality:'full'});
  const check=memory=>require('../scripts/installer/profile').checkRenderFeasibility({memory},{id:'balanced'},spec);
  assert.match(check({availableGb:0.9,totalGb:8}).warnings.join(),/Low available RAM/);
  assert.equal(check({availableGb:7,totalGb:16}).warnings.length,0);
  assert.match(check(undefined).warnings.join(),/tidak diketahui/);
});

test('take keeps executable links local and excludes build cache',t=>{
  const {cwd}=sandbox(t), src=path.join(cwd,'node_modules'), dest=path.join(cwd,'take');
  fs.mkdirSync(path.join(src,'.bin'),{recursive:true});
  fs.mkdirSync(path.join(src,'.cache'));
  fs.writeFileSync(path.join(src,'.cache','old'),'old');
  fs.writeFileSync(path.join(src,'cli'),'ok',{mode:0o755});
  fs.symlinkSync('../cli',path.join(src,'.bin','tool'));
  require('../scripts/installer/deps').copyEngineModules(src,dest);
  assert(!fs.existsSync(path.join(dest,'.cache')));
  assert.equal(fs.realpathSync(path.join(dest,'.bin','tool')),path.join(dest,'cli'));
  fs.accessSync(path.join(dest,'cli'),fs.constants.X_OK);
});

test('CLI animation-render discovers projects only when no target is supplied',t=>{
  const {cwd:tempDir,run,write}=sandbox(t);
  const cwd=fs.realpathSync(tempDir);
  const route=(target='')=>{
    const result=run('route',`/animation-render ${target}`);
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  };
  const ready=(target,expected)=>{
    const result=route(target);
    assert.equal(result.status,'render_ready');
    assert.equal(result.action,'render');
    assert.equal(result.targetDir,path.join(cwd,expected));
  };
  const empty=route();
  assert.equal(empty.status,'clarification_needed');
  assert.deepEqual(empty.candidates,[]);

  fs.mkdirSync(path.join(cwd,'A'));
  write('A/storyboard.json',{});
  ready('','A');
  ready('A','A');
  fs.mkdirSync(path.join(cwd,'incomplete'));
  write('incomplete/brief.json',{});
  for(const target of ['B','lanjutkan proyek B','incomplete']){
    const result=route(target);
    assert.equal(result.status,'invalid_project',target);
    assert.equal(result.ok,false);
    assert.equal(result.action,undefined);
    assert.equal(result.targetDir,path.join(cwd,target));
  }

  fs.mkdirSync(path.join(cwd,'Take dua'));
  write('Take dua/brief.json',{});
  write('Take dua/cerita.json',{});
  const multiple=route();
  assert.equal(multiple.status,'clarification_needed');
  assert.deepEqual(multiple.candidates.map(c=>c.name).sort(),['A','Take dua']);
  ready('Take dua','Take dua');
  ready('A','A');
});
