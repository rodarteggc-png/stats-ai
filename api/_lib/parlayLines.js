import {verifyNba} from './nbaAvailability.js';
import {espnBook,sameBook} from '../../src/utils/espnEvidence.js';
import {ticketAudit,when,iso,spreadSport,fresh,diversify,currentTickets,blockReason,open,marketState} from '../../src/utils/parlays.js';

const eastern=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'});
const endpoint=g=>'https://site.api.espn.com/apis/site/v2/sports/football/'+
  (g.sport==='ncaaf'?'college-football':'nfl')+'/scoreboard?dates='+
  eastern.format(when(g.start)).replaceAll('-','')+(g.sport==='ncaaf'?'&groups=80':'')+'&limit=200';

// Lectura previa del mismo mercado. Nunca reutilizar un precio de apertura.
export function inspectLine(g,events,now) {
  const missing={status:'unavailable',at:iso(now)};
  const found=events?.filter(e=>g.event===g.sport+'-'+e?.id);
  if (found?.length!==1 || found[0].competitions?.length!==1) return missing;
  const e=found[0], c=e.competitions[0];
  const teams=c.competitors??[];
  const scheduled=status=>status?.type?.state==='pre' && !status.type.completed &&
    (!status.type.name || status.type.name==='STATUS_SCHEDULED');
  if (when(e.date)!==when(g.start) || (c.date && when(c.date)!==when(g.start)) ||
      !scheduled(c.status) || (e.status && !scheduled(e.status)) ||
      !(when(g.start)>now) || teams.length!==2 || g.ids?.length!==2 || !g.ids.every(id=>/^[1-9]\d*$/.test(id)) || g.ids[0]===g.ids[1] ||
      !['home','away'].every((side,i)=>teams.find(t=>t.homeAway===side)?.team?.id===g.ids[i]))
    return {...missing,status:'changed'};
  const books=(c.odds??[]).filter(o=>sameBook(o.provider?.name??o.provider?.displayName,g.book));
  if (books.length!==1) return missing;
  const group=books[0].pointSpread;
  if (!!group?.home?.current!==!!group?.away?.current) return missing;
  if (group?.home?.current && [group.home,group.away].some(t=>t.current.odds==null)) return missing;
  const {home,away}=espnBook(books[0]).spread;
  if (!home || !away || home.line!==-away.line) return missing;
  return {status:'observed',at:iso(now),event:g.event,start:g.start,ids:g.ids,book:g.book,line:home.line};
}

// Una lectura por liga y día. El llamante solo puede consultar el corte publicado.
export async function verifyLines(games,read=fetch,clock=Date.now) {
  const now=clock();
  const targets=games.filter(g=>spreadSport(g.sport) && when(g.start)>now && fresh(g.observedAt,now));
  const nba=verifyNba(games,read,clock);
  const checks=new Map();
  await Promise.all(Object.entries(Object.groupBy(targets,endpoint)).map(async ([url,rows])=>{
    try {
      const response=await read(url,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(4500)});
      if (!response.ok) return;
      const data=await response.json(), at=clock();
      const date=Date.parse(response.headers?.get('date'));
      const age=Number(response.headers?.get('age')??0)*1000;
      if (age<0 || !Number.isFinite(age) || date>at+30000) return;
      const observed=Math.min(at-age,Number.isFinite(date)?date:at);
      for (const g of rows) checks.set(g.event,inspectLine(g,data.events,observed));
    } catch { /* Sin segunda lectura se suspende el mercado. */ }
  }));
  const reviewed=await nba;
  return reviewed.map(g=>spreadSport(g.sport)?{...g,check:checks.get(g.event)??null}:g);
}

export function splitBoard(feed,now) {
  const all=[...feed.tickets,...(feed.paused??[])];
  const tickets=currentTickets({...feed,tickets:all},now);
  const paused=all.filter(t=>open(t,now) && blockReason(t,feed.games,now));
  const coverage=Object.fromEntries(Object.keys(feed.coverage??{}).map(s=>[s,
    feed.games.filter(g=>g.sport===s && marketState(g,now)==='ok').length]));
  const diverse=Object.fromEntries(Object.entries(Object.groupBy(tickets,t=>t.date))
    .map(([date,rows])=>[date,diversify(rows).map(t=>t.id)]));
  return {...feed,tickets:tickets.map(t=>({...t,audit:ticketAudit(t,feed.games,now)})),paused,coverage,diverse};
}

export async function liveBoard(feed,read=fetch,clock=Date.now) {
  const games=fresh(feed.asOf,clock())?await verifyLines(feed.games,read,clock):[];
  return splitBoard({...feed,games},clock());
}
