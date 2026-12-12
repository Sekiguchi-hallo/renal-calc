'use strict';

// 図とグラフ（SVG）。外部ライブラリは使わない。色はすべて style.css の .viz-* クラスで決める。

const SVGNS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs, parent) {
  const e = document.createElementNS(SVGNS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(e);
  return e;
}

function svgText(parent, x, y, s, cls, anchor) {
  const t = svgEl('text', { x, y, class: cls, 'text-anchor': anchor || 'middle' }, parent);
  t.textContent = s;
  return t;
}

function svgClear(svg) {
  while (svg.firstChild) svg.removeChild(svg.firstChild);
}

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

// 上の角だけ丸めた棒（土台側は四角）
function barPath(x, yTop, w, yBase) {
  const h = yBase - yTop;
  const r = Math.min(4, w / 2, h);
  return 'M' + x + ',' + yBase + 'V' + (yTop + r) + 'Q' + x + ',' + yTop + ' ' + (x + r) + ',' + yTop +
    'H' + (x + w - r) + 'Q' + (x + w) + ',' + yTop + ' ' + (x + w) + ',' + (yTop + r) + 'V' + yBase + 'Z';
}

// 図を出すか隠すか（figure 要素ごと）
function showFigure(svg, show) {
  const fig = svg.closest('figure');
  if (fig) fig.hidden = !show;
}

// 図のマークをタップ・ホバー・フォーカスしたときに、図の下の一行に値を出す
function bindTip(mark, tipEl, text) {
  mark.setAttribute('tabindex', '0');
  mark.setAttribute('role', 'img');
  mark.setAttribute('aria-label', text);
  const show = () => { tipEl.textContent = text; };
  mark.addEventListener('pointerenter', show);
  mark.addEventListener('click', show);
  mark.addEventListener('focus', show);
}

// ---- BMI（半円メーター） ----

// 日本肥満学会の判定基準による肥満度
function bmiDegree(bmi) {
  if (bmi < 18.5) return '低体重';
  if (bmi < 25) return '普通体重';
  if (bmi < 30) return '肥満1度';
  if (bmi < 35) return '肥満2度';
  if (bmi < 40) return '肥満3度';
  return '肥満4度';
}

function renderBmiChart(svg, bubbleEl, body) {
  if (!body || body.error) { svgClear(svg); showFigure(svg, false); return; }
  showFigure(svg, true);
  svgClear(svg);
  const cx = 120;
  const cy = 118;
  const R = 100;
  const r = 66;
  const lo = 15;
  const hi = 40;
  const ang = (v) => Math.PI * (1 - (clamp(v, lo, hi) - lo) / (hi - lo));
  const pt = (a, rad) => [cx + rad * Math.cos(a), cy - rad * Math.sin(a)];
  const gap = 0.012;
  const zones = [
    { from: 15, to: 18.5, cls: 'gz-low' },
    { from: 18.5, to: 25, cls: 'gz-normal' },
    { from: 25, to: 30, cls: 'gz-ob1' },
    { from: 30, to: 40, cls: 'gz-ob2' }
  ];
  zones.forEach((z, i) => {
    const a0 = ang(z.from) - (i === 0 ? 0 : gap);
    const a1 = ang(z.to) + (i === zones.length - 1 ? 0 : gap);
    const [x0, y0] = pt(a0, R);
    const [x1, y1] = pt(a1, R);
    const [x2, y2] = pt(a1, r);
    const [x3, y3] = pt(a0, r);
    svgEl('path', {
      d: 'M' + x0 + ',' + y0 + ' A' + R + ',' + R + ' 0 0 1 ' + x1 + ',' + y1 +
        ' L' + x2 + ',' + y2 + ' A' + r + ',' + r + ' 0 0 0 ' + x3 + ',' + y3 + 'Z',
      class: 'gz ' + z.cls
    }, svg);
  });
  [18.5, 25, 30].forEach((t) => {
    const [tx, ty] = pt(ang(t), R + 9);
    svgText(svg, tx, ty + 3, String(t), 'viz-tick');
  });
  svgText(svg, cx - (R + r) / 2, cy + 14, '15', 'viz-tick');
  svgText(svg, cx + (R + r) / 2, cy + 14, '40', 'viz-tick');

  // 針
  const a = ang(body.bmi);
  const [nx, ny] = pt(a, R - 8);
  const [bx1, by1] = pt(a + Math.PI / 2, 5);
  const [bx2, by2] = pt(a - Math.PI / 2, 5);
  svgEl('path', { d: 'M' + bx1 + ',' + by1 + ' L' + nx + ',' + ny + ' L' + bx2 + ',' + by2 + 'Z', class: 'needle' }, svg);
  svgEl('circle', { cx, cy, r: 8, class: 'needle' }, svg);

  const degree = bmiDegree(body.bmi);
  bubbleEl.textContent = '肥満度：' + degree + '・BMI ' + body.bmi.toFixed(1);
  svg.setAttribute('aria-label', '肥満度のメーター：BMI ' + body.bmi.toFixed(1) + '、' + degree);
}

// ---- GFR区分（顔アイコン） ----

const GFR_FACES = [
  { g: 'G1', range: '≥90', min: 90 },
  { g: 'G2', range: '60–89', min: 60 },
  { g: 'G3a', range: '45–59', min: 45 },
  { g: 'G3b', range: '30–44', min: 30 },
  { g: 'G4', range: '15–29', min: 15 },
  { g: 'G5', range: '<15', min: -Infinity }
];

function gfrIndex(egfr) {
  return GFR_FACES.findIndex((f) => egfr >= f.min);
}

function drawFace(svg, cx, cy, rad, idx, active) {
  const s = rad / 18;
  const g = svgEl('g', { class: active ? 'face face-g' + (idx + 1) : 'face face-dim' }, svg);
  svgEl('circle', { cx, cy, r: rad, class: 'face-bg' }, g);
  svgEl('circle', { cx: cx - 6 * s, cy: cy - 4 * s, r: 2 * s, class: 'face-ink' }, g);
  svgEl('circle', { cx: cx + 6 * s, cy: cy - 4 * s, r: 2 * s, class: 'face-ink' }, g);
  const mouths = [
    'M' + (cx - 8 * s) + ',' + (cy + 4 * s) + ' Q' + cx + ',' + (cy + 13 * s) + ' ' + (cx + 8 * s) + ',' + (cy + 4 * s),
    'M' + (cx - 7 * s) + ',' + (cy + 5 * s) + ' Q' + cx + ',' + (cy + 10 * s) + ' ' + (cx + 7 * s) + ',' + (cy + 5 * s),
    'M' + (cx - 6 * s) + ',' + (cy + 7 * s) + ' H' + (cx + 6 * s),
    'M' + (cx - 6 * s) + ',' + (cy + 9 * s) + ' Q' + cx + ',' + (cy + 6 * s) + ' ' + (cx + 6 * s) + ',' + (cy + 9 * s),
    'M' + (cx - 7 * s) + ',' + (cy + 10 * s) + ' Q' + cx + ',' + (cy + 3 * s) + ' ' + (cx + 7 * s) + ',' + (cy + 10 * s),
    'M' + (cx - 7 * s) + ',' + (cy + 11 * s) + ' Q' + cx + ',' + (cy + 2 * s) + ' ' + (cx + 7 * s) + ',' + (cy + 11 * s)
  ];
  svgEl('path', { d: mouths[idx], class: 'face-line' }, g);
  if (idx === 5) {
    svgEl('path', { d: 'M' + (cx - 10 * s) + ',' + (cy - 8 * s) + ' L' + (cx - 3 * s) + ',' + (cy - 11 * s), class: 'face-line' }, g);
    svgEl('path', { d: 'M' + (cx + 10 * s) + ',' + (cy - 8 * s) + ' L' + (cx + 3 * s) + ',' + (cy - 11 * s), class: 'face-line' }, g);
  }
}

function renderGfrChart(svg, renal) {
  // stage：区分を決める値（2歳未満は%GFR、それ以外はeGFR）
  const cr = renal && !renal.error && renal.cr ? renal.cr.stage : null;
  const cys = renal && !renal.error && renal.cys && renal.cys.valid ? renal.cys.stage : null;
  const pct = !!(renal && renal.byPct);
  const fmt = (v) => (pct ? Math.round(v) + '%' : v.toFixed(1));
  if (cr === null && cys === null) { svgClear(svg); showFigure(svg, false); return; }
  showFigure(svg, true);
  svgClear(svg);
  const crIdx = cr !== null ? gfrIndex(cr) : -1;
  const cysIdx = cys !== null ? gfrIndex(cys) : -1;
  const step = 50;
  const cy = 50;
  GFR_FACES.forEach((f, i) => {
    const cx = 25 + step * i;
    const active = i === crIdx || i === cysIdx;
    drawFace(svg, cx, cy, active ? 21 : 15, i, active);
    svgText(svg, cx, 88, f.g, active ? 'viz-value' : 'viz-label');
    svgText(svg, cx, 101, pct ? f.range + '%' : f.range, 'viz-tick');
    const tags = [];
    if (i === crIdx) tags.push('cr ' + fmt(cr));
    if (i === cysIdx) tags.push('cys ' + fmt(cys));
    tags.forEach((t, k) => svgText(svg, cx, 11 + k * 11 - (tags.length - 1) * 5, t, 'viz-value'));
  });
  const parts = [];
  if (crIdx >= 0) parts.push('eGFRcr ' + GFR_FACES[crIdx].g);
  if (cysIdx >= 0) parts.push('eGFRcys ' + GFR_FACES[cysIdx].g);
  svg.setAttribute('aria-label', 'GFR区分：' + parts.join('、'));
}

// ---- 同年代のCr分布（ヒストグラム） ----
function renderCrHistogram(svg, tipEl, ref, counts, binLabels) {
  if (!ref || ref.error) { svgClear(svg); showFigure(svg, false); return; }
  showFigure(svg, true);
  svgClear(svg);
  const n = counts.reduce((a, b) => a + b, 0);
  const pct = counts.map((c) => c / n * 100);
  const W = 320;
  const x0 = 34;
  const x1 = W - 6;
  const yTop = 14;
  const yBase = 118;
  const yMax = Math.max(10, Math.ceil(Math.max(...pct) / 10) * 10);
  const y = (p) => yBase - p / yMax * (yBase - yTop);
  const band = (x1 - x0) / counts.length;
  const bw = Math.min(16, band - 4);

  for (let g = 0; g <= yMax; g += 10) {
    svgEl('line', { x1: x0, y1: y(g), x2: x1, y2: y(g), class: g === 0 ? 'viz-axis' : 'viz-grid' }, svg);
    svgText(svg, x0 - 6, y(g) + 4, g + '%', 'viz-tick', 'end');
  }
  const xLabels = { 1: '0.4', 3: '0.6', 5: '0.8', 7: '1.0', 9: '1.4', 12: '2.0〜' };
  counts.forEach((c, i) => {
    const bx = x0 + band * i + (band - bw) / 2;
    const isPatient = i === ref.bin;
    if (pct[i] > 0) {
      const p = svgEl('path', { d: barPath(bx, Math.min(y(pct[i]), yBase - 1), bw, yBase), class: isPatient ? 'viz-bar viz-s1' : 'viz-bar viz-muted' }, svg);
      bindTip(p, tipEl, binLabels[i] + ' mg/dL：' + pct[i].toFixed(1) + '%（' + c.toLocaleString('ja-JP') + '人）');
    }
    if (isPatient) {
      svgText(svg, bx + bw / 2, Math.min(y(pct[i]), yBase) - 6, 'この患者', 'viz-value');
    }
    if (xLabels[i]) svgText(svg, bx + bw / 2, yBase + 16, xLabels[i], 'viz-tick');
  });
  svgText(svg, x1, yBase + 32, '血清Cr（mg/dL）', 'viz-tick', 'end');
  tipEl.textContent = '棒をタップすると割合を表示します';
}

// ---- eGFR Slope（散布図＋回帰直線） ----
function renderSlopeChart(svg, tipEl, r) {
  if (!r || r.error) { svgClear(svg); showFigure(svg, false); return; }
  showFigure(svg, true);
  svgClear(svg);
  const W = 320;
  const x0 = 34;
  const x1 = W - 10;
  const yTop = 12;
  const yBase = 134;
  const days = r.points.map((p) => p.day);
  const vals = r.points.map((p) => p.v);
  const dMin = Math.min(...days);
  const dMax = Math.max(...days);
  const pad = Math.max((dMax - dMin) * 0.04, 10);
  const xd0 = dMin - pad;
  const xd1 = dMax + pad;
  const fitAt = (d) => r.fit.my + r.fit.perDay * (d - r.fit.d0 - r.fit.mx);
  const lo = Math.min(...vals, fitAt(dMin), fitAt(dMax));
  const hi = Math.max(...vals, fitAt(dMin), fitAt(dMax));
  const step = hi - lo > 40 ? 20 : hi - lo > 15 ? 10 : 5;
  const v0 = Math.floor((lo - 1) / step) * step;
  const v1 = Math.ceil((hi + 1) / step) * step;
  const xs = (d) => x0 + (d - xd0) / (xd1 - xd0) * (x1 - x0);
  const ys = (v) => yBase - (v - v0) / (v1 - v0) * (yBase - yTop);

  for (let g = v0; g <= v1; g += step) {
    svgEl('line', { x1: x0, y1: ys(g), x2: x1, y2: ys(g), class: g === v0 ? 'viz-axis' : 'viz-grid' }, svg);
    svgText(svg, x0 - 6, ys(g) + 4, String(g), 'viz-tick', 'end');
  }

  // 横軸：1月1日ごとに年を書く。2つ未満なら最初と最後の日付を書く
  const toDate = (d) => new Date(d * MS_PER_DAY);
  const yearTicks = [];
  for (let yr = toDate(xd0).getUTCFullYear(); yr <= toDate(xd1).getUTCFullYear() + 1; yr++) {
    const d = Date.UTC(yr, 0, 1) / MS_PER_DAY;
    if (d >= xd0 && d <= xd1) yearTicks.push({ d, label: String(yr) });
  }
  const fmtYm = (d) => toDate(d).getUTCFullYear() + '/' + (toDate(d).getUTCMonth() + 1);
  const xTicks = yearTicks.length >= 2 ? yearTicks : [{ d: dMin, label: fmtYm(dMin) }, { d: dMax, label: fmtYm(dMax) }];
  xTicks.forEach((t) => svgText(svg, xs(t.d), yBase + 16, t.label, 'viz-tick'));

  svgEl('line', { x1: xs(dMin), y1: ys(fitAt(dMin)), x2: xs(dMax), y2: ys(fitAt(dMax)), class: 'viz-fit' }, svg);
  const sorted = [...r.points].sort((p, q) => p.day - q.day);
  svgEl('polyline', { points: sorted.map((p) => xs(p.day) + ',' + ys(p.v)).join(' '), class: 'viz-line' }, svg);

  const fmtDate = (d) => {
    const t = toDate(d);
    return t.getUTCFullYear() + '/' + (t.getUTCMonth() + 1) + '/' + t.getUTCDate();
  };
  r.points.forEach((p) => {
    const c = svgEl('circle', { cx: xs(p.day), cy: ys(p.v), r: 4.5, class: 'viz-dot viz-s1' }, svg);
    bindTip(c, tipEl, fmtDate(p.day) + '：eGFR ' + p.v);
  });
  svgText(svg, x1, yTop - 2, '灰色の線＝回帰直線', 'viz-tick', 'end');
  tipEl.textContent = '点をタップすると測定日と値を表示します';
}
