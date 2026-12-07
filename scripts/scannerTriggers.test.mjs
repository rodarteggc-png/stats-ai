// scripts/scannerTriggers.test.mjs — Tests del escáner de oportunidades v1.
// Lógica pura (sin red, sin motor): disparadores T1–T7, snapshot y formato.
// node --test scripts/scannerTriggers.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  oppKey,
  pickSide,
  splitGame,
  snapshotFromRun,
  evaluateTriggers,
  formatAlert,
} from './scannerTriggers.mjs';

// ---- Fixtures ----

const mkOpp = (over = {}) => ({
  game: 'Real Madrid vs Barcelona',
  type: 'ML LOCAL',
  pick: 'Real Madrid ML',
  sport: 'Fútbol',
  league: 'LaLiga',
  odds: 1.9,
  prob: 58,
  rawProb: 65,
  evPct: 8,
  oddsSource: 'espn',
  ...over,
});

const mkMarket = (over = {}) => ({
  game: 'Real Madrid vs Barcelona',
  kickoff: '2026-12-07T20:00:00.000Z',
  hasMarket: true,
  homeOdds: 1.9,
  awayOdds: 2.1,
  openHome: 2.0,
  openAway: 2.0,
  homeDropPct: 0,
  awayDropPct: 0,
  homeRisePct: 0,
  awayRisePct: 0,
  isSteamMove: false,
  steamTeam: null,
  steamDropPct: 0,
  ...over,
});

const mkSeguro = (over = {}) => ({
  game: 'Real Madrid vs Barcelona',
  team: 'Real Madrid',
  side: 'home',
  odds: 1.26,
  calProb: 62,
  evCalPct: -21,
  gameDate: '2026-12-07T20:00:00.000Z',
  league: 'LaLiga',
  ...over,
});

function snapWith({ approved = [], vetoed = [], raw = [], markets = [], seguros = [], runAt = '2026-12-06T18:00:00.000Z' } = {}) {
  const matches = markets.map((m) => ({
    home: { name: m.game.split(' vs ')[0] },
    away: { name: m.game.split(' vs ')[1] },
    gameDate: m.kickoff,
    market: m,
  }));
  return snapshotFromRun({
    approvedOpps: approved,
    vetoedOpps: vetoed,
    rawOpportunities: raw,
    matches,
    seguros,
    runAt,
  });
}

// ---- Claves y lados ----

test('oppKey es estable: mismo partido+tipo+pick, distinta cuota', () => {
  assert.equal(oppKey(mkOpp()), oppKey(mkOpp({ odds: 2.05 })));
  assert.notEqual(oppKey(mkOpp()), oppKey(mkOpp({ pick: 'Barcelona ML' })));
});

test('pickSide deduce el lado del modelo como rlmDetector', () => {
  assert.equal(pickSide('Real Madrid ML', 'ML LOCAL', 'Real Madrid', 'Barcelona'), 'home');
  assert.equal(pickSide('Barcelona ML', 'ML VISITANTE', 'Real Madrid', 'Barcelona'), 'away');
  assert.equal(pickSide('OVER 2.5', 'TOTALES', 'Real Madrid', 'Barcelona'), null);
  assert.equal(pickSide('Real Madrid -1.5 AH', 'AH', 'Real Madrid', 'Barcelona'), 'home');
  assert.equal(splitGame('Real Madrid vs Barcelona')[0], 'Real Madrid');
});

// ---- snapshotFromRun ----

test('snapshot clasifica aprobada/vetada/cruda y guarda el motivo del veto', () => {
  const approved = mkOpp();
  const vetoed = { ...mkOpp({ pick: 'Barcelona ML', type: 'ML VISITANTE' }), vetoReason: 'ev_below_min', vetoDetail: 'EV 1.2% < 2.0%' };
  const rawOnly = mkOpp({ pick: 'OVER 2.5', type: 'TOTALES' });
  const s = snapWith({
    approved: [approved],
    vetoed: [vetoed],
    raw: [approved, vetoed, rawOnly],
    markets: [mkMarket()],
  });
  assert.equal(s.approvedCount, 1);
  assert.equal(s.vetoedCount, 1);
  assert.equal(s.opps[oppKey(approved)].status, 'approved');
  assert.equal(s.opps[oppKey(vetoed)].status, 'vetoed');
  assert.equal(s.opps[oppKey(vetoed)].vetoReason, 'ev_below_min');
  assert.equal(s.opps[oppKey(rawOnly)].status, 'raw');
  assert.equal(s.markets['Real Madrid vs Barcelona'].hasMarket, true);
});

// ---- T1 / T2 ----

test('T1 dispara vetado→aprobado y nuevo→aprobado; no dispara aprobado→aprobado', () => {
  const prev = snapWith({
    vetoed: [{ ...mkOpp(), vetoReason: 'ev_below_min', vetoDetail: 'EV 1.0%' }],
    raw: [mkOpp()],
    markets: [mkMarket()],
  });
  const curr = snapWith({
    approved: [mkOpp({ odds: 1.95, evPct: 6 })],
    raw: [mkOpp({ odds: 1.95, evPct: 6 })],
    markets: [mkMarket({ homeOdds: 1.95 })],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  const { triggers } = evaluateTriggers(prev, curr);
  assert.equal(triggers.filter((t) => t.id === 'T1').length, 1);
  assert.match(triggers[0].detail, /antes vetado: ev_below_min/);

  // Sin cambio: aprobado sigue aprobado → silencio.
  const { triggers: t2 } = evaluateTriggers(curr, { ...curr, runAt: '2026-12-06T20:00:00.000Z' });
  assert.equal(t2.filter((x) => x.id === 'T1').length, 0);
});

test('T2 dispara aprobado→vetado con el motivo nuevo', () => {
  const prev = snapWith({
    approved: [mkOpp()],
    raw: [mkOpp()],
    markets: [mkMarket()],
  });
  const curr = snapWith({
    vetoed: [{ ...mkOpp(), vetoReason: 'rlm_trap', vetoDetail: 'steam en contra' }],
    raw: [mkOpp()],
    markets: [mkMarket()],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  const { triggers } = evaluateTriggers(prev, curr);
  assert.equal(triggers.filter((t) => t.id === 'T2').length, 1);
  assert.match(triggers[0].detail, /rlm_trap/);
});

// ---- Formato T1: probabilidad del motor y datos completos ----

test('snapshot guarda prob cal/cruda aunque el motor las entregue como texto con %', () => {
  // El motor deja opp.prob = "54.1%" (string con %) tras la calibración
  // Platt; Number("54.1%") es NaN y el snapshot las perdía (todas en null).
  const engineOpp = { ...mkOpp(), prob: '54.1%', rawProb: '63.5%' };
  const s = snapWith({
    approved: [engineOpp],
    raw: [engineOpp],
    markets: [mkMarket()],
  });
  const snap = s.opps[oppKey(engineOpp)];
  assert.equal(snap.prob, 54.1);
  assert.equal(snap.rawProb, 63.5);
});

test('T1 incluye partido, mercado, pick, prob cal/cruda, EV e inicio CDMX', () => {
  const bulls = {
    ...mkOpp(),
    game: 'Chicago Bulls vs Brooklyn Nets',
    type: '🏀 TOTALES NBA (OVER)',
    pick: 'OVER 228.5 Pts',
    odds: 1.89,
    prob: '54.1%',
    rawProb: '63.5%',
    evPct: 8.5,
  };
  const market = mkMarket({
    game: 'Chicago Bulls vs Brooklyn Nets',
    kickoff: '2026-12-08T01:00:00.000Z', // 07/12 19:00 CDMX
    homeOdds: 1.62,
    awayOdds: 2.36,
    openHome: null,
    openAway: null,
  });
  const prev = snapWith({ raw: [], markets: [market] });
  const curr = snapWith({
    approved: [bulls],
    raw: [bulls],
    markets: [market],
    runAt: '2026-12-07T17:00:00.000Z',
  });
  const { triggers } = evaluateTriggers(prev, curr);
  const t1 = triggers.find((t) => t.id === 'T1');
  assert.ok(t1, 'debe disparar T1');
  assert.match(t1.detail, /Chicago Bulls vs Brooklyn Nets/);
  assert.match(t1.detail, /TOTALES NBA \(OVER\)/);
  assert.match(t1.detail, /OVER 228\.5 Pts/);
  assert.match(t1.detail, /@1\.89/);
  assert.match(t1.detail, /cal 54\.1% \(cruda 63\.5%\)/);
  assert.match(t1.detail, /EV 8\.5%/);
  assert.match(t1.detail, /inicio 07\/12, 19:00/);
  assert.doesNotMatch(t1.detail, /\?%/);
});

test('T1 sin probabilidad legible dice "cal no disponible", nunca "?%"', () => {
  const noProb = { ...mkOpp(), prob: null, rawProb: null };
  const prev = snapWith({ raw: [], markets: [mkMarket()] });
  const curr = snapWith({
    approved: [noProb],
    raw: [noProb],
    markets: [mkMarket()],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  const { triggers } = evaluateTriggers(prev, curr);
  const t1 = triggers.find((t) => t.id === 'T1');
  assert.ok(t1, 'debe disparar T1');
  assert.match(t1.detail, /cal no disponible/);
  assert.doesNotMatch(t1.detail, /\?%/);
});

test('T5 mantiene formato completo y sin "?%"', () => {
  const prev = snapWith({ raw: [], markets: [mkMarket()], seguros: [] });
  const curr = snapWith({
    raw: [],
    markets: [mkMarket()],
    seguros: [mkSeguro()],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  const t5 = evaluateTriggers(prev, curr).triggers.find((t) => t.id === 'T5');
  assert.ok(t5, 'debe disparar T5');
  assert.match(t5.detail, /Real Madrid ML @1\.26 \| cal 62%/);
  assert.doesNotMatch(t5.detail, /\?%/);
});

// ---- T6 ----

test('T6 dispara con deriva ≥10% de cuota o ≥5 pp de EV; no con movimientos chicos', () => {
  const prev = snapWith({
    approved: [mkOpp({ odds: 1.9, evPct: 8 })],
    raw: [mkOpp({ odds: 1.9, evPct: 8 })],
    markets: [mkMarket()],
  });
  // Deriva chica: +2.6% cuota, +1 pp EV → silencio.
  const small = snapWith({
    approved: [mkOpp({ odds: 1.95, evPct: 9 })],
    raw: [mkOpp({ odds: 1.95, evPct: 9 })],
    markets: [mkMarket({ homeOdds: 1.95 })],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  assert.equal(evaluateTriggers(prev, small).triggers.filter((t) => t.id === 'T6').length, 0);
  // Deriva grande de cuota: 1.90 → 2.10 (+10.5%) → dispara.
  const big = snapWith({
    approved: [mkOpp({ odds: 2.1, evPct: 9 })],
    raw: [mkOpp({ odds: 2.1, evPct: 9 })],
    markets: [mkMarket({ homeOdds: 2.1 })],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  assert.equal(evaluateTriggers(prev, big).triggers.filter((t) => t.id === 'T6').length, 1);
  // Deriva grande de EV: 8% → 14% (+6 pp) con cuota casi igual → dispara.
  const bigEv = snapWith({
    approved: [mkOpp({ odds: 1.92, evPct: 14 })],
    raw: [mkOpp({ odds: 1.92, evPct: 14 })],
    markets: [mkMarket({ homeOdds: 1.92 })],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  assert.equal(evaluateTriggers(prev, bigEv).triggers.filter((t) => t.id === 'T6').length, 1);
});

test('T6 acumula la deriva contra el baseline: 6% + 6% dispara aunque ningún salto pase 10%', () => {
  const prev = snapWith({
    approved: [mkOpp({ odds: 1.9, evPct: 8 })],
    raw: [mkOpp({ odds: 1.9, evPct: 8 })],
    markets: [mkMarket()],
  });
  const step1 = snapWith({
    approved: [mkOpp({ odds: 2.01, evPct: 8 })],
    raw: [mkOpp({ odds: 2.01, evPct: 8 })],
    markets: [mkMarket({ homeOdds: 2.01 })],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  const r1 = evaluateTriggers(prev, step1);
  assert.equal(r1.triggers.filter((t) => t.id === 'T6').length, 0);
  const step2 = snapWith({
    approved: [mkOpp({ odds: 2.13, evPct: 8 })],
    raw: [mkOpp({ odds: 2.13, evPct: 8 })],
    markets: [mkMarket({ homeOdds: 2.13 })],
    runAt: '2026-12-06T20:00:00.000Z',
  });
  // Baseline 1.90 → 2.13 = +12.1% acumulado → dispara.
  const r2 = evaluateTriggers(r1.nextState, step2);
  assert.equal(r2.triggers.filter((t) => t.id === 'T6').length, 1);
});

// ---- T3 ----

test('T3 dispara con steam hacia el lado del modelo en veto solo por EV; no con veto por candado ni steam al rival', () => {
  const vetoedEv = { ...mkOpp(), vetoReason: 'ev_below_min', vetoDetail: 'EV 1.0%' };
  const prev = snapWith({
    vetoed: [vetoedEv],
    raw: [vetoedEv],
    markets: [mkMarket({ homeDropPct: 0, isSteamMove: false })],
  });
  const curr = snapWith({
    vetoed: [vetoedEv],
    raw: [vetoedEv],
    markets: [mkMarket({ homeDropPct: 6.2, isSteamMove: true, steamTeam: 'Real Madrid', steamDropPct: 6.2, homeOdds: 1.78 })],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  const { triggers } = evaluateTriggers(prev, curr);
  const t3 = triggers.filter((t) => t.id === 'T3');
  assert.equal(t3.length, 1);
  assert.match(t3[0].detail, /NO es RLM confirmado/);
  assert.match(t3[0].action, /Candidata de pierna/);

  // Steam hacia el rival: no dispara.
  const rival = snapWith({
    vetoed: [vetoedEv],
    raw: [vetoedEv],
    markets: [mkMarket({ awayDropPct: 7, isSteamMove: true, steamTeam: 'Barcelona', steamDropPct: 7 })],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  assert.equal(evaluateTriggers(prev, rival).triggers.filter((t) => t.id === 'T3').length, 0);

  // Veto por candado (rlm_trap): aunque haya steam a favor, no dispara.
  const vetoedLock = { ...mkOpp(), vetoReason: 'rlm_trap', vetoDetail: 'steam en contra' };
  const prevLock = snapWith({
    vetoed: [vetoedLock],
    raw: [vetoedLock],
    markets: [mkMarket({ homeDropPct: 0 })],
  });
  const currLock = snapWith({
    vetoed: [vetoedLock],
    raw: [vetoedLock],
    markets: [mkMarket({ homeDropPct: 6.2, isSteamMove: true, steamTeam: 'Real Madrid' })],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  assert.equal(evaluateTriggers(prevLock, currLock).triggers.filter((t) => t.id === 'T3').length, 0);
});

test('T3 no re-dispara mientras el steam persiste; sí si se profundiza ≥3 pp', () => {
  const vetoedEv = { ...mkOpp(), vetoReason: 'ev_below_min', vetoDetail: 'EV 1.0%' };
  const prev = snapWith({
    vetoed: [vetoedEv],
    raw: [vetoedEv],
    markets: [mkMarket({ homeDropPct: 0 })],
  });
  const curr = snapWith({
    vetoed: [vetoedEv],
    raw: [vetoedEv],
    markets: [mkMarket({ homeDropPct: 6.2, isSteamMove: true, steamTeam: 'Real Madrid' })],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  const r1 = evaluateTriggers(prev, curr);
  assert.equal(r1.triggers.filter((t) => t.id === 'T3').length, 1);
  // Misma caída una hora después → silencio.
  const same = snapWith({
    vetoed: [vetoedEv],
    raw: [vetoedEv],
    markets: [mkMarket({ homeDropPct: 6.2, isSteamMove: true, steamTeam: 'Real Madrid' })],
    runAt: '2026-12-06T20:00:00.000Z',
  });
  assert.equal(evaluateTriggers(r1.nextState, same).triggers.filter((t) => t.id === 'T3').length, 0);
  // Se profundiza a 9.5% (+3.3 pp) → re-dispara.
  const deeper = snapWith({
    vetoed: [vetoedEv],
    raw: [vetoedEv],
    markets: [mkMarket({ homeDropPct: 9.5, isSteamMove: true, steamTeam: 'Real Madrid' })],
    runAt: '2026-12-06T20:00:00.000Z',
  });
  assert.equal(evaluateTriggers(r1.nextState, deeper).triggers.filter((t) => t.id === 'T3').length, 1);
});

// ---- T4 ----

test('T4 dispara cuando aparece mercado; no cuando ya había ni si T1 ya avisó ese partido', () => {
  const prev = snapWith({
    raw: [],
    markets: [mkMarket({ hasMarket: false, homeOdds: null, awayOdds: null, openHome: null, openAway: null })],
  });
  const curr = snapWith({
    raw: [],
    markets: [mkMarket()],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  const { triggers } = evaluateTriggers(prev, curr);
  assert.equal(triggers.filter((t) => t.id === 'T4').length, 1);
  // Segunda corrida con mercado: silencio.
  const again = snapWith({
    raw: [],
    markets: [mkMarket()],
    runAt: '2026-12-06T20:00:00.000Z',
  });
  assert.equal(evaluateTriggers(curr, again).triggers.filter((t) => t.id === 'T4').length, 0);
});

// ---- T5 ----

test('T5 dispara Seguro nuevo y Seguro que sale de rango; no por partido ya empezado', () => {
  const prev = snapWith({
    raw: [],
    markets: [mkMarket()],
    seguros: [mkSeguro()],
  });
  // Nuevo Seguro de otro equipo.
  const currNew = snapWith({
    raw: [],
    markets: [mkMarket()],
    seguros: [mkSeguro(), mkSeguro({ game: 'Sevilla vs Valencia', team: 'Sevilla' })],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  const tNew = evaluateTriggers(prev, currNew).triggers.filter((t) => t.id === 'T5');
  assert.equal(tNew.length, 1);
  assert.match(tNew[0].title, /Nuevo Seguro/);

  // El Seguro sale de la lista con el partido aún por jugar → en riesgo.
  const currDrop = snapWith({
    raw: [],
    markets: [mkMarket()],
    seguros: [],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  const tDrop = evaluateTriggers(prev, currDrop).triggers.filter((t) => t.id === 'T5');
  assert.equal(tDrop.length, 1);
  assert.match(tDrop[0].title, /en riesgo/);

  // El Seguro sale porque el partido ya empezó → silencio.
  const started = snapWith({
    raw: [],
    markets: [mkMarket()],
    seguros: [],
    runAt: '2026-12-07T21:00:00.000Z',
  });
  assert.equal(evaluateTriggers(prev, started).triggers.filter((t) => t.id === 'T5').length, 0);
});

// ---- T7 ----

test('T7 vigila piernas de boleto activo: se alarga ≥5% bandera, se acorta ≥5% nota; sin boleto se salta', () => {
  const ticket = {
    name: 'Parlay prueba',
    legs: [{ game: 'Real Madrid vs Barcelona', team: 'Real Madrid', pick: 'Real Madrid ML', odds: 1.9 }],
  };
  const base = snapWith({
    raw: [],
    markets: [mkMarket()],
    runAt: '2026-12-06T18:00:00.000Z',
  });
  base.activeTicket = ticket;
  // La pierna se alarga 1.90 → 2.05 (+7.9%) → bandera.
  const longer = snapWith({
    raw: [],
    markets: [mkMarket({ homeOdds: 2.05 })],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  longer.activeTicket = ticket;
  const r1 = evaluateTriggers(base, longer);
  const t7 = r1.triggers.filter((t) => t.id === 'T7');
  assert.equal(t7.length, 1);
  assert.match(t7[0].title, /en riesgo/);

  // Sin cambio material una hora después → silencio.
  const same = snapWith({
    raw: [],
    markets: [mkMarket({ homeOdds: 2.05 })],
    runAt: '2026-12-06T20:00:00.000Z',
  });
  same.activeTicket = ticket;
  assert.equal(evaluateTriggers(r1.nextState, same).triggers.filter((t) => t.id === 'T7').length, 0);

  // Sin boleto activo (ni en opts ni en el estado previo) → T7 se salta.
  const baseNoTicket = snapWith({
    raw: [],
    markets: [mkMarket()],
    runAt: '2026-12-06T18:00:00.000Z',
  });
  const noTicket = evaluateTriggers(baseNoTicket, longer, { activeTicket: null });
  assert.equal(noTicket.meta.skippedT7, 'sin boleto activo');
  assert.equal(noTicket.triggers.filter((t) => t.id === 'T7').length, 0);
});

// ---- Baseline y formato ----

test('Primera corrida (sin estado previo) es baseline: silencio y sin disparadores', () => {
  const curr = snapWith({
    approved: [mkOpp()],
    raw: [mkOpp()],
    markets: [mkMarket()],
    seguros: [mkSeguro()],
  });
  const { triggers, meta } = evaluateTriggers(null, curr);
  assert.equal(triggers.length, 0);
  assert.equal(meta.baseline, true);
});

test('formatAlert produce un solo mensaje con antes→ahora y tope de 5', () => {
  const triggers = Array.from({ length: 7 }, (_, i) => ({
    id: 'T1', game: `Equipo A vs Equipo B`, pick: `Pick ${i}`, title: 'Nuevo pick aprobado',
    detail: `Detalle ${i}`, action: 'Revisar.',
  }));
  const text = formatAlert(triggers);
  assert.match(text, /ESCÁNER/);
  assert.match(text, /y 2 disparador\(es\) más/);
  assert.match(text, /despacho oficial sigue siendo 9:30 \/ 15:30/);
  assert.equal((text.match(/\[T1\]/g) || []).length, 5);
});
