import {windowFor} from './precision.mjs';
import {readFileSync,existsSync,appendFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

// Un partido por ID. Solo ventanas observadas antes de su inicio registrado.
export function daily({health,precision,prices,results,misses=[]},now=Date.now()) {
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
  // Sólo la última revisión documentada de una ventana vacía. Antes de
  // fase 28 no hay motivos registrados. Nunca inferir que falló el reloj.
  const diagnostics={reviewed:0,unexplained:0,reasons:{},filters:{}};
  const latest=new Map();
  for (const m of misses) {
    const at=Date.parse(m.checkedAt);
    if (!games.has(m.event) || games.get(m.event)!==m.start || !(at<=now) ||
        m.window!==windowFor((Date.parse(m.start)-at)/60000) ||
        !['excluded','not_returned','rescheduled','no_valid_market'].includes(m.reason)) continue;
    const key=m.event+'|'+m.window;
    if (!latest.has(key) || at>Date.parse(latest.get(key).checkedAt)) latest.set(key,m);
  }
  const filters=new Map();
  const coverage={};
  for (const w of ['first','T90','T30','T10']) {
    const seen=new Set(rows.filter(r=>r.window===w && games.get(r.event)===r.start).map(r=>r.event));
    coverage[w]={observed:seen.size,absent:games.size-seen.size};
    for (const event of games.keys()) {
      if (seen.has(event)) continue;
      const miss=latest.get(event+'|'+w);
      if (!miss) { diagnostics.unexplained++; continue; }
      diagnostics.reviewed++;
      diagnostics.reasons[miss.reason]=(diagnostics.reasons[miss.reason]??0)+1;
      for (const f of new Set(miss.filters??[])) filters.set(f,(filters.get(f)??0)+1);
    }
  }
  diagnostics.filters=Object.fromEntries(filters);
  const windows=Object.values(coverage);
  const expected=windows.reduce((n,c)=>n+c.observed+c.absent,0);
  const observed=windows.reduce((n,c)=>n+c.observed,0);
  const continuity={expected,observed,rate:expected?observed/expected:null,
    missing:expected-observed};
  const failures={};
  for(const h of scans) for(const [k,v] of Object.entries(h.sources??{}))
    if (v.failed>0) failures[k]=(failures[k]??0)+v.failed;
  const quotes=prices.filter(r=>inDay(r.capturedAt)&&Date.parse(r.capturedAt)<Date.parse(r.gameDate));
  return {day,timezone:'America/Mexico_City',scans:scans.length,agenda:games.size,coverage,continuity,diagnostics,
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
    misses:load('window_misses'),prices:load('prices'),results:load('precision_results')}),null,2);
  console.log(output);
  const c=JSON.parse(output).continuity;
  if (c.rate!==null && c.rate<0.95)
    console.warn('::warning::Ventanas sin observación en la agenda de ayer: '+c.missing+' de '+c.expected);
  if(process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    '## Cobertura del día anterior en CDMX\n\n    '+output.replaceAll('\n','\n    ')+'\n');
}
