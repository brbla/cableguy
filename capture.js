import { BOARD, PORTS, LEDS } from './board.js';
import { analyze } from './quality.js';
import { classify } from './cable.js';
import { L, LANG, setLang, translatePage } from './i18n.js';
import { TASKS, taskDone } from './tasks.js';

const $ = (id) => document.getElementById(id);
const video = $('video'), still = $('still'), overlay = $('overlay'), stage = $('stage');
const ctx = overlay.getContext('2d');

const CROP_MARGIN = 0.12;            // okraj kolem desky ve výřezu, podíl šířky rámečku
const SIZES = { S: 0.62, M: 0.72, L: 0.82 };
const JPEG_QUALITY = 0.92;
const ANALYSIS_WIDTH = 800;          // šířka zmenšeného výřezu pro hodnocení fotky
const LIVE_WIDTH = 480;              // šířka výřezu pro živou analýzu

const store = {
  get(key, def) { try { return JSON.parse(localStorage.getItem('capture.' + key)) ?? def; } catch { return def; } },
  set(key, val) { localStorage.setItem('capture.' + key, JSON.stringify(val)); },
};

// Režim: veřejná verze (jen vyhodnocení kabelu) nebo ?dev (focení trénovacích fotek – úkoly,
// porty, poznámka, Auto, nahrávání na server). ?dev se pamatuje, ?dev=0 ho vypne.
// Klíč pro nahrávání přichází v odkazu ?k=…, pamatuje se a zapne ?dev.
const params = new URLSearchParams(location.search);
const urlKey = params.get('k');
if (urlKey) { store.set('key', urlKey); store.set('dev', true); }
if (params.has('dev')) store.set('dev', params.get('dev') !== '0');
if (urlKey || params.has('dev')) history.replaceState(null, '', location.pathname);
// zařízení s klíčem (focení) a lokální fotoserver tools/serve.py (port 8443) začínají v dev
const DEV = store.get('dev', !!store.get('key', '') || location.port === '8443');
document.body.classList.toggle('dev', DEV);
if (DEV) setLang('cs', false);                 // dev režim (focení) zůstává česky
translatePage();

const state = {
  portA: store.get('portA', 'A_USBA3'),
  portB: store.get('portB', 'B_USBB3'),
  size: store.get('size', 'M'),
  schema: store.get('schema', true),
  task: store.get('task', ''),
  key: store.get('key', ''),
  names: store.get('names', []),     // uložené soubory (pro postup úkolů)
  source: null,
  pending: null,                     // { blob, name, report }
  count: 0,
  // Auto: false = vypnuto, 'save' = fotí a rovnou ukládá, 'review' = fotí a ukáže náhled k potvrzení
  auto: ((v) => (v === true ? 'save' : v || false))(store.get('auto', false)),
  autoBusy: false,
  lastAutoKey: '',
  lastAutoTime: 0,
  live: null,                        // stabilizovaný výsledek živé analýzy
  history: [],
  lastAuto: { A: null, B: null },
};

// ---------- Volba portů ----------

const SHORT = {
  NONE: 'bez',
  A_USBA3: 'A 3.0', A_USBA2: 'A 2.0', A_USBC: 'C',
  B_USBB3: 'a B3', B_USBC: 'b C', B_MICROB3: 'c µB3',
  B_MINIB: 'd mini', B_LIGHTNING: 'e Ltng', B_MICROB2: 'f µB2',
};

// Celé názvy konektorů pro veřejnou verzi
const NAMES = {
  A_USBA3: 'USB-A 3.0', A_USBA2: 'USB-A 2.0', A_USBC: 'USB-C',
  B_USBB3: 'USB-B 3.0', B_USBC: 'USB-C', B_MICROB3: 'micro-B 3.0',
  B_MINIB: 'mini-B', B_LIGHTNING: 'Lightning', B_MICROB2: 'micro-B',
};

function buildPortRow(el, side, ids) {
  el.classList.add('side-label');
  el.dataset.side = side;
  for (const id of ids) {
    const b = document.createElement('button');
    b.className = 'port';
    b.textContent = SHORT[id];
    b.dataset.id = id;
    b.dataset.side = side;
    b.addEventListener('click', () => setPorts(side === 'A' ? id : state.portA, side === 'B' ? id : state.portB));
    el.appendChild(b);
  }
}

function setPorts(a, b) {
  state.portA = a; state.portB = b;
  store.set('portA', a); store.set('portB', b);
  for (const btn of document.querySelectorAll('button.port')) {
    btn.classList.toggle('sel', btn.dataset.id === (btn.dataset.side === 'A' ? a : b));
  }
  draw();
}

buildPortRow($('portsA'), 'A', ['A_USBA3', 'A_USBA2', 'A_USBC', 'NONE']);
buildPortRow($('portsB'), 'B', ['B_USBB3', 'B_USBC', 'B_MICROB3', 'B_MINIB', 'B_LIGHTNING', 'B_MICROB2', 'NONE']);
setPorts(state.portA, state.portB);

$('note').value = store.get('note', '');
$('note').addEventListener('input', (e) => store.set('note', e.target.value));

// ---------- Úkoly ----------

const currentTask = () => TASKS.find((t) => t.id === state.task) || null;

function renderTasks() {
  const sel = $('task');
  sel.innerHTML = '';
  const free = new Option('Volné focení (bez úkolu)', '');
  sel.add(free);
  let doneAll = 0;
  for (const t of TASKS) {
    const done = Math.min(taskDone(t, state.names), t.count);
    doneAll += done;
    const mark = done >= t.count ? '✓' : `${done}/${t.count}`;
    sel.add(new Option(`${mark}  ${t.title}`, t.id));
  }
  const total = TASKS.reduce((s, t) => s + t.count, 0);
  free.text = `Úkoly: hotovo ${doneAll}/${total} – vyber…`;
  sel.value = state.task;
  showTaskHint();
}

function showTaskHint() {
  const t = currentTask();
  $('hint').textContent = t ? t.how : 'Baterie nahoře · telefon kolmo nad deskou';
}

$('task').addEventListener('change', (e) => {
  state.task = e.target.value;
  store.set('task', state.task);
  const t = currentTask();
  if (t) {
    if (t.a || t.b) setPorts(t.a || state.portA, t.b || state.portB);
    $('note').value = t.note;
    store.set('note', t.note);
  }
  showTaskHint();
});

// Po uložení všech fotek úkolu přejít na další nehotový.
function advanceTaskIfDone() {
  const t = currentTask();
  if (!t || taskDone(t, state.names) < t.count) return;
  const next = TASKS.find((x) => taskDone(x, state.names) < x.count);
  if (!next) return;
  $('task').value = next.id;
  $('task').dispatchEvent(new Event('change'));
}

async function syncNames() {
  try {
    const res = await fetch(`upload.php?list=1&k=${encodeURIComponent(state.key)}`, { cache: 'no-store' });
    if (!res.ok) return;
    const { names } = await res.json();
    state.names = [...new Set([...state.names, ...names])];
    store.set('names', state.names);
  } catch { /* offline nebo statický hosting */ }
  renderTasks();
}

// ---------- Geometrie rámečku ----------

function frameRect() {
  const w = stage.clientWidth, h = stage.clientHeight;
  let fw = w * SIZES[state.size];
  let fh = fw / BOARD.aspect;
  // nahoře nápověda (~34 px), dole popisky portů a bublina s výsledkem (~120 px) – nesmí zakrýt kartu
  const TOP = 34, BOTTOM = 120;
  const maxH = h - TOP - BOTTOM;
  if (fh > maxH) { fh = maxH; fw = fh * BOARD.aspect; }
  return { x: (w - fw) / 2, y: TOP + (maxH - fh) / 2, w: fw, h: fh };
}

function cropRect(f) {
  const m = f.w * CROP_MARGIN;
  return { x: f.x - m, y: f.y - m, w: f.w + 2 * m, h: f.h + 2 * m };
}

// Mapování obrazovka → pixely zdroje při object-fit: cover
function sourceMapping() {
  const src = state.source;
  if (!src) return null;
  const sw = src === video ? video.videoWidth : still.naturalWidth;
  const sh = src === video ? video.videoHeight : still.naturalHeight;
  if (!sw || !sh) return null;
  const ew = stage.clientWidth, eh = stage.clientHeight;
  const scale = Math.max(ew / sw, eh / sh);
  return { sw, sh, scale, ox: (ew - sw * scale) / 2, oy: (eh - sh * scale) / 2 };
}

// ---------- Kreslení overlaye ----------

function portRect(p, f) {
  const depth = 0.04 * f.w;
  if (p.edge === 'bottom') {
    const len = p.span * f.w;
    return { x: f.x + p.pos * f.w - len / 2, y: f.y + f.h - depth / 2, w: len, h: depth };
  }
  const len = p.span * f.h;
  const x = p.edge === 'left' ? f.x - depth / 2 : f.x + f.w - depth / 2;
  return { x, y: f.y + p.pos * f.h - len / 2, w: depth, h: len };
}

function draw() {
  const dpr = window.devicePixelRatio || 1;
  const w = stage.clientWidth, h = stage.clientHeight;
  if (overlay.width !== Math.round(w * dpr) || overlay.height !== Math.round(h * dpr)) {
    overlay.width = Math.round(w * dpr);
    overlay.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const f = frameRect();
  const c = cropRect(f);

  // Ztmavení mimo výřez, slabší ztmavení v okraji výřezu
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  ctx.rect(c.x, c.y, c.w, c.h);
  ctx.fill('evenodd');
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.beginPath();
  ctx.rect(c.x, c.y, c.w, c.h);
  ctx.rect(f.x, f.y, f.w, f.h);
  ctx.fill('evenodd');

  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = 1;
  ctx.strokeRect(c.x, c.y, c.w, c.h);
  ctx.setLineDash([]);

  // Obrys desky + rohové značky
  ctx.strokeStyle = 'rgba(255,255,255,0.5)';
  ctx.lineWidth = 1;
  ctx.strokeRect(f.x, f.y, f.w, f.h);
  ctx.strokeStyle = '#ffd84a';
  ctx.lineWidth = 4;
  const k = Math.min(f.w, f.h) * 0.12;
  for (const [cx, cy, dx, dy] of [[f.x, f.y, 1, 1], [f.x + f.w, f.y, -1, 1], [f.x, f.y + f.h, 1, -1], [f.x + f.w, f.y + f.h, -1, -1]]) {
    ctx.beginPath();
    ctx.moveTo(cx + dx * k, cy);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy + dy * k);
    ctx.stroke();
  }

  // deska baterií dolů: schéma i porty otočit o 180° kolem středu rámečku, ať sedí na desku
  const flip = state.live?.turn === 180;
  if (flip) { ctx.save(); ctx.translate(f.x + f.w / 2, f.y + f.h / 2); ctx.rotate(Math.PI); ctx.translate(-(f.x + f.w / 2), -(f.y + f.h / 2)); }
  if (state.schema) drawSchema(ctx, f);
  drawPorts(f);
  if (flip) ctx.restore();
  if (state.live) drawLive(f);
}

function drawLive(f) {
  const { leds, ports } = state.live;
  const r = Math.max(4, f.w * 0.018);
  ctx.lineWidth = 2.5;
  for (const l of leds) {
    if (l.state === 'off') continue;
    ctx.strokeStyle = l.state === 'on' ? '#30d158' : '#ffd84a';
    ctx.beginPath();
    ctx.arc(f.x + l.nx * f.w, f.y + l.ny * f.h, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.strokeStyle = '#30d158';
  ctx.lineWidth = 3;
  for (const id of [ports.A, ports.B]) {
    const p = PORTS.find((x) => x.id === id);
    if (!p) continue;
    let pr = portRect(p, f);
    if (state.live.turn === 180) pr = { ...pr, x: 2 * f.x + f.w - pr.x - pr.w, y: 2 * f.y + f.h - pr.y - pr.h };
    ctx.strokeRect(pr.x - 3, pr.y - 3, pr.w + 6, pr.h + 6);
  }
}

function drawSchema(g, f) {
  const X = (nx) => f.x + nx * f.w, Y = (ny) => f.y + ny * f.h;
  g.strokeStyle = 'rgba(255,216,74,0.8)';
  g.lineWidth = 1.5;

  // Baterie – nejdůležitější orientační bod
  const b = BOARD.battery;
  g.beginPath();
  g.arc(X(b.x), Y(b.y), b.r * f.w, 0, Math.PI * 2);
  g.stroke();
  g.fillStyle = 'rgba(255,216,74,0.9)';
  g.font = `600 ${Math.max(10, f.w * 0.035)}px -apple-system, system-ui, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('CR2032', X(b.x), Y(b.y));

  for (const [r, label] of [[BOARD.switch, 'SW'], [BOARD.vin, 'Vin']]) {
    g.strokeRect(X(r.x - r.w / 2), Y(r.y - r.h / 2), r.w * f.w, r.h * f.h);
    g.font = `${Math.max(9, f.w * 0.028)}px -apple-system, system-ui, sans-serif`;
    g.fillText(label, X(r.x), Y(r.y + r.h / 2) + f.w * 0.025);
  }

  const r = Math.max(2, f.w * 0.009);
  g.strokeStyle = 'rgba(255,90,90,0.9)';
  for (const led of LEDS) {
    g.beginPath();
    g.arc(X(led.x), Y(led.y), r, 0, Math.PI * 2);
    g.stroke();
  }
  g.fillStyle = 'rgba(255,140,140,0.9)';
  g.font = `${Math.max(8, f.w * 0.026)}px -apple-system, system-ui, sans-serif`;
  const first = LEDS[0];
  g.fillText('B', X(first.x), Y(first.y) - r - f.w * 0.02);
  g.fillText('A', X(LEDS[12].x), Y(first.y) - r - f.w * 0.02);
  g.textAlign = 'right';
  g.fillText('ID', X(LEDS[24].x) - r - 3, Y(LEDS[24].y));
  g.fillText('SH', X(LEDS[25].x) - r - 3, Y(LEDS[25].y) + 2);
}

function drawPorts(f) {
  const fontPx = Math.max(10, Math.min(12, f.w * 0.032));
  ctx.font = `600 ${fontPx}px -apple-system, system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  for (const p of PORTS) {
    const sel = DEV ? p.id === state.portA || p.id === state.portB
      : !!state.live && (p.id === state.live.ports.A || p.id === state.live.ports.B);
    const r = portRect(p, f);
    ctx.fillStyle = sel ? 'rgba(10,132,255,0.85)' : 'rgba(255,255,255,0.15)';
    ctx.strokeStyle = sel ? '#0a84ff' : 'rgba(255,255,255,0.6)';
    ctx.lineWidth = sel ? 2 : 1;
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeRect(r.x, r.y, r.w, r.h);

    ctx.fillStyle = sel ? '#4da3ff' : 'rgba(255,255,255,0.8)';
    const label = SHORT[p.id];
    if (p.edge === 'left') {
      ctx.textAlign = 'right';
      ctx.fillText(label, r.x - 3, r.y + r.h / 2);
    } else if (p.edge === 'right') {
      ctx.textAlign = 'left';
      ctx.fillText(label, r.x + r.w + 3, r.y + r.h / 2);
    } else {
      ctx.textAlign = 'center';
      ctx.fillText(label, r.x + r.w / 2, r.y + r.h + fontPx * 0.9);
    }
  }
}

// ---------- Zdroje obrazu ----------

function setInfo(text) { $('info').textContent = text; }

async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    setInfo(L('Kamera není dostupná (je potřeba HTTPS). Použij „Soubor“.', 'Camera not available (HTTPS required). Use “File”.'));
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } },
    });
    video.srcObject = stream;
    await video.play();
    still.hidden = true;
    video.hidden = false;
    state.source = video;
    $('start').hidden = true;
    $('shot').disabled = false;
  } catch (err) {
    const denied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
    setInfo(denied
      ? L('Přístup ke kameře zamítnut. Povol ho v nastavení Safari, nebo použij „Soubor“.', 'Camera access denied. Allow it in Safari settings, or use “File”.')
      : L(`Kameru nejde spustit (${err?.name || err}). Použij „Soubor“.`, `Cannot start the camera (${err?.name || err}). Use “File”.`));
  }
}

video.addEventListener('loadedmetadata', () => {
  if (DEV) setInfo(`kamera ${video.videoWidth}×${video.videoHeight}`);
  draw();
});

$('start').addEventListener('click', startCamera);

$('file').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  if (still.src) URL.revokeObjectURL(still.src);
  still.src = URL.createObjectURL(file);
  still.onload = () => {
    video.hidden = true;
    still.hidden = false;
    state.source = still;
    $('start').hidden = false;
    $('shot').disabled = false;
    if (DEV) setInfo(`soubor ${still.naturalWidth}×${still.naturalHeight}`);
    draw();
  };
  e.target.value = '';
});

// ---------- Nahrání originálů z galerie (dev) ----------
// Celé fotky beze změny (titulka, článek) – server je podle předpony raw_ uloží mimo testovací fotky.
$('rawfile').addEventListener('change', async (e) => {
  const files = [...(e.target.files || [])];
  e.target.value = '';
  let ok = 0;
  for (const [i, file] of files.entries()) {
    setInfo(`nahrávám ${i + 1}/${files.length}…`);
    let blob = file;
    if (file.type !== 'image/jpeg') {       // HEIC apod. → JPEG (Safari obvykle převede sám)
      try {
        const bmp = await createImageBitmap(file);
        const c = document.createElement('canvas');
        c.width = bmp.width; c.height = bmp.height;
        c.getContext('2d').drawImage(bmp, 0, 0);
        blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.95));
      } catch { continue; }
    }
    const d = new Date();
    const name = `raw_${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}_${i + 1}.jpg`;
    if (await upload({ blob, name })) ok++;
  }
  setInfo(`nahráno ${ok}/${files.length} fotek`);
});

// ---------- Focení a hodnocení ----------

function pad(n) { return String(n).padStart(2, '0'); }

function fileName() {
  const d = new Date();
  const ts = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const note = $('note').value.trim().toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!DEV) return `usb-kabel_${ts}.jpg`;
  return `${ts}_${state.portA}__${state.portB}${note ? '__' + note : ''}.jpg`;
}

// Vykreslí výřez (kryt + okraj) ze zdroje do canvasu o šířce outW. Vrací canvas, obdélník krytu a příznak oříznutí.
function renderCrop(outW) {
  const m = sourceMapping();
  if (!m) return null;
  const f = frameRect();
  const c = cropRect(f);
  const fullW = c.w / m.scale, fullH = c.h / m.scale;
  const k = outW ? outW / fullW : 1;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(fullW * k);
  canvas.height = Math.round(fullH * k);
  const g = canvas.getContext('2d', { willReadFrequently: !!outW });
  g.fillStyle = '#000';
  g.fillRect(0, 0, canvas.width, canvas.height);
  // celý zdroj s posunem – části mimo záběr zůstanou černé, geometrie sedí
  const sx = (c.x - m.ox) / m.scale, sy = (c.y - m.oy) / m.scale;
  g.drawImage(state.source, -sx * k, -sy * k, m.sw * k, m.sh * k);
  const marginPx = (f.w * CROP_MARGIN / m.scale) * k;
  const box = { x: marginPx, y: marginPx, w: (f.w / m.scale) * k, h: (f.h / m.scale) * k };
  const bx = (f.x - m.ox) / m.scale, by = (f.y - m.oy) / m.scale;
  const clipped = bx < 0 || by < 0 || bx + f.w / m.scale > m.sw || by + f.h / m.scale > m.sh;
  return { canvas, box, clipped };
}

function analyzeCanvas(canvas, box, clipped) {
  const t = DEV ? currentTask() : null;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  const rep = analyze(g.getImageData(0, 0, canvas.width, canvas.height), box, DEV ? {
    clipped, expect: t?.expect,
    expectNone: t?.expectNone || (state.portA === 'NONE' && state.portB === 'NONE'),
    portA: state.portA, portB: state.portB,
    prev: state.lastReg,
  } : { clipped, prev: state.lastReg });
  // poloha desky pro teplý start dalšího snímku (jen když ji šablona spolehlivě našla)
  state.lastReg = rep.fit.ncc >= 0.5 ? rep.reg : null;
  return rep;
}

function capture() {
  const full = renderCrop(0);
  if (!full) return;
  const small = renderCrop(ANALYSIS_WIDTH);
  const report = analyzeCanvas(small.canvas, small.box, small.clipped);
  flash();
  const name = fileName();
  full.canvas.toBlob((blob) => {
    if (!blob) { setInfo(L('Snímek se nepodařilo vytvořit.', 'Could not create the image.')); return; }
    state.pending = { blob, name, report, size: `${full.canvas.width}×${full.canvas.height}` };
    showPreview(small.canvas, report);
  }, 'image/jpeg', JPEG_QUALITY);
}

function showPreview(small, report) {
  const pc = $('previewCanvas');
  pc.width = small.width;
  pc.height = small.height;
  const g = pc.getContext('2d');
  g.drawImage(small, 0, 0);
  const r = Math.max(5, small.width * 0.012);
  g.lineWidth = 2;
  for (const l of report.leds) {
    if (l.state === 'off') {
      g.strokeStyle = 'rgba(255,255,255,0.25)';
      g.lineWidth = 1;
    } else {
      g.strokeStyle = l.state === 'on' ? '#30d158' : '#ffd84a';
      g.lineWidth = 2.5;
    }
    g.beginPath();
    g.arc(l.px, l.py, r, 0, Math.PI * 2);
    g.stroke();
  }

  const cab = classify(report.leds.filter((l) => l.state === 'on').map((l) => l.id), { portA: report.ports.A.id });
  const labels = { ok: 'Fotka je použitelná', warn: 'Použitelná, ale…', bad: 'Raději vyfoť znovu' };
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  if (!DEV) {
    $('report').innerHTML = publicReport(report, cab, esc);
    $('save').textContent = navigator.canShare ? L('Sdílet', 'Share') : L('Uložit', 'Save');
    $('discard').textContent = L('Zavřít', 'Close');
    $('preview').hidden = false;
    return;
  }
  let html = `<div class="verdict ${report.verdict}">${labels[report.verdict]}</div>`;
  for (const i of report.issues) html += `<div class="issue ${i.level}">• ${esc(i.text)}</div>`;
  if (report.match?.ok) html += '<div class="issue">• LED odpovídají očekávanému vzoru ✓</div>';
  html += `<div>Svítí: ${report.lit.length ? esc(report.lit.join(', ')) : 'nic'}</div>`;
  html += report.aligned
    ? `<div>Kabel: <b>${esc(cab.title)}</b> – ${esc(cab.detail)}${cab.type ? `<br><small>konektor B: ${esc(cab.type.name)}${cab.notes?.length ? ' · ' + esc(cab.notes.join(' · ')) : ''}</small>` : ''}</div>`
    : `<div>Kabel: <b>nevyhodnoceno</b> – deska není v rámečku, LED mohou být o řádek vedle</div>`;
  const pa = report.ports.A, pb = report.ports.B;
  html += `<div>Porty z obrazu: A ${esc(pa.id || '?')}${pa.id && !pa.confident ? ' (nejisté)' : ''}, B ${esc(pb.id || '?')}${pb.id && !pb.confident ? ' (nejisté)' : ''}</div>`;
  const mt = report.metrics;
  html += `<div class="muted">ostrost ${mt.sharpness} · odlesky ${mt.glare} %</div>`;
  $('report').innerHTML = html;
  $('previewName').textContent = `${state.pending.name} · ${state.pending.size}`;

  // Nabídnout opravu portů podle obrazu
  const newA = pa.id && pa.id !== state.portA ? pa.id : null;
  const newB = pb.id && pb.id !== state.portB ? pb.id : null;
  const btn = $('applyPorts');
  btn.hidden = !(newA || newB);
  btn.textContent = `Opravit porty na ${SHORT[newA || state.portA]} ↔ ${SHORT[newB || state.portB]}`;
  btn.onclick = () => {
    setPorts(newA || state.portA, newB || state.portB);
    state.pending.name = fileName();
    $('previewName').textContent = `${state.pending.name} · ${state.pending.size}`;
    btn.hidden = true;
  };

  $('save').textContent = report.verdict === 'bad' ? 'Uložit i tak' : 'Uložit';
  $('preview').hidden = false;
}

// Výsledek pro veřejnou verzi: verdikt kabelu nahoře, pak co z toho plyne; technika jen drobně
function publicReport(report, cab, esc) {
  const pa = report.ports.A.id, pb = report.ports.B.id;
  const conn = `${pa ? NAMES[pa] : '?'} ↔ ${pb ? NAMES[pb] : cab.type ? cab.type.name : '?'}`;
  if (!report.aligned) {
    return `<div class="cable none">${L('Nevyhodnoceno', 'Not evaluated')}</div>`
      + (report.turn === 90
        ? `<div>${L('Deska leží na boku. Natoč ji na šířku (baterie nahoře nebo dole) a vyfoť znovu.', 'The board is on its side. Turn it landscape (battery at the top or bottom) and take the photo again.')}</div>`
        : `<div>${L('Deska není v rámečku – LED by mohly být o řádek vedle. Zarovnej ji podle žlutých rohů a vyfoť znovu.', 'The board is not in the frame – LEDs could be read one row off. Line it up with the yellow corners and take the photo again.')}</div>`);
  }
  let html = `<div class="cable ${cab.verdict}">${esc(cab.title)}</div>`;
  if (cab.verdict !== 'none') html += `<div>${esc(conn)}</div>`;
  html += `<div>${esc(cab.detail)}</div>`;
  for (const n of cab.notes || []) html += `<div class="muted">• ${esc(n)}</div>`;
  for (const i of report.issues) if (i.level === 'bad') html += `<div class="issue bad">• ${esc(i.text)}</div>`;
  html += `<div class="muted">${L('Svítí', 'Lit')}: ${report.lit.length ? esc(report.leds.filter((l) => l.state === 'on').map((l) => l.id).join(' ')) : L('nic', 'none')}</div>`;
  html += `<div class="muted">${L('Tester vidí jen, které vodiče jsou propojené – ne prohozené vodiče, e-marker (5 A / 240 W), Thunderbolt ani originalitu Lightningu.', 'The tester only shows which wires are connected – not swapped wires, the e-marker (5 A / 240 W), Thunderbolt or whether a Lightning cable is genuine.')}</div>`;
  return html;
}

// ---------- Živá analýza ----------

const LIVE_MS = 250, LIVE_KEEP = 5;
let liveBusy = false;

function liveTick() {
  if (liveBusy || state.source !== video || !$('preview').hidden || video.readyState < 2) return;
  liveBusy = true;
  try {
    const small = renderCrop(LIVE_WIDTH);
    if (!small) return;
    const rep = analyzeCanvas(small.canvas, small.box, small.clipped);
    state.history.push(rep);
    if (state.history.length > LIVE_KEEP) state.history.shift();
    updateLive(small.box);
  } finally {
    liveBusy = false;
  }
}

// Stabilizace: LED svítí, pokud svítila ve většině posledních snímků; port podle většiny.
function updateLive(box) {
  const hist = state.history;
  const need = Math.ceil(hist.length / 2 + 0.01);
  const leds = hist[hist.length - 1].leds.map((l, i) => {
    const onCount = hist.filter((h) => h.leds[i].state === 'on').length;
    const anyCount = hist.filter((h) => h.leds[i].state !== 'off').length;
    return {
      id: l.id,
      state: onCount >= need ? 'on' : anyCount >= need ? 'unsure' : 'off',
      nx: (l.px - box.x) / box.w, ny: (l.py - box.y) / box.h,
    };
  });
  const vote = (side) => {
    const counts = {};
    for (const h of hist) { const id = h.ports[side].id; if (id) counts[id] = (counts[id] || 0) + 1; }
    const [id, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0] || [null, 0];
    return n >= need ? id : null;
  };
  const ports = { A: vote('A'), B: vote('B') };
  state.live = { leds, ports, turn: hist[hist.length - 1].turn };

  // Automatické předvyplnění portů, když se rozpoznaný port změní (ruční volba pak platí, dokud se nezmění kabel)
  let a = state.portA, b = state.portB;
  if (DEV) for (const side of ['A', 'B']) {
    if (ports[side] && ports[side] !== state.lastAuto[side]) {
      state.lastAuto[side] = ports[side];
      if (side === 'A') a = ports[side]; else b = ports[side];
    }
  }
  if (a !== state.portA || b !== state.portB) setPorts(a, b); else draw();

  const cab = classify(leds.filter((l) => l.state === 'on').map((l) => l.id), { portA: ports.A });
  const el = $('liveVerdict');
  // Nezarovnaná deska (ve většině snímků) = LED by mohly být o řádek vedle → nevyhodnocovat
  const misaligned = hist.filter((h) => !h.aligned).length >= need;
  if (misaligned) {
    const last = hist[hist.length - 1];
    const msg = last.issues.find((i) => i.kind === 'align');
    el.className = 'align';
    el.innerHTML = `${last.turn === 90 ? L('Otoč desku na šířku', 'Turn the board landscape') : L('Posuň desku do rámečku', 'Move the board into the frame')}<small>${msg ? msg.text : L('bez zarovnání nejde LED spolehlivě přečíst', 'LEDs cannot be read reliably until it is aligned')}</small>`;
  } else if (leds.some((l) => l.state === 'unsure')) {
    // některá LED je na hraně – verdikt by mohl být špatně, radši to říct
    const u = leds.filter((l) => l.state === 'unsure').map((l) => l.id).join(', ');
    el.className = 'align';
    el.innerHTML = `${cab.title}?<small>${L('nejisté LED', 'uncertain LEDs')}: ${u} – ${L('drž telefon klidně, případně blíž', 'hold the phone steady, or a bit closer')}</small>`;
  } else {
    el.className = cab.verdict;
    el.innerHTML = `${cab.title}<small>${cab.detail}${cab.type ? ` · ${cab.type.name}` : ''}</small>`;
  }
  if (DEV) maybeAutoCapture(ports, leds);
  $('livePorts').textContent = DEV
    ? `vidím kabel: A ${ports.A ? SHORT[ports.A] : '–'} · B ${ports.B ? SHORT[ports.B] : '–'}`
    : ports.A || ports.B ? `${L('kabel', 'cable')}: ${ports.A ? NAMES[ports.A] : '?'} ↔ ${ports.B ? NAMES[ports.B] : '?'}` : '';
  $('live').hidden = false;
}

setInterval(liveTick, LIVE_MS);

function closePreview() {
  state.pending = null;
  state.history = [];
  $('preview').hidden = true;
}

async function upload(p) {
  try {
    const res = await fetch(`upload.php?name=${encodeURIComponent(p.name)}&k=${encodeURIComponent(state.key)}`, {
      method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: p.blob,
    });
    if (res.status === 403) { setInfo('Chybí klíč pro nahrávání – otevři odkaz s ?k=…'); return false; }
    if (!res.ok) return false;
    const { saved } = await res.json();
    setInfo(`nahráno: ${saved}`);
    return saved;
  } catch {
    return false;
  }
}

async function share(p) {
  const file = new File([p.blob], p.name, { type: 'image/jpeg' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return true; } catch { return false; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(p.blob);
  a.download = p.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  return true;
}

async function save() {
  const p = state.pending;
  if (!p) return;
  if (!DEV) {                                  // veřejná verze: nic na server, jen sdílet/uložit
    if (await share(p)) closePreview();
    return;
  }
  $('save').disabled = true;
  let saved = await upload(p);
  $('save').disabled = false;
  if (!saved) {
    setInfo('Nahrání se nepovedlo – ukládám přes Sdílet.');
    if (!(await share(p))) return;           // zrušeno – nechat náhled otevřený
    saved = p.name;
  }
  closePreview();
  recordSaved(saved);
}

function recordSaved(saved) {
  state.names.push(saved);
  store.set('names', state.names);
  state.count++;
  refreshToggles();
  renderTasks();
  advanceTaskIfDone();
}

// ---------- Automatické focení ----------

// Vyfotí, když je obraz posledních LIVE_KEEP snímků stabilní a použitelný.
// Jedno zapojení = jedna fotka; stejné znovu jen pro nedokončený úkol a po AUTO_REPEAT_MS.
const AUTO_REPEAT_MS = 5000;

function maybeAutoCapture(ports, leds) {
  if (!state.auto || state.autoBusy || !$('preview').hidden) return;
  const hist = state.history;
  if (hist.length < LIVE_KEEP) return;
  const onSet = (h) => h.leds.filter((l) => l.state === 'on').map((l) => l.id).join(',');
  const first = onSet(hist[0]);
  if (!hist.every((h) => onSet(h) === first)) return;                       // LED se ještě mění
  if (hist.some((h) => h.verdict === 'bad' || !h.aligned || h.leds.some((l) => l.state === 'unsure'))) return;
  const t = currentTask();
  const expectNone = t?.expectNone || (state.portA === 'NONE' && state.portB === 'NONE');
  if (expectNone ? first !== '' : (first === '' || !ports.A || !ports.B)) return;

  if (!expectNone && (ports.A !== state.portA || ports.B !== state.portB)) setPorts(ports.A, ports.B);
  const key = `${state.portA}|${state.portB}|${first}|${t?.id || ''}`;
  const now = Date.now();
  const taskOpen = t && taskDone(t, state.names) < t.count;
  if (key === state.lastAutoKey && !(taskOpen && now - state.lastAutoTime > AUTO_REPEAT_MS)) return;
  state.lastAutoKey = key;
  state.lastAutoTime = now;
  autoCapture();
}

function autoCapture() {
  const full = renderCrop(0);
  if (!full) return;
  const small = renderCrop(ANALYSIS_WIDTH);
  const report = analyzeCanvas(small.canvas, small.box, small.clipped);
  if (report.verdict === 'bad' || !report.aligned) { state.lastAutoKey = ''; return; }    // v plném rozlišení horší – zkusit znovu
  state.autoBusy = true;
  flash();
  const name = fileName();
  if (state.auto === 'review') {
    // náhled s tím, co jsem našel – uloží/zahodí uživatel (auto mezitím čeká)
    full.canvas.toBlob((blob) => {
      state.autoBusy = false;
      if (!blob) return;
      state.pending = { blob, name, report, size: `${full.canvas.width}×${full.canvas.height}` };
      showPreview(small.canvas, report);
    }, 'image/jpeg', JPEG_QUALITY);
    return;
  }
  full.canvas.toBlob(async (blob) => {
    try {
      if (!blob) return;
      const p = { blob, name, report, size: `${full.canvas.width}×${full.canvas.height}` };
      const saved = await upload(p);
      if (saved) {
        recordSaved(saved);
        setInfo(`auto: uloženo ${saved}`);
      } else {
        // bez serveru nejde ukládat potichu – ukázat náhled k ručnímu uložení
        state.pending = p;
        showPreview(small.canvas, report);
      }
    } finally {
      state.autoBusy = false;
    }
  }, 'image/jpeg', JPEG_QUALITY);
}

// Bílé probliknutí celého displeje = fotka se pořídila
function flash() {
  const el = document.createElement('div');
  el.className = 'flash';
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 450);
}

$('shot').addEventListener('click', capture);
$('save').addEventListener('click', save);
$('discard').addEventListener('click', closePreview);

// ---------- Ovládání rámečku ----------

function refreshToggles() {
  $('size').textContent = `▢ ${state.size}`;
  $('size').setAttribute('aria-label', `${L('Velikost rámečku', 'Frame size')} ${state.size}`);
  $('auto').textContent = `${{ save: 'Auto ●', review: 'Auto ◐' }[state.auto] || 'Auto'} ${state.count}`;
  $('auto').classList.toggle('on', !!state.auto);
  $('schema').style.opacity = state.schema ? '1' : '0.5';
}

$('size').addEventListener('click', () => {
  const keys = Object.keys(SIZES);
  state.size = keys[(keys.indexOf(state.size) + 1) % keys.length];
  store.set('size', state.size);
  refreshToggles();
  draw();
});

$('auto').addEventListener('click', () => {
  // cyklus: vypnuto → fotí a ukládá → fotí a ukáže náhled → vypnuto
  state.auto = { false: 'save', save: 'review', review: false }[state.auto];
  store.set('auto', state.auto);
  state.lastAutoKey = '';
  refreshToggles();
  setInfo({
    save: 'Auto ●: vyfotím a uložím sám, až bude obraz stabilní a čitelný.',
    review: 'Auto ◐: vyfotím sám a ukážu, co jsem našel – uložíš nebo zahodíš.',
  }[state.auto] || 'Auto vypnuto.');
});

$('lang').textContent = LANG === 'en' ? 'Česky' : 'English';
$('lang').addEventListener('click', () => {
  setLang(LANG === 'en' ? 'cs' : 'en');
  location.reload();
});

$('schema').addEventListener('click', () => {
  state.schema = !state.schema;
  store.set('schema', state.schema);
  refreshToggles();
  draw();
});

new ResizeObserver(() => draw()).observe(stage);
refreshToggles();
if (DEV) { renderTasks(); syncNames(); }
draw();
