import { test } from 'node:test';
import assert from 'node:assert/strict';

import { fetchNflWeekSchedule, fetchNflStarterQb } from '../src/services/sportsApi.js';
import nflWeekHandler from "../api/nfl-week.js";
import { getNflGameAnalysis } from "../src/utils/nflWeek.js";
import { getDynamicElo, updateDynamicElo } from '../src/services/history.js';

// Vista semanal NFL ("NFL Semanas") — correcciones 2026-12-03.
// Diagnóstico verificado en vivo en el portal y contra la API de ESPN:
// 1) El botón "Cargar Semana" parecía muerto: la recarga usaba cachés y
//    React ni pintaba el estado de carga. El force reload debe re-fetchear.
// 2) Semanas 15-16 sin cuotas en ESPN mostraban "-3" / "43.5" inventados.
//    La ausencia queda registrada como null y la vista
//    debe mostrar "sin línea" (los flags hasRealSpread/hasRealTotal ya
//    existían en el objeto del partido).
// 3) El QB venía del passingLeader del scoreboard (líder de yardas de la
//    temporada): Kyler Murray en MIN con Kirk Cousins de titular, J.J.
//    McCarthy en NYG, Kyle McCord en MIA, Joe Milton III en PHI,
//    Tommy DeVito en NE. El titular real es el primero del depth chart.
// 4) Elo: el store dinámico local es compartido entre deportes y su
//    búsqueda difusa colisiona (la clave MLB 'san francisco giants' casa
//    con 'San Francisco 49ers' y con 'New York Giants' → ambos mostraban
//    Elo 1384). La vista usa ahora el Elo de standings en vivo.

// ---- Fixtures (datos reales verificados en vivo el 3 dic 2026) ----

// Standings reales 2026 (semana 15): SF 10-1 PF 336 PA 223; NYG 7-3-1
// PF 260 PA 244; GB 6-5 PF 239 PA 247; NO 3-8 PF 224 PA 276;
// MIN 8-3 PF 214 PA 175; DET 8-3 PF 323 PA 259.
// Elo de standings = round(1500 + winPct*120 + difPtsPorJuego*6):
// SF 1671, NYG 1591, GB 1561, NO 1504, MIN 1609, DET 1622.
const REAL_STANDINGS = [
  ['San Francisco 49ers', '25', 10, 1, 0, 336, 223, 'W4'],
  ['New York Giants', '19', 7, 3, 1, 260, 244, 'W2'],
  ['Green Bay Packers', '9', 6, 5, 0, 239, 247, 'L2'],
  ['New Orleans Saints', '18', 3, 8, 0, 224, 276, 'L3'],
  ['Minnesota Vikings', '16', 8, 3, 0, 214, 175, 'W1'],
  ['Detroit Lions', '8', 8, 3, 0, 323, 259, 'L1'],
];

function standingsFixture() {
  const entries = REAL_STANDINGS.map(([name, id, w, l, t, pf, pa, streak]) => ({
    team: { id, displayName: name },
    stats: [
      { name: 'pointsFor', displayValue: String(pf) },
      { name: 'pointsAgainst', displayValue: String(pa) },
      { name: 'wins', displayValue: String(w) },
      { name: 'losses', displayValue: String(l) },
      { name: 'ties', displayValue: String(t) },
      { name: 'streak', displayValue: streak },
    ],
  }));
  // fetchLiveNflStandings solo guarda el mapa si hay >= 28 equipos.
  for (let i = 0; i < 26; i++) {
    entries.push({
      team: { id: `900${i}`, displayName: `Filler Team ${i}` },
      stats: [
        { name: 'pointsFor', displayValue: '200' },
        { name: 'pointsAgainst', displayValue: '200' },
        { name: 'wins', displayValue: '5' },
        { name: 'losses', displayValue: '6' },
        { name: 'ties', displayValue: '0' },
        { name: 'streak', displayValue: '' },
      ],
    });
  }
  return { children: [{ standings: { entries } }] };
}

// Depth charts reales verificados en vivo (endpoint
// /teams/{id}/depthcharts, primer QB de la formación = titular).
const DEPTH_CHARTS = {
  19: ['J.J. McCarthy', 'Jameis Winston', 'Jaxson Dart'], // NYG
  25: ['Brock Purdy', 'Mac Jones'], // SF
  9: ['Jordan Love', 'Malik Willis'], // GB
  18: ['Spencer Rattler', 'Tyler Shough'], // NO
  16: ['Kirk Cousins', 'Kyler Murray', 'Carson Wentz', 'Max Brosmer'], // MIN
  8: ['Jared Goff', 'Hendon Hooker'], // DET
  901: ['Test Starter', 'Test Backup'],
};

const TEAM_STATS_CATEGORIES = [
  { name: 'passing', stats: [
    { name: 'netPassingYards', displayValue: '2,420' },
    { name: 'netPassingYardsPerGame', displayValue: '220.0' },
    { name: 'passingTouchdowns', displayValue: '15' },
    { name: 'interceptions', displayValue: '8' },
    { name: 'completionPct', displayValue: '62.5' },
  ] },
  { name: 'rushing', stats: [
    { name: 'totalYards', displayValue: '3,500' },
    { name: 'rushingYardsPerGame', displayValue: '110.0' },
    { name: 'teamGamesPlayed', displayValue: '11' },
  ] },
  { name: 'general', stats: [
    { name: 'totalOffensivePlays', displayValue: '700' },
    { name: 'turnOverDifferential', displayValue: '2' },
  ] },
];

// Scoreboard semana 15 SIN cuotas (odds: []) — caso real de las semanas
// 15-16. Los passingLeader son los valores reales (erróneos como
// titulares) que devolvió ESPN en vivo el 3 dic 2026.
function scoreboardFixture() {
  const comp = (homeAbbr, homeName, homeId, awayAbbr, awayName, awayId, homeLeader, awayLeader) => ({
    status: { type: { name: 'STATUS_SCHEDULED', completed: false } },
    odds: [],
    competitors: [
      { homeAway: 'home',
        team: { id: String(homeId), displayName: homeName, abbreviation: homeAbbr, logo: '' },
        leaders: [{ name: 'passingLeader', leaders: [{ athlete: { displayName: homeLeader } }] }],
        records: [{ summary: '0-0' }] },
      { homeAway: 'away',
        team: { id: String(awayId), displayName: awayName, abbreviation: awayAbbr, logo: '' },
        leaders: [{ name: 'passingLeader', leaders: [{ athlete: { displayName: awayLeader } }] }],
        records: [{ summary: '0-0' }] },
    ],
  });
  return {
    week: { number: 15 },
    season: { year: 2026 },
    events: [
      { id: '1001', date: '2026-12-13T18:00:00Z',
        competitions: [comp('NYG', 'New York Giants', 19, 'SF', 'San Francisco 49ers', 25, 'J.J. McCarthy', 'Brock Purdy')] },
      { id: '1002', date: '2026-12-13T21:25:00Z',
        competitions: [comp('NO', 'New Orleans Saints', 18, 'GB', 'Green Bay Packers', 9, 'Spencer Rattler', 'Jordan Love')] },
      { id: '1003', date: '2026-12-14T18:00:00Z',
        competitions: [comp('MIN', 'Minnesota Vikings', 16, 'DET', 'Detroit Lions', 8, 'Kyler Murray', 'Jared Goff')] },
    ],
  };
}

// ---- Mock de fetch (falla ruidosamente ante cualquier URL no prevista) ----
const realFetch = globalThis.fetch;
const fetchCalls = [];

function jsonRes(data) {
  return { ok: true, status: 200, json: async () => data, headers: { get: () => null } };
}

function installMockFetch() {
  fetchCalls.length = 0;
  globalThis.fetch = async (url) => {
    const u = String(url);
    fetchCalls.push(u);
    if (u.includes('scoreboard')) return jsonRes(scoreboardFixture());
    if (u.includes('/standings')) return jsonRes(standingsFixture());
    const statsMatch = u.match(/\/teams\/(\d+)\/statistics/);
    if (statsMatch) return jsonRes({ team: { id: statsMatch[1] }, results: { stats: { categories: TEAM_STATS_CATEGORIES } } });
    const dcMatch = u.match(/\/teams\/(\d+)\/depthcharts/);
    if (dcMatch) {
      const qbs = DEPTH_CHARTS[dcMatch[1]];
      if (!qbs) return { ok: false, status: 404, json: async () => ({}) };
      return jsonRes({ depthchart: [{ name: '3WR 1TE', positions: { qb: { athletes: qbs.map((displayName) => ({ displayName })) } } }] });
    }
    if (u.includes('open-meteo')) {
      return jsonRes({ current: { wind_speed_10m: 8, temperature_2m: 15, precipitation: 0 } });
    }
    throw new Error(`URL no mockeada en nflWeekView.test.mjs: ${u}`);
  };
}

test.after(() => { globalThis.fetch = realFetch; });

function countCalls(substr) {
  return fetchCalls.filter((u) => u.includes(substr)).length;
}

// ---- fetchNflWeekSchedule: cachés y force reload (botón "Cargar Semana") ----
// NOTA: este test va primero porque los cachés de módulo (standings,
// stats, depth charts) se comparten entre tests del archivo; aquí la
// primera carga es en frío y los conteos son absolutos.
test('fetchNflWeekSchedule: la recarga normal usa cachés y force re-fetchea todo', async () => {
  installMockFetch();
  const week1 = await fetchNflWeekSchedule(15);
  assert.equal(week1.games.length, 3, '3 juegos en el fixture');
  assert.equal(countCalls('scoreboard'), 1, 'scoreboard 1 vez');
  assert.equal(countCalls('/standings'), 1, 'standings 1 vez');
  assert.equal(countCalls('/statistics'), 6, 'stats de los 6 equipos');
  assert.equal(countCalls('depthcharts'), 6, 'depth charts de los 6 equipos');
  assert.equal(countCalls('open-meteo'), 1, 'clima solo del estadio no-techado (NYG)');

  // Segunda carga sin force: solo el scoreboard se vuelve a pedir (no
  // tiene caché); standings, stats, depth charts y clima usan caché.
  await fetchNflWeekSchedule(15);
  assert.equal(countCalls('scoreboard'), 2, 'scoreboard se re-pide siempre');
  assert.equal(countCalls('/standings'), 1, 'standings en caché');
  assert.equal(countCalls('/statistics'), 6, 'stats en caché');
  assert.equal(countCalls('depthcharts'), 6, 'depth charts en caché');
  assert.equal(countCalls('open-meteo'), 1, 'clima en caché');

  // Force (botón "Cargar Semana"): re-fetchea standings, stats, depth
  // charts y clima aunque ya estén cacheados.
  await fetchNflWeekSchedule(15, { force: true });
  assert.equal(countCalls('scoreboard'), 3, 'scoreboard 3 veces');
  assert.equal(countCalls('/standings'), 2, 'force re-pide standings');
  assert.equal(countCalls('/statistics'), 12, 'force re-pide stats de los 6 equipos');
  assert.equal(countCalls('depthcharts'), 12, 'force re-pide depth charts');
  assert.equal(countCalls('open-meteo'), 2, 'force re-pide clima');
});

// ---- fetchNflStarterQb ----
test('fetchNflStarterQb: el titular es el primero del depth chart', async () => {
  installMockFetch();
  // MIN: el depth chart real dice Cousins primero y Murray segundo; el
  // passingLeader del scoreboard (Murray) NO debe usarse.
  assert.equal(await fetchNflStarterQb(16), 'Kirk Cousins');
  assert.equal(await fetchNflStarterQb(19), 'J.J. McCarthy');
  // Sin depth chart (404) no se inventa nombre: null, no el passingLeader
  // ni la tabla estática de 2024.
  assert.equal(await fetchNflStarterQb(902), null);
  // Caché: la segunda llamada no vuelve a pedir el depth chart.
  const before = countCalls('depthcharts');
  assert.equal(await fetchNflStarterQb(16), 'Kirk Cousins');
  assert.equal(countCalls('depthcharts'), before, 'segunda llamada usa caché');
  // Force: sí vuelve a pedirlo.
  assert.equal(await fetchNflStarterQb(16, { force: true }), 'Kirk Cousins');
  assert.equal(countCalls('depthcharts'), before + 1, 'force re-fetchea el depth chart');
});

// ---- Sin líneas reales: flags y prior neutro del modelo intacto ----
test('fetchNflWeekSchedule sin cuotas: hasRealSpread/hasRealTotal false y líneas desconocidas', async () => {
  installMockFetch();
  const { games } = await fetchNflWeekSchedule(15);
  for (const g of games) {
    assert.equal(g.hasRealSpread, false, `${g.away.abbr} @ ${g.home.abbr}: sin spread real`);
    assert.equal(g.hasRealTotal, false, `${g.away.abbr} @ ${g.home.abbr}: sin total real`);
    assert.equal(g.vegas.spread, null);
    assert.equal(g.vegas.overUnder, null);
    assert.equal(g.home.epaNet, null);
  }
});

// ---- QBs del depth chart ----
test('fetchNflWeekSchedule: QBs del depth chart, no del passingLeader', async () => {
  installMockFetch();
  const { games } = await fetchNflWeekSchedule(15);
  const byHome = Object.fromEntries(games.map((g) => [g.home.abbr, g]));
  // Caso reportado: MIN mostraba a Kyler Murray (passingLeader); el
  // titular es Kirk Cousins (primero del depth chart).
  assert.equal(byHome.MIN.home.qb, 'Kirk Cousins', 'MIN: Cousins, no Murray');
  assert.equal(byHome.NYG.home.qb, 'J.J. McCarthy', 'NYG: McCarthy (titular del depth chart)');
  assert.equal(byHome.NO.home.qb, 'Spencer Rattler', 'NO: Rattler');
  assert.equal(games.find((g) => g.home.abbr === 'NYG').away.qb, 'Brock Purdy', 'SF: Purdy');
  assert.equal(games.find((g) => g.home.abbr === 'NO').away.qb, 'Jordan Love', 'GB: Love');
  assert.equal(games.find((g) => g.home.abbr === 'MIN').away.qb, 'Jared Goff', 'DET: Goff');
});

// ---- Elo de standings, inmune al store dinámico contaminado ----
test('fetchNflWeekSchedule: Elo de standings aunque el store dinámico esté contaminado', async () => {
  installMockFetch();
  const expected = { SF: 1671, NYG: 1591, GB: 1561, NO: 1504, MIN: 1609, DET: 1622 };
  const readElos = (games) => {
    const out = {};
    for (const g of games) { out[g.home.abbr] = g.home.elo; out[g.away.abbr] = g.away.elo; }
    return out;
  };

  const clean = await fetchNflWeekSchedule(15);
  assert.deepEqual(readElos(clean.games), expected, 'Elo de standings en vivo');

  // Contaminar el store dinámico con la clave MLB que antes colisionaba:
  // SF 49ers y NY Giants leían el Elo del béisbol (1384 ambos). Con el
  // espacio por deporte (2026-12-03) el lookup NFL ya no ve la llave MLB.
  const poisoned = updateDynamicElo('mlb', 'San Francisco Giants', 'Los Angeles Dodgers', 5, 3);
  assert.equal(getDynamicElo('San Francisco Giants', 1500, 'mlb'), poisoned.homeElo, 'mismo deporte sí resuelve');
  assert.equal(getDynamicElo('San Francisco 49ers', 1671, 'nfl'), 1671, 'NFL no hereda el Elo MLB');
  assert.equal(getDynamicElo('New York Giants', 1591, 'nfl'), 1591, 'NY Giants no hereda el Elo MLB');

  // ...pero la vista semanal ya no pasa por ese store:
  const afterPoison = await fetchNflWeekSchedule(15);
  assert.deepEqual(readElos(afterPoison.games), expected, 'Elo de standings intacto tras contaminar el store');
});

async function queryWeek(query, method = 'GET') {
  const res = {
    headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; }
  };
  await nflWeekHandler({ method, query }, res);
  return res;
}

test('NFL móvil valida los parámetros antes de consultar al proveedor', async () => {
  installMockFetch();
  for (const week of ['0', '19', '1.5', '17&force=1', ['17', '16']])
    assert.equal((await queryWeek({ week })).code, 400);
  assert.equal((await queryWeek({}, 'POST')).code, 405);
  assert.equal(fetchCalls.length, 0);
});

test('NFL móvil rechaza otra jornada y conserva calendario sin horarios ni líneas', async () => {
  installMockFetch();
  const mock = globalThis.fetch;
  const board = scoreboardFixture();
  board.season.type = 2;
  for (const e of board.events) {
    e.season = board.season;
    e.week = board.week;
    e.competitions[0].timeValid = false;
  }
  globalThis.fetch = (url, opts) => url.includes('scoreboard') ? jsonRes(board) : mock(url, opts);
  assert.equal((await queryWeek({ week: '17' })).code, 502);
  const response = await queryWeek({ week: '15', force: '1' });
  assert.equal(response.code, 200);
  assert.equal(response.headers['Cache-Control'], 'no-store');
  assert.equal(response.body.games.length, 3);
  for (const game of response.body.games) {
    assert.equal(game.gameDate, null);
    assert.equal(game.vegas.spread, null);
    assert.equal(game.vegas.details, null);
    assert.match(getNflGameAnalysis(game).reason, /Sin línea/);
  }
  assert.ok(fetchCalls.every(url => url.includes('/standings')));
});

test('NFL semanal requiere datos de ambos equipos, temporada, hora y línea previa vigente', () => {
  const now = Date.parse('2026-12-31T18:37:46Z');
  const game = {
    gameDate: '2027-01-01T01:15Z', seasonYear: 2026, gameStatus: 'STATUS_SCHEDULED',
    home: { name: 'Cincinnati Bengals', abbr: 'CIN', statsSource: 'espn', season: 2026, ypp: 6.08, turnoverDiff: 8 },
    away: { name: 'Baltimore Ravens', abbr: 'BAL', statsSource: 'espn', season: 2026, ypp: 5.76, turnoverDiff: -10 },
    hasRealSpread: true, vegas: { spread: -10.5 }, oddsFetchedAt: '2026-12-31T18:37:45Z'
  };
  const a = getNflGameAnalysis(game, now);
  assert.ok(a.pick && Math.abs(a.homeWin + a.awayWin - 100) < 0.1);
  assert.equal(a.winner.abbr, "CIN");
  assert.equal(a.pickProbability, a.homeWin);
  assert.equal(a.winProbability, a.homeWin);
  assert.ok(getNflGameAnalysis({ ...game, vegas: { spread: 0 }, home: { ...game.home, turnoverDiff: 0 } }, now).pick);
  for (const change of [
    { gameDate: null }, { gameDate: new Date(now).toISOString() }, { isCompleted: true },
    { gameStatus: 'STATUS_IN_PROGRESS' }, { isPostponed: true }, { hasRealSpread: false },
    { vegas: { spread: null } }, { home: { ...game.home, ypp: null } },
    { away: { ...game.away, season: 2025 } }, { home: { ...game.home, turnoverDiff: null } },
    { oddsFetchedAt: new Date(now - 901000).toISOString() }
  ]) {
    const result = getNflGameAnalysis({ ...game, ...change }, now);
    assert.ok(result.reason && !result.pick);
  }
});

test('Quiniela NFL distingue la victoria del visitante de la cobertura del local', () => {
  // BUF @ MIA, consulta previa de la semana 17 del 31 de diciembre de 2026.
  const now = Date.parse('2026-12-31T18:46:30Z');
  const game = {
    gameDate: '2027-01-03T18:00Z', seasonYear: 2026, gameStatus: 'STATUS_SCHEDULED',
    home: { name: 'Miami Dolphins', abbr: 'MIA', statsSource: 'espn', season: 2026, ypp: 5.14, turnoverDiff: -3 },
    away: { name: 'Buffalo Bills', abbr: 'BUF', statsSource: 'espn', season: 2026, ypp: 6.14, turnoverDiff: -8 },
    hasRealSpread: true, hasRealTotal: true, vegas: { spread: 16.5, overUnder: 43.5 },
    weather: { windMph: 10 }, oddsFetchedAt: '2026-12-31T18:46:16.417Z'
  };
  const result = getNflGameAnalysis(game, now);
  assert.equal(result.winner.abbr, 'BUF');
  assert.equal(result.winProbability, result.awayWin);
  assert.equal(result.winProbability, 67.3);
  assert.equal(result.pick.abbr, 'MIA');
  assert.equal(result.pickProbability, 78.2);
  assert.equal(getNflGameAnalysis({ ...game, isCompleted: true }, now).winProbability, undefined);
});
