import {sameEvent,samePrice,teamLabel,decimal} from './espnEvidence.js';
import spec from '../../experiments/market50-v1.json' with {type:'json'};
import {parsePickMarket} from './pickMarket.js';

export {spec};
const time = value => typeof value === 'string' && /T.*(Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
const price = x => Number.isFinite(x) && x > 1;
const book = x => /^draft\s?kings$/i.test(x);

// La segunda lectura pertenece al primer escaneo. No se admiten confirmaciones
// posteriores, precios de cierre ni resultados como entradas de la predicción.
export function challenger(row, predictedAt, priceReason) {
  const q = row.priceObservation;
  const result = {
    experimentId:spec.id, baselineVersion:spec.baselineVersion, revision:row.revision,
    predictedAt, period:q?.period ?? null,
    pA:Number.isFinite(row.prob) && row.prob>0 && row.prob<100 ? row.prob/100 : null,
    pMarket:null, pB:null, reason:null
  };
  const skip = reason => ({...result,reason});
  const start = time(row.gameDate);
  if (!(start >= time(spec.startInclusive) && start < time(spec.endExclusive))) return skip('outsideWindow');
  if (!/^[a-f0-9]{40}$/.test(row.revision)) return skip('missingRevision');
  if (result.pA===null) return skip('invalidProbability');
  if (row.origin!=='shadow' || row.source!=='shadow' || !['approved','rejected'].includes(row.decision)) return skip('notOriginal');
  if (!spec.markets.includes(row.market) || !Number.isFinite(row.line) || Math.abs(row.line%1)!==0.5)
    return skip('unsupportedMarket');
  if (priceReason || row.priceCheck!=='matched' || !q || !price(q.closingOdds) || !price(row.placedOdds)
      || !book(row.oddsProvider) || !book(q.provider) || q.source!==spec.provider || row.oddsSource!=='espn')
    return skip(priceReason || 'missingPriceEvidence');
  if (!row.evidence?.espnEventId || row.evidence.espnEventId!==q.eventId || q.pickId!==row.id
      || !sameEvent(row,q) || time(q.observedKickoff)!==start) return skip('wrongEvent');
  const observed=time(q.capturedAt), decided=time(row.timestamp);
  if (!(decided<=observed && observed-decided<=900000 && observed<=time(predictedAt)
      && time(predictedAt)<start && [row.oddsFetchedAt,row.evidence.observedAt].every(
        t=>time(t)<=decided && decided-time(t)<=900000))) return skip('invalidPriceTime');
  const m = parsePickMarket(row.pick,row.type,row.market);
  const teams = row.game.split(' vs ');
  if (q.period!==spec.period || q.market!==row.market || m.kind!==row.market || m.line!==row.line
      || (m.side ?? m.team)!==row.selection || teams.length!==2 || teams[0]===teams[1]
      || (m.kind==='spread' && !teams.map(t=>teamLabel(t,row.evidence.sport)).includes(teamLabel(m.team,row.evidence.sport)))
      || (m.kind==='total' && !/^(over|under)\s/i.test(row.pick))
      || /\b(half|quarters?|[1-4]q|q[1-4]|[12]h|periodo|parcial|cuarto|mitad|tiempo|inning|set|team total)\b/i.test(row.pick+' '+row.type))
    return skip('unsupportedMarket');
  if (q.lineMoved!==false || q.pick!==row.pick || q.closingLine!==row.line ||
      !samePrice(row,q)) return skip('differentQuote');
  if (!price(q.oppositeOdds) || (Object.hasOwn(row,'espnPrice') && decimal(q.oppositeAmerican)!==q.oppositeOdds) || q.oppositeLine!==(row.market==='spread' ? -row.line : row.line))
    return skip('missingOpposite');
  const pMarket = q.oppositeOdds/(q.closingOdds+q.oppositeOdds);
  return {...result,pMarket,pB:(result.pA+pMarket)/2};
}
