// Auditoría de lectura. El catálogo local y la muestra consultada en vivo tienen denominadores distintos.
import data from '../public/performance.json' with {type:'json'};
import board from '../public/parlays.json' with {type:'json'};
import {catalog,reportFor} from '../api/_lib/matchReport.js';
import {iso,sports} from '../src/utils/parlays.js';

const now=Date.now(),games=catalog(data,board,now);
const coverage=[],sample=[];
for (const sport of Object.keys(sports)) {
  const rows=games.filter(g=>g.sport===sport);
  coverage.push({sport,upcoming:rows.length,pilot:rows.filter(g=>g.model).length,
    decisions:rows.filter(g=>g.decisions.length).length,preV1:rows.filter(g=>g.forecasts.length).length});
  if (!process.argv.includes('--live') || !rows.length) continue;
  const g=rows[0],r=await reportFor(g,data,fetch,Date.now,board);
  const c=r.context;
  sample.push({event:g.event,start:g.start,status:r.status,checkedAt:r.checkedAt,matchup:c?.matchup.status??null,
    schedule:c?Boolean(c.schedule):null,players:c?.players?.map(t=>t.players?.length??t.reason)??null,
    prices:c?.prices.map(v=>v.reason??'comparable')??null,tickets:c?.tickets.length??null,missing:r.missing});
  if (!c) process.exitCode=1;
}
console.log(JSON.stringify({checkedAt:iso(now),scan:data.health?.observedAt,board:board.asOf,coverage,sample,
  historicalPreV1:data.analysis.history},null,2));
