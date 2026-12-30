import {test} from 'node:test';
import assert from 'node:assert/strict';
import {watch,plan,agenda,follow,followSchedule} from './watchdog.mjs';
import {daily} from './watchReport.mjs';

const now=Date.parse('2026-12-21T12:00Z');
const iso=m=>new Date(now+m*60000).toISOString();
const report=m=>({shadow:[],health:{observedAt:iso(-1),precisionEvents:[{start:iso(m)}]}});
const run=(m,conclusion='success')=>({headBranch:'main',status:'completed',conclusion,createdAt:iso(-m),updatedAt:iso(-m)});
test('Intervalos adaptativos y fin de ventana al inicio',()=>{
  for(const [remaining,wait] of [[91,30],[90,15],[31,15],[30,5],[1,5],[0,30],[-5,30]]) {
    assert.equal(plan(report(remaining),[run(wait)],now).dispatch,true);
    assert.equal(plan(report(remaining),[run(wait-1)],now).dispatch,false);
  }
  const d=report(200);
  d.shadow.push({start:iso(6)});
  assert.equal(plan(d,[{...run(5),updatedAt:iso(-4)}],now).dispatch,true);
});
test('No despachar ante cola, carrera, estado desconocido o fallo de consulta',()=>{
  let calls=0;
  const opts={report:report(10),clock:()=>now,send:()=>calls++};
  for(const status of ['in_progress','queued','waiting','pending','requested']) {
    let n=0;
    watch({...opts,list:()=>++n===1?[run(20)]:[{...run(1),status}]});
  }
  for(const list of [()=>[],()=>[{}],()=>{throw Error('offline')}]) assert.throws(()=>watch({...opts,list}));
  assert.throws(()=>watch({...opts,report:{},list:()=>[run(20)]}));
  assert.equal(calls,0);
  watch({...opts,list:()=>[run(20)]});
  assert.equal(calls,1);
});
test('Tras dos reintentos se limita la recuperación a una sonda por hora',()=>{
  for(const [n,wait] of [[1,5],[2,15],[3,60],[5,60]]) {
    const failures=Array.from({length:n},(_,i)=>run(wait+i,'failure'));
    assert.equal(plan(report(10),failures,now).dispatch,true);
    assert.equal(plan(report(10),failures,now-1000).dispatch,false);
  }
});
test('Informe CDMX agrupa mercados y excluye precios y lecturas tardíos',()=>{
  const start=iso(-420);
  const row={event:'a',start,observedAt:iso(-425),window:'T10'};
  const d=daily({health:[{observedAt:iso(-450),precisionEvents:[{id:'a',start},{id:'b',start}]}],
    precision:[row,row,{...row,event:'b',observedAt:start}],prices:[{gameDate:start,capturedAt:start,closingOdds:2}],results:[]},now);
  assert.equal(d.day,'2026-12-20');
  assert.equal(d.continuity.expected,8);
  assert.equal(d.continuity.observed,1);
  assert.deepEqual(d.coverage.T10,{observed:1,absent:1});
  assert.equal(d.priorPrices,0);
});

test('vigila piernas de parlays y acota los refuerzos sin duplicar horarios',()=>{
  const d=report(400), ticket={legs:[{start:iso(29)},{start:iso(29)}]};
  d.parlays={version:'parlay-shadow-v1',asOf:iso(-2),tickets:[ticket],paused:[ticket]};
  assert.deepEqual(agenda(d,now),[now+29*60000,now+400*60000]);
  assert.deepEqual(followSchedule(d,now),[4,12,21,27,62,89,315].map(m=>now+m*60000));
  assert.equal(plan(d,[run(5)],now).dispatch,true);
  d.parlays.asOf=iso(-1441);
  assert.equal(plan(d,[run(5)],now).dispatch,false);
  d.parlays.asOf=iso(-2);
  ticket.legs[0].start='?';
  assert.throws(()=>plan(d,[run(5)],now));
});

test('fase 28 cubre inicios lejanos con un tope incluso en jornadas densas',()=>{
  assert.deepEqual(followSchedule(report(416),now),[]);
  assert.deepEqual(followSchedule(report(180),now).slice(0,3),[31,62,89].map(m=>now+m*60000));
  assert.deepEqual(followSchedule(report(415),now),[now+330*60000]);
  assert.deepEqual(followSchedule(report(270),now),[185,210,245,253,262,268].map(m=>now+m*60000));
  const many=report(290);
  many.shadow=Array.from({length:400},(_,i)=>({start:iso(i+1)}));
  const busy=followSchedule(many,now);
  assert.equal(busy.length,24);
  assert.ok(busy.every((t,i)=>t>now && t<=now+330*60000 && (i===0 || t-busy[i-1]>=300000)));
  assert.deepEqual(followSchedule(report(0),now),[]);
});

test('una solicitud fallida no cancela las posteriores ni relanza avisos caducados',async t=>{
  t.mock.method(console,'warn',()=>{});
  let current=now;
  const sent=[];
  await assert.rejects(follow([-3,5,12].map(m=>now+m*60000),{
    clock:()=>current,wait:ms=>{current+=ms;},
    notify:target=>{sent.push(target); if(sent.length===1) throw Error('offline');}
  }),/fallaron: 1/);
  assert.deepEqual(sent,[now+300000,now+720000]);
});

test('los intentos nunca aumentan la cobertura y una revisión resuelta deja de ser un hueco',()=>{
  const start=iso(-420);
  const row={event:'nba-1',start,observedAt:iso(-425),window:'T10'};
  const m={...row,checkedAt:row.observedAt,reason:'excluded',filters:['rotation','rotation']};
  const b={...m,event:'nba-2'};
  const d=daily({health:[{observedAt:iso(-450),precisionEvents:[{id:'nba-1',start},{id:'nba-2',start}]}],
    precision:[row],prices:[],results:[],misses:[m,b,{...b,reason:'not_returned',checkedAt:iso(-427)},
      {...b,checkedAt:start,reason:'no_valid_market'},{...b,window:'T90'}]},now);
  assert.equal(d.continuity.observed,1);
  assert.deepEqual(d.diagnostics,{reviewed:1,unexplained:6,reasons:{excluded:1},filters:{rotation:1}});
});
