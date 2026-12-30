import data from '../public/performance.json' with {type:'json'};
import {guide,modelRules,parlayRules,segmentReview} from './_lib/aiGuide.js';
import {when,iso} from '../src/utils/parlays.js';

export function overview(source,now=Date.now()) {
  const a=source.analysis,review=a?.review,health=source.health;
  const age=now-when(health?.observedAt);
  const valid=review && when(review.asOf)<=now && when(review.asOf)===when(a.at);
  const state=!valid?'unavailable':age>=0 && age<=10800000?'current':'refresh_required';
  const segments=valid?Object.keys(review.segments).sort().map(k=>segmentReview(a,k)):[];
  const parlays=valid && review.parlays?{...review.parlays}:null;
  if (parlays) delete parlays.grades;
  return {guide:guide(),requestedAt:iso(now),timezone:'America/Mexico_City',state,
    mode:'experimental',approved:false,asOf:valid?review.asOf:null,scanAt:health?.observedAt??null,
    instructions:['Este resumen no verifica partidos en vivo. Abre guide.analysis, elige un solo evento y consulta su URL. Para combinadas abre guide.parlays.',
      'Si state no es current, muestra el historial como tal y abstente de usar el corte como recomendación.',
      ...modelRules,...parlayRules],
    coverage:valid?a.coverage:null,segments,parlays,
    limits:['Los boletos personales permanecen en el navegador y solo se comparten por exportación voluntaria.',
      'Los segmentos sin muestra comparable no tienen estimación de ventaja. Las observaciones previas a la fase 29 se conservan sin clasificar.']};
}
export default function handler(req,res) {
  if (req.method!=='GET') return res.status(405).end();
  res.setHeader('Cache-Control','no-store');
  if (req.query?.grades==='1') return res.status(200).json({asOf:data.analysis?.at??null,grades:data.analysis?.review?.parlays?.grades??{}});
  return res.status(200).json(overview(data));
}
