import {diagnostics} from './marketDiagnostics.mjs';
import {calibrate} from './specialists.mjs';
import {mxDay,round,when,probability} from '../src/utils/parlays.js';
import {decimal} from '../src/utils/espnEvidence.js';

export const labVersion='paired-v1';
const key=r=>[r.sport,r.market,r.window].join('/');
const group=r=>r.sport==='nba'?['A','C','D','E']:['A','B','C','D','E'];

function abstentions(r,{A,B,C,D}) {
  const objections=[];
  if (!probability(D)) objections.push('insufficient_training');
  if (r.sport!=='nba' && (!probability(B) || (A-C)*(B-C)<=0)) objections.push('model_disagreement');
  const w=r.evidence?.weather;
  const validWeather=w?.source && Number.isFinite(w.windMph) && w.windMph>=0 &&
    when(w.forecastFor)===Math.floor(when(r.start)/3600000)*3600000 &&
    when(w.observedAt)<=when(r.observedAt) && when(r.observedAt)-when(w.observedAt)<86400000;
  if (r.sport!=='nba' && r.market==='total' && r.indoor!==true && !validWeather)
    objections.push('missing_weather');
  const price=decimal(r.prices?.[0]),opposite=decimal(r.prices?.[1]);
  const candidates=[A,D,...(B==null?[]:[B])];
  const sameSide=candidates.every(p=>p*price>1) || candidates.every(p=>(1-p)*opposite>1);
  if (!price || !opposite || !probability(D) || !sameSide) objections.push('no_consistent_edge');
  return objections;
}

// Solo se invoca para filas nuevas del monitor, antes de su primera publicación.
// Ajuste cuadrático acotado de la desviación del modelo respecto al mercado.
export function registerLab(rows,history) {
  for (const r of rows) {
    const at=when(r.observedAt);
    if (r.lab || !(at<when(r.start)) || ![r.base,r.marketProbability].every(probability)) continue;
    const prior=history.filter(h=>h.key===key(r) && h.event!==r.event && Number.isFinite(h.knownAt) && h.knownAt<at);
    // La entrada normal ya está deduplicada por precisionReport.
    if (new Set(prior.map(h=>h.event)).size!==prior.length) continue;
    calibrate(r,prior);
    const days=new Set(prior.map(h=>h.day)).size;
    let numerator=0,denominator=0;
    for (const h of prior) {
      const diff=h.base-h.marketProbability;
      numerator+=diff*(h.outcome-h.marketProbability);
      denominator+=diff*diff;
    }
    const weight=prior.length>=30 && days>=5 && denominator>0?round(Math.min(1,Math.max(0,numerator/denominator))):null;
    const A=r.base,C=r.marketProbability,B=r.sport==='nba'?null:r.defense;
    const D=weight===null?null:round(C+weight*(A-C));
    const objections=abstentions(r,{A,B,C,D});
    const E=objections.length?null:D;
    r.lab={version:labVersion,at:r.observedAt,training:prior.length,days,
      latest:prior.length?new Date(Math.max(...prior.map(h=>h.knownAt))).toISOString():null,
      weight,models:{A,B,C,D,E},objections,approved:false};
  }
  return rows;
}

export function validLab({lab:l,at,base,marketProbability,defense,sport,inputs}) {
  if (l?.version!==labVersion || !probability(base) || !probability(marketProbability)) return false;
  const p=l.models;
  if (!p || !inputs || !Array.isArray(inputs.prices) || !inputs.prices.every(v=>decimal(v)>1) || inputs.prices.length!==2 || l.at!==at || JSON.stringify(l.objections)!==JSON.stringify(abstentions(inputs,p)) || l.approved!==false || !Array.isArray(l.objections) ||
    p.A!==base || p.C!==marketProbability || p.B!==(sport==='nba'?null:defense) ||
    !Number.isInteger(l.training) || l.training<0 || !Number.isInteger(l.days) || l.days<0 || l.days>l.training ||
    (l.training===0?l.latest!==null || l.days!==0:!(l.days>0 && when(l.latest)<when(at)))) return false;
  if (l.weight===null) return p.D===null && p.E===null;
  return l.training>=30 && l.days>=5 && l.days<=l.training && Number.isFinite(l.weight) &&
    l.weight>=0 && l.weight<=1 && probability(p.D) && p.D===round(p.C+l.weight*(p.A-p.C)) &&
    p.E===(l.objections.length?null:p.D);
}

// La mezcla solo se evalúa cuando se registró antes del partido. Una mezcla
// idéntica al mercado no es un voto independiente a favor del pronóstico.
export function pairedScore(rows) {
  const matched=rows.filter(r=>probability(r.lab.models.D));
  const n=matched.length;
  if (!n) return {n:0,days:0,state:'no_pairs',approved:false,brier:null};
  const sample=matched.map(r=>({day:r.day,outcome:r.outcome,base:r.base,marketProbability:r.marketProbability,blend:r.lab.models.D}));
  const brier=key=>round(sample.reduce((s,r)=>s+(r[key]-r.outcome)**2,0)/n);
  const {comparisons}=diagnostics(sample,['base','blend']);
  const days=comparisons.blend.dates;
  const distinct=matched.filter(r=>r.lab.models.D!==round(r.base) && r.lab.models.D!==round(r.marketProbability)).length;
  return {n,days,distinct,marketCopies:matched.filter(r=>r.lab.models.D===round(r.marketProbability)).length,
    state:n<30 || days<5?'collecting':!distinct?'no_distinct_blend':'review_only',
    approved:false,brier:{base:brier('base'),market:brier('marketProbability'),blend:brier('blend')},comparisons};
}

// Comparar cada variante solo con los mismos partidos en que se pronunció.
export function labReport(pairs) {
  const groups=[];
  for (const [segment,items] of Object.entries(Object.groupBy(pairs.filter(x=>x.lab?.version===labVersion),x=>x.key))) {
    const eligible=items.filter(validLab);
    const models=group(items[0]).map(model=>{
      const list=eligible.filter(x=>probability(x.lab.models[model]));
      const score=k=>list.length?round(list.reduce((s,x)=>s+(x.lab.models[k]-x.outcome)**2,0)/list.length):null;
      return {model,n:list.length,brier:score(model),base:score('A'),market:score('C')};
    });
    groups.push({segment,events:eligible.length,excluded:items.length-eligible.length,models,paired:pairedScore(eligible)});
  }
  return {version:labVersion,groups};
}

export function verifiedPair(r,f,observed,winner) {
  return {key:key(r),event:r.event,sport:r.sport,day:mxDay(when(r.start)),at:r.observedAt,
    availability:r.evidence?.nbaAvailability?.status??null,knownAt:Math.max(observed,when(f.observedAt)),base:r.base,defense:r.defense,
    marketProbability:r.marketProbability,outcome:winner,lab:r.lab,specialist:r.specialist,
    inputs:{market:r.market,sport:r.sport,start:r.start,observedAt:r.observedAt,prices:r.prices,indoor:r.indoor,
      evidence:{weather:r.evidence?.weather}}};
}

export function decisionAudit(rows) {
  const result=[];
  for (const [segment,groupRows] of Object.entries(Object.groupBy(rows,r=>[r.sport,r.market,r.decision].join('/')))) {
    const settled=groupRows.filter(r=>r.confirmed && r.priceVerified && !r.reason && ['WON','LOST'].includes(r.result));
    const quoted=settled.filter(r=>Number.isFinite(r.clv));
    const count=(state,sign)=>quoted.filter(r=>r.result===state && Math.sign(r.clv)===sign).length;
    result.push({segment,total:groupRows.length,settled:settled.length,events:new Set(settled.map(r=>r.event)).size,
      won:settled.filter(r=>r.result==='WON').length,comparable:quoted.length,
      meanClv:quoted.length?round(quoted.reduce((n,r)=>n+r.clv,0)/quoted.length):null,
      positiveLost:count('LOST',1),negativeWon:count('WON',-1),flat:count('WON',0)+count('LOST',0),
      unpublished:groupRows.filter(r=>!r.confirmed).length,pendingOrExcluded:groupRows.length-settled.length});
  }
  return result;
}
