"""Rebuild the frame schedule only from archived sample boundaries."""
from audio import Path, HZ, recording, add_words, srt, json, sys, subprocess

def verify(repair):
    b = json.loads(Path('storyboard.json').read_text())
    v = b['video']
    step = HZ // v['fps']
    words, phrase = [], -1
    files = set()
    for s in b['shots']:
        cue = s['cue']
        files.add(cue['mood']+'.mp3')
        if cue['sound'] != 'none':
            files.add(cue['sound']+'.wav')
        if b['audio']['voice'] != 'silent':
            pcm, spans = recording(Path('out/recordings'), s)
            if len(pcm) > step*(s['endFrame']+1-s['startFrame']):
                raise ValueError('Durasi rekaman melebihi shot '+str(s['id']))
            phrase = add_words(words, spans, s['startFrame'], step, phrase)
    if words:
        files.add('vo.wav')
        if Path('public/audio/vo.wav').read_bytes()!=Path('out/voice.wav').read_bytes():
            raise ValueError('Master narasi tidak cocok')
    for f in sorted(files):
        duration = float(subprocess.check_output(['ffprobe','-v','error','-select_streams','a:0',
            '-show_entries','stream=duration','-of','csv=p=0','public/audio/'+f]))
        if not duration>0 or (f=='vo.wav' and abs(duration-v['seconds'])>.001):
            raise ValueError('Durasi audio salah '+f)
    changed=[]
    for name in ['src/timeline.json','out/transcript.json','public/audio/timeline.json']+(['out/transcript.srt'] if words else []):
        path=Path(name)
        data=''.join(srt(words,v['fps'])) if name.endswith('.srt') else json.dumps(words,ensure_ascii=False,indent=2)+'\n'
        if not path.exists() or path.read_text()!=data:
            if not repair:
                raise ValueError('Timeline menyimpang dari marker WAV '+name)
            if path.exists():
                Path('out/before-'+name.replace('/','-')).write_bytes(path.read_bytes())
            path.write_text(data)
            changed.append(name)
    print(json.dumps(dict(files=sorted(files),words=len(words),changed=changed)))

if __name__=='__main__':
    verify('--repair' in sys.argv)
