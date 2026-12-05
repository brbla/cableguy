// Vyhodnocení kabelu podle rozsvícených LED (zadání 6.2). Čistá funkce, bez UI.
import { L } from './i18n.js';
// Nezávislé na zvolených portech – posuzuje úplnost párů a úroveň kabelu.

const GND = ['B1', 'B12', 'A1', 'A12'];
const VBUS = ['B4', 'B9', 'A4', 'A9'];
const PAIRS = {
  'D+/D− (řada B)': ['B6', 'B7'],
  'D+/D− (řada A)': ['A6', 'A7'],
  'TX2': ['B2', 'B3'],
  'RX1': ['B10', 'B11'],
  'RX2': ['A11', 'A10'],
  'TX1': ['A3', 'A2'],
};
const SS = ['TX2', 'RX1', 'RX2', 'TX1'];
const pairLabel = (name) => name.replace('(řada B)', L('(řada B)', '(row B)')).replace('(řada A)', L('(řada A)', '(row A)'));
const NAMES = {
  B6: 'D+', B7: 'D−', A6: 'D+', A7: 'D−', B2: 'TX2+', B3: 'TX2−', B10: 'RX1−', B11: 'RX1+',
  A11: 'RX2+', A10: 'RX2−', A3: 'TX1−', A2: 'TX1+',
};

// Zapojení testeru (návod Treedix, potisk na zadní straně desky): všechny piny portu na straně A
// jsou na napájení, každý pin portu na straně B má svou LED. LED tedy říká „tento pin konektoru B
// je kabelem propojený“ – ne s kterým pinem (prohozené nebo zkratované vodiče tester nepozná).
//   USB-C (strana B):          všech 24 pinů → LED A1–A12, B1–B12
//   micro-B / mini-B (5 pinů): VBUS→B9, D−→B7, D+→B6, ID→ID, GND→B1
//   Type-B 3.0 / micro-B 3.0:  totéž + TX2−→B3, TX2+→B2, GND_DRAIN→B12, RX1−→B10, RX1+→B11
//   Lightning:                 GND→B1, VBUS→B9, lane 0 → A7/A6, lane 1 → B7/B6 (ACC jen na pájecí plošky)
// Kontakty, které má jen USB-C (Lightning ani starší konektory je nemají):
const C_ONLY = ['A1', 'A12', 'A4', 'A9', 'B4', 'A5', 'B5', 'A8', 'B8', 'A2', 'A3', 'A10', 'A11'];
const SS3_LEGACY = ['B2', 'B3', 'B10', 'B11', 'B12'];

// Typ konektoru na straně B podle toho, které piny svítí
function connectorType(on) {
  const has = (ids) => ids.some((id) => on.has(id));
  if (has(C_ONLY)) return { id: 'usbc', name: 'USB-C' };
  if (has(['A6', 'A7'])) return { id: 'lightning', name: 'Lightning' };
  if (has(SS3_LEGACY)) return { id: 'b3', name: 'USB-B 3.0 / micro-B 3.0' };
  return { id: 'b2', name: L('USB-B / micro-B / mini-B 2.0 nebo Lightning', 'USB-B / micro-B / mini-B 2.0 or Lightning') };
}

/**
 * @param {Iterable<string>} litIds  id rozsvícených LED (B1…, A12…, ID, SHIELD)
 * @param {{portA?: string}} [ctx]   port na straně A, pokud je známý (z obrazu nebo z volby)
 */
export function classify(litIds, ctx = {}) {
  const on = new Set(litIds);
  const has = (ids) => ids.some((id) => on.has(id));
  const signal = [...on].filter((id) => id !== 'ID' && id !== 'SHIELD');

  if (!signal.length) {
    return { verdict: 'none', title: L('Nic nesvítí', 'Nothing lit'), detail: L('Kabel není zapojen, tester je vypnutý, nebo je vybitá baterie.', 'No cable plugged in, the tester is off, or its battery is flat.'), faults: [] };
  }

  const type = connectorType(on);
  const notes = [];
  const faults = [];
  if (!has(GND)) faults.push(L('chybí zem (GND)', 'no ground (GND)'));
  if (!has(VBUS)) faults.push(L('chybí napájení (VBUS)', 'no power (VBUS)'));

  const complete = [], broken = [];
  for (const [name, [p, n]] of Object.entries(PAIRS)) {
    if (on.has(p) && on.has(n)) complete.push(name);
    else if (on.has(p) || on.has(n)) broken.push({ name, text: `${pairLabel(name)}: ${L('svítí jen', 'only')} ${NAMES[on.has(p) ? p : n]}${L('', ' lit')}` });
  }
  const usb2 = complete.some((n) => n.startsWith('D+'));
  // Rozbitý D pár v jedné řadě nevadí, pokud je druhá řada kompletní (otočení USB-C)
  for (const b of broken) {
    if (b.name.startsWith('D+') && usb2) continue;
    faults.push(L(`přerušený ${b.text}`, `broken ${b.text}`));
  }

  const ssCount = complete.filter((n) => SS.includes(n)).length;
  const caps = [L('nabíjení', 'charging')];
  if (usb2) caps.push(L('data USB 2.0', 'USB 2.0 data'));
  if (ssCount >= 2) caps.push('USB 3.x');
  if (ssCount >= 4 && on.has('B8') && on.has('A8')) caps.push(L('plně osazený USB-C (video, SBU)', 'full-featured USB-C (video, SBU)'));

  if (type.id === 'usbc') {
    // v USB-C konektoru jsou čtyři kontakty GND a čtyři VBUS; chybějící = konektor nedosedá
    // nebo levný kabel neosadil všechny kontakty (nabíjí, ale méně spolehlivě)
    const g = GND.filter((id) => on.has(id)).length, v = VBUS.filter((id) => on.has(id)).length;
    if (g < 4 || v < 4) notes.push(L(`kontakty GND ${g}/4, VBUS ${v}/4`, `contacts GND ${g}/4, VBUS ${v}/4`));
    // kabel C↔C vede jediný CC vodič; bez něj USB-C nabíječka nepustí napájení
    // (kabel A↔C vodič CC nemá – tam je to v pořádku; strana A se z LED poznat nedá)
    if (!on.has('A5') && !on.has('B5')) {
      if (ctx.portA === 'A_USBC') faults.push(L('chybí CC – z USB-C nabíječky nenabije', 'no CC – will not charge from a USB-C charger'));
      else if (!ctx.portA) notes.push(L('bez CC: z USB-C nabíječky nenabije (u kabelu A↔C je to v pořádku)', 'no CC: will not charge from a USB-C charger (fine for an A↔C cable)'));
    }
  }
  if (type.id === 'lightning') notes.push(L('originalitu (MFi čip) tester nepozná', 'the tester cannot tell if it is genuine (MFi chip)'));
  if (on.has('ID')) notes.push(L('propojený pin ID – OTG nebo nestandardní kabel', 'ID pin connected – OTG or non-standard cable'));
  if (on.has('SHIELD')) notes.push(L('stínění propojené', 'shield connected'));

  if (faults.length) {
    return { verdict: 'bad', title: L('Vadný', 'Faulty'), detail: faults.join(', '), faults, caps, type, notes };
  }
  if (!usb2 && !ssCount) {
    return { verdict: 'charge', title: L('Jen nabíjení', 'Charge only'), detail: L('Kabel nemá datové vodiče.', 'The cable has no data wires.'), faults, caps, type, notes };
  }
  return { verdict: 'ok', title: 'OK', detail: `${L('Umí', 'Supports')}: ${caps.join(', ')}`, faults, caps, type, notes };
}
