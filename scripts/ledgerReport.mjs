#!/usr/bin/env node
// scripts/ledgerReport.mjs
// REPORTE VERIFICADO DEL LEDGER: ROI, CLV y calibración por liga/mercado.
//
// Mejora 3 del plan 2026-11-10. Lee data/pick_ledger.jsonl (solo lectura,
// nunca lo modifica) y calcula lo que de verdad mide si el modelo gana:
//  - ROI por unidad y P&L neto (no solo % de aciertos).
//  - CLV: solo con cierres reales; si no hay datos, se dice "sin datos".
//  - Calibración: probabilidad promedio del modelo vs acierto observado,
//    por deporte, liga, mercado y cubo de probabilidad.
//  - Drawdown: caída máxima desde el pico y drawdown actual.
// Escribe el récord verificable en data/record.json y public/record.json
// (este último lo sirve Vercel en /record.json para mostrarlo en la web).
//
// Uso:
//   node scripts/ledgerReport.mjs

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { computePnl, parsePickMarket } from './gradeLedger.mjs';
import { reconcileStoredClosures } from './captureClosingOdds.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LEDGER_PATH = path.join(__dirname, '..', 'data', 'pick_ledger.jsonl');
const CLOSURES_PATH = path.join(__dirname, '..', 'data', 'pick_ledger_closures.jsonl');
const CLOSING_LEDGER_PATH = path.join(__dirname, '..', 'data', 'closing_ledger.jsonl');
const RECORD_DATA_PATH = path.join(__dirname, '..', 'data', 'record.json');
const RECORD_PUBLIC_PATH = path.join(__dirname, '..', 'public', 'record.json');

const r2 = (n) => Math.round(n * 100) / 100;

function readProbability(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const probability = Number(value);
  return Number.isFinite(probability) && probability > 0 && probability <= 100 ? probability : null;
}

function hasFinancialData(row) {
  return (typeof row.pnlUnits === 'number' || (typeof row.pnlUnits === 'string' && row.pnlUnits.trim() !== ''))
    && Number.isFinite(Number(row.pnlUnits)) && computePnl(row.result, row.placedOdds, row.stakeUnits) !== null;
}

function summarize(rows) {
  const settled = rows.filter(r => r.result === 'WON' || r.result === 'LOST');
  const wins = rows.filter(r => r.result === 'WON').length;
  const losses = rows.filter(r => r.result === 'LOST').length;
  const pushes = rows.filter(r => r.result === 'PUSH').length;
  const financialRows = rows.filter(hasFinancialData);
  const staked = financialRows.reduce((sum, row) => sum + Number(row.stakeUnits), 0);
  const net = financialRows.reduce((sum, row) => sum + Number(row.pnlUnits), 0);
  const predictions = settled.filter(row => readProbability(row.prob) !== null);
  const probs = predictions.map(row => readProbability(row.prob));
  const implied = rows.map(r => Number(r.placedOdds)).filter(odds => Number.isFinite(odds) && odds > 1).map(odds => 1 / odds);
  const avg = (arr) => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
  const hitRate = settled.length ? wins / settled.length : null;
  const avgProb = avg(probs);
  const calibrationHitRate = avg(predictions.map(row => Number(row.result === 'WON')));
  return {
    n: rows.length,
    wins, losses, pushes,
    hitRate: hitRate === null ? null : r2(hitRate * 100),
    financialN: financialRows.length,
    netUnits: r2(net),
    stakedUnits: r2(staked),
    roiPct: staked > 0 ? r2((net / staked) * 100) : null,
    calibrationN: predictions.length,
    calibrationHitRatePct: calibrationHitRate === null ? null : r2(calibrationHitRate * 100),
    avgProbPct: avgProb === null ? null : r2(avgProb),
    avgImpliedPct: avg(implied) === null ? null : r2(avg(implied) * 100),
    // Brecha de calibración: positiva = el modelo cree ganar más de lo que gana.
    calibrationGapPts: avgProb === null ? null : r2(avgProb - calibrationHitRate * 100),
  };
}

function groupBy(rows, keyFn) {
  const groups = new Map();
  for (const r of rows) {
    const key = keyFn(r) || 'Sin clasificar';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return [...groups.entries()]
    .map(([key, items]) => ({ key, ...summarize(items) }))
    .sort((a, b) => b.n - a.n);
}

export function computeLedgerReport(rows) {
  const closed = rows.filter(r => r.status === 'CLOSED');
  const pending = rows.filter(r => r.status === 'PENDING');
  const withClv = closed.filter(r => r.clvPct !== null && r.clvPct !== undefined);
  // Drawdown en orden cronológico de cierre (o de publicación si falta).
  const ordered = [...closed].sort((a, b) =>
    Date.parse(a.closedAt || a.timestamp) - Date.parse(b.closedAt || b.timestamp));
  const financialRows = ordered.filter(hasFinancialData);
  let peak = 0;
  let running = 0;
  let maxDrawdown = 0;
  for (const r of financialRows) {
    running += Number(r.pnlUnits);
    if (running > peak) peak = running;
    maxDrawdown = Math.max(maxDrawdown, peak - running);
  }
  const overall = summarize(closed);
  const marketOf = (r) => {
    const m = parsePickMarket(r.pick, r.type, r.market);
    return { btts: 'BTTS', total: 'Totales', spread: 'Spread/Hándicap', doubleChance: 'Doble oportunidad', moneyline: 'Moneyline', prop: 'Player prop', unknown: 'Sin clasificar' }[m.kind] || 'Sin clasificar';
  };
  const bucketOf = (r) => {
    const p = readProbability(r.prob);
    if (p === null) return 'Sin probabilidad';
    if (p < 50) return 'Menos de 50%';
    if (p < 60) return '50–60%';
    if (p < 70) return '60–70%';
    if (p < 80) return '70–80%';
    return '80%+';
  };
  // Visualización de aciertos/derrotas (2026-11-11): forma reciente, curva de
  // equity y rachas, en orden cronológico de cierre. Es lo que alimenta la
  // tarjeta web y lo que la IA usa para generar criterio.
  const recentForm = ordered.slice(-10).map((r) => ({
    id: r.id,
    date: (r.closedAt || r.timestamp || '').slice(0, 10),
    game: r.game,
    pick: r.pick,
    result: r.result,
    pnlUnits: hasFinancialData(r) ? r2(Number(r.pnlUnits)) : null
  }));
  let runningUnits = 0;
  const equityCurve = financialRows.map((r) => {
    runningUnits += Number(r.pnlUnits);
    return { date: (r.closedAt || r.timestamp || '').slice(0, 10), units: r2(runningUnits) };
  });
  const streaks = (() => {
    let current = { type: null, count: 0 };
    let longestWin = 0;
    let longestLoss = 0;
    let runType = null;
    let runCount = 0;
    for (const r of ordered) {
      const t = r.result === 'WON' ? 'W' : r.result === 'LOST' ? 'L' : null;
      if (!t) { runType = null; runCount = 0; continue; }
      if (t === runType) runCount++;
      else { runType = t; runCount = 1; }
      if (t === 'W') longestWin = Math.max(longestWin, runCount);
      else longestLoss = Math.max(longestLoss, runCount);
    }
    if (runType) current = { type: runType, count: runCount };
    return { current, longestWin, longestLoss };
  })();
  return {
    generatedAt: new Date().toISOString(),
    source: `Registro histórico y auditoría automática (${rows.length} picks publicados por Telegram, calificados con marcador final ESPN)`,
    totalPicks: rows.length,
    closed: closed.length,
    pending: pending.length,
    pendingIds: pending.map(r => r.id),
    resultCorrections: closed.flatMap(row => row.resultCorrection ? [{ pickId: row.id, ...row.resultCorrection }] : []),
    overall,
    clv: withClv.length
      ? {
        n: withClv.length,
        beatRatePct: r2((withClv.filter(r => Number(r.clvPct) > 0).length / withClv.length) * 100),
        avgClvPct: r2(withClv.reduce((a, r) => a + Number(r.clvPct), 0) / withClv.length),
      }
      : { n: 0, beatRatePct: null, avgClvPct: null, note: 'Sin datos: no hay cuotas de cierre capturadas. El CLV requiere correr scripts/captureClosingOdds.mjs (ESPN/DraftKings, gratis) poco antes del inicio de cada partido.' },
    drawdown: {
      maxDrawdownUnits: r2(maxDrawdown),
      currentDrawdownUnits: r2(peak - running),
      peakUnits: r2(peak),
    },
    recentForm,
    equityCurve,
    streaks,
    bySport: groupBy(closed, r => r.sport),
    byLeague: groupBy(closed, r => r.league),
    byMarket: groupBy(closed, marketOf),
    byProbBucket: groupBy(closed, bucketOf),
    warnings: [
      ...(closed.length < 100 ? [`Muestra insuficiente: ${closed.length} picks cerrados. Con menos de ~100 picks no se puede concluir que el modelo tenga edge; el ROI observado puede ser varianza.`] : []),
      ...(overall.financialN < closed.length ? [`Cobertura financiera: ${overall.financialN} de ${closed.length} cierres tienen cuota, stake y P&L válidos. El ROI y la curva solo cubren esa muestra.`] : []),
      ...(overall.roiPct !== null && overall.roiPct < 0 ? ['ROI negativo en la muestra con datos financieros. No usar el backtest de 83.9% como argumento comercial.'] : []),
      ...(overall.calibrationGapPts !== null && overall.calibrationGapPts > 5 ? [`El modelo sobreestima en ${overall.calibrationN} picks con pronóstico registrado: probabilidad promedio ${overall.avgProbPct}% vs acierto ${overall.calibrationHitRatePct}%. Revisar calibración antes de subir stakes.`] : []),
    ],
  };
}

export function applyVerifiedResultCorrections(rows, closures) {
  const byId = new Map(rows.map(row => [row.id, row]));
  for (const correction of closures) {
    if (correction.kind !== 'verified-result-correction') continue;
    const row = byId.get(correction.pickId);
    if (row?.status !== 'CLOSED' || row.score !== correction.previousScore || row.result !== correction.previousResult) continue;
    if (!/^\d+-\d+$/.test(correction.score) || !['WON', 'LOST', 'PUSH', 'VOID'].includes(correction.result) || !correction.evidenceUrl) continue;
    const { score, result } = correction;
    byId.set(row.id, {
      ...row,
      score,
      result,
      pnlUnits: result === row.result ? row.pnlUnits : computePnl(result, row.placedOdds, row.stakeUnits),
      resultCorrection: { ...correction },
    });
  }
  return rows.map(row => byId.get(row.id));
}

export const dataDir = path.dirname(LEDGER_PATH);

export function readJsonLines(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf-8').split('\n').filter(Boolean).map(JSON.parse) : [];
}

export function readLedgerRows(dir = dataDir) {
  const read = name => readJsonLines(path.join(dir, name));
  const rows = new Map();
  for (const entry of [...read('audit_picks.jsonl'), ...read(path.basename(LEDGER_PATH))]) {
    // La fila histórica tiene prioridad cuando se importó también el espejo.
    rows.set(entry.id, entry);
  }
  for (const quote of read('audit_prices.jsonl')) {
    const row = rows.get(quote.pickId);
    if (row && !row.priceObservation) row.priceObservation = quote;
  }
  for (const event of read('audit_results.jsonl')) {
    const row = rows.get(event.pickId);
    if (row?.status !== 'PENDING' || row.pick !== event.pick || row.game !== event.game
      || Date.parse(row.gameDate) !== Date.parse(event.gameDate)) continue;
    rows.set(row.id, { ...row, status: 'CLOSED', result: event.result, score: event.score,
      resultEventId: event.eventId, closedAt: event.closedAt, closedBy: 'ESPN ' + event.eventId,
      pnlUnits: computePnl(event.result, row.placedOdds, row.stakeUnits) });
  }
  const corrected = applyVerifiedResultCorrections([...rows.values()], read(path.basename(CLOSURES_PATH)));
  return reconcileStoredClosures(corrected, read(path.basename(CLOSING_LEDGER_PATH))).rows;
}

function printReport(report) {
  const o = report.overall;
  console.log(`\n======================================================`);
  console.log(`📊 RÉCORD VERIFICADO DEL LEDGER (${report.closed} cerrados, ${report.pending} pendientes)`);
  console.log(`======================================================`);
  console.log(`Aciertos: ${o.wins}W - ${o.losses}L - ${o.pushes}P | Hit rate: ${o.hitRate}%`);
  console.log(`P&L neto: ${o.netUnits >= 0 ? '+' : ''}${o.netUnits}u | Apostado: ${o.stakedUnits}u | ROI: ${o.roiPct}%`);
  console.log(`Prob. modelo prom.: ${o.avgProbPct}% | Implícita prom.: ${o.avgImpliedPct}% | Brecha calibración: ${o.calibrationGapPts} pts`);
  console.log(`CLV: ${report.clv.n === 0 ? 'sin datos' : `${report.clv.beatRatePct}% lo superan (prom. ${report.clv.avgClvPct}%)`}`);
  console.log(`Drawdown máx.: ${report.drawdown.maxDrawdownUnits}u | Actual: ${report.drawdown.currentDrawdownUnits}u`);
  if (report.recentForm && report.recentForm.length) {
    console.log(`\nForma reciente (últimos ${report.recentForm.length}): ${report.recentForm.map((r) => r.result === 'WON' ? 'W' : r.result === 'LOST' ? 'L' : 'P').join(' ')}`);
    console.log(`Racha actual: ${report.streaks.current.type ? `${report.streaks.current.count}x ${report.streaks.current.type === 'W' ? 'ganadas' : 'perdidas'}` : 'sin racha'} | Más larga ganada: ${report.streaks.longestWin} | Más larga perdida: ${report.streaks.longestLoss}`);
  }
  console.log(`\nPor mercado:`);
  for (const g of report.byMarket) console.log(` • ${g.key}: ${g.n} picks, ${g.wins}W-${g.losses}L, ROI ${g.roiPct}%`);
  console.log(`\nPor cubo de probabilidad (modelo vs real):`);
  for (const g of report.byProbBucket) console.log(` • ${g.key}: ${g.n} picks, acierto ${g.hitRate}% (esperado ~${g.avgProbPct}%), ROI ${g.roiPct}%`);
  console.log(`\nPor deporte:`);
  for (const g of report.bySport) console.log(` • ${g.key}: ${g.n} picks, ${g.wins}W-${g.losses}L, ROI ${g.roiPct}%`);
  if (report.warnings.length) {
    console.log(`\n⚠️ Advertencias:`);
    for (const w of report.warnings) console.log(` • ${w}`);
  }
  console.log(`======================================================\n`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const rows = readLedgerRows();
  const report = computeLedgerReport(rows);
  fs.writeFileSync(RECORD_DATA_PATH, JSON.stringify(report, null, 2) + '\n', 'utf-8');
  fs.mkdirSync(path.dirname(RECORD_PUBLIC_PATH), { recursive: true });
  fs.writeFileSync(RECORD_PUBLIC_PATH, JSON.stringify(report, null, 2) + '\n', 'utf-8');
  printReport(report);
  console.log(`Récord guardado en data/record.json y public/record.json (Vercel lo sirve en /record.json).\n`);
}
