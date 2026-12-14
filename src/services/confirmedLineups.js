export function starters(summary, teamId) {
  const list = summary?.rosters?.find(t=>t.team?.id === teamId)?.roster;
  if (!Array.isArray(list)) return null;
  const ids = list.filter(p=>p.starter === true).map(p=>p.athlete?.id);
  return ids.length === 11 && ids.every(Boolean) && new Set(ids).size === 11 ? ids : null;
}

export function confirmedLineups(summary, game, now = Date.now()) {
  const event = summary?.header;
  const c = event?.competitions?.[0];
  if (!event?.id || 'soccer-' + event.id !== game.id || c?.status?.type?.state !== 'pre'
    || Date.parse(c.date) !== Date.parse(game.gameDate) || !(now < Date.parse(c.date))) return null;
  const home = starters(summary, game.home.espnId);
  const away = starters(summary, game.away.espnId);
  if (!home || !away || new Set([...home,...away]).size !== 22) return null;
  return {home, away, hasOfficialLineup:true, byAthleteId:true, source:'ESPN', observedAt:new Date(now).toISOString()};
}
