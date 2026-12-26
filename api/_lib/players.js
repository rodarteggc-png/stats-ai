import {day,iso,norm,round,when} from '../../src/utils/parlays.js';

const numericId=s=>typeof s==='string' && /^[1-9]\d*$/.test(s);
const count=s=>typeof s==='string' && /^\d{1,3}$/.test(s)?Number(s):null;
const metrics=['points','rebounds','assists','shots','threesAttempted'];
const one=rows=>rows?.length===1?rows[0]:null;
function shots(s) {
  const match=typeof s==='string' && /^(\d{1,3})-(\d{1,3})$/.exec(s);
  if (!match || +match[1]>+match[2]) return null;
  return {made:+match[1],attempts:+match[2]};
}

function performanceOf(row,labels) {
  if (!numericId(row?.athlete?.id) || !norm(row.athlete.displayName) || row.didNotPlay!==false ||
      !Array.isArray(row.stats) || row.stats.length!==labels.length) return null;
  const value=k=>row.stats[labels.indexOf(k)];
  const minutes=count(value('MIN')),points=count(value('PTS')),rebounds=count(value('REB')),assists=count(value('AST'));
  const fg=shots(value('FG')),three=shots(value('3PT')),ft=shots(value('FT'));
  if (!(minutes>0) || rebounds==null || assists==null || !fg || !three || !ft ||
      three.attempts>fg.attempts || three.made>fg.made || three.attempts-three.made>fg.attempts-fg.made ||
      points!==fg.made*2+three.made+ft.made) return null;
  return {id:row.athlete.id,name:row.athlete.displayName,minutes,points,rebounds,assists,
    shots:fg.attempts,threesAttempted:three.attempts};
}

// El evento previo debe coincidir también en rival, sede, fecha y marcador final.
export function boxRows(body,team,game) {
  const h=body?.header,c=one(h?.competitions),status=c?.status?.type;
  if (h?.id!==game.id || c?.id!==game.id || when(c.date)!==when(game.date) ||
      status?.completed!==true || status.state!=='post' || c.competitors?.length!==2 ||
      !numericId(game.opponentId) || team===game.opponentId) return null;
  for (const [i,side] of ['home','away'].entries()) {
    const t=one(c.competitors.filter(x=>x.homeAway===side)), own=game.home===(i===0);
    if (t?.team?.id!==(own?team:game.opponentId) || count(t.score)!==(own?game.scored:game.conceded)) return null;
  }
  const group=one(body.boxscore?.players?.filter(x=>x.team?.id===team));
  const stats=one(group?.statistics),labels=stats?.labels;
  if (!Array.isArray(labels) || new Set(labels).size!==labels.length || !Array.isArray(stats.athletes)) return null;
  return stats.athletes.map(row=>performanceOf(row,labels)).filter(Boolean);
}

function project(rows,reports) {
  const list=[];
  for (const first of rows[0]) {
    const sample=rows.map(game=>one(game.filter(p=>p.id===first.id)));
    if (!sample.every(p=>p && norm(p.name)===norm(first.name))) continue;
    if (reports?.some(x=>x.athleteId===first.id || norm(x.name)===norm(first.name))) continue;
    const minutes=sample.map(p=>p.minutes),total=minutes.reduce((a,b)=>a+b,0);
    const median=[...minutes].sort((a,b)=>a-b)[1];
    const estimates={};
    for (const k of metrics) {
      const observed=sample.map(p=>p[k]);
      const rate=observed.reduce((a,b)=>a+b,0)/total;
      estimates[k]={observed,atMedian:round(rate*median),atMin:round(rate*Math.min(...minutes)),
        atMax:round(rate*Math.max(...minutes))};
    }
    list.push({id:first.id,name:first.name,minutes,median,estimates});
  }
  return list.sort((a,b)=>b.median-a.median || a.id.localeCompare(b.id));
}

export async function nbaPlayers(live,read,clock) {
  const cache=new Map();
  async function fetchBox(id) {
    try {
      const res=await read('https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event='+id,
        {cache:'no-store',redirect:'error',signal:AbortSignal.timeout(3500)});
      if (!res.ok) return null;
      const body=await res.json();
      return {body,readAt:iso(clock())};
    } catch {return null;}
  }
  return Promise.all(live.teams.map(async t=>{
    const games=t.form?.slice(0,3)??[];
    const pending={team:t.id,source:'ESPN',players:null,reason:'incomplete_history'};
    const cutoff=when(live.contextAt);
    if (games.length!==3 || new Set(games.map(g=>g.id)).size!==3 ||
        !games.every((g,i)=>numericId(g.id) && g.id!==live.eventId && when(g.date)>=cutoff-30*day &&
          when(g.date)<(i?when(games[i-1].date):cutoff))) return pending;
    const boxes=await Promise.all(games.map(g=>{
      if (!cache.has(g.id)) cache.set(g.id,fetchBox(g.id));
      return cache.get(g.id);
    }));
    try {
      const rows=boxes.map((b,i)=>boxRows(b?.body,t.id,games[i]));
      if (rows.some(r=>!r)) return {...pending,reason:'unverified_box'};
      const players=project(rows,t.injuryReports);
      return {...pending,games:games.map((g,i)=>({id:g.id,date:g.date,readAt:boxes[i].readAt})),
        injuryReportsAt:t.injuryReports?.length?live.contextAt:null,eligible:players.length,
        players:players.slice(0,3),reason:players.length?null:'no_eligible_players'};
    } catch {return {...pending,reason:'unverified_box'};}
  }));
}
