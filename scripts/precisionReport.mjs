import {sensitivityReport} from '../src/utils/priceSensitivity.js';
import {specialistReport} from './specialists.mjs';
import {labReport,verifiedPair} from './prospectiveLab.mjs';
import {mxDay,when} from '../src/utils/parlays.js';
import {diagnostics} from './marketDiagnostics.mjs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {dataDir,readJsonLines} from './ledgerReport.mjs';
import {decimal} from '../src/utils/espnEvidence.js';
import {windowFor} from './precision.mjs';
import {runKey} from './publicationProof.mjs';

const leagues={nba:'basketball/nba',nfl:'football/nfl',ncaaf:'football/college-football'};
const eventKey=r=>r.event+'|'+r.start;
export function finalScore(row,summary,now) {
  const c=summary?.header?.competitions?.[0];
  const id=row.evidence.espnEventId;
  if (!id || row.event!==row.sport+'-'+id || summary?.header?.id!==id || c?.id!==id ||
      c.status?.type?.name!=='STATUS_FINAL' || c.status.type.completed!==true ||
      Date.parse(c.date)!==Date.parse(row.start) || !(now>Date.parse(c.date)) ||
      c.competitors?.length!==2) return null;
  const teams=['home','away'].map(side=>c.competitors.find(t=>t.homeAway===side));
  if (!teams.every((t,i)=>t?.team?.id && t.team.id===row.evidence.teams[i]?.id && /^\d{1,3}$/.test(t.score))) return null;
  return {event:row.event,start:row.start,teamIds:teams.map(t=>t.team.id),score:teams.map(t=>Number(t.score)),
    source:'espn',observedAt:new Date(now).toISOString()};
}

export async function collectFinals(rows,results,clock,request) {
  const now=clock(), finished=new Set(results.map(eventKey)), pending=new Map();
  for (const row of rows) {
    const age=now-Date.parse(row.start);
    if (age>=7200000 && age<7*86400000 && !finished.has(eventKey(row))) pending.set(eventKey(row),row);
  }
  const queue=[...pending.values()];
  const offset=queue.length ? Math.floor(now/900000)*24%queue.length : 0;
  const batch=queue.slice(offset).concat(queue.slice(0,offset)).slice(0,24);
  const scores=[];
  for (let i=0;i<batch.length;i+=4) {
    await Promise.all(batch.slice(i,i+4).map(async row=>{
      const id=row.evidence.espnEventId;
      if (!/^\d+$/.test(id) || !Object.hasOwn(leagues,row.sport)) return;
      try {
        const res=await request('https://site.api.espn.com/apis/site/v2/sports/'+leagues[row.sport]+'/summary?event='+id,
          {signal:AbortSignal.timeout(5000)});
        if (!res.ok) throw new Error('HTTP '+res.status);
        const score=finalScore(row,await res.json(),clock());
        if (score) scores.push(score);
      } catch { console.warn('Final pendiente de ESPN',row.event); }
    }));
  }
  return scores;
}

export function precisionReport(rows,results,proofs,onVerified) {
  const pairs=[];
  const byId=Object.groupBy(rows,r=>r.id);
  const finals=Object.groupBy(results,eventKey);
  const receipts=Object.groupBy(proofs,runKey);
  const groups=new Map(), excluded={};
  function omit(reason) { excluded[reason]=(excluded[reason]??0)+1; }
  for (const r of rows) {
    const start=when(r.start), observed=when(r.observedAt);
    const q=decimal(r.prices?.[0]), opposite=decimal(r.prices?.[1]);
    const moneyline=r.market==='moneyline';
    const age=observed-when(r.evidence?.oddsFetchedAt);
    if (!q || !opposite || !r.provider || !Object.hasOwn(leagues,r.sport) ||
        r.event!==r.evidence?.eventId || r.event!==r.sport+'-'+r.evidence?.espnEventId ||
        r.id!==['pre-v1',r.event,r.start,r.market,r.window].join('|') ||
        !(age>=0 && age<=900000) || !r.window || windowFor((start-observed)/60000)!==r.window ||
        r.marketProbability!==opposite/(q+opposite) || r.side!==(r.market==='total'?'over':'home') ||
        (moneyline ? r.sport!=='nba'||r.line!==null :
          !['spread','total'].includes(r.market)||!Number.isFinite(r.line)||Math.abs(r.line%1)!==0.5)) {
      omit('evidence'); continue;
    }
    const proof=receipts[runKey(r)];
    const published=when(proof?.[0]?.publishedBy);
    if (byId[r.id].length!==1) { omit('duplicate'); continue; }
    if (!r.runId || !r.revision || proof?.length!==1 || !(observed<=published+999 && published+999<start)) {
      omit('publication'); continue;
    }
    const list=finals[eventKey(r)], f=list?.[0];
    if (list?.length!==1 || f.source!=='espn' || !(when(f.observedAt)>start) ||
        !Array.isArray(f.score) || f.score.length!==2 || !f.score.every(n=>Number.isSafeInteger(n)&&n>=0) ||
        ![0,1].every(i=>f.teamIds?.[i] && f.teamIds[i]===r.evidence.teams?.[i]?.id)) {
      omit('final'); continue;
    }
    const [home,away]=f.score;
    const diff=r.market==='total'?home+away-r.line:home-away+(r.market==='spread'?r.line:0);
    const fields=r.sport==='nba'?['base','marketProbability']:['base','defense','marketProbability'];
    if (!diff || !fields.every(k=>Number.isFinite(r[k]) && r[k]>=0 && r[k]<=1)) { omit('invalid'); continue; }
    const key=[r.sport,r.market,r.window].join('/');
    const g=groups.get(key)??{events:new Set(),errors:{},pairs:[]};
    if (g.events.has(r.event)) { omit('repeat'); continue; }
    g.events.add(r.event);
    const pair=verifiedPair(r,f,published+999,Number(diff>0));
    pairs.push(pair);
    onVerified?.(pair);
    g.pairs.push({day:mxDay(start),outcome:Number(diff>0),base:r.base,defense:r.defense,marketProbability:r.marketProbability});
    for (const k of fields) g.errors[k]=(g.errors[k]??0)+(r[k]-Number(diff>0))**2;
    groups.set(key,g);
  }
  return {rows:rows.length,excluded,sensitivity:sensitivityReport(pairs),specialists:specialistReport(pairs),lab:labReport(pairs),groups:[...groups].map(([key,g])=>({key,events:g.events.size,
    ...diagnostics(g.pairs,Object.keys(g.errors)),
    brier:Object.fromEntries(Object.entries(g.errors).map(([k,v])=>[k,v/g.events.size]))}))};
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const load=name=>readJsonLines(path.join(dataDir,'shadow_'+name+'.jsonl'));
  console.log(JSON.stringify(precisionReport(load('precision'),load('precision_results'),load('publications')),null,2));
}
