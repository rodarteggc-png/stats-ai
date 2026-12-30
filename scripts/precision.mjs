// Registro prospectivo separado de las alertas y del ensayo market50.
import {createHash} from 'node:crypto';
import {calculateNflProbabilities} from '../src/utils/gridiron.js';
import {simulateNflMatch} from '../src/utils/monteCarlo.js';
import {decimal} from '../src/utils/espnEvidence.js';
import {fresh} from '../src/services/sportEvidence.js';

const sports = ['nba','nfl','ncaaf'];
export function windowFor(minutes) {
  if (!(minutes>0 && minutes<=1440)) return null;
  return minutes<=10 ? 'T10' : minutes<=30 ? 'T30' : minutes<=90 ? 'T90' : 'first';
}

function football(m,sport) {
  const [h,a]=m.evidence.teams;
  const {spread,overUnder}=m.vegas;
  const college=sport==='ncaaf';
  const wind=m.weather?.windMph;
  const seed=createHash('sha256').update(m.id).digest().readUInt32LE();
  function project(defense) {
    // Hipótesis experimental, sin penalizaciones aprendidas ni EPA inferido.
    const home=defense ? (h.ypp+a.yppAllowed)/2 : h.ypp;
    const away=defense ? (a.ypp+h.yppAllowed)/2 : a.ypp;
    const p=calculateNflProbabilities(home,h.turnoverDiff,away,a.turnoverDiff,0,0,spread,
      null,null,overUnder,wind,college,m.home.daysRest,m.away.daysRest,m.neutralSite);
    const mc=simulateNflMatch(p.expectedHomeLead,spread,overUnder,wind,{iterations:10000,isCollege:college,seed});
    return {spread:mc.homeCoverProb,moneyline:mc.homeWinProb,
      total:m.weather?.isDome || Number.isFinite(wind) ? Number(p.totalsEvaluation.overProb) : null};
  }
  return {base:project(false),defense:project(true),seed};
}

export function snapshots(eligible,previous,now,run) {
  const seen=new Set(previous.map(r=>r.id));
  const rows=[];
  for (const sport of sports) for (const m of eligible?.[sport] ?? []) {
    const minutes=(Date.parse(m.gameDate)-now)/60000;
    const window=windowFor(minutes);
    const book=m.espnBook;
    if (!window || !book?.provider || !m.evidence || !fresh(m.oddsFetchedAt,now,900000)) continue;
    if (sport==='nba' && (!m.ratingEvidence || m.probabilities?.ratingsSource!=='live')) continue;
    if (sport!=='nba' && !m.evidence.teams.every(t=>t.ypp>0 && t.yppAllowed>0 && Number.isFinite(t.turnoverDiff))) continue;
    const p=m.probabilities;
    const model=sport==='nba' ? {base:{spread:p.homeCoverProb,total:p.overProb,moneyline:p.homeWinProb}} : football(m,sport);
    const context=m.evidence.teams.map(t=>({hours:t.hoursBetweenStarts,rotation:t.rotation??null,
      starterMinutes:t.starterMinutes??null,reports:t.reports??null}));
    for (const market of ['spread','total','moneyline']) {
      const total=market==='total';
      const side=total?'over':'home';
      const pair=book[market];
      const first=pair?.[side], other=pair?.[total?'under':'away'];
      const q=decimal(first?.american), r=decimal(other?.american);
      if (!q || !r || pair.draw || !Number.isFinite(model.base[market])) continue;
      const line=first.line;
      if (market!=='moneyline') {
        const input=sport==='nba' ? m[market] : m.vegas[total?'overUnder':'spread'];
        if (line!==input || Math.abs(line%1)!==0.5 || other.line!==(total?line:-line)) continue;
      } else if (sport!=='nba') continue; // posible empate en NFL
      const id=['pre-v1',m.id,m.gameDate,market,window].join('|');
      if (seen.has(id)) continue;
      seen.add(id);
      rows.push({...run,id,sport,teamNames:[m.home?.name,m.away?.name],event:m.id,start:m.gameDate,observedAt:new Date(now).toISOString(),
        minutes,window,market,side,line,provider:book.provider,prices:[first.american,other.american],
        marketProbability:r/(q+r),base:model.base[market]/100,
        defense:model.defense ? model.defense[market]/100 : null,seed:model.seed??null,
        neutralSite:m.neutralSite??null,venue:m.venue?.id??null,indoor:m.weather?.isDome??null,
        ratings:m.ratingEvidence??null,context,evidence:m.evidence});
    }
  }
  return rows;
}

export function dueEvents(events,previous,now) {
  const done=new Set(previous.map(r=>[r.event,r.start,r.window].join('|')));
  return events.filter(({id,start})=>{
    const w=windowFor((Date.parse(start)-now)/60000);
    return w && w!=='first' && !done.has([id,start,w].join('|'));
  });
}

// Sólo diagnósticos. Un intento sin evidencia nunca sustituye a un pronóstico.
export function windowMisses(events,slate,previous,added,now,run) {
  const key=(event,start,window)=>JSON.stringify([event,start,window]);
  const seen=new Set([...previous,...added].map(r=>key(r.event,r.start,r.window)));
  const misses=[];
  for (const {id:event,start} of events) {
    const window=windowFor((Date.parse(start)-now)/60000);
    if (!window || !/^(nba|nfl|ncaaf)-[0-9]+$/.test(event) || seen.has(key(event,start,window))) continue;
    seen.add(key(event,start,window));
    const excluded=slate.excluded?.find(r=>r.id===event);
    const eligible=slate.eligible?.[event.split('-')[0]]?.find(r=>r.id===event);
    const reason=excluded?'excluded':!eligible?'not_returned':
      eligible.gameDate!==start?'rescheduled':'no_valid_market';
    misses.push({...run,event,start,window,checkedAt:new Date(now).toISOString(),
      reason,filters:excluded?.reasons??[]});
  }
  return misses;
}
