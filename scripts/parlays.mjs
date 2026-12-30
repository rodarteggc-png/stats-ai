// Combina el informe estático y las líneas públicas de ESPN. No activa el bot.
import {verifyLines,splitBoard} from '../api/_lib/parlayLines.js';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {readJsonLines,dataDir} from './ledgerReport.mjs';
import {baseballGames,baseballFinals} from './parlayBaseball.mjs';
import {version,sports,open,when,iso,fresh,leg,matches,study} from '../src/utils/parlays.js';
import {footballGames,usGames,candidates,newTickets,usFinals,performance,settle} from './parlayEngine.mjs';

const git=(...args)=>execFileSync('git',args,{encoding:'utf8',maxBuffer:64*1024*1024}).trim();
const ledger='parlay_ledger.jsonl';
const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

export function review(ticket,games,now) {
  if (!open(ticket,now)) return null;
  const legs=ticket.legs.map(l=>{
    const g=games.find(x=>matches(x,l) && eq(x.ids,l.ids) && fresh(x.observedAt,now));
    const updated=g ? leg(g,l.market,l.side):null;
    return updated && updated.line===l.line && updated.period===l.period &&
      eq(updated.starters,l.starters) ? updated:null;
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
  report,revision,previous=[],mlbScores=[],verified=[]}) {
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
  const us=usGames(read('shadow_precision.jsonl'),read('shadow_markets.jsonl'),now).map(g=>({
    ...g,...(g.sport==='nba'?{availability:verified.find(v=>v.event===g.event)?.availability??null}:{}),
    ...(g.line!=null?{check:verified.find(v=>v.event===g.event)?.check??null}:{})
  }));
  const baseball=baseballGames(read('shadow_parlay_mlb.jsonl'),now);
  const games=[...soccer,...us,...baseball];
  const additions=newTickets(tickets,candidates(games,now,revision));
  tickets.push(...additions);
  const finals=usFinals(read('shadow_precision_results.jsonl'));
  finals.push(...mlbScores);
  if (valid && Array.isArray(report.parlayFinals)) finals.push(...report.parlayFinals);
  const graded=tickets.filter(t=>!results.some(r=>r.id===t.id))
    .map(t=>settle(t,finals,proofs.find(p=>p.id===t.id),now)).filter(Boolean);
  results.push(...graded);
  const target=path.join(output,'parlays.json');
  const old=fs.existsSync(target)?JSON.parse(fs.readFileSync(target,'utf8')):null;
  // Conservar solo para consulta durante un despliegue. Nunca crear boletos
  // usando un corte de fútbol que pertenece a otra revisión.
  if (!valid && old && fresh(old.asOf,now)) {
    games.push(...old.games.filter(g=>g.sport==='football' && fresh(g.observedAt,now) && when(g.start)>now));
  }
  const current=tickets.map(t=>review(t,games,now)).filter(Boolean);
  const summary=performance(tickets,results,proofs);
  const board=splitBoard({version,asOf:iso(now),revision,mode:'experimental',timezone:'America/Mexico_City',
    coverage:{...Object.fromEntries(Object.keys(sports).map(s=>[s,games.filter(g=>g.sport===s).length])),
      combinedQuotes:0},games,tickets:current,withdrawn:tickets.filter(t=>open(t,now) && !current.some(c=>c.id===t.id))
        .map(t=>({id:t.id,date:t.date,end:iso(Math.min(...t.legs.map(l=>when(l.start))))}))},now);
  const status={registered:tickets.length,new:additions.length,confirmed:confirmed.length,
    graded:graded.length,active:board.tickets.length,paused:board.paused.length,coverage:board.coverage};
  if (apply) {
    append(ledger,additions);
    append('parlay_publications.jsonl',confirmed);
    append('parlay_results.jsonl',graded);
    const write=(file,value)=>fs.writeFileSync(path.join(output,file),JSON.stringify(value,null,2)+'\n');
    // Comparar el contenido sin provocar un commit por cada cambio de revisión.
    const shape=rows=>rows.map(t=>[t.id,t.p,t.legs.map(l=>[l.p,l.line])]);
    const schedule=rows=>rows.map(g=>[g.event,g.start,g.ids,g.model,g.line,g.starters,g.xg,g.alternative,g.check?.line,g.check?.status,g.availability?.status,g.availability?.startersListed]);
    const changed=!old || !fresh(old.asOf,now) || !eq(old.coverage,board.coverage) ||
      !eq(shape(old.tickets),shape(board.tickets)) || !eq(old.withdrawn,board.withdrawn) || !eq(schedule(old.games),schedule(games)) ||
      old.games.some(g=>!fresh(g.observedAt,now)) ||
      (now-when(old.asOf)>=6*3600000 && valid && games.length);
    if (changed || additions.length || graded.length) write('parlays.json',board);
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
  const mlbScores=await baseballFinals(readJsonLines(path.join(dataDir,ledger)),
    readJsonLines(path.join(dataDir,'parlay_results.jsonl')));
  const verified=await verifyLines(usGames(readJsonLines(path.join(dataDir,'shadow_precision.jsonl')),
    readJsonLines(path.join(dataDir,'shadow_markets.jsonl')),Date.now()));
  const {status,summary}=run({report,revision,apply,previous,mlbScores,verified});
  console.log(JSON.stringify({apply,status,summary},null,2));
}
