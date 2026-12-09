"""Measure occlusion: a later (farther) note hidden behind an earlier (nearer) note while the later one is still approaching.
Screen model = same layout math as game.js. Orientation: landscape 844x390 or portrait 390x844."""
import json, sys, numpy as np
CAM_D, SPAWN_Z, HIT_Z = 22, -75, -6
SIZE = 1.28   # v6: notes +28%
LATE_GOOD = 0.25

def layout(portrait=False):
    W, H = (390, 844) if portrait else (844, 390)
    top, bottom, left, right = 64, H - 18, W * 0.04, W * 0.96
    ns = max(60, min(115, min(right - left, bottom - top) * 0.2)) * SIZE
    return dict(W=W, H=H, ns=ns, cx=(left + right) / 2, cy=(top + bottom) / 2,
                hx=(right - left) / 2 - ns * 0.62, hy=(bottom - top) / 2 - ns * 0.62)

def note_z(ttl, approach):
    return np.where(ttl <= 0, HIT_Z - ttl * 25, HIT_Z + (SPAWN_Z - HIT_Z) * np.power(np.clip(ttl, 0, None) / approach, 1.45))

def analyse(notes, approach, portrait=False, thr=0.25):
    L = layout(portrait)
    notes = sorted(notes, key=lambda n: n['t'])
    t = np.array([n['t'] for n in notes])
    P = np.array([(L['cx'] + n['x'] / 0.85 * L['hx'], L['cy'] - n['y'] / 0.85 * L['hy']) for n in notes])
    LAT = (CAM_D - HIT_Z) / CAM_D
    hidden = set(); worst = np.zeros(len(notes))
    for j in range(1, len(notes)):
        for i in range(j - 1, max(-1, j - 6), -1):
            if t[j] == t[i]: continue
            if t[j] - t[i] > approach + 0.3: break
            for T in np.arange(t[j] - approach, t[j], 0.03):
                if T < t[i] - approach or T > t[i] + LATE_GOOD: continue
                za, zb = note_z(t[i] - T, approach), note_z(t[j] - T, approach)
                if za <= zb: continue
                ka, kb = LAT * CAM_D / (CAM_D - za), LAT * CAM_D / (CAM_D - zb)
                pa = (L['cx'] + (P[i][0] - L['cx']) * ka, L['cy'] + (P[i][1] - L['cy']) * ka)
                pb = (L['cx'] + (P[j][0] - L['cx']) * kb, L['cy'] + (P[j][1] - L['cy']) * kb)
                ha, hb = L['ns'] * ka / 2, L['ns'] * kb / 2
                ox = max(0, ha + hb - abs(pa[0] - pb[0])); oy = max(0, ha + hb - abs(pa[1] - pb[1]))
                worst[j] = max(worst[j], ox * oy / (2 * hb) ** 2)
            if worst[j] > thr: hidden.add(j); break
    r = np.hypot([n['x'] for n in notes], [n['y'] for n in notes])
    out_seq = in_seq = 0
    for i in range(len(notes) - 1):
        if t[i + 1] - t[i] > 1.0 or t[i + 1] == t[i]: continue
        if r[i + 1] - r[i] > 0.15: out_seq += 1
        elif r[i] - r[i + 1] > 0.15: in_seq += 1
    return dict(notes=len(notes), hidden=len(hidden), hidden_pct=round(100 * len(hidden) / len(notes), 1),
                outward_steps=out_seq, inward_steps=in_seq)

if __name__ == '__main__':
    lib = json.load(open(sys.argv[1]))
    for d in lib['songs'][0]['difficulties']:
        for portrait in (False, True):
            print(sys.argv[1], d['id'], 'portrait' if portrait else 'landscape', analyse(d['notes'], d.get('approach', 1.1), portrait))
