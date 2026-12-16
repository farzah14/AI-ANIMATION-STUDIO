"""Build the voice track and inclusive karaoke frames from a checked storyboard."""

import argparse
import json
import math
from pathlib import Path
import subprocess
import sys
import wave
import shutil


HZ = 48_000
PCM = 's16le' if sys.byteorder == 'little' else 's16be'
VOICES = {
    'edge': {'id': ('id-ID-ArdiNeural', 'id-ID-GadisNeural'), 'en': ('en-US-AndrewNeural', 'en-US-JennyNeural')},
    'local': {'id': ('id', 'id+f3'), 'en': ('en-us', 'en-us+f3')},
}
THRESHOLD = round(32768 * 10 ** (-42 / 20))


def ffmpeg(data, *args):
    result = subprocess.run(['ffmpeg', '-v', 'error', '-y', *args], input=data, capture_output=True)
    if result.returncode:
        raise ValueError('FFmpeg: ' + result.stderr.decode(errors='replace').strip())
    return result.stdout


def key(text):
    return ''.join(c for c in text.casefold() if c.isalnum())


def words_with_times(text, events):
    # Edge may split hyphenated words and contractions. Never divide one event
    # among several words or fill pauses up to the next event.
    def sample(ticks):
        # Edge's raw 24 kHz MP3 has no gapless header; account for encoder
        # and decoder priming (576 + 529 samples) in the decoded PCM.
        return round(ticks * HZ / 10_000_000) + 1105 * HZ // 24_000

    parts = iter(events)
    for word in text.split():
        remaining = key(word)
        if not remaining:
            raise ValueError(f'Satukan tanda baca {word!r} dengan kata di dekatnya.')
        start = None
        while remaining:
            event = next(parts, None)
            if not event or not remaining.startswith(event[0]):
                raise ValueError(f'WordBoundary tidak cocok di {word!r}. Tulis angka dan singkatan sebagai kata.')
            token, offset, duration = event
            if start is None:
                start = sample(offset)
            stop = sample(offset + duration)
            remaining = remaining[len(token):]
        yield word, start, stop
    if next(parts, None):
        raise ValueError('WordBoundary berlebih. Periksa ejaan narasi.')


def audible(pcm, start, stop):
    # Half-open sample interval. Trim quiet edges only, not internal pauses.
    while start < stop and abs(pcm[start]) < THRESHOLD:
        start += 1
    while stop > start and abs(pcm[stop - 1]) < THRESHOLD:
        stop -= 1
    if stop <= start:
        raise ValueError('Tidak ada suara pada rentang WordBoundary. Periksa narasi dan coba lagi.')
    return start, stop


def edge_speech(text, voice, rate):
    import edge_tts
    from aiohttp import ClientError

    audio = bytearray()
    events = []
    speech = edge_tts.Communicate(text, voice, boundary='WordBoundary', rate=f'+{rate}%')
    try:
        for event in speech.stream_sync():
            if event['type'] == 'audio':
                audio.extend(event['data'])
            elif event['type'] == 'WordBoundary' and (token := key(event['text'])):
                events.append((token, event['offset'], event['duration']))
    except (edge_tts.exceptions.EdgeTTSException, ClientError, OSError, TimeoutError) as exc:
        raise ValueError(f'Edge TTS {voice}: {type(exc).__name__}. Periksa koneksi internet dan coba lagi.') from exc
    raw = ffmpeg(audio, '-f', 'mp3', '-i', '-', '-ac', '1', '-ar', str(HZ), '-f', PCM, '-')
    pcm = memoryview(raw).cast('h')
    first, last = audible(pcm, 0, len(pcm))
    first = max(0, first - HZ // 50)
    last = min(len(pcm), last + HZ // 25)
    spans = []
    for word, start, stop in words_with_times(text, events):
        start, stop = audible(pcm, max(first, start), min(last, stop))
        spans.append((word, start - first, stop - first))
    return pcm[first:last], spans


def local_speech(text, voice, rate):
    from local_voice import speak
    data, hz, starts = speak(text, voice, rate)
    pcm = memoryview(ffmpeg(data, '-f', PCM, '-ar', str(hz), '-ac', '1', '-i', '-',
                            '-ar', str(HZ), '-f', PCM, '-')).cast('h')
    points = [ms * (HZ // 1000) for ms in starts] + [len(pcm)]
    spans = []
    for i, word in enumerate(text.split()):
        if not 0 <= points[i] < points[i+1] <= len(pcm):
            raise ValueError('Penanda lokal tidak berurutan.')
        start, end = audible(pcm, points[i], points[i+1])
        spans.append((word, start, end))
    return pcm[:min(len(pcm), spans[-1][2]+HZ//25)], spans


def recording(folder, shot):
    if not folder or folder.is_symlink() or not folder.is_dir():
        raise ValueError('Perlu folder recordings di sebelah cerita.')
    def source(ext, limit):
        file = folder / (str(shot['id']) + ext)
        if file.is_symlink() or not file.is_file() or file.stat().st_size > limit:
            raise ValueError('File rekaman hilang, terlalu besar atau bukan file biasa: '+file.name)
        return file
    with wave.open(str(source('.wav', 6_000_000)), 'rb') as wav:
        if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) != (1, 2, HZ):
            raise ValueError('Rekaman harus PCM mono 16 bit 48000 Hz.')
        data = wav.readframes(wav.getnframes())
        if len(data) != wav.getnframes()*2:
            raise ValueError('WAV terpotong.')
    pcm = memoryview(data).cast('h')
    markers = json.loads(source('.json', 65536).read_text(encoding='utf-8'))
    words = shot['narration'].split()
    if not isinstance(markers, list) or len(markers) != len(words):
        raise ValueError('Jumlah penanda rekaman berbeda dari narasi.')
    spans = []
    prev = 0
    for word, item in zip(words, markers):
        if (not isinstance(item, dict) or set(item) != {'word','start','end'} or item['word'] != word
                or any(type(item[k]) not in (int,float) or not 0 <= item[k] <= 60 for k in ('start','end'))):
            raise ValueError('Periksa teks dan penanda detik untuk '+word)
        start, end = (round(item[k]*HZ) for k in ('start','end'))
        if not prev <= start < end <= len(pcm):
            raise ValueError('Waktu rekaman tumpang tindih atau di luar WAV.')
        audible(pcm, start, end)
        spans.append((word,start,end))
        prev = end
    return pcm, spans


def archive(folder, shot, pcm, spans):
    folder.mkdir(exist_ok=True)
    with wave.open(str(folder / f"{shot['id']}.wav"), 'wb') as file:
        file.setparams((1, 2, HZ, 0, 'NONE', 'NONE'))
        file.writeframes(pcm.cast('B'))
    markers = [dict(word=w,start=a/HZ,end=b/HZ) for w,a,b in spans]
    (folder / f"{shot['id']}.json").write_text(json.dumps(markers, ensure_ascii=False, indent=2), encoding='utf-8')


def add_words(timeline, spans, base, step, phrase):
    count = width = 0
    for word, start, stop in spans:
        begin = base + round(start / step)
        end = base + round(stop / step) - 1
        if end < begin or (timeline and begin <= timeline[-1]['endFrame']):
            raise ValueError(f'Waktu {word!r} terlalu pendek atau tumpang tindih. Persingkat narasi.')
        if not count or count == 3 or width + len(word) > 22:
            phrase += 1
            count = width = 0
        timeline.append(dict(word=word, startFrame=begin, endFrame=end, phrase=phrase))
        width += len(word) + 1
        count += 1
        if word.rstrip('”’\"\'').endswith(('.', '!', '?', '…')):
            count = 0
    return phrase


def voice_track(shots, voice, video, path, provider, recordings, out, report):
    step = HZ // video['fps']
    samples = step * video['frames']
    track = bytearray(samples * 2)
    timeline = []
    phrase = -1
    for shot in shots:
        text = shot['narration']
        base = shot['startFrame']
        budget = (shot['endFrame'] + 1 - base) * step
        try:
            if any(ord(c)<32 and c not in '\n\r\t' for c in text):
                raise ValueError('Karakter kontrol tidak diizinkan.')
            rate = 0
            if provider == 'recorded':
                pcm, spans = recording(recordings, shot)
            else:
                synthesize = edge_speech if provider == 'edge' else local_speech
                pcm, spans = synthesize(text, voice, rate)
            if provider != 'recorded' and len(pcm) > budget:
                # Ask for new real boundaries at the faster delivery rate.
                rate = min(60, math.ceil(105 * len(pcm) / budget) - 100)
                pcm, spans = synthesize(text, voice, rate)
            if len(pcm) > budget:
                raise ValueError(f'Narasi masih {len(pcm)/HZ:.2f} dtk untuk {budget/HZ:.2f} dtk. Persingkat teks.')
            archive(out / 'recordings', shot, pcm, spans)
            report['shots'].append(dict(id=shot['id'], samples=len(pcm), budget=budget, speedupPercent=rate))
            pos = base * step * 2
            track[pos:pos + pcm.nbytes] = pcm.cast('B')
            phrase = add_words(timeline, spans, base, step, phrase)
        except ValueError as exc:
            raise ValueError(f"Shot {shot['id']}: {exc}") from exc

    filters = ('highpass=f=85,equalizer=f=3200:t=q:w=1:g=2,acompressor=threshold=0.12:ratio=3,'
               f'loudnorm=I=-14:TP=-1.5:LRA=9,aresample={HZ},apad=whole_len={samples},atrim=end_sample={samples}')
    ffmpeg(track, '-f', PCM, '-ar', str(HZ), '-ac', '1', '-i', '-', '-af', filters, '-c:a', 'pcm_s16le', path)
    return timeline


def srt(timeline, fps):
    def stamp(frame):
        seconds, ms = divmod(round(frame * 1000 / fps), 1000)
        minutes, sec = divmod(seconds, 60)
        return f'00:{minutes:02}:{sec:02},{ms:03}'

    for i, cue in enumerate(timeline, 1):
        yield f"{i}\n{stamp(cue['startFrame'])} --> {stamp(cue['endFrame'] + 1)}\n{cue['word']}\n\n"


def main(work, recordings=None, allow_edge=False):
    board = json.loads((work / 'storyboard.json').read_text(encoding='utf-8'))
    shots, video, voice = board['shots'], board['video'], board['audio']['voice']
    audio, src, out = work / 'public/audio', work / 'src', work / 'out'
    for folder in (audio, src, out):
        folder.mkdir(parents=True, exist_ok=True)
    wav = audio / 'vo.wav'
    provider = 'silent' if voice == 'silent' else board['audio'].get('provider','edge')
    if provider == 'edge' and not allow_edge:
        raise ValueError('Edge membutuhkan izin --allow-edge untuk mengirim narasi ke Microsoft. Pilih local, recorded atau silent.')
    profile = board['audio'].get('profile','standard')
    report = dict(provider=provider, language=voice, sampleRate=HZ, shots=[])
    if voice == 'silent':
        timeline = []
        for path in (wav, out / 'transcript.srt', out / 'transcript.txt', out / 'transcript_elevenlabs.txt'):
            path.unlink(missing_ok=True)
    else:
        if voice not in ('id','en') or provider not in ('edge','local','recorded') or profile not in ('standard','alternate'):
            raise ValueError('Periksa bahasa, sumber narasi dan profil.')
        name = None if provider == 'recorded' else VOICES[provider][voice][int(profile=='alternate')]
        report['voice'] = name
        timeline = voice_track(shots, name, video, wav, provider, recordings, out, report)
        shutil.copyfile(wav, out / 'voice.wav')
        lines = [shot['narration'] for shot in shots]
        tagged = [('[' + ('curious' if '?' in line else 'excited' if '!' in line else 'warmly') + '] ' + line)
                  for line in lines]
        (out / 'transcript.srt').write_text(''.join(srt(timeline, video['fps'])), encoding='utf-8')
        (out / 'transcript.txt').write_text('\n'.join(lines) + '\n', encoding='utf-8')
        (out / 'transcript_elevenlabs.txt').write_text('\n'.join(tagged) + '\n', encoding='utf-8')
    (out / 'voice.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
    data = json.dumps(timeline, ensure_ascii=False, indent=2) + '\n'
    for path in (src / 'timeline.json', audio / 'timeline.json', out / 'transcript.json'):
        path.write_text(data, encoding='utf-8')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('workdir', type=Path)
    parser.add_argument('--recordings', type=Path)
    parser.add_argument('--allow-edge', action='store_true')
    args = parser.parse_args()
    try:
        main(args.workdir, args.recordings, args.allow_edge)
    except ImportError as error:
        sys.exit(f'Audio: {error}. Periksa dependensi provider yang dipilih.')
    except (OSError, ValueError, wave.Error, EOFError) as error:
        sys.exit(f'Audio: {error}')
