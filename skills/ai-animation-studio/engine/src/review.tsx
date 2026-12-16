import React,{useLayoutEffect,useState} from 'react';
import {cancelRender,continueRender,delayRender,staticFile,useCurrentFrame} from 'remotion';
import {ThreeCanvas} from '@remotion/three';
import {useThree} from '@react-three/fiber';
import {ACESFilmicToneMapping,Box3,Group,Mesh,MeshStandardMaterial,Vector3} from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import board from '../storyboard.json';
import styleConfig from './style-config.json';
import {applyClayMicroSurface,type ClayMicroConfig} from './clay';

export const models=board.scene.actors.filter(a=>a.kind==='custom');
function Angles({id}:{id:string}){
  const {scene,gl,camera}=useThree();
  const [hold]=useState(()=>delayRender(`GLB: ${id}`));
  const [views,setViews]=useState<Group>();
  useLayoutEffect(()=>{
    let live=true;
    new GLTFLoader().loadAsync(staticFile(`models/${id}.glb`)).then(({scene:model})=>{
      if(!live)return;
      const group=new Group();
      const clayCfg=board.direction.material==='clay'?(styleConfig.rendering as {clayMicroSurface?:ClayMicroConfig})?.clayMicroSurface:undefined;
      for(const [i,angle] of [0,42,90,180].entries()){
        const view=model.clone(true);
        if(clayCfg?.enabled){
          view.traverse(m=>{
            if(!(m instanceof Mesh))return;
            const mat=m.material.clone();
            m.material=mat;
            if(mat instanceof MeshStandardMaterial)applyClayMicroSurface(m,mat,clayCfg);
          });
        }
        view.rotation.y=angle*Math.PI/180;
        const box=new Box3().setFromObject(view,true);
        const size=box.getSize(new Vector3());
        const scale=340/Math.max(size.x,size.y,size.z);
        view.scale.setScalar(scale);
        view.position.copy(box.getCenter(new Vector3())).multiplyScalar(-scale);
        view.position.x+=(i-1.5)*400;
        group.add(view);
      }
      setViews(group);
    }).catch(cancelRender);
    return ()=>{live=false;};
  },[id]);
  useLayoutEffect(()=>{
    if(views){gl.render(scene,camera);continueRender(hold);}
  },[views,gl,scene,camera,hold]);
  return <>
    <color attach="background" args={['#C4D2DC']}/>
    <hemisphereLight args={['#FFFDF5','#D5C4C0',1.8]}/>
    <directionalLight position={[-5,7,4]} intensity={2.2}/>
    <directionalLight position={[4,3,-6]} intensity={1.4}/>
    {views&&<primitive object={views}/>}
  </>;
}
export function ModelReview(){
  const {id}=models[useCurrentFrame()];
  return <ThreeCanvas orthographic width={1600} height={400} camera={{position:[0,0,700],near:1,far:1500,zoom:1}} gl={{antialias:true,preserveDrawingBuffer:true,toneMapping:ACESFilmicToneMapping}}>
    <Angles key={id} id={id}/>
  </ThreeCanvas>;
}
