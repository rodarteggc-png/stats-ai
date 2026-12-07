import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import handler, {
  extractTeamStatsFromBlock,
  trimFixtureItem,
  trimStatisticsResponse,
  trimLeagues,
  trimTeams,
} from '../api/xgFetch.js';
import {
  setApiSportsGuardForTests,
  resetApiSportsGuardForTests,
  resetApiSportsKeyHealth,
} from '../src/services/apiSports.js';
import { createProviderGuard } from '../src/services/providerGuard.js';

// Llave FALSA solo para los tests (nunca una llave real).
const FAKE_KEY = 'test-fake-key-0123456789';
const realFetch = globalThis.fetch;

function jsonRes(data, { ok = true, status = 200 } = {}) {
  return { ok, status, headers: { get: () => null }, json: async () => data };
}

function mockRes() {
  const res = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(obj) { this.body = obj; return this; } };
  return res;
}

beforeEach(() => {
  process.env.APISPORTS_KEY = FAKE_KEY;
  delete process.env.APISPORTS_KEYS;
  delete process.env.CRON_SECRET;
  resetApiSportsKeyHealth();
  setApiSportsGuardForTests(createProviderGuard({ minIntervalMs: 0 }));
});

afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.APISPORTS_KEY;
  delete process.env.APISPORTS_KEYS;
  delete process.env.CRON_SECRET;
  resetApiSportsGuardForTests();
});

// --- Trimming ---
test('trimFixtureItem: recorta a lo necesario y conserva stats embebidos', () => {
  const fx = {
    fixture: { id: 123, date: '2026-12-06T20:00:00Z', status: { short: 'FT' } },
    teams: { home: { id: 1001, name: 'Sevilla' }, away: { id: 1002, name: 'Málaga' } },
    league: { id: 140, name: 'La Liga' },
    goals: { home: 2, away: 1 },
    statistics: [
      { team: { id: 1001, name: 'Sevilla' }, statistics: [{ type: 'expected_goals', value: '1.85' }, { type: 'Corner Kicks', value: 6 }] },
      { team: { id: 1002, name: 'Málaga' }, statistics: [{ type: 'expected_goals', value: '0.90' }, { type: 'Corner Kicks', value: 3 }] },
    ],
  };
  const out = trimFixtureItem(fx);
  assert.equal(out.fixtureId, 123);
  assert.equal(out.statusShort, 'FT');
  assert.equal(out.homeTeamName, 'Sevilla');
  assert.equal(out.goals, undefined);
  assert.deepEqual(out.stats, [
    { teamId: 1001, teamName: 'Sevilla', xg: 1.85, corners: 6 },
    { teamId: 1002, teamName: 'Málaga', xg: 0.9, corners: 3 },
  ]);
  assert.equal(trimFixtureItem({ fixture: {} }), null);
  assert.equal(trimFixtureItem(null), null);
});

test('trimStatisticsResponse: 2 bloques → [{teamId, xg, corners}]', () => {
  const response = [
    { team: { id: 1001, name: 'Sevilla' }, statistics: [{ type: 'expected_goals', value: '2.10' }, { type: 'Corner Kicks', value: 7 }] },
    { team: { id: 1002, name: 'Málaga' }, statistics: [{ type: 'expected_goals', value: '0.80' }] },
  ];
  assert.deepEqual(trimStatisticsResponse(response), [
    { teamId: 1001, teamName: 'Sevilla', xg: 2.1, corners: 7 },
    { teamId: 1002, teamName: 'Málaga', xg: 0.8, corners: null },
  ]);
  assert.deepEqual(trimStatisticsResponse(null), []);
});

test('extractTeamStatsFromBlock: bloque sin equipo → teamId null', () => {
  assert.deepEqual(extractTeamStatsFromBlock(null), { teamId: null, teamName: null, xg: null, corners: null });
});

test('trimLeagues / trimTeams recortan y filtran sin id', () => {
  assert.deepEqual(trimLeagues([
    { league: { id: 39, name: 'Premier League', type: 'League' }, country: { name: 'England' } },
    { league: { id: null, name: 'Sin id' }, country: { name: 'X' } },
  ]), [{ id: 39, name: 'Premier League', country: 'England', type: 'League' }]);
  assert.deepEqual(trimTeams([
    { team: { id: 33, name: 'Manchester United' } },
    { team: { id: null, name: 'Sin id' } },
  ]), [{ id: 33, name: 'Manchester United' }]);
});

// --- Handler con fetch mockeado ---
test('handler op=stats: 1 llamada upstream, respuesta recortada', async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return jsonRes({ response: [
      { team: { id: 1001, name: 'Sevilla' }, statistics: [{ type: 'expected_goals', value: '1.85' }, { type: 'Corner Kicks', value: 6 }] },
      { team: { id: 1002, name: 'Málaga' }, statistics: [{ type: 'expected_goals', value: '0.90' }, { type: 'Corner Kicks', value: 3 }] },
    ] });
  };
  const res = mockRes();
  await handler({ query: { op: 'stats', fixture: '123' }, headers: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.success, true);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes('/fixtures/statistics?fixture=123'));
  assert.deepEqual(res.body.teams, [
    { teamId: 1001, teamName: 'Sevilla', xg: 1.85, corners: 6 },
    { teamId: 1002, teamName: 'Málaga', xg: 0.9, corners: 3 },
  ]);
});

test('handler op=status: devuelve el estado sin exponer la llave', async () => {
  globalThis.fetch = async () => jsonRes({
    response: {
      account: { firstname: 'Test', lastname: 'User', email: 't@example.com' },
      subscription: { plan: 'Free', active: true, end: '2027-12-07' },
      requests: { current: 12, limit_day: 100 },
    }, errors: {},
  });
  const res = mockRes();
  await handler({ query: { op: 'status' }, headers: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status.remainingToday, 88);
  assert.equal(JSON.stringify(res.body).includes(FAKE_KEY), false);
});

test('handler: 429 upstream → HTTP 429 (el runner para en seco)', async () => {
  globalThis.fetch = async () => jsonRes({ errors: { rate_limit: 'too many' } }, { ok: false, status: 429 });
  const res = mockRes();
  await handler({ query: { op: 'stats', fixture: '123' }, headers: {} }, res);
  assert.equal(res.statusCode, 429);
  assert.equal(res.body.error, 'rate_limited');
});

test('handler: op desconocida → 400 sin llamar al proveedor', async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return jsonRes({}); };
  const res = mockRes();
  await handler({ query: { op: 'quemarCuota' }, headers: {} }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(calls, 0);
});

test('handler: teamFixtures con last inválido → usa last=10', async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return jsonRes({ response: [] });
  };
  const res = mockRes();
  await handler({ query: { op: 'teamFixtures', team: '1001', season: '2026', last: '999' }, headers: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.ok(calls[0].includes('last=10'));
});

test('handler: teamFixtures sin season → omite &season= (vía Free sin filtro de temporada)', async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return jsonRes({ response: [] });
  };
  const res = mockRes();
  await handler({ query: { op: 'teamFixtures', team: '1001', last: '10' }, headers: {} }, res);
  assert.equal(res.statusCode, 200);
  assert.ok(calls[0].includes('team=1001'));
  assert.ok(!calls[0].includes('season='));
  assert.ok(calls[0].includes('last=10'));
});

test('handler: auth fail-open sin CRON_SECRET; 401 con CRON_SECRET y Bearer incorrecto', async () => {
  globalThis.fetch = async () => jsonRes({ response: [] });
  // Sin CRON_SECRET: pasa.
  let res = mockRes();
  await handler({ query: { op: 'teamFixtures', team: '1001' }, headers: {} }, res);
  assert.equal(res.statusCode, 200);
  // Con CRON_SECRET y Bearer incorrecto: 401.
  process.env.CRON_SECRET = 'secreto-real';
  res = mockRes();
  await handler({ query: { op: 'teamFixtures', team: '1001' }, headers: { authorization: 'Bearer incorrecto' } }, res);
  assert.equal(res.statusCode, 401);
});
