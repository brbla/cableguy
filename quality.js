// Hodnocení učící fotky + detekce LED a portů. Čisté funkce nad ImageData, bez UI.
// Prahy odladěné na test-photos/ (tools/test.html je regresní test).

import { LEDS, PORTS, EDGE_BACKGROUND, ROW_SPACING } from './board.js';
import { BOARD_TEMPLATE } from './template.js';
import { classify } from './cable.js';
import { L } from './i18n.js';

export const LIMITS = {
  sharpBad: 20,        // rozptyl Laplaciánu (deska ≈ 400–650 px široká)
  sharpWarn: 50,
  glareBad: 0.05,      // podíl přepálených bezbarvých pixelů mimo LED
  glareWarn: 0.015,
  coreRed: 230,        // R nad touto hodnotou = přepálený střed rozsvícené LED
  // Míra svitu = podíl přepálených (R>230) + sytě červených (R>200, G<120) pixelů v okně LED, 0–2.
  litAbs: 0.30,        // jen proti šumu – jas LED se mezi expozicemi liší 0,4–2
  litRel: 0.45,        // … aspoň tolik z nejsilnější LED
  litNeighbor: 0.80,   // … a aspoň tolik ze silnějšího souseda ve sloupci (jinak je to jen jeho záře)
  litNeighborCore: 0.57, // … s přepáleným jádrem stačí tolik (odlesk zhasnutého čipu ~0,5, svítící ≥0,62)
  hotG: 170,           // vedle zářícího souseda musí mít čip světlé jádro (max G; svítící ≥ ~190, čistě červená záře ≤ ~150)
  glowCore: 0.3,       // podíl přepálených pixelů v jádru, od kterého LED září do sousedů
  boardFound: 0.5,     // shoda se šablonou desky, od které se poloha bere jako spolehlivá
  unsureAbs: 0.50,
  unsureNeighbor: 0.65,
  alignWarnRows: 0.30, // posun mřížky proti rámečku, od kterého radit zarovnání
  portDiff: 45,        // rozdíl barvy proti pozadí hrany (0–255)
  portMin: 0.50,       // podíl odlišných pixelů v pruhu za portem
  portMargin: 0.30,    // náskok před druhým nejlepším portem na stejné straně
  portOddMargin: 0.5,  // náskok „nejodlišnějšího“ portu před druhým (prototyp: 0 chyb na straně B)
};

/**
 * @param {ImageData} img  zmenšený výřez (deska + okraj)
 * @param {{x:number,y:number,w:number,h:number}} b  obdélník krytu v pixelech img
 * @param {{expect?: string[], expectNone?: boolean, clipped?: boolean, portA?: string, portB?: string, prev?: object}} opts
 */
export function analyze(img, b, opts = {}) {
  const { data, width: W, height: H } = img;
  const sp = ROW_SPACING * b.h;

  // Integrální obrazy: přepálené pixely (R>230) a sytě červené (R>200, G<120)
  const IS = new Float32Array((W + 1) * (H + 1)), IP = new Float32Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let rs = 0, rp = 0;
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4, r = data[p];
      rs += r > LIMITS.coreRed ? 1 : 0;
      rp += r > 200 && data[p + 1] < 120 ? 1 : 0;
      const k = (y + 1) * (W + 1) + x + 1;
      IS[k] = IS[k - W - 1] + rs;
      IP[k] = IP[k - W - 1] + rp;
    }
  }
  const win = Math.max(1, Math.round(sp * 0.3));
  const boxMean = (I, cx, cy, r = win) => {
    const x0 = Math.max(0, Math.round(cx) - r), x1 = Math.min(W, Math.round(cx) + r + 1);
    const y0 = Math.max(0, Math.round(cy) - r), y1 = Math.min(H, Math.round(cy) + r + 1);
    if (x1 <= x0 || y1 <= y0) return 0;
    const s = I[y1 * (W + 1) + x1] - I[y0 * (W + 1) + x1] - I[y1 * (W + 1) + x0] + I[y0 * (W + 1) + x0];
    return s / ((x1 - x0) * (y1 - y0));
  };
  const metricAt = (cx, cy) => boxMean(IS, cx, cy) + boxMean(IP, cx, cy);

  // 1) Napasování celé desky na šablonu (popisky, kroužky ⊕ ⊖ f, krytky portů, okraje):
  //    posun, měřítko a natočení. LED pak leží tam, kam je šablona umístí – nezávisle na tom, co svítí.
  const reg = registerBoard(img, b, sp, opts.prev);
  const gcx = b.x + b.w / 2, gcy = b.y + b.h / 2;
  const cosT = Math.cos(reg.th), sinT = Math.sin(reg.th);
  const place = (l) => {
    const px = reg.s * (b.x + l.x * b.w - gcx), py = reg.s * (b.y + l.y * b.h - gcy);
    return [gcx + cosT * px - sinT * py + reg.tx, gcy + sinT * px + cosT * py + reg.ty];
  };

  // 2) Změření LED; záře souseda se nepočítá (musí být aspoň 80 % silnějšího souseda ve sloupci),
  //    leda by přímo na pozici bylo přepálené jádro svítícího čipu
  const coreR = Math.max(1, Math.round(sp * 0.1));
  const measure = () => {
    const pos = LEDS.map((l) => place(l));
    // malá nepřesnost polohy: v okolí najít přepálené jádro čipu (to má jen sama svítící LED,
    // záře souseda ho nevytvoří); bez jádra rozhoduje míra svitu. ID/SHIELD leží daleko pod
    // mřížkou → větší okolí
    const near = (x, y, r, st) => {
      let m = -1, bx = x, by = y;
      for (let oy = -r; oy <= r + 1e-6; oy += st) {
        for (let ox = -r; ox <= r + 1e-6; ox += st) {
          const q = boxMean(IS, x + ox, y + oy, coreR) + 0.01 * metricAt(x + ox, y + oy) - 1e-4 * (ox * ox + oy * oy) / (sp * sp);
          if (q > m) { m = q; bx = x + ox; by = y + oy; }
        }
      }
      return [metricAt(bx, by), bx, by];
    };
    const best = pos.map(([x, y], i) => (i < 24 ? near(x, y, 0.15 * sp, 0.075 * sp) : near(x, y, 0.25 * sp, 0.125 * sp)));
    const v = best.map((q) => q[0]);
    const core = best.map(([, x, y]) => boxMean(IS, x, y, coreR));
    const peak = Math.max(...v);
    // záři do okolí dělá jen soused s přepáleným jádrem; nepřepálené LED (tmavší expozice,
    // akrylový kryt) do sousedů skoro nesvítí, takže se s nimi neporovnává
    const glow = (j) => (core[j] >= LIMITS.glowCore ? v[j] : 0);
    const neighborMax = (i) => (i >= 24 ? glow(i === 24 ? 25 : 24) : Math.max(
      i % 12 > 0 ? glow(i - 1) : 0, i % 12 < 11 ? glow(i + 1) : 0));
    // svítící čip má jádro přepálené do bíla (vysoký i zelený kanál), záře souseda je čistě
    // červená (G do ~160) – i když je tak silná, že přepálí červený kanál celého okolí
    const rH = Math.max(1, Math.round(sp * 0.15));
    const hot = best.map(([, x, y]) => {
      let m = 0;
      const x0 = Math.max(0, Math.round(x - rH)), x1 = Math.min(W - 1, Math.round(x + rH));
      const y0 = Math.max(0, Math.round(y - rH)), y1 = Math.min(H - 1, Math.round(y + rH));
      for (let yy = y0; yy <= y1; yy++) for (let xx = x0; xx <= x1; xx++) m = Math.max(m, data[(yy * W + xx) * 4 + 1]);
      return m;
    });
    return LEDS.map((l, i) => {
      const val = v[i];
      const strong = val >= LIMITS.litAbs && val >= LIMITS.litRel * peak;
      // přepálené jádro stačí na menší poměr k sousedovi; pod ním bývá jen odlesk na stříbrném
      // povrchu zhasnutého čipu, který září souseda přepálí taky (poměr ~0,5)
      const nb = neighborMax(i);
      const state = strong && (!nb || hot[i] >= LIMITS.hotG) && (val >= LIMITS.litNeighbor * nb || (core[i] >= 0.9 && val >= LIMITS.litNeighborCore * nb)) ? 'on'
        // nejistá = výrazná a záři souseda se blíží (u běžné záře je to do 60 % souseda)
        : val >= LIMITS.unsureAbs && val >= LIMITS.litRel * peak * 0.7 && val >= LIMITS.unsureNeighbor * nb && (!nb || hot[i] >= LIMITS.hotG) ? 'unsure' : 'off';
      return { ...l, v: +val.toFixed(2), core: +core[i].toFixed(2), nb: +neighborMax(i).toFixed(2), hot: hot[i], state, px: pos[i][0], py: pos[i][1] };
    });
  };

  const leds = measure();
  const dx = reg.tx, dy = reg.ty;
  const lit = leds.filter((l) => l.state === 'on');
  const unsure = leds.filter((l) => l.state === 'unsure');

  // porty: obdélník krytu posunutý a zvětšený podle napasování (natočení je malé, zanedbat)
  // otočení desky: 0 = baterie nahoře, 180 = dole (čte se normálně), 90 = na boku (jen poradit)
  const turn = Math.abs(Math.sin(reg.th)) > 0.5 ? 90 : Math.cos(reg.th) < 0 ? 180 : 0;
  const ports = combinePorts(
    turn === 0 ? detectPorts(img, { x: gcx + dx - reg.s * b.w / 2, y: gcy + dy - reg.s * b.h / 2, w: reg.s * b.w, h: reg.s * b.h }, 0, 0)
      : { A: { confident: false }, B: { confident: false }, scores: {} },
    portOddness(img, b, place),
    classify(leds.filter((l) => l.state === 'on').map((l) => l.id)).type,
  );

  // Ostrost (Laplacián) a odlesky na ploše krytu
  const x0 = Math.max(1, Math.round(b.x)), x1 = Math.min(W - 2, Math.round(b.x + b.w));
  const y0 = Math.max(1, Math.round(b.y)), y1 = Math.min(H - 2, Math.round(b.y + b.h));
  const lum = (i) => 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  let s = 0, s2 = 0, n = 0, glare = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = y * W + x;
      const l = 4 * lum(i) - lum(i - 1) - lum(i + 1) - lum(i - W) - lum(i + W);
      s += l; s2 += l * l; n++;
      const p = i * 4, mx = Math.max(data[p], data[p + 1], data[p + 2]), mn = Math.min(data[p], data[p + 1], data[p + 2]);
      if (mn > 235 && mx - mn < 20) glare++;
    }
  }
  const sharpness = n ? s2 / n - (s / n) ** 2 : 0;
  // přepálené středy LED nejsou odlesky
  const glareFrac = n ? Math.max(0, glare - lit.length * (2 * win) ** 2 * 0.5) / n : 0;

  // Verdikt
  const issues = [];
  const add = (level, text, kind) => issues.push({ level, text, kind });
  if (opts.clipped) add('bad', L('Kryt je částečně mimo záběr kamery.', 'Part of the board is outside the camera view.'));
  if (sharpness < LIMITS.sharpBad) add('bad', L('Neostré – oddal telefon nebo zmenši rámeček.', 'Blurry – move the phone back or use a smaller frame.'));
  else if (sharpness < LIMITS.sharpWarn) add('warn', 'Ostrost na hraně.');
  if (glareFrac > LIMITS.glareBad) add('bad', L('Hodně odlesků na krytu – změň úhel světla.', 'Lots of glare on the cover – change the light angle.'));
  else if (glareFrac > LIMITS.glareWarn) add('warn', 'Trochu odlesků.');
  // Zarovnání: šablona desku našla (shoda ≥ 0,5) a deska není v rámečku příliš mimo
  const found = reg.ncc >= LIMITS.boardFound;
  const aligned = !lit.length || (found && turn !== 90 && Math.abs(dy / sp) <= 2.5 && Math.abs(dx) <= 0.07 * b.w);
  if (found && turn === 90) {
    add('warn', L('Deska je otočená na bok – natoč ji, aby ležela na šířku (baterie nahoře nebo dole).', 'The board is on its side – turn it landscape (battery at the top or bottom).'), 'align');
  } else if (lit.length && !found) {
    add('warn', L('Desku se nepodařilo najít – drž telefon kolmo a celou desku v rámečku.', 'Board not found – hold the phone straight above it, whole board inside the frame.'), 'align');
  } else if (lit.length && !aligned) {
    const dir = [];
    // telefon se posouvá směrem, kde desku v záběru vidí (deska níž → telefon dolů)
    if (Math.abs(dy) > 1.5 * sp) dir.push(dy > 0 ? L('dolů', 'down') : L('nahoru', 'up'));
    if (Math.abs(dx) > 0.04 * b.w) dir.push(dx > 0 ? L('doprava', 'right') : L('doleva', 'left'));
    add('warn', L(`Deska je dost mimo rámeček${dir.length ? ` – posuň telefon ${dir.join(' a ')}` : ''}.`,
      `The board is well off the frame${dir.length ? ` – move the phone ${dir.join(' and ')}` : ''}.`), 'align');
  }
  if (unsure.length) add('warn', `Nejisté LED: ${unsure.map((l) => l.id).join(', ')}.`);
  if (!lit.length && !opts.expectNone) add('warn', L('Nic nesvítí – je tester zapnutý a kabel zasunutý?', 'Nothing lit – is the tester on and the cable plugged in?'));
  if (lit.length && opts.expectNone) add('warn', 'Něco svítí, i když by nemělo.');

  for (const side of ['A', 'B']) {
    const det = ports[side];
    const chosen = side === 'A' ? opts.portA : opts.portB;
    if (det.id && chosen && chosen !== 'NONE' && det.id !== chosen) {
      add('warn', `Kabel na straně ${side} vede podle obrazu do ${det.id}, ne do ${chosen}.`);
    }
  }

  let match = null;
  if (opts.expect) {
    const exp = new Set(opts.expect);
    const on = new Set(lit.map((l) => l.id));
    const missing = [...exp].filter((id) => !on.has(id));
    const extra = [...on].filter((id) => !exp.has(id));
    match = { missing, extra, ok: !missing.length && !extra.length };
    if (!match.ok) add('warn', `Neodpovídá vzoru: chybí ${missing.join(', ') || '–'}, navíc ${extra.join(', ') || '–'}.`);
  }

  const verdict = issues.some((i) => i.level === 'bad') ? 'bad' : issues.length ? 'warn' : 'ok';
  return {
    verdict, issues, match, leds, ports, aligned,
    reg: { s: reg.s, th: reg.th, tx: reg.tx / b.w, ty: reg.ty / b.h, ncc: reg.ncc },
    turn,
    fit: { rotDeg: +(reg.th * 180 / Math.PI).toFixed(2), scale: +reg.s.toFixed(3), shiftRows: +(dy / sp).toFixed(2), shiftX: +(dx / b.w).toFixed(3), ncc: +reg.ncc.toFixed(3) },
    lit: lit.map((l) => `${l.id} ${l.name}`),
    offset: { dx, dy },
    metrics: { sharpness: Math.round(sharpness), glare: +(glareFrac * 100).toFixed(1) },
  };
}

// Kabel = pruh za hranou krytu v místě portu, který se barvou liší od pozadí té hrany.
// Pozadí se bere ze dvou úseků hrany bez portů a pro polohu portu se lineárně dopočítá
// (vyrovná nerovnoměrné osvětlení, např. bílý papír světlejší na jedné straně).
export function detectPorts(img, b, dx = 0, dy = 0) {
  const { data, width: W, height: H } = img;
  // jen pás těsně za hranou krytu (45 % okraje) – tam kabel vychází z portu rovně, dál se může ohýbat
  const depth = Math.min(b.x, b.y) * 0.45;
  const rect = (edge, lo, hi) => {
    if (edge === 'left') return [b.x + dx - 4 - depth, b.y + lo * b.h + dy, b.x + dx - 4, b.y + hi * b.h + dy];
    if (edge === 'right') return [b.x + b.w + dx + 4, b.y + lo * b.h + dy, b.x + b.w + dx + 4 + depth, b.y + hi * b.h + dy];
    return [b.x + lo * b.w + dx, b.y + b.h + dy + 4, b.x + hi * b.w + dx, b.y + b.h + dy + 4 + depth];
  };
  const pixels = (r) => {
    const [x0, y0, x1, y1] = r.map(Math.round);
    const out = [];
    for (let y = Math.max(0, y0); y < Math.min(H, y1); y++) {
      for (let x = Math.max(0, x0); x < Math.min(W, x1); x++) out.push(y * W + x);
    }
    return out;
  };
  const median = (idx, c) => {
    const h = new Uint32Array(256);
    for (const i of idx) h[data[i * 4 + c]]++;
    let acc = 0;
    for (let k = 0; k < 256; k++) { acc += h[k]; if (acc * 2 >= idx.length) return k; }
    return 0;
  };

  const bgCache = {};
  const background = (edge) => {
    if (!(edge in bgCache)) {
      const idx = EDGE_BACKGROUND[edge].flatMap(([lo, hi]) => pixels(rect(edge, lo, hi)));
      bgCache[edge] = idx.length ? [0, 1, 2].map((c) => median(idx, c)) : null;
    }
    return bgCache[edge];
  };
  const scores = {};
  for (const p of PORTS) {
    const bg = background(p.edge);
    const idx = pixels(rect(p.edge, p.pos - p.span * 0.35, p.pos + p.span * 0.35));
    if (!bg || !idx.length) { scores[p.id] = 0; continue; }
    let diff = 0;
    for (const i of idx) {
      const d = Math.max(Math.abs(data[i * 4] - bg[0]), Math.abs(data[i * 4 + 1] - bg[1]), Math.abs(data[i * 4 + 2] - bg[2]));
      if (d > LIMITS.portDiff) diff++;
    }
    scores[p.id] = diff / idx.length;
  }

  // Na světlém bezbarvém pozadí (bílý papír) splývá bílý kabel a stíny vypadají jako kabel → přísněji.
  const pale = (edge) => { const c = background(edge); return !!c && Math.min(...c) > 170 && Math.max(...c) - Math.min(...c) < 30; };
  const pick = (side) => {
    const edges = side === 'A' ? ['left'] : ['right', 'bottom'];
    const strict = edges.some(pale);
    const need = strict ? 0.95 : LIMITS.portMin, gap = strict ? 0.6 : LIMITS.portMargin;
    const list = PORTS.filter((p) => p.side === side).map((p) => ({ id: p.id, s: scores[p.id] })).sort((a, c) => c.s - a.s);
    const [first, second] = list;
    const confident = !!first && first.s >= need && first.s - (second?.s || 0) >= gap;
    // nejistý kandidát se nehlásí jako port, jen pro ladění
    return { id: confident ? first.id : null, candidate: first?.id || null, score: +(first?.s || 0).toFixed(2), confident, paleBackground: strict };
  };
  return { A: pick('A'), B: pick('B'), scores };
}

// ---------- Registrace mřížky LED ----------

// Napasování šablony celé desky: hrubé prohledání (měřítko, natočení, posun) na řídkém
// vzorku bodů, pak dorovnání po souřadnicích s půlením kroku na všech bodech šablony.
const TPL = (() => {
  const T = BOARD_TEMPLATE, xs = [], ys = [], ts = [];
  for (let iy = 0; iy < T.ny; iy++) {
    for (let ix = 0; ix < T.nx; ix++) {
      const t = T.data[iy * T.nx + ix];
      if (t === -128) continue;                 // maska (baterie, sloupce LED)
      xs.push(T.x0 + (T.x1 - T.x0) * ix / (T.nx - 1));
      ys.push(T.y0 + (T.y1 - T.y0) * iy / (T.ny - 1));
      ts.push(t);
    }
  }
  return { x: Float32Array.from(xs), y: Float32Array.from(ys), t: Float32Array.from(ts) };
})();

// prev = napasování z předchozího snímku živého náhledu (normalizované k obdélníku krytu):
// když pořád sedí, hrubé prohledání se přeskočí.
function registerBoard(img, b, sp, prev) {
  const { data, width: W, height: H } = img;
  const gcx = b.x + b.w / 2, gcy = b.y + b.h / 2;
  const n = TPL.t.length;
  const score = (p, step) => {
    const c = Math.cos(p[1]) * p[0], si = Math.sin(p[1]) * p[0];
    let k = 0, sp_ = 0, spp = 0, st = 0, stt = 0, stp = 0;
    for (let i = 0; i < n; i += step) {
      const mx = b.x + TPL.x[i] * b.w - gcx, my = b.y + TPL.y[i] * b.h - gcy;
      const xi = Math.round(gcx + c * mx - si * my + p[2]), yi = Math.round(gcy + si * mx + c * my + p[3]);
      const g = xi >= 0 && yi >= 0 && xi < W && yi < H ? Math.min(230, data[(yi * W + xi) * 4 + 1]) : 0;
      const t = TPL.t[i];
      k++; sp_ += g; spp += g * g; st += t; stt += t * t; stp += t * g;
    }
    const cov = stp - (st * sp_) / k, vg = spp - (sp_ * sp_) / k, vt = stt - (st * st) / k;
    return vg > 0 && vt > 0 ? cov / Math.sqrt(vg * vt) : -1;
  };
  let best = [1, 0, 0, 0], bestV = -2;
  const rad = Math.PI / 180;
  const coarse = (th0, s0, s1) => {
    for (let s = s0; s <= s1 + 1e-6; s += 0.04) {
      for (const th of [th0 - 3 * rad, th0, th0 + 3 * rad]) {
        for (let ky = -6; ky <= 6; ky++) {
          for (let kx = -4; kx <= 4; kx++) {
            const p = [s, th, kx * 0.02 * b.w, ky * 0.5 * sp];
            const v = score(p, 5);
            if (v > bestV) { bestV = v; best = p; }
          }
        }
      }
    }
  };
  const warm = prev && [prev.s, prev.th, prev.tx * b.w, prev.ty * b.h];
  if (warm && score(warm, 5) >= 0.6) { best = warm; bestV = 1; }
  else {
    // baterií nahoru; když deska nesedí, zkusit baterií dolů (180° – stejně dobře čitelná)
    // a nakonec na bok (90° – na výšku se do rámečku nevejde, jen poradit otočení)
    coarse(0, 0.88, 1.22);
    if (bestV < 0.6) coarse(Math.PI, 0.88, 1.22);
    if (bestV < 0.5) { coarse(Math.PI / 2, 0.6, 0.9); coarse(-Math.PI / 2, 0.6, 0.9); }
  }
  let step = [0.02, 1 * rad, 0.01 * b.w, 0.25 * sp];
  let v = score(best, 1);
  for (let it = 0; it < 5; it++) {
    let improved = true;
    while (improved) {
      improved = false;
      for (let i = 0; i < 4; i++) {
        for (const d of [-1, 1]) {
          const q = best.slice(); q[i] += d * step[i];
          const vq = score(q, 1);
          if (vq > v) { v = vq; best = q; improved = true; }
        }
      }
    }
    step = step.map((x) => x / 2);
  }
  return { s: best[0], th: best[1], tx: best[2], ty: best[3], ncc: v };
}

// Který port se na své straně nejvíc liší od ostatních: kabel je v každé straně zasunutý jen do
// jednoho portu, takže stačí porovnat pruhy těsně za ústím portů mezi sebou (stejné pozadí,
// stejné světlo) – bez předpokladů o barvě kabelu a pozadí. Skóre = vzdálenost k nejpodobnějšímu
// jinému portu téže strany (popis pruhu: průměrná barva, rozptyl jasu, hrany).
function portOddness(img, b, place) {
  const { data, width: W, height: H } = img;
  const N = 16;
  const feat = (p) => {
    const lo = p.pos - p.span * 0.35, hi = p.pos + p.span * 0.35, d0 = 0.012, d1 = 0.06;
    const lum = new Float32Array(N * N); let r = 0, g = 0, bl = 0;
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const u = lo + (hi - lo) * i / (N - 1), d = d0 + (d1 - d0) * j / (N - 1);
        const q = p.edge === 'left' ? { x: -d, y: u } : p.edge === 'right' ? { x: 1 + d, y: u } : { x: u, y: 1 + d * 1.215 };
        const [x, y] = place(q);
        const xi = Math.min(W - 1, Math.max(0, Math.round(x))), yi = Math.min(H - 1, Math.max(0, Math.round(y)));
        const k = (yi * W + xi) * 4;
        r += data[k]; g += data[k + 1]; bl += data[k + 2];
        lum[j * N + i] = (data[k] + data[k + 1] + data[k + 2]) / 3;
      }
    }
    let m = 0; for (const v of lum) m += v; m /= lum.length;
    let sd = 0; for (const v of lum) sd += (v - m) ** 2; sd = Math.sqrt(sd / lum.length);
    let ga = 0, gb = 0;
    for (let j = 0; j < N; j++) for (let i = 1; i < N; i++) ga += Math.abs(lum[j * N + i] - lum[j * N + i - 1]);
    for (let j = 1; j < N; j++) for (let i = 0; i < N; i++) gb += Math.abs(lum[j * N + i] - lum[(j - 1) * N + i]);
    const n = N * N;
    // gradient podél hrany / napříč hranou (nezávisle na tom, jak je hrana v obraze otočená)
    const [along, across] = p.edge === 'bottom' ? [ga, gb] : [gb, ga];
    return [r / n / 40, g / n / 40, bl / n / 40, sd / 20, along / (N * (N - 1)) / 8, across / (N * (N - 1)) / 8];
  };
  const F = Object.fromEntries(PORTS.map((p) => [p.id, feat(p)]));
  const dist = (a, c) => Math.sqrt(a.reduce((s, v, i) => s + (v - c[i]) ** 2, 0));
  const scores = {};
  for (const side of ['A', 'B']) {
    const ids = PORTS.filter((p) => p.side === side).map((p) => p.id);
    for (const id of ids) scores[id] = Math.min(...ids.filter((o) => o !== id).map((o) => dist(F[id], F[o])));
  }
  return scores;
}

// Spojení: dosavadní detekce (pruh proti pozadí) je opatrná a skoro nechybuje – má přednost.
// Jinak rozhodne „nejodlišnější port“, jen s jasným náskokem. Na straně B navíc omezí výběr
// to, co svítí: piny USB-C svítí jen z portu USB-C, A6/A7 bez USB-C jen z Lightningu.
const B_CANDIDATES = {
  usbc: ['B_USBC'], lightning: ['B_LIGHTNING'], b3: ['B_USBB3', 'B_MICROB3'],
  b2: ['B_USBB3', 'B_MICROB3', 'B_MINIB', 'B_MICROB2', 'B_LIGHTNING'],
};
function combinePorts(old, odd, type) {
  const pick = (side, cands) => {
    const o = old[side];
    if (o.confident && cands.includes(o.id)) return { ...o, source: 'okraj' };
    if (cands.length === 1) return { id: cands[0], candidate: cands[0], score: 1, confident: true, source: 'LED' };
    const list = cands.map((id) => ({ id, s: odd[id] })).sort((a, c) => c.s - a.s);
    const margin = list[0].s - (list[1]?.s || 0);
    const confident = margin >= LIMITS.portOddMargin;
    return { id: confident ? list[0].id : null, candidate: list[0].id, score: +margin.toFixed(2), confident, source: 'tvar' };
  };
  return {
    A: pick('A', PORTS.filter((p) => p.side === 'A').map((p) => p.id)),
    // bez rozsvícených LED (prázdná deska) typ konektoru B neznáme → všechny porty B
    B: pick('B', type && B_CANDIDATES[type.id] ? B_CANDIDATES[type.id] : PORTS.filter((p) => p.side === 'B').map((p) => p.id)),
    scores: old.scores, odd: Object.fromEntries(Object.entries(odd).map(([k, v]) => [k, +v.toFixed(2)])),
  };
}
