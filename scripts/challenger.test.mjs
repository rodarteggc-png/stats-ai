import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {challenger,spec} from '../src/utils/challenger.js';
import {compare} from '../src/utils/performance.js';
import {evidenceExclusion} from './backtest.js';
import {performanceData} from './performance.mjs';
import {proofFromJobs} from './publicationProof.mjs';
import {monitor} from './monitor.mjs';
import {offeredEV} from './alertEngine.js';
import {extractClosing} from './captureClosingOdds.mjs';

const before='2026-12-20T16:00:00Z', captured='2026-12-20T16:01:00Z', start='2026-12-20T17:00:00Z';
const game='Local A vs Visitante B', pick='OVER 2.5', revision='a'.repeat(40);
const q={pickId:'x',eventId:'1',provider:'DraftKings',game,pick,gameDate:start,observedKickoff:start,
  observedGame:game,source:'espn_draftkings',period:'full_game',market:'total',capturedAt:captured,
  closingOdds:2,oppositeOdds:1.8,closingLine:2.5,oppositeLine:2.5,lineMoved:false};
const base={id:'x',origin:'shadow',source:'shadow',decision:'rejected',game,pick,market:'total',selection:'over',
  line:2.5,gameDate:start,prob:55,placedOdds:2,priceObservation:q,priceCheck:'matched',
  timestamp:before,oddsFetchedAt:before,oddsSource:'espn',oddsProvider:q.provider,
  revision,runId:'12',attempt:'1',evidence:{eventId:'nba-1',espnEventId:'1',observedAt:before}};
const predict=(r=base,t=captured)=>challenger(r,t,evidenceExclusion(r));
const row={...base,challenger:predict()};
const receipt={runId:'12',attempt:'1',revision,jobId:'77',publishedBy:'2026-12-20T16:03:00Z'};
const final={pickId:'x',eventId:'1',observedAt:'2026-12-20T19:00:00Z',result:'WON',score:'2-1',source:'espn'};
function directory(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'compare-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('EV usa la cuota ofrecida. La referencia sin margen no cambia el pago',()=>{
  const opp={oddsSource:'espn',odds:1.93,fairOdds:2.06,pick:'OVER 223.5 Pts'};
  assert.ok(Math.abs(offeredEV(opp,52.5)-1.325)<1e-10);
  for (const pick of ['OVER 223 Pts','UNDER 220.25','Equipo -3 (Cubre Línea)'])
    assert.equal(offeredEV({...opp,pick},53),null);
  assert.equal(offeredEV({...opp,oddsSource:'assumed'},53),null);
});

test('conserva líneas observadas, usa ambos lados y exige signos opuestos en hándicaps',()=>{
  const result=predict();
  assert.equal(result.pA,.55);
  assert.equal(result.pMarket,1.8/3.8);
  assert.equal(result.pB,(.55+1.8/3.8)/2);
  const spread={...base,pick:'Local A -2.5 (Cubre Línea)',selection:'Local A',market:'spread',line:-2.5};
  const odds={pointSpread:{home:{close:{line:'-2.5',odds:'+100'}},away:{close:{line:'+2.5',odds:'-125'}}}};
  const extracted=extractClosing(spread,odds,'Local A','Visitante B');
  assert.equal(extracted.oppositeLine,2.5);
  const priceObservation={...q,...extracted,pick:spread.pick};
  assert.equal(predict({...spread,priceObservation}).pB,result.pB);
  assert.equal(predict({...spread,priceObservation:{...priceObservation,oppositeLine:-2.5}}).reason,'missingOpposite');
});

test('rechaza cambios, tiempos inválidos, precios incompletos, revisiones ausentes y otros periodos',()=>{
  for(const change of [{eventId:'2'},{provider:'otra'},{oppositeOdds:null},{oppositeLine:null},
    {oppositeLine:-2.5},{closingOdds:1.9},{period:'half'},{market:'spread'},
    {capturedAt:'2026-12-20T16:16:00Z'},{capturedAt:'2026-12-20T15:59:59Z'}])
    assert.equal(predict({...base,priceObservation:{...q,...change}}).pB,null);
  for(const change of [{priceObservation:null},{selection:'under'},{revision:null},{market:'moneyline'},
    {line:2},{prob:null},{prob:100},{type:'1Q'},{gameDate:spec.endExclusive}])
    assert.equal(predict({...base,...change}).pB,null);
  assert.equal(predict(base,start).pB,null);
  assert.equal(predict(base,before).pB,null);
});

test('solo vale el paso de publicación exitoso del mismo intento, workflow y revisión',()=>{
  const job={id:77,name:'capture',workflow_name:'closing-capture',head_branch:'main',run_id:12,run_attempt:1,
    head_sha:revision,steps:[{name:'Actualizar informe solo si cambió el registro',conclusion:'success',completed_at:receipt.publishedBy}]};
  assert.deepEqual(proofFromJobs(row,[job]),receipt);
  for(const change of [{run_attempt:2},{head_sha:'other'},{head_branch:'dev'},{steps:[]}])
    assert.equal(proofFromJobs(row,[{...job,...change}]),null);
});

test('el panel exige publicación previa, marcador único válido y B original congelada',t=>{
  const dir=directory(t);
  const write=(name,...rows)=>fs.writeFileSync(path.join(dir,'shadow_'+name+'.jsonl'),rows.map(r=>JSON.stringify(r)).join('\n'));
  const get=()=>compare(performanceData(dir).shadow);
  write('picks',base);
  write('results',final);
  assert.equal(get().candidates,0);
  write('picks',row);
  assert.equal(get().reasons.missingPublication,1);
  write('publications',{...receipt,publishedBy:start});
  assert.equal(get().reasons.latePublication,1);
  write('publications',receipt);
  assert.equal(get().n,1);
  assert.equal(get().A,(.55-1)**2);
  assert.equal(get().interval,null);
  for(const change of [{eventId:'2'},{result:'PUSH'},{result:'LOST'},{score:'0-0'},{observedAt:before},
    {observedAt:'2027-02-09T00:00:00Z'}]) {
    write('results',{...final,...change});
    assert.equal(get().n,0);
  }
  write('results',final,final);
  assert.equal(get().n,0);
  write('results',final);
  write('picks',row,row);
  assert.equal(get().n,0);
  write('picks',{...row,challenger:{...row.challenger,pB:.99}});
  assert.equal(get().reasons.invalidPrediction,1);
  const missing={...base,priceObservation:null,priceCheck:'missingPriceEvidence'};
  write('picks',{...missing,challenger:predict(missing)});
  write('confirmations',q);
  assert.equal(get().abstentions,1);
  assert.equal(get().n,0);
});

test('un fallo de B conserva A, y repetir el escaneo no reescribe la primera decisión',async t=>{
  const dir=directory(t);
  const opp={...base,odds:2,match:{id:'nba-1',evidence:base.evidence,oddsFetchedAt:before}};
  const opts={dir,apply:true,force:true,clock:()=>Date.parse(before),
    scan:async()=>({approvedOpps:[opp],vetoedOpps:[],excluded:[],coverage:{},scheduleWarnings:[]}),
    capture:async()=>({ok:false}),predict:()=>{throw Error('fallo controlado')}};
  await monitor(opts);
  await monitor(opts);
  const rows=performanceData(dir).shadow;
  assert.equal(rows.length,1);
  assert.equal(rows[0].prob,55);
  assert.equal(rows[0].ab.reason,'challengerFailed');
});

test('Brier, cobertura y remuestreo usan los mismos eventos sin mezclar versiones ni filtros',()=>{
  const a={experiment:spec.id,event:'1',result:'WON',sport:'nba',ab:{baselineVersion:spec.baselineVersion,
    predicted:true,pA:.55,pB:.55,pMarket:.55,reason:null}};
  const b={...a,event:'2',sport:'nfl',result:'LOST',ab:{...a.ab,pB:.5,pMarket:.45}};
  const rows=[a,a,b,{...a,experiment:'other'},{...a,ab:{...a.ab,baselineVersion:'old'}}];
  const result=compare(rows);
  assert.equal(result.events,2);
  assert.equal(result.n,3);
  assert.equal(result.coveragePct,100);
  assert.deepEqual(result.interval,compare([...rows].reverse()).interval);
  assert.deepEqual(result.interval,[.5**2-.55**2,0]);
  const filtered=compare(rows.filter(r=>r.sport==='nba'));
  assert.equal(filtered.delta,0);
  assert.equal(filtered.interval,null);
  assert.equal(filtered.A,filtered.market);
  assert.equal(compare([]).A,null);
});

import {status} from './monitorStatus.mjs';
test('el vigilante detecta dos intervalos perdidos sin confundir una ejecución activa con un éxito',()=>{
  const ok={headBranch:'main',conclusion:'success',event:'workflow_dispatch',updatedAt:before};
  assert.equal(status([ok],Date.parse(before)+1799999).overdue,false);
  const late=status([ok,{status:'queued'}],Date.parse(before)+1800000);
  assert.equal(late.active,true);
  assert.equal(late.overdue,true);
  assert.equal(status([]).overdue,true);
});
