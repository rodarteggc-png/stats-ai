import {outcomeKey} from '../src/utils/privateTickets.js';
import {labReport} from './prospectiveLab.mjs';
import {mxDay,when,day,round,exposure} from '../src/utils/parlays.js';

const group=(rows,key,fn)=>Object.fromEntries(Object.entries(Object.groupBy(rows,key)).map(([k,v])=>[k,fn(v)]));
function compare(rows) {
  const n=rows.length;
  const brier=key=>round(rows.reduce((sum,r)=>sum+(r[key]-r.outcome)**2,0)/n);
  const different=rows.filter(r=>(r.base-.5)*(r.marketProbability-.5)<0);
  const preferred=rows.filter(r=>Math.max(r.base,1-r.base)>=.7);
  const correct=r=>Number(r.base>.5)===r.outcome;
  return {n,dates:new Set(rows.map(r=>r.day)).size,base:brier('base'),market:brier('marketProbability'),
    disagreements:different.length,baseWinsWhenDifferent:different.filter(correct).length,
    preferred70:{n:preferred.length,hits:preferred.filter(correct).length,
      mean:preferred.length?round(preferred.reduce((sum,r)=>sum+Math.max(r.base,1-r.base),0)/preferred.length):null}};
}

// Se distingue la fecha del evento de la fecha en que quedó disponible su resultado.
export function aiReview(pairs,asOf) {
  const at=when(asOf);
  if (!Number.isFinite(at)) return null;
  const start=mxDay(at-7*day),end=mxDay(at-day);
  const known=pairs.filter(p=>p.knownAt<=at);
  const week=known.filter(p=>p.day>=start && p.day<=end);
  const lab=labReport(week);
  return {asOf,weekly:{start,end,timezone:'America/Mexico_City',
    segments:group(week,r=>r.key,rows=>({...compare(rows),
      paired:lab.groups.find(g=>g.segment===rows[0].key)?.paired??null}))},
    segments:group(known,r=>r.key,rows=>({...compare(rows),
      ...(rows[0].sport==='nba'?{availability:group(rows,r=>r.availability??'unmeasured',compare)}:{})}))};
}

// Misma selección compartida en varios boletos. Conservamos todos los resultados
// por boleto y medimos el error de la primera observación de cada selección.
export function legReview(tickets,results,proofs,asOf) {
  const at=when(asOf);
  const receipts=Object.groupBy(proofs,r=>r.id),finals=Object.groupBy(results,r=>r.id);
  const entries=[],resolved=[];
  const ids=Object.groupBy(tickets,t=>t.id);
  for (const t of tickets) {
    if (ids[t.id].length!==1 || receipts[t.id]?.length!==1 || finals[t.id]?.length!==1) continue;
    const by=when(receipts[t.id][0].publishedBy),r=finals[t.id][0];
    if (!(when(t.createdAt)<=by && by<when(r.at) && when(r.at)<=at) || t.legs.length!==r.outcomes.length ||
        r.won!==r.outcomes.every(o=>o.won) || !t.legs.every((l,i)=>{
          const o=r.outcomes[i];
          return l.p>0 && l.p<1 && Number.isFinite(l.p) && when(l.observedAt)<=when(t.createdAt) &&
            by<when(l.start) && l.event===o.event && typeof o.won==='boolean' &&
            when(o.observedAt)>when(l.start) && when(o.observedAt)<=when(r.at);
        })) continue;
    resolved.push(t);
    const losses=r.outcomes.filter(o=>!o.won).length;
    t.legs.forEach((l,i)=>entries.push({...l,finalAt:r.outcomes[i].observedAt,ticket:t.id,by,won:r.outcomes[i].won,onlyLoss:losses===1 && !r.outcomes[i].won}));
  }
  const unique=[];
  let ambiguous=0;
  for (const list of Object.values(Object.groupBy(entries,outcomeKey))) {
    list.sort((a,b)=>a.by-b.by || when(a.observedAt)-when(b.observedAt));
    const first=list[0];
    if (list.some(l=>l.won!==first.won || (l.by===first.by && l.observedAt===first.observedAt && l.p!==first.p))) {
      ambiguous++;
      continue;
    }
    unique.push(first);
  }
  const {games,total}=exposure(resolved);
  return {asOf,settled:resolved.length,unresolvedOrExcluded:tickets.length-resolved.length,games,total,unique:unique.length,ambiguous,
    missedOne:entries.filter(r=>r.onlyLoss).length,roi:null,
    grades:Object.fromEntries(unique.map(l=>[outcomeKey(l),{won:l.won,at:l.finalAt}])),
    byMarket:group(unique,l=>l.sport+'/'+l.market,rows=>({n:rows.length,wins:rows.filter(l=>l.won).length,
      brier:round(rows.reduce((s,l)=>s+(l.p-Number(l.won))**2,0)/rows.length)})),
    sharedLosses:Object.entries(Object.groupBy(entries.filter(l=>!l.won),l=>l.event))
      .map(([event,list])=>({event,tickets:new Set(list.map(l=>l.ticket)).size}))
      .filter(r=>r.tickets>1).sort((a,b)=>b.tickets-a.tickets)};
}
