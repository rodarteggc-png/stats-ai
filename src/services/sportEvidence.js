import { lastMlbGame } from './mlbObserved.js';
// Contexto previo al partido. No cambia los coeficientes ni el orden de los vetos.
import { recentGames } from './recentGames.js';
import { isTeamXgStale, TEAM_XG_MIN_N } from './teamXgTable.js';
import { observedNumber } from '../utils/observations.js';

const base = 'https://site.api.espn.com/apis/site/v2/sports/';
const hour = 3600000;
export function fresh(value, now, ttl) {
  const age = now - Date.parse(value);
  return age >= 0 && age <= ttl;
}

export function rotation(summary, teamId, previous) {
  const event = summary?.header;
  const c = event?.competitions?.[0];
  if (event?.id !== previous.id || c?.status?.type?.completed !== true ||
      Date.parse(c.date) !== Date.parse(previous.date)) return null;
  const stats = summary.boxscore?.players?.find(t => t.team?.id === teamId)?.statistics?.[0];
  const index = stats?.labels?.indexOf('MIN');
  if (!(index >= 0)) return null;
  const players = (stats.athletes ?? []).filter(a => a.athlete?.id && !a.didNotPlay)
    .map(a => ({ id: a.athlete.id, name: a.athlete.displayName, starter: a.starter,
      minutes: observedNumber(a.stats?.[index]) })).filter(a => a.minutes > 0 && a.name);
  if (new Set(players.map(p => p.id)).size !== players.length || players.filter(p => p.starter).length !== 5) return null;
  return players;
}

export function summarizeSchedule(schedule, teamId, kickoff, now, side) {
  const games = recentGames(schedule, teamId, now);
  if (!games?.length || !(kickoff > now)) return null;
  const hours = (kickoff - Date.parse(games[0].date)) / hour;
  const split = games.filter(g => g.venue === side);
  const ranked = games.filter(g => g.opponentRank !== null);
  return { latest: games[0], games: games.length, hoursBetweenStarts: Math.floor(hours),
    venueGames: split.length, venueWins: split.filter(g => g.result === 'W').length,
    margin: games.reduce((n,g) => n + g.scored - g.conceded, 0) / games.length,
    rankedOpponents: ranked.length || null, // ESPN no siempre comunica el ranking
    rankedWins: ranked.length ? ranked.filter(g => g.result === 'W').length : null };
}

async function loadContext(m, kind, read, now) {
  const root = base + ({ nba:'basketball/nba', nfl:'football/nfl', ncaaf:'football/college-football',
    soccer:'soccer/' + m.leagueCode })[kind];
  const kickoff = Date.parse(m.gameDate);
  await Promise.all(['home','away'].map(async side => {
    const team = m[side];
    const id = team.espnId;
    if (!id || !(kickoff > now)) return;
    const url = root + '/teams/' + id + '/schedule';
    const schedule = await read(url);
    const context = summarizeSchedule(schedule, id, kickoff, now, side);
    // En postemporada ESPN devuelve por defecto solo los bowls.
    let form = context;
    if (kind === 'ncaaf' && schedule?.team?.id === id && schedule.season?.year && (context?.games ?? 0) < 5) {
      const regular = await read(url + '?season=' + schedule.season.year + '&seasontype=2');
      if (regular?.team?.id === id && regular.season?.year === schedule.season.year) {
        form = summarizeSchedule({ team:schedule.team, events:[...(regular.events ?? []), ...(schedule.events ?? [])] }, id, kickoff, now, side);
      }
    }
    if (!form) return;
    team.formEvidence = form;
    team.daysRest = Math.floor(form.hoursBetweenStarts / 24);
    if (kind === 'nba') {
      const box = await read(root + '/summary?event=' + form.latest.id);
      form.rotation = rotation(box, id, form.latest);
      const unavailable = m.injuryIntelligence?.[side]?.injuredList?.filter(p => ['Out','IR'].includes(p.status));
      form.missingStarters = unavailable && form.rotation ? form.rotation.filter(p =>
        p.starter && unavailable.some(i => i.name === p.name)).map(p => p.id) : null;
    }
  }));
}

export function missingEvidence(m, kind, now = Date.now()) {
  const reasons = [];
  const teams = [m.home,m.away];
  if (!m.id || m.isCompleted || m.isPostponed || !(Date.parse(m.gameDate) > now)) reasons.push('event');
  if (!teams.every(t => t?.name) || m.home.name === m.away.name) return [...reasons,'teams'];
  if (m.conflictingPrice) reasons.push('conflicting_price');
  if (!fresh(m.oddsFetchedAt, now, hour / 4)) reasons.push('prices');
  const ids = teams.map(t => kind === 'mlb' ? t.mlbId : t.espnId);
  if (!ids.every(Boolean) || ids[0] === ids[1]) reasons.push('team_ids');
  if (kind === 'soccer') {
    if (!m.teamXg || isTeamXgStale(m.teamXg, now) || ![m.teamXg.home,m.teamXg.away].every(
      x => x?.n >= TEAM_XG_MIN_N && Number.isFinite(x.xgFor) && x.xgFor > 0)) reasons.push('xg');
    // Sin tabla no se consulta el descanso. No atribuir un fallo a esa fuente.
    if (m.teamXg && !teams.every(t => t.formEvidence)) reasons.push('rest');
  }
  if (kind === 'mlb') {
    if (!teams.every(t => t.pitcher?.id && t.pitcher.name && t.pitcher.whip > 0)
        || m.home.pitcher?.id === m.away.pitcher?.id) reasons.push('starters');
    if (!teams.every(t => t.ops > 0 && t.bullpenWhip > 0)) reasons.push('ops_bullpen');
  }
  if (kind === 'nba' || kind === 'nfl') {
    if (![m.injuryIntelligence?.home,m.injuryIntelligence?.away].every(
      r => typeof r?.hasInjuries === 'boolean' && fresh(r.observedAt, now, 3 * hour))) reasons.push('injuries');
  }
  if (kind === 'nba') {
    if (m.probabilities?.ratingsSource !== 'live') reasons.push('ratings');
    if (!teams.every(t => t.formEvidence?.rotation)) reasons.push('rotation');
    if (teams.some(t => t.formEvidence?.missingStarters?.length)) reasons.push('starter_out');
  }
  if (kind === 'nfl' || kind === 'ncaaf') {
    if (!teams.every(t => t.teamStats?.statsSource === 'espn' && t.teamStats.season && t.teamStats.season === m.seasonYear &&
      fresh(t.teamStats.observedAt, now, hour) && t.ypp > 0 && t.teamStats.yppAllowed > 0 &&
      Number.isFinite(t.turnoverDiff))) reasons.push('efficiency');
    if (!m.hasRealSpread || !m.hasRealTotal || !Number.isFinite(m.vegas?.spread) || !(m.vegas?.overUnder > 0)) reasons.push('lines');
    if (!teams.every(t => t.formEvidence)) reasons.push('schedule');
  }
  return reasons;
}

// Límite compartido por escaneo y deduplicación por equipo o partido.
export async function prepareSlate(groups, fetchImpl = fetch, clock = Date.now) {
  const now = clock();
  const requests = new Map(), sources = {};
  const signal = AbortSignal.timeout(7000);
  const read = url => {
    if (!requests.has(url)) {
      const key = !url.startsWith(base) ? 'mlbSchedule' : url.includes('/summary?') ? 'espnBoxscore' : 'espnSchedule';
      const stats = sources[key] ??= {requests:0, responses:0, failed:0, maxMs:0};
      stats.requests++;
      const start = performance.now();
      requests.set(url, (async () => {
        try {
          const res = await fetchImpl(url, {signal});
          const data = res.ok ? await res.json() : null;
          if (!data || typeof data !== 'object') return null;
          stats.responses++;
          return data;
        } catch { return null; }
        finally {
          stats.failed = stats.requests - stats.responses;
          stats.maxMs = Math.max(stats.maxMs, Math.round(performance.now()-start));
        }
      })());
    }
    return requests.get(url);
  };
  const jobs = Object.entries(groups).flatMap(([kind, matches]) => matches.map(m => ({kind,m})));
  const queue = [...jobs];
  async function worker() {
    while (queue.length) {
      const job = queue.shift();
      const { kind, m } = job;
      try {
        if (kind === 'soccer' && !m.teamXg) continue;
        if (kind === 'mlb') {
          await Promise.all([m.home,m.away].map(async t => {
            t.workload = await lastMlbGame(t.mlbId, now, read);
            t.daysRest = t.workload ? Math.floor((Date.parse(m.gameDate) - Date.parse(t.workload.date)) / (24 * hour)) : null;
          }));
        } else await loadContext(m,kind,read,now);
      } catch { job.failed = true; }
    }
  }
  await Promise.all(Array.from({length:6},worker));
  const eligible = Object.fromEntries(Object.keys(groups).map(k => [k,[]]));
  const excluded = [];
  const seen = new Map();
  for (const {kind,m} of jobs) {
    const key = kind + '/' + m.id;
    seen.set(key,(seen.get(key) ?? 0) + 1);
  }
  for (const {kind,m,failed} of jobs) {
    const reasons = missingEvidence(m,kind,clock());
    if (seen.get(kind + '/' + m.id) > 1) reasons.push('duplicate_event');
    if (failed) reasons.push('context_error');
    if (reasons.length) { excluded.push({ sport:kind, id:m.id, reasons }); continue; }
    if (kind === 'soccer') {
      m.home.xG = m.teamXg.home.xgFor;
      m.away.xG = m.teamXg.away.xgFor;
    }
    m.evidenceKind = kind;
    m.evidence = {
      sport:kind, eventId:m.id,
      espnLeague:kind==='soccer' ? m.leagueCode : kind==='ncaaf' ? 'college-football' : kind,
      ...(kind==='mlb'?{espnTeamIds:m.espnTeamIds ?? null}:{}),
      espnEventId:kind === 'mlb' ? m.espnEventId ?? null : m.id.split('-').at(-1),
      observedAt:new Date(clock()).toISOString(), oddsFetchedAt:m.oddsFetchedAt,
      weather: m.weather?.source ? { source:m.weather.source, forecastFor:m.weather.forecastFor,
        observedAt:m.weather.observedAt, windMph:m.weather.windMph } : null,
      teams:['home','away'].map(side => {
        const t = m[side];
        const form = t.formEvidence;
        const common = { id:t.espnId ?? t.mlbId, previous:form?.latest.id ?? null,
          hoursBetweenStarts:form?.hoursBetweenStarts ?? null };
        if (kind === 'mlb') return { id:t.mlbId, starter:t.pitcher.id, whip:t.pitcher.whip,
          bullpenWhip:t.bullpenWhip, ops:t.ops, workload:t.workload };
        if (kind === 'soccer') return { ...common, venueGames:form.venueGames, venueWins:form.venueWins,
          ...(m.teamXg.link?{xgSource:m.teamXg.source,xgLink:m.teamXg.link}:{}),
          xg:m.teamXg[side], xgAt:m.teamXg.generatedAt, lineupAt:m.lineups?.observedAt ?? null };
        const injury = m.injuryIntelligence?.[side];
        const availability = { injuriesAt:injury?.observedAt ?? null, reports:injury?.injuredList?.length ?? null };
        if (kind === 'nba') return { ...common, ...availability, rotation:form.rotation.length,
          starterMinutes:form.rotation.filter(p=>p.starter).reduce((n,p)=>n+p.minutes,0) };
        return { ...common, ...availability, ypp:t.ypp, yppAllowed:t.teamStats.yppAllowed,
          turnoverDiff:t.turnoverDiff, statsAt:t.teamStats.observedAt, margin:form?.margin ?? null,
          rankedOpponents:form?.rankedOpponents ?? null, rankedWins:form?.rankedWins ?? null };
      })
    };
    eligible[kind].push(m);
  }
  return { eligible, excluded, sources };
}
