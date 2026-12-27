import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerLab} from './prospectiveLab.mjs';
import {specialistReport} from './specialists.mjs';

const at='2026-12-25T11:00Z',now=Date.parse(at),key='nba/spread/first';
const sample=()=>({sport:'nba',market:'spread',window:'first',observedAt:at,start:'2026-12-25T15:00Z',
  event:'nba-new',base:0.8,marketProbability:0.5,prices:[-110,-110]});
const past=Array.from({length:50},(_,i)=>({key,event:'nba-'+i,knownAt:now-86400000,
  day:'2026-12-1'+i%7,base:0.8,marketProbability:0.5,outcome:i%2}));
const fit=history=>registerLab([sample()],history)[0].specialist;

test('especialista excluye resultados futuros, el propio partido y otros segmentos',()=>{
  const model=fit([...past.slice(1),{...past[0],knownAt:now},{...past[0],event:'nba-new'},
    {...past[0],key:'nfl/spread/first'},{...past[0],key:'nba/total/first'},{...past[0],key:'nba/spread/T90'}]);
  assert.equal(model.n,49);
  assert.equal(model.p,null);
  assert.equal(fit(past.map(h=>({...h,day:past[0].day}))).p,null);
  assert.equal(fit([...past,past[0]]),undefined);
});
test('recalibra sin alterar la base, sin reescribir ni promover',()=>{
  const [r]=registerLab([sample()],past);
  assert.ok(r.specialist.p<0.8 && r.specialist.p>0.5);
  assert.equal(r.specialist.approved,false);
  assert.equal(r.base,0.8);
  const saved=JSON.stringify(r);
  registerLab([r],[]);
  assert.equal(JSON.stringify(r),saved);
});
test('comparación prospectiva sobre pares idénticos, sin reconstrucción',()=>{
  const specialist=fit(past),pair={...past[0],at,specialist,outcome:1};
  const [g]=specialistReport([pair,past[1],{...pair,specialist:fit([])},
    {...pair,specialist:{...specialist,latest:at}},{...pair,specialist:{...specialist,p:0.9}}]).groups;
  assert.equal(g.registered,4);
  assert.equal(g.n,1);
  assert.equal(g.abstained,1);
  assert.equal(g.excluded,2);
  assert.equal(g.base,0.04);
  assert.equal(g.market,0.25);
  assert.equal(specialistReport([past[1]]).groups[0].brier,null);
});
