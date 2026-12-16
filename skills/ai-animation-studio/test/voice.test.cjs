'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const cli=path.resolve(__dirname,'../scripts/studio.js');
const {brief}=require(cli);
const idea='Orbi pulang.';
test('old briefs unchanged, provider supported in all modes',()=>{
 assert.deepEqual(brief({idea}).audio,{voice:'id',captions:'word-sync'});
 for(const mode of ['automatic','guided','advanced'])for(const provider of ['edge','local','recorded']){
   assert.equal(brief({idea,mode,provider}).audio.provider,provider);
 }
});
test('provider, language and profile are allowlisted',()=>{
 for(const opts of [{provider:'./x'},{provider:'__proto__'},{profile:'custom'},{provider:'recorded',profile:'standard'},{voice:'silent',provider:'edge'},{voice:'fr'}]){
   assert.throws(()=>brief({mode:'guided',idea,...opts}));
 }
});
function project(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'studio-voice-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let id=0;
 return function run(options,lines,fail){
   const req=brief({mode:'advanced',idea,seconds:7,...options});
   const shots=lines.map((narration,i)=>({id:i+1,action:'Orbi maju.',camera:'Tetap.',narration}));
   const take=path.join(dir,'take'+(++id));
   fs.writeFileSync(dir+'/brief.json',JSON.stringify(req));
   fs.writeFileSync(dir+'/story.json',JSON.stringify({title:idea,shots}));
   const result=spawnSync(process.execPath,[cli,'audio','brief.json','story.json',take],{cwd:dir,encoding:'utf8'});
   if(fail){assert.notEqual(result.status,0);assert.match(result.stderr,fail);return;}
   assert.equal(result.status,0,result.stderr);
   return {dir,out:take+'/out',read:file=>fs.readFileSync(take+'/out/'+file),json:file=>JSON.parse(fs.readFileSync(take+'/out/'+file))};
 };
}
test('silent uses neither provider nor narration files',t=>{
 const result=project(t)({voice:'silent'},['','','']);
 assert.equal(result.json('voice.json').provider,'silent');
 assert.deepEqual(result.json('transcript.json'),[]);
 assert.equal(fs.existsSync(result.out+'/voice.wav'),false);
});
test('offline synthesis in two languages and recorded round trip at three frame rates',t=>{
 const run=project(t);
 for(const [voice,profile,fps,lines] of [['id','standard',24,['Ayo, Luna!','Benih itu terbang.','Kita pulang.']],['en','alternate',60,['Hello, Luna!','A little star.','Let us go home.']],['id','alternate',30,['Hai!','Kucing kecil.','Ayo pulang!']]]){
  const local=run({provider:'local',voice,profile,fps},lines);
  const data=local.json('transcript.json');
  assert.equal(data.map(w=>w.word).join(' '),lines.join(' '));
  assert.equal(local.json('voice.json').shots.length,3);
  fs.cpSync(local.out+'/recordings',local.dir+'/recordings',{recursive:true});
  const copy=run({provider:'recorded',voice,fps},lines);
  for(const f of ['voice.wav','transcript.srt','transcript.json'])assert.deepEqual(copy.read(f),local.read(f));
 }
});
test('reject missing, swapped, overlapping, oversize, linked or over-budget recordings',t=>{
 const run=project(t),lines=['Ayo, Luna!','Benih itu terbang.','Kita pulang.'];
 const check=error=>run({provider:'recorded'},lines,error);
 check(/recordings/);
 const local=run({provider:'local'},lines);
 const dir=local.dir+'/recordings';
 fs.cpSync(local.out+'/recordings',dir,{recursive:true});
 const markers=local.json('recordings/1.json');
 for(const change of [x=>x[0].word='X',x=>x[1].start=0,x=>x[1].end=62,x=>x.pop()]){
   const data=structuredClone(markers);change(data);
   fs.writeFileSync(dir+'/1.json',JSON.stringify(data));
   check(/penanda|tumpang tindih/);
 }
 fs.copyFileSync(local.out+'/recordings/1.json',dir+'/1.json');
 const file=dir+'/1.wav';
 fs.writeFileSync(file,Buffer.alloc(6000001));check(/terlalu besar/);
 fs.unlinkSync(file);fs.symlinkSync(local.out+'/recordings/1.wav',file);check(/biasa/);fs.unlinkSync(file);
 fs.copyFileSync(local.out+'/voice.wav',file);check(/Persingkat/);
});
