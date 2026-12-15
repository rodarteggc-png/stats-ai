import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {dataDir,readJsonLines,readLedgerRows} from './ledgerReport.mjs';
import {evidenceExclusion,priceExclusion,quoteExclusion,instant} from './backtest.js';
import {clvPct} from './captureClosingOdds.mjs';
import {computePnl} from './gradeLedger.mjs';

export function performanceData(dir=dataDir) {
  const read=name=>readJsonLines(path.join(dir,name+'.jsonl'));
  const health=read('shadow_health').at(-1) ?? null;
  const confirmations=new Map(), results=new Map(), last=new Map();
  for(const q of read('shadow_confirmations')) if(!confirmations.has(q.pickId)) confirmations.set(q.pickId,q);
  for(const r of read('shadow_results')) results.set(r.pickId,results.has(r.pickId)?null:r);
  for(const q of [...read('shadow_prices'),...read('closing_ledger')]) {
    const lag=instant(q.gameDate)-instant(q.capturedAt);
    if(lag>0 && lag<=5400000 && (!last.has(q.pickId)||instant(last.get(q.pickId).capturedAt)<instant(q.capturedAt))) last.set(q.pickId,q);
  }
  const seen=new Set();
  function project(r,shadow) {
    if(!r.id || seen.has(r.id)) throw new Error('Registro duplicado o sin identificador');
    seen.add(r.id);
    const q=r.priceObservation ?? (shadow?confirmations.get(r.id):null);
    const event=r.evidence?.espnEventId ?? (!shadow?q?.eventId:null);
    const final=shadow?results.get(r.id):r.status==='CLOSED'?{result:r.result,score:r.score,eventId:r.resultEventId,observedAt:r.closedAt,source:'espn'}:null;
    const reason=(shadow ? (r.source==='shadow'?quoteExclusion(r):'notOriginal') : priceExclusion(r)) ||
      evidenceExclusion({...r,priceObservation:q}) || (!event||q.eventId!==event?'wrongEvent':null);
    const settled=!reason && final?.source==='espn' && final.eventId===event &&
      instant(final.observedAt)>instant(r.gameDate) && /^\d+-\d+$/.test(final.score) && ['WON','LOST','PUSH'].includes(final.result);
    const close=last.get(r.id);
    const comparable=!reason && close && close.eventId===event && close.provider===q.provider &&
      close.source===q.source && close.pick===r.pick && close.observedGame===r.game &&
      instant(close.observedKickoff)===instant(r.gameDate) && instant(close.gameDate)===instant(r.gameDate)
      && instant(close.capturedAt)>instant(q.capturedAt) && !close.lineMoved && close.closingLine===(r.line??null);
    const pnl=settled && !shadow?computePnl(final.result,r.placedOdds,r.stakeUnits):null;
    const paired=settled && ['total','spread'].includes(r.market) && Math.abs(r.line%1)===0.5 &&
      r.rawProb>0 && r.rawProb<100 && Number.isFinite(q.oppositeOdds) && q.oppositeOdds>1;
    return {sport:r.evidence?.sport ?? ({Baloncesto:"nba","Fútbol":"soccer"}[r.sport] ?? r.sport?.toLowerCase()),market:r.market || "unknown",decision:shadow?r.decision:'official',veto:r.veto,
      game:r.game,pick:r.pick,start:r.gameDate,event,prob:r.prob,odds:r.placedOdds,
      reason:reason || (settled?null:final||results.has(r.id)?'unverifiedResult':'pending'),
      priceVerified:!reason,result:settled?final.result:null,clv:comparable?clvPct(r.placedOdds,close.closingOdds):null,
      stake:pnl===null?null:Number(r.stakeUnits),pnl,raw:paired?r.rawProb:null,
      marketProb:paired?q.oppositeOdds/(q.oppositeOdds+q.closingOdds):null};
  }
  return {health,official:readLedgerRows(dir).map(r=>project(r,false)),shadow:read('shadow_picks').map(r=>project(r,true))};
}
if(process.argv[1]===fileURLToPath(import.meta.url)) {
  fs.writeFileSync(path.resolve(dataDir,'../public/performance.json'),JSON.stringify(performanceData())+'\n');
}
