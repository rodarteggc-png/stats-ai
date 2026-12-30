import {aiReview} from './aiReview.mjs';
import {validLab,labReport} from './prospectiveLab.mjs';
import {daily} from './watchReport.mjs';
import {runKey} from './publicationProof.mjs';
import {decisionAudit} from './prospectiveLab.mjs';
// Proyección determinista del corte. Nunca escribe registros ni calcula nuevos picks.
import {precisionReport} from './precisionReport.mjs';
import {selection} from './bookBoard.mjs';
import {when,fresh,probability} from '../src/utils/parlays.js';
import {decimal} from '../src/utils/espnEvidence.js';

export function analysisIndex(read,entries,at) {
  const rows=read('shadow_precision'), now=when(at);
  const receipts=read('shadow_publications');
  const pairs=[];
  const history=precisionReport(rows,read('shadow_precision_results'),receipts,p=>pairs.push(p));
  const review=aiReview(pairs,at);
  if (pairs.some(p=>p.knownAt>now)) history.lab=labReport(pairs.filter(p=>p.knownAt<=now));
  const published=Object.groupBy(receipts,runKey);
  const audit=decisionAudit(entries.map(({row:r,view})=>{
    const proof=published[runKey(r)];
    const by=when(proof?.[0]?.publishedBy)+999;
    const confirmed=proof?.length===1 && /^\d+$/.test(proof[0].jobId) && by>=when(r.timestamp) &&
      by<when(r.gameDate) && (!view.reconciledKickoff || by<when(view.reconciledKickoff));
    return {...view,confirmed};
  }));
  const decisions=[];
  for (const {row:r,view} of entries) {
    if (!(when(r.gameDate)>now && when(r.timestamp)<=now) || !r.evidence) continue;
    const info=selection(r);
    if (!info || info.side!==r.espnPrice?.side || r.espnPrice.line!==info.line ||
        r.espnPrice.market!==info.market || decimal(r.espnPrice.american)!==r.placedOdds) continue;
    const {game,gameDate,timestamp,pick,market,type,line,selection:side,origin,source,evidence,
      oddsProvider,oddsFetchedAt,espnPrice,consensus}=r;
    decisions.push({game,gameDate,timestamp,pick,market,type,line,selection:side,origin,source,evidence,
      oddsProvider,oddsFetchedAt,espnPrice,consensus,info,view});
  }
  const forecasts=[];
  const seen=new Set(), duplicates=new Set();
  for (const r of rows) {
    if (seen.has(r.id)) duplicates.add(r.id);
    seen.add(r.id);
  }
  for (const r of rows) {
    if (!(when(r.start)>now) || !fresh(r.observedAt,now) || duplicates.has(r.id) ||
        !['nba','nfl','ncaaf'].includes(r.sport) || !probability(r.base) ||
        !Array.isArray(r.teamNames) || r.teamNames.length!==2 || !r.teamNames.every(Boolean) ||
        r.evidence?.sport!==r.sport || r.evidence.eventId!==r.event ||
        r.event!==r.sport+'-'+r.evidence.espnEventId || !r.provider ||
        r.id!==['pre-v1',r.event,r.start,r.market,r.window].join('|') ||
        !['spread','moneyline','total'].includes(r.market) ||
        r.side!==(r.market==='total'?'over':'home') ||
        (r.market==='moneyline'?r.line!==null || r.sport!=='nba':Math.abs(r.line%1)!==0.5)) continue;
    const age=when(r.observedAt)-when(r.evidence.oddsFetchedAt);
    const a=decimal(r.prices?.[0]),b=decimal(r.prices?.[1]);
    if (!(age>=0 && age<=900000) || !a || !b || b/(a+b)!==r.marketProbability) continue;
    const {event,sport,start,teamNames,observedAt,market,side,line,window,provider,prices,
      base,defense,marketProbability,evidence,ratings,neutralSite,indoor,lab,specialist}=r;
    forecasts.push({event,sport,start,teamNames,observedAt,market,side,line,window,provider,prices,
      base,defense,marketProbability,evidence,ratings,neutralSite,indoor,
      lab:validLab({...r,inputs:r,at:observedAt})?lab:null,specialist});
  }
  const coverage=Number.isFinite(now)?daily({health:read('shadow_health'),precision:rows,
    misses:read('shadow_window_misses'),prices:read('shadow_prices'),results:read('shadow_precision_results')},now):null;
  return {at,decisions,forecasts,history,audit,coverage,review};
}
