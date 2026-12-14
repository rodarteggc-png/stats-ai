const PROP_KEYWORDS = ['tiros a puerta', 'remate', 'remates', 'tiros', 'goles de', 'asistencia',
  'tarjeta', 'córner', 'corner', 'esquina', 'rebotes', 'asistencias', 'puntos de',
  'yardas', 'touchdown', 'pases de', 'recepciones', 'ponches', 'bases', 'strikeout'];

export function parsePickMarket(pick, type = '', market = '') {
  const raw = String(pick || '').trim().replace(/−/g, '-');
  const label = String(market || '').toLowerCase().replaceAll('_', ' ');
  const text = raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (label === 'prop' || (type || '').toLowerCase().includes('prop') || PROP_KEYWORDS.some(k => text.includes(k))) {
    return { kind: 'prop', reason: 'Player/stat prop: requiere boxscore por jugador, no se califica con el marcador.' };
  }
  if (text.includes('ambos equipos anotan') || text.includes('btts')) {
    const no = text.includes(': no') || text.includes(' no (') || /\bno\b.*btts/.test(text);
    return { kind: 'btts', value: no ? 'no' : 'yes' };
  }
  const dc = raw.match(/^(.*?)\s+o\s+empate\s*\((1x|x2|12)\)/i);
  if (dc) {
    return { kind: 'doubleChance', team: dc[1].trim(), side: dc[2].toUpperCase() };
  }
  const total = text.match(/(over|under)\s+(\d+(?:\.\d+)?)/);
  if (total) {
    return { kind: 'total', side: total[1], line: Number(total[2]) };
  }
  const spread = raw.match(/^(.+?)\s*([+-]\d+(?:\.\d+)?)(?=\s|$|\()/);
  const hints = (label + ' ' + type + ' ' + text).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (/\b(spread|handicap|run ?line|cubre linea|gana por)\b/.test(hints) || (spread && /carreras/.test(text))) {
    return { kind: 'spread', team: spread?.[1]?.trim() || null, line: spread ? Number(spread[2]) : null };
  }
  const ml = raw.match(/^victoria\s+(.+)$/i) || raw.match(/^(.+?)\s+(moneyline|ml)\b/i);
  if (ml) {
    const isThreeWay = /\b1x2\b/i.test(`${raw} ${type}`);
    const team = ml[1].replace(/\s*\(1x2\)\s*$/i, '').trim();
    return { kind: 'moneyline', team, ...(isThreeWay ? { isThreeWay } : {}) };
  }
  return { kind: 'unknown', reason: `Mercado no reconocido en: "${raw}"` };
}
