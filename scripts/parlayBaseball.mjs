// Log5 con récord de temporada regular. Los abridores identifican el evento,
// sin ajustes de probabilidad inventados por cambios de lanzador.
import {calculateLog5WinProbability} from '../src/utils/sabermetrics.js';
import {decimal} from '../src/utils/espnEvidence.js';
import {day,fresh,iso,norm,when,probability} from '../src/utils/parlays.js';
import {unique,validId} from './football/history.mjs';

const sides=['home','away'];
const two=values=>Array.isArray(values) && values.length===2 && values.every(validId) && values[0]!==values[1];

export function baseballSnapshots(matches,now) {
  const rows=[];
  for (const m of matches??[]) {
    const info=m?.parlayEvidence;
    const e=m?.evidence;
    const teams=e?.teams;
    const pair=m?.espnBook?.moneyline;
    const start=when(m?.gameDate);
    if (info?.type!=='R' || !/^mlb-\d+$/.test(m.id) || m.isCompleted || m.isPostponed ||
        !(start>now && start<=now+day) || e?.sport!=='mlb' || e.eventId!==m.id ||
        !/^\d+$/.test(e.espnEventId) || when(info.espnStart)!==start || info.matches!==1 ||
        !Array.isArray(e.espnTeamIds) || !two(e.espnTeamIds.map(Number)) || !fresh(e.observedAt,now) ||
        !(when(e.oddsFetchedAt)<=now && now-when(e.oddsFetchedAt)<=900000) ||
        !m.espnBook?.provider || !pair || pair.draw ||
        !sides.every(s=>pair[s]?.line===null && decimal(pair[s].american))) continue;
    if (!Array.isArray(teams) || !two(teams.map(t=>t?.id)) || !two(teams.map(t=>t?.starter)) ||
        !teams.every((t,i)=>[t.ops,t.whip,t.bullpenWhip].every(n=>Number.isFinite(n)&&n>0) &&
          t.id===m[sides[i]]?.mlbId && t.starter===m[sides[i]].pitcher?.id)) continue;
    const records=info.records;
    if (!Array.isArray(records) || records.length!==2 || !records.every(r=>r &&
        [r.wins,r.losses].every(n=>Number.isSafeInteger(n)&&n>=0) && r.wins+r.losses>0)) continue;
    const names=sides.map(s=>m[s].name);
    if (!names.every(n=>norm(n) && n.length<=90 && !/[<>\r\n]/.test(n)) || norm(names[0])===norm(names[1])) continue;
    const [h,a]=records;
    const p=calculateLog5WinProbability(h.wins,h.wins+h.losses,a.wins,a.wins+a.losses).homeWinLog5/100;
    if (!probability(p)) continue;
    rows.push({event:m.id,sport:'mlb',league:'mlb',start:m.gameDate,source:'mlb-log5',
      observedAt:iso(now),ids:teams.map(t=>t.id),starters:teams.map(t=>t.starter),
      home:names[0],away:names[1],model:[p,null,1-p],book:m.espnBook.provider,oddsAt:e.oddsFetchedAt,
      inputs:{records:records.map(({wins,losses})=>({wins,losses})),espnId:e.espnEventId,espnIds:e.espnTeamIds,
        prices:sides.map(s=>pair[s].american),stats:teams.map(({ops,whip,bullpenWhip})=>({ops,whip,bullpenWhip}))}});
  }
  return unique(rows,r=>r.event);
}

export function baseballGames(rows,now) {
  // Una lista nueva vacía retira la anterior.
  const batch=rows.at(-1);
  if (!fresh(batch?.observedAt,now) || !Array.isArray(batch.games)) return [];
  return unique(batch.games.filter(g=>g.sport==='mlb' && g.source==='mlb-log5' &&
    g.observedAt===batch.observedAt && two(g.starters) && two(g.ids) && probability(g.model?.[0]) &&
    when(g.start)>now+300000),g=>g.event);
}

export function baseballFinal(data,now) {
  const meta=data?.gameData, live=data?.liveData;
  if (!validId(data?.gamePk) || meta?.game?.pk!==data.gamePk || meta.game.type!=='R' ||
      meta.status?.abstractGameState!=='Final' || meta.status.detailedState!=='Final' ||
      !(when(meta.datetime?.dateTime)<now) || !(live?.linescore?.currentInning>=9)) return null;
  const ids=sides.map(s=>meta.teams?.[s]?.id);
  const starters=sides.map(s=>live.boxscore?.teams?.[s]?.pitchers?.[0]);
  const score=sides.map(s=>live.linescore.teams?.[s]?.runs);
  if (!two(ids) || !two(starters) || !ids.every((id,i)=>live.boxscore.teams[sides[i]].team?.id===id) ||
      !score.every(n=>Number.isSafeInteger(n)&&n>=0) || score[0]===score[1]) return null;
  return {event:'mlb-'+data.gamePk,source:'mlb',ids,starters,score,start:meta.datetime.dateTime,
    observedAt:iso(now),winner:score[0]>score[1]?'home':'away'};
}

export async function baseballFinals(tickets,results,clock=Date.now,request=fetch) {
  const now=clock();
  const settled=new Set(results.map(r=>r.id));
  const pending=tickets.filter(t=>!settled.has(t.id)).flatMap(t=>t.legs)
    .filter(l=>l.sport==='mlb' && /^mlb-\d+$/.test(l.event) && now-when(l.start)>=7200000 && now-when(l.start)<7*day);
  const ids=[...new Set(pending.map(l=>l.event.slice(4)))].slice(0,12);
  const scores=[];
  for (let i=0;i<ids.length;i+=3) await Promise.all(ids.slice(i,i+3).map(async id=>{
    try {
      const response=await request('https://statsapi.mlb.com/api/v1.1/game/'+id+'/feed/live?fields=gamePk,gameData,game,pk,type,datetime,dateTime,status,abstractGameState,detailedState,teams,home,away,id,liveData,linescore,currentInning,runs,boxscore,pitchers,team',
        {signal:AbortSignal.timeout(6000),redirect:'error'});
      if (response.ok) {
        const final=baseballFinal(await response.json(),clock());
        if (final?.event==='mlb-'+id) scores.push(final);
      }
    } catch { console.warn('Final MLB pendiente',id); }
  }));
  return scores;
}
