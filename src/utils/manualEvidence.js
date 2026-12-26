import {decimal} from './espnEvidence.js';
import {when,round,fresh} from './parlays.js';
import {observedNumber} from './observations.js';
import {matchesSoccer} from './footballIdentity.js';

const validId=v=>/^[1-9]\d*$/.test(v);
export function scheduled(m,sport,now) {
  if (!['nba','mlb','nfl','ncaaf','futbol'].includes(sport) || m.isCompleted || m.isPostponed ||
      !(when(m.gameDate)>now) || !m.home?.name || !m.away?.name || m.home.name===m.away.name) return false;
  const [code,id,...rest]=String(m.id).split('-');
  if (code!==(sport==='futbol'?'soccer':sport) || !validId(id) || rest.length) return false;
  const status=m.statusName || m.gameStatus;
  return sport==='mlb'?['Scheduled','Pre-Game','Preview'].includes(status):status==='STATUS_SCHEDULED';
}

export function soccerRates(m,board,now) {
  if (!fresh(board?.asOf,now)) return null;
  const games=board.games?.filter(g=>g.sport==='football' && g.source==='bzzoiro' &&
    g.ids?.length===2 && matchesSoccer(m,g));
  if (games?.length!==1) return null;
  const [g]=games;
  if (!fresh(g.observedAt,now) || g.rates?.length!==2 || !g.rates.every(r=>Number.isFinite(r)&&r>0) ||
      g.xg?.length!==2 || !g.xg.every(t=>t?.n>0 && when(t.last)<when(g.observedAt))) return null;
  return {rates:g.rates,source:g.source,at:g.observedAt,n:g.xg.map(t=>t.n)};
}

export function comparablePrices(m,sport,p,now=Date.now()) {
  const at=m.oddsFetchedAt,book=m.espnBook,start=when(m.gameDate);
  const limit=start-now<=1800000?300000:900000;
  if (!scheduled(m,sport,now) || !fresh(at,now) || now-when(at)>=limit ||
      typeof book?.provider!=='string' || !book.provider.trim()) return [];
  const ids=sport==='mlb'?m.espnTeamIds:[m.home.espnId,m.away.espnId];
  if (ids?.length!==2 || !ids.every(validId) || String(ids[0])===String(ids[1])) return [];
  if (sport==='mlb' && (!validId(m.espnEventId) || m.parlayEvidence?.matches!==1 ||
      when(m.parlayEvidence.espnStart)!==start)) return [];
  const rows=[];
  function add(market,line,values) {
    const pair=book[market],sides=Object.keys(values);
    if (!pair || Object.keys(pair).length!==sides.length ||
        (market!=='moneyline' && (!Number.isFinite(line) || Math.abs(line%1)!==0.5))) return;
    const quotes=sides.map(side=>decimal(pair[side]?.american));
    if (!quotes.every(Boolean) || !sides.every(side=>pair[side].line===(market==='spread' && side==='away'?-line:line))) return;
    const probs=sides.map(side=>observedNumber(values[side]));
    if (!probs.every(v=>v>0 && v<100) || Math.abs(probs.reduce((a,b)=>a+b,0)-100)>0.2) return;
    const sum=quotes.reduce((a,b)=>a+1/b,0);
    sides.forEach((side,i)=>{
      const odds=quotes[i],prob=probs[i]/100;
      const point=pair[side];
      const name=m[side]?.name ?? {draw:'Empate',over:'Más de',under:'Menos de'}[side];
      const label=market==='moneyline'?(side==='draw'?name:'Victoria '+name):
        (market==='spread'?'Hándicap ':'')+name+' '+(market==='spread' && point.line>0?'+':'')+point.line;
      rows.push({event:m.id,start:m.gameDate,sport,ids:ids.map(String),
        espnId:String(sport==='mlb'?m.espnEventId:m.id.split('-')[1]),leagueCode:m.leagueCode,source:'ESPN',provider:book.provider,at,market,side,line:point.line,label,
        period:sport==='futbol'?'90min':sport==='mlb'?'incl_extra':'incl_ot',
        american:point.american,odds,prob,required:1/odds,fair:1/odds/sum,
        edgePoints:round(100*(prob-1/odds)),ev:round(prob*odds-1)});
    });
  }
  if (sport==='futbol') add('moneyline',null,{home:p.homeWin,draw:p.draw,away:p.awayWin});
  if (sport==='mlb') add('moneyline',null,{home:p.homeWin,away:p.awayWin});
  if (sport==='nba') {
    if (p.ratingsSource!=='live' || !fresh(m.ratingEvidence?.at,now)) return [];
    add('moneyline',null,{home:p.homeWinProb,away:p.awayWinProb});
    if (p.marketSpread===m.spread) add('spread',m.spread,{home:p.homeCoverProb,away:p.awayCoverProb});
    if (p.marketTotal===m.total) add('total',m.total,{over:p.overProb,under:p.underProb});
  }
  if (sport==='nfl' || sport==='ncaaf') {
    if (m.hasRealSpread) add('spread',m.vegas?.spread,{home:p.homeCoverProb,away:p.awayCoverProb});
    if (m.hasRealTotal && (m.weather?.isDome || Number.isFinite(m.weather?.windMph)))
      add('total',m.vegas?.overUnder,{over:p.totalsEvaluation?.overProb,under:p.totalsEvaluation?.underProb});
  }
  return rows;
}

// Se consulta solo al verificar el historial local. Una fecha nueva exige otra simulación.
export function summaryUrl(row) {
  const paths={nba:'basketball/nba',nfl:'football/nfl',ncaaf:'football/college-football',mlb:'baseball/mlb'};
  if (!validId(row?.espnId) || (row.sport==='mlb'?!/^mlb-[1-9]\d*$/.test(row.event):
      row.event!==(row.sport==='futbol'?'soccer':row.sport)+'-'+row.espnId)) return null;
  const path=row.sport==='futbol' && /^[a-z0-9]+\.[a-z0-9]+$/.test(row.leagueCode)?'soccer/'+row.leagueCode:
    Object.hasOwn(paths,row.sport)?paths[row.sport]:null;
  return path?'https://site.api.espn.com/apis/site/v2/sports/'+path+'/summary?event='+row.espnId:null;
}

export function settleSimulation(item,body,now=Date.now()) {
  const row=item.simulation,c=body?.header?.competitions?.[0];
  if (!row || item.bookmaker!=='Simulador' || item.sport!==row.sport || row.event!==item.match?.id ||
      !(when(row.at)<=when(item.date) && when(item.date)<when(row.start) && when(row.start)<now) ||
      !summaryUrl(row) || body?.header?.id!==row.espnId || body.header.competitions?.length!==1 ||
      c?.id!==row.espnId || when(c.date)!==when(row.start) || c.competitors?.length!==2 ||
      c.status?.type?.completed!==true || c.status.type.state!=='post' ||
      (row.sport==='futbol' ?
        row.period!=='90min' || c.status.type.name!=='STATUS_FULL_TIME' || c.status.type.detail!=='FT' :
        c.status.type.name!=='STATUS_FINAL' || row.period!==(row.sport==='mlb'?'incl_extra':'incl_ot'))) return null;
  const sides=['home','away'].map(s=>c.competitors.find(t=>t.homeAway===s));
  if (!sides.every((t,i)=>t?.team?.id && t.team.id===row.ids?.[i] && /^\d{1,3}$/.test(t.score))) return null;
  const [h,a]=sides.map(t=>Number(t.score));
  if (h===a && ['nba','mlb'].includes(row.sport)) return null;
  const {market,side,line}=row;
  let win;
  if (market==='moneyline' && line===null && ['home','away','draw'].includes(side))
    win=side==='draw'?h===a:side==='home'?h>a:a>h;
  else if (Number.isFinite(line) && Math.abs(line%1)===0.5) {
    if (market==='spread' && ['home','away'].includes(side)) win=side==='home'?h+line>a:a+line>h;
    if (market==='total' && ['over','under'].includes(side)) win=side==='over'?h+a>line:h+a<line;
  }
  if (win===undefined) return null;
  return {status:win?'won':'lost',details:'ESPN · '+row.espnId+' · '+h+' - '+a+' · '+new Date(now).toISOString()};
}
