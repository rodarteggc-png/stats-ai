import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  computeBudget,
  isFinishedStatus,
  extractFixtureValues,
  fixtureToTeamRecords,
  aggregateTeamRecords,
  mergeRecords,
  buildUniverse,
  prioritizeBackfill,
  runBatch,
  RateLimitedError,
} from './updateTeamXg.mjs';
import {
  extractTeamXgFromFixture,
} from '../src/services/apiSports.js';
import {
  isValidTeamXgTable,
  getTeamXg,
  getTeamCorners,
  isTeamXgStale,
  fuseTeamXgIntoMatches,
} from '../src/services/teamXgTable.js';

// --- Presupuesto (§2.2) ---
test('presupuesto: min(60, remaining − 10)', () => {
  assert.equal(computeBudget(100), 60);
  assert.equal(computeBudget(70), 60);
  assert.equal(computeBudget(65), 55);
  assert.equal(computeBudget(15), 5);
  assert.equal(computeBudget(10), 0);
  assert.equal(computeBudget(null), 0);
  assert.equal(computeBudget(undefined), 0);
});

test('estados terminados: FT/AET/PEN; NS/1H/2H no', () => {
  assert.equal(isFinishedStatus('FT'), true);
  assert.equal(isFinishedStatus('AET'), true);
  assert.equal(isFinishedStatus('PEN'), true);
  assert.equal(isFinishedStatus('NS'), false);
  assert.equal(isFinishedStatus('1H'), false);
  assert.equal(isFinishedStatus('2H'), false);
  assert.equal(isFinishedStatus(null), false);
});

// --- Extractor xG (apiSports.js) ---
function statsBlock(teamId, stats) {
  return { team: { id: teamId, name: `Equipo ${teamId}` }, statistics: stats };
}

test('extractTeamXgFromFixture: string "1.85" → 1.85; número → número', () => {
  const fx = { statistics: [
    statsBlock(1001, [{ type: 'expected_goals', value: '1.85' }, { type: 'Corner Kicks', value: 6 }]),
    statsBlock(1002, [{ type: 'expected_goals', value: '0.90' }]),
  ] };
  assert.equal(extractTeamXgFromFixture(fx, 1001), 1.85);
  assert.equal(extractTeamXgFromFixture(fx, 1002), 0.9);
  const fxNum = { statistics: [statsBlock(1001, [{ type: 'expected_goals', value: 2.1 }])] };
  assert.equal(extractTeamXgFromFixture(fxNum, 1001), 2.1);
});

test('extractTeamXgFromFixture: sin tipo → null; sin arreglo → undefined; otro equipo → null', () => {
  const fxNoType = { statistics: [statsBlock(1001, [{ type: 'Shots on Goal', value: 5 }])] };
  assert.equal(extractTeamXgFromFixture(fxNoType, 1001), null);
  assert.equal(extractTeamXgFromFixture({ fixture: { id: 1 } }, 1001), undefined);
  const fx = { statistics: [statsBlock(1001, [{ type: 'expected_goals', value: '1.5' }])] };
  assert.equal(extractTeamXgFromFixture(fx, 9999), null);
  const fxBad = { statistics: [statsBlock(1001, [{ type: 'expected_goals', value: 'n/a' }])] };
  assert.equal(extractTeamXgFromFixture(fxBad, 1001), null);
});

// --- extractFixtureValues: validez exige ambos equipos ---
test('extractFixtureValues: si un lado no trae xG, el campo es null para los dos', () => {
  const teams = [
    { teamId: 1001, xg: 1.8, corners: 6 },
    { teamId: 1002, xg: null, corners: 3 },
  ];
  const v = extractFixtureValues(teams, 1001, 1002);
  assert.equal(v.homeXg, null);
  assert.equal(v.awayXg, null);
  assert.equal(v.homeCorners, 6);
  assert.equal(v.awayCorners, 3);
  const full = extractFixtureValues([
    { teamId: 1001, xg: 1.8, corners: 6 },
    { teamId: 1002, xg: 0.9, corners: 3 },
  ], 1001, 1002);
  assert.deepEqual(full, { homeXg: 1.8, awayXg: 0.9, homeCorners: 6, awayCorners: 3 });
  assert.equal(extractFixtureValues([{ teamId: 1001, xg: 1.8, corners: 6 }], 1001, 1002), null);
});

test('fixtureToTeamRecords: dos registros (local/visita), sin registro si ambos campos null', () => {
  const fx = { fixtureId: 7, date: '2026-12-06T20:00:00Z', homeTeamId: 1001, homeTeamName: 'Sevilla', awayTeamId: 1002, awayTeamName: 'Málaga' };
  const recs = fixtureToTeamRecords(fx, { homeXg: 1.8, awayXg: 0.9, homeCorners: 6, awayCorners: 3 });
  assert.equal(recs.length, 2);
  assert.equal(recs[0].record.xgFor, 1.8);
  assert.equal(recs[0].record.xgAgainst, 0.9);
  assert.equal(recs[1].record.xgFor, 0.9);
  assert.equal(recs[1].record.cornersFor, 3);
  assert.deepEqual(fixtureToTeamRecords(fx, { homeXg: null, awayXg: null, homeCorners: null, awayCorners: null }), []);
});

// --- Agregación N=5, mín n=3, validez independiente ---
function rec(id, date, xgFor, xgAgainst, cornersFor, cornersAgainst) {
  return { fixtureId: id, date, xgFor, xgAgainst, cornersFor, cornersAgainst, opponent: 'Rival' };
}

test('agregación xG: media últimos 5, 2 decimales; córners 1 decimal', () => {
  const records = [
    rec(5, '2026-12-06', 2.10, 0.80, 6, 3),
    rec(4, '2026-12-02', 1.80, 1.10, 5, 4),
    rec(3, '2026-11-29', 1.50, 0.90, 7, 2),
    rec(2, '2026-11-25', 2.00, 1.20, 4, 5),
    rec(1, '2026-11-22', 1.90, 1.00, 6, 4),
    rec(0, '2026-11-18', 0.50, 2.50, 1, 9), // fuera de la ventana N=5
  ];
  const agg = aggregateTeamRecords(records, 5);
  assert.equal(agg.xgFor, 1.86);
  assert.equal(agg.xgAgainst, 1.0);
  assert.equal(agg.n, 5);
  assert.equal(agg.cornersFor, 5.6);
  assert.equal(agg.cornersAgainst, 3.6);
  assert.equal(agg.nCorners, 5);
  assert.equal(agg.fixtures.length, 5);
  assert.equal(agg.lastFixtureDate, '2026-12-06');
});

test('agregación: validez independiente — fixture vale para xG y no para córners', () => {
  const records = [
    rec(3, '2026-12-06', 2.0, 1.0, null, null),
    rec(2, '2026-12-02', 1.8, 0.9, 6, 3),
    rec(1, '2026-11-29', 1.6, 1.1, 5, 4),
  ];
  const agg = aggregateTeamRecords(records, 5);
  assert.equal(agg.n, 3);
  assert.equal(agg.xgFor, 1.8);
  assert.equal(agg.nCorners, 2);
  assert.equal(agg.cornersFor, null); // nCorners < 3 → null
});

test('agregación: n<3 → null en ese campo', () => {
  const agg = aggregateTeamRecords([rec(1, '2026-12-06', 2.0, 1.0, 6, 3)], 5);
  assert.equal(agg.xgFor, null);
  assert.equal(agg.n, 1);
  assert.equal(agg.cornersFor, null);
  assert.equal(agg.nCorners, 1);
});

test('mergeRecords: dedup por fixtureId, fecha desc', () => {
  const merged = mergeRecords(
    [rec(1, '2026-12-02', 1.8, 0.9, 6, 3)],
    [rec(1, '2026-12-02', 1.8, 0.9, 6, 3), rec(2, '2026-12-06', 2.0, 1.0, 5, 4)],
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[0].fixtureId, 2);
});

// --- Universo y backfill ---
function match(home, away, dateIso, league = 'LaLiga') {
  return { home: { name: home }, away: { name: away }, gameDate: dateIso, league, isCompleted: false, isPostponed: false };
}

test('buildUniverse: solo kickoff en [09:30 hoy, 09:30 mañana), sin duplicados', () => {
  const start = Date.parse('2026-12-07T15:30:00Z');
  const end = start + 24 * 3600 * 1000;
  const matches = [
    match('Sevilla', 'Málaga', '2026-12-07T20:00:00Z'),
    match('Sevilla', 'Betis', '2026-12-08T20:00:00Z'), // fuera de ventana
    match('Real Madrid', 'Barcelona', '2026-12-07T15:30:00Z'), // justo en el borde inicial: dentro
    match('Getafe', 'Osasuna', '2026-12-07T15:29:00Z'), // antes: fuera
  ];
  const u = buildUniverse(matches, start, end);
  assert.deepEqual(u.map((t) => t.name), ['Real Madrid', 'Barcelona', 'Sevilla', 'Málaga']);
});

test('prioritizeBackfill: kickoff antes primero; a igual hora, tier 1 antes', () => {
  const teams = [
    { name: 'B', kickoffMs: 200, leagueCode: 'esp.1' },
    { name: 'A', kickoffMs: 100, leagueCode: 'ksa.1' },
    { name: 'C', kickoffMs: 100, leagueCode: 'eng.1' },
  ];
  const sorted = prioritizeBackfill(teams).map((t) => t.name);
  assert.deepEqual(sorted, ['C', 'A', 'B']);
});

// --- teamXgTable: validación, lookups, fusión ---
const goodTable = {
  schemaVersion: 1, season: 2026, generatedAt: '2026-12-07T12:00:00-06:00',
  generatedAtUtc: new Date().toISOString(),
  teams: {
    sevilla: { name: 'Sevilla', apiFootballId: 536, xgFor: 1.87, xgAgainst: 0.92, n: 5, cornersFor: 5.4, cornersAgainst: 4.1, nCorners: 5, fixtures: [], lastFixtureDate: '2026-12-06' },
    malaga: { name: 'Málaga', apiFootballId: 809, xgFor: null, xgAgainst: null, n: 2, cornersFor: null, cornersAgainst: null, nCorners: 2, fixtures: [], lastFixtureDate: null },
  },
};

test('tabla: forma válida/inválida; lookups con n>=3; stale >48h', () => {
  assert.equal(isValidTeamXgTable(goodTable), true);
  assert.equal(isValidTeamXgTable(null), false);
  assert.equal(isValidTeamXgTable({ schemaVersion: 2, teams: {} }), false);
  assert.equal(isValidTeamXgTable({ schemaVersion: 1, teams: [] }), false);
  assert.deepEqual(getTeamXg(goodTable, 'Sevilla'), { xgFor: 1.87, n: 5 });
  assert.equal(getTeamXg(goodTable, 'Málaga'), null); // n=2 < 3
  assert.deepEqual(getTeamCorners(goodTable, 'Sevilla'), { avg: 5.4, n: 5 });
  assert.equal(getTeamCorners(goodTable, 'Málaga'), null);
  assert.equal(getTeamXg(null, 'Sevilla'), null);
  assert.equal(isTeamXgStale(goodTable), false);
  assert.equal(isTeamXgStale({ ...goodTable, generatedAtUtc: '2026-12-01T00:00:00Z' }), true);
  assert.equal(isTeamXgStale({ ...goodTable, generatedAtUtc: 'no-fecha' }), true);
});

test('fusión 70/30 por equipo: con dato real ajusta; sin dato deja tabla', () => {
  const matches = [
    { home: { name: 'Sevilla', xG: 1.5 }, away: { name: 'Málaga', xG: 1.2 } },
    { home: { name: 'Getafe', xG: 1.4 }, away: { name: 'Osasuna', xG: 1.1 } },
  ];
  const { appliedTeams } = fuseTeamXgIntoMatches(matches, goodTable);
  assert.equal(appliedTeams, 1);
  assert.equal(matches[0].home.xG, 1.61); // 1.5*0.70 + 1.87*0.30
  assert.equal(matches[0].away.xG, 1.2); // sin dato: tabla
  assert.equal(matches[0].teamXg.source, 'api-sports-batch');
  assert.deepEqual(matches[0].teamXg.home, { xgFor: 1.87, n: 5 });
  assert.equal(matches[0].teamXg.away, null);
  assert.equal(matches[1].home.xG, 1.4);
  assert.equal(matches[1].teamXg.home, null);
  assert.deepEqual(fuseTeamXgIntoMatches(matches, null), { appliedTeams: 0, stale: false });
});

// --- runBatch end-to-end con cliente mock (vía acumulativa Free) ---
function mockSchedule(matches) {
  return async (sport, range) => (range === 'ayer' ? [] : matches);
}

function mockClientImpl({ statusRemaining = 95, statsByFixture = {}, listsByDate = {}, resolve = {}, failStatsAt = null } = {}) {
  let calls = 0;
  let statsCalls = 0;
  const datesRequested = [];
  const resolveCalls = [];
  return {
    get requestsUsed() { return calls; },
    _calls: () => calls,
    _datesRequested: () => datesRequested,
    _resolveCalls: () => resolveCalls,
    status: async () => { calls += 1; return { success: true, status: { success: true, suspended: false, remainingToday: statusRemaining } }; },
    fixturesByDate: async (date) => { calls += 1; datesRequested.push(date); return { success: true, fixtures: listsByDate[date] || [] }; },
    stats: async (fixtureId) => {
      calls += 1;
      statsCalls += 1;
      if (failStatsAt !== null && statsCalls >= failStatsAt) throw new RateLimitedError();
      const teams = statsByFixture[fixtureId];
      if (!teams) throw new Error(`sin mock para fixture ${fixtureId}`);
      return { success: true, teams };
    },
    resolveTeam: async (name, female = false) => { calls += 1; resolveCalls.push({ name, female }); return { success: true, teamId: resolve[name] ?? null }; },
  };
}

function statsFor(fixtureId, homeId, awayId, homeXg, awayXg, homeCorners, awayCorners) {
  return { [fixtureId]: [
    { teamId: homeId, xg: homeXg, corners: homeCorners },
    { teamId: awayId, xg: awayXg, corners: awayCorners },
  ] };
}

// 5 fixtures por equipo repartidos en 2 listas (3 el 6 dic + 2 el 7 dic).
function buildAccumulationData() {
  const statsByFixture = {};
  const listsByDate = { '2026-12-06': [], '2026-12-07': [] };
  const ids = { sevilla: 1001, malaga: 1002, venezia: 1003, sassuolo: 1004 };
  for (const [team, id] of Object.entries(ids)) {
    const rival = 9000 + id;
    for (let i = 0; i < 5; i++) {
      const fid = id * 100 + i;
      const date = i < 3 ? '2026-12-06' : '2026-12-07';
      listsByDate[date].push({ fixtureId: fid, date: `${date}T20:00:00Z`, statusShort: 'FT', homeTeamId: id, homeTeamName: team, awayTeamId: rival, awayTeamName: 'Rival' });
      Object.assign(statsByFixture, statsFor(fid, id, rival, 1.6 + i * 0.1, 0.9, 5 + (i % 2), 3));
    }
  }
  // Fixture de equipos fuera del universo: alimenta el mapa, no los datos.
  listsByDate['2026-12-06'].push({ fixtureId: 777, date: '2026-12-06T18:00:00Z', statusShort: 'FT', homeTeamId: 2001, homeTeamName: 'Getafe', awayTeamId: 2002, awayTeamName: 'Osasuna' });
  return { statsByFixture, listsByDate, ids };
}

test('runBatch acumulación (mock): 4 equipos, 2 listas, cobertura 100%, mapa desde listas', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xg-batch-'));
  const outPath = join(dir, 'team_xg.json');
  const mapPath = join(dir, 'apiSportsTeamIds.json');
  const logPath = join(dir, 'runs.log');
  const matches = [
    match('Sevilla', 'Málaga', '2026-12-07T20:00:00Z', 'LaLiga'),
    match('Venezia', 'Sassuolo', '2026-12-07T17:30:00Z', 'Serie A'),
  ];
  const { statsByFixture, listsByDate } = buildAccumulationData();
  const client = mockClientImpl({ statsByFixture, listsByDate, resolve: { Sevilla: 1001, Málaga: 1002, Venezia: 1003, Sassuolo: 1004 } });
  const result = await runBatch({
    outPath, mapPath, logPath, dateStr: '2026-12-07',
    client, fetchSchedule: mockSchedule(matches),
    fetchFn: async () => ({ ok: true }),
  });
  assert.equal(result.exitCode, 0, JSON.stringify(result));
  assert.equal(result.stats.teamsRequested, 4);
  assert.equal(result.stats.teamsWithData, 4);
  assert.equal(result.stats.teamsWithCorners, 4);
  assert.equal(result.stats.coveragePct, 100);
  assert.equal(result.stats.pushRecommended, true);
  assert.ok(result.stats.requestsUsed <= 60, `req=${result.stats.requestsUsed}`);
  assert.deepEqual(client._datesRequested(), ['2026-12-06', '2026-12-07']); // ventana Free: ayer+hoy, nunca fechas viejas
  const written = JSON.parse(readFileSync(outPath, 'utf8'));
  assert.equal(written.schemaVersion, 1);
  assert.equal(written.season, 2026);
  assert.equal(written.teams.sevilla.xgFor, 1.8);
  assert.equal(written.teams.sevilla.n, 5);
  assert.equal(written.teams.sevilla.cornersFor, 5.4);
  assert.equal(written.teams.sevilla.nCorners, 5);
  assert.ok(existsSync(logPath));
  const map = JSON.parse(readFileSync(mapPath, 'utf8'));
  assert.equal(map.getafe.apiFootballId, 2001); // mapa construido desde las listas
  assert.equal(map.osasuna.apiFootballId, 2002);
});

test('runBatch día 1 (mock): n=1 por equipo → cobertura 0% pero el archivo SE escribe (acumulación)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xg-batch-'));
  const outPath = join(dir, 'team_xg.json');
  writeFileSync(outPath, JSON.stringify({schemaVersion:1,season:2026,teams:{otro:{xgFor:1,n:3,cornersFor:4}}}));
  const matches = [match('Sevilla', 'Málaga', '2026-12-07T20:00:00Z', 'LaLiga')];
  const statsByFixture = {
    ...statsFor(100100, 1001, 1002, 1.7, 0.8, 6, 3),
  };
  const listsByDate = {
    '2026-12-06': [{ fixtureId: 100100, date: '2026-12-06T20:00:00Z', statusShort: 'FT', homeTeamId: 1001, homeTeamName: 'Sevilla', awayTeamId: 1002, awayTeamName: 'Málaga' }],
    '2026-12-07': [],
  };
  const client = mockClientImpl({ statsByFixture, listsByDate, resolve: { Sevilla: 1001, Málaga: 1002 } });
  const result = await runBatch({
    outPath, mapPath: join(dir, 'map.json'), logPath: join(dir, 'runs.log'), dateStr: '2026-12-07',
    client, fetchSchedule: mockSchedule(matches),
    fetchFn: async () => ({ ok: true }),
  });
  assert.equal(result.exitCode, 0, JSON.stringify(result));
  assert.equal(result.stats.coveragePct, 0);
  assert.equal(result.stats.pushRecommended, false);
  assert.ok(existsSync(outPath), 'el archivo debe escribirse aunque la cobertura sea 0%');
  const written = JSON.parse(readFileSync(outPath, 'utf8'));
  assert.equal(written.teams.sevilla.n, 1);
  assert.equal(written.teams.sevilla.xgFor, null); // n<3
});

test('runBatch: liga femenil resuelve con female=true (nunca el varonil)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xg-batch-'));
  const outPath = join(dir, 'team_xg.json');
  const mapPath = join(dir, 'apiSportsTeamIds.json');
  const matches = [match('Alavés', 'Valencia', '2026-12-08T11:00:00Z', 'Liga F (España Femenil)')];
  const client = mockClientImpl({ listsByDate: { '2026-12-06': [], '2026-12-07': [] }, resolve: { Alavés: 17168, Valencia: 1909 } });
  const result = await runBatch({
    outPath, mapPath, logPath: join(dir, 'runs.log'), dateStr: '2026-12-07',
    client, fetchSchedule: mockSchedule(matches),
    fetchFn: async () => ({ ok: true }),
  });
  assert.equal(result.exitCode, 0, JSON.stringify(result));
  assert.ok(client._resolveCalls().some((c) => c.name === 'Alavés' && c.female === true), 'Alavés debe resolverse como femenil');
  assert.ok(client._resolveCalls().some((c) => c.name === 'Valencia' && c.female === true), 'Valencia debe resolverse como femenil');
  const map = JSON.parse(readFileSync(mapPath, 'utf8'));
  assert.equal(map['w:alaves'].apiFootballId, 17168);
  assert.equal(map['w:valencia'].apiFootballId, 1909);
});

test('runBatch: llave suspendida → skip exit 0, sin escribir archivo', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xg-batch-'));
  const outPath = join(dir, 'team_xg.json');
  const client = mockClientImpl();
  client.status = async () => ({ success: true, status: { success: false, suspended: true, error: 'suspended' } });
  const result = await runBatch({
    outPath, mapPath: join(dir, 'map.json'), logPath: join(dir, 'runs.log'), dateStr: '2026-12-07',
    client, fetchSchedule: mockSchedule([]),
    fetchFn: async () => ({ ok: true }),
  });
  assert.equal(result.exitCode, 0);
  assert.equal(existsSync(outPath), false);
});

test('runBatch: 429 en mitad de la ingesta → exit 1, archivo parcial escrito (el cron no pushea)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xg-batch-'));
  const outPath = join(dir, 'team_xg.json');
  const matches = [match('Sevilla', 'Málaga', '2026-12-07T20:00:00Z', 'LaLiga')];
  const { statsByFixture, listsByDate } = buildAccumulationData();
  const client = mockClientImpl({ statsByFixture, listsByDate, resolve: { Sevilla: 1001, Málaga: 1002 }, failStatsAt: 1 });
  const result = await runBatch({
    outPath, mapPath: join(dir, 'map.json'), logPath: join(dir, 'runs.log'), dateStr: '2026-12-07',
    client, fetchSchedule: mockSchedule(matches),
    fetchFn: async () => ({ ok: true }),
  });
  assert.equal(result.exitCode, 1);
  assert.match(result.reason, /STOP/);
  assert.equal(result.stats.pushRecommended, false);
  assert.ok(existsSync(outPath), 'lo parcial se persiste para no perderlo');
});

test('ingiere finales de ayer sin partidos hoy y deduplica sin inflar cobertura', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xg-rest-'));
  const outPath = join(dir,'team_xg.json');
  const date = '2026-12-06T19:00:00Z';
  const last = {...match('Sevilla','Málaga',date),isCompleted:true};
  const fx = {fixtureId:81,date,statusShort:'FT',homeTeamId:1,homeTeamName:'Sevilla',awayTeamId:2,awayTeamName:'Málaga'};
  const client = mockClientImpl({listsByDate:{'2026-12-06':[fx]},
    statsByFixture:statsFor(81,1,2,1.2,0,4,2)});
  const opts = {client,outPath,mapPath:join(dir,'map.json'),writeLog:false,dateStr:'2026-12-07',
    fetchSchedule:async (_,range)=>range==='ayer'?[last]:[],fetchFn:async()=>({ok:true})};
  const result = await runBatch(opts);
  assert.equal(result.stats.coveragePct,null);
  assert.equal(result.stats.pushRecommended,false);
  const before=client.requestsUsed;
  await runBatch(opts);
  assert.equal(client.requestsUsed-before,3);
  const {teams}=JSON.parse(readFileSync(outPath,'utf8'));
  assert.equal(teams.sevilla.n,1);
  assert.equal(teams.malaga.fixtures[0].xgFor,0);
  assert.equal(teams.malaga.xgFor,null);
});

test('el historial diario acumula 3 fechas, preserva el cero y publica solo con datos suficientes',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'daily-xg-'));
  const outPath=join(dir,'history.json'), publishPath=join(dir,'active.json');
  for (let day=1;day<=3;day++) {
    const dateStr='2026-12-0'+day, date=dateStr+'T16:00:00Z';
    const finished={...match('Sevilla','Málaga',date),isCompleted:true};
    const fx={fixtureId:day,date,statusShort:'FT',homeTeamId:1,awayTeamId:2,homeTeamName:'Sevilla',awayTeamName:'Málaga'};
    const client=mockClientImpl({listsByDate:{[dateStr]:[fx]},statsByFixture:statsFor(day,1,2,day,day-1,0,3)});
    const opts={client,outPath,publishPath,dateStr,writeLog:false,fetchFn:async()=>({ok:true}),
      fetchSchedule:async(_,range)=>range==='ayer'?[]:[finished,match('Sevilla','Málaga',dateStr+'T21:00:00Z')]};
    const {stats}=await runBatch(opts);
    assert.equal(stats.pushRecommended,day===3);
    assert.equal(existsSync(publishPath),day===3);
    const history=JSON.parse(readFileSync(outPath));
    assert.equal(history.teams.sevilla.n,day);
    assert.equal(history.teams.sevilla.xgFor,day===3?2:null);
    assert.equal(history.teams.malaga.fixtures.at(-1).xgFor,0);
    assert.equal(history.teams.sevilla.fixtures[0].opponentId,2);
    assert.equal(history.teams.sevilla.fixtures[0].provider,'api-sports');
    const before=client.requestsUsed;
    await runBatch(opts);
    assert.equal(client.requestsUsed-before,3);
    assert.deepEqual(client._resolveCalls(),[]);
  }
  const active=JSON.parse(readFileSync(publishPath));
  assert.equal(getTeamXg(active,'Sevilla','LaLiga').xgFor,2);
  assert.equal(getTeamXg(active,'Sevilla','Liga F (España Femenil)'),null);
  assert.equal(getTeamCorners(active,'Sevilla',"UEFA Women's Champions League"),null);
  assert.equal(getTeamCorners(active,'Sevilla','LaLiga').avg,0);
});

test('datos inválidos o dos estadísticas del mismo equipo no sustituyen ausencias',()=>{
  const a={teamId:1,xg:-1,corners:0},b={teamId:2,xg:1,corners:1.5};
  assert.equal(extractFixtureValues([a,b],1,2).homeXg,null);
  assert.equal(extractFixtureValues([a,b],1,2).homeCorners,null);
  assert.equal(extractFixtureValues([a,a,b],1,2),null);
});
