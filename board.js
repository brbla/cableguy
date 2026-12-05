// Geometrie desky USB Cable Checker – jediný zdroj pravdy pro rámeček i detekci.
// Souřadnice jsou normalizované k obrysu AKRYLOVÉHO KRYTU v referenční orientaci
// (baterie nahoře): 0,0 = levý horní roh krytu, 1,1 = pravý dolní roh.
// Změřeno na fotkách z test-photos/ (2026-12-05), viz tools/fixtures.json.

export const BOARD = {
  aspect: 1.215,                                   // šířka : výška krytu
  battery: { x: 0.492, y: 0.152, r: 0.110 },       // r jako podíl šířky (změřeno na 4 fotkách)
  switch:  { x: 0.177, y: 0.099, w: 0.09, h: 0.05 },
  vin:     { x: 0.812, y: 0.107, w: 0.07, h: 0.07 },
};

// edge: 'left' | 'right' | 'bottom'; pos = střed podél hrany, span = délka podél hrany (podíl hrany).
export const PORTS = [
  { id: 'A_USBA3',     side: 'A', edge: 'left',   pos: 0.281, span: 0.17 },
  { id: 'A_USBA2',     side: 'A', edge: 'left',   pos: 0.497, span: 0.16 },
  { id: 'A_USBC',      side: 'A', edge: 'left',   pos: 0.727, span: 0.10 },
  { id: 'B_USBB3',     side: 'B', edge: 'right',  pos: 0.273, span: 0.15, mark: 'a' },
  { id: 'B_USBC',      side: 'B', edge: 'right',  pos: 0.507, span: 0.10, mark: 'b' },
  { id: 'B_MICROB3',   side: 'B', edge: 'right',  pos: 0.723, span: 0.12, mark: 'c' },
  { id: 'B_MINIB',     side: 'B', edge: 'bottom', pos: 0.813, span: 0.08, mark: 'd' },
  { id: 'B_LIGHTNING', side: 'B', edge: 'bottom', pos: 0.654, span: 0.09, mark: 'e' },
  { id: 'B_MICROB2',   side: 'B', edge: 'bottom', pos: 0.506, span: 0.07, mark: 'f' },
];

// Úseky hran bez portů – vzorek pozadí pro rozpoznání kabelu.
export const EDGE_BACKGROUND = {
  left:   [[0.04, 0.14], [0.86, 0.96]],
  right:  [[0.04, 0.14], [0.86, 0.96]],
  bottom: [[0.08, 0.40]],
};

const ROW_B = ['GND', 'TX2+', 'TX2-', 'VBUS', 'CC2', 'D+', 'D-', 'SBU2', 'VBUS', 'RX1-', 'RX1+', 'GND'];
const ROW_A = ['GND', 'RX2+', 'RX2-', 'VBUS', 'SBU1', 'D-', 'D+', 'CC1', 'VBUS', 'TX1-', 'TX1+', 'GND'];
const COL_B = 0.430, COL_A = 0.560;
export const ROW_TOP = 0.332, ROW_BOTTOM = 0.810;
export const ROW_SPACING = (ROW_BOTTOM - ROW_TOP) / 11;   // podíl výšky

const rowY = (i) => ROW_TOP + ROW_SPACING * i;

export const LEDS = [
  ...ROW_B.map((name, i) => ({ id: `B${i + 1}`, name, x: COL_B, y: rowY(i) })),
  ...ROW_A.map((name, i) => ({ id: `A${12 - i}`, name, x: COL_A, y: rowY(i) })),
  { id: 'ID',     name: 'ID',     x: 0.344, y: 0.892 },
  { id: 'SHIELD', name: 'SHIELD', x: 0.344, y: 0.934 },
];
