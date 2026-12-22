import {footballGames} from '../parlayEngine.mjs';
import {snapshot} from './snapshot.mjs';
import {instant,validId} from './history.mjs';
import {norm} from '../../src/utils/parlays.js';
import {isTeamXgStale,TEAM_XG_MIN_N} from '../../src/services/teamXgTable.js';

const leagues=new Map(Object.entries({
  'eng.1':[1],'por.1':[2],'esp.1':[3],'ita.1':[4],'ger.1':[5],'fra.1':[6],
  'uefa.champions':[7],'uefa.europa':[8],'bra.1':[9],'ned.1':[10],'usa.1':[18],'mex.1':[19,20]
}));
// Pares de identificadores cotejados en por.1 en los eventos ESPN 401885363 y 401885358.
const aliases=[
  ['2994',31,'Braga','Sporting Braga'],['21607',3402,'Académico de Viseu','Académico Viseu FC'],
  ['2250',22,'Sporting CP','Sporting CP'],['12216',33,'Estoril','Estoril Praia']
];

function sameTeam(team,g,i) {
  const id=String(team?.espnId), name=norm(team?.name), other=norm(i?g.away:g.home);
  if (!/^[1-9]\d*$/.test(id) || !name || !validId(g.ids[i])) return false;
  const pair=g.league===2 && aliases.find(([a,b])=>a===id || b===g.ids[i]);
  if (pair) return pair[0]===id && pair[1]===g.ids[i] && norm(pair[2])===name && norm(pair[3])===other;
  return name===other;
}

function matches(m,g) {
  return /^soccer-[1-9]\d*$/.test(m.id) && !m.isCompleted && !m.isPostponed &&
    (!m.statusName || m.statusName==='STATUS_SCHEDULED') && leagues.get(m.leagueCode)?.includes(g.league) &&
    instant(m.gameDate)===instant(g.start) && String(m.home?.espnId)!==String(m.away?.espnId) &&
    sameTeam(m.home,g,0) && sameTeam(m.away,g,1);
}

// El motor solo invoca este respaldo en monitorOnly. No se mezclan muestras.
export function bridgeXg(matchesEspn,report,revision,now) {
  const result={status:'unverified',linked:[],primary:0,unmatched:0,ambiguous:0};
  if (!report) return result;
  result.status=snapshot(report,revision,now).status;
  if (result.status!=='observed') return result;
  const games=footballGames(report,now).filter(g=>g.source==='bzzoiro' &&
    report.events.some(e=>'bz-'+e.id===g.event && e.teamIds?.length===2));
  for (const m of matchesEspn) {
    if (m.teamXg && !isTeamXgStale(m.teamXg,now) && [m.teamXg.home,m.teamXg.away].every(
      t=>Number.isInteger(t?.n) && t.n>=TEAM_XG_MIN_N && Number.isFinite(t.xgFor) && t.xgFor>0)) {
      result.primary++;
      continue;
    }
    const hits=games.filter(g=>matches(m,g)), g=hits[0];
    if (!g) {result.unmatched++;continue;}
    if (hits.length!==1 || matchesEspn.filter(x=>x.id===m.id || matches(x,g)).length!==1) {
      result.ambiguous++;
      continue;
    }
    const teams=g.ids.map((id,i)=>{
      const rows=report.tables.filter(t=>t?.league===g.league && t.provider===g.source && t.id===id);
      if (rows.length!==1 || rows[0].xg?.n!==g.n[i]) return null;
      const t=rows[0];
      return {id,n:t.xg.n,xgFor:t.xg.for,xgAgainst:t.xg.against,last:t.last};
    });
    if (!teams.every(Boolean)) {result.ambiguous++;continue;}
    const link={espn:m.id,bzzoiro:g.event,league:g.league,kickoff:g.start,
      espnIds:[m.home.espnId,m.away.espnId],bzzoiroIds:g.ids};
    m.teamXg={source:g.source,generatedAt:g.observedAt,link,home:teams[0],away:teams[1]};
    result.linked.push(link);
  }
  return result;
}
