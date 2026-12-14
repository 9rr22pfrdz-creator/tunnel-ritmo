# Tunnel del Ritmo 🎵⚔️ (v7)

Gioco ritmico per telefono in stile Fruit Ninja + Beat Saber: i blocchi arrivano dal fondo di un corridoio psichedelico e li tagli **strisciando il dito** quando toccano il loro quadrato, a tempo con i colpi della canzone. Due canzoni: "Dubstep instrumental" e "Dubstep instrumental (v2)", ognuna in tre difficoltà.

**Gioca:** https://9rr22pfrdz-creator.github.io/tunnel-ritmo/

## Comandi
- **Telefono:** striscia il dito sopra il blocco quando arriva sul quadrato. Ogni dito è una lama, puoi usarne quanti vuoi insieme. Un tocco fermo non taglia: serve una strisciata veloce, anche cortissima.
- **PC:** trascina col mouse. Esc/P = pausa.

## Regole
- PERFETTO entro ±90 ms, BUONO entro ±150 ms.
- Strisciare a vuoto non costa niente. Si perde la combo solo se lasci passare un blocco o se lo tagli troppo presto (TROPPO PRESTO).
- **Segnale del momento giusto (v3):** niente più quadrati. Ogni blocco nasce blu scuro in fondo e diventa piano rosa acceso avvicinandosi, si illumina gradualmente negli ultimi 0,35 secondi e al momento perfetto fa un lampo bianco improvviso con un alone e un piccolo respiro (si gonfia e si sgonfia). Resta acceso nella finestra BUONO e si spegne se lo lasci passare.
- **Riferimento fisso:** una sola fascia luminosa sottile dipinta sulle pareti, sul pavimento e sul soffitto del corridoio, alla profondità di taglio. Non attraversa l'area di gioco.
- L'ombra sul pavimento aiuta a capire dove arriva il blocco.
- Ogni 10 di combo il moltiplicatore sale fino a x4.
- **Facile / Medio / Difficile** per ogni canzone (vedi v7 sotto per i numeri). Medio è la vecchia Difficile.
- **Note legate (v7):** blocchi uniti da una scia luminosa con le frecce. Si tagliano con un solo colpo veloce nel verso delle frecce, seguendo anche la curva.
- Nel menu: velocità delle note (Lenta/Normale/Veloce) e calibrazione audio (±200 ms).

## Come sono fatte le mappe (`tools/gen_charts.py`)
1. Onset multi-banda con librosa: bassi (<160 Hz, cassa e drop), medi (rullante, clap), alti (hi-hat, stab). I picchi di ogni banda vengono uniti in "colpi udibili" e allineati all'attacco del transiente.
2. Le note seguono i colpi veri, non la griglia: circa metà delle note di Difficile cade fuori dagli ottavi (controtempi e terzine del dubstep). La griglia dei battiti serve solo a spareggiare colpi di forza simile.
3. Scelta per forza, con distanza minima. I colpi più grossi diventano doppie a specchio (due dita).
4. La canzone è divisa in frasi di 2 battute. Ogni frase riceve uno schema in base all'energia (scale, archi, zig-zag, alternato, cerchio, raffica nei drop) e le frasi che si ripetono riusano lo stesso schema. Nei passaggi veloci le note si alternano tra sinistra e destra, e lo spostamento di una stessa mano è limitato.
5. Verifica: il 98% (Facile) e il 94% (Difficile) delle note cade entro 15 ms da un transiente forte.

## Canzoni e difficoltà (`songs.json`)
L'elenco delle canzoni è in `songs.json`: ogni canzone ha id, titolo, file audio, durata, battiti e una lista di difficoltà (`facile`, `difficile`, in futuro `medio`), ognuna con il suo tempo di avvicinamento e le sue note. Per aggiungere una traccia basta una nuova voce in `songs.json` con il suo audio; se le canzoni sono più di una, nel menu compare l'elenco. Lo script `tools/gen_charts.py` aggiorna la voce della canzone analizzata.

## v4: profondità di taglio, finestra asimmetrica, lama più larga
- Il piano di taglio (profondità perfetta) e la fascia di riferimento sulle pareti sono spostati più in fondo al corridoio: da z = 0 a z = -12 (camera a z = 22). Il blocco è lì esattamente al tempo del colpo nella canzone, quindi la sincronia audio non cambia. La posizione sullo schermo e la dimensione del blocco al momento perfetto restano quelle di prima (compensazione prospettica).
- Finestra di tempo asimmetrica: PERFETTO ±90 ms; BUONO da 130 ms prima a 250 ms dopo (prima ±150 ms). Il blocco si può tagliare mentre supera la fascia e viene verso di te, fino a +250 ms. Prima di -130 ms (fino a -250 ms) una strisciata sul blocco è "troppo presto".
- Lama più larga: il raggio di taglio è metà della dimensione del blocco sullo schermo (minimo 34 px) + 34 px di lama (prima +8 px).

## v5: profondità a metà strada, hitbox più generosa ai bordi, schemi dall'esterno verso l'interno
- Il piano di taglio torna a metà strada tra v3 e v4: z = -6 (v3: 0, v4: -12; camera a z = 22). Fascia di riferimento sulle pareti e lampo bianco seguono il piano; la sincronia audio e la compensazione prospettica restano invariate.
- Hitbox più grande per tutte le note: lama 48 px (era 34) + metà blocco con minimo 40 px (era 34), cioè raggio minimo 88 px invece di 68 px. In più, per le note vicine ai lati estremi e agli angoli, fino a +60% (parte dal 55% della distanza dal centro e arriva al massimo all'80%). L'aspetto delle note non cambia.
- Una strisciata prende al massimo una nota per segmento: quella più vicina nello spazio e nel tempo (le note tagliabili hanno la precedenza su quelle "troppo presto"). Le doppie si prendono con due dita.
- Schemi rigenerati (`tools/gen_charts.py` + `tools/occl_fix.py`): progressioni dall'esterno verso l'interno che alternano lato, così le note che arrivano restano visibili. `tools/occlusion.py` misura quante note successive sono nascoste da una nota precedente ancora in arrivo: Facile 4,7% → 0% (orizzontale) e 5,6% → 0% (verticale); Difficile 6,9% → 0% e 7,1% → 1,4%. Tempi delle note, numero di note (215 / 422) e doppie invariati.

## v6: note più grandi, due sole colonne verticali
- Blocchi più grandi del 28% al momento perfetto (orizzontale 62 → 79 px, verticale 72 → 92 px). La zona di taglio cresce con loro: lama 48 → 61 px, metà nota minima 40 → 51 px (raggio minimo 88 → 112 px), bonus fino a +60% ai bordi/angoli invariato.
- Colonne (posizioni sinistra-destra): da molte posizioni sparse a 2 sole colonne, una a sinistra e una a destra (x = ±0.72), quindi nessuna nota al centro esatto. Le note singole consecutive alternano colonna; le doppie hanno una nota per colonna. Con le note più grandi, in verticale 4 colonne si sovrapporrebbero.
- Righe (altezze): non ridotte; le altezze candidate includono tutte quelle di v5. L'altezza segue una scala dall'esterno (in alto/in basso) verso metà altezza, così le note in arrivo restano visibili. Note nascoste (con la nuova dimensione): v5 Difficile verticale 9,2% → v6 0%; ovunque 0%.
- Tempi, numero di note (215 / 422) e doppie (10 / 42) invariati.

## v7: seconda canzone, tre difficoltà, note legate, note visibili da lontano
- **Seconda canzone:** "Dubstep instrumental (v2)" (179,5 s, ~124,5 BPM), analizzata da zero con lo stesso metodo multi-banda (`tools/gen_charts.py` + `tools/chartlib.py`).
- **Tre difficoltà:** Facile resta Facile, la vecchia Difficile diventa **Medio** (stesse note, tolte solo quelle al posto delle note legate). Nuova **Difficile**: circa il doppio delle note di Medio, ~4,3 colpi al secondo, più doppie (due mani), raffiche veloci e molte note legate. Sempre sui colpi veri della canzone e senza note nascoste.

| Canzone | Difficoltà | Note | Doppie | Note legate (gruppi) |
|---|---|---|---|---|
| Dubstep instrumental | Facile | 214 | 6 | 7 |
| | Medio | 434 | 29 | 19 |
| | Difficile | 845 | 80 | 48 |
| Dubstep instrumental (v2) | Facile | 231 | 11 | 7 |
| | Medio | 481 | 41 | 20 |
| | Difficile | 850 | 82 | 48 |

- **Note legate:** gruppi di 2–4 blocchi in rapidissima successione (30–70 ms l'uno dall'altro), messi dove la canzone ha raffiche veloci (rullate, hi-hat, bassi spezzati). Il primo blocco cade sul colpo vero. Orientamenti misti: in diagonale verso l'alto o il basso, verso l'interno o l'esterno, verticali; circa un terzo è leggermente curvo. Una scia luminosa mostra il percorso e le doppie frecce su ogni blocco il verso.
  - **Regola:** il primo blocco si giudica come una nota normale (stesse finestre di tempo), ma il colpo deve andare nel verso delle frecce (±60°). Poi lo stesso colpo, senza staccare il dito, deve passare sugli altri blocchi in ordine entro 0,4 s. I blocchi legati prendono il giudizio del primo; a fine catena c'è un bonus.
  - Verso sbagliato → tutta la catena mancata (DIREZIONE SBAGLIATA). Dito staccato o fermo prima della fine → i blocchi rimasti sono mancati (CATENA SPEZZATA).
- **Più profondità:** i blocchi nascono molto più lontano (z = -150 invece di -75), il corridoio è lungo quasi il doppio e la nebbia è più lontana. Il tempo di avvicinamento cresce in proporzione: Facile 1,85 s, Medio 1,45 s, Difficile 1,30 s (v6: 1,25 / 0,95 s). Il piano di taglio resta a z = -6, quindi la sincronia non cambia.
- **Blocchi più grandi e morbidi:** +11% rispetto a v6 (orizzontale ~79 → ~87 px, verticale ~92 → ~102 px), con angoli arrotondati, un leggero rigonfiamento a cuscino, riflesso lucido e bordo luminoso. Zona di taglio in proporzione: lama 61 → 68 px, metà nota minima 51 → 57 px.
- **Ritmo della lama:** dopo aver tagliato un blocco, la stessa strisciata per 0,22 s non prende penalità "troppo presto" se sfiora il blocco successivo.
- Record separati per canzone e difficoltà. I record della vecchia Difficile passano a Medio.

## Tecnica
Three.js (in `vendor/`), un solo `game.js`, Web Audio API sincronizzato sul clock di `AudioContext`, scie delle lame su un canvas 2D. URL versionati e service worker per vedere subito gli aggiornamenti su iPhone. Da Safari: Condividi → Aggiungi alla schermata Home per giocarlo a tutto schermo.
