"""Synchronous offline speech via the system eSpeak NG library (speak_lib.h)."""
import ctypes as c
from ctypes.util import find_library
from functools import lru_cache
import re


class Event(c.Structure):
    _fields_ = [('kind', c.c_int), ('uid', c.c_uint), ('pos', c.c_int),
                ('length', c.c_int), ('ms', c.c_int), ('sample', c.c_int),
                ('user', c.c_void_p), ('identifier', c.c_char * 8)]


Callback = c.CFUNCTYPE(c.c_int, c.c_void_p, c.c_int, c.POINTER(Event))


@lru_cache(None)
def library():
    name = find_library('espeak-ng')
    if not name:
        raise ValueError('Perlu libespeak-ng dan espeak-ng-data untuk suara lokal.')
    lib = c.CDLL(name)
    lib.espeak_Initialize.argtypes = [c.c_int, c.c_int, c.c_char_p, c.c_int]
    lib.espeak_SetSynthCallback.argtypes = [Callback]
    lib.espeak_SetSynthCallback.restype = None
    lib.espeak_SetVoiceByName.argtypes = [c.c_char_p]
    lib.espeak_SetParameter.argtypes = [c.c_int, c.c_int, c.c_int]
    lib.espeak_Synth.argtypes = [c.c_char_p, c.c_size_t, c.c_uint, c.c_int, c.c_uint,
                                c.c_uint, c.c_void_p, c.c_void_p]
    hz = lib.espeak_Initialize(2, 0, None, 0x8000)
    if hz <= 0:
        raise ValueError('Inisialisasi eSpeak NG gagal. Periksa data suara lokal.')
    return lib, hz


def speak(text, voice, rate):
    lib, hz = library()
    raw = bytearray()
    starts = {}
    words = list(re.finditer(r'\S+', text))

    @Callback
    def collect(wave, length, events):
        if wave:
            raw.extend(c.string_at(wave, length * 2))
        for event in events:
            if event.kind == 0:
                break
            if event.kind == 1:
                for i, match in enumerate(words):
                    if match.start() <= event.pos - 1 < match.end():
                        starts.setdefault(i, event.ms)
                        break
        return 0

    if lib.espeak_SetVoiceByName(voice.encode('ascii')) or lib.espeak_SetParameter(1, round(165*(1+rate/100)), 0):
        raise ValueError('Suara eSpeak NG tidak tersedia: '+voice)
    lib.espeak_SetSynthCallback(collect)
    encoded = text.encode('utf-8')
    # UTF-8 text only. No SSML, URI or phoneme commands.
    if lib.espeak_Synth(encoded, len(encoded)+1, 0, 1, 0, 1, None, None):
        raise ValueError('Sintesis lokal gagal.')
    if len(starts) != len(words):
        raise ValueError('Penanda kata eSpeak NG tidak lengkap. Gunakan ejaan biasa.')
    return raw, hz, [starts[i] for i in range(len(words))]
