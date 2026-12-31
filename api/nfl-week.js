import { fetchNflWeekSchedule } from '../src/services/sportsApi.js';

// Lectura exclusivamente informativa. Sin The Odds API, registros ni notificaciones.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Usa GET.' });
  }
  const { week, force } = req.query;
  if ((week !== undefined && (typeof week !== 'string' || !/^([1-9]|1[0-8])$/.test(week))) ||
      (force !== undefined && force !== '1')) {
    return res.status(400).json({ error: 'Elige una semana de temporada regular del 1 al 18.' });
  }
  try {
    const data = await fetchNflWeekSchedule(week ? Number(week) : null, { weekly: true, force: force === '1' });
    const team = t => ({
      name: t.name, abbr: t.abbr, qb: t.qb, elo: t.elo,
      ypp: t.ypp ?? null, turnoverDiff: t.turnoverDiff ?? null,
      season: t.teamStats.season ?? null, statsSource: t.teamStats.statsSource ?? null
    });
    const games = data.games.map(g => ({
      id: g.id, gameDate: g.gameDate, gameStatus: g.gameStatus, seasonYear: data.seasonYear,
      isCompleted: g.isCompleted, isPostponed: g.isPostponed, neutralSite: g.neutralSite,
      homeScore: g.homeScore, awayScore: g.awayScore, home: team(g.home), away: team(g.away),
      weather: g.weather && { windMph: g.weather.windMph, notice: g.weather.badgeText, forecastFor: g.weather.forecastFor ?? null },
      hasRealSpread: g.hasRealSpread, hasRealTotal: g.hasRealTotal,
      vegas: { ...g.vegas, details: g.hasRealSpread ? g.vegas.details : null },
      provider: g.espnBook?.provider ?? null, oddsFetchedAt: g.oddsFetchedAt
    }));
    if (!force && games.length) res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60');
    return res.status(200).json({ ...data, games, source: 'ESPN' });
  } catch {
    return res.status(502).json({ error: 'ESPN no confirmó la jornada de temporada regular. Selecciona una semana o vuelve a intentarlo.' });
  }
}
