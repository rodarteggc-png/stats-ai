import {registerLab} from './prospectiveLab.mjs';
import {bridgeXg} from './football/bridge.mjs';
import {loadFootball,snapshot} from "./football/snapshot.mjs";
import {teamLabel} from '../src/utils/espnEvidence.js';
import {finalEvidence} from './shadowFinal.mjs';
// Observaciones prospectivas. No se importan en el récord ni se envían al bot.
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {challenger,spec} from '../src/utils/challenger.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { runAlertEngine, buildLedgerEntry, hasRealPrice } from './alertEngine.js';
import { dataDir, readJsonLines } from './ledgerReport.mjs';
import { captureForPick, duePicks } from './captureClosingOdds.mjs';
import { gradePendingPicks } from './gradeLedger.mjs';
import { evidenceExclusion } from './backtest.js';
import {collectFinals,precisionReport} from './precisionReport.mjs';
import {baseballSnapshots} from './parlayBaseball.mjs';
import { snapshots, dueEvents, windowMisses } from './precision.mjs';
import { fresh } from '../src/services/sportEvidence.js';
import { isTeamXgStale, isValidTeamXgTable, TEAM_XG_MIN_N } from '../src/services/teamXgTable.js';

function revision() {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try {
    if (execFileSync('git',['status','--porcelain','--','src','scripts','experiments']).length) return null;
    return execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
  } catch { return null; }
}
const run = {revision:revision(),runId:process.env.GITHUB_RUN_ID ?? null,attempt:process.env.GITHUB_RUN_ATTEMPT ?? null,
  trigger:process.env.GITHUB_EVENT_NAME ?? 'local',
  initiator:['external-ai','validation','watchdog'].includes(process.env.CAPTURE_ORIGIN) ? process.env.CAPTURE_ORIGIN : 'unspecified'};
const minute = 60000;
const iso = ms => new Date(ms).toISOString();
function counts(values) {
  const out = new Map();
  for (const key of values) out.set(key, (out.get(key) ?? 0) + 1);
  return Object.fromEntries(out);
}

export function xgHealth(table, now) {
  if (!isValidTeamXgTable(table)) return { status:'invalid' };
  const teams = Object.values(table.teams);
  const usable = teams.filter(t => Number.isFinite(t?.xgFor) && t.xgFor > 0 && t.n >= TEAM_XG_MIN_N);
  const stale = isTeamXgStale(table, now);
  return { status: !teams.length ? 'empty' : stale ? 'stale' : !usable.length ? 'insufficient' : 'available',
    generatedAt:table.generatedAtUtc ?? table.generatedAt ?? null, stale,
    teams:teams.length, usable:stale ? 0 : usable.length };
}

function decisionId(row) {
  const selection=teamLabel(row.selection ?? row.pick,row.evidence?.sport);
  const key=[row.evidence?.eventId,row.market,selection,row.line,row.market==='prop'?row.pick:null];
  return createHash('sha256').update(JSON.stringify(key)).digest('hex');
}

export function observe(opp, now) {
  const row = buildLedgerEntry(opp);
  const ev = row.evidence;
  if (!ev?.eventId || ev.eventId !== opp.match.id || !fresh(ev.observedAt, now, 15*minute)
      || !(Date.parse(row.gameDate) > now) || !row.game || !row.pick) return {error:'event'};
  if (!hasRealPrice(opp) || !row.oddsProvider || !row.placedOdds || !fresh(row.oddsFetchedAt, now, 15*minute))
    return {error:'price'};
  if (!(row.prob > 0 && row.prob < 100)) return {error:'probability'};
  // Una sola decisión por evento, mercado, línea y selección. Nunca elegir a posteriori la mejor cuota.
  const id = decisionId(row);
  return {row:{...row, id, candidateId:opp.id, timestamp:iso(now), origin:'shadow', source:'shadow',
    decision:opp.vetoReason ? 'rejected' : 'approved', veto:opp.vetoReason ?? null,
    ...run}};
}

export function report(rows, results) {
  const byId = new Map(results.map(r=>[r.pickId,r]));
  const sample = rows.filter(r => r.priceCheck === 'matched' && ['WON','LOST'].includes(byId.get(r.id)?.result));
  const groups = {};
  for (const decision of ['approved','rejected']) {
    const subset = sample.filter(r => r.decision === decision);
    const wins = subset.filter(r => byId.get(r.id).result === 'WON').length;
    const loss = subset.reduce((s,r)=>s+(r.prob/100 - Number(byId.get(r.id).result==='WON'))**2,0);
    groups[decision] = { n:subset.length, wins, brier:subset.length ? loss/subset.length : null };
  }
  // Comparación pareada solo en totales/spreads de dos vías sin posible reembolso.
  const paired = sample.filter(r => ['total','spread'].includes(r.market)
    && Math.abs(r.line % 1) === 0.5 && r.rawProb > 0 && r.rawProb < 100
    && r.priceObservation?.oppositeOdds > 1 && r.priceObservation?.closingOdds > 1);
  const brier = probability => paired.length ? paired.reduce((sum,r) => {
    const outcome = Number(byId.get(r.id).result === 'WON');
    return sum + (probability(r)-outcome)**2;
  },0)/paired.length : null;
  const comparison = {n:paired.length, events:new Set(paired.map(r=>r.evidence.eventId)).size,
    raw:brier(r=>r.rawProb/100),calibrated:brier(r=>r.prob/100),
    market:brier(({priceObservation:q})=>q.oppositeOdds/(q.closingOdds+q.oppositeOdds))};
  return { comparison, total:rows.length, pending:rows.filter(r=>!byId.has(r.id)).length,
    excluded:rows.length-sample.length, priceChecks:counts(rows.map(r=>r.priceCheck)), groups };
}

export async function monitor({dir=dataDir, apply=false, clock=Date.now, fetchImpl=fetch,
  football=false, scan=runAlertEngine, predict=challenger, force=false, capture=captureForPick, grade=gradePendingPicks}={}) {
  const read = name => readJsonLines(path.join(dir,'shadow_'+name+'.jsonl'));
  const append = (name,items) => {
    if (apply && items.length) fs.appendFileSync(path.join(dir,'shadow_'+name+'.jsonl'),
      items.map(x=>JSON.stringify(x)).join('\n')+'\n');
  };
  const rows=read('picks'), results=read('results'), history=read('health');
  // Solo reintentar si no hubo respuesta. Nunca reemplazar una primera cuota discrepante.
  const first=new Map();
  for (const q of read('confirmations')) if (!first.has(q.pickId)) first.set(q.pickId,q);
  for (const row of rows) {
    if (!row.priceObservation && first.has(row.id)) {
      row.priceObservation=first.get(row.id);
      row.priceCheck=evidenceExclusion(row) ?? 'matched';
    }
  }
  const known=new Set(rows.flatMap(r=>[r.id,decisionId(r)]));
  const settled=new Set(results.map(r=>r.pickId));
  const pending=rows.filter(r=>!settled.has(r.id));
  const now=clock();
  // El cierre es prioritario. Solo observaciones previas, nunca una cuota reconstruida.
  const due=duePicks(pending,now,90);
  const quotes=[], cache=new Map(), confirmations=[];
  // Medir cada petición HTTP real una vez, también cuando la respuesta sirve para varias filas.
  const requests={};
  const measured=key=>async (...args)=>{
    const stat=requests[key] ??= {requests:0,responses:0,failed:0,maxMs:0};
    const start=performance.now();
    stat.requests++;
    try {
      const response=await fetchImpl(...args);
      if (response.ok) stat.responses++;
      return response;
    } finally {
      stat.failed=stat.requests-stat.responses;
      stat.maxMs=Math.max(stat.maxMs,Math.round(performance.now()-start));
    }
  };
  const prices=measured('espnPrices');
  const missing=pending.filter(r=>!r.priceObservation && r.oddsSource==='espn'
    && fresh(r.timestamp,now,15*minute) && Date.parse(r.gameDate)>now);
  for (const row of missing) {
    const q=await capture(row,prices,cache,clock);
    if (!q.ok || !fresh(row.timestamp,Date.parse(q.record.capturedAt),15*minute)) continue;
    row.priceObservation=q.record;
    row.priceCheck=evidenceExclusion(row) ?? 'matched';
    confirmations.push(q.record);
  }
  append('confirmations',confirmations);
  for (const row of due) {
    const q=await capture(row,prices,cache,clock);
    if (q.ok) quotes.push(q.record);
  }
  append('prices',quotes);
  const past=pending.filter(r=>Date.parse(r.gameDate)<=now);
  const {graded,skipped}=await grade({inputRows:past,strict:true,fetchImpl:measured('espnResults')});
  const added=graded.map(({pick,game,result,score})=>({
    pickId:pick.id,...finalEvidence(pick,game),source:'espn',score,result,observedAt:iso(clock())
  }));
  append('results',added);
  results.push(...added);
  const summary={...run,requests,checkedAt:iso(now),lastScan:history.at(-1)?.observedAt ?? null,retried:missing.length,confirmations:confirmations.length,due:due.length,quotes:quotes.length,graded:added.length,pendingReview:skipped.length};
  const previous=read("precision");
  let training;
  function recordWindow(slate,events) {
    const at=clock();
    const pre=snapshots(slate.eligible,previous,at,run);
    const misses=windowMisses(events,slate,previous,pre,at,run);
    append('window_misses',misses);
    summary.windowMisses=(summary.windowMisses??0)+misses.length;
    recordForecasts(pre);
    return pre.length;
  }
  function recordForecasts(pre) {
    if (!pre.length) return;
    if (!training) {
      training=[];
      precisionReport(previous,read('precision_results'),read('publications'),row=>training.push(row));
    }
    append('precision',registerLab(pre,training));
  }
  if (force || !fresh(history.at(-1)?.observedAt,now,150*minute)) {
    const report=football?await loadFootball(run.revision):null;
    const footballPilot=football?(report?snapshot(report,run.revision,clock()):{status:'unavailable'}):undefined;
    const slate=await scan({monitorOnly:true,dateRange:'hoy_y_manana',maxHoursAhead:24,
      ...(football?{applyFootballXg:matches=>bridgeXg(matches,report,run.revision,clock())}:{})});
    const decisions=[...slate.approvedOpps,...slate.vetoedOpps];
    const entries=[], omitted=[], checks=new Map();
    for (const opp of decisions) {
      const {row,error}=observe(opp,clock());
      if (error) { omitted.push(error); continue; }
      if (known.has(row.id)) continue;
      known.add(row.id);
      entries.push(row);
    }
    // Fijar todo el lote antes de consultar el primer tablero compartido.
    for (const row of entries) {
      // Segunda lectura del mismo proveedor. Una línea movida o precio distinto queda fuera.
      const q=await capture(row,prices,checks,clock);
      row.priceObservation=q.ok ? q.record : null;
      row.unavailable=q.ok ? null : q.reason ?? 'unavailable';
      row.priceCheck=evidenceExclusion(row) ?? 'matched';
      const predictedAt=iso(clock());
      try {
        row.challenger=predict(row,predictedAt,evidenceExclusion(row));
      } catch {
        row.challenger={experimentId:spec.id,baselineVersion:spec.baselineVersion,revision:row.revision,
          predictedAt,period:null,pA:row.prob/100,pMarket:null,pB:null,reason:'challengerFailed'};
        console.warn('::warning::Error del competidor. Se conserva la decisión A',row.id);
      }
    }
    append('picks',entries);
    rows.push(...entries);
    const file=path.join(dir,'team_xg.json');
    const xg=xgHealth(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : null,clock());
    summary.lastScan=iso(clock());
    if (slate.eligible?.mlb) {
      const at=clock();
      const games=baseballSnapshots(slate.eligible.mlb,at);
      if (games.length || read('parlay_mlb').at(-1)?.games?.length)
        append('parlay_mlb',[{observedAt:iso(at),games}]);
    }
    const precisionRows=recordWindow(slate,slate.precisionEvents??[]);
    summary.health={...run,footballPilot,precisionEvents:slate.precisionEvents,precisionRows,observedAt:summary.lastScan,challenger:counts(entries.map(r=>r.challenger.reason ?? 'predicted')),coverage:slate.coverage,sources:{...slate.sources,...requests},scheduleWarnings:slate.scheduleWarnings,
      xg,skippedCups:slate.skippedCups,excluded:slate.excluded,
      reasons:counts(slate.excluded.flatMap(m=>m.reasons)),omitted:counts(omitted),
      candidates:decisions.length,approved:slate.approvedOpps.length,vetoes:counts(slate.vetoedOpps.map(o=>o.vetoReason)),
      newEntries:entries.length,checks:counts(entries.map(r=>r.priceCheck))};
    append('health',[summary.health]);
  } else {
    const due=dueEvents(history.at(-1)?.precisionEvents ?? [],previous,now);
    summary.precisionRows=0;
    for (const sport of ['nba','nfl','ncaaf']) {
      const ids=due.filter(e=>e.id.startsWith(sport+'-')).map(e=>e.id);
      if (!ids.length) continue;
      const slate=await scan({monitorOnly:true,sport,precisionIds:ids,dateRange:'hoy_y_manana',maxHoursAhead:1.5});
      summary.precisionRows+=recordWindow(slate,due.filter(e=>e.id.startsWith(sport+'-')));
    }
  }
  const finals=await collectFinals(previous,read('precision_results'),clock,fetchImpl);
  append('precision_results',finals);
  return {...summary,precisionFinals:finals.length,...report(rows,results)};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const summary=await monitor({football:process.env.GITHUB_ACTIONS==="true",apply:process.argv.includes('--apply'),force:process.argv.includes('--force')});
  console.log(JSON.stringify(summary,null,2));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    '## Seguimiento experimental sin despachos\n\n```json\n'+JSON.stringify(summary,null,2)+'\n```\n');
  if (summary.health?.xg.status && summary.health.xg.status !== 'available') console.warn('::warning::xG '+summary.health.xg.status);
  if (summary.health?.scheduleWarnings.length || summary.health?.checks.differentQuote || summary.health?.checks.missingPriceEvidence || summary.due>summary.quotes)
    console.warn('::warning::Cobertura incompleta o precios distintos. Revisar informe.');
}
