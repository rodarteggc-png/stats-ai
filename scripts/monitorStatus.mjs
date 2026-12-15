// Consulta independiente para el vigilante. No despacha capturas ni escribe.
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

export function status(runs, now=Date.now()) {
  const success=runs.filter(r=>r.conclusion==='success' && r.headBranch==='main' &&
    Date.parse(r.updatedAt)<=now).sort((a,b)=>Date.parse(b.updatedAt)-Date.parse(a.updatedAt))[0];
  const minutes=success?(now-Date.parse(success.updatedAt))/60000:null;
  return {lastSuccessfulRun:success?.url ?? null,trigger:success?.event ?? null,
    completedAt:success?.updatedAt ?? null,minutesSinceSuccess:minutes===null?null:Math.floor(minutes),
    active:runs.some(r=>['in_progress','queued','waiting','pending'].includes(r.status)),
    overdue:minutes===null || minutes>=30};
}
if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const runs=JSON.parse(execFileSync('gh',['run','list','-w','closing-capture.yml','-b','main','-L','50',
    '--json','url,event,headBranch,status,conclusion,updatedAt'],{encoding:'utf8'}));
  const current=status(runs);
  console.log(JSON.stringify(current,null,2));
  if (current.overdue) process.exitCode=2;
}
