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

const HEIGHT_RANGE = [100, 250]; // cm（暫定・成人）
const WEIGHT_RANGE = [20, 300];  // kg（暫定・成人）
const HEIGHT_RANGE_CHILD = [40, 200]; // cm（暫定・18歳未満）
const WEIGHT_RANGE_CHILD = [2, 150];  // kg（暫定・18歳未満）

// 小数1桁に丸める。肥満の判定もこの値で行い、画面の数字と判定を一致させる。
function round1(x) {
  return Math.round(x * 10) / 10;
}

// 入力の文字列を数値にする。空欄は null、数値でなければ NaN。
function toNumber(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  return Number(value);
}

// child：18歳未満なら true。小児では入力の範囲を広げ、成人の肥満の判定はしない。
// 戻り値：null（未入力） / { error: 'range' } / 計算結果
function calcBody(heightCm, weightKg, child) {
  const h = toNumber(heightCm);
  const w = toNumber(weightKg);
  if (h === null || w === null) return null;
  const hr = child ? HEIGHT_RANGE_CHILD : HEIGHT_RANGE;
  const wr = child ? WEIGHT_RANGE_CHILD : WEIGHT_RANGE;
  if (!(h >= hr[0] && h <= hr[1]) || !(w >= wr[0] && w <= wr[1])) {
    return { error: 'range', hr, wr };
  }
  const m = h / 100;
  const bmi = w / (m * m);
  const ibw = 22 * m * m;
  const adjbw = ibw + 0.4 * (w - ibw);
  const ratio = (w / ibw) * 100;
  const shown = { bmi: round1(bmi), ibw: round1(ibw), ratio: round1(ratio), adjbw: round1(adjbw) };
  const obeseByBmi = !child && shown.bmi >= 25;
  const obeseByRatio = !child && shown.ratio > 120;
  return {
    ...shown,
    obese: obeseByBmi || obeseByRatio,
    obeseByBmi,
    obeseByRatio,
    child: !!child,
    raw: { heightCm: h, weightKg: w, adjbw } // 腎機能の計算には丸める前の値を使う
  };
}

// ---- 腎機能（eCCr・eGFR） ----

const AGE_RANGE = [0, 120];   // 歳
const ADULT_AGE = 18;         // これ未満は小児の推算式（日本小児腎臓病学会）を使う
const CHILD_MIN_MONTHS = 3;   // 小児の推算式は3か月以上が対象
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

// ---- 小児（18歳未満）：日本小児腎臓病学会の推算式 ----
// 出典：上村治．小児の正確な腎機能評価．小児科診療 2018;81(12):1695-1703（資料/ノート/08）

// 身長（m）から基準Cr（mg/dL）を求める五次式（2〜18歳の正常値から作成）
function childRefCr(heightM, sex) {
  const L = heightM;
  if (sex === 'f') {
    return -4.536 * L ** 5 + 27.16 * L ** 4 - 63.47 * L ** 3 + 72.43 * L ** 2 - 40.06 * L + 8.778;
  }
  return -1.259 * L ** 5 + 7.815 * L ** 4 - 18.57 * L ** 3 + 21.39 * L ** 2 - 11.71 * L + 2.628;
}
// 女児の五次式は身長175cmを超えると値が下がり、基準Crとして使えない
const CHILD_REFCR_MAX_HEIGHT_F = 175;

// 小児eGFRcr（mL/min/1.73m²）。3か月以上2歳未満は係数Rを掛ける
function childEgfrCr(heightCm, scr, sex, months) {
  const v = 110.2 * (childRefCr(heightCm / 100, sex) / scr) + 2.93;
  return months !== null && months < 24 ? v * (0.107 * Math.log(months) + 0.656) : v;
}

// 小児eGFRcys（mL/min/1.73m²）
function childEgfrCys(cys) {
  return 104.1 / cys - 7.80;
}

// Haycock式（m²）
function bsaHaycock(weightKg, heightCm) {
  return 0.024265 * Math.pow(weightKg, 0.5378) * Math.pow(heightCm, 0.3964);
}

// 3か月以上2歳未満のGFR基準値（中央値, mL/min/1.73m²）。%GFRでGFR区分を決める
function childGfrMedian(months) {
  if (months < 6) return 91.7;
  if (months < 12) return 98.5;
  if (months < 18) return 106.3;
  return 113.1;
}

// 戻り値：null（未入力） / { error: 'months' | 'infant' | 'ageRange' | 'scrRange' | 'cysRange' } / 計算結果
// body は calcBody の結果（身長・体重が未入力なら null）。
// 体表面積補正eGFRは年齢・性別・Cr（またはシスタチンC）だけで出せるため、body がなくても計算する。
// 身長・体重があるときだけ、体表面積・非補正値・eCCrを足す（r.noBody が true なら足していない）。
// 小児のeGFRcrは基準Crに身長を使うので、heightIn（身長の入力）だけでも計算する。
// 血清CrとシスタチンCは、どちらか片方だけでもその分を計算する。
// 年齢（歳）と、2歳未満のときの「＋か月」から、月齢を求める。
// 戻り値：{ age, months }（months は2歳未満のときだけ数値、それ以外は null） / { error } / null（未入力）
function parseAge(ageIn, monthsIn) {
  const age = toNumber(ageIn);
  if (age === null) return null;
  if (!Number.isInteger(age) || age < AGE_RANGE[0] || age > AGE_RANGE[1]) return { error: 'ageRange' };
  if (age >= 2) return { age, months: null };
  const mo = toNumber(monthsIn);
  if (mo === null || !Number.isInteger(mo) || mo < 0 || mo > 11) return { error: 'months' };
  const months = age * 12 + mo;
  if (months < CHILD_MIN_MONTHS) return { error: 'infant' };
  return { age, months };
}

function calcRenal(ageIn, monthsIn, sex, scrIn, cysIn, body, heightIn) {
  const scr = toNumber(scrIn);
  const cys = toNumber(cysIn);
  const a = parseAge(ageIn, monthsIn);
  if (a === null || (scr === null && cys === null) || !sex) return null;
  if (a.error) return { error: a.error };
  if (body && body.error) body = null; // 身長・体重の注意は体格カードに出している
  if (scr !== null && !(scr >= SCR_RANGE[0] && scr <= SCR_RANGE[1])) return { error: 'scrRange' };
  if (cys !== null && !(cys >= CYS_RANGE[0] && cys <= CYS_RANGE[1])) return { error: 'cysRange' };
  const age = a.age;
  if (age < ADULT_AGE) return calcRenalChild(a, sex, scr, cys, body, heightIn);

  if (!body) {
    const r = { child: false, noBody: true, obese: false, bsa: null, bsaAdj: null, cr: null, cys: null };
    if (scr !== null) {
      const egfr = jsnEgfrCr(age, scr, sex);
      r.cr = { egfr, ccr: null, egfrAbs: null, stage: egfr };
    }
    if (cys !== null) {
      const egfr = jsnEgfrCys(age, cys, sex);
      r.cys = { egfr, valid: egfr > 0, stage: egfr, egfrAbs: null };
    }
    return r;
  }

  const { heightCm, weightKg, adjbw } = body.raw;
  const bsa = bsaDuBois(weightKg, heightCm);
  const bsaAdj = body.obese ? bsaDuBois(adjbw, heightCm) : null;
  const r = { child: false, noBody: false, obese: body.obese, bsa, bsaAdj, cr: null, cys: null };

  if (scr !== null) {
    const egfr = jsnEgfrCr(age, scr, sex);
    r.cr = {
      egfr,
      ccr: cockcroftGault(age, weightKg, scr, sex),
      egfrAbs: egfr * bsa / 1.73,
      stage: egfr
    };
    if (body.obese) {
      r.cr.ccrAdj = cockcroftGault(age, adjbw, scr, sex);
      r.cr.egfrAbsAdj = egfr * bsaAdj / 1.73;
    }
  }

  if (cys !== null) {
    const egfr = jsnEgfrCys(age, cys, sex);
    r.cys = { egfr, valid: egfr > 0, stage: egfr };
    if (r.cys.valid) {
      r.cys.egfrAbs = egfr * bsa / 1.73;
      if (body.obese) r.cys.egfrAbsAdj = egfr * bsaAdj / 1.73;
    }
  }
  return r;
}

// 小児の腎機能。eCCrは計算しない（Cockcroft-Gault式は成人の式）。肥満の補正体重も使わない。
function calcRenalChild(a, sex, scr, cys, body, heightIn) {
  // 身長：体格の入力が通っていればその値、体重が空でも身長だけ範囲内なら使う
  let heightCm = body ? body.raw.heightCm : toNumber(heightIn);
  if (!(heightCm >= HEIGHT_RANGE_CHILD[0] && heightCm <= HEIGHT_RANGE_CHILD[1])) heightCm = null;
  const bsa = body ? bsaHaycock(body.raw.weightKg, heightCm) : null;
  const byPct = a.months !== null; // 2歳未満は%GFRで区分
  const median = byPct ? childGfrMedian(a.months) : null;
  const r = { child: true, noBody: !body, months: a.months, byPct, median, obese: false, bsa, bsaAdj: null, cr: null, cys: null };
  const stage = (egfr) => (byPct ? (egfr / median) * 100 : egfr);

  if (scr !== null) {
    if (heightCm === null) {
      r.crNeedsHeight = true;
    } else if (sex === 'f' && heightCm > CHILD_REFCR_MAX_HEIGHT_F) {
      r.crTooTall = true;
    } else {
      const egfr = childEgfrCr(heightCm, scr, sex, a.months);
      r.cr = { egfr, ccr: null, egfrAbs: bsa === null ? null : egfr * bsa / 1.73, stage: stage(egfr) };
    }
  }
  if (cys !== null) {
    const egfr = childEgfrCys(cys);
    r.cys = { egfr, valid: egfr > 0 };
    if (r.cys.valid) {
      r.cys.egfrAbs = bsa === null ? null : egfr * bsa / 1.73;
      r.cys.stage = stage(egfr);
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

// 日本人小児の基準値 [2.5, 50, 97.5パーセンタイル]（上村 2018 表1・表2）
// from：その区分が始まる月齢。12歳以上は男女別。17歳以上は資料に基準値がない。
const CHILD_CR_REF = [
  { from: 3, label: '3〜5か月', v: [0.14, 0.20, 0.26] },
  { from: 6, label: '6〜8か月', v: [0.14, 0.22, 0.31] },
  { from: 9, label: '9〜11か月', v: [0.14, 0.22, 0.34] },
  { from: 12, label: '1歳', v: [0.16, 0.23, 0.32] },
  { from: 24, label: '2歳', v: [0.17, 0.24, 0.37] },
  { from: 36, label: '3歳', v: [0.21, 0.27, 0.37] },
  { from: 48, label: '4歳', v: [0.20, 0.30, 0.40] },
  { from: 60, label: '5歳', v: [0.25, 0.34, 0.45] },
  { from: 72, label: '6歳', v: [0.25, 0.34, 0.48] },
  { from: 84, label: '7歳', v: [0.28, 0.37, 0.49] },
  { from: 96, label: '8歳', v: [0.29, 0.40, 0.53] },
  { from: 108, label: '9歳', v: [0.34, 0.41, 0.51] },
  { from: 120, label: '10歳', v: [0.30, 0.41, 0.57] },
  { from: 132, label: '11歳', v: [0.35, 0.45, 0.58] },
  { from: 144, label: '12歳', m: [0.40, 0.53, 0.61], f: [0.40, 0.52, 0.66] },
  { from: 156, label: '13歳', m: [0.42, 0.59, 0.80], f: [0.41, 0.53, 0.69] },
  { from: 168, label: '14歳', m: [0.54, 0.65, 0.96], f: [0.46, 0.58, 0.71] },
  { from: 180, label: '15歳', m: [0.48, 0.68, 0.93], f: [0.47, 0.56, 0.72] },
  { from: 192, label: '16歳', m: [0.62, 0.73, 0.96], f: [0.51, 0.59, 0.74] }
];
const CHILD_CYS_REF = [
  { from: 3, label: '3〜5か月', v: [0.88, 1.06, 1.26] },
  { from: 6, label: '6〜11か月', v: [0.72, 0.98, 1.25] },
  { from: 12, label: '12〜17か月', v: [0.72, 0.91, 1.14] },
  { from: 18, label: '18〜23か月', v: [0.71, 0.85, 1.04] },
  { from: 24, label: '2〜11歳', v: [0.61, 0.78, 0.95] },
  { from: 144, label: '12〜14歳', m: [0.71, 0.86, 1.04], f: [0.61, 0.74, 0.91] },
  { from: 180, label: '15〜16歳', m: [0.53, 0.75, 0.92], f: [0.46, 0.61, 0.85] }
];
const CHILD_REF_END_MONTHS = 204; // 17歳から先は基準値なし

// 小児の値を年齢別の基準範囲と比べる。戻り値：null（基準値なし） / { label, lo, mid, hi, pos: 'low'|'in'|'high'|null（値なし） }
function childReference(table, totalMonths, sex, value) {
  if (totalMonths < CHILD_MIN_MONTHS || totalMonths >= CHILD_REF_END_MONTHS) return null;
  let row = null;
  for (const r of table) if (totalMonths >= r.from) row = r;
  const v = row.v || row[sex];
  const pos = value === null ? null : value < v[0] ? 'low' : value > v[2] ? 'high' : 'in';
  return { label: row.label, lo: v[0], mid: v[1], hi: v[2], pos };
}

// 戻り値：null（未入力・範囲外） / { error: 'age' }（18〜19歳） / { child: true, ... } / 位置
function calcCrReference(ageIn, monthsIn, sex, scrIn, cysIn) {
  const a = parseAge(ageIn, monthsIn);
  const scr = toNumber(scrIn);
  const cys = toNumber(cysIn);
  if (a === null || a.error || !sex) return null;
  const age = a.age;
  if (age < ADULT_AGE) {
    // 2歳以上は誕生日の歳を月齢にする（例：5歳→60か月）。基準値の表は歳ごとなのでこれで足りる
    const months = a.months !== null ? a.months : age * 12;
    const okScr = scr !== null && scr >= SCR_RANGE[0] && scr <= SCR_RANGE[1];
    const okCys = cys !== null && cys >= CYS_RANGE[0] && cys <= CYS_RANGE[1];
    // 年齢と性別だけでCrの基準値を出す。値が入っていれば基準範囲と比べる。シスタチンCは入力したときだけ
    return {
      child: true,
      sexLabel: sex === 'f' ? '女児' : '男児',
      noRef: months >= CHILD_REF_END_MONTHS,
      cr: childReference(CHILD_CR_REF, months, sex, okScr ? scr : null),
      cys: okCys ? childReference(CHILD_CYS_REF, months, sex, cys) : null
    };
  }
  // 成人は年齢と性別だけで「よくあるCr」（中央値・四分位）を出す。Crがあれば位置も出す
  if (age < 20) return { error: 'age' };
  const ageIdx = Math.min(Math.floor(age / 10) - 2, 5);
  const counts = CR_COUNTS[sex][ageIdx];
  const n = counts.reduce((a, b) => a + b, 0);
  const base = {
    sexLabel: sex === 'f' ? '女性' : '男性',
    ageIdx,
    ageLabel: CR_AGE_LABEL[ageIdx],
    n,
    q1: crQuantile(counts, 0.25),
    median: crQuantile(counts, 0.5),
    q3: crQuantile(counts, 0.75),
    bin: null
  };
  if (scr === null || !(scr >= SCR_RANGE[0] && scr <= SCR_RANGE[1])) return base;
  // 浮動小数の誤差で境目（例 0.50）が下の階級に入らないよう、小さな幅を足して比べる
  let bin = 0;
  for (let i = 0; i < CR_BIN_LOWER.length; i++) {
    if (scr + 1e-9 >= CR_BIN_LOWER[i]) bin = i;
  }
  const below = counts.slice(0, bin).reduce((a, b) => a + b, 0);
  const lower = (below / n) * 100;
  const upper = ((below + counts[bin]) / n) * 100;
  return Object.assign(base, {
    bin,
    binLabel: CR_BIN_LABEL[bin],
    lower,
    upper,
    low: (lower + upper) / 2 < CR_LOW_PERCENT
  });
}

// 階級の人数から分位点（p：0〜1）を求める。階級の中では人数が均等にいると見なして直線で補う
function crQuantile(counts, p) {
  const n = counts.reduce((a, b) => a + b, 0);
  let cum = 0;
  for (let i = 0; i < counts.length; i++) {
    if (counts[i] > 0 && cum + counts[i] >= p * n) {
      const lo = CR_BIN_LOWER[i];
      const hi = i + 1 < CR_BIN_LOWER.length ? CR_BIN_LOWER[i + 1] : lo;
      return lo + (hi - lo) * (p * n - cum) / counts[i];
    }
    cum += counts[i];
  }
  return CR_BIN_LOWER[CR_BIN_LOWER.length - 1];
}

const RENAL_OBESE_NOTE = '浮腫・腹水時は、その前の体重を入力。';

// 腎機能カードのレーン：'normal'（非肥満・実体重）/ 'obese'（肥満・補正体重）/ 'pending'（未判定）/ 'child'（小児は判定しない）
function renalLane(body, child) {
  if (child) return 'child';
  if (!body || body.error) return 'pending';
  return body.obese ? 'obese' : 'normal';
}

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
  const inMonths = document.getElementById('months');
  const monthsField = document.getElementById('months-field');
  const renalMode = document.getElementById('renal-mode');
  const bsaMethod = document.getElementById('bsa-method');
  const gfrCaption = document.getElementById('gfr-caption');
  const bodyChildNote = document.getElementById('body-child-note');
  const adultOnly = document.querySelectorAll('.adult-only');
  const childOnly = document.querySelectorAll('.child-only');
  const sexInputs = document.querySelectorAll('input[name="sex"]');
  const warn = document.getElementById('body-warning');
  const renalWarn = document.getElementById('renal-warning');
  const renalCard = document.getElementById('renal-card');
  const renalLanes = document.getElementById('renal-lanes');
  const renalActual = document.getElementById('renal-actual');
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
    absRow: document.querySelector('.abs-row'),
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

  // 年齢が入っていて18歳未満なら小児として扱う
  function isChild() {
    const age = toNumber(inAge.value);
    return age !== null && Number.isInteger(age) && age >= 0 && age < ADULT_AGE;
  }

  function updateRenal(body) {
    const r = calcRenal(inAge.value, inMonths.value, selectedSex(), inScr.value, inCys.value, body, inH.value);
    renderGfrChart(rn.gfrChart, r);
    renalWarn.hidden = true;
    renalWarn.textContent = '';
    renalMode.textContent = '';
    renalActual.hidden = true;
    renalActual.textContent = '';
    bsaMethod.textContent = '';
    gfrCaption.textContent = 'GFR区分';
    rn.absRow.hidden = isChild();
    rn.rtable.classList.toggle('child', isChild());
    document.getElementById('corr-use').textContent = isChild() ? '重症度・投与設計に' : 'CKDの重症度に';
    [rn.ccr, rn.ccrAdj, rn.egfr, rn.egfrAbs, rn.egfrAbsAdj, rn.egfrCys, rn.egfrCysAbs, rn.egfrCysAbsAdj, rn.bsa, rn.bsaAdj]
      .forEach((e) => { e.textContent = ''; });
    rn.adjCols.forEach((e) => { e.hidden = true; });
    scaleRenalBars(rn.rtable);
    rn.cysRows.forEach((e) => { e.hidden = toNumber(inCys.value) === null; });
    if (r === null) return;
    if (r.error) {
      const messages = {
        months: '2歳未満は「＋か月」に0〜11の整数を入力してください（例：1歳5か月なら 1 と 5）。',
        infant: '3か月未満は、小児の推算式の対象外です。',
        ageRange: '年齢は' + AGE_RANGE.join('〜') + '歳の整数で入力してください。',
        scrRange: '血清Crは' + SCR_RANGE.join('〜') + 'mg/dLの範囲で入力してください。',
        cysRange: 'シスタチンCは' + CYS_RANGE.join('〜') + 'mg/Lの範囲で入力してください。'
      };
      renalWarn.hidden = false;
      renalWarn.textContent = messages[r.error];
      return;
    }
    const f1 = (x) => x.toFixed(1);
    if (r.bsa !== null) rn.bsa.textContent = r.bsa.toFixed(2);
    if (r.noBody && !r.child) {
      renalMode.textContent = '身長・体重を入れると、非補正値とeCCrも表示します。';
    }
    if (r.child) {
      bsaMethod.textContent = '（Haycock式）';
      renalMode.textContent = '小児の式（日本小児腎臓病学会）。投与設計も補正値で。' +
        (r.byPct ? '\n区分は%GFR（月齢中央値 ' + r.median.toFixed(1) + ' 比）。' : '');
      if (r.noBody) renalMode.textContent += '\n体重を入れると体表面積も表示。';
      if (r.byPct) gfrCaption.textContent = 'GFR区分（%GFRで判定）';
      if (r.crNeedsHeight) {
        renalWarn.hidden = false;
        renalWarn.textContent = '小児のeGFRcrには身長が必要です。';
      }
      if (r.crTooTall) {
        renalWarn.hidden = false;
        renalWarn.textContent = '身長' + CHILD_REFCR_MAX_HEIGHT_F + 'cm超の女児は基準Crが求まらず、eGFRcrを出せません。';
      }
    }
    if (r.cr) {
      if (r.cr.ccr !== null) rn.ccr.textContent = f1(r.cr.ccr);
      rn.egfr.textContent = f1(r.cr.egfr);
      if (r.cr.egfrAbs !== null) rn.egfrAbs.textContent = f1(r.cr.egfrAbs);
    }
    if (r.cys) {
      rn.egfrCys.textContent = r.cys.valid ? f1(r.cys.egfr) : '算出できません';
      if (r.cys.valid && r.cys.egfrAbs !== null) rn.egfrCysAbs.textContent = f1(r.cys.egfrAbs);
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
      // 肥満レーン：実体重の行は出さず、参考として1行で示す
      rn.absRow.hidden = true;
      const ref = [];
      if (r.cr) ref.push('eCCr ' + f1(r.cr.ccr), 'cr ' + f1(r.cr.egfrAbs));
      if (r.cys && r.cys.valid) ref.push('cys ' + f1(r.cys.egfrAbs));
      if (ref.length) {
        renalActual.textContent = '実体重：' + ref.join('・') + '（過大評価）';
        renalActual.hidden = false;
      }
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
    const r = calcCrReference(inAge.value, inMonths.value, selectedSex(), inScr.value, inCys.value);
    const adultRef = r && !r.error && !r.child;
    renderCrHistogram(crRef.chart, crRef.tip, adultRef ? r : null, adultRef ? CR_COUNTS[selectedSex()][r.ageIdx] : null, CR_BIN_LABEL);
    crRef.warn.hidden = true;
    crRef.warn.textContent = '';
    crRef.out.textContent = '';
    crRef.detail.textContent = '';
    if (r === null) return;
    if (r.child) {
      if (r.noRef) {
        crRef.detail.textContent = '17歳の基準値は資料にありません。';
        return;
      }
      const posText = { low: '基準より低い', in: '基準範囲内', high: '基準より高い' };
      const f2 = (v) => v.toFixed(2);
      const range = (x) => x.lo.toFixed(2) + '〜' + x.hi.toFixed(2);
      crRef.out.textContent = r.sexLabel + ' ' + r.cr.label + '：中央値 ' + f2(r.cr.mid) + ' mg/dL';
      const lines = ['基準範囲 ' + range(r.cr) + '（2.5〜97.5%ile）'];
      if (r.cr.pos) lines.push('この患者：' + posText[r.cr.pos]);
      if (r.cys) {
        lines.push('シスタチンC：' + posText[r.cys.pos] + '（' + range(r.cys) + '）');
      }
      crRef.detail.textContent = lines.join('\n');
      if (r.cr && r.cr.pos === 'low') {
        crRef.warn.hidden = false;
        crRef.warn.textContent = 'Crが低め：筋肉量が少ないとeGFRcrは過大評価に。eGFRcysも参考に。';
      }
      return;
    }
    if (r.error === 'age') {
      crRef.detail.textContent = '統計は20歳以上のみです。';
      return;
    }
    const f1 = (v) => v.toFixed(1);
    crRef.out.textContent = r.sexLabel + ' ' + r.ageLabel + '：中央値 ' + f1(r.median) + ' mg/dL';
    const lines = ['四分位 ' + f1(r.q1) + '〜' + f1(r.q3) + '（' + r.n.toLocaleString('ja-JP') + '人）'];
    if (r.bin !== null) {
      lines.push('この患者：' + r.binLabel + '（下から' + Math.round(r.lower) + '〜' + Math.round(r.upper) + '%）');
    }
    crRef.detail.textContent = lines.join('\n');
    if (r.low) {
      crRef.warn.hidden = false;
      crRef.warn.textContent = 'Crがかなり低め：筋肉量が少なく、eGFR・eCCrは過大評価かも。';
    }
  }

  function update() {
    const age = toNumber(inAge.value);
    monthsField.hidden = !(age !== null && Number.isInteger(age) && age >= 0 && age < 2);
    if (monthsField.hidden) inMonths.value = '';
    const child = isChild();
    adultOnly.forEach((e) => { e.hidden = child; });
    childOnly.forEach((e) => { e.hidden = !child; });
    bodyChildNote.hidden = !child;
    updateCrRef();
    const r = calcBody(inH.value, inW.value, child);
    const lane = renalLane(r, child);
    renalCard.dataset.lane = lane;
    renalLanes.dataset.lane = lane;
    renalLanes.querySelector('.lane-normal').setAttribute('aria-hidden', String(lane !== 'normal'));
    renalLanes.querySelector('.lane-obese').setAttribute('aria-hidden', String(lane !== 'obese'));
    renalLanes.querySelector('.lane-pending').hidden = lane !== 'pending';
    warn.hidden = true;
    warn.textContent = '';
    clear();
    renderBmiChart(el.bmiChart, el.bmiBubble, child ? null : r);
    el.bmiNote.hidden = true;
    el.bmiNote.textContent = '';
    updateRenal(r);
    if (r === null) return;
    if (r.error === 'range') {
      warn.hidden = false;
      warn.textContent = '身長は' + r.hr.join('〜') + 'cm、体重は' + r.wr.join('〜') + 'kgの範囲で入力してください。';
      return;
    }
    el.bmi.textContent = fmt(r.bmi) + ' kg/m²';
    el.ibw.textContent = fmt(r.ibw) + ' kg';
    el.ratio.textContent = fmt(r.ratio) + ' %';
    if (r.obese) {
      const why = [];
      if (r.obeseByBmi) why.push('BMI≧25');
      if (r.obeseByRatio) why.push('体重比>120%');
      el.bmiNote.hidden = false;
      el.bmiNote.textContent = '肥満（' + why.join('・') + '）→ 補正体重で';
      el.adjbw.textContent = fmt(r.adjbw) + ' kg';
      el.adjRow.hidden = false;
    }
  }

  [inH, inW, inAge, inMonths, inScr, inCys].forEach((e) => e.addEventListener('input', update));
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
      few: '3点以上で計算します（いま' + (r.n || 0) + '点）。'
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
      warn.textContent = '期間が1年未満のため、ぶれが大きくなります。';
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
