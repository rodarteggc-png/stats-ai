// Auditoría de solo lectura. Nunca invoca rutas de Telegram, escaneo ni escritura.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {overview} from '../api/ia.js';
import {queryAnalysis} from '../api/analysis.js';
import {portfolio,guide} from '../api/_lib/aiGuide.js';
import {liveBoard} from '../api/_lib/parlayLines.js';
import {blockReason,exposure} from '../src/utils/parlays.js';
import {performanceData} from './performance.mjs';
import board from '../public/parlays.json' with {type:'json'};

const remote=process.argv.includes('--live');
async function get(url,text=false) {
  const res=await fetch(url,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(45000)});
  assert.equal(res.status,200,url);
  return text?res.text():res.json();
}
const paths=guide();
const [result,catalog,version,manual,feed]=await Promise.all(remote?
  [get(paths.overview),get(paths.analysis),get(paths.verification),get(paths.instructions,true),get(paths.parlays)]:
  [overview(performanceData()),queryAnalysis({}),null,readFileSync(new URL('../public/llms.txt',import.meta.url),'utf8'),liveBoard(board)]);
assert.equal(result.guide.version,paths.version);
assert.equal(result.approved,false);
assert.notEqual(result.state,'unavailable');
assert.ok(result.segments.length>0);
assert.ok(manual.includes(paths.overview) && manual.includes(paths.analysis) && manual.includes(paths.parlays));
assert.equal(catalog.guide.overview,paths.overview);
assert.ok(!Object.hasOwn(result.parlays,'grades'));
if (remote) {
  for (const doc of [result,catalog,feed]) assert.equal(doc.guide.revision,version.commit,'Despliegues distintos. Repetir la comprobación.');
  assert.equal(feed.guide.overview,paths.overview);
}
for (const s of result.segments) {
  assert.equal(s.approved,false);
  if (s.paired?.n) {
    assert.ok(s.paired.n<=s.all.n);
    assert.ok(s.paired.distinct+s.paired.marketCopies<=s.paired.n);
    assert.ok(['base','market','blend'].every(k=>Number.isFinite(s.paired.brier[k])));
  }
}
for (const t of feed.tickets) assert.equal(blockReason(t,feed.games,Date.now()),null);
const plan=portfolio(feed.tickets);
if (remote) assert.deepEqual(feed.portfolio,plan);
for (const r of Object.values(plan)) assert.deepEqual(exposure(feed.tickets.filter(t=>r.diverse.includes(t.id))).shared,[]);
const event=catalog.games.find(g=>g.sport==='nba')??catalog.games[0];
if (event) {
  const url=new URL(event.url);
  assert.equal(url.origin+url.pathname,paths.analysis);
  const individual=remote?await get(url):await queryAnalysis(Object.fromEntries(url.searchParams));
  assert.equal(individual.game?.event,event.event);
  if (remote) assert.equal(individual.guide.revision,version.commit);
  for (const r of individual.preV1) assert.equal(r.comparison.key,[event.sport,r.market,r.window].join('/'));
  if (event.sport==='nba' && individual.availability?.status!=='ok') {
    assert.ok(!individual.context?.tickets.length);
    assert.ok(!individual.decisions.some(d=>d.conclusion.startsWith('respaldado')));
  }
  console.log('Evento',event.event,individual.availability?.status,individual.preV1.length,'referencias');
}
console.log('Revisión',version?.commit??'local',result.state,result.scanAt,result.segments.length,'segmentos',feed.tickets.length,'boletos activos');
console.log('Cobertura',result.coverage?.day,result.coverage?.continuity);
if (process.argv.includes('--check-env')) {
  // Ejecutar exclusivamente en el entorno que se pretende comprobar.
  for (const name of ['CRON_SECRET','TELEGRAM_WEBHOOK_SECRET']) {
    const configured=Boolean(process.env[name]?.trim());
    console.log(name,configured?'configurada':'falta en este entorno');
    if (!configured) process.exitCode=1;
  }
}
