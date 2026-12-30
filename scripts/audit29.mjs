// Solo lectura. Una fila por evento, mercado y ventana. Sin atribuir información posterior.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {precisionReport} from './precisionReport.mjs';
import {exposure,when} from '../src/utils/parlays.js';
import {performance} from './parlayEngine.mjs';

function read(file,key='id') {
  const text=readFileSync(new URL('../data/'+file+'.jsonl',import.meta.url),'utf8').trim();
  const rows=text?text.split(/\r?\n/).map(line=>JSON.parse(line)):[];
  if (key) {
    assert.ok(rows.every(r=>r[key]),file+' sin '+key);
    assert.equal(new Set(rows.map(r=>r[key])).size,rows.length,file+' duplicado');
  }
  return rows;
}
const tickets=read('parlay_ledger'),receipts=read('parlay_publications'),results=read('parlay_results');
const byId=new Map(tickets.map(t=>[t.id,t]));
const byResult=new Map(results.map(r=>[r.id,r]));
const publication=new Map(receipts.map(r=>[r.id,when(r.publishedBy)]));
for (const p of receipts) {
  const t=byId.get(p.id),at=publication.get(p.id);
  assert.ok(t && when(t.createdAt)<=at && t.legs.every(l=>when(l.observedAt)<=at && at<when(l.start)),p.id);
}
for (const r of results) {
  const t=byId.get(r.id);
  assert.ok(t && publication.has(r.id) && t.legs.length===r.outcomes.length,r.id);
  assert.ok(r.outcomes.every((o,i)=>o.event===t.legs[i].event && typeof o.won==='boolean' &&
    when(o.observedAt)>when(t.legs[i].start)),r.id);
  assert.equal(r.won,r.outcomes.every(o=>o.won),r.id);
}
const settled=tickets.filter(t=>byResult.has(t.id));
const bySize=Object.fromEntries(Object.entries(Object.groupBy(settled,t=>t.legs.length)).map(([k,rows])=>{
  const {settled,wins,missedOne}=performance(rows,results,receipts).total;
  return [k,{settled,wins,missedOne}];
}));
const {games,total,unique}=exposure(settled);
const rows=read('shadow_precision');
const pairs=[];
const summary=precisionReport(rows,read('shadow_precision_results',null),read('shadow_publications',null),p=>pairs.push(p));
const nba=pairs.filter(p=>p.sport==='nba' && p.key.endsWith('/first'));
const mean=(rows,fn)=>rows.length?rows.reduce((s,r)=>s+fn(r),0)/rows.length:null;
const brier=(rows,key)=>mean(rows,r=>(r[key]-r.outcome)**2);
const hit=(rows,k)=>rows.filter(r=>r[k]!==0.5 && Number(r[k]>0.5)===r.outcome).length;
function score(group) {
  if (!group.length) return {n:0};
  const dates=new Set(group.map(r=>r.day));
  const delta=[...dates].flatMap(day=>{
    const other=group.filter(r=>r.day!==day);
    return other.length?[brier(other,'base')-brier(other,'marketProbability')]:[];
  });
  return {n:group.length,dates:dates.size,base:brier(group,'base'),market:brier(group,'marketProbability'),
    leaveOneDayOut:delta.length?[Math.min(...delta),Math.max(...delta)]:null};
}
const ml=nba.filter(p=>p.key==='nba/moneyline/first');
const contested=ml.filter(p=>(p.base-.5)*(p.marketProbability-.5)<0);
const high=ml.filter(p=>Math.max(p.base,1-p.base)>=.70);
const nbaRows=rows.filter(r=>r.sport==='nba' && r.market==='moneyline');
const checks=new Map(nbaRows.map(r=>[r.id,r.evidence?.nbaAvailability?.status??'unmeasured']));
const availability=Object.fromEntries(Object.entries(Object.groupBy(nbaRows,r=>r.window)).map(([window,group])=>{
  const counts=Object.entries(Object.groupBy(group,r=>checks.get(r.id))).map(([k,v])=>[k,v.length]);
  return [window,Object.fromEntries(counts)];
}));
const groups=Object.groupBy(nba,p=>p.key);
const byStatus=Object.groupBy(ml,p=>checks.get(['pre-v1',p.event,p.inputs.start,'moneyline','first'].join('|')));
console.log(JSON.stringify({
  parlays:{...performance(tickets,results,receipts).total,bySize,dates:new Set(settled.map(t=>t.date)).size,games,total,unique},
  precision:{rows:rows.length,pairs:pairs.length,excluded:summary.excluded},
  nba:{first:Object.fromEntries(Object.entries(groups).map(([k,g])=>[k,score(g)])),
    moneyline:{modelWins:hit(ml,'base'),marketWins:hit(ml,'marketProbability'),
      tiedModel:ml.filter(p=>p.base===.5).length,tiedMarket:ml.filter(p=>p.marketProbability===.5).length,
      disagreements:contested.length,modelWinsWhenDifferent:hit(contested,'base'),
      high:{n:high.length,wins:hit(high,'base'),mean:mean(high,r=>Math.max(r.base,1-r.base))}},
    availabilityByWindow:availability,firstByStatus:Object.fromEntries(Object.entries(byStatus).map(([k,g])=>[k,score(g)]))}
},null,2));
