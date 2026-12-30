// Pruebas aisladas. No escriben predicciones ni el historial privado.
import test from 'node:test';
import assert from 'node:assert/strict';
import {leg,iso,study,day,diversify} from '../src/utils/parlays.js';
import {aiReview,legReview} from './aiReview.mjs';
import {registerLab,validLab,labReport} from './prospectiveLab.mjs';
import {outcomeKey,gradePrivate,saveQuote} from '../src/utils/privateTickets.js';
import {segmentContext,summaryForNarrative} from '../src/utils/modelContext.js';
import {portfolio,segmentReview} from '../api/_lib/aiGuide.js';
import {overview} from '../api/ia.js';

const now=Date.parse('2026-12-30T18:00Z'),start=iso(now+3600000);
const key='nba/moneyline/first';
function recorded(i=0) {
  const at=iso(now-2*day+i);
  const prior=Array.from({length:30},(_,j)=>({event:'e'+j,knownAt:now-10*day,day:'2026-12-'+(10+j%5),
    key,base:0.7,marketProbability:0.5,outcome:0}));
  const [row]=registerLab([{sport:'nba',market:'moneyline',window:'first',event:'nba-'+(i+1),
    observedAt:at,start:iso(now-day),prices:[-110,-110],base:0.7,marketProbability:0.5}],prior);
  return {...row,key,at,inputs:row,day:'2026-12-29',outcome:1,knownAt:now-1};
}
test('A, C y D se comparan sobre los mismos partidos y una copia no es otro voto',()=>{
  const p=recorded();
  assert.equal(validLab(p),true);
  assert.equal(validLab({...p,lab:{...p.lab,latest:p.at}}),false);
  assert.equal(validLab({...p,lab:{...p.lab,models:{...p.lab.models,D:.8}}}),false);
  const [g]=labReport([p,{...recorded(1),lab:null}]).groups;
  assert.equal(g.paired.n,1);
  assert.equal(g.paired.marketCopies,1);
  assert.equal(g.paired.distinct,0);
  assert.deepEqual(g.paired.brier,{base:.09,market:.25,blend:.25});
  assert.equal(g.paired.state,'collecting');
  assert.equal(g.paired.approved,false);
});
test('siete fechas completas CDMX, sin futuros ni información posterior',()=>{
  const rows=[recorded(),{...recorded(1),knownAt:now+1},{...recorded(2),day:'2026-12-30'},
    {...recorded(3),day:'2026-12-22'},{...recorded(4),day:'2026-12-23'}];
  const r=aiReview(rows,iso(now));
  assert.equal(r.segments[key].n,4);
  assert.equal(r.weekly.start,'2026-12-23');
  assert.equal(r.weekly.end,'2026-12-29');
  assert.equal(r.weekly.segments[key].n,2);
  assert.equal(r.weekly.segments[key].paired.n,2);
  assert.equal(r.segments[key].availability.unmeasured.n,4);
  const data={health:{observedAt:iso(now)},analysis:{at:iso(now),review:r,history:{lab:labReport([rows[0]])}}};
  const o=overview(data,now);
  assert.equal(o.state,'current');
  assert.deepEqual(o.segments[0],segmentReview(data.analysis,key));
  assert.equal(overview(data,now+day).state,'refresh_required');
  assert.equal(overview(data,now-1).state,'unavailable');
  assert.equal(summaryForNarrative(data,now+day),null);
  assert.equal(segmentContext(o.segments,'nba',start,now),null);
  assert.equal(segmentContext(o.segments,'nba',iso(now+3*3600000),now,'moneyline')[0].marketCopies,1);
});
const games=[0,1,2,3].map(i=>({event:'bz-'+(i+1),start,observedAt:iso(now-60000),sport:'football',
  source:'bzzoiro',league:2,ids:[10+2*i,11+2*i],home:'Local '+i,away:'Visitante '+i,model:[.5,.3,.2]}));
const make=(id,...items)=>{
  const legs=items.map(i=>leg(games[i],'dc','home'));
  return {id,date:'2026-12-30',createdAt:iso(now),legs,...study(legs,games)};
};
const t=make('a',0,1);
test('boletos privados bloquean duplicados, precios inválidos o capturas posteriores',()=>{
  const rows=saveQuote([],t,games,'Casa','2,15',now);
  assert.equal(rows[0].price,2.15);
  assert.equal(rows[0].priceVerified,false);
  assert.equal(rows[0].roi,null);
  assert.throws(()=>saveQuote(rows,make('b',1,0),games,'casa','2.15',now));
  assert.throws(()=>saveQuote([],t,games,'Casa','',now));
  assert.throws(()=>saveQuote([],t,games,'Casa','2',now+3600000));
  assert.throws(()=>saveQuote([],t,[],'Casa','2',now));
});
test('exposición por fecha y diversificación sin repetir equipos',()=>{
  const list=[t,make('b',0,2),make('c',1,3)];
  const plan=portfolio(list)[t.date];
  assert.equal(plan.games,4);
  assert.equal(plan.unique,4);
  assert.equal(plan.total,6);
  assert.deepEqual(plan.diverse,['b','c']);
  assert.equal(diversify(list.reverse()).length,2);
  assert.equal(plan.diverseExposure.shared.length,0);
});
test('una derrota repetida cuenta una vez por selección y se exige la línea exacta',()=>{
  const tickets=[t,make('b',0,2)];
  const proofs=tickets.map(({id})=>({id,publishedBy:iso(now+1000)}));
  const results=tickets.map(({id,legs})=>({id,at:iso(now+day),won:false,outcomes:legs.map((l,i)=>({
    event:l.event,won:i!==0,observedAt:iso(now+day-1000)}))}));
  const audit=legReview(tickets,results,proofs,iso(now+day));
  assert.equal(audit.total,4);
  assert.equal(audit.unique,3);
  assert.equal(audit.sharedLosses[0].tickets,2);
  assert.equal(legReview(tickets,results,proofs,iso(now)).settled,0);
  assert.equal(legReview(tickets,results,[],iso(now+day)).settled,0);
  const [row]=saveQuote([],t,games,'Casa','2',now);
  assert.equal(gradePrivate(row,audit.grades,now+day).result,'lost');
  assert.equal(gradePrivate(row,audit.grades,now).result,'pending');
  assert.equal(gradePrivate({...row,legs:row.legs.map(l=>({...l,line:1.5}))},audit.grades,now+day).result,'pending');
  delete audit.grades[outcomeKey(row.legs[0])];
  assert.equal(gradePrivate(row,audit.grades,now+day).result,'pending');
});
