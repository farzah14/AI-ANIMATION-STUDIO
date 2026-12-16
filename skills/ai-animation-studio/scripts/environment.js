'use strict';
const fs=require('node:fs'),path=require('node:path');
module.exports=function compile(ref,library,{keys,number,point,color,valid,shapes}){
  keys(ref,['recipe'],'environment');
  const name=ref.recipe;
  valid(library&&typeof name==='string'&&/^[a-z][a-z0-9-]{0,47}$/.test(name),'Slug lingkungan salah.');
  const dir=path.resolve(library,'../environments');
  valid(fs.lstatSync(dir).isDirectory(),'Perlu direktori environments lokal.');
  const file=path.join(dir,name+'.json'),stat=fs.lstatSync(file);
  valid(stat.isFile()&&stat.size<=262144,'Resep harus JSON biasa hingga 256 KiB.');
  const data=JSON.parse(fs.readFileSync(file,'utf8'));
  const check=(ok,field)=>valid(ok,name+': periksa '+field);
  const list=(v,max)=>Array.isArray(v)&&v.length<=max;
  const int=(v,min,max)=>Number.isInteger(v)&&number(v,min,max);
  keys(data,['seed','sky','light','terrain','groups'],name);
  const {seed,sky,light,terrain,groups}=data;
  check(int(seed,0,4294967295),'seed');
  keys(sky,['top','bottom','stars','fog','orbs','isometricElevation','fogRange','squareStars'],'sky');
  check(color(sky.top)&&color(sky.bottom)&&int(sky.stars,0,2000)&&number(sky.fog,0,.2)&&list(sky.orbs,6),'sky');
  if('isometricElevation' in sky)check(number(sky.isometricElevation,12,45),'sky.isometricElevation');
  if('fogRange' in sky)check(Array.isArray(sky.fogRange)&&sky.fogRange.length===2&&
    sky.fogRange.every(v=>number(v,1,150))&&sky.fogRange[0]<sky.fogRange[1],'sky.fogRange');
  if('squareStars' in sky)check(typeof sky.squareStars==='boolean','sky.squareStars');
  for(const o of sky.orbs){
    keys(o,['at','radius','base','land','vapor','glow'],'orb');
    check(point(o.at)&&positiveRadius(o.radius)&&[o.base,o.land,o.vapor,o.glow].every(color),'orb');
  }
  function positiveRadius(r){return number(r,.01,10)}
  keys(light,['at','key','fill','rim','power','ambient','edge'],'light');
  check(point(light.at)&&light.at[1]>=1&&[light.key,light.fill,light.rim].every(color)&&
    [light.power,light.ambient,light.edge].every(v=>number(v,0,8)),'light');
  keys(terrain,['color','grain','relief','clear','features'],'terrain');
  check(color(terrain.color)&&number(terrain.grain,0,1)&&number(terrain.relief,0,1)&&
    number(terrain.clear,0,12)&&list(terrain.features,64),'terrain');
  for(const f of terrain.features){
    keys(f,['x','z','radius','height','rim'],'feature');
    check(point([f.x,f.height,f.z])&&number(f.height,-6,6)&&positiveRadius(f.radius)&&number(f.rim,0,2),'feature');
  }
  check(list(groups,64),'groups');
  let count=0;
  const palette=new Set();
  for(const g of groups){
    keys(g,['layer','at','rotation','scale','color','shapes','scatter','snap'],'group');
    check(['foreground','midground','background'].includes(g.layer)&&point(g.at)&&color(g.color)&&
      Array.isArray(g.rotation)&&g.rotation.length===3&&g.rotation.every(v=>number(v,-360,360))&&
      number(g.scale,.001,10)&&typeof g.snap==='boolean','group');
    let copies=1;
    if(g.scatter!==undefined){
      const s=g.scatter;
      keys(s,['count','span','minScale','yaw','alignToGrid'],'scatter');
      check(int(s.count,1,300)&&point(s.span)&&s.span.every(v=>v>=0)&&number(s.minScale,.01,1)&&number(s.yaw,0,360),'scatter');
      if('alignToGrid' in s)check(typeof s.alignToGrid==='boolean','scatter.alignToGrid');
      copies=s.count;
    }
    count+=copies*shapes(g.shapes,name);
    for(const s of g.shapes)palette.add(s.color==='main'?g.color:s.color);
    check(count<=900&&palette.size<=32,'maksimum 900 bentuk dan 32 warna');
  }
  return data;
};
