import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLedgerEntry, classifyOpportunity, gradeOfficialPick } from './alertEngine.js';
import { normalizeRealEntry } from './realImport.mjs';
import { buildPaperEntry, computePaperStats, accumulatePaperReport } from '../src/utils/paperLedger.js';
import { extractEspnSharpMarket } from '../src/services/sportsApi.js';
import { readLedgerRows } from './ledgerReport.mjs';

const historical = readLedgerRows().find(r => r.id.endsWith('-401869963') && r.pick.includes('52.5'));

test('El resultado histórico de ESPN se conserva aunque falte evidencia financiera', () => {
  assert.ok(historical);
  const match = { isCompleted: true, homeScore: 21, awayScore: 24 };
  const pick = { ...historical, stakeUnits: null };
  const result = gradeOfficialPick(pick, match);
  assert.equal(result.status, 'lost');
  assert.equal(result.netUnits, null);
  assert.equal(gradeOfficialPick(pick, { ...match, awayScore: '' }), null);
  assert.equal(gradeOfficialPick({ ...pick, pick: 'OVER' }, match), null);
});

test('Registro y espejo conservan ausencias sin inventar fechas, importes ni consenso', () => {
  for (const row of [buildLedgerEntry({}), buildPaperEntry(), normalizeRealEntry({})]) {
    for (const key of ['gameDate', 'stakeUnits', 'placedOdds', 'prob', 'rawProb', 'consensus']) {
      assert.equal(row[key], null, key);
    }
  }
  assert.equal(normalizeRealEntry({}).timestamp, null);
  assert.equal(buildLedgerEntry({ votesPassed: 0 }).consensus, '0/3');
});

test('Un marcador de cero es válido y una cuota ausente impide calcular ganancias', () => {
  const match = { isCompleted: true, homeScore: '0', awayScore: 0 };
  const pick = { pick: 'Under 2.5', stakeUnits: 1 };
  assert.equal(gradeOfficialPick(pick, match).status, 'won');
  assert.equal(gradeOfficialPick(pick, match).netUnits, null);
  assert.equal(gradeOfficialPick({ ...pick, odds: 1.93 }, match).netUnits, 0.93);
});

test('Una cuota inválida o sin apertura en ESPN no produce un precio de respaldo', () => {
  const market = extractEspnSharpMarket({ homeTeamOdds: { moneyLine: 'N/A' }, awayTeamOdds: { moneyLine: -110 } });
  assert.equal(market.hasRealML, false);
  assert.equal(market.homeOdds, null);
  assert.equal(market.awayOdds, '1.91');
  assert.equal(market.openAway, null);
});

test('El filtro requiere votos y probabilidad válidos', () => {
  const candidate = { sport: 'Fútbol', league: 'Serie A', odds: 1.91, oddsSource: 'market', evPct: 6, consensus: { votesPassed: 3 } };
  assert.equal(classifyOpportunity(candidate).vetoReason, 'prob_missing');
  assert.equal(classifyOpportunity({ ...candidate, consensus: {}, prob: '56%' }).vetoReason, 'consensus_votes');
});

test('El seguimiento excluye precios supuestos y probabilidades ausentes de las métricas', () => {
  const row = { ...buildPaperEntry({ odds: 1.90, oddsSource: 'assumed', evPct: 10 }), status: 'CLOSED', result: 'LOST' };
  assert.equal(row.placedOdds, null);
  assert.equal(row.evPct, null);
  const stats = computePaperStats([row]);
  assert.equal(stats.emitted.lost, 1);
  assert.equal(stats.emitted.roi, null);
  assert.equal(stats.brierCal, null);
  assert.equal(stats.brierRaw, null);
  assert.equal(stats.byBucket['60-70%'].n, 0);
  const report = accumulatePaperReport(null, [row, { ...row, prob: 62 }]);
  assert.equal(report.byBucket['60-70%'].n, 1);
  assert.deepEqual(report.calibrationPairs, []);
});

test('El portal conserva aciertos sin calcular ROI ni CLV con precios desconocidos', async t => {
  const { savePrediction, updatePredictionStatus, getStats, getHistory } = await import('../src/services/history.js');
  const storage = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value)
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  });
  const [home, away] = historical.game.split(' vs ');
  savePrediction({ home: { name: home }, away: { name: away } }, null, '', historical.pick);
  const [row] = getHistory();
  assert.equal(row.placedOdds, null);
  assert.equal(row.stakeUnits, null);
  updatePredictionStatus(row.id, 'lost', '21-24', 1.926);
  assert.equal(getStats().lost, 1);
  assert.equal(getStats().roi, null);
  assert.equal(getStats().kellyRoi, null);
  assert.equal(getStats().clvCount, 0);
});
