#!/usr/bin/env python3
"""Vytvoří template.js: průměrný vzhled celé desky v souřadnicích krytu.

quality.js na šablonu napasuje posun, měřítko a natočení desky (popisky, kroužky ⊕ ⊖ f,
krytky portů, okraje); LED pak leží tam, kam je šablona umístí. Bere se zelený kanál
(červená záře LED v něm skoro chybí), oříznutý na 230. Baterie (odlesky) a sloupce LED
(záře) jsou maskované hodnotou -128.

Použití:
  python3 tools/make_template.py VYSLEDKY.json [VYLOUČIT ...]
VYSLEDKY.json = window.testResults.results z tools/test.html (obsahuje polohy LED);
VYLOUČIT = části názvů fotek se špatně napasovanou mřížkou.
"""
import base64
import json
import sys

import numpy as np
from PIL import Image

# Musí odpovídat board.js
COL_B, COL_A, Y1, Y12 = 0.430, 0.560, 0.332, 0.810
SP = (Y12 - Y1) / 11
MODEL = {}
for i in range(12):
    MODEL[f'B{i + 1}'] = (COL_B, Y1 + SP * i)
    MODEL[f'A{12 - i}'] = (COL_A, Y1 + SP * i)
MODEL['ID'] = (0.344, 0.892)
MODEL['SHIELD'] = (0.344, 0.934)

X0, X1, NX = 0.02, 0.98, 96
Y0, Y1T, NY = 0.02, 0.98, 80


def main():
    results = json.load(open(sys.argv[1]))
    exclude = sys.argv[2:]
    gx, gy = np.meshgrid(np.linspace(X0, X1, NX), np.linspace(Y0, Y1T, NY))
    mask = ((gx - 0.492) / 0.125) ** 2 + ((gy - 0.152) / 0.15) ** 2 >= 1
    mask &= ~(((abs(gx - COL_B) < 0.035) | (abs(gx - COL_A) < 0.035)) & (gy > 0.30) & (gy < 0.84))
    mask &= ~((abs(gx - 0.344) < 0.03) & (gy > 0.87))
    mask = mask.ravel()
    pts = np.c_[gx.ravel(), gy.ravel(), np.ones(gx.size)][mask]
    patches = []
    for r in results:
        if any(e in r['file'] for e in exclude) or not any(l[3] == 'on' for l in r['leds']):
            continue
        P = np.array([MODEL[l[0]] for l in r['leds']])
        Q = np.array([[l[1], l[2]] for l in r['leds']])
        A, *_ = np.linalg.lstsq(np.c_[P, np.ones(len(P))], Q, rcond=None)
        im = Image.open('test-photos/' + r['file']).convert('RGB')
        w, h = im.size
        a = np.asarray(im.resize((800, round(h * 800 / w)), Image.BILINEAR)).astype(float)
        xy = pts @ A
        xs = np.clip(xy[:, 0].round().astype(int), 0, a.shape[1] - 1)
        ys = np.clip(xy[:, 1].round().astype(int), 0, a.shape[0] - 1)
        p = np.minimum(a[ys, xs, 1], 230)
        p = p - p.mean()
        patches.append(p / (np.linalg.norm(p) + 1e-9))
    t = np.mean(patches, 0)
    t = t - t.mean()
    t = t / np.abs(t).max()
    full = np.full(NX * NY, -128, dtype=np.int16)
    full[mask] = np.round(t * 127)
    q = full.astype(np.int8)
    b64 = base64.b64encode(q.tobytes()).decode()
    with open('template.js', 'w') as f:
        f.write('// Vygenerováno tools/make_template.py z %d fotek – needitovat ručně.\n' % len(patches))
        f.write('// Vzhled celé desky (zelený kanál), mřížka NX×NY v souřadnicích krytu; -128 = maska.\n')
        f.write(f'export const BOARD_TEMPLATE = {{ x0: {X0}, x1: {X1}, nx: {NX}, y0: {Y0}, y1: {Y1T}, ny: {NY},\n')
        f.write(f"  data: Int8Array.from(atob('{b64}'), (c) => (c.charCodeAt(0) << 24) >> 24) }};\n")
    print('šablona z', len(patches), 'fotek')


if __name__ == '__main__':
    main()
