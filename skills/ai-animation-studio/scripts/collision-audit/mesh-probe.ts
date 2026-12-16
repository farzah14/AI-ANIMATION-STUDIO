import {getInputProps} from 'remotion';
import * as T from 'three';

type Set = {root:T.Group; animate:(camera:T.PerspectiveCamera,frame:number)=>void};
type Mode = {actors:string[]; start:number; end:number; reverse?:boolean};
const emit = (data:object)=>console.log('R1_MESH '+JSON.stringify(data));

export function captureMeshes(set:Set, camera:T.PerspectiveCamera, originalFrame:number) {
  const mode=getInputProps().meshAudit as Mode|undefined;
  if(!mode) return;
  const actors=mode.actors.map(name=>{
    const actor=set.root.getObjectByName(name);
    if(!actor)throw Error('Missing actor: '+name);
    const meshes:T.Mesh[]=[];
    actor.traverse(node=>{
      if(node instanceof T.Mesh)meshes.push(node);
    });
    return {actor,meshes};
  });
  function isVisible(node:T.Object3D):boolean {
    return node.visible&&(!node.parent||isVisible(node.parent));
  }
  for(const {actor,meshes} of actors) {
    for(const [index,mesh] of meshes.entries()) {
      if(mesh instanceof T.SkinnedMesh || mesh instanceof T.InstancedMesh || mesh.morphTargetInfluences?.length) {
        throw Error('Unsupported dynamic vertex geometry: '+mesh.name);
      }
      const position=mesh.geometry.getAttribute('position');
      const vertices=Array.from({length:position.count},(_,i)=>[position.getX(i),position.getY(i),position.getZ(i)]);
      const idx=mesh.geometry.getIndex();
      const indices=idx?Array.from(idx.array):vertices.map((_,i)=>i);
      emit({kind:'mesh',actor:actor.name,index,name:mesh.name,parent:mesh.parent?.name,vertices,indices});
    }
  }
  const frames=Array.from({length:mode.end-mode.start+1},(_,i)=>mode.start+i);
  if(mode.reverse)frames.reverse();
  for(const frame of frames) {
    set.animate(camera,frame);
    set.root.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    emit({kind:'frame',frame,viewProjection:new T.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).toArray(),
      actors:actors.map(({actor,meshes})=>({name:actor.name,visible:isVisible(actor),
        origin:actor.getWorldPosition(new T.Vector3()).toArray(),
        meshes:meshes.map(mesh=>({visible:isVisible(mesh),matrix:mesh.matrixWorld.toArray()}))}))});
  }
  set.animate(camera,originalFrame);
}
