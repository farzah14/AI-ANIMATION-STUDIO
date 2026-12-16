import * as T from 'three';

type Orb={at:number[],radius:number,base:string,land:string,vapor:string,glow:string};
type Feature={x:number,z:number,radius:number,height:number,rim:number};
export type Environment={
  seed:number;
  sky:{top:string,bottom:string,stars:number,fog:number,orbs:Orb[],
    isometricElevation?:number,fogRange?:number[],squareStars?:boolean};
  light:{at:number[],key:string,fill:string,rim:string,power:number,ambient:number,edge:number};
  terrain:{grain:number,color:string,relief?:number,clear?:number,features?:Feature[]};
};

type TerrainGrid={cellSize:number;stepHeight:number};
type TerrainConfig={style:'default'|'clay-diorama'}|{style:'voxel-terraced';grid:TerrainGrid};
type TerrainGeometry={mode?:string;terrainStyle?:string;terrainGrid?:TerrainGrid};

export function readTerrainConfig(geometry?:TerrainGeometry):TerrainConfig{
  const style=geometry?.terrainStyle===undefined?'default':geometry.terrainStyle;
  if(style==='default'||style==='clay-diorama')return {style};
  if(style==='voxel-terraced'){
    const grid=geometry?.terrainGrid;
    if(geometry?.mode!=='voxel'||!grid||typeof grid!=='object'||Array.isArray(grid)){
      throw Error('voxel-terraced requires voxel geometry and terrainGrid in style-config.json');
    }
    return {style,grid};
  }
  throw Error(`Unknown terrainStyle in style-config.json: ${style}`);
}

const terrainLimit=24;

const voxelExtent=(size:number)=>{
  const extent=Math.ceil(terrainLimit/size);
  return Math.fround((extent-1)*size)>=terrainLimit?extent-1:extent;
};

function voxelIndex(coordinate:number,size:number,extent:number){
  let index=Math.floor(coordinate/size);
  // GLB positions use Float32 even when the world coordinate does not.
  if(coordinate<Math.fround(index*size))index--;
  else if(coordinate>=Math.fround((index+1)*size))index++;
  return Math.max(-extent,Math.min(extent-1,index));
}

function voxelInterval(index:number,size:number){
  return [Math.max(-terrainLimit,index*size),Math.min(terrainLimit,(index+1)*size)];
}

// Mirror build_glb.py: same heightfield, cell centers, clear apron and quantization.
export function terrainHeight(data:Environment|undefined,x:number,z:number,terrain:TerrainConfig):number{
  if(!data?.terrain)return 0;
  const {terrain:surface,seed}=data;
  const relief=surface.relief??0;
  const clear=surface.clear??0;
  const features=surface.features??[];
  if(!relief&&features.length===0)return 0;
  const grid=terrain.style==='voxel-terraced'?terrain.grid:undefined;
  if(grid){
    if(Math.abs(x)>terrainLimit||Math.abs(z)>terrainLimit)return 0;
    const size=grid.cellSize;
    const extent=voxelExtent(size);
    const ix=voxelIndex(x,size,extent),iz=voxelIndex(z,size,extent);
    const level=(i:number,j:number)=>{
      const [x0,x1]=voxelInterval(i,size),[z0,z1]=voxelInterval(j,size);
      const nearX=Math.max(x0,-x1,0),nearZ=Math.max(z0,-z1,0);
      if(nearX*nearX+nearZ*nearZ<=clear*clear)return 0;
      const height=heightfield((x0+x1)/2,(z0+z1)/2);
      return Math.floor(height/grid.stepHeight+0.5+1e-9)*grid.stepHeight;
    };
    // At a shared edge, a downward ray sees the highest incident top.
    const left=ix>-extent&&x===Math.fround(ix*size);
    const back=iz>-extent&&z===Math.fround(iz*size);
    let height=level(ix,iz);
    if(left)height=Math.max(height,level(ix-1,iz));
    if(back)height=Math.max(height,level(ix,iz-1));
    if(left&&back)height=Math.max(height,level(ix-1,iz-1));
    return height;
  }
  return heightfield(x,z);
  function heightfield(x:number,z:number){
    const fade=Math.min(1,Math.max(0,(Math.hypot(x,z)-clear)*2));
    if(fade<=0)return 0;
    const clay=terrain.style==='clay-diorama';
    let h=clay
      ?relief*(Math.sin(x*3.2+seed)*Math.cos(2.6*z)+.28*Math.sin(7.5*x+4.2*z)+.12*Math.cos(11*z-6*x))
        +.018*Math.sin(x*1.7+seed)*Math.cos(z*1.9-seed)
      :relief*(Math.sin(x*4+seed)*Math.cos(3*z)+.38*Math.sin(11*x+5*z)+.2*Math.cos(17*z-8*x));
    const rimK=clay?4.2:6;
    for(const f of features){
      if(Math.abs(x-f.x)>f.radius*1.6||Math.abs(z-f.z)>f.radius*1.6)continue;
      const d=Math.hypot(x-f.x,z-f.z)/f.radius;
      h+=f.height*Math.max(0,1-d*d)**1.4+f.rim*Math.exp(-(((d-.95)*rimK)**2));
    }
    return h*fade;
  }
}

// A particle box can straddle a riser or cover a raised cell between its corners.
export function voxelFootprintHeight(env:Environment,terrain:Extract<TerrainConfig,{grid:TerrainGrid}>,
  x:number,z:number,halfX:number,halfZ:number){
  const {cellSize:size}=terrain.grid;
  const minX=x-halfX,maxX=x+halfX,minZ=z-halfZ,maxZ=z+halfZ;
  if(minX>terrainLimit||maxX< -terrainLimit||minZ>terrainLimit||maxZ< -terrainLimit)return 0;
  const extent=voxelExtent(size);
  let i0=voxelIndex(minX,size,extent),j0=voxelIndex(minZ,size,extent);
  if(i0>-extent&&minX===Math.fround(i0*size))i0--;
  if(j0>-extent&&minZ===Math.fround(j0*size))j0--;
  const i1=voxelIndex(maxX,size,extent),j1=voxelIndex(maxZ,size,extent);
  let height=-Infinity;
  for(let j=j0;j<=j1;j++){
    const [z0,z1]=voxelInterval(j,size);
    for(let i=i0;i<=i1;i++){
      const [x0,x1]=voxelInterval(i,size);
      height=Math.max(height,terrainHeight(env,(x0+x1)/2,(z0+z1)/2,terrain));
    }
  }
  return height;
}

function clipFoot(points:T.Vector3[],axis:'x'|'z',edge:number,sign:number){
  const inside=(v:T.Vector3)=>sign*(v[axis]-edge)>=0;
  const clipped:T.Vector3[]=[];
  for(const [i,end] of points.entries()){
    const start=points[(i+points.length-1)%points.length];
    const startInside=inside(start),endInside=inside(end);
    if(startInside!==endInside)clipped.push(start.clone().lerp(end,(edge-start[axis])/(end[axis]-start[axis])));
    if(endInside)clipped.push(end);
  }
  return clipped;
}

// Clip the authored foot triangles to each crossed cell. Sampling only the pivot or
// corners misses a raised cell under the middle of a sole.
export function voxelFootLift(env:Environment,terrain:Extract<TerrainConfig,{grid:TerrainGrid}>,meshes:T.Mesh[],authoredLift:number){
  const size=terrain.grid.cellSize,extent=voxelExtent(size);
  const surfaces=new Map<number,number>();
  let lift=-Infinity;
  for(const mesh of meshes){
    const positions=mesh.geometry.attributes.position,index=mesh.geometry.index;
    mesh.updateWorldMatrix(true,false);
    const vertices=Array.from({length:positions.count},(_,i)=>new T.Vector3().fromBufferAttribute(positions,i).applyMatrix4(mesh.matrixWorld));
    for(let t=0;t<(index?.count??positions.count);t+=3){
      const triangle=[0,1,2].map(i=>vertices[index?index.getX(t+i):t+i]);
      const loX=Math.min(...triangle.map(v=>v.x)), hiX=Math.max(...triangle.map(v=>v.x));
      const loZ=Math.min(...triangle.map(v=>v.z)), hiZ=Math.max(...triangle.map(v=>v.z));
      if(loX < -terrainLimit||hiX > terrainLimit||loZ < -terrainLimit||hiZ > terrainLimit)return 0;
      const i0=voxelIndex(loX,size,extent),i1=voxelIndex(hiX,size,extent);
      const j0=voxelIndex(loZ,size,extent),j1=voxelIndex(hiZ,size,extent);
      for(let j=j0;j<=j1;j++)for(let i=i0;i<=i1;i++){
        const [x0,x1]=voxelInterval(i,size).map(Math.fround),[z0,z1]=voxelInterval(j,size).map(Math.fround);
        const face=clipFoot(clipFoot(clipFoot(clipFoot(triangle,'x',x0,1),'x',x1,-1),'z',z0,1),'z',z1,-1);
        if(!face.length)continue;
        const key=(j+extent)*extent*2+i+extent;
        if(!surfaces.has(key))surfaces.set(key,terrainHeight(env,(x0+x1)/2,(z0+z1)/2,terrain));
        lift=Math.max(lift,surfaces.get(key)!-Math.min(...face.map(v=>v.y)));
      }
    }
  }
  return Number.isFinite(lift)?lift+authoredLift:0;
}
function canvas(w:number,h=w){
  const c=document.createElement('canvas');
  c.width=w;c.height=h;
  return c.getContext('2d')!;
}
function texture(c:CanvasRenderingContext2D){
  const map=new T.CanvasTexture(c.canvas);
  map.colorSpace=T.SRGBColorSpace;
  return map;
}
// Distant bodies use a single camera-facing sprite with seeded coastlines and cloud bands.
function orb(o:Orb,rand:()=>number){
  const ctx=canvas(640);
  const halo=ctx.createRadialGradient(320,320,252,320,320,320);
  halo.addColorStop(0,o.glow);halo.addColorStop(.24,o.glow+'55');halo.addColorStop(1,o.glow+'00');
  ctx.fillStyle=halo;ctx.fillRect(0,0,640,640);
  const pixels=ctx.getImageData(0,0,640,640);
  const grid=Float32Array.from({length:65536},rand);
  const value=(x:number,y:number)=>grid[(x&255)+256*(y&255)];
  function noise(x:number,y:number){
    let sum=0;
    for(let i=0;i<6;i++){
      const a=Math.floor(x),b=Math.floor(y),u=x-a,v=y-b;
      sum+=((1-v)*((1-u)*value(a,b)+u*value(a+1,b))+v*((1-u)*value(a,b+1)+u*value(a+1,b+1)))*.55**i;
      x=x*2.13+13;y=y*2.13;
    }
    return sum;
  }
  const rgb=(s:string)=>[1,3,5].map(i=>parseInt(s.slice(i,i+2),16));
  const sea=rgb(o.base),land=rgb(o.land),cloud=rgb(o.vapor),edge=rgb(o.glow);
  for(let j=64;j<576;j++)for(let i=64;i<576;i++){
    const x=(i-320)/256,y=(j-320)/256,z=Math.sqrt(1-x*x-y*y);
    if(!(z>=0))continue;
    const u=Math.atan2(x,z),v=Math.asin(y);
    const h=noise(4*u,4*v),base=h>1.16?land:sea;
    const mist=T.MathUtils.clamp((noise(6*u+7,16*v+2*Math.sin(5*u+4*v)+h*3)-1.13)*2.5+Math.abs(y)**12,0,1);
    const light=.19+.88*Math.max(0,-x*.56-y*.52+z*.64);
    const k=(640*j+i)*4;
    for(let c=0;c<3;c++)pixels.data[k+c]=((1-mist)*base[c]*(.74+.24*h)+mist*cloud[c])*light+edge[c]*(1-z)**3;
    pixels.data[k+3]=255;
  }
  ctx.putImageData(pixels,0,0);
  const sprite=new T.Sprite(new T.SpriteMaterial({map:texture(ctx),toneMapped:false,fog:false,depthWrite:false}));
  sprite.position.fromArray(o.at);sprite.scale.setScalar(o.radius*2.5);
  return sprite;
}
// Tint the base of risers and the adjacent low tread using the exported vertices.
// The contour stays fixed and the GLB carries no extra attributes.
function terraceOcclusion(mesh:T.Mesh<T.BufferGeometry,T.MeshStandardMaterial>,step:number){
  const {position,normal}=mesh.geometry.attributes;
  const highest=new Map<string,number>();
  const keys=Array.from({length:position.count},(_,i)=>{
    const key=position.getX(i)+','+position.getZ(i);
    const y=position.getY(i);
    highest.set(key,Math.max(highest.get(key)??y,y));
    return key;
  });
  const colors=new Float32Array(3*position.count);
  for(const [i,key] of keys.entries()){
    const rise=highest.get(key)!-position.getY(i);
    const side=Math.abs(normal.getY(i))<.5;
    const strength=side ? .19 : .12;
    const shade=(side ? .95 : 1)-strength*T.MathUtils.clamp(rise/(2*step),0,1);
    colors.fill(shade,i*3,i*3+3);
  }
  // Loaded GLTF geometries can also be used by another stage.
  mesh.geometry=mesh.geometry.clone();
  mesh.geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  mesh.material.vertexColors=true;
}

export function decorate(root:T.Group,data:Environment,options:{clayDiorama?:boolean,voxelStep?:number}={}){
  let state=data.seed;
  const rand=()=>((state=(Math.imul(1664525,state)+1013904223)>>>0)/4294967296);
  const {sky,terrain}=data;
  const clayDiorama=Boolean(options.clayDiorama);
  const squareStars=Boolean(options.voxelStep&&sky.squareStars);
  const ctx=canvas(1440,1920);
  // Match the distant fog color before the visible terrain horizon.
  const gradient=ctx.createLinearGradient(0,0,0,options.voxelStep&&sky.fogRange?320:1200);
  gradient.addColorStop(0,sky.top);gradient.addColorStop(1,sky.bottom);
  ctx.fillStyle=gradient;ctx.fillRect(0,0,1440,1920);
  for(let k=0;k<sky.stars;k++){
    const x=rand()*1440,y=rand()*1920,r=.55+rand()**5*2;
    ctx.fillStyle=k%3?'#D4EAFF':'#FFE4BC';ctx.globalAlpha=.33+.67*rand();
    if(squareStars){
      const size=r>2.25?5:r>1?3:1;
      ctx.fillRect(Math.round(x),Math.round(y),size,size);
      if(size===5){
        ctx.globalAlpha*=.25;
        ctx.fillRect(Math.round(x)-3,Math.round(y)+1,11,3);
        ctx.fillRect(Math.round(x)+1,Math.round(y)-3,3,11);
      }
    }else{
      ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();
      if(r>2.25){ctx.fillRect(x-6,y-.5,12,1);ctx.fillRect(x-.5,y-6,1,12);}
    }
  }
  const grain=canvas(256);
  if(clayDiorama){
    // Seamlessly tileable periodic clay tonal mottling (zero tile edges at x=0, zero pixel grit).
    const gridN=12;
    const grid=Float32Array.from({length:gridN*gridN},rand);
    const img=grain.createImageData(256,256);
    const strength=Math.min(1,terrain.grain||0.35);
    for(let py=0;py<256;py++){
      const gy=(py/256)*gridN,y0=Math.floor(gy)%gridN,y1=(y0+1)%gridN,fy=gy-Math.floor(gy);
      const sy=fy*fy*(3-2*fy);
      for(let px=0;px<256;px++){
        const gx=(px/256)*gridN,x0=Math.floor(gx)%gridN,x1=(x0+1)%gridN,fx=gx-Math.floor(gx);
        const sx=fx*fx*(3-2*fx);
        const n00=grid[y0*gridN+x0],n10=grid[y0*gridN+x1],n01=grid[y1*gridN+x0],n11=grid[y1*gridN+x1];
        const n=(n00+(n10-n00)*sx)*(1-sy)+(n01+(n11-n01)*sx)*sy;
        const v=Math.round(255-strength*n*20);
        const idx=(py*256+px)*4;
        img.data[idx]=v;img.data[idx+1]=v;img.data[idx+2]=Math.max(0,v-2);img.data[idx+3]=255;
      }
    }
    grain.putImageData(img,0,0);
  }else{
    const img=grain.createImageData(256,256);
    for(let i=0;i<img.data.length;i+=4){
      img.data.fill(255-terrain.grain*rand()*110,i,i+3);img.data[i+3]=255;
    }
    grain.putImageData(img,0,0);
  }
  const map=texture(grain);map.wrapS=map.wrapT=T.RepeatWrapping;
  root.traverse(m=>{
    if(!(m instanceof T.Mesh))return;
    m.castShadow=m.parent?.name!=='~Terrain';
    m.receiveShadow=true;
    if(!m.castShadow&&options.voxelStep&&m.material instanceof T.MeshStandardMaterial){
      terraceOcclusion(m,options.voxelStep);
    }
    if(!m.castShadow&&(terrain.grain||clayDiorama)){
      const p=m.geometry.attributes.position,uv=[];
      const scale=clayDiorama?3.2:2;
      for(let i=0;i<p.count;i++)uv.push(p.getX(i)/scale,p.getZ(i)/scale);
      m.geometry.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
      m.material.map=map;
      if(!clayDiorama&&!options.voxelStep){
        m.material.bumpMap=map;m.material.bumpScale=.009;
      }
    }
  });
  for(const o of sky.orbs)root.add(orb(o,rand));
  return texture(ctx);
}
