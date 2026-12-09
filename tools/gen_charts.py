"""Offline beat/onset analysis -> charts for Tunnel del Ritmo."""
import json, numpy as np, librosa

SR, HOP = 22050, 256
y, sr = librosa.load('site/song.mp3', sr=SR, mono=True)
dur = len(y) / sr
oenv = librosa.onset.onset_strength(y=y, sr=sr, hop_length=HOP)
S = np.abs(librosa.stft(y, n_fft=2048, hop_length=HOP))
mel = librosa.feature.melspectrogram(S=S**2, sr=sr, n_mels=64)
lowenv = librosa.onset.onset_strength(S=librosa.power_to_db(mel[:8]), sr=sr, hop_length=HOP)
rms = librosa.feature.rms(S=S, frame_length=2048)[0]
cent = librosa.feature.spectral_centroid(S=S, sr=sr)[0]
ft = librosa.times_like(oenv, sr=sr, hop_length=HOP)
n = min(len(oenv), len(rms), len(cent), len(lowenv))
oenv, lowenv, rms, cent, ft = oenv[:n], lowenv[:n], rms[:n], cent[:n], ft[:n]
fps = sr / HOP

def at(arr, t, w=0.03):
    i0, i1 = max(0, int((t - w) * fps)), min(n, int((t + w) * fps) + 1)
    return float(arr[i0:i1].max()) if i1 > i0 else 0.0

# 1) beat tracking (librosa) for reference
tempo_bt, beats_bt = librosa.beat.beat_track(onset_envelope=oenv, sr=sr, hop_length=HOP, units='time')
tempo_bt = float(np.atleast_1d(tempo_bt)[0])

# 2) use the dynamic tracker (the recording drifts slightly 125.3 -> 126.3 BPM), fill gaps,
#    and refine each beat to the nearest onset-strength peak within +-25 ms
b = list(beats_bt)
filled = [b[0]]
for nb in b[1:]:
    med = np.median(np.diff(b))
    while nb - filled[-1] > 1.5 * med: filled.append(filled[-1] + med)
    filled.append(nb)
ref = []
for t in filled:
    i0, i1 = max(0, int((t - 0.025) * fps)), min(n, int((t + 0.025) * fps) + 1)
    ref.append(ft[i0 + int(np.argmax(oenv[i0:i1]))])
beats = np.array(ref)
P = float(np.median(np.diff(beats)))
BPM = tempo_bt
PH = float(beats[0])
# downbeat phase: which beat-of-bar carries the most kick energy
bar_scores = [sum(at(lowenv, t) for t in beats[k::4]) for k in range(4)]
DB = int(np.argmax(bar_scores))
# agreement with librosa tracker
idx = np.clip(np.round(beats * fps).astype(int), 0, n - 1)
print(f"librosa tempo {tempo_bt:.2f} BPM, {len(beats)} beats, local {60/np.diff(beats[:40]).mean():.1f}->{60/np.diff(beats[-40:]).mean():.1f} BPM, downbeat k={DB}")
print(f"onset strength at beats {oenv[idx].mean():.2f} vs at offbeats {oenv[np.clip(idx+int(P/2*fps),0,n-1)].mean():.2f} vs mean {oenv.mean():.2f}")

# 3) features per grid slot (8th notes)
def norm(a):
    lo, hi = np.percentile(a, 5), np.percentile(a, 97)
    return np.clip((a - lo) / (hi - lo + 1e-9), 0, 1)
rms_s = np.convolve(rms, np.ones(int(fps * P * 2)) / int(fps * P * 2), 'same')   # ~2-beat energy
energy = norm(rms_s)
onorm = norm(oenv)
logc = norm(np.log(cent + 1))
def feat(arr, t, w=0.04): return at(arr, t, w)
def mean_around(arr, t, w):
    i0, i1 = max(0, int((t - w) * fps)), min(n, int((t + w) * fps) + 1); return float(arr[i0:i1].mean())

slots = []
for i, b in enumerate(beats):
    for half in (0, 1):
        t = b + half * ((beats[i+1]-b) if i+1 < len(beats) else P) / 2
        if t > dur - 0.5: continue
        slots.append(dict(t=t, beat=i, half=half, bib=(i - DB) % 4,
                          e=mean_around(energy, t, 0.05), o=feat(onorm, t), low=feat(lowenv, t),
                          c=mean_around(logc, t, P / 2)))
lown = np.percentile([s['low'] for s in slots], 90)
for s in slots: s['low'] = min(1, s['low'] / (lown + 1e-9))

OFF_TH = float(np.percentile([s['o'] for s in slots if s['half']], 62))
print('offbeat onset threshold', round(OFF_TH,3))
def pick(level):
    out = []
    for s in slots:
        e, o, bib, half = s['e'], s['o'], s['bib'], s['half']
        if s['t'] < PH + 0.01: continue
        strong = max(o, s['low'])
        if level == 'facile':
            if half: continue
            if e < 0.18:   keep = bib == 0 and strong > 0.25           # quiet: one per bar
            elif e < 0.45: keep = bib in (0, 2) and strong > 0.2       # medium: half notes
            else:          keep = (bib in (0, 2) and strong > 0.15) or (strong > 0.65)  # loud: up to every beat
        else:
            if not half:
                if e < 0.15: keep = bib in (0, 2) and strong > 0.2
                else:        keep = strong > 0.18 or bib in (0, 2)
            else:
                keep = e > 0.35 and o > OFF_TH                           # offbeats only where dense & strong
        if keep: out.append(s)
    # minimum gap (playability)
    mg = P * (0.95 if level == 'facile' else 0.49)
    res = []
    for s in out:
        if res and s['t'] - res[-1]['t'] < mg - 1e-3: continue
        res.append(s)
    return res

# 4) positions: centroid (brightness) -> angle, intensity -> radius, with flow constraints
def place(notes, speed, seed):
    rng = np.random.default_rng(seed)
    x, y0 = 0.0, -0.3
    ang_off = 0.0
    out = []
    prev_t = None
    for k, s in enumerate(notes):
        intensity = 0.55 * s['e'] + 0.45 * max(s['o'], s['low'])
        r = 0.12 + 0.68 * intensity                         # quiet -> centre, loud -> rim
        if k % 8 == 0: ang_off += rng.uniform(-0.9, 0.9)       # slow phrase-level drift
        a = -np.pi / 2 + (s['c'] - 0.5) * 2.4 * np.pi + ang_off  # dark=bottom-ish, bright=rotates around
        tx, ty = r * np.cos(a), r * np.sin(a)
        if prev_t is not None:
            dt = s['t'] - prev_t
            maxd = min(0.9, speed * dt)
            dx, dy = tx - x, ty - y0
            d = np.hypot(dx, dy)
            if d > maxd: tx, ty = x + dx / d * maxd, y0 + dy / d * maxd
            elif d < 0.12 and dt > 0.3:                       # avoid static repetition
                aa = np.arctan2(y0, x) + (0.5 if k % 2 else -0.5)
                tx, ty = x + 0.2 * np.cos(aa + np.pi/2), y0 + 0.2 * np.sin(aa + np.pi/2)
        rr = np.hypot(tx, ty)
        if rr > 0.8: tx, ty = tx / rr * 0.8, ty / rr * 0.8
        x, y0, prev_t = tx, ty, s['t']
        out.append(dict(t=round(s['t'], 4), x=round(float(tx), 3), y=round(float(ty), 3),
                        p=round(float(intensity), 2)))
    return out

charts = {}
for level, speed, seed in (('facile', 1.1, 3), ('difficile', 1.5, 7)):
    notes = place(pick(level), speed, seed)
    charts[level] = notes
    ts = np.array([nn['t'] for nn in notes]); gaps = np.diff(ts)
    on_beat = np.mean([np.min(np.abs(beats - t)) < 0.01 for t in ts]) * 100
    steps = [np.hypot(notes[i+1]['x']-notes[i]['x'], notes[i+1]['y']-notes[i]['y']) / gaps[i] for i in range(len(gaps))]
    print(f"{level}: {len(notes)} notes, {len(notes)/len(beats):.2f}/beat, median gap {np.median(gaps)*1000:.0f}ms, min gap {gaps.min()*1000:.0f}ms, "
          f"on beats {on_beat:.0f}% (rest on 8th offbeats), max move speed {max(steps):.2f} r/s")

data = dict(title='Dubstep instrumental', bpm=round(BPM, 3), offset=round(PH, 4), duration=round(dur, 3),
            beatsPerBar=4, downbeat=DB, beats=[round(b, 4) for b in beats], charts=charts)
json.dump(data, open('site/charts.json', 'w'), separators=(',', ':'))
print('written site/charts.json')
