// Conservar la ausencia de un dato incluso al serializarlo como JSON.
export function observedNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value.trim())) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function probabilityPct(value) {
  const n = observedNumber(typeof value === 'string' ? value.trim().replace(/%$/, '') : value);
  return n > 0 && n <= 100 ? n : null;
}

export function observedStake(value) {
  const n = observedNumber(value);
  return n > 0 ? n : null;
}

export function observedOdds(value) {
  const n = observedNumber(value);
  return n > 1 ? n : null;
}

export function consensusLabel(votes) {
  return Number.isInteger(votes) && votes >= 0 && votes <= 3 ? votes + '/3' : null;
}

export function settledProfit(status, stake, odds) {
  if (status === 'void') return 0;
  if (!observedStake(stake) || !observedOdds(odds)) return null;
  if (status === 'lost') return -Number(stake);
  if (status === 'won') return Number((stake * (odds - 1)).toFixed(2));
  return null;
}
