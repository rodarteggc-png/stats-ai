import {sameEvent,samePrice,sameBook} from '../src/utils/espnEvidence.js';
// Replay reproducible de decisiones publicadas. Nunca consulta datos actuales.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLedgerRows } from './ledgerReport.mjs';
import { calculateKellyStake } from '../src/utils/kelly.js';
import { clvPct } from './captureClosingOdds.mjs';

export const instant = value => typeof value === 'string' && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
const round = n => Number(n.toFixed(4));

export function priceExclusion(row) {
  if (row.source !== 'telegram_alert') return 'notOriginal';
  return quoteExclusion(row);
}

export function quoteExclusion(row) {
  if (!(instant(row.timestamp) < instant(row.gameDate))) return 'notPrematch';
  if (!['market', 'espn', 'propline'].includes(row.oddsSource)) return 'unverifiedOdds';
  if (!(Number.isFinite(row.placedOdds) && row.placedOdds > 1)) return 'invalidOdds';
  if (!(Number.isFinite(row.prob) && row.prob > 0 && row.prob < 100)) return 'invalidProbability';
  return null;
}

// El precio debe reaparecer en la primera observación independiente.
// Esto corrobora disponibilidad posterior, no ejecución de una apuesta.
export function evidenceExclusion(row) {
  const q = row.priceObservation;
  if (!q || !q.eventId || q.source !== 'espn_draftkings' || row.oddsSource !== 'espn'
    || !sameBook(row.oddsProvider,'DraftKings') || !sameBook(q.provider,'DraftKings')
    || (Object.hasOwn(row,'espnPrice') && (!row.espnPrice || q.closingAmerican==null && !q.lineMoved))) return 'missingPriceEvidence';
  const lag = instant(q.capturedAt) - instant(row.timestamp);
  if (!(lag >= 0 && lag <= 900000 && instant(q.capturedAt) < instant(row.gameDate))) return 'invalidPriceTime';
  if (!sameEvent(row,q) || instant(q.observedKickoff) !== instant(row.gameDate)
    || q.pickId !== row.id || q.pick !== row.pick || q.game !== row.game
    || instant(q.gameDate) !== instant(row.gameDate) || q.lineMoved
    || (row.line != null && q.closingLine !== row.line)
    || !samePrice(row,q)) return 'differentQuote';
  if (row.status === 'CLOSED' && q.eventId !== row.resultEventId) return 'unverifiedResult';
  return null;
}

function performance(picks, stake) {
  let invested = 0, net = 0, bets = 0;
  for (const pick of picks) {
    const units = stake(pick);
    if (units <= 0) continue;
    bets++;
    invested += units;
    if (pick.result === 'WON') net += units * (pick.odds - 1);
    if (pick.result === 'LOST') net -= units;
  }
  return { bets, invested: round(invested), net: round(net), roiPct: invested ? round(100 * net / invested) : null };
}

export function runBacktest(rows = readLedgerRows(), {strict = true} = {}) {
  const ids = new Set(), excluded = {}, picks = [];
  for (const row of rows) {
    if (!row.id || ids.has(row.id)) throw new Error('Identificador ausente o duplicado');
    ids.add(row.id);
    const reason = row.status === 'CLOSED' && ['WON', 'LOST', 'PUSH'].includes(row.result)
      ? priceExclusion(row) || (strict && evidenceExclusion(row)) : 'unsettled';
    if (reason) {
      excluded[reason] = (excluded[reason] || 0) + 1;
      continue;
    }
    const captured = instant(row.closingCapturedAt);
    const comparable = captured >= instant(row.timestamp) && captured < instant(row.gameDate)
      && Number.isFinite(row.closingOdds) && (row.line == null || row.line === row.closingLine);
    // Escenario uniforme de Kelly 1/10, independiente del stake histórico.
    const { rawUnits } = calculateKellyStake(row.prob, row.placedOdds, 0.10, 2);
    picks.push({ id: row.id, pick: row.pick, timestamp: row.timestamp, prob: row.prob, odds: row.placedOdds,
      result: row.result, stake: rawUnits, clv: comparable ? clvPct(row.placedOdds, row.closingOdds) : null });
  }
  picks.sort((a,b) => instant(a.timestamp) - instant(b.timestamp));
  const decided = picks.filter(p => p.result !== 'PUSH');
  const withClv = picks.filter(p => p.clv !== null);
  const mean = (items, fn) => items.length ? round(items.reduce((sum,p) => sum + fn(p), 0) / items.length) : null;
  return {
    mode: strict ? 'corroborated' : 'diagnostic-only', totalRows: rows.length, included: picks.length, excluded,
    wins: decided.filter(p => p.result === 'WON').length, losses: decided.filter(p => p.result === 'LOST').length,
    pushes: picks.length - decided.length, winRatePct: mean(decided, p => p.result === 'WON' ? 100 : 0),
    brier: mean(decided, p => (p.prob / 100 - Number(p.result === 'WON')) ** 2),
    flat: performance(picks, () => 1), kelly: performance(picks, p => p.stake),
    clvN: withClv.length, avgClvPct: mean(withClv, p => p.clv), picks,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(runBacktest(), null, 2));
}
