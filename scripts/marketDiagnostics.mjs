// Cada muestra es de un deporte, mercado y ventana distintos.
// Los registros ya han pasado los controles de publicación y resultado.
const mean=xs=>xs.reduce((s,v)=>s+v,0)/xs.length;
const compact=x=>Math.round(x*1e6)/1e6;
const squared=(p,y)=>(p-y)**2;

function bucket(rows,field,low) {
  const n=rows.length, hits=rows.reduce((s,r)=>s+r.outcome,0);
  const predicted=mean(rows.map(r=>r[field])), observed=hits/n;
  // Intervalo de Wilson nominal, descriptivo, sin suponer precisión calibrada.
  const z=1.959964,scale=1+z*z/n;
  const center=(observed+z*z/(2*n))/scale;
  const radius=z*Math.sqrt(observed*(1-observed)/n+z*z/(4*n*n))/scale;
  return {low,events:n,hits,predicted:compact(predicted),observed:compact(observed),
    gap:compact(predicted-observed),wilson95:[compact(Math.max(0,center-radius)),compact(Math.min(1,center+radius))]};
}

function calibration(rows,field) {
  const bins=Object.groupBy(rows,r=>Math.min(9,Math.floor(10*r[field])));
  return Object.entries(bins).map(([i,list])=>bucket(list,field,Number(i)*10));
}

function paired(rows,field) {
  const differences=rows.map(r=>squared(r[field],r.outcome)-squared(r.marketProbability,r.outcome));
  const delta=mean(differences);
  // Sensibilidad descriptiva al retirar cada fecha CDMX completa.
  const days=Object.groupBy(rows,r=>r.day);
  const byDate=Object.values(days);
  const leaveOut=byDate.length<2?[]:byDate.map(day=>{
    const removed=day.reduce((s,r)=>s+squared(r[field],r.outcome)-squared(r.marketProbability,r.outcome),0);
    return (delta*rows.length-removed)/(rows.length-day.length);
  });
  const span=leaveOut.length?[Math.min(...leaveOut),Math.max(...leaveOut)].map(compact):null;
  return {delta:compact(delta),dates:byDate.length,withoutDay:span,
    direction:!span?'one_day':span[1]<0?'model_lower':span[0]>0?'market_lower':'unstable'};
}

export function diagnostics(rows,fields) {
  const bins={},comparisons={};
  for (const field of fields) {
    bins[field]=calibration(rows,field);
    if (field!=='marketProbability') comparisons[field]=paired(rows,field);
  }
  return {bins,comparisons};
}
