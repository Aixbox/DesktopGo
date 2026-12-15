"""Input events in master seconds, shared by the animation and keyboard tracks."""
from math import ceil

AI_KEYS = (15.29, 15.47, 15.72, 15.93, 16.18, 16.44, 16.63, 16.86, 17.10)
SEARCH_KEYS = (44.33, 44.57, 44.80, 45.10, 45.34)
SHORT_SHOTS = {
    'opening': (0, 4.09, 2.415),
    'ai': (4, 14.1, 1.471),
    'search': (15, 44.05, 1.95),
}

def master_time(shot, t):
    start, source, speed = SHORT_SHOTS[shot]
    return source + (t - start) * speed

def key_time(t, length):
    if length == 30:
        shot = 'opening' if t < 8 else 'ai' if t < 19 else 'search'
        start, source, speed = SHORT_SHOTS[shot]
        t = start + (t - source) / speed
    # The first frame that displays the new character, not an earlier subframe.
    return ceil(t * 30 - 1e-8) / 30
