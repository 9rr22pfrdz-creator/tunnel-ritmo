"""Tunnel del Ritmo v7 charts: 2 songs x 3 difficulties (Facile, Medio, Difficile) + linked notes (chains).
Song 1: Facile / Medio = the v6 Facile / Difficile charts unchanged, except where a chain is inserted
        (and the few notes the occlusion repair has to move with the longer approach).
Song 2 (and every Difficile): generated from the song's real audible hits (multi-band onsets).
Usage: python gen_charts7.py   -> site/songs.json, v7/report.json"""
import json, pickle, os, math, numpy as np
import chartlib as C

APPROACH = {'facile': 1.85, 'medio': 1.45, 'difficile': 1.30}   # v6: 1.25 / 0.95 (s); notes now visible ~50% longer
LABEL = {'facile': 'Facile', 'medio': 'Medio', 'difficile': 'Difficile'}
CFG = {
    #            note selection              doubles           chains: len, gaps(s), min strength pct, count, spacing(s), isolation(s)
    'facile':    dict(sel=(0.36, 200, 2.6), dbl=(0.05, 0.45), ch=dict(cn=(2, 3), g=(0.10, 0.25), sp=55, n=7, space=18, iso=0.36, lenw=0.1)),
    'medio':     dict(sel=(0.18, 380, 1.8), dbl=(0.12, 0.30), ch=dict(cn=(2, 4), g=(0.09, 0.21), sp=45, n=20, space=6.0, iso=0.22, lenw=0.25)),
    'difficile': dict(sel=(0.11, 540, 1.1), dbl=(0.24, 0.20), dfirst=70, ch=dict(cn=(2, 4), g=(0.085, 0.20), sp=30, n=48, space=2.2, iso=0.16, lenw=0.6)),
}
SONGS = [dict(id='dubstep-instrumental', title='Dubstep instrumental', audio='song.mp3', key='s1', keep={'facile': 'facile', 'medio': 'difficile'}),
         dict(id='dubstep-instrumental-v2', title='Dubstep instrumental (v2)', audio='song2.mp3', key='s2', keep={})]
V6 = json.load(open('v7/songs_v6.json'))

def load_A(sg):
    p = f"v7/A_{sg['key']}.pkl"
    if os.path.exists(p): return pickle.load(open(p, 'rb'))
    A = C.analyze('site/' + sg['audio']); pickle.dump(A, open(p, 'wb')); return A

def hit_groups(A, hits, dbl_frac, dbl_gap):
    strong = np.percentile([h['score'] for h in hits], 100 * (1 - dbl_frac))
    gs = []
    for i, h in enumerate(hits):
        gp = h['t'] - hits[i - 1]['t'] if i else 9
        gn = hits[i + 1]['t'] - h['t'] if i + 1 < len(hits) else 9
        isd = h['score'] >= strong and ('low' in h['bands'] or h['score'] >= strong * 1.25) and min(gp, gn) >= dbl_gap
        gs.append(dict(kind='d' if isd else 's', t=h['t'], score=h['score'], band=h['band']))
    return gs

report = {}
lib = {'version': 4, 'songs': []}
for sg in SONGS:
    A = load_A(sg); H = A['H']
    entry = dict(id=sg['id'], title=sg['title'], audio=sg['audio'], bpm=round(A['tempo'], 2), duration=round(A['dur'], 3),
                 beats=[round(b, 4) for b in A['beats']], difficulties=[])
    report[sg['id']] = {}
    for did in ('facile', 'medio', 'difficile'):
        cfg = CFG[did]; ap = APPROACH[did]; ch = cfg['ch']
        runs = C.find_runs(A, ch['cn'][0], ch['cn'][1], ch['g'][0], ch['g'][1], ch['sp'], ch['lenw'])
        chains = C.pick_chains(A, runs, ch['n'], ch['space'])
        win = [(r['t0'] - ch['iso'], r['t1'] + ch['iso']) for r in chains]
        removed = 0
        if did in sg['keep']:
            src = next(d for d in V6['songs'][0]['difficulties'] if d['id'] == sg['keep'][did])
            kept = [dict(n) for n in src['notes'] if not any(a <= n['t'] <= b for a, b in win)]
            removed = len(src['notes']) - len(kept)
            byt = {}
            for n in kept: byt.setdefault(n['t'], []).append(n)
            groups = [dict(kind='k', t=t, notes=v) for t, v in byt.items()]
        else:
            dfirst = []
            if cfg.get('dfirst'):
                # Difficile: the strongest bass/kick hits become two-hand doubles first (with a little room around them)
                pool = sorted([h for h in H if ('low' in h['bands']) and not any(a - 0.2 <= h['t'] <= b + 0.2 for a, b in win)], key=lambda h: -h['score'])
                for h in pool:
                    if len(dfirst) >= cfg['dfirst']: break
                    if all(abs(h['t'] - d['t']) > 0.9 for d in dfirst): dfirst.append(h)
            dwin = [(d['t'] - 0.1, d['t'] + 0.1) for d in dfirst]
            hits = C.select(A, *cfg['sel'], exclude=win + dwin)
            hits = [h for h in hits if not any(a <= h['t'] <= b for a, b in win) and not any(abs(h['t'] - d['t']) < 0.2 for d in dfirst)]
            groups = hit_groups(A, hits, *cfg['dbl']) + [dict(kind='d', t=d['t'], score=d['score'], band=d['band']) for d in dfirst]
        for k, r in enumerate(chains):
            hh = [H[i] for i in r['idx']]
            # chain = a quick run / roll in the song: head on its first real hit, one link per hit of the run,
            # but compressed into one fast stroke: 35-70 ms between links (judged on the head's time)
            rg = (hh[-1]['t'] - hh[0]['t']) / (len(hh) - 1)
            lg = float(np.clip(0.4 * rg, 0.035, 0.07))
            groups.append(dict(kind='c', t=hh[0]['t'], ts=[round(hh[0]['t'] + i * lg, 4) for i in range(len(hh))], cid=k, run_gap=rg, link_gap=lg,
                               score=float(np.mean([h['score'] for h in hh])), band=hh[0]['band'], bands=[h['band'] for h in hh]))
        groups.sort(key=lambda g: g['t'])
        notes = C.place(groups, ap, keep_xy=bool(sg['keep'].get(did)))
        before = C.occl_stats(notes, ap)
        snap = {(n['t'], n['x']): n['y'] for n in notes}
        notes, passes = C.repair(notes, ap)
        moved = sum(1 for n in notes if snap.get((n['t'], n['x'])) != n['y'])
        after = C.occl_stats(notes, ap)
        for n in notes:
            for k in ('s',): n[k] = round(float(n.get(k, 1)), 2)
            if n.get('c') is None:
                for k in ('c', 'ci', 'cn', 'ca', 'cc'): n.pop(k, None)
        from collections import Counter
        cb = Counter(b for g in groups if g['kind'] == 'c' for b in g['bands'])
        shapes = Counter()
        for n in notes:
            if n.get('ci') == 0:
                a = n['ca']; vy = 'giu' if math.sin(math.radians(a)) > 0.3 else ('su' if math.sin(math.radians(a)) < -0.3 else 'piano')
                hx = math.cos(math.radians(a)) * (1 if n['x'] > 0 else -1)
                io = 'verticale' if abs(math.cos(math.radians(a))) < 0.2 else ('esterno' if hx > 0 else 'interno')
                shapes[f"{vy}-{io}{'-curva' if n.get('cc') else ''}"] += 1
        lgs = [g['link_gap'] for g in groups if g['kind'] == 'c']
        rep = C.describe(notes, A); rep.update(approach=ap, occl_before_repair=before, occl=after, repair_moved=moved,
                                              v6_notes_removed_for_chains=removed, chain_hit_bands=dict(cb), chain_shapes=dict(shapes),
                                              link_gap_ms=[int(min(lgs) * 1000), int(max(lgs) * 1000)] if lgs else None)
        report[sg['id']][did] = rep
        print(sg['id'], did, rep, flush=True)
        entry['difficulties'].append(dict(id=did, label=LABEL[did], approach=ap, notes=notes))
    lib['songs'].append(entry)
json.dump(lib, open('site/songs.json', 'w'), separators=(',', ':'))
json.dump(report, open('v7/report.json', 'w'), indent=1)
print('written site/songs.json')
