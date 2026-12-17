import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {american,decimal,espnBook,entryPrice,sameEvent,samePrice} from '../src/utils/espnEvidence.js';
import {challenger} from '../src/utils/challenger.js';
import {captureForPick} from './captureClosingOdds.mjs';
import {observe} from './monitor.mjs';
import {performanceData} from './performance.mjs';
import {evidenceExclusion} from './backtest.js';
import {verifyFinal} from './shadowFinal.mjs';
import {gradePendingPicks} from './gradeLedger.mjs';
import {prepareSlate} from '../src/services/sportEvidence.js';

const at='2026-12-20T15:30:00Z', start='2026-12-20T16:00:00Z';
const game='#13 Local vs Visita', provider='DraftKings';
const odds={provider:{name:provider},pointSpread:{
  home:{close:{line:'-2.5',odds:'-113'}},away:{close:{line:'+2.5',odds:'-107'}}}};
const evidence={eventId:'ncaaf-1',espnEventId:'1',sport:'ncaaf',espnLeague:'college-football',
  observedAt:at,teams:[{id:'10'},{id:'20'}]};
const opp={game,league:'NCAAF',sport:'NCAAF',gameDate:start,pick:'#13 Local -2.5 (Cubre Línea)',
  odds:1.88,prob:55,oddsSource:'espn',oddsProvider:provider,
  match:{id:evidence.eventId,oddsFetchedAt:at,evidence,espnBook:espnBook(odds)}};
const espnPrice=entryPrice(opp);
const row={...observe({...opp,espnPrice},Date.parse(at)).row,revision:'a'.repeat(40),runId:'1',attempt:'1'};
const observation={eventId:'1',teamIds:['10','20'],espnLeague:'college-football',observedGame:'Local vs Visita'};
const final={...observation,completed:true,statusName:'STATUS_FINAL',observedKickoff:'2026-12-20T16:17:00Z',
  scheduledKickoff:start,observedAt:'2026-12-20T18:33:00Z',score:'21-20',result:'LOST',source:'espn',pickId:row.id};
const event=(date,post=false)=>({id:'1',date,competitions:[{
  competitors:[{team:{id:'10',displayName:'Local'},homeAway:'home',score:'21'},
    {team:{id:'20',displayName:'Visita'},homeAway:'away',score:'20'}],
  odds:[odds],status:{type:post?{state:'post',completed:true,name:'STATUS_FINAL'}:{state:'pre',completed:false}}
}]});
const fetchBoard=(...events)=>async()=>Response.json({leagues:[{slug:'college-football'}],events});
const {record:q}=await captureForPick(row,fetchBoard(event(start)),new Map(),()=>Date.parse(at)+1000);
const confirmed={...row,status:'PENDING',priceObservation:q,priceCheck:'matched'};
confirmed.challenger=challenger(confirmed,q.capturedAt,evidenceExclusion(confirmed));

test('conserva el precio -113 sin aplicar dos redondeos y exige el precio de la otra selección',()=>{
  for (const value of [null,'',0,'1.90','-99','-110f',false,'-110.5']) assert.equal(american(value),null);
  assert.equal(decimal('+125'),2.25);
  assert.equal(espnPrice.american,-113);
  assert.equal(q.closingOdds,1+100/113);
  assert.equal(row.placedOdds,q.closingOdds);
  assert.equal(q.closingAmerican,-113);
  assert.equal(q.oppositeAmerican,-107);
  assert.equal(q.oppositeOdds,1+100/107);
  assert.equal(evidenceExclusion(confirmed),null);
  assert.equal(confirmed.challenger.reason,null);
  assert.ok(confirmed.challenger.pB>0);
  const other={...confirmed,priceObservation:{...q,oppositeAmerican:null}};
  assert.equal(challenger(other,q.capturedAt).reason,'missingOpposite');
  assert.equal(entryPrice({...opp,oddsProvider:'otra casa'}),null);
  assert.equal(entryPrice({...opp,pick:'#13 Local -3.5 (Cubre Línea)'}),null);
  assert.equal(entryPrice({...opp,odds:2}),null);
  assert.equal(samePrice(row,{...q,closingAmerican:-114}),false);
  assert.equal(samePrice(row,{...q,side:'away'}),false);
  assert.equal(samePrice(row,{...q,period:'half'}),false);
  assert.equal(samePrice({...row,espnPrice:null},q),false);
  assert.equal(samePrice({...row,placedOdds:1.91,espnPrice:{...espnPrice,american:-110}},{...q,closingOdds:1.91,closingAmerican:-110}),false);
});

test('la posición en el ranking no altera la identidad, sí la liga, el orden o los IDs',()=>{
  assert.ok(sameEvent(row,q));
  for(const changed of [{eventId:'2'},{espnLeague:'nfl'},{teamIds:['20','10']},{teamIds:null},
    {teamIds:['10','10']},{observedGame:'Local Norte vs Visita'},{observedGame:'Visita vs Local'}])
    assert.equal(sameEvent(row,{...q,...changed}),false);
  const next=observe({...opp,game:'Local vs Visita',pick:'Local -2.5 (Cubre Línea)',espnPrice},Date.parse(at));
  assert.equal(next.row.id,row.id);
  const legacy={...row,evidence:{...evidence,espnLeague:undefined}};
  delete legacy.espnPrice;
  assert.equal(sameEvent(legacy,{...q,teamIds:null}),false);
  assert.equal(sameEvent(legacy,{...q,teamIds:null,observedGame:game}),true);
});

test('conciliación experimental solo con final inequívoco y evidencia antes de ambos inicios',async()=>{
  assert.equal(verifyFinal(confirmed,final),true);
  assert.equal(verifyFinal(confirmed,{...final,observedKickoff:'2026-12-20T15:48:00Z'}),true);
  for(const change of [{observedKickoff:'2026-12-20T16:30:01Z'},{scheduledKickoff:at},
    {observedKickoff:at},{teamIds:['20','10']},{statusName:'STATUS_POSTPONED'},{completed:false},{statusName:null}])
    assert.equal(verifyFinal(confirmed,{...final,...change}),false);
  for(const change of [{source:'telegram_alert'},{oddsFetchedAt:null},{priceObservation:null},
    {challenger:{predictedAt:start}},{priceObservation:{...q,closingAmerican:-114}}])
    assert.equal(verifyFinal({...confirmed,...change},final),false);
  const good=event(final.observedKickoff,true);
  const conflict=event(final.observedKickoff,true);
  conflict.competitions[0].competitors[0].score='24';
  const grade=(...events)=>gradePendingPicks({strict:true,inputRows:[confirmed],fetchImpl:fetchBoard(...events)});
  assert.equal((await grade(good)).graded[0].result,'LOST');
  assert.equal((await grade(good,conflict)).graded.length,0);
});

test('el panel revalida el marcador, excluye la conciliación de A/B y conserva el horario original',t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'quality-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const write=(name,value)=>writeFileSync(path.join(dir,'shadow_'+name+'.jsonl'),JSON.stringify(value)+'\n');
  write('picks',confirmed);
  write('publications',{runId:'1',attempt:'1',revision:row.revision,jobId:'7',publishedBy:'2026-12-20T15:32:00Z'});
  write('results',final);
  const d=performanceData(dir);
  assert.equal(d.shadow[0].result,'LOST');
  assert.equal(d.shadow[0].start,start);
  assert.equal(d.shadow[0].ab.reason,'reconciledKickoff');
  assert.equal(d.quality.reconciled,1);
  assert.equal(d.quality.exact,1);
  assert.equal(d.quality.sources[0].ageAtDecision.medianSeconds,0);
  assert.equal(d.quality.sources[0].confirmationLag.medianSeconds,1);
  assert.equal(d.quality.contextRequests,null);
  for (const change of [{score:'35-15'},{observedAt:start},{teamIds:['20','10']},{eventId:'2'}]) {
    write('results',{...final,...change});
    assert.equal(performanceData(dir).shadow[0].result,null);
  }
});

test('las solicitudes fallidas se distinguen de los datos ausentes y no se duplican por equipo',async()=>{
  const m={home:{espnId:'1'},away:{espnId:'2'},gameDate:start};
  const {sources}=await prepareSlate({nba:[m,m]},async url=>url.endsWith('/1/schedule')?
    Response.json({events:[]}):new Response('',{status:403}),()=>Date.parse(at));
  assert.equal(sources.espnSchedule.requests,2);
  assert.equal(sources.espnSchedule.responses,1);
  assert.equal(sources.espnSchedule.failed,1);
});

test('la caché conserva la hora real de la respuesta y rechaza una lectura anterior a la decisión',async()=>{
  const cache=new Map();
  let now=Date.parse(at)+5000;
  const read=pick=>captureForPick(pick,fetchBoard(event(start)),cache,()=>now);
  const first=await read(row);
  now+=20000;
  assert.equal((await read(row)).record.capturedAt,first.record.capturedAt);
  assert.equal((await read({...row,timestamp:new Date(now).toISOString()})).ok,false);
  const failed=await captureForPick(row,async()=>new Response('',{status:403}),new Map(),()=>now);
  assert.equal(failed.reason,'Calendario ESPN no disponible');
  const other=event(start);
  other.competitions[0].competitors.reverse();
  other.competitions[0].competitors[0].team.id='77';
  assert.equal((await captureForPick(row,fetchBoard(event(start),other),new Map(),()=>now)).ok,false);
});
