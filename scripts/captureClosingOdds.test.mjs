// scripts/captureClosingOdds.test.mjs
// Pruebas de la captura de cierre con ESPN (fetch simulado, $0 de cuota).
// Corre con: node --test scripts/captureClosingOdds.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  americanToDecimal, namesMatch, espnLeagueFor, extractClosing,
  findEvent, duePicks, devigDecimal, clvPct, captureForPick,
  loadLedgerRows, mergeCapturedClosures, pickIdentityKey,
  loadAlertedPicks, readStoredClosures, reconcileStoredClosures,
  closingIdentityKey, dedupeClosingRecords,
} from './captureClosingOdds.mjs';

// Fixture realista: Wizards @ Pacers, 2026-11-12T00:00Z (verificado en ESPN).
const NBA_ODDS = {
  provider: { name: 'DraftKings' },
  moneyline: {
    home: { open: { odds: '-161' }, close: { odds: '-166' } },
    away: { open: { odds: '+135' }, close: { odds: '+139' } },
  },
  pointSpread: {
    home: { open: { line: '-4.5', odds: '-105' }, close: { line: '-3.5', odds: '-112' } },
    away: { open: { line: '+4.5', odds: '-115' }, close: { line: '+3.5', odds: '-108' } },
  },
  total: {
    over: { open: { line: 'o228.5', odds: '-110' }, close: { line: 'o225.5', odds: '-110' } },
    under: { open: { line: 'u228.5', odds: '-110' }, close: { line: 'u225.5', odds: '-110' } },
  },
};

const NBA_EVENT = {
  id: '401909966', date: '2026-11-12T00:00Z',
  competitions: [{
    status: { type: { state: 'pre' } },
    competitors: [
      { homeAway: 'home', team: { displayName: 'Indiana Pacers' } },
      { homeAway: 'away', team: { displayName: 'Washington Wizards' } },
    ],
    odds: [NBA_ODDS],
  }],
};

const SOCCER_ODDS = {
  provider: { name: 'DraftKings' },
  moneyline: {
    home: { open: { odds: '+100' }, close: { odds: '-125' } },
    away: { open: { odds: '+240' }, close: { odds: '+320' } },
    draw: { open: { odds: '+260' }, close: { odds: '+290' } },
  },
  pointSpread: {
    home: { open: { line: '-0.5', odds: '-110' }, close: { line: '-0.5', odds: '-135' } },
    away: { open: { line: '+0.5', odds: '-135' }, close: { line: '+0.5', odds: '-105' } },
  },
  total: {
    over: { open: { line: 'o2.5', odds: '-155' }, close: { line: 'o2.5', odds: '-145' } },
    under: { open: { line: 'u2.5', odds: '+115' }, close: { line: 'u2.5', odds: '+120' } },
  },
};

test('americanToDecimal convierte ambos signos y rechaza 0', () => {
  assert.equal(americanToDecimal('-110'), 1.909);
  assert.equal(americanToDecimal('+320'), 4.2);
  assert.equal(americanToDecimal('-166'), 1.602);
  assert.equal(americanToDecimal('+139'), 2.39);
  assert.equal(americanToDecimal(0), null);
  assert.equal(americanToDecimal(null), null);
});

test('namesMatch tolera acentos, sufijos y orden', () => {
  assert.equal(namesMatch('Fútbol Club Barcelona', 'Barcelona'), true);
  assert.equal(namesMatch('Indiana Pacers', 'Indiana Pacers'), true);
  assert.equal(namesMatch('Los Angeles Lakers', 'Boston Celtics'), false);
  assert.equal(namesMatch('St. Louis CITY SC', 'St Louis City SC'), true);
});

test('espnLeagueFor mapea las ligas del ledger y rechaza lo desconocido', () => {
  assert.deepEqual(espnLeagueFor({ sport: 'Baloncesto', league: 'NBA' }), { sport: 'basketball', league: 'nba', kind: 'us' });
  assert.deepEqual(espnLeagueFor({ sport: 'NCAAF', league: 'NCAAF Colegial FBS (Semana 7)' }), { sport: 'football', league: 'college-football', kind: 'us' });
  assert.equal(espnLeagueFor({ sport: 'Fútbol', league: 'LaLiga' }).league, 'esp.1');
  assert.equal(espnLeagueFor({ sport: 'Fútbol', league: 'Champions League' }).league, 'uefa.champions');
  assert.equal(espnLeagueFor({ sport: 'Fútbol', league: 'MLS (EE.UU.)' }).league, 'usa.1');
  assert.equal(espnLeagueFor({ sport: 'Fútbol', league: 'Copa del Rey' }).league, 'esp.copa_del_rey');
  assert.equal(espnLeagueFor({ sport: 'Fútbol', league: 'Coppa Italia' }).league, 'ita.coppa_italia');
  assert.equal(espnLeagueFor({ sport: 'Fútbol', league: 'Dutch KNVB Beker' }).league, 'ned.cup');
  assert.equal(espnLeagueFor({ sport: 'Fútbol', league: 'Liga Inventada' }), null);
});

test('devigDecimal usa ambos lados y marca el supuesto cuando solo hay uno', () => {
  const both = devigDecimal(1.909, [1.909]);
  assert.equal(both.noVig, 2);
  assert.equal(both.vigFactor, 1.0477); // 2/1.909 con decimales a 3 cifras
  assert.equal(both.assumed, false);
  const one = devigDecimal(1.909, []);
  assert.equal(one.assumed, true);
  assert.equal(one.noVig, 1.82);
});

test('clvPct positivo cuando la cuota publicada supera el cierre', () => {
  assert.equal(clvPct(2.0, 1.909), 4.8);
  assert.equal(clvPct(1.8, 1.909), -5.7);
  assert.equal(clvPct(1.91, 1.91), 0);
  assert.equal(clvPct(null, 1.91), null);
});

test('total: línea movida se reporta sin inventar CLV', () => {
  const pick = { pick: 'OVER 228.5 Pts', placedOdds: 1.91 };
  const r = extractClosing(pick, NBA_ODDS, 'Indiana Pacers', 'Washington Wizards');
  assert.equal(r.ok, true);
  assert.equal(r.lineMoved, true);
  assert.equal(r.closingLine, 225.5);
  assert.equal(r.closingOdds, null);
  assert.equal(r.clvPct, null);
  assert.match(r.reason, /Línea movida/);
});

test('total: línea exacta da cierre, de-vig y CLV', () => {
  const pick = { pick: 'OVER 225.5 Pts', placedOdds: 2.0 };
  const r = extractClosing(pick, NBA_ODDS, 'Indiana Pacers', 'Washington Wizards');
  assert.equal(r.ok, true);
  assert.equal(r.lineMoved, false);
  assert.equal(r.closingOdds, 1.909);
  assert.equal(r.closingOddsNoVig, 2);
  assert.equal(r.clvPct, 4.8);
  assert.equal(r.lineMovement.hasMovement, true); // total 228.5 -> 225.5
});

test('spread: lado local con línea exacta y movimiento registrado', () => {
  const pick = { pick: 'Indiana Pacers -3.5 (Cubre Línea)', placedOdds: 1.91 };
  const r = extractClosing(pick, NBA_ODDS, 'Indiana Pacers', 'Washington Wizards');
  assert.equal(r.ok, true);
  assert.equal(r.closingOdds, 1.893); // -112
  assert.equal(r.openOdds, 1.952); // -105
  assert.equal(r.clvPct, 0.9);
  // El movimiento es de todo el partido: el spread se movió 1.0 (no steam),
  // pero el total se movió 3.0 (228.5 -> 225.5) y eso sí es steam.
  const spreadMove = r.lineMovement.movements.find(m => m.market === 'SPREAD');
  assert.equal(spreadMove.isSteam, false);
  assert.equal(spreadMove.delta, 1);
  assert.equal(r.lineMovement.isSharpSteam, true);
});

test('moneyline fútbol: empate usa el tercer resultado para de-vig', () => {
  const pick = { pick: 'Empate', placedOdds: 3.5 };
  const r = extractClosing(pick, SOCCER_ODDS, 'Brighton & Hove Albion', 'Brentford');
  assert.equal(r.ok, true);
  assert.equal(r.closingOdds, 3.9); // +290
  assert.equal(r.openOdds, 3.6); // +260
  assert.equal(r.clvPct, -10.3);
});

test('BTTS y props quedan null con motivo, nunca con cuota inventada', () => {
  const btts = extractClosing({ pick: 'Ambos Equipos Anotan: Sí (BTTS)', placedOdds: 1.62 }, SOCCER_ODDS, 'Brighton & Hove Albion', 'Brentford');
  assert.equal(btts.ok, false);
  assert.match(btts.reason, /BTTS/);
  const prop = extractClosing({ pick: 'Nikola Krstovic Más de 1.5 Tiros a Puerta', placedOdds: 1.85 }, SOCCER_ODDS, 'Atalanta', 'Parma');
  assert.equal(prop.ok, false);
});

test('findEvent casa por nombres aunque ESPN liste visitante primero', () => {
  const found = findEvent([NBA_EVENT], 'Indiana Pacers', 'Washington Wizards', Date.parse('2026-11-12T00:00Z'));
  assert.equal(found?.id, '401909966');
  const notFound = findEvent([NBA_EVENT], 'Indiana Pacers', 'Washington Wizards', Date.parse('2026-11-13T00:00Z'));
  assert.equal(notFound, null);
});

test('duePicks solo toma PENDING dentro de la ventana', () => {
  const now = Date.parse('2026-11-11T23:00:00Z');
  const rows = [
    { id: 'a', status: 'PENDING', gameDate: '2026-11-12T00:00:00Z' },
    { id: 'b', status: 'PENDING', gameDate: '2026-11-12T05:00:00Z' },
    { id: 'c', status: 'PENDING', gameDate: '2026-11-11T22:00:00Z' },
    { id: 'd', status: 'CLOSED', gameDate: '2026-11-12T00:00:00Z' },
  ];
  assert.deepEqual(duePicks(rows, now, 90).map(r => r.id), ['a']);
});

test('captureForPick de punta a punta con ESPN simulado (NBA total)', async () => {
  const mockFetch = async (url) => {
    if (String(url).includes('/basketball/nba/scoreboard')) {
      return Response.json({ events: [NBA_EVENT] });
    }
    throw new Error(`URL inesperada: ${url}`);
  };
  const pick = {
    id: 'test-nba-under', status: 'PENDING', sport: 'Baloncesto', league: 'NBA',
    game: 'Indiana Pacers vs Washington Wizards', gameDate: '2026-11-12T00:00Z',
    pick: 'UNDER 225.5 Pts', placedOdds: 1.91,
  };
  const r = await captureForPick(pick, mockFetch, new Map(), () => Date.parse(pick.gameDate) - 60000);
  assert.equal(r.ok, true);
  assert.equal(r.record.closingAmerican, -110);
  assert.equal(r.record.closingOdds, 1+100/110);
  assert.equal(r.record.source, 'espn_draftkings');
  assert.equal(r.record.lineMovement.hasMovement, true);
  assert.equal(r.record.clvPct, 0); // 1.91 frente a 1 + 100/110, 0.0476 % a una décima.
  assert.equal(r.record.beatClosingLine, true); // la comparación precede al redondeo.
});

test('captureForPick fútbol usa summary cuando el scoreboard trae odds null', async () => {
  const mockFetch = async (url) => {
    if (String(url).includes('/soccer/eng.1/scoreboard')) {
      return Response.json({ events: [{
        id: '704000', date: '2026-11-08T15:00Z',
        competitions: [{
          status: { type: { state: 'pre' } },
          competitors: [
            { homeAway: 'home', team: { displayName: 'Brighton & Hove Albion' } },
            { homeAway: 'away', team: { displayName: 'Brentford' } },
          ],
          odds: [null],
        }],
      }] });
    }
    if (String(url).includes('/soccer/eng.1/summary')) {
      return Response.json({ odds: [SOCCER_ODDS] });
    }
    throw new Error(`URL inesperada: ${url}`);
  };
  const pick = {
    id: 'test-soc-ml', status: 'PENDING', sport: 'Fútbol', league: 'Premier League',
    game: 'Brighton & Hove Albion vs Brentford', gameDate: '2026-11-08T15:00Z',
    pick: 'Victoria Brighton & Hove Albion (1X2)', placedOdds: 1.8,
  };
  const r = await captureForPick(pick, mockFetch, new Map(), () => Date.parse(pick.gameDate) - 60000);
  assert.equal(r.ok, true);
  assert.equal(r.record.closingOdds, 1.8); // -125
  assert.equal(r.record.clvPct, 0);
});

// Opción C (Fase 3, 2026-11-24): el ledger se lee desde GitHub con respaldo local.
function localLedgerFile(rows) {
  const dir = mkdtempSync(join(tmpdir(), 'capture-ledger-'));
  const file = join(dir, 'pick_ledger.jsonl');
  writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
  return { dir, file };
}

const GH_ROWS = [
  { id: 'gh-1', status: 'PENDING', game: 'A vs B', gameDate: '2026-11-25T20:00Z', pick: 'Victoria A (1X2)', odds: 1.5 },
  { id: 'gh-2', status: 'CLOSED', game: 'C vs D', gameDate: '2026-11-20T20:00Z', pick: 'Victoria C (1X2)', odds: 1.8 },
];

function ghFetch(text, ok = true) {
  return async () => ({ ok, text: async () => text });
}

test('loadLedgerRows: GitHub OK devuelve las filas con source github', async () => {
  const { dir, file } = localLedgerFile([{ id: 'local-1', status: 'CLOSED' }]);
  const { rows, source } = await loadLedgerRows({
    ledgerFile: file,
    fetchFn: ghFetch(GH_ROWS.map(r => JSON.stringify(r)).join('\n') + '\n'),
  });
  assert.equal(source, 'github');
  assert.deepEqual(rows.map(r => r.id), ['gh-1', 'gh-2']);
  rmSync(dir, { recursive: true, force: true });
});

test('loadLedgerRows: GitHub no-OK o error de red cae al local', async () => {
  const { dir, file } = localLedgerFile([{ id: 'local-1', status: 'CLOSED' }]);
  const r1 = await loadLedgerRows({ ledgerFile: file, fetchFn: ghFetch('', false) });
  assert.equal(r1.source, 'local');
  assert.deepEqual(r1.rows.map(r => r.id), ['local-1']);
  const r2 = await loadLedgerRows({ ledgerFile: file, fetchFn: async () => { throw new Error('red caída'); } });
  assert.equal(r2.source, 'local');
  assert.deepEqual(r2.rows.map(r => r.id), ['local-1']);
  rmSync(dir, { recursive: true, force: true });
});

test('loadLedgerRows: GitHub con JSONL inválido o vacío cae al local', async () => {
  const { dir, file } = localLedgerFile([{ id: 'local-1', status: 'CLOSED' }]);
  const r1 = await loadLedgerRows({ ledgerFile: file, fetchFn: ghFetch('{"id":"x"}\nESTO NO ES JSON\n') });
  assert.equal(r1.source, 'local');
  assert.deepEqual(r1.rows.map(r => r.id), ['local-1']);
  const r2 = await loadLedgerRows({ ledgerFile: file, fetchFn: ghFetch('') });
  assert.equal(r2.source, 'local');
  assert.deepEqual(r2.rows.map(r => r.id), ['local-1']);
  rmSync(dir, { recursive: true, force: true });
});

test('loadLedgerRows: sin GitHub y sin archivo local devuelve filas vacías', async () => {
  const { rows, source } = await loadLedgerRows({
    ledgerFile: join(tmpdir(), 'no-existe-pick_ledger.jsonl'),
    fetchFn: async () => { throw new Error('red caída'); },
  });
  assert.equal(source, 'local');
  assert.deepEqual(rows, []);
});

test('mergeCapturedClosures: conserva filas locales, actualiza el cierre y agrega el pick de GitHub', () => {
  const localRows = [
    { id: 'local-only', status: 'PENDING', game: 'E vs F', pick: 'Victoria E', odds: 2.0 },
    { id: 'gh-1', status: 'PENDING', game: 'A vs B', pick: 'Victoria A (1X2)', odds: 1.5 },
  ];
  const captured = [{
    pickId: 'gh-1', source: 'espn_draftkings', capturedAt: '2026-11-24T19:00:00Z',
    closingOdds: 1.45, closingOddsNoVig: 1.42, clvPct: 3.4, beatClosingLine: true,
    closingLine: null, openOdds: 1.5, lineMovement: null,
  }, {
    pickId: 'gh-2', source: 'espn_draftkings', capturedAt: '2026-11-24T19:00:00Z',
    closingOdds: 1.75, closingOddsNoVig: 1.7, clvPct: 2.9, beatClosingLine: true,
    closingLine: null, openOdds: 1.8, lineMovement: null,
  }];
  const merged = mergeCapturedClosures(localRows, GH_ROWS, captured);
  assert.equal(merged.length, 3, 'local-only + gh-1 actualizado + gh-2 agregado');
  const localOnly = merged.find(r => r.id === 'local-only');
  assert.equal(localOnly.closingOdds, undefined, 'la fila local sin captura queda intacta');
  const gh1 = merged.find(r => r.id === 'gh-1');
  assert.equal(gh1.closingOdds, 1.45);
  assert.equal(gh1.clvPct, 3.4);
  assert.equal(gh1.status, 'PENDING', 'status/result/pnl intactos');
  const gh2 = merged.find(r => r.id === 'gh-2');
  assert.equal(gh2.game, 'C vs D', 'la fila de GitHub se agrega con su contenido');
  assert.equal(gh2.closingOdds, 1.75);
});

// ---------------------------------------------------------------------------
// Fuente alertada (Opción A, 2026-12-07): el ledger solo trae picks ya
// confirmados días después del partido; las picks pre-kickoff viven en
// scanner-state.json (alertedPicks). Sin esta fuente duePicks era 0 siempre.
// ---------------------------------------------------------------------------

test('pickIdentityKey iguala "Sevilla ML" con "Victoria Sevilla (1X2)"', () => {
  const a = { game: 'Sevilla vs Málaga', pick: 'Sevilla ML' };
  const b = { game: 'Sevilla vs Málaga', pick: 'Victoria Sevilla (1X2)' };
  assert.equal(pickIdentityKey(a), pickIdentityKey(b));
  assert.equal(pickIdentityKey(a), 'moneyline:home');
  const c = { game: 'Sevilla vs Málaga', pick: 'Málaga ML' };
  assert.notEqual(pickIdentityKey(a), pickIdentityKey(c), 'el lado visitante difiere');
  const d = { game: 'Chicago Bulls vs Brooklyn Nets', pick: 'OVER 228.5 Pts' };
  const e = { game: 'Chicago Bulls vs Brooklyn Nets', pick: 'OVER 229.5 Pts' };
  assert.notEqual(pickIdentityKey(d), pickIdentityKey(e), 'la línea movida difiere');
});

function stateFile(state) {
  const dir = mkdtempSync(join(tmpdir(), 'capture-state-'));
  const file = join(dir, 'scanner-state.json');
  writeFileSync(file, JSON.stringify(state), 'utf-8');
  return { dir, file };
}

test('loadAlertedPicks: solo alerted, con deporte/liga desde opps y seguros', () => {
  const state = {
    alertedPicks: {
      'Chicago Bulls vs Brooklyn Nets||🏀 TOTALES NBA (OVER)||OVER 228.5 Pts': {
        game: 'Chicago Bulls vs Brooklyn Nets', pick: 'OVER 228.5 Pts',
        type: '🏀 TOTALES NBA (OVER)', odds: 1.89, kickoff: '2026-12-08T01:00:00Z', status: 'alerted',
      },
      'Sevilla vs Málaga||Sevilla': {
        game: 'Sevilla vs Málaga', pick: 'Sevilla ML', type: 'Seguro',
        odds: 1.43, kickoff: '2026-12-07T20:00:00Z', status: 'alerted',
      },
      'Viejo vs Otro||X': {
        game: 'Viejo vs Otro', pick: 'X ML', odds: 2.0,
        kickoff: '2026-12-01T20:00:00Z', status: 'played', ledgerId: 'viejo-1',
      },
      'Expirado vs Otro||Y': {
        game: 'Expirado vs Otro', pick: 'Y ML', odds: 2.0,
        kickoff: '2026-12-01T20:00:00Z', status: 'expired',
      },
    },
    opps: {
      'Chicago Bulls vs Brooklyn Nets||🏀 TOTALES NBA (OVER)||OVER 229.5 Pts': {
        game: 'Chicago Bulls vs Brooklyn Nets', sport: 'Baloncesto', league: 'NBA', pick: 'OVER 229.5 Pts',
      },
    },
    seguros: {
      'Sevilla vs Málaga||Sevilla': { game: 'Sevilla vs Málaga', league: 'LaLiga' },
    },
  };
  const { dir, file } = stateFile(state);
  const { picks, source, ledgerIdByPickKey } = loadAlertedPicks(file);
  assert.equal(source, 'scanner-state');
  assert.equal(picks.length, 2, 'solo las alerted; played y expired quedan fuera');
  const bulls = picks.find(p => p.game.includes('Bulls'));
  assert.equal(bulls.sport, 'Baloncesto');
  assert.equal(bulls.league, 'NBA');
  assert.equal(bulls.status, 'PENDING');
  assert.equal(bulls.placedOdds, 1.89);
  assert.equal(bulls.origin, 'alerted');
  const sev = picks.find(p => p.game.includes('Sevilla'));
  assert.equal(sev.sport, 'Fútbol');
  assert.equal(sev.league, 'LaLiga');
  assert.equal(sev.placedOdds, 1.43);
  assert.deepEqual(ledgerIdByPickKey, {});
  rmSync(dir, { recursive: true, force: true });
});

test('loadAlertedPicks: archivo ausente o inválido no lanza', () => {
  const r1 = loadAlertedPicks(join(tmpdir(), 'no-existe-scanner-state.json'));
  assert.deepEqual(r1.picks, []);
  assert.equal(r1.source, 'missing');
  const dir = mkdtempSync(join(tmpdir(), 'capture-state-'));
  const file = join(dir, 'scanner-state.json');
  writeFileSync(file, 'ESTO NO ES JSON', 'utf-8');
  const r2 = loadAlertedPicks(file);
  assert.deepEqual(r2.picks, []);
  assert.equal(r2.source, 'error');
  rmSync(dir, { recursive: true, force: true });
});

test('readStoredClosures: ausente es vacío y las líneas inválidas se saltan', () => {
  assert.deepEqual(readStoredClosures(join(tmpdir(), 'no-existe-closing.jsonl')), []);
  const dir = mkdtempSync(join(tmpdir(), 'capture-closing-'));
  const file = join(dir, 'closing_ledger.jsonl');
  writeFileSync(file, '{"pickId":"a","closingOdds":1.5}\nLÍNEA MALA\n{"pickId":"b","closingOdds":null}\n', 'utf-8');
  assert.deepEqual(readStoredClosures(file).map(r => r.pickId), ['a', 'b']);
  rmSync(dir, { recursive: true, force: true });
});

const SEV_ROW = {
  id: 'sev-1', status: 'PENDING', game: 'Sevilla vs Málaga',
  gameDate: '2026-12-07T20:00:00Z', pick: 'Victoria Sevilla (1X2)',
  placedOdds: 1.43, closingOdds: null, clvPct: null,
};
const SEV_REC = {
  pickId: 'alerted:sevilla vs malaga||sevilla ml||1796644800000', origin: 'alerted',
  source: 'espn_draftkings', capturedAt: '2026-12-07T19:10:00Z',
  game: 'Sevilla vs Málaga', gameDate: '2026-12-07T20:00Z', pick: 'Sevilla ML',
  placedOdds: 1.43, closingOdds: 1.42, closingOddsNoVig: 1.39, clvPct: 0.9,
  beatClosingLine: true, closingLine: null, openOdds: 1.47, lineMovement: null,
};

test('reconcileStoredClosures: adjunta por identidad ML aunque el texto difiera', () => {
  const { rows, attached } = reconcileStoredClosures([SEV_ROW], [SEV_REC]);
  assert.equal(attached.length, 1);
  assert.equal(rows[0].closingOdds, 1.42);
  assert.equal(rows[0].clvPct, 0.7, 'recalcula 1.43 / 1.42 en vez de copiar el 0.9 erróneo');
  assert.equal(rows[0].closingSource, 'espn_draftkings');
  assert.equal(rows[0].closingCapturedAt, '2026-12-07T19:10:00Z');
  assert.equal(rows[0].status, 'PENDING', 'status intacto');
  assert.equal(rows[0].placedOdds, 1.43, 'la cuota publicada intacta');
});

test('reconcileStoredClosures: no adjunta si la cuota difiere ni si ya hay cierre', () => {
  const diffOdds = { ...SEV_ROW, placedOdds: 1.5 };
  assert.equal(reconcileStoredClosures([diffOdds], [SEV_REC]).attached.length, 0);
  const already = { ...SEV_ROW, closingOdds: 1.4, closingCapturedAt: '2026-12-07T18:00:00Z', clvPct: 2.1 };
  const r = reconcileStoredClosures([already], [SEV_REC]);
  assert.equal(r.attached.length, 0);
  assert.equal(r.rows[0].closingOdds, 1.4, 'el cierre existente no se sobrescribe');
  assert.equal(r.rows[0].clvPct, 2.1);
});

test('reconcileStoredClosures: por pickId y por ledgerId conocido; gana el más reciente', () => {
  const row = {
    id: 'led-1', status: 'CLOSED', game: 'A vs B', gameDate: '2026-12-07T20:00:00Z',
    pick: 'OVER 2.5 Goles', placedOdds: 1.9, closingOdds: null,
  };
  const rec = {
    pickId: 'led-1', origin: 'ledger', source: 'espn_draftkings', capturedAt: '2026-12-07T19:00:00Z',
    game: 'A vs B', gameDate: '2026-12-07T20:00:00Z', pick: 'OVER 2.5 Goles',
    placedOdds: 1.9, closingOdds: 1.85, clvPct: 2.7, beatClosingLine: true,
    closingLine: 2.5, openOdds: 1.95, lineMovement: null,
  };
  const r1 = reconcileStoredClosures([row], [rec]);
  assert.equal(r1.rows[0].closingOdds, 1.85);
  const r2 = reconcileStoredClosures(
    [{ ...SEV_ROW, id: 'sev-ledger-id' }], [SEV_REC],
    { ledgerIdByPickKey: { [SEV_REC.pickId]: 'sev-ledger-id' } },
  );
  assert.equal(r2.attached.length, 1);
  assert.equal(r2.rows[0].closingOdds, 1.42);
  const old = { ...SEV_REC, capturedAt: '2026-12-07T18:30:00Z', closingOdds: 1.45, clvPct: -1.4 };
  const r3 = reconcileStoredClosures([SEV_ROW], [old, SEV_REC]);
  assert.equal(r3.rows[0].closingOdds, 1.42, 'varias capturas del mismo pick: gana la más reciente');
});

test('reconcileStoredClosures: línea movida se adjunta con movimiento y CLV null', () => {
  const row = {
    id: 'bulls-1', status: 'PENDING', game: 'Chicago Bulls vs Brooklyn Nets',
    gameDate: '2026-12-08T01:00:00Z', pick: 'OVER 228.5 Pts', placedOdds: 1.89, closingOdds: null,
  };
  const rec = {
    pickId: 'alerted:bulls', origin: 'alerted', source: 'espn_draftkings',
    capturedAt: '2026-12-07T19:00:00Z', game: 'Chicago Bulls vs Brooklyn Nets',
    gameDate: '2026-12-08T01:00:00Z', pick: 'OVER 228.5 Pts', placedOdds: 1.89,
    closingOdds: null, clvPct: null, beatClosingLine: null, closingLine: 229.5,
    openOdds: 1.94, lineMoved: true, reason: 'Línea movida', lineMovement: { hasMovement: true },
  };
  const { rows, attached } = reconcileStoredClosures([row], [rec]);
  assert.equal(attached.length, 1);
  assert.equal(rows[0].closingOdds, null);
  assert.equal(rows[0].clvPct, null);
  assert.equal(rows[0].closingLine, 229.5);
  assert.equal(rows[0].closingCapturedAt, '2026-12-07T19:00:00Z');
});

// ---- Dedup de cierres (GAP 2, 2026-12-07) ----

const SEVILLA_CLOSE = {
  pickId: 'alerted:sevilla vs malaga||sevilla ml||1796673600000',
  capturedAt: '2026-12-07T19:08:20.261Z', source: 'espn_draftkings', origin: 'alerted',
  game: 'Sevilla vs Málaga', gameDate: '2026-12-07T20:00:00.000Z', pick: 'Sevilla ML',
  placedOdds: 1.43, openOdds: 1.465, openLine: null, closingLine: null,
  closingOdds: 1.435, closingOddsNoVig: 1.5, vigFactor: 1.0476, clvPct: -0.3,
  beatClosingLine: false, lineMoved: false, reason: null, lineMovement: null,
};

test('closingIdentityKey: misma pick + misma cuota + mismo inicio; cambia si la cuota cambia', () => {
  const dup = { ...SEVILLA_CLOSE, capturedAt: '2026-12-07T19:14:38.230Z', vigFactor: 1.043 };
  const moved = { ...SEVILLA_CLOSE, closingOdds: 1.42, clvPct: 1.8 };
  const noClose = { ...SEVILLA_CLOSE, closingOdds: null, clvPct: null };
  assert.equal(closingIdentityKey(SEVILLA_CLOSE), closingIdentityKey(dup));
  assert.notEqual(closingIdentityKey(SEVILLA_CLOSE), closingIdentityKey(moved));
  assert.notEqual(closingIdentityKey(SEVILLA_CLOSE), closingIdentityKey(noClose));
  assert.notEqual(closingIdentityKey(SEVILLA_CLOSE), closingIdentityKey({ ...SEVILLA_CLOSE, pickId: 'otro' }));
});

test('dedupeClosingRecords: mismo cierre se omite, cierre distinto se guarda, dups en la misma tanda colapsan', () => {
  const dup = { ...SEVILLA_CLOSE, capturedAt: '2026-12-07T19:14:38.230Z', vigFactor: 1.043 };
  const moved = { ...SEVILLA_CLOSE, closingOdds: 1.42, clvPct: 1.8, capturedAt: '2026-12-07T19:30:00.000Z' };
  const stored = [SEVILLA_CLOSE];
  assert.deepEqual(dedupeClosingRecords([dup], stored), { newRecords: [], skipped: 1 });
  assert.deepEqual(dedupeClosingRecords([moved], stored), { newRecords: [moved], skipped: 0 });
  const batch = dedupeClosingRecords([moved, moved], stored);
  assert.equal(batch.newRecords.length, 1);
  assert.equal(batch.skipped, 1);
  assert.deepEqual(dedupeClosingRecords([], stored), { newRecords: [], skipped: 0 });
});

test('reconcileStoredClosures: 4 capturas idénticas del mismo pick adjuntan un solo cierre (el CLV no se infla)', () => {
  const row = {
    id: 'rec-sevilla-test', status: 'PENDING', game: 'Sevilla vs Málaga',
    gameDate: '2026-12-07T20:00:00.000Z', pick: 'Sevilla ML', placedOdds: 1.43, result: null,
  };
  // Las 4 líneas reales de data/closing_ledger.jsonl del 7 dic 2026 (13:08,
  // 13:14, 13:29 y 13:44 CST): mismo cierre, solo cambia capturedAt (y el
  // vigFactor en una). El archivo es append-only: se quedan; la
  // reconciliación debe adjuntar UNA sola vez.
  const recs = ['19:08:20.261Z', '19:14:38.230Z', '19:29:37.408Z', '19:44:37.345Z'].map((t, i) => ({
    ...SEVILLA_CLOSE,
    capturedAt: `2026-12-07T${t}`,
    ...(i === 3 ? { vigFactor: 1.043 } : {}),
  }));
  const { rows, attached } = reconcileStoredClosures([row], recs);
  assert.equal(attached.length, 1);
  assert.equal(rows[0].closingOdds, 1.435);
  assert.equal(rows[0].clvPct, -0.3);
  assert.equal(rows[0].closingCapturedAt, '2026-12-07T19:44:37.345Z'); // gana la más reciente
});
