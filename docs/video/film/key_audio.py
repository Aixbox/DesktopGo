"""Real mechanical key recordings. Preserve the attack and key-up on every edit."""
from functools import lru_cache
from pathlib import Path
import numpy as np
from scipy.io import wavfile
from timing import AI_KEYS, SEARCH_KEYS, key_time

KEYS = Path(__file__).parent / 'assets' / 'keys'
RATE = 48000

@lru_cache(None)
def sample(key):
    rate, raw = wavfile.read(KEYS / (key + '.wav'))
    assert rate == RATE
    wave = raw.astype('f') / 32768
    # Align the first bottom-out, not the sometimes louder release.
    attack = np.argmax(abs(wave[:RATE // 20]))
    level = np.sqrt(np.mean(wave[:RATE // 20] ** 2))
    return wave, attack, level

def key_events(length):
    if length == 15:
        yield .62, 'hard', .091, -.18
        yield 1.55, 'space', .093, .12
        return
    at = lambda t: key_time(t, length)
    yield at(5.85), 'hard', .09, -.18
    yield at(7.49), 'space', .092, .12
    if length == 80:
        yield at(41.46), 'hard', .086, -.18
        yield at(42), 'space', .096, .12
    for times, variants in [(AI_KEYS, (6, 12, 4, 7, 14, 2, 6, 8, 12)),
                            (SEARCH_KEYS, (14, 6, 7, 12, 4))]:
        for i, (t, variant) in enumerate(zip(times, variants, strict=True)):
            level = (.105, .092, .097, .101, .089)[i % 5]
            pan = (-.11, .12, -.04, .08, -.15)[i % 5]
            yield at(t), f'key{variant}', level, pan
    yield at(48.45), 'key7', .097, .18
    yield at(53.3), 'enter', .109, .16

def keyboard_track(length):
    track = np.zeros((RATE * length, 2), 'f')
    for t, key, gain, pan in key_events(length):
        raw, attack, rms = sample(key)
        i = round(t * RATE) - attack
        # Keep the key-up from obscuring the next letter in the faster trailer.
        wave = raw * (gain / rms)
        if key.startswith('key'):
            tail = np.clip((np.arange(len(wave)) / RATE - .058) / .032, 0, 1)
            wave *= 1 - tail * (.58 if length == 30 else .35)
        wave = .8 * np.tanh(wave / .8)
        track[i:i+len(raw)] += wave[:, None] * np.sqrt([1 - pan, 1 + pan])
    return track

def duck_music(music, length):
    """Make room for both phrases; leave the music alone between them."""
    if length == 15:
        return
    for keys, db in [(AI_KEYS, 4.5), (SEARCH_KEYS, 3.5)]:
        a = key_time(keys[0], length)
        b = key_time(keys[-1], length) + .16
        i, j = round((a-.19)*RATE), round((b+.27)*RATE)
        t = np.arange(i, j) / RATE
        x = np.clip(np.minimum((t-a+.19)/.19, (b+.27-t)/.27), 0, 1)
        music[i:j] *= (10 ** (-db * (.5 - .5*np.cos(np.pi*x)) / 20))[:, None]
