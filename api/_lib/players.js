import {soccerCode} from '../../src/utils/footballIdentity.js';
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
  return {id:row.athlete.id,name:row.athlete.displayName,minutes,points,rebounds,assists,starter:typeof row.starter==='boolean'?row.starter:null,
    shots:fg.attempts,threesAttempted:three.attempts};
}

// El evento previo debe coincidir también en rival, sede, fecha y marcador final.
function validGame(body,team,game) {
  const h=body?.header,c=one(h?.competitions),status=c?.status?.type;
  if (h?.id!==game.id || c?.id!==game.id || when(c.date)!==when(game.date) ||
      status?.completed!==true || status.state!=='post' || c.competitors?.length!==2 ||
      !numericId(game.opponentId) || team===game.opponentId) return null;
  for (const [i,side] of ['home','away'].entries()) {
    const t=one(c.competitors.filter(x=>x.homeAway===side)), own=game.home===(i===0);
    if (t?.team?.id!==(own?team:game.opponentId) || count(t.score)!==(own?game.scored:game.conceded)) return null;
  }
  return true;
}

export function boxRows(body,team,game) {
  if (!validGame(body,team,game)) return null;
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
    list.push({id:first.id,name:first.name,minutes,median,estimates,
      starts:sample.every(p=>p.starter!=null)?sample.filter(p=>p.starter).length:null,
      shotsPer36:round(36*estimates.shots.observed.reduce((a,b)=>a+b,0)/total)});
  }
  return list.sort((a,b)=>b.median-a.median || a.id.localeCompare(b.id));
}

// Carga histórica de jugadores con reporte. Se mantiene separada de los
// escenarios por minutos y nunca se descuenta del marcador esperado.
export function reportedUsage(rows,reports,cutoff) {
  if (!Array.isArray(reports) || !reports.length || !Number.isFinite(cutoff) ||
      rows?.length!==3 || !rows.every(Array.isArray)) return null;
  const matched=[];
  for (const report of reports) {
    const {athleteId:id,name,status,reportedAt}=report;
    if (!numericId(id) || !norm(name) || !status || !(when(reportedAt)<=cutoff) ||
        reports.filter(r=>r.athleteId===id).length!==1) continue;
    const sample=rows.map(group=>one(group.filter(p=>p.id===id)));
    if (!sample.every(p=>p && norm(p.name)===norm(name))) continue;
    const mean=k=>round(sample.reduce((s,p)=>s+p[k],0)/sample.length);
    matched.push({id,name,status,reportedAt,minutes:mean('minutes'),shots:mean('shots'),
      assists:mean('assists'),starts:sample.every(p=>typeof p.starter==='boolean')?
        sample.filter(p=>p.starter).length:null});
  }
  matched.sort((a,b)=>b.minutes-a.minutes || a.id.localeCompare(b.id));
  return {source:'ESPN',sample:3,at:iso(cutoff),matched,unmatched:reports.length-matched.length,
    impactPoints:null,probabilityAdjustment:null};
}

const paths={nba:'basketball/nba',nfl:'football/nfl',ncaaf:'football/college-football',mlb:'baseball/mlb'};
const statNames={
  football:{totalShots:'Tiros',shotsOnTarget:'A puerta',totalGoals:'Goles',yellowCards:'Amarillas',redCards:'Rojas'},
  nfl:{TGTS:'Objetivos',REC:'Recepciones',YDS:'Yardas recibidas'},
  ncaaf:{REC:'Recepciones',YDS:'Yardas recibidas'},
  mlb:{AB:'Turnos al bate',H:'Hits',HR:'Jonrones',K:'Ponches al bate'}
};

export function volumeRows(body,team,game,sport) {
  if (!validGame(body,team,game) || !Object.hasOwn(statNames,sport)) return null;
  const soccer=sport==='football';
  let rows,labels;
  if (soccer) {
    if (body.header.competitions[0].status.type.name!=='STATUS_FULL_TIME') return null;
    rows=one(body.rosters?.filter(x=>x.team?.id===team))?.roster;
  } else {
    const group=one(body.boxscore?.players?.filter(x=>x.team?.id===team));
    const stats=one(group?.statistics?.filter(s=>sport==='mlb'?s.labels?.includes('AB'):s.name==='receiving'));
    labels=stats?.labels;
    if (!Array.isArray(labels) || labels.length!==new Set(labels).size) return null;
    rows=stats?.athletes;
  }
  if (!Array.isArray(rows)) return null;
  return rows.flatMap(row=>{
    const {id,displayName:name}=row.athlete??{};
    if (!numericId(id) || !norm(name) || !Array.isArray(row.stats) || row.didNotPlay) return [];
    const soccerStat=key=>one(row.stats.filter(v=>v.name===key))?.value;
    if (soccer && soccerStat('appearances')!==1) return [];
    if (!soccer && row.stats.length!==labels.length) return [];
    const stats={};
    for (const key of Object.keys(statNames[sport])) {
      const raw=soccer?soccerStat(key):row.stats[labels.indexOf(key)];
      const value=soccer?raw:key==='YDS' && /^-?\d{1,3}$/.test(raw)?Number(raw):count(raw);
      if (!Number.isSafeInteger(value) || (key!=='YDS' && value<0)) return [];
      stats[key]=value;
    }
    if (stats.shotsOnTarget>stats.totalShots || stats.REC>stats.TGTS || stats.H>stats.AB ||
        stats.HR>stats.H || stats.AB===0) return [];
    return [{id,name,stats,starter:typeof row.starter==='boolean'?row.starter:null}];
  });
}

function volumeProfile(rows,reports,sport) {
  const result=[];
  for (const first of rows[0]) {
    const sample=rows.map(game=>one(game.filter(p=>p.id===first.id)));
    if (!sample.every(p=>p && norm(p.name)===norm(first.name)) ||
        reports?.some(x=>x.athleteId===first.id || norm(x.name)===norm(first.name))) continue;
    const volume=Object.entries(statNames[sport]).map(([key,label])=>{
      const observed=sample.map(p=>p.stats[key]);
      return {label,observed,average:round(observed.reduce((a,b)=>a+b,0)/sample.length)};
    });
    result.push({id:first.id,name:first.name,volume,starts:sample.every(p=>p.starter!=null)?sample.filter(p=>p.starter).length:null});
  }
  return result.sort((a,b)=>b.volume[0].average-a.volume[0].average || a.id.localeCompare(b.id));
}

export const nbaPlayers=(live,read,clock)=>playerEvidence(live,read,clock,{sport:'nba'});

export async function playerEvidence(live,read,clock,{sport,league}) {
  const path=sport==='football' && soccerCode(league)?'soccer/'+soccerCode(league):paths[sport];
  if (!path) return null;
  const cache=new Map();
  async function fetchBox(id) {
    try {
      const res=await read('https://site.api.espn.com/apis/site/v2/sports/'+path+'/summary?event='+id,
        {cache:'no-store',redirect:'error',signal:AbortSignal.timeout(3500)});
      if (!res.ok) return null;
      const body=await res.json();
      return {body,readAt:iso(clock())};
    } catch {return null;}
  }
  return Promise.all(live.teams.map(async t=>{
    const games=t.form?.slice(0,3)??[];
    const pending={sport,team:t.id,source:'ESPN',players:null,reason:'incomplete_history'};
    const cutoff=when(live.contextAt);
    if (games.length!==3 || new Set(games.map(g=>g.id)).size!==3 ||
        !games.every((g,i)=>numericId(g.id) && g.id!==live.eventId && when(g.date)>=cutoff-(['nfl','ncaaf'].includes(sport)?60:30)*day &&
          when(g.date)<(i?when(games[i-1].date):cutoff))) return pending;
    const boxes=await Promise.all(games.map(g=>{
      if (!cache.has(g.id)) cache.set(g.id,fetchBox(g.id));
      return cache.get(g.id);
    }));
    try {
      const rows=boxes.map((b,i)=>sport==='nba'?boxRows(b?.body,t.id,games[i]):volumeRows(b?.body,t.id,games[i],sport));
      if (rows.some(r=>!r)) return {...pending,reason:'unverified_box'};
      const players=sport==='nba'?project(rows,t.injuryReports):volumeProfile(rows,t.injuryReports,sport);
      const availability=sport==='nba'?reportedUsage(rows,t.injuryReports,cutoff):null;
      return {...pending,availability,games:games.map((g,i)=>({id:g.id,date:g.date,readAt:boxes[i].readAt,venue:boxes[i].body.gameInfo?.venue?.fullName??null})),
        injuryReportsAt:t.injuryReports?.length?live.contextAt:null,eligible:players.length,
        players:players.slice(0,3),reason:players.length?null:'no_eligible_players'};
    } catch {return {...pending,reason:'unverified_box'};}
  }));
}
