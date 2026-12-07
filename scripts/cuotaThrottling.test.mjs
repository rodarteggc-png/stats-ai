import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { API_SPORTS_MIN_INTERVAL_MS, createProviderGuard } from '../src/services/providerGuard.js';
import { fetchWithRetry } from '../src/services/httpClient.js';
import {
  getApiSportsStatus,
  setApiSportsGuardForTests,
  resetApiSportsGuardForTests,
  resetApiSportsKeyHealth,
  inMemoryUnhealthyApiSportsKeys,
} from '../src/services/apiSports.js';
import { createTicketClient, TICKET_GUARD_MIN_INTERVAL_MS, TICKET_BUDGET_MS } from '../api/_lib/parlayLive.js';
import { formatApiSportsPoolSection } from '../api/webhook.js';

// /cuota pool + throttling (2026-12-06): la llave se suspendió el 10 nov y
// de nuevo el 6 dic por ráfagas sobre el límite de 10 req/min. El ajuste es
// ritmo ≥6 s entre peticiones a API-Sports (guard compartido) y un 429 que
// para la ráfaga en vez de reintentarla. Llave FALSA solo para tests.
const FAKE_KEY = 'test-fake-key-0123456789';
const realFetch = globalThis.fetch;

function jsonRes(data, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    headers: { get: () => null },
    json: async () => data,
  };
}

// Guard con reloj falso: el sleep avanza el reloj, sin esperar de verdad.
function fakeClockGuard(minIntervalMs = 6000) {
  let nowMs = 1_000_000;
  let slept = 0;
  const guard = createProviderGuard({
    now: () => nowMs,
    sleep: async (ms) => { slept += ms; nowMs += ms; },
    minIntervalMs,
  });
  return { guard, slept: () => slept };
}

function statusPayload(current = 5) {
  return {
    response: {
      account: { firstname: 'Test', lastname: 'User', email: 't@test.com' },
      subscription: { plan: 'Free', active: true, end: '2027-01-01' },
      requests: { current, limit_day: 100 },
    },
    errors: {},
  };
}

beforeEach(() => {
  process.env.APISPORTS_KEY = FAKE_KEY;
  delete process.env.APISPORTS_KEYS;
  resetApiSportsKeyHealth();
  resetApiSportsGuardForTests();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.APISPORTS_KEY;
  delete process.env.APISPORTS_KEYS;
  resetApiSportsKeyHealth();
  resetApiSportsGuardForTests();
});

test('throttling: el ritmo mínimo de API-Sports es 6000 ms (límite 10 req/min)', () => {
  assert.equal(API_SPORTS_MIN_INTERVAL_MS, 6000);
});

test('throttling: el guard por defecto impone ≥6 s entre peticiones', async () => {
  const { guard, slept } = fakeClockGuard(); // sin minIntervalMs → default 6000
  await guard.acquire();
  await guard.acquire();
  assert.ok(slept() >= 6000, `la segunda petición espera 6 s (durmió ${slept()} ms)`);
});

test('throttling: fetchWithRetry con retryOn429:false devuelve el 429 sin reintentar', async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return jsonRes({ errors: { rate: 'Rate limit' } }, { ok: false, status: 429 });
  };
  const res = await fetchWithRetry('https://v3.football.api-sports.io/fixtures?date=2026-12-06', {}, { retries: 2, retryOn429: false });
  assert.equal(res.status, 429);
  assert.equal(calls, 1, 'un 429 no se reintenta: parar la ráfaga, no alimentarla');
});

test('throttling: fetchWithRetry por defecto sí reintenta un 429 y luego tiene éxito', async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    if (calls === 1) return jsonRes({ errors: { rate: 'Rate limit' } }, { ok: false, status: 429 });
    return jsonRes({ response: [] });
  };
  const res = await fetchWithRetry('https://v3.football.api-sports.io/fixtures?date=2026-12-06', {}, { retries: 2 });
  assert.equal(res.ok, true);
  assert.equal(calls, 2);
});

test('throttling: un 429 en /status no reintenta y marca la llave no saludable', async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return jsonRes({ errors: { rate: 'Rate limit' } }, { ok: false, status: 429 });
  };
  const status = await getApiSportsStatus();
  assert.equal(calls, 1, 'sin reintento del 429');
  assert.equal(status.success, false);
  assert.equal(status.requestsUsedToday, null);
  assert.equal(status.status, '🔴 ERROR');
  assert.ok(inMemoryUnhealthyApiSportsKeys.has(FAKE_KEY), 'la llave 429 queda marcada no saludable');
});

test('throttling: el guard compartido ritma dos /status seguidos (≥6 s)', async () => {
  const { guard, slept } = fakeClockGuard(6000);
  setApiSportsGuardForTests(guard);
  globalThis.fetch = async () => jsonRes(statusPayload(5));
  const first = await getApiSportsStatus();
  const second = await getApiSportsStatus();
  assert.equal(first.success, true);
  assert.equal(second.success, true);
  assert.equal(second.requestsUsedToday, 5);
  assert.ok(slept() >= 6000, `dos /status seguidos esperan 6 s (durmió ${slept()} ms)`);
});

test('throttling: el cliente de boletos usa el guard compartido por defecto', async () => {
  const { guard, slept } = fakeClockGuard(6000);
  setApiSportsGuardForTests(guard);
  const fetchMock = async (url) => {
    const path = new URL(url).pathname;
    if (path === '/status') return jsonRes({ response: { requests: { current: 4, limit_day: 100 } } });
    return jsonRes({ response: [] });
  };
  // Sin guardMinIntervalMs → guard compartido (6000 ms).
  const client = createTicketClient({ fetchImpl: fetchMock, apiKey: 'test-key' });
  await client.request('/status');
  await client.request('/fixtures', { date: '2026-12-06' });
  assert.ok(slept() >= 6000, `el boleto ritma sus peticiones con el guard compartido (durmió ${slept()} ms)`);
});

test('throttling: el cliente de boletos acepta un guard dedicado explícito', async () => {
  const { guard, slept } = fakeClockGuard(6000);
  setApiSportsGuardForTests(guard);
  const fetchMock = async (url) => {
    const path = new URL(url).pathname;
    if (path === '/status') return jsonRes({ response: { requests: { current: 4, limit_day: 100 } } });
    return jsonRes({ response: [] });
  };
  const client = createTicketClient({ fetchImpl: fetchMock, apiKey: 'test-key', guardMinIntervalMs: 0 });
  await client.request('/status');
  await client.request('/fixtures', { date: '2026-12-06' });
  assert.equal(slept(), 0, 'con guard dedicado de 0 ms el guard compartido no se toca');
});

test('throttling: constantes del cliente de boletos (ritmo 6 s, presupuesto 60 s)', () => {
  assert.equal(TICKET_GUARD_MIN_INTERVAL_MS, 6000);
  assert.equal(TICKET_BUDGET_MS, 60000);
});

test('cuota pool: dos llaves (una sana, una suspendida) se muestran con últimos 4 enmascarados', () => {
  const pool = {
    poolSummary: { totalKeys: 2, healthyKeys: 1, suspendedKeys: 1, totalCapacity: 200, totalRemaining: 95, totalUsed: 5, usagePercentage: '2.5%' },
    keys: [
      { id: 'Llave 1', key: '****a1b2', success: true, suspended: false, status: '🟢 CONECTADA Y OPERATIVA', requestsUsedToday: 5, dailyLimit: 100, remainingToday: 95, plan: 'Free' },
      { id: 'Llave 2', key: '****c3d4', success: false, suspended: true, status: '🔴 SUSPENDIDA', requestsUsedToday: null, dailyLimit: 100, remainingToday: null, error: 'Your account is suspended' },
    ],
  };
  const text = formatApiSportsPoolSection(pool).join('\n');
  assert.match(text, /`2` \(1 sana, 1 suspendida\)/);
  assert.match(text, /`200 req\/día`/);
  assert.match(text, /`5 \/ 200`/);
  assert.match(text, /`95 requests disponibles`/);
  assert.match(text, /Llave 1 \(\*\*\*\*a1b2\)/);
  assert.match(text, /CONECTADA Y OPERATIVA/);
  assert.match(text, /`5 \/ 100` \(quedan 95\)/);
  assert.match(text, /Llave 2 \(\*\*\*\*c3d4\)/);
  assert.match(text, /🔴 SUSPENDIDA/);
  assert.match(text, /`— \/ 100` \(quedan —\)/, 'la suspendida muestra nulls como —, no se oculta');
  assert.doesNotMatch(text, /test-fake-key/, 'nunca aparece el valor de la llave');
});

test('cuota pool: sin llaves configuradas avisa en vez de romper', () => {
  const lines = formatApiSportsPoolSection({ poolSummary: { totalKeys: 0 }, keys: [] });
  assert.deepEqual(lines, ['• *Llaves:* `sin llaves configuradas`']);
});

test('cuota pool: una sola llave sana resume bien el pool', () => {
  const pool = {
    poolSummary: { totalKeys: 1, healthyKeys: 1, suspendedKeys: 0, totalCapacity: 100, totalRemaining: 98, totalUsed: 2, usagePercentage: '2.0%' },
    keys: [
      { id: 'Llave 1', key: '****wxyz', success: true, suspended: false, status: '🟢 CONECTADA Y OPERATIVA', requestsUsedToday: 2, dailyLimit: 100, remainingToday: 98, plan: 'Free' },
    ],
  };
  const text = formatApiSportsPoolSection(pool).join('\n');
  assert.match(text, /`1` \(1 sana, 0 suspendidas\)/);
  assert.match(text, /`2 \/ 100`/);
  assert.match(text, /Llave 1 \(\*\*\*\*wxyz\)/);
});
