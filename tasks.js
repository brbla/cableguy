// Co nafotit pro učení. a/b = porty (null = nechat, co je zvolené; 'NONE' = bez kabelu),
// note = značka do názvu souboru, count = kolik snímků, expect = známý vzor LED (jen ověřené).

const REF = ['B1', 'B6', 'B7', 'B9', 'SHIELD'];

export const TASKS = [
  { id: 'empty', title: 'Bez kabelu, tester zapnutý', a: 'NONE', b: 'NONE', note: 'prazdny', count: 2, expectNone: true,
    how: 'Nic nezapojuj, zapni vypínač. Ukáže, jak deska vypadá bez svitu.' },
  { id: 'ref', title: 'Referenční USB 2.0 A ↔ B', a: 'A_USBA3', b: 'B_USBB3', note: 'ref', count: 3, expect: REF,
    how: 'Kabel A–B (tiskárnový). Běžné světlo, telefon kolmo.' },
  { id: 'ref-dark', title: 'Referenční A ↔ B – šero', a: 'A_USBA3', b: 'B_USBB3', note: 'tma', count: 2, expect: REF,
    how: 'Ztlum světlo v místnosti.' },
  { id: 'ref-lamp', title: 'Referenční A ↔ B – silná lampa', a: 'A_USBA3', b: 'B_USBB3', note: 'lampa', count: 2, expect: REF,
    how: 'Silné světlo shora nebo z boku, klidně s odlesky.' },
  { id: 'ref-tilt', title: 'Referenční A ↔ B – mírně šikmo', a: 'A_USBA3', b: 'B_USBB3', note: 'sikmo', count: 2, expect: REF,
    how: 'Telefon nakloň o 10–20°, deska pořád v rámečku.' },
  { id: 'ref-a2', title: 'A ↔ B v portu A 2.0', a: 'A_USBA2', b: 'B_USBB3', note: 'a2', count: 1,
    how: 'Stejný kabel, na straně A zasuň do prostředního portu (2.0).' },
  { id: 'microb', title: 'A ↔ micro-B', a: 'A_USBA2', b: 'B_MICROB2', note: 'microb', count: 2,
    how: 'Běžný kabel od starších telefonů/powerbank. Víc kusů = lepší (do poznámky jaký).' },
  { id: 'a-c', title: 'A ↔ USB-C', a: 'A_USBA3', b: 'B_USBC', note: 'a-c', count: 2,
    how: 'Kabel A–C. Pokud máš 2.0 i 3.x, nafoť oba a napiš do poznámky.' },
  { id: 'c-c', title: 'USB-C ↔ USB-C', a: 'A_USBC', b: 'B_USBC', note: 'cc', count: 2,
    how: 'Kabel C–C.' },
  { id: 'c-c-flip', title: 'USB-C ↔ USB-C – otočený', a: 'A_USBC', b: 'B_USBC', note: 'flipcc', count: 2,
    how: 'Stejný kabel, jeden konec otoč o 180°.' },
  { id: 'a-ltng', title: 'A ↔ Lightning', a: 'A_USBA2', b: 'B_LIGHTNING', note: 'ltng', count: 1,
    how: 'Kabel A–Lightning.' },
  { id: 'c-ltng', title: 'USB-C ↔ Lightning', a: 'A_USBC', b: 'B_LIGHTNING', note: 'c-ltng', count: 1,
    how: 'Kabel C–Lightning.' },
  { id: 'minib', title: 'A ↔ mini-B', a: 'A_USBA2', b: 'B_MINIB', note: 'minib', count: 1,
    how: 'Starší kabel mini-USB.' },
  { id: 'microb3', title: 'A ↔ micro-B 3.0', a: 'A_USBA3', b: 'B_MICROB3', note: 'microb3', count: 1,
    how: 'Široký kabel od externích disků.' },
  { id: 'charge', title: 'Jen nabíjecí kabel', a: null, b: null, note: 'nabijeci', count: 1,
    how: 'Kabel, který neumí data (pokud máš). Porty zvol podle kabelu.' },
  { id: 'broken', title: 'Vadný kabel', a: null, b: null, note: 'vadny', count: 1,
    how: 'Kabel, o kterém víš, že nefunguje. Porty zvol podle kabelu.' },
];

// Kolik fotek k úkolu už je – podle názvů souborů „…_A__B__note[...].jpg“.
export function taskDone(task, names) {
  return names.filter((n) => {
    const m = n.match(/_(A_[A-Z0-9]+|NONE)__(B_[A-Z0-9]+|NONE)(?:__([a-z0-9-]+))?(?:_\d+)?\.jpg$/);
    if (!m) return false;
    const note = m[3] || '';
    if (note !== task.note && !note.startsWith(task.note + '-')) return false;
    return (!task.a || m[1] === task.a) && (!task.b || m[2] === task.b);
  }).length;
}
