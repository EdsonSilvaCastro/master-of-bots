# NERV — Criterios de decisión pre-registrados

**Fecha de registro:** 2026-08-03
**Fecha de veredicto:** 2027-08-03 (12 meses de forward test desde la consolidación)
**Regla de oro:** estos criterios se fijan HOY, antes de conocer los resultados. No se
mueven después. Cambiarlos a posteriori invalida el experimento — es el mismo sesgo
que la metodología walk-forward de `research/EDGE.md` evita in-sample.

## Contexto de la consolidación (2026-08-03)

- Unidades activas: **unit-04 tsmom** (diario) y **unit-02 onchain**. `nerv-ict` y
  `nerv-fvg` detenidos y deshabilitados (ICT: 4 meses sin un solo trade, infalsificable;
  FVG: benchmark OOS −17%, PF 0.83).
- El rewrite 4H de unit-00 queda parqueado sin desplegar.
- Estado limpio de partida: 5 filas OPEN huérfanas cerradas como MANUAL, reconciliación
  de estado al boot en tsmom, job de reconciliación horario con alerta Telegram.

## Criterio 1 — TSMOM: el paper debe replicar el backtest

**Pregunta:** ¿el forward test valida las suposiciones de fills/costes del backtest?

**Medición:** correr `research/backtest.mjs` sobre la ventana exacta del forward test
(2026-08-03 → 2027-08-03) con los params desplegados y comparar contra la curva de
equity paper (persistida en heartbeats/`unified_trades`).

**Pasa si:** el retorno neto paper queda dentro de **±8 puntos porcentuales** del
retorno del backtest en la misma ventana, Y ninguna divergencia es atribuible a bugs
de ejecución (fills, costes, estado).
**Falla si:** la divergencia excede ese margen por razones de ejecución — las
suposiciones del backtest no sobreviven al contacto con la realidad y el edge medido
no es alcanzable.

*Nota: este criterio NO exige que TSMOM gane dinero — momentum puede tener un año
plano/negativo legítimo (caveat 6 de EDGE.md). Exige que se comporte como su modelo.*

## Criterio 2 — Portafolio vs benchmark pasivo

**Pregunta:** ¿el sistema completo justifica existir frente a indexar?

**Benchmark:** BTC buy-&-hold, misma ventana, mismos costes de entrada (una compra).

**Pasa si** (ambas):
- **MaxDD del portafolio ≤ 60% del MaxDD de B&H** en la ventana (la propuesta de valor
  demostrable es reducción de riesgo), Y
- **CAGR del portafolio ≥ CAGR de B&H − 8 puntos porcentuales** (el descuento máximo
  que aceptamos pagar por esa reducción de riesgo).

**Falla si:** cualquiera de las dos no se cumple. En un año donde B&H pierde, el
portafolio debe perder sustancialmente menos (la primera condición lo captura:
0.6× el drawdown).

## Criterio 3 — Onchain: de anécdota a edge medible (checkpoint temprano)

**Fecha:** **2026-09-30** (no espera al veredicto anual).

`composite_scores` archiva desde 2026-02-19 (~6 scores/día por activo, verificado
2026-08-03 — el caveat 3 de EDGE.md que decía "no archived composite scores" está
obsoleto). Ya es posible un backtest score→retorno con la misma vara que EDGE.md.

**Pasa si:** para esa fecha existe un backtest replicable (script en `research/`) que
muestra edge positivo neto de costes del score compuesto sobre la ventana archivada.
**Falla si:** el backtest muestra que el score no predice retornos netos (el PnL live
fue suerte/beta), O nadie lo construye para esa fecha (si no vale 2 tardes de research,
no vale un VPS corriendo 24/7). En cualquiera de los dos casos: **apagar nerv-onchain**.

## Criterio 4 — Costo operativo

**Pasa si:** el mantenimiento correctivo (bugs, estado corrupto, deploys de emergencia —
no research nuevo) promedia **≤ 2 horas/mes** en los 12 meses.
**Falla si:** lo excede — el costo real del sistema es tiempo, y a ese ritmo se come
cualquier edge plausible con el capital contemplado.

## Veredictos

| Resultado | Acción |
|---|---|
| Pasan 1, 2 y 4 | Graduación a live con capital pequeño (los criterios de graduación del propio bot en `unit-04/src/index.ts` aplican además) |
| Falla 1 (ejecución) | Arreglar si es un bug puntual y extender 3 meses; si es estructural (los fills/costes reales matan el edge), apagar |
| Falla 2 (benchmark) | Apagar todo, indexar. Sin excepciones ni "un trimestre más" |
| Falla 3 (onchain) | Apagar solo nerv-onchain en septiembre; tsmom sigue su curso |
| Falla 4 (tiempo) | Apagar todo — el proyecto es más caro de lo que puede rendir |

## Registro de resultados (se añade, nunca se reescribe)

### 2026-10-08 — Criterio 3 (onchain): FALLA
Checkpoint del 2026-09-30 vencido sin backtest. Construido tarde en `research/onchain-bt.mjs`
(datos: `composite_scores` 2026-02-19→2026-10-08, 4,185 filas, Bybit 1h, costes 0.075%/lado):
IC Spearman del score a 24h = −0.05 (t −1.4); simulación |score|≥5, hold 24h = −0.27%/trade
neto (t −1.96); ningún componente con IC positivo significativo. PnL live desde 2026-08-04:
−$745 (41 trades), desde 09-11 PF 0.14.
**Acción según la tabla de veredictos: apagar nerv-onchain.** Que el backtest llegara tarde
no cambia el veredicto: el resultado es negativo, no una ausencia por omisión.

### 2026-10-08 — Lectura provisional de los Criterios 1 y 2 (sin decisión)
- Criterio 1: backtest sobre 08-03→10-08 = +2.12% vs paper +1.5% (dentro de ±8 pp).
- Criterio 2: B&H BTC +28% en la ventana (MaxDD 6.9%); tsmom MaxDD 7.8%, retorno muy inferior.
  Son 66 días de un año; no es veredicto.
- Observación NO vinculante: en un rally limpio la condición MaxDD ≤ 0.6× B&H es casi
  inalcanzable por construcción. Esto no modifica el criterio (regla de oro); queda anotado
  para interpretar el veredicto de 2027-08-03.

### 2026-12-10 — Ejecución del veredicto del Criterio 3 (onchain)
El apagado decidido el 2026-10-08 no se ejecutó hasta hoy. Entre tanto onchain siguió
operando: noviembre −$1,441 (PF 0.05); total desde 2026-08-03 −$2,449 (49 trades).
Hoy: `nerv-onchain` detenido y deshabilitado, posición SOL LONG cerrada como MANUAL
(−$289.37), `onchain` retirado del job de reconciliación.

### 2026-12-10 — Lectura provisional de los Criterios 1 y 2 (sin decisión)
- Criterio 1: backtest sobre 08-03→12-10 = +17.86% vs paper +17.9% (curvas semanales
  prácticamente idénticas).
- Criterio 2: B&H BTC −25.8% en la ventana (MaxDD 50.3%); tsmom +17.9%, MaxDD 11.2%
  (≤ 0.6 × 50.3% = 30.2%). Ambas condiciones se cumplen hoy. Son 129 días de 365 y
  dos regímenes (rally y caída); no es veredicto.
- Los criterios de graduación propios del bot (90 días, 20 rebalanceos, DD ≤ 35%) se
  cumplen desde que se desplegó hoy el fix del contador. Según la tabla de veredictos
  aplican *además* de este documento, no en su lugar: no adelantan la graduación.

### 2026-12-10 — Corrección de medición en el paper de tsmom (no cambia la estrategia)
Desde el 2026-12-10 ~23:45 UTC el paper (1) cobra/abona funding en cada liquidación
(00/08/16 UTC) con el mismo signo que `research/backtest.mjs`, que ya lo modelaba, y
(2) restaura tras un reinicio el peso real de cada posición (persistido en el heartbeat)
en vez del peso de apertura; esto último causó 7 rebalanceos fantasma desde agosto.
Parámetros y lógica de señales sin cambios. Para el Criterio 1, la curva paper anterior
a esta fecha no incluye funding; la comparación con el backtest debe tenerlo en cuenta.

### 2026-12-23 — Regla del kill switch (decidida antes de cualquier disparo)
Ni los criterios ni `backtest.mjs` contemplaban qué pasa si salta el kill switch del bot
(15% desde el pico). `research/kill-switch-bt.mjs` muestra que es muy probable: partiendo
del drawdown de hoy (9.3%), se alcanza en el 84% de las ventanas históricas de 222 días
desde 2020 y en el 100% desde 2024 (ventanas solapadas, pocos periodos independientes).

- El límite sigue en 15%. Al saltar, el bot cierra todo, espera en efectivo al siguiente
  cierre diario UTC y reanuda solo, con el pico del kill switch reiniciado.
- Criterio 1: la comparación usa `backtest.mjs forward`, que aplica la misma regla. El
  margen de ±8 pp no cambia. Se reporta también la versión sin kill switch.
- Criterio 2: el MaxDD se mide desde el pico histórico, no desde el reiniciado.
- Graduación: **se mantiene estricta**. Un solo disparo impide pasar a live, aunque pasen
  los demás criterios. Se acepta que eso es lo más probable.
- Con reanudación automática el kill switch no limita la pérdida total (MaxDD simulado
  32.3%, igual que sin él). El límite para capital real queda por decidir.
- Cada disparo se anota en este registro.

## Checkpoints intermedios (solo lectura, sin decisiones)

2026-11-03, 2027-02-03, 2027-05-03: actualizar `PERFORMANCE_REPORT.md` con los mismos
queries de siempre. Los checkpoints NO adelantan el veredicto — están para detectar
bugs operativos, no para rendirse antes o declarar victoria temprana.
