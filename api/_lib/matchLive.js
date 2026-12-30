import {espnBook,decimal,sameBook} from '../../src/utils/espnEvidence.js';
import {matchesSoccer,soccerCode} from '../../src/utils/footballIdentity.js';
import {iso,when,round} from '../../src/utils/parlays.js';

const leagues={nba:'basketball/nba',nfl:'football/nfl',ncaaf:'football/college-football',mlb:'baseball/mlb'};
const eastern=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'});
const sides=['home','away'];
const pre=s=>s?.type?.state==='pre' && !s.type.completed && s.type.name==='STATUS_SCHEDULED';
const id=x=>/^[1-9]\d*$/.test(x);
const limit=(g,now)=>when(g.start)-now<=1800000?300000:900000;

export async function scoreboard(sport,league,date,read,clock) {
  const code=soccerCode(league);
  const path=sport==='football' && code?'soccer/'+code:leagues[sport];
  if (!path || !/^\d{4}-\d\d-\d\d$/.test(date)) return null;
  const url='https://site.api.espn.com/apis/site/v2/sports/'+path+'/scoreboard?dates='+
    date.replaceAll('-','')+(sport==='ncaaf'?'&groups=80':'')+'&limit=200';
  try {
    const res=await read(url,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(4800)});
    if (!res.ok) return null;
    const body=await res.json(),now=clock(),age=Number(res.headers.get('age')??0)*1000;
    const stamp=Date.parse(res.headers.get('date'));
    if (!(age>=0 && age<900000) || stamp>now+30000 || !Array.isArray(body.events)) return null;
    const at=Math.min(now-age,Number.isFinite(stamp)?stamp:now);
    if (now-at>=900000) return null;
    return {at:iso(at),events:body.events};
  } catch {return null;}
}

export function teamsFor(e) {
  if (!id(e?.id) || e.competitions?.length!==1) return null;
  const c=e.competitions[0],teams=c?.competitors;
  if (teams?.length!==2 || !pre(c.status) || (e.status && !pre(e.status)) ||
      when(c.date)!==when(e.date) || (c.id && c.id!==e.id)) return null;
  const pair=sides.map(s=>teams.find(t=>t.homeAway===s)?.team);
  if (!pair.every(t=>id(t?.id) && t.displayName) || pair[0].id===pair[1].id) return null;
  return pair;
}

export function inspectEvent(g,board,now) {
  const at=board?.at, age=now-when(at);
  if (!(when(g.start)>now)) return {status:'started'};
  if (!(age>=0 && age<limit(g,now))) return {status:'unavailable'};
  const soccer=g.sport==='football', mlb=g.sport==='mlb' && g.source!=='espn-only';
  const expected=mlb?g.inputs?.espnId:g.event.split('-')[1];
  const matches=board.events.filter(e=>{
    if (!soccer) return String(expected)===e.id;
    const pair=teamsFor(e);
    if (!pair || g.source!=='bzzoiro') return false;
    const team=t=>({espnId:t.id,name:t.displayName});
    return matchesSoccer({id:'soccer-'+e.id,home:team(pair[0]),away:team(pair[1]),
      leagueCode:soccerCode(g.league),gameDate:e.date},g);
  });
  if (matches.length!==1) return {status:'unmatched',at};
  const e=matches[0], pair=teamsFor(e);
  const ids=mlb?g.inputs?.espnIds:g.ids;
  if (!pair || when(e.date)!==when(g.start) || (!soccer && !pair.every((t,i)=>t.id===String(ids?.[i]))))
    return {status:'changed',at};
  const c=e.competitions[0];
  const books=(c.odds??[]).map(o=>espnBook(o)).filter(b=>b?.provider);
  return {status:'verified',at,source:'ESPN',eventId:e.id,ids:pair.map(t=>t.id),
    venue:c.venue?.fullName??null,neutral:c.neutralSite??null,books};
}

export async function checkEvent(g,read,clock) {
  const date=g.sport==='football'?iso(when(g.start)).slice(0,10):eastern.format(when(g.start));
  try {return inspectEvent(g,await scoreboard(g.sport,g.league,date,read,clock),clock());}
  catch {return {status:'unavailable'};}
}

// Comparar los dos precios del mismo mercado. 1X2 siempre requiere el empate.
export function contrast(live,ref,sport) {
  const missing={status:'unverified'};
  if (live.status!=='verified') return missing;
  const books=live.books.filter(b=>sameBook(b.provider,ref.provider));
  if (books.length!==1) return missing;
  const {market,side,line,american}=ref, pair=books[0][market];
  const keys=market==='total'?['over','under']:market==='moneyline' && sport==='football'?['home','draw','away']:sides;
  if (!keys.includes(side) || !pair || (pair.draw && keys.length!==3)) return missing;
  const odds=keys.map(k=>decimal(pair[k]?.american));
  if (!odds.every(Boolean)) return missing;
  if (market!=='moneyline' && (!keys.every(k=>Number.isFinite(pair[k].line)) ||
      pair[keys[0]].line!==(market==='spread'?-pair[keys[1]].line:pair[keys[1]].line))) return missing;
  const p=pair[side], value=decimal(p.american);
  const moved=p.line!==line;
  const fair=market!=='moneyline' && !Number.isInteger(p.line) && Math.abs(p.line%1)!==0.5?null:
    round(1/value/odds.reduce((sum,q)=>sum+1/q,0));
  return {status:moved?'line_changed':american==null?'reference':american!==p.american?'price_changed':'same',
    provider:books[0].provider,at:live.at,line:p.line,american:p.american,decimal:value,
    fair:moved || (market!=='moneyline' && Number.isInteger(line))?null:fair};
}

const unique=(rows,key)=>rows?.filter(r=>String(r?.team?.id)===key);
function teamContext(body,key,now) {
  const previous=unique(body.lastFiveGames,key);
  const games=previous?.length===1?previous[0].events??[]:[];
  const form=games.filter(e=>id(e.id) && games.filter(x=>x.id===e.id).length===1 &&
    when(e.gameDate)<now && ['W','L','D','T'].includes(e.gameResult) &&
    [String(e.homeTeamId),String(e.awayTeamId)].includes(key) &&
    [e.homeTeamScore,e.awayTeamScore].every(v=>/^\d{1,3}$/.test(v)))
    .sort((a,b)=>when(b.gameDate)-when(a.gameDate)).slice(0,5)
    .map(e=>{
      const home=String(e.homeTeamId)===key;
      return {id:e.id,date:e.gameDate,opponentId:String(home?e.awayTeamId:e.homeTeamId),opponent:e.opponent?.displayName??null,home,
        result:e.gameResult,scored:Number(home?e.homeTeamScore:e.awayTeamScore),
        conceded:Number(home?e.awayTeamScore:e.homeTeamScore)};
    });
  const list=unique(body.injuries,key);
  const reports=list?.length===1?list[0].injuries?.filter(x=>x.athlete?.displayName && x.status && when(x.date)<=now)
    .map(x=>({athleteId:x.athlete.id??null,name:x.athlete.displayName,status:x.status,reportedAt:x.date})):null;
  const rosters=unique(body.rosters,key);
  const starters=rosters?.length===1?rosters[0].roster?.filter(x=>x.starter===true).map(x=>x.athlete?.displayName):null;
  return {id:key,form:form.length?form:null,injuryReports:reports?.length?reports:null,
    listedStarters:starters?.length && starters.every(Boolean)?starters:null};
}

export async function enrichEvent(g,live,read,clock) {
  if (live.status!=='verified') return live;
  const path=g.sport==='football'?'soccer/'+soccerCode(g.league):leagues[g.sport];
  try {
    const res=await read('https://site.api.espn.com/apis/site/v2/sports/'+path+'/summary?event='+live.eventId,
      {cache:'no-store',redirect:'error',signal:AbortSignal.timeout(4500)});
    if (!res.ok) return live;
    const body=await res.json(),now=clock(),h=body.header,c=h?.competitions?.[0];
    const date=Date.parse(res.headers.get('date')),age=Number(res.headers.get('age')??0)*1000;
    const at=Math.min(now-age,Number.isFinite(date)?date:now);
    if (!(age>=0 && now-at<limit(g,now)) || date>now+30000) return live;
    if (h?.id!==live.eventId || h.competitions?.length!==1 || c.id!==h.id ||
        when(c.date)!==when(g.start) || !pre(c.status) || c.competitors?.length!==2 ||
        !sides.every((s,i)=>c.competitors.find(t=>t.homeAway===s)?.team?.id===live.ids[i]))
      return {status:'conflict',at:iso(at)};
    const teams=live.ids.map(k=>teamContext(body,k,at));
    // Una lista vacía explícita es distinta de una sección omitida o descartada al validar.
    if (g.sport==='nba') for (const t of teams) {
      const entries=unique(body.injuries,t.id);
      const source=entries?.length===1?entries[0].injuries:null;
      if (Array.isArray(source) && source.length===0) t.injuryReports=[];
      else if (source?.length!==t.injuryReports?.length) t.injuryReports=null;
    }
    return {...live,contextAt:iso(at),teams};
  } catch {return live;}
}

export async function liveEvidence(g,read,clock) {
  const live=await enrichEvent(g,await checkEvent(g,read,clock),read,clock);
  const now=clock();
  if (when(g.start)<=now) return {status:'started'};
  if (live.status==='verified' && now-when(live.at)>=limit(g,now)) return {status:'unavailable'};
  return live;
}

// Descubrimiento limitado al día CDMX seleccionado y ligas permitidas.
// Los juegos encontrados sin modelo solo reciben contexto observado.
export async function discover(sport,date,read,clock) {
  if (!Object.hasOwn(leagues,sport)) return [];
  const begin=Date.parse(date+'T00:00:00-06:00'),end=begin+86400000;
  const dates=[...new Set([eastern.format(begin),eastern.format(end-1)])];
  const boards=await Promise.all(dates.map(d=>scoreboard(sport,null,d,read,clock)));
  const result=[];
  for (const board of boards) for (const e of board?.events??[]) {
    const pair=teamsFor(e);
    if (!pair || !(when(e.date)>=begin && when(e.date)<end && when(e.date)>clock())) continue;
    result.push({event:sport+'-'+e.id,sport,league:sport,home:pair[0].displayName,away:pair[1].displayName,
      start:e.date,ids:pair.map(t=>t.id),source:'espn-only'});
  }
  return result;
}
