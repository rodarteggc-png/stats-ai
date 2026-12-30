import {liveBoard,verifyLines,inspectLine} from '../api/_lib/parlayLines.js';
import {bridgeXg} from './football/bridge.mjs';
// Casos de software aislados. Ningún ejemplo alimenta las publicaciones o el rendimiento.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {leg,joint,study,version,when,iso,day,mxDay,comparePrice,currentTickets,sensitivity,exposure,quality,marketState} from '../src/utils/parlays.js';
import {auditParlayLegs} from '../src/utils/parlayAuditor.js';
import {forecast,finalEvidence} from './football/pilot.mjs';
import {candidates,footballGames,usGames,usFinals,newTickets,settle,performance} from './parlayEngine.mjs';
import {review,confirm,run} from './parlays.mjs';
import {menu,digest,auditModel} from '../api/_lib/parlayMenu.js';
import {extractTicketSelections} from '../api/_lib/parlayLive.js';

const now=when('2026-12-20T22:00Z'), revision='a'.repeat(40), observedAt=iso(now-1000);
function checkedNba(g) {
  return {...g,availability:{event:g.event,start:g.start,ids:g.ids.map(String),status:'ok',
    officialAt:observedAt,checkedAt:observedAt,espnAt:observedAt,sleeperAt:observedAt}};
}
const start=iso(now+4*3600000), date=mxDay(when(start)), rates=[1.65,1.3];
const game={event:'bz-67',league:2,sport:'football',source:'bzzoiro',start,observedAt,ids:[10,11],
  home:'Equipo A',away:'Equipo B',model:forecast(...rates),rates,n:[5,4]};
const games=[game,{...game,event:'bz-68',home:'Equipo C',away:'Equipo D',ids:[12,13]}];
const tickets=candidates(games,now,revision), same=tickets.find(t=>t.kind==='same');
const feed={version,asOf:iso(now),tickets,games};
const report={version:'football-shadow-v1',revision,observedAt,order:['home','draw','away'],
  events:[{id:67,league:2,kickoff:start,xgSource:'bzzoiro',home:game.home,away:game.away,n:game.n,model:game.model}],
  tables:game.ids.map((id,i)=>({id,team:i?game.away:game.home,league:2,provider:'bzzoiro',last:iso(now-day),
    xg:{n:game.n[i],for:rates[i],against:rates[1-i]}}))};
const selections=['double_chance','goals_over_under'].map((market,i)=>({
  homeTeam:game.home,awayTeam:game.away,sport:'football',date,market,selection:i?'over':'home_draw',line:i?1.5:null
}));

test('mismo juego coincide con la suma de marcadores en los dos lados y el empate',()=>{
  for (const [market,side] of [['dc','home'],['dc','away'],['winner','home'],['winner','away'],['winner','draw']]) {
    const legs=[leg(game,market,side),leg(game,'goals','over')];
    let p=0;
    for (let i=0,h=Math.exp(-rates[0]);i<50;i++,h*=rates[0]/i)
      for (let j=0,a=Math.exp(-rates[1]);j<50;j++,a*=rates[1]/j)
        if (i+j>1 && (i===j?market==='dc'||side==='draw':i>j?side==='home':side==='away')) p+=h*a;
    const result=study(legs,games);
    assert.ok(Math.abs(result.p-p)<0.000011);
    assert.equal(joint([...legs].reverse(),games),result.p);
    assert.notEqual(result.p,legs[0].p*legs[1].p);
    assert.deepEqual(result.without,[legs[1].p,legs[0].p]);
    assert.deepEqual([result.stake,result.ev,result.offeredOdds,result.approved],[null,null,null,false]);
  }
});

test('evita duplicados, equipos compartidos, mercados ajenos y líneas alteradas',()=>{
  const [a,b]=same.legs;
  const shared={...games[1],home:game.home};
  for(const pair of [[a,a],[a,leg(game,'winner','away')],[a,{...b,line:2.5}],[a,{...b,period:'1H'}],
      [a,null],[a,{...b,p:0.5}],[a,leg(shared,'dc','home')]])
    assert.equal(study(pair,[game,shared]),null);
  assert.equal(joint([a,b],[game,game]),null);
  assert.equal(leg(game,'cards','over'),null);
  assert.equal(newTickets(tickets,[...tickets,...tickets]).length,0);
  assert.equal(review(same,[{...game,ids:[10,12]}],now),null);
  assert.equal(review(same,[{...game,start:iso(when(start)+1)}],now),null);
});

test('rechaza xG incompleto, obsoleto, contradicciones, ambigüedad y cambios de muestra',()=>{
  assert.deepEqual(footballGames(report,now),[{...game,xg:report.tables.map(t=>({last:t.last,...t.xg}))}]);
  for(const tables of [[],[...report.tables,report.tables[0]],...[
    {xg:null},{xg:{n:1,for:1,against:1}},{xg:{n:5,for:2,against:1}},{last:iso(now-61*day)},{league:1}
  ].map(change=>[{...report.tables[0],...change},report.tables[1]])]) {
    assert.deepEqual(footballGames({...report,tables},now),[]);
  }
  assert.deepEqual(footballGames({...report,observedAt:iso(now+1)},now),[]);
  assert.deepEqual(footballGames({...report,events:[...report.events,...report.events]},now),[]);
});

test('NBA solo con respaldo de equipos, hora, cuotas y ratings. Mixto independiente solo el mismo día',()=>{
  const r={event:'nba-7',sport:'nba',market:'moneyline',line:null,side:'home',base:0.65,provider:'espn',
    observedAt,prices:[-145,125],start,teamNames:['Equipo E','Equipo F'],
    evidence:{eventId:'nba-7',espnEventId:'7',teams:[{id:'1'},{id:'2'}],oddsFetchedAt:observedAt},
    ratings:{teams:[{source:'live-espn'},{source:'live-espn'}]}};
  const valid=usGames([r],[],now);
  assert.equal(valid.length,1);
  for (const change of [{teamNames:null},{prices:[]},{ratings:null},{evidence:{}},{observedAt:iso(now-day)}])
    assert.deepEqual(usGames([{...r,...change}],[],now),[]);
  assert.equal(marketState(valid[0],now),'nba_missing');
  const mixed=candidates([...games,...valid.map(checkedNba)],now,revision).find(t=>t.kind==='mixed');
  assert.equal(mixed.method,'independence');
  assert.equal(mixed.p,Number((mixed.legs[0].p*0.65).toFixed(6)));
  assert.ok(!candidates([...games,{...valid[0],start:iso(now+day)}],now,revision).some(t=>t.kind==='mixed'));
  assert.deepEqual(usFinals([{source:'espn',event:'nba-7',score:[91,91]}]),[]);
});

test('caducidad, reloj CDMX, precio decimal manual sin guardar y comandos sin IA',()=>{
  assert.equal(date,'2026-12-20');
  assert.equal(currentTickets(feed,now).length,2);
  assert.deepEqual(currentTickets(feed,when(start)),[]);
  assert.deepEqual(currentTickets({...feed,asOf:iso(now-day)},now),[]);
  assert.deepEqual(currentTickets({...feed,tickets:[{...same,p:0.99}]},now),[]);
  assert.match(menu('mismo juego hoy',now,feed),/Marcadores conjuntos/);
  assert.match(menu('sgp '+date,now,feed),new RegExp(same.id));
  assert.match(menu('mañana',now,feed),/Sin combinaciones/);
  assert.match(menu('validar '+same.id+' 2,10',now,feed),/sin verificar/);
  assert.match(menu('validar '+same.id,when(start),feed),/iniciado/);
  assert.match(menu('historial',now,feed,performance(tickets,[],[])),/2 registrados/);
  assert.match(digest(now,feed),/2 combinaciones/);
  assert.equal(digest(when(start),feed),null);
  for(const value of [null,'',1,'-125','+125','2x','1.2.0']) assert.equal(comparePrice(same.p,value),null);
  assert.equal(comparePrice(same.p,'2.00').verified,false);
});

test('foto o texto con fecha, identificación y línea exactas. Rechaza sustituciones',async()=>{
  const fetcher=async()=>Response.json({candidates:[{content:{parts:[{text:JSON.stringify({selections,combinedOdds:'2.05',tooMany:false})}]}}]});
  const parsed=await extractTicketSelections({text:'test'},'test',fetcher);
  assert.match(auditModel(parsed,now,feed),/2.05 sin verificar/);
  assert.equal(auditParlayLegs(parsed,feed,now).p,same.p);
  assert.equal(auditParlayLegs(parsed,{...feed,games:[...games,game]},now),null);
  assert.equal(auditParlayLegs(parsed,feed,when(start)),null);
  for(const change of [{date:null},{line:2.5},{sport:null},{awayTeam:'Equipo C'},{market:'corners'}])
    assert.equal(auditParlayLegs([parsed[0],{...parsed[1],...change}],feed,now),null);
});

test('publicación previa, resultado confirmado e historial íntegro del boleto',()=>{
  const later=when(start)+7200000;
  const finals=finalEvidence([{id:67,league:2,time:when(start),home:game.home,away:game.away,
    h:10,a:11,final:{winner:'home',over15:false}}],new Set([game.event]),later);
  assert.deepEqual(confirm([same],[],[],revision,now),[]);
  assert.deepEqual(confirm([same],[same],[],revision,later),[]);
  assert.deepEqual(confirm([same],[{...same,p:0.1}],[],revision,now),[]);
  const [proof]=confirm([same],[same],[],revision,now+1000);
  assert.equal(settle(same,finals,null,later),null);
  assert.equal(settle(same,finals,{...proof,publishedBy:start},later),null);
  assert.equal(settle(same,[...finals,...finals],proof,later),null);
  for(const change of [{start:iso(now)},{winner:null},{ids:[11,10]},{over15:null},{observedAt:start}])
    assert.equal(settle(same,[{...finals[0],...change}],proof,later),null);
  const result=settle(same,finals,proof,later);
  assert.equal(result.won,false);
  const {total}=performance(tickets,[result],[proof]);
  assert.deepEqual([total.settled,total.pending,total.missedOne,total.roi,total.brier],[1,1,1,null,same.p**2]);
});

test('capturas repetidas no reescriben el origen ni duplican resultados. Lectura por defecto',()=>{
  const dir=mkdtempSync(join(tmpdir(),'parlay-test-'));
  try {
    const opts={report,dir,output:dir,revision,now};
    assert.equal(run(opts).status.new,1);
    const path=join(dir,'parlay_ledger.jsonl');
    assert.equal(existsSync(path),false);
    assert.equal(run({...opts,apply:true,revision:'b'.repeat(40)}).status.new,0);
    run({...opts,apply:true});
    const raw=readFileSync(path,'utf8');
    const next={...opts,apply:true,now:now+60000,previous:[JSON.parse(raw)]};
    assert.equal(run(next).status.confirmed,1);
    assert.equal(run(next).status.confirmed,0);
    const later=when(start)+7200000;
    const final={...report,observedAt:iso(later),events:[],parlayFinals:[
      {...game,winner:'home',over15:true,observedAt:iso(later)}]};
    const end={...next,now:later,report:final};
    assert.equal(run(end).status.graded,1);
    assert.equal(run(end).status.graded,0);
    assert.equal(readFileSync(path,'utf8'),raw);
    assert.equal(existsSync(join(dir,'pick_ledger.jsonl')),false);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('webhook privado responde desde el corte sin consultar IA ni enviar a grupos',async t=>{
  const sent=[];
  t.mock.method(globalThis,'fetch',async (input,opts)=>{
    assert.equal(new URL(input).hostname,'api.telegram.org');
    sent.push(JSON.parse(opts.body));
    return Response.json({ok:true});
  });
  Object.assign(process.env,{TELEGRAM_VIP_CHAT_ID:'123',TELEGRAM_WEBHOOK_SECRET:'test-only',TELEGRAM_BOT_TOKEN:'test'});
  const {default:handler}=await import('../api/webhook.js');
  for (const text of ['/parley ayuda','/parlay historial','/parlay mismo']) {
    const res={status(code){assert.equal(code,200);return this;},send(){}};
    await handler({method:'POST',headers:{'x-telegram-bot-api-secret-token':'test-only'},
      body:{message:{from:{id:123},chat:{id:123,type:'private'},text}}},res);
  }
  assert.equal(sent.length,3);
  assert.ok(sent.every(r=>String(r.chat_id)==='123'));
  assert.match(sent[0].text,/Laboratorio/);
  assert.match(sent[1].text,/Historial experimental/);
});

import {baseballSnapshots,baseballGames,baseballFinal,baseballFinals} from './parlayBaseball.mjs';

function gridironSample(sport='nfl',id='9',base=0.4) {
  const event=sport+'-'+id;
  return {event,sport,market:'spread',line:-3.5,side:'home',base,provider:'espn',
    observedAt,prices:[-110,-110],start,teamNames:['Local '+id,'Visita '+id],
    evidence:{sport,eventId:event,espnEventId:id,observedAt,oddsFetchedAt:observedAt,
      espnLeague:sport==='nfl'?'nfl':'college-football',
      teams:['1','2'].map(k=>({id:id+k,ypp:5,yppAllowed:6,turnoverDiff:0,hoursBetweenStarts:100,
        statsAt:observedAt,injuriesAt:sport==='nfl'?observedAt:null}))}};
}

test('NFL y NCAAF solo aceptan datos previos completos, hándicap de medio punto y evidencia inequívoca',()=>{
  const r=gridironSample(), [g]=usGames([r],[],now);
  assert.equal(leg(g,'winner','home'),null);
  assert.equal(leg(g,'spread','away').line,3.5);
  for (const change of [{line:0},{line:-3},{line:'-3.5'},{market:'moneyline'},{prices:[null,-110]},
    {evidence:{...r.evidence,teams:[]}},{evidence:{...r.evidence,oddsFetchedAt:iso(now-1000000)}}])
    assert.deepEqual(usGames([{...r,...change}],[],now),[]);
  for (const field of ['statsAt','ypp','yppAllowed','turnoverDiff','injuriesAt','hoursBetweenStarts']) {
    const bad=structuredClone(r);
    bad.evidence.teams[0][field]=null;
    assert.deepEqual(usGames([bad],[],now),[]);
  }
  assert.deepEqual(usGames([r,{...r,line:5.5}],[],now),[]);
  assert.equal(usGames([gridironSample('ncaaf')],[],now).length,1);
});

test('no cambia el hándicap registrado y liquida la línea de cada lado incluso con empate NFL',()=>{
  const gs=usGames([gridironSample(),gridironSample('nfl','8',0.7)],[],now).map(checked);
  const [ticket]=candidates(gs,now,revision);
  assert.equal(ticket.kind,'nfl');
  assert.deepEqual(ticket.legs.map(l=>l.line),[-3.5,3.5]);
  assert.equal(review(ticket,[{...gs[0],line:-4.5},gs[1]],now),null);
  const [proof]=confirm([ticket],[ticket],[],revision,now);
  const end=when(start)+5*3600000;
  const result=homeScore=>usFinals(gs.map((g,i)=>({source:'espn',event:g.event,start,teamIds:g.ids,
    observedAt:iso(end),score:i?[homeScore,20]:[17,17]})));
  assert.equal(settle(ticket,result(24),proof,end).won,true);
  assert.equal(settle(ticket,result(23),proof,end).won,false);
  assert.equal(settle(ticket,result(23).slice(0,1),proof,end),null);
  const data={...feed,games:gs,tickets:[ticket]};
  const parsed=ticket.legs.map(l=>({date,sport:l.sport,homeTeam:l.home,awayTeam:l.away,market:'spread',
    selection:l.side,line:l.line}));
  assert.equal(auditParlayLegs(parsed,data,now).p,ticket.p);
  parsed[0].line*=-1;
  assert.equal(auditParlayLegs(parsed,data,now),null);
  assert.match(menu('nfl',now,data),/\+3.5 puntos/);
});

function mlbSample() {
  return {id:'mlb-90',gameDate:start,home:{mlbId:5,name:'Rojo',pitcher:{id:17}},
    away:{mlbId:6,name:'Azul',pitcher:{id:18}},
    parlayEvidence:{type:'R',espnStart:start,matches:1,records:[{wins:12,losses:8},{wins:10,losses:9}]},
    espnBook:{provider:'book',moneyline:{home:{line:null,american:-110},away:{line:null,american:105}}},
    evidence:{sport:'mlb',eventId:'mlb-90',espnEventId:'80',espnTeamIds:['1','2'],observedAt,
      oddsFetchedAt:observedAt,teams:[5,6].map(id=>({id,starter:id+12,whip:1.2,bullpenWhip:1.3,ops:0.65}))}};
}

test('MLB no admite datos ausentes, juegos ambiguos, abridores distintos ni marcadores provisionales',async()=>{
  const m=mlbSample();
  const [g]=baseballSnapshots([m],now);
  assert.deepEqual(g.starters,[17,18]);
  for (const change of [{type:'S'},{matches:2},{espnStart:iso(now)},{records:[{},{}]}])
    assert.deepEqual(baseballSnapshots([{...m,parlayEvidence:{...m.parlayEvidence,...change}}],now),[]);
  for (const field of ['starter','ops','whip','bullpenWhip']) {
    const bad=mlbSample();
    bad.evidence.teams[0][field]=null;
    assert.deepEqual(baseballSnapshots([bad],now),[]);
  }
  assert.deepEqual(baseballGames([{observedAt:iso(now),games:[g]},{observedAt:iso(now),games:[]}],now),[]);
  const mixed=candidates([game,g],now,revision).find(t=>t.kind==='mixed');
  assert.equal(review(mixed,[game,{...g,starters:[77,18]}],now),null);
  const end=when(start)+5*3600000;
  const payload={gamePk:90,gameData:{game:{type:'R',pk:90},datetime:{dateTime:start},
    status:{abstractGameState:'Final',detailedState:'Final'},teams:{home:{id:5},away:{id:6}}},
    liveData:{linescore:{currentInning:10,teams:{home:{runs:2},away:{runs:1}}},
      boxscore:{teams:{home:{team:{id:5},pitchers:[17]},away:{team:{id:6},pitchers:[18]}}}}};
  const [final]=await baseballFinals([mixed],[],()=>end,async()=>Response.json(payload));
  assert.equal(final.winner,'home');
  const [proof]=confirm([mixed],[mixed],[],revision,now);
  const soccer={...game,observedAt:iso(end),winner:'home'};
  assert.equal(settle(mixed,[soccer,final],proof,end).won,true);
  assert.equal(settle(mixed,[soccer,{...final,starters:[99,18]}],proof,end),null);
  payload.liveData.linescore.currentInning=7;
  assert.equal(baseballFinal(payload,end),null);
  payload.liveData.linescore.currentInning=9;
  payload.gameData.status.detailedState='Suspended';
  assert.equal(baseballFinal(payload,end),null);
});

test('cinco deportes, diez parejas distintas, consulta por deporte y fecha, sin mezclar mercados del mismo partido',()=>{
  const gs=[game,...usGames([gridironSample(),gridironSample('ncaaf','7')],[],now).map(checked),
    ...baseballSnapshots([mlbSample()],now),
    checkedNba({...game,event:'nba-7',sport:'nba',league:'nba',source:'espn-nba',home:'Verde',away:'Blanco',model:[0.6,null,0.4]})];
  const ts=candidates(gs,now,revision);
  const mixed=ts.filter(t=>t.kind==='mixed');
  const data={...feed,tickets:ts,games:gs};
  assert.equal(mixed.length,10);
  assert.equal(Object.keys(performance(ts,[],[]).byPair).length,10);
  assert.equal(newTickets(ts,candidates([...gs].reverse(),now,revision)).length,0);
  assert.equal(currentTickets(data,now).length,ts.length);
  assert.equal(ts.filter(t=>t.kind==='same').length,1);
  assert.match(menu('mixto nfl nba hoy',now,data),/NBA \+ NFL/);
  assert.match(menu('mixto mlb ncaaf',now,data),/MLB \+ NCAAF/);
  assert.match(menu('mixto nba nfl mañana',now,data),/Sin combinaciones/);
  assert.match(menu('cobertura',now,data),/Mixtos disponibles · 10/);
});

function eventFor(g,line=g.line) {
  const point=x=>({close:{line:String(x),odds:'-110'}});
  return {id:g.event.split('-')[1],date:g.start,competitions:[{
    status:{type:{state:'pre'}},
    competitors:g.ids.map((id,i)=>({team:{id},homeAway:i?'away':'home'})),
    odds:[{provider:{name:g.book},pointSpread:{home:point(line),away:point(-line)}}]
  }]};
}
function checked(g) {return {...g,check:inspectLine(g,[eventFor(g)],now)};}

test('consulta CDMX devuelve la fecha más próxima aunque el registro sea anterior',()=>{
  const later=games.map(g=>({...g,event:g.event+'0',start:iso(when(start)+day)}));
  const upcoming=candidates(later,now,revision);
  const data={...feed,games:[...games,...later],tickets:[...upcoming,...tickets]};
  for (const cmd of ['','2','fútbol','hoy']) {
    assert.match(menu(cmd,now,data),new RegExp(tickets[0].id));
    assert.ok(!menu(cmd,now,data).includes(upcoming[0].id));
  }
  assert.match(menu('mañana',now,data),new RegExp(upcoming[0].id));
  assert.match(menu('2026-02-30',now,data),/Fecha inválida/);
  assert.match(menu('mixto nba desconocido',now,data),/Laboratorio/);
  assert.match(menu('riesgo hoy',now,data),/2 de 2/);
  const r=exposure(tickets);
  assert.deepEqual([r.games,r.total,r.unique,r.shared.length,r.shared[0].count],[2,4,3,1,2]);
  assert.deepEqual(performance(tickets,[],[]).exposure[date],r);
  assert.match(quality(same.legs[0],game,now),/5\/4 partidos/);
});

test('suspende el spread vencido, entero, cambiado o sin confirmar y protege el original', async()=>{
  const rows=[gridironSample(),gridironSample('nfl','8',0.7)];
  const gs=usGames(rows,[],now).map(checked);
  const original=candidates(gs,now,revision);
  const data={...feed,games:gs,tickets:original};
  const before=JSON.stringify(data);
  assert.equal(original.length,1);
  assert.equal(marketState(gs[0],now+900000),'unverified');
  assert.equal(marketState({...gs[0],check:{...gs[0].check,at:iso(when(start)-15*60000)}},when(start)-10*60000),'unverified');
  assert.equal(marketState({...gs[0],check:{...gs[0].check,at:iso(now+1)}},now),'unverified');
  assert.equal(marketState({...gs[0],check:gs[1].check},now),'unverified');
  const selected=original[0].legs.map(l=>({sport:l.sport,market:'spread',selection:l.side,line:l.line,
    date,homeTeam:l.home,awayTeam:l.away}));
  let calls=0;
  const read=line=>async()=>{calls++;return Response.json({events:gs.map(g=>eventFor(g,line))});};
  for (const line of [-3,-4.5,3.5]) {
    const result=await liveBoard(data,read(line),()=>now);
    assert.equal(result.tickets.length,0);
    assert.equal(result.paused.length,1);
    assert.equal(candidates(result.games,now,revision).length,0);
    assert.equal(auditParlayLegs(selected,result,now),null);
    assert.match(menu('validar '+original[0].id,now,result),/cambió el hándicap/);
    assert.equal((await liveBoard(result,read(-3.5),()=>now)).tickets[0].id,original[0].id);
  }
  assert.equal(calls,6);
  const outage=await liveBoard(data,async()=>{throw Error('offline')},()=>now);
  assert.equal(outage.tickets.length,0);
  assert.equal(JSON.stringify(data),before);
});

test('revisión exige el mismo evento, hora, lados, casa y ambos precios anteriores al inicio',async()=>{
  const [g]=usGames([gridironSample()],[],now);
  for(const mutate of [
    e=>e.id='1', e=>e.date=iso(when(start)+1000), (_,c)=>c.status.type.state='in',
    (_,c)=>c.status.type.name='STATUS_POSTPONED',
    (_,c)=>c.competitors[0].team.id='1',(_,c)=>c.odds[0].provider.name='other',
    (_,c)=>c.odds.push(...c.odds),(_,c)=>delete c.odds[0].pointSpread.away.close.odds,
    (_,c)=>c.odds[0].pointSpread.away.close.line='-3.5'
  ]) {
    const e=eventFor(g);
    mutate(e,e.competitions[0]);
    assert.notEqual(inspectLine(g,[e],now).status,'observed');
  }
  const [stale]=await verifyLines([g],async()=>Response.json({events:[eventFor(g)]},{headers:{age:'1800'}}),()=>now);
  assert.equal(marketState(stale,now),'unverified');
});

test('el enlace de xG respeta revisión, muestra, liga, orden, identidad única y fuente primaria',()=>{
  const m={id:'soccer-101',gameDate:start,leagueCode:'por.1',home:{name:game.home,espnId:'11'},away:{name:game.away,espnId:'12'}};
  const input=structuredClone(report);
  input.events[0].teamIds=game.ids;
  const apply=(rows,d=input)=>bridgeXg(rows,d,revision,now);
  const row={...m};
  assert.equal(apply([row]).linked.length,1);
  assert.equal(row.teamXg.home.xgFor,rates[0]);
  assert.equal(row.teamXg.away.id,game.ids[1]);
  assert.equal(apply([row]).primary,1);
  for(const extra of [{leagueCode:'mex.w.1'},{gameDate:iso(when(start)+1)},{home:m.away,away:m.home},
    {isPostponed:true},{home:{...m.home,espnId:'2994'}}]) assert.equal(apply([{...m,...extra}]).linked.length,0);
  assert.equal(apply([{...m},{...m}]).linked.length,0);
  for(const extra of [{revision:'b'.repeat(40)},{observedAt:iso(now-day)},{events:report.events},
    {tables:[...input.tables,input.tables[0]]},{events:[...input.events,{...input.events[0],id:811}]}])
    assert.equal(apply([{...m}],{...input,...extra}).linked.length,0);
});

test('sensibilidad usa el mismo lado y línea, sin completar ausencias ni mezclar juegos correlacionados',()=>{
  const sample={...gridironSample(),defense:0.3};
  const gs=usGames([sample,gridironSample('nfl','8',0.7)],[],now).map(checked);
  const [t]=candidates(gs,now,revision);
  assert.deepEqual(sensitivity(t,gs),['Con el modelo defensivo solo en la selección 2, el boleto pasa de 42.0% a 49.0%.']);
  assert.deepEqual(sensitivity(same,games),[]);
  assert.deepEqual(sensitivity(t,gs.map(g=>({...g,line:4.5}))),[]);
});
