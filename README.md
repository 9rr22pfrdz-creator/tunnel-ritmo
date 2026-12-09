# Tunnel del Ritmo 🎵⚔️

Demo di un gioco ritmico per telefono (stile Beat Saber / Guitar Hero) dentro un tunnel psichedelico.
Le note-cilindro arrivano dal fondo del tunnel, a tempo con la canzone "Dubstep instrumental": muovi il guerriero sul piano d'ingresso e tagliale al momento giusto.

**Gioca:** https://9rr22pfrdz-creator.github.io/tunnel-ritmo/

## Comandi
- **Telefono:** trascina sulla metà **sinistra** dello schermo (come un trackpad) per muoverti, tocca la metà **destra** per tagliare. Funziona anche con due dita insieme.
- **PC:** WASD / frecce per muoverti, **Spazio** o clic sulla metà destra per tagliare, trascinamento col mouse a sinistra per muoverti. Esc/P = pausa.

## Regole
- Colpo valido: nota entro ±120 ms (±60 ms = PERFETTO) e vicina al guerriero (cerchio azzurro).
- Taglio a vuoto, troppo lontano o nota lasciata passare → combo azzerata, flash rosso e luci del tunnel abbassate.
- Ogni 10 di combo il moltiplicatore sale (fino a x4).
- Due livelli: **Facile** (205 note, soprattutto sui tempi forti) e **Difficile** (384 note, battute + controtempi nei drop).
- Calibrazione audio nel menu (±200 ms) se le note sembrano in anticipo o in ritardo (es. cuffie Bluetooth).

## Come sono fatte le mappe
`tools/gen_charts.py` analizza la canzone con librosa: beat tracking (≈126 BPM, con una leggera deriva 125→126), ogni battuta viene agganciata al picco di onset più vicino (±25 ms), poi l'energia decide la densità delle note e il timbro/intensità la posizione (brillantezza → angolo, intensità → distanza dal centro), con un limite allo spostamento tra note vicine.

## Tecnica
Three.js (incluso in `vendor/`), un solo file `game.js`, audio con Web Audio API sincronizzato sul clock di `AudioContext`. Service worker con URL versionati per vedere subito gli aggiornamenti su iPhone.
Su iPhone si può anche fare "Condividi → Aggiungi alla schermata Home" per giocarlo a schermo intero.
