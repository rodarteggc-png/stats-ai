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
  const due = duePicks(pending, now, 90);
  const quotes = [], events = new Map();
  for (const pick of due) {
    const capture = await captureForPick(pick, fetchImpl, events, clock);
    if (capture.ok) quotes.push(capture.record);
  }
  const stored = readJsonLines(path.join(dir, 'closing_ledger.jsonl'));
  const {newRecords} = dedupeClosingRecords(quotes, stored);
  append('closing_ledger.jsonl', newRecords);
  const past = pending.filter(p => Date.parse(p.gameDate) <= now);
  const {graded, skipped} = await gradePendingPicks({inputRows: past, strict: true, fetchImpl});
  const results = graded.map(({id, pick, game, result, score}) => ({
    pickId: id, game: pick.game, gameDate: pick.gameDate, pick: pick.pick,
    result, score, eventId: game.eventId, closedAt: new Date(clock()).toISOString(),
  }));
  append('audit_results.jsonl', results);
  return {apply, added: added.length, due: due.length, captured: newRecords.length,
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
