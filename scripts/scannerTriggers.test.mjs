// scripts/scannerTriggers.test.mjs — Tests del escáner de oportunidades v1.
// Lógica pura (sin red, sin motor): disparadores T1–T7, snapshot y formato.
// node --test scripts/scannerTriggers.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  oppKey,
  seguroKey,
  pickSide,
  totalDirection,
  lineMoveTowardSide,
  probFloorFor,
  splitGame,
  snapshotFromRun,
  evaluateTriggers,
  formatAlert,
  selectPrecheckCandidates,
  evaluatePrecheckEntry,
  formatPrecheckAlert,
  precheckChangeSignature,
  applyReportedPrecheckChanges,
  PRECHECK_T5_OUT_OF_RANGE_REASON,
  expireAlertedPicks,
  upsertAlertedPick,
  bumpFailures,
  markAlertedPickResolved,
  formatAlertedList,
} from './scannerTriggers.mjs';

const PLAYED_CLI = process.env.SCANNER_PLAYED_CLI || '/home/hatch/workspace/goals/stats-ai-pro-tipster-platform/hidden_files/scanner-played.mjs';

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

// ---- Registro alertedPicks (WORK 1) ----

const mkAlertedEntry = (over = {}) => ({
  key: oppKey(mkOpp()),
  triggerId: 'T1',
  game: 'Real Madrid vs Barcelona',
  pick: 'Real Madrid ML',
  type: 'ML LOCAL',
  odds: 1.9,
  prob: 58,
  rawProb: 65,
  ev: 8,
  kickoff: '2026-12-07T20:00:00.000Z',
  firstAlertedAt: '2026-12-06T19:00:00.000Z',
  lastAlertedAt: '2026-12-06T19:00:00.000Z',
  alertCount: 1,
  status: 'alerted',
  preCheckedAt: null,
  resolvedAt: null,
  ledgerId: null,
  ...over,
});

test('alertedPicks: T1 y T5-nuevo registran entradas; T5-riesgo no crea entrada', () => {
  const prev = snapWith({
    vetoed: [{ ...mkOpp(), vetoReason: 'ev_below_min', vetoDetail: 'EV 1.0%' }],
    raw: [mkOpp()],
    markets: [mkMarket()],
    seguros: [],
  });
  const curr = snapWith({
    approved: [mkOpp({ odds: 1.95, evPct: 6 })],
    raw: [mkOpp({ odds: 1.95, evPct: 6 })],
    markets: [mkMarket({ homeOdds: 1.95 })],
    seguros: [mkSeguro()],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  const { nextState } = evaluateTriggers(prev, curr);
  const reg = nextState.alertedPicks;
  assert.equal(Object.keys(reg).length, 2);
  const t1 = reg[oppKey(mkOpp())];
  assert.equal(t1.triggerId, 'T1');
  assert.equal(t1.status, 'alerted');
  assert.equal(t1.alertCount, 1);
  assert.equal(t1.odds, 1.95);
  assert.equal(t1.ev, 6);
  assert.equal(t1.kickoff, '2026-12-07T20:00:00.000Z');
  assert.equal(t1.firstAlertedAt, '2026-12-06T19:00:00.000Z');
  assert.equal(t1.preCheckedAt, null);
  const t5 = reg[seguroKey(mkSeguro())];
  assert.equal(t5.triggerId, 'T5');
  assert.equal(t5.pick, 'Real Madrid ML');
  assert.equal(t5.type, 'SEGURO');
  assert.equal(t5.prob, 62);

  // T5-riesgo (el Seguro sale de rango): no crea entrada nueva.
  const prevRisk = snapWith({
    raw: [], markets: [mkMarket()], seguros: [mkSeguro()],
  });
  prevRisk.alertedPicks = {};
  const currRisk = snapWith({
    raw: [], markets: [mkMarket()], seguros: [],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  const rRisk = evaluateTriggers(prevRisk, currRisk);
  assert.equal(rRisk.triggers.filter((t) => t.id === 'T5').length, 1);
  assert.equal(Object.keys(rRisk.nextState.alertedPicks).length, 0);
});

test('alertedPicks: re-disparo actualiza sin duplicar (alertCount 2, mismo firstAlertedAt)', () => {
  const prev = snapWith({
    vetoed: [{ ...mkOpp(), vetoReason: 'ev_below_min', vetoDetail: 'EV 1.0%' }],
    raw: [mkOpp()],
    markets: [mkMarket()],
    seguros: [],
  });
  const curr1 = snapWith({
    approved: [mkOpp({ odds: 1.95, evPct: 6 })],
    raw: [mkOpp({ odds: 1.95, evPct: 6 })],
    markets: [mkMarket({ homeOdds: 1.95 })],
    seguros: [mkSeguro()],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  const r1 = evaluateTriggers(prev, curr1);
  assert.equal(Object.keys(r1.nextState.alertedPicks).length, 2);

  // Vuelve a vetarse (T2) y luego se aprueba de nuevo (T1): misma clave.
  const curr2 = snapWith({
    vetoed: [{ ...mkOpp(), vetoReason: 'rlm_trap', vetoDetail: 'steam en contra' }],
    raw: [mkOpp()],
    markets: [mkMarket()],
    seguros: [mkSeguro()],
    runAt: '2026-12-06T20:00:00.000Z',
  });
  const r2 = evaluateTriggers(r1.nextState, curr2);
  assert.equal(r2.nextState.alertedPicks[oppKey(mkOpp())].alertCount, 1);
  const curr3 = snapWith({
    approved: [mkOpp({ odds: 1.92, evPct: 7 })],
    raw: [mkOpp({ odds: 1.92, evPct: 7 })],
    markets: [mkMarket({ homeOdds: 1.92 })],
    seguros: [mkSeguro()],
    runAt: '2026-12-06T21:00:00.000Z',
  });
  const r3 = evaluateTriggers(r2.nextState, curr3);
  const reg = r3.nextState.alertedPicks;
  assert.equal(Object.keys(reg).length, 2);
  const entry = reg[oppKey(mkOpp())];
  assert.equal(entry.alertCount, 2);
  assert.equal(entry.firstAlertedAt, '2026-12-06T19:00:00.000Z');
  assert.equal(entry.lastAlertedAt, '2026-12-06T21:00:00.000Z');
  assert.equal(entry.status, 'alerted');
});

test('alertedPicks: expira a kickoff+2h sin resolver; antes no', () => {
  const key = oppKey(mkOpp());
  const prev = snapWith({
    raw: [mkOpp()], markets: [mkMarket()],
    runAt: '2026-12-06T18:00:00.000Z',
  });
  prev.alertedPicks = {
    [key]: mkAlertedEntry({ kickoff: '2026-12-06T18:00:00.000Z' }),
    'otro||x||y': mkAlertedEntry({
      key: 'otro||x||y', game: 'Otro vs Rival', kickoff: '2026-12-06T20:00:00.000Z',
    }),
  };
  // Corrida a las 21:00: la primera (kickoff 18:00 + 2h = 20:00) expiró;
  // la segunda (kickoff 20:00 + 2h = 22:00) sigue alertada.
  const curr = snapWith({
    raw: [mkOpp()], markets: [mkMarket()],
    runAt: '2026-12-06T21:00:00.000Z',
  });
  const { nextState } = evaluateTriggers(prev, curr);
  assert.equal(nextState.alertedPicks[key].status, 'expired');
  assert.equal(nextState.alertedPicks['otro||x||y'].status, 'alerted');

  // expireAlertedPicks directo: el límite es kickoff+2h exacto.
  const { alertedPicks, expiredKeys } = expireAlertedPicks(prev.alertedPicks, Date.parse('2026-12-06T20:00:00.000Z'));
  assert.deepEqual(expiredKeys, [key]);
  assert.equal(alertedPicks[key].status, 'expired');
});

// ---- Pre-chequeo: selección (WORK 2) ----

test('selectPrecheckCandidates: solo alertadas en ventana 45 min y sin chequeo reciente', () => {
  const nowMs = Date.parse('2026-12-07T18:30:00.000Z');
  const reg = {
    a: mkAlertedEntry({ key: 'a', kickoff: '2026-12-07T19:00:00.000Z' }),
    b: mkAlertedEntry({ key: 'b', kickoff: '2026-12-07T19:30:00.000Z' }),
    c: mkAlertedEntry({ key: 'c', kickoff: '2026-12-07T18:20:00.000Z' }),
    d: mkAlertedEntry({ key: 'd', kickoff: '2026-12-07T19:00:00.000Z', preCheckedAt: '2026-12-07T18:20:00.000Z' }),
    e: mkAlertedEntry({ key: 'e', kickoff: '2026-12-07T19:00:00.000Z', preCheckedAt: '2026-12-07T18:00:00.000Z' }),
    f: mkAlertedEntry({ key: 'f', kickoff: '2026-12-07T19:00:00.000Z', status: 'played', resolvedAt: '2026-12-07T18:00:00.000Z' }),
    g: mkAlertedEntry({ key: 'g', kickoff: '2026-12-07T19:00:00.000Z', status: 'expired' }),
  };
  const selected = selectPrecheckCandidates(reg, nowMs);
  assert.deepEqual(selected.map((s) => s.key), ['a', 'e']);
});

// ---- Pre-chequeo: evaluación ----

test('evaluatePrecheckEntry T1: vetado / EV bajo piso / cuota ≥10% / prob bajo piso son cambio material; si no, sigue firme', () => {
  const entry = mkAlertedEntry();
  const nowMs = Date.parse('2026-12-06T19:30:00.000Z');

  // Vetado ahora.
  const vetoed = snapWith({
    vetoed: [{ ...mkOpp(), vetoReason: 'rlm_trap', vetoDetail: 'steam en contra' }],
    raw: [mkOpp()],
    markets: [mkMarket()],
    runAt: '2026-12-06T19:30:00.000Z',
  });
  const rVeto = evaluatePrecheckEntry(entry, vetoed, { nowMs });
  assert.equal(rVeto.checked, true);
  assert.equal(rVeto.stands, false);
  assert.match(rVeto.reasons.join(' '), /vetado ahora: rlm_trap/);

  // EV bajo el piso (sigue aprobado, EV 1.5%).
  const lowEv = snapWith({
    approved: [mkOpp({ evPct: 1.5 })],
    raw: [mkOpp({ evPct: 1.5 })],
    markets: [mkMarket()],
    runAt: '2026-12-06T19:30:00.000Z',
  });
  const rEv = evaluatePrecheckEntry(entry, lowEv, { nowMs });
  assert.equal(rEv.stands, false);
  assert.match(rEv.reasons.join(' '), /bajo el piso de 2%/);

  // Cuota movida ≥10% (1.90 → 2.10).
  const moved = snapWith({
    approved: [mkOpp({ odds: 2.1 })],
    raw: [mkOpp({ odds: 2.1 })],
    markets: [mkMarket({ homeOdds: 2.1 })],
    runAt: '2026-12-06T19:30:00.000Z',
  });
  const rOdds = evaluatePrecheckEntry(entry, moved, { nowMs });
  assert.equal(rOdds.stands, false);
  assert.match(rOdds.reasons.join(' '), /cuota @1\.9 → @2\.1/);

  // Prob bajo su piso: pick de totales, prob 50% < 53%.
  const totalsEntry = mkAlertedEntry({
    key: 'Chicago Bulls vs Brooklyn Nets||🏀 TOTALES NBA (OVER)||OVER 228.5 Pts',
    game: 'Chicago Bulls vs Brooklyn Nets',
    pick: 'OVER 228.5 Pts',
    type: '🏀 TOTALES NBA (OVER)',
    odds: 1.89, prob: 54.8, rawProb: 64.6, ev: 8.5,
    kickoff: '2026-12-08T01:00:00.000Z',
  });
  const totalsLow = snapWith({
    approved: [{
      ...mkOpp(),
      game: 'Chicago Bulls vs Brooklyn Nets',
      type: '🏀 TOTALES NBA (OVER)',
      pick: 'OVER 228.5 Pts',
      odds: 1.89, prob: 50, rawProb: 59, evPct: 3,
    }],
    raw: [{
      ...mkOpp(),
      game: 'Chicago Bulls vs Brooklyn Nets',
      type: '🏀 TOTALES NBA (OVER)',
      pick: 'OVER 228.5 Pts',
      odds: 1.89, prob: 50, rawProb: 59, evPct: 3,
    }],
    markets: [mkMarket({ game: 'Chicago Bulls vs Brooklyn Nets', kickoff: '2026-12-08T01:00:00.000Z' })],
    runAt: '2026-12-06T19:30:00.000Z',
  });
  const rProb = evaluatePrecheckEntry(totalsEntry, totalsLow, { nowMs });
  assert.equal(rProb.stands, false);
  assert.match(rProb.reasons.join(' '), /bajo su piso de 53%/);
  assert.equal(probFloorFor({ pick: 'OVER 228.5 Pts', odds: 1.89 }), 53);
  assert.equal(probFloorFor({ pick: 'Real Madrid ML', odds: 1.9 }), 54);
  assert.equal(probFloorFor({ pick: 'Real Madrid ML', odds: 1.6 }), 58);

  // Sigue firme: mismo pick, misma cuota, EV y prob sobre pisos.
  const same = snapWith({
    approved: [mkOpp()],
    raw: [mkOpp()],
    markets: [mkMarket()],
    runAt: '2026-12-06T19:30:00.000Z',
  });
  const rStands = evaluatePrecheckEntry(entry, same, { nowMs });
  assert.equal(rStands.checked, true);
  assert.equal(rStands.stands, true);
  assert.deepEqual(rStands.reasons, []);

  // Sin datos: la oportunidad ya no aparece.
  const empty = snapWith({ raw: [], markets: [mkMarket()], runAt: '2026-12-06T19:30:00.000Z' });
  const rNoData = evaluatePrecheckEntry(entry, empty, { nowMs });
  assert.equal(rNoData.checked, false);
  assert.equal(rNoData.stands, null);
});

test('evaluatePrecheckEntry T5: fuera de rango es cambio material; dentro, sigue firme', () => {
  const entry = {
    key: seguroKey(mkSeguro()),
    triggerId: 'T5',
    game: 'Real Madrid vs Barcelona',
    pick: 'Real Madrid ML',
    type: 'SEGURO',
    odds: 1.26, prob: 62, rawProb: null, ev: -21,
    kickoff: '2026-12-07T20:00:00.000Z',
    firstAlertedAt: '2026-12-06T19:00:00.000Z',
    lastAlertedAt: '2026-12-06T19:00:00.000Z',
    alertCount: 1, status: 'alerted', preCheckedAt: null, resolvedAt: null, ledgerId: null,
  };
  const nowMs = Date.parse('2026-12-06T19:30:00.000Z');

  // Salió de la lista (partido aún por jugar).
  const gone = snapWith({ raw: [], markets: [mkMarket()], seguros: [], runAt: '2026-12-06T19:30:00.000Z' });
  const rGone = evaluatePrecheckEntry(entry, gone, { nowMs });
  assert.equal(rGone.stands, false);
  assert.match(rGone.reasons.join(' '), /salió de la lista de Seguros/);

  // Cuota fuera de rango (1.55).
  const highOdds = snapWith({
    raw: [], markets: [mkMarket()], seguros: [mkSeguro({ odds: 1.55 })],
    runAt: '2026-12-06T19:30:00.000Z',
  });
  const rOdds = evaluatePrecheckEntry(entry, highOdds, { nowMs });
  assert.equal(rOdds.stands, false);
  assert.match(rOdds.reasons.join(' '), /fuera de 1\.13–1\.50/);

  // Cal bajo 55%.
  const lowCal = snapWith({
    raw: [], markets: [mkMarket()], seguros: [mkSeguro({ calProb: 52 })],
    runAt: '2026-12-06T19:30:00.000Z',
  });
  const rCal = evaluatePrecheckEntry(entry, lowCal, { nowMs });
  assert.equal(rCal.stands, false);
  assert.match(rCal.reasons.join(' '), /bajo 55%/);

  // Sigue firme.
  const same = snapWith({
    raw: [], markets: [mkMarket()], seguros: [mkSeguro()],
    runAt: '2026-12-06T19:30:00.000Z',
  });
  const rStands = evaluatePrecheckEntry(entry, same, { nowMs });
  assert.equal(rStands.checked, true);
  assert.equal(rStands.stands, true);
});

test('formatPrecheckAlert lleva cabecera propia y solo los cambios materiales', () => {
  const entry = mkAlertedEntry();
  const nowMs = Date.parse('2026-12-06T19:30:00.000Z');
  const vetoed = snapWith({
    vetoed: [{ ...mkOpp(), vetoReason: 'rlm_trap', vetoDetail: 'steam en contra' }],
    raw: [mkOpp()],
    markets: [mkMarket()],
    runAt: '2026-12-06T19:30:00.000Z',
  });
  const same = snapWith({
    approved: [mkOpp()],
    raw: [mkOpp()],
    markets: [mkMarket()],
    runAt: '2026-12-06T19:30:00.000Z',
  });
  const rChanged = evaluatePrecheckEntry(entry, vetoed, { nowMs });
  const rStands = evaluatePrecheckEntry(mkAlertedEntry({ key: 'otro||x||y', game: 'Otro vs Rival', pick: 'Otro ML' }), same, { nowMs });
  const text = formatPrecheckAlert([rChanged, { ...rStands, checked: true, stands: true, reasons: [] }], nowMs);
  assert.match(text, /RE-CHEQUEO PRE-INICIO/);
  assert.match(text, /rlm_trap/);
  assert.match(text, /1 siguen firmes/);
  assert.doesNotMatch(text, /ESCÁNER —/);
});

// ---- T3 totales y spreads por línea (WORK 3) ----

test('totalDirection y lineMoveTowardSide: semántica de totalDelta/spreadDeltaHome', () => {
  assert.equal(totalDirection('OVER 228.5 Pts', '🏀 TOTALES NBA (OVER)'), 'over');
  assert.equal(totalDirection('UNDER 232.5 Pts', '🏀 TOTALES NBA (UNDER)'), 'under');
  assert.equal(totalDirection('Real Madrid ML', 'ML LOCAL'), null);
  // Total: sube → OVER (+1.0), baja → UNDER.
  assert.deepEqual(
    lineMoveTowardSide({ totalOpen: 228.5, totalClose: 229.5, totalLine: 229.5 }, null, 'total', 'over'),
    { movePts: 1, currentLine: 229.5, baselineLine: 228.5, usedOpen: true },
  );
  assert.equal(lineMoveTowardSide({ totalOpen: 232.5, totalClose: 231.5, totalLine: 231.5 }, null, 'total', 'under').movePts, 1);
  assert.equal(lineMoveTowardSide({ totalOpen: 228.5, totalClose: 227.5, totalLine: 227.5 }, null, 'total', 'over').movePts, -1);
  // Spread del local: -1.5 → -2.5 favorece al local (+1.0); -1.5 → -0.5 favorece al visitante.
  assert.equal(lineMoveTowardSide({ spreadHomeOpen: -1.5, spreadHomeClose: -2.5, spreadLine: -2.5 }, null, 'spread', 'home').movePts, 1);
  assert.equal(lineMoveTowardSide({ spreadHomeOpen: -1.5, spreadHomeClose: -0.5, spreadLine: -0.5 }, null, 'spread', 'away').movePts, 1);
  assert.equal(lineMoveTowardSide({ spreadHomeOpen: -1.5, spreadHomeClose: -2.5, spreadLine: -2.5 }, null, 'spread', 'away').movePts, -1);
  // Sin línea actual o sin baseline: null (no se dispara).
  assert.equal(lineMoveTowardSide({ totalOpen: null, totalClose: 229.5, totalLine: 229.5 }, null, 'total', 'over'), null);
  assert.equal(lineMoveTowardSide({ totalOpen: null, totalClose: null, totalLine: null }, null, 'total', 'over'), null);
  // Sin apertura, la primera línea observada (lineRef) es el baseline.
  assert.equal(lineMoveTowardSide({ totalLine: 230 }, { total: 228.5, spread: null }, 'total', 'over').movePts, 1.5);
});

test('T3 totales con apertura: dispara hacia el lado, no en contra, no sin datos, no por prob_below_min', () => {
  const overOpp = {
    ...mkOpp(),
    game: 'Chicago Bulls vs Brooklyn Nets',
    type: '🏀 TOTALES NBA (OVER)',
    pick: 'OVER 228.5 Pts',
    odds: 1.89, prob: 51, rawProb: 59, evPct: 1.2,
  };
  const overVeto = { ...overOpp, vetoReason: 'ev_below_min', vetoDetail: 'EV 1.2% < 2%' };
  const mkt = (over = {}) => mkMarket({
    game: 'Chicago Bulls vs Brooklyn Nets',
    kickoff: '2026-12-08T01:00:00.000Z',
    totalOpen: 228.5, totalClose: 228.5, totalLine: 228.5,
    ...over,
  });
  // La línea sube 228.5 → 229.5 (+1.0 hacia OVER): dispara.
  const prev = snapWith({ vetoed: [overVeto], raw: [overVeto], markets: [mkt()] });
  const curr = snapWith({
    vetoed: [overVeto], raw: [overVeto],
    markets: [mkt({ totalClose: 229.5, totalLine: 229.5 })],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  const t3 = evaluateTriggers(prev, curr).triggers.filter((t) => t.id === 'T3');
  assert.equal(t3.length, 1);
  assert.match(t3[0].detail, /línea del total se movió 1\.0 pts hacia el OVER/);
  assert.match(t3[0].detail, /228\.5 → 229\.5 vs apertura/);
  assert.match(t3[0].action, /Candidata de pierna/);

  // La línea baja (en contra del OVER): no dispara.
  const against = snapWith({
    vetoed: [overVeto], raw: [overVeto],
    markets: [mkt({ totalClose: 227.5, totalLine: 227.5 })],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  assert.equal(evaluateTriggers(prev, against).triggers.filter((t) => t.id === 'T3').length, 0);

  // UNDER con línea a la baja: dispara.
  const underOpp = { ...overOpp, type: '🏀 TOTALES NBA (UNDER)', pick: 'UNDER 232.5 Pts' };
  const underVeto = { ...underOpp, vetoReason: 'ev_below_min', vetoDetail: 'EV 1.2% < 2%' };
  const mktU = (over = {}) => mkMarket({
    game: 'Chicago Bulls vs Brooklyn Nets',
    kickoff: '2026-12-08T01:00:00.000Z',
    totalOpen: 232.5, totalClose: 232.5, totalLine: 232.5,
    ...over,
  });
  const prevU = snapWith({ vetoed: [underVeto], raw: [underVeto], markets: [mktU()] });
  const currU = snapWith({
    vetoed: [underVeto], raw: [underVeto],
    markets: [mktU({ totalClose: 231.5, totalLine: 231.5 })],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  assert.equal(evaluateTriggers(prevU, currU).triggers.filter((t) => t.id === 'T3').length, 1);

  // Sin datos de línea (sin apertura ni referencia): no dispara.
  const prevNo = snapWith({ vetoed: [overVeto], raw: [overVeto], markets: [mkt({ totalOpen: null, totalClose: null, totalLine: null })] });
  const currNo = snapWith({
    vetoed: [overVeto], raw: [overVeto],
    markets: [mkt({ totalOpen: null, totalClose: 229.5, totalLine: 229.5 })],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  assert.equal(evaluateTriggers(prevNo, currNo).triggers.filter((t) => t.id === 'T3').length, 0);

  // Veto por prob_below_min (no permitido): aunque la línea se mueva, no dispara.
  const probVeto = { ...overOpp, vetoReason: 'prob_below_min', vetoDetail: 'Prob 48% < 53%' };
  const prevP = snapWith({ vetoed: [probVeto], raw: [probVeto], markets: [mkt()] });
  const currP = snapWith({
    vetoed: [probVeto], raw: [probVeto],
    markets: [mkt({ totalClose: 229.5, totalLine: 229.5 })],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  assert.equal(evaluateTriggers(prevP, currP).triggers.filter((t) => t.id === 'T3').length, 0);
});

test('T3 spreads: dispara con spread hacia el lado; no en contra; no sin datos', () => {
  const homeSpread = {
    ...mkOpp(), type: '⚡ HÁNDICAP ASIÁTICO (-1.5)', pick: 'Real Madrid -1.5 (Gana por 2+ goles)',
    odds: 2.1, prob: 48.9, rawProb: 56, evPct: 3,
  };
  const homeVeto = { ...homeSpread, vetoReason: 'ev_below_min', vetoDetail: 'EV 1.0%' };
  const mkt = (over = {}) => mkMarket({
    spreadHomeOpen: -1.5, spreadHomeClose: -1.5, spreadLine: -1.5,
    ...over,
  });
  // Spread del local -1.5 → -2.5 (a favor del local): dispara.
  const prev = snapWith({ vetoed: [homeVeto], raw: [homeVeto], markets: [mkt()] });
  const curr = snapWith({
    vetoed: [homeVeto], raw: [homeVeto],
    markets: [mkt({ spreadHomeClose: -2.5, spreadLine: -2.5 })],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  const t3 = evaluateTriggers(prev, curr).triggers.filter((t) => t.id === 'T3');
  assert.equal(t3.length, 1);
  assert.match(t3[0].detail, /línea del spread se movió 1\.0 pts hacia Real Madrid/);

  // Pick del visitante con el mismo movimiento (a favor del local): no dispara.
  const awaySpread = { ...homeSpread, pick: 'Barcelona +1.5 (Cubre Línea)', type: '⚡ HÁNDICAP ASIÁTICO (+1.5)' };
  const awayVeto = { ...awaySpread, vetoReason: 'ev_below_min', vetoDetail: 'EV 1.0%' };
  const prevA = snapWith({ vetoed: [awayVeto], raw: [awayVeto], markets: [mkt()] });
  const currA = snapWith({
    vetoed: [awayVeto], raw: [awayVeto],
    markets: [mkt({ spreadHomeClose: -2.5, spreadLine: -2.5 })],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  assert.equal(evaluateTriggers(prevA, currA).triggers.filter((t) => t.id === 'T3').length, 0);

  // Pick del visitante con spread -1.5 → -0.5 (a favor del visitante): dispara.
  const currA2 = snapWith({
    vetoed: [awayVeto], raw: [awayVeto],
    markets: [mkt({ spreadHomeClose: -0.5, spreadLine: -0.5 })],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  assert.equal(evaluateTriggers(prevA, currA2).triggers.filter((t) => t.id === 'T3').length, 1);

  // Sin apertura ni referencia: no dispara.
  const prevNo = snapWith({ vetoed: [homeVeto], raw: [homeVeto], markets: [mkt({ spreadHomeOpen: null, spreadHomeClose: null, spreadLine: null })] });
  const currNo = snapWith({
    vetoed: [homeVeto], raw: [homeVeto],
    markets: [mkt({ spreadHomeOpen: null, spreadHomeClose: -2.5, spreadLine: -2.5 })],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  assert.equal(evaluateTriggers(prevNo, currNo).triggers.filter((t) => t.id === 'T3').length, 0);
});

test('T3 totales NBA sin apertura: usa la primera línea observada; no re-dispara sin profundizar ≥0.5', () => {
  const overOpp = {
    ...mkOpp(),
    game: 'Chicago Bulls vs Brooklyn Nets',
    type: '🏀 TOTALES NBA (OVER)',
    pick: 'OVER 228.5 Pts',
    odds: 1.89, prob: 51, rawProb: 59, evPct: 1.2,
  };
  const overVeto = { ...overOpp, vetoReason: 'consensus_votes', vetoDetail: '1/2 Votos' };
  // Mercado NBA: sin apertura ni deltas, solo línea actual (overUnder).
  const mktNba = (totalLine) => mkMarket({
    game: 'Chicago Bulls vs Brooklyn Nets',
    kickoff: '2026-12-08T01:00:00.000Z',
    totalOpen: null, totalClose: null, totalLine: null,
    overUnder: totalLine,
    homeOdds: 1.62, awayOdds: 2.36, openHome: null, openAway: null,
  });
  const prev0 = snapWith({ vetoed: [overVeto], raw: [overVeto], markets: [mktNba(228.5)] });
  const curr1 = snapWith({
    vetoed: [overVeto], raw: [overVeto], markets: [mktNba(228.5)],
    runAt: '2026-12-06T19:00:00.000Z',
  });
  const r1 = evaluateTriggers(prev0, curr1);
  assert.equal(r1.triggers.filter((t) => t.id === 'T3').length, 0);
  // La primera línea observada queda como referencia.
  assert.equal(r1.nextState.opps[oppKey(overOpp)].lineRef.total, 228.5);

  // La línea sube a 230.0 (+1.5 vs referencia): dispara.
  const curr2 = snapWith({
    vetoed: [overVeto], raw: [overVeto], markets: [mktNba(230)],
    runAt: '2026-12-06T20:00:00.000Z',
  });
  const r2 = evaluateTriggers(r1.nextState, curr2);
  const t3 = r2.triggers.filter((x) => x.id === 'T3');
  assert.equal(t3.length, 1);
  assert.match(t3[0].detail, /vs primera línea observada/);

  // Misma línea una hora después: silencio.
  const curr3 = snapWith({
    vetoed: [overVeto], raw: [overVeto], markets: [mktNba(230)],
    runAt: '2026-12-06T21:00:00.000Z',
  });
  assert.equal(evaluateTriggers(r2.nextState, curr3).triggers.filter((t) => t.id === 'T3').length, 0);

  // Se profundiza a 230.6 (+0.6 más allá de la alertada): re-dispara.
  const curr4 = snapWith({
    vetoed: [overVeto], raw: [overVeto], markets: [mktNba(230.6)],
    runAt: '2026-12-06T22:00:00.000Z',
  });
  assert.equal(evaluateTriggers(r2.nextState, curr4).triggers.filter((t) => t.id === 'T3').length, 1);
});

// ---- Fallos (WORK 4) ----

test('bumpFailures: primera del día count 1; segunda count 2; día nuevo reinicia a 1', () => {
  const first = bumpFailures(null, { date: '2026-12-07', error: 'todos los fetches fallaron', at: '2026-12-07T16:00:00.000Z' });
  assert.equal(first.failures.count, 1);
  assert.equal(first.isFirstFailureToday, true);
  assert.equal(first.failures.date, '2026-12-07');
  assert.equal(first.failures.lastError, 'todos los fetches fallaron');
  const second = bumpFailures(first.failures, { date: '2026-12-07', error: 'otro error', at: '2026-12-07T17:00:00.000Z' });
  assert.equal(second.failures.count, 2);
  assert.equal(second.isFirstFailureToday, false);
  assert.equal(second.failures.lastError, 'otro error');
  const nextDay = bumpFailures(second.failures, { date: '2026-12-08', error: 'falla nueva', at: '2026-12-08T10:00:00.000Z' });
  assert.equal(nextDay.failures.count, 1);
  assert.equal(nextDay.isFirstFailureToday, true);
});

// ---- Helper jugado/no jugado (WORK 1) ----

test('markAlertedPickResolved y formatAlertedList: marca, no inventa ledgerId, lista', () => {
  let reg = {};
  upsertAlertedPick(reg, {
    key: oppKey(mkOpp()), triggerId: 'T1', game: 'Real Madrid vs Barcelona',
    pick: 'Real Madrid ML', type: 'ML LOCAL', odds: 1.9, prob: 58, rawProb: 65,
    ev: 8, kickoff: '2026-12-07T20:00:00.000Z',
  }, '2026-12-06T19:00:00.000Z');
  upsertAlertedPick(reg, {
    key: seguroKey(mkSeguro()), triggerId: 'T5', game: 'Real Madrid vs Barcelona',
    pick: 'Real Madrid ML', type: 'SEGURO', odds: 1.26, prob: 62, rawProb: null,
    ev: -21, kickoff: '2026-12-07T20:00:00.000Z',
  }, '2026-12-06T19:00:00.000Z');

  // Marcar jugado con ledger: guarda el id.
  const r1 = markAlertedPickResolved(reg, oppKey(mkOpp()), {
    played: true, ledgerId: 'abc123', now: '2026-12-07T21:00:00.000Z',
  });
  assert.equal(r1.entry.status, 'played');
  assert.equal(r1.entry.ledgerId, 'abc123');
  assert.equal(r1.entry.resolvedAt, '2026-12-07T21:00:00.000Z');

  // Marcar no jugado sin ledger: ledgerId queda null (no se inventa).
  const r2 = markAlertedPickResolved(r1.alertedPicks, seguroKey(mkSeguro()), { played: false });
  assert.equal(r2.entry.status, 'not-played');
  assert.equal(r2.entry.ledgerId, null);

  // Clave desconocida: lanza.
  assert.throws(() => markAlertedPickResolved(r2.alertedPicks, 'inexistente||x||y', { played: true }), /sin entrada alertada/);

  // Lista: sin resolver queda vacía; --list-all muestra las dos.
  assert.equal(formatAlertedList(r2.alertedPicks), 'Sin picks alertadas sin resolver.');
  const all = formatAlertedList(r2.alertedPicks, { all: true });
  assert.match(all, /Real Madrid vs Barcelona — Real Madrid ML @1\.9/);
  assert.match(all, /played \| ledger: abc123/);
  assert.match(all, /not-played/);
});

test('scanner-played CLI: marca played en un estado temporal y --list lo refleja', { skip: existsSync(PLAYED_CLI) ? false : 'CLI externo hidden_files/scanner-played.mjs no presente en este entorno' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'scanner-played-'));
  try {
    const statePath = join(dir, 'scanner-state.json');
    const key = oppKey(mkOpp());
    const state = {
      version: 1, runAt: '2026-12-06T19:00:00.000Z', opps: {}, markets: {}, seguros: {},
      alertedPicks: { [key]: mkAlertedEntry() },
      runs: 1,
    };
    writeFileSync(statePath, JSON.stringify(state, null, 2));
    const env = { ...process.env, SCANNER_STATE_PATH: statePath };

    const before = execFileSync('node', [PLAYED_CLI, '--list'], { env, encoding: 'utf8' });
    assert.match(before, /Real Madrid vs Barcelona — Real Madrid ML @1\.9/);
    assert.match(before, /alerted/);

    const out = execFileSync('node', [PLAYED_CLI, '--key', key, '--played', '--ledger', 'led-1', '--note', 'jugado en Bet365'], { env, encoding: 'utf8' });
    assert.match(out, /OK: .* → played \(ledger: led-1\)/);

    const saved = JSON.parse(readFileSync(statePath, 'utf8'));
    assert.equal(saved.alertedPicks[key].status, 'played');
    assert.equal(saved.alertedPicks[key].ledgerId, 'led-1');
    assert.equal(saved.alertedPicks[key].resolutionNote, 'jugado en Bet365');
    assert.ok(saved.alertedPicks[key].resolvedAt);
    // El resto del estado se preserva.
    assert.equal(saved.runs, 1);

    const after = execFileSync('node', [PLAYED_CLI, '--list'], { env, encoding: 'utf8' });
    assert.equal(after.trim(), 'Sin picks alertadas sin resolver.');
    const all = execFileSync('node', [PLAYED_CLI, '--list-all'], { env, encoding: 'utf8' });
    assert.match(all, /played \| ledger: led-1/);

    // Clave desconocida: error y salida 1.
    assert.throws(
      () => execFileSync('node', [PLAYED_CLI, '--key', 'no||existe||x', '--played'], { env, encoding: 'utf8' }),
      /sin entrada alertada/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- Dedup de cambios reportados (GAP 1+3, 2026-12-07) ----

test('precheckChangeSignature: misma razón, misma firma; razón distinta, firma distinta', () => {
  const a = { triggerId: 'T5', reasons: [PRECHECK_T5_OUT_OF_RANGE_REASON] };
  const b = { triggerId: 'T5', reasons: [PRECHECK_T5_OUT_OF_RANGE_REASON] };
  const c = { triggerId: 'T5', reasons: ['cuota 1.43 → 1.55 (fuera de 1.13–1.50)'] };
  const d = { triggerId: 'T1', reasons: ['vetado ahora: rlm_trap'] };
  assert.equal(precheckChangeSignature(a), precheckChangeSignature(b));
  assert.notEqual(precheckChangeSignature(a), precheckChangeSignature(c));
  assert.notEqual(precheckChangeSignature(a), precheckChangeSignature(d));
  assert.equal(precheckChangeSignature({ triggerId: 'T1', reasons: [] }), null);
  assert.equal(precheckChangeSignature({ triggerId: 'T1' }), null);
  assert.equal(precheckChangeSignature(null), null);
});

test('applyReportedPrecheckChanges: primer reporte registra, repetición suprime, cambio nuevo alerta, firme limpia', () => {
  const key = 'Sevilla vs Málaga||Sevilla';
  const entry = {
    key, triggerId: 'T5', game: 'Sevilla vs Málaga', pick: 'Sevilla ML', type: 'SEGURO',
    odds: 1.43, prob: 59.2, rawProb: null, ev: 0, kickoff: '2026-12-07T20:00:00.000Z',
    firstAlertedAt: '2026-12-07T17:00:00.000Z', lastAlertedAt: '2026-12-07T17:00:00.000Z',
    alertCount: 1, status: 'alerted', preCheckedAt: null, resolvedAt: null, ledgerId: null,
  };
  const nowMs = Date.parse('2026-12-07T19:30:00.000Z');
  const gone = snapWith({ raw: [], markets: [mkMarket({ game: 'Sevilla vs Málaga', kickoff: '2026-12-07T20:00:00.000Z' })], seguros: [], runAt: '2026-12-07T19:30:00.000Z' });
  const r1 = evaluatePrecheckEntry(entry, gone, { nowMs });
  assert.equal(r1.stands, false);
  assert.equal(r1.reasons[0], PRECHECK_T5_OUT_OF_RANGE_REASON);

  // Primer reporte: se registra y alerta.
  const first = applyReportedPrecheckChanges({ [key]: entry }, [r1], '2026-12-07T19:30:00.000Z');
  assert.equal(first.newChanges.length, 1);
  assert.equal(first.suppressed.length, 0);
  assert.equal(first.alertedPicks[key].reportedChange.signature, precheckChangeSignature(r1));
  assert.equal(first.alertedPicks[key].reportedChange.source, 'precheck');

  // Segunda vez, mismo cambio: suprimido, sin re-emitir.
  const second = applyReportedPrecheckChanges(first.alertedPicks, [r1], '2026-12-07T20:00:00.000Z');
  assert.equal(second.newChanges.length, 0);
  assert.equal(second.suppressed.length, 1);
  assert.equal(second.suppressed[0].key, key);
  assert.equal(second.suppressed[0].source, 'precheck');

  // Cambio distinto (otra razón): alerta de nuevo.
  const r2 = { ...r1, reasons: ['cuota 1.43 → 1.55 (fuera de 1.13–1.50)'] };
  const third = applyReportedPrecheckChanges(second.alertedPicks, [r2], '2026-12-07T20:05:00.000Z');
  assert.equal(third.newChanges.length, 1);
  assert.equal(third.suppressed.length, 0);

  // Vuelve a estar firme: se limpia el registro.
  const rStands = { ...r1, checked: true, stands: true, reasons: [] };
  const fourth = applyReportedPrecheckChanges(third.alertedPicks, [rStands], '2026-12-07T20:10:00.000Z');
  assert.equal(fourth.alertedPicks[key].reportedChange, undefined);

  // Y si el cambio reaparece después de estar firme: alerta otra vez.
  const fifth = applyReportedPrecheckChanges(fourth.alertedPicks, [r1], '2026-12-07T20:15:00.000Z');
  assert.equal(fifth.newChanges.length, 1);

  // Sin datos no se toca el registro (se reintentará en la siguiente corrida).
  const rNoData = { ...r1, checked: false, stands: null, reasons: [] };
  const sixth = applyReportedPrecheckChanges(fifth.alertedPicks, [rNoData], '2026-12-07T20:20:00.000Z');
  assert.equal(sixth.alertedPicks[key].reportedChange.signature, precheckChangeSignature(r1));
});

test('upsertAlertedPick: un ciclo de alerta nuevo limpia el cambio reportado', () => {
  const reg = {};
  const entry = {
    key: 'Sevilla vs Málaga||Sevilla', triggerId: 'T5', game: 'Sevilla vs Málaga', pick: 'Sevilla ML',
    type: 'SEGURO', odds: 1.43, prob: 59.2, rawProb: null, ev: 0, kickoff: '2026-12-07T20:00:00.000Z',
  };
  upsertAlertedPick(reg, entry, '2026-12-07T17:00:00.000Z');
  assert.equal(reg['Sevilla vs Málaga||Sevilla'].reportedChange, null);
  reg['Sevilla vs Málaga||Sevilla'].reportedChange = {
    signature: `T5|${PRECHECK_T5_OUT_OF_RANGE_REASON}`,
    reportedAt: '2026-12-07T19:30:00.000Z', source: 'precheck',
  };
  // Re-alerta (misma pick, nuevo aviso): limpia el registro del ciclo anterior.
  upsertAlertedPick(reg, entry, '2026-12-07T20:00:00.000Z');
  assert.equal(reg['Sevilla vs Málaga||Sevilla'].reportedChange, null);
  assert.equal(reg['Sevilla vs Málaga||Sevilla'].alertCount, 2);
});

test('T5-riesgo: no re-emite un cambio ya reportado por el pre-chequeo; el escáner lo registra cuando es nuevo (GAP 3)', () => {
  const seguro = mkSeguro({ game: 'Sevilla vs Málaga', team: 'Sevilla', odds: 1.43, calProb: 59.2, gameDate: '2026-12-07T20:00:00.000Z' });
  const key = seguroKey(seguro);
  const mkt = mkMarket({ game: 'Sevilla vs Málaga', kickoff: '2026-12-07T20:00:00.000Z' });
  const prevSeg = snapWith({ seguros: [seguro], markets: [mkt], runAt: '2026-12-07T18:00:00.000Z' });
  const currSinSeg = snapWith({ seguros: [], markets: [mkt], runAt: '2026-12-07T19:30:00.000Z' });
  const mkEntry = (over = {}) => ({
    key, triggerId: 'T5', game: 'Sevilla vs Málaga', pick: 'Sevilla ML', type: 'SEGURO',
    odds: 1.43, prob: 59.2, rawProb: null, ev: 0, kickoff: '2026-12-07T20:00:00.000Z',
    firstAlertedAt: '2026-12-07T17:00:00.000Z', lastAlertedAt: '2026-12-07T17:00:00.000Z',
    alertCount: 1, status: 'alerted', preCheckedAt: null, resolvedAt: null, ledgerId: null,
    ...over,
  });

  // Caso 13:30 → 14:00 del 7 dic: el pre-chequeo ya reportó la salida de
  // Seguros; el escáner horario NO debe re-emitirla como T5-riesgo.
  const prevConReporte = { ...prevSeg, alertedPicks: { [key]: mkEntry({
    reportedChange: { signature: `T5|${PRECHECK_T5_OUT_OF_RANGE_REASON}`, reportedAt: '2026-12-07T19:30:00.000Z', source: 'precheck' },
  }) } };
  const r1 = evaluateTriggers(prevConReporte, currSinSeg);
  assert.equal(r1.triggers.filter((t) => t.id === 'T5' && t.subtype === 'risk').length, 0);
  assert.equal(r1.meta.suppressedT5.length, 1);
  assert.equal(r1.meta.suppressedT5[0].key, key);
  assert.equal(r1.meta.suppressedT5[0].source, 'precheck');

  // Sin registro previo: el T5-riesgo sí dispara y queda registrado con
  // fuente 'scanner', para que el pre-chequeo no lo re-emita después.
  const prevSinReporte = { ...prevSeg, alertedPicks: { [key]: mkEntry() } };
  const r2 = evaluateTriggers(prevSinReporte, currSinSeg);
  assert.equal(r2.triggers.filter((t) => t.id === 'T5' && t.subtype === 'risk').length, 1);
  assert.equal(r2.nextState.alertedPicks[key].reportedChange.source, 'scanner');
  assert.equal(r2.nextState.alertedPicks[key].reportedChange.signature, `T5|${PRECHECK_T5_OUT_OF_RANGE_REASON}`);

  // Sentido inverso: el pre-chequeo respeta el registro del escáner.
  const rPre = evaluatePrecheckEntry(
    { ...r2.nextState.alertedPicks[key] },
    currSinSeg, { nowMs: Date.parse('2026-12-07T19:35:00.000Z') },
  );
  assert.equal(rPre.stands, false);
  const applied = applyReportedPrecheckChanges(r2.nextState.alertedPicks, [rPre], '2026-12-07T19:35:00.000Z');
  assert.equal(applied.newChanges.length, 0);
  assert.equal(applied.suppressed.length, 1);
  assert.equal(applied.suppressed[0].source, 'scanner');
});
