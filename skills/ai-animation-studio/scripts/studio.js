'use strict';

// Shared by the local form and the agent CLI. No filesystem access in the browser.
const studio = (() => {
  // Offline browser fallback map (Node.js synchronizes dynamically from Style Registry).
  // Display name, surface, lighting, camera, motion, art direction, evidence.
  const fallbackStyles = {
    clay: ['Clay / Toy Diorama', 'clay', 'soft', 'push', 'spring', 'Siluet bulat, mata mengilap, aksen madu.', 'demo'],
    miniature: ['Premium Miniature', 'satin', 'warm', 'orbit', 'natural', 'Tekstur maket, sambungan kecil, jalur gerak bersih.', 'demo'],
    lowpoly: ['Cinematic Low-Poly', 'matte', 'sunset', 'orbit', 'natural', 'Bidang bersegi, tepi berkontras, siluet jelas.', 'static'],
    voxel: ['Voxelverse', 'matte', 'day', 'isometric', 'stepped', 'Modul kubus, jarak seragam dan tepi tipis.', 'pilot'],
    cutaway: ['Scientific Cutaway', 'metal', 'cool', 'push', 'precise', 'Buka penampang bertahap. Bedakan ilustrasi dari fakta terukur.', 'static'],
    cel: ['Cel-Shaded 3D', 'toon', 'day', 'follow', 'spring', 'Kontur tinta dan dua tingkat bayangan.', 'static'],
    paper: ['Papercraft', 'paper', 'warm', 'isometric', 'stepped', 'Lapisan tipis, lipatan dan bayangan antarlapis.', 'static'],
    cinematic: ['Cinematic Stylized 3D', 'satin', 'sunset', 'follow', 'natural', 'Cahaya tepi, warna hangat dan dingin yang terpisah.', 'static']
  };

  function resolveStyles(options) {
    const merged = {};
    for (const [k, v] of Object.entries(fallbackStyles)) {
      merged[k] = [...v, true];
    }
    if (typeof require === 'function' && typeof module !== 'undefined') {
      try {
        const regApi = require('./styles/registry');
        const reg = options?.registry || regApi.loadRegistry(options || {});
        const fromReg = regApi.toStudioStyleMap(reg);
        // If full registry packs exist, prefer registry definitions (and include custom packs!)
        for (const [k, v] of Object.entries(fromReg)) {
          merged[k] = v;
        }
        // If explicit strictRegistry mode is passed (e.g. modular tests with selective styles), expose ONLY installed registry packs
        if (options?.strictRegistry) {
          return fromReg;
        }
      } catch (error) {
        if (options?.strictRegistry) throw error;
        // Keep fallback map if registry unavailable
      }
    }
    return merged;
  }

  const initialStyles = resolveStyles();
  const choices = {
    style: Object.fromEntries(Object.entries(initialStyles).map(([k, v]) => [k, v[0]])),
    cast: {story: 'Sesuai ide cerita', chibi: 'Chibi', mascot: 'Maskot', human: 'Manusia miniatur', object: 'Objek saja'},
    voice: {id: 'Narasi Indonesia', en: 'Narasi Inggris', silent: 'Tanpa narasi'},
    provider: {edge:'Edge TTS · daring',local:'eSpeak NG · lokal',recorded:'Rekaman WAV + waktu kata'},
    profile: {standard:'Utama',alternate:'Alternatif'},
    quality: {draft: 'Draf · 720p', full: 'Full HD · 1080p', ultra: 'UHD · 2160p'},
    camera: {push: 'Dorong masuk', orbit: 'Orbit', isometric: 'Isometrik', follow: 'Ikuti subjek', fixed: 'Statis'},
    material: {clay: 'Plastisin', satin: 'Satin', matte: 'Matte', metal: 'Logam', toon: 'Komik', paper: 'Kertas'},
    lighting: {soft: 'Studio lembut', warm: 'Hangat', sunset: 'Senja', day: 'Siang', cool: 'Dingin'},
    motion: {spring: 'Kenyal', natural: 'Natural', stepped: 'Stop-motion', precise: 'Presisi'},
    ratio: {'9:16': '9:16 · Vertikal', '16:9': '16:9 · Horizontal', '1:1': '1:1 · Persegi', '4:5': '4:5 · Potret'},
    fps: {24:'24 fps', 30:'30 fps', 60:'60 fps'}
  };
  const guided = ['style', 'cast', 'seconds', 'voice', 'provider', 'profile', 'quality'];
  const advanced = ['camera', 'material', 'lighting', 'motion', 'ratio', 'fps'];
  const modes = {automatic: ['style','voice'], guided, advanced: [...guided, ...advanced]};
  function fields(obj, allowed) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw Error('Masukan harus objek JSON.');
    for (const k of Object.keys(obj)) if (!allowed.includes(k)) throw Error(`Parameter tidak berlaku: ${k}`);
  }
  function text(s, label, max) {
    if (typeof s !== 'string' || !s.trim() || s.trim().length > max) throw Error(`${label}: isi 1–${max} karakter.`);
    return s.trim();
  }
  // Materialize preferences only at creation. Verification always replays the saved request.
  function withVoice(input, prefs={}) {
    const request={...input};
    const provider=request.provider===undefined ? (prefs.defaultProvider ?? 'silent') : request.provider;
    if (request.voice===undefined) {
      request.voice=provider==='silent' ? 'silent' : (prefs.defaultLanguage || 'id');
    }
    if (request.voice!=='silent' && provider!=='silent') request.provider=provider;
    return request;
  }
  function newBrief(input, prefs, registry) {
    fields(input,['mode','idea','provider','profile',...guided,...advanced]);
    const request=withVoice(input,prefs);
    if(request.style===undefined) request.style=registry?.defaultStyle || 'clay';
    return brief(request,{registry,strictRegistry:true,enforceEnabled:true});
  }
  function brief(input, options) {
    const activeStyles = resolveStyles(options);
    const defaultStyle = options?.defaultStyle || 'clay';
    const {mode='automatic', idea, style=defaultStyle, cast='story', seconds=30, voice='id', quality='full', ratio='9:16', fps=30} = input ?? {};
    if (typeof mode !== 'string' || !Object.hasOwn(modes,mode)) throw Error('Mode tidak dikenal.');
    fields(input,['idea','mode','provider','profile',...modes[mode]]);
    const request = {...input, mode, idea:text(idea,'Ide',1000)};
    if (options?.strictRegistry && typeof style==='string' && !Object.hasOwn(activeStyles,style))
      throw Error(`Style "${style}" tidak terpasang atau tidak valid. Periksa styles list dan pasang pack terlebih dahulu.`);
    const activeChoices = {
      ...choices,
      style: Object.fromEntries(Object.entries(activeStyles).map(([k, v]) => [k, v[0]])),
    };
    for (const [key,value] of Object.entries(input)) {
      if (Object.hasOwn(activeChoices,key) && (typeof value !== (key==='fps'?'number':'string') || !Object.hasOwn(activeChoices[key],value))) {
        throw Error(`Pilihan ${key} tidak tersedia.`);
      }
    }
    if (!Object.hasOwn(activeStyles, style)) throw Error('Pilihan style tidak tersedia.');
    if (options?.enforceEnabled && activeStyles[style][7] === false) {
      throw Error(`Style "${style}" sedang dinonaktifkan. Aktifkan kembali terlebih dahulu.`);
    }
    if (!Number.isInteger(seconds) || seconds<5 || seconds>60) throw Error('Durasi harus bulat, 5–60 detik.');
    if(voice==='silent'&&(input.provider||input.profile))throw Error('Hapus provider dan profil untuk mode tanpa narasi.');
    if(input.provider==='recorded'&&input.profile)throw Error('Rekaman tidak memakai profil sintetis.');
    const [name, material, lighting, camera, motion, notes, evidence] = activeStyles[style];
    const direction = {style, name, cast, material:input.material??material, lighting:input.lighting??lighting,
      camera:input.camera??camera, motion:input.motion??motion, notes,
      evidence: evidence || (['clay','miniature'].includes(style)?'demo':'static')};
    const size = {draft:720,full:1080,ultra:2160}[quality];
    const wide = size*16/9;
    const [width,height] = {'9:16':[size,wide], '16:9':[wide,size], '1:1':[size,size], '4:5':[size,size*5/4]}[ratio];
    const frames = seconds*fps;
    const count = Math.max(3,Math.ceil(seconds/4));
    const intro = Math.min(2*fps, Math.round(frames/count));
    const boundary = i => i===0 ? 0 : intro+Math.round((frames-intro)*(i-1)/(count-1));
    const shots = Array.from({length:count},(_,i)=>{
      const from = boundary(i), until = boundary(i+1);
      return {id:i+1, role:i===0?'hook':i===count-1?'payoff':'action', startFrame:from, endFrame:until-1,
        maxWords:voice==='silent'?0:Math.floor((until-from)*2.5/fps)};
    });
    return {version:options?.strictRegistry?'1.1':'1.0',request,direction,video:{seconds,quality,ratio,width,height,fps,frames},
      audio:{voice,...(input.provider?{provider:input.provider}:{}),...(input.profile?{profile:input.profile}:{}),captions:voice==='silent'?'none':'word-sync'},shots};
  }
  function storyboard(plan, board, library) {
    fields(board,['title','shots','scene']);
    const visual=Object.hasOwn(board,'scene');
    const title = text(board.title,'Judul',120);
    if (!Array.isArray(board.shots) || board.shots.length!==plan.shots.length) throw Error(`Butuh ${plan.shots.length} shot.`);
    const shots=plan.shots.map(slot=>{
      const s=board.shots[slot.id-1];
      fields(s,visual?['id','action','camera','narration','cue']:['id','action','camera','narration']);
      if (s.id!==slot.id) throw Error(`Urutan shot salah di ${slot.id}.`);
      const narration=slot.maxWords===0 && s.narration===''?'':text(s.narration,'Narasi '+s.id,500);
      if (narration && narration.split(/\s+/u).length>slot.maxWords) throw Error(`Shot ${s.id}: maksimum ${slot.maxWords} kata.`);
      return {...slot, action:text(s.action,'Aksi '+s.id,700),camera:text(s.camera,'Kamera '+s.id,300),narration};
    });
    const result={...plan,title,shots};
    if (visual) require('./scene.js')(result,board,library);
    return result;
  }
  return {brief,newBrief,storyboard,choices,guided,advanced,resolveStyles};
})();

if (typeof module!=='undefined' && module.exports) {
  module.exports=studio;
  if (require.main===module) {
    const fs=require('node:fs');
    const read=path=>JSON.parse(fs.readFileSync(path==='-'?0:path,'utf8'));
    let failureFolder,title;
    try {
      const [cmd,source,story,...extra]=process.argv.slice(2);
      let output;
      if (cmd==='brief' && source && story===undefined) output=studio.newBrief(read(source),require('./installer/config').resolveRuntimeConfig().voiceover,require('./styles/registry').loadRegistry());
      else if (cmd==='route') {
        const promptText=[source,story,...extra].filter(x=>x!==undefined).join(' ');
        output=require('./styles/router').routeCommand(promptText,{studio});
      } else if (cmd==='styles') {
        const regApi=require('./styles/registry');
        const reg=regApi.loadRegistry();
        if (!source || source==='list') {
          output={defaultStyle:reg.defaultStyle,loadTimeMs:reg.loadTimeMs,styles:reg.styles.map(s=>({id:s.id,name:s.name,command:s.command,version:s.version,enabled:s.enabled,evidence:s.evidence})),invalid:reg.invalid};
        } else if (source==='info' && story) {
          const s=regApi.getStyle(story,{registry:reg});
          if (!s) throw Error(`Style tidak ditemukan: ${story}`);
          output=s;
        } else throw Error('Gunakan styles list | styles info <style-id>');
      } else if (cmd==='finish' && source && !story) {
        require('./render.js').finish(source);
      } else if (['check','render','preview','audio'].includes(cmd) && source && story && (cmd==='check'?extra.length===0:extra.length===1||(extra.length===2&&extra[1]==='--allow-edge'))) {
        if(['render','preview'].includes(cmd)){
          const target=require('node:path').resolve(extra[0]);
          const root=require('node:path').dirname(__dirname);
          if(!fs.existsSync(target)&&!target.startsWith(root+require('node:path').sep))failureFolder=target;
        }
        const plan=read(source);
        if (!require('node:util').isDeepStrictEqual(plan,studio.brief(plan.request,plan.version==='1.1'?{strictRegistry:true,enforceEnabled:true}:undefined))) throw Error('Brief berubah. Buat ulang dari request asli.');
        const path=require('node:path');
        const input=read(story);title=input.title;
        const board=studio.storyboard(plan,input,path.resolve(path.dirname(story),'library'));
        if (cmd==='check') output=board;
        else require('./render.js').produce(board,extra[0],cmd==='preview',path.resolve(path.dirname(story),'recordings'),cmd==='audio',extra[1]==='--allow-edge');
      } else throw Error('Gunakan brief request.json | check brief.json cerita.json | route <perintah/prompt> | styles list | audio, preview atau render brief.json cerita.json folder-baru [--allow-edge] | finish folder-pratinjau');
      if (output) console.log(JSON.stringify(output,null,2));
    } catch(error) {
      if (!(error instanceof Error)) throw error;
      if(failureFolder&&!fs.existsSync(failureFolder)){
        fs.mkdirSync(failureFolder);process.chdir(failureFolder);fs.mkdirSync('out');
        const qa=require('./qa');qa.fail(qa.start({title:title??'Project'}),error);
      }
      console.error(error.message); process.exitCode=1;
    }
  }
}
