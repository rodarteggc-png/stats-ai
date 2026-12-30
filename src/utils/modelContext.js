export function windowFor(minutes) {
  if (!(minutes>0 && minutes<=1440)) return null;
  return minutes<=10 ? 'T10' : minutes<=30 ? 'T30' : minutes<=90 ? 'T90' : 'first';
}

// Solo se pasa contexto descriptivo a los redactores. Nunca modifica el pronóstico.
export function summaryForNarrative(data,now) {
  const a=data.analysis;
  const age=now-Date.parse(data.health?.observedAt);
  if (!a?.review || !(age>=0 && age<=10800000) || !(Date.parse(a.at)<=now)) return null;
  return Object.entries(a.review.segments).map(([key,all])=>({key,all,asOf:a.at,
    paired:a.history.lab.groups.find(g=>g.segment===key)?.paired}));
}

export function segmentContext(segments,sport,start,now,market) {
  const window=windowFor((Date.parse(start)-now)/60000);
  const list=segments?.filter(r=>{
    const [league,type,horizon]=r.key.split('/');
    return sport===league && horizon===window && (!market || market===type) && Date.parse(r.asOf)<=now;
  });
  if (!list?.length || !['nba','nfl','ncaaf'].includes(sport)) return null;
  return list.map(({key,asOf,all,paired})=>({key,asOf,n:all.n,dates:all.dates,
    brierBase:all.base,brierMarket:all.market,pairedN:paired?.n??0,marketCopies:paired?.marketCopies??0,
    approved:false}));
}

export async function contextForSimulator(sport,start) {
  try {
    const res=await fetch('/api/ia',{signal:AbortSignal.timeout(3000),cache:'no-store'});
    if (!res.ok) return null;
    const report=await res.json();
    if (report.guide?.version!=='stats-ia-v1' || report.state!=='current') return null;
    return segmentContext(report.segments,sport,start,Date.now());
  } catch {return null;}
}
