import {espnBook,decimal,espnSelection,teamLabel,sameEvent} from '../src/utils/espnEvidence.js';
import { parsePickMarket } from '../src/utils/pickMarket.js';
// scripts/captureClosingOdds.mjs
// Captura de cuota de cierre con ESPN (DraftKings), GRATIS, sin llave ni cuota.
// Uso: node scripts/captureClosingOdds.mjs [--dry-run] [--window-mins 90] [--paper] [--test-event nba:401909966]
//
// Por qué existe: la auditoría pedía el cierre DESPUÉS del partido, y tanto
// ESPN como The Odds API solo lo dan ANTES del inicio (tras el final ESPN
// devuelve odds=null). Este script corre 10-15 min antes de cada partido,
// captura la línea actual de ESPN (su campo "close") y la guarda como cierre.
//
// Qué guarda por pick (en data/pick_ledger.jsonl y en data/closing_ledger.jsonl):
//   closingOdds / closingOddsNoVig / clvPct / beatClosingLine (vs DraftKings)
//   openOdds / openLine / closingLine + lineMovement (análisis Machina abierto)
//   closingSource='espn_draftkings', closingCapturedAt (ISO).
// Si la línea se movió a otro número (ej. total 228.5 -> 225.5), no hay cuota
// exacta para la línea del pick: se guarda el movimiento y CLV queda null,
// nunca inventado. BTTS y props no tienen mercado en ESPN: quedan null con motivo.
//
// No toca: despacho, 5 candados, Kelly, stakes, resultados ni P&L. Solo añade
// campos de cierre a picks PENDING cuyo partido aún no empezó.
//
// Fuente de picks (Opción A, 2026-12-07): además del ledger, lee las picks
// ALERTADAS de scanner-state.json (alertedPicks, --state-file). El ledger solo
// contiene picks ya confirmados días después del partido, así que duePicks
// sobre el ledger era 0 siempre y el CLV quedó en n=0 durante 13 días. Cada
// cierre se guarda en data/closing_ledger.jsonl y la reconciliación de cada
// corrida lo adjunta a la fila del ledger cuando esta aparece (realImport),
// sin crear filas ni tocar result/stake/odds.
// Requiere Node 18+ (fetch global). Sin dependencias.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeLineMovement } from '../src/services/lineMovementService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const LEDGER = path.join(ROOT, 'data', 'pick_ledger.jsonl');
const PAPER_LEDGER = path.join(ROOT, 'data', 'paper_ledger.jsonl');
const CLOSING_LEDGER = path.join(ROOT, 'data', 'closing_ledger.jsonl');
const PAPER_CLOSING_LEDGER = path.join(ROOT, 'data', 'paper_closing_ledger.jsonl');

const ESPN_BASE = 'https://site.api.espn.com/apis/site/v2/sports';
const FETCH_TIMEOUT_MS = 8000;

// Opción C (Fase 3, 2026-11-24, decisión de Tavo): el ledger se lee desde
// GitHub (rama main), no del clon local. El clon local del cron tenía 38
// líneas contra 64 en GitHub (verificado: las 38 locales son subconjunto,
// sin ids ni cierres locales que GitHub no tenga), así que duePicks era 0
// siempre. Si GitHub falla, se usa el archivo local como respaldo; la
// captura nunca se rompe por esto. La escritura sigue siendo local
// (closing_ledger.jsonl + ledger local con los campos de cierre).
const GITHUB_LEDGER_URL = 'https://raw.githubusercontent.com/rodarteggc-png/stats-ai/main/data/pick_ledger.jsonl';
const GITHUB_FETCH_TIMEOUT_MS = 8000;
const VIG_FALLBACK = 1.0476; // -110/-110 estándar, solo si no hay ambos lados para de-vig.

// ---------------------------------------------------------------------------
// Utilidades puras (exportadas para las pruebas)
// ---------------------------------------------------------------------------
export function normalizeName(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

export function namesMatch(a, b) {
  const na = normalizeName(a); const nb = normalizeName(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  // Nombres con sufijos (FC, SC, City...) o abreviaturas: basta con que uno
  // contenga al otro y compartan al menos 2 palabras significativas.
  if (na.includes(nb) || nb.includes(na)) return true;
  const wa = na.split(' ').filter(w => w.length > 2);
  const wb = nb.split(' ').filter(w => w.length > 2);
  const common = wa.filter(w => wb.includes(w));
  return common.length >= 2;
}

export function americanToDecimal(odds) {
  const value=decimal(odds);
  return value===null ? null : Number(value.toFixed(3));
}

export function parseLineNumber(s) {
  if (s === null || s === undefined) return null;
  const value = String(s).trim().replace(/^[ou]/i, '').trim();
  if (!value) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function impliedProb(decimal) {
  return decimal > 1 ? 1 / decimal : null;
}

// De-vig con los lados disponibles del mercado (Machina devig). Si solo hay
// un lado, se usa el vig estándar como supuesto explícito.
export function devigDecimal(closingDecimal, otherDecimals = []) {
  const probs = [impliedProb(closingDecimal), ...otherDecimals.map(impliedProb)]
    .filter(p => p !== null);
  if (probs.length < 2) {
    return { noVig: Number((closingDecimal / VIG_FALLBACK).toFixed(2)), vigFactor: VIG_FALLBACK, assumed: true };
  }
  const overround = probs.reduce((a, b) => a + b, 0);
  const fair = probs[0] / overround;
  return { noVig: Number((1 / fair).toFixed(2)), vigFactor: Number(overround.toFixed(4)), assumed: false };
}

export function clvPct(placed, closing) {
  if (!(placed > 1) || !(closing > 1)) return null;
  return Number((((placed / closing) - 1) * 100).toFixed(1));
}

// ---------------------------------------------------------------------------
// Mapeo liga del ledger -> ESPN (slug) + tipo de endpoint
// ---------------------------------------------------------------------------
const SOCCER_LEAGUES = [
  { match: ['premier'], espn: 'eng.1', name: 'Premier League' },
  { match: ['laliga', 'la liga'], espn: 'esp.1', name: 'LaLiga' },
  { match: ['serie a'], espn: 'ita.1', name: 'Serie A' },
  { match: ['bundesliga'], espn: 'ger.1', name: 'Bundesliga' },
  { match: ['ligue 1'], espn: 'fra.1', name: 'Ligue 1' },
  { match: ['eredivisie'], espn: 'ned.1', name: 'Eredivisie' },
  { match: ['liga portugal', 'primeira'], espn: 'por.1', name: 'Liga Portugal' },
  { match: ['championship'], espn: 'eng.2', name: 'Championship' },
  // La femenil VA ANTES que la genérica 'champions league': espnLeagueFor
  // devuelve la PRIMERA coincidencia y "UEFA Women's Champions League"
  // contiene 'champions league'; sin este orden caería en uefa.champions.
  { match: ["women's champions", 'womens champions', 'uefa women'], espn: 'uefa.wchampions', name: "UEFA Women's Champions League" },
  { match: ['champions league'], espn: 'uefa.champions', name: 'Champions League' },
  { match: ['mls'], espn: 'usa.1', name: 'MLS' },
  { match: ['liga mx femenil'], espn: 'mex.w.1', name: 'Liga MX Femenil' },
  { match: ['liga mx'], espn: 'mex.1', name: 'Liga MX' },
  // Copas nacionales en cobertura del motor: sin este mapeo sus picks
  // quedaban sin captura de cierre (CLV null siempre).
  { match: ['copa del rey'], espn: 'esp.copa_del_rey', name: 'Copa del Rey' },
  { match: ['coppa italia'], espn: 'ita.coppa_italia', name: 'Coppa Italia' },
  { match: ['knvb'], espn: 'ned.cup', name: 'Dutch KNVB Beker' },
];

export function espnLeagueFor(pick) {
  const sport = normalizeName(pick.sport || '');
  const league = normalizeName(pick.league || '');
  if (sport.includes('baloncesto') || league === 'nba') return { sport: 'basketball', league: 'nba', kind: 'us' };
  if (league.includes('nfl') || sport.includes('nfl')) return { sport: 'football', league: 'nfl', kind: 'us' };
  if (league.includes('ncaaf') || league.includes('colegial')) return { sport: 'football', league: 'college-football', kind: 'us' };
  if (sport.includes('mlb') || sport.includes('beisbol') || league.includes('major league baseball')) return { sport: 'baseball', league: 'mlb', kind: 'us' };
  if (sport.includes('futbol') || sport.includes('fútbol') || sport.includes('soccer')) {
    for (const l of SOCCER_LEAGUES) {
      if (l.match.some(m => league.includes(m))) return { sport: 'soccer', league: l.espn, kind: 'soccer', name: l.name };
    }
  }
  return null;
}

function yyyymmdd(d) {
  return d.toISOString().slice(0, 10).replaceAll('-', '');
}

// ---------------------------------------------------------------------------
// Cliente ESPN (inyectable para pruebas)
// ---------------------------------------------------------------------------
export async function espnJson(url, fetchFn = globalThis.fetch) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchFn(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Stats-AI Pro closing capture)' }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`ESPN HTTP ${res.status} en ${url}`);
    return await res.json();
  } finally { clearTimeout(t); }
}

function competitorsOf(comp) {
  const list = comp?.competitors || [];
  const home = list.find(c => c.homeAway === 'home')?.team;
  const away = list.find(c => c.homeAway === 'away')?.team;
  return { home, away };
}

export function findEvent(events, homeName, awayName, gameDateMs, toleranceMs = 30 * 60000) {
  for (const ev of events || []) {
    const comp = ev.competitions?.[0];
    if (!comp) continue;
    const { home, away } = competitorsOf(comp);
    const hn = home?.displayName || home?.name || '';
    const an = away?.displayName || away?.name || '';
    const dateMs = Date.parse(ev.date || comp.date);
    if (!Number.isFinite(dateMs)) continue;
    if (Math.abs(dateMs - gameDateMs) > toleranceMs) continue;
    if (namesMatch(hn, homeName) && namesMatch(an, awayName)) return ev;
    if (namesMatch(hn, awayName) && namesMatch(an, homeName)) return ev; // orientación invertida
  }
  return null;
}

// ---------------------------------------------------------------------------
// Extracción del cierre para el mercado del pick
// ---------------------------------------------------------------------------
function pickMarket(pick) {
  const p = String(pick.pick || '').toLowerCase();
  if (parsePickMarket(pick.pick, pick.type, pick.market).kind === 'prop') {
    return { market: 'unsupported', reason: 'Prop sin cierre comparable' };
  }
  // Primero lo no cubierto: los props ("Más de 1.5 Tiros") contienen "más de"
  // y un número, y sin este orden se confundirían con un total.
  if (/doble|o empate| 1x| x2|ambos|btts|tiros|prop|f5|innings|corners|tarjetas|ponches/.test(p)) {
    return { market: 'unsupported', reason: 'BTTS/props/doble oportunidad no tienen mercado en ESPN' };
  }
  const total = p.match(/(?:over|under|más de|menos de)\s*(\d+(?:\.\d+)?)/);
  if (total) return { market: 'total', isOver: /over|más de/.test(p), line: Number(total[1]) };
  const parsed = parsePickMarket(pick.pick, pick.type, pick.market);
  if (parsed.kind === 'spread') {
    return parsed.line == null ? { market: 'unsupported', reason: 'Sin línea' } : { market: 'spread', line: parsed.line };
  }
  if (/\bempate\b|\bdraw\b/.test(p)) return { market: 'moneyline', side: 'draw' };
  return { market: 'moneyline', side: null }; // equipo por nombre
}

function sideOfPick(pick, homeName, awayName) {
  const team = teamLabel(parsePickMarket(pick.pick, pick.type, pick.market).team,pick.evidence?.sport);
  if (team) {
    if (normalizeName(team) === normalizeName(homeName)) return 'home';
    if (normalizeName(team) === normalizeName(awayName)) return 'away';
    if (namesMatch(team,homeName) === namesMatch(team,awayName)) return null;
    return namesMatch(team,homeName) ? 'home' : 'away';
  }
  const p = String(pick.pick || '').toLowerCase();
  if (namesMatch(p.split(/ [+-]?\d/)[0], homeName) || normalizeName(p).includes(normalizeName(homeName))) return 'home';
  if (namesMatch(p.split(/ [+-]?\d/)[0], awayName) || normalizeName(p).includes(normalizeName(awayName))) return 'away';
  // El texto del pick a veces trae solo el nombre del equipo al inicio.
  const first = normalizeName(p).split(' ').slice(0, 3).join(' ');
  if (namesMatch(first, homeName)) return 'home';
  if (namesMatch(first, awayName)) return 'away';
  return null;
}

export function extractClosing(pick, espnOdds, homeName, awayName) {
  if (!espnOdds || typeof espnOdds !== 'object') return { ok: false, reason: 'ESPN sin cuotas para este partido' };
  const mkt = pickMarket(pick);
  if (mkt.market === 'unsupported') return { ok: false, reason: mkt.reason };
  const placed = Number(pick.placedOdds || pick.odds);
  const lineMovement = analyzeLineMovement(espnOdds);
  const base = { source: 'espn_draftkings', lineMovement };

  if (mkt.market === 'total') {
    const side = mkt.isOver ? espnOdds.total?.over : espnOdds.total?.under;
    const other = mkt.isOver ? espnOdds.total?.under : espnOdds.total?.over;
    const closeLine = parseLineNumber(side?.close?.line);
    const openLine = parseLineNumber(side?.open?.line);
    if (closeLine === null) return { ok: false, reason: 'ESPN sin total de cierre', ...base };
    if (closeLine !== mkt.line) {
      return { ok: true, lineMoved: true, openLine, closingLine: closeLine, openOdds: americanToDecimal(side?.open?.odds), closingOdds: null, clvPct: null, reason: `Línea movida: pick ${mkt.isOver ? 'OVER' : 'UNDER'} ${mkt.line}, cierre ${closeLine}`, ...base };
    }
    const closing = americanToDecimal(side?.close?.odds);
    const open = americanToDecimal(side?.open?.odds);
    if (!closing) return { ok: false, reason: 'ESPN sin cuota de cierre para el total', ...base };
    const oppositeLine = parseLineNumber(other?.close?.line);
    const oppositeOdds = oppositeLine === closeLine ? americanToDecimal(other?.close?.odds) : null;
    const dv = devigDecimal(closing, [oppositeOdds].filter(Boolean));
    return { ok: true, oppositeLine, oppositeOdds, market:mkt.market, period:'full_game', lineMoved: false, openLine, closingLine: closeLine, openOdds: open, closingOdds: closing, closingOddsNoVig: dv.noVig, vigFactor: dv.vigFactor, clvPct: clvPct(placed, closing), ...base };
  }

  if (mkt.market === 'spread') {
    const side = sideOfPick(pick, homeName, awayName);
    if (!side) return { ok: false, reason: 'No se pudo identificar el lado del spread en el pick', ...base };
    const ps = espnOdds.pointSpread?.[side];
    const other = espnOdds.pointSpread?.[side === 'home' ? 'away' : 'home'];
    const closeLine = parseLineNumber(ps?.close?.line);
    const openLine = parseLineNumber(ps?.open?.line);
    if (closeLine === null) return { ok: false, reason: 'ESPN sin spread de cierre', ...base };
    if (closeLine !== mkt.line) {
      return { ok: true, lineMoved: true, openLine, closingLine: closeLine, openOdds: americanToDecimal(ps?.open?.odds), closingOdds: null, clvPct: null, reason: `Línea movida: pick spread ${mkt.line}, cierre ${closeLine}`, ...base };
    }
    const closing = americanToDecimal(ps?.close?.odds);
    const open = americanToDecimal(ps?.open?.odds);
    if (!closing) return { ok: false, reason: 'ESPN sin cuota de cierre para el spread', ...base };
    const oppositeLine = parseLineNumber(other?.close?.line);
    const oppositeOdds = oppositeLine === -closeLine ? americanToDecimal(other?.close?.odds) : null;
    const dv = devigDecimal(closing, [oppositeOdds].filter(Boolean));
    return { ok: true, oppositeLine, oppositeOdds, market:mkt.market, period:'full_game', lineMoved: false, openLine, closingLine: closeLine, openOdds: open, closingOdds: closing, closingOddsNoVig: dv.noVig, vigFactor: dv.vigFactor, clvPct: clvPct(placed, closing), ...base };
  }

  // moneyline / 1X2
  const side = mkt.side || sideOfPick(pick, homeName, awayName);
  if (!side) return { ok: false, reason: 'No se pudo identificar el lado del moneyline en el pick', ...base };
  const ml = espnOdds.moneyline?.[side];
  const closing = americanToDecimal(ml?.close?.odds);
  const open = americanToDecimal(ml?.open?.odds);
  if (!closing) return { ok: false, reason: 'ESPN sin moneyline de cierre', ...base };
  const others = ['home', 'away', 'draw'].filter(s => s !== side)
    .map(s => americanToDecimal(espnOdds.moneyline?.[s]?.close?.odds)).filter(Boolean);
  const dv = devigDecimal(closing, others);
  return { ok: true, lineMoved: false, openLine: null, closingLine: null, openOdds: open, closingOdds: closing, closingOddsNoVig: dv.noVig, vigFactor: dv.vigFactor, clvPct: clvPct(placed, closing), ...base };
}

// ---------------------------------------------------------------------------
// Búsqueda del partido en ESPN + obtención de cuotas
// ---------------------------------------------------------------------------
export async function fetchEspnOdds(pick, fetchFn = globalThis.fetch, cache = new Map(), clock = Date.now) {
  const mapping = espnLeagueFor(pick);
  if (!mapping) return { ok: false, reason: `Liga sin mapeo ESPN: ${pick.league || pick.sport}` };
  const [homeName, awayName] = String(pick.game || '').split(' vs ').map(s => s.trim());
  if (!homeName || !awayName) return { ok: false, reason: `Formato de juego inesperado: ${pick.game}` };
  const gameDateMs = Date.parse(pick.gameDate);
  if (!Number.isFinite(gameDateMs)) return { ok: false, reason: `gameDate inválido: ${pick.gameDate}` };

  // Scoreboard del día UTC y del día anterior (los partidos de las 18:00 CST
  // son 00:00Z del día siguiente; ESPN los lista en la fecha ET anterior).
  const days = [...new Set([yyyymmdd(new Date(gameDateMs)), yyyymmdd(new Date(gameDateMs - 86400000))])];
  let events = [], failed=false;
  for (const day of days) {
    const key = `${mapping.sport}/${mapping.league}/${day}`;
    if (!cache.has(key)) {
      const url = `${ESPN_BASE}/${mapping.sport}/${mapping.league}/scoreboard?dates=${day}&limit=100${mapping.league === 'college-football' ? '&groups=80' : ''}`;
      try {
        const board=await espnJson(url, fetchFn);
        const league=board.leagues?.[0]?.slug;
        const valid=(!league || league===mapping.league) && Array.isArray(board.events);
        // Mantener la hora de la respuesta aunque se reutilice para varios mercados.
        const receivedAt=new Date(clock()).toISOString();
        cache.set(key,valid ? board.events.map(event=>({event,receivedAt})) : null);
      }
      catch { cache.set(key, null); }
    }
    if (!cache.get(key)) failed=true;
    else events = events.concat(cache.get(key));
  }
  const received=new Map(events.map(item=>[item.event,item.receivedAt]));
  events=events.map(item=>item.event);
  const expected = pick.evidence?.espnEventId;
  if (expected) events = events.filter(e=>e.id === expected);
  if (!events.length && failed) return {ok:false,reason:'Calendario ESPN no disponible'};
  if (expected && events.length>1) {
    const signatures=events.map(e=>{
      const comp=e.competitions?.[0], {home,away}=competitorsOf(comp);
      return JSON.stringify([e.date,comp?.status?.type?.state,home?.id,away?.id,home?.displayName,away?.displayName,comp?.odds]);
    });
    if (new Set(signatures).size>1) return {ok:false,reason:'Observaciones contradictorias de ESPN'};
  }
  const sport=pick.evidence?.sport;
  const ev = findEvent(events, teamLabel(homeName,sport), teamLabel(awayName,sport), gameDateMs);
  if (pick.origin === 'shadow' && (!expected || Date.parse(ev?.date) !== gameDateMs))
    return {ok:false,reason:'Evento sin confirmar'};
  if (!ev) return { ok: false, reason: `Partido no encontrado en ESPN (${mapping.league}, ${String(pick.gameDate).slice(0, 10)})` };
  const state = ev.competitions?.[0]?.status?.type?.state;
  if (state !== 'pre') return { ok: false, reason: `Partido ya no está pre-juego (estado ${state}); ESPN ya no publica cuotas` };

  if (mapping.kind === 'soccer') {
    // El scoreboard de fútbol trae odds=[null]; el resumen por evento sí.
    const url = `${ESPN_BASE}/soccer/${mapping.league}/summary?event=${ev.id}`;
    try {
      const summary = await espnJson(url, fetchFn);
      if (summary.header?.id && summary.header.id!==ev.id) return {ok:false,reason:'Resumen de otro partido'};
      const odds = (summary.odds || []).find(o => /^draft\s?kings$/i.test(o?.provider?.name));
      if (!odds) return { event: ev, ok: false, reason: 'Resumen ESPN sin cuotas para este partido' };
      return { ok: true, odds, event: ev, receivedAt:new Date(clock()).toISOString() };
    } catch (e) { return { ok: false, reason: `Resumen ESPN falló: ${e.message}` }; }
  }
  const oddsArr = ev.competitions?.[0]?.odds || [];
  const odds = oddsArr.find(o => /^draft\s?kings$/i.test(o?.provider?.name));
  if (!odds) return { event: ev, ok: false, reason: 'Scoreboard ESPN sin cuotas para este partido' };
  return { ok: true, odds, event: ev, receivedAt:received.get(ev) };
}

// ---------------------------------------------------------------------------
// Persistencia (nunca toca status/result/pnl)
// ---------------------------------------------------------------------------
function readRows(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf-8').split('\n').filter(Boolean).map(l => JSON.parse(l));
}

// Parsea texto JSONL a filas; una línea inválida invalida todo el texto
// (mejor caer al respaldo local que capturar sobre datos corruptos).
function parseLedgerText(text) {
  const lines = String(text || '').split('\n').filter(Boolean);
  if (!lines.length) return null;
  const rows = [];
  for (const l of lines) {
    try { rows.push(JSON.parse(l)); }
    catch { return null; }
  }
  return rows.length ? rows : null;
}

// Opción C: lee el ledger desde GitHub (rama main) con respaldo al archivo
// local. Devuelve { rows, source: 'github' | 'local' }. Nunca lanza: si
// GitHub falla (red, HTTP no-OK, JSONL inválido o vacío) usa el local.
export async function loadLedgerRows({ ledgerFile, fetchFn = globalThis.fetch, githubUrl = GITHUB_LEDGER_URL } = {}) {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), GITHUB_FETCH_TIMEOUT_MS);
    try {
      const res = await fetchFn(githubUrl, { headers: { 'User-Agent': 'Mozilla/5.0 (Stats-AI Pro closing capture)' }, signal: ctrl.signal });
      if (!res.ok) throw new Error(`GitHub HTTP ${res.status}`);
      const rows = parseLedgerText(await res.text());
      if (rows) return { rows, source: 'github' };
      throw new Error('GitHub devolvió ledger vacío o inválido');
    } finally { clearTimeout(t); }
  } catch (e) {
    console.warn(`[capture] Ledger desde GitHub falló (${e.message}); uso el local.`);
  }
  return { rows: readRows(ledgerFile), source: 'local' };
}

// Fusiona los cierres capturados en el ledger LOCAL sin perder filas: las
// filas locales se conservan todas (pueden tener LEDGER pegados que GitHub
// aún no tiene); cada pick capturado actualiza sus campos de cierre en la
// fila local si existe, y si no existe se agrega la fila de GitHub con el
// cierre. Así el local se acerca a GitHub sin borrar nada.
// Campos de cierre que la captura adjunta a una fila del ledger (los mismos
// en la fusión de capturas frescas y en la reconciliación de cierres
// guardados). Nunca incluye status/result/pnl/stake/odds del pick.
export function closingFieldsOf(rec) {
  return {
    closingOdds: rec.closingOdds ?? null, closingOddsNoVig: rec.closingOddsNoVig ?? null,
    clvPct: rec.clvPct ?? null, beatClosingLine: rec.beatClosingLine ?? null,
    closingSource: rec.source || null, closingCapturedAt: rec.capturedAt || null,
    closingLine: rec.closingLine ?? null, openOdds: rec.openOdds ?? null,
    lineMovement: rec.lineMovement ?? null,
  };
}

export function mergeCapturedClosures(localRows, githubRows, capturedRecords) {
  const byId = new Map((capturedRecords || []).map(r => [r.pickId, r]));
  const ghById = new Map((githubRows || []).map(row => [row.id, row]));
  const merged = (localRows || []).map(row => {
    const rec = byId.get(row.id);
    return rec ? { ...row, ...closingFieldsOf(rec) } : row;
  });
  const localIds = new Set(merged.map(row => row.id));
  for (const rec of capturedRecords || []) {
    if (localIds.has(rec.pickId)) continue;
    const ghRow = ghById.get(rec.pickId);
    if (ghRow) merged.push({ ...ghRow, ...closingFieldsOf(rec) });
  }
  return merged;
}

// ---------------------------------------------------------------------------
// Fuente alertada (Opción A, 2026-12-07) + reconciliación de cierres guardados
// ---------------------------------------------------------------------------

// Identidad canónica de un pick para emparejar un cierre guardado con su fila
// del ledger cuando los textos difieren en forma pero no en sustancia
// ("Sevilla ML" alertado vs "Victoria Sevilla (1X2)" en el ledger). El
// partido, la fecha y la cuota se comparan aparte en identitiesMatch.
export function pickIdentityKey(pick) {
  const [homeName, awayName] = String(pick.game || '').split(' vs ').map(s => s.trim());
  const mkt = pickMarket(pick);
  if (mkt.market === 'unsupported') return `unsupported:${normalizeName(pick.pick)}`;
  if (mkt.market === 'total') return `total:${mkt.isOver ? 'over' : 'under'}:${mkt.line}`;
  if (mkt.market === 'spread') {
    const side = sideOfPick(pick, homeName, awayName);
    return `spread:${side || '?'}:${mkt.line}`;
  }
  const side = mkt.side || sideOfPick(pick, homeName, awayName);
  return `moneyline:${side || '?'}`;
}

function sportForLeague(league) {
  const l = normalizeName(league || '');
  if (l === 'nba') return 'Baloncesto';
  if (l === 'nfl') return 'NFL';
  if (l === 'ncaaf' || l.includes('colegial')) return 'NCAAF';
  if (l === 'mlb' || l.includes('major league baseball')) return 'MLB';
  return 'Fútbol'; // el resto de ligas del estado son de fútbol
}

function sportForType(type) {
  const t = String(type || '');
  if (/NBA|🏀/.test(t)) return 'Baloncesto';
  if (/NFL|🏈/.test(t)) return 'NFL';
  if (/NCAAF|🎓/.test(t)) return 'NCAAF';
  if (/MLB|⚾/.test(t)) return 'MLB';
  return null;
}

// Lee las picks alertadas de scanner-state.json (registro del escáner +
// pre-chequeo) y las devuelve como picks PENDING listas para duePicks +
// captureForPick. El deporte/liga se enriquece desde opps/seguros del mismo
// estado (la entrada alertada no los trae). Solo status 'alerted'; las
// resueltas (played/not-played) y expiradas quedan fuera. Nunca lanza: si el
// estado falta o es inválido devuelve picks vacíos con el motivo.
export function loadAlertedPicks(statePath) {
  try {
    if (!fs.existsSync(statePath)) return { picks: [], source: 'missing', error: `sin archivo: ${statePath}` };
    const state = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
    const reg = state.alertedPicks || {};
    const opps = Object.values(state.opps || {});
    const seguros = Object.values(state.seguros || {});
    const picks = [];
    const ledgerIdByPickKey = {};
    for (const e of Object.values(reg)) {
      if (!e || e.status !== 'alerted') continue;
      const game = String(e.game || '');
      const pickText = String(e.pick || '');
      const kickoffMs = Date.parse(e.kickoff || '');
      if (!game || !pickText || !Number.isFinite(kickoffMs)) continue;
      const odds = Number(e.odds);
      let sport = null;
      let league = null;
      const opp = opps.find(o => o && String(o.game || '') === game);
      if (opp) { sport = opp.sport || null; league = opp.league || null; }
      if (!league) {
        const seg = seguros.find(s => s && String(s.game || '') === game);
        if (seg) league = seg.league || null;
      }
      if (!sport && league) sport = sportForLeague(league);
      if (!sport) sport = sportForType(e.type);
      const id = `alerted:${normalizeName(game)}||${normalizeName(pickText)}||${kickoffMs}`;
      picks.push({
        id, status: 'PENDING', origin: 'alerted',
        game, gameDate: new Date(kickoffMs).toISOString(), pick: pickText,
        placedOdds: Number.isFinite(odds) && odds > 1 ? odds : null,
        sport, league,
      });
      if (e.ledgerId) ledgerIdByPickKey[id] = e.ledgerId;
    }
    return { picks, source: 'scanner-state', ledgerIdByPickKey };
  } catch (err) {
    return { picks: [], source: 'error', error: err.message };
  }
}

// Historial de cierres guardados (append-only). Una línea inválida se salta;
// nunca rompe la corrida.
export function readStoredClosures(closingFile) {
  if (!fs.existsSync(closingFile)) return [];
  return fs.readFileSync(closingFile, 'utf-8').split('\n').filter(Boolean).map(l => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);
}

// Identidad de un cierre para dedup: misma pick + misma cuota de cierre +
// mismo inicio. Un cierre re-capturado dentro de la ventana de 90 min es
// idéntico y no se vuelve a guardar. El archivo sigue siendo append-only:
// los duplicados viejos se quedan; solo se deja de añadir. Si la cuota de
// cierre cambia entre corridas, la identidad cambia y sí se guarda (la
// reconciliación toma la captura más reciente como cierre).
export function closingIdentityKey(rec) {
  return JSON.stringify([rec.pickId, rec.gameDate, rec.closingLine, rec.closingOdds]);
}

// Filtra los cierres recién capturados contra los ya guardados. Puro: no
// toca I/O. Devuelve los nuevos y cuántos duplicados se omitieron. Dos
// capturas idénticas dentro de la misma tanda también colapsan a una.
export function dedupeClosingRecords(freshRecords, storedRecords) {
  // A → B → A es un cambio real. Sólo omitir repeticiones consecutivas.
  const seen = new Map();
  const key = r => JSON.stringify([r.pickId, r.gameDate]);
  for (const r of storedRecords || []) seen.set(key(r), closingIdentityKey(r));
  const newRecords = [];
  let skipped = 0;
  for (const r of freshRecords || []) {
    const k = closingIdentityKey(r);
    if (seen.get(key(r)) === k) { skipped += 1; continue; }
    seen.set(key(r), k);
    newRecords.push(r);
  }
  return { newRecords, skipped };
}

function identitiesMatch(rec, row) {
  if (normalizeName(rec.game) !== normalizeName(row.game)) return false;
  if (pickIdentityKey(rec) !== pickIdentityKey(row)) return false;
  const a = Date.parse(rec.gameDate);
  const b = Date.parse(row.gameDate);
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a - b) > 60000) return false;
  const pa = Number(rec.placedOdds);
  const pb = Number(row.placedOdds ?? row.odds);
  if (Number.isFinite(pa) && Number.isFinite(pb) && Math.abs(pa - pb) > 0.01) return false;
  return true;
}

// Las capturas automáticas pueden actualizarse antes del inicio. Se
// preservan cierres manuales sin fuente o sin sello temporal verificable.
export function reconcileStoredClosures(localRows, storedRecords, { ledgerIdByPickKey = {} } = {}) {
  const records = (storedRecords || []).filter(r => r?.game && r.pick
    && Date.parse(r.capturedAt) < Date.parse(r.gameDate));
  const attached = [];
  const rows = (localRows || []).map(row => {
    if ((row.closingCapturedAt || row.closingOdds != null)
      && (row.closingSource !== 'espn_draftkings' || !Number.isFinite(Date.parse(row.closingCapturedAt)))) return row;
    const direct = r => r.pickId === row.id || ledgerIdByPickKey[r.pickId] === row.id;
    const valid = records.filter(r => identitiesMatch(r, row)
      && Date.parse(r.capturedAt) < Date.parse(row.gameDate)
      && (!row.timestamp || Date.parse(r.capturedAt) >= Date.parse(row.timestamp))
      && (!row.closingCapturedAt || Date.parse(r.capturedAt) > Date.parse(row.closingCapturedAt)));
    const candidates = valid.filter(r => direct(r) || (!ledgerIdByPickKey[r.pickId]
      && !localRows.some(other => other !== row && (other.id === r.pickId || identitiesMatch(r, other)))));
    const rec = candidates.sort((a,b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt))[0];
    if (!rec) return row;
    attached.push({
      rowId: row.id, pickId: rec.pickId || null, origin: rec.origin || null,
      closingOdds: rec.closingOdds ?? null, clvPct: rec.clvPct ?? null,
      closingLine: rec.closingLine ?? null, lineMoved: Boolean(rec.lineMoved),
    });
    const fields = closingFieldsOf(rec);
    const market = pickMarket(row);
    const moved = rec.lineMoved || (market.line != null && market.line !== rec.closingLine);
    fields.clvPct = moved ? null : clvPct(Number(row.placedOdds ?? row.odds), fields.closingOdds);
    fields.beatClosingLine = fields.clvPct == null ? null : Number(row.placedOdds ?? row.odds) > fields.closingOdds;
    return { ...row, ...fields };
  });
  return { rows, attached };
}

function writeRows(file, rows) {
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
}

export function duePicks(rows, nowMs, windowMins) {
  const until = nowMs + windowMins * 60000;
  return rows.filter(r => r.status === 'PENDING' && Number.isFinite(Date.parse(r.gameDate))
    && Date.parse(r.gameDate) > nowMs && Date.parse(r.gameDate) <= until);
}

export async function captureForPick(pick, fetchFn = globalThis.fetch, cache = new Map(), clock = Date.now, onEvent = null) {
  const fetched = await fetchEspnOdds(pick, fetchFn, cache, clock);
  if (fetched.event && onEvent) onEvent(fetched.event);
  if (!fetched.ok) return { id: pick.id, ok: false, reason: fetched.reason };
  const comp = fetched.event.competitions[0];
  const { home, away } = competitorsOf(comp);
  const identity={
    eventId:fetched.event.id, espnLeague:espnLeagueFor(pick).league,
    teamIds:[home.id ?? null,away.id ?? null],
    observedGame:[home.displayName || home.name, away.displayName || away.name].join(' vs ')
  };
  if ((pick.origin==='shadow' || pick.evidence?.espnLeague) && !sameEvent(pick,identity))
    return {ok:false,reason:'Identidad de equipos sin confirmar'};
  const provider = fetched.odds.provider?.name;
  if (!/^draft\s?kings$/i.test(provider || '')) return {ok:false, reason:'Proveedor de cierre distinto'};
  // Los lados de la cuota pertenecen a la orientación de ESPN.
  const ext = extractClosing(pick, fetched.odds, home.displayName || home.name, away.displayName || away.name);
  if (!ext.ok) return { id: pick.id, ok: false, reason: ext.reason };
  const book=espnBook(fetched.odds,true);
  const point=espnSelection(pick,book,identity.observedGame);
  if (!ext.lineMoved && Object.hasOwn(pick,'espnPrice') && !point)
    return {ok:false,reason:'Sin línea y precio originales para la selección'};
  if (point && !ext.lineMoved) {
    const {market,side,american}=point;
    const other=book[market][({over:'under',under:'over',home:'away',away:'home'})[side]];
    ext.market=market;
    ext.period='full_game';
    ext.side=side;
    ext.closingAmerican=american;
    ext.closingOdds=decimal(american);
    ext.oppositeAmerican=ext.oppositeOdds && other?.line===ext.oppositeLine ? other.american : null;
    ext.oppositeOdds=decimal(ext.oppositeAmerican);
    const others=market==='moneyline'
      ? ['home','away',...(book.moneyline.draw || /1x2/i.test(pick.pick+' '+pick.type)?['draw']:[])]
        .filter(s=>s!==side).map(s=>decimal(book.moneyline[s]?.american))
      : [ext.oppositeOdds];
    const dv=others.every(Boolean) ? devigDecimal(ext.closingOdds,others) : null;
    ext.closingOddsNoVig=dv?.noVig ?? null;
    ext.vigFactor=dv?.vigFactor ?? null;
    ext.clvPct=clvPct(pick.placedOdds ?? pick.odds,ext.closingOdds);
  }
  const capturedAt = fetched.receivedAt;
  if (Date.parse(capturedAt)<Date.parse(pick.timestamp)) return {ok:false,reason:'Lectura anterior a la decisión'};
  if (!(Date.parse(capturedAt) < Math.min(Date.parse(pick.gameDate), Date.parse(fetched.event.date || comp.date)))) return { ok: false, reason: 'Inicio alcanzado' };
  const record = {
    ...identity, side:ext.side ?? null, closingAmerican:ext.closingAmerican ?? null, oppositeAmerican:ext.oppositeAmerican ?? null,
    observedKickoff: fetched.event.date || comp.date,
    pickId: pick.id, provider: provider || null, capturedAt, source: 'espn_draftkings',
    origin: pick.origin || 'ledger',
    game: pick.game, gameDate: pick.gameDate, pick: pick.pick,
    placedOdds: Number(pick.placedOdds || pick.odds),
    openOdds: ext.openOdds ?? null, openLine: ext.openLine ?? null,
    period:ext.period ?? null, market:ext.market ?? null,
    oppositeLine:ext.oppositeLine ?? null, oppositeOdds: ext.oppositeOdds ?? null,
    closingLine: ext.closingLine ?? null, closingOdds: ext.closingOdds ?? null,
    closingOddsNoVig: ext.closingOddsNoVig ?? null, vigFactor: ext.vigFactor ?? null,
    clvPct: ext.clvPct ?? null, beatClosingLine: ext.clvPct != null ? Number(pick.placedOdds ?? pick.odds)>ext.closingOdds : null,
    lineMoved: Boolean(ext.lineMoved), reason: ext.reason || null,
    lineMovement: ext.lineMovement || null,
  };
  return { id: pick.id, ok: true, record };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const a = { dryRun: false, paper: false, windowMins: 90, testEvent: null, stateFile: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') a.dryRun = true;
    else if (argv[i] === '--paper') a.paper = true;
    else if (argv[i] === '--window-mins') a.windowMins = Number(argv[++i]) || 90;
    else if (argv[i] === '--test-event') a.testEvent = argv[++i];
    else if (argv[i] === '--state-file') a.stateFile = argv[++i] || null;
  }
  return a;
}

async function testEvent(spec) {
  // --test-event nba:401909966 | soccer:eng.1:704000
  const [sport, league, eventId] = spec.split(':');
  if (sport === 'soccer') {
    const summary = await espnJson(`${ESPN_BASE}/soccer/${league}/summary?event=${eventId}`);
    console.log(JSON.stringify({ eventId, oddsKeys: Object.keys((summary.odds || [])[0] || {}) }, null, 2));
    const odds = (summary.odds || [])[0];
    console.log('moneyline:', JSON.stringify(odds?.moneyline));
    console.log('pointSpread home:', JSON.stringify(odds?.pointSpread?.home));
    console.log('total over:', JSON.stringify(odds?.total?.over));
    return;
  }
  const data = await espnJson(`${ESPN_BASE}/${sport}/${league}/scoreboard?dates=20261111&limit=100`);
  const ev = (data.events || []).find(e => String(e.id) === String(eventId));
  if (!ev) { console.log('Evento no encontrado en scoreboard 2026-11-11'); return; }
  const odds = ev.competitions?.[0]?.odds?.[0];
  console.log(ev.name, '|', ev.date);
  console.log('moneyline:', JSON.stringify(odds?.moneyline));
  console.log('pointSpread home:', JSON.stringify(odds?.pointSpread?.home));
  console.log('total over:', JSON.stringify(odds?.total?.over));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.testEvent) { await testEvent(args.testEvent); return; }

  const ledgerFile = args.paper ? PAPER_LEDGER : LEDGER;
  const closingFile = args.paper ? PAPER_CLOSING_LEDGER : CLOSING_LEDGER;
  // Opción C: el ledger se lee desde GitHub (con respaldo local). En modo
  // paper se sigue leyendo el paper ledger local (no hay paper en GitHub).
  const { rows, source } = args.paper
    ? { rows: readRows(ledgerFile), source: 'local' }
    : await loadLedgerRows({ ledgerFile });
  const now = Date.now();
  const due = duePicks(rows, now, args.windowMins);
  console.log(`Ledger (${source}): ${rows.length} picks, ${due.length} PENDING con inicio en los próximos ${args.windowMins} min (ahora ${new Date(now).toISOString()}).`);

  // Fuente alertada (Opción A, 2026-12-07): el ledger solo trae picks ya
  // confirmados días después del partido; las picks alertadas pre-kickoff
  // viven en scanner-state.json. Solo en modo real (no --paper).
  let alerted = [];
  let ledgerIdByPickKey = {};
  if (args.stateFile && !args.paper) {
    const loaded = loadAlertedPicks(args.stateFile);
    alerted = loaded.picks;
    ledgerIdByPickKey = loaded.ledgerIdByPickKey || {};
    console.log(`Alertadas (${loaded.source}): ${alerted.length} activas, ${duePicks(alerted, now, args.windowMins).length} con inicio en los próximos ${args.windowMins} min.`);
    if (loaded.error) console.warn(`[capture] Alertadas no disponibles (${loaded.error}); sigo solo con ledger.`);
  }
  const alertedDue = duePicks(alerted, now, args.windowMins);
  const toCapture = [...due, ...alertedDue];

  const cache = new Map();
  const results = [];
  for (const pick of toCapture) {
    const r = await captureForPick(pick, globalThis.fetch, cache);
    results.push(r);
    if (r.ok) {
      const rec = r.record;
      console.log(`✅ ${pick.id} | ${pick.game} | ${pick.pick} | abierto ${rec.openOdds ?? '-'} -> cierre ${rec.closingOdds ?? 'sin cuota exacta'} | CLV ${rec.clvPct !== null ? rec.clvPct + '%' : 'n/a'}${rec.lineMoved ? ' | LÍNEA MOVIDA' : ''}`);
    } else {
      console.log(`⚠️ ${pick.id} | ${pick.game} | ${r.reason}`);
    }
  }

  const captured = results.filter(r => r.ok);
  const freshRecords = captured.map(r => r.record);

  // Dedup GAP 2: un cierre idéntico (misma pick + misma cuota + mismo
  // inicio) ya guardado no se vuelve a escribir. El archivo sigue siendo
  // append-only: los duplicados viejos se quedan; solo se deja de añadir.
  const storedBefore = readStoredClosures(closingFile);
  const { newRecords, skipped } = dedupeClosingRecords(freshRecords, storedBefore);

  // Reconciliación: los cierres capturados antes del inicio se guardan en
  // closing_ledger.jsonl; el pick entra al ledger días después (realImport).
  // Cada corrida adjunta los cierres guardados a las filas que ya existen y
  // aún no tienen cierre. Corre siempre, aunque no haya nada que capturar.
  const stored = [...storedBefore, ...newRecords];
  const localRows = readRows(ledgerFile);
  const { rows: reconciled, attached } = reconcileStoredClosures(localRows, stored, { ledgerIdByPickKey });

  if (args.dryRun) {
    console.log(`DRY-RUN: ${newRecords.length} captura(s) nueva(s), ${skipped} duplicada(s) omitida(s), ${attached.length} reconciliación(es) pendiente(s), sin escribir nada.`);
    for (const a of attached) {
      console.log(`  ↔ reconciliaría ${a.rowId} <- ${a.pickId || a.origin || '?'} (cierre ${a.closingOdds ?? 'sin cuota exacta'}${a.clvPct !== null && a.clvPct !== undefined ? `, CLV ${a.clvPct}%` : ''}${a.lineMoved ? ', LÍNEA MOVIDA' : ''})`);
    }
    return;
  }
  if (newRecords.length) {
    // 1. Historial de cierres (append-only).
    const closingLines = newRecords.map(r => JSON.stringify(r)).join('\n') + '\n';
    fs.appendFileSync(closingFile, closingLines, 'utf-8');
  }
  // El registro real se concilia al leerlo. Solo se materializa el experimental.
  const merged = args.paper ? mergeCapturedClosures(reconciled, rows, newRecords) : localRows;
  if (JSON.stringify(merged) !== JSON.stringify(localRows)) {
    writeRows(ledgerFile, merged);
  }
  console.log(`Guardado: ${newRecords.length} cierre(s) nuevo(s) en ${closingFile}${skipped ? ` (${skipped} duplicado(s) omitido(s))` : ''}; ${attached.length} cierre(s) conciliables para ${ledgerFile}.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(e => { console.error('Error en captureClosingOdds:', e.message); process.exitCode = 1; });
}

