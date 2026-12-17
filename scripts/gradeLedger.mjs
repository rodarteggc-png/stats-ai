#!/usr/bin/env node
// scripts/gradeLedger.mjs
// CALIFICACIÓN AUDITADA DEL PICK LEDGER CON RESULTADOS REALES (ESPN, sin llave).
//
// Mejora 1 del plan 2026-11-10: cerrar los picks PENDING del ledger con el
// marcador final real, sin inventar resultados y sin tocar la matemática ni
// los 5 candados. Respeta las reglas del repo:
//  - Los Player Props NUNCA se califican contra el marcador del partido
//    (necesitan boxscore por jugador; quedan PENDING con motivo).
//  - Sin cuota de cierre capturada, closingOdds y clvPct quedan en null
//    (nunca se copia la cuota publicada ni se inventa un CLV 0; ver
//    auditoría 2026-11-02 en AGENTS.md).
//  - Cada cierre queda registrado en data/pick_ledger_closures.jsonl como
//    rastro forense (pick, marcador, fuente, fecha).
//
// Uso:
//   node scripts/gradeLedger.mjs               (dry-run: solo muestra qué cerraría)
//   node scripts/gradeLedger.mjs --apply       (escribe los cierres)
//   node scripts/gradeLedger.mjs --id <id>     (solo ese pick)
//   node scripts/gradeLedger.mjs --limit 5     (máximo N picks)
//
// Fuentes de resultados (gratuitas, sin llave, ya usadas por el proyecto):
//   ESPN Scoreboard: NBA, NCAAF (groups=80), MLB y fútbol (usa.1, uefa.champions,
//   uefa.wchampions, esp.1, ita.1, fra.1). Una consulta por (deporte, liga, fecha).

import fs from 'fs';
import {finalEvidence,verifyFinal} from './shadowFinal.mjs';
import { espnLeagueFor } from './captureClosingOdds.mjs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LEDGER_PATH = path.join(__dirname, '..', 'data', 'pick_ledger.jsonl');
const CLOSURES_PATH = path.join(__dirname, '..', 'data', 'pick_ledger_closures.jsonl');

// ---------------------------------------------------------------------------
// Normalización y emparejamiento de equipos (mismo criterio que history.js)
// ---------------------------------------------------------------------------
export function normalizeTeamName(str) {
  if (!str) return '';
  return String(str)
    .replace(/^#\d+\s+/, '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function teamTokens(name) {
  return normalizeTeamName(name).split(' ').filter(Boolean);
}

// Puntuación de emparejamiento entre dos nombres de equipo: 2 = idénticos,
// 1 = un nombre está contenido en el otro (ej. "Servette" en "Servette FC"),
// 0 = sin coincidencia. Para un partido se exige que AMBOS equipos sumen
// al menos 2 puntos en total y que ninguno sea 0 salvo que el otro sea exacto.
export function teamMatchScore(a, b) {
  const na = normalizeTeamName(a);
  const nb = normalizeTeamName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 2;
  if (na.includes(nb) || nb.includes(na)) return 1;
  const ta = new Set(teamTokens(a));
  const tb = new Set(teamTokens(b));
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return shared >= 1 ? 1 : 0;
}

export function isTeamMatch(a, b) {
  return teamMatchScore(a, b) >= 1;
}

// ---------------------------------------------------------------------------
// Interpretación del mercado del pick (texto libre en español)
// ---------------------------------------------------------------------------
import { parsePickMarket } from '../src/utils/pickMarket.js';
export { parsePickMarket };

export function gradePick(market, homeName, awayName, homeScore, awayScore) {
  if (!market || market.kind === 'prop' || market.kind === 'unknown') return null;
  if (![homeScore,awayScore].every(v=>/^\d+$/.test(String(v)))) return null;
  const hs = Number(homeScore);
  const as = Number(awayScore);
  const homeMatch = teamMatchScore(market.team, homeName);
  const awayMatch = teamMatchScore(market.team, awayName);
  const mine = homeMatch === awayMatch ? null : homeMatch > awayMatch ? hs : as;
  const opp = homeMatch > awayMatch ? as : hs;
  switch (market.kind) {
    case 'btts': {
      const both = hs > 0 && as > 0;
      return market.value === 'yes' ? (both ? 'WON' : 'LOST') : (both ? 'LOST' : 'WON');
    }
    case 'total': {
      const total = hs + as;
      if (total === market.line) return 'PUSH';
      return market.side === 'over' ? (total > market.line ? 'WON' : 'LOST') : (total < market.line ? 'WON' : 'LOST');
    }
    case 'spread': {
      if (!market.team || !Number.isInteger(market.line * 2) || market.line == null) return null;
      if (mine === null) return null;
      const adjusted = mine + market.line;
      if (adjusted === opp) return 'PUSH';
      return adjusted > opp ? 'WON' : 'LOST';
    }
    case 'doubleChance': {
      if (market.side === '1X') return hs >= as ? 'WON' : 'LOST';
      if (market.side === 'X2') return as >= hs ? 'WON' : 'LOST';
      return hs !== as ? 'WON' : 'LOST';
    }
    case 'moneyline': {
      if (mine === null) return null;
      if (mine === opp) return market.isThreeWay ? 'LOST' : 'PUSH';
      return mine > opp ? 'WON' : 'LOST';
    }
    default:
      return null;
  }
}

export function computePnl(result, placedOdds, stake) {
  const odds = Number(placedOdds);
  const st = Number(stake);
  if (!Number.isFinite(odds) || odds <= 1 || !Number.isFinite(st) || st <= 0) return null;
  if (result === 'WON') return Number(((odds - 1) * st).toFixed(2));
  if (result === 'LOST') return -st;
  if (result === 'PUSH' || result === 'VOID') return 0;
  return null;
}

// ---------------------------------------------------------------------------
// Resultados reales vía ESPN Scoreboard (gratis, sin llave)
// ---------------------------------------------------------------------------
const SOCCER_LEAGUE_SLUGS = {
  'MLS (EE.UU.)': 'usa.1',
  'Champions League': 'uefa.champions',
  "UEFA Women's Champions League": 'uefa.wchampions',
  'LaLiga': 'esp.1',
  'Serie A': 'ita.1',
  'Ligue 1 (Francia)': 'fra.1',
};

function espnEndpointsFor(pick) {
  // ESPN agrupa por fecha local de EE. UU.: un partido de las 19:00 CDT
  // queda en la fecha UTC del día siguiente. Se consultan el día del
  // partido y el anterior y se fusionan los eventos.
  const raw = String(pick.gameDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return [];
  const day = new Date(`${raw}T12:00:00Z`);
  if (!Number.isFinite(day.getTime())) return [];
  const prev = new Date(day.getTime() - 86400000).toISOString().slice(0, 10).replaceAll('-', '');
  const dates = [...new Set([raw.replaceAll('-', ''), prev])];
  const build = (path) => dates.map(d => ({
    key: `${path}|${d}`, league:path.split('/')[1],
    url: `https://site.api.espn.com/apis/site/v2/sports/${path}/scoreboard?dates=${d}${path === 'football/college-football' ? '&groups=80&limit=100' : ''}`,
  }));
  const mapped = espnLeagueFor(pick);
  if (mapped) return build(mapped.sport + '/' + mapped.league);
  switch (pick.sport) {
    case 'Baloncesto': return build('basketball/nba');
    case 'NCAAF': return build('football/college-football');
    case 'MLB': return build('baseball/mlb');
    case 'Fútbol': {
      const slug = SOCCER_LEAGUE_SLUGS[pick.league];
      if (!slug) return [];
      return build(`soccer/${slug}`);
    }
    default: return [];
  }
}

function parseEspnEvents(data,league) {
  const espnLeague=data?.leagues?.[0]?.slug ?? league;
  if (espnLeague!==league) return [];
  const games = [];
  for (const ev of data?.events || []) {
    const comp = ev.competitions?.[0];
    if (!comp || comp.status?.type?.state !== 'post') continue;
    const home = comp.competitors?.find(c => c.homeAway === 'home');
    const away = comp.competitors?.find(c => c.homeAway === 'away');
    if (!home || !away || comp.status.type.completed === false) continue;
    if ([home.score, away.score].some(v => !/^\d+$/.test(String(v)))) continue;
    const hs = Number(home.score);
    const as = Number(away.score);
    if (!Number.isFinite(hs) || !Number.isFinite(as)) continue;
    games.push({
      espnLeague,teamIds:[home.team?.id ?? null,away.team?.id ?? null],
      statusName:comp.status.type.name ?? null,
      eventId: ev.id, date: ev.date || comp.date, completed: comp.status.type.completed,
      home: home.team?.displayName || '',
      away: away.team?.displayName || '',
      homeScore: hs,
      awayScore: as,
      score: `${hs}-${as}`,
    });
  }
  return games;
}

export function findGame(games, homeName, awayName) {
  let best = null;
  let bestScore = 0;
  for (const g of games) {
    const direct = teamMatchScore(homeName, g.home) + teamMatchScore(awayName, g.away);
    const swapped = teamMatchScore(homeName, g.away) + teamMatchScore(awayName, g.home);
    const score = Math.max(direct, swapped);
    // Exige ambos equipos reconocidos (al menos un token compartido cada uno)
    // y al menos 2 puntos en total: un exacto (2) o dos contenidos (1+1).
    // El mejor puntaje gana, así que si el partido real está en la lista,
    // un parecido (ej. Real Sociedad vs Real Madrid) nunca lo desplaza.
    const minSide = Math.min(
      Math.max(teamMatchScore(homeName, g.home), teamMatchScore(homeName, g.away)),
      Math.max(teamMatchScore(awayName, g.home), teamMatchScore(awayName, g.away)),
    );
    if (score >= 2 && minSide >= 1 && score > bestScore) {
      best = { ...g, swapped: swapped > direct };
      bestScore = score;
    }
  }
  return best;
}

function splitGame(game) {
  const parts = String(game || '').split(/\s+vs\s+/i);
  if (parts.length !== 2) return { home: '', away: '' };
  return { home: parts[0].trim(), away: parts[1].trim() };
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

export async function gradePendingPicks({ inputRows, strict = false, fetchImpl = fetch, apply = false, onlyId = null, limit = Infinity, ledgerPath = LEDGER_PATH, closuresPath = null } = {}) {
  // closuresPath separado para el ledger paper (gradePaper): las clausuras
  // paper nunca deben mezclarse con pick_ledger_closures.jsonl del récord real.
  const closuresFile = closuresPath || path.join(path.dirname(ledgerPath), 'pick_ledger_closures.jsonl');
  if (inputRows && apply) throw new Error('No se puede sobrescribir el ledger con una vista parcial');
  if (!inputRows && !fs.existsSync(ledgerPath)) return { graded: [], skipped: [], error: 'Ledger no encontrado.' };
  const picks = inputRows ?? fs.readFileSync(ledgerPath, 'utf-8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const pending = picks.filter(p => p.status === 'PENDING' && (!onlyId || p.id === onlyId)).slice(0, limit);
  const cache = new Map();
  const graded = [];
  const skipped = [];
  for (const pick of pending) {
    const market = parsePickMarket(pick.pick, pick.type, pick.market);
    if (strict && (/\b(f5|innings|1h|1q|primer tiempo|primera mitad)\b/i.test(pick.pick + ' ' + pick.type)
      || (market.kind === 'total' && !Number.isInteger(2 * market.line)))) {
      skipped.push({id: pick.id, reason:'Requiere liquidación específica.'});
      continue;
    }
    if (market.kind === 'prop' || market.kind === 'unknown') {
      skipped.push({ id: pick.id, reason: market.reason || 'Mercado no calificable.' });
      continue;
    }
    const endpoints = espnEndpointsFor(pick);
    if (!endpoints.length) {
      skipped.push({ id: pick.id, reason: `Sin fuente de resultados para ${pick.sport} / ${pick.league}.` });
      continue;
    }
    const games = [];
    let fetchError = null;
    for (const endpoint of endpoints) {
      if (!cache.has(endpoint.key)) {
        try {
          const res = await fetchImpl(endpoint.url, { signal: AbortSignal.timeout(8000) });
          if (!res.ok) throw new Error(`ESPN HTTP ${res.status}`);
          cache.set(endpoint.key, parseEspnEvents(await res.json(),endpoint.league));
        } catch (e) {
          cache.set(endpoint.key, { __error: e.message });
        }
        await sleep(300);
      }
      const cached = cache.get(endpoint.key);
      if (cached?.__error) fetchError = cached.__error;
      else games.push(...cached);
    }
    if (fetchError && !games.length) {
      skipped.push({ id: pick.id, reason: `Fuente de resultados falló: ${fetchError}` });
      continue;
    }
    const { home, away } = splitGame(pick.game);
    let candidates = games;
    if (strict && pick.origin==='shadow') {
      const found=games.filter(g=>g.eventId===pick.evidence?.espnEventId);
      const signatures=new Set(found.map(g=>JSON.stringify([finalEvidence(pick,g),g.score])));
      candidates=signatures.size===1 && verifyFinal(pick,finalEvidence(pick,found[0])) ? [found[0]] : [];
    } else if (strict) {
      // Conservar los criterios del registro oficial.
      const exact = games.filter(g => g.completed && g.eventId
        && (!pick.evidence?.espnEventId || g.eventId === pick.evidence.espnEventId)
        && Math.abs(Date.parse(g.date) - Date.parse(pick.gameDate)) <= 30 * 60000
        && ((normalizeTeamName(home) === normalizeTeamName(g.home) && normalizeTeamName(away) === normalizeTeamName(g.away))
          || (normalizeTeamName(home) === normalizeTeamName(g.away) && normalizeTeamName(away) === normalizeTeamName(g.home))));
      candidates = [...new Map(exact.map(g => [g.eventId, g])).values()];
      if (candidates.length !== 1 || new Set(exact.map(g=>g.score)).size !== 1) candidates = [];
    }
    const game = strict && pick.origin==='shadow' ? candidates[0] : findGame(candidates, home, away);
    if (!game) {
      skipped.push({ id: pick.id, reason: `Partido no encontrado en ESPN (${pick.league}, ${String(pick.gameDate).slice(0, 10)}).` });
      continue;
    }
    const homeScore = game.swapped ? game.awayScore : game.homeScore;
    const awayScore = game.swapped ? game.homeScore : game.awayScore;
    const result = gradePick(market, home, away, homeScore, awayScore);
    if (!result) {
      skipped.push({ id: pick.id, reason: 'No se pudo calificar con el marcador encontrado.' });
      continue;
    }
    graded.push({
      id: pick.id, pick, market, game,
      result,
      score: `${homeScore}-${awayScore}`,
      pnlUnits: computePnl(result, pick.placedOdds, pick.stakeUnits),
    });
  }
  if (apply && graded.length) {
    const byId = new Map(graded.map(g => [g.id, g]));
    const updated = picks.map(p => {
      const g = byId.get(p.id);
      if (!g) return p;
      return {
        ...p,
        status: 'CLOSED',
        result: g.result,
        score: g.score,
        // Sin captura de cierre no hay CLV: null, nunca 0 inventado.
        // Si captureClosingOdds.mjs ya capturó el cierre (ESPN/DraftKings),
        // se conserva: borrarlo aquí era lo que dejaba el CLV en 0 siempre.
        closingOdds: p.closingOdds ?? null,
        clvPct: p.clvPct ?? null,
        pnlUnits: g.pnlUnits,
        closedAt: new Date().toISOString(),
        closedBy: 'gradeLedger.mjs (ESPN Scoreboard)',
      };
    });
    fs.writeFileSync(ledgerPath, updated.map(p => JSON.stringify(p)).join('\n') + '\n', 'utf-8');
    const lines = graded.map(g => JSON.stringify({
      pickId: g.id, closedAt: new Date().toISOString(), source: 'espn-scoreboard',
      game: g.pick.game, pick: g.pick.pick, score: g.score,
      result: g.result, pnlUnits: g.pnlUnits,
      closingOdds: g.pick.closingOdds ?? null, clvPct: g.pick.clvPct ?? null,
      closingSource: g.pick.closingSource ?? null, beatClosingLine: g.pick.beatClosingLine ?? null,
    })).join('\n') + '\n';
    fs.appendFileSync(closuresFile, lines, 'utf-8');
  }
  return { graded, skipped, total: pending.length };
}

// Corrección del bug de CLV en cierres viejos: los 7 picks cerrados con
// closingOdds == placedOdds y clvPct == 0 son el síntoma del bug documentado
// en la auditoría 2026-11-02 (se copiaba la cuota publicada como cierre).
// Sin captura real de cierre, el CLV correcto es desconocido (null).
export function fixLegacyClvZeros({ apply = false } = {}) {
  if (!fs.existsSync(LEDGER_PATH)) return { fixed: [] };
  const picks = fs.readFileSync(LEDGER_PATH, 'utf-8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const fixed = picks.filter(p => p.status === 'CLOSED' && Number(p.clvPct) === 0
    && p.closingOdds !== null && Number(p.closingOdds) === Number(p.placedOdds));
  if (apply && fixed.length) {
    const ids = new Set(fixed.map(p => p.id));
    const updated = picks.map(p => (ids.has(p.id)
      ? { ...p, closingOdds: null, clvPct: null, clvFixedAt: new Date().toISOString() }
      : p));
    fs.writeFileSync(LEDGER_PATH, updated.map(p => JSON.stringify(p)).join('\n') + '\n', 'utf-8');
    const lines = fixed.map(p => JSON.stringify({
      pickId: p.id, closedAt: new Date().toISOString(), source: 'clv-bug-correction',
      game: p.game, pick: p.pick, result: p.result, pnlUnits: p.pnlUnits,
      note: 'CLV 0 era el bug de closePick (cierre = cuota publicada); sin captura real el CLV es desconocido (null).',
    })).join('\n') + '\n';
    fs.appendFileSync(CLOSURES_PATH, lines, 'utf-8');
  }
  return { fixed: fixed.map(p => p.id) };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const fixClv = args.includes('--fix-clv');
  const idIdx = args.indexOf('--id');
  const onlyId = idIdx !== -1 ? args[idIdx + 1] : null;
  const limitIdx = args.indexOf('--limit');
  const limit = limitIdx !== -1 ? Number(args[limitIdx + 1]) : Infinity;
  const { graded, skipped, total } = await gradePendingPicks({ apply, onlyId, limit });
  const wins = graded.filter(g => g.result === 'WON').length;
  const losses = graded.filter(g => g.result === 'LOST').length;
  const pushes = graded.filter(g => g.result === 'PUSH').length;
  const net = graded.length && graded.every(g => Number.isFinite(g.pnlUnits))
    ? graded.reduce((a, g) => a + g.pnlUnits, 0) : null;
  const netLabel = net === null ? 'P&L sin datos completos' : `${net >= 0 ? '+' : ''}${net.toFixed(2)}u`;
  console.log(`\n${apply ? '✅ CIERRES APLICADOS' : '🔍 DRY-RUN (sin escribir, usa --apply para guardar)'}`);
  console.log(`Pendientes revisados: ${total} | Calificables: ${graded.length} (${wins}W-${losses}L-${pushes}P, ${netLabel}) | Sin calificar: ${skipped.length}`);
  for (const g of graded) {
    const pnl = g.pnlUnits === null ? 'P&L sin datos' : `${g.pnlUnits >= 0 ? '+' : ''}${g.pnlUnits}u`;
    console.log(` • [${g.id}] ${g.result} ${g.score} (${pnl}) — ${g.pick.game} → ${g.pick.pick}`);
  }
  for (const s of skipped) {
    console.log(` • [${s.id}] SIN CALIFICAR: ${s.reason}`);
  }
  if (fixClv) {
    const { fixed } = fixLegacyClvZeros({ apply });
    console.log(`\nCorrección CLV legacy: ${fixed.length} cierres con CLV 0 inventado → null (${apply ? 'aplicada' : 'dry-run'}).`);
    if (fixed.length) console.log(`   ${fixed.join(', ')}`);
  }
  console.log('');
}
