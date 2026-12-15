import {spec} from './challenger.js';
const avg=(rows,fn)=>rows.length?rows.reduce((sum,r)=>sum+fn(r),0)/rows.length:null;
export function summarize(rows) {
  const decided=rows.filter(r=>['WON','LOST'].includes(r.result));
  const wins=decided.filter(r=>r.result==='WON').length;
  const money=rows.filter(r=>Number.isFinite(r.pnl)&&r.stake>0 && r.decision==='official');
  const clv=rows.filter(r=>Number.isFinite(r.clv));
  const paired=decided.filter(r=>Number.isFinite(r.marketProb)&&Number.isFinite(r.raw));
  const brier=(sample,fn)=>avg(sample,r=>(fn(r)-Number(r.result==='WON'))**2);
  const expected=avg(decided,r=>r.prob);
  const rate=decided.length?wins*100/decided.length:null;
  return {total:rows.length,verified:rows.filter(r=>r.priceVerified).length,pending:rows.filter(r=>r.reason==='pending').length,
    n:decided.length,wins,rate,expected,gap:rate===null?null:expected-rate,brier:brier(decided,r=>r.prob/100),
    clv:avg(clv,r=>r.clv),clvN:clv.length,roi:money.length?100*avg(money,r=>r.pnl)/avg(money,r=>r.stake):null,roiN:money.length,
    paired:paired.length,events:new Set(paired.map(r=>r.event)).size,raw:brier(paired,r=>r.raw/100),
    calibrated:brier(paired,r=>r.prob/100),market:brier(paired,r=>r.marketProb)};
}


// Intervalo descriptivo por partido. Cada sorteo incluye todas las selecciones
// del evento. Orden canónico y semilla fija para reproducir el corte en la web.
function pairedInterval(events) {
  if (events.size < 2) return null;
  const groups = [...events.keys()].sort().map(id=>events.get(id));
  const {draws,seed,percentiles}=spec.bootstrap;
  let state=seed;
  const deltas=[];
  for (let b=0;b<draws;b++) {
    let sum=0, n=0;
    for (let i=0;i<groups.length;i++) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      const group=groups[Math.floor((state>>>0)/4294967296*groups.length)];
      sum+=group.delta;
      n+=group.n;
    }
    deltas.push(sum/n);
  }
  deltas.sort((a,b)=>a-b);
  return percentiles.map(p=>deltas[Math.floor(p*(draws-1))]);
}

export function compare(rows) {
  const candidates=rows.filter(r=>r.experiment===spec.id && r.ab?.baselineVersion===spec.baselineVersion);
  const reasons=new Map(), events=new Map();
  let predictions=0, abstentions=0;
  const sample=[];
  for (const r of candidates) {
    if (r.ab.predicted) predictions++;
    else abstentions++;
    if (r.ab.reason) {
      reasons.set(r.ab.reason,(reasons.get(r.ab.reason) ?? 0)+1);
      continue;
    }
    const y=Number(r.result==='WON');
    const entry={...r.ab,y};
    const group=events.get(r.event) ?? {delta:0,n:0};
    group.delta+=(entry.pB-y)**2 - (entry.pA-y)**2;
    group.n++;
    events.set(r.event,group);
    sample.push(entry);
  }
  const brier=k=>avg(sample,r=>(r[k]-r.y)**2);
  const A=brier('pA'),B=brier('pB');
  return {experiment:spec.id,candidates:candidates.length,abstentions,predictions,
    pending:reasons.get('pending') ?? 0,reasons:Object.fromEntries(reasons),
    n:sample.length,events:events.size,coveragePct:candidates.length?100*sample.length/candidates.length:null,
    A,B,market:brier('pMarket'),delta:sample.length?B-A:null,interval:pairedInterval(events),
    gapPp:{A:avg(sample,r=>100*(r.pA-r.y)),B:avg(sample,r=>100*(r.pB-r.y)),market:avg(sample,r=>100*(r.pMarket-r.y))}};
}
