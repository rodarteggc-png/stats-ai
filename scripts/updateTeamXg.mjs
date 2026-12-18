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
// LÍMITES DEL PLAN FREE (verificados con llave real 2026-12-07, gate 2):
// - /fixtures?date= solo acepta [ayer, hoy, mañana] ("Free plans do not
//   have access to this date, try from ..."). Sin fecha no hay historial.
// - /fixtures?team&season= : "Free plans do not have access to this
//   season, try from 2022 to 2024" (la temporada actual está bloqueada).
// - /fixtures?team&last= : "Free plans do not have access to the Last
//   parameter" (el parámetro last está bloqueado, con o sin season).
// - /leagues?season= y /teams?league&season= : mismo bloqueo de temporada.
// - /fixtures/statistics?fixture= : SIN límite de fecha (verificado con un
//   fixture del 2 nov 2026). /teams?search= funciona.
// CONSECUENCIA: no hay backfill masivo posible en Free. El batch es
// ACUMULATIVO: cada día lee las listas de ayer+hoy, guarda los fixtureIds
// de los equipos del universo, trae statistics solo de los NUEVOS y
// engrosa la ventana (últimos 5, mín 3). Sin cobertura para ambos equipos,
// el radar y el motor excluyen el partido. El archivo se escribe
// SIEMPRE (es el estado de acumulación y de dedup); el PUSH lo decide el
// cron por cobertura ≥50% (spec §1.5).
//
// Pasos (§1.1, adaptados a Free): 0 presupuesto (status, budget =
// min(60, remaining − 10)) → 1 universo ESPN [09:30 hoy, 09:30 mañana) →
// 2 mapa de IDs (resolución bajo demanda + construcción desde las listas
// de fixtures) → 3 ingesta acumulativa (listas de ayer+hoy + 1 statistics
// por fixture NUEVO) → 4 agregación N=5, mín n=3 → 5 persistencia
// (siempre; el gate de cobertura vive en el cron) → 7 reporte y log.
//
// Fallos (§1.7): llave suspendida/ausente → skip, exit 0, sin tocar el
// archivo. 429 → parar en seco, exit 1, sin push (lo parcial queda
// persistido para no perderlo). ESPN caído → abortar, exit 1. Sin dato →
// null por campo (fallback a tabla / a proyección xG en el scan); nunca se
// inventa dato.
//
// Uso:
//   node scripts/updateTeamXg.mjs [--base-url URL] [--log PATH]
//     [--out PATH] [--map PATH] [--date YYYY-MM-DD]
//   node scripts/updateTeamXg.mjs --dry-run   (sin llamadas con llave ni
//     escrituras: solo universo ESPN y plan estimado)
import { readFileSync, writeFileSync, mkdirSync, appendFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchDailySchedule, SOCCER_COVERAGE_LEAGUES } from '../src/services/sportsApi.js';
import { teamKey, FEMALE_LEAGUE_CODES } from '../src/services/teamKey.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..');
export const DEFAULT_BASE_URL = 'https://stats-ai-pi.vercel.app/api/xgFetch';
export const DEFAULT_LOG_PATH = '/home/hatch/workspace/goals/stats-ai-pro-tipster-platform/hidden_files/xg-batch-runs.log';
export const WINDOW_N = 5;
export const MIN_N = 3;
export const DAILY_BUDGET_CAP = 60;
export const DAILY_BUDGET_RESERVE = 10;
export const BACKFILL_CAP_PER_DAY = 10; // tope estimado de statistics nuevos por corrida (dry-run); el presupuesto manda en la corrida real
export const FINISHED_STATUSES = ['FT', 'AET', 'PEN'];
export const MIN_INTERVAL_MS = 6000;

// Tier 1 para priorizar el backfill (kickoff primero, tier después).
// Códigos ESPN de SOCCER_COVERAGE_LEAGUES.
export const TIER_1_LEAGUE_CODES = new Set([
  'uefa.champions', 'esp.1', 'eng.1', 'ita.1', 'ger.1', 'fra.1',
  'mex.1', 'conmebol.libertadores', 'uefa.europa',
]);

// Ligas femeniles: sus equipos se resuelven con sufijo " W" (convención
// API-Football). Sin él, la búsqueda devuelve el varonil — dato del
// equipo equivocado. Códigos ESPN de SOCCER_COVERAGE_LEAGUES.
export { FEMALE_LEAGUE_CODES };

// Equivalencias verificadas en la misma pareja y horario de ESPN y API-Football.
// No resolver por coincidencias parciales (filiales, homónimos y categorías).
const aliases = new Map([
  [47, 'tottenham hotspur'], [217, 'braga'], [2945,'al hazem'],
  [2933,'al qadsiah'], [2929,'al ahli'],
]);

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
  if (!home || !away || homeTeamId===awayTeamId ||
      teams.filter(t=>t.teamId===homeTeamId || t.teamId===awayTeamId).length!==2) return null;
  const homeXg = Number.isFinite(home.xg) && home.xg >= 0 ? home.xg : null;
  const awayXg = Number.isFinite(away.xg) && away.xg >= 0 ? away.xg : null;
  const homeCorners = Number.isInteger(home.corners) && home.corners >= 0 ? home.corners : null;
  const awayCorners = Number.isInteger(away.corners) && away.corners >= 0 ? away.corners : null;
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
      const normalized = teamKey(name, m.league);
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
    stats: (fixture) => call(`op=stats&fixture=${fixture}`),
    resolveTeam: (name, female = false) => call(`op=resolveTeam&name=${encodeURIComponent(name)}${female ? '&female=1' : ''}`),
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

export function partialPairs(teams,now) {
  const grouped=new Map();
  for (const [key,t] of Object.entries(teams)) for (const record of t.fixtures??[]) {
    const r=record,age=now-Date.parse(r.observedAt);
    if (r.provider!=='api-sports' || r.xgFor!==null || r.xgAgainst!==null || r.xgCheckedAt ||
        !Number.isInteger(r.fixtureId) || !Number.isInteger(r.teamId) || r.teamId!==t.apiFootballId ||
        !(Date.parse(r.date)<Date.parse(r.observedAt) && age>=12*3600000 && age<=96*3600000)) continue;
    if (!grouped.has(r.fixtureId)) grouped.set(r.fixtureId,[]);
    grouped.get(r.fixtureId).push({key,record});
  }
  return [...grouped.values()].filter(pair=>{
    if (pair.length!==2) return false;
    const [a,b]=pair.map(t=>t.record);
    return a.teamId!==b.teamId && a.teamId===b.opponentId && a.opponentId===b.teamId &&
      a.leagueId===b.leagueId && a.date===b.date && a.cornersFor===b.cornersAgainst && b.cornersFor===a.cornersAgainst;
  });
}

export function completePair(pair,res,checkedAt) {
  const [a,b]=pair.map(t=>t.record);
  if (res.fixture!==a.fixtureId || res.teams?.length!==2) return null;
  const v=extractFixtureValues(res.teams,a.teamId,b.teamId);
  if (!v || v.homeCorners!==a.cornersFor || v.awayCorners!==b.cornersFor) return null;
  return [a,b].map((r,i)=>({...r,xgCheckedAt:checkedAt,
    xgFor:i?v.awayXg:v.homeXg,xgAgainst:i?v.homeXg:v.awayXg,
    xgObservedAt:v.homeXg===null?null:checkedAt}));
}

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
  // En un clon efímero, outPath guarda el progreso y publishPath solo la tabla apta.
  publishPath = null,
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
  const missingBoards = (schedToday.missingBoards?.length ?? 0) + (schedYesterday.missingBoards?.length ?? 0);
  const universe = buildUniverse(schedToday, windowStartMs, windowEndMs);
  logLine(`[batch] universo: ${universe.length} equipos [09:30 ${dateStr}, 09:30 ${addDaysStr(dateStr, 1)})`);
  // También recoger los partidos terminados aunque los equipos descansen hoy.
  // La cobertura de publicación sigue midiendo solo la próxima jornada.
  const finished = [...schedYesterday, ...schedToday].filter(m => m.isCompleted && !m.isPostponed &&
    m.home?.name && m.away?.name && Date.parse(m.gameDate) < startedAt);
  const tracked = new Map(universe.map(u => [u.normalized,u]));
  if (universe.length === 0 && !finished.length) {
    return finish({ exitCode: 0, reason: 'OK: universo vacío (sin fútbol en ventana), se conserva el archivo', stats: emptyStats(requestsUsed) });
  }

  // Paso 2 — mapa de IDs.
  const checkpoint = Boolean(publishPath);
  const map = checkpoint ? {} : readJsonFile(mapPath, {});
  const todayIso = new Date().toISOString().slice(0, 10);
  let mapChanged = false;
  const teamIdByNormalized = new Map();
  for (const u of universe) {
    const entry = map[u.normalized];
    if (entry?.apiFootballId) teamIdByNormalized.set(u.normalized, entry.apiFootballId);
  }
  for (const u of universe) {
    if (checkpoint || teamIdByNormalized.has(u.normalized)) continue;
    const entry = map[u.normalized];
    if (entry?.unmapped && entry.retryAfter && entry.retryAfter > todayIso) continue; // reintento a 7 días
    if (requestsUsed >= budget - 3) { logLine(`[batch] sin presupuesto para resolver ${u.name}`); break; }
    try {
      const female = u.normalized.startsWith('w:');
      const res = await xgClient.resolveTeam(u.name, female);
      countReq();
      if (Number.isInteger(res.teamId)) {
        map[u.normalized] = { apiFootballId: res.teamId, league: u.leagueCode || u.leagueName || null, lastSeen: todayIso };
        teamIdByNormalized.set(u.normalized, res.teamId);
        mapChanged = true;
      } else {
        const retry = addDaysStr(todayIso, 7);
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
  if (checkpoint && existsSync(outPath) && (!prevTable?.teams || prevTable.schemaVersion !== 1)) {
    throw new Error('Historial xG inválido. No se sobrescribe.');
  }
  const prevTeams = (prevTable && typeof prevTable.teams === 'object' && prevTable.teams) || {};
  const prevGeneratedAt = prevTable?.generatedAtUtc || null;
  const prevAgeH = prevGeneratedAt ? (Date.now() - Date.parse(prevGeneratedAt)) / 3600000 : Infinity;
  // Ventana Free: [ayer, hoy, mañana]. Ayer+hoy es lo máximo útil (las
  // listas de hoy traen lo ya terminado del día). Fechas más viejas dan
  // error de plan; si el archivo tiene >36h, ese hueco NO se puede
  // recuperar en Free (se registra y se sigue acumulando).
  const datesToCheck = [addDaysStr(dateStr, -1), dateStr];
  if (prevAgeH > 36) logLine(`[batch] AVISO: archivo con ${prevAgeH.toFixed(1)}h (>36h); el hueco previo no es recuperable en Free (ventana [ayer, hoy])`);
  logLine(`[batch] estado previo: ${Object.keys(prevTeams).length} equipos, edad ${Number.isFinite(prevAgeH) ? `${prevAgeH.toFixed(1)}h` : 'sin archivo'}; fechas a revisar: ${datesToCheck.join(', ')}`);

  // Paso 3a — incremental: fixtures nuevos de equipos con historia.
  const newRecordsByTeam = new Map(); // normalized -> record[]
  let completedLists = 0, missingStats = 0, statsErrors = 0;
  const followup={checked:0,recovered:0,failed:0};
  const observedAt = new Map();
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
    observedAt.set(fixture.fixtureId, res.observedAt ?? new Date().toISOString());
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
    if (!values || (values.homeXg === null && values.homeCorners === null)) { missingStats++; return true; }
    for (const { teamId, record } of fixtureToTeamRecords(fixture, values)) {
      if (!teamIdsInvolved.has(teamId)) continue;
      const normalized = [...teamIdByNormalized.entries()].find(([, id]) => id === teamId)?.[0];
      if (normalized) addRecord(normalized, { ...record, provider:'api-sports', teamId,
        opponentId:teamId === fixture.homeTeamId ? fixture.awayTeamId : fixture.homeTeamId,
        leagueId:fixture.leagueId ?? null, observedAt:observedAt.get(fixture.fixtureId) ?? new Date().toISOString() });
    }
    return true;
  };

  try {
    // Paso 3 — ingesta ACUMULATIVA: las listas de ayer+hoy son la única
    // fuente de fixtureIds en Free (la ventana del plan es [ayer, mañana];
    // fechas más viejas devuelven error de plan). Cada fixture terminado
    // de un equipo del universo aporta 1 statistics; la ventana (últimos
    // 5, mín 3) se engrosa día a día. El mapa de IDs se construye gratis
    // desde estas mismas listas (id + nombre por equipo).
    const universeIds = new Set(universe.map((u) => teamIdByNormalized.get(u.normalized)).filter(Number.isInteger));
    const seenIds = new Set();

    // Prioridad si el presupuesto aprieta: kickoff antes, tier 1 antes.
    const priorityRank = new Map(prioritizeBackfill(universe).map((u, i) => [u.normalized, i]));
    const rankOfFixture = (fx) => {
      const ranks = [];
      for (const [normalized, id] of teamIdByNormalized.entries()) {
        if ((fx.homeTeamId === id || fx.awayTeamId === id) && priorityRank.has(normalized)) ranks.push(priorityRank.get(normalized));
      }
      return ranks.length ? Math.min(...ranks) : Infinity;
    };
    for (const date of datesToCheck) {
      if (requestsUsed >= budget) { logLine('[batch] sin presupuesto para más listas'); break; }
      let list;
      try {
        list = await xgClient.fixturesByDate(date);
      } catch (err) {
        if (err instanceof RateLimitedError || err instanceof SuspendedError) throw err;
        logLine(`[batch] lista ${date} falló (${err.message}); se salta`);
        continue;
      }
      countReq();
      // Mapa gratis desde la lista: id + nombre de cada equipo visto.
      if (!Array.isArray(list?.fixtures)) continue;
      completedLists++;
      let mapDirty = false;
      for (const fx of checkpoint ? [] : list.fixtures) {
        for (const [teamId, teamName] of [[fx.homeTeamId, fx.homeTeamName], [fx.awayTeamId, fx.awayTeamName]]) {
          if (!Number.isInteger(teamId) || !teamName) continue;
          const key = teamKey(teamName, fx.leagueName);
          if (!key || map[key]?.apiFootballId) continue;
          map[key] = { apiFootballId: teamId, league: null, lastSeen: todayIso };
          mapDirty = true;
        }
      }
      if (mapDirty) writeJsonFile(mapPath, map);
      // Exigir la misma pareja, orientación y hora de inicio en las dos fuentes.
      // Una coincidencia de nombre aislada no es evidencia de identidad.
      const confirmedIds = new Set();
      for (const fx of list.fixtures || []) {
        if (!isFinishedStatus(fx.statusShort) || !Number.isInteger(fx.fixtureId) ||
            !Number.isInteger(fx.homeTeamId) || !Number.isInteger(fx.awayTeamId) ||
            fx.homeTeamId === fx.awayTeamId) continue;
        const pairs = finished.filter(m => Date.parse(m.gameDate) === Date.parse(fx.date) &&
          ['home','away'].every(side => {
            const key = teamKey(m[side].name, m.league);
            const id = fx[side+'TeamId'];
            const mapped = teamIdByNormalized.get(key) ?? map[key]?.apiFootballId;
            const actual = teamKey(fx[side+'TeamName'], fx.leagueName);
            if (checkpoint) return key && (!mapped || mapped === id) &&
              (key === actual || aliases.get(id) === key);
            return key && (mapped ? mapped === id : key === actual);
          }));
        if (pairs.length !== 1) continue;
        if (checkpoint && ['home','away'].some(side => {
          const previous = prevTeams[teamKey(pairs[0][side].name,pairs[0].league)]?.apiFootballId;
          return previous && previous !== fx[side+'TeamId'];
        })) continue;
        for (const side of ['home','away']) {
          const name = pairs[0][side].name;
          const normalized = teamKey(name, pairs[0].league);
          const id = fx[side+'TeamId'];
          if (prevTeams[normalized]?.apiFootballId && prevTeams[normalized].apiFootballId !== id) continue;
          if (!tracked.has(normalized)) tracked.set(normalized,{name,normalized});
          teamIdByNormalized.set(normalized,id);
          confirmedIds.add(fx.fixtureId);
        }
      }
      const candidates = (list.fixtures || [])
        .filter((fx) => isFinishedStatus(fx.statusShort)
          && (confirmedIds.has(fx.fixtureId) || universeIds.has(fx.homeTeamId) || universeIds.has(fx.awayTeamId))
          && Number.isInteger(fx.fixtureId) && Date.parse(fx.date) < startedAt
          && !seenIds.has(fx.fixtureId)
          && [...teamIdByNormalized].some(([key,id]) => (id === fx.homeTeamId || id === fx.awayTeamId)
            && !(prevTeams[key]?.fixtures || []).some(f=>f.fixtureId === fx.fixtureId)));
      const unique = [...new Map(candidates.map((fx) => [fx.fixtureId, fx])).values()]
        .sort((a, b) => rankOfFixture(a) - rankOfFixture(b) || String(b.date || '').localeCompare(String(a.date || '')));
      logLine(`[batch] ingesta ${date}: ${unique.length} fixtures nuevos de equipos del universo`);
      for (const fx of unique) {
        if (requestsUsed >= budget) { logLine('[batch] sin presupuesto para más statistics'); break; }
        try {
          await ingestFixture(fx, confirmedIds.has(fx.fixtureId) ? new Set(teamIdByNormalized.values()) : universeIds);
          seenIds.add(fx.fixtureId);
        } catch (err) {
          if (err instanceof RateLimitedError || err instanceof SuspendedError) throw err;
          statsErrors++;
          logLine(`[batch] stats ${fx.fixtureId} falló (${err.message}); queda pendiente`);
        }
      }
    }
    // Tras la ingesta principal, una segunda consulta por partido con córners
    // y sin xG. Dos fichas recíprocas del historial acreditan los participantes.
    if (checkpoint) {
      for (const pair of partialPairs(prevTeams,startedAt)) {
        if (xgClient.requestsUsed>=budget || followup.checked>=6 || Date.now()-startedAt>270000) break;
        const id=pair[0].record.fixtureId;
        if (seenIds.has(id)) continue;
        followup.checked++;
        try {
          const res=await xgClient.stats(id);
          const checkedAt=new Date().toISOString();
          const updates=completePair(pair,res,checkedAt);
          if (!updates) { followup.failed++; continue; }
          if (updates[0].xgFor!==null) followup.recovered++;
          for (const [i,{key}] of pair.entries()) {
            if (!tracked.has(key)) tracked.set(key,{normalized:key,name:prevTeams[key].name});
            addRecord(key,updates[i]);
          }
        } catch (err) {
          if (err instanceof RateLimitedError || err instanceof SuspendedError) throw err;
          followup.failed++;
        } finally { countReq(); }
      }
    }
  } catch (err) {
    if (err instanceof RateLimitedError || err instanceof SuspendedError) {
      // Parar en seco: lo parcial se persiste (finishWithPartial) para no
      // perderlo; exit 1 → el cron no pushea.
      logLine(`[batch] STOP: ${err.name} (${err.message}) con ${requestsUsed} req`);
      return finishWithPartial({ exitCode: 1, stopNote: `STOP ${err.name}` });
    }
    throw err;
  }

  return finishWithPartial();

  function finishWithPartial({ exitCode = 0, stopNote = '' } = {}) {
    // Paso 4 — agregación (acumulativa: lo no-universo se conserva).
    const nextTeams = { ...prevTeams };
    let teamsUpdated = 0;
    let teamsWithData = 0;
    let teamsWithCorners = 0;
    let teamsBackfilled = 0;
    for (const u of tracked.values()) {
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
    // El denominador solo incluye la jornada actual. El histórico sigue en nextTeams.
    for (const {normalized} of universe) {
      const t = nextTeams[normalized];
      if (Number.isFinite(t.xgFor) && t.xgFor > 0) teamsWithData += 1;
      if (t.cornersFor !== null) teamsWithCorners += 1;
    }
    const teamsRequested = universe.length;
    const coveragePct = teamsRequested > 0 ? Math.round((teamsWithData / teamsRequested) * 100) : null;
    const pushRecommended = teamsRequested > 0 && teamsWithData * 2 >= teamsRequested &&
      (!checkpoint || (exitCode === 0 && !missingBoards && !statsErrors && completedLists === datesToCheck.length));
    const stats = {
      followup, completedLists, missingStats, missingBoards, statsErrors, teamsRequested, trackedTeams:tracked.size, teamsUpdated, teamsWithData, teamsWithCorners,
      teamsBackfilled, requestsUsed, requestsBudget: budget, coveragePct, pushRecommended,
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
    if (checkpoint) {
      table.collectionDate = dateStr;
      table.provider = 'api-sports';
      // Guardar únicamente evidencia observada, nunca equipos vacíos futuros.
      for (const [key,team] of Object.entries(table.teams)) if (!team.fixtures?.length) delete table.teams[key];
      if (completedLists < datesToCheck.length || statsErrors) exitCode = 1;
      if (missingBoards) logLine('::warning::Calendario parcial. Se conserva la tabla operativa.');
    }
    writeJsonFile(outPath, table);
    if (checkpoint && pushRecommended) writeJsonFile(publishPath, table);
    logLine(`[batch] agregado: updated=${teamsUpdated} withData=${teamsWithData} withCorners=${teamsWithCorners} backfilled=${teamsBackfilled} cobertura=${coveragePct}% req=${requestsUsed}/${budget} push=${pushRecommended ? 'SÍ' : 'NO (acumulando)'}`);
    return finish({ exitCode, reason: `OK: archivo escrito (cobertura ${coveragePct}%, push ${pushRecommended ? 'recomendado' : 'no recomendado'})${stopNote ? ` — ${stopNote}` : ''}`, stats });
  }

  function emptyStats(req) {
    return { teamsRequested: 0, teamsUpdated: 0, teamsWithData: 0, teamsWithCorners: 0, teamsBackfilled: 0, requestsUsed: req, requestsBudget: 0, coveragePct: 0, pushRecommended: false };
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
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--daily') out.daily = true;
    else if (a === '--dry-run') out.dryRun = true;
    else if (a === '--base-url') out.baseUrl = argv[++i];
    else if (a === '--log') out.logPath = argv[++i];
    else if (a === '--out') out.outPath = argv[++i];
    else if (a === '--map') out.mapPath = argv[++i];
    else if (a === '--date') out.dateStr = argv[++i];
    else out._.push(a);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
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
    // 1 status + 2 listas (ayer+hoy) + hasta 10 statistics de fixtures nuevos.
    const estRequests = 1 + 2 + Math.min(BACKFILL_CAP_PER_DAY, universe.length);
    console.log(JSON.stringify({
      op: 'dry-run', date: dateStr, universe: universe.length,
      withHistory, withoutHistory,
      coldStart: 'Acumulación incremental. Sin tres observaciones de xG por equipo y lote vigente, el partido queda excluido.',
      estimatedRequests: estRequests,
      budgetCap: DAILY_BUDGET_CAP,
      teams: universe.map((u) => ({ name: u.name, league: u.leagueName, kickoff: new Date(u.kickoffMs).toISOString(), hasHistory: Boolean(prevTeams[u.normalized]?.fixtures?.length) })),
    }, null, 2));
    process.exit(0);
  }
  if (args.daily) {
    args.outPath = join(REPO_ROOT, 'data', 'team_xg_history.json');
    args.publishPath = join(REPO_ROOT, 'data', 'team_xg.json');
    const today = cdmxTodayStr();
    if (readJsonFile(args.outPath, null)?.collectionDate === today ||
        Date.now() < Date.parse(today+'T14:00:00Z')) {
      console.log('xG diario ya registrado o pendiente de las 08:00 CDMX');
      return;
    }
  }
  const result = await runBatch({
    publishPath: args.publishPath,
    writeLog: !args.daily,
    baseUrl: args.baseUrl,
    outPath: args.outPath,
    mapPath: args.mapPath,
    logPath: args.logPath,
    dateStr: args.dateStr,
  });
  console.log(JSON.stringify({ op: 'run', ...result }, null, 2));
  // Si no hay cupo o cartelera, evitar repetir consultas cada 15 minutos.
  if (args.daily && !result.stats.requestsBudget) {
    const old = readJsonFile(args.outPath, null);
    if (!old && existsSync(args.outPath)) throw new Error('Historial xG ilegible');
    writeJsonFile(args.outPath, {...(old ?? {schemaVersion:1,teams:{}}),
      collectionDate:cdmxTodayStr(), lastAttempt:{at:new Date().toISOString(),status:result.exitCode?'error':'skipped'}});
  }
  process.exit(result.exitCode);
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((err) => {
    console.error('[batch] ERROR no controlado:', err);
    process.exit(1);
  });
}
