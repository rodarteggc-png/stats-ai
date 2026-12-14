import test from 'node:test';
import assert from 'node:assert/strict';
import { shadowReport as evaluate } from './calibrationShadow.mjs';

// Pruebas aisladas del estimador sin atribuir procedencia real a los casos sintéticos.
const shadowReport = rows => evaluate(rows, {strict:false});

function pick(i, fields = {}) {
  const at = h => new Date(Date.UTC(2026, 0, 1 + i, h)).toISOString();
  return { id:'p'+i, sport:'Fútbol', game:'A vs B', pick:'OVER 2.5 Goles', auditVersion:2,
    timestamp:at(10), gameDate:at(11), closedAt:at(14), source:'telegram_alert',
    oddsSource:'market', placedOdds:2, prob:70, status:'CLOSED', result:i%2 ? 'WON':'LOST', ...fields };
}
const history = Array.from({length:30}, (_,i)=>pick(i));

test('la predicción no depende del resultado propio, cierres futuros ni orden de entrada', () => {
  const target = pick(31);
  const before = shadowReport([...history, pick(31,{status:'PENDING'})]);
  const after = shadowReport([target, ...history].reverse());
  assert.deepEqual(after.predictions,before.predictions);
  assert.equal(before.overall.paired,0);
  assert.equal(after.overall.paired,1);
  const last = after.predictions.at(-1);
  assert.equal(last.trainingGames,30);
  assert.ok(last.adjustedPct < 70 && last.adjustedPct > 50);
  assert.ok(last.lowerPct < last.adjustedPct);
  assert.equal(last.decision,'abstain');
  assert.equal(after.overall.impliedWithMargin.brier,0.25);
  assert.equal(after.overall.published.brier,0.09);
  assert.equal(after.overall.paperFlatRoiPct,null);
  assert.equal(after.overall.allFlatRoiPct,100);
});

test('separa mercados, versiones y deportes, agrupa partidos y respeta correcciones', () => {
  const target = pick(40);
  for (const extra of [pick(30,{closedAt:target.timestamp}), pick(30,{sport:'NBA'}),
    pick(30,{pick:'Victoria A'}), pick(30,{auditVersion:1}), pick(3,{id:'dup-event'}),
    pick(30,{resultCorrection:{verifiedOn:target.timestamp.slice(0,10)}})]) {
    const result = shadowReport([...history.slice(0,29), extra, target]);
    assert.equal(result.predictions.at(-1).trainingGames,29);
    assert.equal(result.predictions.at(-1).decision,'insufficient_history');
    assert.equal(result.overall.adjusted,null);
  }
});

test('EV conservador positivo con evidencia simulada y ROI a una unidad', () => {
  const result = shadowReport([...history.map(r=>({...r,result:'WON'})),pick(31,{result:'LOST'})]);
  const last = result.predictions.at(-1);
  assert.equal(last.decision,'paper');
  assert.ok(last.lowerEvPct >= 2 && last.lowerEvPct < last.adjustedEvPct);
  assert.equal(result.overall.paperFlatRoiPct,-100);
  assert.ok(result.overall.adjusted.logLoss > result.overall.published.logLoss);
});

test('rechaza reconstrucciones, cuotas supuestas, anulaciones y horas inválidas', () => {
  const report = shadowReport([pick(1,{source:'telegram_reconstruction'}),pick(2,{oddsSource:'assumed'}),
    pick(3,{result:'PUSH'}),pick(4,{closedAt:null}),pick(5,{timestamp:pick(5).gameDate})]);
  assert.equal(report.eligible,0);
  assert.deepEqual(report.excluded,{notOriginal:1,unverifiedOdds:1,nonBinary:1,missingSettlementTime:1,notPrematch:1});
  assert.throws(()=>shadowReport([pick(1),pick(1)]),/ID/);
});
