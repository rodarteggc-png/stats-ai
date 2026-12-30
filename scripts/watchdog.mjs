// Único iniciador automático de closing-capture. Sin IA, proveedores deportivos ni Telegram.
import {appendFileSync,readFileSync} from 'node:fs';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';

const minute=60000;
const workflow='closing-capture.yml';
const repo='rodarteggc-png/stats-ai';

export function agenda(report,now) {
  if (!Array.isArray(report?.health?.precisionEvents) || !Array.isArray(report.shadow) ||
      !(Date.parse(report.health.observedAt)<=now)) throw new Error('Agenda no verificable');
  const starts=[...report.health.precisionEvents,...report.shadow.filter(r=>!r.result)]
    .map(r=>Date.parse(r.start));
  if (starts.some(t=>!Number.isFinite(t))) throw new Error('Horario no verificable');
  const board=report.parlays;
  if (board) {
    const age=now-Date.parse(board.asOf);
    if (board.version!=='parlay-shadow-v1' || !(age>=0) || !Array.isArray(board.tickets))
      throw Error('Corte de parlays no verificable');
    if (age<1440*minute) {
      for (const t of [...board.tickets,...(board.paused??[])]) {
        if (!Array.isArray(t.legs) || t.legs.length<2) throw Error('Boleto no verificable');
        for (const leg of t.legs) {
          const time=Date.parse(leg.start);
          if (!Number.isFinite(time) || !/(?:Z|[+-]\d\d:\d\d)$/.test(leg.start)) throw Error('Horario de parlay no verificable');
          starts.push(time);
        }
      }
    }
  }
  return [...new Set(starts.filter(t=>t>now))].sort((a,b)=>a-b);
}

// Un único trabajo programado. Los avisos manuales nunca encadenan esperas.
// El límite deja 15 min de margen en el trabajo de 345 minutos.
const horizon=330*minute;
const maxChecks=24;
export function followSchedule(report,now) {
  const starts=agenda(report,now);
  const targets=[];
  function reserve(t) {
    if (t>now && t<=now+horizon && targets.length<maxChecks &&
        targets.every(other=>Math.abs(t-other)>=5*minute)) targets.push(t);
  }
  // Primero la ventana más estrecha. Agrupar horas coincidentes y preservar
  // espacio para el final de la jornada aunque haya muchos partidos juntos.
  for (const lead of [8,25,85]) for (const start of starts) reserve(start-lead*minute);
  // Reintentos si el primer aviso coincidió con un trabajo activo o reciente.
  // Se vuelve a evaluar la agenda y el intervalo en main en cada aviso.
  for (const lead of [2,17,60]) for (const start of starts) reserve(start-lead*minute);
  // Conservar la vigilancia ordinaria de los inicios a menos de tres horas.
  if (starts.some(t=>t-now<=180*minute)) {
    for (const delta of [31,62,89]) reserve(now+delta*minute);
  }
  return targets.sort((a,b)=>a-b);
}

export async function follow(times,{clock=Date.now,wait=sleep,notify}) {
  let failures=0;
  for (const target of times) {
    await wait(Math.max(0,target-clock()));
    if (clock()-target>=2*minute) continue;
    try { await notify(target); }
    catch {
      failures++;
      console.warn('::warning::No se pudo solicitar la revisión de '+new Date(target).toISOString());
    }
  }
  if (failures) throw Error('Revisiones que fallaron: '+failures);
}

export function plan(report,runs,now=Date.now()) {
  if (!Array.isArray(runs) || !runs.length || runs.some(r=>r.headBranch!=='main' ||
      !r.status || !Number.isFinite(Date.parse(r.createdAt)) || Date.parse(r.createdAt)>now))
    throw new Error('Historial de capturas no verificable');
  if (runs.some(r=>r.status!=='completed')) return {dispatch:false,reason:'active'};
  if (runs.some(r=>!r.conclusion || !(Date.parse(r.updatedAt)<=now) || Date.parse(r.updatedAt)<Date.parse(r.createdAt)))
    throw new Error('Conclusión o fecha no verificable');
  const starts=agenda(report,now);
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
  const report={...JSON.parse(readFileSync('public/performance.json','utf8')),
    parlays:JSON.parse(readFileSync('public/parlays.json','utf8'))};
  if (process.argv.includes('--follow')) {
    if (!apply || process.env.GITHUB_EVENT_NAME!=='schedule') throw Error('Solo el horario puede armar refuerzos');
    const times=followSchedule(report,Date.now());
    console.log('Revisiones UTC',times.map(t=>new Date(t).toISOString()));
    await follow(times,{notify:()=>gh(['workflow','run','watchdog.yml','-R',repo,'--ref','main'])});
    process.exit(0);
  }
  const result=watch({
    report,
    list:()=>JSON.parse(gh(['run','list','-R',repo,'-w',workflow,'-b','main','-L','50',
      '--json','headBranch,status,conclusion,createdAt,updatedAt'])),
    send:apply?()=>gh(['workflow','run',workflow,'-R',repo,'--ref','main','-f','origin=watchdog']):null
  });
  const times=followSchedule(report,Date.now()).map(t=>new Date(t).toISOString());
  // Un escaneo completo puede descubrir partidos que el checkout anterior no conocía.
  const refresh=Date.now()-Date.parse(report.health.observedAt)>150*minute && (result.dispatch || result.reason==='active');
  if (apply && process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT,
    'follow='+(times.length>0 || refresh)+'\nrefresh='+(refresh && (!times.length || times[0]>Date.now()+2*minute))+'\n');
  const output=JSON.stringify({...result,checkpoints:times,mode:apply?'automatic':'preview'},null,2);
  console.log(output);
  if (result.stale) console.warn('::warning::Agenda de más de tres horas');
  if (result.streak>=3) console.warn('::warning::Fallos consecutivos de captura. Revisar closing-capture');
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,'## Vigilancia\n\n    '+output.replaceAll('\n','\n    ')+'\n');
}
