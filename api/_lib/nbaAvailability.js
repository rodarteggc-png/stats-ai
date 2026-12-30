import {getSleeperInjuries,getTeamInjuryReport} from '../../src/services/sleeperService.js';
import {nbaGame,nbaState} from '../../src/utils/nbaStatus.js';
import {enrichEvent} from './matchLive.js';
import {keyName,officialReport,matchReport} from './nbaReport.js';

export const nbaSources={officialReport};

const state=status=>{
  const key=keyName(status);
  if (['out','ir','inactive','suspended'].includes(key)) return 'out';
  if (['available','active'].includes(key)) return 'available';
  if (key==='probable') return 'probable';
  if (['gtd','dtd','daytoday','doubtful','questionable'].includes(key)) return 'uncertain';
  return 'unknown';
};

// Una omisión no demuestra que el jugador esté disponible. No unir nombres entre equipos.
export function reconcile(official,espn,sleeper,starters=[]) {
  const players=new Map();
  for (const [source,list] of Object.entries({nba:official,espn,sleeper})) {
    for (const p of list??[]) {
      const k=keyName(p.name),row=players.get(k)??{name:p.name};
      if (!k || source in row || !p.status) row.ambiguous=true;
      row[source]=p.status;
      players.set(k,row);
    }
  }
  return [...players.values()].map(p=>{
    const states=['nba','espn','sleeper'].filter(k=>k in p).map(k=>state(p[k]));
    const starts=starters?.some(n=>keyName(n)===keyName(p.name));
    const conflict=states.includes('out') && (starts || states.some(s=>s!=='out')) ||
      states.includes('available') && states.includes('uncertain');
    const unresolved=p.ambiguous || !p.nba || states.includes('unknown') || states.includes('uncertain');
    return {...p,issue:conflict?'conflict':unresolved?'uncertain':null};
  });
}

const iso=ms=>Number.isFinite(ms)?new Date(ms).toISOString():null;
export function assessNba(g,live,report,reports,now) {
  const ids=g.ids?.map(String)??[],official=matchReport(report,g);
  const espn=live?.teams;
  const verified=live?.status==='verified' && 'nba-'+live.eventId===g.event &&
    espn?.length===2 && espn.every((t,i)=>t.id===ids[i] && Array.isArray(t.injuryReports));
  const complete=reports?.length===2 && reports.every(t=>typeof t?.hasInjuries==='boolean');
  const teams=ids.map((id,i)=>({id,submitted:official?.[i]?.submitted??null,
    players:reconcile(official?.[i]?.players,espn?.[i]?.injuryReports,reports?.[i]?.injuredList,espn?.[i]?.listedStarters)}));
  const players=teams.flatMap(t=>t.players);
  const starters=espn?.flatMap(t=>t.listedStarters??[]).map(keyName)??[];
  const startersListed=!!verified && espn.every(t=>t.listedStarters?.length===5) &&
    starters.every(Boolean) && new Set(starters).size===10;
  const status=!official?.every(t=>typeof t?.submitted==='boolean')?'nba_missing':teams.some(t=>!t.submitted)?'nba_pending':
    !verified || !complete?'nba_missing':players.some(p=>p.issue==='conflict')?'nba_conflict':
    players.some(p=>p.issue==='uncertain')?'nba_uncertain':'ok';
  const a={event:g.event,start:g.start,ids,checkedAt:iso(now),officialAt:iso(report?.at),
    url:report?.url??null,espnAt:live?.contextAt??null,
    sleeperAt:complete?iso(Math.min(...reports.map(t=>Date.parse(t.observedAt)))):null,
    teams,startersListed,status};
  a.status=nbaState({...g,availability:a},now);
  return a;
}

export async function verifyNba(games,read=fetch,clock=Date.now,current=null) {
  const rows=games.filter(g=>g.sport==='nba' && /^nba-[1-9]\d*$/.test(g.event) &&
    Date.parse(g.start)>clock() && g.ids?.length===2);
  if (!rows.length) return games.map(g=>g.sport==='nba'?{...g,availability:null}:g);
  const [report,sleeper,contexts]=await Promise.all([
    nbaSources.officialReport(read,clock),read===fetch?getSleeperInjuries('nba'):null,
    Promise.all(rows.map(g=>current??enrichEvent(g,{status:'verified',eventId:g.event.slice(4),ids:g.ids.map(String)},read,clock)))
  ]);
  const results=new Map();
  await Promise.all(rows.map(async(g,i)=>{
    const reports=sleeper?await Promise.all([g.home,g.away].map(n=>getTeamInjuryReport(n,'nba'))):null;
    results.set(g,assessNba(g,contexts[i],report,reports,clock()));
  }));
  return games.map(g=>g.sport==='nba'?{...g,availability:results.get(g)??null}:g);
}

// Conservar las mediciones originales incluso cuando no se distribuya el partido.
export async function screenNba(matches) {
  const games=await verifyNba(matches.map(nbaGame));
  return matches.filter((m,i)=>{
    const g=games[i],a=g.availability;
    const status=nbaState(g);
    m.nbaCheck=g;
    if (m.evidence) m.evidence.nbaAvailability={status,checkedAt:a?.checkedAt??null,
      officialAt:a?.officialAt??null,url:a?.url??null,espnAt:a?.espnAt??null,sleeperAt:a?.sleeperAt??null,
      startersListed:a?.startersListed??false,issues:a?.teams.flatMap(t=>t.players.filter(p=>p.issue).map(p=>({...p,team:t.id})))??[]};
    return status==='ok';
  });
}
