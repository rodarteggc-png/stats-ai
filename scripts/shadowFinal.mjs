import {evidenceExclusion,instant,quoteExclusion} from './backtest.js';
import {sameEvent,verifiedIdentity} from '../src/utils/espnEvidence.js';

// Solo para el registro experimental. El inicio publicado se conserva intacto.
export function finalEvidence(row,game) {
  return {eventId:game.eventId, scheduledKickoff:row.gameDate, observedKickoff:game.date,
    espnLeague:game.espnLeague, teamIds:game.teamIds, observedGame:game.home+' vs '+game.away,
    statusName:game.statusName, completed:game.completed};
}

export function verifyFinal(row,obs) {
  const scheduled=instant(row.gameDate), actual=instant(obs?.observedKickoff);
  const shift=actual-scheduled;
  const confirmed=obs?.statusName==='STATUS_FINAL' ||
    (row.evidence?.sport==='soccer' && obs?.statusName==='STATUS_FULL_TIME');
  if (obs?.completed!==true || (row.evidence?.espnLeague && !obs.statusName) || !obs.eventId || row.evidence?.espnEventId!==obs.eventId ||
      instant(obs.scheduledKickoff)!==scheduled || !sameEvent(row,obs) ||
      (obs.statusName && !confirmed) ||
      !(Math.abs(shift)<=30*60000)) return false;
  if (!shift) return true;
  if (row.origin!=='shadow' || row.source!=='shadow' || !confirmed ||
      !verifiedIdentity(row,obs) || quoteExclusion(row) || evidenceExclusion(row)) return false;
  const first=Math.min(scheduled,actual), decision=instant(row.timestamp);
  const q=row.priceObservation;
  return q.eventId===obs.eventId && instant(q.capturedAt)<first &&
    [row.oddsFetchedAt,row.evidence.observedAt].every(t=>instant(t)<=decision && decision-instant(t)<=900000) &&
    (!row.challenger || (instant(q.capturedAt)<=instant(row.challenger.predictedAt) && instant(row.challenger.predictedAt)<first));
}
