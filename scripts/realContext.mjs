import { starters } from '../src/services/confirmedLineups.js';
// Datos observados antes del inicio. Nunca usar un resumen posterior como previa.
import { espnJson, espnLeagueFor } from './captureClosingOdds.mjs';
import { getTeamInjuryReport } from '../src/services/sleeperService.js';

const base = 'https://site.api.espn.com/apis/site/v2/sports';

export function recentGames(schedule, teamId, cutoff) {
  if (!teamId || schedule?.team?.id !== teamId || !Array.isArray(schedule.events)) return null;
  const games = new Map();
  for (const e of schedule.events) {
    const c = e.competitions?.[0];
    const start = Date.parse(e.date);
    if (!e.id || !(start < cutoff) || c?.status?.type?.completed !== true
      || c.status.type.state !== 'post' || c.competitors?.length !== 2) continue;
    const mine = c.competitors.find(t => t.team?.id === teamId);
    const rival = c.competitors.find(t => t.team?.id && t.team.id !== teamId);
    if (!mine || !rival) continue;
    const scores = [mine,rival].map(t => t.score?.value ?? t.score);
    if (!scores.every(s => /^\d+$/.test(String(s)))) continue;
    const [a,b] = scores.map(Number);
    games.set(e.id,{id:e.id, date:e.date, opponent:rival.team.id, scored:a, conceded:b,
      result:a === b ? 'D' : a > b ? 'W' : 'L'});
  }
  return [...games.values()].sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)).slice(0,5);
}

export async function observeContext(event, mapping, fetchImpl = fetch, clock = Date.now) {
  const c = event?.competitions?.[0];
  const kickoff = Date.parse(event?.date);
  const cutoff = clock();
  if (!mapping || !event?.id || !(cutoff < kickoff) || c?.status?.type?.state !== 'pre') return null;
  const root = base + '/' + mapping.sport + '/' + mapping.league;
  const teams = ['home','away'].map(side=>c.competitors?.find(t=>t.homeAway === side)?.team);
  if (!teams.every(t=>t?.id && t.displayName) || teams[0].id === teams[1].id) return null;
  const read = url => espnJson(url,fetchImpl).catch(()=>null);
  const soccer = mapping.sport === 'soccer';
  const summary = soccer ? await read(root + '/summary?event=' + event.id) : null;
  const pre = summary?.header?.id === event.id && summary.header.competitions?.[0]?.status?.type?.state === 'pre';
  const sides = await Promise.all(teams.map(async team=>{
    const url = root + '/teams/' + team.id + '/schedule';
    const form = recentGames(await read(url),team.id,cutoff);
    const injury = ['nba','nfl'].includes(mapping.league)
      ? await getTeamInjuryReport(team.displayName,mapping.league).catch(()=>null) : null;
    return {teamId:team.id, name:team.displayName, scheduleUrl:url,
      recent:form?.length ? form : null,
      hoursBetweenStarts: form?.length ? Math.floor((kickoff-Date.parse(form[0].date))/3600000) : null,
      starters: pre ? starters(summary,team.id) : null,
      injuries:injury?.observedAt ? {source:'Sleeper', observedAt:injury.observedAt,
        reports:injury.injuredList.map(p=>({id:p.id,status:p.status}))} : null};
  }));
  const observed = clock();
  if (observed >= kickoff) return null;
  return {source:'ESPN',eventId:event.id, league:mapping.league, kickoff:event.date,
    observedAt:new Date(observed).toISOString(),home:sides[0],away:sides[1]};
}

export async function contextForPick(pick, event, fetchImpl, clock) {
  if (!event || Date.parse(event.date) !== Date.parse(pick.gameDate)) return null;
  const names = ['home','away'].map(side=>event.competitions[0].competitors.find(t=>t.homeAway===side)?.team?.displayName);
  if (names.join(' vs ') !== pick.game) return null;
  const context = await observeContext(event,espnLeagueFor(pick),fetchImpl,clock);
  return context ? {pickId:pick.id,...context} : null;
}
