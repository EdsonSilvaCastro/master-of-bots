export interface PositionSizeParams {
  accountBalance: number;
  riskPercent: number;       // e.g., 0.01 for 1%
  entryPrice: number;
  stopLossPrice: number;
  leverage: number;
  riskMultiplier?: number;   // From bias confidence tier (0.5 for REDUCED, 1.0 for FULL)
}

export function calculatePositionSize(params: PositionSizeParams): {
  sizeUsdt: number;
  contracts: number;
  riskUsdt: number;
} {
  const {
    accountBalance,
    riskPercent,
    entryPrice,
    stopLossPrice,
    leverage,
    riskMultiplier = 1.0,
  } = params;

  const effectiveRisk = riskPercent * riskMultiplier;
  const riskUsdt = accountBalance * effectiveRisk;
  const slDistancePct = Math.abs(entryPrice - stopLossPrice) / entryPrice;

  // Position size = risk / SL distance; capped at account * leverage
  const sizeUsdt = riskUsdt / slDistancePct;
  const leveragedSize = Math.min(sizeUsdt, accountBalance * leverage);

  return {
    sizeUsdt: Math.round(leveragedSize * 100) / 100,
    contracts: leveragedSize / entryPrice,
    riskUsdt: Math.round(riskUsdt * 100) / 100,
  };
}
