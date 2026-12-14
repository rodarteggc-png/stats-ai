import { observedNumber } from '../utils/observations.js';

const base = 'https://statsapi.mlb.com/api/v1';
const cache = new Map();
async function stats(path, fetchImpl) {
  const cached = cache.get(path);
  if (cached && Date.now() - cached.time < 3600000) return cached.rows;
  try {
    const response = await fetchImpl(base + path, { signal: AbortSignal.timeout(4000) });
    if (!response.ok) return [];
    const rows = (await response.json()).stats;
    if (!Array.isArray(rows) || !rows.length) return [];
    if (fetchImpl === fetch) cache.set(path, { time: Date.now(), rows });
    return rows;
  } catch { return []; }
}

// Los decimales .1 y .2 son outs, no décimas de entrada.
export function pitchingMetrics(stat) {
  const ip = /^(\d+)(?:\.([012]))?$/.exec(stat?.inningsPitched ?? '');
  const outs = ip ? Number(ip[1]) * 3 + Number(ip[2] ?? 0) : null;
  const k = observedNumber(stat?.strikeOuts);
  const k9 = observedNumber(stat?.strikeoutsPer9Inn) ??
    (outs > 0 && k !== null ? Number((27 * k / outs).toFixed(2)) : null);
  return { k9, whip: observedNumber(stat?.whip), era: observedNumber(stat?.era) };
}

export async function fetchPitcherKStats(id, season, fetchImpl = fetch) {
  if (!id || !season) return pitchingMetrics(null);
  const rows = await stats(`/people/${id}/stats?stats=season&group=pitching&season=${season}`, fetchImpl);
  const splits = rows.find(r => r.group?.displayName === 'pitching')?.splits ?? [];
  const selected = splits.filter(s => String(s.season) === String(season) && (!s.player || s.player.id === id));
  return pitchingMetrics(selected.length === 1 ? selected[0].stat : selected.find(s => !s.team)?.stat);
}

export async function fetchLiveMlbTeamStats(id, season, fetchImpl = fetch) {
  const [overall, relief] = id && season ? await Promise.all([
    stats(`/teams/${id}/stats?stats=season&group=hitting,pitching&season=${season}`, fetchImpl),
    stats(`/teams/${id}/stats?stats=statSplits&group=pitching&sitCodes=rp&season=${season}`, fetchImpl)
  ]) : [[], []];
  const read = (rows, group, code) => rows.find(r => r.group?.displayName === group)?.splits?.find(
    s => String(s.season) === String(season) && s.team?.id === id && (!code || s.split?.code === code)
  )?.stat;
  const hitting = read(overall, 'hitting');
  const bullpen = read(relief, 'pitching', 'rp');
  const k = observedNumber(hitting?.strikeOuts);
  const pa = observedNumber(hitting?.plateAppearances);
  return { ops: observedNumber(hitting?.ops), bullpenWhip: observedNumber(bullpen?.whip),
    kRate: k !== null && pa > 0 ? Number((100 * k / pa).toFixed(1)) : null };
}

// Carga de relevistas y velocidad de salida en el último juego terminado.
// Si no hay seguimiento del contacto, se conserva únicamente el conteo de pitcheos.
export function gameWorkload(data, teamAtHome, cutoff) {
  const plays = data?.allPlays;
  if (!plays?.length || !plays.every(p => p.about?.isComplete && typeof p.about.isTopInning === 'boolean'
    && Date.parse(p.about.endTime) < cutoff && Array.isArray(p.playEvents))) return null;
  const defense = plays.filter(p => p.about.isTopInning === teamAtHome);
  if (!defense.length || !defense.every(p => p.matchup?.pitcher?.id)) return null;
  const first = defense[0].matchup.pitcher.id;
  const relief = defense.filter(p => p.matchup.pitcher.id !== first);
  const pitches = relief.flatMap(p => p.playEvents).filter(e => e.isPitch === true);
  const speeds = plays.filter(p => p.about.isTopInning !== teamAtHome)
    .flatMap(p => p.playEvents).map(e => e.hitData?.launchSpeed).filter(v => Number.isFinite(v) && v > 0);
  return { relievers:new Set(relief.map(p => p.matchup.pitcher.id)).size,
    reliefPitches: relief.length && !pitches.length ? null : pitches.length,
    trackedBalls:speeds.length,
    exitVelocityMph:speeds.length ? Number((speeds.reduce((a,b)=>a+b,0) / speeds.length).toFixed(1)) : null };
}

export async function lastMlbGame(teamId, cutoff, read) {
  if (!teamId) return null;
  const day = t => new Date(t).toISOString().slice(0,10);
  const schedule = await read(base + '/schedule?sportId=1&teamId=' + teamId +
    '&startDate=' + day(cutoff - 7 * 86400000) + '&endDate=' + day(cutoff));
  const game = schedule?.dates?.flatMap(d => d.games ?? []).filter(g =>
    g.gamePk && g.status?.abstractGameState === 'Final' && Date.parse(g.gameDate) < cutoff &&
    [g.teams?.home?.team?.id,g.teams?.away?.team?.id].includes(teamId))
    .sort((a,b) => Date.parse(b.gameDate) - Date.parse(a.gameDate))[0];
  if (!game) return null;
  const plays = await read(base + '/game/' + game.gamePk + '/playByPlay');
  const workload = gameWorkload(plays, game.teams.home.team.id === teamId, cutoff);
  return workload && { gamePk:game.gamePk, date:game.gameDate, ...workload };
}
