"""Tunnel del Ritmo v2 - charts from the song's audible hits (multi-band onsets), placed in patterns.
Usage: python gen_charts2.py   (reads site/song.mp3, writes site/charts.json)"""
import json, numpy as np, librosa

SR, HOP = 22050, 128
y, sr = librosa.load('site/song.mp3', sr=SR, mono=True)
dur = len(y) / sr
fps = sr / HOP
ftime = lambda f: librosa.frames_to_time(f, sr=sr, hop_length=HOP)

# ---------- multi-band onset envelopes ----------
mel = librosa.feature.melspectrogram(y=y, sr=sr, n_fft=1024, hop_length=HOP, n_mels=96, fmax=sr / 2)
mdb = librosa.power_to_db(mel, ref=np.max)
mf = librosa.mel_frequencies(n_mels=96, fmax=sr / 2)
BANDS = {'low': mf < 160, 'mid': (mf >= 160) & (mf < 2500), 'high': mf >= 2500}
WEIGHT = {'low': 1.25, 'mid': 1.0, 'high': 0.6}
env = {}
for b, m in BANDS.items():
    e = librosa.onset.onset_strength(S=mdb[m], sr=sr, hop_length=HOP, lag=1, max_size=1)
    env[b] = e / (np.percentile(e, 99.5) + 1e-9)
broad = librosa.onset.onset_strength(S=mdb, sr=sr, hop_length=HOP)
broad = broad / (np.percentile(broad, 99.5) + 1e-9)
n = min(len(v) for v in env.values()); n = min(n, len(broad))
for b in env: env[b] = env[b][:n]
broad = broad[:n]

def peaks(e, delta):
    w = lambda s: max(1, int(s * fps))
    return librosa.util.peak_pick(e, pre_max=w(.03), post_max=w(.03), pre_avg=w(.10), post_avg=w(.10), delta=delta, wait=w(.05))

events = []
for b in BANDS:
    e = env[b]
    for p in peaks(e, 0.07):
        loc = e[max(0, p - int(.1 * fps)):p].mean() if p > 0 else 0
        events.append(dict(t=float(ftime(p)), f=int(p), band=b, s=float(e[p] - 0.5 * loc) * WEIGHT[b]))
events.sort(key=lambda d: d['t'])
# merge bands hitting together (within 35 ms) into one audible hit
hits = []
for ev in events:
    if hits and ev['t'] - hits[-1]['t0'] < 0.035:
        h = hits[-1]; h['all'].append(ev)
    else:
        hits.append(dict(t0=ev['t'], all=[ev]))
H = []
for h in hits:
    ev = sorted(h['all'], key=lambda d: -d['s'])
    top = ev[0]
    H.append(dict(t=top['t'], f=top['f'], band=top['band'], bands=sorted({e['band'] for e in ev}),
                  s=top['s'] + 0.3 * sum(e['s'] for e in ev[1:])))
# align every hit to the attack: band flux peaks (esp. low band) lag the broadband transient by ~6-23 ms,
# so snap to the nearest broadband onset peak in [-40, +10] ms when there is one
_bpk = peaks(broad, 0.02)
_bt = ftime(_bpk)
for h in H:
    d = _bt - h['t']; m = (d >= -0.040) & (d <= 0.010)
    if m.any(): h['t'] = float(_bt[m][np.argmin(np.abs(d[m]))]); h['snapped'] = True
print(f"snapped to broadband attack: {np.mean([h.get('snapped', False) for h in H])*100:.0f}% of hits")
print(f"onsets: low {sum(e['band']=='low' for e in events)}, mid {sum(e['band']=='mid' for e in events)}, "
      f"high {sum(e['band']=='high' for e in events)} -> {len(H)} merged audible hits")

# ---------- beat grid (weak tie-breaker + phrases only) ----------
tempo, beats = librosa.beat.beat_track(onset_envelope=broad, sr=sr, hop_length=HOP, units='time')
tempo = float(np.atleast_1d(tempo)[0])
grid = np.sort(np.concatenate([beats, (beats[:-1] + beats[1:]) / 2]))
for h in H:
    h['score'] = h['s'] * (1.06 if np.min(np.abs(grid - h['t'])) < 0.025 else 1.0)
lowb = env['low']
bar_scores = [sum(lowb[int(t * fps)] for t in beats[k::4] if int(t * fps) < n) for k in range(4)]
DB = int(np.argmax(bar_scores))
phr_starts = list(beats[DB::8])   # 2-bar phrases
if phr_starts[0] > 0.5: phr_starts = [0.0] + phr_starts
phr_starts.append(dur + 1)

# phrase features: timbre (MFCC) + energy -> section level + repetition
mfcc = librosa.feature.mfcc(S=mdb, n_mfcc=13)[:, :n]
rms = librosa.feature.rms(y=y, frame_length=1024, hop_length=HOP)[0][:n]
mz = (mfcc - mfcc.mean(1, keepdims=True)) / (mfcc.std(1, keepdims=True) + 1e-9)
phrases = []
for i in range(len(phr_starts) - 1):
    a, b = int(phr_starts[i] * fps), min(n, int(phr_starts[i + 1] * fps))
    if b <= a: continue
    phrases.append(dict(t0=phr_starts[i], t1=phr_starts[i + 1], v=mz[:, a:b].mean(1), e=float(rms[a:b].mean())))
E = np.array([p['e'] for p in phrases]); lo, hi = np.percentile(E, 15), np.percentile(E, 90)
for p in phrases:
    en = (p['e'] - lo) / (hi - lo + 1e-9)
    p['level'] = 0 if en < 0.35 else (1 if en < 0.75 else 2)

# ---------- note selection ----------
def select(min_gap, target, fill_gap):
    cand = sorted(H, key=lambda h: -h['score'])
    chosen, times = [], []
    for h in cand:
        if len(chosen) >= target: break
        if times and np.min(np.abs(np.array(times) - h['t'])) < min_gap - 1e-4: continue
        chosen.append(h); times.append(h['t'])
    chosen.sort(key=lambda h: h['t'])
    # don't leave long holes where the song still has clear hits
    thr = np.percentile([h['score'] for h in H], 60)
    out = list(chosen)
    for a, b in zip([None] + chosen, chosen + [None]):
        ta = a['t'] if a else 0.3; tb = b['t'] if b else dur - 0.3
        if tb - ta > fill_gap:
            mids = [h for h in H if ta + min_gap < h['t'] < tb - min_gap and h['score'] > thr]
            if mids: out.append(max(mids, key=lambda h: h['score']))
    return sorted(out, key=lambda h: h['t'])

# ---------- patterns ----------
def P_zigzag(k, n, pr):   return (pr['side'] * (0.65 if k % 2 == 0 else -0.65), -0.6 + 1.2 * ((k % 4) / 3))
def P_stairs(k, n, pr):   u = (k % 6) / 5; return (pr['side'] * (-0.75 + 1.5 * u), pr['dir'] * (-0.65 + 1.3 * u))
def P_arc(k, n, pr):      a = np.pi * ((k % 7) / 6); return (-pr['side'] * 0.75 * np.cos(a), 0.7 * np.sin(a) - 0.25)
def P_circle(k, n, pr):   a = pr['dir'] * 2 * np.pi * k / 8 + np.pi / 2; return (0.68 * np.cos(a), 0.6 * np.sin(a))
def P_alternate(k, n, pr):
    side = pr['side'] * (1 if k % 2 == 0 else -1); return (side * (0.55 + 0.15 * ((k // 2) % 2)), [-0.45, 0.1, 0.55, 0.1][(k // 2) % 4])
def P_burst(k, n, pr):
    side = pr['side'] * (1 if k % 2 == 0 else -1); return (side * (0.55 + 0.12 * np.sin(k * 1.7)), 0.3 * np.sin(k * 2.3) - 0.1)
def P_mirrorwalk(k, n, pr):
    side = 1 if k % 2 == 0 else -1; return (side * 0.6, 0.6 - 1.2 * ((k // 2) % 4) / 3)
PATTERNS = {'zigzag': P_zigzag, 'stairs': P_stairs, 'arc': P_arc, 'circle': P_circle,
            'alternate': P_alternate, 'burst': P_burst, 'mirrorwalk': P_mirrorwalk}
POOL = {0: ['stairs', 'arc', 'zigzag', 'stairs'], 1: ['zigzag', 'alternate', 'arc', 'mirrorwalk', 'stairs'],
        2: ['burst', 'alternate', 'circle', 'zigzag']}
BAND_Y = {'low': -0.18, 'mid': 0.0, 'high': 0.2}

def assign_patterns(seed):
    rng = np.random.default_rng(seed)
    prev = None
    for i, p in enumerate(phrases):
        p['pat'] = None
        for j in range(i):   # musical repeat -> same pattern
            q = phrases[j]
            sim = float(np.dot(p['v'], q['v']) / (np.linalg.norm(p['v']) * np.linalg.norm(q['v']) + 1e-9))
            if sim > 0.93 and q['level'] == p['level'] and q.get('orig', True):
                p['pat'], p['pr'], p['orig'], p['rep'] = q['pat'], q['pr'], False, j; break
        if p['pat'] is None:
            opts = [x for x in POOL[p['level']] if x != prev] or POOL[p['level']]
            p['pat'] = opts[rng.integers(len(opts))]
            p['pr'] = dict(side=int(rng.choice([-1, 1])), dir=int(rng.choice([-1, 1])))
            p['orig'] = True
        prev = p['pat']

def place(notes, doubles_frac, double_gap, seed):
    assign_patterns(seed)
    out = []
    strong = np.percentile([h['score'] for h in notes], 100 * (1 - doubles_frac))
    pi = 0; k = 0
    last_side = {}
    prev = None
    for idx, h in enumerate(notes):
        while pi < len(phrases) - 1 and h['t'] >= phrases[pi]['t1']: pi += 1; k = 0
        ph = phrases[pi]
        gp = h['t'] - notes[idx - 1]['t'] if idx else 9
        gn = notes[idx + 1]['t'] - h['t'] if idx + 1 < len(notes) else 9
        is_double = h['score'] >= strong and 'low' in h['bands'] and min(gp, gn) >= double_gap
        yb = BAND_Y[h['band']]
        if is_double:
            yy = float(np.clip((-0.35 if h['band'] == 'low' else 0.2) + 0.25 * np.sin(idx), -0.8, 0.8))
            xx = 0.6 + 0.1 * np.cos(idx)
            for sd in (-1, 1):
                out.append(dict(t=round(h['t'], 4), x=round(sd * xx, 3), y=round(yy, 3), s=round(h['score'], 2), b=h['band'][0], d=1, p=ph['pat']))
                last_side[sd] = (sd * xx, yy, h['t'])
            prev = None; k += 1; continue
        x, yy = PATTERNS[ph['pat']](k, 0, ph['pr'])
        yy = float(np.clip(yy + yb, -0.85, 0.85))
        # fast streams alternate hands
        if prev is not None and gp < 0.28 and np.sign(x) == np.sign(prev[0]):
            x = -np.sign(prev[0]) * max(abs(x), 0.4)
        sd = 1 if x >= 0 else -1
        if sd in last_side:   # same hand: limit travel per time gap
            lx, ly, lt = last_side[sd]
            maxd = 0.35 + 2.4 * (h['t'] - lt)
            d = np.hypot(x - lx, yy - ly)
            if d > maxd: x, yy = lx + (x - lx) * maxd / d, ly + (yy - ly) * maxd / d
        out.append(dict(t=round(h['t'], 4), x=round(float(x), 3), y=round(float(yy), 3), s=round(h['score'], 2), b=h['band'][0], d=0, p=ph['pat']))
        last_side[sd] = (x, yy, h['t']); prev = (x, yy); k += 1
    return out

# ---------- verification ----------
bpk = peaks(broad, 0.02)
strong_b = bpk[broad[bpk] > np.percentile(broad[bpk], 30)]
strong_t = ftime(strong_b)
band_pk = {b: ftime(peaks(env[b], 0.07)) for b in BANDS}
def report(name, notes):
    ts = np.array(sorted({nn['t'] for nn in notes}))
    gaps = np.diff(ts)
    d_broad = np.array([np.min(np.abs(strong_t - t)) for t in ts])
    d_any = np.array([min(np.min(np.abs(band_pk[b] - t)) for b in BANDS) for t in ts])
    d_grid = np.array([np.min(np.abs(grid - t)) for t in ts])
    dbl = sum(nn['d'] for nn in notes) // 2
    print(f"{name}: {len(notes)} notes ({len(ts)} hit times, {dbl} doubles), {len(ts)/dur:.2f} hits/s, "
          f"min gap {gaps.min()*1000:.0f} ms, median gap {np.median(gaps)*1000:.0f} ms | "
          f"within 15 ms of a strong broadband onset: {np.mean(d_broad<=0.015)*100:.0f}%, of a band transient peak: {np.mean(d_any<=0.015)*100:.0f}% | "
          f"off the 8th-note grid (>30 ms): {np.mean(d_grid>0.03)*100:.0f}%")
    from collections import Counter
    print('   patterns:', dict(Counter(nn['p'] for nn in notes)), ' bands:', dict(Counter(nn['b'] for nn in notes)))

facile = place(select(0.36, 200, 2.6), 0.05, 0.45, 11)
difficile = place(select(0.18, 380, 1.8), 0.12, 0.30, 23)
print(f"tempo ~{tempo:.1f} BPM (grid used only as tie-breaker), {len(phrases)} phrases, levels {[p['level'] for p in phrases]}")
print('repeats:', sum(1 for p in phrases if not p.get('orig', True)))
report('facile', facile); report('difficile', difficile)
data = dict(title='Dubstep instrumental', bpm=round(tempo, 2), duration=round(dur, 3), beats=[round(b, 4) for b in beats],
            approach={'facile': 1.25, 'difficile': 0.95},
            charts={'facile': [{k: v for k, v in nn.items() if k != 'p'} for nn in facile],
                    'difficile': [{k: v for k, v in nn.items() if k != 'p'} for nn in difficile]})
# Merge into songs.json (data-driven song list: one entry per song, one entry per difficulty,
# so new tracks and a "Medio" level are just extra entries). Keeps other songs already listed.
try: lib = json.load(open('site/songs.json'))
except FileNotFoundError: lib = {"version": 3, "songs": []}
entry = {"id": "dubstep-instrumental", "title": data["title"], "audio": "song.mp3", "bpm": data["bpm"], "duration": data["duration"], "beats": data["beats"],
         "difficulties": [{"id": k, "label": k.capitalize(), "approach": data["approach"][k], "notes": data["charts"][k]} for k in ("facile", "difficile")]}
lib["songs"] = [x for x in lib["songs"] if x["id"] != entry["id"]] + [entry]
json.dump(lib, open('site/songs.json', 'w'), separators=(',', ':'))
print('written site/songs.json')
