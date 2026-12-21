// Solo lectura del resultado publicado. No consulta las API deportivas.
import { snapshot } from './football/snapshot.mjs';
import { execFileSync } from 'node:child_process';

const revision = execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const response = await fetch('https://stats-ai-pi.vercel.app/football-shadow.json?rev='+revision,
  {signal:AbortSignal.timeout(12000),redirect:'error'});
if (!response.ok) throw Error('Informe de fútbol no disponible, HTTP '+response.status);
const report = await response.json();
const sample = snapshot(report,revision,Date.now());
if (!sample.rows) throw Error('Informe de otra revisión, inválido o vencido. Estado '+sample.status);
console.log(JSON.stringify({revision,observedAt:sample.observedAt,coverage:report.coverage,
  upcoming:sample.rows.length,paired:sample.rows.filter(r=>r.market).length},null,2));
