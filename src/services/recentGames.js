export function recentGames(schedule, teamId, cutoff) {
  if (!teamId || schedule?.team?.id !== teamId || !Array.isArray(schedule.events)) return null;
  const games = new Map();
  for (const e of schedule.events) {
    const c = e.competitions?.[0];
    const start = Date.parse(e.date);
    if (!e.id || !(start < cutoff) || c?.status?.type?.completed !== true
      || c.status.type.state !== 'post' || c.competitors?.length !== 2) continue;
    const mine = c.competitors.find(t => t.team?.id === teamId);
    const rival = c.competitors.find(t => t.team?.id && t.team.id !== teamId);
    if (!mine || !rival) continue;
    const scores = [mine,rival].map(t => t.score?.value ?? t.score);
    if (!scores.every(s => /^\d+$/.test(String(s)))) continue;
    const [a,b] = scores.map(Number);
    const rank = rival.curatedRank?.current;
    const entry = {id:e.id, date:e.date, opponent:rival.team.id, scored:a, conceded:b,
      venue: c.neutralSite === true ? 'neutral' : mine.homeAway,
      opponentRank: Number.isInteger(rank) && rank >= 1 && rank <= 25 ? rank : null,
      result:a === b ? 'D' : a > b ? 'W' : 'L'};
    if (games.has(e.id) && JSON.stringify(games.get(e.id)) !== JSON.stringify(entry)) return null;
    games.set(e.id,entry);
  }
  return [...games.values()].sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)).slice(0,5);
}
