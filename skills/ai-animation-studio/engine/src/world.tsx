import {patch,inspect} from './inspection';
import React, {useLayoutEffect, useMemo, useState} from 'react';
import {useThree} from '@react-three/fiber';
import {cancelRender, continueRender, delayRender, staticFile, useCurrentFrame} from 'remotion';
import * as T from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import board from '../storyboard.json';
import renderConfig from './render-config.json';
import styleConfig from './style-config.json';

import {decorate,readTerrainConfig,terrainHeight,voxelFootLift,voxelFootprintHeight,type Environment} from './environment';
import {applyClayMicroSurface,type ClayMicroConfig} from './clay';
import {evaluateClayMotion,isRigidActorKind,type SquashStretchConfig} from './motion';
import {createParticleSystem,resolveParticleMode,updateParticleSystem,type ParticleEffect} from './particles';
type Start={position:number[];yaw:number;tilt:number;pose:Record<string,number[]>};
type Cut={index:number;cast:string[];starts:Record<string,Start>};
const locations=(board.scene as {sets?:{set?:Environment}[]}).sets;
const cuts=board.shots.map(s=>(s as {continuity?:Cut}).continuity);
const {scene:stage,direction:d,video,shots}=board;
const terrainConfig=readTerrainConfig(styleConfig.geometry);
const voxelStep=terrainConfig.style==='voxel-terraced'?terrainConfig.grid.stepHeight:undefined;
type Motion={to:number[];jump?:number;yaw?:number;tilt?:number;scale?:number;gesture?:string;pose?:Partial<Record<string,number[]>>};
const rad=Math.PI/180;
const point=(v:number[])=>new T.Vector3().fromArray(v);
// Compile absolute poses. Rendering frame 800 must not depend on having rendered frame 799.
const paths=stage.actors.map(a=>{
  let prev={p:point(a.position),scale:a.scale,yaw:0,tilt:0};
  const angles=new Map<string,T.Vector3>();
  const beats=shots.map((s,i)=>{
    const start=cuts[i]?.starts[a.id];
    if(start){
      prev={p:point(start.position),scale:a.scale,yaw:start.yaw*rad,tilt:start.tilt*rad};
      for(const [joint,v] of Object.entries(start.pose))angles.set(joint,point(v).multiplyScalar(rad));
    }
    const moves:Partial<Record<string,Motion>>=s.cue.moves;
    const move=moves[a.id];
    const from=prev;
    if(move) prev={p:point(move.to),scale:move.scale??from.scale,yaw:(move.yaw??start?.yaw??0)*rad,tilt:(move.tilt??start?.tilt??0)*rad};
    const pose=Object.entries(move?.pose??{}).map(([name,values])=>{
      const start=angles.get(name)??new T.Vector3();
      const end=point(values!).multiplyScalar(rad);
      angles.set(name,end);
      return {name,start,end};
    });
    for(const [name,end] of angles){
      if(!move?.pose?.[name])pose.push({name,start:end,end});
    }
    const scaleDelay=(move as {scaleDelay?:number}|undefined)?.scaleDelay??0;
    return {from,to:prev,gesture:move?.gesture,jump:move?.jump??0,pose,scaleDelay};
  });
  return {a,beats,joints:[...angles.keys()]};
});
const palettes:Record<string,[string,string,string,number]>={
  soft:['#B2E2FB','#FFF3DF','#D0BCB0',1.65],warm:['#91D6FC','#FFE1B2','#F3C1A2',2.0],
  day:['#78CCFC','#FFF7E4','#CACED5',2.3],sunset:['#FFB795','#FFAB6A','#C786B4',2.1],cool:['#79A6D9','#B3D9FF','#918DB1',1.55]
};
const [sky,sun,ground,power]=palettes[d.lighting];
const assets=new Map<string,Promise<T.Group>>();
function load(name:string){
  if(!assets.has(name))assets.set(name,new GLTFLoader().loadAsync(staticFile('models/'+name+'.glb')).then(g=>g.scene));
  return assets.get(name)!;
}
function clayBounceTint(env?:Environment){
  const warm=new T.Color('#FFE0BE');
  if(!env)return warm;
  const floor=new T.Color(env.terrain.color);
  // Cool space/night backdrops blend conservatively so lunar/night scenes never turn yellow.
  const coolScene=env.sky.stars>100||new T.Color(env.sky.top).getHSL({h:0,s:0,l:0}).l<0.2;
  return floor.clone().lerp(warm,coolScene?0.24:0.48);
}
function cloneModel(original:T.Group,env?:Environment){
  const model=original.clone(true);
  const useToon=styleConfig.rendering?.shader==='toon'||d.style==='cel';
  const clayCfg=d.material==='clay'?(styleConfig.rendering as {clayMicroSurface?:ClayMicroConfig})?.clayMicroSurface:undefined;
  const sssTint=clayCfg?.enabled?clayBounceTint(env):undefined;
  model.traverse(m=>{
    if(!(m instanceof T.Mesh))return;
    const mat=m.material.clone();
    if(useToon){
      m.material=new T.MeshToonMaterial({color:mat.color,side:mat.side});
    }else{
      m.material=mat;
      if(clayCfg?.enabled&&mat instanceof T.MeshStandardMaterial){
        applyClayMicroSurface(m,mat,clayCfg,{isTerrain:m.parent?.name==='~Terrain',subsurfaceTint:sssTint});
      }
    }
  });
  return model;
}
function build(models:T.Group[],env?:Environment){
  const clayDiorama=d.material==='clay'&&terrainConfig.style==='clay-diorama';
  const clayLighting=d.lighting==='soft'&&(styleConfig.rendering as {lightingProfile?:string})?.lightingProfile==='clay-diorama';
  const root=cloneModel(models[0],env);
  if(models[1])root.add(cloneModel(models[1],env));
  const background=env?decorate(root,env,{clayDiorama,voxelStep}):undefined;
  const squashCfg=d.motion==='spring'?((styleConfig as {motion?:{squashStretch?:SquashStretchConfig}|null}).motion?.squashStretch??null):null;
  const lowGravity=Boolean(env&&env.sky.stars>100);
  const rigs=paths.map(({a,beats,joints})=>{
    const body=root.getObjectByName(a.id);
    if(!body)throw Error(`GLB: aktor ${a.id} hilang`);
    const part=(id:string)=>body.getObjectByName(a.id+'_'+id);
    const rotations=new Map(joints.map(name=>{
      const pivot=part(name);
      if(!pivot)throw Error(`GLB: pivot ${a.id}_${name} hilang`);
      return [name,pivot.rotation] as const;
    }));
    const head=part('Head'),eyes=part('Eyes');
    const rigid=isRigidActorKind(a.kind,Boolean(head||eyes));
    // Local deform wrapper anchored at y=0 (foot plane) so body.scale stays exact base scale for QA consistency.
    const deform=new T.Group();
    deform.name=a.id+'_Deform';
    const rigidParts:{node:T.Object3D;rest:T.Vector3}[]=[];
    const feet:{node:T.Object3D;rest:T.Vector3;meshes:T.Mesh[]}[]=[];
    const model=(a as {model?:string}).model;
    if(model){
      const {models}=stage as {models?:Record<string,{parts:{name:string;rigid?:boolean;groundFoot?:boolean}[]}>};
      for(const p of models?.[model]?.parts??[]){
        const rigidPart=squashCfg?.enabled&&p.rigid;
        const groundFoot=terrainConfig.style==='voxel-terraced'&&p.groundFoot;
        if(!rigidPart&&!groundFoot)continue;
        const node=part(p.name);
        if(!node||node.parent!==body)throw Error(`GLB: pivot ${a.id}_${p.name} hilang`);
        if(rigidPart)rigidParts.push({node,rest:node.position.clone()});
        if(groundFoot){
          const meshes:T.Mesh[]=[];
          node.traverse(child=>{if(child instanceof T.Mesh)meshes.push(child);});
          feet.push({node,rest:node.position.clone(),meshes});
        }
      }
    }
    const eyesRigid=eyes&&rigidParts.some(({node})=>node.getObjectById(eyes.id)===eyes);
    for(const child of [...body.children])if(!rigidParts.some(({node})=>node===child))deform.add(child);
    body.add(deform);
    const shadow=new T.Group();
    const shadowLayers=env?(clayLighting?5:0):9;
    const shadowAlpha=env?0.028:0.045;
    for(let k=0;k<shadowLayers;k++){
      const disc=new T.Mesh(new T.CircleGeometry(.34+.048*k,32),new T.MeshBasicMaterial({color:'#2B2630',transparent:true,opacity:shadowAlpha,depthWrite:false}));
      disc.rotation.x=-Math.PI/2;disc.scale.y=.68;shadow.add(disc);
    }
    root.add(shadow);
    return {a,beats,body,deform,rigid,rigidParts,feet,eyesRigid,shadow,rotations,head,eyes,left:part('LeftArm'),right:part('RightArm'),spout:part('Spout'),wheels:[part('WheelL'),part('WheelR')]};
  });
  const particleMode=resolveParticleMode(styleConfig.geometry);
  const particles=createParticleSystem({
    mode:particleMode,
    particleScale:renderConfig.particleScale,
    dustColor:env?.terrain.color??ground,
    floorHeight:env&&terrainConfig.style==='voxel-terraced'
      ?(x,z,halfX,halfZ)=>voxelFootprintHeight(env,terrainConfig,x,z,halfX,halfZ)
      :()=>0,
  });
  root.add(particles.rain,particles.spark,particles.dust);
  const set={root,rigs,particles};
  return {root,animate,background};
  function animate(camera:T.PerspectiveCamera,frame:number){
  const i=shots.findIndex(s=>frame<=s.endFrame), shot=shots[i], cue=shot.cue;
  const sec=frame/video.fps;
  const f=(frame-shot.startFrame)/(shot.endFrame-shot.startFrame);
  const u=d.motion==='stepped'?Math.floor(f*12)/12:f;
  const ease=u*u*(3-2*u);
  const p=d.motion==='precise'?u:d.motion==='spring'?ease+.14*Math.sin(u*Math.PI*3)*Math.sin(u*Math.PI):ease;
  const envelope=Math.sin(Math.PI*u), wave=Math.sin(Math.PI*6*u)*envelope;
  const change=patch(frame);
  for(const [j,r] of set.rigs.entries()){
    const {a,body,deform,rigid,shadow}=r;
    body.visible=cuts[i]?.cast.includes(a.id)??shot.id>=((a as {enter?:number}).enter??1);
    shadow.visible=body.visible;
    const {from,to,jump,gesture,pose,scaleDelay}=r.beats[i];
    for(const rotation of r.rotations.values())rotation.set(0,0,0);
    const clayMotion=evaluateClayMotion(u,{jump,fromY:from.p.y,toY:to.p.y,rigid,lowGravity,config:squashCfg});
    const moveT=clayMotion.moveProgress!==null?clayMotion.moveProgress:p;
    const scaleT=scaleDelay?T.MathUtils.smoothstep(u,scaleDelay,1):moveT;
    const s=T.MathUtils.lerp(from.scale,to.scale,scaleT);
    const walk=from.p.distanceTo(to.p)*envelope;
    body.position.lerpVectors(from.p,to.p,moveT);
    const offset=change.offsets?.[a.id];
    const terrainOffset=terrainConfig.style==='voxel-terraced'?offset:undefined;
    const groundY=env&&a.kind!=='cloud'?terrainHeight(env,
      body.position.x+(terrainOffset?.[0]??0),body.position.z+(terrainOffset?.[2]??0),terrainConfig):0;
    const jumpY=clayMotion.moveProgress!==null?clayMotion.heightOffset:jump*envelope;
    body.position.y+=groundY+jumpY+(a.kind==='cloud'?.085*Math.cos(sec*3+j):0);
    const beat=gesture==='shake'?wave*.22:0;
    body.rotation.set(0,T.MathUtils.lerp(from.yaw,to.yaw,moveT)+(gesture==='spin'?2*Math.PI*ease:0),T.MathUtils.lerp(from.tilt,to.tilt,moveT)+beat+(gesture==='nod'?.125*wave:0));
    body.scale.setScalar(s);
    deform.scale.set(clayMotion.sx,clayMotion.sy,clayMotion.sz);
    for(const {node,rest} of r.rigidParts)node.position.copy(rest).multiply(deform.scale);
    if(offset)body.position.add(point(offset));
    body.scale.multiplyScalar(change.sizes?.[a.id]??1);
    if(r.head)r.head.rotation.set((gesture==='nod'?wave*.36:0)-.07,.14*Math.sin(sec*3+j),.06*Math.sin(sec*4)+beat);
    if(r.eyes){
      const blink=Math.max(.055,Math.min(1,Math.abs(((sec+j*.47+.24)%2.27)-1.135)*12));
      // Counter-damp vertical squash slightly on eyes so glossy eyes remain expressive and never detach.
      const eyeComp=!r.eyesRigid&&clayMotion.sy!==1?Math.pow(1/clayMotion.sy,0.55):1;
      r.eyes.scale.set(1,blink*eyeComp,1);
    }
    if(r.left)r.left.rotation.z=gesture==='wave'?-envelope*(1.45+.48*wave):.1*Math.sin(sec*5);
    if(r.right)r.right.rotation.z=gesture==='wave'?envelope*(1.45+.48*wave):-.15*Math.sin(sec*5);
    if(r.spout)r.spout.rotation.z=gesture==='pour'?-.62*envelope:.07*Math.sin(sec*3);
    for(const wheel of r.wheels)if(wheel)wheel.rotation.x=walk*Math.sin(4*Math.PI*u)*3;
    for(const {name,start,end} of pose){
      const rot=r.rotations.get(name)!;
      rot.x+=T.MathUtils.lerp(start.x,end.x,ease);
      rot.y+=T.MathUtils.lerp(start.y,end.y,ease);
      rot.z+=T.MathUtils.lerp(start.z,end.z,ease);
    }
    for(const {node,rest,meshes} of r.feet){
      node.position.copy(rest);
      if(body.visible&&env&&terrainConfig.style==='voxel-terraced'){
        const lift=voxelFootLift(env,terrainConfig,meshes,body.position.y-groundY);
        const destination=node.getWorldPosition(new T.Vector3());
        destination.y+=lift;
        node.position.copy(node.parent!.worldToLocal(destination));
      }
    }
    shadow.position.set(body.position.x,groundY+.018,body.position.z);
    const footSpread=clayMotion.sx;
    shadow.scale.setScalar(s*footSpread*(a.kind==='cloud'?.33:.88)/(1+Math.max(0,body.position.y-groundY)*.7));
  }
  const effectSource='source' in cue&&typeof cue.source==='string'
    ?set.rigs.find(r=>r.a.id===cue.source)
    :undefined;
  const emitting=effectSource&&(particleMode==='default'||effectSource.body.visible);
  updateParticleSystem(set.particles,{
    effect:cue.effect as ParticleEffect,
    frame,
    startFrame:shot.startFrame,
    fps:video.fps,
    source:emitting?{position:effectSource.body.position,scale:effectSource.body.scale.x,kind:effectSource.a.kind}:undefined,
  });
  const fixed=d.camera==='fixed';
  let first=i;
  while(first>0&&cuts[first-1]?.index===cuts[i]?.index)first--;
  const view=fixed?shots[first].cue:cue;
  const aim=point(patch(frame).aim??view.target);
  if(d.camera==='follow'){
    const lead=cuts[i]?set.rigs.find(r=>r.a.id===cuts[i]!.cast[0])!:set.rigs[0];
    aim.addScaledVector(lead.body.position.clone().sub(lead.beats[i].from.p),.7);
  }
  const iso=d.camera==='isometric';
  const angle=iso?.63:d.camera==='orbit'?(i%2?-1:1)*(ease-.5)*.57:0;
  const elevation=voxelStep?env?.sky.isometricElevation:undefined;
  const pitch=iso?(elevation===undefined ? .55 : elevation*rad):.148;
  const width=(patch(frame).zoom??view.width)*Math.max(1,camera.aspect*1.15)*(d.camera==='push'?1.1-.18*ease:1);
  const distance=width*(iso?4:1.92);
  camera.fov=2*Math.atan(width/(2*distance*camera.aspect))/rad;
  camera.position.setFromSphericalCoords(distance,Math.PI/2-pitch,angle).add(aim);
  camera.lookAt(aim);camera.updateProjectionMatrix();
  }
}
export function World(){
  const frame=useCurrentFrame();
  const index=cuts[shots.findIndex(s=>frame<=s.endFrame)]?.index;
  return <Stage key={index??-1} index={index}/>;
}
function Stage({index}:{index?:number}){
  const env=index===undefined?(stage as {set?:Environment}).set:locations![index].set;
  const light=env?.light;
  const fogRange=voxelStep?env?.sky.fogRange:undefined;
  const {gl,camera,scene}=useThree();
  const frame=useCurrentFrame();
  const [hold]=useState(()=>delayRender('Memuat model dan rig'));
  const [model,setModel]=useState<T.Group[]>();
  useLayoutEffect(()=>{
    let live=true;
    const pending=[load('scene')];
    if(index!==undefined)pending.push(load('set-'+index));
    Promise.all(pending).then(g=>{if(live)setModel(g);},cancelRender);
    return ()=>{live=false;};
  },[index]);
  const set=useMemo(()=>model&&build(model,env),[model,env]);
  const clayLighting=d.lighting==='soft'&&(styleConfig.rendering as {lightingProfile?:string})?.lightingProfile==='clay-diorama';
  const bounceColor=useMemo(()=>'#'+clayBounceTint(env).getHexString(),[env]);
  useLayoutEffect(()=>{
    if(!set)return;
    set.animate(camera as T.PerspectiveCamera,frame);
    const shadowsOn=renderConfig.shadows!==false&&!!set.background;
    gl.shadowMap.enabled=shadowsOn;
    if(set.background){
      scene.background=set.background;
      if(shadowsOn)gl.shadowMap.type=clayLighting?T.PCFSoftShadowMap:T.PCFShadowMap;
    }
    gl.toneMappingExposure=patch(frame).exposure??1;
    gl.render(scene,camera);
    inspect(set.root,camera,frame,gl.domElement);
  },[set,camera,frame,gl,scene,clayLighting]);
  useLayoutEffect(()=>{if(set)continueRender(hold);},[set,hold]);
  return <>
    {!env&&<color attach="background" args={[sky]}/>}
    {env&&(fogRange?<fog attach="fog" args={[env.sky.bottom,fogRange[0],fogRange[1]]}/>:
      env.sky.fog>0&&<fogExp2 attach="fog" args={[env.sky.bottom,env.sky.fog]}/>)}
    {light?<><hemisphereLight args={[light.fill,clayLighting?bounceColor:ground,light.ambient]}/>
    <directionalLight castShadow={renderConfig.shadows!==false} position={point(light.at)} color={light.key} intensity={light.power}
      shadow-mapSize={[renderConfig.shadowMapSize||1024,renderConfig.shadowMapSize||1024]} shadow-camera-left={-6} shadow-camera-right={6}
      shadow-camera-top={6} shadow-camera-bottom={-6} shadow-normalBias={voxelStep ? .009 : .018} shadow-bias={-.00025}/>
    <directionalLight position={[3,5,-4]} color={light.rim} intensity={clayLighting?light.edge*1.08:light.edge}/>
    {clayLighting&&<directionalLight position={[1.5,-3.5,2.5]} color={bounceColor} intensity={0.42}/>}</>:<>
    <hemisphereLight args={['#FFFDF5',clayLighting?bounceColor:ground,1.95]}/>
    <directionalLight position={[-4,7,4]} color={sun} intensity={power}/>
    <directionalLight position={[3,5,-4]} color="#FFF5DF" intensity={clayLighting?1.75:1.6}/>
    {clayLighting&&<directionalLight position={[1.5,-3.5,2.5]} color={bounceColor} intensity={0.42}/>}</>}
    {set&&<primitive object={set.root}/>}
  </>;
}
