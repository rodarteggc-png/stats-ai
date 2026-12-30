import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { monitor, observe, xgHealth, report } from './monitor.mjs';
import { confirmedEntries } from './auditSync.mjs';
import { gradePick } from './gradeLedger.mjs';
import { extractClosing, parseLineNumber } from './captureClosingOdds.mjs';
import { fetchNbaSchedule } from '../src/services/nbaService.js';

const start=Date.parse('2026-12-01T20:00:00Z');
const now=start-3600000;
const stamp=new Date(now).toISOString();
const opp={id:'a',game:'Local A vs Visitante B',gameDate:new Date(start).toISOString(),
  sport:'Baloncesto',league:'NBA',pick:'UNDER 222.5 Pts',prob:'55%',odds:1.91,oddsProvider:'DraftKings',
  oddsSource:'espn',match:{id:'nba-123',oddsFetchedAt:stamp,evidence:{eventId:'nba-123',espnEventId:'123',observedAt:stamp}},
  vetoReason:'consensus_votes'};

test('rechaza observaciones futuras, vencidas o sin proveedor y nunca imputa una apuesta',()=>{
  assert.equal(observe(opp,start).error,'event');
  assert.equal(observe(opp,now-1).error,'event');
  assert.equal(observe({...opp,oddsProvider:null},now).error,'price');
  assert.equal(observe({...opp,match:{...opp.match,oddsFetchedAt:new Date(now-901000).toISOString()}},now).error,'price');
  assert.equal(observe(opp,now).row.stakeUnits,null);
  assert.equal(observe(opp,now).row.source,'shadow');
  assert.equal(observe(opp,now).row.id,observe({...opp,odds:2},now).row.id);
  assert.notEqual(observe(opp,now).row.id,observe({...opp,pick:'UNDER 221.5 Pts'},now).row.id);
});

test('la importación conserva la hora y evento originales sin inventarlos',()=>{
  const {match,...p}=opp;
  const a={...p,dispatchedToTelegram:true,source:'telegram',stakeUnits:1,timestamp:now,auditVersion:2};
  const [row]=confirmedEntries({a:{...a,oddsFetchedAt:stamp,evidence:match.evidence}},new Set());
  assert.equal(row.oddsFetchedAt,stamp);
  assert.deepEqual(row.evidence,match.evidence);
  assert.equal(confirmedEntries({a},new Set())[0].oddsFetchedAt,null);
});

test('no confunde equipo visitante con local por ciudad compartida ni convierte ausencia en cero',()=>{
  const m={kind:'spread',team:'Los Angeles Lakers',line:-2.5};
  const teams=['Los Angeles Clippers','Los Angeles Lakers'];
  assert.equal(gradePick(m,...teams,90,100),'WON');
  assert.equal(gradePick({...m,team:'Los Angeles'},...teams,90,100),null);
  assert.equal(gradePick(m,...teams,null,100),null);
  const close=extractClosing({pick:'Los Angeles Lakers -2.5 (Cubre Línea)'},{
    pointSpread:{away:{close:{line:'-2.5',odds:'-110'}},home:{close:{line:'+2.5',odds:'-105'}}}
  },...teams);
  assert.equal(close.closingOdds,1.909);
  assert.equal(parseLineNumber('  '),null);
  assert.equal(parseLineNumber('0'),0);
});

test('un error de calendario no equivale a cero partidos',async t=>{
  t.mock.method(globalThis,'fetch',async()=>new Response('',{status:503}));
  await assert.rejects(fetchNbaSchedule('20301201',{strict:true}),/503/);
});

test('salud de xG distingue tabla vacía, insuficiente y vencida',()=>{
  const table={schemaVersion:1,generatedAtUtc:stamp,teams:{}};
  assert.equal(xgHealth(table,now).status,'empty');
  table.teams.a={n:2,xgFor:1};
  assert.equal(xgHealth(table,now).status,'insufficient');
  table.teams.a.n=3;
  assert.equal(xgHealth(table,now).usable,1);
  assert.equal(xgHealth(table,now+49*3600000).usable,0);
});

test('seguimiento aislado, idempotente, con cuota discrepante y final de otro evento excluidos',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'monitor-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  let time=now, id='123';
  const scan=async opts=>{
    assert.equal(opts.monitorOnly,true);
    return {approvedOpps:[{...opp,pick:'OVER 222.5 Pts',vetoReason:null}],vetoedOpps:[opp],
      excluded:[],coverage:{},scheduleWarnings:[]};
  };
  const fetchImpl=async()=>Response.json({events:[{id,date:opp.gameDate,competitions:[{
    status:{type:{state:time<start?'pre':'post',completed:time>start}},
    competitors:[{homeAway:'home',team:{displayName:'Local A'},score:'90'},
      {homeAway:'away',team:{displayName:'Visitante B'},score:'100'}],
    odds:[{provider:{name:'DraftKings'},total:{under:{close:{line:'u222.5',odds:'-110'}},
      over:{close:{line:'o222.5',odds:'-120'}}}}]
  }]}]});
  const opts={dir,scan,fetchImpl,clock:()=>time,apply:true,force:true};
  await monitor({...opts,apply:false});
  assert.deepEqual(fs.readdirSync(dir),[]);
  const first=await monitor(opts);
  assert.deepEqual(first.priceChecks,{matched:1,differentQuote:1});
  time+=900000;
  assert.equal((await monitor(opts)).health.newEntries,0);
  time=start+10800000;
  id='other';
  assert.equal((await monitor(opts)).graded,0);
  id='123';
  const final=await monitor(opts);
  assert.equal(final.groups.approved.n,0);
  assert.equal(final.groups.rejected.wins,1);
  assert.equal((await monitor(opts)).graded,0);
  assert.ok(fs.readdirSync(dir).every(f=>f.startsWith('shadow_')));
});

test('una recuperación dentro de 15 minutos no sustituye una cuota ya observada',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'retry-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const row=observe(opp,now).row;
  const file=path.join(dir,'shadow_picks.jsonl');
  const original=JSON.stringify({...row,priceCheck:'missingPriceEvidence'})+'\n';
  fs.writeFileSync(file,original);
  const scan=async()=>({approvedOpps:[],vetoedOpps:[],excluded:[],scheduleWarnings:[]});
  const capture=async()=>({ok:true,record:{pickId:row.id,eventId:'123',provider:'DraftKings',
    source:'espn_draftkings',game:row.game,observedGame:row.game,pick:row.pick,
    gameDate:row.gameDate,observedKickoff:row.gameDate,capturedAt:new Date(now+1000).toISOString(),
    closingOdds:1.92,closingLine:222.5}});
  const opts={dir,scan,capture,apply:true,clock:()=>now+1000};
  assert.equal((await monitor({...opts,clock:()=>now+901000,apply:false})).retried,0);
  assert.equal((await monitor(opts)).priceChecks.differentQuote,1);
  assert.equal((await monitor(opts)).retried,0);
  assert.equal(fs.readFileSync(file,'utf8'),original);
});

test('Brier del mercado exige precio opuesto observado y compara la misma muestra',()=>{
  const row={...observe(opp,now).row,rawProb:60,priceCheck:'matched',
    priceObservation:{closingOdds:1.9,oppositeOdds:1.9}};
  const results=[{pickId:row.id,result:'WON'}];
  const c=report([row],results).comparison;
  assert.equal(c.market,0.25);
  assert.ok(c.raw<c.calibrated && c.calibrated<c.market);
  assert.equal(report([{...row,priceObservation:{closingOdds:1.9}}],results).comparison.market,null);
  assert.equal(report([{...row,line:222}],results).comparison.n,0);
  const close=extractClosing({pick:'OVER 222.5 Pts'},{
    total:{over:{close:{line:'o222.5',odds:'-110'}},under:{close:{line:'u224.5',odds:'-105'}}}
  },'Local A','Visitante B');
  assert.equal(close.oppositeOdds,null);
});

test('registra el motivo de una ventana vacía, sin inventar pronósticos ni impedir reintentos',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'window-check-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const id='nba-123';
  const event={id,start:opp.gameDate};
  const file=key=>path.join(dir,'shadow_'+key+'.jsonl');
  fs.writeFileSync(file('health'),JSON.stringify({observedAt:stamp,precisionEvents:[event,event]})+'\n');
  const opts={dir,clock:()=>now,apply:true,scan:async o=>{
    assert.equal(o.monitorOnly,true);
    return {eligible:{nba:[]},excluded:[{id,reasons:['starter_out']}]};
  }};
  assert.equal((await monitor({...opts,apply:false})).windowMisses,1);
  assert.equal(fs.existsSync(file('window_misses')),false);
  await monitor(opts);
  const row=JSON.parse(fs.readFileSync(file('window_misses')));
  assert.equal(row.window,'T90');
  assert.equal(row.reason,'excluded');
  assert.deepEqual(row.filters,['starter_out']);
  assert.equal(fs.existsSync(file('precision')),false);
  const retry=await monitor({...opts,clock:()=>now+60000,scan:async()=>({eligible:{nba:[]}})});
  assert.equal(retry.windowMisses,1);
  const reasons=fs.readFileSync(file('window_misses'),'utf8').trim().split('\n').map(s=>JSON.parse(s).reason);
  assert.deepEqual(reasons,['excluded','not_returned']);
});
