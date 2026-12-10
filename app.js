'use strict';

// 患者の値は保存しない。外部への通信もしない。計算はすべてこのファイルの中で行う。

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// "YYYY-MM-DD" をUTCの日付として数値（ミリ秒）にする。不正な日付は null。
// タイムゾーンや夏時間で1日ずれないよう、ローカル時刻を使わない。
function parseIsoDateUtc(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const t = Date.UTC(y, mo - 1, d);
  const check = new Date(t);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) {
    return null;
  }
  return t;
}

// AからBまで、両日を含めた日数（Excelの =DATEDIF(A,B,"D")+1）。
// 戻り値：{ days } / { error: 'order' }（BがAより前） / null（未入力・不正）
function countDaysInclusive(a, b) {
  const ta = parseIsoDateUtc(a);
  const tb = parseIsoDateUtc(b);
  if (ta === null || tb === null) return null;
  if (tb < ta) return { error: 'order' };
  return { days: Math.round((tb - ta) / MS_PER_DAY) + 1 };
}

// ---- 体格（BMI・標準体重・補正体重） ----

const HEIGHT_RANGE = [100, 250]; // cm（暫定）
const WEIGHT_RANGE = [20, 300];  // kg（暫定）

// 小数1桁に丸める。肥満の判定もこの値で行い、画面の数字と判定を一致させる。
function round1(x) {
  return Math.round(x * 10) / 10;
}

// 入力の文字列を数値にする。空欄は null、数値でなければ NaN。
function toNumber(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  return Number(value);
}

// 戻り値：null（未入力） / { error: 'range' } / 計算結果
function calcBody(heightCm, weightKg) {
  const h = toNumber(heightCm);
  const w = toNumber(weightKg);
  if (h === null || w === null) return null;
  if (!(h >= HEIGHT_RANGE[0] && h <= HEIGHT_RANGE[1]) || !(w >= WEIGHT_RANGE[0] && w <= WEIGHT_RANGE[1])) {
    return { error: 'range' };
  }
  const m = h / 100;
  const bmi = w / (m * m);
  const ibw = 22 * m * m;
  const adjbw = ibw + 0.4 * (w - ibw);
  const ratio = (w / ibw) * 100;
  const shown = { bmi: round1(bmi), ibw: round1(ibw), ratio: round1(ratio), adjbw: round1(adjbw) };
  const obeseByBmi = shown.bmi >= 25;
  const obeseByRatio = shown.ratio > 120;
  return {
    ...shown,
    obese: obeseByBmi || obeseByRatio,
    obeseByBmi,
    obeseByRatio,
    raw: { heightCm: h, weightKg: w, adjbw } // 腎機能の計算には丸める前の値を使う
  };
}

// ---- 腎機能（eCCr・eGFR） ----

const AGE_RANGE = [18, 120];  // 歳（JSN eGFRcr は18歳以上が対象）
const SCR_RANGE = [0.1, 20];  // mg/dL（暫定）

// Cockcroft-Gault式（mL/min）
function cockcroftGault(age, weightKg, scr, sex) {
  const v = ((140 - age) * weightKg) / (72 * scr);
  return sex === 'f' ? v * 0.85 : v;
}

// 日本腎臓学会の推算式 JSN eGFRcr（mL/min/1.73m²）
function jsnEgfrCr(age, scr, sex) {
  const v = 194 * Math.pow(scr, -1.094) * Math.pow(age, -0.287);
  return sex === 'f' ? v * 0.739 : v;
}

// DuBois式（m²）
function bsaDuBois(weightKg, heightCm) {
  return 0.007184 * Math.pow(weightKg, 0.425) * Math.pow(heightCm, 0.725);
}

const CYS_RANGE = [0.1, 10];  // mg/L（暫定）

// 日本腎臓学会の推算式 JSN eGFRcys（mL/min/1.73m²）。女性は0.929を掛けてから8を引く
function jsnEgfrCys(age, cys, sex) {
  const v = 104 * Math.pow(cys, -1.019) * Math.pow(0.996, age);
  return (sex === 'f' ? v * 0.929 : v) - 8;
}

// 戻り値：null（未入力） / { error: 'age' | 'ageRange' | 'scrRange' | 'cysRange' } / 計算結果
// body は calcBody の結果（身長・体重が未入力なら null）
// 血清CrとシスタチンCは、どちらか片方だけでもその分を計算する。
function calcRenal(ageIn, sex, scrIn, cysIn, body) {
  const age = toNumber(ageIn);
  const scr = toNumber(scrIn);
  const cys = toNumber(cysIn);
  if (age === null || (scr === null && cys === null) || !sex || !body) return null;
  if (body.error) return null; // 身長・体重の注意は体格カードに出している
  if (!Number.isInteger(age) || age > AGE_RANGE[1]) return { error: 'ageRange' };
  if (age < AGE_RANGE[0]) return { error: 'age' };
  if (scr !== null && !(scr >= SCR_RANGE[0] && scr <= SCR_RANGE[1])) return { error: 'scrRange' };
  if (cys !== null && !(cys >= CYS_RANGE[0] && cys <= CYS_RANGE[1])) return { error: 'cysRange' };

  const { heightCm, weightKg, adjbw } = body.raw;
  const bsa = bsaDuBois(weightKg, heightCm);
  const bsaAdj = body.obese ? bsaDuBois(adjbw, heightCm) : null;
  const r = { obese: body.obese, bsa, bsaAdj, cr: null, cys: null };

  if (scr !== null) {
    const egfr = jsnEgfrCr(age, scr, sex);
    r.cr = {
      egfr,
      ccr: cockcroftGault(age, weightKg, scr, sex),
      egfrAbs: egfr * bsa / 1.73
    };
    if (body.obese) {
      r.cr.ccrAdj = cockcroftGault(age, adjbw, scr, sex);
      r.cr.egfrAbsAdj = egfr * bsaAdj / 1.73;
    }
  }

  if (cys !== null) {
    const egfr = jsnEgfrCys(age, cys, sex);
    r.cys = { egfr, valid: egfr > 0 };
    if (r.cys.valid) {
      r.cys.egfrAbs = egfr * bsa / 1.73;
      if (body.obese) r.cys.egfrAbsAdj = egfr * bsaAdj / 1.73;
    }
  }
  return r;
}

// ---- 同年代とのCrの比較（目安） ----
// 出典：厚生労働省「国民健康・栄養調査」表40-1。2010・2011・2013・2014・2015・2017・2018・2019年の人数を合算。
// 整形前後のデータは 資料/データ/ にある。

// 階級の下限（mg/dL）。最後の階級は2.00以上。
const CR_BIN_LOWER = [0, 0.40, 0.50, 0.60, 0.70, 0.80, 0.90, 1.00, 1.20, 1.40, 1.60, 1.80, 2.00];
const CR_BIN_LABEL = ['0.40未満', '0.40〜0.49', '0.50〜0.59', '0.60〜0.69', '0.70〜0.79', '0.80〜0.89', '0.90〜0.99',
  '1.00〜1.19', '1.20〜1.39', '1.40〜1.59', '1.60〜1.79', '1.80〜1.99', '2.00以上'];
const CR_AGE_LABEL = ['20〜29歳', '30〜39歳', '40〜49歳', '50〜59歳', '60〜69歳', '70歳以上'];
const CR_COUNTS = {
  m: [
    [0, 0, 4, 46, 158, 189, 88, 27, 1, 0, 0, 0, 0],
    [0, 3, 14, 63, 284, 364, 158, 42, 2, 0, 0, 1, 0],
    [0, 2, 16, 119, 319, 377, 241, 84, 5, 3, 1, 1, 1],
    [0, 2, 22, 172, 404, 457, 267, 138, 16, 2, 0, 1, 5],
    [1, 7, 54, 327, 735, 770, 516, 330, 61, 19, 10, 3, 23],
    [0, 6, 65, 326, 797, 877, 643, 613, 232, 78, 35, 17, 41]
  ],
  f: [
    [9, 84, 303, 250, 51, 7, 0, 0, 0, 0, 0, 0, 0],
    [15, 201, 741, 553, 148, 34, 1, 2, 2, 1, 0, 0, 0],
    [7, 139, 792, 839, 315, 65, 16, 1, 1, 0, 0, 0, 0],
    [13, 171, 755, 959, 377, 87, 16, 8, 2, 1, 0, 0, 4],
    [11, 292, 1201, 1293, 616, 169, 46, 34, 8, 5, 2, 0, 8],
    [11, 274, 1093, 1418, 877, 387, 185, 152, 51, 14, 10, 3, 19]
  ]
};
const CR_LOW_PERCENT = 10; // 位置の中間がこれ未満なら注意文

// 戻り値：null（未入力・範囲外） / { error: 'age' }（20歳未満） / 位置
function calcCrReference(ageIn, sex, scrIn) {
  const age = toNumber(ageIn);
  const scr = toNumber(scrIn);
  if (age === null || scr === null || !sex) return null;
  if (!Number.isInteger(age) || age > AGE_RANGE[1] || age < AGE_RANGE[0]) return null;
  if (!(scr >= SCR_RANGE[0] && scr <= SCR_RANGE[1])) return null;
  if (age < 20) return { error: 'age' };
  const ageIdx = Math.min(Math.floor(age / 10) - 2, 5);
  const counts = CR_COUNTS[sex][ageIdx];
  // 浮動小数の誤差で境目（例 0.50）が下の階級に入らないよう、小さな幅を足して比べる
  let bin = 0;
  for (let i = 0; i < CR_BIN_LOWER.length; i++) {
    if (scr + 1e-9 >= CR_BIN_LOWER[i]) bin = i;
  }
  const n = counts.reduce((a, b) => a + b, 0);
  const below = counts.slice(0, bin).reduce((a, b) => a + b, 0);
  const lower = (below / n) * 100;
  const upper = ((below + counts[bin]) / n) * 100;
  return {
    sexLabel: sex === 'f' ? '女性' : '男性',
    ageIdx,
    ageLabel: CR_AGE_LABEL[ageIdx],
    bin,
    binLabel: CR_BIN_LABEL[bin],
    n,
    lower,
    upper,
    low: (lower + upper) / 2 < CR_LOW_PERCENT
  };
}

const RENAL_OBESE_NOTE = '肥満では、実体重で計算したeCCrは腎機能を過大評価するおそれがあります。補正体重での値も参考にしてください。浮腫や腹水で体重が増えている場合は、補正体重ではなく、その前の体重を使ってください。';

// 比較表の各行で、値の大きさを0起点の細い棒で示す（同じ行は同じ単位）
function scaleRenalBars(table) {
  table.querySelectorAll('tbody tr').forEach((tr) => {
    const cells = Array.from(tr.querySelectorAll('td')).filter((td) => td.querySelector('.rbar'));
    const vals = cells.map((td) => parseFloat(td.querySelector('b').textContent));
    const max = Math.max(0, ...vals.filter((v) => isFinite(v)));
    cells.forEach((td, k) => {
      const v = vals[k];
      const bar = td.querySelector('.rbar');
      bar.style.width = (isFinite(v) && max > 0 ? (v / max) * 100 : 0) + '%';
    });
  });
}

function initPatient() {
  const inH = document.getElementById('height');
  const inW = document.getElementById('weight');
  const inAge = document.getElementById('age');
  const inScr = document.getElementById('scr');
  const inCys = document.getElementById('cys');
  const sexInputs = document.querySelectorAll('input[name="sex"]');
  const warn = document.getElementById('body-warning');
  const renalWarn = document.getElementById('renal-warning');
  const rn = {
    ccr: document.getElementById('ccr'),
    ccrAdj: document.getElementById('ccr-adj'),
    egfr: document.getElementById('egfr'),
    egfrAbs: document.getElementById('egfr-abs'),
    egfrAbsAdj: document.getElementById('egfr-abs-adj'),
    bsa: document.getElementById('bsa'),
    bsaAdj: document.getElementById('bsa-adj'),
    egfrCys: document.getElementById('egfr-cys'),
    egfrCysAbs: document.getElementById('egfr-cys-abs'),
    egfrCysAbsAdj: document.getElementById('egfr-cys-abs-adj'),
    cysRows: document.querySelectorAll('.cys-col'),
    rtable: document.querySelector('.rtable'),
    gfrChart: document.getElementById('gfr-chart'),
    adjCols: document.querySelectorAll('.adj-col')
  };
  const el = {
    bmi: document.getElementById('bmi'),
    ibw: document.getElementById('ibw'),
    ratio: document.getElementById('ibw-ratio'),
    adjbw: document.getElementById('adjbw'),
    adjRow: document.getElementById('adjbw-row'),
    bmiChart: document.getElementById('bmi-chart'),
    bmiBubble: document.getElementById('bmi-bubble'),
    bmiNote: document.getElementById('bmi-note')
  };
  const fmt = (x) => x.toFixed(1);

  function clear() {
    el.bmi.textContent = '';
    el.ibw.textContent = '';
    el.ratio.textContent = '';
    el.adjbw.textContent = '';
    el.adjRow.hidden = true;
  }

  function selectedSex() {
    const checked = Array.from(sexInputs).find((x) => x.checked);
    return checked ? checked.value : '';
  }

  function updateRenal(body) {
    const r = calcRenal(inAge.value, selectedSex(), inScr.value, inCys.value, body);
    renderGfrChart(rn.gfrChart, r);
    renalWarn.hidden = true;
    renalWarn.textContent = '';
    [rn.ccr, rn.ccrAdj, rn.egfr, rn.egfrAbs, rn.egfrAbsAdj, rn.egfrCys, rn.egfrCysAbs, rn.egfrCysAbsAdj, rn.bsa, rn.bsaAdj]
      .forEach((e) => { e.textContent = ''; });
    rn.adjCols.forEach((e) => { e.hidden = true; });
    scaleRenalBars(rn.rtable);
    rn.cysRows.forEach((e) => { e.hidden = toNumber(inCys.value) === null; });
    if (r === null) return;
    if (r.error) {
      const messages = {
        age: 'この推算式は18歳以上が対象です。',
        ageRange: '年齢は' + AGE_RANGE.join('〜') + '歳の整数で入力してください。',
        scrRange: '血清Crは' + SCR_RANGE.join('〜') + 'mg/dLの範囲で入力してください。',
        cysRange: 'シスタチンCは' + CYS_RANGE.join('〜') + 'mg/Lの範囲で入力してください。'
      };
      renalWarn.hidden = false;
      renalWarn.textContent = messages[r.error];
      return;
    }
    const f1 = (x) => x.toFixed(1);
    rn.bsa.textContent = r.bsa.toFixed(2);
    if (r.cr) {
      rn.ccr.textContent = f1(r.cr.ccr);
      rn.egfr.textContent = f1(r.cr.egfr);
      rn.egfrAbs.textContent = f1(r.cr.egfrAbs);
    }
    if (r.cys) {
      rn.egfrCys.textContent = r.cys.valid ? f1(r.cys.egfr) : '算出できません';
      if (r.cys.valid) rn.egfrCysAbs.textContent = f1(r.cys.egfrAbs);
    }
    if (r.obese) {
      renalWarn.hidden = false;
      renalWarn.textContent = RENAL_OBESE_NOTE;
      rn.bsaAdj.textContent = r.bsaAdj.toFixed(2);
      if (r.cr) {
        rn.ccrAdj.textContent = f1(r.cr.ccrAdj);
        rn.egfrAbsAdj.textContent = f1(r.cr.egfrAbsAdj);
      }
      if (r.cys && r.cys.valid) rn.egfrCysAbsAdj.textContent = f1(r.cys.egfrAbsAdj);
      rn.adjCols.forEach((e) => { e.hidden = false; });
    }
    scaleRenalBars(rn.rtable);
  }

  const crRef = {
    warn: document.getElementById('crref-warning'),
    out: document.getElementById('crref-result'),
    detail: document.getElementById('crref-detail'),
    chart: document.getElementById('crref-chart'),
    tip: document.getElementById('crref-tip')
  };

  function updateCrRef() {
    const r = calcCrReference(inAge.value, selectedSex(), inScr.value);
    renderCrHistogram(crRef.chart, crRef.tip, r, r && !r.error ? CR_COUNTS[selectedSex()][r.ageIdx] : null, CR_BIN_LABEL);
    crRef.warn.hidden = true;
    crRef.warn.textContent = '';
    crRef.out.textContent = '';
    crRef.detail.textContent = '';
    if (r === null) return;
    if (r.error === 'age') {
      crRef.detail.textContent = '統計が20歳以上のため、表示しません。';
      return;
    }
    crRef.out.textContent = '低いほうから ' + Math.round(r.lower) + '〜' + Math.round(r.upper) + '% の位置';
    crRef.detail.textContent = r.sexLabel + '・' + r.ageLabel + '（' + r.n.toLocaleString('ja-JP') + '人）で、Cr ' + r.binLabel + ' mg/dL の階級';
    if (r.low) {
      crRef.warn.hidden = false;
      crRef.warn.textContent = '同年代と比べてCrがかなり低い値です。筋肉量が少なく、eGFR・eCCrが過大評価になっている可能性があります。';
    }
  }

  function update() {
    updateCrRef();
    const r = calcBody(inH.value, inW.value);
    warn.hidden = true;
    warn.textContent = '';
    clear();
    renderBmiChart(el.bmiChart, el.bmiBubble, r);
    el.bmiNote.hidden = true;
    el.bmiNote.textContent = '';
    updateRenal(r);
    if (r === null) return;
    if (r.error === 'range') {
      warn.hidden = false;
      warn.textContent = '身長は' + HEIGHT_RANGE.join('〜') + 'cm、体重は' + WEIGHT_RANGE.join('〜') + 'kgの範囲で入力してください。';
      return;
    }
    el.bmi.textContent = fmt(r.bmi) + ' kg/m²';
    el.ibw.textContent = fmt(r.ibw) + ' kg';
    el.ratio.textContent = fmt(r.ratio) + ' %';
    if (r.obese) {
      const why = [];
      if (r.obeseByBmi) why.push('BMI≧25');
      if (r.obeseByRatio) why.push('標準体重比120%超');
      el.bmiNote.hidden = false;
      el.bmiNote.textContent = '肥満（' + why.join('、') + '）：実体重で計算した腎機能は過大評価になるおそれがあります。';
      el.adjbw.textContent = fmt(r.adjbw) + ' kg';
      el.adjRow.hidden = false;
    }
  }

  [inH, inW, inAge, inScr, inCys].forEach((e) => e.addEventListener('input', update));
  sexInputs.forEach((e) => e.addEventListener('change', update));
  update();
}

// ---- eGFR Slope ----

const SLOPE_MIN_POINTS = 3;
const SLOPE_ROWS_INITIAL = 5;
const SLOPE_ROWS_MAX = 20;
const EGFR_RANGE = [1, 200]; // mL/min/1.73m²（暫定）
const DAYS_PER_YEAR = 365.25;

// rows: [{ date: 'YYYY-MM-DD', egfr: '45.2' }, ...]
// 戻り値：null（何も入力なし） / { error: 'partial' | 'range' | 'duplicate' | 'few', n } / 計算結果
function calcSlope(rows) {
  const pts = [];
  for (const row of rows) {
    const hasDate = !!(row.date && row.date.trim());
    const hasVal = toNumber(row.egfr) !== null;
    if (!hasDate && !hasVal) continue;
    if (!hasDate || !hasVal) return { error: 'partial' };
    const t = parseIsoDateUtc(row.date);
    const v = toNumber(row.egfr);
    if (t === null || !(v >= EGFR_RANGE[0] && v <= EGFR_RANGE[1])) return { error: 'range' };
    pts.push({ day: t / MS_PER_DAY, v });
  }
  if (pts.length === 0) return null;
  const days = pts.map((p) => p.day);
  if (new Set(days).size !== days.length) return { error: 'duplicate' };
  if (pts.length < SLOPE_MIN_POINTS) return { error: 'few', n: pts.length };

  // 最小二乗法の傾き（基準日を最初の測定日にして桁落ちを避ける）
  const d0 = Math.min(...days);
  const xs = pts.map((p) => p.day - d0);
  const ys = pts.map((p) => p.v);
  const n = pts.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i] - mx) * (ys[i] - my);
    sxx += (xs[i] - mx) * (xs[i] - mx);
  }
  const spanDays = Math.max(...days) - d0;
  return {
    slope: (sxy / sxx) * DAYS_PER_YEAR,
    n,
    spanDays,
    short: spanDays < 365,
    points: pts,
    fit: { d0, mx, my, perDay: sxy / sxx } // 図の回帰直線用：eGFR = my + perDay × (日 − d0 − mx)
  };
}

function initSlope() {
  const box = document.getElementById('slope-rows');
  const addBtn = document.getElementById('slope-add');
  const warn = document.getElementById('slope-warning');
  const out = document.getElementById('slope-result');
  const detail = document.getElementById('slope-detail');
  const chart = document.getElementById('slope-chart');
  const tip = document.getElementById('slope-tip');

  function addRow() {
    const i = box.children.length + 1;
    const row = document.createElement('div');
    row.className = 'slope-row';
    const d = document.createElement('input');
    d.type = 'date';
    d.autocomplete = 'off';
    d.setAttribute('aria-label', '測定日' + i);
    const v = document.createElement('input');
    v.type = 'number';
    v.inputMode = 'decimal';
    v.step = '0.1';
    v.min = String(EGFR_RANGE[0]);
    v.max = String(EGFR_RANGE[1]);
    v.autocomplete = 'off';
    v.setAttribute('aria-label', 'eGFR' + i);
    d.addEventListener('input', update);
    d.addEventListener('change', update);
    v.addEventListener('input', update);
    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = String(i);
    num.setAttribute('aria-hidden', 'true');
    row.append(num, d, v);
    box.append(row);
    addBtn.disabled = box.children.length >= SLOPE_ROWS_MAX;
  }

  function update() {
    const rows = Array.from(box.children).map((r) => {
      const [d, v] = r.querySelectorAll('input');
      return { date: d.value, egfr: v.value };
    });
    const r = calcSlope(rows);
    renderSlopeChart(chart, tip, r);
    warn.hidden = true;
    warn.textContent = '';
    out.textContent = '';
    detail.textContent = '';
    if (r === null) return;
    const messages = {
      partial: '測定日とeGFRの両方を入力してください。',
      range: 'eGFRは' + EGFR_RANGE.join('〜') + 'の範囲で入力してください。',
      duplicate: '同じ測定日が重複しています。',
      few: '3点以上入力すると計算します（いま' + (r.n || 0) + '点）。'
    };
    if (r.error) {
      warn.hidden = false;
      warn.textContent = messages[r.error];
      return;
    }
    const sign = r.slope > 0 ? '+' : '';
    out.textContent = sign + r.slope.toFixed(1) + ' mL/min/1.73m²/年';
    detail.textContent = r.n + '点、期間 ' + r.spanDays.toLocaleString('ja-JP') + '日';
    if (r.short) {
      warn.hidden = false;
      warn.textContent = '期間が1年未満です。短い期間の変化を年あたりに引き延ばしているため、ぶれが大きくなります。';
    }
  }

  function resetRows() {
    box.replaceChildren();
    for (let i = 0; i < SLOPE_ROWS_INITIAL; i++) addRow();
  }

  resetRows();
  document.addEventListener('app-reset', () => { resetRows(); update(); });
  addBtn.addEventListener('click', () => { addRow(); box.lastElementChild.querySelector('input').focus(); });
}

// ---- 一括リセット：入力をすべて空にし、各カードを計算し直す（値はどこにも保存していない） ----
function initReset() {
  document.getElementById('reset-all').addEventListener('click', () => {
    document.dispatchEvent(new Event('app-reset'));
    document.querySelectorAll('main input').forEach((e) => {
      if (e.type === 'radio' || e.type === 'checkbox') e.checked = false;
      else e.value = '';
    });
    document.querySelectorAll('main input').forEach((e) => {
      e.dispatchEvent(new Event('input', { bubbles: true }));
      e.dispatchEvent(new Event('change', { bubbles: true }));
    });
    document.querySelectorAll('main details[open]').forEach((d) => { d.open = false; });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
}

// ---- 日数計算 ----

function initDays() {
  const inputA = document.getElementById('date-a');
  const inputB = document.getElementById('date-b');
  const out = document.getElementById('days-result');

  function update() {
    const r = countDaysInclusive(inputA.value, inputB.value);
    out.classList.remove('warning');
    if (r === null) {
      out.textContent = '';
    } else if (r.error === 'order') {
      out.classList.add('warning');
      out.textContent = 'BにはA以降の日付を入力してください。';
    } else {
      out.textContent = r.days.toLocaleString('ja-JP') + ' 日間';
    }
  }

  inputA.addEventListener('input', update);
  inputB.addEventListener('input', update);
  inputA.addEventListener('change', update);
  inputB.addEventListener('change', update);
  update();
}

if (typeof document !== 'undefined') {
  initPatient();
  initSlope();
  initDays();
  initReset();
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  });
}
