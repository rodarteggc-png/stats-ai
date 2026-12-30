// La consulta no cambia el corte del modelo ni concede autorización de apuesta.
export const nbaReasons={
  nba_missing:'fuentes NBA incompletas o identidad sin verificar',
  nba_pending:'parte NBA pendiente de envío',
  nba_conflict:'discrepancia de disponibilidad entre fuentes NBA',
  nba_uncertain:'jugadores sin resolver o sin cruce con el parte NBA',
  nba_lineup:'faltan cinco titulares por equipo en ESPN',
  nba_stale:'revisión NBA vencida o con hora inválida'
};

export function nbaState(g,now=Date.now()) {
  const a=g?.availability, left=Date.parse(g?.start)-now;
  if (!(left>0)) return 'expired';
  if (!a || a.event!==g.event || Date.parse(a.start)!==Date.parse(g.start) ||
      !Array.isArray(a.ids) || a.ids.length!==2 || g.ids?.length!==2 ||
      !a.ids.every((v,i)=>/^[1-9]\d*$/.test(v) && v===String(g.ids[i])) ||
      a.ids[0]===a.ids[1]) return 'nba_missing';
  if (Object.hasOwn(nbaReasons,a.status)) return a.status;
  if (a.status!=='ok') return 'nba_missing';
  const valid=(at,minutes)=>now>=Date.parse(at) && now-Date.parse(at)<minutes*60000;
  const close=left<=1800000;
  if (!valid(a.officialAt,30) || ![a.checkedAt,a.espnAt,a.sleeperAt].every(t=>valid(t,close?5:15))) return 'nba_stale';
  if (close && !a.startersListed) return 'nba_lineup';
  return 'ok';
}

export function nbaGame(m) {
  return {sport:'nba',event:m.id,start:m.gameDate,ids:[m.home?.espnId??m.home?.id,m.away?.espnId??m.away?.id].map(String),
    home:m.home?.name,away:m.away?.name};
}
