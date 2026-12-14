// src/services/apiSports.js
// ADAPTADOR OFICIAL PARA API-SPORTS (api-sports.io)
// Provee cuotas de Pinnacle y Bet365, alineaciones confirmadas y estadísticas de jugadores.
// Cuota: 100 requests / día (reseteo diario a las 00:00 UTC).

import { fetchWithRetry } from './httpClient.js';
import { isTeamMatch, normalizeTeamName } from './history.js';
import { createProviderGuard, API_SPORTS_MIN_INTERVAL_MS } from './providerGuard.js';

// Guard COMPARTIDO de la instancia: serializa TODAS las peticiones a
// API-Sports (Pinnacle, córners, /status, boletos) con ritmo ≥6 s
// (límite 10 req/min). Sin él, el Promise.all de Pinnacle, el loop de
// estadísticas de córners, los /status de /cuota y el cliente de boletos
// disparan ráfagas desde la misma instancia — esa fue la causa probable de
// las suspensiones del 10 nov y del 6 dic. El guard es por instancia (no
// comparte memoria entre invocaciones serverless), pero evita que UNA
// invocación dispare la ráfaga. Ver src/services/providerGuard.js.
let apiSportsGuard = createProviderGuard({ minIntervalMs: API_SPORTS_MIN_INTERVAL_MS });

/** El guard compartido vigente (lo usa también el cliente de boletos). */
export function getApiSportsGuard() {
  return apiSportsGuard;
}

/** Solo para tests: sustituye el guard compartido (p. ej. ritmo 0). */
export function setApiSportsGuardForTests(guard) {
  apiSportsGuard = guard;
}

/** Solo para tests: restaura el guard compartido de producción (≥6 s). */
export function resetApiSportsGuardForTests() {
  apiSportsGuard = createProviderGuard({ minIntervalMs: API_SPORTS_MIN_INTERVAL_MS });
}

// Sin llave en el codigo: solo APISPORTS_KEY en variables de entorno (servidor).
const CACHE_TTL_MS = 3 * 60 * 60 * 1000; // 3 Horas de caché (consumo mínimo: ~2 a 4 req/día)

const memoryCache = new Map();

// Pool de llaves API-Sports (rotación 2026-11-10).
// El plan gratuito da 100 req/día POR LLAVE, y /futuro consume hasta 30 por toque,
// así que una sola llave se satura. Con 2 llaves el tope diario es 200.
// Configuración en Vercel: APISPORTS_KEYS con las llaves separadas por coma
// (ej. "llaveNueva,llaveVieja"); APISPORTS_KEY singular sigue funcionando como respaldo.
// La llave vieja suspendida NO debe entrar al pool hasta confirmar su desbloqueo:
// cada petición con ella fallaría y la mitad del tráfico se perdería.
// Cada invocación usa la siguiente llave sana (round-robin); una llave que responde
// 429 o suspensión se marca no saludable en ESTA instancia y las siguientes
// invocaciones usan la otra. Si todas están marcadas, se usa la primera y el
// llamador degrada y usa el respaldo, igual que con una sola llave.
// Los valores de las llaves nunca se registran en logs ni se devuelven: solo
// se exponen los últimos 4 caracteres enmascarados (ver getApiSportsStatusAll).
export const inMemoryUnhealthyApiSportsKeys = new Set();
let lastApiSportsKeyIndex = -1;

export function getApiSportsKeys() {
  if (typeof process !== 'undefined' && process.env) {
    // APISPORTS_KEYS (plural) tiene precedencia EXCLUSIVA: si existe, la singular
    // se ignora, para que una llave vieja suspendida no contamine el pool.
    const plural = (process.env.APISPORTS_KEYS || '').trim();
    if (plural) {
      return [...new Set(plural.split(/[\n,;]+/).map((k) => k.trim()).filter((k) => k.length > 10))];
    }
    const singular = (process.env.APISPORTS_KEY || process.env.API_SPORTS_KEY || '').trim();
    if (singular) {
      return [...new Set(singular.split(/[\n,;]+/).map((k) => k.trim()).filter((k) => k.length > 10))];
    }
  }
  return [];
}

export function getApiSportsKeyEntry() {
  const keys = getApiSportsKeys();
  if (!keys.length) return { key: '', index: -1 };
  const healthy = keys.map((key, index) => ({ key, index }))
    .filter(({ key }) => !inMemoryUnhealthyApiSportsKeys.has(key));
  const pool = healthy.length ? healthy : keys.map((key, index) => ({ key, index }));
  lastApiSportsKeyIndex = (lastApiSportsKeyIndex + 1) % pool.length;
  return pool[lastApiSportsKeyIndex];
}

export function getApiSportsKey() {
  return getApiSportsKeyEntry().key;
}

export function markApiSportsKeyUnhealthy(key, _reason = '') {
  if (key) inMemoryUnhealthyApiSportsKeys.add(key);
}

export function resetApiSportsKeyHealth() {
  inMemoryUnhealthyApiSportsKeys.clear();
  lastApiSportsKeyIndex = -1;
}

export function getApiSportsPoolState() {
  const keys = getApiSportsKeys();
  const unhealthy = keys.filter((k) => inMemoryUnhealthyApiSportsKeys.has(k)).length;
  return { total: keys.length, healthy: keys.length - unhealthy, unhealthy };
}

/**
 * Consulta el estado de cuenta y consumo de cuota diaria en API-Sports
 * para UNA llave (por defecto, la siguiente del pool). Detecta la suspensión
 * tanto por HTTP como por el cuerpo de errores de la API.
 */
export async function getApiSportsStatus(apiKeyOverride = '') {
  const apiKey = apiKeyOverride || getApiSportsKey();
  if (!apiKey) {
    return { success: false, error: 'APISPORTS_KEY no configurada', requestsUsedToday: null, dailyLimit: 100, remainingToday: null, suspended: false, status: '🔴 ERROR' };
  }
  try {
    // Ritmo ≥6 s (guard compartido): un /status también es una petición al
    // proveedor y cuenta para el límite de 10/min.
    await apiSportsGuard.acquire();
    const res = await fetchWithRetry('https://v3.football.api-sports.io/status', {
      headers: { 'x-apisports-key': apiKey }
    }, { retries: 1, timeoutMs: 5000, retryOn429: false });
    if (!res.ok) {
      // Igual que fetchApiSportsJson: un 429 marca la llave no saludable
      // para que el round-robin la salte en la siguiente invocación.
      if (res.status === 429) markApiSportsKeyUnhealthy(apiKey, 'HTTP 429 en /status');
      throw new Error(`HTTP ${res.status}`);
    }
    const data = await res.json();
    const errorText = Object.values(data.errors || {}).join(' ');
    if (/suspended/i.test(errorText)) {
      return { success: false, error: errorText.slice(0, 180), requestsUsedToday: null, dailyLimit: 100, remainingToday: null, suspended: true, status: '🔴 SUSPENDIDA' };
    }
    return {
      success: true,
      account: data.response?.account?.firstname + ' ' + (data.response?.account?.lastname || ''),
      email: data.response?.account?.email,
      plan: data.response?.subscription?.plan || 'Free',
      active: data.response?.subscription?.active,
      expires: data.response?.subscription?.end,
      requestsUsedToday: data.response?.requests?.current ?? 0,
      dailyLimit: data.response?.requests?.limit_day ?? 100,
      remainingToday: (data.response?.requests?.limit_day ?? 100) - (data.response?.requests?.current ?? 0),
      suspended: false,
      status: '🟢 CONECTADA Y OPERATIVA'
    };
  } catch (err) {
    const suspended = /suspended/i.test(err.message || '');
    return {
      success: false,
      error: err.message,
      requestsUsedToday: null,
      dailyLimit: 100,
      remainingToday: null,
      suspended,
      status: suspended ? '🔴 SUSPENDIDA' : '🔴 ERROR'
    };
  }
}

/**
 * Estado de TODAS las llaves del pool (1 petición /status por llave).
 * Nunca expone valores: solo los últimos 4 caracteres enmascarados.
 */
export async function getApiSportsStatusAll() {
  const keys = getApiSportsKeys();
  const results = [];
  for (let i = 0; i < keys.length; i++) {
    const status = await getApiSportsStatus(keys[i]);
    results.push({
      id: `Llave ${i + 1}`,
      key: `****${keys[i].slice(-4)}`,
      ...status
    });
  }
  const totalCapacity = results.reduce((acc, r) => acc + (r.dailyLimit || 0), 0);
  const totalUsed = results.reduce((acc, r) => acc + (r.requestsUsedToday || 0), 0);
  const totalRemaining = results.reduce((acc, r) => acc + (r.remainingToday || 0), 0);
  return {
    poolSummary: {
      totalKeys: keys.length,
      healthyKeys: results.filter((r) => r.success && !r.suspended).length,
      suspendedKeys: results.filter((r) => r.suspended).length,
      totalCapacity,
      totalRemaining,
      totalUsed,
      usagePercentage: totalCapacity > 0 ? ((totalUsed / totalCapacity) * 100).toFixed(1) + '%' : '0%'
    },
    keys: results
  };
}

/**
 * Descarga y normaliza cuotas de Pinnacle (y Bet365 de respaldo) para todos los partidos del día
 * @param {string} dateStr - Fecha en formato YYYY-MM-DD
 * @returns {Promise<Array>} Lista de partidos con cuotas de Pinnacle / Bet365
 */
export async function fetchApiSportsPinnacleOdds(dateStr = null) {
  const targetDate = dateStr || new Date().toISOString().split('T')[0];
  const cacheKey = `pinnacle_odds_${targetDate}`;
  const now = Date.now();

  // 1. Revisar caché en memoria
  if (memoryCache.has(cacheKey)) {
    const cached = memoryCache.get(cacheKey);
    if (now - cached.timestamp < CACHE_TTL_MS) {
      return cached.data;
    }
  }

  const apiKey = getApiSportsKey();
  if (!apiKey) return [];
  const headers = { 'x-apisports-key': apiKey };

  try {
    console.log(`[API-Sports] Consultando fixtures y cuotas Pinnacle para ${targetDate}...`);

    // Serializado con el guard compartido (≥6 s entre peticiones): el
    // Promise.all original disparaba las 2 llamadas a la vez, y un 429 en
    // cualquiera reintentaba (fetchWithRetry) y alimentaba la suspensión.
    // Con retryOn429: false, un 429 se devuelve sin reintentar y el
    // llamador degrada a ESPN. El caché de 3 h hace que esto corra como
    // máximo 2 requests por scan.
    await apiSportsGuard.acquire();
    const fixturesRes = await fetchWithRetry(`https://v3.football.api-sports.io/fixtures?date=${targetDate}`, { headers }, { retries: 1, timeoutMs: 8000, retryOn429: false }).then(r => (r.ok ? r.json() : { response: [] }));
    await apiSportsGuard.acquire();
    const oddsPinnacleRes = await fetchWithRetry(`https://v3.football.api-sports.io/odds?date=${targetDate}&bookmaker=4`, { headers }, { retries: 1, timeoutMs: 8000, retryOn429: false }).then(r => (r.ok ? r.json() : { response: [] }));

    const fixtureMap = new Map();
    (fixturesRes.response || []).forEach(f => {
      if (f.fixture?.id && f.teams?.home?.name && f.teams?.away?.name) {
        fixtureMap.set(f.fixture.id, {
          commenceTime: f.fixture.date ?? null,
          homeTeam: f.teams.home.name,
          awayTeam: f.teams.away.name,
          league: f.league?.name || 'Fútbol',
          country: f.league?.country || ''
        });
      }
    });

    const parsedEvents = [];
    (oddsPinnacleRes.response || []).forEach(item => {
      const fixInfo = fixtureMap.get(item.fixture?.id);
      if (!fixInfo) return;

      const bookmaker = item.bookmakers?.[0];
      if (!bookmaker) return;

      const mlBet = bookmaker.bets?.find(b => b.name === 'Match Winner');
      const ouBet = bookmaker.bets?.find(b => b.name === 'Goals Over/Under');
      const ahBet = bookmaker.bets?.find(b => b.name === 'Asian Handicap');

      const homeMl = mlBet?.values?.find(v => v.value === 'Home')?.odd;
      const drawMl = mlBet?.values?.find(v => v.value === 'Draw')?.odd;
      const awayMl = mlBet?.values?.find(v => v.value === 'Away')?.odd;

      const over25 = ouBet?.values?.find(v => v.value === 'Over 2.5')?.odd;
      const under25 = ouBet?.values?.find(v => v.value === 'Under 2.5')?.odd;

      const ahHomeMinus15 = ahBet?.values?.find(v => v.value === 'Home -1.5')?.odd;
      const ahAwayPlus15 = ahBet?.values?.find(v => v.value === 'Away +1.5')?.odd;

      parsedEvents.push({
        commenceTime: fixInfo.commenceTime,
        observedAt: new Date(now).toISOString(),
        updatedAt: item.update ?? null,
        homeTeam: fixInfo.homeTeam,
        awayTeam: fixInfo.awayTeam,
        league: fixInfo.league,
        bookmaker: 'Pinnacle',
        isPinnacle: true,
        source: 'api-sports',
        moneyline: {
          home: homeMl ? parseFloat(homeMl) : null,
          away: awayMl ? parseFloat(awayMl) : null,
          draw: drawMl ? parseFloat(drawMl) : null
        },
        spread: {
          homePoint: ahHomeMinus15 || ahAwayPlus15 ? -1.5 : null,
          homeOdds: ahHomeMinus15 ? parseFloat(ahHomeMinus15) : null,
          awayOdds: ahAwayPlus15 ? parseFloat(ahAwayPlus15) : null
        },
        totals: {
          line: over25 || under25 ? 2.5 : null,
          overOdds: over25 ? parseFloat(over25) : null,
          underOdds: under25 ? parseFloat(under25) : null
        }
      });
    });

    if (parsedEvents.length > 0) {
      console.log(`🏛️ [API-Sports] ${parsedEvents.length} partidos sincronizados con cuotas Pinnacle en tiempo real.`);
      memoryCache.set(cacheKey, { data: parsedEvents, timestamp: now });
      return parsedEvents;
    }

    return [];
  } catch (err) {
    console.warn('[API-Sports] Error consultando cuotas Pinnacle:', err.message);
    return [];
  }
}

// ---------------------------------------------------------------------------
// CÓRNERS REALES (2026-11-25) — dato real de API-Sports, NO proyección xG.
// HALLAZGO FASE 1 (JSON real de la API): /v3/teams/statistics NO trae
// córners. Su respuesta completa es: league, team, form, fixtures, goals,
// biggest, clean_sheet, failed_to_score, penalty, lineups, cards. Por eso el
// diseño es con FIXTURES, no con teams/statistics:
// - Fuente real: /v3/fixtures/statistics (por partido, tipo "Corner Kicks")
//   y el arreglo `statistics` embebido en cada objeto de /v3/fixtures.
// - Diseño: GET /v3/fixtures?team={id}&season={season}&last=10 (1 request por
//   equipo) y promediar "Corner Kicks" solo de los partidos con dato válido.
// Estrategia de caché (2 niveles, ambos en memoria por instancia):
// - Resolución de id por nombre (teamIdCache): SIN expiración, los ids de
//   API-Football no cambian. También se cachea el null ("sin coincidencia
//   clara") para no repetir la búsqueda en la misma instancia.
// - Promedio de córners (cornersAvgCache): TTL 24 h (el promedio de
//   temporada cambia lento); cada equipo cuesta como máximo 1 request/día
//   en el camino feliz. También se cachea el null (sin dato) por 24 h.
// Respaldo: si la lista de /v3/fixtures viene SIN arreglo `statistics`
// (el proveedor no lo garantiza en la respuesta de lista), se consultan
// /v3/fixtures/statistics?fixture={id} por partido, hasta 10 partidos
// (peor caso 1 + 10 requests por equipo, igualmente cacheado 24 h).
// Fail-safe total: sin llave, sin id, sin dato o error de red → null, nunca
// throw. La llave nunca se registra ni se devuelve. NO toca Poisson,
// Dixon-Coles, Monte Carlo, candados, Platt ni market_outlier.
// ---------------------------------------------------------------------------

export const CORNERS_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 h
export const CORNERS_LAST_N = 10;

const cornersAvgCache = new Map(); // `corners_{teamId}_{season}` -> { data, timestamp }
const teamIdCache = new Map(); // nombre normalizado -> teamId | null

/** Solo para tests: vacía ambos cachés de córners. */
export function clearCornersCache() {
  cornersAvgCache.clear();
  teamIdCache.clear();
}

// La versión de la API vive en el SUBDOMINIO (v3.football...): las rutas
// NO llevan /v3. Los callers históricos pasaban '/v3/fixtures',
// '/v3/teams', etc., y el host devolvía 404 — esa fue la causa real de
// los nulls de /api/corners desde el 25 nov (y del "search/list fails
// early" del 6 dic): un 404 no consume cuota, por eso /cuota seguía en
// 0/100 tras los probes. Se normaliza aquí para no tocar cada caller.
// (Pinnacle siempre usó las rutas sin /v3 y por eso sí funcionaba.)
function apiSportsUrl(path) {
  const clean = String(path || '').replace(/^\/v3(?=\/)/, '');
  return `https://v3.football.api-sports.io${clean}`;
}

/**
 * GET a API-Football con la llave del pool (round-robin). Devuelve el JSON
 * parseado o null (sin llave, HTTP no-OK o error de red/parseo). Un 429 marca
 * la llave como no saludable para que el pool use la siguiente. Nunca throw.
 */
async function fetchApiSportsJson(path, { retries = 1, timeoutMs = 8000 } = {}) {
  const apiKey = getApiSportsKey();
  if (!apiKey) return null;
  try {
    // Ritmo ≥6 s (guard compartido): este es el camino de córners
    // (resolución de id, lista de fixtures y hasta 10 statistics por
    // equipo). Sin el guard, el loop de respaldo disparaba 10 requests
    // seguidas sin pausa. Un 429 no se reintenta (retryOn429: false):
    // se marca la llave no saludable y se devuelve null.
    await apiSportsGuard.acquire();
    const res = await fetchWithRetry(
      apiSportsUrl(path),
      { headers: { 'x-apisports-key': apiKey } },
      { retries, timeoutMs, retryOn429: false }
    );
    if (!res.ok) {
      if (res.status === 429) markApiSportsKeyUnhealthy(apiKey, `HTTP 429 en ${path}`);
      return null;
    }
    return await res.json().catch(() => null);
  } catch {
    return null;
  }
}

/**
 * Variante de fetchApiSportsJson que devuelve el estado HTTP para que el
 * llamador distinga un 429 (parar en seco) de otros fallos. La usa el
 * endpoint del batch (api/xgFetch.js). Devuelve { ok, status, suspended,
 * error, data }. Nunca throw. Un 429 marca la llave no saludable, igual
 * que fetchApiSportsJson.
 */
export async function fetchApiSportsRaw(path, { retries = 1, timeoutMs = 8000 } = {}) {
  const apiKey = getApiSportsKey();
  if (!apiKey) return { ok: false, status: 0, suspended: false, error: 'APISPORTS_KEY no configurada', data: null };
  try {
    await apiSportsGuard.acquire();
    const res = await fetchWithRetry(
      apiSportsUrl(path),
      { headers: { 'x-apisports-key': apiKey } },
      { retries, timeoutMs, retryOn429: false }
    );
    if (!res.ok) {
      if (res.status === 429) markApiSportsKeyUnhealthy(apiKey, `HTTP 429 en ${path}`);
      return { ok: false, status: res.status, suspended: false, error: `HTTP ${res.status}`, data: null };
    }
    const data = await res.json().catch(() => null);
    const errorText = Object.values(data?.errors || {}).join(' ');
    if (/suspended/i.test(errorText)) {
      return { ok: false, status: 200, suspended: true, error: errorText.slice(0, 180), data: null };
    }
    return { ok: true, status: 200, suspended: false, error: null, data };
  } catch (err) {
    return { ok: false, status: 0, suspended: /suspended/i.test(err?.message || ''), error: String(err?.message || err), data: null };
  }
}

/**
 * Resuelve el id de API-Football de un equipo por nombre.
 * Usa /v3/teams?search={name} (1 request, cacheado por nombre normalizado)
 * y elige el candidato con isTeamMatch (catálogo TEAM_ALIASES, palabras
 * distintivas y guardia femenil/varonil de history.js): primero la
 * coincidencia exacta por nombre normalizado y luego la primera por alias.
 * Si no hay coincidencia clara o no hay llave, devuelve null. Nunca throw.
 */
export async function resolveApiSportsTeamId(teamName, { female = false } = {}) {
  if (!teamName || typeof teamName !== 'string') return null;
  // Rama femenil: se busca "<nombre> W" (convención API-Football: los
  // equipos femeniles llevan sufijo " W": Barcelona W = 1918, Alavés W =
  // 17168). Sin el sufijo, la búsqueda devuelve el varonil y el matcher
  // lo aceptaría (palabra distintiva compartida) — dato del equipo
  // EQUIVOCADO en el batch. Por eso en rama femenil solo vale el match
  // exacto contra "<nombre> W", o un candidato con marca femenil (" W",
  // women, femenil...) que case por alias/palabra distintiva; si no
  // existe, null (sin dato, no dato del varonil).
  const searchName = female ? `${teamName.trim()} W` : teamName.trim();
  const normalized = normalizeTeamName(searchName);
  if (!normalized) return null;
  if (teamIdCache.has(normalized)) return teamIdCache.get(normalized);
  let resolved = null;
  try {
    // La búsqueda del proveedor es sensible a acentos (el almacén no los
    // tiene): 'Atlético Madrid', 'Málaga', 'Alavés' devolvían 0 candidatos
    // y quedaban unmapped (corrida 2026-12-07). Se envía la consulta sin
    // acentos; el match se valida contra el nombre original (el matcher
    // ya normaliza ambos lados). Si no hay match, reintento sin el
    // prefijo de tipo de club: 'FC Badalona' no casa como subcadena de
    // 'Badalona'. Máximo 2 búsquedas por equipo.
    const stripAccents = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const queries = [];
    const q1 = stripAccents(searchName);
    if (q1) queries.push(q1);
    const q2 = q1.replace(/^(fc|cf|cd|ud|sd|ad)\s+/i, '').trim();
    if (q2 && q2 !== q1) queries.push(q2);
    for (const q of queries) {
      const data = await fetchApiSportsJson(`/v3/teams?search=${encodeURIComponent(q)}`);
      const candidates = Array.isArray(data?.response) ? data.response : [];
      const qNorm = normalizeTeamName(q);
      const exact = candidates.find((c) => normalizeTeamName(c?.team?.name) === qNorm);
      if (exact && Number.isInteger(exact?.team?.id)) { resolved = exact.team.id; break; }
      if (female) {
        // Rama femenil: sin exacto, solo vale un candidato que case por
        // alias/palabra distintiva Y que sea equipo femenil (sufijo " W"
        // o marca femenil en su nombre). El varonil nunca vale.
        const femCandidate = candidates.find((c) => {
          const cn = normalizeTeamName(c?.team?.name || '');
          const looksFemale = /\bw\b/.test(cn) || /\b(femenil|femenino|women|wfc|femeni)\b/.test(cn);
          return looksFemale && isTeamMatch(c?.team?.name || '', teamName);
        });
        const femId = femCandidate?.team?.id;
        if (Number.isInteger(femId)) { resolved = femId; break; }
        continue;
      }
      const matched = candidates.find((c) => isTeamMatch(c?.team?.name || '', teamName));
      const id = matched?.team?.id;
      if (Number.isInteger(id)) { resolved = id; break; }
    }
  } catch {
    resolved = null;
  }
  teamIdCache.set(normalized, resolved);
  return resolved;
}

/**
 * Extrae los córners de UN equipo de UN fixture.
 * Devuelve: número (dato válido), null (arreglo presente pero sin dato
 * válido para el equipo) o undefined (el fixture no trae arreglo
 * `statistics` en absoluto — no se puede saber si hay dato).
 * El value puede ser número o null; nunca se promedia el del rival.
 */
export function extractTeamCornersFromFixture(fixture, teamId) {
  const blocks = Array.isArray(fixture?.statistics) ? fixture.statistics : null;
  if (!blocks) return undefined;
  const block = blocks.find((b) => b?.team?.id === teamId);
  if (!block) return null;
  const item = (block.statistics || []).find((s) => s?.type === 'Corner Kicks');
  if (!item) return null;
  const value = typeof item.value === 'number'
    ? item.value
    : (typeof item.value === 'string' ? parseFloat(item.value) : NaN);
  return Number.isFinite(value) ? value : null;
}

/**
 * Extrae el xG de UN equipo de UN fixture (misma forma que
 * extractTeamCornersFromFixture). Tipo literal `expected_goals`
 * (verificado en la guía oficial API-Football, reporte
 * xg-apisports-2026-12-06.md §2.1), valor string → parseFloat.
 * Devuelve: número (dato válido), null (arreglo presente pero sin dato
 * válido para el equipo) o undefined (el fixture no trae arreglo
 * `statistics` en absoluto). La usa el batch diario (y el endpoint
 * api/xgFetch.js). Nunca throw.
 */
export function extractTeamXgFromFixture(fixture, teamId) {
  const blocks = Array.isArray(fixture?.statistics) ? fixture.statistics : null;
  if (!blocks) return undefined;
  const block = blocks.find((b) => b?.team?.id === teamId);
  if (!block) return null;
  const item = (block.statistics || []).find((s) => {
    const t = String(s?.type || '').toLowerCase().replace(/[\s_-]+/g, '');
    return t === 'expectedgoals' || t === 'xg';
  });
  if (!item) return null;
  const value = typeof item.value === 'number'
    ? item.value
    : (typeof item.value === 'string' ? parseFloat(item.value) : NaN);
  return Number.isFinite(value) ? value : null;
}

/**
 * Promedio real de córners por partido de un equipo en una temporada.
 * GET /v3/fixtures?team={teamId}&season={season}&last=10 y promedia
 * "Corner Kicks" solo de los fixtures con valor numérico válido.
 * Devuelve { avg, n, source: 'api-sports' } o null si no hay dato/llave/red.
 * Fail-safe total: cualquier error → null, nunca throw.
 */
export async function fetchTeamCornersAvg(teamId, season = new Date().getFullYear()) {
  if (!Number.isInteger(teamId)) return null;
  const seasonYear = Number.isInteger(season) ? season : new Date().getFullYear();
  const cacheKey = `corners_${teamId}_${seasonYear}`;
  const now = Date.now();
  const cached = cornersAvgCache.get(cacheKey);
  if (cached && now - cached.timestamp < CORNERS_CACHE_TTL_MS) return cached.data;

  let result = null;
  try {
    const data = await fetchApiSportsJson(
      `/v3/fixtures?team=${teamId}&season=${seasonYear}&last=${CORNERS_LAST_N}`
    );
    const fixtures = Array.isArray(data?.response) ? data.response : [];
    const values = [];
    let anyStatisticsArray = false;
    for (const fx of fixtures) {
      const v = extractTeamCornersFromFixture(fx, teamId);
      if (v !== undefined) anyStatisticsArray = true;
      if (typeof v === 'number') values.push(v);
    }
    if (values.length === 0 && fixtures.length > 0 && !anyStatisticsArray) {
      // Respaldo: la lista no trae `statistics` embebidos → 1 request por
      // partido a /v3/fixtures/statistics (hasta 10). Costo acotado y
      // cacheado 24 h igual que el camino feliz.
      for (const fx of fixtures.slice(0, CORNERS_LAST_N)) {
        const fixtureId = fx?.fixture?.id;
        if (!Number.isInteger(fixtureId)) continue;
        const sdata = await fetchApiSportsJson(`/v3/fixtures/statistics?fixture=${fixtureId}`);
        const sresponse = Array.isArray(sdata?.response) ? sdata.response : [];
        const v = extractTeamCornersFromFixture({ statistics: sresponse }, teamId);
        if (typeof v === 'number') values.push(v);
      }
    }
    if (values.length > 0) {
      const avg = values.reduce((a, b) => a + b, 0) / values.length;
      result = { avg: Math.round(avg * 10) / 10, n: values.length, source: 'api-sports' };
    }
  } catch {
    result = null;
  }
  cornersAvgCache.set(cacheKey, { data: result, timestamp: now });
  return result;
}

/**
 * Atajo nombre → id → promedio. Devuelve { avg, n, source } o null.
 * Nunca throw.
 */
export async function fetchTeamCornersByName(teamName, season = new Date().getFullYear()) {
  const teamId = await resolveApiSportsTeamId(teamName);
  if (teamId === null) return null;
  return fetchTeamCornersAvg(teamId, season);
}
