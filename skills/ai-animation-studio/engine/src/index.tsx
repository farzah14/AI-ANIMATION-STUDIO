import {patch} from './inspection';
import React from 'react';
import {AbsoluteFill,Audio,Composition,Sequence,registerRoot,staticFile,useCurrentFrame} from 'remotion';
import {ThreeCanvas} from '@remotion/three';
import {ACESFilmicToneMapping} from 'three';
import board from '../storyboard.json';
import renderConfig from './render-config.json';
import timeline from './timeline.json';
import {World} from './world';
import {ModelReview,models} from './review';

const {video:{width,height,frames,fps},shots}=board;
type Word={word:string;startFrame:number;endFrame:number;phrase:number};
const words:Word[]=timeline;
const phrases:Word[][]=[];
for(const w of words){
  if(phrases.at(-1)?.[0].phrase!==w.phrase)phrases.push([]);
  phrases.at(-1)!.push(w);
}
const music:{from:number;duration:number;mood:string}[]=[];
for(const {cue,startFrame,endFrame} of shots){
  const last=music.at(-1);
  if(last?.mood===cue.mood)last.duration=endFrame+1-last.from;
  else music.push({from:startFrame,duration:endFrame-startFrame+1,mood:cue.mood});
}
const asset=(name:string)=>staticFile('audio/'+name);
function Captions(){
  const f=useCurrentFrame();
  const phrase=phrases.find(v=>f>=v[0].startFrame&&f<=v.at(-1)!.endFrame);
  if(!phrase)return null;
  const chars=phrase.reduce((n,w)=>n+w.word.length+1,0);
  const size=Math.min(Math.min(width,height)*.073,width*1.29/chars)*(patch(f).font??1);
  return <div style={{position:'absolute',bottom:(patch(f).bottom??17)+'%',width:'100%',display:'flex',justifyContent:'center',alignItems:'center',gap:size*.45,padding:0,background:'transparent',border:'none',fontFamily:'DejaVu Sans, Arial, sans-serif',fontWeight:900,fontSize:size,letterSpacing:'-0.035em',WebkitTextStroke:`${Math.min(width,height)/240}px rgba(15,18,28,.95)`,paintOrder:'stroke fill',textShadow:'0 6px 18px rgba(0,0,0,.72)'}}>
    {phrase.map(w=>{
      const active=f>=w.startFrame&&f<=w.endFrame;
      return <span data-word={String(active)} key={w.startFrame} style={{whiteSpace:'nowrap',color:active?'#FFE135':'#FFFFFF',transform:active?'scale(1.035)':'none'}}>{w.word}</span>;
    })}
  </div>;
}
function Animation(){
  return <AbsoluteFill>
    <ThreeCanvas width={width} height={height} gl={{antialias:renderConfig.antialias!==false,preserveDrawingBuffer:true,toneMapping:ACESFilmicToneMapping}} camera={{near:.05,far:180,position:[0,3,9]}}>
      <World/>
    </ThreeCanvas>
    <Captions/>
    {board.audio.voice!=='silent'&&<Audio src={asset('vo.wav')} volume={1}/>}
    {music.map(({from,mood,duration})=><Sequence key={from} from={from} durationInFrames={duration}>
      <Audio src={asset(mood+'.mp3')} loop loopVolumeCurveBehavior="extend" volume={f=>.14*Math.max(0,Math.min(1,f/10,(duration-1-f)/10))}/>
    </Sequence>)}
    {shots.map(s=>s.cue.sound==='none'?null:<Sequence key={s.id} from={s.startFrame} durationInFrames={s.endFrame-s.startFrame+1}>
      <Audio src={asset(s.cue.sound+'.wav')} volume={.28}/>
    </Sequence>)}
  </AbsoluteFill>;
}
registerRoot(()=> <>
  <Composition id="Studio" component={Animation} width={width} height={height} fps={fps} durationInFrames={frames}/>
  {models.length>0&&<Composition id="ModelReview" component={ModelReview} width={1600} height={400} fps={fps} durationInFrames={models.length}/>}
</>);
