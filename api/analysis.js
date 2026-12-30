import {guide} from './_lib/aiGuide.js';
import {verifyNba} from './_lib/nbaAvailability.js';
import data from '../public/performance.json' with {type:'json'};
import board from '../public/parlays.json' with {type:'json'};
import {mxDay,day,norm,sports,iso} from '../src/utils/parlays.js';
import {catalog,describe,instructions,reportFor} from './_lib/matchReport.js';
import {discover} from './_lib/matchLive.js';

const docs='https://github.com/rodarteggc-png/stats-ai/blob/main/docs/ANALISIS_IA.md';
export async function queryAnalysis(query,read=fetch,clock=Date.now) {
  const now=clock(),{sport,event,team,date}=query;
  const meta={version:'analysis-v1',mode:'experimental',revision:process.env.VERCEL_GIT_COMMIT_SHA??null,
    requestedAt:iso(now),timezone:'America/Mexico_City',docs,instructions,guide:guide()};
  if (query.availability==='nba' && Object.keys(query).length===2 && [mxDay(now),mxDay(now+day)].includes(date)) {
    const games=catalog(data,board,now,await discover('nba',date,read,clock))
      .filter(g=>g.sport==='nba' && mxDay(Date.parse(g.start))===date);
    const rows=await verifyNba(games,read,clock);
    return {...meta,status:'availability',checks:rows.map(g=>g.availability).filter(Boolean)};
  }
  if (Object.entries(query).some(([k,v])=>!['team','sport','date','event'].includes(k) ||
      typeof v!=='string' || !v.trim() || v.length>90) ||
      (sport && !Object.hasOwn(sports,sport)) || (event && (!/^(bz|nba|nfl|ncaaf|mlb)-[1-9]\d*$/.test(event) || team)) ||
      (team && norm(team).length<2) || (date && !Array.from({length:9},(_,i)=>mxDay(now+i*day)).includes(date)))
    return {...meta,status:'invalid',usage:'Usa event o team, sport opcional (football, nba, nfl, ncaaf, mlb), date en CDMX desde hoy hasta ocho días.'};
  const filter=g=>(!sport || g.sport===sport) && (!date || mxDay(Date.parse(g.start))===date) &&
    (!event || g.event===event) && (!team || [g.home,g.away].some(t=>norm(t).includes(norm(team))));
  let matches=catalog(data,board,now).filter(filter);
  if (sport && sport!=='football' && date && (date===mxDay(now) || date===mxDay(now+day))) {
    const extra=await discover(sport,date,read,clock);
    matches=catalog(data,board,clock(),extra).filter(filter);
  }
  if ((!team && !event) || matches.length!==1) {
    return {...meta,status:!matches.length?'no_coverage':team || event?'ambiguous':'catalog',
      scanAt:data.health?.observedAt,usage:'Elige una sola fila. Para hoy o mañana sin modelo, añade sport y date. Usa el enlace con los mismos filtros.',
      games:matches.map(g=>{
        const date=mxDay(Date.parse(g.start));
        return {...describe(g),url:'https://stats-ai-pi.vercel.app/api/analysis?event='+g.event+'&sport='+g.sport+'&date='+date};
      })};
  }
  return {...meta,...await reportFor(matches[0],data,read,clock,board)};
}

export default async function handler(req,res) {
  if (req.method!=='GET') return res.status(405).end();
  res.setHeader('Cache-Control','public, max-age=0, s-maxage=30, must-revalidate');
  try {
    const result=await queryAnalysis(req.query??{});
    return res.status(result.status==='invalid'?400:200).json(result);
  } catch {
    return res.status(503).json({status:'unavailable',conclusion:'Sin evidencia suficiente.'});
  }
}
