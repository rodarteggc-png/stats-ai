// Corte reproducible. Solo se cuentan observaciones persistidas en la revisión leída.
import {instant} from './backtest.js';
import {sameBook,teamLabel} from '../src/utils/espnEvidence.js';

function priceIssue(row,q,view) {
  if (view.priceVerified) return null;
  if (view.reason!=='differentQuote' || !q) return view.reason;
  if (row.evidence?.espnEventId!==q.eventId || instant(row.gameDate)!==instant(q.observedKickoff)) return 'wrongEvent';
  if (row.game!==q.observedGame) {
    const labels=s=>String(s).split(' vs ').map(t=>teamLabel(t,row.evidence?.sport)).join(' vs ');
    return labels(row.game)===labels(q.observedGame) && !q.teamIds ? 'rankLabel' : 'wrongEvent';
  }
  if (q.lineMoved || row.line!==q.closingLine) return 'lineMoved';
  if (!Object.hasOwn(row,'espnPrice') && row.pick===q.pick && row.id===q.pickId &&
      sameBook(row.oddsProvider,q.provider) && Number.isFinite(q.closingOdds) &&
      Math.abs(Math.abs(row.placedOdds-q.closingOdds)-0.005)<1e-10) return 'possibleDoubleRound';
  return 'differentQuote';
}

function latency(samples) {
  const sorted=samples.filter(n=>Number.isFinite(n) && n>=0).sort((a,b)=>a-b);
  const percentile=p=>sorted.length ? sorted[Math.ceil(sorted.length*p)-1]/1000 : null;
  return {n:sorted.length,medianSeconds:percentile(.5),p95Seconds:percentile(.95)};
}

export function dataQuality(entries,health,accumulation) {
  let cutoff=instant(health?.observedAt);
  for(const {row,q,final,close} of entries) {
    for(const at of [row.timestamp,q?.capturedAt,final?.observedAt,close?.capturedAt]) {
      const t=instant(at);
      if (Number.isFinite(t) && !(cutoff>=t)) cutoff=t;
    }
  }
  const issues=new Map(), sources=new Map(), events=new Set();
  const audit={asOf:Number.isFinite(cutoff)?new Date(cutoff).toISOString():null,
    decisions:entries.length,verified:0,exact:0,legacyVerified:0,
    started:0,upcoming:0,undated:0,finals:0,evaluated:0,reconciled:0,
    closingObserved:0,lineMoved:0,comparableClv:0};
  for(const {row,q,view,finalValid,closingValid,close} of entries) {
    const source=row.oddsSource ?? null;
    const provider=sameBook(row.oddsProvider,'DraftKings')?'DraftKings':row.oddsProvider ?? null;
    const key=JSON.stringify([source,provider,view.sport]);
    const group=sources.get(key) ?? {source,provider,sport:view.sport,decisions:0,verified:0,exact:0,
      ages:[],lags:[],stale:0,unknownTime:0};
    sources.set(key,group);
    group.decisions++;
    const age=instant(row.timestamp)-instant(row.oddsFetchedAt);
    if (!Number.isFinite(age)) group.unknownTime++;
    else if (age<0 || age>900000) group.stale++;
    group.ages.push(age);
    group.lags.push(instant(q?.capturedAt)-instant(row.timestamp));
    const issue=priceIssue(row,q,view);
    if (issue) issues.set(issue,(issues.get(issue) ?? 0)+1);
    if (view.priceVerified) {
      audit.verified++;
      group.verified++;
      if (row.espnPrice) { audit.exact++; group.exact++; }
      else audit.legacyVerified++;
    }
    const start=instant(row.gameDate);
    if (!Number.isFinite(start) || !Number.isFinite(cutoff)) { audit.undated++; continue; }
    if (start>cutoff) { audit.upcoming++; continue; }
    audit.started++;
    if (view.event) events.add(view.event);
    if (finalValid) audit.finals++;
    if (view.result==='WON' || view.result==='LOST') audit.evaluated++;
    if (view.reconciledKickoff) audit.reconciled++;
    if (closingValid) { audit.closingObserved++; if (close.lineMoved) audit.lineMoved++; }
    if (Number.isFinite(view.clv)) audit.comparableClv++;
  }
  return {...audit,startedEvents:events.size,priceIssues:Object.fromEntries(issues),
    sources:[...sources.values()].map(({ages,lags,...g})=>({...g,ageAtDecision:latency(ages),confirmationLag:latency(lags)})),
    contextRequests:health?.sources ?? null,missingSchedules:Object.entries(health?.coverage ?? {})
      .filter(([,c])=>c.schedule===null).map(([k])=>k),
    missingBoards:health?.coverage?.soccer?.missingBoards?.length ?? (health?.coverage?.soccer?.schedule==null?null:0),
    xg:accumulation};
}
