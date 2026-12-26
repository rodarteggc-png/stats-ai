import {footballGames} from '../parlayEngine.mjs';
import {snapshot} from './snapshot.mjs';
import {matchesSoccer as matches} from '../../src/utils/footballIdentity.js';
import {isTeamXgStale,TEAM_XG_MIN_N} from '../../src/services/teamXgTable.js';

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
