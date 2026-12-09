"""v5 post-pass: reduce occlusion by locally moving hidden notes to alternative positions that keep the
outside-in radius (|x|,|y| unchanged: mirror horizontally and/or vertically). Doubles stay mirrored pairs.
Timing never changes."""
import json, sys, numpy as np
import occlusion as O

LAT = (O.CAM_D - O.HIT_Z) / O.CAM_D
LAYOUTS = [O.layout(False), O.layout(True)]

def overlap_frac(a, b, T, approach, L):
    za, zb = O.note_z(a['t'] - T, approach), O.note_z(b['t'] - T, approach)
    if za <= zb: return 0.0
    ka, kb = LAT * O.CAM_D / (O.CAM_D - za), LAT * O.CAM_D / (O.CAM_D - zb)
    def P(n, k):
        sx = L['cx'] + n['x'] / 0.85 * L['hx']; sy = L['cy'] - n['y'] / 0.85 * L['hy']
        return (L['cx'] + (sx - L['cx']) * k, L['cy'] + (sy - L['cy']) * k)
    pa, pb = P(a, ka), P(b, kb)
    ha, hb = L['ns'] * ka / 2, L['ns'] * kb / 2
    ox = max(0, ha + hb - abs(pa[0] - pb[0])); oy = max(0, ha + hb - abs(pa[1] - pb[1]))
    return ox * oy / (2 * hb) ** 2

def pair_cost(a, b, approach):
    earlier, later = (a, b) if a['t'] < b['t'] else (b, a)
    c = 0.0
    for L in LAYOUTS:
        worst = 0
        for T in np.arange(later['t'] - approach, later['t'], 0.04):
            if T < earlier['t'] - approach or T > earlier['t'] + O.LATE_GOOD: continue
            worst = max(worst, overlap_frac(earlier, later, T, approach, L))
        if worst > 0.2: c += worst
    return c

def neighbours(notes, j, approach):
    return [i for i in range(max(0, j - 6), min(len(notes), j + 7)) if i != j and notes[i]['t'] != notes[j]['t'] and abs(notes[i]['t'] - notes[j]['t']) <= approach + 0.3]

def local_cost(notes, js, approach):
    idx = set()
    for j in js: idx.update(neighbours(notes, j, approach)); idx.add(j)
    c = 0; seen = set()
    for i in idx:
        for k in neighbours(notes, i, approach):
            key = (min(i, k), max(i, k))
            if key in seen: continue
            seen.add(key); c += pair_cost(notes[i], notes[k], approach)
    return c

def groups_by_time(notes):
    g = {}
    for i, n in enumerate(notes): g.setdefault(n['t'], []).append(i)
    return [g[t] for t in sorted(g)]

def variants(notes, js):
    ns = [notes[j] for j in js]
    if len(js) == 2 and all(n.get('d') for n in ns):
        return [[(n['x'], n['y']) for n in ns], [(n['x'], -n['y']) for n in ns]]
    out = []
    opts = [[(n['x'], n['y']), (-n['x'], n['y']), (n['x'], -n['y']), (-n['x'], -n['y'])] for n in ns]
    import itertools
    return [list(c) for c in itertools.product(*opts)]

def optimise(notes, approach, passes=4):
    notes = sorted(notes, key=lambda n: n['t'])
    groups = groups_by_time(notes)
    for p in range(passes):
        changed = 0
        for js in groups:
            base = local_cost(notes, js, approach)
            if base <= 1e-6: continue
            best, bestc = None, base
            for var in variants(notes, js):
                old = [(notes[j]['x'], notes[j]['y']) for j in js]
                for j, (x, y) in zip(js, var): notes[j]['x'], notes[j]['y'] = x, y
                c = local_cost(notes, js, approach)
                if c < bestc - 1e-6: best, bestc = var, c
                for j, (x, y) in zip(js, old): notes[j]['x'], notes[j]['y'] = x, y
            if best:
                for j, (x, y) in zip(js, best): notes[j]['x'], notes[j]['y'] = round(x, 3), round(y, 3)
                changed += 1
        if not changed: break
    return notes

if __name__ == '__main__':
    lib = json.load(open(sys.argv[1]))
    for d in lib['songs'][0]['difficulties']:
        before = [O.analyse(d['notes'], d['approach'], p) for p in (False, True)]
        d['notes'] = optimise(d['notes'], d['approach'])
        after = [O.analyse(d['notes'], d['approach'], p) for p in (False, True)]
        for b, a, p in zip(before, after, ('landscape', 'portrait')):
            print(d['id'], p, 'before', b, '\n   after ', a)
    json.dump(lib, open(sys.argv[2], 'w'), separators=(',', ':'))
