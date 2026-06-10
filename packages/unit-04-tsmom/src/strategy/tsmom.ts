// ============================================================
// NERV Unit-04 — TSMOM-VT strategy core
//
// Volatility-targeted time-series momentum with funding-carry
// filter. Pure functions: identical math to research/backtest.mjs
// (the backtest is the specification — see research/EDGE.md).
//
// Edge components (literature):
//   - Time-series momentum: Moskowitz, Ooi & Pedersen (2012, JFE)
//   - Volatility targeting:  Moreira & Muir (2017, JF)
//   - Funding-carry filter:  crowded-perp standdown
// ============================================================

export interface TsmomParams {
  /** Momentum lookbacks in days. Deployed: [30, 90] ensemble. */
  lookbacks: number[];
  /** Annualized target volatility per asset sleeve. */
  targetVol: number;
  /** Cap on per-asset leverage before equal-split. */
  maxAssetLev: number;
  /** Funding standdown threshold per 8h period (e.g. 0.0005 = 0.05%). 0 disables. */
  fundThresh: number;
  /** Days of funding history to average for the filter. */
  fundDays: number;
  /** Min |Δweight| before a rebalance order is placed. */
  deadband: number;
  /** Realized-vol estimation window in days. */
  volWin: number;
  /** Portfolio gross leverage cap (NERV policy: 3). */
  maxGrossLev: number;
}

export const DEPLOYED_PARAMS: TsmomParams = {
  lookbacks: [30, 90],
  targetVol: 0.4,
  maxAssetLev: 1.5,
  fundThresh: 0.0005,
  fundDays: 3,
  deadband: 0.05,
  volWin: 30,
  maxGrossLev: 3,
};

export interface AssetInputs {
  symbol: string;
  /** Daily closes, ascending, last = most recent completed UTC day. */
  closes: number[];
  /** Funding rates per 8h settlement for the last `fundDays` days (ascending). */
  recentFunding: number[];
}

export interface AssetDecision {
  symbol: string;
  /** Raw ensemble signal in [-1, 1]. */
  signal: number;
  /** Annualized realized vol used for sizing. */
  realizedVol: number;
  /** Mean funding per 8h over the filter window. */
  avgFunding: number;
  /** True when the funding filter forced a standdown. */
  fundingStanddown: boolean;
  /** Target weight BEFORE equal-split and gross cap. */
  rawWeight: number;
}

/** Ensemble momentum signal: mean of sign(trailing return) per lookback. */
export function momentumSignal(closes: number[], lookbacks: number[]): number {
  const i = closes.length - 1;
  let sum = 0;
  for (const k of lookbacks) {
    if (i - k < 0) return 0; // insufficient history
    const r = closes[i]! / closes[i - k]! - 1;
    sum += Math.sign(r);
  }
  return sum / lookbacks.length;
}

/** Annualized realized vol from the last `volWin` daily log returns. */
export function realizedVol(closes: number[], volWin: number): number {
  if (closes.length < volWin + 1) return NaN;
  const rets: number[] = [];
  for (let i = closes.length - volWin; i < closes.length; i++) {
    rets.push(Math.log(closes[i]! / closes[i - 1]!));
  }
  const mu = rets.reduce((s, x) => s + x, 0) / rets.length;
  const v = rets.reduce((s, x) => s + (x - mu) ** 2, 0) / rets.length;
  return Math.sqrt(v) * Math.sqrt(365);
}

/** Per-asset decision (before portfolio-level split/cap). */
export function assetDecision(inputs: AssetInputs, p: TsmomParams): AssetDecision {
  const { symbol, closes, recentFunding } = inputs;
  const sig = momentumSignal(closes, p.lookbacks);
  const rv = realizedVol(closes, p.volWin);
  const avgFunding =
    recentFunding.length > 0
      ? recentFunding.reduce((s, x) => s + x, 0) / recentFunding.length
      : 0;

  const base: Omit<AssetDecision, 'rawWeight' | 'fundingStanddown'> = {
    symbol, signal: sig, realizedVol: rv, avgFunding,
  };

  if (sig === 0 || !(rv > 0)) {
    return { ...base, fundingStanddown: false, rawWeight: 0 };
  }

  // Funding filter: refuse to join a crowded trade
  if (p.fundThresh > 0) {
    if (sig > 0 && avgFunding > p.fundThresh) {
      return { ...base, fundingStanddown: true, rawWeight: 0 };
    }
    if (sig < 0 && avgFunding < -p.fundThresh) {
      return { ...base, fundingStanddown: true, rawWeight: 0 };
    }
  }

  const lev = Math.min(p.targetVol / rv, p.maxAssetLev);
  return { ...base, fundingStanddown: false, rawWeight: sig * lev };
}

/**
 * Portfolio target weights: equal split across assets with enough
 * history, then gross-leverage cap.
 */
export function portfolioWeights(
  decisions: AssetDecision[],
  nActiveAssets: number,
  p: TsmomParams,
): Map<string, number> {
  const n = Math.max(nActiveAssets, 1);
  const weights = new Map<string, number>();
  let gross = 0;
  for (const d of decisions) {
    const w = d.rawWeight / n;
    weights.set(d.symbol, w);
    gross += Math.abs(w);
  }
  if (gross > p.maxGrossLev) {
    const scale = p.maxGrossLev / gross;
    for (const [k, w] of weights) weights.set(k, w * scale);
  }
  return weights;
}

/** Apply rebalance deadband: returns null when no order is needed. */
export function rebalanceDelta(
  current: number,
  target: number,
  deadband: number,
): number | null {
  if (Math.abs(target - current) > deadband || (target === 0 && current !== 0)) {
    return target - current;
  }
  return null;
}
