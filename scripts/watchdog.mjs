// Único iniciador automático de closing-capture. Sin IA, proveedores deportivos ni Telegram.
import {appendFileSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';

const minute=60000;
const workflow='closing-capture.yml';
const repo='rodarteggc-png/stats-ai';

export function plan(report,runs,now=Date.now()) {
  if (!Array.isArray(runs) || !runs.length || runs.some(r=>r.headBranch!=='main' ||
      !r.status || !Number.isFinite(Date.parse(r.createdAt)) || Date.parse(r.createdAt)>now))
    throw new Error('Historial de capturas no verificable');
  if (runs.some(r=>r.status!=='completed')) return {dispatch:false,reason:'active'};
  if (runs.some(r=>!r.conclusion || !(Date.parse(r.updatedAt)<=now) || Date.parse(r.updatedAt)<Date.parse(r.createdAt)))
    throw new Error('Conclusión o fecha no verificable');
  if (!Array.isArray(report?.health?.precisionEvents) || !Array.isArray(report.shadow) ||
      !(Date.parse(report.health.observedAt)<=now)) throw new Error('Agenda no verificable');
  const starts=[...report.health.precisionEvents,...report.shadow.filter(r=>!r.result)]
    .map(r=>Date.parse(r.start));
  if (starts.some(t=>!Number.isFinite(t))) throw new Error('Horario no verificable');
  const next=Math.min(...starts.filter(t=>t>now));
  const remaining=(next-now)/minute;
  const sorted=[...runs].sort((a,b)=>Date.parse(b.updatedAt)-Date.parse(a.updatedAt));
  const last=sorted[0];
  const failures=sorted.findIndex(r=>r.conclusion==='success');
  const streak=failures<0 ? sorted.length : failures;
  const interval=remaining<=30 ? 5 : remaining<=90 ? 15 : 30;
  // Dos reintentos por incidente. Después del enfriamiento, una sonda por hora.
  const wait=streak===0 ? interval : streak===1 ? 5 : streak===2 ? 15 : 60;
  const since=(now-Date.parse(last.updatedAt))/minute;
  // Una ejecución de 30 s no debe convertir 5 minutos en 10. Medir los éxitos
  // entre inicios, los reintentos a partir del final del fallo.
  const dispatchedAt=Date.parse(last.createdAt);
  const dispatch=streak ? since>=wait : (now-dispatchedAt)>=wait*minute && since>=1;
  return {dispatch,reason:dispatch?'due':streak?'backoff':'recent',interval,wait,streak,
    minutesSinceCompletion:Math.floor(since),next:Number.isFinite(next)?new Date(next).toISOString():null,
    lastScan:report.health.observedAt,stale:now-Date.parse(report.health.observedAt)>180*minute};
}

export function watch({report,list,send,clock=Date.now}) {
  let decision=plan(report,list(),clock());
  if (!decision.dispatch || !send) return decision;
  decision=plan(report,list(),clock());
  if (decision.dispatch) send();
  return decision;
}

function gh(args) {
  return execFileSync('gh',args,{encoding:'utf8',timeout:20000,stdio:['ignore','pipe','pipe']});
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const apply=process.argv.includes('--apply');
  if (apply && !(process.env.GITHUB_ACTIONS==='true' && process.env.GITHUB_REF==='refs/heads/main'
      && process.env.GITHUB_REPOSITORY===repo)) throw new Error('Despacho reservado al flujo en main');
  const result=watch({
    report:JSON.parse(readFileSync('public/performance.json','utf8')),
    list:()=>JSON.parse(gh(['run','list','-R',repo,'-w',workflow,'-b','main','-L','50',
      '--json','headBranch,status,conclusion,createdAt,updatedAt'])),
    send:apply?()=>gh(['workflow','run',workflow,'-R',repo,'--ref','main','-f','origin=watchdog']):null
  });
  const output=JSON.stringify({...result,mode:apply?'automatic':'preview'},null,2);
  console.log(output);
  if (result.stale) console.warn('::warning::Agenda de más de tres horas');
  if (result.streak>=3) console.warn('::warning::Fallos consecutivos de captura. Revisar closing-capture');
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,'## Vigilancia\n\n    '+output.replaceAll('\n','\n    ')+'\n');
}
