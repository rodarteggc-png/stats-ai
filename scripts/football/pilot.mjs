import { writeFile, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { profiles, choosePair, instant } from './history.mjs';
import { american, bzzoiro } from './sources.mjs';
import { odds } from './market.mjs';

const round = n => Math.round(n*100000)/100000;

// Referencia experimental reproducible. Sin xG mínimo impuesto ni ajustes por defecto.
export function forecast(home,away) {
  if (![home,away].every(v=>Number.isFinite(v) && v>=0 && v<=15)) return null;
  const mass = v=>{
    const p = [Math.exp(-v)];
    for (let i=1;i<=64;i++) p.push(p[i-1]*v/i);
    return p;
  };
  const vector = [0,0,0], a = mass(away);
  mass(home).forEach((p,i)=>a.forEach((q,j)=>{vector[i>j?0:i===j?1:2]+=p*q;}));
  return vector.map(round);
}

export function prediction(g,tables,quote,now) {
  if (!(g.time>now)) return null;
  const goals = choosePair(g,tables,now);
  const corners = choosePair(g,tables,now,'corners');
  const combined = (sides,field,i) => (sides[i][field].for+sides[1-i][field].against)/2;
  const model = goals ? forecast(combined(goals,'xg',0),combined(goals,'xg',1)) : null;
  const market = quote && instant(quote.observedAt)<=now && now-instant(quote.observedAt)<=900000 ? quote : null;
  if (!model && !market && !corners) return null;
  return {id:g.id,league:g.league,home:g.home,away:g.away,teamIds:[g.h,g.a],kickoff:new Date(g.time).toISOString(),
    xgSource:goals?.[0].provider ?? null,n:goals?.map(p=>p.xg.n) ?? null,model,
    cornerProjection:corners ? round(combined(corners,'corners',0)+combined(corners,'corners',1)) : null,
    market,delta:model && market ? model.map((p,i)=>round(p-market.fair[i])) : null};
}

export function finalEvidence(rows,tracked,now) {
  return rows.filter(g=>g.final && g.time<now && tracked.has('bz-'+g.id)).map(g=>({
    event:'bz-'+g.id,league:g.league,home:g.home,away:g.away,ids:[g.h,g.a],start:new Date(g.time).toISOString(),
    source:'bzzoiro',observedAt:new Date(now).toISOString(),...g.final
  }));
}

export async function pilot(env,fetcher=fetch,clock=Date.now,tracked=new Set()) {
  const start = clock();
  const [bz,asa] = await Promise.all([
    bzzoiro(env.BZZOIRO_API_KEY?.trim(),start,fetcher).catch(()=>({next:[],rows:[],coverage:{status:'error'}})),
    american(start,fetcher).catch(()=>({rows:[],coverage:{status:'error'}}))
  ]);
  const tables = profiles([...bz.rows,...asa.rows],start).filter(p=>p.xg.n>=3 || p.corners.n>=3);
  const market = await odds(env.ODDSPAPI_API_KEY?.trim(),bz.next,fetcher,clock)
    .catch(()=>({quotes:new Map(),coverage:{status:'error'}}));
  const now = clock();
  const events = bz.next.map(g=>prediction(g,tables,market.quotes.get(g.id),now)).filter(Boolean);
  return {version:'football-shadow-v1',startedAt:new Date(start).toISOString(),observedAt:new Date(now).toISOString(),
    revision:env.VERCEL_GIT_COMMIT_SHA,order:['home','draw','away'],
    attribution:'American Soccer Analysis · https://www.americansocceranalysis.com/ · ASA averages adapted under https://creativecommons.org/licenses/by-sa/4.0/',
    coverage:{bzzoiro:bz.coverage,asa:asa.coverage,oddsPapi:market.coverage,
      teams:tables.length,withXg:tables.filter(p=>p.xg.n>=3).length,withCorners:tables.filter(p=>p.corners.n>=3).length,
      models:events.filter(e=>e.model).length,comparisons:events.filter(e=>e.delta).length},
    tables,events,parlayFinals:finalEvidence(bz.rows,tracked,now)};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href &&
    process.env.VERCEL_ENV === 'production' && process.env.VERCEL_GIT_COMMIT_REF === 'main' &&
    !process.env.VERCEL_GIT_COMMIT_MESSAGE?.startsWith('[check-providers]')) {
  const file=new URL('../../data/parlay_ledger.jsonl',import.meta.url);
  const lines=(await readFile(file,'utf8').catch(()=>'')).split('\n').filter(Boolean);
  const tracked=new Set(lines.flatMap(l=>JSON.parse(l).legs.map(p=>p.event)));
  const report = await pilot(process.env,fetch,Date.now,tracked);
  await writeFile('dist/football-shadow.json',JSON.stringify(report));
}
