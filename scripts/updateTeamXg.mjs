#!/usr/bin/env node
// scripts/updateTeamXg.mjs — Runner del batch diario de xG real + córners
// (API-Sports). Especificación:
// ~/workspace/goals/stats-ai-pro-tipster-platform/hidden_files/
// xg-batch-flujo-2026-12-06.md §§1.1–1.5.
//
// ARQUITECTURA (split llave/local): la llave API-Sports vive SOLO en Vercel
// como APISPORTS_KEY. Este runner NUNCA la ve: llama al endpoint
// /api/xgFetch (una petición upstream por invocación, con la llave en env)
// y orquesta, ritma (≥6 s entre llamadas), agrega, persiste
// data/team_xg.json y reporta. El push file-scoped lo hace el cron (o el
// operador manual) — el runner solo escribe el archivo.
//
// Pasos (§1.1): 0 presupuesto (status, budget = min(60, remaining − 10)) →
// 1 universo ESPN [09:30 hoy, 09:30 mañana) → 2 mapa de IDs (con resolución
// bajo demanda) → 3 fetch incremental (1 lista date-scoped + 1 statistics
// por fixture NUEVO; backfill 1 lista + hasta 5 statistics por equipo,
// cap 10 equipos/día) → 4 agregación N=5, mín n=3 → 5 persistencia +
// cobertura ≥50% → 7 reporte y log.
//
// Fallos (§1.7): llave suspendida/ausente → skip, exit 0, sin tocar el
// archivo. 429 → parar en seco, exit 1, sin push. ESPN caído → abortar,
// exit 1. Cobertura <50% → no pushear, exit 1. Sin dato → null por campo
// (fallback a tabla / a proyección xG en el scan); nunca se inventa dato.
//
// Uso:
//   node scripts/updateTeamXg.mjs [--base-url URL] [--log PATH]
//     [--out PATH] [--map PATH] [--date YYYY-MM-DD]
//   node scripts/updateTeamXg.mjs --dry-run   (sin llamadas con llave ni
//     escrituras: solo universo ESPN y plan estimado)
//   node scripts/updateTeamXg.mjs --seed [--seed-leagues esp.1,eng.1,...]
//     (siembra el mapa de IDs, una vez por liga; fuera del presupuesto
//     diario del batch)
import { readFileSync, writeFileSync, mkdirSync, appendFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchDailySchedule, SOCCER_COVERAGE_LEAGUES } from '../src/services/sportsApi.js';
import { normalizeTeamName } from '../src/services/history.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..');
export const DEFAULT_BASE_URL = 'https://stats-ai-pi.vercel.app/api/xgFetch';
export const DEFAULT_LOG_PATH = '/home/hatch/workspace/goals/stats-ai-pro-tipster-platform/hidden_files/xg-batch-runs.log';
export const WINDOW_N = 5;
export const MIN_N = 3;
export const DAILY_BUDGET_CAP = 60;
export const DAILY_BUDGET_RESERVE = 10;
export const BACKFILL_CAP_PER_DAY = 10;
export const FINISHED_STATUSES = ['FT', 'AET', 'PEN'];
export const MIN_INTERVAL_MS = 6000;

// Tier 1 para priorizar el backfill (kickoff primero, tier después).
// Códigos ESPN de SOCCER_COVERAGE_LEAGUES.
export const TIER_1_LEAGUE_CODES = new Set([
  'uefa.champions', 'esp.1', 'eng.1', 'ita.1', 'ger.1', 'fra.1',
  'mex.1', 'conmebol.libertadores', 'uefa.europa',
]);

// Ligas a sembrar en el mapa (ESPN code → nombre + país en API-Football
// para el match exacto). Las copas no se siembran: sus equipos vienen de
// sus ligas domésticas (ita.1/ita.2, ned.1/ned.2). Las de selecciones
// quedan fuera en v1 (spec §1.2).
export const SEED_LEAGUES = [
  { code: 'uefa.champions', apiName: 'UEFA Champions League', country: 'World' },
  { code: 'uefa.europa', apiName: 'UEFA Europa League', country: 'World' },
  { code: 'uefa.europa.conf', apiName: 'UEFA Europa Conference League', country: 'World' },
  { code: 'esp.1', apiName: 'La Liga', country: 'Spain' },
  { code: 'eng.1', apiName: 'Premier League', country: 'England' },
  { code: 'ita.1', apiName: 'Serie A', country: 'Italy' },
  { code: 'ita.2', apiName: 'Serie B', country: 'Italy' },
  { code: 'ger.1', apiName: 'Bundesliga', country: 'Germany' },
  { code: 'fra.1', apiName: 'Ligue 1', country: 'France' },
  { code: 'mex.1', apiName: 'Liga MX', country: 'Mexico' },
  { code: 'conmebol.libertadores', apiName: 'Copa Libertadores', country: 'World' },
  { code: 'conmebol.sudamericana', apiName: 'Copa Sudamericana', country: 'World' },
  { code: 'usa.1', apiName: 'Major League Soccer', country: 'USA' },
  { code: 'ksa.1', apiName: 'Saudi Professional League', country: 'Saudi-Arabia' },
  { code: 'por.1', apiName: 'Primeira Liga', country: 'Portugal' },
  { code: 'ned.1', apiName: 'Eredivisie', country: 'Netherlands' },
  { code: 'ned.2', apiName: 'Eerste Divisie', country: 'Netherlands' },
  { code: 'sco.1', apiName: 'Premiership', country: 'Scotland' },
  { code: 'arg.1', apiName: 'Liga Profesional Argentina', country: 'Argentina' },
  { code: 'bra.1', apiName: 'Serie A', country: 'Brazil' },
  { code: 'mex.w.1', apiName: 'Liga MX Femenil', country: 'Mexico' },
  { code: 'usa.nwsl', apiName: 'NWSL', country: 'USA' },
  { code: 'esp.w.1', apiName: 'Primera División Femenina', country: 'Spain' },
  { code: 'eng.w.1', apiName: "Women's Super League", country: 'England' },
  { code: 'uefa.wchampions', apiName: "UEFA Women's Champions League", country: 'World' },
];

export class RateLimitedError extends Error {
  constructor(message = 'rate_limited') { super(message); this.name = 'RateLimitedError'; }
}
export class SuspendedError extends Error {
  constructor(message = 'suspended') { super(message); this.name = 'SuspendedError'; }
}
export class UpstreamError extends Error {
  constructor(message = 'upstream_error') { super(message); this.name = 'UpstreamError'; }
}

// ---------------------------------------------------------------------------
// Funciones puras (testeables)
// ---------------------------------------------------------------------------

/** budget = min(60, remaining − 10) (spec §2.2). */
export function computeBudget(remaining) {
  if (!Number.isFinite(remaining)) return 0;
  return Math.max(0, Math.min(DAILY_BUDGET_CAP, remaining - DAILY_BUDGET_RESERVE));
}

export function isFinishedStatus(short) {
  return FINISHED_STATUSES.includes(String(short || '').toUpperCase());
}

const round2 = (v) => Math.round(v * 100) / 100;
const round1 = (v) => Math.round(v * 10) / 10;

/**
 * Extrae los valores de UN fixture a partir de la respuesta recortada del
 * endpoint (teams: [{teamId, xg, corners}]). La validez es por campo y
 * exige dato finito en AMBOS equipos: si un lado falta, el campo queda
 * null para los dos (spec §1.4). Devuelve null si el fixture no trae a
 * ambos equipos.
 */
export function extractFixtureValues(teams, homeTeamId, awayTeamId) {
  if (!Array.isArray(teams)) return null;
  const home = teams.find((t) => t.teamId === homeTeamId) || null;
  const away = teams.find((t) => t.teamId === awayTeamId) || null;
  if (!home || !away) return null;
  const homeXg = typeof home.xg === 'number' ? home.xg : null;
  const awayXg = typeof away.xg === 'number' ? away.xg : null;
  const homeCorners = typeof home.corners === 'number' ? home.corners : null;
  const awayCorners = typeof away.corners === 'number' ? away.corners : null;
  return {
    homeXg: homeXg !== null && awayXg !== null ? homeXg : null,
    awayXg: homeXg !== null && awayXg !== null ? awayXg : null,
    homeCorners: homeCorners !== null && awayCorners !== null ? homeCorners : null,
    awayCorners: homeCorners !== null && awayCorners !== null ? awayCorners : null,
  };
}

/**
 * Convierte un fixture (lista recortada + valores extraídos) en los dos
 * registros por equipo (perspectiva local y visitante). Un registro con
 * ambos campos null no se guarda (no aporta nada).
 */
export function fixtureToTeamRecords(fixture, values) {
  if (!fixture || !values) return [];
  const base = { fixtureId: fixture.fixtureId, date: fixture.date || null };
  const out = [];
  const homeRec = {
    ...base,
    opponent: fixture.awayTeamName || null,
    xgFor: values.homeXg, xgAgainst: values.awayXg,
    cornersFor: values.homeCorners, cornersAgainst: values.awayCorners,
  };
  const awayRec = {
    ...base,
    opponent: fixture.homeTeamName || null,
    xgFor: values.awayXg, xgAgainst: values.homeXg,
    cornersFor: values.awayCorners, cornersAgainst: values.homeCorners,
  };
  if (homeRec.xgFor !== null || homeRec.cornersFor !== null) out.push({ teamId: fixture.homeTeamId, record: homeRec });
  if (awayRec.xgFor !== null || awayRec.cornersFor !== null) out.push({ teamId: fixture.awayTeamId, record: awayRec });
  return out;
}

/**
 * Agrega los registros de UN equipo: promedios sobre los últimos N=5
 * fixtures válidos POR CAMPO (validez independiente xG/córners, spec
 * §1.4). Mínimo n=3 por campo; si no, null en ese campo. `fixtures` es
 * la unión de ambas ventanas (dedup, fecha desc, tope 10) para persistir.
 */
export function aggregateTeamRecords(records, windowN = WINDOW_N) {
  const sorted = [...(records || [])]
    .filter((r) => r && Number.isInteger(r.fixtureId))
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || (b.fixtureId - a.fixtureId));
  const xgValid = sorted.filter((r) => r.xgFor !== null && r.xgFor !== undefined && r.xgAgainst !== null && r.xgAgainst !== undefined);
  const cornersValid = sorted.filter((r) => r.cornersFor !== null && r.cornersFor !== undefined && r.cornersAgainst !== null && r.cornersAgainst !== undefined);
  const xgWindow = xgValid.slice(0, windowN);
  const cornersWindow = cornersValid.slice(0, windowN);
  const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
  const xgFor = xgWindow.length >= MIN_N ? round2(mean(xgWindow.map((r) => r.xgFor))) : null;
  const xgAgainst = xgWindow.length >= MIN_N ? round2(mean(xgWindow.map((r) => r.xgAgainst))) : null;
  const cornersFor = cornersWindow.length >= MIN_N ? round1(mean(cornersWindow.map((r) => r.cornersFor))) : null;
  const cornersAgainst = cornersWindow.length >= MIN_N ? round1(mean(cornersWindow.map((r) => r.cornersAgainst))) : null;
  const fixtureIds = new Set([...xgWindow, ...cornersWindow].map((r) => r.fixtureId));
  const fixtures = sorted.filter((r) => fixtureIds.has(r.fixtureId)).slice(0, 10);
  return {
    xgFor, xgAgainst, n: xgWindow.length,
    cornersFor, cornersAgainst, nCorners: cornersWindow.length,
    fixtures,
    lastFixtureDate: fixtures.length ? fixtures[0].date : null,
  };
}

/**
 * Universo del batch: equipos distintos con kickoff en [startMs, endMs).
 * Devuelve [{ name, normalized, leagueName, leagueCode, kickoffMs }]
 * ordenados por kickoff. `matches` son los de fetchDailySchedule.
 */
export function buildUniverse(matches, startMs, endMs) {
  const byKey = new Map();
  const leagueCodeByName = new Map(
    SOCCER_COVERAGE_LEAGUES.map((l) => [l.name, l.code]),
  );
  for (const m of matches || []) {
    const kickoffMs = Date.parse(m?.gameDate || '');
    if (!Number.isFinite(kickoffMs) || kickoffMs < startMs || kickoffMs >= endMs) continue;
    if (m?.isCompleted || m?.isPostponed) continue;
    for (const side of [m?.home, m?.away]) {
      const name = side?.name;
      if (!name) continue;
      const normalized = normalizeTeamName(name);
      if (!normalized || byKey.has(normalized)) continue;
      byKey.set(normalized, {
        name,
        normalized,
        leagueName: m?.league || null,
        leagueCode: leagueCodeByName.get(m?.league || '') || null,
        kickoffMs,
      });
    }
  }
  return [...byKey.values()].sort((a, b) => a.kickoffMs - b.kickoffMs);
}

/** Backfill: kickoff antes primero, luego tier 1 antes que tier 2. */
export function prioritizeBackfill(teams) {
  return [...(teams || [])].sort((a, b) => {
    if (a.kickoffMs !== b.kickoffMs) return a.kickoffMs - b.kickoffMs;
    const aTier = TIER_1_LEAGUE_CODES.has(a.leagueCode) ? 0 : 1;
    const bTier = TIER_1_LEAGUE_CODES.has(b.leagueCode) ? 0 : 1;
    return aTier - bTier;
  });
}

/** Match exacto de una liga ESPN contra la lista de /v3/leagues. */
export function matchSeedLeague(seedEntry, leagues) {
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
  const wantName = norm(seedEntry.apiName);
  const wantCountry = norm(seedEntry.country);
  return (leagues || []).find((l) => {
    if (norm(l.name) !== wantName) return false;
    if (wantCountry && norm(l.country) !== wantCountry) return false;
    return true;
  }) || null;
}

// ---------------------------------------------------------------------------
// Cliente del endpoint /api/xgFetch (una petición upstream por llamada)
// ---------------------------------------------------------------------------

export function createXgFetchClient({
  baseUrl = DEFAULT_BASE_URL,
  fetchFn = globalThis.fetch,
  sleepFn = (ms) => new Promise((r) => setTimeout(r, ms)),
  minIntervalMs = MIN_INTERVAL_MS,
  cronSecret = process.env.CRON_SECRET || '',
  timeoutMs = 15000,
} = {}) {
  let lastCallStartMs = 0;
  let requestsUsed = 0;

  async function call(query) {
    const wait = lastCallStartMs ? minIntervalMs - (Date.now() - lastCallStartMs) : 0;
    if (wait > 0) await sleepFn(wait);
    lastCallStartMs = Date.now();
    const headers = {};
    if (cronSecret) headers.Authorization = `Bearer ${cronSecret}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetchFn(`${baseUrl}?${query}`, { headers, signal: controller.signal });
    } catch (err) {
      throw new UpstreamError(`fetch a ${baseUrl} falló: ${err?.message || err}`);
    } finally {
      clearTimeout(timer);
    }
    requestsUsed += 1;
    let body = null;
    try { body = await res.json(); } catch { body = null; }
    if (res.status === 429 || body?.error === 'rate_limited') throw new RateLimitedError();
    if (res.status === 503 && body?.suspended) throw new SuspendedError(String(body?.error || 'suspended'));
    if (!res.ok || !body?.success) throw new UpstreamError(`xgFetch ${query} → HTTP ${res.status}: ${body?.error || 'sin cuerpo'}`);
    return body;
  }

  return {
    get requestsUsed() { return requestsUsed; },
    status: () => call('op=status'),
    fixturesByDate: (date) => call(`op=fixturesByDate&date=${encodeURIComponent(date)}`),
    teamFixtures: (team, season, last = 10) => call(`op=teamFixtures&team=${team}&season=${season}&last=${last}`),
    stats: (fixture) => call(`op=stats&fixture=${fixture}`),
    resolveTeam: (name) => call(`op=resolveTeam&name=${encodeURIComponent(name)}`),
    leagues: (season) => call(`op=leagues&season=${season}`),
    teamsByLeague: (league, season) => call(`op=teamsByLeague&league=${league}&season=${season}`),
  };
}

// ---------------------------------------------------------------------------
// Utilidades de fecha (CDMX) y archivos
// ---------------------------------------------------------------------------

export function cdmxTodayStr(now = new Date()) {
  return now.toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
}

export function addDaysStr(dateStr, days) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function readJsonFile(path, fallback) {
  try {
    if (!existsSync(path)) return fallback;
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonFile(path, obj) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
}

async function checkEspnAlive(fetchFn = globalThis.fetch, todayStr = cdmxTodayStr()) {
  try {
    const espnDate = todayStr.replace(/-/g, '');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetchFn(
      `https://site.api.espn.com/apis/site/v2/sports/soccer/esp.1/scoreboard?dates=${espnDate}`,
      { signal: controller.signal },
    );
    clearTimeout(timer);
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Corrida principal
// ---------------------------------------------------------------------------

export async function runBatch({
  baseUrl = DEFAULT_BASE_URL,
  outPath = join(REPO_ROOT, 'data', 'team_xg.json'),
  mapPath = join(REPO_ROOT, 'data', 'apiSportsTeamIds.json'),
  logPath = DEFAULT_LOG_PATH,
  dateStr = cdmxTodayStr(),
  client = null,
  fetchSchedule = fetchDailySchedule,
  fetchFn = globalThis.fetch,
  writeLog = true,
} = {}) {
  const startedAt = Date.now();
  const season = Number(dateStr.slice(0, 4));
  const log = [];
  const logLine = (msg) => { log.push(msg); console.log(msg); };
  const xgClient = client || createXgFetchClient({ baseUrl, fetchFn });
  let requestsUsed = 0;
  const countReq = () => { requestsUsed = xgClient.requestsUsed; };

  const finish = ({ exitCode, stats, reason }) => {
    const durationMs = Date.now() - startedAt;
    const line = [
      new Date().toISOString(),
      `exit=${exitCode}`,
      reason,
      `req=${stats.requestsUsed}`,
      `universe=${stats.teamsRequested}`,
      `updated=${stats.teamsUpdated}`,
      `withData=${stats.teamsWithData}`,
      `withCorners=${stats.teamsWithCorners}`,
      `backfilled=${stats.teamsBackfilled}`,
      `coverage=${stats.coveragePct}%`,
      `${durationMs}ms`,
    ].join(' | ');
    if (writeLog && logPath) {
      try { appendFileSync(logPath, `${line}\n`, 'utf8'); } catch (e) { console.warn('No se pudo escribir el log del batch:', e.message); }
    }
    return { exitCode, stats: { ...stats, durationMs }, log, reason };
  };

  // Paso 0 — presupuesto.
  let statusBody;
  try {
    statusBody = await xgClient.status();
    countReq();
  } catch (err) {
    if (err instanceof RateLimitedError || err instanceof SuspendedError) {
      return finish({ exitCode: 0, reason: `SKIPPED: llave suspendida/limitada (${err.message})`, stats: emptyStats(0) });
    }
    return finish({ exitCode: 1, reason: `ERROR status: ${err.message}`, stats: emptyStats(0) });
  }
  const st = statusBody?.status || {};
  if (!st.success || st.suspended || st.remainingToday === null || st.remainingToday === undefined) {
    return finish({ exitCode: 0, reason: `SKIPPED: llave suspendida/ausente (${st.error || 'sin remaining'})`, stats: emptyStats(requestsUsed) });
  }
  const budget = computeBudget(st.remainingToday);
  logLine(`[batch] presupuesto: remaining=${st.remainingToday} budget=${budget} (status=1 req)`);
  if (budget < 5) {
    return finish({ exitCode: 0, reason: 'SKIPPED: presupuesto <5, se conserva el archivo de ayer', stats: emptyStats(requestsUsed) });
  }

  // Paso 1 — universo.
  const windowStartMs = Date.parse(`${dateStr}T15:30:00Z`); // 09:30 CDMX
  const windowEndMs = windowStartMs + 24 * 60 * 60 * 1000;
  const espnAlive = await checkEspnAlive(fetchFn, dateStr);
  let schedToday = [];
  let schedYesterday = [];
  try {
    schedToday = await fetchSchedule('futbol', 'hoy_y_manana');
    schedYesterday = await fetchSchedule('futbol', 'ayer');
  } catch (err) {
    return finish({ exitCode: 1, reason: `ERROR ESPN: ${err.message}`, stats: emptyStats(requestsUsed) });
  }
  if (!espnAlive && schedToday.length === 0 && schedYesterday.length === 0) {
    return finish({ exitCode: 1, reason: 'ERROR ESPN caído (sin universo)', stats: emptyStats(requestsUsed) });
  }
  const universe = buildUniverse(schedToday, windowStartMs, windowEndMs);
  logLine(`[batch] universo: ${universe.length} equipos [09:30 ${dateStr}, 09:30 ${addDaysStr(dateStr, 1)})`);
  if (universe.length === 0) {
    return finish({ exitCode: 0, reason: 'OK: universo vacío (sin fútbol en ventana), se conserva el archivo', stats: emptyStats(requestsUsed) });
  }

  // Paso 2 — mapa de IDs.
  const map = readJsonFile(mapPath, {});
  const todayIso = new Date().toISOString().slice(0, 10);
  let mapChanged = false;
  const teamIdByNormalized = new Map();
  for (const u of universe) {
    const entry = map[u.normalized];
    if (entry?.apiFootballId) teamIdByNormalized.set(u.normalized, entry.apiFootballId);
  }
  for (const u of universe) {
    if (teamIdByNormalized.has(u.normalized)) continue;
    const entry = map[u.normalized];
    if (entry?.unmapped && entry.retryAfter && entry.retryAfter > todayIso) continue; // reintento a 30 días
    if (requestsUsed >= budget) { logLine(`[batch] sin presupuesto para resolver ${u.name}`); break; }
    try {
      const res = await xgClient.resolveTeam(u.name);
      countReq();
      if (Number.isInteger(res.teamId)) {
        map[u.normalized] = { apiFootballId: res.teamId, league: u.leagueCode || u.leagueName || null, lastSeen: todayIso };
        teamIdByNormalized.set(u.normalized, res.teamId);
        mapChanged = true;
      } else {
        const retry = addDaysStr(todayIso, 30);
        map[u.normalized] = { apiFootballId: null, unmapped: true, retryAfter: retry, lastSeen: todayIso };
        mapChanged = true;
        logLine(`[batch] sin id para ${u.name} (unmapped, reintento ${retry})`);
      }
    } catch (err) {
      if (err instanceof RateLimitedError || err instanceof SuspendedError) {
        return finish({ exitCode: 1, reason: `STOP 429/suspensión resolviendo ${u.name}`, stats: emptyStats(requestsUsed) });
      }
      logLine(`[batch] resolver ${u.name} falló (${err.message}); queda fuera del batch`);
    }
  }
  if (mapChanged) writeJsonFile(mapPath, map);

  // Estado previo (acumulativo).
  const prevTable = readJsonFile(outPath, null);
  const prevTeams = (prevTable && typeof prevTable.teams === 'object' && prevTable.teams) || {};
  const prevGeneratedAt = prevTable?.generatedAtUtc || null;
  const prevAgeH = prevGeneratedAt ? (Date.now() - Date.parse(prevGeneratedAt)) / 3600000 : Infinity;
  const datesToCheck = prevAgeH > 36 ? [addDaysStr(dateStr, -1), addDaysStr(dateStr, -2)] : [addDaysStr(dateStr, -1)];
  logLine(`[batch] estado previo: ${Object.keys(prevTeams).length} equipos, edad ${Number.isFinite(prevAgeH) ? `${prevAgeH.toFixed(1)}h` : 'sin archivo'}; fechas a revisar: ${datesToCheck.join(', ')}`);

  // Paso 3a — incremental: fixtures nuevos de equipos con historia.
  const newRecordsByTeam = new Map(); // normalized -> record[]
  const fixtureStatsCache = new Map(); // fixtureId -> teams[] (respuesta recortada)
  const addRecord = (normalized, record) => {
    if (!newRecordsByTeam.has(normalized)) newRecordsByTeam.set(normalized, []);
    newRecordsByTeam.get(normalized).push(record);
  };
  const fetchStatsForFixture = async (fixture) => {
    if (fixtureStatsCache.has(fixture.fixtureId)) return fixtureStatsCache.get(fixture.fixtureId);
    const res = await xgClient.stats(fixture.fixtureId);
    countReq();
    const teams = Array.isArray(res.teams) ? res.teams : [];
    fixtureStatsCache.set(fixture.fixtureId, teams);
    return teams;
  };
  const ingestFixture = async (fixture, teamIdsInvolved) => {
    // Si la lista ya trae statistics embebidos, se usan sin gastar requests.
    let teams = null;
    if (Array.isArray(fixture.stats) && fixture.stats.length) {
      teams = fixture.stats;
    } else {
      if (requestsUsed >= budget) return false;
      teams = await fetchStatsForFixture(fixture);
    }
    const values = extractFixtureValues(teams, fixture.homeTeamId, fixture.awayTeamId);
    if (!values) return true;
    for (const { teamId, record } of fixtureToTeamRecords(fixture, values)) {
      if (!teamIdsInvolved.has(teamId)) continue;
      const normalized = [...teamIdByNormalized.entries()].find(([, id]) => id === teamId)?.[0];
      if (normalized) addRecord(normalized, record);
    }
    return true;
  };

  try {
    const teamsWithHistory = universe.filter((u) => {
      const prev = prevTeams[u.normalized];
      return prev && Array.isArray(prev.fixtures) && prev.fixtures.length > 0;
    });
    if (teamsWithHistory.length > 0) {
      const historyIds = new Set(teamsWithHistory.map((u) => teamIdByNormalized.get(u.normalized)).filter(Number.isInteger));
      for (const date of datesToCheck) {
        if (requestsUsed >= budget) break;
        const list = await xgClient.fixturesByDate(date);
        countReq();
        const seenIds = new Set();
        for (const u of teamsWithHistory) {
          const prev = prevTeams[u.normalized];
          for (const fid of (prev.fixtures || []).map((f) => f.fixtureId)) seenIds.add(fid);
        }
        const candidates = (list.fixtures || []).filter((fx) =>
          isFinishedStatus(fx.statusShort)
          && (historyIds.has(fx.homeTeamId) || historyIds.has(fx.awayTeamId))
          && !seenIds.has(fx.fixtureId));
        // Deduplicar por fixtureId (un partido actualiza a los dos equipos).
        const unique = [...new Map(candidates.map((fx) => [fx.fixtureId, fx])).values()];
        logLine(`[batch] incremental ${date}: ${unique.length} fixtures nuevos`);
        for (const fx of unique) {
          if (requestsUsed >= budget) break;
          await ingestFixture(fx, historyIds);
        }
      }
    }

    // Paso 3b — backfill (cap 10 equipos/día, kickoff luego tier).
    const withoutHistory = prioritizeBackfill(universe.filter((u) => {
      const prev = prevTeams[u.normalized];
      return !(prev && Array.isArray(prev.fixtures) && prev.fixtures.length > 0);
    }));
    let backfilled = 0;
    for (const u of withoutHistory.slice(0, BACKFILL_CAP_PER_DAY)) {
      const teamId = teamIdByNormalized.get(u.normalized);
      if (!teamId) continue;
      if (requestsUsed >= budget) { logLine('[batch] sin presupuesto para más backfill'); break; }
      const list = await xgClient.teamFixtures(teamId, season, 10);
      countReq();
      const finished = (list.fixtures || [])
        .filter((fx) => isFinishedStatus(fx.statusShort))
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
      const records = [];
      for (const fx of finished.slice(0, 10)) {
        const agg = aggregateTeamRecords(records, WINDOW_N);
        if (agg.n >= WINDOW_N && agg.nCorners >= WINDOW_N) break;
        if (requestsUsed >= budget && !Array.isArray(fx.stats)) break;
        const ok = await ingestFixtureToRecords(fx, teamId, records);
        if (!ok) break;
      }
      if (records.length > 0) {
        for (const r of records) addRecord(u.normalized, r);
        backfilled += 1;
      }
    }

    async function ingestFixtureToRecords(fx, teamId, records) {
      let teams = null;
      if (Array.isArray(fx.stats) && fx.stats.length) {
        teams = fx.stats;
      } else {
        if (requestsUsed >= budget) return false;
        try {
          teams = await fetchStatsForFixture(fx);
        } catch (err) {
          if (err instanceof RateLimitedError || err instanceof SuspendedError) throw err;
          return true; // otro error: ese fixture queda pendiente, no tumba el equipo
        }
      }
      const values = extractFixtureValues(teams, fx.homeTeamId, fx.awayTeamId);
      if (!values) return true;
      for (const { teamId: tid, record } of fixtureToTeamRecords(fx, values)) {
        if (tid === teamId) records.push(record);
      }
      return true;
    }
  } catch (err) {
    if (err instanceof RateLimitedError || err instanceof SuspendedError) {
      // Parar en seco: persistir lo ya descargado solo si la cobertura lo
      // permite (el paso 5 lo decide); exit 1, sin push.
      logLine(`[batch] STOP: ${err.name} (${err.message}) con ${requestsUsed} req`);
      return finishWithPartial();
    }
    throw err;
  }

  return finishWithPartial();

  function finishWithPartial() {
    // Paso 4 — agregación (acumulativa: lo no-universo se conserva).
    const nextTeams = { ...prevTeams };
    let teamsUpdated = 0;
    let teamsWithData = 0;
    let teamsWithCorners = 0;
    let teamsBackfilled = 0;
    for (const u of universe) {
      const prev = prevTeams[u.normalized];
      const isBackfill = !(prev && Array.isArray(prev.fixtures) && prev.fixtures.length > 0);
      const prevRecords = Array.isArray(prev?.fixtures) ? prev.fixtures : [];
      const merged = mergeRecords(prevRecords, newRecordsByTeam.get(u.normalized) || []);
      const agg = aggregateTeamRecords(merged, WINDOW_N);
      const hadDataBefore = prev && (prev.xgFor !== null || prev.cornersFor !== null);
      const entry = {
        name: u.name,
        apiFootballId: teamIdByNormalized.get(u.normalized) || prev?.apiFootballId || null,
        xgFor: agg.xgFor, xgAgainst: agg.xgAgainst, n: agg.n,
        cornersFor: agg.cornersFor, cornersAgainst: agg.cornersAgainst, nCorners: agg.nCorners,
        fixtures: agg.fixtures,
        lastFixtureDate: agg.lastFixtureDate,
      };
      nextTeams[u.normalized] = entry;
      if (isBackfill && (agg.n >= MIN_N || agg.nCorners >= MIN_N)) teamsBackfilled += 1;
      if (agg.xgFor !== null || agg.cornersFor !== null) {
        if (!hadDataBefore || (newRecordsByTeam.get(u.normalized) || []).length > 0) teamsUpdated += 1;
      }
    }
    for (const t of Object.values(nextTeams)) {
      if (t.xgFor !== null) teamsWithData += 1;
      if (t.cornersFor !== null) teamsWithCorners += 1;
    }
    const teamsRequested = universe.length;
    const coveragePct = teamsRequested > 0 ? Math.round((teamsWithData / teamsRequested) * 100) : 100;
    const stats = {
      teamsRequested, teamsUpdated, teamsWithData, teamsWithCorners,
      teamsBackfilled, requestsUsed, requestsBudget: budget, coveragePct,
    };
    const now = new Date();
    const table = {
      schemaVersion: 1,
      season,
      generatedAt: new Date(now.getTime() - 6 * 3600 * 1000).toISOString().replace('Z', '-06:00'),
      generatedAtUtc: now.toISOString(),
      windowN: WINDOW_N,
      teams: nextTeams,
      stats,
    };
    // Cobertura <50% → NO se escribe el archivo: se conserva el anterior
    // (spec §1.5). Solo se persiste si la cobertura lo permite.
    if (coveragePct < 50 && teamsRequested > 0) {
      logLine(`[batch] agregado: updated=${teamsUpdated} withData=${teamsWithData} withCorners=${teamsWithCorners} backfilled=${teamsBackfilled} cobertura=${coveragePct}% req=${requestsUsed}/${budget} — archivo ANTERIOR conservado`);
      return finish({ exitCode: 1, reason: `NO PUSH: cobertura ${coveragePct}% < 50%`, stats });
    }
    writeJsonFile(outPath, table);
    logLine(`[batch] agregado: updated=${teamsUpdated} withData=${teamsWithData} withCorners=${teamsWithCorners} backfilled=${teamsBackfilled} cobertura=${coveragePct}% req=${requestsUsed}/${budget}`);
    return finish({ exitCode: 0, reason: 'OK: archivo escrito', stats });
  }

  function emptyStats(req) {
    return { teamsRequested: 0, teamsUpdated: 0, teamsWithData: 0, teamsWithCorners: 0, teamsBackfilled: 0, requestsUsed: req, requestsBudget: 0, coveragePct: 0 };
  }
}

/** Fusiona registros previos con los nuevos (dedup por fixtureId, fecha desc). */
export function mergeRecords(prevRecords, newRecords) {
  const byId = new Map();
  for (const r of [...(prevRecords || []), ...(newRecords || [])]) {
    if (r && Number.isInteger(r.fixtureId)) byId.set(r.fixtureId, r);
  }
  return [...byId.values()].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || (b.fixtureId - a.fixtureId));
}

// ---------------------------------------------------------------------------
// Siembra del mapa de IDs (paso manual del build, fuera del presupuesto)
// ---------------------------------------------------------------------------

export async function runSeed({
  baseUrl = DEFAULT_BASE_URL,
  mapPath = join(REPO_ROOT, 'data', 'apiSportsTeamIds.json'),
  client = null,
  fetchFn = globalThis.fetch,
  leaguesFilter = null, // array de códigos ESPN o null = todas
  maxRequests = 40,
} = {}) {
  const xgClient = client || createXgFetchClient({ baseUrl, fetchFn });
  const map = readJsonFile(mapPath, {});
  const todayIso = new Date().toISOString().slice(0, 10);
  const wanted = SEED_LEAGUES.filter((s) => !leaguesFilter || leaguesFilter.includes(s.code));
  const leaguesRes = await xgClient.leagues(new Date().getFullYear());
  const leagues = Array.isArray(leaguesRes.leagues) ? leaguesRes.leagues : [];
  const report = { matched: [], skipped: [], teamsAdded: 0, requestsUsed: 0 };
  for (const seed of wanted) {
    if (xgClient.requestsUsed >= maxRequests) { report.skipped.push({ code: seed.code, reason: 'sin presupuesto de seed' }); continue; }
    const found = matchSeedLeague(seed, leagues);
    if (!found) { report.skipped.push({ code: seed.code, reason: `sin match en /v3/leagues para "${seed.apiName}" (${seed.country})` }); continue; }
    const teamsRes = await xgClient.teamsByLeague(found.id, new Date().getFullYear());
    const teams = Array.isArray(teamsRes.teams) ? teamsRes.teams : [];
    let added = 0;
    for (const t of teams) {
      const key = normalizeTeamName(t.name);
      if (!key || map[key]?.apiFootballId) continue;
      map[key] = { apiFootballId: t.id, league: seed.code, lastSeen: todayIso };
      added += 1;
    }
    report.matched.push({ code: seed.code, leagueId: found.id, apiName: found.name, teams: teams.length, added });
    report.teamsAdded += added;
  }
  report.requestsUsed = xgClient.requestsUsed;
  writeJsonFile(mapPath, map);
  return report;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--seed') out.seed = true;
    else if (a === '--base-url') out.baseUrl = argv[++i];
    else if (a === '--log') out.logPath = argv[++i];
    else if (a === '--out') out.outPath = argv[++i];
    else if (a === '--map') out.mapPath = argv[++i];
    else if (a === '--date') out.dateStr = argv[++i];
    else if (a === '--seed-leagues') out.seedLeagues = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--seed-budget') out.seedBudget = Number(argv[++i]);
    else out._.push(a);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.seed) {
    const report = await runSeed({
      baseUrl: args.baseUrl,
      mapPath: args.mapPath,
      leaguesFilter: args.seedLeagues || null,
      maxRequests: args.seedBudget || 40,
    });
    console.log(JSON.stringify({ op: 'seed', ...report }, null, 2));
    process.exit(0);
  }
  if (args.dryRun) {
    // Sin llamadas con llave ni escrituras: solo universo ESPN y plan.
    const dateStr = args.dateStr || cdmxTodayStr();
    const windowStartMs = Date.parse(`${dateStr}T15:30:00Z`);
    const windowEndMs = windowStartMs + 24 * 60 * 60 * 1000;
    const schedToday = await fetchDailySchedule('futbol', 'hoy_y_manana');
    const universe = buildUniverse(schedToday, windowStartMs, windowEndMs);
    const prevTable = readJsonFile(args.outPath || join(REPO_ROOT, 'data', 'team_xg.json'), null);
    const prevTeams = (prevTable && typeof prevTable.teams === 'object' && prevTable.teams) || {};
    const withHistory = universe.filter((u) => prevTeams[u.normalized]?.fixtures?.length > 0).length;
    const withoutHistory = universe.length - withHistory;
    const estRequests = 1 + Math.min(withoutHistory, BACKFILL_CAP_PER_DAY) * 6 + (withHistory > 0 ? 1 : 0);
    console.log(JSON.stringify({
      op: 'dry-run', date: dateStr, universe: universe.length,
      withHistory, withoutHistory,
      backfillCappedAt: BACKFILL_CAP_PER_DAY,
      estimatedRequests: estRequests,
      budgetCap: DAILY_BUDGET_CAP,
      teams: universe.map((u) => ({ name: u.name, league: u.leagueName, kickoff: new Date(u.kickoffMs).toISOString(), hasHistory: Boolean(prevTeams[u.normalized]?.fixtures?.length) })),
    }, null, 2));
    process.exit(0);
  }
  const result = await runBatch({
    baseUrl: args.baseUrl,
    outPath: args.outPath,
    mapPath: args.mapPath,
    logPath: args.logPath,
    dateStr: args.dateStr,
  });
  console.log(JSON.stringify({ op: 'run', ...result }, null, 2));
  process.exit(result.exitCode);
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((err) => {
    console.error('[batch] ERROR no controlado:', err);
    process.exit(1);
  });
}
