// Casos sintéticos exclusivos de pruebas, sin red ni escrituras.
import test from 'node:test';
import assert from 'node:assert/strict';
import {comparablePrices,scheduled,soccerRates} from '../src/utils/manualEvidence.js';
import {getLearnedAdjustmentsForMatch,hydrateCloudLessons} from '../src/services/history.js';
import {diagnostics} from './marketDiagnostics.mjs';

const now=Date.parse('2026-12-26T12:00:00Z'),iso=ms=>new Date(ms).toISOString(),at=iso(now-20000);
const m={id:'nba-55',statusName:'STATUS_SCHEDULED',gameDate:iso(now+3600000),oddsFetchedAt:at,
  home:{name:'Aaa',espnId:'11'},away:{name:'Bbb',espnId:'22'},spread:2.5,total:210.5,ratingEvidence:{at},
  espnBook:{provider:'Example',
    moneyline:{home:{american:150,line:null},away:{american:-200,line:null}},
    spread:{home:{american:-110,line:2.5},away:{american:-110,line:-2.5}},
    total:{over:{american:-110,line:210.5},under:{american:-110,line:210.5}}}};
const p={ratingsSource:'live',homeWinProb:40,awayWinProb:60,homeCoverProb:50,awayCoverProb:50,
  marketSpread:2.5,marketTotal:210.5,overProb:49,underProb:51};
const compare=(patch={},model={})=>comparablePrices({...m,...patch},'nba',{...p,...model},now);
test('cuota del propio lado, ventaja negativa y EV cero sobreviven sin pisos',()=>{
  const rows=compare();
  assert.equal(rows.length,6);
  assert.equal(rows[0].ev,0);
  assert.equal(rows[0].edgePoints,0);
  assert.equal(rows[1].odds,1.5);
  assert.equal(rows[1].ev,-0.1);
  assert.equal(rows[1].edgePoints,-6.666667);
  assert.equal(rows[2].line,2.5);
  assert.equal(rows[3].line,-2.5);
  assert.ok(rows[3].edgePoints<0);
  assert.equal(rows[4].fair,0.5);
});
test('un lado ausente, otra línea y posibles devoluciones bloquean solo su mercado',()=>{
  for (const rows of [compare({spread:0}),compare({},{marketSpread:3.5}),compare({},{awayCoverProb:null}),
    compare({espnBook:{...m.espnBook,spread:{home:m.espnBook.spread.home}}})]) {
    assert.equal(rows.length,4);
    assert.ok(rows.every(r=>r.market!=='spread'));
  }
  assert.equal(compare({total:211},{marketTotal:211}).length,4);
});
test('sin evidencia, evento en vivo o datos vencidos no se valora la simulación',()=>{
  for (const patch of [{espnBook:null},{ratingEvidence:null},{id:'nfl-55'},{gameDate:iso(now)},
    {statusName:'STATUS_IN_PROGRESS'},{oddsFetchedAt:iso(now+1)},{oddsFetchedAt:iso(now-900000)},
    {gameDate:iso(now+1800000),oddsFetchedAt:iso(now-300000)},{away:{name:'Bbb',espnId:'11'}}])
    assert.deepEqual(compare(patch),[]);
  assert.deepEqual(compare({},{ratingsSource:'static'}),[]);
});
test('1X2 exige el empate y xG con identidad única',()=>{
  const soccer={...m,id:'soccer-55',leagueCode:'eng.1'};
  const model={homeWin:40,draw:25,awayWin:35};
  assert.deepEqual(comparablePrices(soccer,'futbol',model,now),[]);
  const match={sport:'football',home:'Aaa',away:'Bbb',league:1,start:m.gameDate,observedAt:at,ids:[7,8],
    xg:[{n:3,last:iso(now-86400000)},{n:3,last:iso(now-86400000)}],rates:[1,1.5],source:'bzzoiro'};
  const board={asOf:at,games:[match]};
  assert.deepEqual(soccerRates(soccer,board,now).rates,match.rates);
  assert.equal(soccerRates(soccer,{...board,games:[match,match]},now),null);
  assert.equal(soccerRates({...soccer,leagueCode:'esp.1'},board,now),null);
});
test('MLB exige reconciliación única y hora exacta del evento de ESPN',()=>{
  const mlb={...m,id:'mlb-1',statusName:'Scheduled',espnTeamIds:['11','22'],espnEventId:'8'};
  assert.ok(scheduled(mlb,'mlb',now));
  const prices=(matches,espnStart)=>comparablePrices({...mlb,parlayEvidence:{matches,espnStart}},'mlb',{homeWin:40,awayWin:60},now);
  assert.equal(prices(1,m.gameDate).length,2);
  assert.equal(prices(2,m.gameDate).length,0);
  assert.equal(prices(1,at).length,0);
});
test('escáner síncrono usa antecedentes vigentes del mismo deporte sin penalizar ni contar dos veces',()=>{
  const match={...m,sport:'Baloncesto',home:{name:'Orlando Magic'},away:{name:'Cleveland Cavaliers'}};
  const row={date:at,actualResult:'1-2',team:match.home.name,sport:'nba',penaltyModifier:6,id:'valid'};
  hydrateCloudLessons([row,{...row,id:'future',date:iso(now+2000)},{...row,id:'old',date:iso(now-46*86400000)},
    {...row,id:'inactive',active:false},{...row,id:'other',sport:'mlb'},{...row,id:'missing',actualResult:null}]);
  const x=getLearnedAdjustmentsForMatch(match,now);
  assert.equal(x.mode,'context_only');
  assert.equal(x.homePenalty,0);
  assert.equal(x.awayPenalty,0);
  assert.deepEqual(x.lessons.map(l=>l.id),['valid']);
});
test('calibración incluye 0 y 100, intervalos y brecha en escala de probabilidad',()=>{
  const rows=[0,0.7,0.79,1].map((base,i)=>({day:'a',base,outcome:Number(i>1),marketProbability:0.5}));
  const d=diagnostics(rows,['base','marketProbability']);
  assert.deepEqual(d.bins.base.map(b=>b.low),[0,70,90]);
  const b=d.bins.base[1];
  assert.equal(b.events,2);
  assert.equal(b.hits,1);
  assert.equal(b.gap,0.245);
  assert.ok(b.wilson95[0]<0.5 && b.wilson95[1]>0.5);
  assert.equal(d.comparisons.base.withoutDay,null);
  assert.equal(d.comparisons.base.direction,'one_day');
});
test('comparaciones retiran fechas completas y detectan cambios de dirección',()=>{
  const rows=['a','a','b'].map(day=>({day,base:0.9,marketProbability:0.5,defense:0.6,outcome:Number(day==='a')}));
  const d=diagnostics(rows,['base','marketProbability','defense']);
  assert.equal(d.comparisons.base.dates,2);
  assert.deepEqual(d.comparisons.base.withoutDay,[-0.24,0.56]);
  assert.equal(d.comparisons.base.direction,'unstable');
  assert.equal(d.bins.defense[0].events,3);
});

import {settleSimulation,summaryUrl} from '../src/utils/manualEvidence.js';

test('liquidación local por evento, equipos, período y cuota propia sin confundir ganador con hándicap',()=>{
  const comp={id:'55',date:m.gameDate,status:{type:{name:'STATUS_FINAL',completed:true,state:'post'}},
    competitors:[{team:{id:'11'},homeAway:'home',score:'100'},{team:{id:'22'},homeAway:'away',score:'101'}]};
  const body={header:{id:'55',competitions:[comp]}};
  const grade=(simulation,patch={})=>settleSimulation({bookmaker:'Simulador',simulation,sport:'nba',date:iso(now),match:m,...patch},body,now+86400000);
  const [home,away,spread,awaySpread,over,under]=compare();
  assert.equal(grade(home).status,'lost');
  assert.equal(grade(away).status,'won');
  assert.equal(grade(spread).status,'won');
  assert.equal(grade(awaySpread).status,'lost');
  assert.equal(grade(over).status,'lost');
  assert.equal(grade(under).status,'won');
  assert.equal(grade({...home,period:'first_half'}),null);
  assert.equal(grade({...home,ids:['22','11']}),null);
  assert.equal(grade({...home,start:iso(now+3000000)}),null);
  assert.equal(grade(home,{date:m.gameDate}),null);
  assert.equal(grade(home,{match:{id:'nba-56'}}),null);
  assert.equal(summaryUrl({...home,espnId:'56'}),null);
  comp.competitors[1].score=null;
  assert.equal(grade(spread),null);
});

test('fútbol solo admite el FT reglamentario, incluso cuando el proveedor omite period',()=>{
  const match={...m,id:'soccer-55',leagueCode:'eng.1',espnBook:{provider:'Test',moneyline:{
    ...m.espnBook.moneyline,draw:{line:null,american:200}}}};
  const [,draw]=comparablePrices(match,'futbol',{homeWin:40,draw:25,awayWin:35},now);
  const type={name:'STATUS_FULL_TIME',state:'post',completed:true,detail:'FT'};
  const body={header:{id:'55',competitions:[{id:'55',date:m.gameDate,status:{type},
    competitors:[{team:{id:'11'},homeAway:'home',score:'0'},{team:{id:'22'},homeAway:'away',score:'0'}]}]}};
  const item={bookmaker:'Simulador',sport:'futbol',match,date:iso(now),simulation:draw};
  assert.equal(settleSimulation(item,body,now+86400000).status,'won');
  type.detail='AET';
  assert.equal(settleSimulation(item,body,now+86400000),null);
});
