// Solo lectura. No emite predicciones ni altera el historial de capturas.
import assert from 'node:assert/strict';
import {performanceData} from './performance.mjs';
import {espnJson} from './captureClosingOdds.mjs';
import {boxRows,volumeRows} from '../api/_lib/players.js';

const {analysis,shadow}=performanceData();
const {history,audit}=analysis;
const totals=rows=>Object.fromEntries(['total','settled','won','comparable','positiveLost','negativeWon',
  'unpublished','pendingOrExcluded'].map(k=>[k,rows.reduce((n,g)=>n+g[k],0)]));
assert.equal(totals(audit).total,shadow.length);
for (const g of audit) {
  assert.equal(g.settled+g.pendingOrExcluded,g.total);
  assert.ok(g.unpublished<=g.pendingOrExcluded && g.won<=g.settled && g.comparable<=g.settled);
  assert.equal(Number.isFinite(g.meanClv),g.comparable>0);
  assert.ok(g.positiveLost+g.negativeWon+g.flat<=g.comparable);
}
console.log('Corte',analysis.at);
console.table({todas:totals(audit),aprobadas:totals(audit.filter(g=>g.segment.endsWith('/approved'))),
  descartadas:totals(audit.filter(g=>g.segment.endsWith('/rejected')))});
console.log('Historial pre-v1 por segmento. Menor Brier implica menor error en esa muestra.');
console.table(history.groups.map(g=>({segment:g.key,events:g.events,dates:g.comparisons.base.dates,
  base:g.brier.base,market:g.brier.marketProbability,delta:g.comparisons.base.delta})));
console.log('Comparaciones prospectivas',history.lab.version,history.lab.groups.length);
for (const g of history.lab.groups) {
  for (const m of g.models) {
    assert.ok(m.n<=g.events);
    for (const score of [m.brier,m.base,m.market]) {
      if (m.n===0) assert.equal(score,null);
      else assert.ok(Number.isFinite(score) && score>=0 && score<=1);
    }
  }
  console.log(g.segment,g.events,'eventos',g.excluded,'excluidos');
  console.table(g.models);
}

const historical=[
  ['football','soccer/eng.1','401878738'],
  ['nba','basketball/nba','401910091'],
  ['nfl','football/nfl','401873137'],
  ['ncaaf','football/college-football','401858313'],
  ['mlb','baseball/mlb','401816019']
];
for (const [sport,path,id] of historical) {
  const data=await espnJson('https://site.api.espn.com/apis/site/v2/sports/'+path+'/summary?event='+id);
  const game=data.header.competitions[0];
  const counts=game.competitors.map(t=>{
    const opponent=game.competitors.find(other=>other.team.id!==t.team.id);
    const ref={id,date:game.date,opponentId:opponent.team.id,home:t.homeAway==='home',
      scored:Number(t.score),conceded:Number(opponent.score)};
    const read=g=>sport==='nba'?boxRows(data,t.team.id,g):volumeRows(data,t.team.id,g,sport);
    const players=read(ref);
    assert.ok(players?.length>0,'Sin jugadores verificables en '+id+' para '+t.team.id);
    assert.equal(read({...ref,scored:ref.scored+1}),null);
    return players.length;
  });
  assert.equal(counts.length,2);
  console.log('Acta histórica ESPN',sport,id,game.date,counts);
}
