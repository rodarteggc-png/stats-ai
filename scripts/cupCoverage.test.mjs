import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  SOCCER_COVERAGE_LEAGUES,
  resolveSoccerLeagueStats,
  fetchDailySchedule,
  getSoccerDaysRest,
} from '../src/services/sportsApi.js';
import { isTier1League } from '../scripts/alertEngine.js';

// Cobertura de copas nacionales (2026-12-03, pedido de Tavo).
// Slugs verificados en vivo contra ESPN:
// - Coppa Italia = `ita.coppa_italia` (Juventus–Sassuolo 3 dic, con cuotas
//   DraftKings ML close -295, O/U 3.5). Standings de copa: sin entradas
//   (eliminatoria) → estadísticas de Serie A `ita.1`.
// - KNVB Beker = `ned.cup` (Ajax–Den Bosch 3 dic, ML close -1000, O/U 4.5).
//   `ned.knvb_beker` NO existe en ESPN (400). Sin standings → estadísticas
//   de Eredivisie `ned.1` y Eerste Divisie `ned.2`.
// - The Odds API: `soccer_italy_coppa_italia` existe (lista oficial);
//   KNVB Beker NO tiene clave en The Odds API (sin enriquecimiento ni CLV
//   por esa vía; las cuotas ESPN son la fuente primaria).
// - Copa del Rey (2026-12-14, aprobado por Tavo): `esp.copa_del_rey`
//   verificado en vivo — 16 cruces de dieciseisavos 15–17 dic listados,
//   los del 15 con cuotas DraftKings. Stats: LaLiga `esp.1` (20) y
//   Segunda `esp.2` (22). The Odds API: `soccer_spain_copa_del_rey`.

// ---- Fixtures (datos reales verificados en vivo el 3 dic 2026) ----

// Serie A real (13 jornadas): Juventus 6-3-4, 19 GF 15 GA, 21 pts;
// Sassuolo 2-3-8, 16 GF 31 GA, 9 pts.
function serieAStandings() {
  const mk = (id, name, w, l, t, gf, ga, pts) => ({
    team: { id: String(id), displayName: name },
    stats: [
      { name: 'gamesPlayed', displayValue: String(w + l + t) },
      { name: 'wins', displayValue: String(w) },
      { name: 'losses', displayValue: String(l) },
      { name: 'ties', displayValue: String(t) },
      { name: 'pointsFor', displayValue: String(gf) },
      { name: 'pointsAgainst', displayValue: String(ga) },
      { name: 'points', displayValue: String(pts) },
    ],
  });
  return {
    children: [{
      standings: {
        entries: [
          mk(111, 'Juventus', 6, 4, 3, 19, 15, 21),
          mk(3997, 'Sassuolo', 2, 8, 3, 16, 31, 9),
        ],
      },
    }],
  };
}

function serieBStandings() {
  return {
    children: [{
      standings: {
        entries: [{
          team: { id: '5001', displayName: 'Palermo' },
          stats: [
            { name: 'gamesPlayed', displayValue: '13' },
            { name: 'wins', displayValue: '7' },
            { name: 'losses', displayValue: '3' },
            { name: 'ties', displayValue: '3' },
            { name: 'pointsFor', displayValue: '20' },
            { name: 'pointsAgainst', displayValue: '12' },
            { name: 'points', displayValue: '24' },
          ],
        }],
      },
    }],
  };
}

// Eredivisie real (14 jornadas): Ajax 8-5-1, 36 GF 16 GA, 29 pts.
function eredivisieStandings() {
  return {
    children: [{
      standings: {
        entries: [{
          team: { id: '139', displayName: 'Ajax Amsterdam' },
          stats: [
            { name: 'gamesPlayed', displayValue: '14' },
            { name: 'wins', displayValue: '8' },
            { name: 'losses', displayValue: '1' },
            { name: 'ties', displayValue: '5' },
            { name: 'pointsFor', displayValue: '36' },
            { name: 'pointsAgainst', displayValue: '16' },
            { name: 'points', displayValue: '29' },
          ],
        }],
      },
    }],
  };
}

// Eerste Divisie: FC Den Bosch y Roda JC Kerkrade presentes; RKAV Volendam
// (amateur) NO está en ninguna tabla → su partido debe saltarse con motivo.
function eersteDivisieStandings() {
  const mk = (id, name, w, l, t, gf, ga, pts) => ({
    team: { id: String(id), displayName: name },
    stats: [
      { name: 'gamesPlayed', displayValue: String(w + l + t) },
      { name: 'wins', displayValue: String(w) },
      { name: 'losses', displayValue: String(l) },
      { name: 'ties', displayValue: String(t) },
      { name: 'pointsFor', displayValue: String(gf) },
      { name: 'pointsAgainst', displayValue: String(ga) },
      { name: 'points', displayValue: String(pts) },
    ],
  });
  return {
    children: [{
      standings: {
        entries: [
          mk(271, 'FC Den Bosch', 7, 4, 4, 24, 18, 25),
          mk(149, 'Roda JC Kerkrade', 6, 5, 4, 20, 19, 22),
        ],
      },
    }],
  };
}

function oddsFixture(homeOpen, homeClose, awayOpen, awayClose, drawML, overUnder) {
  return {
    overUnder,
    provider: { name: 'DraftKings', displayName: 'DraftKings' },
    drawOdds: { moneyLine: drawML },
    moneyline: {
      home: { open: { odds: homeOpen }, close: { odds: homeClose } },
      away: { open: { odds: awayOpen }, close: { odds: awayClose } },
    },
  };
}

function eventFixture(id, date, homeId, homeName, awayId, awayName, homeForm, awayForm, odds) {
  return {
    id: String(id),
    date,
    status: { type: { name: 'STATUS_SCHEDULED', completed: false } },
    competitions: [{
      competitors: [
        { homeAway: 'home', team: { id: String(homeId), displayName: homeName }, form: homeForm },
        { homeAway: 'away', team: { id: String(awayId), displayName: awayName }, form: awayForm },
      ],
      odds: [odds],
    }],
  };
}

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
    if (u.includes('ita.coppa_italia/scoreboard')) {
      return jsonRes({ events: [eventFixture(401912261, '2026-12-03T20:00Z', 111, 'Juventus', 3997, 'Sassuolo', 'WDLWD', 'LLWDL', oddsFixture('-330', '-295', '+700', '+700', 450, 3.5))] });
    }
    if (u.includes('ned.cup/scoreboard')) {
      return jsonRes({
        events: [
          eventFixture(401932558, '2026-12-03T20:00Z', 139, 'Ajax Amsterdam', 271, 'FC Den Bosch', 'WWDLW', 'WLWLD', oddsFixture('-1600', '-1000', '+2500', '+2000', 900, 4.5)),
          eventFixture(401932559, '2026-12-03T19:00Z', 149, 'Roda JC Kerkrade', 19321, 'RKAV Volendam', 'WDLWD', 'LDWLD', oddsFixture('-245', '-235', '+600', '+550', 380, 2.5)),
        ],
      });
    }
    if (u.includes('scoreboard')) return jsonRes({ events: [] });
    if (u.includes('/ita.1/standings')) return jsonRes(serieAStandings());
    if (u.includes('/ita.2/standings')) return jsonRes(serieBStandings());
    if (u.includes('/ned.1/standings')) return jsonRes(eredivisieStandings());
    if (u.includes('/ned.2/standings')) return jsonRes(eersteDivisieStandings());
    if (u.includes('/standings')) return jsonRes({});
    throw new Error(`URL no mockeada en cupCoverage.test.mjs: ${u}`);
  };
}

test.after(() => { globalThis.fetch = realFetch; });

// ---- Cobertura: las dos copas están en la lista con slugs y stats correctos ----

test('cobertura: Coppa Italia y KNVB Beker con slugs ESPN y ligas de estadísticas', () => {
  const coppa = SOCCER_COVERAGE_LEAGUES.find(l => l.name === 'Coppa Italia');
  assert.ok(coppa, 'Coppa Italia debe estar en cobertura');
  assert.equal(coppa.code, 'ita.coppa_italia');
  assert.deepEqual(coppa.statsLeagues, ['ita.1', 'ita.2']);

  const knvb = SOCCER_COVERAGE_LEAGUES.find(l => l.name === 'Dutch KNVB Beker');
  assert.ok(knvb, 'KNVB Beker debe estar en cobertura');
  assert.equal(knvb.code, 'ned.cup');
  assert.deepEqual(knvb.statsLeagues, ['ned.1', 'ned.2']);

  const copa = SOCCER_COVERAGE_LEAGUES.find(l => l.name === 'Copa del Rey');
  assert.ok(copa, 'Copa del Rey debe estar en cobertura');
  assert.equal(copa.code, 'esp.copa_del_rey');
  assert.deepEqual(copa.statsLeagues, ['esp.1', 'esp.2']);
});

// ---- Tier-1: las copas pasan el gate; las ligas de segundo nivel no ----

test('tier-1: Coppa Italia y KNVB Beker pasan; Eerste Divisie y Arabia no', () => {
  assert.equal(isTier1League('Coppa Italia', 'Fútbol'), true);
  assert.equal(isTier1League('Dutch KNVB Beker', 'Fútbol'), true);
  assert.equal(isTier1League('Copa del Rey', 'Fútbol'), true);
  assert.equal(isTier1League('Serie A', 'Fútbol'), true);
  assert.equal(isTier1League('Eerste Divisie', 'Fútbol'), false);
  assert.equal(isTier1League('Saudi Pro League (Arabia)', 'Fútbol'), false);
});

// ---- Descanso: las copas cuentan como competición de calendario apretado ----

test('descanso: copas devuelven 3 días; liga en sábado devuelve 5', () => {
  assert.equal(getSoccerDaysRest('ita.coppa_italia', '2026-12-03T20:00Z'), 3);
  assert.equal(getSoccerDaysRest('ned.cup', '2026-12-03T20:00Z'), 3);
  // Sábado: sin la rama de copa devolvería 5 (jornada regular).
  assert.equal(getSoccerDaysRest('esp.copa_del_rey', '2026-12-19T20:00Z'), 3);
  // Sábado 5 dic 2026, jornada regular de liga.
  assert.equal(getSoccerDaysRest('ita.1', '2026-12-05T20:00Z'), 5);
});

// ---- Estadísticas de copa: fusión de ligas domésticas por id de equipo ----

test('stats de copa: la fusión trae equipos de Serie A y Serie B por id', async () => {
  installMockFetch();
  const merged = await resolveSoccerLeagueStats({ code: 'ita.coppa_italia', statsLeagues: ['ita.1', 'ita.2'] });
  assert.ok(merged['111'], 'Juventus debe resolver desde Serie A');
  assert.equal(merged['111'].record, '6-4-3');
  assert.ok(merged['3997'], 'Sassuolo debe resolver desde Serie A');
  assert.equal(merged['3997'].record, '2-8-3');
  assert.ok(merged['5001'], 'Palermo debe resolver desde Serie B');
  assert.equal(merged['5001'].record, '7-3-3');
  assert.equal(merged['99999'], undefined, 'equipo sin tabla no existe en el mapa');
});

// ---- Loader: partidos de copa con estadísticas reales; amateur sin stats se salta con motivo ----

test('loader: copas entran con stats reales y el amateur sin stats se salta con motivo', async () => {
  installMockFetch();
  const games = await fetchDailySchedule('futbol');

  const juve = games.find(g => g.home?.name === 'Juventus' && g.away?.name === 'Sassuolo');
  assert.ok(juve, 'Juventus–Sassuolo debe entrar en cobertura');
  assert.equal(juve.league, 'Coppa Italia');
  // Récord real de Serie A, no el default fabricado (que no trae record).
  assert.equal(juve.home.record, '6-4-3');
  assert.equal(juve.away.record, '2-8-3');
  // Cuota real ESPN/DraftKings (close -295 → 1.34), no cuota justa del modelo.
  assert.equal(juve.market.homeOdds, '1.34');

  const ajax = games.find(g => g.home?.name === 'Ajax Amsterdam' && g.away?.name === 'FC Den Bosch');
  assert.ok(ajax, 'Ajax–Den Bosch debe entrar en cobertura');
  assert.equal(ajax.league, 'Dutch KNVB Beker');
  assert.equal(ajax.home.record, '8-1-5');
  assert.equal(ajax.away.record, '7-4-4');
  assert.equal(ajax.market.homeOdds, '1.10');

  // RKAV Volendam (amateur) no está en ninguna tabla: el partido se salta
  // con motivo en vez de evaluarse con los defaults fabricados.
  const roda = games.find(g => g.home?.name === 'Roda JC Kerkrade');
  assert.equal(roda, undefined, 'Roda–Volendam no debe entrar sin estadísticas reales');
  assert.ok(Array.isArray(games.skippedNoStats), 'el loader debe adjuntar skippedNoStats');
  assert.equal(games.skippedNoStats.length, 1);
  assert.match(games.skippedNoStats[0].game, /Volendam/);
  assert.match(games.skippedNoStats[0].reason, /Volendam/);
  assert.equal(games.skippedNoStats[0].league, 'Dutch KNVB Beker');
});
