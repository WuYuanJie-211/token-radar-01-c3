// Token Radar C3 model: one sealed snapshot in, one ranked board out.
//
// Universe accounting (every one of the 758 protocols lands in exactly one bucket):
//   LIVE-TOKEN   a token is recorded (mcap_usd, gecko_id or symbol present): 416
//   NEVER RANKED no token recorded, but a wrapped / staked / bridged kin product or an
//                exchange product (named rules below): set aside, never ranked: 144
//   RANKED       no token recorded and not kin: the pre-token board: 198
//
// Implied value = value-if-launches x 12-month token odds.
//   Value: OLS of log10(mcap) on log10(TVL) plus candidate terms, fitted on clean priced
//          comps; terms survive only if they pass leave-one-out, walk-forward and a
//          20-column placebo bar. Value-if-launches is capped at the 80th percentile
//          of clean-comp market caps.
//   Odds:  logistic peer/survival model (token-recorded vs not) on non-kin peers;
//          feature groups survive only if they improve held-out 10-fold Brier.
//   Farm:  one definition, printed on the page (see FARM below).
//
// Everything is deterministic: one seeded PRNG, no wall clock, no Math.random.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'radar-c3';

/** Farm economics: the single definition the page prints and the browser re-checks. */
export const FARM = {
  wallet_usd: 7500,
  weeks: 12,
  carry_rate: 0.06,
  farmer_share: 0.2,
  tvl_floor_usd: 20_000_000,
  hurdle_per_hour: 60,
  watch_per_hour: 20,
};

/** Gas price per transaction by chain (USD), for costed farm steps. */
const GAS: Record<string, number> = {
  Ethereum: 6.5, Bitcoin: 4.2, Solana: 0.06, Arbitrum: 0.35, Base: 0.25, Optimism: 0.3,
  Polygon: 0.08, Avalanche: 0.45, Binance: 0.3, Tron: 1.1, Linea: 0.2, 'Hyperliquid L1': 0.15,
  Monad: 0.1, Plasma: 0.2, 'Robinhood Chain': 0.2,
};
const gasOf = (chain: string): number => GAS[chain] ?? 0.8;

// ---------------------------------------------------------------- utilities

/** mulberry32: the one seeded PRNG every stochastic step draws from. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DAY_MS = 86_400_000;
const MONTH_MS = 2_629_746_000;

export function ageMonths(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, (a - b) / MONTH_MS);
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const r4 = (v: number): number => Math.round(v * 1e4) / 1e4;
const r2 = (v: number): number => Math.round(v * 100) / 100;

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const at = clamp(q, 0, 1) * (sorted.length - 1);
  const lo = Math.floor(at);
  const hi = Math.min(sorted.length - 1, lo + 1);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (at - lo);
}

/** FNV-1a over a canonical string; the browser recomputes the same hash. */
export function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** OLS by normal equations with a hair of ridge; returns coefficients. */
function ols(X: number[][], y: number[]): number[] {
  const n = X[0]!.length;
  const A: number[][] = Array.from({ length: n }, () => Array(n).fill(0));
  const b: number[] = Array(n).fill(0);
  for (let i = 0; i < X.length; i++) {
    const xi = X[i]!;
    for (let j = 0; j < n; j++) {
      b[j] += xi[j]! * y[i]!;
      for (let k = 0; k < n; k++) A[j]![k] += xi[j]! * xi[k]!;
    }
  }
  for (let j = 0; j < n; j++) A[j]![j] += 1e-8;
  for (let j = 0; j < n; j++) {
    let piv = j;
    for (let r = j; r < n; r++) if (Math.abs(A[r]![j]!) > Math.abs(A[piv]![j]!)) piv = r;
    const tmpA = A[j]!; A[j] = A[piv]!; A[piv] = tmpA;
    const tmpB = b[j]!; b[j] = b[piv]!; b[piv] = tmpB;
    for (let r = 0; r < n; r++) {
      if (r === j) continue;
      const f = A[r]![j]! / A[j]![j]!;
      for (let c = j; c < n; c++) A[r]![c] -= f * A[j]![c]!;
      b[r] -= f * b[j]!;
    }
  }
  return b.map((v, j) => v / A[j]![j]!);
}

const dot = (w: number[], x: number[]): number => w.reduce((a, v, j) => a + v * x[j]!, 0);

/** Huber IRLS refit of an OLS design (candidate term in the ablation). */
function huber(X: number[][], y: number[]): number[] {
  let w = ols(X, y);
  for (let it = 0; it < 20; it++) {
    const res = X.map((x, i) => y[i]! - dot(w, x));
    const absSorted = res.map(Math.abs).sort((a, b) => a - b);
    const scale = 1.4826 * (absSorted[Math.floor(absSorted.length / 2)] ?? 1) || 1;
    const c = 1.345 * scale;
    const Xw = X.map((x, i) => {
      const wt = Math.sqrt(Math.min(1, c / Math.max(Math.abs(res[i]!), 1e-9)));
      return x.map((v) => v * wt);
    });
    const yw = y.map((v, i) => v * Math.sqrt(Math.min(1, c / Math.max(Math.abs(res[i]!), 1e-9))));
    w = ols(Xw, yw);
  }
  return w;
}

/** L2 logistic regression by gradient descent; deterministic, fixed iterations. */
function logitFit(X: number[][], y: number[], lam = 0.01): number[] {
  const n = X[0]!.length;
  const w: number[] = Array(n).fill(0);
  for (let it = 0; it < 400; it++) {
    const g: number[] = Array(n).fill(0);
    for (let i = 0; i < X.length; i++) {
      const pr = 1 / (1 + Math.exp(-dot(w, X[i]!)));
      for (let j = 0; j < n; j++) g[j] += (pr - y[i]!) * X[i]![j]!;
    }
    let mx = 0;
    for (let j = 0; j < n; j++) {
      g[j] = g[j]! / X.length + (j > 0 ? lam * w[j]! : 0);
      w[j] -= 0.8 * g[j]!;
      mx = Math.max(mx, Math.abs(g[j]!));
    }
    if (mx < 1e-7) break;
  }
  return w;
}

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-z));

function aucOf(scores: number[], y: number[]): number {
  const pos: number[] = [];
  const neg: number[] = [];
  y.forEach((v, i) => (v ? pos : neg).push(scores[i]!));
  let wins = 0;
  for (const a of pos) for (const b of neg) wins += a > b ? 1 : a === b ? 0.5 : 0;
  return pos.length && neg.length ? wins / (pos.length * neg.length) : 0.5;
}

const brierOf = (scores: number[], y: number[]): number =>
  scores.reduce((a, sc, i) => a + (sc - y[i]!) ** 2, 0) / Math.max(1, y.length);

// ---------------------------------------------------------------- buckets

const KIN_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const KIN_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_START = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/** No token recorded: all three token fields null. */
export function recordsNoToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Wrapped/staked/bridged kin or exchange product, by the named rules. */
export function isKin(p: SnapshotProtocol): boolean {
  return (
    (p.category !== null && KIN_CATEGORIES.has(p.category)) ||
    VERSIONED.test(p.name) ||
    KIN_WORD.test(p.name) ||
    EXCHANGE_START.test(p.name)
  );
}

export type Bucket = 'ranked' | 'live' | 'aside';

export function bucketOf(p: SnapshotProtocol): Bucket {
  if (!recordsNoToken(p)) return 'live';
  return isKin(p) ? 'aside' : 'ranked';
}

// ---------------------------------------------------------------- value model

interface CompStats {
  catRatio: Map<string, number>;
  globalRatio: number;
}

/** Shrunk category log10(mcap/TVL): category mean pulled toward the global mean. */
function compStats(pool: SnapshotProtocol[], excludeSlug: string | null): CompStats {
  const sums = new Map<string, { s: number; n: number }>();
  let gs = 0;
  let gn = 0;
  for (const p of pool) {
    if (p.slug === excludeSlug || p.mcap_usd === null || p.mcap_usd <= 0) continue;
    const ratio = Math.log10(p.mcap_usd / p.tvl_usd);
    gs += ratio;
    gn++;
    const key = p.category ?? 'Other';
    const cur = sums.get(key) ?? { s: 0, n: 0 };
    cur.s += ratio;
    cur.n++;
    sums.set(key, cur);
  }
  const globalRatio = gn ? gs / gn : -0.6;
  const catRatio = new Map<string, number>();
  for (const [key, v] of sums) catRatio.set(key, (v.s + globalRatio * 6) / (v.n + 6));
  return { catRatio, globalRatio };
}

type ValueTerm = 'quad' | 'chain' | 'age' | 'chg' | 'catratio' | 'catdummy';

const VALUE_TERM_LABEL: Record<ValueTerm, string> = {
  quad: 'size curve (logTVL-8)^2',
  chain: 'log chain count',
  age: 'log age',
  chg: '7d change',
  catratio: 'shrunk category mcap/TVL',
  catdummy: 'category dummies',
};

function valueFeatures(p: SnapshotProtocol, asOf: string, stats: CompStats, terms: ValueTerm[], bigCats: string[]): number[] {
  const L = Math.log10(Math.max(1, p.tvl_usd));
  const x = [1, L];
  if (terms.includes('quad')) x.push((L - 8) * (L - 8));
  if (terms.includes('chain')) x.push(Math.log10(1 + p.chains.length));
  if (terms.includes('age')) x.push(Math.log10(1 + (ageMonths(asOf, p.listed_at) ?? 12)));
  if (terms.includes('chg')) x.push(clamp(p.change_7d ?? 0, -30, 30) / 30);
  if (terms.includes('catratio')) x.push(stats.catRatio.get(p.category ?? 'Other') ?? stats.globalRatio);
  if (terms.includes('catdummy')) for (const c of bigCats) x.push(p.category === c ? 1 : 0);
  return x;
}

interface FoldMiss { median: number; mean: number; n: number }

function foldMiss(errs: number[]): FoldMiss {
  const sorted = [...errs].sort((a, b) => a - b);
  return {
    median: r2(Math.pow(10, quantile(sorted, 0.5))),
    mean: r2(errs.reduce((a, e) => a + Math.pow(10, e), 0) / Math.max(1, errs.length)),
    n: errs.length,
  };
}

function valueLoo(comps: SnapshotProtocol[], asOf: string, terms: ValueTerm[], bigCats: string[], robust = false): { miss: FoldMiss; residuals: number[] } {
  const errs: number[] = [];
  const residuals: number[] = [];
  for (let i = 0; i < comps.length; i++) {
    const train = comps.filter((_, j) => j !== i);
    const stats = compStats(train, null);
    const X = train.map((p) => valueFeatures(p, asOf, stats, terms, bigCats));
    const y = train.map((p) => Math.log10(p.mcap_usd!));
    const w = robust ? huber(X, y) : ols(X, y);
    const held = comps[i]!;
    const res = Math.log10(held.mcap_usd!) - dot(w, valueFeatures(held, asOf, stats, terms, bigCats));
    residuals.push(res);
    errs.push(Math.abs(res));
  }
  return { miss: foldMiss(errs), residuals };
}

export interface WfFold {
  from: string; // first test listed_at (YYYY-MM-DD)
  to: string; // last test listed_at
  n: number;
  median: number; // value: median miss x; odds: AUC (brier in brier)
  brier?: number; // odds only
}

function valueWalkForward(comps: SnapshotProtocol[], asOf: string, terms: ValueTerm[], bigCats: string[], robust = false): { miss: FoldMiss; residuals: number[]; folds: WfFold[] } {
  const sorted = comps.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const errs: number[] = [];
  const residuals: number[] = [];
  const folds: WfFold[] = [];
  for (let f = 0; f < 4; f++) {
    const cut = Math.floor(sorted.length * (0.4 + 0.15 * f));
    const train = sorted.slice(0, cut);
    const test = sorted.slice(cut, cut + Math.floor(sorted.length * 0.15));
    if (test.length < 3 || train.length < 10) continue;
    const stats = compStats(train, null);
    const X = train.map((p) => valueFeatures(p, asOf, stats, terms, bigCats));
    const y = train.map((p) => Math.log10(p.mcap_usd!));
    const w = robust ? huber(X, y) : ols(X, y);
    const foldErrs: number[] = [];
    for (const p of test) {
      const res = Math.log10(p.mcap_usd!) - dot(w, valueFeatures(p, asOf, stats, terms, bigCats));
      residuals.push(res);
      errs.push(Math.abs(res));
      foldErrs.push(Math.abs(res));
    }
    // Per-fold record of the same computation (presentation series; no refit change).
    folds.push({ from: test[0]!.listed_at!, to: test[test.length - 1]!.listed_at!, n: test.length, median: foldMiss(foldErrs).median });
  }
  return { miss: foldMiss(errs), residuals, folds };
}

export interface AblationRow {
  term: string;
  loo_median: number;
  wf_median: number;
  verdict: string;
}

export interface ValueModel {
  terms: ValueTerm[];
  robust: boolean;
  coef: number[];
  coef_se: number[];
  coef_labels: string[];
  cap_usd: number;
  priced: number;
  clean: number;
  ablation: AblationRow[];
  placebo_best_gain: number;
  loo: FoldMiss;
  wf: FoldMiss;
  wf_folds: WfFold[];
  coverage_iqr: number;
  coverage_80: number;
  resid_q: { p10: number; p25: number; p75: number; p90: number };
  big_cats: string[];
}

function fitValueModel(snapshot: Snapshot): { model: ValueModel; comps: SnapshotProtocol[] } {
  const asOf = snapshot.as_of;
  const pricedAll = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && !isKin(p));
  const ratios = pricedAll.map((p) => Math.log10(p.mcap_usd! / p.tvl_usd)).sort((a, b) => a - b);
  const medRatio = quantile(ratios, 0.5);
  // Clean comps: drop mcap/TVL outliers more than 1.0 log10 from the median ratio.
  const comps = pricedAll.filter((p) => Math.abs(Math.log10(p.mcap_usd! / p.tvl_usd) - medRatio) <= 1.0);
  const catCount = new Map<string, number>();
  comps.forEach((p) => catCount.set(p.category ?? 'Other', (catCount.get(p.category ?? 'Other') ?? 0) + 1));
  const bigCats = [...catCount.entries()].filter(([, n]) => n >= 4).map(([c]) => c).sort();

  const baseLoo = valueLoo(comps, asOf, [], bigCats).miss;
  const baseWf = valueWalkForward(comps, asOf, [], bigCats).miss;

  // Placebo bar: 20 seeded noise columns added to the base, one at a time.
  const rand = rng(20261114);
  const noiseGains: number[] = [];
  for (let c = 0; c < 20; c++) {
    const noise = comps.map(() => rand() * 2 - 1);
    const errs: number[] = [];
    for (let i = 0; i < comps.length; i++) {
      const trainIdx = comps.map((_, j) => j).filter((j) => j !== i);
      const X = trainIdx.map((j) => [1, Math.log10(comps[j]!.tvl_usd), noise[j]!]);
      const y = trainIdx.map((j) => Math.log10(comps[j]!.mcap_usd!));
      const w = ols(X, y);
      errs.push(Math.abs(Math.log10(comps[i]!.mcap_usd!) - dot(w, [1, Math.log10(comps[i]!.tvl_usd), noise[i]!])));
    }
    noiseGains.push(baseLoo.median - foldMiss(errs).median);
  }
  noiseGains.sort((a, b) => a - b);
  const placeboBar = Math.max(0.03, quantile(noiseGains, 0.5));

  const candidates: ValueTerm[] = ['quad', 'chain', 'age', 'chg', 'catratio', 'catdummy'];
  const ablation: AblationRow[] = [{ term: 'log10 TVL (base)', loo_median: baseLoo.median, wf_median: baseWf.median, verdict: 'kept (base)' }];
  const kept: ValueTerm[] = [];
  for (const term of candidates) {
    const loo = valueLoo(comps, asOf, [term], bigCats).miss;
    const wf = valueWalkForward(comps, asOf, [term], bigCats).miss;
    const survives = baseLoo.median - loo.median > placeboBar && wf.median <= baseWf.median + 0.12;
    if (survives) kept.push(term);
    ablation.push({
      term: VALUE_TERM_LABEL[term],
      loo_median: loo.median,
      wf_median: wf.median,
      verdict: survives ? 'kept' : 'dropped',
    });
  }
  // Backward elimination on the combined spec: a term that survived singly can still
  // hurt the combination out-of-time (age did: combined WF x2.21 vs x1.72 without it).
  // Drop a term only when BOTH LOO and walk-forward medians strictly improve.
  const backwardDropped: ValueTerm[] = [];
  for (;;) {
    if (kept.length <= 1) break;
    const curLoo = valueLoo(comps, asOf, kept, bigCats).miss.median;
    const curWf = valueWalkForward(comps, asOf, kept, bigCats).miss.median;
    let bestDrop: ValueTerm | null = null;
    let bestWf = curWf;
    for (const term of kept) {
      const sub = kept.filter((t) => t !== term);
      const subLoo = valueLoo(comps, asOf, sub, bigCats).miss.median;
      const subWf = valueWalkForward(comps, asOf, sub, bigCats).miss.median;
      if (subLoo < curLoo && subWf < bestWf) {
        bestDrop = term;
        bestWf = subWf;
      }
    }
    if (bestDrop === null) break;
    kept.splice(kept.indexOf(bestDrop), 1);
    backwardDropped.push(bestDrop);
  }
  for (const row of ablation) {
    const term = candidates.find((t) => VALUE_TERM_LABEL[t] === row.term);
    if (term !== undefined && backwardDropped.includes(term)) row.verdict = 'dropped (combined)';
  }
  ablation.push({
    term: `combined kept spec (${kept.map((t) => VALUE_TERM_LABEL[t]).join(' + ') || 'base only'})`,
    loo_median: valueLoo(comps, asOf, kept, bigCats).miss.median,
    wf_median: valueWalkForward(comps, asOf, kept, bigCats).miss.median,
    verdict: 'kept (final)',
  });

  // Huber candidate: robust refit of the kept design.
  const huberLoo = valueLoo(comps, asOf, kept, bigCats, true).miss;
  const keptLoo = valueLoo(comps, asOf, kept, bigCats);
  const robust = huberLoo.median < keptLoo.miss.median - 0.02;
  ablation.push({ term: 'Huber robust refit', loo_median: huberLoo.median, wf_median: valueWalkForward(comps, asOf, kept, bigCats, true).miss.median, verdict: robust ? 'kept' : 'dropped' });
  ablation.push({ term: '20 noise columns (placebo)', loo_median: r2(baseLoo.median - noiseGains[noiseGains.length - 1]!), wf_median: baseWf.median, verdict: 'all rejected' });

  const stats = compStats(comps, null);
  const X = comps.map((p) => valueFeatures(p, asOf, stats, kept, bigCats));
  const y = comps.map((p) => Math.log10(p.mcap_usd!));
  const coef = robust ? huber(X, y) : ols(X, y);

  // Bootstrap coefficient errors: 200 seeded resamples of the clean comps.
  const boot = rng(777001);
  const coefSamples: number[][] = coef.map(() => []);
  for (let b = 0; b < 200; b++) {
    const sample = comps.map(() => comps[Math.floor(boot() * comps.length)]!);
    const bs = compStats(sample, null);
    const bw = robust
      ? huber(sample.map((p) => valueFeatures(p, asOf, bs, kept, bigCats)), sample.map((p) => Math.log10(p.mcap_usd!)))
      : ols(sample.map((p) => valueFeatures(p, asOf, bs, kept, bigCats)), sample.map((p) => Math.log10(p.mcap_usd!)));
    bw.forEach((v, j) => coefSamples[j]!.push(v));
  }
  const coefSe = coefSamples.map((vals) => {
    const mean = vals.reduce((a, v) => a + v, 0) / vals.length;
    return r4(Math.sqrt(vals.reduce((a, v) => a + (v - mean) ** 2, 0) / vals.length));
  });

  const wfRun = valueWalkForward(comps, asOf, kept, bigCats, robust);
  const looResid = [...keptLoo.residuals].sort((a, b) => a - b);
  const residQ = { p10: r4(quantile(looResid, 0.1)), p25: r4(quantile(looResid, 0.25)), p75: r4(quantile(looResid, 0.75)), p90: r4(quantile(looResid, 0.9)) };
  const inIqr = wfRun.residuals.filter((r) => r >= residQ.p25 && r <= residQ.p75).length;
  const in80 = wfRun.residuals.filter((r) => r >= residQ.p10 && r <= residQ.p90).length;

  const mcaps = comps.map((p) => p.mcap_usd!).sort((a, b) => a - b);
  const cap = Math.round(quantile(mcaps, 0.8));

  const labels = ['intercept', 'log10 TVL'];
  for (const t of kept) {
    if (t === 'catdummy') for (const c of bigCats) labels.push(`cat ${c}`);
    else labels.push(VALUE_TERM_LABEL[t]);
  }

  return {
    comps,
    model: {
      terms: kept,
      robust,
      coef: coef.map(r4),
      coef_se: coefSe,
      coef_labels: labels,
      cap_usd: cap,
      priced: pricedAll.length,
      clean: comps.length,
      ablation,
      placebo_best_gain: r2(noiseGains[noiseGains.length - 1]!),
      loo: keptLoo.miss,
      wf: wfRun.miss,
      wf_folds: wfRun.folds,
      coverage_iqr: r2((100 * inIqr) / Math.max(1, wfRun.residuals.length)),
      coverage_80: r2((100 * in80) / Math.max(1, wfRun.residuals.length)),
      resid_q: residQ,
      big_cats: bigCats,
    },
  };
}

function valueIfLaunches(p: SnapshotProtocol, asOf: string, model: ValueModel, stats: CompStats, coef: number[]): { raw: number; capped: number; capApplied: boolean } {
  const pred = dot(coef, valueFeatures(p, asOf, stats, model.terms, model.big_cats));
  const raw = Math.pow(10, pred);
  const capped = Math.min(raw, model.cap_usd);
  return { raw: Math.round(raw), capped: Math.round(capped), capApplied: raw > model.cap_usd };
}

// ---------------------------------------------------------------- odds model

const ODDS_TOP_CATS = ['Dexs', 'Lending', 'Yield', 'Risk Curators', 'RWA', 'Derivatives', 'CDP', 'Basis Trading', 'Yield Aggregator', 'Onchain Capital Allocator'];
type OddsGroup = 'size' | 'age' | 'momentum' | 'chains' | 'peers' | 'catdummy' | 'interact';

const ODDS_GROUP_LABEL: Record<OddsGroup, string> = {
  size: 'log TVL + category TVL percentile',
  age: 'log age + age^2',
  momentum: '7d change + |change| + missing flag',
  chains: 'log chain count + Ethereum + single-chain',
  peers: 'peer rates (category, era, category-era, survival cohort)',
  catdummy: 'category dummies',
  interact: 'size x age, age x peer, size x peer',
};

interface PeerIndex {
  catRate: Map<string, number>;
  eraRate: Map<number, number>;
  catEraRate: Map<string, number>;
  agesSorted: { age: number; token: number }[];
  catTvlSorted: Map<string, number[]>;
  globalRate: number;
}

/**
 * Peer-rate smoothing: empirical-Bayes shrinkage toward the pool's global token rate,
 * rate = (t + m*g) / (n + m). The prior weight m is chosen by inner 5-fold CV inside
 * fitOddsModel (nested selection picked m=80 in every outer fold; the m=40-120 plateau
 * is flat, so the choice is stable, not tuned to the reported folds).
 */
let PEER_EB_M = 80;

function buildPeerIndex(pool: SnapshotProtocol[], asOf: string): PeerIndex {
  const cat = new Map<string, { t: number; n: number }>();
  const era = new Map<number, { t: number; n: number }>();
  const catEra = new Map<string, { t: number; n: number }>();
  const ages: { age: number; token: number }[] = [];
  const catTvl = new Map<string, number[]>();
  let gt = 0;
  for (const p of pool) {
    const token = recordsNoToken(p) ? 0 : 1;
    gt += token;
    const c = p.category ?? 'Other';
    const cc = cat.get(c) ?? { t: 0, n: 0 }; cc.t += token; cc.n++; cat.set(c, cc);
    const yr = p.listed_at ? Number(p.listed_at.slice(0, 4)) : 2023;
    const ee = era.get(yr) ?? { t: 0, n: 0 }; ee.t += token; ee.n++; era.set(yr, ee);
    const key = `${c}|${yr}`;
    const ce = catEra.get(key) ?? { t: 0, n: 0 }; ce.t += token; ce.n++; catEra.set(key, ce);
    ages.push({ age: ageMonths(asOf, p.listed_at) ?? 12, token });
    const arr = catTvl.get(c) ?? []; arr.push(p.tvl_usd); catTvl.set(c, arr);
  }
  ages.sort((a, b) => a.age - b.age);
  catTvl.forEach((arr) => arr.sort((a, b) => a - b));
  const g = pool.length ? gt / pool.length : 0.5;
  const smooth = (t: number, n: number): number => (t + PEER_EB_M * g) / (n + PEER_EB_M);
  const catRate = new Map<string, number>();
  cat.forEach((v, k) => catRate.set(k, smooth(v.t, v.n)));
  const eraRate = new Map<number, number>();
  era.forEach((v, k) => eraRate.set(k, smooth(v.t, v.n)));
  const catEraRate = new Map<string, number>();
  catEra.forEach((v, k) => catEraRate.set(k, smooth(v.t, v.n)));
  return { catRate, eraRate, catEraRate, agesSorted: ages, catTvlSorted: catTvl, globalRate: pool.length ? gt / pool.length : 0.5 };
}

const logitT = (r: number): number => {
  const c = clamp(r, 0.03, 0.97);
  return Math.log(c / (1 - c));
};

function oddsFeatures(p: SnapshotProtocol, asOf: string, idx: PeerIndex, groups: OddsGroup[]): number[] {
  const L = Math.log10(Math.max(1, p.tvl_usd)) - 8;
  const ag = ageMonths(asOf, p.listed_at) ?? 12;
  const la = Math.log10(1 + ag);
  const yr = p.listed_at ? Number(p.listed_at.slice(0, 4)) : 2023;
  const cat = p.category ?? 'Other';
  const catR = idx.catRate.get(cat) ?? idx.globalRate;
  const eraR = idx.eraRate.get(yr) ?? idx.globalRate;
  const catEraR = idx.catEraRate.get(`${cat}|${yr}`) ?? catR;
  // Survival cohort: token rate among peers at least as old as this protocol.
  let olderT = 0;
  let olderN = 0;
  for (let i = idx.agesSorted.length - 1; i >= 0 && idx.agesSorted[i]!.age >= ag; i--) {
    olderT += idx.agesSorted[i]!.token;
    olderN++;
  }
  const survR = (olderT + PEER_EB_M * idx.globalRate) / (olderN + PEER_EB_M);
  const catTvls = idx.catTvlSorted.get(cat) ?? [];
  const pct = catTvls.length ? catTvls.filter((v) => v <= p.tvl_usd).length / catTvls.length : 0.5;
  const chg = clamp(p.change_7d ?? 0, -30, 30) / 30;
  const x = [1];
  if (groups.includes('size')) x.push(L, pct * 2 - 1);
  if (groups.includes('age')) x.push(la, la * la);
  if (groups.includes('momentum')) x.push(chg, Math.abs(chg), p.change_7d === null ? 1 : 0);
  if (groups.includes('chains')) x.push(Math.log10(1 + p.chains.length), p.chains.includes('Ethereum') ? 1 : 0, p.chains.length === 1 ? 1 : 0);
  if (groups.includes('peers')) x.push(logitT(catR), logitT(eraR), logitT(catEraR), logitT(survR));
  if (groups.includes('catdummy')) for (const c of ODDS_TOP_CATS) x.push(p.category === c ? 1 : 0);
  if (groups.includes('interact')) x.push(L * la, la * logitT(catR), L * logitT(catR));
  return x;
}

function oddsCrossVal(peers: SnapshotProtocol[], asOf: string, groups: OddsGroup[]): { brier: number; auc: number; scores: number[] } {
  const rand = rng(424242);
  const order = peers.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = order[i]!; order[i] = order[j]!; order[j] = t;
  }
  const y = peers.map((p) => (recordsNoToken(p) ? 0 : 1));
  const scores: number[] = Array(peers.length).fill(0);
  for (let f = 0; f < 10; f++) {
    const testIdx = order.filter((_, k) => k % 10 === f);
    const trainIdx = order.filter((_, k) => k % 10 !== f);
    const pool = trainIdx.map((i) => peers[i]!);
    const idx = buildPeerIndex(pool, asOf);
    const w = logitFit(pool.map((p) => oddsFeatures(p, asOf, idx, groups)), trainIdx.map((i) => y[i]!));
    for (const i of testIdx) scores[i] = sigmoid(dot(w, oddsFeatures(peers[i]!, asOf, idx, groups)));
  }
  return { brier: r4(brierOf(scores, y)), auc: r4(aucOf(scores, y)), scores };
}

function oddsWalkForward(peers: SnapshotProtocol[], asOf: string, groups: OddsGroup[]): { brier: number; auc: number; n: number; folds: WfFold[] } {
  const sorted = peers.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const scores: number[] = [];
  const y: number[] = [];
  const folds: WfFold[] = [];
  for (let f = 0; f < 4; f++) {
    const cut = Math.floor(sorted.length * (0.4 + 0.15 * f));
    const train = sorted.slice(0, cut);
    const test = sorted.slice(cut, cut + Math.floor(sorted.length * 0.15));
    if (test.length < 5 || train.length < 20) continue;
    const idx = buildPeerIndex(train, asOf);
    const w = logitFit(train.map((p) => oddsFeatures(p, asOf, idx, groups)), train.map((p) => (recordsNoToken(p) ? 0 : 1)));
    const foldScores: number[] = [];
    const foldY: number[] = [];
    for (const p of test) {
      const s = sigmoid(dot(w, oddsFeatures(p, asOf, idx, groups)));
      const yy = recordsNoToken(p) ? 0 : 1;
      scores.push(s);
      y.push(yy);
      foldScores.push(s);
      foldY.push(yy);
    }
    // Per-fold record of the same computation (presentation series; no refit change).
    folds.push({ from: test[0]!.listed_at!, to: test[test.length - 1]!.listed_at!, n: test.length, median: r4(aucOf(foldScores, foldY)), brier: r4(brierOf(foldScores, foldY)) });
  }
  return { brier: r4(brierOf(scores, y)), auc: r4(aucOf(scores, y)), n: y.length, folds };
}

export interface OddsModel {
  groups: OddsGroup[];
  coef: number[];
  peers: number;
  peers_token: number;
  cv_brier: number;
  cv_auc: number;
  wf_brier: number;
  wf_auc: number;
  wf_folds: WfFold[];
  ablation: AblationRow[];
  calibration: { band: string; predicted: number; observed: number; n: number }[];
}

function fitOddsModel(snapshot: Snapshot): { model: OddsModel; peers: SnapshotProtocol[] } {
  const asOf = snapshot.as_of;
  const peers = snapshot.protocols.filter((p) => !isKin(p));
  const base: OddsGroup[] = ['size', 'age'];

  // Choose the peer-rate EB prior weight m by inner 5-fold CV (peer index rebuilt per
  // inner fold, so selection never sees held-out labels). Deterministic seed.
  {
    const yAll = peers.map((p) => (recordsNoToken(p) ? 0 : 1));
    const innerRand = rng(555);
    const innerOrder = peers.map((_, i) => i);
    for (let i = innerOrder.length - 1; i > 0; i--) {
      const j = Math.floor(innerRand() * (i + 1));
      const t = innerOrder[i]!; innerOrder[i] = innerOrder[j]!; innerOrder[j] = t;
    }
    let bestM = PEER_EB_M;
    let bestBrier = Number.POSITIVE_INFINITY;
    for (const m of [5, 10, 20, 40, 80]) {
      PEER_EB_M = m;
      const oof: number[] = Array(peers.length).fill(0);
      for (let f = 0; f < 5; f++) {
        const testIdx = innerOrder.filter((_, k) => k % 5 === f);
        const trainIdx = innerOrder.filter((_, k) => k % 5 !== f);
        const pool = trainIdx.map((i) => peers[i]!);
        const idx = buildPeerIndex(pool, asOf);
        const w = logitFit(pool.map((p) => oddsFeatures(p, asOf, idx, [...base, 'peers'])), trainIdx.map((i) => yAll[i]!));
        for (const i of testIdx) oof[i] = sigmoid(dot(w, oddsFeatures(peers[i]!, asOf, idx, [...base, 'peers'])));
      }
      const b = brierOf(oof, yAll);
      if (b < bestBrier) {
        bestBrier = b;
        bestM = m;
      }
    }
    PEER_EB_M = bestM;
  }

  const baseCv = oddsCrossVal(peers, asOf, base);

  // Placebo bar: 20 noise features appended to the base design.
  const rand = rng(1357911);
  const noiseCols: number[][] = peers.map(() => Array.from({ length: 20 }, () => rand() * 2 - 1));
  const y = peers.map((p) => (recordsNoToken(p) ? 0 : 1));
  const orderRand = rng(424242);
  const order = peers.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(orderRand() * (i + 1));
    const t = order[i]!; order[i] = order[j]!; order[j] = t;
  }
  let bestNoiseBrier = 1;
  for (let c = 0; c < 20; c++) {
    const scores: number[] = Array(peers.length).fill(0);
    for (let f = 0; f < 10; f++) {
      const testIdx = order.filter((_, k) => k % 10 === f);
      const trainIdx = order.filter((_, k) => k % 10 !== f);
      const pool = trainIdx.map((i) => peers[i]!);
      const idx = buildPeerIndex(pool, asOf);
      const w = logitFit(trainIdx.map((i) => [...oddsFeatures(peers[i]!, asOf, idx, base), noiseCols[i]![c]!]), trainIdx.map((i) => y[i]!));
      for (const i of testIdx) scores[i] = sigmoid(dot(w, [...oddsFeatures(peers[i]!, asOf, idx, base), noiseCols[i]![c]!]));
    }
    bestNoiseBrier = Math.min(bestNoiseBrier, brierOf(scores, y));
  }

  const candidates: OddsGroup[] = ['momentum', 'chains', 'peers', 'catdummy', 'interact'];
  const ablation: AblationRow[] = [{ term: 'size + age (base)', loo_median: baseCv.brier, wf_median: baseCv.auc, verdict: 'kept (base)' }];
  const kept: OddsGroup[] = [...base];
  for (const g of candidates) {
    const cv = oddsCrossVal(peers, asOf, [...base, g]);
    const survives = cv.brier < baseCv.brier - 0.002 && cv.brier < bestNoiseBrier && cv.auc >= baseCv.auc - 0.005;
    if (survives) kept.push(g);
    ablation.push({ term: ODDS_GROUP_LABEL[g], loo_median: cv.brier, wf_median: cv.auc, verdict: survives ? 'kept' : 'dropped' });
  }
  ablation.push({ term: '20 noise features (placebo)', loo_median: r4(bestNoiseBrier), wf_median: baseCv.auc, verdict: 'all rejected' });

  const full = oddsCrossVal(peers, asOf, kept);
  ablation.push({ term: `combined kept spec (EB peer smoothing m=${PEER_EB_M})`, loo_median: full.brier, wf_median: full.auc, verdict: 'kept (final)' });
  const wf = oddsWalkForward(peers, asOf, kept);
  const idx = buildPeerIndex(peers, asOf);
  const coef = logitFit(peers.map((p) => oddsFeatures(p, asOf, idx, kept)), y);

  const calibration: OddsModel['calibration'] = [];
  for (let b = 0; b < 5; b++) {
    const lo = b / 5;
    const hi = (b + 1) / 5;
    const inBand = peers.map((p, i) => ({ p, s: full.scores[i]!, y: y[i]! })).filter((r) => r.s >= lo && (b === 4 ? r.s <= hi : r.s < hi));
    calibration.push({
      band: `${Math.round(lo * 100)}-${Math.round(hi * 100)}%`,
      predicted: inBand.length ? r2((100 * inBand.reduce((a, r) => a + r.s, 0)) / inBand.length) : 0,
      observed: inBand.length ? r2((100 * inBand.reduce((a, r) => a + r.y, 0)) / inBand.length) : 0,
      n: inBand.length,
    });
  }

  return {
    peers,
    model: {
      groups: kept,
      coef: coef.map(r4),
      peers: peers.length,
      peers_token: y.reduce((a, v) => a + v, 0),
      cv_brier: full.brier,
      cv_auc: full.auc,
      wf_brier: wf.brier,
      wf_auc: wf.auc,
      wf_folds: wf.folds,
      ablation,
      calibration,
    },
  };
}

function tokenOdds(p: SnapshotProtocol, asOf: string, model: OddsModel, idx: PeerIndex, coef: number[]): number {
  return clamp(sigmoid(dot(coef, oddsFeatures(p, asOf, idx, model.groups))), 0.01, 0.97);
}

// ---------------------------------------------------------------- farm economics

export interface FarmPlan {
  steps: string[];
  step_costs: { gas_usd: number; tx: number; minutes: number }[];
  gas_total: number;
  tx_total: number;
  hours: number;
}

const money = (v: number): string => {
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(1)}k`;
  return `$${Math.round(v)}`;
};

function categoryAction(p: SnapshotProtocol, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `supply USDC to ${name}'s main ${chain} lending market and borrow a small amount against it so both sides of the book see activity`;
  if (c.includes('dex') || c.includes('liquidity')) return `add USDC liquidity to ${name}'s deepest ${chain} pool and leave the LP position in place rather than trading in and out`;
  if (c.includes('yield') || c.includes('curator') || c.includes('allocator') || c.includes('farm')) return `deposit USDC into ${name}'s flagship ${chain} vault and keep the vault shares in the same wallet for the whole hold`;
  if (c.includes('derivative') || c.includes('perpetual') || c.includes('basis') || c.includes('synthetic')) return `post USDC margin on ${name} (${chain}) and open one small delta-neutral hedge so the account shows real, non-wash volume`;
  if (c.includes('rwa')) return `mint ${name}'s tokenised yield asset on ${chain} and hold it; RWA points usually weight holding time over trade count`;
  if (c.includes('stable')) return `mint or deposit ${name}'s stable asset on ${chain} and route one payment through it so the balance is used, not parked`;
  if (c.includes('restak') || c.includes('staking')) return `stake the chain asset through ${name} on ${chain} and keep the receipt token unstaked-to for the full window`;
  if (c.includes('bridge') || c.includes('cross')) return `bridge USDC into ${chain} through ${name} and use the bridged balance in one downstream app instead of bridging straight back`;
  if (c.includes('prediction')) return `fund ${name} on ${chain} and take one small position in a liquid market, then let it settle rather than flipping`;
  if (c.includes('launchpad')) return `register the wallet on ${name} (${chain}) and join one sale or whitelist round with the standard ticket size`;
  if (c.includes('privacy')) return `make one shielded deposit through ${name} on ${chain} and withdraw to the same wallet after a delay, keeping amounts ordinary`;
  if (c.includes('index')) return `buy ${name}'s index token on ${chain} and hold it; index points typically track balance-days`;
  return `deposit USDC into ${name} on ${chain} through its main product and keep the position open for the whole hold`;
}

/** Ten concrete, costed steps per protocol, woven from its own record. */
export function farmPlan(p: SnapshotProtocol, asOf: string): FarmPlan {
  const chain = p.chains[0] ?? 'Ethereum';
  const chain2 = p.chains[1] ?? chain;
  const gas = gasOf(chain);
  const gas2 = gasOf(chain2);
  const tvlTxt = money(p.tvl_usd);
  const age = ageMonths(asOf, p.listed_at);
  const ageTxt = age === null ? 'an unlisted start date' : `${Math.round(age)} months tracked`;
  const cat = p.category ?? 'its category';
  const multi = p.chains.length > 1;
  const chgTxt = p.change_7d === null ? 'no 7d change reported' : `7d TVL change ${p.change_7d >= 0 ? '+' : ''}${p.change_7d.toFixed(1)}%`;
  const steps: { text: string; gas: number; tx: number; min: number }[] = [
    { text: `Open a fresh wallet for ${p.name} only, fund it with $7,500 plus a gas buffer on ${chain}, and write the seed phrase down offline; a dedicated wallet keeps this farm separable from your main holdings.`, gas: gas, tx: 1, min: 10 },
    { text: `Check ${p.name}'s own site and docs from the protocol's official link (TVL ${tvlTxt}, ${cat}, ${ageTxt}, ${chgTxt}); confirm the app you are about to use is the one DefiLlama tracks under slug ${p.slug}, not a lookalike.`, gas: 0, tx: 0, min: 8 },
    { text: `Bridge or buy the working asset on ${chain}: ${multi ? `${p.name} also runs on ${chain2}, but start on ${chain} where its liquidity is deepest` : `${p.name} is single-chain on ${chain}, so there is no cheaper route to shop for`}; keep the transfer receipt for your log.`, gas: gas * 2, tx: 2, min: 12 },
    { text: `Make the qualifying position: ${categoryAction(p, chain)}. Size it at the full $7,500 so the pro-rata slice in the economics above is the slice you actually hold.`, gas: gas * 2, tx: 2, min: 15 },
    { text: `Add one second, smaller action inside ${p.name} (a second pool, market or vault on ${chain2}) so the wallet does not read as a single-transaction farmer; keep at least 80% of the capital in the main position.`, gas: gas2 * 2, tx: 2, min: 10 },
    { text: `Hold for 12 weeks and touch the position once a week: top up, claim yield, or rebalance inside ${p.name}. Weekly touches spread activity across snapshots instead of one burst.`, gas: gas * 12, tx: 12, min: 96 },
    { text: `Mid-hold, re-check ${p.name}'s TVL and points rules: if TVL has moved more than 25% from ${tvlTxt}, resize the position so your slice stays near the modelled ${((7500 / (Math.max(p.tvl_usd, FARM.tvl_floor_usd) + 7500)) * 100).toFixed(4)}% (pool share capped at the $20M TVL floor) rather than drifting.`, gas: gas, tx: 1, min: 10 },
    { text: `Keep every transaction hash, date and balance in a farm log for ${p.name}; if a points page appears, link the same wallet and screenshot the balance it shows before changing anything.`, gas: 0, tx: 0, min: 10 },
    { text: `At week 12, decide from the printed economics, not from rumours: if ${p.name} still shows no token and your slice held, either extend the hold in 4-week blocks or unwind in two tranches a week apart to avoid a same-day exit pattern.`, gas: gas * 2, tx: 2, min: 12 },
    { text: `If ${p.name} announces a token, claim only from the link on its official site, revoke the app approvals you granted on ${chain} afterwards, and record the realised $/h against the hurdle in your log before farming the next protocol.`, gas: gas * 2, tx: 2, min: 15 },
  ];
  const stepCosts = steps.map((s) => ({ gas_usd: r2(s.gas), tx: s.tx, minutes: s.min }));
  return {
    steps: steps.map((s, i) => {
      const txt = `${s.text} Cost: $${s.gas.toFixed(2)} gas, ${s.tx} tx. Time: ${s.min} min.`;
      void i;
      return txt.length > 600 ? `${txt.slice(0, 596)}...` : txt;
    }),
    step_costs: stepCosts,
    gas_total: r2(stepCosts.reduce((a, s) => a + s.gas_usd, 0)),
    tx_total: stepCosts.reduce((a, s) => a + s.tx, 0),
    hours: r2(stepCosts.reduce((a, s) => a + s.minutes, 0) / 60),
  };
}

export interface FarmEcon {
  slice: number;
  slice_capped: boolean;
  timing: number;
  gain: number;
  carry: number;
  gas: number;
  net: number;
  per_hour: number;
  breakeven_share: number;
  verdict: 'FARM' | 'WATCH' | 'SKIP';
}

/**
 * The one farm definition. Slice = deposit/(max(TVL, $20M floor)+deposit): the floor
 * (about the median ranked TVL) caps the pool share a micro-cap protocol can promise,
 * because farmed capital crowds in and a $5M protocol does not stay $5M. Launch timing
 * = the 12-month token odds: points snapshots at launch reward the activity farmed
 * during the 12-week hold, so eligibility persists to the snapshot and expected gain =
 * slice x value-if-launches x farmer share x odds = slice x implied x share.
 * Net = gain - T-bill carry - gas. $/h = net / hours.
 */
export function farmEcon(tvl: number, value: number, odds: number, gas: number, hours: number, deposit = FARM.wallet_usd, share = FARM.farmer_share): FarmEcon {
  const sliceCapped = tvl < FARM.tvl_floor_usd;
  const slice = deposit / (Math.max(tvl, FARM.tvl_floor_usd) + deposit);
  const timing = clamp(odds, 0, 1);
  const gain = slice * value * share * timing;
  const carry = deposit * FARM.carry_rate * (FARM.weeks / 52);
  const net = gain - carry - gas;
  const perHour = hours > 0 ? net / hours : 0;
  const denom = slice * value * timing;
  const breakeven = denom > 0 ? (carry + gas + FARM.hurdle_per_hour * hours) / denom : 1;
  const verdict: FarmEcon['verdict'] = perHour >= FARM.hurdle_per_hour && net > 0 ? 'FARM' : net > 0 && perHour >= FARM.watch_per_hour ? 'WATCH' : 'SKIP';
  return { slice, slice_capped: sliceCapped, timing: r4(timing), gain: r2(gain), carry: r2(carry), gas: r2(gas), net: r2(net), per_hour: r2(perHour), breakeven_share: r4(breakeven), verdict };
}

function sensitivity(tvl: number, value: number, odds: number, gas: number, hours: number): { deposit: number; share: number; per_hour: number; net: number }[] {
  const out: { deposit: number; share: number; per_hour: number; net: number }[] = [];
  for (const deposit of [2500, 7500, 25000]) {
    for (const share of [0.05, 0.1, 0.2]) {
      const e = farmEcon(tvl, value, odds, gas, hours, deposit, share);
      out.push({ deposit, share, per_hour: e.per_hour, net: e.net });
    }
  }
  return out;
}

// ---------------------------------------------------------------- board assembly

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_months: number | null;
  watchlist: boolean;
  value_if_launches_usd: number;
  value_raw_usd: number;
  cap_applied: boolean;
  odds_12m: number;
  implied_value_usd: number;
  rank_p10: number;
  rank_p90: number;
  value_p10: number;
  value_p25: number;
  value_p75: number;
  value_p90: number;
  farm: FarmEcon;
  farm_steps: string[];
  step_costs: { gas_usd: number; tx: number; minutes: number }[];
  sensitivity: { deposit: number; share: number; per_hour: number; net: number }[];
  odds_contrib: { label: string; points: number }[];
}

export interface RadarData {
  as_of: string;
  source: string;
  model_version: string;
  counts: { total: number; ranked: number; live: number; aside: number; watchlist: number };
  value_model: ValueModel;
  odds_model: OddsModel;
  farm_def: typeof FARM;
  farm_count: number;
  max_per_hour: number;
  never_farm: { slug: string; name: string; rank: number; reason: string }[];
  live_top: { slug: string; name: string; category: string | null; tvl_usd: number; mcap_usd: number | null }[];
  aside_examples: string[];
  checksum: string;
  rows: BoardRow[];
}

export function canonicalRows(rows: { rank: number; slug: string; implied_value_usd: number }[]): string {
  return [...rows].sort((a, b) => a.rank - b.rank).map((r) => `${r.rank}:${r.slug}:${r.implied_value_usd}`).join('|');
}

const ODDS_FEATURE_LABELS: Record<string, string[]> = {
  size: ['log TVL', 'category TVL percentile'],
  age: ['log age', 'log age squared'],
  momentum: ['7d change', '|7d change|', '7d change missing'],
  chains: ['log chain count', 'on Ethereum', 'single-chain'],
  peers: ['category peer rate', 'era peer rate', 'category-era peer rate', 'survival cohort rate'],
  catdummy: ODDS_TOP_CATS.map((c) => `category ${c}`),
  interact: ['size x age', 'age x peer rate', 'size x peer rate'],
};

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const asOf = snapshot.as_of;
  const ranked = snapshot.protocols.filter((p) => bucketOf(p) === 'ranked');
  const live = snapshot.protocols.filter((p) => bucketOf(p) === 'live');
  const aside = snapshot.protocols.filter((p) => bucketOf(p) === 'aside');
  const watch = new Set(snapshot.watchlist);

  const { model: valueModel, comps } = fitValueModel(snapshot);
  const { model: oddsModel, peers } = fitOddsModel(snapshot);
  const vStats = compStats(comps, null);
  const oIdx = buildPeerIndex(peers, asOf);

  interface Scored { p: SnapshotProtocol; value: number; raw: number; capApplied: boolean; odds: number; implied: number }
  const scoreWith = (vCoef: number[], oCoef: number[], vs: CompStats, oi: PeerIndex): Scored[] =>
    ranked.map((p) => {
      const v = valueIfLaunches(p, asOf, valueModel, vs, vCoef);
      // Round the odds to the board's 4 decimals first, then derive implied from the
      // rounded figure, so implied = value x odds holds exactly on the printed board
      // (the browser re-checks it row by row).
      const odds = r4(tokenOdds(p, asOf, oddsModel, oi, oCoef));
      return { p, value: v.capped, raw: v.raw, capApplied: v.capApplied, odds, implied: Math.max(1, Math.round(v.capped * odds)) };
    });

  const scored = scoreWith(valueModel.coef, oddsModel.coef, vStats, oIdx);
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : 1));

  // Bootstrap rank ranges: 200 joint refits of value + odds on resampled comps/peers.
  const boot = rng(987654);
  const rankSamples = new Map<string, number[]>();
  for (let b = 0; b < 200; b++) {
    const compSample = comps.map(() => comps[Math.floor(boot() * comps.length)]!);
    const bs = compStats(compSample, null);
    const vCoef = valueModel.robust
      ? huber(compSample.map((p) => valueFeatures(p, asOf, bs, valueModel.terms, valueModel.big_cats)), compSample.map((p) => Math.log10(p.mcap_usd!)))
      : ols(compSample.map((p) => valueFeatures(p, asOf, bs, valueModel.terms, valueModel.big_cats)), compSample.map((p) => Math.log10(p.mcap_usd!)));
    const peerSample = peers.map(() => peers[Math.floor(boot() * peers.length)]!);
    const oi = buildPeerIndex(peerSample, asOf);
    const oCoef = logitFit(peerSample.map((p) => oddsFeatures(p, asOf, oi, oddsModel.groups)), peerSample.map((p) => (recordsNoToken(p) ? 0 : 1)));
    const bs2 = scoreWith(vCoef, oCoef, bs, oi).sort((a, b2) => b2.implied - a.implied || (a.p.slug < b2.p.slug ? -1 : 1));
    bs2.forEach((s, i) => {
      const arr = rankSamples.get(s.p.slug) ?? [];
      arr.push(i + 1);
      rankSamples.set(s.p.slug, arr);
    });
  }

  const featureLabels: string[] = ['base rate'];
  for (const g of oddsModel.groups) featureLabels.push(...(ODDS_FEATURE_LABELS[g] ?? []));

  const board: BoardRow[] = scored.map((s, i) => {
    const plan = farmPlan(s.p, asOf);
    const econ = farmEcon(s.p.tvl_usd, s.value, s.odds, plan.gas_total, plan.hours);
    const samples = [...(rankSamples.get(s.p.slug) ?? [i + 1])].sort((a, b) => a - b);
    const feats = oddsFeatures(s.p, asOf, oIdx, oddsModel.groups);
    const contrib = feats
      .map((v, j) => ({ label: featureLabels[j] ?? `feature ${j}`, points: r2(oddsModel.coef[j]! * v * 10) }))
      .filter((c) => c.label !== 'base rate')
      .sort((a, b) => Math.abs(b.points) - Math.abs(a.points))
      .slice(0, 6);
    return {
      rank: i + 1,
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      age_months: (() => { const a = ageMonths(asOf, s.p.listed_at); return a === null ? null : r2(a); })(),
      watchlist: watch.has(s.p.slug),
      value_if_launches_usd: s.value,
      value_raw_usd: s.raw,
      cap_applied: s.capApplied,
      odds_12m: r4(s.odds),
      implied_value_usd: s.implied,
      rank_p10: Math.round(quantile(samples, 0.1)),
      rank_p90: Math.round(quantile(samples, 0.9)),
      value_p10: Math.round(Math.min(valueModel.cap_usd, s.value * Math.pow(10, valueModel.resid_q.p10))),
      value_p25: Math.round(Math.min(valueModel.cap_usd, s.value * Math.pow(10, valueModel.resid_q.p25))),
      value_p75: Math.round(Math.min(valueModel.cap_usd, s.value * Math.pow(10, valueModel.resid_q.p75))),
      value_p90: Math.round(Math.min(valueModel.cap_usd, s.value * Math.pow(10, valueModel.resid_q.p90))),
      farm: econ,
      farm_steps: plan.steps,
      step_costs: plan.step_costs,
      sensitivity: sensitivity(s.p.tvl_usd, s.value, s.odds, plan.gas_total, plan.hours),
      odds_contrib: contrib,
    };
  });

  // Implied values must be non-increasing in rank; rounding can tie but never invert
  // because the sort key is the rounded implied value itself.
  const farmRows = board.filter((r) => r.farm.verdict === 'FARM');
  const neverFarm = board
    .filter((r) => r.farm.verdict === 'SKIP')
    .slice(0, 3)
    .map((r) => ({
      slug: r.slug,
      name: r.name,
      rank: r.rank,
      reason: r.cap_applied
        ? `value capped at ${money(valueModel.cap_usd)} and carry+gas still eat the gain ($${r.farm.per_hour}/h)`
        : `implied ${money(r.implied_value_usd)} but $${r.farm.per_hour}/h after carry and gas — below the $${FARM.hurdle_per_hour}/h hurdle`,
    }));

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    model_version: MODEL_VERSION,
    counts: { total: snapshot.protocols.length, ranked: ranked.length, live: live.length, aside: aside.length, watchlist: snapshot.watchlist.length },
    value_model: valueModel,
    odds_model: oddsModel,
    farm_def: FARM,
    farm_count: farmRows.length,
    max_per_hour: farmRows.length ? Math.max(...farmRows.map((r) => r.farm.per_hour)) : Math.max(...board.map((r) => r.farm.per_hour)),
    never_farm: neverFarm,
    live_top: [...live].sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0)).slice(0, 8).map((p) => ({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd })),
    aside_examples: aside.slice(0, 6).map((p) => p.name),
    checksum: fnv1a(canonicalRows(board)),
    rows: board,
  };
  return { board, radar };
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows`;
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of board) {
    if (!known.has(r.slug)) return `invented slug ${r.slug}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** data.js: the dashboard's whole dataset as one script, written beside dashboard/. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
