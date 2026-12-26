// Escenarios sintéticos exclusivos de las pruebas. Sin acceso a la red.
import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectEvent,contrast,liveEvidence} from '../api/_lib/matchLive.js';
import {catalog,reportFor} from '../api/_lib/matchReport.js';
import {queryAnalysis} from '../api/analysis.js';
import {diversify,iso,day} from '../src/utils/parlays.js';

const now=Date.parse('2026-12-26T12:00Z'),start=iso(now+3600000),at=iso(now-60000),clock=()=>now;
const game={event:'nfl-19',sport:'nfl',league:'nfl',start,ids:['1','2'],home:'Equipo A',away:'Equipo B'};
const status={type:{name:'STATUS_SCHEDULED',completed:false,state:'pre'}};
const team=(homeAway,id,displayName)=>({homeAway,team:{id,displayName}});
const point=(line,odds)=>({close:{line,odds}});
const comp={id:'19',date:start,status,competitors:[team('away','2',game.away),team('home','1',game.home)],
  odds:[{provider:{name:'DraftKings'},pointSpread:{home:point('+3.5','-110'),away:point('-3.5','-110')}}]};
const e={id:'19',date:start,status,competitions:[comp]};
const board={events:[e],at};
const ref={market:'spread',side:'away',line:-3.5,american:-110,provider:'Draft Kings'};
const decision={info:{...ref,event:'19',sport:'nfl',teams:[game.home,game.away],ids:game.ids},
  view:{sport:'nfl',market:'spread',pick:'Equipo B -3.5',event:'19',start,prob:55,quality:{score:100},priceVerified:true,
    veto:'consensus_votes',decision:'rejected'},gameDate:start,timestamp:at,pick:'Equipo B -3.5',oddsProvider:ref.provider,
  consensus:'1/3',espnPrice:ref,evidence:{observedAt:at}};
const data={health:{observedAt:at},analysis:{decisions:[decision],history:{groups:[]}},shadow:[]};
const feed={asOf:at,games:[game]};
const read=async url=>Response.json(url.includes('/summary')?{header:e}:board);

test('misma casa, período y selección distinguen movimiento de precio y de línea',()=>{
  const live=inspectEvent(game,board,now);
  assert.equal(live.status,'verified');
  assert.equal(contrast(live,ref,'nfl').fair,0.5);
  assert.equal(contrast(live,{...ref,american:-105},'nfl').status,'price_changed');
  const moved=contrast(live,{...ref,line:-3},'nfl');
  assert.equal(moved.status,'line_changed');
  assert.equal(moved.fair,null);
  assert.equal(contrast(live,{...ref,provider:'otra'},'nfl').status,'unverified');
  assert.equal(contrast({...live,books:[...live.books,...live.books]},ref,'nfl').status,'unverified');
  delete live.books[0].spread.home;
  assert.equal(contrast(live,ref,'nfl').status,'unverified');
});

test('rechaza horarios, lados, estado y lecturas sin vigencia o identidad única',async()=>{
  for (const g of [{...game,ids:['2','1']},{...game,start:iso(now+5000)}])
    assert.notEqual(inspectEvent(g,board,now).status,'verified');
  for(const b of [{at:iso(now+1)},{at:iso(now-900000)},{events:[e,e]},
      {events:[{...e,status:{type:{state:'pre',name:'STATUS_POSTPONED'}}}]}])
    assert.notEqual(inspectEvent(game,{...board,...b},now).status,'verified');
  assert.equal(inspectEvent(game,board,Date.parse(start)).status,'started');
  assert.equal((await liveEvidence(game,async()=>{throw Error('offline')},clock)).status,'unavailable');
  const conflict=await liveEvidence(game,async url=>Response.json(url.includes('summary')?{header:{...e,id:'20'}}:board),clock);
  assert.equal(conflict.status,'conflict');
  const stale=await liveEvidence(game,async()=>Response.json(board,{headers:{age:'960'}}),clock);
  assert.equal(stale.status,'unavailable');
});

test('un veto sigue vigente con calidad 100, precio igual y estimación favorable',async()=>{
  const [g]=catalog(data,feed,now);
  const r=await reportFor(g,data,read,clock);
  assert.equal(r.status,'verified_event');
  assert.equal(r.conclusion,'solo vetos');
  assert.equal(r.decisions[0].current.status,'same');
  assert.equal(r.decisions[0].conclusion,'vetado');
  assert.equal(r.decisions[0].history.observed,null);
  assert.equal(r.historicalConfidence,null);
  assert.equal(r.live.teams[0].form,null);
  assert.equal(r.live.teams[0].injuryReports,null);
  const old={...decision,view:{...decision.view,veto:null,decision:'approved'},timestamp:iso(now-day)};
  const expired=await reportFor({...g,decisions:[old]},data,read,clock);
  assert.equal(expired.decisions[0].conclusion,'insuficiente');
  assert.equal(expired.decisions[0].support.length,0);
});

test('el catálogo evita cruces inconsistentes, juegos iniciados y consultas arbitrarias',async()=>{
  assert.equal(catalog(data,feed,now,[{...game,ids:['9','4']}]).length,0);
  assert.equal(catalog(data,feed,Date.parse(start)).length,0);
  let calls=0;
  for (const q of [{url:'otra'},{team:['abc']},{sport:'__proto__'},{date:'2026-02-30'},{team:'AA',event:'nfl-19'}])
    assert.equal((await queryAnalysis(q,()=>calls++,clock)).status,'invalid');
  assert.equal(calls,0);
});

test('1X2 exige empate, tres precios y normalización conjunta',()=>{
  const live={status:'verified',at,books:[{provider:'DraftKings',moneyline:{
    home:{line:null,american:100},draw:{line:null,american:200},away:{line:null,american:300}}}]};
  const quote=side=>contrast(live,{market:'moneyline',line:null,provider:'DraftKings',side},'football');
  const sum=['home','draw','away'].reduce((n,s)=>n+quote(s).fair,0);
  assert.ok(Math.abs(sum-1)<0.00001);
  delete live.books[0].moneyline.draw;
  assert.equal(quote('home').status,'unverified');
});

test('los boletos diversos respetan equipos, partidos, orden estable y registro inicial',()=>{
  const t=(id,legs)=>({id,legs});
  const other={...game,event:'nfl-20',home:'Equipo C',away:'Equipo D'};
  const list=[t('b',[game,other]),t('a',[game,game]),t('c',[other,other])];
  const before=structuredClone(list);
  assert.deepEqual(diversify(list).map(x=>x.id),['a','c']);
  assert.deepEqual(diversify(list),diversify([...list].reverse()));
  assert.deepEqual(list,before);
  assert.equal(diversify([list[1],t('d',[{...other,home:game.home}])]).length,1);
});
