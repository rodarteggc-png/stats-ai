import {legReview} from './aiReview.mjs';
import {analysisIndex} from './analysisIndex.mjs';
import {studyReport} from './marketStudy.mjs';
import {dataQuality} from './dataQuality.mjs';
import {sameBook,sameEvent,teamLabel,decimal} from '../src/utils/espnEvidence.js';
import {verifyFinal} from './shadowFinal.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {dataDir,readJsonLines,readLedgerRows} from './ledgerReport.mjs';
import {evidenceExclusion,priceExclusion,quoteExclusion,instant} from './backtest.js';
import {clvPct} from './captureClosingOdds.mjs';
import {runKey} from './publicationProof.mjs';
import {challenger,spec} from '../src/utils/challenger.js';
import {compare} from '../src/utils/performance.js';
import {parsePickMarket} from '../src/utils/pickMarket.js';
import {computePnl,gradePick} from './gradeLedger.mjs';

function evaluatePair(r,receipt,final,settled,duplicate) {
  const c=r.challenger;
  if (!c || c.experimentId!==spec.id || c.baselineVersion!==spec.baselineVersion) return {};
  const ab={baselineVersion:c.baselineVersion,predicted:false,reason:null};
  const exclude=reason=>({experiment:spec.id,ab:{...ab,reason}});
  if (duplicate) return exclude('duplicateDecision');
  // Usar solo la evidencia que se escribió con la predicción inicial.
  const checked=challenger(r,c.predictedAt,quoteExclusion(r) || evidenceExclusion(r));
  if (c.reason==='challengerFailed' && c.pB===null) return exclude(c.reason);
  if (Object.keys(checked).some(k=>checked[k]!==c[k])) return exclude('invalidPrediction');
  if (checked.reason) return exclude(checked.reason);
  ab.predicted=true;
  const published=instant(receipt?.publishedBy);
  // GitHub trunca a segundos. Usar el extremo superior para acreditar el inicio.
  if (!/^\d+$/.test(receipt?.jobId) || !(published+999>=instant(c.predictedAt))) return exclude('missingPublication');
  if (!(published+999<instant(r.gameDate))) return exclude('latePublication');
  if (final===undefined) return exclude('pending');
  if (!settled || !final || instant(final.observedAt)>instant(spec.resultCutoff)) return exclude('unverifiedResult');
  if (final.observedKickoff && instant(final.observedKickoff)!==instant(r.gameDate)) return exclude('reconciledKickoff');
  if (final.result==='PUSH') return exclude('PUSH');
  const market=parsePickMarket(r.pick,r.type,r.market);
  if (gradePick(market,...r.game.split(' vs '),...final.score.split('-'))!==final.result) return exclude('scoreMismatch');
  return {experiment:spec.id,ab:{...ab,pA:c.pA,pB:c.pB,pMarket:c.pMarket}};
}

export function performanceData(dir=dataDir) {
  const read=name=>readJsonLines(path.join(dir,name+'.jsonl'));
  const receipts=new Map();
  for (const item of read('shadow_publications')) {
    const key=runKey(item);
    receipts.set(key,receipts.has(key)?null:item);
  }
  const picks=read('shadow_picks');
  const keys=new Set(), duplicates=new Set();
  const decisionKey=r=>JSON.stringify([r.evidence?.espnEventId,r.market,teamLabel(r.selection ?? r.pick,r.evidence?.sport),r.line]);
  for(const r of picks) {
    for(const key of [r.id,decisionKey(r)]) {
      if(keys.has(key)) duplicates.add(key);
      keys.add(key);
    }
  }
  const health=read('shadow_health').at(-1) ?? null;
  const confirmations=new Map(), results=new Map(), last=new Map();
  for(const q of read('shadow_confirmations')) if(!confirmations.has(q.pickId)) confirmations.set(q.pickId,q);
  const scores=new Map();
  for(const r of read('shadow_results')) {
    results.set(r.pickId,results.has(r.pickId)?null:r);
    if (!scores.has(r.eventId)) scores.set(r.eventId,new Set());
    scores.get(r.eventId).add(r.score);
  }
  for(const q of [...read('shadow_prices'),...read('closing_ledger')]) {
    const lag=instant(q.gameDate)-instant(q.capturedAt);
    if(lag>0 && lag<=5400000 && (!last.has(q.pickId)||instant(last.get(q.pickId).capturedAt)<instant(q.capturedAt))) last.set(q.pickId,q);
  }
  const seen=new Set(), entries=[];
  function project(r,shadow) {
    if(!r.id || (!shadow && seen.has(r.id))) throw new Error('Registro duplicado o sin identificador');
    seen.add(r.id);
    const q=r.priceObservation ?? (shadow?confirmations.get(r.id):null);
    const event=r.evidence?.espnEventId ?? (!shadow?q?.eventId:null);
    const final=shadow?results.get(r.id):r.status==='CLOSED'?{result:r.result,score:r.score,eventId:r.resultEventId,observedAt:r.closedAt,source:'espn'}:null;
    const duplicate=shadow && (duplicates.has(r.id)||duplicates.has(decisionKey(r)));
    const reason=duplicate?'duplicateDecision':(shadow ? (r.source==='shadow'?quoteExclusion(r):'notOriginal') : priceExclusion(r)) ||
      evidenceExclusion({...r,priceObservation:q}) || (!event||q.eventId!==event?'wrongEvent':null);
    const detailed=shadow && (r.evidence?.espnLeague || final?.scheduledKickoff || final?.observedKickoff);
    const validFinal=!detailed || (verifyFinal({...r,priceObservation:q},final) &&
      instant(final.observedAt)>instant(final.observedKickoff) && /^\d+-\d+$/.test(final.score) &&
      gradePick(parsePickMarket(r.pick,r.type,r.market),...r.game.split(' vs '),...final.score.split('-'))===final.result);
    const finalValid=validFinal && (!shadow || scores.get(event)?.size===1) && final?.source==='espn' && final.eventId===event &&
      instant(final.observedAt)>instant(r.gameDate) && /^\d+-\d+$/.test(final.score) && ['WON','LOST','PUSH'].includes(final.result);
    const settled=finalValid && !reason;
    const shifted=settled && detailed && instant(final.observedKickoff)!==instant(r.gameDate);
    const close=last.get(r.id);
    const closingValid=close && event && close.eventId===event && sameBook(close.provider,r.oddsProvider) &&
      close.source==='espn_draftkings' && close.pick===r.pick && sameEvent(r,close) &&
      instant(close.observedKickoff)===instant(r.gameDate) && instant(close.gameDate)===instant(r.gameDate) &&
      instant(close.capturedAt)>instant(r.timestamp) &&
      (close.lineMoved || (Number.isFinite(close.closingOdds) && close.closingOdds>1)) &&
      (!shifted || (instant(close.capturedAt)<instant(final.observedKickoff) && instant(final.observedKickoff)-instant(close.capturedAt)<=5400000)) &&
      (close.lineMoved || !r.espnPrice || (close.side===r.espnPrice.side && close.market===r.market && close.period==='full_game' &&
        decimal(close.closingAmerican)===close.closingOdds));
    const comparable=!reason && closingValid && close.source===q.source && sameBook(close.provider,q.provider) &&
      instant(close.capturedAt)>instant(q.capturedAt) && !close.lineMoved && close.closingLine===(r.line??null);
    const pnl=settled && !shadow?computePnl(final.result,r.placedOdds,r.stakeUnits):null;
    const paired=settled && ['total','spread'].includes(r.market) && Math.abs(r.line%1)===0.5 &&
      r.rawProb>0 && r.rawProb<100 && Number.isFinite(q.oppositeOdds) && q.oppositeOdds>1;
    const pair=shadow ? evaluatePair(r,receipts.get(runKey(r)),final,settled,duplicate) : {};
    const view={...pair,...(shifted?{reconciledKickoff:final.observedKickoff}:{}),sport:r.evidence?.sport ?? ({Baloncesto:"nba","Fútbol":"soccer"}[r.sport] ?? r.sport?.toLowerCase()),market:r.market || "unknown",decision:shadow?r.decision:'official',veto:r.veto,
      game:r.game,pick:r.pick,start:r.gameDate,event,prob:r.prob,odds:r.placedOdds,
      reason:reason || (settled?null:final||results.has(r.id)?'unverifiedResult':'pending'),
      priceVerified:!reason,result:settled?final.result:null,clv:comparable?clvPct(r.placedOdds,close.closingOdds):null,
      stake:pnl===null?null:Number(r.stakeUnits),pnl,raw:paired?r.rawProb:null,
      marketProb:paired?q.oppositeOdds/(q.oppositeOdds+q.closingOdds):null};
    if (shadow) entries.push({row:r,q,final,finalValid,close,closingValid,view});
    return view;
  }
  const history=path.join(dir,'team_xg_history.json');
  let accumulation=null;
  if(fs.existsSync(history)) {
    const table=JSON.parse(fs.readFileSync(history,'utf8'));
    const teams=Object.values(table.teams).filter(t=>t.n>0);
    const fixtures=teams.flatMap(t=>t.fixtures.filter(f=>Number.isFinite(f.xgFor)).map(f=>f.fixtureId));
    accumulation={teams:teams.length,cornersOnly:Object.values(table.teams).filter(t=>t.n===0 && t.nCorners>0).length,events:new Set(fixtures).size,ready:teams.filter(t=>t.n>=3).length,
      at:table.generatedAtUtc ?? null};
  }
  const official=readLedgerRows(dir).map(r=>project(r,false)), shadow=picks.map(r=>project(r,true));
  const study=studyReport(entries,read('shadow_markets'),receipts);
  const quality=dataQuality(entries,health,accumulation);
  const analysis=analysisIndex(read,entries,quality.asOf??health?.observedAt);
  if (analysis.review) analysis.review.parlays=legReview(read('parlay_ledger'),read('parlay_results'),read('parlay_publications'),analysis.at);
  return {health,accumulation,study,quality,official,shadow,analysis};
}
if(process.argv[1]===fileURLToPath(import.meta.url)) {
  const data=performanceData();
  if (process.argv.includes('--study')) console.log(JSON.stringify(data.study,null,2));
  else if (process.argv.includes('--quality')) {
    const report=JSON.stringify(data.quality,null,2);
    console.log(report);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      '## Calidad de datos experimentales\n\n```json\n'+report+'\n```\n');
  } else if (process.argv.includes('--summary')) {
    const summary={lastScan:data.health?.observedAt ?? null,spec,...compare(data.shadow)};
    console.log(JSON.stringify(summary,null,2));
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      '## Comparativa A/B descriptiva\n\n```json\n'+JSON.stringify(summary,null,2)+'\n```\n');
  } else fs.writeFileSync(path.resolve(dataDir,'../public/performance.json'),JSON.stringify(data)+'\n');
}
