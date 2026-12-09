import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { evaluateEnsembleConsensus } from '../src/utils/ensemble.js';
import { detectReverseLineMovement } from '../src/utils/rlmDetector.js';
import { getConfidenceTier } from '../src/utils/marketMath.js';
import { loadFutureModelData } from '../api/_lib/futureData.js';
import { createTicketClient } from '../api/_lib/parlayLive.js';
import {
  gradeOfficialPick,
  resolvePlayerPropBoxscore,
  recordPickToLedger,
  flushLedgerMirrors,
  enrichSoccerWithSharpOdds,
} from './alertEngine.js';

function withEnv(vars, fn) {
  const backup = {};
  for (const [k, v] of Object.entries(vars)) {
    backup[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [k, v] of Object.entries(backup)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
}

function withMockFetch(mockFn, fn) {
  const prev = globalThis.fetch;
  globalThis.fetch = mockFn;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.fetch = prev;
    });
}

test('Sleeper injuryIntelligence: estrella Out/IR activa KeyPlayerOut en Voto 3; GTD no veta', () => {
  const baseMatch = {
    home: { name: 'Boston Celtics', elo: 1620 },
    away: { name: 'Miami Heat', elo: 1510 },
    market: { homeOdds: '1.45', awayOdds: '2.85', sharpBookmaker: 'Pinnacle', isPinnacle: true },
    probabilities: { homeWinProb: 68.0, awayWinProb: 32.0 },
    injuryIntelligence: {
      hasStarImpact: true,
      home: { starAbsences: [{ name: 'Jayson Tatum', status: 'Out', isKeyPlayer: true }] },
      away: { starAbsences: [] },
    },
  };
  const outRes = evaluateEnsembleConsensus({
    sport: 'Baloncesto',
    match: baseMatch,
    probs: { homeWinProb: 68.0, awayWinProb: 32.0 },
    mcStats: null,
    pickType: 'MONEYLINE',
    pick: 'Boston Celtics ML',
    edgeVal: 5.5,
    prob: '64.0%',
    odds: '1.65',
  });
  assert.ok(outRes.breakdown.some(b => /KeyPlayerOut/.test(b?.reason || '') && /Jayson Tatum/.test(b?.reason || '')), `esperado veto KeyPlayerOut con nombre: ${JSON.stringify(outRes.breakdown)}`);
  assert.match(outRes.badgeText, /Lesión Crítica/);

  const gtdMatch = {
    ...baseMatch,
    injuryIntelligence: {
      hasStarImpact: true,
      home: { starAbsences: [{ name: 'Jaylen Brown', status: 'GTD', isKeyPlayer: true }] },
      away: { starAbsences: [] },
    },
  };
  const gtdRes = evaluateEnsembleConsensus({
    sport: 'Baloncesto',
    match: gtdMatch,
    probs: { homeWinProb: 68.0, awayWinProb: 32.0 },
    mcStats: null,
    pickType: 'MONEYLINE',
    pick: 'Boston Celtics ML',
    edgeVal: 5.5,
    prob: '64.0%',
    odds: '1.65',
  });
  assert.ok(!/Lesión Crítica/.test(gtdRes.badgeText), 'GTD no debe disparar veto fulminante KeyPlayerOut');
  assert.equal(gtdRes.votesPassed, 2);
});

test('RLM detector: proveedor desconocido no finge ser Pinnacle; sharpBookmaker Pinnacle sí activa veto', () => {
  const unknownBook = detectReverseLineMovement({
    sport: 'Fútbol',
    match: {
      home: { name: 'Team A' },
      away: { name: 'Team B' },
      market: { openHome: 1.80, homeOdds: 1.92, homeRisePct: 6.7 },
    },
    pick: 'Victoria Team A (1X2)',
    pickType: 'MONEYLINE',
  });
  assert.equal(unknownBook.isVetoedByMarket, false);

  const sharpBook = detectReverseLineMovement({
    sport: 'Fútbol',
    match: {
      home: { name: 'Team A' },
      away: { name: 'Team B' },
      market: { openHome: 1.80, homeOdds: 1.92, homeRisePct: 6.7, sharpBookmaker: 'Pinnacle', isPinnacle: true },
    },
    pick: 'Victoria Team A (1X2)',
    pickType: 'MONEYLINE',
  });
  assert.equal(sharpBook.isVetoedByMarket, true);
  assert.match(sharpBook.badgeText, /VETO SHARP DRIFT \(PINNACLE\)/);
});

test('marketMath: propline elegible obtiene Tier A; espn sigue limitado debajo de Tier A', () => {
  const propTier = getConfidenceTier({ probPct: 62, odds: 1.95, votesPassed: 3, oddsSource: 'propline' });
  assert.equal(propTier.tier, 'A');
  assert.equal(propTier.kellyMultiplier, 1.0);

  const espnTier = getConfidenceTier({ probPct: 62, odds: 1.95, votesPassed: 3, oddsSource: 'espn' });
  assert.equal(espnTier.tier, 'B');
  assert.equal(espnTier.kellyMultiplier, 0.75);
});

test('gradeOfficialPick: totales con números en el texto y F5 sin marcador parcial', () => {
  const tot49ers = gradeOfficialPick(
    { id: 'nfl-tot-49', pick: 'San Francisco 49ers Over 46.5', odds: '1.91', stakeUnits: 1.0 },
    { isCompleted: true, homeScore: 28, awayScore: 21, home: { name: 'San Francisco 49ers' }, away: { name: 'Seattle Seahawks' } },
  );
  assert.equal(tot49ers.status, 'won');
  assert.match(tot49ers.scoreDisplay, /Total: 49/);

  const f5Missing = gradeOfficialPick(
    { id: 'mlb-f5-1', pick: 'Yankees F5 ML', odds: '1.85', stakeUnits: 1.0 },
    { isCompleted: true, homeScore: 5, awayScore: 2, home: { name: 'New York Yankees' }, away: { name: 'Boston Red Sox' } },
  );
  assert.equal(f5Missing, null, 'F5 sin f5HomeScore/f5AwayScore no debe calificarse con marcador final');

  const f5WithInnings = gradeOfficialPick(
    { id: 'mlb-f5-2', pick: 'Yankees F5 ML', odds: '1.85', stakeUnits: 1.0 },
    { isCompleted: true, homeScore: 2, awayScore: 5, f5HomeScore: 3, f5AwayScore: 1, home: { name: 'New York Yankees' }, away: { name: 'Boston Red Sox' } },
  );
  assert.equal(f5WithInnings.status, 'won');
});

test('recordPickToLedger + flushLedgerMirrors: espejo EROFS completo y awaitable', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mirror-erofs-'));
  const sentBodies = [];
  try {
    await withEnv({ TELEGRAM_BOT_TOKEN: 'bot-tok', TELEGRAM_LEDGER_CHAT_ID: 'ledger-chat' }, async () => {
      await withMockFetch(async (_url, opts) => {
        sentBodies.push(JSON.parse(opts.body));
        return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
      }, async () => {
        const ledgerFile = path.join(dir, 'pick_ledger.jsonl');
        recordPickToLedger({
          id: 'pick-mirror-1',
          sport: 'Fútbol',
          league: 'LaLiga',
          type: 'TOTALES',
          game: 'Real Madrid vs Sevilla',
          gameDate: '2026-12-09T20:00:00Z',
          pick: 'Over 2.5',
          odds: '1.90',
          prob: '60%',
          oddsSource: 'market',
          confidence: { tier: 'B' },
          consensus: { votesPassed: 3 },
        }, 1.0, { ledgerFile });
        await flushLedgerMirrors();
      });
    });
    assert.equal(sentBodies.length, 1);
    const payload = JSON.parse(sentBodies[0].text.replace(/^LEDGER /, ''));
    assert.equal(payload.sport, 'Fútbol');
    assert.equal(payload.league, 'LaLiga');
    assert.equal(payload.confidenceTier, 'B');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('enrichSoccerWithSharpOdds: cruza nombres con acentos (Atlético vs Atletico)', async () => {
  const matches = [{
    id: 'espn-atl',
    sport: 'futbol',
    league: 'Champions League',
    gameDate: '2026-12-09T20:00:00Z',
    home: { name: 'Atlético Madrid' },
    away: { name: 'Bayern München' },
    market: {},
  }];
  const enriched = await withMockFetch(async (url) => {
    if (String(url).includes('v3.football.api-sports.io')) {
      return new Response(JSON.stringify({ response: [] }), { status: 200 });
    }
    return new Response(JSON.stringify([{
      id: 'odds-1',
      sport_key: 'soccer_uefa_champs_league',
      commence_time: '2026-12-09T20:00:00Z',
      home_team: 'Atletico Madrid',
      away_team: 'Bayern Munich',
      bookmakers: [{
        key: 'pinnacle',
        title: 'Pinnacle',
        markets: [{
          key: 'h2h',
          outcomes: [
            { name: 'Atletico Madrid', price: 2.15 },
            { name: 'Draw', price: 3.40 },
            { name: 'Bayern Munich', price: 3.30 },
          ],
        }],
      }],
    }]), { status: 200 });
  }, () => withEnv({ ODDS_API_KEYS: 'fake-key-for-test' }, () => enrichSoccerWithSharpOdds(matches)));

  assert.equal(enriched[0].sharpValidated, true);
  assert.equal(enriched[0].market.homeOdds, '2.15');
});

test('parlayLive createTicketClient: respeta planes API-Sports con limit_day > 100', async () => {
  const client = createTicketClient({
    apiKey: 'test-key',
    guardMinIntervalMs: 0,
    fetchImpl: async () => new Response(JSON.stringify({
      response: { requests: { current: 50, limit_day: 7500 } },
      errors: {},
    }), { status: 200 }),
  });
  await client.request('/status');
  assert.equal(client.usage().remaining, 7450);
});

test('futureData loadFutureModelData: tolera alias de equipo NBA y frescura de 12h a 48h', async () => {
  const nowTs = Date.parse('2026-12-09T12:00:00Z');
  const kickoff = '2026-12-10T20:00:00Z';
  const twoHoursAgo = new Date(nowTs - 2 * 3600 * 1000).toISOString();
  const data = await loadFutureModelData({
    sports: ['nba'],
    now: () => nowTs,
    oddsKeys: ['test-future-alias-key'],
    fetchImpl: async (input) => {
      const url = new URL(input);
      if (url.hostname === 'site.api.espn.com') {
        if (url.pathname.includes('/standings') || url.pathname.endsWith('/statistics')) {
          return Response.json({ children: [], standings: { entries: [] }, results: { stats: { categories: [] } } });
        }
        return Response.json({
          events: [{
            id: 'nba-clippers',
            date: kickoff,
            status: { type: { state: 'pre' } },
            competitions: [{
              competitors: [
                { homeAway: 'home', team: { id: 12, displayName: 'LA Clippers' } },
                { homeAway: 'away', team: { id: 13, displayName: 'Miami Heat' } },
              ],
            }],
          }],
        });
      }
      if (url.hostname === 'api.the-odds-api.com') {
        return Response.json([{
          id: 'odds-clip',
          home_team: 'Los Angeles Clippers',
          away_team: 'Miami Heat',
          commence_time: kickoff,
          bookmakers: [{
            key: 'pinnacle',
            title: 'Pinnacle',
            last_update: twoHoursAgo,
            markets: [
              { key: 'h2h', outcomes: [{ name: 'Los Angeles Clippers', price: 1.72 }, { name: 'Miami Heat', price: 2.20 }] },
              { key: 'spreads', outcomes: [{ name: 'Los Angeles Clippers', point: -3.5, price: 1.91 }, { name: 'Miami Heat', point: 3.5, price: 1.91 }] },
              { key: 'totals', outcomes: [{ name: 'Over', point: 221.5, price: 1.91 }, { name: 'Under', point: 221.5, price: 1.91 }] },
            ],
          }],
        }]);
      }
      return Response.json({});
    },
  });
  assert.equal(data.matches.nbaMatches.length, 1);
  assert.equal(data.matches.nbaMatches[0].market.homeOdds, 1.72);
});

test('NFL Player Prop Voto 1: no evalúa probs f5/cover ni imprime Edge +-2.4%', () => {
  const res = evaluateEnsembleConsensus({
    sport: 'NFL',
    match: {
      home: { name: 'Minnesota Vikings' },
      away: { name: 'Carolina Panthers' },
      market: { sharpBookmaker: 'Pinnacle', isPinnacle: true },
    },
    probs: { f5: { homeMl: 50, awayMl: 50 } },
    mcStats: { stability: 87, risk: 'Bajo', iterations: 10000 },
    pickType: '🏈 PLAYER PROP (YARDAS POR PASE QB)',
    pick: 'Kirk Cousins Menos de 236.5 yardas por pase',
    edgeVal: 19.6,
    prob: '74.2%',
    odds: '1.83',
  });
  assert.equal(res.votesPassed, 3);
  assert.match(res.breakdown[0].reason, /Player Prop NFL validado/);
  assert.ok(!res.breakdown[0].reason.includes('+-2.4%'));
});

test('gradeOfficialPick y resolvePlayerPropBoxscore: props NFL e historial >1.5 SOT se califican por boxscore real', async () => {
  const propTeamScoreAttempt = gradeOfficialPick(
    { id: 'prop-nfl-401873106-KirkCousins', sport: 'NFL', type: '🏈 PLAYER PROP (YARDAS POR PASE QB)', pick: 'Kirk Cousins Menos de 236.5 yardas por pase', odds: '1.83', stakeUnits: 1.1 },
    { isCompleted: true, homeScore: 30, awayScore: 17, home: { name: 'Minnesota Vikings' }, away: { name: 'Carolina Panthers' } },
  );
  assert.equal(propTeamScoreAttempt, null, 'gradeOfficialPick jamás debe calificar un Player Prop con marcador del partido');

  // Fútbol SOT Más de 1.5 con 1 tiro debe perder (antes >=1 daba WON falso).
  const soccerOneShot = await withMockFetch(async () => Response.json({
    rosters: [{
      team: { displayName: 'Guadalajara' },
      roster: [{
        starter: true,
        athlete: { displayName: 'Ricardo Marín', shortName: 'R. Marín', lastName: 'Marín' },
        stats: [{ name: 'appearances', value: 1 }, { name: 'shotsOnTarget', value: 1 }],
      }],
    }],
  }), () => resolvePlayerPropBoxscore(
    { id: 'prop-soc-401-Marin', sport: 'Fútbol', pick: 'Ricardo Marín Más de 1.5 Tiros a Puerta', odds: '2.60', stakeUnits: 1.1 },
    { id: 'soccer-401', leagueCode: 'mex.1' },
  ));
  assert.equal(soccerOneShot.status, 'lost');

  // NFL Passing Yards boxscore oficial.
  const nflBox = await withMockFetch(async () => Response.json({
    boxscore: {
      players: [{
        team: { displayName: 'Minnesota Vikings' },
        statistics: [{
          name: 'passing',
          keys: ['completions/passingAttempts', 'passingYards'],
          athletes: [{ athlete: { displayName: 'Kirk Cousins', shortName: 'K. Cousins' }, stats: ['28/42', '382'] }],
        }],
      }],
    },
  }), () => resolvePlayerPropBoxscore(
    { id: 'prop-nfl-401873106-KirkCousins', sport: 'NFL', type: '🏈 PLAYER PROP (YARDAS POR PASE QB)', pick: 'Kirk Cousins Menos de 236.5 yardas por pase', odds: '1.83', stakeUnits: 1.1 },
    { id: 'nfl-401873106' },
  ));
  assert.equal(nflBox.status, 'lost');
  assert.equal(nflBox.netUnits, -1.1);
  assert.match(nflBox.scoreDisplay, /382 yardas por pase/);
});
