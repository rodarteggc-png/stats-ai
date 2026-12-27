import {test} from 'node:test';
import assert from 'node:assert/strict';
import {watch,plan,agenda,checkpoints,followSchedule} from './watchdog.mjs';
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
  assert.deepEqual(checkpoints(d,now),[now+4*60000,now+21*60000]);
  assert.equal(plan(d,[run(5)],now).dispatch,true);
  d.parlays.asOf=iso(-1441);
  assert.equal(plan(d,[run(5)],now).dispatch,false);
  d.parlays.asOf=iso(-2);
  ticket.legs[0].start='?';
  assert.throws(()=>plan(d,[run(5)],now));
  const many=report(290);
  many.shadow=Array.from({length:100},(_,i)=>({start:iso(i+1)}));
  assert.equal(checkpoints(many,now).length,6);
});

test('refuerzos acotados y sin duplicar ventanas',()=>{
  assert.deepEqual(followSchedule(report(400),now),[]);
  const times=followSchedule(report(180),now);
  assert.deepEqual(times,[31,62,89].map(m=>now+m*60000));
  const busy=followSchedule(report(116),now);
  assert.ok(busy.length<=6);
  assert.ok(busy.every((t,i)=>i===0 || t-busy[i-1]>=300000));
  assert.ok(busy.includes(now+31*60000));
});
