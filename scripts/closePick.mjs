#!/usr/bin/env node
// scripts/closePick.mjs
// CLI PARA GESTIÓN Y CIERRE AUDITADO DE PICKS EN EL LEDGER PERSISTENTE
// Uso:
//   node scripts/closePick.mjs --list-pending
//   node scripts/closePick.mjs --id <pick-id> --result WON|LOST|PUSH --score "2-1" --closing-odds 1.75
//   node scripts/closePick.mjs --summary

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { computePnl } from './gradeLedger.mjs';
import { computeLedgerReport, readLedgerRows } from './ledgerReport.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LEDGER_PATH = path.join(__dirname, '..', 'data', 'pick_ledger.jsonl');

// Asegurar directorio data/
const dataDir = path.dirname(LEDGER_PATH);
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

function readLedger() {
  if (!fs.existsSync(LEDGER_PATH)) return [];
  const lines = fs.readFileSync(LEDGER_PATH, 'utf-8').split('\n').filter(Boolean);
  return lines.map((l, i) => {
    try { return JSON.parse(l); }
    catch (e) { return null; }
  }).filter(Boolean);
}

function writeLedger(picks) {
  const content = picks.map(p => JSON.stringify(p)).join('\n') + '\n';
  fs.writeFileSync(LEDGER_PATH, content, 'utf-8');
}

// Resuelve la cuota de cierre al cerrar un pick (pura, testeable).
// Prioridad: (1) --closing-odds explícito; (2) el cierre YA CAPTURADO por
// captureClosingOdds.mjs (sin él, un cierre manual sin flag borraba el CLV
// capturado y lo dejaba en null); (3) null = CLV desconocido, nunca la cuota
// publicada (ese bug dejaba clvPct 0; ver gradeLedger.mjs).
export function resolveClosingOdds(pick, flagOdds) {
  const placedOdds = Number(pick?.placedOdds);
  const flag = Number.isFinite(flagOdds) && flagOdds > 1 ? flagOdds : null;
  if (flag !== null) {
    const clvPct = Number.isFinite(placedOdds) && placedOdds > 1
      ? Number((((placedOdds / flag) - 1) * 100).toFixed(2)) : null;
    return { closingOdds: flag, clvPct };
  }
  const existing = Number(pick?.closingOdds);
  if (Number.isFinite(existing) && existing > 1) {
    return { closingOdds: existing, clvPct: pick?.clvPct ?? null };
  }
  return { closingOdds: null, clvPct: null };
}

const args = process.argv.slice(2);
const isList = args.includes('--list-pending') || args.includes('--list');
const isSummary = args.includes('--summary');
const idIdx = args.indexOf('--id');
const pickId = idIdx !== -1 ? args[idIdx + 1] : null;
const resIdx = args.indexOf('--result');
const result = resIdx !== -1 ? args[resIdx + 1]?.toUpperCase() : null;
const scoreIdx = args.indexOf('--score');
const score = scoreIdx !== -1 ? args[scoreIdx + 1] : '';
const closeOddsIdx = args.indexOf('--closing-odds');
const closingOdds = closeOddsIdx !== -1 ? parseFloat(args[closeOddsIdx + 1]) : null;

const picks = readLedger();

if (isSummary) {
  const closed = readLedgerRows().filter(p => p.status === 'CLOSED');
  const wins = closed.filter(p => p.result === 'WON').length;
  const losses = closed.filter(p => p.result === 'LOST').length;
  const pushes = closed.filter(p => p.result === 'PUSH').length;
  const total = wins + losses;
  const winRate = total > 0 ? ((wins / total) * 100).toFixed(1) : '0.0';
  const { netUnits, roiPct, financialN } = computeLedgerReport(closed).overall;
  const beatClvCount = closed.filter(p => (parseFloat(p.clvPct) || 0) > 0).length;
  const withClv = closed.filter(p => p.clvPct !== null && p.clvPct !== undefined);
  const clvRate = withClv.length > 0 ? ((beatClvCount / withClv.length) * 100).toFixed(1) : null;
  const avgClv = withClv.length > 0 ? (withClv.reduce((acc, p) => acc + (parseFloat(p.clvPct) || 0), 0) / withClv.length).toFixed(2) : null;

  console.log(`\n======================================================`);
  console.log(`📊 RESUMEN AUDITADO DEL PICK LEDGER`);
  console.log(`======================================================`);
  console.log(`Picks Totales en Ledger: ${picks.length}`);
  console.log(`Picks Pendientes:        ${picks.filter(p => p.status === 'PENDING').length}`);
  console.log(`Picks Cerrados:          ${closed.length}`);
  console.log(`Aciertos / Fallos / Push: ${wins}W - ${losses}L - ${pushes}P`);
  console.log(`Hit Rate (Win %):        ${winRate}%`);
  console.log(`P&L Neto Acumulado:      ${netUnits >= 0 ? '+' : ''}${netUnits.toFixed(2)} Unidades`);
  console.log(`ROI con datos:           ${roiPct === null ? 'sin datos' : `${roiPct}%`} (${financialN}/${closed.length} cierres)`);
  console.log(`Beat Closing Line (CLV): ${clvRate === null ? 'sin datos (no hay cierres capturados)' : `${clvRate}% (Promedio CLV: ${avgClv}%)`}`);
  console.log(`======================================================\n`);
  process.exit(0);
}

if (isList) {
  const pending = picks.filter(p => p.status === 'PENDING');
  console.log(`\n📋 PICKS PENDIENTES DE CIERRE (${pending.length}):`);
  if (pending.length === 0) {
    console.log('No hay picks pendientes en el ledger.');
  } else {
    pending.forEach(p => {
      console.log(` • [${p.id}] ${p.sport} | ${p.game} -> ${p.pick} @ ${p.placedOdds} (Stake: ${p.stakeUnits}u) [${p.timestamp}]`);
    });
  }
  console.log('');
  process.exit(0);
}

if (pickId && result) {
  if (!['WON', 'LOST', 'PUSH'].includes(result)) {
    console.error('❌ Error: --result debe ser WON, LOST o PUSH.');
    process.exit(1);
  }

  const idx = picks.findIndex(p => p.id === pickId);
  if (idx === -1) {
    console.error(`❌ Error: No se encontró el pick con ID "${pickId}".`);
    process.exit(1);
  }

  const p = picks[idx];
  const placedOdds = Number(p.placedOdds);
  // Sin cuota de cierre capturada no hay CLV: null, nunca se copia la cuota
  // publicada (ese bug dejaba clvPct 0 en todos los cierres; ver gradeLedger.mjs).
  // Si captureClosingOdds.mjs ya capturó el cierre, se conserva.
  const { closingOdds: finalCloseOdds, clvPct } = resolveClosingOdds(p, closingOdds);

  // Cálculo PnL
  const pnlUnits = computePnl(result, p.placedOdds, p.stakeUnits);

  p.status = 'CLOSED';
  p.result = result;
  p.score = score || p.score || '';
  p.closingOdds = finalCloseOdds;
  p.clvPct = clvPct;
  p.pnlUnits = pnlUnits;
  p.closedAt = new Date().toISOString();

  picks[idx] = p;
  writeLedger(picks);

  console.log(`\n✅ Pick [${pickId}] CERRADO con éxito:`);
  console.log(` • Juego:       ${p.game}`);
  console.log(` • Selección:   ${p.pick}`);
  console.log(` • Marcador:    ${p.score}`);
  console.log(` • Resultado:   ${result} (${pnlUnits === null ? 'P&L sin datos' : `${pnlUnits >= 0 ? '+' : ''}${pnlUnits}u`})`);
  console.log(` • Cuota Inicial vs Cierre: ${placedOdds > 1 ? placedOdds : 'sin datos'} vs ${finalCloseOdds ?? 'sin datos'} (CLV: ${clvPct === null ? 'sin datos' : `${clvPct}%`})`);
  console.log(`\nLedger actualizado en: data/pick_ledger.jsonl\n`);
  process.exit(0);
}

console.log(`
Uso de closePick.mjs:
  node scripts/closePick.mjs --list-pending
  node scripts/closePick.mjs --id <ID> --result <WON|LOST|PUSH> [--score "2-1"] [--closing-odds 1.85]
  node scripts/closePick.mjs --summary
`);
