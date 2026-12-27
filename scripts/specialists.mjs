import {when,round,probability} from '../src/utils/parlays.js';

const version='temperature-v1';
const slopes=[1,0.85,1.15,0.7,1.3,0.55,0.4];
const adjust=(p,s)=>round(1/(1+Math.exp(-s*Math.log(p/(1-p)))));
const segment=r=>[r.sport,r.market,r.window].join('/');

// Corrección regularizada de confianza por liga, mercado y horizonte.
// Un solo parámetro. En caso de empate se conserva la identidad.
export function calibrate(r,history) {
  const key=segment(r),at=when(r.observedAt);
  if (r.specialist || !probability(r.base) || !(at<when(r.start)) ||
      !['nba','nfl','ncaaf'].includes(r.sport)) return;
  const prior=history.filter(h=>h.key===key && h.event!==r.event && probability(h.base) &&
    Number.isFinite(h.knownAt) && h.knownAt<at && [0,1].includes(h.outcome));
  const n=prior.length,days=new Set(prior.map(h=>h.day)).size;
  if (new Set(prior.map(h=>h.event)).size!==n) return;
  const latest=n?new Date(Math.max(...prior.map(h=>h.knownAt))).toISOString():null;
  const model={version,key,at:r.observedAt,n,days,latest,slope:null,p:null,approved:false};
  if (n>=50 && days>=7) {
    let best=Infinity;
    for (const s of slopes) {
      const loss=prior.reduce((sum,h)=>sum+(adjust(h.base,s)-h.outcome)**2,0)+0.25*(s-1)**2;
      if (loss<best) {best=loss;model.slope=s;}
    }
    model.p=adjust(r.base,model.slope);
    if (!probability(model.p)) return;
  }
  r.specialist=model;
}

export function specialistReport(pairs) {
  const groups=[];
  for (const [key,rows] of Object.entries(Object.groupBy(pairs,r=>r.key))) {
    const registered=rows.filter(r=>r.specialist?.version===version);
    const valid=registered.filter(r=>{
      const m=r.specialist;
      if (m.key!==key || m.at!==r.at || m.approved!==false || !probability(r.base) ||
          !Number.isInteger(m.n) || m.n<0 || !Number.isInteger(m.days) || m.days<0 || m.days>m.n ||
          (m.n===0?m.latest!==null:!(m.days>0 && when(m.latest)<when(r.at)))) return false;
      return m.n<50 || m.days<7 ? m.p===null && m.slope===null :
        slopes.includes(m.slope) && probability(m.p) && m.p===adjust(r.base,m.slope);
    });
    const matched=valid.filter(r=>r.specialist.p!==null);
    const score=f=>matched.length?round(matched.reduce((sum,r)=>sum+(f(r)-r.outcome)**2,0)/matched.length):null;
    groups.push({key,history:rows.length,days:new Set(rows.map(r=>r.day)).size,
      registered:registered.length,excluded:registered.length-valid.length,abstained:valid.length-matched.length,
      n:matched.length,brier:score(r=>r.specialist.p),base:score(r=>r.base),market:score(r=>r.marketProbability)});
  }
  return {version,groups};
}
