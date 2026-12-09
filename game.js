import * as THREE from './vendor/three.module.min.js?v=20261209213237';

const V = window.APP_VERSION;
const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);

// ---------- constants ----------
const R = 4;                 // tunnel radius (world units)
const MOVE_R = 0.86;         // player clamp (normalized)
const HIT_R = 0.34;          // hit distance (normalized)
const GOOD = 0.12, PERFECT = 0.06;   // timing windows (s)
const SPAWN_Z = -70;         // where notes appear
const DIFF = { facile: { speed: 24 }, difficile: { speed: 30 } };
const MAX_NOTES = 48, MAX_SHARDS = 48, MAX_PARTS = 700;

// ---------- state ----------
let charts = null, audioBuf = null, ctx = null, analyser = null, freq = null, gain = null, src = null;
let difficulty = localStorage.getItem('tr_diff') || 'facile';
let calibMs = +(localStorage.getItem('tr_off') || 0);
let state = 'loading';       // loading | menu | playing | paused | results
let songStartCtx = 0, clockOff = null, notes = [], nextIdx = 0, beats = [], beatIdx = 0;
let px = 0, py = -0.3, sx = 0, sy = -0.3;   // input pos / smoothed pos (normalized)
let combo = 0, maxCombo = 0, score = 0, perfect = 0, good = 0, missed = 0, errors = 0;
let dim = 0, missTint = 0, pulse = 0, slashT = 9, slashDir = 1, endTimer = 0;
const keys = {};

// ---------- renderer / scene ----------
const canvas = $('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: devicePixelRatio < 2, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x05010f);
const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 200);
const CAM_POS = new THREE.Vector3(0, 1.5, 7.2), CAM_LOOK = new THREE.Vector3(0, -0.5, -14);
camera.position.copy(CAM_POS); camera.lookAt(CAM_LOOK);
scene.add(new THREE.AmbientLight(0xffffff, 0.55));
const keyLight = new THREE.PointLight(0xffffff, 60, 40, 1.2); keyLight.position.set(0, 2, 6); scene.add(keyLight);

// tunnel
const TLEN = 170;
const tunnelMat = new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false,
  uniforms: { uTime: { value: 0 }, uSong: { value: 0 }, uSpeed: { value: 24 }, uPulse: { value: 0 }, uDim: { value: 0 },
              uMiss: { value: 0 }, uLastBeat: { value: 0 }, uP: { value: 0.476 }, uLen: { value: TLEN } },
  vertexShader: `varying vec2 vUv; varying float vZ; void main(){ vUv=uv; vec4 w=modelMatrix*vec4(position,1.); vZ=w.z; gl_Position=projectionMatrix*viewMatrix*w; }`,
  fragmentShader: `
    varying vec2 vUv; varying float vZ;
    uniform float uTime,uSong,uSpeed,uPulse,uDim,uMiss,uLastBeat,uP;
    vec3 hsv(float h,float s,float v){ vec3 k=clamp(abs(mod(h*6.+vec3(0,4,2),6.)-3.)-1.,0.,1.); return v*mix(vec3(1.),k,s); }
    void main(){
      float a=vUv.x; float z=vZ;
      float tz=uSong+(-z)/uSpeed;                       // song time when this slice reaches the player
      float f=fract((tz-uLastBeat)/uP); float d=min(f,1.-f)*uP;
      float beatRing=exp(-d*d*900.);                      // bright ring that lands on every beat
      float sub=exp(-pow(abs(fract((tz-uLastBeat)/uP*2.)-.5)-.5,2.)*400.)*.25;
      float spiral=.5+.5*sin(a*6.2832*7.+z*.18-uTime*1.7);
      float grid=pow(.5+.5*sin(a*6.2832*24.),18.);
      float hue=fract(a+z*.008+uTime*.04+tz*.02);
      vec3 col=hsv(hue,.9,.10+.22*spiral*(.45+uPulse))+hsv(hue+.5,.75,.55)*(beatRing*(.6+.6*uPulse)+sub)+grid*.08*hsv(hue+.2,.7,1.);
      float fog=clamp(1.+z/75.,0.,1.); col*=fog*fog;
      col*=mix(1.,.25,smoothstep(-6.,8.,z));             // keep the walls next to the camera dark
      col*=1.-.75*uDim; col=mix(col,vec3(.9,0.,.08)*fog,uMiss*.55);
      gl_FragColor=vec4(col,1.);
    }`
});
const tunnel = new THREE.Mesh(new THREE.CylinderGeometry(R * 1.12, R * 1.12, TLEN, 64, 1, true), tunnelMat);
tunnel.rotation.x = Math.PI / 2; tunnel.position.z = 12 - TLEN / 2; scene.add(tunnel);

// entrance plane ring (movement area)
const planeRing = new THREE.Mesh(new THREE.RingGeometry(R * MOVE_R + 0.15, R * MOVE_R + 0.22, 96),
  new THREE.MeshBasicMaterial({ color: 0x66ffff, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false }));
scene.add(planeRing);

// notes (instanced cylinders, axis tangent to the circle)
const noteMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.42, 0.42, 1.4, 20), new THREE.MeshPhongMaterial({ color: 0xffffff, emissive: 0x555555, shininess: 90 }), MAX_NOTES);
noteMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); noteMesh.frustumCulled = false; scene.add(noteMesh);
const noteCaps = new THREE.InstancedMesh(new THREE.TorusGeometry(0.44, 0.07, 6, 20), new THREE.MeshBasicMaterial({ color: 0xffffff }), MAX_NOTES * 2);
noteCaps.frustumCulled = false; scene.add(noteCaps);
// landing markers on the entrance plane
const markMesh = new THREE.InstancedMesh(new THREE.RingGeometry(0.46, 0.53, 32), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }), MAX_NOTES);
markMesh.frustumCulled = false; scene.add(markMesh);
// shards (half cylinders)
const shardMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.42, 0.42, 1.4, 12, 1, false, 0, Math.PI), new THREE.MeshPhongMaterial({ color: 0xffffff, emissive: 0x333333, side: THREE.DoubleSide }), MAX_SHARDS);
shardMesh.frustumCulled = false; scene.add(shardMesh);
const shards = Array.from({ length: MAX_SHARDS }, () => ({ life: 0, p: new THREE.Vector3(), v: new THREE.Vector3(), r: new THREE.Euler(), w: new THREE.Vector3(), c: new THREE.Color() }));
// particles
function dotTex() {
  const c = document.createElement('canvas'); c.width = c.height = 32; const g = c.getContext('2d');
  const gr = g.createRadialGradient(16, 16, 0, 16, 16, 16); gr.addColorStop(0, '#fff'); gr.addColorStop(0.4, 'rgba(255,255,255,.8)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 32, 32); return new THREE.CanvasTexture(c);
}
const pGeo = new THREE.BufferGeometry();
const pPos = new Float32Array(MAX_PARTS * 3), pCol = new Float32Array(MAX_PARTS * 3);
pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3).setUsage(THREE.DynamicDrawUsage));
pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3).setUsage(THREE.DynamicDrawUsage));
const points = new THREE.Points(pGeo, new THREE.PointsMaterial({ size: 0.22, map: dotTex(), alphaTest: 0.01, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
points.frustumCulled = false; scene.add(points);
const parts = Array.from({ length: MAX_PARTS }, () => ({ life: 0, max: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, r: 1, g: 1, b: 1 }));
let partHead = 0;

// player: stylized flying warrior placeholder + sword
const player = new THREE.Group(); scene.add(player);
const figure = new THREE.Group(); figure.scale.setScalar(1.35); player.add(figure);
const glowMat = new THREE.MeshPhongMaterial({ color: 0x40ffe0, emissive: 0x0a6050 });
const body = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.75, 12), glowMat); body.rotation.x = Math.PI; figure.add(body);
const head = new THREE.Mesh(new THREE.SphereGeometry(0.17, 14, 10), glowMat); head.position.y = 0.5; figure.add(head);
const cape = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.3, 3, 1, true), new THREE.MeshBasicMaterial({ color: 0xff2aa0, side: THREE.DoubleSide })); cape.position.set(0, 0.12, 0.12); cape.rotation.x = -0.6; figure.add(cape);
const swordPivot = new THREE.Group(); swordPivot.position.set(0.25, 0.15, 0.1); figure.add(swordPivot);
const blade = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.5, 0.05), new THREE.MeshBasicMaterial({ color: 0xffffff })); blade.position.y = 0.85; swordPivot.add(blade);
const bladeGlow = new THREE.Mesh(new THREE.BoxGeometry(0.24, 1.55, 0.06), new THREE.MeshBasicMaterial({ color: 0x00ffff, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false })); bladeGlow.position.y = 0.85; swordPivot.add(bladeGlow);
const hilt = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.07, 0.07), new THREE.MeshBasicMaterial({ color: 0xffcc33 })); swordPivot.add(hilt);
const arc = new THREE.Mesh(new THREE.RingGeometry(1.1, 1.75, 32, 1, 0, Math.PI * 1.1), new THREE.MeshBasicMaterial({ color: 0x9ffcff, transparent: true, opacity: 0, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }));
figure.add(arc);
const reach = new THREE.Mesh(new THREE.RingGeometry(R * HIT_R - 0.05, R * HIT_R, 48), new THREE.MeshBasicMaterial({ color: 0x40ffe0, transparent: true, opacity: 0.25, blending: THREE.AdditiveBlending, depthWrite: false }));
player.add(reach);

const capC = new THREE.Color(), WHITE = new THREE.Color(1, 1, 1);
const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpE = new THREE.Euler(), tmpS = new THREE.Vector3(), tmpP = new THREE.Vector3(), tmpC = new THREE.Color();

function resize() {
  const w = innerWidth, h = innerHeight, asp = w / h;
  renderer.setSize(w, h, false);
  camera.aspect = asp;
  // fit the tunnel mouth both horizontally (portrait) and vertically (landscape)
  const need = (R * 1.02) / CAM_POS.z;
  const vfovFromH = 2 * Math.atan(need / asp) * 180 / Math.PI;
  camera.fov = Math.max(68, Math.min(110, vfovFromH));
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize); resize();

// ---------- audio clock ----------
function nowCtx(perfMs = performance.now()) {
  return perfMs / 1000 + clockOff;
}
function updateClock() {
  if (!ctx || ctx.state !== 'running') return;
  const raw = ctx.currentTime - performance.now() / 1000;
  if (clockOff === null || Math.abs(raw - clockOff) > 0.05) clockOff = raw;
  else clockOff += (raw - clockOff) * 0.05;          // smooth the coarse audio clock with perf.now
}
function latency() { return (ctx && (ctx.outputLatency || ctx.baseLatency)) || 0; }
function songTime(perfMs) {
  if (!ctx || clockOff === null) return -1;
  return nowCtx(perfMs) - songStartCtx - latency() - calibMs / 1000;
}

// ---------- loading ----------
async function load() {
  try {
    const [c, a] = await Promise.all([
      fetch('charts.json?v=' + V).then(r => r.json()),
      fetch('song.mp3?v=' + V).then(r => { if (!r.ok) throw new Error('song ' + r.status); return r.arrayBuffer(); })
    ]);
    charts = c;
    $('nf').textContent = c.charts.facile.length + ' note';
    $('nd').textContent = c.charts.difficile.length + ' note';
    ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    audioBuf = await new Promise((res, rej) => ctx.decodeAudioData(a, res, rej));
    window.__loaded = true;
    state = 'menu';
    $('play').disabled = false; $('play').textContent = 'Gioca';
  } catch (e) {
    $('play').textContent = 'Errore di caricamento'; console.error(e);
  }
}

// ---------- menu ----------
document.querySelectorAll('.diff').forEach(b => {
  b.classList.toggle('sel', b.dataset.d === difficulty);
  b.addEventListener('click', () => { difficulty = b.dataset.d; localStorage.setItem('tr_diff', difficulty);
    document.querySelectorAll('.diff').forEach(x => x.classList.toggle('sel', x === b)); showBest(); });
});
$('offset').value = calibMs; $('offv').textContent = calibMs + ' ms';
$('offset').addEventListener('input', e => { calibMs = +e.target.value; $('offv').textContent = (calibMs > 0 ? '+' : '') + calibMs + ' ms'; localStorage.setItem('tr_off', calibMs); });
function showBest() { const b = localStorage.getItem('tr_best_' + difficulty); $('best').textContent = b ? 'Record ' + (difficulty === 'facile' ? 'Facile' : 'Difficile') + ': ' + (+b).toLocaleString('it-IT') : ''; }
showBest();
$('play').addEventListener('click', start);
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
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}  // iOS: play even with silent switch
  await ctx.resume();
  stopSource();
  if (!analyser) {
    analyser = ctx.createAnalyser(); analyser.fftSize = 256; freq = new Uint8Array(analyser.frequencyBinCount);
    gain = ctx.createGain(); analyser.connect(gain); gain.connect(ctx.destination);
  }
  const t0 = Math.max(0, +(params.get('t0') || 0));
  notes = charts.charts[difficulty].map(n => ({ ...n, state: 0 })).filter(n => n.t > t0 + 0.8);
  beats = charts.beats; beatIdx = 0; nextIdx = 0;
  combo = maxCombo = score = perfect = good = missed = errors = 0;
  px = sx = 0; py = sy = -0.3; endTimer = 0;
  tunnelMat.uniforms.uSpeed.value = DIFF[difficulty].speed;
  src = ctx.createBufferSource(); src.buffer = audioBuf; src.connect(analyser);
  const at = ctx.currentTime + 0.15;
  src.start(at, t0);
  songStartCtx = at - t0;
  clockOff = null; updateClock();
  src.onended = () => { if (state === 'playing') endTimer = 0.01; };
  state = 'playing'; show(null); updateHud(true);
  $('hintL').classList.remove('fade'); $('hintR').classList.remove('fade');
  setTimeout(() => { $('hintL').classList.add('fade'); $('hintR').classList.add('fade'); }, 5000);
}
function pause() { if (state !== 'playing') return; state = 'paused'; ctx.suspend(); show('pause'); releasePad(); }
async function resume() { if (state !== 'paused') return; await ctx.resume(); clockOff = null; updateClock(); state = 'playing'; show(null); }
document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });

// ---------- input ----------
const game = $('game');
let padId = null, padX = 0, padY = 0, padCX = 0, padCY = 0;
const pad = $('pad'), padDot = $('padDot');
function padScale() { return Math.min(innerWidth, innerHeight) * 0.42; }
function releasePad() { padId = null; pad.style.display = 'none'; }
game.addEventListener('pointerdown', e => {
  if (state !== 'playing') return;
  e.preventDefault();
  const leftSide = e.clientX < innerWidth / 2;
  if (leftSide && padId === null && !(e.pointerType === 'mouse' && e.button !== 0)) {
    padId = e.pointerId; padX = padCX = e.clientX; padY = padCY = e.clientY;
    pad.style.display = 'block'; pad.style.left = padCX + 'px'; pad.style.top = padCY + 'px'; padDot.style.transform = '';
    try { game.setPointerCapture(e.pointerId); } catch (_) {}
  } else if (!leftSide || e.pointerType === 'mouse') {
    slash(e.timeStamp);
  }
}, { passive: false });
game.addEventListener('pointermove', e => {
  if (e.pointerId !== padId) return;
  e.preventDefault();
  const s = padScale();
  px += (e.clientX - padX) / s; py -= (e.clientY - padY) / s;  // relative, like a trackpad
  padX = e.clientX; padY = e.clientY;
  clampPos();
  let dx = padX - padCX, dy = padY - padCY; const d = Math.hypot(dx, dy);
  if (d > 44) { dx *= 44 / d; dy *= 44 / d; }
  padDot.style.transform = `translate(${dx}px,${dy}px)`;
}, { passive: false });
const endPtr = e => { if (e.pointerId === padId) releasePad(); };
game.addEventListener('pointerup', endPtr); game.addEventListener('pointercancel', endPtr);
for (const ev of ['touchstart', 'touchmove', 'touchend']) game.addEventListener(ev, e => { if (e.target.id !== 'pauseBtn') e.preventDefault(); }, { passive: false });
for (const ev of ['gesturestart', 'gesturechange', 'dblclick', 'contextmenu']) document.addEventListener(ev, e => e.preventDefault(), { passive: false });
addEventListener('keydown', e => {
  keys[e.code] = true;
  if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) slash(e.timeStamp); }
  if ((e.code === 'Escape' || e.code === 'KeyP') && !e.repeat) state === 'playing' ? pause() : state === 'paused' && resume();
});
addEventListener('keyup', e => { keys[e.code] = false; });
function clampPos() { const r = Math.hypot(px, py); if (r > MOVE_R) { px *= MOVE_R / r; py *= MOVE_R / r; } }

// ---------- gameplay ----------
function slash(perfMs) {
  if (state !== 'playing') return;
  const T = songTime(perfMs);
  slashT = 0; slashDir = -slashDir;
  let best = null, bestCost = 1e9, nearest = null;
  for (let i = nextIdx; i < notes.length; i++) {
    const n = notes[i];
    if (n.t - T > GOOD) break;
    if (n.state || Math.abs(n.t - T) > GOOD) continue;
    const d = Math.hypot(n.x - sx, n.y - sy);
    if (d <= HIT_R) { const cost = Math.abs(n.t - T) / GOOD + d / HIT_R; if (cost < bestCost) { bestCost = cost; best = n; } }
    else nearest = n;
  }
  if (best) hit(best, Math.abs(best.t - T));
  else { errors++; breakCombo(nearest ? 'TROPPO LONTANO' : 'FUORI TEMPO'); }
}
function hit(n, dt) {
  n.state = 1;
  const isPerfect = dt <= PERFECT;
  isPerfect ? perfect++ : good++;
  combo++; maxCombo = Math.max(maxCombo, combo);
  score += (isPerfect ? 300 : 120) * multiplier();
  judge(isPerfect ? 'PERFETTO' : 'BUONO', isPerfect ? '#ffff40' : '#40ffff');
  burst(n);
  const cb = $('comboBox'); cb.classList.add('bump'); setTimeout(() => cb.classList.remove('bump'), 80);
  updateHud();
}
function multiplier() { return 1 + Math.min(3, Math.floor(combo / 10)); }
function breakCombo(text) {
  combo = 0; dim = 1; missTint = 1;
  const v = $('vignette'); v.classList.remove('on'); void v.offsetWidth; v.classList.add('on');
  judge(text, '#ff3050');
  updateHud();
}
function judge(text, color) { const j = $('judge'); j.textContent = text; j.style.color = color; j.classList.remove('show'); void j.offsetWidth; j.classList.add('show'); }
function accuracy() {
  const judged = perfect + good + missed + errors;
  return judged ? (perfect + 0.6 * good) / judged * 100 : 100;
}
function updateHud() {
  $('score').textContent = score.toLocaleString('it-IT');
  $('acc').textContent = accuracy().toFixed(1) + '%';
  $('combo').textContent = combo;
  $('comboBox').classList.toggle('zero', combo === 0);
  $('mult').textContent = multiplier() > 1 ? 'x' + multiplier() : '';
}
function noteColor(n, out) { return out.setHSL((0.55 + Math.atan2(n.y, n.x) / (2 * Math.PI) + 1) % 1, 0.95, 0.6); }
function burst(n) {
  const x = n.x * R, y = n.y * R;
  noteColor(n, tmpC);
  const ang = Math.atan2(n.y, n.x);
  let made = 0;
  for (const s of shards) {
    if (s.life > 0) continue;
    const side = made === 0 ? 1 : -1;
    s.life = 0.7; s.c.copy(tmpC);
    s.p.set(x, y, 0);
    const nx = Math.cos(ang + Math.PI / 2 * slashDir), ny = Math.sin(ang + Math.PI / 2 * slashDir);
    s.v.set(nx * side * 5 + Math.cos(ang) * 1.5, ny * side * 5 + Math.sin(ang) * 1.5 + 1.5, 4);
    s.r.set(0, 0, ang + (side > 0 ? 0 : Math.PI)); s.w.set((Math.random() - .5) * 10, (Math.random() - .5) * 10, side * 8);
    if (++made === 2) break;
  }
  for (let i = 0; i < 40; i++) {
    const p = parts[partHead]; partHead = (partHead + 1) % MAX_PARTS;
    const a = Math.random() * Math.PI * 2, sp = 3 + Math.random() * 7;
    p.life = p.max = 0.4 + Math.random() * 0.5; p.x = x; p.y = y; p.z = 0;
    p.vx = Math.cos(a) * sp; p.vy = Math.sin(a) * sp; p.vz = Math.random() * 6 - 1;
    const c = Math.random() < 0.3 ? 1 : 0; p.r = c || tmpC.r; p.g = c || tmpC.g; p.b = c || tmpC.b;
  }
}

function update(dt, T) {
  // keyboard movement
  const kx = (keys.KeyD || keys.ArrowRight ? 1 : 0) - (keys.KeyA || keys.ArrowLeft ? 1 : 0);
  const ky = (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0);
  if (kx || ky) { const l = Math.hypot(kx, ky); px += kx / l * 1.9 * dt; py += ky / l * 1.9 * dt; clampPos(); }
  const k = 1 - Math.exp(-30 * dt); sx += (px - sx) * k; sy += (py - sy) * k;

  // passed notes
  while (nextIdx < notes.length && (notes[nextIdx].state || T - notes[nextIdx].t > GOOD)) {
    const n = notes[nextIdx];
    if (!n.state) { n.state = 2; missed++; breakCombo('MANCATA'); }
    nextIdx++;
  }
  // beat tracking for the tunnel rings
  while (beatIdx < beats.length - 1 && beats[beatIdx + 1] <= T) beatIdx++;
  const P = beats[Math.min(beatIdx + 1, beats.length - 1)] - beats[beatIdx] || 0.476;
  tunnelMat.uniforms.uLastBeat.value = beats[beatIdx]; tunnelMat.uniforms.uP.value = P;

  if (T > charts.duration + 0.3 || (endTimer && (endTimer += dt) > 1.2)) finish();
}

function finish() {
  state = 'results'; stopSource(); releasePad();
  const acc = accuracy();
  const g = acc >= 95 ? 'S' : acc >= 88 ? 'A' : acc >= 78 ? 'B' : acc >= 65 ? 'C' : 'D';
  $('grade').textContent = g;
  $('rScore').textContent = score.toLocaleString('it-IT');
  $('rCombo').textContent = maxCombo;
  $('rHits').textContent = perfect + ' / ' + good;
  $('rMiss').textContent = missed;
  $('rErr').textContent = errors;
  $('rAcc').textContent = acc.toFixed(1) + '%';
  const key = 'tr_best_' + difficulty, prev = +(localStorage.getItem(key) || 0);
  if (score > prev) { localStorage.setItem(key, score); $('rBest').textContent = '★ Nuovo record!'; }
  else $('rBest').textContent = 'Record: ' + prev.toLocaleString('it-IT');
  show('results');
}

// ---------- render loop ----------
let last = performance.now(), time = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000); last = now; time += dt;
  updateClock();
  let T = -10;
  if (state === 'playing' || state === 'paused') T = songTime(now);
  if (state === 'playing') update(dt, T);

  // music energy
  if (analyser && state === 'playing') {
    analyser.getByteFrequencyData(freq);
    let lo = 0; for (let i = 1; i < 8; i++) lo += freq[i]; lo /= 7 * 255;
    pulse += (lo * lo * 1.6 - pulse) * 0.3;
  } else pulse *= 0.95;
  dim = Math.max(0, dim - dt * 2.2); missTint = Math.max(0, missTint - dt * 3);
  const u = tunnelMat.uniforms;
  u.uTime.value = time; u.uSong.value = state === 'menu' || state === 'loading' ? time * 0.6 : T; u.uPulse.value = pulse; u.uDim.value = dim; u.uMiss.value = missTint;
  if (state === 'menu' || state === 'loading') { u.uLastBeat.value = 0; u.uP.value = 0.476; }
  keyLight.intensity = 60 * (1 - 0.7 * dim);
  planeRing.material.opacity = 0.25 + 0.4 * pulse;

  // player
  player.position.set(sx * R, sy * R, 0);
  player.rotation.z = -(px - sx) * 2; player.position.y += Math.sin(time * 3) * 0.06;
  slashT += dt;
  const sw = Math.min(1, slashT / 0.13);
  const swing = slashT < 0.13 ? (1 - Math.pow(1 - sw, 3)) : Math.max(0, 1 - (slashT - 0.13) / 0.2);
  swordPivot.rotation.z = slashDir > 0 ? 0.5 - swing * 2.6 : -0.5 + swing * 2.6 - 1.0 * swing;
  arc.material.opacity = slashT < 0.18 ? (1 - slashT / 0.18) * 0.8 : 0;
  arc.rotation.z = slashDir > 0 ? -0.5 : 2.6; arc.scale.x = slashDir;
  reach.material.opacity = 0.18 + 0.25 * pulse;

  // notes
  const speed = DIFF[difficulty].speed;
  let ni = 0, mi = 0, ci = 0;
  if (state === 'playing' || state === 'paused') {
    for (let i = nextIdx; i < notes.length && ni < MAX_NOTES; i++) {
      const n = notes[i];
      const z = -(n.t - T) * speed;
      if (z < SPAWN_Z) break;
      if (n.state) continue;
      const x = n.x * R, y = n.y * R, ang = Math.atan2(n.y, n.x);
      tmpE.set(0, 0, ang + Math.sin(time * 2 + i) * 0.15); tmpQ.setFromEuler(tmpE);
      const grow = Math.min(1, (z - SPAWN_Z) / 10);
      tmpS.setScalar(grow); tmpP.set(x, y, z);
      tmpM.compose(tmpP, tmpQ, tmpS); noteMesh.setMatrixAt(ni, tmpM);
      noteColor(n, tmpC); noteMesh.setColorAt(ni, tmpC);
      // glowing rings at both ends of the cylinder
      for (const sgn of [-1, 1]) {
        tmpP.set(x - Math.sin(ang) * 0.7 * sgn * grow, y + Math.cos(ang) * 0.7 * sgn * grow, z);
        tmpE.set(Math.PI / 2, 0, ang, 'ZXY'); tmpQ.setFromEuler(tmpE);
        tmpM.compose(tmpP, tmpQ, tmpS); noteCaps.setMatrixAt(ci, tmpM);
        noteCaps.setColorAt(ci, capC.copy(tmpC).lerp(WHITE, 0.6)); ci++;
      }
      tmpE.set(0, 0, 0); tmpQ.identity();
      ni++;
      // landing marker on the entrance plane, shrinking as the note approaches
      const ttl = n.t - T;
      if (ttl < 1.4 && mi < MAX_NOTES) {
        const s = 1 + Math.max(0, ttl) * 0.7;
        tmpS.setScalar(s); tmpP.set(x, y, 0.02);
        tmpM.compose(tmpP, tmpQ, tmpS); markMesh.setMatrixAt(mi, tmpM);
        const near = Math.hypot(n.x - sx, n.y - sy) <= HIT_R;
        const br = 0.6 * Math.max(0.1, 1 - ttl / 1.4);
        tmpC.set(near ? 0x60ff90 : 0xffffff).multiplyScalar(br); markMesh.setColorAt(mi, tmpC); mi++;
      }
    }
  }
  noteMesh.count = ni; noteCaps.count = ci; markMesh.count = mi;
  noteMesh.instanceMatrix.needsUpdate = true; noteCaps.instanceMatrix.needsUpdate = true; markMesh.instanceMatrix.needsUpdate = true;
  if (noteMesh.instanceColor) noteMesh.instanceColor.needsUpdate = true;
  if (noteCaps.instanceColor) noteCaps.instanceColor.needsUpdate = true;
  if (markMesh.instanceColor) markMesh.instanceColor.needsUpdate = true;

  // shards
  let si = 0;
  for (const s of shards) {
    if (s.life <= 0) continue;
    s.life -= dt;
    s.v.y -= 9 * dt; s.p.addScaledVector(s.v, dt);
    s.r.x += s.w.x * dt; s.r.y += s.w.y * dt; s.r.z += s.w.z * dt;
    tmpQ.setFromEuler(s.r); tmpS.setScalar(Math.max(0.01, s.life / 0.7));
    tmpM.compose(s.p, tmpQ, tmpS); shardMesh.setMatrixAt(si, tmpM); shardMesh.setColorAt(si, s.c); si++;
  }
  shardMesh.count = si; shardMesh.instanceMatrix.needsUpdate = true; if (shardMesh.instanceColor) shardMesh.instanceColor.needsUpdate = true;
  // particles
  for (let i = 0; i < MAX_PARTS; i++) {
    const p = parts[i], o = i * 3;
    if (p.life > 0) {
      p.life -= dt; p.vy -= 6 * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      const f = Math.max(0, p.life / p.max);
      pPos[o] = p.x; pPos[o + 1] = p.y; pPos[o + 2] = p.z; pCol[o] = p.r * f; pCol[o + 1] = p.g * f; pCol[o + 2] = p.b * f;
    } else { pPos[o + 2] = 999; }
  }
  pGeo.attributes.position.needsUpdate = true; pGeo.attributes.color.needsUpdate = true;

  // camera sway toward the player, subtle
  camera.position.set(CAM_POS.x + sx * 0.6, CAM_POS.y + sy * 0.35, CAM_POS.z);
  camera.lookAt(CAM_LOOK.x + sx * 0.8, CAM_LOOK.y + sy * 0.5, CAM_LOOK.z);
  if (state === 'playing') $('progressFill').style.width = Math.min(100, T / charts.duration * 100) + '%';

  renderer.render(scene, camera);
}
requestAnimationFrame(frame);
load();

// test/debug hooks
window.__game = {
  get state() { return state; }, get T() { return songTime(); }, get notes() { return notes; },
  get stats() { return { combo, maxCombo, score, perfect, good, missed, errors, acc: accuracy() }; },
  get pos() { return [sx, sy]; }, setPos(x, y) { px = sx = x; py = sy = y; clampPos(); },
  slash: () => slash(performance.now()), start, songTime
};
