"""Stream small decoded frames. Never compare across edit boundaries."""
import sys,json,subprocess,math
from pathlib import Path

def scan(video,board,intent):
    issues=[]
    n=0
    fps=board['video']['fps']
    stats=[]
    proc=subprocess.Popen(['ffmpeg','-v','error','-xerror','-threads','2','-i',video,'-an',
        '-vf','scale=64:64:out_range=full','-fps_mode','passthrough','-pix_fmt','gray','-f','rawvideo','-'],stdout=subprocess.PIPE)
    try:
        for s in board['shots']:
            sid=s['id']
            o=intent.get(str(sid),{})
            seen=set()
            def flag(kind,value,status='NEEDS_REVIEW'):
                if kind not in seen:
                    issues.append(dict(type=kind,frame=n,shot=sid,severity=status,method='decoded luma 64x64',
                        evidence=value,action='Inspect this frame and adjacent frames in the original shot.'))
                    seen.add(kind)
            prev=None
            still=0
            peak=0
            low=255
            high=0
            motion=any(m.get('jump') or m.get('gesture','idle')!='idle' or
                (s.get('continuity') and m['to']!=s['continuity']['starts'][key]['position'])
                for key,m in s['cue']['moves'].items())
            for f in range(s['startFrame'],s['endFrame']+1):
                raw=proc.stdout.read(4096)
                if len(raw)!=4096 or n!=f:
                    raise ValueError('Decode incomplete at frame '+str(n))
                y=sum(raw)/4096
                low=min(y,low)
                high=max(y,high)
                if not o.get('flash'):
                    if y<19 and max(raw)<24: flag('black',y,'FAILED')
                    elif y<32 and not o.get('night'): flag('dark',y)
                    elif (y>233 and min(raw)>230) or sum(v>248 for v in raw)>2662: flag('overexposure',y)
                    elif max(raw)-min(raw)<10 and not o.get('silhouette'): flag('blank',y)
                if prev is not None:
                    delta=sum(abs(a-b) for a,b in zip(raw,prev))/4096
                    peak=max(peak,delta)
                    still=still+1 if delta<.14 else 0
                    if motion and still>=fps*.75 and not o.get('hold'): flag('freeze',dict(frames=still,delta=delta))
                    if delta>55 and not o.get('flash'): flag('flicker',delta)
                prev=raw
                n+=1
            stats.append(dict(shot=sid,minMean=low,maxMean=high,maxDelta=peak))
        if proc.stdout.read(1) or proc.wait()!=0: raise ValueError('Unexpected frame count or decode error')
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
    return dict(decoded=n,shots=stats,issues=issues)

if __name__=='__main__':
    print(json.dumps(scan(sys.argv[1],json.loads(Path('storyboard.json').read_text()),
                          json.loads(Path('out/qa.json').read_text())['intent'])))
