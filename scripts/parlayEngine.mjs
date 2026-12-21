import {createHash} from 'node:crypto';
import {day, fresh, iso, when, mxDay, norm, leg, study, probability, version} from '../src/utils/parlays.js';
import {unique,validId} from './football/history.mjs';
import {decimal} from '../src/utils/espnEvidence.js';
import {forecast} from './football/pilot.mjs';

const safeTeam = s=>typeof s==='string' && s.length<=90 && !!norm(s) && !/[<>\r\n]/.test(s);
const upcoming=(start,now)=>when(start)>now+5*60000 && when(start)<=now+8*day;
const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

export function footballGames(report,now) {
  if (report?.version!=='football-shadow-v1' || !fresh(report.observedAt,now) ||
      !Array.isArray(report.events) || !Array.isArray(report.tables) ||
      !eq(report.order,['home','draw','away'])) return [];
  const result=[];
  for (const e of unique(report.events.filter(e=>validId(e?.id)),e=>e.id)) {
    if (!validId(e.league) || !upcoming(e.kickoff,now) || !['bzzoiro','asa'].includes(e.xgSource) ||
        ![e.home,e.away].every(safeTeam) || norm(e.home)===norm(e.away) ||
        (e.xgSource==='asa' && ![18,72].includes(e.league))) continue;
    const teams=[e.home,e.away].map(name=>{
      const found=report.tables.filter(t=>t?.provider===e.xgSource && t.league===e.league && norm(t.team)===norm(name));
      return found.length===1 ? found[0]:null;
    });
    if (!teams.every((t,i)=>t?.id && when(t.last)<when(report.observedAt) && now-when(t.last)<=60*day &&
        t.xg && t.xg.n===e.n?.[i] && Number.isInteger(t.xg.n) && t.xg.n>=3 && t.xg.n<=5 &&
        [t.xg.for,t.xg.against].every(x=>Number.isFinite(x) && x>=0)) || teams[0].id===teams[1].id) continue;
    if (e.teamIds && e.xgSource==='bzzoiro' && !eq(e.teamIds,teams.map(t=>t.id))) continue;
    const rates=teams.map((t,i)=>(t.xg.for+teams[1-i].xg.against)/2);
    const model=forecast(...rates);
    if (!model || !model.every(probability) || !eq(model,e.model)) continue;
    result.push({event:'bz-'+e.id,sport:'football',league:e.league,home:e.home,away:e.away,start:e.kickoff,
      source:e.xgSource,observedAt:report.observedAt,model,rates,n:e.n,ids:teams.map(t=>t.id)});
  }
  return result;
}

export function nbaGames(rows,boards,now) {
  const latest=new Map();
  for (const r of rows) {
    if (!Array.isArray(r?.evidence?.teams) || !Array.isArray(r?.ratings?.teams)) continue;
    const ids=r.evidence.teams.map(t=>t?.id);
    if (r.sport!=='nba' || r.event!=='nba-'+r.evidence?.espnEventId || r.event!==r.evidence?.eventId ||
        r.market!=='moneyline' || r.line!==null || r.side!=='home' || !probability(r.base) ||
        !upcoming(r.start,now) || !fresh(r.observedAt,now) || !r.provider ||
        !Array.isArray(r.prices) || r.prices.length!==2 || !r.prices.every(n=>decimal(n)) ||
        ids?.length!==2 || !ids.every(x=>/^\d+$/.test(x)) || ids[0]===ids[1] ||
        !r.ratings.teams.every(t=>t?.source==='live-espn') || r.ratings.teams.length!==2) continue;
    const age=when(r.observedAt)-when(r.evidence.oddsFetchedAt);
    if (!(age>=0 && age<=900000)) continue;
    const options=boards.filter(b=>b.sport==='nba' && 'nba-'+b.event===r.event &&
      b.gameDate===r.start && eq(b.ids,ids) && when(b.capturedAt)<=now && when(b.capturedAt)<when(r.start)).map(b=>b.teams);
    if (r.teamNames) options.push(r.teamNames);
    const names=options[0];
    if (!Array.isArray(names) || names.length!==2 || !names.every(safeTeam) ||
        norm(names[0])===norm(names[1]) || !options.every(o=>eq(o,names))) continue;
    if (latest.has(r.event) && when(latest.get(r.event).observedAt)>=when(r.observedAt)) continue;
    latest.set(r.event,{event:r.event,sport:'nba',league:'nba',home:names[0],away:names[1],ids,
      start:r.start,source:'espn-nba',observedAt:r.observedAt,model:[r.base,null,1-r.base]});
  }
  return [...latest.values()];
}

const best = g=>leg(g,g.sport==='football'?'dc':'winner',g.model[0]>=g.model[2]?'home':'away');
const rank = (a,b)=>b.p-a.p || a.event.localeCompare(b.event);
const identity = t=>[t.date,t.kind].join('/');
export function candidates(games,now,revision) {
  const tickets=[];
  for (const [date,group] of Object.entries(Object.groupBy(games,g=>mxDay(when(g.start))))) {
    const ranked=group.map(best).filter(Boolean).sort(rank);
    const soccer=ranked.filter(l=>l.sport==='football');
    const nba=ranked.filter(l=>l.sport==='nba');
    const add=(kind,legs)=>{
      const stats=study(legs,group);
      if (!stats) return;
      const id=createHash('sha256').update(JSON.stringify([version,date,kind,legs.map(l=>[l.event,l.market,l.side,l.line])])).digest('hex').slice(0,12);
      tickets.push({version,id,revision,date,kind,createdAt:iso(now),legs,...stats});
    };
    for (const [kind,n] of [['double',2],['triple',3],['four',4]]) {
      if (soccer.length>=n) add(kind,soccer.slice(0,n));
    }
    if (nba.length>=2) add('nba',nba.slice(0,2));
    if (soccer.length && nba.length) add('mixed',[soccer[0],nba[0]]);
    const same=soccer.map(l=>{
      const goal=leg(group.find(g=>g.event===l.event),'goals','over');
      const stats=study([l,goal],group);
      return stats ? {legs:[l,goal],p:stats.p,event:l.event} : null;
    }).filter(Boolean).sort(rank);
    if (same[0]) add('same',same[0].legs);
  }
  return tickets.sort((a,b)=>a.date.localeCompare(b.date)||a.kind.localeCompare(b.kind));
}

export function newTickets(existing,planned) {
  const seen=new Set(existing.map(identity));
  return planned.filter(t=>{
    if (seen.has(identity(t))) return false;
    seen.add(identity(t));
    return true;
  });
}

export function nbaFinals(results) {
  return results.flatMap(f=>{
    if (f.source!=='espn' || !/^nba-\d+$/.test(f.event) || !Array.isArray(f.score) || f.score.length!==2 ||
        !f.score.every(s=>Number.isSafeInteger(s)&&s>=0) || f.score[0]===f.score[1]) return [];
    return [{event:f.event,ids:f.teamIds,start:f.start,source:f.source,observedAt:f.observedAt,
      winner:f.score[0]>f.score[1]?'home':'away'}];
  });
}

export function settle(ticket,finals,proof,now) {
  const published=when(proof?.publishedBy);
  if (!ticket || ticket.version!==version || !probability(ticket.p) || !Array.isArray(ticket.legs) ||
      ticket.legs.length<2 || proof?.id!==ticket.id || !/^[0-9a-f]{40}$/.test(proof?.revision) ||
      !(published>=when(ticket.createdAt) && published<=now) ||
      !ticket.legs.every(l=>l && published<when(l.start) && fresh(l.observedAt,when(ticket.createdAt)))) return null;
  const outcomes=[];
  for (const l of ticket.legs) {
    const found=finals.filter(f=>f.event===l.event);
    const f=found[0];
    if (found.length!==1 || f.start!==l.start || !(when(f.observedAt)>when(l.start) && when(f.observedAt)<=now) ||
        !['home','away','draw'].includes(f.winner)) return null;
    if (l.sport==='football') {
      if (f.source!=='bzzoiro' || l.league!==f.league || f.home!==l.home || f.away!==l.away ||
          l.period!=='90min' || (l.source==='bzzoiro' && !eq(l.ids,f.ids))) return null;
    } else if (l.sport!=='nba' || l.period!=='incl_ot' || f.source!=='espn' || !eq(l.ids,f.ids)) return null;
    let won;
    if (l.sport==='football' && l.market==='goals' && l.line===1.5 && l.side==='over' && typeof f.over15==='boolean') won=f.over15;
    else if (l.sport==='football' && l.market==='dc' && ['home','away'].includes(l.side) && l.line===null) won=f.winner==='draw'||f.winner===l.side;
    else if (l.market==='winner' && ['home','away','draw'].includes(l.side) && l.line===null) won=f.winner===l.side;
    else return null;
    outcomes.push({event:l.event,source:f.source,observedAt:f.observedAt,won});
  }
  return {id:ticket.id,at:iso(now),won:outcomes.every(r=>r.won),outcomes};
}

export function performance(tickets,results,proofs) {
  const summarize=rows=>{
    const settled=rows.flatMap(t=>{
      const r=results.filter(x=>x.id===t.id);
      return r.length===1 && typeof r[0].won==='boolean' ? [{...r[0],p:t.p}] : [];
    });
    const n=settled.length, wins=settled.filter(r=>r.won).length;
    const mean=fn=>n ? settled.reduce((sum,r)=>sum+fn(r),0)/n : null;
    const singles=settled.flatMap(r=>r.outcomes);
    return {registered:rows.length,confirmed:rows.filter(t=>proofs.some(p=>p.id===t.id)).length,
      settled:n,pending:rows.length-n,wins,losses:n-wins,hitRate:n?wins/n:null,
      expected:mean(r=>r.p),brier:mean(r=>(Number(r.won)-r.p)**2),
      missedOne:settled.filter(r=>r.outcomes.filter(o=>!o.won).length===1).length,
      legHitRate:singles.length?singles.filter(r=>r.won).length/singles.length:null,roi:null};
  };
  return {version,total:summarize(tickets),byKind:Object.fromEntries(
    Object.entries(Object.groupBy(tickets,t=>t.kind)).map(([k,v])=>[k,summarize(v)]))};
}
