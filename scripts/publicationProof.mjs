// Cada ejecución verifica en GitHub el paso que publicó los pares previos.
// Un fallo de la API deja los pares fuera hasta el siguiente intento.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {dataDir,readJsonLines} from './ledgerReport.mjs';

export const runKey = r => [r.runId,r.attempt,r.revision].join('/');
export function proofFromJobs(row,jobs) {
  const job=jobs.find(j=>j.name==='capture' && j.workflow_name==='closing-capture' && j.head_branch==='main'
    && String(j.run_id)===row.runId && String(j.run_attempt)===row.attempt && j.head_sha===row.revision);
  const step=job?.steps.find(s=>s.name==='Actualizar informe solo si cambió el registro' && s.conclusion==='success');
  if (!step?.completed_at) return null;
  return {runId:row.runId,attempt:row.attempt,revision:row.revision,jobId:String(job.id),publishedBy:step.completed_at};
}
export function collectProofs(dir=dataDir) {
  const file=path.join(dir,'shadow_publications.jsonl');
  const known=new Set(readJsonLines(file).map(runKey));
  const requests=new Map();
  for (const row of [...readJsonLines(path.join(dir,'shadow_picks.jsonl')), ...readJsonLines(path.join(dir,'shadow_precision.jsonl')), ...readJsonLines(path.join(dir,'shadow_markets.jsonl'))]) {
    if ((Number.isFinite(row.challenger?.pB) || row.forecast || row.id?.startsWith('pre-v1|')) && /^\d+$/.test(row.runId) && /^\d+$/.test(row.attempt)
        && !known.has(runKey(row))) requests.set(runKey(row),row);
  }
  for (const row of requests.values()) {
    try {
      const route='repos/{owner}/{repo}/actions/runs/'+row.runId+'/attempts/'+row.attempt+'/jobs';
      const {jobs}=JSON.parse(execFileSync('gh',['api',route],{encoding:'utf8',timeout:15000}));
      const receipt=proofFromJobs(row,jobs);
      if (receipt) fs.appendFileSync(file,JSON.stringify(receipt)+'\n');
      else console.warn('::warning::Publicación sin confirmar',row.runId);
    } catch { console.warn('::warning::No se pudo comprobar la ejecución',row.runId); }
  }
}
if(process.argv[1]===fileURLToPath(import.meta.url)) collectProofs();
