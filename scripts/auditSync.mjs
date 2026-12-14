import { contextForPick } from './realContext.mjs';
// La vista se recompone por id. Nunca reescribe registros previos.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLedgerEntry, loadCloudLedger } from './alertEngine.js';
import { captureForPick, duePicks, dedupeClosingRecords } from './captureClosingOdds.mjs';
import { gradePendingPicks } from './gradeLedger.mjs';
import { dataDir, readJsonLines, readLedgerRows } from './ledgerReport.mjs';

export function confirmedEntries(cache, known) {
  const added = [];
  for (const [id, p] of Object.entries(cache)) {
    if (p?.auditVersion !== 2 || p.dispatchedToTelegram !== true || p.source !== 'telegram') continue;
    if (known.has(id)) continue;
    if (!id || id !== p.id || !p.game || !p.pick || !Number.isFinite(p.timestamp)
      || !Number.isFinite(Date.parse(p.gameDate)) || !(Number(p.stakeUnits) > 0)) {
      throw new Error('Alerta confirmada incompleta. Revisar antes de importar.');
    }
    const entry = buildLedgerEntry({...p, consensus:{votesPassed:p.votesPassed}}, p.stakeUnits);
    entry.timestamp = new Date(p.timestamp).toISOString();
    entry.auditVersion = 2;
    added.push(entry);
  }
  return added;
}

export async function syncAudit({ dir = dataDir, cache = {}, fetchImpl = fetch, clock = Date.now, apply = false } = {}) {
  const append = (name, records) => {
    if (!apply || !records.length) return;
    fs.appendFileSync(path.join(dir, name), records.map(r => JSON.stringify(r)).join('\n') + '\n');
  };
  const rows = readLedgerRows(dir);
  const added = confirmedEntries(cache, new Set(rows.map(r => r.id)));
  append('audit_picks.jsonl', added);
  const pending = [...rows, ...added].filter(r => r.status === 'PENDING');
  const now = clock();
  // Verificar también la primera cuota disponible tras la publicación.
  const due = duePicks(pending, now, 90);
  for (const pick of pending) {
    const age = now - Date.parse(pick.timestamp);
    if (age >= 0 && age <= 15 * 60000 && Date.parse(pick.gameDate) > now && !due.includes(pick)) due.push(pick);
  }
  const quotes = [], events = new Map(), targets = [];
  for (const pick of due) {
    const capture = await captureForPick(pick, fetchImpl, events, clock, event => targets.push({pick,event}));
    if (capture.ok) quotes.push(capture.record);
  }
  const observations = readJsonLines(path.join(dir, 'audit_prices.jsonl'));
  const first = quotes.filter(q => {
    const row = pending.find(r => r.id === q.pickId);
    const lag = Date.parse(q.capturedAt) - Date.parse(row.timestamp);
    return q.provider && q.eventId && lag >= 0 && lag <= 15 * 60000
      && !observations.some(o => o.pickId === q.pickId);
  });
  append('audit_prices.jsonl', first);
  const stored = readJsonLines(path.join(dir, 'closing_ledger.jsonl'));
  const {newRecords} = dedupeClosingRecords(quotes.filter(q => Date.parse(q.gameDate) - Date.parse(q.capturedAt) <= 90 * 60000), stored);
  append('closing_ledger.jsonl', newRecords);
  // Capturar primero todas las cuotas. Un fallo de contexto no invalida el precio.
  const contexts = [];
  for (const {pick,event} of targets) {
    const context = await contextForPick(pick,event,fetchImpl,clock).catch(()=>null);
    if (context) contexts.push(context);
  }
  append('audit_context.jsonl', contexts);
  const past = pending.filter(p => Date.parse(p.gameDate) <= now);
  const {graded, skipped} = await gradePendingPicks({inputRows: past, strict: true, fetchImpl});
  const results = graded.map(({id, pick, game, result, score}) => ({
    pickId: id, game: pick.game, gameDate: pick.gameDate, pick: pick.pick,
    result, score, eventId: game.eventId, closedAt: new Date(clock()).toISOString(),
  }));
  append('audit_results.jsonl', results);
  return {apply, observedPrices:first.length, contexts:contexts.length, added: added.length, due: due.length, captured: newRecords.length,
    missingQuote: due.length - quotes.length, graded: results.length, pendingReview: skipped.length};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let cache = {};
  if (process.env.TELEGRAM_BOT_TOKEN) {
    try { cache = await loadCloudLedger({auditOnly:true}); }
    catch {
      console.error('No se pudo sincronizar Telegram. Continúa la auditoría de filas locales.');
      process.exitCode = 1;
    }
  } else console.warn('Sin Telegram configurado. Solo se procesan filas locales.');
  console.log(await syncAudit({cache, apply:process.argv.includes('--apply')}));
}
