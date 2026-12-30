// Casos unitarios aislados del historial deportivo.
import test from 'node:test';
import assert from 'node:assert/strict';
import {assessNba,reconcile,verifyNba} from '../api/_lib/nbaAvailability.js';
import {reportSlot,matchReport,officialReport} from '../api/_lib/nbaReport.js';
import {marketState} from '../src/utils/parlays.js';

const now=Date.parse('2026-12-29T19:58:38Z'),iso=ms=>new Date(ms).toISOString();
const g={sport:'nba',event:'nba-401910217',home:'Portland Trail Blazers',away:'Brooklyn Nets',
  ids:['22','17'],start:'2026-12-30T03:00Z',observedAt:iso(now)};
const player=(name,status)=>({name,status});
const out=[player('Jugador A','Out')],report={...reportSlot(now),games:[
  {date:'12/29/2026',time:'10:00',pair:'BKN@POR',teams:Object.fromEntries(['POR','BKN'].map(k=>[k,{submitted:true,players:out}]))}]};
const live={eventId:'401910217',status:'verified',contextAt:iso(now),teams:g.ids.map(id=>({id,injuryReports:out}))};
const sl=g.ids.map(()=>({observedAt:iso(now),hasInjuries:true,injuredList:out}));
const reviewed=(l=live,r=report,s=sl)=>({...g,availability:assessNba(g,l,r,s,now)});

test('Cruce ET y fecha del parte, incluido horario de verano y cambio de día UTC',()=>{
  assert.match(report.url,/2026-12-29_02_45PM.pdf$/);
  assert.match(reportSlot(Date.parse('2026-06-11T04:09:00Z')).url,/2026-06-11_12_00AM.pdf$/);
  assert.ok(matchReport(report,g));
  assert.equal(matchReport(report,{...g,start:'2026-12-30T03:15Z'}),null);
  assert.equal(matchReport(report,{...g,home:g.away,away:g.home}),null);
  assert.equal(matchReport({...report,games:[...report.games,...report.games]},g),null);
});
test('Una baja en conflicto se pausa, incluso con acentos, duplicados o titulares contradictorios',()=>{
  for (const status of ['Probable','Available','Questionable','Doubtful'])
    assert.equal(reconcile([player('Díaz',status)],[player('Diaz','Out')],[])[0].issue,'conflict');
  assert.equal(reconcile(out,out,out,['Jugador A'])[0].issue,'conflict');
  assert.equal(reconcile(out,[...out,...out],out)[0].issue,'uncertain');
  assert.equal(reconcile(null,out,out)[0].issue,'uncertain');
  assert.equal(reconcile([player('B','Questionable')],[],[])[0].issue,'uncertain');
  const espn={...live,teams:live.teams.map(t=>({...t,injuryReports:[player('Jugador A','Day-To-Day')]}))};
  assert.equal(marketState(reviewed(espn),now),'nba_conflict');
});
test('No reciclar control previo, equipos invertidos, fuentes parciales, horas vencidas ni futuras',async()=>{
  const good=reviewed();
  assert.equal(marketState(good,now),'ok');
  assert.equal(marketState({...good,ids:['17','22']},now),'nba_missing');
  assert.equal(marketState(reviewed({...live,teams:[...live.teams].reverse()}),now),'nba_missing');
  assert.equal(marketState(reviewed(live,report,null),now),'nba_missing');
  assert.equal(marketState(reviewed(live,null),now),'nba_missing');
  const r=structuredClone(report);
  r.games[0].teams.BKN.submitted=false;
  assert.equal(marketState(reviewed(live,r),now),'nba_pending');
  for (const field of ['officialAt','espnAt','sleeperAt','checkedAt'])
    for (const offset of [1,field==='officialAt'?-1800000:-900000])
      assert.equal(marketState({...good,availability:{...good.availability,[field]:iso(now+offset)}},now),'nba_stale');
  const unavailable=async()=>({ok:false,status:404});
  const [next]=await verifyNba([good],unavailable,()=>now);
  assert.equal(marketState(next,now),'nba_missing');
  assert.equal(await officialReport(async()=>new Response('html'),()=>now),null);
});
test('La ventana final exige dos quintetos únicos y lecturas de menos de cinco minutos',()=>{
  const game=reviewed(),start=Date.parse(g.start),at=start-1800000;
  const update=available=>({...available,checkedAt:iso(at),officialAt:iso(at),espnAt:iso(at),sleeperAt:iso(at)});
  assert.equal(marketState({...game,availability:update(game.availability)},at),'nba_lineup');
  const teams=live.teams.map(t=>({...t,listedStarters:[1,2,3,4,5].map(i=>t.id+'-'+i)}));
  const ready={...game,availability:update(reviewed({...live,teams}).availability)};
  assert.equal(marketState(ready,at),'nba_model');
  ready.observedAt=iso(at);
  assert.equal(marketState(ready,at),'ok');
  assert.equal(marketState(ready,at+300000),'nba_stale');
  teams[0].listedStarters[1]=teams[1].listedStarters[0];
  assert.equal(reviewed({...live,teams}).availability.startersListed,false);
  assert.equal(marketState(ready,start),'expired');
});
