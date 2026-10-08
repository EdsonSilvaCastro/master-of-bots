# Multi-Timeframe Edge Scan — BTC/ETH/SOL (1h, 4h, 1D)

**Objetivo:** identificar un edge medible y replicable por timeframe (1h, 4h, 1D)
en BTCUSDT/ETHUSDT/SOLUSDT (perps lineales Bybit).
**Especificación ejecutable:** `research/edge-scan.mjs`
**Fecha del escaneo:** 2026-06-10 · **Datos:** Bybit públicos, BTC 2020-03→, ETH 2021-03→, SOL 2021-10→

---

## Metodología (misma vara que EDGE.md / Unit-04)

- **Sin lookahead**: el peso se decide en el cierre de la vela *i* y se aplica al retorno *i→i+1*.
- **Costes**: 0.075% por lado (0.055% taker + 0.02% slippage) en cada cambio de peso; **funding PnL incluido** (posiciones en perps).
- **Walk-forward**: grids de candidatos evaluados **solo in-sample (≤ 2023-12-31)**; configs congeladas y juzgadas out-of-sample (2024-01 → 2026-06).
- **Portfolio**: split igualitario entre activos con historia suficiente; cap de apalancamiento bruto 3x (política NERV).
- Familias probadas por timeframe: TSMOM vol-targeted, breakout Donchian, mean-reversion z-score, estacionalidad (hora UTC / día de semana), fade de funding extremo, exposición long-only gestionada por volatilidad.

## Los 3 edges

### Edge 1 — 1h: Breakout Donchian lento, vol-targeted

**Hipótesis:** persistencia de tendencia (Moskowitz, Ooi & Pedersen 2012; en crypto Liu & Tsyvinski 2021) capturada vía ruptura de canal — la única expresión que en 1h **sobrevive a los costes**, porque opera poco (turnover ~26x/año vs 300–1200x del momentum por signo en 1h).

**Regla:** al cierre de cada vela 1h: long si `close > max(high de las 440 velas previas)` (~18 días); short si `close < min(low de las 440 previas)`; salida al cruzar el extremo opuesto de 160 velas (~6.7 días). Tamaño `min(0.40/vol_realizada_168h, 1.5)`, deadband 0.1.

| Ventana | CAGR | Sharpe | MaxDD | Calmar | PF |
|---|---|---|---|---|---|
| IS (→2023-12) | +28.0% | 0.89 | 35.1% | 0.80 | 1.17 |
| **OOS (2024-01→)** | **+6.7%** | **0.37** | 39.8% | 0.17 | 1.06 |
| Full | +18.7% | 0.69 | 39.8% | 0.47 | 1.12 |

Sleeves full-period: BTC 0.42 / ETH 0.51 / SOL 0.60 — positivo en los 3 activos.
Variante 220/80 (runner-up IS): OOS Sharpe 0.44 — la familia es estable, no una celda suertuda.

**Caveat de selección:** la familia ganadora IS en 1h (vol-managed long, Sharpe IS 1.23) **falló OOS** (~0.0). Donchian era la 2ª familia por IS y sí sostiene OOS; al condicionar parcialmente la elección de familia al OOS, el OOS de este edge ya no es 100% virgen (descuento por multiple testing entre ~6 familias).

### Edge 2 — 4h: TSMOM vol-targeted, ensemble lb=[42,180]

**Hipótesis:** momentum de serie temporal a horizonte 7/30 días, muestreado en 4h (reacciona ~4x más rápido que la versión diaria con turnover todavía pagable: ~99x/año).

**Regla:** al cierre de cada vela 4h: señal = media de `sign(close[t]/close[t−k] − 1)` para `k ∈ {42, 180}` velas (≈7 y 30 días). Tamaño `min(0.30/vol_realizada_180v, 1.5)`, deadband 0.1.

| Ventana | CAGR | Sharpe | MaxDD | Calmar | PF |
|---|---|---|---|---|---|
| IS (→2023-12) | +44.5% | 1.48 | 15.9% | 2.80 | 1.32 |
| **OOS (2024-01→)** | **+12.8%** | **0.62** | 22.2% | 0.57 | 1.11 |
| Full | +31.2% | 1.17 | 22.2% | 1.41 | 1.24 |

Sleeves full-period: BTC 0.87 / ETH 0.76 / SOL 0.76.
**El mejor OOS de los 3 timeframes en Calmar/MaxDD.** La selección estricta por IS habría elegido lb=[180] (IS 1.66 → OOS 0.33-0.37); se congela el ensemble por la regla de estabilidad de parámetros ya documentada en EDGE.md (caveat 1) — ambos números a la vista.

### Edge 3 — 1D: TSMOM vol-targeted, ensemble lb=[30,90] (familia Unit-04)

**Hipótesis y regla:** idéntica a la desplegada en Unit-04 (ver `EDGE.md`); este escaneo la re-deriva de forma independiente sin filtro de funding y con tv=0.3 (por IS Sharpe 1.14 vs 1.11 de tv=0.4).

| Ventana | CAGR | Sharpe | MaxDD | Calmar | PF |
|---|---|---|---|---|---|
| IS (→2023-12) | +29.1% | 1.14 | 22.2% | 1.31 | 1.23 |
| **OOS (2024-01→)** | **+14.2%** | **0.66** | 21.8% | 0.65 | 1.12 |
| Full | +23.5% | 0.96 | 22.2% | 1.06 | 1.19 |

Consistente con EDGE.md (OOS 0.48 allí, con filtro de funding, motor distinto y tv=0.4). El filtro de carry de funding añade +0.2–0.3 de Sharpe IS según la ablación de EDGE.md y aplica igualmente aquí.

## Lo que NO sobrevivió (negativos igual de valiosos)

| Candidato | TF | IS | OOS / motivo de muerte |
|---|---|---|---|
| Estacionalidad horaria (top-K horas UTC) | 1h | horas con t>2 existen (h10: +3.5bps, t 2.5) | **Los costes la aniquilan**: turnover ~3700x/año → CAGR −84…−91% neto. Ineexplotable en taker. |
| Mean-reversion z-score | 1h | Sharpe −2.1…−2.5 | Muerta ya en IS con costes. |
| TSMOM por signo rápido (lb 24–72h) | 1h | 0.55 | OOS −0.31…−0.33 (turnover 500–1200x). |
| Vol-managed long-only (Moreira-Muir) | 1h | **1.23** (mejor IS) | OOS ~0.0 — beta long con mejor riesgo en IS alcista; sin edge direccional propio. |
| Fade de funding extremo | 1h/4h | 0.33–0.46 | Exposición media 3–9%: real pero demasiado pequeño como edge standalone; candidato a *filtro* (así lo usa Unit-04). |
| Day-of-week | 1D | 0.76 | OOS −0.23. Estacionalidad semanal no estable. |

## Caveats globales

1. **Los 3 edges son la misma anomalía** (persistencia de tendencia) a 3 horizontes: correlación de retornos diarios 1h-4h **0.76**, 1h-1D 0.64, 4h-1D 0.71. Ejecutarlos juntos diversifica poco; son 3 implementaciones, no 3 fuentes independientes de retorno.
2. **Vs BTC buy-&-hold la diferencia de Sharpe no es estadísticamente significativa** (CIs bootstrap incluyen 0; p.ej. 4h: +0.27 [−0.70, +1.20]). La ventaja demostrable es de **riesgo**: MaxDD 22% (4h/1D) vs 77% de B&H con CAGR comparable. Misma situación que documentó EDGE.md para Unit-04.
3. OOS 2024-26 contiene un único régimen macro; el momentum tiene rachas planas/negativas largas (ver OOS 1h).
4. Fills al cierre de vela con coste fijo; el forward-test en paper es el juez de esas suposiciones.
5. ETH/SOL tienen menos historia (2021→); el IS de SOL es corto.

## Replicación (2 comandos)

```bash
node research/fetch-data.mjs        # refresca caché Bybit (añade ahora 1h)
node research/edge-scan.mjs report  # IS/OOS de las 3 configs congeladas + significancia + correlaciones
node research/edge-scan.mjs scan    # (opcional) grids IS completos + tablas de estacionalidad
node research/edge-scan.mjs oos     # (opcional) top IS por familia juzgado OOS
```
