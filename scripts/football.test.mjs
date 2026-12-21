import test from 'node:test';
import assert from 'node:assert/strict';
import {day, profiles, event, observation, asaHistory, choosePair} from './football/history.mjs';
import {odds, prices, matchEvent, permission} from './football/market.mjs';
import {bzzoiro} from './football/sources.mjs';
import {forecast,prediction} from './football/pilot.mjs';
import {snapshot} from './football/snapshot.mjs';

const now = Date.parse('2026-12-20T08:00:00Z');
const iso = t=>new Date(t).toISOString();
const row = {id:9,league_id:1,home_team:'ABC FC',away_team:'DEF',home_team_id:2,away_team_id:3,
  event_date:iso(now+day),status:'notstarted',home_score:null,away_score:null};
const game = event(row,1,true,now);
const games = Array.from({length:6},(_,i)=>({...game,id:i+1,time:now-day*(i+1),xg:[1,0],corners:[2,0]}));

test('reemplazos, estado, sexo/liga, marcador, timestamps y origen del xG',()=>{
  for (const bad of [{replaced_by:12},{league_id:118},{status:'finished'},{home_score:0},{event_date:'2026-12-26'}])
    assert.equal(event({...row,...bad},1,true,now),null);
  const side = {xg:{estimated:false,actual:0},corner_kicks:0};
  const data = {event_id:9,xg_estimated:false,stats:{home:side,away:side}};
  assert.equal(observation(game,{...data,event_id:4}),null);
  assert.deepEqual(observation(game,data).xg,[0,0]);
  for (const flag of [true,null,undefined]) {
    const obs=observation(game,{...data,xg_estimated:flag});
    assert.equal(obs.xg,null);
    assert.deepEqual(obs.corners,[0,0]);
  }
  side.xg.estimated=true;
  assert.equal(observation(game,data).xg,null);
});

test('últimos cinco, sin sustituir ausencias por un sexto ni mezclar duplicados',()=>{
  const list = games.map((g,i)=>i<3?{...g,xg:null}:g);
  const p = profiles([...list,game],now)[0];
  assert.equal(p.window,5);
  assert.deepEqual(p.xg,{n:2,for:null,against:null});
  assert.equal(p.corners.against,0);
  assert.equal(profiles([...games.slice(0,3),games[0]],now)[0].xg.n,2);
  assert.equal(choosePair(game,profiles(games,now),now+90*day),null);
});

test('ASA solo como pareja en la misma liga y con partidos terminados',()=>{
  const teams=[{team_id:'x',team_name:'ABC'},{team_id:'y',team_name:'DEF'}];
  const data=games.map((g,i)=>({game_id:String(i),date_time_utc:iso(g.time),home_team_id:'x',
    away_team_id:'y',home_goals:0,away_goals:1,home_team_xgoals:0,away_team_xgoals:1.3}));
  data[0].home_goals=null;
  const asa=asaHistory(data,teams,18,now);
  assert.equal(asa.length,5);
  const tables=profiles(asa,now);
  assert.equal(choosePair(game,tables,now),null);
  const mls={...game,league:18};
  assert.equal(choosePair(mls,tables,now)[0].provider,'asa');
  assert.equal(choosePair(mls,tables.slice(0,1),now),null);
  assert.equal(choosePair(mls,[...tables,tables[0]],now),null);
});

const book='pinnacle+30';
const player=price=>({players:{0:{active:true,changedAt:iso(now-1000),price}}});
const fixture={fixtureId:'fixture',participant1Id:4,participant2Id:5,tournamentId:17,
  sportId:10,statusId:0,startTime:iso(game.time),bookmakerOdds:{[book]:{bookmakerIsActive:true,
    suspended:false,markets:{101:{marketActive:true,outcomes:{103:player(4),101:player(2),102:player(3)}}}}}};
const names={4:'ABC',5:'DEF'};
test('identidad exacta, orden 1X2, suspensiones y partidos iniciados',()=>{
  assert.equal(matchEvent(fixture,1,names,[game]),game);
  assert.equal(matchEvent(fixture,1,names,[game,game]),null);
  assert.equal(matchEvent(fixture,1,{4:'DEF',5:'ABC'},[game]),null);
  assert.equal(matchEvent(fixture,1,names,[{...game,time:game.time+60000}]),null);
  const [h,x,a]=prices(fixture,book,now).fair;
  assert.ok(h>x && x>a);
  assert.equal(prices(fixture,book,game.time),null);
  const copy=structuredClone(fixture);
  copy.bookmakerOdds[book].markets[101].outcomes[101].players[0].active=false;
  assert.equal(prices(copy,book,now),null);
});

test('reserva, pausa y tres peticiones facturables como máximo',async()=>{
  const sub={request_count:1,request_limit:250,last_request:iso(now-100),
    sport_ids:[10],is_active:true,subscription_id:'id',bookmakers:{[book]:{}}};
  assert.equal(permission(sub,now),'cooldown');
  assert.equal(permission({...sub,request_count:233},now),'reserve');
  sub.last_request=iso(now-day);
  const pages=[{subscriptions:[sub],current_subscription_id:'id',api_key:'PRIVATE'},
    [{categorySlug:'england',tournamentSlug:'premier-league',tournamentId:17}],names,[fixture]];
  const result=await odds('PRIVATE',[game],async()=>Response.json(pages.shift()),()=>now);
  assert.equal(result.coverage.billable,3);
  assert.equal(result.quotes.size,1);
  assert.ok(!JSON.stringify([...result.quotes]).includes('PRIVATE'));
});

test('429 corta consultas, nunca repite ni expone excepciones',async()=>{
  const {coverage}=await bzzoiro('PRIVATE',now,async()=>new Response('PRIVATE',{status:429}),async()=>{});
  assert.equal(coverage.status,'http_429');
  assert.equal(coverage.calls,4);
  assert.ok(!JSON.stringify(coverage).includes('PRIVATE'));
});

test('probabilidades reproducibles y registro solo antes del inicio',()=>{
  assert.deepEqual(forecast(0,0),[0,1,0]);
  assert.equal(forecast(null,1),null);
  assert.equal(prediction(game,[],null,now),null);
  const pred=prediction(game,profiles(games,now),prices(fixture,book,now),now);
  assert.ok(pred.delta);
  const revision='a'.repeat(40);
  const report={version:'football-shadow-v1',observedAt:iso(now),revision,events:[pred]};
  assert.equal(snapshot(report,revision,now).rows[0].market.book,book);
  assert.equal(snapshot(report,revision,game.time).rows.length,0);
  assert.equal(snapshot(report,'b'.repeat(40),now).status,'unverified');
});

test('muestra real inmutable del 21 de diciembre, sin asumir resultados futuros',async()=>{
  const {readFile} = await import('node:fs/promises');
  const data = JSON.parse(await readFile(new URL('../data/football_pilot_20261221.json',import.meta.url)));
  const at = Date.parse(data.observedAt);
  const sample = snapshot(data,data.revision,at);
  assert.equal(new Set(data.events.map(e=>e.id)).size,22);
  assert.equal(sample.rows.length,21);
  assert.equal(sample.rows.filter(r=>r.market).length,14);
  for (const e of data.events) {
    assert.ok(Date.parse(e.kickoff)>at);
    assert.ok(Number.isFinite(e.cornerProjection));
    if (e.market) {
      assert.ok(e.market.changedAt.every(t=>Date.parse(t)<=Date.parse(e.market.observedAt)));
      assert.ok(Date.parse(e.market.observedAt)<=at);
      assert.equal(e.market.period,'fulltime');
      assert.ok(e.delta.every((x,i)=>Math.abs(e.model[i]-e.market.fair[i]-x)<0.00001));
    }
  }
  assert.equal(data.events.find(e=>e.id===657412).model,null);
});

test('ficha sin descargar invalida la ventana aunque existan cuatro partidos útiles',()=>{
  assert.equal(profiles(games.map((g,i)=>({...g,incomplete:i===1})),now).length,0);
  assert.equal(profiles(games.map((g,i)=>({...g,incomplete:i===5})),now).length,2);
  assert.equal(profiles(games.map((g,i)=>i===1?{...g,xg:null}:g),now)[0].xg.n,4);
});

test('recupera una interrupción de red una vez sin sustituir el partido',async()=>{
  let requests=0;
  const fetcher=async path=>{
    const url = new URL(path);
    if (url.pathname.endsWith('/stats/')) {
      if (++requests===1) throw Error('timeout');
      const side={xg:{actual:0,estimated:false},corner_kicks:0};
      return Response.json({event_id:9,xg_estimated:false,stats:{home:side,away:side}});
    }
    const wanted=url.searchParams.get('status')==='finished' && url.searchParams.get('league_id')==='19';
    return Response.json({results:wanted?[{...row,league_id:19,event_date:iso(now-day),status:'finished',home_score:1,away_score:1}]:[]});
  };
  const result=await bzzoiro('test',now,fetcher,async()=>{});
  assert.equal(requests,2);
  assert.equal(result.coverage.incomplete,0);
  assert.deepEqual(result.rows[0].xg,[0,0]);
});
