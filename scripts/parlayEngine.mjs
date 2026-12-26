import {createHash} from 'node:crypto';
import {day, fresh, iso, when, mxDay, norm, leg, study, probability, version, sports, spreadSport, duo, marketState, exposure} from '../src/utils/parlays.js';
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
      source:e.xgSource,observedAt:report.observedAt,model,rates,n:e.n,ids:teams.map(t=>t.id),
      xg:teams.map(t=>({last:t.last,...t.xg}))});
  }
  return result;
}

// El modelo congelado del fútbol americano mide cobertura del hándicap.
// Una línea de medio punto garantiza que ambos lados sean complementarios.
function gridironEvidence(r,now) {
  const e=r.evidence;
  if (e?.sport!==r.sport || e.espnLeague!==(r.sport==='nfl'?'nfl':'college-football') ||
      r.market!=='spread' || !Number.isFinite(r.line) || Math.abs(r.line%1)!==0.5 ||
      !fresh(e.observedAt,now) || when(e.observedAt)>when(r.observedAt) ||
      !Array.isArray(e.teams) || !e.teams.every(t=>t && [t.ypp,t.yppAllowed,t.hoursBetweenStarts].every(x=>Number.isFinite(x)&&x>0) &&
        Number.isFinite(t.turnoverDiff) && fresh(t.statsAt,when(r.observedAt)) &&
        (r.sport!=='nfl' || (fresh(t.injuriesAt,when(r.observedAt)) && when(r.observedAt)-when(t.injuriesAt)<=10800000)))) return false;
  return true;
}

export function usGames(rows,boards,now) {
  const latest=new Map();
  for (const r of rows) {
    if (!r || !['nba','nfl','ncaaf'].includes(r.sport) || !Array.isArray(r.evidence?.teams)) continue;
    const ids=r.evidence.teams.map(t=>t?.id);
    const gridiron=spreadSport(r.sport);
    if (gridiron ? !gridironEvidence(r,now) :
      (r.market!=='moneyline' || r.line!==null || !Array.isArray(r.ratings?.teams) ||
       !r.ratings.teams.every(t=>t?.source==='live-espn') || r.ratings.teams.length!==2)) continue;
    if (!/^\d+$/.test(r.evidence.espnEventId) || r.event!==r.sport+'-'+r.evidence.espnEventId ||
        r.event!==r.evidence.eventId || r.side!=='home' || !probability(r.base) ||
        !upcoming(r.start,now) || !fresh(r.observedAt,now) || !r.provider ||
        !Array.isArray(r.prices) || r.prices.length!==2 || !r.prices.every(n=>decimal(n)) ||
        ids.length!==2 || !ids.every(x=>/^\d+$/.test(x)) || ids[0]===ids[1]) continue;
    const age=when(r.observedAt)-when(r.evidence.oddsFetchedAt);
    if (!(age>=0 && age<=900000)) continue;
    const options=boards.filter(b=>b.sport===r.sport && b.sport+'-'+b.event===r.event &&
      b.gameDate===r.start && eq(b.ids,ids) && when(b.capturedAt)<=now && when(b.capturedAt)<when(r.start)).map(b=>b.teams);
    if (r.teamNames) options.push(r.teamNames);
    const names=options[0];
    if (!Array.isArray(names) || names.length!==2 || !names.every(safeTeam) ||
        norm(names[0])===norm(names[1]) || !options.every(o=>eq(o,names))) continue;
    const [a,b]=r.prices.map(decimal);
    const alternative=gridiron && probability(r.defense)?{kind:'defense',p:r.defense}:
      !gridiron && r.marketProbability===b/(a+b)?{kind:'market',p:r.marketProbability}:null;
    const g={alternative,event:r.event,sport:r.sport,league:r.sport,home:names[0],away:names[1],ids,
      start:r.start,source:'espn-'+r.sport,observedAt:r.observedAt,model:[r.base,null,1-r.base],
      ...(gridiron?{line:r.line}:{}),book:r.provider,oddsAt:r.evidence.oddsFetchedAt};
    const old=latest.get(r.event);
    if (!old || when(g.observedAt)>when(old.game.observedAt)) latest.set(g.event,{game:g});
    else if (when(g.observedAt)===when(old.game.observedAt) && !eq(old.game,g)) old.conflict=true;
  }
  return [...latest.values()].filter(x=>!x.conflict).map(x=>x.game);
}

const best=g=>leg(g,g.sport==='football'?'dc':spreadSport(g.sport)?'spread':'winner',
  g.model[0]>=g.model[2]?'home':'away');
const rank = (a,b)=>b.p-a.p || a.event.localeCompare(b.event);
const identity = t=>[t.date,t.kind,t.kind==='mixed'?duo(t):''].join('/');
export function candidates(games,now,revision) {
  const tickets=[];
  for (const [date,group] of Object.entries(Object.groupBy(games,g=>mxDay(when(g.start))))) {
    const ranked=group.filter(g=>marketState(g,now)==='ok').map(best).filter(Boolean).sort(rank);
    const soccer=ranked.filter(l=>l.sport==='football');
    const groups=Object.groupBy(ranked,l=>l.sport);
    const add=(kind,legs)=>{
      const stats=study(legs,group);
      if (!stats) return;
      const id=createHash('sha256').update(JSON.stringify([version,date,kind,legs.map(l=>[l.event,l.market,l.side,l.line])])).digest('hex').slice(0,12);
      tickets.push({version,id,revision,date,kind,createdAt:iso(now),legs,...stats});
    };
    for (const [kind,n] of [['double',2],['triple',3],['four',4]]) {
      if (soccer.length>=n) add(kind,soccer.slice(0,n));
    }
    const available=Object.keys(sports).filter(s=>groups[s]?.length);
    for (const [i,s] of available.entries()) {
      if (s!=='football' && groups[s].length>=2) add(s,groups[s].slice(0,2));
      for (const other of available.slice(i+1)) add('mixed',[groups[s][0],groups[other][0]]);
    }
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

export function usFinals(results) {
  return results.flatMap(f=>{
    if (f.source!=='espn' || !/^(nba|nfl|ncaaf)-\d+$/.test(f.event) || !Array.isArray(f.score) || f.score.length!==2 ||
        !f.score.every(s=>Number.isSafeInteger(s)&&s>=0) || (f.event.startsWith('nba-') && f.score[0]===f.score[1])) return [];
    return [{event:f.event,ids:f.teamIds,start:f.start,source:f.source,observedAt:f.observedAt,
      score:f.score,winner:f.score[0]===f.score[1]?'draw':f.score[0]>f.score[1]?'home':'away'}];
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
    } else if (l.sport==='mlb') {
      if (l.period!=='incl_extra' || f.source!=='mlb' || f.winner==='draw' ||
          !eq(l.ids,f.ids) || !l.starters || !eq(l.starters,f.starters)) return null;
    } else if (!['nba','nfl','ncaaf'].includes(l.sport) || !l.event.startsWith(l.sport+'-') ||
        l.period!=='incl_ot' || f.source!=='espn' || !eq(l.ids,f.ids)) return null;
    let won;
    if (spreadSport(l.sport)) {
      if (l.market!=='spread' || !Number.isFinite(l.line) || Math.abs(l.line%1)!==0.5 ||
          !['home','away'].includes(l.side) || !Array.isArray(f.score) || f.score.length!==2 ||
          !f.score.every(v=>Number.isSafeInteger(v)&&v>=0)) return null;
      const margin=f.score[0]-f.score[1];
      won=(l.side==='home'?margin:-margin)+l.line>0;
    } else if (l.sport==='football' && l.market==='goals' && l.line===1.5 && l.side==='over' && typeof f.over15==='boolean') won=f.over15;
    else if (l.sport==='football' && l.market==='dc' && ['home','away'].includes(l.side) && l.line===null) won=f.winner==='draw'||f.winner===l.side;
    else if (l.market==='winner' && ['home','away','draw'].includes(l.side) && l.line===null) won=f.winner===l.side;
    else return null;
    outcomes.push({event:l.event,source:f.source,observedAt:f.observedAt,...(f.score?{score:f.score}:{}),won});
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
  const byPair=Object.groupBy(tickets.filter(t=>t.kind==='mixed'),duo);
  const byDate=Object.groupBy(tickets,t=>t.date);
  return {version,exposure:Object.fromEntries(Object.entries(byDate).map(([k,v])=>[k,exposure(v)])),total:summarize(tickets),byPair:Object.fromEntries(
    Object.entries(byPair).map(([k,v])=>[k,summarize(v)])),byKind:Object.fromEntries(
    Object.entries(Object.groupBy(tickets,t=>t.kind)).map(([k,v])=>[k,summarize(v)]))};
}
