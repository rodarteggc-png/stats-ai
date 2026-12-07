// api/xgFetch.js — Vercel Serverless Function: proxy de UNA petición
// API-Sports por invocación para el batch diario de xG real + córners
// (ver ~/workspace/goals/stats-ai-pro-tipster-platform/hidden_files/
// xg-batch-flujo-2026-12-06.md).
//
// POR QUÉ UN PROXY Y NO LLAMADAS DIRECTAS DESDE EL RUNNER LOCAL: la llave
// API-Sports vive SOLO en Vercel como APISPORTS_KEY (nunca sale de env, nunca
// se copia al runner local). El endpoint hace el fetch con la llave y el
// runner local orquesta, ritma (≥6 s entre llamadas), agrega, persiste y
// pushea el archivo. El split es: Vercel = fetch con llave; local = lógica.
//
// POR QUÉ UNA PETICIÓN POR INVOCACIÓN: Vercel tiene timeout de 60 s y el
// ritmo anti-suspensión es ≥6 s entre requests. Un endpoint que hiciera el
// batch entero (hasta 60 requests) no cabría nunca en una invocación — esa
// fue la causa de muerte de /api/corners (eliminado 2026-12-07). Cada op aquí
// es exactamente 1 request upstream.
//
// AUTENTICACIÓN: requireCronAuth, igual que /api/scan.js (fail-open mientras
// CRON_SECRET no esté configurada; exigida en cuanto exista). LIMITACIÓN
// CONOCIDA: mientras CRON_SECRET no exista, el endpoint es abierto y un
// tercero podría quemar la cuota de fútbol (100/día) llamándolo en bucle.
// Mitigaciones: solo las ops listadas, 1 request upstream por llamada, y el
// guard compartido (≥6 s) por instancia. Cuando Tavo cree CRON_SECRET, el
// runner debe enviar el Bearer (lee process.env.CRON_SECRET si existe).
// No hay otra mitigación sin un secreto compartido, que hoy no existe.
//
// Ops (query ?op=...):
//   status        → getApiSportsStatus (1 req): presupuesto del batch.
//   fixturesByDate&date=YYYY-MM-DD → /v3/fixtures?date=... (1 req).
//   teamFixtures&team={id}&season=2026&last=10 (o from/to) → lista backfill (1 req).
//   stats&fixture={id} → /v3/fixtures/statistics?fixture={id} (1 req).
//   resolveTeam&name=... → /v3/teams?search=... (1 req, cacheado).
//   leagues&season=2026 → /v3/leagues?season=... (1 req, para sembrar el mapa).
//   teamsByLeague&league={id}&season=2026 → /v3/teams?league=... (1 req).
//
// Respuestas recortadas (solo lo que el batch necesita): el runner no recibe
// el JSON crudo del proveedor. Un 429 upstream se devuelve como HTTP 429
// para que el runner pare en seco; una suspensión, como 503 con
// suspended:true. Nunca se registra ni se devuelve el valor de la llave.
import { requireCronAuth } from './_lib/security.js';
import {
  fetchApiSportsRaw,
  getApiSportsStatus,
  resolveApiSportsTeamId,
  extractTeamXgFromFixture,
  extractTeamCornersFromFixture,
} from '../src/services/apiSports.js';

/** Extrae { xg, corners } de UN bloque de equipo de statistics. */
export function extractTeamStatsFromBlock(block) {
  if (!block || typeof block !== 'object') return { teamId: null, teamName: null, xg: null, corners: null };
  const teamId = Number.isInteger(block.team?.id) ? block.team.id : null;
  const teamName = typeof block.team?.name === 'string' ? block.team.name : null;
  const fake = { statistics: [block] };
  const xg = extractTeamXgFromFixture(fake, teamId);
  const corners = extractTeamCornersFromFixture(fake, teamId);
  return {
    teamId,
    teamName,
    xg: typeof xg === 'number' ? xg : null,
    corners: typeof corners === 'number' ? corners : null,
  };
}

/** Recorta un item de /v3/fixtures a lo que el batch necesita. */
export function trimFixtureItem(fx) {
  if (!fx || typeof fx !== 'object') return null;
  const fixtureId = Number.isInteger(fx.fixture?.id) ? fx.fixture.id : null;
  if (fixtureId === null) return null;
  const out = {
    fixtureId,
    date: typeof fx.fixture?.date === 'string' ? fx.fixture.date : null,
    statusShort: typeof fx.fixture?.status?.short === 'string' ? fx.fixture.status.short : null,
    homeTeamId: Number.isInteger(fx.teams?.home?.id) ? fx.teams.home.id : null,
    homeTeamName: typeof fx.teams?.home?.name === 'string' ? fx.teams.home.name : null,
    awayTeamId: Number.isInteger(fx.teams?.away?.id) ? fx.teams.away.id : null,
    awayTeamName: typeof fx.teams?.away?.name === 'string' ? fx.teams.away.name : null,
    leagueId: Number.isInteger(fx.league?.id) ? fx.league.id : null,
    leagueName: typeof fx.league?.name === 'string' ? fx.league.name : null,
  };
  // Defensa: si la lista trajera statistics embebidos (la verificación del
  // 6 dic dice que NO, pero el código de córners los vio alguna vez), se
  // aprovechan y el runner se ahorra la llamada por fixture.
  if (Array.isArray(fx.statistics)) {
    out.stats = fx.statistics
      .map((b) => extractTeamStatsFromBlock(b))
      .filter((s) => s.teamId !== null);
  }
  return out;
}

/** Recorta la respuesta de /v3/fixtures/statistics a [{teamId, xg, corners}]. */
export function trimStatisticsResponse(response) {
  if (!Array.isArray(response)) return [];
  return response
    .map((b) => extractTeamStatsFromBlock(b))
    .filter((s) => s.teamId !== null);
}

/** Recorta /v3/leagues a [{id, name, country, type}]. */
export function trimLeagues(response) {
  if (!Array.isArray(response)) return [];
  return response
    .map((r) => ({
      id: Number.isInteger(r?.league?.id) ? r.league.id : null,
      name: typeof r?.league?.name === 'string' ? r.league.name : null,
      country: typeof r?.country?.name === 'string' ? r.country.name : null,
      type: typeof r?.league?.type === 'string' ? r.league.type : null,
    }))
    .filter((l) => l.id !== null);
}

/** Recorta /v3/teams a [{id, name}]. */
export function trimTeams(response) {
  if (!Array.isArray(response)) return [];
  return response
    .map((r) => ({
      id: Number.isInteger(r?.team?.id) ? r.team.id : null,
      name: typeof r?.team?.name === 'string' ? r.team.name : null,
    }))
    .filter((t) => t.id !== null);
}

function badRequest(res, message) {
  return res.status(400).json({ success: false, error: message });
}

/** Adjunta el conteo y los errores del proveedor (diagnóstico: una lista
 * vacía con errors explica por qué; sin ellos el runner iría a ciegas). */
function upstreamMeta(raw) {
  const errors = raw.data?.errors && typeof raw.data.errors === 'object' ? raw.data.errors : null;
  return {
    results: typeof raw.data?.results === 'number' ? raw.data.results : null,
    errors: errors && Object.keys(errors).length ? errors : null,
  };
}

function upstreamError(res, raw) {
  if (raw.status === 429) {
    return res.status(429).json({ success: false, error: 'rate_limited', upstreamStatus: 429 });
  }
  if (raw.suspended) {
    return res.status(503).json({ success: false, error: 'suspended', suspended: true });
  }
  return res.status(502).json({ success: false, error: raw.error || 'upstream_error', upstreamStatus: raw.status || 0 });
}

export default async function handler(req, res) {
  if (!requireCronAuth(req, res)) return;
  const op = String(req.query?.op || '').trim();
  try {
    if (op === 'status') {
      const status = await getApiSportsStatus();
      return res.status(200).json({ success: true, op, status });
    }

    if (op === 'fixturesByDate') {
      const date = String(req.query?.date || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return badRequest(res, 'date debe ser YYYY-MM-DD');
      const raw = await fetchApiSportsRaw(`/v3/fixtures?date=${date}`);
      if (!raw.ok) return upstreamError(res, raw);
      const fixtures = (Array.isArray(raw.data?.response) ? raw.data.response : [])
        .map((fx) => trimFixtureItem(fx))
        .filter(Boolean);
      return res.status(200).json({ success: true, op, date, count: fixtures.length, fixtures, ...upstreamMeta(raw) });
    }

    if (op === 'teamFixtures') {
      const team = Number(req.query?.team);
      // season OPCIONAL: sin season el proveedor devuelve los últimos
      // partidos sin filtrar por temporada. En Free, season=2026 da
      // error de plan ("solo 2022-2024"); sin season el proveedor
      // decide (si también bloquea, el runner usa la vía de fechas).
      const season = req.query?.season ? Number(req.query.season) : null;
      if (!Number.isInteger(team)) return badRequest(res, 'team debe ser un id entero');
      if (season !== null && !Number.isInteger(season)) return badRequest(res, 'season debe ser un año entero');
      const last = req.query?.last ? Number(req.query.last) : null;
      const from = typeof req.query?.from === 'string' ? req.query.from : null;
      const to = typeof req.query?.to === 'string' ? req.query.to : null;
      let path = `/v3/fixtures?team=${team}`;
      if (season !== null) path += `&season=${season}`;
      if (from && to && /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to)) {
        path += `&from=${from}&to=${to}`;
      } else if (Number.isInteger(last) && last > 0 && last <= 20) {
        path += `&last=${last}`;
      } else {
        path += '&last=10';
      }
      const raw = await fetchApiSportsRaw(path);
      if (!raw.ok) return upstreamError(res, raw);
      const fixtures = (Array.isArray(raw.data?.response) ? raw.data.response : [])
        .map((fx) => trimFixtureItem(fx))
        .filter(Boolean);
      return res.status(200).json({ success: true, op, team, season, count: fixtures.length, fixtures, ...upstreamMeta(raw) });
    }

    if (op === 'stats') {
      const fixture = Number(req.query?.fixture);
      if (!Number.isInteger(fixture)) return badRequest(res, 'fixture debe ser un id entero');
      const raw = await fetchApiSportsRaw(`/v3/fixtures/statistics?fixture=${fixture}`);
      if (!raw.ok) return upstreamError(res, raw);
      const teams = trimStatisticsResponse(raw.data?.response);
      return res.status(200).json({ success: true, op, fixture, teams, ...upstreamMeta(raw) });
    }

    if (op === 'resolveTeam') {
      const name = String(req.query?.name || '').trim();
      if (!name) return badRequest(res, 'name es obligatorio');
      const female = req.query?.female === '1' || req.query?.female === 'true';
      const teamId = await resolveApiSportsTeamId(name, { female });
      return res.status(200).json({ success: true, op, name, teamId, female });
    }

    if (op === 'leagues') {
      const season = Number(req.query?.season || new Date().getFullYear());
      if (!Number.isInteger(season)) return badRequest(res, 'season debe ser un año entero');
      const raw = await fetchApiSportsRaw(`/v3/leagues?season=${season}`);
      if (!raw.ok) return upstreamError(res, raw);
      const leagues = trimLeagues(raw.data?.response);
      return res.status(200).json({ success: true, op, season, count: leagues.length, leagues, ...upstreamMeta(raw) });
    }

    if (op === 'teamsByLeague') {
      const league = Number(req.query?.league);
      const season = Number(req.query?.season || new Date().getFullYear());
      if (!Number.isInteger(league)) return badRequest(res, 'league debe ser un id entero');
      if (!Number.isInteger(season)) return badRequest(res, 'season debe ser un año entero');
      const raw = await fetchApiSportsRaw(`/v3/teams?league=${league}&season=${season}`);
      if (!raw.ok) return upstreamError(res, raw);
      const teams = trimTeams(raw.data?.response);
      return res.status(200).json({ success: true, op, league, season, count: teams.length, teams, ...upstreamMeta(raw) });
    }

    return badRequest(res, `op desconocida: ${op || '(vacía)'}. Ops: status, fixturesByDate, teamFixtures, stats, resolveTeam, leagues, teamsByLeague.`);
  } catch (error) {
    console.error('Error en api/xgFetch:', error);
    return res.status(500).json({ success: false, error: 'Fallo interno en xgFetch.' });
  }
}
