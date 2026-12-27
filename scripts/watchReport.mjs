import {readFileSync,existsSync,appendFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

// Un partido por ID. Solo ventanas observadas antes de su inicio registrado.
export function daily({health,precision,prices,results},now=Date.now()) {
  const fmt=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Mexico_City'});
  const day=fmt.format(now-86400000);
  const inDay=t=>Number.isFinite(Date.parse(t)) && fmt.format(Date.parse(t))===day;
  const scans=health.filter(r=>inDay(r.observedAt));
  const games=new Map();
  for (const h of health) for (const e of h.precisionEvents??[]) {
    if (inDay(e.start) && Date.parse(h.observedAt)<Date.parse(e.start)) games.set(e.id,e.start);
  }
  const rows=precision.filter(r=>inDay(r.start)&&Date.parse(r.observedAt)<Date.parse(r.start));
  for (const r of rows) if (!games.has(r.event)) games.set(r.event,r.start);
  const coverage={};
  for (const w of ['first','T90','T30','T10']) {
    const seen=new Set(rows.filter(r=>r.window===w && games.get(r.event)===r.start).map(r=>r.event));
    coverage[w]={observed:seen.size,absent:games.size-seen.size};
  }
  const windows=Object.values(coverage);
  const expected=windows.reduce((n,c)=>n+c.observed+c.absent,0);
  const observed=windows.reduce((n,c)=>n+c.observed,0);
  const continuity={expected,observed,rate:expected?observed/expected:null,
    missing:expected-observed};
  const failures={};
  for(const h of scans) for(const [k,v] of Object.entries(h.sources??{}))
    if (v.failed>0) failures[k]=(failures[k]??0)+v.failed;
  const quotes=prices.filter(r=>inDay(r.capturedAt)&&Date.parse(r.capturedAt)<Date.parse(r.gameDate));
  return {day,timezone:'America/Mexico_City',scans:scans.length,agenda:games.size,coverage,continuity,
    sourceFailures:failures,calendarWarnings:scans.flatMap(h=>h.scheduleWarnings??[]).length,
    priorPrices:quotes.filter(r=>Number.isFinite(r.closingOdds)&&r.closingOdds>1).length,
    moved:quotes.filter(r=>r.lineMoved).length,finalsObserved:results.filter(r=>inDay(r.observedAt)).length,
    xgStatus:scans.at(-1)?.xg?.status??null};
}
if(process.argv[1]===fileURLToPath(import.meta.url)) {
  function load(name) {
    const file='data/shadow_'+name+'.jsonl';
    return existsSync(file)?readFileSync(file,'utf8').split('\n').filter(Boolean).map(JSON.parse):[];
  }
  const output=JSON.stringify(daily({health:load('health'),precision:load('precision'),
    prices:load('prices'),results:load('precision_results')}),null,2);
  console.log(output);
  const c=JSON.parse(output).continuity;
  if (c.rate!==null && c.rate<0.95)
    console.warn('::warning::Ventanas sin observación en la agenda de ayer: '+c.missing+' de '+c.expected);
  if(process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    '## Cobertura del día anterior en CDMX\n\n    '+output.replaceAll('\n','\n    ')+'\n');
}
