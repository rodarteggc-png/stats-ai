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
    {...row,id:'d',prob:45,result:'WON',closingCapturedAt:'2026-12-01T12:59:00Z',closingLine:2.5,closingOdds:1.8}]);
  assert.equal(result.included,2);
  assert.equal(result.flat.net,-0.1);
  assert.equal(result.kelly.net,-0.5);
  assert.equal(result.kelly.bets,1);
  assert.equal(result.clvN,1);
  assert.equal(result.avgClvPct,5.6);
  assert.throws(()=>calculateKellyStake(55,1.9,'futbol'),RangeError);
  assert.equal(runBacktest([]).flat.roiPct,null);
});
