import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyOpportunity } from './alertEngine.js';
import { gradePick, parsePickMarket } from './gradeLedger.mjs';
import { calculateKellyStake } from '../src/utils/kelly.js';
import { runBacktest } from './backtest.js';

test('AH se pausa independientemente del formato y se califica con el mismo lado', () => {
  const base = { sport:'Fútbol', league:'Serie A', odds:1.91, prob:'56%', evPct:6.96,
    oddsSource:'market', consensus:{votesPassed:3} };
  for (const pick of ['Napoli -1.5 (Gana por 2+ goles)', 'Napoli -1.5 (Cubre Línea)', 'Napoli −1.5']) {
    const type = '⚡ HÁNDICAP ASIÁTICO (-1.5)';
    assert.equal(classifyOpportunity({...base, pick, type}).vetoReason, 'spread_paused');
    const market = parsePickMarket(pick, type);
    assert.equal(gradePick(market, 'Napoli', 'Lecce', 2, 0), 'WON');
    assert.equal(gradePick(market, 'Napoli', 'Lecce', 2, 1), 'LOST');
  }
  assert.equal(classifyOpportunity({...base,pick:'Napoli',market:'asian_handicap'}).vetoReason,'spread_paused');
  assert.equal(parsePickMarket('Napoli o Empate (1X)', 'HÁNDICAP PROTEGIDO').kind, 'doubleChance');
  assert.equal(gradePick(parsePickMarket('Napoli -1.25', 'spread'), 'Napoli','Lecce',2,1), null);
});

const row = { id:'a', status:'CLOSED', result:'LOST', source:'telegram_alert', oddsSource:'market',
  timestamp:'2026-12-01T12:00:00Z', gameDate:'2026-12-01T13:00:00Z', pick:'OVER 2.5 Goles',
  prob:55, placedOdds:1.9, line:2.5 };
test('replay sin cuotas asumidas ni fuga temporal, Kelly numérico y CLV independiente', () => {
  const result = runBacktest([row,{...row,id:'b',oddsSource:'assumed'}, {...row,id:'c',timestamp:row.gameDate},
    {...row,id:'d',prob:45,result:'WON',closingCapturedAt:'2026-12-01T12:59:00Z',closingLine:2.5,closingOdds:1.8}], {strict:false});
  assert.equal(result.included,2);
  assert.equal(result.flat.net,-0.1);
  assert.equal(result.kelly.net,-0.5);
  assert.equal(result.kelly.bets,1);
  assert.equal(result.clvN,1);
  assert.equal(result.avgClvPct,5.6);
  assert.throws(()=>calculateKellyStake(55,1.9,'futbol'),RangeError);
  assert.equal(runBacktest([]).flat.roiPct,null);
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncAudit } from './auditSync.mjs';
import { readLedgerRows } from './ledgerReport.mjs';
import { reconcileStoredClosures, dedupeClosingRecords } from './captureClosingOdds.mjs';

test('auditoría automática de publicación, cierre, liquidación e idempotencia sin modificar el histórico', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stats-audit-'));
  t.after(() => fs.rmSync(dir, {recursive:true,force:true}));
  const ledger = path.join(dir, 'pick_ledger.jsonl');
  const original = JSON.stringify({...row, id:'historical', game:'X vs Y'}) + '\n';
  fs.writeFileSync(ledger, original);
  const start = Date.parse(row.gameDate);
  let now = start - 3300000;
  const alert = {...row, game:'Indiana Pacers vs Washington Wizards', pick:'UNDER 225.5 Pts',
    timestamp:Date.parse(row.timestamp), odds:1.91, oddsSource:'espn', oddsProvider:'DraftKings', stakeUnits:1, sport:'Baloncesto', league:'NBA',
    auditVersion:2, source:'telegram', dispatchedToTelegram:true};
  const cache = { a:alert, dry:{...alert,id:'dry',auditVersion:null}, paper:{...alert,id:'paper',source:'paper'} };
  const fetchImpl = async () => Response.json({events:[{id:'123',date:row.gameDate,competitions:[{
    status:{type:{state:now < start ? 'pre' : 'post',completed:now > start}},
    competitors:[{homeAway:'home',team:{displayName:'Indiana Pacers'},score:'100'},
      {homeAway:'away',team:{displayName:'Washington Wizards'},score:'102'}],
    odds:[{provider:{name:'DraftKings'}, total:{under:{close:{line:'u225.5',odds:'-110'}},
      over:{close:{line:'o225.5',odds:'-110'}}}}],
  }]}]});
  const opts = {dir,cache,fetchImpl,clock:()=>now,apply:true};
  await syncAudit({...opts,apply:false});
  assert.equal(fs.readdirSync(dir).length,1);
  const first = await syncAudit(opts);
  assert.equal(first.added,1);
  assert.equal(first.captured,1);
  assert.equal((await syncAudit(opts)).captured,0);
  now = start + 10800000;
  assert.equal((await syncAudit(opts)).graded,1);
  assert.equal((await syncAudit(opts)).graded,0);
  const rows = readLedgerRows(dir);
  assert.equal(rows.length,2);
  const pick = rows.find(r=>r.id === 'a');
  assert.equal(pick.result,'WON');
  assert.equal(pick.pnlUnits,0.91);
  assert.equal(pick.closingOdds,1+100/110);
  assert.equal(pick.clvPct,0);
  assert.equal(runBacktest([pick]).included,1);
  assert.equal(runBacktest([{...pick, placedOdds:2}]).included,0);
  assert.equal(runBacktest([{...pick, resultEventId:'otro'}]).included,0);
  assert.equal(runBacktest([{...pick,priceObservation:null}]).included,0);
  assert.equal(fs.readFileSync(ledger,'utf8'),original);
});

test('el último precio válido reemplaza al provisional incluso si regresa al precio inicial', () => {
  const pick = {...row,game:'A vs B',closingSource:'espn_draftkings',closingOdds:1.8,
    closingCapturedAt:'2026-12-01T12:10:00Z'};
  const quote = { ...pick,pickId:'a',source:'espn_draftkings',closingLine:2.5,
    capturedAt:'2026-12-01T12:20:00Z',closingOdds:1.8 };
  const moved = {...quote,capturedAt:'2026-12-01T12:30:00Z',closingOdds:2};
  const last = {...quote,capturedAt:'2026-12-01T12:59:00Z'};
  assert.equal(dedupeClosingRecords([last],[quote,moved]).newRecords.length,1);
  const late = {...moved,capturedAt:row.gameDate};
  const wrong = {...moved,pick:'UNDER 2.5 Goles',capturedAt:'2026-12-01T12:59:59Z'};
  const [result] = reconcileStoredClosures([pick],[quote,moved,last,late,wrong]).rows;
  assert.equal(result.closingCapturedAt,last.capturedAt);
  assert.equal(result.clvPct,5.6);
  assert.equal(reconcileStoredClosures([pick],[{...moved,closingLine:3.5}]).rows[0].clvPct,null);
});

test('la liquidación automática no toma un partido vecino ni un partido sin finalizar', async () => {
  const { gradePendingPicks } = await import('./gradeLedger.mjs');
  const pick = {...row, status:'PENDING', game:'Indiana Pacers vs Washington Wizards', sport:'Baloncesto', league:'NBA'};
  const event = (id,date,completed) => ({id,date,competitions:[{
    status:{type:{state:'post',completed}},
    competitors:[{homeAway:'home',team:{displayName:'Indiana Pacers'},score:'100'},
      {homeAway:'away',team:{displayName:'Washington Wizards'},score:'102'}],
  }]});
  const events = [event('other','2026-11-30T13:00:00Z',true),event('live',row.gameDate,false)];
  const {graded,skipped} = await gradePendingPicks({inputRows:[pick],strict:true,fetchImpl:async()=>Response.json({events})});
  assert.equal(graded.length,0);
  assert.equal(skipped.length,1);
});

test('el horario no confirma titulares y el prop sin XI queda vetado', async () => {
  const {getMatchLineupStatus} = await import('../src/services/sportsApi.js');
  const soon = new Date(Date.now()+600000).toISOString();
  for (const sport of ['futbol','mlb','nfl','ncaaf']) {
    assert.equal(getMatchLineupStatus(soon,sport).confirmed,false);
  }
  const verdict = classifyOpportunity({propMeta:{market:'player_shots_on_target'}});
  assert.equal(verdict.vetoReason,'lineup_unverified');
});

test('rechaza eventos ausentes y tablas futuras', async () => {
  const {observeContext, recentGames} = await import('./realContext.mjs');
  const {isTeamXgStale} = await import('../src/services/teamXgTable.js');
  assert.equal(await observeContext(null,null),null);
  assert.equal(recentGames(null,null,Date.now()),null);
  assert.equal(isTeamXgStale({generatedAtUtc:new Date(Date.now()+86400000).toISOString()}),true);
});
