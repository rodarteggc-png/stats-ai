import test from 'node:test';
import assert from 'node:assert/strict';
import {challenge,movement,situation} from '../api/_lib/review.js';
import {volumeRows} from '../api/_lib/players.js';
import {registerLab,labReport,decisionAudit} from './prospectiveLab.mjs';
import {precisionReport} from './precisionReport.mjs';
import {analysisIndex} from './analysisIndex.mjs';
import {leg,customStudy,ticketAudit,iso,day} from '../src/utils/parlays.js';
import {forecast} from './football/pilot.mjs';

const now=Date.parse('2026-01-10T18:00Z'),start=iso(now+3600000),at=iso(now);
const original={at:iso(now-3600000),verified:true,decimal:2,provider:'DraftKings',fair:0.49};
const current={at,status:'price_changed',provider:'DraftKings',decimal:1.9,fair:0.51,line:2.5};
test('compara la misma casa y anula el cambio de precio si se mueve la línea',()=>{
  const compare=x=>movement(original,{...current,...x},2.5,now,Date.parse(start));
  assert.equal(compare({}).pricePct,-5);
  assert.equal(compare({}).fairChangePP,2);
  assert.equal(compare({provider:'otra'}),null);
  assert.equal(compare({at:iso(now-900000)}),null);
  assert.equal(compare({line:3.5}),null);
  const changed=compare({line:3.5,status:'line_changed'});
  assert.equal(changed.pricePct,null);
  assert.equal(changed.fairChangePP,null);
});
test('la revisión conserva el veto ante una comparación favorable',()=>{
  const item={market:'total',side:'over',line:2.5};
  const row={...item,decision:'rejected',modelAt:at,original,current};
  const [check]=challenge({checkedAt:at,game:{start},decisions:[row]},[{...item,at,source:'decision',comparison:{delta:0.1}}]);
  assert.equal(check.verdict,'vetado');
  assert.equal(check.approved,false);
  assert.equal(check.support.length,0);
});
test('calendario por fecha de CDMX y clima sin evento comprobado',()=>{
  const s=situation({game:{start,event:'nba-13',sport:'nba'},checkedAt:at,
    live:{teams:[{form:[{date:iso(now-day),home:false}]}]},atCapture:{weather:{windMph:9}}});
  assert.equal(s.teams[0].backToBack,true);
  assert.equal(s.teams[0].awayInSevenDays,1);
  assert.equal(s.teams[0].reports,null);
  assert.equal(s.travelKm,null);
  assert.equal(s.weather,null);
});
test('rechaza acta ajena, objetivos incompletos y recepciones imposibles',()=>{
  const g={id:'4',date:at,opponentId:'2',home:true,scored:7,conceded:0};
  const c={id:g.id,date:at,status:{type:{completed:true,state:'post'}},competitors:[
    {homeAway:'home',team:{id:'1'},score:'7'},{homeAway:'away',team:{id:'2'},score:'0'}]};
  const athlete={athlete:{id:'12',displayName:'Prueba'},stats:['3','2','-1']};
  const b={header:{id:g.id,competitions:[c]},boxscore:{players:[{team:{id:'1'},
    statistics:[{name:'receiving',labels:['TGTS','REC','YDS'],athletes:[athlete]}]}]}};
  assert.equal(volumeRows(b,'1',g,'nfl')[0].stats.YDS,-1);
  assert.equal(volumeRows(b,'1',{...g,scored:8},'nfl'),null);
  athlete.stats[0]='1';
  assert.deepEqual(volumeRows(b,'1',g,'nfl'),[]);
  athlete.stats[0]='';
  assert.deepEqual(volumeRows(b,'1',g,'nfl'),[]);
});
const key='nba/total/first';
const sample=()=>({event:'nba-test',sport:'nba',market:'total',window:'first',observedAt:at,start,
  base:0.6,marketProbability:0.5,prices:[-110,-110]});
const history=Array.from({length:30},(_,i)=>({key,event:String(i),knownAt:now-day,day:iso(now-(1+i%5)*day).slice(0,10),
  base:0.6,marketProbability:0.5,outcome:i%5<3?1:0}));
test('el ajuste exige 30 eventos y cinco fechas, excluye futuros, otros cortes y el mismo juego',()=>{
  const out=registerLab([sample()],[...history.slice(1),{...history[0],knownAt:now},{...history[0],key:'nba/total/T10'},
    {...history[0],event:'nba-test'}])[0];
  assert.equal(out.lab.training,29);
  assert.equal(out.lab.models.D,null);
  assert.equal(out.lab.models.E,null);
  registerLab([out],history);
  assert.equal(out.lab.training,29);
  assert.equal(registerLab([sample()],history.map(h=>({...h,day:'2026-01-08'})))[0].lab.weight,null);
  assert.equal(registerLab([{...sample(),start:at}],history)[0].lab,undefined);
});
test('Brier por pares, sin atribuir estimaciones antiguas o sin hora válida al laboratorio',()=>{
  const [row]=registerLab([sample()],history);
  assert.equal(row.lab.models.D,0.6);
  assert.equal(row.lab.models.E,0.6);
  const pair={...row,key,at,outcome:1,inputs:row};
  const noTraining={...pair,lab:registerLab([sample()],[])[0].lab};
  const [report]=labReport([pair,noTraining,{...pair,lab:{...row.lab,latest:at}},{...pair,lab:null}]).groups;
  assert.equal(report.excluded,1);
  assert.equal(labReport([{...pair,inputs:{...row,prices:null}}]).groups[0].excluded,1);
  assert.equal(report.events,2);
  assert.equal(report.models.find(m=>m.model==='A').n,2);
  assert.deepEqual(report.models.find(m=>m.model==='E'),{model:'E',n:1,brier:0.16,base:0.16,market:0.25});
  assert.equal(labReport([{...pair,lab:null}]).groups.length,0);
});
test('el filtro E se abstiene si discrepan los modelos o falta viento al aire libre',()=>{
  const r={...sample(),sport:'nfl',defense:0.4};
  const [out]=registerLab([r],history.map(h=>({...h,key:'nfl/total/first'})));
  assert.equal(out.lab.models.E,null);
  assert.ok(out.lab.objections.includes('model_disagreement'));
  assert.ok(out.lab.objections.includes('missing_weather'));
});
test('separa acierto de calidad de precio y exige publicación previa para la auditoría',()=>{
  const v={sport:'nba',market:'total',decision:'rejected',priceVerified:true,confirmed:true,clv:1,result:'LOST',event:'1'};
  const [a]=decisionAudit([v,{...v,clv:-1,result:'WON'},{...v,clv:null},{...v,confirmed:false}]);
  assert.equal(a.events,1);
  assert.equal(a.settled,3);
  assert.equal(a.comparable,2);
  assert.equal(a.positiveLost,1);
  assert.equal(a.negativeWon,1);
  assert.equal(a.meanClv,0);
  const id={runId:'3',attempt:'1',revision:'abc'};
  const audit=publishedBy=>analysisIndex(k=>k==='shadow_publications'?[{...id,jobId:'9',publishedBy}]:[],
    [{row:{...id,gameDate:start,timestamp:at},view:v}],iso(now+day)).audit[0];
  assert.equal(audit(start).settled,0);
  assert.equal(audit(iso(now+3000)).settled,1);
});
test('impacto de un boleto por marcador y bloqueo de duplicados, alteraciones y líneas suspendidas',()=>{
  const rates=[1.65,1.3];
  const g={event:'bz-67',sport:'football',league:2,source:'bzzoiro',start,observedAt:at,ids:[10,11],
    home:'Equipo A',away:'Equipo B',model:forecast(...rates),rates};
  const legs=[leg(g,'dc','home'),leg(g,'goals','over')];
  const t=customStudy(legs,[g],now);
  assert.equal(t.method,'score');
  assert.equal(t.audit.impact[0].dependent,true);
  assert.ok(Math.abs(t.audit.impact[0].conditionalLoss-(1-t.p/t.without[0]))<0.000001);
  assert.equal(t.audit.ev,null);
  assert.equal(ticketAudit({...t,p:0.9},[g],now),null);
  assert.equal(customStudy([legs[0],legs[0]],[g],now),null);
  assert.equal(customStudy(legs,[g],Date.parse(start)),null);
  const nfl={...g,sport:'nfl',event:'nfl-4',line:3.5,check:null};
  assert.equal(customStudy([legs[0],leg(nfl,'spread','home')],[g,nfl],now),null);
});

test('integración del registro con el informe, recibos de GitHub y final de ESPN',()=>{
  const id={revision:'abc',runId:'42',attempt:'1'};
  const event='nba-12';
  const [row]=registerLab([{...sample(),...id,event,window:'T90',market:'total',provider:'test',line:210.5,side:'over',
    id:['pre-v1',event,start,'total','T90'].join('|'),
    evidence:{oddsFetchedAt:at,eventId:event,espnEventId:'12',teams:[{id:'1'},{id:'2'}]}}],[]);
  const final={event,start,source:'espn',observedAt:iso(now+4*3600000),teamIds:['1','2'],score:[115,107]};
  const proof={...id,publishedBy:iso(now+10000),jobId:'30'};
  const history=[];
  const report=precisionReport([row],[final],[proof],x=>history.push(x));
  assert.equal(history[0].knownAt,Date.parse(final.observedAt));
  assert.equal(report.lab.groups[0].events,1);
  assert.equal(report.lab.groups[0].models[0].brier,0.16);
  assert.equal(precisionReport([row],[final],[{...proof,publishedBy:start}]).lab.groups.length,0);
  assert.equal(precisionReport([row],[{...final,observedAt:at}],[proof]).lab.groups.length,0);
});
