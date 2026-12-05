// Jazyk veřejné verze: ?lang=en|cs (pamatuje se), jinak podle telefonu (čeština/slovenština → cs, jinak en).
// Texty se píšou na místě jako dvojice L('česky', 'English') – vyhodnotí se až při volání.
const KEY = 'capture.lang';
const param = new URLSearchParams(location.search).get('lang');
if (param === 'cs' || param === 'en') localStorage.setItem(KEY, param);

export let LANG = localStorage.getItem(KEY)
  || (/^(cs|sk)\b/i.test(navigator.language || '') ? 'cs' : 'en');

export function setLang(lang, persist = true) {
  LANG = lang;
  if (persist) localStorage.setItem(KEY, lang);
  document.documentElement.lang = lang;
}

export const L = (cs, en) => (LANG === 'en' ? en : cs);

// Statické texty v HTML: element s data-en="…" (textContent) nebo data-en-aria="…" (aria-label)
export function translatePage() {
  document.documentElement.lang = LANG;
  if (LANG !== 'en') return;
  for (const el of document.querySelectorAll('[data-en]')) el.textContent = el.dataset.en;
  for (const el of document.querySelectorAll('[data-en-aria]')) el.setAttribute('aria-label', el.dataset.enAria);
  if (document.body.dataset.enTitle) document.title = document.body.dataset.enTitle;
}
