import * as THREE from './vendor/three.module.min.js?v=20261214024223';

const V = window.APP_VERSION;
// storage can be unavailable (private mode, blocked site data): never let that stop the game from loading
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
};
const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);

// ---------- tuning ----------
const PERFECT = 0.09;        // perfect: +-90 ms
const EARLY_GOOD = 0.13;     // good if up to 130 ms early (was 150)
const LATE_GOOD = 0.25;      // good if up to 250 ms late (was 150)
const EARLY_PEN = 0.12;      // swiping through a note 130-250 ms early = "troppo presto"
const NOTE_SCALE = 1.42;     // v7: blocks +11% vs v6 (1.28), +42% vs v5
const BLADE_W = 68;          // blade half-width in screen px around the swipe (v3 8, v4 34, v5 48, v6 61; v7 scaled with the notes)
const MIN_HALF = 57;         // minimum note half-size for the hitbox (v5 40, v6 51; v7 scaled with the notes)
const CHAIN_STEP = 0.8;      // linked notes: spacing in note sizes along the arrow (they overlap ~20%: each peeks out from behind the previous)
const CHAIN_DIR_TOL = 60;    // degrees: the stroke through the first link must follow the arrow within +-60 deg
const CHAIN_STROKE = 0.40;   // s: after cutting the first link, the same quick stroke must cut all the others within this time
const EDGE_BONUS = 0.6;      // up to +60% hitbox for notes near the extreme left/right sides and corners
// v4: the hit plane (perfect depth) is moved deeper into the corridor, so the perfect moment happens
// while the block is still farther away. Audio timing is unchanged: the block is at HIT_Z exactly at n.t.
const HIT_Z = -6;   // v5: halfway between v3 (0) and v4 (-12)
const SPAWN_Z = -150, CAM_D = 22, FOV = 30;           // v7: spawn twice as deep (v6 -75), with a longer approach time -> notes visible much earlier
const MAX_NOTES = 96, MAX_SHARDS = 48, MAX_PARTS = 700, MAX_FLASH = 8;

// ---------- state ----------
let charts = null, audioBuf = null, ctx = null, analyser = null, freq = null, gain = null, src = null;
let songId = store.get('tr_song') || null;
let song = null;              // current entry of songs.json
let difficulty = store.get('tr_diff') || 'facile';
let calibMs = +(store.get('tr_off') || 0);
let speedMul = +(store.get('tr_spd') || 1);
let state = 'loading';
let songStartCtx = 0, clockOff = null, notes = [], nextIdx = 0, beats = [], beatIdx = 0, approach = 1.2;
let combo = 0, maxCombo = 0, score = 0, perfect = 0, good = 0, missed = 0, errors = 0;
let dim = 0, missTint = 0, pulse = 0, flash = 0, endTimer = 0;
const L = { w: 1, h: 1, wpp: 0.01, cx: 0, cy: 0, hx: 1, hy: 1, ns: 60, floorY: -3, wallX: 5, ceilY: 3 };

// ---------- renderer / scene ----------
const canvas = $('c'), fx = $('fx'), g2 = fx.getContext('2d');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: devicePixelRatio < 2, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x05010f);
const camera = new THREE.PerspectiveCamera(FOV, 1, 0.5, 420);
camera.position.set(0, 0, CAM_D); camera.lookAt(0, 0, -1);
scene.add(new THREE.AmbientLight(0xffffff, 0.6));
const dirLight = new THREE.DirectionalLight(0xffffff, 1.6); dirLight.position.set(0.3, 1, 1); scene.add(dirLight);

// corridor: floor, walls, ceiling share one psychedelic shader
const corridorMat = new THREE.ShaderMaterial({
  depthWrite: false, side: THREE.DoubleSide,
  uniforms: { uTime: { value: 0 }, uSong: { value: 0 }, uSpeed: { value: 60 }, uPulse: { value: 0 }, uDim: { value: 0 }, uMiss: { value: 0 },
              uFlash: { value: 0 }, uLastBeat: { value: 0 }, uP: { value: 0.476 }, uCell: { value: 1 } },
  vertexShader: `varying vec3 vW; varying vec3 vN; void main(){ vec4 w=modelMatrix*vec4(position,1.); vW=w.xyz; vN=normalize(mat3(modelMatrix)*normal); gl_Position=projectionMatrix*viewMatrix*w; }`,
  fragmentShader: `
    varying vec3 vW; varying vec3 vN;
    uniform float uTime,uSong,uSpeed,uPulse,uDim,uMiss,uFlash,uLastBeat,uP,uCell;
    vec3 hsv(float h,float s,float v){ vec3 k=clamp(abs(mod(h*6.+vec3(0,4,2),6.)-3.)-1.,0.,1.); return v*mix(vec3(1.),k,s); }
    float line(float x,float w){ float f=abs(fract(x)-.5); return smoothstep(.5-w,.5,f); }
    void main(){
      bool floorF=abs(vN.y)>.5; float across=floorF?vW.x:vW.y; float z=vW.z;
      float tz=uSong+(-z)/uSpeed;
      float f=fract((tz-uLastBeat)/uP); float d=min(f,1.-f)*uP;
      float beatLine=exp(-d*d*1400.);
      float gx=line(across/uCell,.035), gz=line((z-uSong*uSpeed*.25)/(uCell*2.),.03);
      float hue=fract(across*.03+z*.006+uTime*.05+tz*.03);
      float floorBoost=floorF&&vW.y<0.?1.:.55;
      vec3 col=hsv(hue,.9,.07+.08*uPulse)+hsv(hue,.8,1.)*max(gx,gz)*(.55+.7*uPulse)*floorBoost+hsv(hue+.45,.6,1.)*beatLine*(.5+.6*uPulse)*floorBoost;
      float fog=clamp(1.+z/185.,0.,1.); col*=fog*fog;
      col+=vec3(.6,.5,1.)*uFlash*.12*fog;
      col*=1.-.75*uDim; col=mix(col,vec3(.9,0.,.08)*fog,uMiss*.5);
      gl_FragColor=vec4(col,1.);
    }`
});
const CLEN = 230;   // v7: longer corridor (v6 120) so the far notes still fly inside it
const corridor = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), corridorMat); scene.add(corridor);
corridorMat.side = THREE.BackSide;
// fixed depth reference: one thin glowing band painted on the corridor surfaces (walls, floor, ceiling)
// exactly at the hit-plane depth. It never crosses the play area.
const depthMat = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  uniforms: { uPulse: { value: 0 } },
  vertexShader: `varying vec3 vL; void main(){ vL=position; gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.); }`,
  fragmentShader: `varying vec3 vL; uniform float uPulse;
    void main(){ float zz=abs(vL.z)*2.; float core=1.-smoothstep(.0,.35,zz); float halo=1.-smoothstep(.2,1.,zz);
      float ends=smoothstep(0.,.35,abs(vL.x)+abs(vL.y));
      vec3 col=(vec3(.7,.95,1.)*core+vec3(.3,.7,1.)*halo*.35)*(.35+.65*ends);
      gl_FragColor=vec4(col*(.45+.25*uPulse),1.); }`
});
const depthRef = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), depthMat, 4); depthRef.frustumCulled = false; scene.add(depthRef);

// notes: rounded-looking blocks = solid box + additive glow shell
// Block timing cue: tone A (deep blue) far away -> tone B (hot pink) near the hit, brightness ramp near the end,
// then a sudden WHITE flash peaking exactly at the perfect time. Per-instance: iShade (lighting) and iFlash (white amount).
const BLOCK_A = new THREE.Color(0x1f3dff), BLOCK_B = new THREE.Color(0xff2ec4), WHITE = new THREE.Color(1, 1, 1);
// v7: rounded, puffy block. A subdivided box whose vertices are pulled onto a rounded box (radius r) and then
// inflated a little like a pillow; normals are averaged across face seams so the shading is soft.
function puffyBox(w, h, d, r, bulge, bs = 4) {
  const seg = 2 * bs + 2, g = new THREE.BoxGeometry(1, 1, 1, seg, seg, seg);
  const e = [w / 2, h / 2, d / 2], pos = g.attributes.position, v = [0, 0, 0];
  const remap = (c, ex) => {           // uniform grid -> dense near the edges (so the rounding is smooth)
    const i = Math.round((c + 0.5) * seg);
    if (i <= bs) return -ex + r * (1 - Math.cos(i / bs * Math.PI / 2));
    if (i >= seg - bs) return ex - r * (1 - Math.cos((seg - i) / bs * Math.PI / 2));
    return (-ex + r) + (i - bs) / (seg - 2 * bs) * 2 * (ex - r);
  };
  for (let k = 0; k < pos.count; k++) {
    for (let a = 0; a < 3; a++) v[a] = remap(pos.getComponent(k, a), e[a]);
    const inner = v.map((c, a) => Math.max(-(e[a] - r), Math.min(e[a] - r, c)));
    const off = v.map((c, a) => c - inner[a]), l = Math.hypot(...off);
    const p = l > 1e-6 ? inner.map((c, a) => c + off[a] / l * r) : v.slice();
    const q = p.map((c, a) => c / e[a]);
    const pillow = (a, b) => 1 + bulge * Math.max(0, 1 - q[a] * q[a]) * Math.max(0, 1 - q[b] * q[b]);
    pos.setXYZ(k, p[0] * pillow(1, 2), p[1] * pillow(0, 2), p[2] * pillow(0, 1));
  }
  g.computeVertexNormals();
  const nrm = g.attributes.normal, acc = new Map(), key = k => [0, 1, 2].map(a => Math.round(pos.getComponent(k, a) * 1e4)).join(',');
  for (let k = 0; k < pos.count; k++) { const kk = key(k), o = acc.get(kk) || [0, 0, 0]; for (let a = 0; a < 3; a++) o[a] += nrm.getComponent(k, a); acc.set(kk, o); }
  for (let k = 0; k < pos.count; k++) { const o = acc.get(key(k)), l = Math.hypot(...o) || 1; nrm.setXYZ(k, o[0] / l, o[1] / l, o[2] / l); }
  return g;
}
const noteGeo = puffyBox(1, 1, 0.78, 0.26, 0.10);
const noteMat = new THREE.ShaderMaterial({
  uniforms: { uA: { value: BLOCK_A }, uB: { value: BLOCK_B }, uLight: { value: new THREE.Vector3(0.25, 0.8, 1).normalize() } },
  vertexShader: `attribute float iShade, iFlash; varying float vShade, vFlash; varying vec3 vN;
    #include <common>
    void main(){ vShade=iShade; vFlash=iFlash; vN=normalize(mat3(instanceMatrix)*normal);
      vec4 mv=modelViewMatrix*instanceMatrix*vec4(position,1.); gl_Position=projectionMatrix*mv; }`,
  fragmentShader: `uniform vec3 uA, uB, uLight; varying float vShade, vFlash; varying vec3 vN;
    void main(){ vec3 base=mix(uA,uB,vShade);
      float l=.55+.45*max(dot(normalize(vN),uLight),0.);
      vec3 N=normalize(vN);
      vec3 col=base*l*(.7+.8*vShade)*(1.+1.6*vFlash);
      float spec=pow(max(dot(N,normalize(uLight+vec3(0.,0.,1.))),0.),26.);      // soft glossy highlight (puffy look)
      float rim=pow(1.-max(N.z,0.),2.2);                                         // bright soft edge
      col+=vec3(1.,.92,1.)*spec*.55*(1.-vFlash)+base*rim*.9;
      col=mix(col, vec3(1.), vFlash*vFlash*(3.-2.*vFlash));
      gl_FragColor=vec4(col,1.); }`
});
const noteMesh = new THREE.InstancedMesh(noteGeo, noteMat, MAX_NOTES);
const glowGeo = new THREE.PlaneGeometry(4.2, 4.2);   // camera-facing halo
const glowMat = new THREE.ShaderMaterial({
  side: THREE.DoubleSide, transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
  uniforms: { uA: { value: BLOCK_A }, uB: { value: BLOCK_B } },
  vertexShader: `attribute float iShade, iFlash, iFade; varying float vShade, vFlash, vFade, vF;
    void main(){ vShade=iShade; vFlash=iFlash; vFade=iFade;
      vec4 c=instanceMatrix*vec4(0.,0.,0.,1.);
      vec4 v=viewMatrix*c; float sc=length(instanceMatrix[0].xyz);
      v.xy+=position.xy*sc; vF=clamp(length(position.xy)/2.1,0.,1.);
      gl_Position=projectionMatrix*v; }`,
  fragmentShader: `uniform vec3 uA, uB; varying float vShade, vFlash, vFade, vF;
    void main(){ vec3 col=mix(uA,uB,vShade); col=mix(col,vec3(1.),vFlash*.85);
      float a=pow(max(0.,1.-vF),1.8);
      a*=(.05+.15*vShade+.55*vFlash)*(1.+.6*vFlash) + 1.1*pow(vFlash,3.)*pow(max(0.,1.-vF),1.2); a*=vFade;
      gl_FragColor=vec4(col*a,1.); }`
});
const glowMesh = new THREE.InstancedMesh(glowGeo, glowMat, MAX_NOTES); glowMesh.renderOrder = 5;
function instAttr(geo, name, n) {
  const a = new THREE.InstancedBufferAttribute(new Float32Array(n), 1); a.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute(name, a); return a;
}
const att = {
  nShade: instAttr(noteGeo, 'iShade', MAX_NOTES), nFlash: instAttr(noteGeo, 'iFlash', MAX_NOTES),
  gShade: instAttr(glowGeo, 'iShade', MAX_NOTES), gFlash: instAttr(glowGeo, 'iFlash', MAX_NOTES), gFade: instAttr(glowGeo, 'iFade', MAX_NOTES),
};
// floor shadows
const shadowMesh = new THREE.InstancedMesh(new THREE.CircleGeometry(0.5, 20), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.55, depthWrite: false }), MAX_NOTES);
// shards (half blocks)
const halfGeo = puffyBox(1, 0.5, 0.78, 0.2, 0.06, 3); halfGeo.translate(0, 0.25, 0);
const shardMesh = new THREE.InstancedMesh(halfGeo, new THREE.MeshPhongMaterial({ color: 0xffffff, emissive: 0x444444 }), MAX_SHARDS);
for (const m of [noteMesh, glowMesh, shadowMesh, shardMesh]) { m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.count = 0; scene.add(m); }
const shards = Array.from({ length: MAX_SHARDS }, () => ({ life: 0, p: new THREE.Vector3(), v: new THREE.Vector3(), r: new THREE.Euler(), w: new THREE.Vector3(), c: new THREE.Color(), s: 1 }));
// flashes
function dotTex() {
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, '#fff'); gr.addColorStop(0.35, 'rgba(255,255,255,.7)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64); return new THREE.CanvasTexture(c);
}
const DOT = dotTex();
const flashes = Array.from({ length: MAX_FLASH }, () => {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: DOT, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0 }));
  m.visible = false; scene.add(m); return { m, life: 0 };
});
// particles
const pGeo = new THREE.BufferGeometry();
const pPos = new Float32Array(MAX_PARTS * 3), pCol = new Float32Array(MAX_PARTS * 3);
pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3).setUsage(THREE.DynamicDrawUsage));
pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3).setUsage(THREE.DynamicDrawUsage));
const pMat = new THREE.PointsMaterial({ size: 0.25, map: DOT, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
const points = new THREE.Points(pGeo, pMat); points.frustumCulled = false; scene.add(points);
const parts = Array.from({ length: MAX_PARTS }, () => ({ life: 0, max: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, r: 1, g: 1, b: 1 }));
let partHead = 0;

const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpE = new THREE.Euler(), tmpS = new THREE.Vector3(), tmpP = new THREE.Vector3(), tmpC = new THREE.Color(), tmpC2 = new THREE.Color();
const IDQ = new THREE.Quaternion(), FLOORQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));

// ---------- layout: the hit plane fills most of the screen below the HUD ----------
function layout() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  fx.width = Math.round(w * Math.min(devicePixelRatio, 2)); fx.height = Math.round(h * Math.min(devicePixelRatio, 2));
  g2.setTransform(fx.width / w, 0, 0, fx.height / h, 0, 0);
  camera.aspect = w / h; camera.updateProjectionMatrix();
  const top = 64 + safeTop(), bottom = h - 18, left = w * 0.04, right = w * 0.96;
  const rw = right - left, rh = bottom - top;
  L.w = w; L.h = h; L.wpp = 2 * CAM_D * Math.tan(FOV * Math.PI / 360) / h;
  L.ns = Math.max(60, Math.min(115, Math.min(rw, rh) * 0.2)) * NOTE_SCALE;   // v6: notes +28%
  L.cx = (left + right) / 2; L.cy = (top + bottom) / 2;
  L.hx = rw / 2 - L.ns * 0.62; L.hy = rh / 2 - L.ns * 0.62;
  const W = s => (s - w / 2) * L.wpp, Hh = s => -(s - h / 2) * L.wpp;
  L.floorY = Hh(bottom) - 0.05; L.ceilY = Hh(0) + 0.3; L.wallX = Math.max(-W(left), W(right)) + 0.6;
  const fw = L.wallX * 2, fh = L.ceilY - L.floorY;
  corridor.scale.set(fw, fh, CLEN); corridor.position.set(0, (L.floorY + L.ceilY) / 2, CAM_D + 8 - CLEN / 2);
  corridorMat.uniforms.uCell.value = fw / 10;
  const band = 0.22, t = 0.02;
  const strips = [
    [-L.wallX + t, (L.floorY + L.ceilY) / 2, HIT_Z, t * 2, fh, band],          // left wall
    [L.wallX - t, (L.floorY + L.ceilY) / 2, HIT_Z, t * 2, fh, band],           // right wall
    [0, L.floorY + t, HIT_Z, fw, t * 2, band],                                 // floor
    [0, L.ceilY - t, HIT_Z, fw, t * 2, band],                                  // ceiling
  ];
  strips.forEach((q, i) => { tmpM.compose(tmpP.set(q[0], q[1], q[2]), IDQ, tmpS.set(q[3], q[4], q[5])); depthRef.setMatrixAt(i, tmpM); });
  depthRef.instanceMatrix.needsUpdate = true;
  pMat.size = L.ns * L.wpp * 0.28;
  for (const n of notes) placeNote(n);
}
function safeTop() { const d = document.createElement('div'); d.style.cssText = 'position:fixed;top:0;visibility:hidden;height:env(safe-area-inset-top)'; document.body.appendChild(d); const v = d.offsetHeight; d.remove(); return v; }
// chain path direction: angle in screen degrees (y down); in tall screens the horizontal part is compressed
// so the same chain shape fits (mirrors chartlib7.chain_dir)
function chainDir(angDeg) {
  const ax = Math.min(1, L.hx / L.hy), a = angDeg * Math.PI / 180;
  const vx = Math.cos(a) * ax, vy = Math.sin(a), m = Math.hypot(vx, vy) || 1;
  return [vx / m, vy / m];
}
function placeNote(n) {
  n.sx = L.cx + n.x / 0.85 * L.hx; n.sy = L.cy - n.y / 0.85 * L.hy;
  if (n.c !== undefined) {
    // linked note: k-th link sits CHAIN_STEP note sizes further along a (possibly curved) path from the head
    const st = CHAIN_STEP * L.ns;
    for (let k = 1; k <= n.ci; k++) { const [vx, vy] = chainDir(n.ca + (n.cc || 0) * (k - 1)); n.sx += vx * st; n.sy += vy * st; }
    // local direction of the path at this link (arrow): toward the next link (for the last one: last step)
    [n.dx, n.dy] = chainDir(n.ca + (n.cc || 0) * Math.max(0, n.ci - (n.ci === n.cn - 1 ? 1 : 0)));
  }
  n.wx = (n.sx - L.w / 2) * L.wpp; n.wy = -(n.sy - L.h / 2) * L.wpp;
}
addEventListener('resize', layout);

// ---------- audio clock ----------
function updateClock() {
  if (!ctx || ctx.state !== 'running') return;
  const raw = ctx.currentTime - performance.now() / 1000;
  if (clockOff === null || Math.abs(raw - clockOff) > 0.05) clockOff = raw;
  else clockOff += (raw - clockOff) * 0.05;
}
function latency() { return (ctx && (ctx.outputLatency || ctx.baseLatency)) || 0; }
function songTime(perfMs = performance.now()) {
  if (!ctx || clockOff === null) return -1;
  return perfMs / 1000 + clockOff - songStartCtx - latency() - calibMs / 1000;
}

// ---------- loading (data-driven: songs.json lists songs, each with its difficulty charts) ----------
let library = null, selectToken = 0;
const audioCache = {};
// fetch with a timeout, so a stuck request ends in a visible error instead of endless "Caricamento…"
async function fetchT(url, ms = 25000) {
  const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => ac && ac.abort(), ms);
  try { return await fetch(url, Object.assign({ cache: 'no-cache' }, ac ? { signal: ac.signal } : {})); }
  finally { clearTimeout(timer); }
}
function withTimeout(p, ms, what) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(what + ' timeout')), ms))]);
}
function loadError(msg) {
  state = 'error'; $('play').disabled = false; $('play').textContent = 'Riprova';
  $('play').dataset.retry = '1';
  let e = $('loadErr');
  if (!e) { e = document.createElement('p'); e.id = 'loadErr'; e.className = 'help'; e.style.color = '#ff7aa8'; $('play').insertAdjacentElement('afterend', e); }
  e.textContent = msg;
}
async function load() {
  try {
    library = await fetchT('songs.json?v=' + V).then(r => { if (!r.ok) throw new Error('songs ' + r.status); return r.json(); });
    if (!library || !Array.isArray(library.songs) || !library.songs.length) throw new Error('songs.json non valido');
    ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    if (!library.songs.some(x => x.id === songId)) songId = library.songs[0].id;
    buildSongList();
    await selectSong(songId);
  } catch (e) { console.error(e); loadError('Errore di caricamento: ' + (e && e.message ? e.message : e) + '. Tocca Riprova.'); }
}
function buildSongList() {
  const box = $('songList'); box.innerHTML = '';
  if (library.songs.length < 2) return;           // one song: no list needed
  for (const sg of library.songs) {
    const b = document.createElement('button'); b.className = 'songbtn'; b.textContent = '♪ ' + sg.title; b.dataset.s = sg.id;
    b.addEventListener('click', () => selectSong(sg.id)); box.appendChild(b);
  }
}
async function selectSong(id) {
  const sg = library.songs.find(x => x.id === id) || library.songs[0];
  song = sg; songId = sg.id; store.set('tr_song', songId);
  document.querySelectorAll('.songbtn').forEach(b => b.classList.toggle('sel', b.dataset.s === songId));
  charts = { duration: sg.duration, beats: sg.beats || [] };
  const box = $('diffList'); box.innerHTML = '';
  if (!sg.difficulties.some(d => d.id === difficulty)) difficulty = sg.difficulties[0].id;
  for (const d of sg.difficulties) {
    const b = document.createElement('button'); b.className = 'diff' + (d.id === difficulty ? ' sel' : ''); b.dataset.d = d.id;
    b.innerHTML = d.label + '<small>' + d.notes.length + ' note</small>';
    b.addEventListener('click', () => { difficulty = d.id; store.set('tr_diff', difficulty);
      document.querySelectorAll('.diff').forEach(x => x.classList.toggle('sel', x === b)); showBest(); });
    box.appendChild(b);
  }
  window.__loaded = false; state = 'loading'; $('play').disabled = true; $('play').textContent = 'Caricamento…';
  const token = ++selectToken;
  if (!audioCache[sg.audio]) audioCache[sg.audio] = withTimeout(fetchT(sg.audio + '?v=' + V, 60000).then(r => { if (!r.ok) throw new Error('audio ' + r.status); return r.arrayBuffer(); })
    .then(ab => withTimeout(new Promise((res, rej) => ctx.decodeAudioData(ab, res, rej)), 30000, 'decode')), 90000, 'audio')
    .catch(e => { delete audioCache[sg.audio]; throw e; });
  const want = audioCache[sg.audio];
  try {
    const buf = await want;
    if (token !== selectToken) return;           // another song was selected meanwhile
    audioBuf = buf;
    window.__loaded = true; state = 'menu'; $('play').disabled = false; $('play').textContent = 'Gioca'; delete $('play').dataset.retry;
    const le = $('loadErr'); if (le) le.remove();
    showBest();
  } catch (e) {
    if (token !== selectToken) return;
    console.error(e); loadError('Non riesco a caricare la musica (' + (e && e.message ? e.message : e) + '). Tocca Riprova o scegli un\'altra canzone.');
  }
}
function diffData() { return song.difficulties.find(d => d.id === difficulty) || song.difficulties[0]; }
function diffLabel() { const d = diffData(); return d.label || d.id; }

// ---------- menu ----------
document.querySelectorAll('.spd').forEach(b => {
  b.classList.toggle('sel', +b.dataset.s === speedMul);
  b.addEventListener('click', () => { speedMul = +b.dataset.s; store.set('tr_spd', speedMul);
    document.querySelectorAll('.spd').forEach(x => x.classList.toggle('sel', x === b)); });
});
$('offset').value = calibMs; $('offv').textContent = calibMs + ' ms';
$('offset').addEventListener('input', e => { calibMs = +e.target.value; $('offv').textContent = (calibMs > 0 ? '+' : '') + calibMs + ' ms'; store.set('tr_off', calibMs); });
function showBest() {
  try {
    const b = store.get(bestKey());
    // before songs.json is loaded there is no song yet: show the record without the difficulty name
    const lab = song ? ' ' + diffLabel() : '';
    $('best').textContent = b ? 'Record' + lab + ': ' + (+b).toLocaleString('it-IT') : '';
  } catch (e) { console.error(e); }
}
function bestKey() { return 'tr_best_v3_' + songId + '_' + difficulty; }
// v7: the old "Difficile" is now "Medio" (same chart) -> carry the records over once
try { if (!store.get('tr_v7_migr')) {
  const m = { facile: 'facile', difficile: 'medio' };
  for (const k in m) { const v = store.get('tr_best_v2_' + k); if (v) store.set('tr_best_v3_dubstep-instrumental_' + m[k], v); }
  if (store.get('tr_diff') === 'difficile') { store.set('tr_diff', 'medio'); difficulty = 'medio'; }
  store.set('tr_v7_migr', '1');
} } catch (e) { console.error(e); }
showBest();
$('play').addEventListener('click', () => {
  if ($('play').dataset.retry) { $('play').disabled = true; $('play').textContent = 'Caricamento…'; delete $('play').dataset.retry; if (library) selectSong(songId); else load(); return; }
  start();
});
$('retry').addEventListener('click', start);
$('toMenu').addEventListener('click', toMenu);
$('quit').addEventListener('click', toMenu);
$('pauseBtn').addEventListener('pointerdown', e => { e.stopPropagation(); pause(); });
$('resume').addEventListener('click', resume);

function stopSource() { if (src) { try { src.onended = null; src.stop(); } catch (e) {} src.disconnect(); src = null; } }
function toMenu() { stopSource(); state = 'menu'; show('menu'); showBest(); if (ctx && ctx.state === 'suspended') ctx.resume(); }
function show(which) {
  for (const id of ['menu', 'pause', 'results']) $(id).classList.toggle('hidden', id !== which);
  $('hud').classList.toggle('hidden', !(which === null || which === 'pause'));
}
async function start() {
  if (!audioBuf) return;
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
  await ctx.resume();
  stopSource();
  if (!analyser) {
    analyser = ctx.createAnalyser(); analyser.fftSize = 256; freq = new Uint8Array(analyser.frequencyBinCount);
    gain = ctx.createGain(); analyser.connect(gain); gain.connect(ctx.destination);
  }
  const t0 = Math.max(0, +(params.get('t0') || 0));
  const dd = diffData();
  approach = (dd.approach || 1.1) * speedMul;
  notes = dd.notes.map((n, i) => ({ ...n, i, state: 0, pen: false })).filter(n => n.t > t0 + 0.8);
  const chainMap = {};
  for (const n of notes) if (n.c !== undefined) (chainMap[n.c] = chainMap[n.c] || []).push(n);
  for (const k in chainMap) { const arr = chainMap[k].sort((a, b) => a.ci - b.ci); if (arr[0].ci !== 0) arr.forEach(n => { n.state = 2; n.missT = -9; }); for (const n of arr) n.chain = arr; }
  notes.forEach(placeNote);
  beats = charts.beats; beatIdx = 0; nextIdx = 0;
  combo = maxCombo = score = perfect = good = missed = errors = 0; endTimer = 0;
  for (const k in blades) delete blades[k]; dying.length = 0; texts.length = 0;
  corridorMat.uniforms.uSpeed.value = -SPAWN_Z / approach;
  src = ctx.createBufferSource(); src.buffer = audioBuf; src.connect(analyser);
  const at = ctx.currentTime + 0.15;
  src.start(at, t0); songStartCtx = at - t0;
  clockOff = null; updateClock();
  src.onended = () => { if (state === 'playing') endTimer = 0.01; };
  state = 'playing'; show(null); updateHud();
  const hint = $('hint'); hint.classList.remove('fade'); setTimeout(() => hint.classList.add('fade'), 4500);
}
function pause() { if (state !== 'playing') return; state = 'paused'; ctx.suspend(); show('pause'); for (const k in blades) delete blades[k]; }
async function resume() { if (state !== 'paused') return; await ctx.resume(); clockOff = null; updateClock(); state = 'playing'; show(null); }
document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
addEventListener('keydown', e => { if ((e.code === 'Escape' || e.code === 'KeyP') && !e.repeat) state === 'playing' ? pause() : state === 'paused' && resume(); });

// ---------- blades (one per finger / mouse) ----------
const game = $('game');
const blades = {}, dying = [], texts = [];
const TRAIL_MS = 130;
function minSpeed() { return Math.max(260, Math.min(L.w, L.h) * 0.75); }   // px/s needed to cut
game.addEventListener('pointerdown', e => {
  if (state !== 'playing') return;
  e.preventDefault();
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  blades[e.pointerId] = { pts: [{ x: e.clientX, y: e.clientY, t: e.timeStamp }], len: 0 };
  try { game.setPointerCapture(e.pointerId); } catch (_) {}
}, { passive: false });
game.addEventListener('pointermove', e => {
  const b = blades[e.pointerId]; if (!b || state !== 'playing') return;
  e.preventDefault();
  const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
  for (const ev of (evs.length ? evs : [e])) bladeMove(b, ev.clientX, ev.clientY, ev.timeStamp || e.timeStamp);
}, { passive: false });
const endPtr = e => { const b = blades[e.pointerId]; if (b) { if (b.chain) chainFail(b.chain.notes, 'CATENA SPEZZATA', songTime()); dying.push(b); delete blades[e.pointerId]; } };
game.addEventListener('pointerup', endPtr); game.addEventListener('pointercancel', endPtr);
for (const ev of ['touchstart', 'touchmove', 'touchend']) game.addEventListener(ev, e => { if (e.target.id !== 'pauseBtn') e.preventDefault(); }, { passive: false });
for (const ev of ['gesturestart', 'gesturechange', 'dblclick', 'contextmenu']) document.addEventListener(ev, e => e.preventDefault(), { passive: false });

function bladeMove(b, x, y, t) {
  const last = b.pts[b.pts.length - 1];
  const dx = x - last.x, dy = y - last.y, dist = Math.hypot(dx, dy);
  if (dist < 0.5) return;
  const dt = Math.max(1, t - last.t);
  b.len += dist;
  b.pts.push({ x, y, t });
  const sp = dist / dt * 1000;
  if (b.chain) { if (sp >= minSpeed() * 0.5) chainMove(b, last.x, last.y, x, y, t); return; }   // engaged blade only cuts its chain
  if (sp >= minSpeed() && b.len >= 14) cutSegment(last.x, last.y, x, y, t, b);
}
// direction of the stroke over its last ~60 ms (more stable than a single pointer step)
function strokeDir(b, x, y, t) {
  // (always at least the previous point, so a slow event rate still gives a direction)
  const np = b.pts.length; let p0 = b.pts[Math.max(0, np - 2)];
  for (let i = np - 3; i >= 0; i--) { if (t - b.pts[i].t > 60) break; p0 = b.pts[i]; }
  const vx = x - p0.x, vy = y - p0.y, l = Math.hypot(vx, vy) || 1;
  return [vx / l, vy / l];
}
// ---------- linked notes (chains) ----------
// Rule: the first link (head) is judged like a normal note, but the stroke must follow its arrow (+-60 deg).
// Then the SAME fast stroke (finger down, no stopping) must pass through the other links in order within
// CHAIN_STROKE seconds; they get the head's judgement. Wrong direction, lifting the finger, stopping or
// running out of time breaks the chain: the links not cut yet count as missed.
function chainMove(b, ax, ay, bx, by, perfMs) {
  const ch = b.chain, T = songTime(perfMs);
  const [sdx, sdy] = strokeDir(b, bx, by, perfMs);
  while (ch.next < ch.notes.length) {
    const n = ch.notes[ch.next];
    if (n.state) { b.chain = null; return; }
    const z = noteZ(n.t - T), [cx, cy] = screenAt(n, z);
    // links sit close together, so their hit zone is a bit tighter than a normal note's and the stroke must
    // actually reach each link along the path (a stroke that stops on the head does not cut the rest)
    const r = (Math.max(noteScreenSize(n, z) * 0.5, MIN_HALF) + BLADE_W * 0.6) * edgeBonus(cx, cy);
    const d = Math.min(segDist(cx, cy, ax, ay, bx, by), segDist(n.sx, n.sy, ax, ay, bx, by));
    const reach = Math.max((bx - cx) * n.dx + (by - cy) * n.dy, (bx - n.sx) * n.dx + (by - n.sy) * n.dy);
    const along = sdx * n.dx + sdy * n.dy;                 // curved paths: only "not going backwards" is required
    if (window.__dbg) window.__dbg.push(['link', n.c, n.ci, Math.round(d), Math.round(r), +along.toFixed(2), Math.round(reach), Math.round(perfMs - ch.t0)]);
    if (reach < -0.3 * L.ns) return;
    if (d > r || along < Math.cos(80 * Math.PI / 180)) return;
    hit(n, ch.isP ? 0 : PERFECT + 0.01, Math.atan2(-(by - ay), bx - ax), true);
    ch.next++;
  }
  b.chain = null; b.lastHit = perfMs;
  const bonus = 100 * ch.notes.length * multiplier(); score += bonus;
  const h = ch.notes[ch.notes.length - 1];
  texts.push({ x: h.sx, y: h.sy - L.ns * 0.95, s: 'CATENA x' + ch.notes.length, c: '120,255,160', life: 0.6 });
  updateHud();
}
function chainFail(arr, text, T) {
  let any = false;
  if (window.__dbg) window.__dbg.push(['fail', arr[0].c, text, arr.map(n => n.state).join('')]);
  for (const n of arr) if (!n.state) { n.state = 2; n.missT = T; missed++; any = true; }
  for (const k in blades) if (blades[k].chain && blades[k].chain.notes === arr) blades[k].chain = null;
  if (any) breakCombo(text);
}
function segDist(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay, l2 = vx * vx + vy * vy;
  const u = l2 ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / l2)) : 0;
  return Math.hypot(px - ax - u * vx, py - ay - u * vy);
}
function cutSegment(ax, ay, bx, by, perfMs, b) {
  const T = songTime(perfMs);

  const ang = Math.atan2(-(by - ay), bx - ax);
  const cands = [];
  for (let i = nextIdx; i < notes.length; i++) {
    const n = notes[i];
    const dt = T - n.t;
    if (dt < -(EARLY_GOOD + EARLY_PEN)) break;
    if (n.state || dt > LATE_GOOD || n.ci > 0) continue;      // chain links are only cut by the stroke that cut their head
    const z = noteZ(-dt);
    const [cx, cy] = screenAt(n, z);
    const sizePx = noteScreenSize(n, z);
    const r = (Math.max(sizePx * 0.5, MIN_HALF) + BLADE_W) * edgeBonus(cx, cy);
    const d = segDist(cx, cy, ax, ay, bx, by);
    if (d > r) continue;
    cands.push({ n, dt, cost: d / r + Math.abs(dt) / LATE_GOOD });
  }
  if (!cands.length) return;
  // follow-through: a stroke that has just cut a note is not punished for brushing the next (not yet ready) note
  if (b && b.lastHit && perfMs - b.lastHit < 220) { for (let i = cands.length - 1; i >= 0; i--) if (cands[i].dt < -EARLY_GOOD) cands.splice(i, 1); if (!cands.length) return; }
  // one swipe = at most one note: the closest in space and timing (doubles are two notes at the same time,
  // but a single blade can't be in two places; the second finger handles the other one)
  cands.sort((a, b) => ((a.dt < -EARLY_GOOD) - (b.dt < -EARLY_GOOD)) || (a.cost - b.cost));   // hittable notes before 'too early' ones
  const { n, dt } = cands[0];
  if (dt >= -EARLY_GOOD && n.chain) {
    const [sdx, sdy] = strokeDir(b, bx, by, perfMs);
    if (window.__dbg) window.__dbg.push(['head', n.c, +(sdx * n.dx + sdy * n.dy).toFixed(2), Math.round(ax), Math.round(ay), Math.round(bx), Math.round(by), +dt.toFixed(3)]);
    if (sdx * n.dx + sdy * n.dy < Math.cos(CHAIN_DIR_TOL * Math.PI / 180)) { chainFail(n.chain, 'DIREZIONE SBAGLIATA', T); return; }
    hit(n, Math.abs(dt), ang); b.lastHit = perfMs;
    b.chain = { notes: n.chain, next: 1, isP: Math.abs(dt) <= PERFECT, t0: perfMs };
    chainMove(b, ax, ay, bx, by, perfMs);            // a fast stroke may already pass the next links in this step
  } else if (dt >= -EARLY_GOOD) { hit(n, Math.abs(dt), ang); if (b) b.lastHit = perfMs; }
  else if (!n.pen) { n.pen = true; errors++; breakCombo('TROPPO PRESTO'); }
}
// extra hitbox near the extreme sides/corners: 0 in the central 55% of the screen, up to EDGE_BONUS at 80% toward
// the left/right sides or the top/bottom edges (the outermost chart notes sit around 78-80%)
function edgeBonus(cx, cy) {
  const ex = Math.abs(cx - L.w / 2) / (L.w / 2), ey = Math.abs(cy - L.h / 2) / (L.h / 2);
  const r = Math.max(ex, ey);                 // closeness to the nearest screen edge (sides or top/bottom corners)
  return 1 + EDGE_BONUS * Math.min(1, Math.max(0, (r - 0.55) / 0.25));   // 0 inside 55%, full +60% at 80%
}

// ---------- gameplay ----------
function multiplier() { return 1 + Math.min(3, Math.floor(combo / 10)); }
function hit(n, adt, ang, quiet) {
  n.state = 1;
  const isP = adt <= PERFECT;
  isP ? perfect++ : good++;
  combo++; maxCombo = Math.max(maxCombo, combo);
  score += (isP ? 300 : 120) * multiplier();
  if (!quiet) texts.push({ x: n.sx, y: n.sy - L.ns * 0.7, s: isP ? 'PERFETTO' : 'BUONO', c: isP ? '255,255,90' : '90,255,255', life: 0.5 });
  burst(n, ang);
  const cb = $('comboBox'); cb.classList.add('bump'); setTimeout(() => cb.classList.remove('bump'), 80);
  updateHud();
}
function breakCombo(text) {
  combo = 0; dim = 1; missTint = 1;
  const v = $('vignette'); v.classList.remove('on'); void v.offsetWidth; v.classList.add('on');
  const j = $('judge'); j.textContent = text; j.style.color = '#ff3050'; j.classList.remove('show'); void j.offsetWidth; j.classList.add('show');
  updateHud();
}
function accuracy() { const j = perfect + good + missed + errors; return j ? (perfect + 0.6 * good) / j * 100 : 100; }
function updateHud() {
  $('score').textContent = score.toLocaleString('it-IT');
  $('acc').textContent = accuracy().toFixed(1) + '%';
  $('combo').textContent = combo;
  $('comboBox').classList.toggle('zero', combo === 0);
  $('mult').textContent = multiplier() > 1 ? 'x' + multiplier() : '';
}
function noteColor(n, out) { return out.setHSL((0.86 + n.t * 0.0025 + (n.d ? 0.08 : 0)) % 1, 0.95, 0.6); }
function burst(n, ang) {
  const bz = noteZ(n.t - songTime());
  const s = L.ns * L.wpp * LAT;
  tmpC.copy(BLOCK_B).lerp(WHITE, 0.25);
  const px = -Math.sin(ang), py = Math.cos(ang);   // perpendicular to the swipe
  let made = 0;
  for (const sh of shards) {
    if (sh.life > 0) continue;
    const side = made === 0 ? 1 : -1;
    sh.life = 0.6; sh.c.copy(tmpC); sh.s = s;
    sh.p.set(n.wx * LAT, n.wy * LAT, bz);
    sh.v.set(px * side * 6 * s + Math.cos(ang) * 3 * s, py * side * 6 * s + Math.sin(ang) * 3 * s, 2);
    sh.r.set(0, 0, ang + (side > 0 ? 0 : Math.PI));
    sh.w.set((Math.random() - .5) * 6, (Math.random() - .5) * 6, side * 6);
    if (++made === 2) break;
  }
  for (let i = 0; i < 36; i++) {
    const p = parts[partHead]; partHead = (partHead + 1) % MAX_PARTS;
    const a = ang + (Math.random() < 0.5 ? 0 : Math.PI) + (Math.random() - 0.5) * 1.6, sp = (2 + Math.random() * 6) * s;
    p.life = p.max = 0.35 + Math.random() * 0.4; p.x = n.wx * LAT; p.y = n.wy * LAT; p.z = bz + 0.2;
    p.vx = Math.cos(a) * sp; p.vy = Math.sin(a) * sp; p.vz = Math.random() * 4;
    const c = Math.random() < 0.35 ? 1 : 0; p.r = c || tmpC.r; p.g = c || tmpC.g; p.b = c || tmpC.b;
  }
  const f = flashes.find(f => f.life <= 0) || flashes[0];
  f.life = 0.18; f.m.position.set(n.wx * LAT, n.wy * LAT, bz + 0.3); f.m.visible = true; f.s = s;
  flash = Math.min(1, flash + 0.6);
}
function update(dt, T) {
  while (nextIdx < notes.length && (notes[nextIdx].state || T - notes[nextIdx].t > LATE_GOOD)) {
    const n = notes[nextIdx];
    if (!n.state) {
      if (n.chain) chainFail(n.chain, n.ci === 0 ? 'MANCATA' : 'CATENA SPEZZATA', T);
      else { n.state = 2; n.missT = T; missed++; breakCombo('MANCATA'); }
    }
    nextIdx++;
  }
  const nowMs = performance.now();
  for (const k in blades) { const b = blades[k]; if (b.chain && nowMs - b.chain.t0 > CHAIN_STROKE * 1000) chainFail(b.chain.notes, 'CATENA SPEZZATA', T); }
  while (beatIdx < beats.length - 1 && beats[beatIdx + 1] <= T) beatIdx++;
  const P = beats[Math.min(beatIdx + 1, beats.length - 1)] - beats[beatIdx] || 0.476;
  corridorMat.uniforms.uLastBeat.value = beats[beatIdx]; corridorMat.uniforms.uP.value = P;
  if (T > charts.duration + 0.3 || (endTimer && (endTimer += dt) > 1.2)) finish();
}
function finish() {
  state = 'results'; stopSource();
  const acc = accuracy();
  $('grade').textContent = acc >= 95 ? 'S' : acc >= 88 ? 'A' : acc >= 78 ? 'B' : acc >= 65 ? 'C' : 'D';
  $('rScore').textContent = score.toLocaleString('it-IT');
  $('rCombo').textContent = maxCombo;
  $('rHits').textContent = perfect + ' / ' + good;
  $('rMiss').textContent = missed;
  $('rErr').textContent = errors;
  $('rAcc').textContent = acc.toFixed(1) + '%';
  const key = bestKey(), prev = +(store.get(key) || 0);
  if (score > prev) { store.set(key, score); $('rBest').textContent = '★ Nuovo record!'; }
  else $('rBest').textContent = 'Record: ' + prev.toLocaleString('it-IT');
  show('results');
}
// note depth: eased so the block slows down near the hit plane and keeps its size where you cut it
function noteZ(ttl) { if (ttl <= 0) return HIT_Z - ttl * 25; const u = ttl / approach; return HIT_Z + (SPAWN_Z - HIT_Z) * Math.pow(u, 1.45); }
// lateral factor so that a note is at its chart screen position exactly when it is at HIT_Z (perspective compensation)
const LAT = (CAM_D - HIT_Z) / CAM_D;
// screen position of a note at depth z
// on-screen size (px) of a note block at depth z, including the v4 size compensation
function noteScreenSize(n, z) { return L.ns * LAT * CAM_D / (CAM_D - z); }
function screenAt(n, z) {
  const k = LAT * CAM_D / (CAM_D - z);
  return [L.w / 2 + (n.sx - L.w / 2) * k, L.h / 2 + (n.sy - L.h / 2) * k];
}

// ---------- render loop ----------
let last = performance.now(), time = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000); last = now; time += dt;
  updateClock();
  const playing = state === 'playing' || state === 'paused';
  const T = playing ? songTime(now) : -10;
  if (state === 'playing') update(dt, T);
  if (analyser && state === 'playing') {
    analyser.getByteFrequencyData(freq);
    let lo = 0; for (let i = 1; i < 8; i++) lo += freq[i]; lo /= 7 * 255;
    pulse += (lo * lo * 1.6 - pulse) * 0.3;
  } else pulse *= 0.95;
  dim = Math.max(0, dim - dt * 2.2); missTint = Math.max(0, missTint - dt * 3); flash = Math.max(0, flash - dt * 5);
  const u = corridorMat.uniforms;
  u.uTime.value = time; u.uSong.value = playing ? T : time * 0.5; u.uPulse.value = pulse; u.uDim.value = dim; u.uMiss.value = missTint; u.uFlash.value = flash;
  if (!playing) { u.uLastBeat.value = 0; u.uP.value = 0.476; u.uSpeed.value = 50; }
  dirLight.intensity = 1.6 * (1 - 0.7 * dim);
  depthMat.uniforms.uPulse.value = pulse;

  const s = L.ns * L.wpp;
  let ni = 0; chainVis.length = 0;
  if (playing) {
    for (let i = Math.max(0, nextIdx - 6); i < notes.length && ni < MAX_NOTES; i++) {
      const n = notes[i];
      const ttl = n.t - T;
      if (ttl > approach) break;
      if (n.state === 1) continue;
      if (n.state === 2 && T - n.missT > 0.25) continue;
      const z = noteZ(ttl);
      const fade = Math.min(1, (approach - ttl) / (approach * 0.25));
      // cue: tone 0 (blue) -> 1 (pink) over the approach, reaching the pink well before the hit
      const shade = Math.pow(Math.min(1, Math.max(0, 1 - ttl / (approach * 0.85))), 1.2);
      // progressive brightening in the last ~0.35 s, then SUDDEN white flash peaking at ttl = 0 (perfect time)
      let fl;
      if (ttl > 0.35) fl = 0;
      else if (ttl > 0.025) { const q = 1 - ttl / 0.35; fl = 0.28 * q * q; }          // slow build-up
      else if (ttl > 0) fl = 0.26 + 0.74 * Math.pow(1 - ttl / 0.025, 2);           // sudden jump
      else if (ttl > -LATE_GOOD) fl = 1 - 0.25 * (-ttl / LATE_GOOD);                            // stays lit through the good window
      else fl = Math.max(0, 0.75 * (1 - (-ttl - LATE_GOOD) / 0.12));                        // missed: fades
      if (n.state === 2) fl *= Math.max(0, 1 - (T - n.missT) / 0.25);
      const breath = 1 + 0.16 * Math.exp(-Math.pow(ttl / 0.06, 2));                   // slight expand-contract around the hit
      const sc = s * (0.35 + 0.65 * fade) * breath * (n.state === 2 ? Math.max(0.01, 1 - (T - n.missT) / 0.25) : 1);
      if (n.chain) tmpE.set(0, 0, 0); else tmpE.set(0.25 * Math.sin(time * 3 + i), 0.25 * Math.cos(time * 2.4 + i), 0);
      tmpQ.setFromEuler(tmpE);
      if (n.chain && n.state === 0) { const [cx, cy] = screenAt(n, z); chainVis.push({ n, x: cx, y: cy, sz: noteScreenSize(n, z) * (0.35 + 0.65 * fade), a: fade, fl }); }
      tmpP.set(n.wx * LAT, n.wy * LAT, z); tmpS.setScalar(sc * LAT);
      tmpM.compose(tmpP, tmpQ, tmpS); noteMesh.setMatrixAt(ni, tmpM);
      att.nShade.setX(ni, shade); att.nFlash.setX(ni, fl);
      // halo (billboard)
      tmpS.setScalar(sc * LAT * (1 + 0.35 * fl)); tmpP.set(n.wx * LAT, n.wy * LAT, z + 0.4 * sc * LAT);
      tmpM.compose(tmpP, IDQ, tmpS); glowMesh.setMatrixAt(ni, tmpM);
      att.gShade.setX(ni, shade); att.gFlash.setX(ni, fl); att.gFade.setX(ni, fade);
      // floor shadow
      tmpP.set(n.wx * LAT, L.floorY + 0.02, z); tmpS.set(sc * LAT * 1.1, sc * LAT * 0.6, 1);
      tmpM.compose(tmpP, FLOORQ, tmpS); shadowMesh.setMatrixAt(ni, tmpM);
      ni++;
    }
  }
  noteMesh.count = glowMesh.count = shadowMesh.count = ni;
  for (const k in att) att[k].needsUpdate = true;
  for (const m of [noteMesh, glowMesh, shadowMesh]) { m.instanceMatrix.needsUpdate = true; }

  let si = 0;
  for (const sh of shards) {
    if (sh.life <= 0) continue;
    sh.life -= dt; sh.v.y -= 25 * sh.s * dt; sh.p.addScaledVector(sh.v, dt);
    sh.r.x += sh.w.x * dt; sh.r.y += sh.w.y * dt; sh.r.z += sh.w.z * dt;
    tmpQ.setFromEuler(sh.r); tmpS.setScalar(sh.s * Math.max(0.05, Math.min(1, sh.life / 0.3)));
    tmpM.compose(sh.p, tmpQ, tmpS); shardMesh.setMatrixAt(si, tmpM); shardMesh.setColorAt(si, sh.c); si++;
  }
  shardMesh.count = si; shardMesh.instanceMatrix.needsUpdate = true; if (shardMesh.instanceColor) shardMesh.instanceColor.needsUpdate = true;
  for (const f of flashes) {
    if (f.life <= 0) { f.m.visible = false; continue; }
    f.life -= dt; const k = Math.max(0, f.life / 0.18);
    f.m.scale.setScalar(f.s * (1.5 + 2.5 * (1 - k))); f.m.material.opacity = k;
  }
  for (let i = 0; i < MAX_PARTS; i++) {
    const p = parts[i], o = i * 3;
    if (p.life > 0) {
      p.life -= dt; p.vy -= 10 * s * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      const f = Math.max(0, p.life / p.max);
      pPos[o] = p.x; pPos[o + 1] = p.y; pPos[o + 2] = p.z; pCol[o] = p.r * f; pCol[o + 1] = p.g * f; pCol[o + 2] = p.b * f;
    } else pPos[o + 2] = 999;
  }
  pGeo.attributes.position.needsUpdate = true; pGeo.attributes.color.needsUpdate = true;
  if (state === 'playing') $('progressFill').style.width = Math.min(100, T / charts.duration * 100) + '%';
  renderer.render(scene, camera);
  drawFx(now, dt);
}

// 2D overlay: blade trails + hit texts
function drawTrail(b, now) {
  const pts = b.pts.filter(p => now - p.t < TRAIL_MS);
  b.pts = pts.length ? pts : b.pts.slice(-1);
  if (pts.length < 2) return;
  for (const [wd, col] of [[16, 'rgba(120,240,255,0.25)'], [7, 'rgba(180,255,255,0.7)'], [2.5, 'rgba(255,255,255,1)']]) {
    for (let i = 1; i < pts.length; i++) {
      const k = 1 - (now - pts[i].t) / TRAIL_MS;
      g2.strokeStyle = col; g2.lineWidth = wd * Math.max(0.15, k); g2.lineCap = 'round';
      g2.beginPath(); g2.moveTo(pts[i - 1].x, pts[i - 1].y); g2.lineTo(pts[i].x, pts[i].y); g2.stroke();
    }
  }
}
const chainVis = [];
// linked notes: glowing connector along the (curved) path + double chevrons showing the stroke direction
function drawChains() {
  if (!chainVis.length) return;
  const by = {};
  for (const v of chainVis) (by[v.n.c] = by[v.n.c] || []).push(v);
  g2.lineCap = 'round'; g2.lineJoin = 'round';
  for (const k in by) {
    const vs = by[k].sort((a, b) => a.n.ci - b.n.ci), a = Math.min(...vs.map(v => v.a));
    if (vs.length > 1) {
      const path = () => {
        g2.beginPath(); g2.moveTo(vs[0].x, vs[0].y);
        for (let i = 1; i < vs.length - 1; i++) { const mx = (vs[i].x + vs[i + 1].x) / 2, my = (vs[i].y + vs[i + 1].y) / 2; g2.quadraticCurveTo(vs[i].x, vs[i].y, mx, my); }
        g2.lineTo(vs[vs.length - 1].x, vs[vs.length - 1].y);
      };
      const w = vs[0].sz;
      for (const [lw, col] of [[0.55, `rgba(80,255,200,${0.16 * a})`], [0.22, `rgba(140,255,220,${0.45 * a})`], [0.07, `rgba(230,255,245,${0.9 * a})`]]) {
        g2.strokeStyle = col; g2.lineWidth = Math.max(1.5, w * lw); path(); g2.stroke();
      }
    }
    for (const v of vs) {
      const n = v.n, sz = v.sz, ang = Math.atan2(n.dy, n.dx);
      g2.save(); g2.translate(v.x, v.y); g2.rotate(ang);
      const u = sz * 0.17;
      g2.lineWidth = Math.max(2, sz * 0.075);
      for (const [off, alpha] of [[-u * 0.9, 0.75], [u * 0.5, 1]]) {
        g2.strokeStyle = `rgba(20,0,40,${0.55 * v.a * alpha})`; g2.lineWidth = Math.max(3, sz * 0.12);
        g2.beginPath(); g2.moveTo(off - u * 0.7, -u * 1.15); g2.lineTo(off + u * 0.55, 0); g2.lineTo(off - u * 0.7, u * 1.15); g2.stroke();
        g2.strokeStyle = `rgba(255,255,255,${v.a * alpha})`; g2.lineWidth = Math.max(2, sz * 0.065);
        g2.beginPath(); g2.moveTo(off - u * 0.7, -u * 1.15); g2.lineTo(off + u * 0.55, 0); g2.lineTo(off - u * 0.7, u * 1.15); g2.stroke();
      }
      g2.restore();
    }
  }
}
function drawFx(now, dt) {
  g2.clearRect(0, 0, L.w, L.h);
  drawChains();
  for (const k in blades) drawTrail(blades[k], now);
  for (let i = dying.length - 1; i >= 0; i--) { drawTrail(dying[i], now); if (dying[i].pts.every(p => now - p.t >= TRAIL_MS)) dying.splice(i, 1); }
  g2.font = '900 18px -apple-system,system-ui,sans-serif'; g2.textAlign = 'center';
  for (let i = texts.length - 1; i >= 0; i--) {
    const t = texts[i]; t.life -= dt; if (t.life <= 0) { texts.splice(i, 1); continue; }
    g2.fillStyle = `rgba(${t.c},${Math.min(1, t.life * 3)})`; g2.fillText(t.s, t.x, t.y - (0.5 - t.life) * 40);
  }
}

layout();
requestAnimationFrame(frame);
load();

window.__v4 = { screenAt, noteZ, noteScreenSize, HIT_Z, LAT };
window.__game = {
  get state() { return state; }, get T() { return songTime(); }, get notes() { return notes; }, get L() { return L; },
  get stats() { return { combo, maxCombo, score, perfect, good, missed, errors, acc: accuracy() }; }, start, songTime, get blades() { return blades; }, chainDir
};
window.addEventListener('error', ev => { if (!window.__loaded && $('play').textContent.startsWith('Caricamento')) { try { $('play').disabled = true; $('play').textContent = 'Errore: ' + (ev.message || 'avvio'); } catch (e) {} } });
load();
