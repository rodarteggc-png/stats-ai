// Consulta pública, sin llaves, escrituras, avisos ni cuotas. Cada corte se lee independientemente.
import assert from 'node:assert/strict';
import {officialReport,matchReport} from '../api/_lib/nbaReport.js';
import {verifyNba} from '../api/_lib/nbaAvailability.js';
import {discover} from '../api/_lib/matchLive.js';
import {mxDay,marketState} from '../src/utils/parlays.js';
import board from '../public/parlays.json' with {type:'json'};

for (const [at,home,away,start,name,status] of [
  ['2026-12-29T19:45Z','Portland Trail Blazers','Brooklyn Nets','2026-12-30T03:00Z','Damian Lillard','Questionable'],
  ['2026-12-29T21:00Z','Portland Trail Blazers','Brooklyn Nets','2026-12-30T03:00Z','Damian Lillard','Available'],
  ['2026-12-30T02:45Z','Los Angeles Lakers','Houston Rockets','2026-12-30T03:30Z','Luka Doncic','Available']
]) {
  const ms=Date.parse(at);
  const report=await officialReport(fetch,()=>ms+14*60000);
  assert.equal(report?.at,ms,at);
  const team=matchReport(report,{home,away,start})?.[0];
  assert.equal(team?.players.find(p=>p.name===name)?.status,status,name);
  console.log(report.url,name,status);
}
const now=Date.now();
const today=await discover('nba',mxDay(now),fetch,Date.now);
const games=await verifyNba(board.games.filter(g=>g.sport==='nba' && Date.parse(g.start)>now));
console.log('NBA · ESPN hoy',today.length,'· en tablero',games.length);
console.table(games.map(g=>({event:g.event,official:g.availability?.officialAt,
  espn:g.availability?.espnAt,sleeper:g.availability?.sleeperAt,state:marketState(g,Date.now())})));
