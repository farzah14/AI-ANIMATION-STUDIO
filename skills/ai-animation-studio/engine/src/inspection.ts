import * as T from 'three';
import data from './adjustments.json';
import board from '../storyboard.json';
import {getInputProps} from 'remotion';

type Patch={aim?:number[],zoom?:number,exposure?:number,bottom?:number,font?:number,
  offsets?:Record<string,number[]>,sizes?:Record<string,number>};
export function patch(frame:number):Patch {
  const id=board.shots.find(s=>frame<=s.endFrame)!.id;
  return (data as Record<number,Patch>)[id]??{};
}

// Read the posed mesh, not its unrotated rest box. Bound vertex work on dense meshes.
export function inspect(root:T.Group,camera:T.Camera,frame:number,canvas:HTMLCanvasElement){
  if(!getInputProps().inspection)return;
  const v=new T.Vector3(),ray=new T.Raycaster();
  const actors=board.scene.actors.map(a=>root.getObjectByName(a.id)!);
  const owners=new Map<T.Object3D,string>();
  for(const actor of actors)actor.traverse(m=>owners.set(m,actor.name));
  const meshes:T.Mesh[]=[];
  root.traverseVisible(m=>{if(m instanceof T.Mesh&&!(m instanceof T.InstancedMesh)&&!m.material.transparent)meshes.push(m);});
  const bodies=actors.filter(o=>o.visible).map(o=>{
    const bounds=new T.Box3(),screen=new T.Box3(),colors=new Set<string>();
    o.traverseVisible(m=>{
      if(!(m instanceof T.Mesh))return;
      colors.add(m.material.color.getHexString());
      const p=m.geometry.attributes.position;
      for(let n=0;n<p.count;n+=Math.max(1,Math.floor(p.count/2500))){
        v.fromBufferAttribute(p,n).applyMatrix4(m.matrixWorld);
        bounds.expandByPoint(v);
        v.project(camera);
        v.set(.5+.5*v.x,.5-.5*v.y,v.z);
        screen.expandByPoint(v);
      }
    });
    const blockers:string[]=[];
    const {min,max}=bounds;
    for(const h of [.34,.57,.75,.85]){
      const target=new T.Vector3((min.x+max.x)/2,T.MathUtils.lerp(min.y,max.y,h),(min.z+max.z)/2);
      ray.set(camera.position,target.clone().sub(camera.position).normalize());
      ray.far=camera.position.distanceTo(target);
      const hit=ray.intersectObjects(meshes,false)[0];
      if(hit&&owners.get(hit.object)!==o.name)blockers.push(owners.get(hit.object)??'environment');
    }
    return {id:o.name,position:o.position.toArray(),scale:o.scale.x,colors:[...colors].sort(),
      min:min.toArray(),max:max.toArray(),rect:[screen.min.x,screen.min.y,screen.max.x,screen.max.y],depth:screen.min.z,blockers};
  });
  const caption=Array.from(document.querySelectorAll('[data-word]')).map(el=>{
    const r=el.getBoundingClientRect(),base=canvas.getBoundingClientRect();
    return {word:el.textContent,active:el.getAttribute('data-word')==='true',
      rect:[(r.left-base.left)/base.width,(r.top-base.top)/base.height,(r.right-base.left)/base.width,(r.bottom-base.top)/base.height]};
  });
  console.log('STUDIO_METRICS'+JSON.stringify({frame,bodies,caption,eye:camera.position.toArray(),axis:camera.getWorldDirection(v).toArray()}));
}
