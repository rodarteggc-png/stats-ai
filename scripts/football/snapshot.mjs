import {instant,validId} from './history.mjs';

const vector = v => Array.isArray(v) && v.length === 3 && v.every(x=>Number.isFinite(x) && x>=0 && x<=1) &&
  Math.abs(v.reduce((a,b)=>a+b,0)-1)<0.00003;

// Solo resultados derivados del despliegue exacto. Una fila por partido y ejecución.
// La comparación es retrospectiva sobre una predicción registrada antes del inicio.
export function snapshot(report, revision, now) {
  if (report?.version !== 'football-shadow-v1' || !/^[a-f0-9]{40}$/.test(revision) ||
      report.revision !== revision || !Array.isArray(report.events)) return {status:'unverified'};
  const at = instant(report.observedAt);
  if (!(at<=now && now-at<=86400000)) return {status:'stale'};
  const rows = [];
  for (const e of report.events) {
    if (!validId(e?.id) || !validId(e.league) || !(instant(e.kickoff)>now) || !vector(e.model) ||
        !['asa','bzzoiro'].includes(e.xgSource) || !Array.isArray(e.n) || e.n.length!==2 ||
        !e.n.every(n=>Number.isInteger(n) && n>=3 && n<=5)) continue;
    const m = e.market;
    const compared = vector(m?.fair) && m.provider==='oddspapi' && m.market==='1X2' &&
      m.period==='fulltime' && m.line===null && ['pinnacle+30','pinnacle','bet365'].includes(m.book) &&
      instant(m.observedAt)<=at && at-instant(m.observedAt)<=900000;
    rows.push({id:e.id,league:e.league,kickoff:new Date(instant(e.kickoff)).toISOString(),
      source:e.xgSource,n:e.n,model:e.model,market:compared ?
        {book:m.book,fair:m.fair,observedAt:new Date(instant(m.observedAt)).toISOString()} : null});
  }
  return {status:rows.length?'observed':'empty',version:report.version,observedAt:new Date(at).toISOString(),rows};
}

export async function collectFootball(revision,clock) {
  try {
    const response = await fetch('https://stats-ai-pi.vercel.app/football-shadow.json',{
      signal:AbortSignal.timeout(6000),redirect:'error'});
    if (response.ok) return snapshot(await response.json(),revision,clock());
  } catch { /* El piloto no bloquea las capturas. */ }
  return {status:'unavailable'};
}
