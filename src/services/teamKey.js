import { normalizeTeamName } from './history.js';

export const FEMALE_LEAGUE_CODES = new Set([
  'esp.w.1','eng.w.1','mex.w.1','usa.nwsl','uefa.wchampions',
]);
export function teamKey(name, league) {
  const key = normalizeTeamName(name);
  if (!key) return '';
  const women = FEMALE_LEAGUE_CODES.has(league) || /women|femen|femin|nwsl|liga f\b|\.w\./i.test(league || '');
  return women ? 'w:' + key.replace(/ w$/, '') : key;
}
