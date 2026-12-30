import {exposure,diversify,when,iso} from '../../src/utils/parlays.js';

const root='https://stats-ai-pi.vercel.app';
export function guide() {
  return {version:'stats-ia-v1',revision:process.env.VERCEL_GIT_COMMIT_SHA??null,
    overview:root+'/api/ia',analysis:root+'/api/analysis',parlays:root+'/api/parlays',
    verification:root+'/api/version',instructions:root+'/llms.txt',
    docs:'https://github.com/rodarteggc-png/stats-ai/blob/main/docs/GUIA_IA.md'};
}

export const modelRules=[
  'Indica el corte y el segmento exacto de deporte, mercado y ventana. No mezcles resultados de ventanas o partidos distintos.',
  'En preV1.lab, A es el modelo base, B la defensa cuando exista, C el mercado sin margen, D la mezcla y E un filtro. Si D copia a C no son dos votos.',
  'En comparison.paired compara solo el Brier de los mismos n partidos, con sus fechas y sensibilidad. Menor es mejor. Sin pares o con pocas fechas, no declares ventaja. Ningún resultado autoriza apuestas.',
  'Si no hay datos vigentes, dilo y abstente. No uses números del resumen semanal como pronóstico del encuentro.'
];
export const parlayRules=[
  'Considera solo tickets vigentes. No incluyas paused ni withdrawn. Revalida cada evento en /api/analysis y conserva los vetos.',
  'NBA exige availability.status ok, revisión vigente y modelo de hasta tres horas. A 30 minutos del inicio exige ambos quintetos.',
  'Reporta la mayor pérdida condicional de audit.impact y los eventos compartidos de portfolio. Si muestras varias alternativas, prioriza diverse del mismo día.',
  'La cuota conjunta debe observarse. No multipliques precios individuales, no infieras ROI y no inventes boletos para completar selecciones.'
];

export function segmentReview(analysis,key) {
  const weekly=analysis.review?.weekly;
  const paired=analysis.history?.lab?.groups?.find(g=>g.segment===key)?.paired;
  return {key,asOf:analysis.at??null,all:analysis.review?.segments?.[key]??null,paired:paired??null,
    weekly:weekly?{start:weekly.start,end:weekly.end,results:weekly.segments[key]??null}:null,approved:false};
}

export function portfolio(tickets) {
  return Object.fromEntries(Object.entries(Object.groupBy(tickets,t=>t.date)).map(([date,rows])=>{
    const diverse=diversify(rows),r=exposure(rows);
    const shared=r.shared.map(event=>({...event,
      ticketIds:rows.filter(t=>t.legs.some(l=>l.event===event.event)).map(t=>t.id)}));
    return [date,{...r,shared,diverse:diverse.map(t=>t.id),diverseExposure:exposure(diverse),
      firstStart:iso(Math.min(...rows.flatMap(t=>t.legs.map(l=>when(l.start))))),approved:false}];
  }));
}
