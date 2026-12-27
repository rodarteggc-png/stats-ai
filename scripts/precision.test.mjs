import test from 'node:test';
import assert from 'node:assert/strict';
import {nbaDays,nbaBoards} from '../src/services/nbaService.js';
import {windowFor,snapshots,dueEvents} from './precision.mjs';
import {calculateNflProbabilities} from '../src/utils/gridiron.js';
import {simulateNflMatch} from '../src/utils/monteCarlo.js';
import {getGameWeather} from '../src/services/weatherService.js';

test('NBA usa dos días locales incluso al cambiar año y valida cada jornada',async()=>{
  const days=nbaDays('hoy_y_manana',Date.parse('2027-01-01T01:00Z'));
  assert.deepEqual(days,['20261231','20270101']);
  const event={id:'1',date:'2027-01-01T03:00Z'};
  const request=async url=>Response.json({events:[event,{...event,id:url.searchParams.get('dates')}]});
  assert.equal((await nbaBoards(days,request)).length,3);
  await assert.rejects(nbaBoards(days,async()=>Response.json({})));
  await assert.rejects(nbaBoards(days,async url=>Response.json({events:[{...event,x:url.searchParams.get('dates')}]})));
});

test('Hándicap cero, sede neutral y semilla cero',async()=>{
  const p=calculateNflProbabilities(5,0,5,0,0,0,0,null,null,50,null,true,7,7,true);
  assert.equal(Number(p.expectedHomeLead),0);
  const simulate=()=>simulateNflMatch(0,0,50,0,{seed:0,isCollege:true});
  assert.deepEqual(simulate(),simulate());
  assert.ok(Math.abs(simulate().homeCoverProb-50)<2);
  assert.equal(await getGameWeather('Tampa Bay Buccaneers','nfl',null,null,true),null);
  assert.equal((await getGameWeather('Equipo','ncaaf',null,{indoor:true},true)).isDome,true);
});

test('Ventanas previas sin reconstruir, repetir ni aceptar líneas incompatibles',()=>{
  const now=Date.parse('2026-12-18T18:00Z');
  const start=new Date(now+600000).toISOString();
  const id='nba-test';
  const events=[{id,start}];
  assert.deepEqual([1441,1440,90,30,10,0,-1].map(windowFor),[null,'first','T90','T30','T10',null,null]);
  const pair={home:{american:-110,line:1.5},away:{american:-110,line:-1.5}};
  const m={id,gameDate:start,oddsFetchedAt:new Date(now).toISOString(),evidence:{teams:[]},
    ratingEvidence:{},probabilities:{homeCoverProb:51,ratingsSource:'live'},spread:1.5,espnBook:{provider:'test',spread:pair}};
  const snap=(rows=[],clock=now)=>snapshots({nba:[m]},rows,clock,{});
  const rows=snap();
  assert.equal(rows.length,1);
  assert.equal(rows[0].marketProbability,0.5);
  assert.equal(snap(rows).length,0);
  assert.equal(dueEvents(events,rows,now).length,0);
  assert.equal(snap([],now+600000).length,0);
  pair.away.line=1.5;
  assert.equal(snap().length,0);
});

import {registerLab} from './prospectiveLab.mjs';
import {sensitivityAt,sensitivityAtCapture} from '../src/utils/priceSensitivity.js';
import {finalScore,precisionReport} from './precisionReport.mjs';
import {calculateBrierMetrics} from '../src/utils/calibration.js';

test('Brier excluye ausencias y respeta el cero',()=>{
  assert.equal(calculateBrierMetrics([{status:'lost',prob:null}]).brierScore,null);
  assert.equal(calculateBrierMetrics([{status:'lost',prob:0},{status:'won',prob:120}]).brierScore,0);
});

test('Solo liquida el marcador exacto con publicación previa verificable',()=>{
  const start='2026-12-19T00:00Z';
  const r={id:['pre-v1','nba-1',start,'total','T10'].join('|'),sport:'nba',start,event:'nba-1',market:'total',line:210.5,window:'T10',
    revision:'abc',runId:'42',attempt:'1',base:0.6,marketProbability:0.5,observedAt:'2026-12-18T23:52Z',
    prices:[-110,-110],provider:'test',side:'over',
    evidence:{oddsFetchedAt:'2026-12-18T23:51Z',eventId:'nba-1',espnEventId:'1',teams:[{id:'3'},{id:'4'}]}};
  const c={id:'1',date:start,status:{type:{name:'STATUS_FINAL',completed:true}},competitors:[
    {homeAway:'away',team:{id:'4'},score:'110'},{homeAway:'home',team:{id:'3'},score:'104'}]};
  const game={header:{id:'1',competitions:[c]}};
  const now=Date.parse(start)+10800000;
  const f=finalScore(r,game,now);
  assert.deepEqual(f.score,[104,110]);
  const proof={revision:'abc',runId:'42',attempt:'1',publishedBy:'2026-12-18T23:53Z'};
  assert.equal(precisionReport([r],[f],[proof]).groups[0].brier.marketProbability,0.25);
  assert.equal(precisionReport([r],[f],[{...proof,publishedBy:start}]).groups.length,0);
  assert.equal(precisionReport([r],[f,f],[proof]).groups.length,0);
  assert.deepEqual(precisionReport([r],[f],[proof]).sensitivity.groups,[]);
  const [captured]=registerLab([{...r}],[]);
  assert.equal(captured.sensitivity.category,'retained');
  const stats=(row,p=proof)=>precisionReport([row],[f],[p]).sensitivity.groups;
  const [g]=stats(captured);
  assert.equal(g.excluded,0);
  assert.equal(g.buckets[2].n,1);
  assert.equal(g.buckets[2].base,0.16);
  assert.equal(g.buckets[2].midpoint,0.2025);
  assert.equal(g.buckets[2].market,0.25);
  assert.equal(g.buckets[0].base,null);
  assert.equal(stats(captured,{...proof,publishedBy:start}).length,0);
  assert.equal(stats({...captured,sensitivity:{...captured.sensitivity,category:'below'}})[0].excluded,1);
  assert.equal(sensitivityAtCapture({...r,prices:[-110,100]}),null);
  assert.equal(sensitivityAtCapture({...r,observedAt:start}),null);
  c.competitors[0].score=null;
  assert.equal(finalScore(r,game,now),null);
});

import {ensureLiveNbaRatings,clearNbaRatingsCache} from '../src/services/nbaRatings.js';
import {getLiveNbaRatings,setLiveNbaRatings} from '../src/utils/hoops.js';
test('Un fallo de ESPN invalida los ratings en memoria',async()=>{
  clearNbaRatingsCache();
  setLiveNbaRatings({previous:{}});
  await ensureLiveNbaRatings({fetchImpl:async()=>new Response(null,{status:503})});
  assert.equal(getLiveNbaRatings(),null);
});

test('escenario de sensibilidad conserva el equilibrio y rechaza cuotas incompatibles',()=>{
  assert.equal(sensitivityAt(0.5,0.5,2).category,'below');
  assert.equal(sensitivityAt(0.55,0.45,2).category,'fragile');
  assert.equal(sensitivityAt(0.55,0.45,2).stressedPP,0);
  assert.equal(sensitivityAt(0.6,0.55,2),null);
  assert.equal(sensitivityAt(0.6,null,2),null);
  assert.equal(sensitivityAt(0.6,0.5,null),null);
});
