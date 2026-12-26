// Datos sintéticos aislados del historial y de los informes reales.
import test from 'node:test';
import assert from 'node:assert/strict';
import {contextFor} from '../api/_lib/context.js';
import {nbaPlayers,boxRows} from '../api/_lib/players.js';
import {contrast} from '../api/_lib/matchLive.js';
import {day,iso,leg,mxDay,study,version} from '../src/utils/parlays.js';

const now=Date.parse('2026-12-26T12:00Z'),at=iso(now-20000),start=iso(now+3600000);
const game={sport:'nfl',event:'nfl-9',league:'nfl',home:'A',away:'B',start};
const live={status:'verified',ids:['1','2'],at,eventId:'9',contextAt:at,books:[]};
const evidence={eventId:game.event,espnEventId:'9',observedAt:at,teams:live.ids.map((id,i)=>({
  id,ypp:i+5,yppAllowed:5.5,statsAt:at,turnoverDiff:0}))};
const report={game,live,status:'verified_event',checkedAt:iso(now),atCapture:evidence,preV1:[],decisions:[],missing:[]};

test('sin verificación o fuera de la ventana se descarta el contexto completo',()=>{
  for (const row of [{status:'insufficient'},{checkedAt:start},{checkedAt:iso(now+900000)},
    {live:{...live,at:iso(now+1)}}]) assert.equal(contextFor({...report,...row}),null);
});

test('cruce por rival conserva cero y exige equipo, corte y métrica verificables',()=>{
  const c=contextFor(report);
  assert.equal(c.approved,false);
  assert.equal(c.matchup.sides[0].turnoverDiff,0);
  assert.equal(c.matchup.sides[0].gap,-0.5);
  for (const patch of [{ypp:null},{id:'2'},{statsAt:iso(now-day)},{statsAt:iso(now+1)}]) {
    const atCapture={...evidence,teams:[{...evidence.teams[0],...patch},evidence.teams[1]]};
    assert.equal(contextFor({...report,atCapture}).matchup.sides,null);
  }
});

test('un xG de cero tiene significado, una muestra vacía no',()=>{
  const soccer={...report,game:{...game,sport:'football'},pilot:{at,period:'90min',
    xg:[0,1].map(n=>({for:n,against:0,n:4,last:iso(now-day)})),probabilities:[0.2,0.4,0.4]}};
  const c=contextFor(soccer);
  assert.equal(c.matchup.sides[0].gap,0);
  assert.ok(c.prices.every(p=>!p.comparison));
  soccer.pilot.xg[0].n=0;
  assert.equal(contextFor(soccer).matchup.sides,null);
});

test('precio de equilibrio separado del veto, sin reutilizar líneas ni cortes antiguos',()=>{
  const current={status:'same',provider:'A',line:2.5,decimal:2,fair:0.5,at};
  const d={market:'spread',side:'home',line:2.5,probability:0.6,original:{verified:true},
    modelAt:at,current,conclusion:'vetado'};
  const price=patch=>contextFor({...report,decisions:[{...d,...patch}]}).prices[0];
  assert.equal(price({}).comparison.delta,0.1);
  assert.equal(price({}).verdict,'vetado');
  for (const patch of [{conflict:true},{modelAt:iso(now-10800001)},{current:{...current,line:-2.5}},
    {current:{...current,fair:null}},{current:{...current,status:'line_changed'}}])
    assert.equal(price(patch).comparison,null);
  const books=[{provider:'A',spread:{home:{line:0,american:-110},away:{line:null,american:-110}}}];
  assert.equal(contrast({...live,books},{market:'spread',side:'home',line:0,provider:'A'},'nfl').status,'unverified');
});

test('la exposición de mismo partido conserva la probabilidad conjunta y descarta boletos manipulados',()=>{
  const g={...game,sport:'football',league:'liga',event:'bz-9',ids:live.ids,source:'bzzoiro',observedAt:at,
    rates:[1.5,1],model:[0.5,0.25,0.25]};
  const legs=[leg(g,'winner','home'),leg(g,'goals','over')];
  const t={...study(legs,[g]),id:'ticket',kind:'same',legs,date:mxDay(Date.parse(start))};
  const board={version,asOf:at,games:[g],tickets:[t]};
  const rows=()=>contextFor({...report,game:g},board).tickets;
  assert.equal(rows()[0].method,'score');
  assert.equal(rows()[0].legs[0].without,legs[1].p);
  t.p=legs[0].p*legs[1].p;
  assert.equal(rows().length,0);
});

const games=['6','5','4'].map((id,i)=>({id,date:iso(now-(i+1)*day),home:true,scored:101,conceded:99,opponentId:'3'}));
function box(g) {
  const c={id:g.id,date:g.date,status:{type:{state:'post',completed:true}},
    competitors:[{homeAway:'home',team:{id:'1'},score:'101'},{homeAway:'away',team:{id:'3'},score:'99'}]};
  const stats={labels:['MIN','PTS','FG','3PT','FT','REB','AST'],athletes:[{
    athlete:{id:'12',displayName:'Jugador A'},didNotPlay:false,stats:[String(+g.id*5),'10','5-8','0-2','0-0','0','5']}]};
  return {header:{id:g.id,competitions:[c]},boxscore:{players:[{team:{id:'1'},statistics:[stats]}]}};
}
const read=async url=>Response.json(box(games.find(g=>url.endsWith('='+g.id))));
const team={id:'1',form:games};
const projected=async (t,fetcher=read)=>(await nbaPlayers({...live,teams:[t]},fetcher,()=>now))[0];
test('NBA exige tres finales coherentes y calcula volumen según minutos, incluso con ceros',async()=>{
  const row=await projected(team);
  assert.equal(row.injuryReportsAt,null);
  const p=row.players[0];
  assert.equal(p.median,25);
  assert.deepEqual(p.estimates.points,{observed:[10,10,10],atMedian:10,atMin:8,atMax:12});
  assert.equal(p.estimates.rebounds.atMedian,0);
  assert.equal((await projected({...team,injuryReports:[{athleteId:'12'}]})).players.length,0);
  assert.equal((await projected({...team,form:games.slice(1)})).players,null);
  assert.equal((await projected(team,async()=>{throw Error();})).players,null);
});
test('NBA rechaza marcador o rival distinto, DNP, valores ausentes y puntos incoherentes',()=>{
  const g=games[0],b=box(g),r=b.boxscore.players[0].statistics[0].athletes[0];
  for (const patch of [{opponentId:'4'},{scored:99},{date:start}]) assert.equal(boxRows(b,'1',{...g,...patch}),null);
  r.didNotPlay=true;
  assert.deepEqual(boxRows(b,'1',g),[]);
  r.didNotPlay=false;
  for (const value of ['','11',null]) {
    r.stats[1]=value;
    assert.deepEqual(boxRows(b,'1',g),[]);
  }
  b.header.competitions[0].status.type.completed=false;
  assert.equal(boxRows(b,'1',g),null);
});

test('el desacuerdo usa el mercado del mismo corte y nunca el precio posterior',()=>{
  const f={market:'spread',side:'home',line:2.5,observedAt:at,model:0.45,defensiveModel:0.55,
    originalFair:0.5,current:{status:'line_changed',fair:null}};
  const c=contextFor({...report,preV1:[f,{...f,defensiveModel:null}]});
  assert.equal(c.modelChecks.length,1);
  assert.equal(c.modelChecks[0].opposite,true);
  assert.equal(c.modelChecks[0].difference,0.1);
  assert.equal(c.prices[0].comparison,null);
});
