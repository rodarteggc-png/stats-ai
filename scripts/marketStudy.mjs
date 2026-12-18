import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {boardReader,selection,quoteProbability,books} from './bookBoard.mjs';
import {instant,evidenceExclusion,quoteExclusion} from './backtest.js';
import {decimal,verifiedIdentity} from '../src/utils/espnEvidence.js';
import {dataDir,readJsonLines} from './ledgerReport.mjs';
import {runKey} from './publicationProof.mjs';

const version='books-v1';
const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null;
const slot=minutes=>minutes<=10?'10':minutes<=30?'30':minutes<=90?'90':'early';
const same=(x,y)=>JSON.stringify(x)===JSON.stringify(y);

// Solo la evidencia de la primera decisión, sin rescates ni información del resultado.
export function qualityAtEntry(r) {
  const q=r.priceObservation, t=instant(r.timestamp);
  const pre=t<instant(r.gameDate);
  const fresh=[r.oddsFetchedAt,r.evidence?.observedAt].every(s=>t>=instant(s)&&t-instant(s)<=900000);
  const price=pre && !quoteExclusion(r) && !evidenceExclusion(r) && q.eventId===r.evidence?.espnEventId;
  const checks={identity:!!(pre && q && verifiedIdentity(r,q)),fresh:pre && fresh,
    confirmed:price,original:!!(price && r.espnPrice),
    opposite:!!(price && ['total','spread'].includes(r.market) && q.oppositeOdds>1 &&
      q.oppositeLine===(r.market==='spread'?-r.line:r.line) &&
      (!r.espnPrice || decimal(q.oppositeAmerican)===q.oppositeOdds))};
  return {score:Object.values(checks).filter(Boolean).length*20,checks};
}

// Mismo modelo y mismo instante. Retirar una casa cada vez y guardar ambas
// predicciones antes del inicio. El mercado incluye únicamente precios de dos lados.
export function forecast(row,quotes) {
  if (quotes.length<2 || !['total','spread'].includes(row.market) ||
      Math.abs(row.line%1)!==0.5 || quoteExclusion(row) || evidenceExclusion(row)) return null;
  const p=quotes.map(quoteProbability);
  if (p.some(x=>!(x>0 && x<1))) return null;
  const blend=values=>(row.prob/100+mean(values))/2;
  return {model:row.prob/100,full:blend(p),without:Object.fromEntries(
    quotes.map((q,i)=>[q.book,blend(p.filter((_,j)=>i!==j))]))};
}

export async function captureStudy({dir=dataDir,clock=Date.now,reader=boardReader(fetch,clock),apply=false}={}) {
  const file=path.join(dir,'shadow_markets.jsonl');
  const saved=readJsonLines(file), added=[], errors={};
  const rows=readJsonLines(path.join(dir,'shadow_picks.jsonl'));
  const settled=new Set(readJsonLines(path.join(dir,'shadow_results.jsonl')).map(x=>x.pickId));
  const started=clock();
  for (const row of rows.sort((a,b)=>instant(a.gameDate)-instant(b.gameDate))) {
    const info=selection(row), start=instant(row.gameDate);
    if (!info || settled.has(row.id) || !(start>clock() && start-clock()<=86400000) || clock()-started>60000) continue;
    const prior=[...saved,...added].filter(x=>x.pickId===row.id);
    if (prior.some(x=>x.slot===slot((start-clock())/60000))) continue;
    const board=await reader(row);
    if (board.reason) { errors[board.reason]=(errors[board.reason]??0)+1; continue; }
    const now=clock(),received=instant(board.capturedAt);
    const window=slot((start-received)/60000);
    if (!(instant(row.timestamp)<=received && received<=now && now<start && now-received<=900000) ||
        prior.some(x=>x.slot===window || x.boardId!==board.boardId)) continue;
    const item={version,source:'scoresandodds',pickId:row.id,gameDate:row.gameDate,period:'full_game',
      ...info,...board,slot:window,recordedAt:new Date(now).toISOString(),
      revision:process.env.GITHUB_SHA??null,runId:process.env.GITHUB_RUN_ID??null,attempt:process.env.GITHUB_RUN_ATTEMPT??null,
      forecast:prior.length?null:forecast(row,board.quotes)};
    added.push(item);
  }
  if (apply && added.length) fs.appendFileSync(file,added.map(x=>JSON.stringify(x)+'\n').join(''));
  return {added,errors};
}

function valid(row,x) {
  const info=selection(row), start=instant(row.gameDate), at=instant(x.capturedAt), saved=instant(x.recordedAt);
  return info && x.version===version && x.source==='scoresandodds' && x.period==='full_game' &&
    x.gameDate===row.gameDate && /^\d+$/.test(x.boardId) && Object.entries(info).every(([k,v])=>same(x[k],v)) &&
    instant(row.timestamp)<=at && at<=saved && saved-at<=900000 && saved<start && x.slot===slot((start-at)/60000) &&
    Array.isArray(x.quotes) && x.quotes.every(q=>books.has(q.book) && Number.isInteger(q.american) &&
      Number.isInteger(q.oppositeAmerican) && quoteProbability(q)!==null) &&
    new Set(x.quotes.map(q=>q.book)).size===x.quotes.length;
}

export function studyReport(entries,records,receipts) {
  const report={version,tracked:0,multiple:0,forecasts:0,pending:0,excluded:0,invalid:0,
    closing:0,pairedPrices:0,books:[],impact:[],windows:{early:0,90:0,30:0,10:0}};
  const counts=new Map(), samples=new Map();
  for (const {row,view,finalValid} of entries) {
    view.quality=qualityAtEntry(row);
    const history=records.filter(x=>x.pickId===row.id);
    if (!history.length) continue;
    const first=history[0], last=history.at(-1);
    if (!history.every((x,i)=>valid(row,x) && x.boardId===first.boardId &&
        (!i || (x.forecast===null && instant(x.capturedAt)>instant(history[i-1].capturedAt)))) ||
        new Set(history.map(x=>x.slot)).size!==history.length || !same(first.forecast,forecast(row,first.quotes))) {
      report.invalid++; continue;
    }
    report.tracked++;
    for (const x of history) report.windows[x.slot]++;
    if (first.quotes.length>=2) report.multiple++;
    const prices=first.quotes.map(x=>decimal(x.american));
    view.board={at:first.capturedAt,quotes:first.quotes,moved:first.moved,missing:first.missing,
      range:prices.length>=2?[Math.min(...prices),Math.max(...prices)]:null,closing:[]};
    const cutoff=Math.min(instant(row.gameDate),instant(view.reconciledKickoff??row.gameDate));
    const closing=last.slot!=='early' && instant(last.capturedAt)<cutoff && last.quotes.length>0;
    if (closing) report.closing++;
    for (const q of first.quotes) {
      counts.set(q.book,(counts.get(q.book)??0)+1);
      const end=closing && last!==first && last.quotes.find(x=>x.book===q.book);
      if (end) {
        report.pairedPrices++;
        view.board.closing.push({book:q.book,at:last.capturedAt,american:end.american,
          changePct:100*(decimal(q.american)/decimal(end.american)-1)});
      }
    }
    const f=first.forecast;
    if (!f) continue;
    report.forecasts++;
    const receipt=receipts.get(runKey(first)), published=instant(receipt?.publishedBy)+999;
    if (!/^[a-f0-9]{40}$/.test(first.revision) || !/^\d+$/.test(receipt?.jobId) ||
        !(published>=instant(first.recordedAt) && published<cutoff)) { report.excluded++; continue; }
    if (view.reason==='pending') { report.pending++; continue; }
    if (!view.priceVerified || !finalValid || view.reconciledKickoff || !['WON','LOST'].includes(view.result)) {
      report.excluded++; continue;
    }
    const error=p=>(p-Number(view.result==='WON'))**2;
    for (const [book,p] of Object.entries({all:f.model,...f.without})) {
      if (!samples.has(book)) samples.set(book,[]);
      samples.get(book).push({event:first.event,with:error(f.full),without:error(p)});
    }
  }
  report.books=[...counts].map(([book,n])=>({book,n}));
  report.impact=['all',...counts.keys()].map(book=>{
    const rows=samples.get(book)??[], full=mean(rows.map(x=>x.with)), without=mean(rows.map(x=>x.without));
    return {book,n:rows.length,events:new Set(rows.map(r=>r.event)).size,full,without,delta:rows.length?full-without:null};
  });
  return report;
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const {added,errors}=await captureStudy({apply:process.argv.includes('--apply')});
  console.log(JSON.stringify({added:added.length,errors,coverage:added.map(r=>[r.event,r.market,r.line,r.quotes.length])}));
  if (Object.keys(errors).length) console.warn('::warning::Cobertura parcial del comparador');
}
