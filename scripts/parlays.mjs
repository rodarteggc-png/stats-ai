// Cada captura lee el informe estático. Nunca solicita cuotas ni activa el bot.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {readJsonLines,dataDir} from './ledgerReport.mjs';
import {version,open,when,iso,fresh,leg,matches,study} from '../src/utils/parlays.js';
import {footballGames,nbaGames,candidates,newTickets,nbaFinals,performance,settle} from './parlayEngine.mjs';

const git=(...args)=>execFileSync('git',args,{encoding:'utf8',maxBuffer:64*1024*1024}).trim();
const ledger='parlay_ledger.jsonl';
const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

export function review(ticket,games,now) {
  if (!open(ticket,now)) return null;
  const legs=ticket.legs.map(l=>{
    const g=games.find(x=>matches(x,l) && eq(x.ids,l.ids) && fresh(x.observedAt,now));
    return g ? leg(g,l.market,l.side):null;
  });
  const stats=study(legs,games);
  return stats?{...ticket,initial:ticket.p,legs,...stats}:null;
}

// Solo el checkout previo en main acredita publicación. El mismo proceso que
// creó una fila no puede acreditarla por su fecha declarada.
export function confirm(tickets,previous,proofs,revision,now) {
  const seen=new Set(proofs.map(p=>p.id));
  return tickets.filter(t=>!seen.has(t.id) && open(t,now) && when(t.createdAt)<=now &&
    previous.some(x=>x.id===t.id && eq(x,t))).map(t=>({id:t.id,revision,publishedBy:iso(now)}));
}

export function run({dir=dataDir,output=path.join(dir,'../public'),apply=false,now=Date.now(),
  report,revision,previous=[]}) {
  const read=file=>readJsonLines(path.join(dir,file));
  const append=(file,rows)=>{
    if (apply && rows.length) fs.appendFileSync(path.join(dir,file),rows.map(t=>JSON.stringify(t)+'\n').join(''));
  };
  const tickets=read(ledger), proofs=read('parlay_publications.jsonl'), results=read('parlay_results.jsonl');
  for (const list of [tickets,proofs,results]) {
    if (new Set(list.map(t=>t.id)).size!==list.length) throw Error('ID duplicado en el historial de parlays');
  }
  const confirmed=confirm(tickets,previous,proofs,revision,now);
  proofs.push(...confirmed);
  const valid=report?.version==='football-shadow-v1' && report.revision===revision && fresh(report.observedAt,now);
  const soccer=valid ? footballGames(report,now) : [];
  const nba=nbaGames(read('shadow_precision.jsonl'),read('shadow_markets.jsonl'),now);
  const games=[...soccer,...nba];
  const additions=newTickets(tickets,candidates(games,now,revision));
  tickets.push(...additions);
  const finals=nbaFinals(read('shadow_precision_results.jsonl'));
  if (valid && Array.isArray(report.parlayFinals)) finals.push(...report.parlayFinals);
  const graded=tickets.filter(t=>!results.some(r=>r.id===t.id))
    .map(t=>settle(t,finals,proofs.find(p=>p.id===t.id),now)).filter(Boolean);
  results.push(...graded);
  const current=tickets.map(t=>review(t,games,now)).filter(Boolean);
  const summary=performance(tickets,results,proofs);
  const board={version,asOf:iso(now),revision,mode:'experimental',timezone:'America/Mexico_City',
    coverage:{football:soccer.length,nba:nba.length,combinedQuotes:0},games,tickets:current};
  const status={registered:tickets.length,new:additions.length,confirmed:confirmed.length,
    graded:graded.length,active:current.length,coverage:board.coverage};
  if (apply) {
    append(ledger,additions);
    append('parlay_publications.jsonl',confirmed);
    append('parlay_results.jsonl',graded);
    const write=(file,value)=>fs.writeFileSync(path.join(output,file),JSON.stringify(value,null,2)+'\n');
    const target=path.join(output,'parlays.json');
    const old=fs.existsSync(target)?JSON.parse(fs.readFileSync(target,'utf8')):null;
    // La simple lectura de una nueva revisión no debe producir commits en bucle.
    // No borrar una cartelera vigente por el retraso de Vercel al desplegar main.
    // Tampoco conservar un partido retirado cuando llega una revisión coincidente.
    const shape=rows=>rows.map(t=>[t.id,t.p,t.legs.map(l=>l.p)]);
    const changed=!old || !fresh(old.asOf,now) ||
      (valid && !eq(shape(old.tickets),shape(current))) ||
      old.tickets.some(t=>!open(t,now) || t.legs.some(l=>!fresh(l.observedAt,now))) ||
      (now-when(old.asOf)>=6*3600000 && valid && games.length);
    if (!valid && old && fresh(old.asOf,now)) {
      const retained=old.games.filter(g=>g.sport==='football' && fresh(g.observedAt,now) && when(g.start)>now);
      board.games.push(...retained);
      board.coverage.football=retained.length;
      board.tickets=tickets.map(t=>review(t,board.games,now)).filter(Boolean);
      status.active=board.tickets.length;
    }
    if (changed || additions.length || graded.length || (valid && !old.coverage.football && soccer.length))
      write('parlays.json',board);
    write('parlay-performance.json',summary);
  }
  return {board,summary,status};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const revision=git('rev-parse','HEAD');
  const apply=process.argv.includes('--apply');
  let report=null, previous=[];
  if (process.env.GITHUB_ACTIONS==='true' && process.env.GITHUB_REF==='refs/heads/main' &&
      process.env.GITHUB_SHA===revision && process.env.GITHUB_REPOSITORY==='rodarteggc-png/stats-ai' &&
      fs.existsSync(path.join(dataDir,ledger))) {
    previous=git('show','HEAD:data/'+ledger).split('\n').filter(Boolean).map(JSON.parse);
  }
  try {
    const res=await fetch('https://stats-ai-pi.vercel.app/football-shadow.json?rev='+revision,
      {redirect:'error',signal:AbortSignal.timeout(10000)});
    if (res.ok) report=await res.json();
  } catch { /* Conservar resultados válidos de otras fuentes. */ }
  if (report?.revision!==revision) console.warn('::warning::Corte de fútbol sin revisión coincidente');
  const {status,summary}=run({report,revision,apply,previous});
  console.log(JSON.stringify({apply,status,summary},null,2));
}
