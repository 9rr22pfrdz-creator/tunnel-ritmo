"""Tunnel del Ritmo v5 - same onset/hit selection as gen_charts2.py, new OUTSIDE-IN placement.
Every phrase gets an outside-in pattern (later notes are closer to the centre than earlier ones), so
upcoming notes are not hidden behind nearer notes. A post-pass measures screen-space occlusion and
nudges offending notes. Timing is untouched (same hit times as v4).
Writes site/songs.json (keeps other songs)."""
import json, numpy as np

src = open('gen_charts2.py').read()
head = src.split('# ---------- patterns ----------')[0]
tail_start = src.index('# ---------- verification ----------')
tail = src[tail_start:]
exec(head)

# ---------------- outside-in patterns ----------------
# The radius from the centre decreases steadily across the whole song (a long "scale" from the outside
# toward the inside) and jumps back to the outside only at musical section changes (energy level change).
# Consecutive notes alternate sides (left/right, or top/bottom), so an upcoming note never sits right
# behind the previous, nearer one. Coordinates: normalised chart coords (|.| <= 0.85).
ROUT, RIN = 0.8, 0.42
CYCLE = 28          # notes for a full outside -> inside sweep

PATTERNS = ['zigzag_in', 'corner_in', 'vert_in', 'step_in']
KIND = {'zigzag_in': 'side', 'corner_in': 'corner', 'vert_in': 'vert', 'step_in': 'corner'}

def pol(side, vert, r, kind):
    if kind == 'corner': return (side * r * 0.9, vert * r * 0.78)
    if kind == 'side':   return (side * r, vert * r * 0.12)
    if kind == 'vert':   return (side * r * 0.12, vert * r)

POOL = {0: ['corner_in', 'vert_in', 'zigzag_in'], 1: ['zigzag_in', 'step_in', 'corner_in', 'vert_in'],
        2: ['zigzag_in', 'step_in', 'corner_in']}

def assign_patterns(seed):
    rng = np.random.default_rng(seed)
    prev = None
    for i, p in enumerate(phrases):
        p['pat'] = None
        for j in range(i):
            q = phrases[j]
            sim = float(np.dot(p['v'], q['v']) / (np.linalg.norm(p['v']) * np.linalg.norm(q['v']) + 1e-9))
            if sim > 0.93 and q['level'] == p['level'] and q.get('orig', True):
                p['pat'], p['pr'], p['orig'], p['rep'] = q['pat'], q['pr'], False, j; break
        if p['pat'] is None:
            opts = [x for x in POOL[p['level']] if x != prev] or POOL[p['level']]
            p['pat'] = opts[rng.integers(len(opts))]
            p['pr'] = dict(side=int(rng.choice([-1, 1])), vert=int(rng.choice([-1, 1])))
            p['orig'] = True
        prev = p['pat']

def note_position(pat, pr, g, k):
    """g = global sweep index (radius), k = index within phrase (alternation)."""
    s, v = pr['side'], pr['vert']
    r = ROUT + (RIN - ROUT) * ((g % CYCLE) / (CYCLE - 1))
    if pat == 'zigzag_in':
        sd = s * (1 if k % 2 == 0 else -1); return pol(sd, v, r, 'side')
    if pat == 'corner_in':
        sd = s * (1 if k % 2 == 0 else -1); return pol(sd, v, r, 'corner')
    if pat == 'vert_in':
        vt = v * (1 if k % 2 == 0 else -1); return pol(s, vt, r, 'vert')
    order = [(1, 1), (-1, 1), (-1, -1), (1, -1)]
    sx, sy = order[k % 4]
    return pol(s * sx, v * sy, r, 'corner')

BAND_Y = {'low': -0.08, 'mid': 0.0, 'high': 0.08}

def place(notes, doubles_frac, double_gap, seed):
    assign_patterns(seed)
    strong = np.percentile([h['score'] for h in notes], 100 * (1 - doubles_frac))
    out = []
    g = 0; k = 0; pi = 0; prev_level = phrases[0]['level']
    for idx, h in enumerate(notes):
        new_phrase = False
        while pi < len(phrases) - 1 and h['t'] >= phrases[pi]['t1']:
            pi += 1; new_phrase = True
        if new_phrase:
            k = 0
            if phrases[pi]['level'] != prev_level: g = 0       # section change -> restart from the outside
            prev_level = phrases[pi]['level']
        ph = phrases[pi]
        gp = h['t'] - notes[idx - 1]['t'] if idx else 9
        gn = notes[idx + 1]['t'] - h['t'] if idx + 1 < len(notes) else 9
        is_double = h['score'] >= strong and 'low' in h['bands'] and min(gp, gn) >= double_gap
        x, yy = note_position(ph['pat'], ph['pr'], g, k)
        if is_double:
            ax = max(0.55, abs(x)); ay = float(np.clip(yy * 0.8 + BAND_Y[h['band']], -0.8, 0.8))
            for sd in (-1, 1):
                out.append(dict(t=round(h['t'], 4), x=round(sd * ax, 3), y=round(ay, 3), s=round(h['score'], 2), b=h['band'][0], d=1, p=ph['pat']))
        else:
            yy = float(np.clip(yy + BAND_Y[h['band']], -0.85, 0.85))
            out.append(dict(t=round(h['t'], 4), x=round(float(x), 3), y=round(float(yy), 3), s=round(h['score'], 2), b=h['band'][0], d=0, p=ph['pat']))
        g += 1; k += 1
    return out

exec(tail.split("facile = place")[0])

facile = place(select(0.36, 200, 2.6), 0.05, 0.45, 11)
difficile = place(select(0.18, 380, 1.8), 0.12, 0.30, 23)
report('facile', facile); report('difficile', difficile)
data = dict(title='Dubstep instrumental', bpm=round(tempo, 2), duration=round(dur, 3), beats=[round(b, 4) for b in beats],
            approach={'facile': 1.25, 'difficile': 0.95},
            charts={'facile': [{k: v for k, v in nn.items() if k != 'p'} for nn in facile],
                    'difficile': [{k: v for k, v in nn.items() if k != 'p'} for nn in difficile]})
try: lib = json.load(open('site/songs.json'))
except FileNotFoundError: lib = {"version": 3, "songs": []}
entry = {"id": "dubstep-instrumental", "title": data["title"], "audio": "song.mp3", "bpm": data["bpm"], "duration": data["duration"], "beats": data["beats"],
         "difficulties": [{"id": k, "label": k.capitalize(), "approach": data["approach"][k], "notes": data["charts"][k]} for k in ("facile", "difficile")]}
lib["songs"] = [x for x in lib["songs"] if x["id"] != entry["id"]] + [entry]
json.dump(lib, open('/tmp/songs_v5_raw.json', 'w'), separators=(',', ':'))
print('written /tmp/songs_v5_raw.json')
import subprocess, sys
subprocess.run([sys.executable, 'occl_fix.py', '/tmp/songs_v5_raw.json', 'site/songs.json'], check=True)
print('occlusion post-pass done -> site/songs.json')
