import {probability,round,when} from './parlays.js';
import {decimal} from './espnEvidence.js';

// Escenario fijo de sensibilidad. No estima una nueva probabilidad oficial.
export function sensitivityAt(model,fair,odds) {
  if (!probability(model) || !probability(fair) || !Number.isFinite(odds) || odds<=1) return null;
  const required=1/odds;
  // Una normalización con margen negativo puede indicar precios desincronizados.
  if (fair>required+1e-6) return null;
  const midpoint=(model+fair)/2;
  const marginPP=round((model-required)*100);
  const stressedPP=round((midpoint-required)*100);
  return {version:'half-gap-v1',approved:false,marginPP,stressedPP,midpoint:round(midpoint),
    category:marginPP<=0?'below':stressedPP<=0?'fragile':'retained'};
}

export function sensitivityAtCapture(row) {
  const {base,marketProbability,prices,observedAt,start,side,market}=row;
  if (!(when(observedAt)<when(start)) || side!==(market==='total'?'over':'home') ||
      !Array.isArray(prices) || prices.length!==2) return null;
  const [price,other]=prices.map(decimal);
  if (!price || !other || marketProbability!==other/(price+other)) return null;
  const test=sensitivityAt(base,marketProbability,price);
  return test && {...test,at:observedAt,side};
}

// Solo se puntúan pruebas guardadas al emitir la fila y validadas por precisionReport.
// No se genera una predicción faltante a partir del marcador.
export function sensitivityReport(pairs) {
  const groups=[];
  for (const [key,list] of Object.entries(Object.groupBy(pairs.filter(r=>r.test!=null),r=>r.key))) {
    const valid=list.filter(r=>{
      const expected=sensitivityAtCapture({...r.inputs,base:r.base,marketProbability:r.marketProbability});
      return expected && r.at===expected.at && Object.keys(expected).every(k=>expected[k]===r.test[k]);
    });
    const buckets=['below','fragile','retained'].map(category=>{
      const rows=valid.filter(r=>r.test.category===category);
      const n=rows.length;
      const score=f=>n?round(rows.reduce((v,r)=>v+(f(r)-r.outcome)**2,0)/n):null;
      return {category,n,days:new Set(rows.map(r=>r.day)).size,
        base:score(r=>r.base),midpoint:score(r=>r.test.midpoint),market:score(r=>r.marketProbability)};
    });
    groups.push({key,buckets,excluded:list.length-valid.length});
  }
  return {version:'half-gap-v1',groups};
}
