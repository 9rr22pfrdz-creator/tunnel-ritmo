"""Tunnel del Ritmo v7 chart library.
- analyze(): multi-band onsets (the song's real audible hits), beat grid  (same method as v2-v6)
- geometry that mirrors game.js v7 (hit plane z=-6, spawn z=-150, notes x1.42, 2 columns x=+-0.72)
- chains (linked notes): runs of 2-4 quick real hits, laid out in screen space by the game:
    link k sits at head + k*CHAIN_STEP*ns along the arrow direction (angle 'ca', screen degrees, y down)
- screen-space occlusion check (a later note hidden behind an earlier, nearer note), both orientations
- occlusion-aware placement: alternate columns, outside-in height sweep, greedy height choice
"""
import json, math, numpy as np

# ---------------- geometry (keep in sync with site/game.js) ----------------
CAM_D, HIT_Z, SPAWN_Z, EXPO = 22.0, -6.0, -150.0, 1.45
NOTE_SCALE = 1.42
LAT = (CAM_D - HIT_Z) / CAM_D
CHAIN_STEP = 0.8          # link spacing in note sizes (they overlap ~20%: each one peeks out from behind the previous)
COL_X = 0.72
LATE_GOOD = 0.25
ORIENTS = [(844, 390), (390, 844)]

def layout(W, H):
    top, bottom, left, right = 64, H - 18, W * 0.04, W * 0.96
    rw, rh = right - left, bottom - top
    ns = max(60, min(115, min(rw, rh) * 0.2)) * NOTE_SCALE
    return dict(W=W, H=H, ns=ns, cx=(left + right) / 2, cy=(top + bottom) / 2,
                hx=rw / 2 - ns * 0.62, hy=rh / 2 - ns * 0.62, top=top, bottom=bottom)
LAYOUTS = [layout(*o) for o in ORIENTS]

def note_z(ttl, approach):
    ttl = np.asarray(ttl, dtype=float)
    u = np.clip(ttl, 0, None) / approach
    return np.where(ttl <= 0, HIT_Z - ttl * 25, HIT_Z + (SPAWN_Z - HIT_Z) * np.power(u, EXPO))

def chain_dir(ang_deg, L):
    """unit step direction on screen for a path angle (deg, screen coords, y down). In tall screens the
    horizontal part is compressed (x *= hx/hy) so the same chain shape fits portrait and landscape."""
    ax = min(1.0, L['hx'] / L['hy'])
    a = math.radians(ang_deg); vx, vy = math.cos(a) * ax, math.sin(a)
    m = math.hypot(vx, vy) or 1.0
    return vx / m, vy / m

def hit_pos(n, L):
    """screen position (px) of note n when it is on the hit plane. Chain links follow a (possibly curved)
    path from the head: step k turns by cc degrees, starting at angle ca."""
    sx = L['cx'] + n['x'] / 0.85 * L['hx']; sy = L['cy'] - n['y'] / 0.85 * L['hy']
    ci = n.get('ci', 0)
    if ci:
        st = CHAIN_STEP * L['ns']
        for k in range(1, ci + 1):
            vx, vy = chain_dir(n['ca'] + n.get('cc', 0) * (k - 1), L)
            sx += vx * st; sy += vy * st
    return sx, sy

# ---------------- occlusion ----------------
THR = 0.25          # a note counts as hidden if >25% of it is covered by a nearer note while approaching
BOX = 0.92          # rounded boxes cover a bit less than their bounding square

def pair_overlap(a, b, approach, L, pa=None, pb=None):
    """max fraction of the LATER note b covered by the EARLIER note a while both are on screen"""
    if b['t'] - a['t'] < 1e-6: return 0.0
    if a.get('c') is not None and a.get('c') == b.get('c'): return 0.0    # links of one chain overlap by design
    t0 = b['t'] - approach; t1 = a['t'] + 0.10
    if t1 <= t0: return 0.0
    T = np.arange(t0, t1, 0.02)
    za, zb = note_z(a['t'] - T, approach), note_z(b['t'] - T, approach)
    ka, kb = LAT * CAM_D / (CAM_D - za), LAT * CAM_D / (CAM_D - zb)
    ax, ay = pa or hit_pos(a, L); bx, by = pb or hit_pos(b, L)
    W2, H2 = L['W'] / 2, L['H'] / 2
    pax, pay = W2 + (ax - W2) * ka, H2 + (ay - H2) * ka
    pbx, pby = W2 + (bx - W2) * kb, H2 + (by - H2) * kb
    ha, hb = L['ns'] * ka / 2 * BOX, L['ns'] * kb / 2 * BOX
    ox = np.clip(ha + hb - np.abs(pax - pbx), 0, None); oy = np.clip(ha + hb - np.abs(pay - pby), 0, None)
    ox = np.minimum(ox, 2 * hb); oy = np.minimum(oy, 2 * hb)
    f = ox * oy / (2 * hb) ** 2
    f = np.where(za > zb, f, 0)
    return float(f.max()) if len(f) else 0.0

def analyse(notes, approach, look=10):
    """returns per orientation: number of hidden notes, list of (j, i, frac)"""
    notes = sorted(notes, key=lambda n: (n['t'], n['x']))
    out = []
    for L in LAYOUTS:
        P = [hit_pos(n, L) for n in notes]
        hid = []
        for j in range(len(notes)):
            worst = (0, None)
            for i in range(j - 1, max(-1, j - look), -1):
                if notes[j]['t'] - notes[i]['t'] > approach + 0.3: break
                f = pair_overlap(notes[i], notes[j], approach, L, P[i], P[j])
                if f > worst[0]: worst = (f, i)
            if worst[0] > THR: hid.append((j, worst[1], round(worst[0], 2)))
        out.append(hid)
    return notes, out

def occl_stats(notes, approach):
    _, h = analyse(notes, approach)
    return {'landscape': len(h[0]), 'portrait': len(h[1])}

# ---------------- audio analysis (same method as gen_charts2: v2-v6) ----------------
def analyze(path):
    import librosa
    SR, HOP = 22050, 128
    y, sr = librosa.load(path, sr=SR, mono=True)
    dur = len(y) / sr; fps = sr / HOP
    ftime = lambda f: librosa.frames_to_time(f, sr=sr, hop_length=HOP)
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
    n = min(min(len(v) for v in env.values()), len(broad))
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
            events.append(dict(t=float(ftime(p)), band=b, s=float(e[p] - 0.5 * loc) * WEIGHT[b]))
    events.sort(key=lambda d: d['t'])
    hits = []
    for ev in events:
        if hits and ev['t'] - hits[-1]['t0'] < 0.035: hits[-1]['all'].append(ev)
        else: hits.append(dict(t0=ev['t'], all=[ev]))
    H = []
    for h in hits:
        ev = sorted(h['all'], key=lambda d: -d['s'])
        H.append(dict(t=ev[0]['t'], band=ev[0]['band'], bands=sorted({e['band'] for e in ev}),
                      s=ev[0]['s'] + 0.3 * sum(e['s'] for e in ev[1:])))
    bt = ftime(peaks(broad, 0.02))
    for h in H:
        d = bt - h['t']; m = (d >= -0.040) & (d <= 0.010)
        if m.any(): h['t'] = float(bt[m][np.argmin(np.abs(d[m]))])
    H.sort(key=lambda h: h['t'])
    # drop accidental duplicates created by snapping
    HH = []
    for h in H:
        if HH and h['t'] - HH[-1]['t'] < 0.03:
            if h['s'] > HH[-1]['s']: HH[-1] = h
        else: HH.append(h)
    H = HH
    tempo, beats = librosa.beat.beat_track(onset_envelope=broad, sr=sr, hop_length=HOP, units='time')
    tempo = float(np.atleast_1d(tempo)[0])
    grid = np.sort(np.concatenate([beats, (beats[:-1] + beats[1:]) / 2]))
    for h in H:
        h['score'] = h['s'] * (1.06 if len(grid) and np.min(np.abs(grid - h['t'])) < 0.025 else 1.0)
    strong_t = bt[broad[peaks(broad, 0.02)] > np.percentile(broad[peaks(broad, 0.02)], 30)]
    band_pk = np.sort(np.concatenate([ftime(peaks(env[b], 0.07)) for b in BANDS]))
    return dict(H=H, dur=dur, tempo=tempo, beats=[float(b) for b in beats], grid=grid, strong_t=strong_t, band_pk=band_pk)

# ---------------- note selection ----------------
def select(A, min_gap, target, fill_gap, exclude=()):
    H, dur = A['H'], A['dur']
    def free(t): return all(not (a - min_gap < t < b + min_gap) for a, b in exclude)
    cand = sorted([h for h in H if free(h['t'])], key=lambda h: -h['score'])
    chosen, times = [], []
    for h in cand:
        if len(chosen) >= target: break
        if times and np.min(np.abs(np.array(times) - h['t'])) < min_gap - 1e-4: continue
        chosen.append(h); times.append(h['t'])
    chosen.sort(key=lambda h: h['t'])
    thr = np.percentile([h['score'] for h in H], 60)
    out = list(chosen)
    for a, b in zip([None] + chosen, chosen + [None]):
        ta = a['t'] if a else 0.3; tb = b['t'] if b else dur - 0.3
        if tb - ta > fill_gap:
            mids = [h for h in H if ta + min_gap < h['t'] < tb - min_gap and h['score'] > thr and free(h['t'])]
            if mids: out.append(max(mids, key=lambda h: h['score']))
    return sorted(out, key=lambda h: h['t'])

# ---------------- chains: runs of quick real hits ----------------
def find_runs(A, cn_min, cn_max, gmin, gmax, smin_pct, lenw=0.12):
    H = A['H']; S = np.array([h['score'] for h in H]); smin = np.percentile(S, smin_pct)
    runs = []
    for i in range(len(H)):
        if H[i]['score'] < smin: continue
        run = [i]
        while len(run) < cn_max and run[-1] + 1 < len(H):
            j = run[-1] + 1; g = H[j]['t'] - H[run[-1]]['t']
            if not (gmin <= g <= gmax) or H[j]['score'] < smin: break
            run.append(j)
        if len(run) >= cn_min:
            # the run must stand out: no extra real hit squeezed right before the head
            gaps = np.diff([H[k]['t'] for k in run])
            if gaps.max() / gaps.min() > 1.7: continue
            for L in range(cn_min, len(run) + 1):
                r = run[:L]
                q = float(np.mean([H[k]['score'] for k in r])) * (1 + lenw * (L - 2))
                runs.append(dict(idx=r, t0=H[r[0]]['t'], t1=H[r[-1]]['t'], q=q))
    return runs

def pick_chains(A, runs, count, spacing, energy_pref=None):
    runs = sorted(runs, key=lambda r: -r['q'])
    out = []
    for r in runs:
        if len(out) >= count: break
        if any(not (r['t1'] + spacing < o['t0'] or r['t0'] > o['t1'] + spacing) for o in out): continue
        if r['t0'] < 1.5 or r['t1'] > A['dur'] - 1.0: continue
        out.append(r)
    return sorted(out, key=lambda r: r['t0'])

# ---------------- placement ----------------
YC = [round(-0.85 + 0.05 * i, 2) for i in range(35)]
CYCLE, ROUT, RIN = 28, 0.85, 0.05

def group_cost(cands, prev, approach):
    c = 0.0
    for L in LAYOUTS:
        for n in cands:
            pn = hit_pos(n, L)
            for p in prev:
                if p['t'] >= n['t'] - 1e-6 and p['t'] <= n['t'] + 1e-6: continue
                a, b = (p, n) if p['t'] < n['t'] else (n, p)
                f = pair_overlap(a, b, approach, L)
                if f > 0.12: c += f + (2.0 if f > THR else 0)
    return c

def chain_variants(side, cn, ts, band, k):
    """candidate layouts for a chain whose head is in column `side`. Shapes: diagonal down/up, inward/outward,
    vertical, straight or curved (each step turns by cc deg). Returned in musical preference order:
    low hits descend, high hits ascend, mid hits go across; every other chain is curved (3-4 links)."""
    prefs = []
    vpref = {'low': [1, -1], 'high': [-1, 1]}.get(band, [1, -1] if k % 2 else [-1, 1])
    inout = [-side, side] if k % 3 != 2 else [side, -side]      # mostly inward, sometimes outward
    curves = [0, 28, -28] if (cn < 3 or k % 2 == 0) else [28, -28, 0]
    for vy in vpref:
        for hx in inout:
            for cc in curves:
                for tilt in (45, 30, 90):           # degrees from horizontal (90 = vertical)
                    if tilt == 90 and hx != inout[0]: continue
                    a = math.degrees(math.atan2(vy * math.sin(math.radians(tilt)), hx * math.cos(math.radians(tilt))))
                    # curve bends toward the horizontal middle line of the screen when possible
                    for yh in ((0.8, 0.65, 0.45, 0.25) if vy > 0 else (-0.8, -0.65, -0.45, -0.25)):
                        prefs.append([dict(t=round(t, 4), x=side * COL_X, y=yh, ca=round(a, 1), cc=cc, ci=i)
                                      for i, t in enumerate(ts)])
    return prefs

def chain_fits(ch):
    for L in LAYOUTS:
        for n in ch:
            sx, sy = hit_pos(n, L)
            if not (L['top'] + L['ns'] * 0.35 < sy < L['bottom'] - L['ns'] * 0.35): return False
            if not (L['ns'] * 0.55 < sx < L['W'] - L['ns'] * 0.55): return False
            if abs(sx - L['W'] / 2) < L['ns'] * 0.45: return False          # never at the horizontal centre
    return True

def place(groups, approach, look=10, keep_xy=False, start_side=1):
    """groups: list of dicts {kind:'s'|'d'|'c', t, ts(for chain), score, band, (x,y for keep)}
    returns flat note list"""
    placed = []        # list of lists (notes per group)
    side = start_side
    for gi, g in enumerate(groups):
        prev = [n for gg in placed[-look:] for n in gg]
        target = ROUT + (RIN - ROUT) * ((gi % CYCLE) / (CYCLE - 1))
        if g['kind'] == 'c':
            best = None
            for sd in (side, -side):
                for rank, ch in enumerate(chain_variants(sd, len(g['ts']), g['ts'], g.get('band', 'mid'), g['cid'])):
                    if not chain_fits(ch): continue
                    c = group_cost(ch, prev, approach)
                    key = (round(c, 3), (0 if sd == side else 1), rank)
                    if best is None or key < best[0]: best = (key, ch, sd)
                    if c == 0 and sd == side: break
                if best and best[0][0] == 0 and best[2] == side: break
            _, ch, sd = best
            for n in ch: n.update(c=g['cid'], cn=len(ch), s=g.get('score', 1), b=g.get('band', 'm')[0], d=0)
            placed.append(ch); side = -sd
            continue
        if keep_xy:
            ns_ = [dict(nn) for nn in g['notes']]
            placed.append(ns_); side = -(1 if ns_[-1]['x'] > 0 else -1); continue
        best = None
        for yy in YC:
            if g['kind'] == 'd':
                cand = [dict(t=round(g['t'], 4), x=-COL_X, y=yy, d=1), dict(t=round(g['t'], 4), x=COL_X, y=yy, d=1)]
            else:
                cand = [dict(t=round(g['t'], 4), x=side * COL_X, y=yy, d=0)]
            c = group_cost(cand, prev, approach)
            key = (round(c, 3), round(abs(abs(yy) - target), 3))
            if best is None or key < best[0]: best = (key, cand)
        for n in best[1]: n.update(s=round(g.get('score', 1), 2), b=g.get('band', 'mid')[0])
        placed.append(best[1]); side = -side
    return [n for gg in placed for n in gg]

def repair(notes, approach, passes=8):
    """move hidden notes (only those) to another height; chains as a whole (keep column, try layouts)"""
    for p in range(passes):
        srt, hid = analyse(notes, approach)
        bad = {}
        for h in hid:
            for j, i, f in h:
                bad[srt[j]['t']] = True
                if p % 2: bad[srt[i]['t']] = True     # odd passes: also allow moving the note in front
        if not bad: return srt, p
        groups = {}
        for n in srt: groups.setdefault(n.get('c', ('t', n['t'])), []).append(n)
        for key, g in groups.items():
            if not any(n['t'] in bad for n in g): continue
            t0, t1 = g[0]['t'], g[-1]['t']
            others = [n for n in srt if n not in g and t0 - approach - 0.4 < n['t'] < t1 + approach + 0.4]
            base = group_cost(g, others, approach)
            best = (base, None)
            if g[0].get('c') is not None:
                side = 1 if g[0]['x'] > 0 else -1
                for ch in chain_variants(side, len(g), [n['t'] for n in g], 'mid', 0):
                    if not chain_fits(ch): continue
                    c = group_cost(ch, others, approach)
                    if c < best[0] - 1e-6: best = (c, ch)
                if best[1]:
                    for n, m in zip(g, best[1]): n['y'], n['ca'], n['cc'] = m['y'], m['ca'], m['cc']
            else:
                for yy in YC:
                    cand = [dict(n, y=yy) for n in g]
                    c = group_cost(cand, others, approach)
                    if c < best[0] - 1e-6: best = (c, yy)
                if best[1] is not None:
                    for n in g: n['y'] = best[1]
        notes = srt
    return sorted(notes, key=lambda n: (n['t'], n['x'])), passes

# ---------------- report ----------------
def describe(notes, A=None):
    ts = sorted({n['t'] for n in notes})
    gaps = np.diff(ts) if len(ts) > 1 else np.array([0])
    chains = {}
    for n in notes:
        if n.get('c') is not None: chains.setdefault(n['c'], []).append(n)
    dbl = len([t for t in ts if sum(1 for n in notes if n['t'] == t and n.get('d')) == 2])
    r = dict(notes=len(notes), hit_times=len(ts), doubles=dbl, chains=len(chains),
             chain_notes=sum(len(v) for v in chains.values()),
             chain_len={k: sum(1 for v in chains.values() if len(v) == k) for k in (2, 3, 4)},
             min_gap_ms=int(round(gaps.min() * 1000)), median_gap_ms=int(round(np.median(gaps) * 1000)))
    if A is not None:
        d = np.array([np.min(np.abs(A['band_pk'] - t)) for t in ts])
        r['on_real_hit_15ms_pct'] = int(round(np.mean(d <= 0.015) * 100))
        r['hits_per_s'] = round(len(ts) / A['dur'], 2)
    return r
