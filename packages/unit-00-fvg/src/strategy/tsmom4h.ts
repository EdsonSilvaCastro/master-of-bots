// ============================================================
// NERV Unit-00 — TSMOM-VT, 4H variant
//
// Strategy validated in research/EDGES-MULTI-TF.md (Edge 2):
//   OOS 2024-01→2026-06: Sharpe 0.62, MaxDD 22.2%, CAGR +12.8%
//   (vs daily lb=[30,90]: Sharpe 0.48, MaxDD 28.9%)
//
// Lookbacks [42, 180] in 4H-candles ≈ 7-day and 30-day momentum.
// Target vol 30% annualized. Deadband 0.10 (wider than daily 0.05
// to limit turnover at 6× higher rebalance frequency).
// ============================================================

export interface Tsmom4hParams {
  lookbacks: number[];       // in 4H candles
  targetVol: number;         // annualized target vol per asset sleeve
  maxAssetLev: number;
  fundThresh: number;        // standdown if |avgFunding| > this per 8h
  fundDays: number;          // days of funding history to average
  deadband: number;          // min |Δweight| to trigger a rebalance order
  volWin: number;            // realized-vol window in 4H candles
  maxGrossLev: number;       // NERV policy cap
  periodsPerYear: number;    // 365 × 6 = 2190 for 4H candles
}

export const DEPLOYED_4H_PARAMS: Tsmom4hParams = {
  lookbacks: [42, 180],
  targetVol: 0.30,
  maxAssetLev: 1.5,
  fundThresh: 0.0005,
  fundDays: 3,
  deadband: 0.10,
  volWin: 180,
  maxGrossLev: 3,
  periodsPerYear: 365 * 6,  // 2190 4H candles per year
};

// Minimum history: max(lookback) + volWin + 1 = 180 + 180 + 1 = 361
export const MIN_HISTORY_CANDLES = Math.max(...DEPLOYED_4H_PARAMS.lookbacks) + DEPLOYED_4H_PARAMS.volWin + 1;

// Fetch window: MIN_HISTORY_CANDLES with headroom (Bybit allows up to 1000)
export const FETCH_HISTORY_CANDLES = 400;

export interface AssetInputs4h {
  symbol: string;
  closes: number[];         // 4H closes ascending, last = most recent completed 4H
  recentFunding: number[];
}

export interface AssetDecision4h {
  symbol: string;
  signal: number;           // ensemble momentum in [-1, 1]
  realizedVol: number;      // annualized
  avgFunding: number;
  fundingStanddown: boolean;
  rawWeight: number;
}

/** Ensemble momentum: mean of sign(trailing return) per lookback. */
export function momentumSignal4h(closes: number[], lookbacks: number[]): number {
  const i = closes.length - 1;
  let sum = 0;
  for (const k of lookbacks) {
    if (i - k < 0) return 0;
    const r = closes[i]! / closes[i - k]! - 1;
    sum += Math.sign(r);
  }
  return sum / lookbacks.length;
}

/** Annualized realized vol from the last volWin 4H log returns. */
export function realizedVol4h(closes: number[], volWin: number, periodsPerYear: number): number {
  if (closes.length < volWin + 1) return NaN;
  const rets: number[] = [];
  for (let i = closes.length - volWin; i < closes.length; i++) {
    rets.push(Math.log(closes[i]! / closes[i - 1]!));
  }
  const mu = rets.reduce((s, x) => s + x, 0) / rets.length;
  const v = rets.reduce((s, x) => s + (x - mu) ** 2, 0) / rets.length;
  return Math.sqrt(v) * Math.sqrt(periodsPerYear);
}

/** Per-asset decision (before portfolio-level split/cap). */
export function assetDecision4h(inputs: AssetInputs4h, p: Tsmom4hParams): AssetDecision4h {
  const { symbol, closes, recentFunding } = inputs;
  const sig = momentumSignal4h(closes, p.lookbacks);
  const rv = realizedVol4h(closes, p.volWin, p.periodsPerYear);
  const avgFunding =
    recentFunding.length > 0
      ? recentFunding.reduce((s, x) => s + x, 0) / recentFunding.length
      : 0;

  const base = { symbol, signal: sig, realizedVol: rv, avgFunding };

  if (sig === 0 || !(rv > 0)) {
    return { ...base, fundingStanddown: false, rawWeight: 0 };
  }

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

/** Equal-split across active assets, then gross-leverage cap. */
export function portfolioWeights4h(
  decisions: AssetDecision4h[],
  nActiveAssets: number,
  p: Tsmom4hParams,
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

/** Returns null when the move is within the deadband (no order needed). */
export function rebalanceDelta4h(current: number, target: number, deadband: number): number | null {
  if (Math.abs(target - current) > deadband || (target === 0 && current !== 0)) {
    return target - current;
  }
  return null;
}
