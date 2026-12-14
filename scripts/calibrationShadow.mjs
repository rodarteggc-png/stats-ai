// Experimento temporal sobre decisiones originales. Solo lee el registro.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { instant, priceExclusion, evidenceExclusion } from './backtest.js';
import { readLedgerRows } from './ledgerReport.mjs';
import { parsePickMarket } from '../src/utils/pickMarket.js';
import { expectedValuePct } from '../src/utils/marketMath.js';

const MIN_GAMES = 30;
const MIN_EV = 2;
const round = x => Number(x.toFixed(5));
const sigmoid = x => 1 / (1 + Math.exp(-x));
const logit = p => Math.log(p / (1 - p));

// Regresión logística con pendiente fija 1. El prior N(0, 0.5²)
// regulariza el desplazamiento hacia cero en segmentos con poca evidencia.
function fit(history) {
  let shift = 0;
  let precision;
  for (let i = 0; i < 20; i++) {
    let gradient = -4 * shift;
    precision = 4;
    for (const r of history) {
      const q = sigmoid(r.offset + shift);
      gradient += r.y - q;
      precision += q * (1 - q);
    }
    const step = gradient / precision;
    if (Math.abs(step) < 1e-9) break;
    shift += Math.max(-1, Math.min(1, step));
  }
  return { shift, se: 1 / Math.sqrt(precision) };
}

function prepare(row, strict) {
  const reason = priceExclusion(row) || (strict && evidenceExclusion(row));
  if (reason) return { reason };
  const market = parsePickMarket(row.pick, row.type, row.market);
  if (!row.sport || !row.game || market.kind === 'unknown') return { reason: 'missingSegment' };
  const start = instant(row.gameDate);
  let available = Infinity;
  let y = null;
  if (row.status === 'CLOSED') {
    if (!['WON','LOST'].includes(row.result)) return { reason: 'nonBinary' };
    available = instant(row.closedAt);
    if (!(available > start)) return { reason: 'missingSettlementTime' };
    // La corrección solo trae fecha. Esperar al fin del día más el
    // máximo desfase horario antes de usar el marcador corregido.
    if (row.resultCorrection) {
      const day = Date.parse(row.resultCorrection.verifiedOn + 'T00:00:00Z');
      if (!Number.isFinite(day)) return { reason: 'undatedCorrection' };
      available = Math.max(available, day + 36 * 3600000);
    }
    y = Number(row.result === 'WON');
  } else if (row.status !== 'PENDING') return { reason: 'invalidStatus' };
  const p = row.prob / 100;
  return {
    id: row.id, time: instant(row.timestamp), available, y, p, offset: logit(p),
    odds: row.placedOdds, game: JSON.stringify([row.sport, start, row.game.trim().toLowerCase()]),
    segment: [row.auditVersion ?? 'legacy', row.sport, market.kind].join(' / '),
  };
}

function predict(target, previous) {
  const seen = new Set();
  const history = previous.filter(r => {
    if (r.available >= target.time || r.game === target.game || seen.has(r.game)) return false;
    seen.add(r.game);
    return true;
  });
  const base = { id: target.id, segment: target.segment, trainingGames: history.length,
    publishedPct: round(100 * target.p), publishedEvPct: round(expectedValuePct(100 * target.p, target.odds)) };
  if (history.length < MIN_GAMES) return { ...base, decision: 'insufficient_history', q: null };
  const {shift, se} = fit(history);
  const q = sigmoid(target.offset + shift);
  const lower = sigmoid(target.offset + shift - 1.645 * se);
  const lowerEv = expectedValuePct(lower * 100, target.odds);
  return { ...base, q, adjustedPct: round(100 * q), lowerPct: round(100 * lower),
    adjustedEvPct: round(expectedValuePct(q * 100, target.odds)), lowerEvPct: round(lowerEv),
    decision: lowerEv >= MIN_EV ? 'paper' : 'abstain' };
}

function metrics(rows, key) {
  if (!rows.length) return null;
  const mean = fn => round(rows.reduce((sum,r) => sum + fn(r), 0) / rows.length);
  return { brier:mean(r => (r[key] - r.y) ** 2),
    logLoss:mean(r => -Math.log(Math.max(1e-15, r.y ? r[key] : 1 - r[key]))),
    gapPp:mean(r => (r[key] - r.y) * 100) };
}

function compare(rows) {
  const paper = rows.filter(r => r.decision === 'paper');
  const roi = list => list.length ? round(100 * list.reduce((s,r) => s + r.y * r.odds - 1, 0) / list.length) : null;
  return { paired:rows.length, published:metrics(rows,'p'), adjusted:metrics(rows,'q'),
    impliedWithMargin:metrics(rows,'implied'), allFlatRoiPct:roi(rows),
    paperCount:paper.length, paperFlatRoiPct:roi(paper) };
}

export function shadowReport(rows, {strict = true} = {}) {
  const excluded = {}, ids = new Set(), valid = [];
  for (const row of rows) {
    if (!row.id || ids.has(row.id)) throw new Error('ID ausente o repetido');
    ids.add(row.id);
    const item = prepare(row, strict);
    if (item.reason) excluded[item.reason] = (excluded[item.reason] || 0) + 1;
    else valid.push(item);
  }
  valid.sort((a,b) => a.time - b.time || a.id.localeCompare(b.id));
  const segments = new Map(), predictions = [], paired = [];
  for (const item of valid) {
    if (!segments.has(item.segment)) segments.set(item.segment, []);
    const group = segments.get(item.segment);
    const {q, ...prediction} = predict(item, group);
    predictions.push(prediction);
    if (item.y !== null && q !== null) paired.push({...item, q, implied:1/item.odds, decision:prediction.decision});
    group.push(item);
  }
  return { mode:strict ? 'shadow-v1' : 'diagnostic-only', minTrainingGames:MIN_GAMES, minLowerEvPct:MIN_EV,
    settled:valid.filter(r => r.y !== null).length, pending:valid.filter(r => r.y === null).length,
    total:rows.length, eligible:valid.length, distinctGames:new Set(valid.map(r=>r.game)).size,
    excluded, overall:compare(paired),
    bySegment:Object.fromEntries([...segments].map(([key,group]) => [key, {
      eligible:group.length, ...compare(paired.filter(r => r.segment === key)) }])), predictions };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = shadowReport(readLedgerRows());
  if (process.argv.includes('--summary')) delete report.predictions;
  console.log(JSON.stringify(report, null, 2));
}
