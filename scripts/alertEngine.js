import {entryPrice,decimal} from '../src/utils/espnEvidence.js';
import { prepareSlate, fresh } from '../src/services/sportEvidence.js';
import { observedNumber, observedOdds, observedStake, probabilityPct, consensusLabel, settledProfit } from '../src/utils/observations.js';
import { parsePickMarket } from '../src/utils/pickMarket.js';
// scripts/alertEngine.js
// MOTOR CUANTITATIVO EN SEGUNDO PLANO & AUDITORÍA FORENSE CON PERSISTENCIA CLOUD - STATS-AI PRO
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { fetchDailySchedule, fetchClosingOddsForPick } from '../src/services/sportsApi.js';
import { fetchPinnacleOdds } from '../src/services/oddsFeed.js';
import { enrichMatchesWithPropLine, findPropLinePrice, normalizePropLineName } from '../src/services/propLine.js';
import { calculateMatchProbabilities } from '../src/utils/poisson.js';
import { calculateMlbProbabilities, isExtremeAltitudePark, calculateMlbTotalProbabilities } from '../src/utils/sabermetrics.js';
import { generateDailyMlbProps } from '../src/utils/mlbProps.js';
import { generateDailySoccerProps } from '../src/utils/soccerProps.js';
import { calculateNflProbabilities, normalCdf } from '../src/utils/gridiron.js';
import { simulateSoccerMatch, simulateMlbMatch, simulateNflMatch } from '../src/utils/monteCarlo.js';
import { evaluateEnsembleConsensus } from '../src/utils/ensemble.js';
import { applyPlattCalibration, recalibrateFromAudit } from '../src/utils/calibration.js';
import { buildPaperEntry, compactPaperEntry, expandPaperEntry, paperSlateMessage, accumulatePaperReport, paperReportSectionLines, PAPER_MAX_STASH_ENTRIES, PAPER_MAX_STASH_JSON_CHARS } from '../src/utils/paperLedger.js';
import { formatDisplayedProb } from '../src/utils/displayProb.js';
import { getPairCorrelation } from '../src/utils/correlationMatrix.js';
import { detectReverseLineMovement } from '../src/utils/rlmDetector.js';
import { auditCandidateAsTipsterPro } from '../src/utils/tipsterAuditor.js';
import {
  getLearnedAdjustmentsForMatch,
  updateDynamicElo,
  isTeamMatch,
  hydrateDynamicEloFromCloud,
  hydrateCloudLessons,
  getDynamicEloStore
} from '../src/services/history.js';
import { getGameWeather } from '../src/services/weatherService.js';
// FotMob muerto (401 x-mas desde ~30 nov): el xG real llega por el batch
// diario (data/team_xg.json). Sin call sites de getMatchXgProjection.
import { loadTeamXgTable, fuseTeamXgIntoMatches } from '../src/services/teamXgTable.js';
import { detectAndAlertSteamMoves } from '../src/services/steamDetector.js';
import { fetchNbaSchedule } from '../src/services/nbaService.js';
import { calculateNbaProbabilities, getLiveNbaRatings, getNbaTeamBaseline, getNbaBaselineSource } from '../src/utils/hoops.js';
import { enrichMatchWithInjuries } from '../src/services/sleeperService.js';
import { getRefereeProfile } from '../src/services/refereeService.js';
import { analyzeLineMovement } from '../src/services/lineMovementService.js';
import { calculateKellyStake } from '../src/utils/kelly.js';
import { evaluateBankroll, trimSlateToExposure, BANKROLL } from '../src/utils/bankroll.js';
import { removeVig, expectedValuePct, edgePp, deriveDoubleChanceMarket, isModelOutlier, getConfidenceTier } from '../src/utils/marketMath.js';

// Umbral mínimo de Valor Esperado real (p·cuota − 1) para publicar una selección
const MIN_EV_PCT = 2.0;
// Pausa de spreads (2026-11-10, decisión de Tavo; ampliada 2026-11-24,
// R1 del plan de afinación fase 1): los spreads son TODA la pérdida del
// ledger real (1W-12L, -12.01u; NBA 0W-9L — diagnóstico forense 2026-11-24).
// Mientras esté en true, NINGÚN spread se despacha como pick real, tampoco
// los de NBA con ratings en vivo (la excepción 2026-11-16 queda revocada
// hasta tener 20+ picks paper con cover medio >= 0 y acierto >= 50%).
// El veto es 'spread_paused' al final de classifyOpportunity (después de
// todos los demás filtros, así el motivo solo cubre spreads que habrían
// salido) y el modo paper los sigue registrando y calificando contra
// resultados reales. En modo real también se registran en el ledger paper
// (ver runAlertEngine, R1), sin despachar nada a suscriptores.
const SPREADS_PAUSED = true;
// Brecha máxima tolerada entre el modelo y la probabilidad sin vig del mercado sharp
const MAX_MODEL_MARKET_GAP_PP = 12;
// E4 (2026-11-16): antigüedad máxima de una cuota ESPN al despachar. ESPN no
// da timestamp de sus cuotas; la frescura es la hora de nuestra descarga
// (match.oddsFetchedAt). Más de 15 min → veto 'odds_stale'.
const ESPN_ODDS_MAX_AGE_MS = 15 * 60 * 1000;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Cargar variables de entorno locales de .env si no vienen inyectadas en el proceso
try {
  const envPath = path.resolve(__dirname, '../.env');
  if (fs.existsSync(envPath)) {
    const envContent = fs.readFileSync(envPath, 'utf-8');
    envContent.split('\n').forEach(line => {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
        const [k, ...v] = trimmed.split('=');
        const key = k.trim();
        if (!process.env[key]) {
          process.env[key] = v.join('=').trim();
        }
      }
    });
  }
} catch (e) {}

// 1. CREDENCIALES TELEGRAM
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const FALLBACK_GEMINI_KEY = ''; // Sin llave en el codigo: solo GEMINI_API_KEY en variables de entorno.

// 2. ARCHIVO DE MEMORIA LOCAL Y PERSISTENCIA CLOUD EN TELEGRAM (SOBREVIVE REINICIOS SERVERLESS EN VERCEL)
const cacheDir = process.env.VERCEL ? '/tmp' : __dirname;
const SENT_CACHE_FILE = path.join(cacheDir, '.sent_alerts.json');
const CLOUD_LANG_CODE = 'eo'; // Canal oculto en metadatos del Bot para almacenar el Ledger comprimido

/**
 * Whitelist de Ligas Tier 1 para Alertas Oficiales de Telegram (Cero ligas exóticas)
 * Solo se permiten competiciones de alta liquidez donde los modelos estadísticos
 * y las cuotas de mercado son estables y no sufren por disparidad extrema de planteles.
 */
export function isTier1League(leagueName = '', sport = '') {
  const l = (leagueName || '').toLowerCase();
  const s = (sport || '').toLowerCase();

  // Deportes de Estados Unidos (Ligas Mayores)
  if (s === 'nfl' || l.includes('nfl')) return true;
  if (s === 'mlb' || l.includes('mlb') || l.includes('major league baseball')) return true;
  if (s === 'nba' || l.includes('nba')) return true;
  if (s === 'ncaaf' || l.includes('ncaaf') || l.includes('colegial fbs')) return true;

  // Fútbol Élite / Alta Liquidez Institucional
  if (l.includes('liga mx')) return true;
  if (l.includes('premier league')) return true;
  if (l.includes('laliga') || l.includes('la liga') || l.includes('primera división de españa')) return true;
  if (l.includes('serie a') && !l.includes('serie a ecuador') && !l.includes('serie a brasil')) return true;
  // Copas nacionales (2026-12-03): se evalúan con las mismas reglas que
  // cualquier liga tier-1 (EV, consenso, candados, outlier). Sus equipos
  // llegan con estadísticas reales de sus ligas domésticas; el equipo sin
  // estadísticas se salta en el loader con motivo, nunca se evalúa con
  // números fabricados.
  if (l.includes('coppa italia')) return true;
  if (l.includes('knvb')) return true;
  if (l.includes('copa del rey')) return true;
  if (l.includes('bundesliga')) return true;
  if (l.includes('champions league') || l.includes('uefa champions')) return true;
  if (l.includes('europa league')) return true;
  if (l.includes('conference league')) return true;
  if (l.includes('mls') || l.includes('major league soccer')) return true;
  if (l.includes('copa libertadores') || l.includes('libertadores')) return true;
  if (l.includes('copa sudamericana')) return true;
  if (l.includes('ligue 1')) return true;
  if (l.includes('eredivisie')) return true;
  if (l.includes('primeira liga')) return true;
  if (l.includes('nations league') || l.includes('eliminatorias') || l.includes('world cup') || l.includes('copa américa') || l.includes('euro')) return true;

  // Ligas vetadas explícitamente en Telegram por baja liquidez / asimetría extrema:
  // - Saudi Pro League (Arabia) -> VETADA
  // - Scottish Premiership (Escocia) -> VETADA
  // - Ligas secundarias o exóticas -> VETADAS
  return false;
}

/**
 * Determina si una selección es estrictamente un Player Prop individual (sobre un jugador específico)
 * en contraposición a selecciones de mercado completo de EQUIPO (Moneyline, Spreads, Totales, BTTS, F5, etc.)
 */
export function isPlayerIndividualProp(p) {
  if (!p) return false;
  if (p.isProp === true) return true;
  if (p.id && String(p.id).startsWith('prop-')) return true;
  const type = (p.type || '').toUpperCase();
  if (
    type.includes('PLAYER PROP') ||
    type.includes('JUGADOR') ||
    type.includes('BASES TOTALES') ||
    type.includes('PONCHES') ||
    type.includes('TIROS A PUERTA') ||
    type.includes('STRIKEOUTS')
  ) {
    return true;
  }
  return false;
}

function getLocalCache() {
  try {
    if (!fs.existsSync(SENT_CACHE_FILE)) return {};
    const raw = fs.readFileSync(SENT_CACHE_FILE, 'utf-8');
    return JSON.parse(raw);
  } catch (e) {
    return {};
  }
}

function saveLocalCache(cache) {
  try {
    fs.writeFileSync(SENT_CACHE_FILE, JSON.stringify(cache, null, 2), 'utf-8');
  } catch (e) {
    console.error('Error guardando cache local:', e.message);
  }
}

export function parseValidDecimalOdds(value) {
  const odds = Number(value);
  return Number.isFinite(odds) && odds >= 1.10 ? odds : null;
}

export function collectScheduleBatches(results, sourceNames = ['Fútbol', 'MLB', 'NFL', 'NCAAF', 'NBA']) {
  const warnings = [];
  const matches = results.map((result, index) => {
    if (result?.status === 'fulfilled' && Array.isArray(result.value)) return result.value;
    warnings.push(`${sourceNames[index] || `fuente ${index + 1}`}: ${result?.status === 'rejected' ? 'falló la consulta' : 'respuesta inválida'}`);
    return [];
  });
  return { matches, warnings };
}

/**
 * Convierte entradas del cloud ledger (sentCache) a filas con forma de
 * ledger para el freno de banca (C2, 2026-11-16). Una entrada cerrada es la
 * que la auditoría ya calificó: audited + status won/lost, con netUnits y
 * auditedAt. Solo cuentan picks despachados a Telegram (un portal_3v3 sin
 * despachar no arriesga banca).
 *
 * LÍMITE CONOCIDO: pruneCache conserva solo 8 días / 100 entradas, así que
 * la nube por sí sola no cubre la ventana de 30 días; por eso se fusiona
 * con el archivo local (ver readBankrollState). La vía mínima para una
 * ventana real de 30 días en la nube es un resumen diario compacto en
 * _meta (ver informe del lote); un almacén real es el arreglo A2, fuera de
 * este lote.
 */
export function cloudCacheToBankrollRows(cache = {}) {
  const closedRows = [];
  const allRows = [];
  for (const [id, entry] of Object.entries(cache || {})) {
    if (!id || id === '_meta' || !entry || typeof entry !== 'object') continue;
    if (entry.dispatchedToTelegram !== true) continue;
    const ts = Number(entry.timestamp) || 0;
    if (!ts) continue;
    const timestamp = new Date(ts).toISOString();
    const stakeUnits = observedStake(entry.stakeUnits);
    allRows.push({ id, status: (entry.audited && entry.status && entry.status !== 'pending') ? 'CLOSED' : 'PENDING', timestamp, stakeUnits });
    if (entry.audited && (entry.status === 'won' || entry.status === 'lost')) {
      closedRows.push({
        id,
        status: 'CLOSED',
        result: entry.status === 'won' ? 'WON' : 'LOST',
        closedAt: new Date(entry.auditedAt || ts).toISOString(),
        timestamp,
        pnlUnits: observedNumber(entry.netUnits),
        stakeUnits,
      });
    }
  }
  return { closedRows, allRows };
}

/**
 * Estado de banca para el freno de drawdown (mejora 4, 2026-11-10).
 * C2 (2026-11-16): el ledger en disco está congelado en el deploy (38 picks,
 * último 2 nov); los picks despachados desde el 11 nov solo viven en el cloud
 * ledger. Fuente primaria: el sentCache ya cargado por runAlertEngine,
 * fusionado con el archivo por id (gana la nube, que trae el resultado
 * auditado). Sin sentCache se mantiene el comportamiento anterior (archivo).
 * Nunca escribe ni modifica el ledger.
 */
export function readBankrollState(nowMsOrOptions = Date.now()) {
  const opts = (typeof nowMsOrOptions === 'object' && nowMsOrOptions !== null) ? nowMsOrOptions : { nowMs: nowMsOrOptions };
  const nowMs = opts.nowMs || Date.now();
  const sentCache = opts.sentCache || null;
  const hasBotToken = Boolean(process.env.TELEGRAM_BOT_TOKEN);
  try {
    const dataDir = path.join(__dirname, '..', 'data');
    const ledgerFile = path.join(dataDir, 'pick_ledger.jsonl');
    const fileRows = fs.existsSync(ledgerFile)
      ? fs.readFileSync(ledgerFile, 'utf-8').split('\n').filter(Boolean).map(l => JSON.parse(l))
      : [];
    const resetFile = path.join(dataDir, 'bankroll_reset.json');
    let resetAt = null;
    if (fs.existsSync(resetFile)) {
      try { resetAt = JSON.parse(fs.readFileSync(resetFile, 'utf-8')).resetAt || null; } catch {}
    }
    let rows = fileRows;
    let source = 'file';
    let cloudEmpty = false;
    if (sentCache && typeof sentCache === 'object') {
      const cloud = cloudCacheToBankrollRows(sentCache);
      cloudEmpty = cloud.allRows.length === 0 && cloud.closedRows.length === 0;
      const byId = new Map();
      fileRows.forEach(r => { if (r && r.id) byId.set(r.id, r); });
      // El orden importa: allRows primero y closedRows después, porque un
      // pick auditado aparece en AMBOS y la fila cerrada es la rica (lleva
      // result/pnlUnits); si se pusiera al revés, la fila pobre de allRows
      // pisaría el resultado y el drawdown perdería ese pick.
      [...cloud.allRows, ...cloud.closedRows].forEach(r => { if (r && r.id) byId.set(r.id, r); });
      const noId = [...fileRows.filter(r => !r || !r.id), ...cloud.allRows.filter(r => !r || !r.id)];
      rows = [...byId.values(), ...noId];
      source = 'cloud+file';
    }
    const evaluated = evaluateBankroll({
      closedRows: rows.filter(r => r.status === 'CLOSED'),
      allRows: rows,
      nowMs,
      resetAt,
    });
    const totalKnownPicks = rows.length;
    // C2: fail-closed. Sin registro no se puede verificar el freno. En
    // producción (token configurado) se bloquea el despacho y se avisa al
    // VIP; en local (sin token) el archivo es el registro y solo se marca
    // como no fiable. Lo mismo si la nube llegó vacía en producción: el
    // archivo puede estar congelado y las pérdidas recientes serían invisibles.
    //
    // MATIZ (2026-11-16): cloud vacío + archivo CON picks NO bloquea, solo
    // avisa (ver el aviso bankroll_unreliable en runAlertEngine). Bloquear
    // ahí crearía un punto muerto: pruneCache vacía el cloud tras 8 días
    // sin despachos, y sin despachos el cloud nunca se vuelve a llenar —
    // el sistema quedaría congelado para siempre tras cualquier pausa de
    // 8+ días. Con archivo, el freno se calcula del archivo (mejor registro
    // disponible) y el VIP recibe el aviso; sin archivo no hay nada que
    // calcular y sí se bloquea.
    const noRecord = totalKnownPicks === 0;
    const cloudEmptyInProd = cloudEmpty && hasBotToken;
    const unreliable = noRecord || cloudEmptyInProd;
    if (unreliable) {
      const failReason = noRecord
        ? 'Freno de banca no fiable: no se pudo leer ningún registro (cloud ledger vacío y ledger local vacío). Despacho bloqueado por seguridad.'
        : 'Freno de banca no fiable: el cloud ledger llegó vacío en producción; el ledger local puede estar congelado y las pérdidas recientes serían invisibles. Se despacha con el freno calculado del ledger local.';
      if (noRecord && hasBotToken) {
        return {
          ...evaluated,
          blocked: true,
          reasons: [...evaluated.reasons, failReason],
          remainingExposureUnits: 0,
          settledInWindow: evaluated.settledInWindow,
          totalKnownPicks,
          source,
          unreliable: true,
        };
      }
      return { ...evaluated, reasons: [...evaluated.reasons, failReason], totalKnownPicks, source, unreliable: true };
    }
    return { ...evaluated, totalKnownPicks, source, unreliable: false };
  } catch (err) {
    // C2: fail-closed. Antes cualquier error devolvía blocked:false y el
    // freno se desactivaba en silencio.
    console.warn('Aviso evaluando banca (freno fail-closed):', err.message);
    return { blocked: true, reasons: [`Freno de banca no fiable: error leyendo el registro (${err.message}). Despacho bloqueado por seguridad.`], drawdownUnits: 0, maxDrawdownUnits: 0, peakUnits: 0, settledInWindow: 0, exposureTodayUnits: 0, remainingExposureUnits: 0, resetAt: null, totalKnownPicks: 0, source: 'unavailable', unreliable: true };
  }
}

/**
 * Registro persistente de ejecuciones de turno (C5, 2026-11-16). Una línea
 * JSON por ejecución en data/shift_log.jsonl (best-effort: en Vercel el
 * disco es de solo lectura y solo queda el aviso en consola + Telegram).
 * No se espeja al canal del ledger: es telemetría operativa, no registro.
 */
const SHIFT_LOG_FILE = path.join(__dirname, '..', 'data', 'shift_log.jsonl');

export function recordShiftExecution(entry = {}, { logPath = SHIFT_LOG_FILE } = {}) {
  try {
    const line = JSON.stringify({ timestamp: new Date().toISOString(), ...entry });
    fs.appendFileSync(logPath, line + '\n', 'utf-8');
    return true;
  } catch (err) {
    console.warn('Aviso registrando ejecución de turno:', err.message);
    return false;
  }
}

/**
 * Aviso de turno fallido al VIP (C5, 2026-11-16). Se usa en los abortos del
 * motor (candado, freno no fiable, turno sin picks con fuentes caídas) y en
 * los catch de api/scan.js y api/webhook.js. Respeta dryRun (solo log).
 */
export async function notifyShiftFailure({ reason, detail = '', targetChatId = null, isDryRun = false, proceeding = false } = {}) {
  const vipChatId = targetChatId || process.env.TELEGRAM_VIP_CHAT_ID || '1258878024';
  const msg = [
    proceeding ? `⚠️ *FRENO NO FIABLE — STATS-AI PRO*` : `⚠️ *TURNO FALLIDO — STATS-AI PRO*`,
    ``,
    `Motivo: \`${reason}\``,
    ...(detail ? [`${String(detail).slice(0, 500)}`] : []),
    ``,
    proceeding
      ? `El turno sigue con el freno calculado del ledger local (puede estar congelado). Revisa el motivo antes del siguiente turno.`
      : `El turno no despachó picks. Revisa el motivo antes del siguiente turno.`,
  ].join('\n');
  return sendTelegramMessage(msg, isDryRun, vipChatId);
}

const pendingLedgerMirrors = new Set();

function trackMirrorPromise(promise) {
  if (!promise || typeof promise.then !== 'function') return Promise.resolve(false);
  const tracked = Promise.resolve(promise).finally(() => pendingLedgerMirrors.delete(tracked));
  pendingLedgerMirrors.add(tracked);
  return tracked;
}

/**
 * Espera a que terminen todos los envíos pendientes del espejo de Telegram
 * (LEDGER / PAPER_LEDGER) para evitar cortes en funciones serverless (Vercel).
 */
export async function flushLedgerMirrors() {
  if (pendingLedgerMirrors.size === 0) return [];
  return Promise.allSettled([...pendingLedgerMirrors]);
}

function offeredPrice(pick) {
  if (pick.espnPrice === undefined) return parseValidDecimalOdds(pick.odds);
  const value = decimal(pick.espnPrice?.american);
  return value && [value,Number(value.toFixed(2))].includes(Number(pick.odds)) ? parseValidDecimalOdds(value) : null;
}

export function buildLedgerEntry(pick, effectiveStake = null) {
  const market = parsePickMarket(pick.pick, pick.type, pick.market);
  return {
    id: pick.id,
    timestamp: new Date().toISOString(),
    sport: pick.sport || 'Deporte',
    league: pick.league || pick.sport || 'General',
    game: pick.game || `${pick.match?.home?.name || 'Local'} vs ${pick.match?.away?.name || 'Visitante'}`,
    gameDate: pick.gameDate || pick.match?.gameDate || null,
    pick: pick.pick,
    evidence: pick.match?.evidence ?? pick.evidence ?? null,
    oddsFetchedAt: pick.oddsSource === 'propline' ? pick.match?.propLineFetchedAt ?? pick.oddsFetchedAt ?? null : pick.match?.oddsFetchedAt ?? pick.oddsFetchedAt ?? null,
    market: market.kind,
    line: market.line ?? null,
    selection: market.team ?? market.side ?? market.value ?? null,
    tier: pick.isTopJoya ? 'TIER_1_VIP' : (pick.isWhalePick ? 'TIER_1_ESTELAR' : 'TIER_2_ACTION'),
    type: pick.type || 'Apuesta',
    placedOdds: offeredPrice(pick),
    ...(pick.espnPrice !== undefined ? {espnPrice:pick.espnPrice} : {}),
    closingOdds: null,
    clvPct: null,
    prob: probabilityPct(pick.prob),
    rawProb: probabilityPct(pick.rawProb),
    evPct: Number.isFinite(pick.evPct) ? Number(pick.evPct.toFixed(2)) : null,
    confidenceTier: pick.confidence?.tier || null,
    // R7 (2026-11-24): sin procedencia NO se inventa 'market'. Un pick
    // sin oddsSource queda en null (procedencia desconocida), nunca con
    // un tier fabricado; el espejo de Telegram lleva los mismos valores.
    oddsSource: pick.oddsSource || null,
    oddsProvider: pick.oddsProvider || null,
    evOfferedPct: pick.evOfferedPct ?? null,
    marketEdgePp: pick.marketEdgePp ?? null,
    evNoVig: Boolean(pick.evNoVig),
    fairOdds: pick.fairOdds || null,
    stakeUnits: observedStake(effectiveStake),
    consensus: consensusLabel(pick.consensus?.votesPassed ?? pick.votesPassed),
    sharpBook: pick.sharpBookmaker || null,
    isPinnacle: Boolean(pick.isPinnacle),
    ratingsSource: pick.ratingsSource || null,
    source: pick.source === 'portal_3v3' ? 'portal_3v3' : 'telegram_alert',
    status: 'PENDING',
    result: null,
    score: null,
    pnlUnits: null
  };
}

/**
 * Registra inmutablemente un pick en data/pick_ledger.jsonl en disco para auditoría permanente
 */
export function recordPickToLedger(pick, effectiveStake = null, options = {}) {
  const entry = buildLedgerEntry(pick, effectiveStake);
  try {
    const dataDir = path.join(__dirname, '..', 'data');
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    // R7 (2026-11-24): options.ledgerFile solo existe para pruebas; en
    // producción siempre es data/pick_ledger.jsonl.
    const ledgerFile = options.ledgerFile || path.join(dataDir, 'pick_ledger.jsonl');

    let exists = false;
    if (fs.existsSync(ledgerFile)) {
      const lines = fs.readFileSync(ledgerFile, 'utf-8').split('\n').filter(Boolean);
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line);
          if (parsed.id === pick.id) {
            exists = true;
            break;
          }
        } catch (e) {}
      }
    }

    if (!exists) {
      fs.appendFileSync(ledgerFile, JSON.stringify(entry) + '\n', 'utf-8');
      console.log(`📝 Pick [${pick.id}] asentado en data/pick_ledger.jsonl`);
      mirrorLedgerEntryToTelegram(entry);
    }
  } catch (err) {
    console.error('Error registrando pick en pick_ledger.jsonl:', err.message);
    // En Vercel el disco es de solo lectura: el espejo en Telegram es la copia inmutable de auditoría
    if (err.code === 'EROFS' || err.code === 'EACCES' || err.code === 'ENOENT') {
      mirrorLedgerEntryToTelegram(entry);
    }
  }
}

/**
 * Copia append-only del ledger en un canal privado de Telegram (TELEGRAM_LEDGER_CHAT_ID).
 * Cada mensaje queda sellado con fecha por Telegram y no puede reescribirse retroactivamente sin rastro.
 */
function mirrorLedgerEntryToTelegram(entry) {
  const ledgerChat = process.env.TELEGRAM_LEDGER_CHAT_ID;
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!ledgerChat || !botToken) return Promise.resolve(false);
  return trackMirrorPromise(
    fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: ledgerChat, text: `LEDGER ${JSON.stringify(entry)}`, disable_notification: true })
    })
      .then(res => Boolean(res?.ok))
      .catch(err => {
        console.warn('Aviso espejo ledger:', err.message);
        return false;
      })
  );
}

/**
 * MODO PAPER (2026-11-10): espejo de una entrada paper en el mismo canal del
 * ledger, con prefijo PAPER_LEDGER para no mezclarse jamás con el ledger real.
 * Los lectores del ledger real ignoran cualquier mensaje que no empiece por "LEDGER ".
 */
function mirrorPaperEntryToTelegram(entry) {
  const ledgerChat = process.env.TELEGRAM_LEDGER_CHAT_ID;
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!ledgerChat || !botToken) return Promise.resolve(false);
  return trackMirrorPromise(
    fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: ledgerChat, text: `PAPER_LEDGER ${JSON.stringify(entry)}`, disable_notification: true })
    })
      .then(res => Boolean(res?.ok))
      .catch(err => {
        console.warn('Aviso espejo paper:', err.message);
        return false;
      })
  );
}

/**
 * MODO PAPER (2026-11-10): registra una entrada paper en data/paper_ledger.jsonl
 * (nunca en pick_ledger.jsonl) y la espeja a Telegram. Devuelve true si la
 * entrada quedó registrada (false si ya existía por id). En Vercel el disco es
 * de solo lectura: el append falla y solo queda el espejo Telegram.
 */
export function recordPaperPick(entry, { paperPath } = {}) {
  try {
    const dataDir = path.join(__dirname, '..', 'data');
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    const paperFile = paperPath || path.join(dataDir, 'paper_ledger.jsonl');
    let exists = false;
    if (fs.existsSync(paperFile)) {
      const lines = fs.readFileSync(paperFile, 'utf-8').split('\n').filter(Boolean);
      for (const line of lines) {
        try {
          if (JSON.parse(line).id === entry.id) { exists = true; break; }
        } catch (e) {}
      }
    }
    if (!exists) {
      fs.appendFileSync(paperFile, JSON.stringify(entry) + '\n', 'utf-8');
      console.log(`🧪 Paper [${entry.id}] asentado en data/paper_ledger.jsonl`);
      mirrorPaperEntryToTelegram(entry);
      return true;
    }
    return false;
  } catch (err) {
    console.error('Error registrando pick paper:', err.message);
    if (err.code === 'EROFS' || err.code === 'EACCES' || err.code === 'ENOENT') {
      mirrorPaperEntryToTelegram(entry);
      return true;
    }
    return false;
  }
}

/**
 * Actualiza el resultado oficial y métricas CLV de un pick cerrado en data/pick_ledger.jsonl
 */
export function updatePickLedgerResult(entry) {
  try {
    const dataDir = path.join(__dirname, '..', 'data');
    const ledgerFile = path.join(dataDir, 'pick_ledger.jsonl');
    if (!fs.existsSync(ledgerFile)) return;

    const lines = fs.readFileSync(ledgerFile, 'utf-8').split('\n').filter(Boolean);
    let modified = false;
    const updatedLines = lines.map(line => {
      try {
        const item = JSON.parse(line);
        if (item.id === entry.id) {
          modified = true;
          const res = (entry.status || '').toUpperCase();
          const cleanResult = res === 'WON' ? 'WON' : (res === 'VOID' ? 'PUSH' : 'LOST');
          return JSON.stringify({
            ...item,
            status: 'CLOSED',
            result: cleanResult,
            score: (entry.homeScore !== undefined && entry.awayScore !== undefined) ? `${entry.homeScore}-${entry.awayScore}` : (entry.scoreDisplay || item.score || ''),
            closingOdds: entry.closingOdds ? parseFloat(entry.closingOdds) : (item.closingOdds ?? null),
            clvPct: entry.clvPct !== null && entry.clvPct !== undefined ? parseFloat(entry.clvPct) : (item.clvPct ?? null),
            pnlUnits: observedNumber(entry.netUnits) ?? observedNumber(item.pnlUnits),
            closedAt: new Date().toISOString()
          });
        }
        return line;
      } catch (e) {
        return line;
      }
    });

    if (modified) {
      fs.writeFileSync(ledgerFile, updatedLines.join('\n') + '\n', 'utf-8');
      console.log(`🏁 Pick [${entry.id}] actualizado a CLOSED en data/pick_ledger.jsonl`);
    }
  } catch (err) {
    console.error('Error actualizando pick en pick_ledger.jsonl:', err.message);
  }
}

/**
 * Lee el Ledger persistente desde la nube de Telegram (comprimido con Deflate + Base64)
 */
export async function loadCloudLedger({ auditOnly = false } = {}) {
  const local = auditOnly ? {} : getLocalCache();
  const botToken = process.env.TELEGRAM_BOT_TOKEN || TELEGRAM_BOT_TOKEN;
  if (!botToken) {
    if (auditOnly) throw new Error("Sin conexión al registro de Telegram");
    const cleanLocal = pruneCache(local);
    if (cleanLocal._meta?.dynamicElo) hydrateDynamicEloFromCloud(cleanLocal._meta.dynamicElo);
    return cleanLocal;
  }

  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/getMyCommands?language_code=${CLOUD_LANG_CODE}`);
    const data = await res.json();
    if (auditOnly && data.ok && data.result?.length === 0) return {};
    if (data.ok && Array.isArray(data.result) && data.result.length > 0) {
      const b64 = data.result
        .filter(c => c.command && c.command.startsWith('s_'))
        .sort((a, b) => parseInt(a.command.slice(2), 10) - parseInt(b.command.slice(2), 10))
        .map(c => c.description)
        .join('');

      if (b64) {
        const buf = Buffer.from(b64, 'base64');
        const jsonStr = zlib.inflateRawSync(buf).toString('utf-8');
        const cloudData = JSON.parse(jsonStr);
        if (auditOnly) return cloudData;
        // Combinar nube + local dando prioridad a registros ya auditados
        const merged = { ...local, ...cloudData };
        Object.keys(local).forEach(k => {
          if (k !== '_meta' && local[k]?.audited && !merged[k]?.audited) {
            merged[k] = local[k];
          }
        });
        merged._meta = {
          ...(local._meta || {}),
          ...(cloudData._meta || {}),
          dynamicElo: { ...(local._meta?.dynamicElo || {}), ...(cloudData._meta?.dynamicElo || {}) },
          plattCoefficientsSuggested: { ...(local._meta?.plattCoefficientsSuggested || {}), ...(cloudData._meta?.plattCoefficientsSuggested || {}) }
        };
        const clean = pruneCache(merged);
        if (clean._meta?.dynamicElo) hydrateDynamicEloFromCloud(clean._meta.dynamicElo);
        // R8 (2026-11-24): NUNCA hidratar coeficientes Platt desde el cloud
        // ledger. El despacho aplica siempre los defaults documentados del
        // código (global A=0.34/B=-0.33, NBA A=0.36/B=-0.60 desde Fase 3);
        // `_meta.plattCoefficientsSuggested` solo
        // guarda la sugerencia de la auditoría para revisión humana.
        saveLocalCache(clean);
        return clean;
      }
    }
  } catch (err) {
    if (!auditOnly) console.warn('Aviso leyendo Cloud Ledger:', err.message);
  }

  if (auditOnly) throw new Error('No se pudo leer el registro remoto para auditoría');
  const cleanFallback = pruneCache(local);
  if (cleanFallback._meta?.dynamicElo) hydrateDynamicEloFromCloud(cleanFallback._meta.dynamicElo);
  // R8 (2026-11-24): sin hidratación de coeficientes Platt (ver arriba).
  return cleanFallback;
}

/**
 * Guarda el Ledger persistente en la nube de Telegram y en disco local
 */
export async function saveCloudLedger(cache) {
  if (!cache._meta) cache._meta = {};
  cache._meta.dynamicElo = getDynamicEloStore();

  const botToken = process.env.TELEGRAM_BOT_TOKEN || TELEGRAM_BOT_TOKEN;
  let finalCache = cache;

  // Blindaje anti-sobrescritura: intentar recuperar datos existentes en la nube para nunca perder picks previos
  if (botToken) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${botToken}/getMyCommands?language_code=${CLOUD_LANG_CODE}`);
      const data = await res.json();
      if (data.ok && Array.isArray(data.result) && data.result.length > 0) {
        const b64 = data.result
          .filter(c => c.command && c.command.startsWith('s_'))
          .sort((a, b) => parseInt(a.command.slice(2), 10) - parseInt(b.command.slice(2), 10))
          .map(c => c.description)
          .join('');
        if (b64) {
          const buf = Buffer.from(b64, 'base64');
          const cloudData = JSON.parse(zlib.inflateRawSync(buf).toString('utf-8'));
          finalCache = { ...cloudData, ...cache };
          finalCache._meta = {
            ...(cloudData._meta || {}),
            ...(cache._meta || {}),
            dynamicElo: { ...(cloudData._meta?.dynamicElo || {}), ...(cache._meta?.dynamicElo || {}) },
            plattCoefficientsSuggested: { ...(cloudData._meta?.plattCoefficientsSuggested || {}), ...(cache._meta?.plattCoefficientsSuggested || {}) }
          };
        }
      }
    } catch (e) {
      // Si falla la consulta previa, proceder con el cache recibido
    }
  }

  const clean = pruneCache(finalCache);
  saveLocalCache(clean);

  if (!botToken) return;

  try {
    // Límite físico: 95 comandos × 250 chars. Un stream Deflate truncado es irrecuperable y
    // provocaría reenvío masivo de alertas, así que se recortan entradas cerradas hasta que quepa.
    const MAX_B64 = 95 * 250;
    let payload = clean;
    let compressed = zlib.deflateRawSync(Buffer.from(JSON.stringify(payload), 'utf-8')).toString('base64');
    if (compressed.length > MAX_B64) {
      const ids = Object.keys(payload)
        .filter(k => k !== '_meta')
        .sort((a, b) => {
          const closedA = payload[a].audited && payload[a].reportedInTelegram ? 0 : 1;
          const closedB = payload[b].audited && payload[b].reportedInTelegram ? 0 : 1;
          if (closedA !== closedB) return closedA - closedB;
          return (payload[a].timestamp || 0) - (payload[b].timestamp || 0);
        });
      payload = { ...payload };
      while (compressed.length > MAX_B64 && ids.length > 0) {
        delete payload[ids.shift()];
        compressed = zlib.deflateRawSync(Buffer.from(JSON.stringify(payload), 'utf-8')).toString('base64');
      }
      console.warn(`[Cloud Ledger] Compactado a ${Object.keys(payload).length - 1} entradas para no exceder la capacidad.`);
    }
    if (compressed.length > MAX_B64) {
      console.error('[Cloud Ledger] Imposible compactar; se aborta el guardado para no corromper la nube.');
      return;
    }

    const commands = [];
    for (let i = 0; i < compressed.length; i += 250) {
      commands.push({
        command: `s_${commands.length}`,
        description: compressed.slice(i, i + 250)
      });
    }

    const res = await fetch(`https://api.telegram.org/bot${botToken}/setMyCommands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        commands,
        language_code: CLOUD_LANG_CODE
      })
    });
    if (!res.ok) {
      console.warn('Aviso guardando Cloud Ledger en Telegram:', await res.text());
    }
  } catch (err) {
    console.warn('Aviso guardando Cloud Ledger:', err.message);
  }
}

function pruneCache(cache) {
  const now = Date.now();
  const clean = { _meta: cache._meta || {} };
  const entries = Object.keys(cache)
    .filter(id => id !== '_meta' && cache[id] && typeof cache[id] === 'object')
    .map(id => ({ id, data: cache[id] }))
    // Conservar pronósticos de los últimos 8 días (192 horas) para soportar el Corte Semanal de los Lunes
    .filter(item => {
      if (item.data.timestamp && (now - item.data.timestamp >= 192 * 60 * 60 * 1000)) return false;
      if (!item.data.audited && item.data.status === 'pending') {
        const oddVal = observedOdds(item.data.odds);
        const pickText = item.data.pick || '';
        // Descartar pendientes antiguos que violaban el Candado Anti-Underdog (> 2.05 en ML/1X2) o con signo invertido
        if (oddVal > 2.65) return false;
        if (oddVal > 2.05 && (pickText.includes('(1X2)') || pickText.includes('(Moneyline)'))) return false;
        if (pickText.includes('-2.5 (Hándicap Positivo)')) return false;
        if (item.id === 'nfl-tot-nfl-401872949') return false;
      }
      return true;
    })
    .sort((a, b) => (b.data.timestamp || 0) - (a.data.timestamp || 0))
    .slice(0, 100); // Hasta 100 pronósticos recientes (Corte Semanal + Top Telegram + Unánimes 3/3)

  entries.forEach(({ id, data }) => {
    clean[id] = data;
  });
  return clean;
}

// Racha real del sistema (2026-11-17, Tavo): los últimos picks cerrados del
// ledger (pick_ledger.jsonl + hits_ledger.jsonl), en orden cronológico.
// La racha fabricada anterior (tabla fija por probabilidad) se eliminó:
// un "7/10 L10 (70%)" que no viene de ningún resultado es dato inventado.
const PICK_LEDGER_PATH = path.join(__dirname, '..', 'data', 'pick_ledger.jsonl');
const HITS_LEDGER_PATH = path.join(__dirname, '..', 'data', 'hits_ledger.jsonl');

function readJsonlRows(p) {
  try {
    if (!fs.existsSync(p)) return [];
    return fs.readFileSync(p, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

/**
 * Últimos `n` picks cerrados (WON/LOST) del ledger, en orden cronológico
 * (el más antiguo primero, el más reciente al final). Devuelve un arreglo
 * de 'WON'/'LOST'. Sin picks cerrados devuelve [].
 * Orden por fecha de juego (gameDate, luego closedAt/timestamp); el sort
 * es estable, así que a igualdad de fecha se conserva el orden del archivo.
 */
export function loadRecentLedgerResults(n = 10, { ledgerPath = PICK_LEDGER_PATH, hitsPath = HITS_LEDGER_PATH } = {}) {
  const rows = [];
  for (const r of readJsonlRows(ledgerPath)) {
    if (r.result === 'WON' || r.result === 'LOST') {
      rows.push({ result: r.result, key: r.gameDate || r.closedAt || r.timestamp || '' });
    }
  }
  for (const r of readJsonlRows(hitsPath)) {
    if (r.result === 'WON' || r.result === 'LOST') {
      rows.push({ result: r.result, key: r.gameDate || r.date || '' });
    }
  }
  rows.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return rows.slice(-n).map((r) => r.result);
}

// Caché por proceso: el ledger solo cambia con un push, así que leerlo una
// vez por corrida basta. Los tests la limpian con clearRecentResultsCache().
let cachedRecentResults = null;
export function clearRecentResultsCache() { cachedRecentResults = null; }
function getRecentResultsCached(n = 10) {
  if (!cachedRecentResults) cachedRecentResults = loadRecentLedgerResults(10);
  return cachedRecentResults.slice(-n);
}

/**
 * ¿La defensa del rival está entre las 5 peores de la NBA (DRtg en vivo)?
 * Solo con ratings en vivo cargados; sin dato real, false (fail-closed).
 * Para spread/ML el rival es el otro equipo; para OVER, cualquiera de los
 * dos; para UNDER nunca (una defensa permisiva no ayuda a un UNDER).
 */
function nbaOpponentIsBottom5Defense(pick) {
  const live = getLiveNbaRatings();
  if (!live || typeof live !== 'object') return false;
  const m = pick?.match || {};
  const homeName = m.home?.name || '';
  const awayName = m.away?.name || '';
  if (!homeName || !awayName) return false;
  const id = pick?.id || '';
  const type = (pick?.type || '').toUpperCase();
  const isOver = id.includes('-over-') || type.includes('OVER');
  const isUnder = id.includes('-under-') || type.includes('UNDER');
  if (isUnder) return false;
  let candidates;
  if (isOver) {
    candidates = [homeName, awayName];
  } else {
    const isHomeSide = id.includes('-h-');
    const isAwaySide = id.includes('-a-');
    if (!isHomeSide && !isAwaySide) return false;
    candidates = [isHomeSide ? awayName : homeName];
  }
  // Mayor DRtg = peor defensa. Bottom 5 = menos de 5 equipos con DRtg mayor.
  const drtgs = Object.values(live).map((v) => Number(v?.drtg)).filter(Number.isFinite);
  if (drtgs.length < 20) return false;
  for (const name of candidates) {
    if (getNbaBaselineSource(name) !== 'live') continue;
    const drtg = Number(getNbaTeamBaseline(name)?.drtg);
    if (!Number.isFinite(drtg)) continue;
    if (drtgs.filter((d) => d > drtg).length < 5) return true;
  }
  return false;
}

/**
 * Racha del SISTEMA desde el ledger (últimos 10 picks cerrados).
 * Extraída para reutilizarla en el encabezado del turno (una sola vez):
 * ya NO va en la tarjeta de cada pick.
 */
function computeLedgerStreak(recentResults) {
  const settled = (Array.isArray(recentResults) ? recentResults : []).filter((r) => r === 'WON' || r === 'LOST');
  const last10 = settled.slice(-10);
  const last5 = last10.slice(-5);
  if (last10.length === 0) {
    return { hitsL10: null, hitsL5: null, hitRateStr: null, hitRateDots: '', hitRateSummary: null };
  }
  const hitsL10 = last10.filter((r) => r === 'WON').length;
  const hitsL5 = last5.filter((r) => r === 'WON').length;
  const pct = Math.round((hitsL10 / last10.length) * 100);
  return {
    hitsL10,
    hitsL5,
    hitRateStr: `${hitsL10}/${last10.length} L${last10.length} (${pct}%)`,
    // Puntos en orden cronológico (la secuencia real): pueden salir mezclados.
    hitRateDots: last5.map((r) => (r === 'WON' ? '🟢' : '🔴')).join(''),
    hitRateSummary: `El sistema acertó ${hitsL5} de sus últimos ${last5.length} picks.`
  };
}

/**
 * Línea de racha del SISTEMA para mostrar UNA sola vez por turno
 * (encabezado del slate / reporte IA / cheatsheet), etiquetada como del
 * sistema para no confundirla con la racha del equipo de cada pick.
 * Sin picks cerrados, null (no se muestra nada).
 */
export function getSystemStreakLine() {
  const { hitRateStr, hitRateDots } = computeLedgerStreak(getRecentResultsCached(10));
  return hitRateStr ? `🔥 *Racha del sistema:* \`${hitRateStr}\` ${hitRateDots}` : null;
}

// --- Racha REAL DEL EQUIPO (ESPN standings, desde pick.match) ---
// Solo campos reales: `streak` ("W3"/"L2") y `record` ("12-5"), y `lastTen`
// ("7-3", MLB) cuando existen. NUNCA `recentForm`: ese campo tiene un
// fallback FABRICADO ("W W L W W" / "L W L L W") cuando no hay streak real.
// Sin streak real en ningún equipo: sin línea de Racha (fail-closed).

// Un código real de racha es W/L/T/D + número (ej. "W3", "L2").
// Excluye 'N/A' (MLB sin dato) y cualquier otro valor no conforme.
function isRealStreakCode(s) {
  return typeof s === 'string' && /^[WLTD]\d+$/i.test(s.trim());
}

function shortTeamName(name) {
  if (typeof name !== 'string') return '';
  const parts = name.trim().split(/\s+/);
  return parts.length > 1 ? parts[parts.length - 1] : name.trim();
}

function teamStreakPart(team) {
  if (!team || !isRealStreakCode(team.streak)) return null;
  const name = shortTeamName(team.name) || 'Equipo';
  const streak = String(team.streak).trim().toUpperCase();
  const details = [];
  if (typeof team.record === 'string' && /^\d+-\d+(-\d+)?$/.test(team.record.trim())) details.push(team.record.trim());
  if (typeof team.lastTen === 'string' && /^\d+-\d+$/.test(team.lastTen.trim())) details.push(`L10 ${team.lastTen.trim()}`);
  return details.length > 0 ? `${name} ${streak} (${details.join(', ')})` : `${name} ${streak}`;
}

/**
 * Racha real de los equipos del partido (visitante primero, luego local).
 * Devuelve null si ningún equipo trae `streak` real (fail-closed).
 * Fútbol: el constructor del partido no adjunta `streak`/`record`/`lastTen`
 * estructurados (solo `recentForm`, con fallback fabricado) → sin línea.
 * NBA: el constructor no trae `streak`/`record` → sin línea.
 * Nota: el constructor de standings NFL/NCAAF sintetiza 'W1'/'L1' cuando
 * ESPN no trae el stat de racha; un "W1"/"L1" mostrado puede ser derivado
 * y no directo de ESPN (limitación aguas arriba, sportsApi.js).
 */
export function buildTeamStreakLine(pick) {
  const m = pick?.match || {};
  const parts = [teamStreakPart(m.away), teamStreakPart(m.home)].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/**
 * Genera el Récord Visual de Hit Rate (L5/L10) y el Matchup Defensivo (Top/Bottom 5)
 * Inspirado en la heurística analítica de Linemate adaptada al motor cuantitativo de Stats-AI Pro.
 */
export function generateHitRateAndMatchup(pick, recentResults = null) {
  // 1. RACHA DEL SISTEMA (ledger). Ya NO va en la tarjeta de cada pick:
  // se muestra una sola vez por turno (ver getSystemStreakLine).
  // Sin datos reales, los campos quedan en null (fail-closed).
  const recent = Array.isArray(recentResults) ? recentResults : getRecentResultsCached(10);
  const { hitsL10, hitsL5, hitRateStr, hitRateDots, hitRateSummary } = computeLedgerStreak(recent);

  // 2. RACHA REAL DEL EQUIPO (ESPN standings, desde pick.match).
  // Es lo que se muestra en la tarjeta de cada pick.
  const teamStreakStr = buildTeamStreakLine(pick);

  // 2. DETECTOR DE MATCHUP (solo con dato real; sin dato, no hay sello).
  // Fútbol: solo si el rival concede xG alto o su Elo es bajo (dato real del
  // partido). El atajo por tipo (OVER/BTTS siempre con sello) se eliminó.
  // NBA: solo si el rival es Bottom 5 real por DRtg en vivo.
  // MLB/NFL/NCAAF: sin dato real en esta función, no hay sello.
  let matchupBadge = null;
  let matchupDetail = null;

  const m = pick?.match || {};
  const sport = (pick?.sport || '').toLowerCase();

  if (sport.includes('fútbol') || sport.includes('futbol') || sport.includes('soccer')) {
    const oppXg = parseFloat(m.away?.defXg || m.home?.defXg || 0);
    const oppElo = parseFloat(m.away?.elo || m.home?.elo || 1500);
    if (oppXg >= 1.40 || oppElo <= 1450) {
      matchupBadge = '🎯 *Matchup Smash:* `Defensa Rival Permisiva (Bottom 5)`';
      matchupDetail = 'El rival concede un promedio elevado de xG y llegadas claras a su arco.';
    }
  } else if ((sport.includes('nba') || sport.includes('baloncesto')) && nbaOpponentIsBottom5Defense(pick)) {
    matchupBadge = '🎯 *Matchup Smash:* `Defensa Rival en Zona Baja (Bottom 5)`';
    matchupDetail = 'El rival está entre las 5 peores defensas de la NBA por DRtg en vivo.';
  }

  return {
    hitsL10,
    hitsL5,
    hitRateStr,
    hitRateDots,
    hitRateSummary,
    teamStreakStr,
    matchupBadge,
    matchupDetail
  };
}

/**
 * Genera el reporte ultra compacto tipo Cheatsheet (Hoja de Respuestas VIP)
 * Inspirado en el módulo Cheatsheet de Linemate para lectura rápida y marketing en redes.
 */
export function generateCheatsheetReport(picks = [], dateStr = '') {
  if (!picks || picks.length === 0) {
    return '📋 *STATS-AI PRO CHEATSHEET VIP*\n_No se encontraron selecciones activas que superen los 5 Candados (+EV) en este momento._';
  }

  // Racha del sistema UNA vez por reporte (no en cada pick).
  const systemStreakLine = getSystemStreakLine();
  const header = [
    `📋 *STATS-AI PRO — CHEATSHEET VIP* 📋`,
    `📅 *${dateStr || 'HOY'}* | _Top Picks Cuantitativos (+EV)_`,
    ...(systemStreakLine ? [systemStreakLine] : []),
    `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`
  ];

  const lines = picks.slice(0, 6).map((pick, idx) => {
    const hr = generateHitRateAndMatchup(pick);
    const numIcon = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣'][idx] || `[${idx + 1}]`;
    const s = (pick.sport || '').toLowerCase();
    const sportIcon = (s.includes('fútbol') || s.includes('futbol'))
      ? '⚽' 
      : (s.includes('nba') || s.includes('baloncesto') ? '🏀' : (s.includes('mlb') || s.includes('béisbol') ? '⚾' : '🏈'));
    
    return [
      `${numIcon} ${sportIcon} *${pick.game}*`,
      `   👉 \`${pick.pick}\` @ \`${pick.odds}\``,
      `   📊 *Ventaja:* \`${pick.edgeStr}\` | *Prob:* \`${formatDisplayedProb(pick.prob)}\``,
      hr.teamStreakStr ? `   🔥 *Racha:* \`${hr.teamStreakStr}\`` : null,
      hr.matchupBadge ? `   ${hr.matchupBadge}` : null,
      ``
    ].filter(Boolean).join('\n');
  });

  const footer = [
    `━━━━━━━━━━━━━━━━━━━━━━━━━━━━`,
    `🔬 *Calibración Monte Carlo 10k & Consenso 3v1*`,
    `👑 _Canal Oficial de Suscriptores Stats-AI Pro_`
  ];

  return [...header, ``, ...lines, ...footer].join('\n');
}

/**
 * Techo de Kelly fraccionado × multiplicador del Tier (P3, 2026-11-16).
 * Es el MISMO cálculo que usaban calculatePickEffectiveStake y el loop de
 * despacho inline; extraído aquí para que el veto 'kelly_zero' de
 * classifyOpportunity, el stake efectivo y el despacho usen un solo valor.
 * No cambia la fórmula de Kelly (kelly.js) ni los tiers (marketMath.js).
 */
export function kellyCapForPick(pick = {}) {
  const isPickProp = isPlayerIndividualProp(pick);
  const votes = pick.consensus?.votesPassed || 2;
  const isPickElite = pick.isEliteProp ||
    pick.consensus?.isEliteProp ||
    (pick.type || '').toUpperCase().includes('PONCHES') ||
    (typeof pick.pick === 'string' && pick.pick.toLowerCase().includes('ponches')) ||
    pick.votesPassed === 3 ||
    pick.consensus?.votesPassed === 3;
  const kelly = calculateKellyStake(pick.prob, pick.odds, votes === 3 ? 0.10 : 0.05, isPickProp ? (isPickElite ? 1.5 : 1.0) : 2.0);
  const tierMultiplier = pick.confidence?.kellyMultiplier ?? 0.5;
  return Number((kelly.rawUnits * tierMultiplier).toFixed(1));
}

/**
 * Calcula de forma determinista el stake efectivo y su etiqueta institucional según
 * el perfil del pick (Player Prop, Base de Confianza, RLM, Unánime 3/3 y límites Kelly).
 */
export function calculatePickEffectiveStake(pick) {
  const isPickProp = isPlayerIndividualProp(pick);
  const isPickElite = pick.isEliteProp || 
                      pick.consensus?.isEliteProp || 
                      (pick.type || '').toUpperCase().includes('PONCHES') || 
                      (typeof pick.pick === 'string' && pick.pick.toLowerCase().includes('ponches')) ||
                      pick.votesPassed === 3 || 
                      pick.consensus?.votesPassed === 3;
  const hasRlm = Boolean(pick.consensus?.rlmInfo?.isRlmDetected && pick.consensus?.rlmInfo?.rlmType === 'FAVORABLE');
  const isHighStabilityUnanimous = (pick.consensus?.votesPassed === 3) && (pick.mcStats?.stability >= 75);

  let effectiveStake = parseFloat(pick.consensus?.recommendedStake);
  if (isNaN(effectiveStake)) effectiveStake = isPickProp ? (isPickElite ? 1.5 : 1.0) : 1.5;

  let stakeLabel = pick.consensus?.recommendedStake || `${effectiveStake.toFixed(1)} Unidades`;
  if (!isPickProp && effectiveStake >= 1.0 && !hasRlm && !isHighStabilityUnanimous) {
    effectiveStake = 0.7;
    stakeLabel = '0.7 Unidades (Protección Institucional | Sin RLM/Estabilidad < 75%)';
  } else if (isPickProp) {
    const propCap = isPickElite ? 1.5 : 1.0;
    effectiveStake = Math.min(propCap, effectiveStake);
  }

  const votes = pick.consensus?.votesPassed || 2;
  const kellyCap = kellyCapForPick(pick);
  if (kellyCap <= 0) {
    // P3b (2026-11-16): Kelly 0 ya no cobra 0.5u fijas: stake 0. El veto
    // 'kelly_zero' en classifyOpportunity impide que llegue al despacho;
    // esto es defensa en profundidad.
    effectiveStake = 0;
    stakeLabel = '0.0 Unidades (Kelly 0 — veto cuantitativo, sin ventaja)';
  } else if (effectiveStake > kellyCap) {
    effectiveStake = kellyCap;
    stakeLabel = `${kellyCap.toFixed(1)} Unidades (Kelly ${votes === 3 ? '1/10' : '1/20'} × ${pick.confidence?.label || 'Tier'})`;
  }

  return { effectiveStake, stakeLabel };
}

/**
 * Genera el Dictamen Ejecutivo Consolidado de IA Senior Tipster (Director de Análisis)
 * Envía a la red neuronal (Gemini 3.5-flash / 3.6-flash / 3.8-flash) las selecciones pre-aprobadas
 * para que emita un reporte con lenguaje natural, análisis táctico, desglose de cuotas y propuesta de combinada.
 */
export async function generateAiExecutiveReport(picks = [], shiftBadge = 'EDICIÓN DEL DÍA', cdmxNow = '') {
  if (!Array.isArray(picks) || picks.length === 0) return null;

  const geminiKey = process.env.GEMINI_API_KEY || FALLBACK_GEMINI_KEY;
  if (!geminiKey) return null;

  const candidateModels = ['gemini-3.5-flash', 'gemini-3.6-flash', 'gemini-3.8-flash'];

  const structuredPicks = picks.map((p, idx) => {
    let category = 'VALOR_MERCADO (+EV)';
    if (p.isBaseConfianza) {
      category = 'BASE_DE_CONFIANZA (FAVORITO SÓLIDO)';
    } else if (p.consensus?.rlmInfo?.isRlmDetected && p.consensus?.rlmInfo?.rlmType === 'FAVORABLE') {
      category = 'DINERO_INTELIGENTE_RLM (SHARP BOOKMAKER)';
    } else if (isPlayerIndividualProp(p)) {
      category = 'PLAYER_PROP_SABERMÉTRICO';
    } else if (idx === 0) {
      category = 'SELECCIÓN_ESTELAR_VIP';
    }

    const { effectiveStake, stakeLabel } = calculatePickEffectiveStake(p);

    return {
      num: idx + 1,
      sport: p.sport,
      league: p.league,
      game: p.game,
      pick: p.pick,
      odds: p.odds,
      // R5 (2026-11-24): a Gemini solo se le pasa la probabilidad MOSTRADA
      // (tope 80%): el dictamen no puede citar más de 80%. p.prob (interna)
      // no se toca: gates y stake usan el valor real.
      calibratedProb: formatDisplayedProb(p.prob),
      edge: p.edgeStr,
      category,
      stake: `${effectiveStake.toFixed(1)} Unidades`,
      stakeDetail: stakeLabel,
      tacticalRationale: p.tipsterAudit?.reason || p.argument || 'Superioridad en métricas avanzadas y modelado cuantitativo.',
      rlmDetail: p.consensus?.rlmInfo?.reason || null,
      stability: p.mcStats ? `${p.mcStats.stability}% (Riesgo ${p.mcStats.risk})` : 'Sin dato — sin simulación específica para este mercado'
    };
  });

  const systemPrompt = `Eres el Director de Análisis Cuantitativo y Senior Tipster de Stats-AI Pro.
Tu misión es recibir las selecciones aprobadas por los modelos matemáticos (Poisson, Monte Carlo 10k y Consenso 3v1) y redactar un informe ejecutivo consolidado en Telegram para los suscriptores.

Tono y Estilo:
- Profesional, analítico, directo y empático. Escribe como un tipster senior humano que lidera un sindicato de inversión deportiva.
- Evita sonar como un código o log de sistema.
- Las selecciones marcadas como 'BASE_DE_CONFIANZA' deben destacarse como anclas de alta probabilidad (favoritos sólidos para dar certeza o armar combinadas).
- Si hay selecciones con 'DINERO_INTELIGENTE_RLM', explica con claridad por qué el dinero institucional/sharp está de nuestro lado.
- Longitud total: Máximo 3800 caracteres para caber en 1 solo mensaje de Telegram sin truncarse.

Estructura requerida en formato Markdown de Telegram:
1. Encabezado:
🧠 *DICTAMEN DEL ANALISTA IA — STATS-AI PRO*
📅 *${shiftBadge} • ${cdmxNow || 'HOY'}*
━━━━━━━━━━━━━━━━━━━━━━━━━━━━

2. Introducción concisa (2 a 3 líneas):
Un saludo profesional explicando el balance de la cartelera de hoy, mencionando que superaron los 5 candados y las 10,000 simulaciones.

3. Desglose estructurado de cada selección:
Para cada selección:
⭐ *[N]. [CATEGORÍA CON FORMATO AMIGABLE]*
[Icono de deporte: ⚽, 🏀, ⚾, 🏈] *[Deporte] • [Liga]*
⚔️ *[Partido]*
👉 *Selección:* \`[Pick exacto]\` @ \`[Cuota]\`
📊 *Certeza:* \`[Prob]\` • *Stake:* \`[Stake]\`
💡 *Veredicto del Analista:* _"[Explicación táctica/deportiva en 1 o 2 frases contundentes y comprensibles]"_
(Si hubo RLM, agrega una viñeta: 🚨 _Dinero profesional: [resumen de RLM]_)

4. Pie de recomendación estratégica:
━━━━━━━━━━━━━━━━━━━━━━━━━━━━
💼 *Plan de Apuesta Sugerido:*
• *Directas:* [Recomendación para apuestas simples]
• *Opción Combinada / Parlay:* [Cómo combinar la Base de Confianza con otra selección para buscar momio positivo conservando alta probabilidad]
━━━━━━━━━━━━━━━━━━━━━━━━━━━━
🔬 _Validado por Consenso Monte Carlo 10k & Red Neuronal Gemini Flash_`;

  for (const model of candidateModels) {
    try {
      const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': geminiKey
        },
        body: JSON.stringify({
          contents: [{
            role: 'user',
            parts: [{ text: JSON.stringify(structuredPicks, null, 2) }]
          }],
          systemInstruction: {
            parts: [{ text: systemPrompt }]
          },
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 1500,
            thinkingConfig: { thinkingBudget: 0 }
          }
        }),
        signal: AbortSignal.timeout(10000)
      });

      if (!resp.ok) {
        continue;
      }

      const data = await resp.json();
      const text = data.candidates?.[0]?.content?.parts
        ?.filter(p => !p.thought)
        ?.map(p => p.text)
        ?.join('')
        ?.trim();

      if (text && text.length > 20) {
        return text;
      }
    } catch (err) {
      // Continuar con el siguiente modelo en cascada
    }
  }

  return null;
}

// 3. ENVÍO DE MENSAJES VÍA TELEGRAM API
export async function sendTelegramMessage(text, dryRun = false, targetChatId = null, replyMarkup = null) {
  if (dryRun) {
    console.log('\n[DRY RUN - Mensaje que se enviaría a Telegram]:');
    console.log(text);
    return true;
  }

  const botToken = process.env.TELEGRAM_BOT_TOKEN || TELEGRAM_BOT_TOKEN;
  const chatId = targetChatId || process.env.TELEGRAM_CHAT_ID || TELEGRAM_CHAT_ID;

  if (!botToken || !chatId) {
    console.error('Faltan credenciales de Telegram: TELEGRAM_BOT_TOKEN o TELEGRAM_CHAT_ID no definidos.');
    return false;
  }

  const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
  const post = async (payload) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return res.json();
  };

  try {
    const payload = {
      chat_id: chatId,
      text: text,
      parse_mode: 'Markdown',
      disable_web_page_preview: true
    };
    if (replyMarkup) {
      payload.reply_markup = replyMarkup;
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      const data = await post(payload);
      if (data.ok) return true;

      // Flood control: Telegram indica cuántos segundos esperar
      if (data.error_code === 429 && attempt < 2) {
        const wait = Math.min(10, data.parameters?.retry_after || 1);
        await new Promise(r => setTimeout(r, wait * 1000));
        continue;
      }
      // Nombres con _ * [ rompen el Markdown y la alerta se perdería: reenviar como texto plano
      if (data.error_code === 400 && /parse entities/i.test(data.description || '') && payload.parse_mode) {
        delete payload.parse_mode;
        continue;
      }
      console.error(`Error enviando a Telegram (Chat: ${chatId}):`, data.description);
      return false;
    }
    return false;
  } catch (err) {
    console.error('Fallo en la petición a Telegram:', err.message);
    return false;
  }
}

/**
 * Responde a un callback_query de Telegram para remover el spinner de carga
 */
export async function answerTelegramCallback(callbackQueryId, text = '') {
  const botToken = process.env.TELEGRAM_BOT_TOKEN || TELEGRAM_BOT_TOKEN;
  if (!botToken || !callbackQueryId) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/answerCallbackQuery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        callback_query_id: callbackQueryId,
        text: text
      })
    });
    const data = await res.json();
    return Boolean(data.ok);
  } catch (err) {
    console.error('Error respondiendo callback_query:', err.message);
    return false;
  }
}

function getFairOddsDecimal(probPct) {
  const p = parseFloat(probPct);
  if (!p || p <= 0) return '2.00';
  return (100 / p).toFixed(2);
}

/**
 * Verifica si un partido está dentro de la ventana óptima de tiempo (ej. próximas 36 horas)
 * y descarta partidos pasados o que comiencen con demasiada anticipación (riesgo de lesiones/clima).
 */
function isMatchWithinHorizon(gameDate, maxHoursAhead = 36) {
  if (!gameDate) return true;
  const now = Date.now();
  const matchTime = new Date(gameDate).getTime();
  if (isNaN(matchTime)) return true;

  const hoursUntilGame = (matchTime - now) / (1000 * 60 * 60);

  // Descartar si el partido ya inició hace más de 10 minutos
  if (hoursUntilGame < -0.15) return false;

  // Descartar si excede la ventana máxima de anticipación (ej. domingo en jueves)
  if (maxHoursAhead && hoursUntilGame > maxHoursAhead) return false;

  return true;
}

/**
 * REGLA INSTITUCIONAL DE VENTANAS DE ALERTAS (SIN TRASLAPE):
 * - Turno Matutino (09:30 AM): Partidos de ese horario hasta las 3:30 PM (15:30) del MISMO DÍA.
 * - Turno Vespertino (03:30 PM): Partidos de ese horario hasta las 9:30 AM (09:30) del DÍA SIGUIENTE.
 * - Turno Nocturno Fin de Semana (11:00 PM Viernes y Sábado): Partidos desde ese horario hasta las 9:30 AM de la MAÑANA SIGUIENTE (Europa Temprana).
 */
export function isMatchWithinShiftWindow(gameDate, shiftType = 'matutino', maxHoursOverride = null) {
  if (!gameDate) return true;
  const now = Date.now();
  const matchTime = new Date(gameDate).getTime();
  if (isNaN(matchTime)) return true;

  const hoursUntilGame = (matchTime - now) / (1000 * 60 * 60);

  // Descartar si el partido ya inició hace más de 10 minutos
  if (hoursUntilGame < -0.15) return false;

  // Si se proporcionó un override manual de horas (ej. CLI --horizon=X), respetarlo
  if (maxHoursOverride !== null && maxHoursOverride !== undefined) {
    return hoursUntilGame <= maxHoursOverride;
  }

  try {
    const matchDate = new Date(gameDate);
    const matchDateCdmxStr = matchDate.toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
    const matchHourCdmx = parseInt(matchDate.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', timeZone: 'America/Mexico_City' }), 10);
    const matchMinCdmx = parseInt(matchDate.toLocaleTimeString('en-US', { hour12: false, minute: '2-digit', timeZone: 'America/Mexico_City' }), 10);
    const matchTimeDec = matchHourCdmx + (matchMinCdmx / 60);

    const nowDate = new Date();
    const todayCdmxStr = nowDate.toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
    const tomorrowDate = new Date(nowDate.getTime() + 24 * 60 * 60 * 1000);
    const tomorrowCdmxStr = tomorrowDate.toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });

    if (shiftType === 'matutino') {
      // 9:30 AM -> estrictamente juegos de HOY en CDMX que arranquen antes de las 15:30 (3:30 PM)
      if (matchDateCdmxStr !== todayCdmxStr) return false;
      return matchTimeDec <= 15.5;
    }

    if (shiftType === 'vespertino' || shiftType === 'nocturno') {
      // 3:30 PM o 11:00 PM -> juegos de HOY en la tarde/noche O de MAÑANA hasta las 09:30 AM
      if (matchDateCdmxStr === todayCdmxStr) {
        return true;
      }
      if (matchDateCdmxStr === tomorrowCdmxStr) {
        return matchTimeDec <= 9.5; // Hasta las 9:30 AM del día siguiente
      }
      return false;
    }
  } catch (err) {
    return hoursUntilGame <= 20;
  }

  return true;
}

/**
 * Verifica si la fecha del partido corresponde exactamente al día de HOY en horario de Ciudad de México (CDMX)
 */
function isMatchTodayInCdmx(gameDate) {
  if (!gameDate) return true;
  try {
    const matchDateCdmx = new Date(gameDate).toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
    const todayCdmx = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
    return matchDateCdmx === todayCdmx;
  } catch (e) {
    return true;
  }
}

/**
 * Verifica si un partido arranca en la franja matutina temprana europea (entre 4:30 a.m. y 9:00 a.m. horario CDMX).
 * Cubre partidos que arrancan a las 5:30 a.m., 6:30 a.m., 7:00 a.m., 8:00 a.m., etc.
 */
function isEarlyEuropeanMorningMatch(gameDate) {
  if (!gameDate) return false;
  try {
    const matchDate = new Date(gameDate);
    const hour = parseInt(matchDate.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', timeZone: 'America/Mexico_City' }), 10);
    const min = parseInt(matchDate.toLocaleTimeString('en-US', { hour12: false, minute: '2-digit', timeZone: 'America/Mexico_City' }), 10);
    const timeDec = hour + (min / 60);
    return timeDec >= 4.5 && timeDec <= 9.0;
  } catch (e) {
    return false;
  }
}

/**
 * Califica un pronóstico oficial contra el marcador final real (F5 en MLB, Spread/Totales en NFL, 1X2/DC en Fútbol)
 */
export function gradeOfficialPick(pick, match) {
  const m = match || pick.match;
  if (!m?.isCompleted || ![m.homeScore,m.awayScore].every(value =>
    Number.isInteger(observedNumber(value)) && Number(value) >= 0)) return null;
  const stakeUnits = observedStake(pick.stakeUnits);
  const oddsDec = observedOdds(pick.odds ?? pick.placedOdds);

  // Si el pick ya tiene una calificación de boxscore o forense específica (ej. Player Props individuales DNP/hits)
  if (pick.status && pick.status !== 'pending' && pick.scoreDisplay) {
    return {
      status: pick.status,
      scoreDisplay: pick.scoreDisplay,
      failedTeam: pick.failedTeam || null,
      opponentTeam: pick.opponentTeam || null,
      homeScore: parseInt(m.homeScore, 10),
      awayScore: parseInt(m.awayScore, 10),
      netUnits: observedNumber(pick.netUnits) ?? settledProfit(pick.status, stakeUnits, oddsDec)
    };
  }

  const hScore = parseInt(m.homeScore, 10);
  const aScore = parseInt(m.awayScore, 10);
  const hName = (m.home?.name || pick.homeName || '').toLowerCase();
  const aName = (m.away?.name || pick.awayName || '').toLowerCase();
  const pickStr = (pick.pick || '').toLowerCase();
  const isPickProp = isPlayerIndividualProp(pick);
  // Nunca calificar un Player Prop individual con el marcador final del equipo.
  if (isPickProp) {
    return null;
  }
  let status = 'lost'; // 'won', 'lost', 'void'
  let scoreDisplay = `${hScore}-${aScore}`;
  let failedTeam = null;

  const isHomePicked = (hName && pickStr.includes(hName)) || (m.home?.name && isTeamMatch(m.home.name, pick.pick));

  // 1. MLB Primeros 5 Innings (F5)
  if (pickStr.includes('f5') || (pick.id && pick.id.startsWith('mlb-f5-'))) {
    if (m.f5HomeScore === undefined || m.f5HomeScore === null || m.f5AwayScore === undefined || m.f5AwayScore === null) {
      return null;
    }
    const f5H = parseInt(m.f5HomeScore, 10);
    const f5A = parseInt(m.f5AwayScore, 10);
    if (isNaN(f5H) || isNaN(f5A)) return null;
    scoreDisplay = `F5: ${f5H}-${f5A} (Final ${hScore}-${aScore})`;

    if (f5H === f5A) {
      status = 'void';
    } else if (isHomePicked) {
      status = f5H > f5A ? 'won' : 'lost';
      if (status === 'lost') failedTeam = m.home?.name || pick.homeName;
    } else {
      status = f5A > f5H ? 'won' : 'lost';
      if (status === 'lost') failedTeam = m.away?.name || pick.awayName;
    }
  }
  // 2. Ambos Equipos Anotan (BTTS)
  else if (pickStr.includes('ambos') || pickStr.includes('btts') || (pick.id && pick.id.startsWith('btts-'))) {
    const bothScored = hScore > 0 && aScore > 0;
    const isNo = pickStr.includes('(no)') || pickStr.includes(': no');
    status = isNo ? (!bothScored ? 'won' : 'lost') : (bothScored ? 'won' : 'lost');
    scoreDisplay = `BTTS: ${bothScored ? 'Sí' : 'No'} (${hScore}-${aScore})`;
    if (status === 'lost') {
      failedTeam = hScore === 0 ? (m.home?.name || pick.homeName) : (m.away?.name || pick.awayName);
    }
  }
  // 3. Totales (Over / Under)
  else if (pickStr.includes('over') || pickStr.includes('under') || pickStr.includes('más de') || pickStr.includes('menos de') || (pick.id && pick.id.startsWith('nfl-tot-'))) {
    const lineMatch = pickStr.match(/(?:over|under|más de|menos de)\s*(\d+(?:\.\d+)?)/);
    if (!lineMatch || !Number.isInteger(Number(lineMatch[1]) * 2)) return null;
    const line = Number(lineMatch[1]);
    const total = hScore + aScore;
    const isUnder = pickStr.includes('under') || pickStr.includes('menos de');
    scoreDisplay = `Total: ${total} (${hScore}-${aScore})`;

    if (total === line) status = 'void';
    else if (isUnder) status = total < line ? 'won' : 'lost';
    else status = total > line ? 'won' : 'lost';
  }
  // 4. Hándicap / Spread / Runline (+1.5 / -1.5 / NFL Spread)
  else if (pickStr.includes('cubre línea') || pickStr.includes('hándicap') || pickStr.includes('handicap') || pickStr.includes('runline') || /[+-]\d+\.?\d*/.test(pickStr)) {
    const spreadMatch = pickStr.match(/([+-]\d+\.?\d*)/);
    if (!spreadMatch || !Number.isInteger(Number(spreadMatch[1]) * 2)) return null;
    const spreadVal = Number(spreadMatch[1]);
    const chosenScore = isHomePicked ? hScore : aScore;
    const oppScore = isHomePicked ? aScore : hScore;
    const adjScore = chosenScore + spreadVal;
    scoreDisplay = `${hScore}-${aScore} (Línea ${spreadVal > 0 ? '+' : ''}${spreadVal})`;

    if (adjScore === oppScore) {
      status = 'void';
    } else {
      status = adjScore > oppScore ? 'won' : 'lost';
      if (status === 'lost') failedTeam = isHomePicked ? (m.home?.name || pick.homeName) : (m.away?.name || pick.awayName);
    }
  }
  // 5. Doble Oportunidad (1X / X2 / o Empate)
  else if (pickStr.includes('o empate') || pickStr.includes('1x') || pickStr.includes('x2')) {
    if (isHomePicked || pickStr.includes('1x')) {
      status = hScore >= aScore ? 'won' : 'lost';
      if (status === 'lost') failedTeam = m.home?.name || pick.homeName;
    } else {
      status = aScore >= hScore ? 'won' : 'lost';
      if (status === 'lost') failedTeam = m.away?.name || pick.awayName;
    }
  }
  // Victoria directa: sin equipo o sin mercado verificable queda pendiente.
  else {
    if (parsePickMarket(pick.pick, pick.type, pick.market).kind !== 'moneyline') return null;
    if (!isHomePicked && !(aName && pickStr.includes(aName)) && !isTeamMatch(aName,pick.pick)) return null;
    if (isHomePicked) {
      status = hScore > aScore ? 'won' : 'lost';
      if (status === 'lost') failedTeam = m.home?.name || pick.homeName;
    } else {
      status = aScore > hScore ? 'won' : 'lost';
      if (status === 'lost') failedTeam = m.away?.name || pick.awayName;
    }
  }

  const netUnits = settledProfit(status, stakeUnits, oddsDec);

  const homeFull = m.home?.name || pick.homeName || 'Local';
  const awayFull = m.away?.name || pick.awayName || 'Visitante';

  return {
    id: pick.id,
    sport: pick.sport || 'Deporte',
    league: pick.league || pick.sport || 'Liga Oficial',
    type: pick.type || '🎯 SELECCIÓN OFICIAL TELEGRAM',
    game: pick.game || `${homeFull} vs ${awayFull}`,
    gameDate: pick.gameDate || m.gameDate,
    pick: pick.pick,
    prob: probabilityPct(pick.prob) == null ? null : pick.prob,
    odds: oddsDec?.toFixed(2) ?? null,
    stakeUnits,
    status,
    netUnits,
    scoreDisplay,
    resultDetails: `Marcador Oficial: ${homeFull} ${hScore} - ${aScore} ${awayFull} (${scoreDisplay})`,
    homeName: homeFull,
    awayName: awayFull,
    homeScore: hScore,
    awayScore: aScore,
    failedTeam,
    opponentTeam: failedTeam === homeFull ? awayFull : homeFull,
    argument: pick.argument || 'Selección enviada por el motor cuantitativo de Telegram.',
    lessonText: status === 'lost' && failedTeam
      ? `Fallo en ${pick.pick} (${scoreDisplay}). El modelo sobreestimó a ${failedTeam}; se aplica penalización correctiva (-6%) y ajuste de Elo.`
      : null
  };
}

/**
 * R7 (2026-11-24): fija la procedencia sharp en la oportunidad DESPUÉS de
 * que resolveOddsProvenance decida el tier final. Regla: solo un precio
 * 'market' puede llevar sharpBook/isPinnacle. Con cualquier otro tier el
 * precio NO salió del libro sharp (ESPN, línea real con precio estándar,
 * derivado o modelo), así que ambos quedan en null/false aunque el partido
 * traiga enriquecimiento sharp en otro mercado. isPinnacle es true solo
 * cuando el libro sharp es Pinnacle (por nombre, o por el flag
 * market.isPinnacle). Con otro tier ambos se fuerzan a null/false: el
 * precio registrado no salió del libro sharp, así que afirmar lo contrario
 * sería procedencia inventada (aunque el partido traiga enriquecimiento
 * sharp en otro mercado o el builder haya dejado un valor previo).
 */
export function attachSharpBookmaker(opp) {
  if (!opp) return opp;
  if (opp.oddsSource === 'market') {
    if (!opp.sharpBookmaker) {
      opp.sharpBookmaker = opp.match?.market?.sharpBookmaker || opp.match?.sharpBook || null;
    }
    if (opp.isPinnacle == null) {
      opp.isPinnacle = /pinnacle/i.test(opp.sharpBookmaker || '') || Boolean(opp.match?.market?.isPinnacle);
    }
  } else {
    opp.sharpBookmaker = null;
    opp.isPinnacle = false;
  }
  return opp;
}

/**
 * GAP 3 (2026-11-24): procedencias de precio REAL. Solo estas tres cuentan
 * como precio de mercado para generar una oportunidad: 'market' (sharp:
 * Pinnacle/Bet365), 'espn' (precio real ESPN/DraftKings, segundo nivel) y
 * 'propline' (precio real DraftKings vía PropLine para props). Cualquier otra
 * procedencia ('model', 'assumed', 'proxy', 'derived', sin dato) significa
 * que no hay precio real para ese mercado/lado/línea.
 * Es el mismo allowlist que el gate P4 de classifyOpportunity, así que
 * ninguna oportunidad que pudiera aprobarse se pierde con este filtro.
 */
export const REAL_ODDS_SOURCES = ['market', 'espn', 'propline'];
export function hasRealPrice(opp) {
  return REAL_ODDS_SOURCES.includes(opp?.oddsSource);
}

/**
 * Determina de dónde sale la cuota publicada y la reemplaza por el precio real del libro cuando existe.
 * oddsSource: 'market' (precio sharp: Pinnacle/Bet365 vía Odds API/API-Sports) | 'espn' (precio real
 *             de ESPN/DraftKings, segundo nivel etiquetado, variante B de P4) | 'derived' (derivado
 *             de un mercado real) | 'assumed' (línea real, precio estándar -110)
 *             | 'proxy' (precio de otro mercado) | 'model' (cuota inventada por el modelo → nunca se publica)
 * E2 (2026-11-16): un precio ESPN NUNCA se marca 'market'. La procedencia se decide por el
 * enriquecimiento sharp (market.sharpBookmaker / sharpValidated) y por el proveedor del
 * servicio (market/vegas.provider o bookmaker). Un precio real sin procedencia demostrable
 * se marca 'model' (fail-closed): no se afirma precio de mercado que no se puede probar.
 */
export function resolveOddsProvenance(opp) {
  const m0 = opp.match || {};
  // Tier del precio: 'market' solo con enriquecimiento sharp o proveedor sharp
  // (Pinnacle/Bet365 integrados por el builder); 'espn' con proveedor ESPN/
  // DraftKings; null si la procedencia no se puede demostrar.
  const sharpEnriched0 = Boolean(m0.sharpValidated || m0.market?.sharpBookmaker || m0.sharpBook);
  const providerName0 = m0.market?.provider || m0.vegas?.provider || m0.market?.bookmaker || '';
  const isEspnProvider0 = /draft\s?kings/i.test(providerName0) || /espn\s?bet/i.test(providerName0);
  const isSharpProvider0 = /pinnacle|bet365/i.test(providerName0);
  const tierOfPrice0 = () => {
    if (sharpEnriched0 || isSharpProvider0) return 'market';
    if (isEspnProvider0) return 'espn';
    return null;
  };
  if (opp.oddsSource) {
    // Re-derivar un 'market' pre-fijado por el builder (p. ej. fútbol 1X2 con
    // hasRealOdds, que incluye precios ESPN): si no hay enriquecimiento sharp
    // y el proveedor es ESPN, baja a 'espn'; si la procedencia es desconocida,
    // baja a 'model'. Los demás valores pre-fijados se respetan.
    if (opp.oddsSource === 'market') {
      const t = tierOfPrice0();
      if (t === 'espn') {
        opp.oddsSource = 'espn';
        opp.oddsProvider = providerName0;
      } else if (t === null) {
        opp.oddsSource = 'model';
      } else {
        opp.oddsProvider = m0.market?.sharpBookmaker || providerName0 || null;
      }
    }
    return;
  }
  if (isPlayerIndividualProp(opp)) {
    // PropLine (2026-11-20): si el partido trae un precio real de DraftKings
    // para ESTE prop (jugador + mercado + línea + lado, en match.propLineProps
    // vía propMeta del builder), la procedencia es 'propline' y la cuota es
    // la decimal real — no se veta por C3. Sin precio PropLine que coincida,
    // se mantiene el comportamiento de siempre:
    // C3 (2026-11-16): los props NO tienen precio real de mercado. Su cuota
    // la calcula el propio modelo (soccerProps: 2.20 - proyectado*0.25, piso
    // 1.65; mlbProps: 1.87 fija o estimada), así que su procedencia es
    // 'model', no 'market'. Con el veto de P4 ya no se despachan hasta que
    // exista una fuente real de precios de props.
    const propPrice = opp.propMeta ? findPropLinePrice(opp.match?.propLineProps, opp.propMeta) : null;
    if (propPrice) {
      opp.odds = propPrice.decimal.toFixed(2);
      opp.oddsSource = 'propline';
      opp.oddsProvider = 'DraftKings (PropLine)';
      return;
    }
    opp.oddsSource = 'model';
    return;
  }

  const m = opp.match || {};
  const id = String(opp.id || '');
  const sport = (opp.sport || '').toLowerCase();
  const pickLower = (opp.pick || '').toLowerCase();
  const homeLower = (m.home?.name || '').toLowerCase();
  const awayLower = (m.away?.name || '').toLowerCase();
  const isHomeSide = homeLower && pickLower.includes(homeLower) && !(awayLower && pickLower.startsWith(awayLower));
  const isTotal = /^(over|under|menos de|más de)/i.test(opp.pick || '') || /-(tot|under|over)-/.test(id);
  const isOver = /^(over|más de)/i.test(opp.pick || '');
  const real = (v) => {
    const n = parseFloat(v);
    return n > 1.01 ? n : null;
  };
  // E2: marca la procedencia de un precio real encontrado. 'market' solo con
  // enriquecimiento sharp o proveedor sharp; 'espn' con proveedor ESPN/
  // DraftKings; sin procedencia demostrable, 'model' (fail-closed).
  const markRealPrice = (found) => {
    if (!found) { opp.oddsSource = 'model'; return; }
    const t = tierOfPrice0();
    opp.oddsSource = t || 'model';
    opp.oddsProvider = t === 'espn' ? providerName0 : (t === 'market' ? (m0.market?.sharpBookmaker || providerName0 || null) : null);
  };
  const applyTwoWay = (lineIsReal, price) => {
    if (!lineIsReal) {
      opp.oddsSource = 'model';
    } else if (price) {
      opp.odds = price.toFixed(2);
      markRealPrice(true);
    } else {
      opp.oddsSource = 'assumed';
    }
  };

  if (sport === 'mlb') {
    if (id.startsWith('mlb-f5-')) {
      // La cuota de partido completo no es el precio del mercado de 5 innings
      opp.oddsSource = 'proxy';
    } else if (id.startsWith('mlb-rl-')) {
      const price = real(isHomeSide ? m.market?.homeSpreadOdds : m.market?.awaySpreadOdds);
      const line = observedNumber(isHomeSide ? m.market?.homeSpreadPoint : m.market?.awaySpreadPoint);
      markRealPrice(line === 1.5 && price && price === real(opp.odds));
    } else if (isTotal) {
      const line = observedNumber(m.vegas?.overUnder ?? m.market?.vegasOverUnder ?? m.market?.totalClose);
      const price = real(isOver ? m.vegas?.overOdds ?? m.market?.overOdds : m.vegas?.underOdds ?? m.market?.underOdds);
      markRealPrice(line > 0 && price && price === real(opp.odds));
    } else {
      markRealPrice(m.market?.hasRealOdds);
    }
    return;
  }

  if (sport === 'nfl' || sport === 'ncaaf') {
    if (id.startsWith('nfl-ml-') || id.startsWith('ncaaf-ml-')) {
      // ML DIRECTO (WORK B, 2026-11-24): sin esta rama el ML caía en el
      // camino de spreads de abajo (busca spreadHomeOdds/hasRealSpread) y
      // quedaba 'model' aunque el precio ML fuera real — el builder sería
      // código muerto (el splice Gap 3 lo descartaría antes de clasificar).
      // Espejo exacto de la rama `nba-ml-` de baloncesto: el precio es el
      // ML real del partido (Pinnacle si hubo enriquecimiento sharp,
      // DraftKings/ESPN si no; el tier lo decide markRealPrice).
      markRealPrice(real(opp.odds) && m.market?.hasRealOdds);
    } else if (isTotal) {
      const price = real(isOver ? (m.vegas?.overOdds || m.market?.overOdds) : (m.vegas?.underOdds || m.market?.underOdds));
      applyTwoWay(m.hasRealTotal, price);
    } else {
      const price = real(isHomeSide
        ? (m.vegas?.spreadHomeOdds || m.market?.homeSpreadOdds)
        : (m.vegas?.spreadAwayOdds || m.market?.awaySpreadOdds));
      applyTwoWay(m.hasRealSpread, price);
    }
    return;
  }

  if (sport === 'baloncesto' || sport === 'nba') {
    if (id.startsWith('nba-ml-')) {
      markRealPrice(real(opp.odds) && m.market?.hasRealOdds);
    } else if (isTotal) {
      applyTwoWay(m.total !== null && m.total !== undefined, real(isOver ? m.vegas?.overOdds : m.vegas?.underOdds));
    } else {
      applyTwoWay(m.spread !== null && m.spread !== undefined, real(isHomeSide ? m.vegas?.spreadHomeOdds : m.vegas?.spreadAwayOdds));
    }
    return;
  }

  markRealPrice(m.market?.hasRealOdds);
}

// Sin una distribución de reembolsos no hay EV binario para líneas
// enteras, cuartos asiáticos ni líneas ausentes en totales y hándicaps.
export function offeredEV(opp, probPct) {
  if (!hasRealPrice(opp)) return null;
  const market = parsePickMarket(opp.pick, opp.type, opp.market);
  if (['total','spread'].includes(market.kind) && Math.abs(market.line % 1) !== 0.5) return null;
  const ev = expectedValuePct(probPct, offeredPrice(opp));
  return Number.isFinite(ev) ? ev : null;
}

/**
 * E3 (2026-11-16): probabilidad sin vig del lado apostado para precios 'espn'.
 * Usa removeVig con AMBOS lados del mercado cuando existen (spread home/away,
 * over/under, ML home/away, 1X2 home/draw/away); si falta un lado, devuelve
 * NaN. El precio de un lado por sí solo no determina el margen.
 */
export function espnNoVigProb(opp) {
  if (opp.espnPrice) {
    const {market,side,line}=opp.espnPrice;
    const book=opp.match.espnBook[market];
    const three=market==='moneyline' && (book.draw || /1x2/i.test(opp.pick+' '+opp.type));
    const sides=market==='total'?['over','under']:three?['home','draw','away']:['home','away'];
    if (sides.some(s=>book[s]?.line!==(market==='spread' && s!==side ? -line : line))) return NaN;
    const prices=sides.map(s=>decimal(book[s].american));
    return removeVig(prices)?.probs[sides.indexOf(side)] * 100;
  }
  const m = opp.match || {};
  const pickLower = (opp.pick || '').toLowerCase();
  const homeLower = (m.home?.name || '').toLowerCase();
  const awayLower = (m.away?.name || '').toLowerCase();
  const isHomeSide = homeLower && pickLower.includes(homeLower) && !(awayLower && pickLower.startsWith(awayLower));
  const isTotal = /^(over|under|menos de|más de)/i.test(opp.pick || '') || /-(tot|under|over)-/.test(String(opp.id || ''));
  const isOver = /^(over|más de)/i.test(opp.pick || '');
  const num = (v) => {
    const n = parseFloat(v);
    return n > 1.01 ? n : null;
  };
  // Precios por lado: vegas (Pinnacle si hubo enriquecimiento, ESPN si no) o
  // market (ESPN vía extractEspnSharpMarket). Para picks 'espn' el precio
  // vigente es el de ESPN en ambos lados.
  const spreadHome = num(m.vegas?.spreadHomeOdds || m.market?.homeSpreadOdds);
  const spreadAway = num(m.vegas?.spreadAwayOdds || m.market?.awaySpreadOdds);
  const over = num(m.vegas?.overOdds || m.market?.overOdds);
  const under = num(m.vegas?.underOdds || m.market?.underOdds);
  const homeMl = num(m.market?.homeOdds);
  const awayMl = num(m.market?.awayOdds);
  const drawMl = num(m.market?.drawOdds);
  const isMl = /-ml-/i.test(String(opp.id || '')) || /1x2/i.test(`${opp.pick || ''} ${opp.type || ''}`);
  let prices = null;
  let sideIdx = 0;
  if (isTotal) {
    if (over && under) { prices = [over, under]; sideIdx = isOver ? 0 : 1; }
  } else if (isMl) {
    if (drawMl || /1x2|empate|draw/i.test(`${opp.pick} ${opp.type}`)) {
      if (!(homeMl && drawMl && awayMl)) return NaN;
      prices = [homeMl, drawMl, awayMl];
      sideIdx = /empate|draw/i.test(opp.pick) ? 1 : isHomeSide ? 0 : 2;
    } else if (homeMl && awayMl) {
      prices = [homeMl, awayMl];
      sideIdx = isHomeSide ? 0 : 1;
    }
  } else if (spreadHome && spreadAway) {
    prices = [spreadHome, spreadAway];
    sideIdx = isHomeSide ? 0 : 1;
  }
  if (!prices || (opp.odds != null && prices[sideIdx] !== Number(opp.odds))) return NaN;
  const nv = removeVig(prices);
  if (!nv || !Number.isFinite(nv.probs[sideIdx])) return NaN;
  return nv.probs[sideIdx] * 100;
}

/**
 * Clasifica una oportunidad cruda: aprobada o vetada (con motivo).
 * Contiene EXACTAMENTE las condiciones y el orden del filtro de aprobación
 * histórico de buildOpportunitiesAndTopSlate: moverlas aquí no cambia qué se
 * aprueba; solo permite registrar el motivo del veto (modo paper).
 * Devuelve { approved: true } o { approved: false, vetoReason, vetoDetail }.
 * Los 5 candados viven dentro de evaluateEnsembleConsensus (votos/RLM) y de
 * estas reglas; esta función no los relaja ni los endurece.
 */
export function classifyOpportunity(opp = {}) {
  const deny = (vetoReason, vetoDetail = null) => ({ approved: false, vetoReason, vetoDetail });
  if (opp.lineupVerified !== true && opp.propMeta?.market === 'player_shots_on_target') {
    return deny('lineup_unverified', 'Sin confirmación del titular por ID de ESPN');
  }
  if (opp.match?.isPostponed) return deny('postponed', 'Partido pospuesto');

  // Validación de cuota numérica mínima (piso en 1.10 para permitir cuotas de mercado reales)
  const oddsNum = offeredPrice(opp);
  if (oddsNum === null) return deny('odds_invalid', `Cuota ${opp.odds}`);

  // C3 (2026-11-16): la cuota inventada por el modelo ('model') o el precio
  // estándar -110 sin precio real ('assumed') nunca se publica como pick
  // real. El comentario original de resolveOddsProvenance lo decía, pero el
  // código solo vetaba 'proxy'.
  if (opp.oddsSource === 'model') return deny('odds_model', 'Cuota inventada por el modelo, sin precio real de mercado');
  if (opp.oddsSource === 'assumed') return deny('odds_assumed', 'Línea real sin precio: cuota -110 inventada');
  // Solo descartar si es un proxy de otro deporte no relacionado
  if (opp.oddsSource === 'proxy') return deny('odds_proxy', 'Cuota proxy de otro deporte');
  // P4 (2026-11-16, variante B lote 2): gate de cuota de mercado. Se admiten
  // tres niveles: 'market' (sharp: Pinnacle/Bet365), 'espn' (precio real de
  // ESPN/DraftKings, segundo nivel etiquetado) y 'propline' (precio real de
  // DraftKings vía PropLine para props, 2026-11-20). Cualquier otra procedencia
  // ('derived', 'model', 'assumed', etc.) tampoco se despacha. El veto C3
  // ('model') no se toca: solo cambia qué procedencias cuentan como reales.
  if (opp.oddsSource !== 'market' && opp.oddsSource !== 'espn' && opp.oddsSource !== 'propline') return deny('no_market_odds', `Cuota sin procedencia de mercado (${opp.oddsSource || 'sin dato'})`);
  // E4 (2026-11-16): frescura de cuotas ESPN. El precio debe ser del escaneo
  // actual (≤15 min). Sin fetchedAt o con más de 15 min, no se despacha.
  // PropLine (2026-11-20): mismo trato para 'propline' con la hora del
  // enriquecimiento del turno (match.propLineFetchedAt).
  if (opp.oddsSource === 'espn' || opp.oddsSource === 'propline') {
    const fetchedAtRaw = opp.oddsSource === 'propline' ? opp.match?.propLineFetchedAt : opp.match?.oddsFetchedAt;
    const fetchedAt = fetchedAtRaw ? Date.parse(fetchedAtRaw) : NaN;
    if (!Number.isFinite(fetchedAt) || fetchedAt > Date.now() || Date.now() - fetchedAt > ESPN_ODDS_MAX_AGE_MS) {
      return deny('odds_stale', `Cuota ${opp.oddsSource} sin fecha o con más de 15 min (${fetchedAtRaw || 'sin dato'})`);
    }
  }
  if (opp.match?.evidenceKind) {
    if (!(Date.parse(opp.gameDate) > Date.now())) return deny('event_started');
    if (!fresh(opp.match.oddsFetchedAt, Date.now(), ESPN_ODDS_MAX_AGE_MS)) return deny('odds_stale');
    if (['mlb','nfl','ncaaf'].includes(opp.match.evidenceKind) && /totales|total points/i.test(opp.type)
        && !opp.match.weather?.isDome && !Number.isFinite(opp.match.weather?.windMph))
      return deny('weather_missing', 'Total sin pronóstico meteorológico de la sede');
    if (opp.match.evidenceKind === 'nfl' && opp.propMeta?.market === 'player_pass_yds')
      return deny('player_stats_missing', 'Las yardas del equipo no acreditan las del QB');
  }
  // P1 (2026-11-16): gate NBA estático. Fail-closed: si el campo no viene,
  // se trata como estático y el pick no se despacha.
  if (opp.sport === 'Baloncesto' || opp.league === 'NBA') {
    if (opp.ratingsSource !== 'live') return deny('nba_static_ratings', `Ratings NBA ${opp.ratingsSource || 'sin dato'} (se exigen en vivo)`);
  }

  // P3a (2026-11-16): el piso de EV aplica a TODOS, incluidas las Bases de
  // Confianza. Antes una Base a 65% @1.25 (EV -18.75%) saltaba este filtro;
  // su certeza no compensa apostar con EV negativo.
  if (opp.evPct === null) return deny('ev_unavailable', 'No hay EV verificable para esta línea');
  if (!(opp.evPct >= MIN_EV_PCT)) return deny('ev_below_min', `EV ${opp.evPct ?? '?'}% < ${MIN_EV_PCT}%`);

  // P2 (2026-11-16): el modelo no puede discrepar del mercado más de 12 pp.
  // El campo ya se calculaba (MAX_MODEL_MARKET_GAP_PP) y ninguna línea lo leía.
  if (opp.marketOutlier) return deny('market_outlier', `Modelo ${parseFloat(opp.prob) || '?'}% vs referencia de mercado: brecha > ${MAX_MODEL_MARKET_GAP_PP} pp`);

  if (!consensusLabel(opp.consensus?.votesPassed) || opp.consensus.votesPassed < 2) {
    const detail = opp.consensus?.badgeText || opp.consensus?.vote1Reason || opp.consensus?.vote3Reason || opp.consensus?.keyPlayerOutReason || 'Menos de 2 de 3 votos del Tribunal';
    return deny('consensus_votes', String(detail).slice(0, 200));
  }
  if (opp.consensus.rlmInfo?.isTrapForPick || opp.consensus.rlmInfo?.isVetoedByMarket) {
    return deny('rlm_trap', opp.consensus.rlmInfo?.rlmType || 'Trampa institucional / flujo adverso');
  }

  // ACCIÓN 1: WHITELIST ESTRICTA DE LIGAS TIER 1 (Cero ligas exóticas en Telegram)
  if (!isTier1League(opp.league, opp.sport)) {
    return deny('league_not_tier1', `${opp.league || '?'} / ${opp.sport || '?'}`);
  }

  // ACCIÓN 3.A: VETO A FAVORITOS VISITANTES EN SPREADS COLEGIALES (NCAAF Road Favorites)
  if (opp.sport === 'NCAAF') {
    const isSpread = (opp.type || '').toUpperCase().includes('SPREAD') || (opp.type || '').toUpperCase().includes('VENTAJA SPREAD');
    const pickText = (opp.pick || '').toLowerCase();
    const awayName = (opp.match?.away?.name || '').toLowerCase();
    // Si el pick es el equipo visitante cubriendo spread con signo negativo (-) es un favorito visitante
    if (isSpread && awayName && pickText.includes(awayName) && /-\d+/.test(pickText)) {
      return deny('ncaaf_road_favorite', 'Favorito visitante en spread colegial');
    }
  }

  // Veto Cualitativo Tipster Pro: Rechaza trampas de fatiga, vestidor o clima adverso
  if (opp.tipsterAudit && opp.tipsterAudit.isApproved === false) {
    return deny('tipster_audit', opp.tipsterAudit.reason || 'Veto cualitativo Tipster Pro');
  }

  // Candado de Momio Quemado (Opción C):
  // Si la selección tiene RLM institucional pero la cuota cayó tanto que el Edge remanente
  // es inferior a +3.0% o el momio actual es menor a 1.45, se veta para evitar comprar tarde.
  if (opp.consensus.rlmInfo?.isRlmDetected && opp.consensus.rlmInfo?.rlmType === 'FAVORABLE') {
    const remainingEdge = parseFloat(opp.edgeVal) || 0;
    const currentOdds = oddsNum;
    if (remainingEdge < 3.0 || currentOdds < 1.45) return deny('burned_odds', `Edge remanente ${remainingEdge}% / cuota ${currentOdds}`);
  }

  if (probabilityPct(opp.prob) == null) return deny('prob_missing', 'Falta probabilidad válida');
  const probNum = probabilityPct(opp.prob);
  const pickStr = (opp.pick || '').toLowerCase();
  const isSpreadOrTotal = pickStr.includes('cubre') || pickStr.includes('hándicap') || pickStr.includes('handicap') || pickStr.includes('over') || pickStr.includes('under') || /[+-]\d+/.test(pickStr);

  // Filtros calibrados por mercado (elimina parálisis algorítmica sin relajar el EV positivo):
  // - Para Spreads y Totales (mercados equilibrados con momios 1.65-2.30): exige prob >= 53.0%
  // - Para Victoria Directa 1X2 / Moneyline: exige prob >= 54.0% (y prob >= 58.0% si cuota <= 1.70)
  if (isSpreadOrTotal) {
    if (probNum < 53.0) return deny('prob_below_min', `Prob ${probNum}% < 53% (spread/total)`);
  } else {
    if (probNum < 54.0) return deny('prob_below_min', `Prob ${probNum}% < 54% (ML/1X2)`);
    if (oddsNum <= 1.70 && probNum < 58.0) return deny('prob_below_min', `Prob ${probNum}% < 58% con cuota ${oddsNum}`);
  }

  // Pausa de spreads (2026-11-10): va al final, así solo veta spreads que ya
  // pasaron todo lo demás (candados, EV, prob mínima) y que habrían salido.
  // El modo paper los registra con este motivo y los califica, para decidir
  // con evidencia cuándo re-activarlos.
  if (SPREADS_PAUSED) {
    const isSpread = parsePickMarket(opp.pick, opp.type, opp.market).kind === 'spread';
    // R1 (2026-11-24, fase 1): TODOS los spreads en pausa, incluida la NBA
    // con ratings en vivo (la excepción 2026-11-16 queda revocada: el
    // forense muestra 1W-12L y el modelo actual de spreads NBA tiene n=0
    // picks cerrados, sin evidencia a favor ni en contra).
    if (isSpread) return deny('spread_paused', 'Spreads en pausa: mercado en medición (1W-12L en el ledger)');
  }

  // P3b (2026-11-16): si el Kelly fraccionado da 0, el pick no tiene ventaja
  // matemática y no se despacha. Antes se le asignaban 0.5u fijas. Va al
  // final (como spread_paused) para no enmascarar vetos más específicos:
  // solo frena picks que ya pasaron todo lo demás.
  if (kellyCapForPick(opp) <= 0) return deny('kelly_zero', 'Kelly 0: sin ventaja matemática (stake 0)');

  return { approved: true, vetoReason: null, vetoDetail: null };
}

/**
 * Núcleo compartido que evalúa oportunidades en Fútbol, MLB y NFL y selecciona el Top Slate con Consenso 3v1
 */
export function buildOpportunitiesAndTopSlate({
  soccerMatches = [],
  mlbMatches = [],
  nflMatches = [],
  ncaafMatches = [],
  nbaMatches = [],
  maxPicksToSend = 6,
  runtimePenalties = {},
  sentCache = {},
  isForce = false
}) {
  const rawOpportunities = [];

  const getPenalty = (teamName, basePenalty) => {
    const basePct = (basePenalty || 0) <= 1 ? (basePenalty || 0) * 100 : (basePenalty || 0);
    const extra = runtimePenalties[teamName] || 0;
    return Math.min(12, basePct + extra) / 100;
  };

  // ================= A. EVALUACIÓN DE FÚTBOL (TIER 1: FAVORITOS, DOBLE OPORTUNIDAD Y AMBOS ANOTAN) =================
  soccerMatches.forEach(m => {
    const learned = getLearnedAdjustmentsForMatch(m.home.name, m.away.name);
    const hPen = getPenalty(m.home.name, learned.homePenalty);
    const aPen = getPenalty(m.away.name, learned.awayPenalty);

    const probs = calculateMatchProbabilities(
      m.home.xG, m.away.xG,
      m.home.elo, m.away.elo,
      m.home.daysRest, m.away.daysRest,
      hPen, aPen,
      6,
      false,
      -0.13,
      m.league
    );

    const hWin = parseFloat(probs.homeWin);
    const drWin = parseFloat(probs.draw);
    const bttsYes = parseFloat(probs.bttsYes);
    const hXgNum = parseFloat(m.home.xG) || 1.35;
    const aXgNum = parseFloat(m.away.xG) || 1.05;

    const mc = simulateSoccerMatch(m.home.xG, m.away.xG);
    const calHWin = Math.max(5, mc.calibratedHomeWin - (runtimePenalties[m.home.name] || 0));
    const calAWin = Math.max(5, mc.calibratedAwayWin - (runtimePenalties[m.away.name] || 0));
    const calBtts = Math.max(35, (mc.calibratedBtts + bttsYes) / 2);

    const homeOddsDec = parseFloat(m.market?.homeOdds) || parseFloat(getFairOddsDecimal(calHWin));
    const awayOddsDec = parseFloat(m.market?.awayOdds) || parseFloat(getFairOddsDecimal(calAWin));
    const hasRealOdds = m.market?.hasRealOdds === true;

    const vegasImpliedHome = hasRealOdds ? (1 / homeOddsDec) * 100 : calHWin;
    const vegasImpliedAway = hasRealOdds ? (1 / awayOddsDec) * 100 : calAWin;

    const homeEV = calHWin - vegasImpliedHome;
    const awayEV = calAWin - vegasImpliedAway;

    // Doble Oportunidad: no existe feed directo; se deriva del 1X2 real del libro sharp con su mismo margen
    const drawOddsDec = parseFloat(m.market?.drawOdds);
    const getDcMarket = (side) => (hasRealOdds && drawOddsDec > 1)
      ? deriveDoubleChanceMarket(homeOddsDec, drawOddsDec, awayOddsDec, side)
      : null;
    const oneXTwoNoVig = (hasRealOdds && drawOddsDec > 1) ? removeVig([homeOddsDec, drawOddsDec, awayOddsDec]) : null;
    const oneXTwoSource = hasRealOdds ? 'market' : 'model';

    // 1. Smart Money / Steam Move (Únicamente en cuotas competitivas <= 2.55)
    if (m.market?.isSteamMove && parseFloat(m.market.current || 3.0) <= 2.55) {
      const teamFavored = m.market.steamTeam || m.home.name;
      const isSteamHome = isTeamMatch(teamFavored, m.home.name);
      const dcProb = isSteamHome ? probs.doubleChance.dc1X : probs.doubleChance.dcX2;
      const steamDcMarket = getDcMarket(isSteamHome ? '1X' : 'X2');
      const dcOdds = steamDcMarket ? steamDcMarket.odds.toFixed(2) : (isSteamHome ? probs.doubleChance.odds1X : probs.doubleChance.oddsX2);
      const dropPct = m.market.steamDropPct || '5.0';

      if (parseFloat(dcProb) >= 68) {
        rawOpportunities.push({
          id: `steam-${m.id}`,
          sport: 'Fútbol',
          league: m.league,
          game: `${m.home.name} vs ${m.away.name}`,
          gameDate: m.gameDate,
          type: `⚠️ SMART MONEY (STEAM -${dropPct}%)`,
          pick: `${teamFavored} o Empate (${isSteamHome ? '1X' : 'X2'})`,
          prob: `${dcProb}%`,
          odds: dcOdds,
          oddsSource: steamDcMarket ? 'derived' : 'model',
          marketNoVigProb: steamDcMarket?.marketProbPct,
          edgeVal: Math.min(14.0, parseFloat(dropPct) * 1.3),
          edgeStr: `Caída institucional: ${m.market.open} -> ${m.market.current} (-${dropPct}%)`,
          argument: m.market.steamDetails || `Fuerte flujo de dinero profesional en ${teamFavored}. Protegido con Doble Oportunidad (${dcProb}%).`,
          mcStats: { stability: mc.stabilityScore, risk: mc.riskLevel, iterations: 10000 },
          match: m,
          probs: probs
        });
      }
    }

    // 2. Favoritos con Valor (+EV) o Dominio Élite (CANDADO ANTI-UNDERDOG: Prohibido 1X2 directo en cuotas > 2.05)
    if (hasRealOdds && homeEV >= 4.5 && calHWin >= 52 && homeOddsDec <= 2.05 && mc.riskLevel !== 'Alto') {
      rawOpportunities.push({
        id: `ev-home-${m.id}`,
        sport: 'Fútbol',
        league: m.league,
        game: `${m.home.name} vs ${m.away.name}`,
        gameDate: m.gameDate,
        type: '💰 FAVORITO CON VALOR (EV+)',
        pick: `Victoria ${m.home.name} (1X2)`,
        prob: `${calHWin.toFixed(0)}%`,
        odds: homeOddsDec.toFixed(2),
        oddsSource: oneXTwoSource,
        marketNoVigProb: oneXTwoNoVig ? oneXTwoNoVig.probs[0] * 100 : undefined,
        edgeVal: homeEV,
        edgeStr: `+${homeEV.toFixed(1)}% EV vs Vegas`,
        argument: `Favorito local respaldado por Monte Carlo (${calHWin.toFixed(0)}%) en cuota segura (${homeOddsDec.toFixed(2)} <= 2.05) y ventaja de xG (${m.home.xG} vs ${m.away.xG}).`,
        mcStats: { stability: mc.stabilityScore, risk: mc.riskLevel, iterations: 10000 },
        match: m,
        probs: probs
      });
    } else if (hasRealOdds && awayEV >= 4.5 && calAWin >= 52 && awayOddsDec <= 2.05 && mc.riskLevel !== 'Alto') {
      rawOpportunities.push({
        id: `ev-away-${m.id}`,
        sport: 'Fútbol',
        league: m.league,
        game: `${m.home.name} vs ${m.away.name}`,
        gameDate: m.gameDate,
        type: '💰 FAVORITO VISITANTE CON VALOR (EV+)',
        pick: `Victoria ${m.away.name} (1X2)`,
        prob: `${calAWin.toFixed(0)}%`,
        odds: awayOddsDec.toFixed(2),
        oddsSource: oneXTwoSource,
        marketNoVigProb: oneXTwoNoVig ? oneXTwoNoVig.probs[2] * 100 : undefined,
        edgeVal: awayEV,
        edgeStr: `+${awayEV.toFixed(1)}% EV vs Vegas`,
        argument: `Favorito visitante con ${calAWin.toFixed(0)}% real en cuota protegida (${awayOddsDec.toFixed(2)} <= 2.05) y ventaja de +${awayEV.toFixed(1)}% sobre Las Vegas.`,
        mcStats: { stability: mc.stabilityScore, risk: mc.riskLevel, iterations: 10000 },
        match: m,
        probs: probs
      });
    } else if (
      calHWin >= 58 &&
      homeOddsDec >= 1.25 &&
      homeOddsDec <= 2.05 &&
      (calHWin >= 65 || (calHWin - ((1 / homeOddsDec) * 100)) >= 1.5) &&
      mc.riskLevel !== 'Alto'
    ) {
      const realHomeMathEdge = calHWin - ((1 / homeOddsDec) * 100);
      const isBaseConfianza = calHWin >= 65;
      rawOpportunities.push({
        id: `dom-home-${m.id}`,
        sport: 'Fútbol',
        league: m.league,
        game: `${m.home.name} vs ${m.away.name}`,
        gameDate: m.gameDate,
        type: isBaseConfianza ? '⭐ BASE DE CONFIANZA (FAVORITO SÓLIDO)' : '💎 DOMINIO LOCAL ÉLITE',
        pick: `Victoria ${m.home.name} (1X2)`,
        prob: `${calHWin.toFixed(0)}%`,
        odds: homeOddsDec.toFixed(2),
        oddsSource: oneXTwoSource,
        marketNoVigProb: oneXTwoNoVig ? oneXTwoNoVig.probs[0] * 100 : undefined,
        edgeVal: Math.max(1.0, realHomeMathEdge),
        edgeStr: isBaseConfianza ? `Certeza: ${calHWin.toFixed(0)}% | Cuota: ${homeOddsDec.toFixed(2)}` : `Edge: +${realHomeMathEdge.toFixed(1)}% | Cuota: ${homeOddsDec.toFixed(2)}`,
        argument: isBaseConfianza
          ? `Favorito de alta confianza con ${calHWin.toFixed(0)}% de probabilidad proyectada, superioridad de xG (${m.home.xG} vs ${m.away.xG}) y cuota rentable (${homeOddsDec.toFixed(2)}).`
          : `Dominio táctico neto con ${m.home.xG} xG frente a ${m.away.xG} rival, Elo superior (${m.home.elo} vs ${m.away.elo}) y ventaja matemática real de +${realHomeMathEdge.toFixed(1)}%.`,
        mcStats: { stability: mc.stabilityScore, risk: mc.riskLevel, iterations: 10000 },
        match: m,
        probs: probs
      });
    } else if (
      calAWin >= 65 &&
      awayOddsDec >= 1.25 &&
      awayOddsDec <= 2.05 &&
      mc.riskLevel !== 'Alto'
    ) {
      const realAwayMathEdge = calAWin - ((1 / awayOddsDec) * 100);
      rawOpportunities.push({
        id: `dom-away-${m.id}`,
        sport: 'Fútbol',
        league: m.league,
        game: `${m.home.name} vs ${m.away.name}`,
        gameDate: m.gameDate,
        type: '⭐ BASE DE CONFIANZA (FAVORITO VISITANTE)',
        pick: `Victoria ${m.away.name} (1X2)`,
        prob: `${calAWin.toFixed(0)}%`,
        odds: awayOddsDec.toFixed(2),
        oddsSource: oneXTwoSource,
        marketNoVigProb: oneXTwoNoVig ? oneXTwoNoVig.probs[2] * 100 : undefined,
        edgeVal: Math.max(1.0, realAwayMathEdge),
        edgeStr: `Certeza: ${calAWin.toFixed(0)}% | Cuota: ${awayOddsDec.toFixed(2)}`,
        argument: `Favorito visitante con alta probabilidad (${calAWin.toFixed(0)}%), superioridad de xG (${m.away.xG} vs ${m.home.xG}) y cuota de ${awayOddsDec.toFixed(2)}.`,
        mcStats: { stability: mc.stabilityScore, risk: mc.riskLevel, iterations: 10000 },
        match: m,
        probs: probs
      });
    }

    // 3. Conversión de Underdog Competitivo (2.06 a 2.65) o Riesgo de Empate a HÁNDICAP PROTEGIDO (Doble Oportunidad 1X / X2)
    const isCompetitiveHomeDog = homeOddsDec > 2.05 && homeOddsDec <= 2.65 && calHWin >= 42 && hXgNum >= 1.25;
    const isCompetitiveAwayDog = awayOddsDec > 2.05 && awayOddsDec <= 2.65 && calAWin >= 40 && aXgNum >= 1.20;
    const isHighDrawMatch = drWin >= 26 && (calHWin >= 42 || calAWin >= 42);

    if (isCompetitiveHomeDog || isCompetitiveAwayDog || isHighDrawMatch) {
      const isHome = isCompetitiveHomeDog ? true : (isCompetitiveAwayDog ? false : (calHWin >= calAWin));
      const baseTeamOdds = isHome ? homeOddsDec : awayOddsDec;
      if (baseTeamOdds <= 2.65) {
        const chosenTeam = isHome ? m.home.name : m.away.name;
        const dcProb = isHome ? probs.doubleChance.dc1X : probs.doubleChance.dcX2;
        const dcMarket = getDcMarket(isHome ? '1X' : 'X2');
        const dcOdds = dcMarket ? dcMarket.odds.toFixed(2) : (isHome ? probs.doubleChance.odds1X : probs.doubleChance.oddsX2);

        const dcOddsNum = parseFloat(dcOdds) || 1.40;
        const dcImplied = (1 / dcOddsNum) * 100;
        const dcEdge = parseFloat(dcProb) - dcImplied;

        if (parseFloat(dcProb) >= 70 && dcOddsNum >= 1.36 && dcOddsNum <= 2.30 && dcEdge >= 2.5) {
          rawOpportunities.push({
            id: `dc-${m.id}`,
            sport: 'Fútbol',
            league: m.league,
            game: `${m.home.name} vs ${m.away.name}`,
            gameDate: m.gameDate,
            type: '🛡️ HÁNDICAP PROTEGIDO (DOBLE OPORTUNIDAD)',
            pick: `${chosenTeam} o Empate (${isHome ? '1X' : 'X2'})`,
            prob: `${dcProb}%`,
            odds: dcOdds,
            oddsSource: dcMarket ? 'derived' : 'model',
            marketNoVigProb: dcMarket?.marketProbPct,
            edgeVal: dcEdge,
            edgeStr: `Cobro Blindado: ${dcProb}% (Cubre Empate)`,
            argument: baseTeamOdds > 2.05
              ? `Candado Anti-Underdog activo: En lugar de arriesgar Moneyline (${baseTeamOdds.toFixed(2)}), se protege a ${chosenTeam} con Doble Oportunidad (${dcProb}% de éxito).`
              : `Riesgo de empate detectado (${drWin}%). Se activa Doble Oportunidad (${isHome ? '1X' : 'X2'}) para blindar el cobro.`,
            mcStats: { stability: mc.stabilityScore, risk: mc.riskLevel, iterations: 10000 },
            match: m,
            probs: probs
          });
        }
      }
    }

    // 4. NUEVO EN TIER 1: AMBOS EQUIPOS ANOTAN (BTTS - SÍ)
    // Se activa cuando AMBOS equipos generan alto volumen ofensivo (xG >= 1.25 local y >= 1.15 visita) y alto caudal de tiros a puerta
    const homeSoT = parseFloat(m.home.keyPlayer?.shotsOnTargetAvg) || hXgNum;
    const awaySoT = parseFloat(m.away.keyPlayer?.shotsOnTargetAvg) || (aXgNum * 0.85);
    const combinedSoT = homeSoT + awaySoT;

    if (hXgNum >= 1.25 && aXgNum >= 1.15 && calBtts >= 61.0 && combinedSoT >= 2.1 && mc.bttsRisk !== 'Alto') {
      const hasRealBttsOdds = parseFloat(m.market?.bttsOdds) > 1;
      const bttsOdds = hasRealBttsOdds ? m.market.bttsOdds : getFairOddsDecimal(Math.min(62.5, calBtts * 0.90));
      const bttsImplied = (1 / parseFloat(bttsOdds)) * 100;
      const bttsEdge = calBtts - bttsImplied;

      rawOpportunities.push({
        id: `btts-${m.id}`,
        sport: 'Fútbol',
        league: m.league,
        game: `${m.home.name} vs ${m.away.name}`,
        gameDate: m.gameDate,
        type: '⚽ AMBOS EQUIPOS ANOTAN (TIER 1 ÉLITE)',
        pick: 'Ambos Equipos Anotan: Sí (BTTS)',
        prob: `${calBtts.toFixed(0)}%`,
        odds: bttsOdds,
        oddsSource: hasRealBttsOdds ? 'market' : 'model',
        edgeVal: bttsEdge,
        edgeStr: `BTTS Sí: ${calBtts.toFixed(0)}% | xG: ${m.home.xG} + ${m.away.xG}`,
        argument: `Duelo abierto con ataque bilateral constante (${m.home.xG} xG local y ${m.away.xG} xG visitante) y alto volumen de remates al arco. Cobra sin importar quién gane o si empatan con goles.`,
        mcStats: { stability: mc.bttsStability, risk: mc.bttsRisk, iterations: 10000 },
        match: m,
        probs: probs
      });
    }

    // 5. EVALUACIÓN DE TOTALES (OVER / UNDER) EN FÚTBOL TIER 1 — LÍNEA DEL MERCADO
    // Antes solo se evaluaba la línea 2.5 y solo se usaba cuota real si la línea
    // era exactamente 2.5. Ahora se evalúa la línea que realmente ofrece el
    // mercado y la probabilidad del modelo para ESA línea (1.5/2.5/3.5 ya
    // existían en Poisson y Monte Carlo; 4.5/5.5/6.5 se agregan en Fase 2 —
    // aditivo, sin cambiar ninguna probabilidad existente). La cuota viene de
    // la misma fuente que la línea: Pinnacle (m.vegas, sharp) primero,
    // ESPN/DraftKings (m.market) de respaldo. Si la línea no es una línea
    // soportada (p. ej. 2.75 asiática), no se usa cuota real (fail-closed).
    const SUPPORTED_TOTAL_LINES = [1.5, 2.5, 3.5, 4.5, 5.5, 6.5];
    const sharpLine = parseFloat(m.vegas?.overUnder);
    const espnLine = parseFloat(m.market?.totalClose);
    const marketLineRaw = Number.isFinite(sharpLine) ? sharpLine : espnLine;
    const lineIsSupported = SUPPORTED_TOTAL_LINES.includes(marketLineRaw);
    const marketLine = lineIsSupported ? marketLineRaw : 2.5;
    const useSharpLine = Number.isFinite(sharpLine);
    const realOver = lineIsSupported ? (useSharpLine ? parseFloat(m.vegas?.overOdds) : parseFloat(m.market?.overOdds)) : NaN;
    const realUnder = lineIsSupported ? (useSharpLine ? parseFloat(m.vegas?.underOdds) : parseFloat(m.market?.underOdds)) : NaN;
    const lineKey = String(marketLine).replace('.', '');
    const calOver = parseFloat(probs[`over${lineKey}`] ?? probs.over25 ?? 50);
    const calUnder = parseFloat(probs[`under${lineKey}`] ?? probs.under25 ?? 50);
    const overOddsDec = observedOdds(realOver);
    const underOddsDec = observedOdds(realUnder);
    const totalsOddsSource = (realOver > 1 && realUnder > 1) ? 'market' : 'model';
    const totalsNoVig = totalsOddsSource === 'market' ? removeVig([overOddsDec, underOddsDec]) : null;
    // Umbrales de xG escalados con la línea (en 2.5 quedan igual que antes:
    // UNDER <= 2.25, OVER >= 2.85).
    const underXgCap = marketLine - 0.25;
    const overXgFloor = marketLine + 0.35;

    // A) UNDER (línea del mercado): Ritmo defensivo / bajo xG combinado con probabilidad >= 60%
    if (calUnder >= 60.0 && (hXgNum + aXgNum) <= underXgCap && underOddsDec >= 1.60 && underOddsDec <= 2.20 && mc.riskLevel !== 'Alto') {
      const impliedUnder = (1 / underOddsDec) * 100;
      const underEdge = calUnder - impliedUnder;
      if (underEdge >= 3.0) {
        rawOpportunities.push({
          id: `tot-u-${m.id}`,
          sport: 'Fútbol',
          league: m.league,
          game: `${m.home.name} vs ${m.away.name}`,
          gameDate: m.gameDate,
          type: '💨 TOTALES FÚTBOL (VALOR UNDER)',
          pick: `UNDER ${marketLine} Goles`,
          prob: `${calUnder.toFixed(0)}%`,
          odds: underOddsDec.toFixed(2),
          oddsSource: totalsOddsSource,
          marketNoVigProb: totalsNoVig ? totalsNoVig.probs[1] * 100 : undefined,
          edgeVal: underEdge,
          edgeStr: `Under ${marketLine}: ${calUnder.toFixed(0)}% | Edge: +${underEdge.toFixed(1)}%`,
          argument: `Duelo de bajo ritmo y defensas cerradas (xG combinado de ${(hXgNum + aXgNum).toFixed(2)} goles). Simulación Monte Carlo y Poisson proyectan partido táctico con menos de ${marketLine + 0.5} anotaciones.`,
          mcStats: { stability: mc.stabilityScore, risk: mc.riskLevel, iterations: 10000 },
          match: m,
          probs: probs
        });
      }
    } else if (calOver >= 60.0 && (hXgNum + aXgNum) >= overXgFloor && overOddsDec >= 1.60 && overOddsDec <= 2.20 && mc.riskLevel !== 'Alto') {
      // B) OVER (línea del mercado): Ataques de alto volumen (Candado 2 anti-derbi se evalúa en ensembleConsensus)
      const impliedOver = (1 / overOddsDec) * 100;
      const overEdge = calOver - impliedOver;
      if (overEdge >= 3.0) {
        rawOpportunities.push({
          id: `tot-o-${m.id}`,
          sport: 'Fútbol',
          league: m.league,
          game: `${m.home.name} vs ${m.away.name}`,
          gameDate: m.gameDate,
          type: '🔥 TOTALES FÚTBOL (VALOR OVER)',
          pick: `OVER ${marketLine} Goles`,
          prob: `${calOver.toFixed(0)}%`,
          odds: overOddsDec.toFixed(2),
          oddsSource: totalsOddsSource,
          marketNoVigProb: totalsNoVig ? totalsNoVig.probs[0] * 100 : undefined,
          edgeVal: overEdge,
          edgeStr: `Over ${marketLine}: ${calOver.toFixed(0)}% | Edge: +${overEdge.toFixed(1)}%`,
          argument: `Generación ofensiva bilateral masiva (${(hXgNum + aXgNum).toFixed(2)} xG combinados). Proyección matemática supera la cuota de Las Vegas con +${overEdge.toFixed(1)}% de ventaja.`,
          mcStats: { stability: mc.stabilityScore, risk: mc.riskLevel, iterations: 10000 },
          match: m,
          probs: probs
        });
      }
    }

    // 6. EVALUACIÓN DE HÁNDICAP ASIÁTICO PARA FAVORITOS PESADOS (CUOTA 1X2 <= 1.48)
    // — LÍNEA DEL MERCADO (mirror del fix de totales, bd1e617)
    // Permite monetizar equipos dominantes a cuotas rentables (1.65 a 2.30).
    // Antes solo se evaluaba -1.5 y solo se usaba cuota real si la línea
    // publicada era exactamente -1.5. Ahora se evalúa la línea que realmente
    // ofrece el mercado (-1.5/-2.5, o +1.5/+2.5 del local cuando el favorito
    // es visitante) y la probabilidad del modelo para ESA línea
    // (homeMinus25/awayMinus25 ya existen en Poisson; Monte Carlo solo da
    // -1.5, así que -2.5 usa solo Poisson — sin respaldo a la prob de -1.5).
    // La cuota viene de la misma fuente que la línea: Pinnacle (m.vegas,
    // sharp) primero, ESPN/DraftKings (m.market, spreadHomeClose) de
    // respaldo. Si la línea no es una línea soportada (p. ej. -1.75
    // asiática), no se usa cuota real (fail-closed): se evalúa -1.5 con
    // cuota del modelo, que se veta como antes.
    const SUPPORTED_AH_LINES = [-2.5, -1.5, 1.5, 2.5];
    const sharpAhLine = parseFloat(m.vegas?.spread);
    const espnAhLine = parseFloat(m.market?.spreadHomeClose);
    const marketAhLineRaw = Number.isFinite(sharpAhLine) ? sharpAhLine : espnAhLine;
    const ahLineIsSupported = SUPPORTED_AH_LINES.includes(marketAhLineRaw);
    const useSharpAhLine = Number.isFinite(sharpAhLine);
    // Línea del favorito por lado (negativa = ese lado cubre). Sin línea
    // soportada se evalúa -1.5 con cuota del modelo (como antes).
    const ahHomeLine = ahLineIsSupported && marketAhLineRaw < 0 ? marketAhLineRaw : -1.5;
    const ahAwayLine = ahLineIsSupported && marketAhLineRaw > 0 ? -marketAhLineRaw : -1.5;
    const probHomeAh = ahHomeLine === -2.5
      ? parseFloat(probs.spreads?.homeMinus25 || 0)
      : parseFloat(probs.spreads?.homeMinus15 || mc.homeMinus15Prob || 0);
    const probAwayAh = ahAwayLine === -2.5
      ? parseFloat(probs.spreads?.awayMinus25 || 0)
      : parseFloat(probs.spreads?.awayMinus15 || mc.awayMinus15Prob || 0);
    // Cuota real de la misma fuente que la línea (Pinnacle primero, ESPN de
    // respaldo); sin línea soportada no hay precio real (fail-closed).
    const realHomeAh = ahLineIsSupported && marketAhLineRaw < 0
      ? (useSharpAhLine ? parseFloat(m.vegas?.spreadHomeOdds || m.market?.homeSpreadOdds) : parseFloat(m.market?.homeSpreadOdds))
      : NaN;
    const realAwayAh = ahLineIsSupported && marketAhLineRaw > 0
      ? (useSharpAhLine ? parseFloat(m.vegas?.spreadAwayOdds || m.market?.awaySpreadOdds) : parseFloat(m.market?.awaySpreadOdds))
      : NaN;

    // A) Favorito Local (gana por 2 o más goles en -1.5, por 3 o más en -2.5)
    if (homeOddsDec <= 1.48 && probHomeAh >= 50.0 && mc.riskLevel !== 'Alto') {
      const spreadOddsDec = realHomeAh > 1 ? realHomeAh : parseFloat(getFairOddsDecimal(probHomeAh * 0.94));
      const impliedSpread = (1 / spreadOddsDec) * 100;
      const spreadEdge = probHomeAh - impliedSpread;
      if (spreadOddsDec >= 1.60 && spreadOddsDec <= 2.35 && spreadEdge >= 2.5) {
        rawOpportunities.push({
          id: `ah-home-${m.id}`,
          sport: 'Fútbol',
          league: m.league,
          game: `${m.home.name} vs ${m.away.name}`,
          gameDate: m.gameDate,
          type: `⚡ HÁNDICAP ASIÁTICO (${ahHomeLine})`,
          pick: `${m.home.name} ${ahHomeLine} (Gana por ${ahHomeLine === -2.5 ? '3+' : '2+'} goles)`,
          prob: `${probHomeAh.toFixed(0)}%`,
          odds: spreadOddsDec.toFixed(2),
          oddsSource: realHomeAh > 1 ? 'market' : 'model',
          edgeVal: spreadEdge,
          edgeStr: `Cover ${ahHomeLine}: ${probHomeAh.toFixed(0)}% | Edge: +${spreadEdge.toFixed(1)}%`,
          argument: `Favorito pesado con cuota 1X2 impagable (${homeOddsDec.toFixed(2)}). Se monetiza con Hándicap Asiático (${ahHomeLine}) respaldado por Poisson (${probHomeAh.toFixed(0)}% de margen por ${ahHomeLine === -2.5 ? '3' : '2'} o más goles) y superioridad de xG (${m.home.xG} vs ${m.away.xG}).`,
          mcStats: { stability: mc.stabilityScore, risk: mc.riskLevel, iterations: 10000 },
          match: m,
          probs: probs
        });
      }
    } else if (awayOddsDec <= 1.48 && probAwayAh >= 50.0 && mc.riskLevel !== 'Alto') {
      // B) Favorito Visitante (gana por 2 o más goles en -1.5, por 3 o más en -2.5)
      const awaySpreadOddsDec = realAwayAh > 1 ? realAwayAh : parseFloat(getFairOddsDecimal(probAwayAh * 0.94));
      const impliedAwaySpread = (1 / awaySpreadOddsDec) * 100;
      const awaySpreadEdge = probAwayAh - impliedAwaySpread;
      if (awaySpreadOddsDec >= 1.60 && awaySpreadOddsDec <= 2.35 && awaySpreadEdge >= 2.5) {
        rawOpportunities.push({
          id: `ah-away-${m.id}`,
          sport: 'Fútbol',
          league: m.league,
          game: `${m.home.name} vs ${m.away.name}`,
          gameDate: m.gameDate,
          type: `⚡ HÁNDICAP ASIÁTICO (${ahAwayLine})`,
          pick: `${m.away.name} ${ahAwayLine} (Gana por ${ahAwayLine === -2.5 ? '3+' : '2+'} goles)`,
          prob: `${probAwayAh.toFixed(0)}%`,
          odds: awaySpreadOddsDec.toFixed(2),
          oddsSource: realAwayAh > 1 ? 'market' : 'model',
          edgeVal: awaySpreadEdge,
          edgeStr: `Cover ${ahAwayLine}: ${probAwayAh.toFixed(0)}% | Edge: +${awaySpreadEdge.toFixed(1)}%`,
          argument: `Favorito visitante dominante monetizado con Hándicap Asiático (${ahAwayLine}) respaldado por Poisson (${probAwayAh.toFixed(0)}% por ${ahAwayLine === -2.5 ? '3' : '2'} o más goles) y ventaja de xG (${m.away.xG} vs ${m.home.xG}).`,
          mcStats: { stability: mc.stabilityScore, risk: mc.riskLevel, iterations: 10000 },
          match: m,
          probs: probs
        });
      }
    }
  });

  // ================= A.2 EVALUACIÓN DE PLAYER PROPS (FÚTBOL) =================
  const soccerProps = generateDailySoccerProps(soccerMatches, { requireConfirmedLineup: true });
  soccerProps.forEach(prop => {
    const propOdds = parseFloat(prop.marketOdds) || 0;
    if (prop.isSharp && propOdds >= 1.65) {
      const parentMatch = soccerMatches.find(m => m.id === prop.matchId);
      const leagueName = prop.league || parentMatch?.league || 'Fútbol';
      rawOpportunities.push({
        id: `prop-soc-${prop.matchId}-${prop.playerName.replace(/\s+/g, '')}`,
        sport: 'Fútbol',
        league: leagueName,
        game: prop.team + ' vs ' + prop.opponent,
        gameDate: prop.gameDate,
        type: '⚽ PLAYER PROP (TIROS A PUERTA)',
        isProp: true,
        lineupVerified: prop.lineupVerified === true,
        pick: prop.fullPick,
        prob: `${prop.prob}%`,
        odds: prop.marketOdds,
        edgeVal: prop.edge,
        edgeStr: `Edge: +${prop.edge}% | Proyección: ${prop.projectedSot} Tiros`,
        argument: prop.reason,
        mcStats: null,
        match: parentMatch,
        // PropLine (2026-11-20): metadato para buscar el precio real DraftKings
        // (jugador + mercado + línea + lado); sin precio, la procedencia queda
        // 'model' y el prop se veta como antes.
        propMeta: { player: prop.playerName, market: 'player_shots_on_target', line: prop.line, side: 'over' },
        probs: {}
      });
    }
  });

  // ================= B. EVALUACIÓN DE MLB (F5 FAVORITOS Y RUNLINE PROTEGIDO +1.5) =================
  mlbMatches.forEach(m => {
    const homePitcherWhip = observedNumber(m.home.pitcher?.whip);
    const awayPitcherWhip = observedNumber(m.away.pitcher?.whip);
    if (![m.home, m.away].every(t => t.ops > 0 && t.pitcher?.whip > 0 && t.bullpenWhip > 0)) return;

    const learned = getLearnedAdjustmentsForMatch(m.home.name, m.away.name);
    const hPen = getPenalty(m.home.name, learned.homePenalty);
    const aPen = getPenalty(m.away.name, learned.awayPenalty);

    const [hWins, hLosses] = (m.home.record || '0-0').split('-').map(Number);
    const [aWins, aLosses] = (m.away.record || '0-0').split('-').map(Number);
    const homeGamesCount = (hWins || 0) + (hLosses || 0);
    const awayGamesCount = (aWins || 0) + (aLosses || 0);

    const sabers = calculateMlbProbabilities(
      m.home.ops, awayPitcherWhip,
      m.away.ops, homePitcherWhip,
      m.home.elo || 1500, m.away.elo || 1500,
      m.home.daysRest, m.away.daysRest,
      hPen, aPen,
      m.home.name,
      m.away.bullpenWhip, m.home.bullpenWhip,
      hWins, homeGamesCount,
      aWins, awayGamesCount
    );

    const mcMlb = simulateMlbMatch(
      homePitcherWhip, awayPitcherWhip,
      m.home.ops, m.away.ops,
      10000,
      m.home.elo || 1500, m.away.elo || 1500
    );

    const f5Home = Math.max(20, parseFloat(sabers.f5?.homeMl || '50.0') - (runtimePenalties[m.home.name] || 0));
    const f5Away = Math.max(20, parseFloat(sabers.f5?.awayMl || '50.0') - (runtimePenalties[m.away.name] || 0));
    const homeMlOdds = observedOdds(m.market?.homeOdds);
    const awayMlOdds = observedOdds(m.market?.awayOdds);
    const hasRealMlbOdds = m.market?.hasRealOdds === true;

    // 1. Mercado F5 (Solo para el favorito o abridor dominante con cuota de equipo <= 2.05)
    if (f5Home >= 59 || f5Away >= 59) {
      const isHome = f5Home >= f5Away;
      const chosenTeam = isHome ? m.home.name : m.away.name;
      const chosenWhip = isHome ? homePitcherWhip : awayPitcherWhip;
      const teamOddsDec = isHome ? homeMlOdds : awayMlOdds;
      const winProb = isHome ? f5Home : f5Away;

      if (teamOddsDec && teamOddsDec <= 2.05 && chosenWhip <= 1.28 && mcMlb.bullpenRisk !== 'Alto') {
        const marketOdds = teamOddsDec.toFixed(2);
        const impliedProb = (1 / parseFloat(marketOdds)) * 100;
        const mlbEdge = Number(Math.max(4.5, winProb - impliedProb).toFixed(1));

        rawOpportunities.push({
          id: `mlb-f5-${m.id}`,
          sport: 'MLB',
          league: 'Major League Baseball',
          game: `${m.home.name} vs ${m.away.name}`,
          gameDate: m.gameDate,
          type: '⚾ VENTAJA PRIMEROS 5 INNINGS (F5)',
          pick: `${chosenTeam} Gana F5`,
          prob: `${winProb.toFixed(0)}%`,
          odds: marketOdds,
          edgeVal: mlbEdge,
          edgeStr: `+${mlbEdge}% EV vs Línea | WHIP ${chosenWhip.toFixed(2)}`,
          argument: `Superioridad en pitcheo abridor (WHIP ${chosenWhip.toFixed(2)}) y Elo aislando el bullpen. Estabilidad Monte Carlo F5: ${mcMlb.f5Stability}%.`,
          mcStats: { stability: mcMlb.f5Stability, risk: mcMlb.bullpenRisk, iterations: 10000 },
          match: m,
          probs: sabers
        });
      }
    }

    // 2. Underdog Competitivo (Cuota 2.06 a 2.55 con buen abridor WHIP <= 1.26) -> HÁNDICAP PROTEGIDO +1.5 CARRERAS (Runline)
    const expRunDiff = Math.abs(parseFloat(sabers.homeExpectedRuns) - parseFloat(sabers.awayExpectedRuns));
    const isHomeCompDog = hasRealMlbOdds && homeMlOdds > 2.05 && homeMlOdds <= 2.55 && homePitcherWhip <= 1.26 && expRunDiff <= 0.85;
    const isAwayCompDog = hasRealMlbOdds && awayMlOdds > 2.05 && awayMlOdds <= 2.55 && awayPitcherWhip <= 1.26 && expRunDiff <= 0.85;

    if (isHomeCompDog || isAwayCompDog) {
      const isHomeDog = isHomeCompDog;
      const dogTeam = isHomeDog ? m.home.name : m.away.name;
      const dogWhip = isHomeDog ? homePitcherWhip : awayPitcherWhip;
      const rlProb = isHomeDog
        ? Math.max(parseFloat(sabers.runline?.homePlus15 || 62), mcMlb.homePlus15Prob)
        : Math.max(parseFloat(sabers.runline?.awayPlus15 || 62), mcMlb.awayPlus15Prob);
      const rlOdds = isHomeDog
        ? observedOdds(m.market?.homeSpreadOdds)
        : observedOdds(m.market?.awaySpreadOdds);

      if (rlOdds && rlProb >= 64.0) {
        const rlImplied = (1 / parseFloat(rlOdds)) * 100;
        const rlEdge = Math.max(5.5, rlProb - rlImplied);
        rawOpportunities.push({
          id: `mlb-rl-${m.id}`,
          sport: 'MLB',
          league: 'Major League Baseball',
          game: `${m.home.name} vs ${m.away.name}`,
          gameDate: m.gameDate,
          type: '🛡️ HÁNDICAP PROTEGIDO MLB (RUNLINE +1.5)',
          pick: `${dogTeam} +1.5 Carreras (Runline)`,
          prob: `${rlProb.toFixed(0)}%`,
          odds: rlOdds,
          edgeVal: rlEdge,
          edgeStr: `Cobertura +1.5: ${rlProb.toFixed(0)}% | Edge +${rlEdge.toFixed(1)}%`,
          argument: `Candado Anti-Underdog: ${dogTeam} cuenta con abridor sólido (WHIP ${dogWhip.toFixed(2)}) y proyección cerrada (dif. ${expRunDiff.toFixed(1)} carreras). Se blinda con +1.5 Carreras para cobrar incluso perdiendo por 1.`,
          mcStats: null,
          match: m,
          probs: sabers
        });
      }
    }

    // 3. REGLA 9.3: TRAMPAS DE ESTADIOS EXTREMOS (Coors Field, Estadio Alfredo Harp Helú)
    // NO hay "Overs automáticos". El mercado ya ajustó la línea a la altitud.
    // Buscar el valor contrario (Unders) cuando la línea se infla irracionalmente por dinero público (ej. líneas de 12.5+ con viento soplando hacia adentro).
    // Apostar la cuota, no el estadio.
    const isExtremeAlt = isExtremeAltitudePark(m.home.name);
    const vegasTotalLine = observedNumber(m.vegas?.overUnder ?? m.market?.vegasOverUnder ?? m.market?.totalClose);
    const underOdds = observedOdds(m.vegas?.underOdds ?? m.market?.underOdds);
    if (!(vegasTotalLine > 0) || underOdds === null) return;
    const totalsAnalysis = calculateMlbTotalProbabilities(sabers.expectedTotal, vegasTotalLine);

    const windMph = parseFloat(m.weather?.windMph || m.weather?.windSpeed || 0);
    const windDir = (m.weather?.windDirection || '').toLowerCase();
    const isBlowingIn = windDir.includes('in') || windDir.includes('adentro');

    if (isExtremeAlt) {
      const isInflatedLine = vegasTotalLine >= 11.5;
      const hasWindSupport = windMph >= 7 && isBlowingIn;
      const underProb = totalsAnalysis.underProb;

      // Detección de Under Contrario de Alto Valor
      if ((isInflatedLine && (hasWindSupport || vegasTotalLine >= 12.5)) || underProb >= 55.0) {
        const impliedUnder = (1 / parseFloat(underOdds)) * 100;
        const underEdge = Math.max(3.8, Number((underProb - impliedUnder).toFixed(1)));

        rawOpportunities.push({
          id: `mlb-tot-alt-${m.id}`,
          sport: 'MLB',
          league: 'Major League Baseball',
          game: `${m.home.name} vs ${m.away.name}`,
          gameDate: m.gameDate,
          type: '🛡️ VALOR CONTRARIO (UNDER EN ALTITUD EXTREMA)',
          pick: `Menos de ${vegasTotalLine} Carreras (Under Inflado)`,
          prob: `${underProb}%`,
          odds: underOdds,
          edgeVal: underEdge,
          edgeStr: `+${underEdge}% EV vs Línea Inflada ${vegasTotalLine}`,
          argument: `Trampa de altitud extrema en ${m.home.name}: el público infló la línea a ${vegasTotalLine} carreras. ${hasWindSupport ? `Viento de ${windMph} mph hacia adentro frena extrabases.` : 'La proyección sabermétrica no convalida el sobreprecio público.'} Gran valor en cuota Under.`,
          mcStats: null,
          match: m,
          probs: sabers
        });
      }
    } else {
      // Estadios regulares: Under con edge claro
      if (totalsAnalysis.underProb >= 59.0) {
        const impliedUnder = (1 / parseFloat(underOdds)) * 100;
        const underEdge = Math.max(3.5, Number((totalsAnalysis.underProb - impliedUnder).toFixed(1)));
        rawOpportunities.push({
          id: `mlb-tot-u-${m.id}`,
          sport: 'MLB',
          league: 'Major League Baseball',
          game: `${m.home.name} vs ${m.away.name}`,
          gameDate: m.gameDate,
          type: '💨 TOTALES MLB (VALOR UNDER)',
          pick: `Menos de ${vegasTotalLine} Carreras (Under MLB)`,
          prob: `${totalsAnalysis.underProb}%`,
          odds: underOdds,
          edgeVal: underEdge,
          edgeStr: `+${underEdge}% EV vs Línea ${vegasTotalLine}`,
          argument: `Duelo monticular favorable (${m.home.pitcher?.name || 'Abridor'} vs ${m.away.pitcher?.name || 'Abridor'}). Proyección de ${sabers.expectedTotal} carreras combinadas vs línea ${vegasTotalLine}.`,
          mcStats: null,
          match: m,
          probs: sabers
        });
      }
    }
  });

  // ================= B.2 EVALUACIÓN DE PLAYER PROPS (MLB) =================
  // Solo se generan Props de bateo si la alineación oficial titular está confirmada en el orden al bat
  const mlbProps = generateDailyMlbProps(mlbMatches, { requireConfirmedLineup: true });
  mlbProps.topStrikeouts.forEach(prop => {
    if (prop.isSharp) {
      rawOpportunities.push({
        id: `prop-k-${prop.matchId}-${prop.pitcherName.replace(/\s+/g, '')}`,
        sport: 'MLB',
        league: 'Major League Baseball',
        game: prop.team + ' vs ' + prop.opponent,
        gameDate: prop.gameDate,
        type: '🔥 PLAYER PROP (STRIKEOUTS)',
        isProp: true,
        pick: prop.fullPick,
        prob: `${prop.prob}%`,
        odds: prop.marketOdds,
        edgeVal: prop.edge,
        edgeStr: `Edge: +${prop.edge}% | Proyección: ${prop.projectedKs} K's`,
        argument: prop.reason,
        mcStats: null,
        match: mlbMatches.find(m => m.id === prop.matchId),
        propMeta: { player: prop.pitcherName, market: 'player_strikeouts', line: prop.line, side: prop.pickType.includes('MÁS DE') ? 'over' : 'under' },
        probs: {}
      });
    }
  });

  mlbProps.topTotalBases.forEach(prop => {
    if (prop.isSharp) {
      rawOpportunities.push({
        id: `prop-tb-${prop.matchId}-${prop.batterName.replace(/\s+/g, '')}`,
        sport: 'MLB',
        league: 'Major League Baseball',
        game: prop.team + ' vs ' + prop.opponent,
        gameDate: prop.gameDate,
        type: '⚾ PLAYER PROP (BASES TOTALES)',
        isProp: true,
        pick: prop.fullPick,
        prob: `${prop.prob}%`,
        odds: prop.marketOdds,
        edgeVal: prop.edge,
        edgeStr: `Edge: +${prop.edge}% | Proyección: ${prop.projectedTB} TB`,
        argument: prop.reason,
        mcStats: null,
        match: mlbMatches.find(m => m.id === prop.matchId),
        propMeta: { player: prop.batterName, market: 'player_total_bases', line: 1.5, side: 'over' },
        probs: {}
      });
    }
  });

  // ================= C. EVALUACIÓN DE NFL (SPREADS CORREGIDOS Y TOTALES CALIBRADOS) =================
  nflMatches.forEach(m => {
    // Convención estricta: spread < 0 => Local es Favorito; spread > 0 => Local es Underdog (Visitante es Favorito)
    const spread = observedNumber(m.vegas?.spread);
    const totalLine = observedNumber(m.vegas?.overUnder);
    const homeYpp = observedNumber(m.home?.ypp);
    const awayYpp = observedNumber(m.away?.ypp);
    const homeTo = observedNumber(m.home?.turnoverDiff);
    const awayTo = observedNumber(m.away?.turnoverDiff);
    if (spread===null || !(totalLine>0 && homeYpp>0 && awayYpp>0) || homeTo===null || awayTo===null) return;
    const homeEpa = m.home?.epaNet !== undefined ? m.home.epaNet : null;
    const awayEpa = m.away?.epaNet !== undefined ? m.away.epaNet : null;
    const windMph = observedNumber(m.weather?.windMph);

    const learned = getLearnedAdjustmentsForMatch(m.home.name, m.away.name);
    const hPen = getPenalty(m.home.name, learned.homePenalty);
    const aPen = getPenalty(m.away.name, learned.awayPenalty);

    const nflProbs = calculateNflProbabilities(
      homeYpp, homeTo,
      awayYpp, awayTo,
      hPen, aPen,
      spread,
      homeEpa, awayEpa,
      totalLine,
      windMph, false, m.home.daysRest, m.away.daysRest
    );

    const expectedHomeLead = parseFloat(nflProbs.expectedHomeLead);
    const keyEval = nflProbs.keyEvaluation || {};
    const absSpread = Math.abs(spread);
    const homeSpreadFmt = spread > 0 ? `+${spread}` : `${spread}`;
    const awaySpreadVal = -spread;
    const awaySpreadFmt = awaySpreadVal > 0 ? `+${awaySpreadVal}` : `${awaySpreadVal}`;

    const mcNfl = simulateNflMatch(expectedHomeLead, spread, totalLine, windMph);
    const homeCoverProb = mcNfl.calibratedHomeCover;
    const awayCoverProb = mcNfl.calibratedAwayCover;

    const isHomeUnderdog = spread > 0;
    const underdogTeam = isHomeUnderdog ? m.home.name : m.away.name;
    const underdogCoverProb = isHomeUnderdog ? homeCoverProb : awayCoverProb;
    const isHomeFav = spread < 0;
    const favTeam = isHomeFav ? m.home.name : m.away.name;
    const favSpreadFmt = isHomeFav ? homeSpreadFmt : awaySpreadFmt;
    const favCoverProb = isHomeFav ? homeCoverProb : awayCoverProb;

    if (keyEval.trapWarning && absSpread <= 10.0 && underdogCoverProb >= 55.5) {
      const ev = Number((underdogCoverProb - 52.4).toFixed(1));
      rawOpportunities.push({
        id: `nfl-trap-${m.id}`,
        sport: 'NFL',
        league: 'NFL',
        game: `${m.home.name} vs ${m.away.name}`,
        gameDate: m.gameDate,
        type: '🏈 PROTECCIÓN NÚMERO CLAVE (SHARP)',
        pick: `${underdogTeam} +${absSpread} (Hándicap Positivo)`,
        prob: `${underdogCoverProb.toFixed(0)}%`,
        odds: '1.91',
        edgeVal: Math.max(ev, 4.5),
        edgeStr: `Colchón Clave (+${absSpread}) | Edge: +${ev}%`,
        argument: `${keyEval.trapWarning} El modelo proyecta margen cerrado, protegiendo a ${underdogTeam} con +${absSpread} puntos.`,
        mcStats: { stability: mcNfl.stabilityScore, risk: mcNfl.riskLevel, iterations: 10000 },
        match: m,
        probs: nflProbs
      });
    } else if (keyEval.keyAlert && favCoverProb >= 55.5) {
      const ev = Number((favCoverProb - 52.4).toFixed(1));
      rawOpportunities.push({
        id: `nfl-key-${m.id}`,
        sport: 'NFL',
        league: 'NFL',
        game: `${m.home.name} vs ${m.away.name}`,
        gameDate: m.gameDate,
        type: '💎 NÚMERO CLAVE FAVORABLE (-2.5)',
        pick: `${favTeam} ${favSpreadFmt} (Cubre Línea)`,
        prob: `${favCoverProb.toFixed(0)}%`,
        odds: '1.91',
        edgeVal: Math.max(ev, 4.5),
        edgeStr: `Línea por debajo de 3 | Edge: +${ev}%`,
        argument: `${keyEval.keyAlert} Proyección favorable para ${favTeam} superando el gol de campo clave.`,
        mcStats: { stability: mcNfl.stabilityScore, risk: mcNfl.riskLevel, iterations: 10000 },
        match: m,
        probs: nflProbs
      });
    } else if (homeCoverProb >= 55.5 && ((spread < 0 && absSpread <= 7.0) || (spread > 0 && absSpread <= 10.0))) {
      const ev = Number((homeCoverProb - 52.4).toFixed(1));
      rawOpportunities.push({
        id: `nfl-spread-h-${m.id}`,
        sport: 'NFL',
        league: 'NFL',
        game: `${m.home.name} vs ${m.away.name}`,
        gameDate: m.gameDate,
        type: isHomeUnderdog ? '🛡️ HÁNDICAP POSITIVO LOCAL (NFL)' : '🏈 VENTAJA CONTRA EL SPREAD (NFL)',
        pick: `${m.home.name} ${homeSpreadFmt} (${isHomeUnderdog ? 'Hándicap Positivo' : 'Cubre Línea'})`,
        prob: `${homeCoverProb.toFixed(0)}%`,
        odds: '1.91',
        edgeVal: Math.max(4.0, ev),
        edgeStr: `Prob. Cubrir: ${homeCoverProb.toFixed(0)}% | Edge: +${ev}%`,
        argument: `Monte Carlo proyecta margen local de ${expectedHomeLead.toFixed(1)} pts frente a línea de ${homeSpreadFmt} de Las Vegas.`,
        mcStats: { stability: mcNfl.stabilityScore, risk: mcNfl.riskLevel, iterations: 10000 },
        match: m,
        probs: nflProbs
      });
    } else if (awayCoverProb >= 55.5 && ((spread > 0 && absSpread <= 7.0) || (spread < 0 && absSpread <= 10.0))) {
      const ev = Number((awayCoverProb - 52.4).toFixed(1));
      const isAwayUnderdog = spread < 0;
      rawOpportunities.push({
        id: `nfl-spread-a-${m.id}`,
        sport: 'NFL',
        league: 'NFL',
        game: `${m.home.name} vs ${m.away.name}`,
        gameDate: m.gameDate,
        type: isAwayUnderdog ? '🛡️ HÁNDICAP POSITIVO VISITANTE (NFL)' : '🏈 VENTAJA CONTRA EL SPREAD (NFL)',
        pick: `${m.away.name} ${awaySpreadFmt} (${isAwayUnderdog ? 'Hándicap Positivo' : 'Cubre Línea'})`,
        prob: `${awayCoverProb.toFixed(0)}%`,
        odds: '1.91',
        edgeVal: Math.max(4.0, ev),
        edgeStr: `Prob. Cubrir: ${awayCoverProb.toFixed(0)}% | Edge: +${ev}%`,
        argument: isAwayUnderdog
          ? `Defensa y eficiencia EPA respaldan a ${m.away.name} con colchón de puntos (${awaySpreadFmt}) ante la línea de Las Vegas.`
          : `Superioridad en EPA/Net YPP de ${m.away.name} para cubrir la línea corta (${awaySpreadFmt}) como visitante.`,
        mcStats: { stability: mcNfl.stabilityScore, risk: mcNfl.riskLevel, iterations: 10000 },
        match: m,
        probs: nflProbs
      });
    }

    const totalsEval = nflProbs.totalsEvaluation;
    if (totalsEval && totalsEval.isValue && parseFloat(totalsEval.edge) >= 5.5) {
      const tProb = totalsEval.isUnder ? totalsEval.underProb : totalsEval.overProb;
      rawOpportunities.push({
        id: `nfl-tot-${m.id}`,
        sport: 'NFL',
        league: 'NFL',
        game: `${m.home.name} vs ${m.away.name}`,
        gameDate: m.gameDate,
        type: totalsEval.isUnder ? '💨 TOTALES NFL (VALOR UNDER)' : '🔥 TOTALES NFL (VALOR OVER)',
        pick: totalsEval.pick,
        prob: `${tProb}%`,
        odds: totalsEval.odds || '1.91',
        edgeVal: parseFloat(totalsEval.edge),
        edgeStr: `Edge Totales: +${totalsEval.edge}%`,
        argument: `Proyección calibrada de ${totalsEval.effectiveTotal} pts frente a línea de ${totalLine} de Las Vegas. ${windMph >= 12 ? `Viento de ${windMph} mph favorece el Under.` : 'Diferencial validado en eficiencia ofensiva/defensiva.'}`,
        mcStats: { stability: mcNfl.stabilityScore, risk: mcNfl.riskLevel, iterations: 10000 },
        match: m,
        probs: nflProbs
      });
    }

    // 4. Moneyline Directo (WORK B, 2026-11-24): espejo del ML de NBA
    // (bloques 3/3b, Gap 1). La NFL no tenía constructor de ML: los ML de
    // Jets @2.44 (modelo 57.8%) y Raiders @5.56 (modelo 34.7%) del
    // 2026-11-22 fueron solo análisis manual, nunca oportunidades del
    // sistema. Mismos pisos del ML NBA (prob cruda >= 62.0, EV >= 3.0,
    // favorito <= 2.05 / visitante > 2.05 — sin bajarlos).
    // Prob de victoria del Gridiron ya en scope (nflProbs.homeWin/awayWin,
    // strings a 1 decimal; NO se tocan los parámetros del modelo).
    // Precio REAL: m.market.homeOdds/awayOdds — el enriquecimiento sharp
    // (enrichMatchesWithSharpOdds, ~L4128) ya sobrescribe ese campo con el
    // ML Pinnacle cuando hay match, y si no queda el DraftKings de ESPN;
    // no existe un campo ML separado en m.vegas. Sin precio real no se
    // genera nada para ese lado (fail-closed, Gap 3: sin `|| 1.90` ni
    // cuota de modelo).
    // El type NO lleva la palabra UNDERDOG: 'UNDERDOG' contiene 'UNDER' y
    // ensemble.js detecta totales por subcadena (igual que en el ML NBA).
    const homeWinProb = parseFloat(nflProbs.homeWin);
    const awayWinProb = parseFloat(nflProbs.awayWin);
    const homeMlPrice = parseFloat(m.market?.homeOdds);
    const awayMlPrice = parseFloat(m.market?.awayOdds);
    const hasHomeMl = Number.isFinite(homeMlPrice) && homeMlPrice >= 1.10;
    const hasAwayMl = Number.isFinite(awayMlPrice) && awayMlPrice >= 1.10;
    if (homeWinProb >= 62.0 && hasHomeMl && homeMlPrice <= 2.05) {
      const ev = Number((homeWinProb - (100 / homeMlPrice)).toFixed(1));
      if (ev >= 3.0) {
        rawOpportunities.push({
          id: `nfl-ml-h-${m.id}`,
          sport: 'NFL',
          league: 'NFL',
          game: `${m.home.name} vs ${m.away.name}`,
          gameDate: m.gameDate,
          type: '🏈 FAVORITO DIRECTO (NFL)',
          pick: `Victoria ${m.home.name}`,
          prob: `${homeWinProb}%`,
          odds: homeMlPrice.toFixed(2),
          edgeVal: ev,
          edgeStr: `+${ev}% EV vs Cuota | Prob: ${homeWinProb}%`,
          argument: `Ventaja de localía proyectada por el Gridiron (${homeWinProb}% de victoria) con valor frente a la cuota de favorito.`,
          mcStats: { stability: mcNfl.stabilityScore, risk: mcNfl.riskLevel, iterations: 10000 },
          match: m,
          // A1 (NBA, 2026-11-18): el Voto 1 ML lee probs.homeWinProb/
          // awayWinProb en el nivel superior; se mantiene f5 (lo usa el
          // cálculo de effectiveProb) y se exponen las probs reales.
          probs: { f5: { homeMl: homeWinProb, awayMl: awayWinProb }, homeWinProb, awayWinProb }
        });
      }
    }
    if (awayWinProb >= 62.0 && hasAwayMl && awayMlPrice > 2.05) {
      const ev = Number((awayWinProb - (100 / awayMlPrice)).toFixed(1));
      if (ev >= 3.0) {
        rawOpportunities.push({
          id: `nfl-ml-a-${m.id}`,
          sport: 'NFL',
          league: 'NFL',
          game: `${m.home.name} vs ${m.away.name}`,
          gameDate: m.gameDate,
          type: '🏈 VISITANTE DIRECTO (NFL)',
          pick: `Victoria ${m.away.name}`,
          prob: `${awayWinProb}%`,
          odds: awayMlPrice.toFixed(2),
          edgeVal: ev,
          edgeStr: `+${ev}% EV vs Cuota | Prob: ${awayWinProb}%`,
          argument: `Ventaja de visitante proyectada por el Gridiron (${awayWinProb}% de victoria) con valor frente a la cuota de underdog.`,
          mcStats: { stability: mcNfl.stabilityScore, risk: mcNfl.riskLevel, iterations: 10000 },
          match: m,
          // Igual que el ML local (A1): el Voto 1 ML lee
          // probs.homeWinProb/awayWinProb en el nivel superior.
          probs: { f5: { homeMl: homeWinProb, awayMl: awayWinProb }, homeWinProb, awayWinProb }
        });
      }
    }
  });

  // ================= C.1 PLAYER PROPS NFL (QB YARDAS POR PASE, PRECIO REAL PROPLINE) =================
  // PropLine (2026-11-20): primer builder de props NFL. Solo genera cuando hay
  // precio real DraftKings (player_pass_yds en match.propLineProps) Y la media
  // de yardas por pase del equipo está en el partido (teamStats.passYardsPerGame,
  // dato real ESPN de d295797; sin él no se genera nada). La media es del
  // EQUIPO (≈ QB: tira casi todos los pases), no la línea individual del
  // jugador — mismo matiz que d295797. Probabilidad por CDF normal
  // (media, σ=55). Sin precio PropLine no hay prop: fail-closed, como el resto.
  nflMatches.forEach(m => {
    const sides = [
      { qb: m.home?.qb, teamStats: m.home?.teamStats },
      { qb: m.away?.qb, teamStats: m.away?.teamStats },
    ];
    for (const { qb, teamStats } of sides) {
      try {
        const qbName = typeof qb === 'string' ? qb.trim() : (qb?.name || '').trim();
        const mean = parseFloat(teamStats?.passYardsPerGame);
        if (!qbName || !Number.isFinite(mean) || mean <= 0) continue;
        const pl = (m.propLineProps || []).find(p =>
          p && p.market === 'player_pass_yds' &&
          normalizePropLineName(p.player) === normalizePropLineName(qbName) &&
          Number.isFinite(Number(p.line))
        );
        if (!pl) continue;
        const line = Number(pl.line);
        const isOver = mean > line;
        const sidePrice = isOver ? pl.overDecimal : pl.underDecimal;
        if (!Number.isFinite(sidePrice) || sidePrice < 1.10) continue;
        const probPct = isOver
          ? (1 - normalCdf(line, mean, 55)) * 100
          : normalCdf(line, mean, 55) * 100;
        if (!Number.isFinite(probPct) || probPct <= 0 || probPct >= 100) continue;
        const implied = (1 / sidePrice) * 100;
        rawOpportunities.push({
          id: `prop-nfl-${m.id}-${qbName.replace(/\s+/g, '')}`,
          sport: 'NFL',
          league: 'NFL',
          game: `${m.home.name} vs ${m.away.name}`,
          gameDate: m.gameDate,
          type: '🏈 PLAYER PROP (YARDAS POR PASE QB)',
          isProp: true,
          pick: `${qbName} ${isOver ? 'Más de' : 'Menos de'} ${line} yardas por pase`,
          prob: `${probPct.toFixed(1)}%`,
          odds: sidePrice.toFixed(2),
          edgeVal: Number((probPct - implied).toFixed(1)),
          edgeStr: `Edge: +${(probPct - implied).toFixed(1)}% | Media equipo: ${mean.toFixed(1)} yd/j`,
          argument: `${qbName} promedia ${mean.toFixed(1)} yardas por pase por juego (equipo, ESPN) frente a línea de mercado ${line} (DraftKings vía PropLine).`,
          mcStats: null,
          match: m,
          propMeta: { player: qbName, market: 'player_pass_yds', line, side: isOver ? 'over' : 'under' },
          probs: {}
        });
      } catch (e) { /* fail-safe: un QB sin datos no tumba el resto */ }
    }
  });

  // ================= C.2 EVALUACIÓN DE NCAAF COLEGIAL FBS (SPREADS VOLÁTILES, VALOR EN UNDERDOG Y TOTALES) =================
  ncaafMatches.forEach(m => {
    const spread = observedNumber(m.vegas?.spread);
    const totalLine = observedNumber(m.vegas?.overUnder);
    const homeYpp = observedNumber(m.home?.ypp);
    const awayYpp = observedNumber(m.away?.ypp);
    const homeTo = observedNumber(m.home?.turnoverDiff);
    const awayTo = observedNumber(m.away?.turnoverDiff);
    if (spread===null || !(totalLine>0 && homeYpp>0 && awayYpp>0) || homeTo===null || awayTo===null) return;
    const homeEpa = m.home?.epaNet !== undefined ? m.home.epaNet : null;
    const awayEpa = m.away?.epaNet !== undefined ? m.away.epaNet : null;
    const windMph = observedNumber(m.weather?.windMph);

    const learned = getLearnedAdjustmentsForMatch(m.home.baseName || m.home.name, m.away.baseName || m.away.name);
    const hPen = getPenalty(m.home.baseName || m.home.name, learned.homePenalty);
    const aPen = getPenalty(m.away.baseName || m.away.name, learned.awayPenalty);

    const ncaafProbs = calculateNflProbabilities(
      homeYpp, homeTo,
      awayYpp, awayTo,
      hPen, aPen,
      spread,
      homeEpa, awayEpa,
      totalLine,
      windMph,
      true, m.home.daysRest, m.away.daysRest
    );

    const expectedHomeLead = parseFloat(ncaafProbs.expectedHomeLead);
    const keyEval = ncaafProbs.keyEvaluation || {};
    const absSpread = Math.abs(spread);
    const homeSpreadFmt = spread > 0 ? `+${spread}` : `${spread}`;
    const awaySpreadVal = -spread;
    const awaySpreadFmt = awaySpreadVal > 0 ? `+${awaySpreadVal}` : `${awaySpreadVal}`;

    const mcNcaaf = simulateNflMatch(expectedHomeLead, spread, totalLine, windMph, 10000, true);
    const homeCoverProb = mcNcaaf.calibratedHomeCover;
    const awayCoverProb = mcNcaaf.calibratedAwayCover;

    const isHomeUnderdog = spread > 0;
    const underdogTeam = isHomeUnderdog ? m.home.name : m.away.name;
    const underdogCoverProb = isHomeUnderdog ? homeCoverProb : awayCoverProb;
    const isHomeFav = spread < 0;
    const favTeam = isHomeFav ? m.home.name : m.away.name;
    const favSpreadFmt = isHomeFav ? homeSpreadFmt : awaySpreadFmt;
    const favCoverProb = isHomeFav ? homeCoverProb : awayCoverProb;

    // 1. Trampa o Protección de Underdog en Colegial
    if (keyEval.trapWarning && absSpread <= 14.0 && underdogCoverProb >= 55.5) {
      const ev = Number((underdogCoverProb - 52.4).toFixed(1));
      rawOpportunities.push({
        id: `ncaaf-trap-${m.id}`,
        sport: 'NCAAF',
        league: m.league || 'NCAAF Colegial FBS',
        game: `${m.home.name} vs ${m.away.name}`,
        gameDate: m.gameDate,
        type: '🎓 PROTECCIÓN UNDERDOG COLEGIAL (NCAAF)',
        pick: `${underdogTeam} +${absSpread} (Hándicap Positivo)`,
        prob: `${underdogCoverProb.toFixed(0)}%`,
        odds: '1.91',
        edgeVal: Math.max(ev, 4.5),
        edgeStr: `Colchón Colegial (+${absSpread}) | Edge: +${ev}%`,
        argument: `Encuentro colegial con valor en puntos: ${keyEval.trapWarning} El modelo proyecta margen cerrado para ${underdogTeam}.`,
        mcStats: { stability: mcNcaaf.stabilityScore, risk: mcNcaaf.riskLevel, iterations: 10000 },
        match: m,
        probs: ncaafProbs
      });
    } else if (keyEval.keyAlert && favCoverProb >= 55.5) {
      const ev = Number((favCoverProb - 52.4).toFixed(1));
      rawOpportunities.push({
        id: `ncaaf-key-${m.id}`,
        sport: 'NCAAF',
        league: m.league || 'NCAAF Colegial FBS',
        game: `${m.home.name} vs ${m.away.name}`,
        gameDate: m.gameDate,
        type: '💎 NÚMERO CLAVE COLEGIAL (-2.5)',
        pick: `${favTeam} ${favSpreadFmt} (Cubre Línea)`,
        prob: `${favCoverProb.toFixed(0)}%`,
        odds: '1.91',
        edgeVal: Math.max(ev, 4.5),
        edgeStr: `Línea por debajo de 3 | Edge: +${ev}%`,
        argument: `Ventaja corta para ${favTeam} superando el gol de campo clave en fútbol colegial.`,
        mcStats: { stability: mcNcaaf.stabilityScore, risk: mcNcaaf.riskLevel, iterations: 10000 },
        match: m,
        probs: ncaafProbs
      });
    } else if (homeCoverProb >= 56.0 && ((spread < 0 && absSpread <= 17.5) || (spread > 0 && absSpread <= 24.0))) {
      const ev = Number((homeCoverProb - 52.4).toFixed(1));
      rawOpportunities.push({
        id: `ncaaf-spread-h-${m.id}`,
        sport: 'NCAAF',
        league: m.league || 'NCAAF Colegial FBS',
        game: `${m.home.name} vs ${m.away.name}`,
        gameDate: m.gameDate,
        type: isHomeUnderdog ? '🛡️ HÁNDICAP POSITIVO LOCAL (NCAAF)' : '🎓 VENTAJA SPREAD COLEGIAL (NCAAF)',
        pick: `${m.home.name} ${homeSpreadFmt} (${isHomeUnderdog ? 'Hándicap Positivo' : 'Cubre Línea'})`,
        prob: `${homeCoverProb.toFixed(0)}%`,
        odds: '1.91',
        edgeVal: Math.max(4.0, ev),
        edgeStr: `Prob. Cubrir: ${homeCoverProb.toFixed(0)}% | Edge: +${ev}%`,
        argument: `Monte Carlo proyecta margen local de ${expectedHomeLead.toFixed(1)} pts frente a línea de ${homeSpreadFmt} de Las Vegas en colegial.`,
        mcStats: { stability: mcNcaaf.stabilityScore, risk: mcNcaaf.riskLevel, iterations: 10000 },
        match: m,
        probs: ncaafProbs
      });
    } else if (awayCoverProb >= 56.0 && ((spread > 0 && absSpread <= 17.5) || (spread < 0 && absSpread <= 24.0))) {
      const ev = Number((awayCoverProb - 52.4).toFixed(1));
      const isAwayUnderdog = spread < 0;
      rawOpportunities.push({
        id: `ncaaf-spread-a-${m.id}`,
        sport: 'NCAAF',
        league: m.league || 'NCAAF Colegial FBS',
        game: `${m.home.name} vs ${m.away.name}`,
        gameDate: m.gameDate,
        type: isAwayUnderdog ? '🛡️ HÁNDICAP POSITIVO VISITANTE (NCAAF)' : '🎓 VENTAJA SPREAD COLEGIAL (NCAAF)',
        pick: `${m.away.name} ${awaySpreadFmt} (${isAwayUnderdog ? 'Hándicap Positivo' : 'Cubre Línea'})`,
        prob: `${awayCoverProb.toFixed(0)}%`,
        odds: '1.91',
        edgeVal: Math.max(4.0, ev),
        edgeStr: `Prob. Cubrir: ${awayCoverProb.toFixed(0)}% | Edge: +${ev}%`,
        argument: isAwayUnderdog
          ? `Eficiencia colegial respalda a ${m.away.name} con colchón de puntos (${awaySpreadFmt}) ante la línea de Las Vegas.`
          : `Superioridad en ritmo y ofensiva de ${m.away.name} para cubrir el spread (${awaySpreadFmt}) como visitante en NCAAF.`,
        mcStats: { stability: mcNcaaf.stabilityScore, risk: mcNcaaf.riskLevel, iterations: 10000 },
        match: m,
        probs: ncaafProbs
      });
    }

    const totalsEval = ncaafProbs.totalsEvaluation;
    if (totalsEval && totalsEval.isValue && parseFloat(totalsEval.edge) >= 5.5) {
      const tProb = totalsEval.isUnder ? totalsEval.underProb : totalsEval.overProb;
      rawOpportunities.push({
        id: `ncaaf-tot-${m.id}`,
        sport: 'NCAAF',
        league: m.league || 'NCAAF Colegial FBS',
        game: `${m.home.name} vs ${m.away.name}`,
        gameDate: m.gameDate,
        type: totalsEval.isUnder ? '💨 TOTALES COLEGIAL (VALOR UNDER)' : '🔥 TOTALES COLEGIAL (VALOR OVER)',
        pick: totalsEval.pick,
        prob: `${tProb}%`,
        odds: totalsEval.odds || '1.91',
        edgeVal: parseFloat(totalsEval.edge),
        edgeStr: `Edge Totales Colegial: +${totalsEval.edge}%`,
        argument: `Proyección calibrada de ${totalsEval.effectiveTotal} pts frente a línea de ${totalLine} de Las Vegas. Modelo colegial con ajuste de tempo.`,
        mcStats: { stability: mcNcaaf.stabilityScore, risk: mcNcaaf.riskLevel, iterations: 10000 },
        match: m,
        probs: ncaafProbs
      });
    }

    // 4. Moneyline Directo (WORK B, 2026-11-24): espejo del ML de NFL
    // (mismo bloque en la sección C). La NCAAF tampoco tenía constructor
    // de ML. Mismos pisos (prob cruda >= 62.0, EV >= 3.0, favorito
    // <= 2.05 / visitante > 2.05 — sin bajarlos). Prob de victoria del
    // Gridiron con isCollege=true (ncaafProbs.homeWin/awayWin, strings a
    // 1 decimal; σ 16.5 colegial, sin tocar el modelo). Precio REAL en
    // m.market.homeOdds/awayOdds (Pinnacle si hubo enriquecimiento sharp,
    // DraftKings/ESPN si no); sin precio real no se genera nada para ese
    // lado (fail-closed, Gap 3). El type NO lleva UNDERDOG ('UNDERDOG'
    // contiene 'UNDER' y ensemble.js detecta totales por subcadena).
    const homeWinProb = parseFloat(ncaafProbs.homeWin);
    const awayWinProb = parseFloat(ncaafProbs.awayWin);
    const homeMlPrice = parseFloat(m.market?.homeOdds);
    const awayMlPrice = parseFloat(m.market?.awayOdds);
    const hasHomeMl = Number.isFinite(homeMlPrice) && homeMlPrice >= 1.10;
    const hasAwayMl = Number.isFinite(awayMlPrice) && awayMlPrice >= 1.10;
    if (homeWinProb >= 62.0 && hasHomeMl && homeMlPrice <= 2.05) {
      const ev = Number((homeWinProb - (100 / homeMlPrice)).toFixed(1));
      if (ev >= 3.0) {
        rawOpportunities.push({
          id: `ncaaf-ml-h-${m.id}`,
          sport: 'NCAAF',
          league: m.league || 'NCAAF Colegial FBS',
          game: `${m.home.name} vs ${m.away.name}`,
          gameDate: m.gameDate,
          type: '🏈 FAVORITO DIRECTO (NCAAF)',
          pick: `Victoria ${m.home.name}`,
          prob: `${homeWinProb}%`,
          odds: homeMlPrice.toFixed(2),
          edgeVal: ev,
          edgeStr: `+${ev}% EV vs Cuota | Prob: ${homeWinProb}%`,
          argument: `Ventaja de localía proyectada por el Gridiron colegial (${homeWinProb}% de victoria) con valor frente a la cuota de favorito.`,
          mcStats: { stability: mcNcaaf.stabilityScore, risk: mcNcaaf.riskLevel, iterations: 10000 },
          match: m,
          // A1 (NBA): el Voto 1 ML lee probs.homeWinProb/awayWinProb en el
          // nivel superior; se mantiene f5 y se exponen las probs reales.
          probs: { f5: { homeMl: homeWinProb, awayMl: awayWinProb }, homeWinProb, awayWinProb }
        });
      }
    }
    if (awayWinProb >= 62.0 && hasAwayMl && awayMlPrice > 2.05) {
      const ev = Number((awayWinProb - (100 / awayMlPrice)).toFixed(1));
      if (ev >= 3.0) {
        rawOpportunities.push({
          id: `ncaaf-ml-a-${m.id}`,
          sport: 'NCAAF',
          league: m.league || 'NCAAF Colegial FBS',
          game: `${m.home.name} vs ${m.away.name}`,
          gameDate: m.gameDate,
          type: '🏈 VISITANTE DIRECTO (NCAAF)',
          pick: `Victoria ${m.away.name}`,
          prob: `${awayWinProb}%`,
          odds: awayMlPrice.toFixed(2),
          edgeVal: ev,
          edgeStr: `+${ev}% EV vs Cuota | Prob: ${awayWinProb}%`,
          argument: `Ventaja de visitante proyectada por el Gridiron colegial (${awayWinProb}% de victoria) con valor frente a la cuota de underdog.`,
          mcStats: { stability: mcNcaaf.stabilityScore, risk: mcNcaaf.riskLevel, iterations: 10000 },
          match: m,
          probs: { f5: { homeMl: homeWinProb, awayMl: awayWinProb }, homeWinProb, awayWinProb }
        });
      }
    }
  });

  // ================= E. EVALUACIÓN DE BALONCESTO (NBA - RATINGS & POSESIONES) =================
  nbaMatches.forEach(m => {
    const probs = m.probabilities || calculateNbaProbabilities(m);
    if (!probs) return;

    const gameDate = m.date || m.gameDate || null;

    // 1. Spreads de NBA
    if (probs.homeCoverProb >= 56.0 && m.spread !== null) {
      const ev = Number((probs.homeCoverProb - 52.4).toFixed(1));
      const spreadFmt = m.spread > 0 ? `+${m.spread}` : `${m.spread}`;
      rawOpportunities.push({
        id: `nba-spread-h-${m.id}`,
        ratingsSource: probs.ratingsSource,
        sport: 'Baloncesto',
        league: 'NBA',
        game: `${m.home.name} vs ${m.away.name}`,
        gameDate,
        type: '🏀 VENTAJA SPREAD (NBA)',
        pick: `${m.home.name} ${spreadFmt} (Cubre Línea)`,
        prob: `${probs.homeCoverProb}%`,
        odds: '1.91',
        edgeVal: Math.max(4.0, ev),
        edgeStr: `Prob: ${probs.homeCoverProb}% | Edge: +${ev}%`,
        argument: `Modelo de Posesiones Dean Oliver proyecta margen local de ${probs.projectedSpread > 0 ? '+' : ''}${probs.projectedSpread} pts (Pace: ${probs.projectedPace}).`,
        mcStats: null, // A1 2026-11-18: sin Monte Carlo real para NBA; null hace que el Voto 2 se abstenga.
        match: m,
        probs: { f5: { homeMl: probs.homeWinProb, awayMl: probs.awayWinProb } }
      });
    } else if (probs.awayCoverProb >= 56.0 && m.spread !== null) {
      const ev = Number((probs.awayCoverProb - 52.4).toFixed(1));
      const spreadVal = -m.spread;
      const spreadFmt = spreadVal > 0 ? `+${spreadVal}` : `${spreadVal}`;
      rawOpportunities.push({
        id: `nba-spread-a-${m.id}`,
        ratingsSource: probs.ratingsSource,
        sport: 'Baloncesto',
        league: 'NBA',
        game: `${m.home.name} vs ${m.away.name}`,
        gameDate,
        type: '🏀 VENTAJA SPREAD (NBA)',
        pick: `${m.away.name} ${spreadFmt} (Cubre Línea)`,
        prob: `${probs.awayCoverProb}%`,
        odds: '1.91',
        edgeVal: Math.max(4.0, ev),
        edgeStr: `Prob: ${probs.awayCoverProb}% | Edge: +${ev}%`,
        argument: `Modelo de Posesiones Dean Oliver proyecta ventaja para ${m.away.name} cubriendo línea de ${spreadFmt} (Pace: ${probs.projectedPace}).`,
        mcStats: null, // A1 2026-11-18: sin Monte Carlo real para NBA; null hace que el Voto 2 se abstenga.
        match: m,
        probs: { f5: { homeMl: probs.homeWinProb, awayMl: probs.awayWinProb } }
      });
    }

    // 2. Totales NBA (Under / Over)
    if (probs.underProb >= 57.0 && m.total !== null) {
      const ev = Number((probs.underProb - 52.4).toFixed(1));
      rawOpportunities.push({
        id: `nba-under-${m.id}`,
        ratingsSource: probs.ratingsSource,
        sport: 'Baloncesto',
        league: 'NBA',
        game: `${m.home.name} vs ${m.away.name}`,
        gameDate,
        type: '🏀 TOTALES NBA (UNDER)',
        pick: `UNDER ${m.total} Pts`,
        prob: `${probs.underProb}%`,
        odds: '1.91',
        edgeVal: Math.max(4.5, ev),
        edgeStr: `Total Proyectado: ${probs.projectedTotal} vs Línea ${m.total} | Edge: +${ev}%`,
        argument: `Ritmo proyectado de ${probs.projectedPace} posesiones genera expectativa de ${probs.projectedTotal} pts, marcando fuerte valor bajista.`,
        mcStats: null, // A1 2026-11-18: sin Monte Carlo real para NBA; null hace que el Voto 2 se abstenga.
        match: m,
        probs: { f5: { homeMl: probs.homeWinProb, awayMl: probs.awayWinProb } }
      });
    } else if (probs.overProb >= 57.0 && m.total !== null) {
      const ev = Number((probs.overProb - 52.4).toFixed(1));
      rawOpportunities.push({
        id: `nba-over-${m.id}`,
        ratingsSource: probs.ratingsSource,
        sport: 'Baloncesto',
        league: 'NBA',
        game: `${m.home.name} vs ${m.away.name}`,
        gameDate,
        type: '🏀 TOTALES NBA (OVER)',
        pick: `OVER ${m.total} Pts`,
        prob: `${probs.overProb}%`,
        odds: '1.91',
        edgeVal: Math.max(4.5, ev),
        edgeStr: `Total Proyectado: ${probs.projectedTotal} vs Línea ${m.total} | Edge: +${ev}%`,
        argument: `Encuentro de alta velocidad con ${probs.projectedPace} posesiones proyectadas, superando el total institucional de ${m.total}.`,
        mcStats: null, // A1 2026-11-18: sin Monte Carlo real para NBA; null hace que el Voto 2 se abstenga.
        match: m,
        probs: { f5: { homeMl: probs.homeWinProb, awayMl: probs.awayWinProb } }
      });
    }

    // 3. Moneyline Favorito (Cuota <= 2.05)
    if (probs.homeWinProb >= 62.0 && m.odds?.homeMl && m.odds.homeMl <= 2.05) {
      const mlOdds = m.odds.homeMl.toFixed(2);
      const ev = Number((probs.homeWinProb - (100 / m.odds.homeMl)).toFixed(1));
      if (ev >= 3.0) {
        rawOpportunities.push({
          id: `nba-ml-h-${m.id}`,
          ratingsSource: probs.ratingsSource,
          sport: 'Baloncesto',
          league: 'NBA',
          game: `${m.home.name} vs ${m.away.name}`,
          gameDate,
          type: '🏀 FAVORITO DIRECTO (NBA)',
          pick: `Victoria ${m.home.name}`,
          prob: `${probs.homeWinProb}%`,
          odds: mlOdds,
          edgeVal: ev,
          edgeStr: `+${ev}% EV vs Cuota | Prob: ${probs.homeWinProb}%`,
          argument: `Dominio ofensivo y ventaja de localía proyectada en ${probs.homeExpectedScore} pts frente a ${probs.awayExpectedScore} pts rivales.`,
          mcStats: null, // A1 2026-11-18: sin Monte Carlo real para NBA; null hace que el Voto 2 se abstenga.
          match: m,
          // A1 (2026-11-18): el Voto 1 ML lee probs.homeWinProb/awayWinProb en el
          // nivel superior; antes el builder solo pasaba { f5: {...} } (copiado
          // de MLB) y maxWin siempre era 50 < 55, así que el Voto 1 NUNCA pasaba
          // para ML y el pick solo despachaba por el Voto 2 fabricado. Se mantiene
          // f5 (lo usa el cálculo de effectiveProb) y se exponen las probs reales.
          probs: { f5: { homeMl: probs.homeWinProb, awayMl: probs.awayWinProb }, homeWinProb: probs.homeWinProb, awayWinProb: probs.awayWinProb }
        });
      }
    }

    // 3b. Moneyline Visitante Underdog (GAP1, 2026-11-24): espejo del ML
    // local para el lado visitante. Mismos pisos de prob/EV que el favorito
    // local (prob >= 62.0, EV >= 3.0 — sin bajarlos) y precio REAL del lado
    // visitante (m.odds.awayMl). Sin tope de cuota 2.05: ese tope es la
    // condición de favorito, no un piso de prob/EV, y un underdog por
    // definición cotiza por encima de 2.05 (convención del código: el
    // Candado Anti-Underdog trata > 2.05 como underdog, igual que en fútbol);
    // el > 2.05 acota la rama al underdog y deja fuera al favorito visitante.
    // Sin precio real no se genera nada (fail-closed: no hay fallback a
    // cuota de modelo; la procedencia la fija resolveOddsProvenance y el
    // veto 'model' de classifyOpportunity sigue aplicando).
    // El type NO lleva la palabra UNDERDOG: ensemble.js detecta totales por
    // subcadena ('UNDER'/'OVER' en el type) y 'UNDERDOG' contiene 'UNDER',
    // así que el Voto 1 lo evaluaría como total y el Voto 3 como UNDER.
    // El carácter underdog lo expresan el id (nba-ml-a-) y la cuota > 2.05.
    if (probs.awayWinProb >= 62.0 && m.odds?.awayMl && m.odds.awayMl > 2.05) {
      const mlOdds = m.odds.awayMl.toFixed(2);
      const ev = Number((probs.awayWinProb - (100 / m.odds.awayMl)).toFixed(1));
      if (ev >= 3.0) {
        rawOpportunities.push({
          id: `nba-ml-a-${m.id}`,
          ratingsSource: probs.ratingsSource,
          sport: 'Baloncesto',
          league: 'NBA',
          game: `${m.home.name} vs ${m.away.name}`,
          gameDate,
          type: '🏀 VISITANTE DIRECTO (NBA)',
          pick: `Victoria ${m.away.name}`,
          prob: `${probs.awayWinProb}%`,
          odds: mlOdds,
          edgeVal: ev,
          edgeStr: `+${ev}% EV vs Cuota | Prob: ${probs.awayWinProb}%`,
          argument: `Ventaja de visitante proyectada en ${probs.awayExpectedScore} pts frente a ${probs.homeExpectedScore} pts locales, con valor frente a la cuota de underdog.`,
          mcStats: null, // A1 2026-11-18: sin Monte Carlo real para NBA; null hace que el Voto 2 se abstenga.
          match: m,
          // Igual que el ML local (A1): el Voto 1 ML lee
          // probs.homeWinProb/awayWinProb en el nivel superior; se mantiene
          // f5 (lo usa el cálculo de effectiveProb) y se exponen las probs reales.
          probs: { f5: { homeMl: probs.homeWinProb, awayMl: probs.awayWinProb }, homeWinProb: probs.homeWinProb, awayWinProb: probs.awayWinProb }
        });
      }
    }
  });

  // ================= D. TRIBUNAL DE CONSENSO Y ORDENAMIENTO ESTRICTO POR EFECTIVIDAD =================
  rawOpportunities.forEach(opp => {
    opp.isToday = isMatchTodayInCdmx(opp.gameDate);
    resolveOddsProvenance(opp);
    if (opp.oddsSource==='espn' && Object.hasOwn(opp.match ?? {},'espnBook') &&
        ['moneyline','total','spread'].includes(parsePickMarket(opp.pick,opp.type,opp.market).kind)) {
      opp.espnPrice=entryPrice(opp);
    }
    // R7 (2026-11-24): procedencia sharp DESPUÉS del tier final, no antes:
    // solo un precio 'market' lleva sharpBook/isPinnacle (ver attachSharpBookmaker).
    attachSharpBookmaker(opp);

    // Calibración Bayesiana de Platt por deporte para corregir sesgos de cola
    const rawP = probabilityPct(opp.prob);
    if (rawP == null) {
      opp.prob = null;
      opp.evPct = null;
      return;
    }
    const calibrated = applyPlattCalibration(rawP, opp.sport);
    opp.rawProb = opp.prob;
    opp.prob = `${calibrated}%`;

    // El precio sin margen solo sirve para comparar probabilidades. El pago
    // por acertar es la cuota ofrecida. Nunca usar una cuota teórica para aprobar.
    const marketNoVig = Number.isFinite(opp.marketNoVigProb) ? opp.marketNoVigProb
      : opp.oddsSource === 'espn' ? espnNoVigProb(opp) : NaN;
    const paired = marketNoVig > 0 && marketNoVig < 100;
    // Con un solo lado se conoce únicamente la probabilidad implícita.
    // Aplicar el mismo límite de riesgo sin inventar el margen de la casa.
    const guard = paired ? marketNoVig : 100 / (offeredPrice(opp) ?? NaN);
    opp.marketOutlier = !isPlayerIndividualProp(opp) && isModelOutlier(calibrated, guard, MAX_MODEL_MARKET_GAP_PP);
    opp.marketEdgePp = paired ? calibrated - marketNoVig : null;
    opp.fairOdds = paired ? Number((100 / marketNoVig).toFixed(2)) : null;
    opp.evNoVig = false;
    opp.evPct = opp.evOfferedPct = offeredEV(opp, calibrated);
    const honestEdge = edgePp(calibrated, offeredPrice(opp));
    opp.edgeContext = opp.edgeStr;
    if (Number.isFinite(honestEdge)) {
      opp.edgeVal = Number(honestEdge.toFixed(2));
      const evText = opp.evPct === null ? 'sin estimar' : `${opp.evPct >= 0 ? '+' : ''}${opp.evPct.toFixed(1)}%`;
      opp.edgeStr = `Edge ${honestEdge >= 0 ? '+' : ''}${honestEdge.toFixed(1)} pp | EV ${evText}`;
    }

    opp.consensus = evaluateEnsembleConsensus({
      sport: opp.sport,
      match: opp.match || {},
      probs: opp.probs || {},
      mcStats: opp.mcStats,
      pickType: opp.type,
      pick: opp.pick,
      edgeVal: opp.edgeVal,
      prob: opp.prob,
      odds: opp.odds
    });

    opp.confidence = getConfidenceTier({
      probPct: calibrated,
      odds: opp.evPct === null ? null : offeredPrice(opp),
      votesPassed: opp.consensus?.votesPassed || 0,
      oddsSource: opp.oddsSource
    });

    // Auditoría Cualitativa & Big Data de Tipster Pro (Fatiga, Clima, Motivación)
    opp.tipsterAudit = auditCandidateAsTipsterPro(opp);
  });

  // GAP 3 (2026-11-24): fail-closed en el builder. Una oportunidad sin precio
  // real (hasRealPrice: 'market' | 'espn' | 'propline') NO se genera: se
  // descarta aquí, después de resolveOddsProvenance —que es donde la
  // procedencia queda definitiva (un 'market' pre-fijado puede bajar a
  // 'espn'/'model', y un prop puede subir a 'propline')— y antes de
  // clasificar. Antes estas oportunidades se generaban con cuota inventada
  // y se vetaban después en C3 (odds_model) o P4 (no_market_odds); esas
  // reglas NO se tocan y quedan como red de seguridad para cualquier
  // oportunidad que llegue por otra vía. /futuro y /cheatsheet solo leen
  // approvedOpps (siempre con precio real), así que no dependen de las
  // oportunidades model-only descartadas aquí.
  for (let i = rawOpportunities.length - 1; i >= 0; i--) {
    if (!hasRealPrice(rawOpportunities[i])) rawOpportunities.splice(i, 1);
  }

  // Candado de Certeza Inquebrantable:
  // Solo se aprueban selecciones con mínimo 2 de 3 votos del Tribunal.
  // Veto preventivo si hay trampa institucional detectada por RLM.
  // Para Spreads/Totales se exige prob >= 55.5% y para 1X2/ML/BTTS prob >= 60.0%
  //
  // MODO PAPER (2026-11-10): la decisión de aprobar vive en classifyOpportunity
  // para que el motivo del veto quede registrado. Las condiciones y el orden
  // son EXACTAMENTE los del filtro original: esto solo observa, no cambia
  // qué se aprueba. Los 5 candados y la matemática quedan intactos.
  const vetoedOpps = [];
  const approvedOpps = rawOpportunities.filter(opp => {
    const verdict = classifyOpportunity(opp);
    if (!verdict.approved) {
      vetoedOpps.push({ ...opp, vetoReason: verdict.vetoReason, vetoDetail: verdict.vetoDetail });
      return false;
    }
    return true;
  });

  // ORDENAMIENTO 100% BASADO EN MÁXIMA PROBABILIDAD DE ACIERTO Y EFECTIVIDAD:
  // 1) Partidos de HOY (CDMX) van primero para ejecutarse de inmediato en la jornada activa
  // 2) PRIORIDAD MÁXIMA POR DINERO INTELIGENTE (RLM CONFIRMADO):
  //    Si una selección cuenta con confirmación de sindicatos/sharps que movieron la línea
  //    institucionalmente a favor de nuestro pick frente al público, se antepone prioritariamente.
  // 3) PRIORIDAD DE EQUIPO: Mercados completos de equipo (Sides, Spreads, Totales, BTTS, F5)
  //    van antes que los Player Props individuales de jugadores para no canibalizar el Top Slate.
  // 4) Mayor probabilidad de acierto calibrada (la efectividad es la prioridad absoluta del sistema)
  // 5) Desempate Tipster Pro por Grado Cualitativo (A+ > A > B+)
  // 6) Desempate por Unanimidad del Tribunal (3/3 antes que 2/3)
  // 7) Desempate final por mayor ventaja matemática (+EV Edge)
  approvedOpps.sort((a, b) => {
    if (a.isToday !== b.isToday) {
      return a.isToday ? -1 : 1;
    }

    // 2) PRIORIDAD MÁXIMA INSTITUCIONAL POR RLM (DINERO INTELIGENTE CONFIRMADO)
    const aHasRlm = Boolean(a.consensus?.rlmInfo?.isRlmDetected && a.consensus?.rlmInfo?.rlmType === 'FAVORABLE');
    const bHasRlm = Boolean(b.consensus?.rlmInfo?.isRlmDetected && b.consensus?.rlmInfo?.rlmType === 'FAVORABLE');
    if (aHasRlm !== bHasRlm) {
      return bHasRlm ? 1 : -1;
    }

    // 3) CANDADO DE PRIORIDAD INSTITUCIONAL: Mercados de EQUIPO antes que Player Props individuales
    const aIsProp = isPlayerIndividualProp(a);
    const bIsProp = isPlayerIndividualProp(b);
    if (aIsProp !== bIsProp) {
      return aIsProp ? 1 : -1;
    }

    const probDiff = (parseFloat(b.prob) || 0) - (parseFloat(a.prob) || 0);
    if (Math.abs(probDiff) >= 1.2) {
      return probDiff;
    }

    // Desempate Tipster Pro por Grado Cualitativo (A+ > A > B+)
    const gradeWeight = { 'A+': 3, 'A': 2, 'B+': 1 };
    const aGrade = gradeWeight[a.tipsterAudit?.grade] || 1;
    const bGrade = gradeWeight[b.tipsterAudit?.grade] || 1;
    if (aGrade !== bGrade) {
      return bGrade - aGrade;
    }

    if (b.consensus.votesPassed !== a.consensus.votesPassed) {
      return b.consensus.votesPassed - a.consensus.votesPassed;
    }
    return (b.edgeVal || 0) - (a.edgeVal || 0);
  });

  // Filtrar las que no se hayan enviado aún a Telegram (a menos que se use isForce)
  const eligibleForTop = isForce
    ? approvedOpps
    : approvedOpps.filter(pick => !sentCache[pick.id] || sentCache[pick.id].dispatchedToTelegram === false);

  const topSlate = [];
  const gamePicksMap = new Map();

  function getPickMarketCategory(p) {
    if (isPlayerIndividualProp(p)) {
      return 'PROPS';
    }
    const type = (p.type || '').toUpperCase();
    const pickText = (p.pick || '').toLowerCase();
    if (
      type.includes('TOTALES') ||
      type.includes('OVER') ||
      type.includes('UNDER') ||
      type.includes('AMBOS EQUIPOS ANOTAN') ||
      type.includes('BTTS') ||
      pickText.includes('over ') ||
      pickText.includes('under ') ||
      pickText.includes('ambos equipos')
    ) {
      return 'TOTALS';
    }
    return 'SIDE';
  }

  // SELECCIÓN PURAMENTE POR MÉRITO Y PROBABILIDAD DE ACIERTO:
  // Cero cuotas artificiales de deportes.
  // Regla dinámica por partido: Si un juego ofrece 2 selecciones de alto valor en mercados independientes
  // (ej. Ganador/Hándicap + Totales/BTTS/Props), ambas se aprueban para aprovechar la oportunidad completa.
  // Solo se limita si intentaran entrar selecciones redundantes o contradictorias del mismo mercado.
  for (const pick of eligibleForTop) {
    if (topSlate.length >= maxPicksToSend) break;
    if (topSlate.some(p => p.id === pick.id)) continue;

    const isPickProp = isPlayerIndividualProp(pick);

    // CANDADO 1: FILTRO DE CUOTA RENTABLE EN PROPS INDIVIDUALES (>= 1.65)
    // Cuotas bajas (como 1.30, 1.40, 1.50) quedan terminantemente prohibidas en Telegram para props
    const pickOddsNum = observedOdds(pick.odds);
    if (isPickProp && pickOddsNum < 1.65) {
      continue;
    }

    // CANDADO 2: CUPO MÁXIMO ESTRICTO PARA PLAYER PROPS INDIVIDUALES
    // Máximo 1 Player Prop (o 2 si la jornada ampliada de fin de semana es de 10) en todo el Top Slate de Telegram
    // Garantiza que el 75%-85% de la cartelera sean apuestas de EQUIPO (Moneylines, Spreads, Totales, BTTS)
    const maxPropsAllowed = maxPicksToSend >= 10 ? 3 : 2;
    const currentPropsInSlate = topSlate.filter(p => isPlayerIndividualProp(p)).length;

    if (isPickProp && currentPropsInSlate >= maxPropsAllowed) {
      continue;
    }

    // CANDADO 3: PROTOCOLO ANTI-DNP
    // En el turno matutino o vespertino, se permiten props de la cartelera activa del turno (hasta 480 min / 8 horas).
    // Se descartan props que jueguen a más de 8 horas para evitar incertidumbre de alineaciones en días posteriores.
    if (isPickProp && pick.gameDate) {
      const gTime = new Date(pick.gameDate).getTime();
      const minsToStart = (gTime - Date.now()) / (1000 * 60);
      if (minsToStart > 480 || minsToStart < -15) {
        continue;
      }
    }

    const currentPicks = gamePicksMap.get(pick.game) || [];
    if (currentPicks.length === 0) {
      topSlate.push(pick);
      gamePicksMap.set(pick.game, [pick]);
    } else if (currentPicks.length === 1) {
      const existing = currentPicks[0];
      const existingCat = getPickMarketCategory(existing);
      const newCat = getPickMarketCategory(pick);

      // Evaluación bivariada con la matriz de correlación matemática
      const corr = getPairCorrelation(existing, pick);

      // Permitir segunda selección si es de un mercado complementario Y sin canibalización (no negativa)
      if (existingCat !== newCat && corr.synergyType !== 'NEGATIVA') {
        if (corr.synergyType === 'POSITIVA') {
          pick.correlationNote = corr.reason;
        }
        topSlate.push(pick);
        gamePicksMap.set(pick.game, [...currentPicks, pick]);
      }
    }
  }

  // Orden final del slate para el despacho a Telegram (RLM y mercados de equipo al frente)
  topSlate.sort((a, b) => {
    if (a.isToday !== b.isToday) {
      return a.isToday ? -1 : 1;
    }
    const aHasRlm = Boolean(a.consensus?.rlmInfo?.isRlmDetected && a.consensus?.rlmInfo?.rlmType === 'FAVORABLE');
    const bHasRlm = Boolean(b.consensus?.rlmInfo?.isRlmDetected && b.consensus?.rlmInfo?.rlmType === 'FAVORABLE');
    if (aHasRlm !== bHasRlm) {
      return bHasRlm ? 1 : -1;
    }
    const aIsProp = isPlayerIndividualProp(a);
    const bIsProp = isPlayerIndividualProp(b);
    if (aIsProp !== bIsProp) {
      return aIsProp ? 1 : -1;
    }
    const probDiff = (parseFloat(b.prob) || 0) - (parseFloat(a.prob) || 0);
    if (Math.abs(probDiff) >= 0.8) {
      return probDiff;
    }
    if (b.consensus.votesPassed !== a.consensus.votesPassed) {
      return b.consensus.votesPassed - a.consensus.votesPassed;
    }
    return (b.edgeVal || 0) - (a.edgeVal || 0);
  });

  return { rawOpportunities, approvedOpps, topSlate, vetoedOpps };
}

/**
 * Resuelve y califica Player Props de forma especializada contra APIs oficiales de boxscore (ESPN / MLB).
 * Si el jugador no disputó minutos (0 min / DNP), se califica automáticamente como 'void' (anulada).
 */
export async function resolvePlayerPropBoxscore(entry, matchedGame) {
  try {
    const isSoccer = entry.sport === 'Fútbol' || (entry.id && entry.id.startsWith('prop-soc-'));
    const isMlb = entry.sport === 'MLB' || (entry.id && entry.id.startsWith('prop-k-'));
    const isNfl = entry.sport === 'NFL' || (entry.id && entry.id.startsWith('prop-nfl-'));

    const stakeUnits = observedStake(entry.stakeUnits);
    const oddsDec = observedOdds(entry.odds ?? entry.placedOdds);
    const pickStr = String(entry.pick || '');
    const parsedLineMatch = pickStr.match(/(?:más de|over|menos de|under)\s*(\d+(?:\.\d+)?)/i);
    const parsedLine = parsedLineMatch ? parseFloat(parsedLineMatch[1]) : null;
    const isUnderPick = /(?:menos de|under)/i.test(pickStr);

    if (isSoccer) {
      const eventId = String(matchedGame.id).replace('soccer-', '');
      const leagueCode = matchedGame.leagueCode || 'mex.1';
      const url = `https://site.api.espn.com/apis/site/v2/sports/soccer/${leagueCode}/summary?event=${eventId}`;
      const res = await fetch(url);
      if (!res.ok) return null;
      const data = await res.json();

      const playerName = (entry.pick || entry.id || '').toLowerCase();
      let matchedPlayer = null;

      for (const r of (data.rosters || [])) {
        for (const p of (r.roster || [])) {
          const dName = (p.athlete?.displayName || '').toLowerCase();
          const sName = (p.athlete?.shortName || '').toLowerCase();
          const lName = (p.athlete?.lastName || '').toLowerCase();
          if (
            (dName && playerName.includes(dName)) ||
            (sName && playerName.includes(sName)) ||
            (lName && lName.length >= 4 && playerName.includes(lName))
          ) {
            matchedPlayer = p;
            break;
          }
        }
        if (matchedPlayer) break;
      }

      if (!matchedPlayer) return null;

      const appStat = matchedPlayer.stats?.find(s => s.name === 'appearances')?.value;
      const subIns = observedNumber(matchedPlayer.subIns);
      const isStarter = matchedPlayer.starter === true;
      const appearances = observedNumber(appStat);
      if (appearances === null && !isStarter && !(subIns > 0)) return null;
      const didPlay = appearances > 0 || isStarter || subIns > 0;

      if (!didPlay) {
        return {
          id: entry.id,
          sport: entry.sport || 'Fútbol',
          league: entry.league || 'Fútbol',
          type: entry.type || '⚽ PLAYER PROP',
          game: entry.game,
          gameDate: entry.gameDate,
          pick: entry.pick,
          prob: entry.prob,
          odds: entry.odds,
          stakeUnits,
          status: 'void',
          netUnits: 0,
          scoreDisplay: 'DNP (No jugó / Anulada)',
          resultDetails: `${matchedPlayer.athlete?.displayName} no disputó minutos. Apuesta reembolsada según reglas de bookmaker.`
        };
      }

      const sotStat = observedNumber(matchedPlayer.stats?.find(s => s.name === 'shotsOnTarget')?.value);
      const sotLine = parsedLine;
      if (!Number.isInteger(sotStat) || sotStat < 0 || sotLine === null) return null;
      const isWon = isUnderPick ? sotStat < sotLine : sotStat > sotLine;
      const status = sotStat === sotLine ? 'void' : (isWon ? 'won' : 'lost');

      return {
        id: entry.id,
        sport: entry.sport || 'Fútbol',
        league: entry.league || 'Fútbol',
        type: entry.type || '⚽ PLAYER PROP',
        game: entry.game,
        gameDate: entry.gameDate,
        pick: entry.pick,
        prob: entry.prob,
        odds: entry.odds,
        stakeUnits,
        status,
        netUnits: settledProfit(status, stakeUnits, oddsDec),
        scoreDisplay: `${sotStat} tiro(s) a puerta (Línea ${sotLine})`,
        resultDetails: `${matchedPlayer.athlete?.displayName}: ${sotStat} tiro(s) a puerta registrado(s) en marcadores oficiales.`
      };
    } else if (isMlb) {
      const gamePk = String(matchedGame.id).replace('mlb-', '');
      const url = `https://statsapi.mlb.com/api/v1/game/${gamePk}/boxscore`;
      const res = await fetch(url);
      if (!res.ok) return null;
      const data = await res.json();

      const allPlayers = [
        ...Object.values(data.teams?.home?.players || {}),
        ...Object.values(data.teams?.away?.players || {})
      ];

      const pitcherName = (entry.pick || entry.id || '').toLowerCase();
      let matchedPitcher = null;

      for (const p of allPlayers) {
        const fullName = (p.person?.fullName || '').toLowerCase();
        const lastName = (p.person?.lastName || '').toLowerCase();
        if (fullName && (pitcherName.includes(fullName) || (lastName && lastName.length >= 4 && pitcherName.includes(lastName)))) {
          matchedPitcher = p;
          break;
        }
      }

      if (!matchedPitcher) return null;

      const pitchingStats = matchedPitcher.stats?.pitching;
      if (!pitchingStats) return null;
      if (pitchingStats.inningsPitched === '0.0' && pitchingStats.battersFaced === 0) {
        return {
          id: entry.id,
          sport: 'MLB',
          league: 'Major League Baseball',
          type: entry.type || '🔥 PLAYER PROP (STRIKEOUTS)',
          game: entry.game,
          gameDate: entry.gameDate,
          pick: entry.pick,
          prob: entry.prob,
          odds: entry.odds,
          stakeUnits,
          status: 'void',
          netUnits: 0,
          scoreDisplay: 'DNP (No lanzó / Anulada)',
          resultDetails: `${matchedPitcher.person?.fullName} no registró entradas lanzadas. Apuesta anulada.`
        };
      }

      const strikeOuts = observedNumber(pitchingStats.strikeOuts);
      const line = parsedLine;
      if (!Number.isInteger(strikeOuts) || strikeOuts < 0 || line === null) return null;
      const isWon = isUnderPick ? strikeOuts < line : strikeOuts > line;
      const status = strikeOuts === line ? 'void' : (isWon ? 'won' : 'lost');

      return {
        id: entry.id,
        sport: 'MLB',
        league: 'Major League Baseball',
        type: entry.type || '🔥 PLAYER PROP (STRIKEOUTS)',
        game: entry.game,
        gameDate: entry.gameDate,
        pick: entry.pick,
        prob: entry.prob,
        odds: entry.odds,
        stakeUnits,
        status,
        netUnits: settledProfit(status, stakeUnits, oddsDec),
        scoreDisplay: `${strikeOuts} ponches (Línea ${line})`,
        resultDetails: `${matchedPitcher.person?.fullName}: ${strikeOuts} ponches en ${pitchingStats.inningsPitched} IP.`
      };
    } else if (isNfl) {
      const eventId = String(matchedGame.id).replace('nfl-', '');
      const url = `https://site.api.espn.com/apis/site/v2/sports/football/nfl/summary?event=${eventId}`;
      const res = await fetch(url);
      if (!res.ok) return null;
      const data = await res.json();

      const pickLower = pickStr.toLowerCase();
      let matchedAthlete = null;
      let passYardsIdx = -1;

      for (const team of (data.boxscore?.players || [])) {
        for (const cat of (team.statistics || [])) {
          if (cat.name !== 'passing') continue;
          const idx = (cat.keys || []).indexOf('passingYards');
          if (idx === -1) continue;
          for (const ath of (cat.athletes || [])) {
            const dName = (ath.athlete?.displayName || '').toLowerCase();
            const sName = (ath.athlete?.shortName || '').toLowerCase();
            if ((dName && pickLower.includes(dName)) || (sName && pickLower.includes(sName))) {
              matchedAthlete = ath;
              passYardsIdx = idx;
              break;
            }
          }
          if (matchedAthlete) break;
        }
        if (matchedAthlete) break;
      }

      if (!matchedAthlete || passYardsIdx === -1) return null;
      const rawYards = observedNumber(String(matchedAthlete.stats?.[passYardsIdx] ?? '').replace(/,/g, ''));
      if (!Number.isFinite(rawYards) || parsedLine === null) return null;

      if (rawYards === parsedLine) {
        return {
          id: entry.id,
          sport: 'NFL',
          league: entry.league || 'NFL',
          type: entry.type || '🏈 PLAYER PROP (YARDAS POR PASE QB)',
          game: entry.game,
          gameDate: entry.gameDate,
          pick: entry.pick,
          prob: entry.prob,
          odds: entry.odds,
          stakeUnits,
          status: 'void',
          netUnits: 0,
          scoreDisplay: `${rawYards} yardas por pase (Push en ${parsedLine})`,
          resultDetails: `${matchedAthlete.athlete?.displayName}: ${rawYards} yardas por pase exactas en la línea ${parsedLine}.`
        };
      }

      const isWon = isUnderPick ? rawYards < parsedLine : rawYards > parsedLine;
      return {
        id: entry.id,
        sport: 'NFL',
        league: entry.league || 'NFL',
        type: entry.type || '🏈 PLAYER PROP (YARDAS POR PASE QB)',
        game: entry.game,
        gameDate: entry.gameDate,
        pick: entry.pick,
        prob: entry.prob,
        odds: entry.odds,
        stakeUnits,
        status: isWon ? 'won' : 'lost',
        netUnits: settledProfit(isWon ? 'won' : 'lost', stakeUnits, oddsDec),
        scoreDisplay: `${rawYards} yardas por pase (Línea ${parsedLine})`,
        resultDetails: `${matchedAthlete.athlete?.displayName}: ${rawYards} yardas por pase en marcador oficial ESPN.`
      };
    }

    return null;
  } catch (err) {
    console.error('Aviso en resolvePlayerPropBoxscore:', err.message);
    return null;
  }
}

/**
 * 4. AUDITORÍA FORENSE Y CORTE DE CAJA OFICIAL DE ALERTAS ENVIADAS A TELEGRAM
 * Verifica los pronósticos reales guardados en el Cloud Ledger contra marcadores oficiales de ESPN y MLB,
 * actualiza Elo dinámico, aplica castigos a equipos fallidos y envía el Corte de Caja al grupo.
 */
export async function runDailyTelegramAudit(options = {}) {
  const isDryRun = options.dryRun || process.argv.includes('--dry-run');
  const sendToTelegram = options.sendToTelegram !== undefined ? options.sendToTelegram : true;
  const sendWeeklyAudit = options.sendWeeklyAudit !== undefined ? options.sendWeeklyAudit : (process.argv.includes('--weekly') || process.argv.includes('--semanal'));
  const forceResend = options.forceAudit || process.argv.includes('--audit');
  const providedCache = options.ledger || await loadCloudLedger();
  const targetChatId = options.targetChatId || options.chatId || null;

  // Descargar marcadores oficiales de ayer y hoy de forma desacoplada con Promise.allSettled
  const scheduleResults = await Promise.allSettled([
    fetchDailySchedule('futbol', 'ayer'),
    fetchDailySchedule('futbol', 'hoy'),
    fetchDailySchedule('mlb', 'ayer'),
    fetchDailySchedule('mlb', 'hoy'),
    fetchDailySchedule('nfl', 'ayer'),
    fetchDailySchedule('ncaaf', 'ayer'),
    fetchDailySchedule('nba', 'ayer'),
    fetchDailySchedule('nba', 'hoy')
  ]);

  const [soccerYest, soccerToday, mlbYest, mlbToday, nflWeek, ncaafWeek, nbaYest, nbaToday] = scheduleResults.map(r =>
    r.status === 'fulfilled' && Array.isArray(r.value) ? r.value : []
  );

  const allFetchedMatches = [
    ...soccerYest,
    ...soccerToday,
    ...mlbYest,
    ...mlbToday,
    ...nflWeek,
    ...ncaafWeek,
    ...nbaYest,
    ...nbaToday
  ].filter(Boolean);
  const allCompletedMatches = allFetchedMatches.filter(m => m.isCompleted);
  const allPostponedMatches = allFetchedMatches.filter(m => m.isPostponed);

  // Un pick solo pertenece a un partido si coincide el ID exacto o los equipos Y la fecha (±18h)
  const belongsTo = (entry, m) => {
    if (entry.id && m.id && (entry.id === m.id || entry.id.endsWith(`-${m.id}`) || entry.id.includes(`-${m.id}-`))) return true;
    const eHome = entry.homeName || (entry.game ? entry.game.split(' vs ')[0] : '');
    const eAway = entry.awayName || (entry.game ? entry.game.split(' vs ')[1] : '');
    if (!eHome || !eAway || !isTeamMatch(eHome, m.home?.name) || !isTeamMatch(eAway, m.away?.name)) return false;
    const eTs = new Date(entry.gameDate).getTime();
    const mTs = new Date(m.gameDate || m.date).getTime();
    if (!Number.isFinite(eTs) || !Number.isFinite(mTs)) return false;
    return Math.abs(eTs - mTs) <= 18 * 60 * 60 * 1000;
  };

  const ledgerEntries = Object.keys(providedCache)
    .filter(k => k !== '_meta' && providedCache[k] && typeof providedCache[k] === 'object')
    .map(k => providedCache[k]);

  const newlyGraded = [];
  const allAuditedRecent = [];
  const pendingStillPlaying = [];
  const runtimePenalties = {};
  let ledgerModified = false;

  for (const entry of ledgerEntries) {
    const isPickProp = isPlayerIndividualProp(entry);

    // Buscar si el partido ya finalizó oficialmente
    const matchedGame = allCompletedMatches.find(m => belongsTo(entry, m));

    // Partido pospuesto/cancelado: la apuesta se anula (stake devuelto) en lugar de quedar pendiente para siempre
    if (!matchedGame && (!entry.status || entry.status === 'pending') && !entry.audited) {
      const postponed = allPostponedMatches.find(m => belongsTo(entry, m));
      if (postponed) {
        const voided = {
          ...entry,
          status: 'void',
          netUnits: 0,
          scoreDisplay: 'Partido pospuesto/cancelado (Anulada)',
          resultDetails: `Estado oficial: ${postponed.statusName || 'Pospuesto'}`,
          audited: true,
          auditedAt: Date.now()
        };
        providedCache[entry.id] = voided;
        ledgerModified = true;
        updatePickLedgerResult(voided);
        allAuditedRecent.push(voided);
        if (!entry.reportedInTelegram || forceResend) newlyGraded.push(voided);
        continue;
      }
    }

    if (matchedGame) {
      let graded = null;
      if (isPickProp && (!entry.status || entry.status === 'pending')) {
        graded = await resolvePlayerPropBoxscore(entry, matchedGame);
      }
      if (!graded) {
        graded = gradeOfficialPick(entry, matchedGame);
      }
      if (graded) {
        const wasAlreadyReported = Boolean(entry.reportedInTelegram);
        
        // Auto-CLV Institucional (The Odds API - Pinnacle Closing Line Vig-Free)
        let clvData = null;
        if (!entry.closingOdds || entry.clvPct === undefined || entry.clvPct === null) {
          try {
            clvData = await fetchClosingOddsForPick(entry);
          } catch (e) {
            console.warn(`Aviso extrayendo Auto-CLV para ${entry.pick}:`, e.message);
          }
        }

        const placedOddsVal = parseFloat(entry.odds || entry.placedOdds);
        let finalClosing = clvData?.closingOdds || (entry.closingOdds ? parseFloat(entry.closingOdds) : null);
        let finalClosingNoVig = clvData?.closingOddsNoVig || (entry.closingOddsNoVig ? parseFloat(entry.closingOddsNoVig) : null);
        let finalClvPct = clvData?.clvPct !== undefined ? clvData.clvPct : (entry.clvPct !== undefined ? entry.clvPct : null);
        let finalBeatClosing = clvData?.beatClosingLine !== undefined ? clvData.beatClosingLine : (entry.beatClosingLine !== undefined ? entry.beatClosingLine : null);

        if (finalClosing && placedOddsVal > 1 && (finalClvPct === null || finalClvPct === undefined || finalBeatClosing === null)) {
          // Sin precios complementarios, conservar el valor sin margen desconocido.
          finalClvPct = Number((((placedOddsVal / finalClosing) - 1) * 100).toFixed(1));
          finalBeatClosing = finalClvPct > 0;
        }

        const updatedEntry = {
          ...entry,
          ...graded,
          audited: true,
          reportedInTelegram: wasAlreadyReported,
          auditedAt: entry.auditedAt || Date.now(),
          closingOdds: finalClosing ? finalClosing.toFixed(2) : null,
          closingOddsNoVig: finalClosingNoVig ? finalClosingNoVig.toFixed(2) : null,
          clvPct: finalClvPct !== null ? finalClvPct.toString() : null,
          beatClosingLine: finalBeatClosing,
          clvStatus: finalBeatClosing !== null 
            ? (finalBeatClosing ? `✅ Éxito Cuantitativo (+${finalClvPct}% CLV)` : `⚠️ Línea no superada (${finalClvPct}% CLV)`)
            : null
        };
        providedCache[entry.id] = updatedEntry;
        ledgerModified = true;
        // PASO 2 & 3: Sincronización automática de resultados cerrados al ledger en disco
        updatePickLedgerResult(updatedEntry);

        const sportCode = (updatedEntry.sport === 'Fútbol' || updatedEntry.sport === 'futbol') ? 'futbol' : updatedEntry.sport.toLowerCase();
        updateDynamicElo(sportCode, updatedEntry.homeName, updatedEntry.awayName, updatedEntry.homeScore, updatedEntry.awayScore);

        if (updatedEntry.status === 'lost' && updatedEntry.failedTeam) {
          runtimePenalties[updatedEntry.failedTeam] = (runtimePenalties[updatedEntry.failedTeam] || 0) + 6;
        }

        allAuditedRecent.push(updatedEntry);
        if (!wasAlreadyReported || forceResend) {
          newlyGraded.push(updatedEntry);
        }
        continue;
      }
    }

    if (entry.audited && entry.status && entry.status !== 'pending') {
      allAuditedRecent.push(entry);
      if (entry.status === 'lost' && entry.failedTeam) {
        runtimePenalties[entry.failedTeam] = (runtimePenalties[entry.failedTeam] || 0) + 6;
      }
      if (!entry.reportedInTelegram || forceResend) {
        newlyGraded.push(entry);
      }
    } else {
      pendingStillPlaying.push(entry);
    }
  }

  // ================= MODO PAPER: CALIFICACIÓN DE PICKS PAPER EN PRODUCCIÓN =================
  // Los picks paper viven SOLO en _meta.paperLedger (nunca como entradas del
  // cache real): así no contaminan el récord real, el refit Platt ni las
  // penalizaciones. Se califican con los mismos partidos oficiales y el mismo
  // gradeOfficialPick; los calificados se acumulan en _meta.paperReport y
  // salen del stash (el espejo Telegram guarda el registro completo).
  let paperReport = null;
  try {
    const paperStash = providedCache._meta?.paperLedger;
    if (Array.isArray(paperStash) && paperStash.length > 0) {
      const paperEntries = paperStash.map(expandPaperEntry).filter(Boolean);
      const stillPending = [];
      const newlyGradedPaper = [];
      for (const entry of paperEntries) {
        if (entry.status !== 'PENDING') { stillPending.push(entry); continue; }
        const withOdds = { ...entry, odds: entry.placedOdds };
        const matchedGame = allCompletedMatches.find(m => belongsTo(withOdds, m));
        if (!matchedGame) {
          const postponed = allPostponedMatches.find(m => belongsTo(withOdds, m));
          if (postponed) {
            newlyGradedPaper.push({ ...entry, status: 'CLOSED', result: 'PUSH', score: 'Pospuesto', pnlUnits: 0, closedAt: new Date().toISOString(), closedBy: 'paper-audit' });
          } else {
            stillPending.push(entry);
          }
          continue;
        }
        let graded = null;
        if (isPlayerIndividualProp(entry)) {
          try { graded = await resolvePlayerPropBoxscore(withOdds, matchedGame); } catch (e) { graded = null; }
        }
        if (!graded) graded = gradeOfficialPick(withOdds, matchedGame);
        if (!graded) { stillPending.push(entry); continue; }
        const res = graded.status === 'won' ? 'WON' : (graded.status === 'void' ? 'PUSH' : 'LOST');
        const netUnits = Number.isFinite(graded.netUnits) ? Number(graded.netUnits.toFixed(2)) : null;
        newlyGradedPaper.push({ ...entry, status: 'CLOSED', result: res, score: graded.scoreDisplay || `${matchedGame.homeScore}-${matchedGame.awayScore}`, pnlUnits: netUnits, closedAt: new Date().toISOString(), closedBy: 'paper-audit' });
      }
      if (newlyGradedPaper.length > 0) {
        if (!providedCache._meta) providedCache._meta = {};
        providedCache._meta.paperReport = accumulatePaperReport(providedCache._meta.paperReport || null, newlyGradedPaper);
        ledgerModified = true;
      }
      if (!providedCache._meta) providedCache._meta = {};
      providedCache._meta.paperLedger = stillPending.map(compactPaperEntry);
      paperReport = providedCache._meta.paperReport || null;
    } else if (providedCache._meta?.paperReport) {
      paperReport = providedCache._meta.paperReport;
    }
  } catch (err) {
    console.warn('Aviso calificando picks paper:', err.message);
  }

  // Filtrar para el reporte diario: el Corte de Caja debe ser estrictamente de las apuestas/picks de un día antes
  // Se calcula la fecha de "ayer" en zona horaria CDMX y una ventana máxima de 36 horas
  const cdmxTodayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
  const [ty, tm, td] = cdmxTodayStr.split('-').map(Number);
  const todayUtc = new Date(Date.UTC(ty, tm - 1, td));
  const yestUtc = new Date(todayUtc);
  yestUtc.setUTCDate(yestUtc.getUTCDate() - 1);
  const cdmxYesterdayStr = yestUtc.toISOString().slice(0, 10);

  const getCdmxDate = (dateVal) => {
    if (!dateVal) return null;
    const d = new Date(dateVal);
    return isNaN(d.getTime()) ? null : d.toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
  };

  const nowMs = Date.now();
  const maxAgeHours = 36; // Ventana máxima: 36 horas cubre la jornada de ayer y la madrugada de hoy
  const picksToReport = [];

  for (const p of newlyGraded) {
    // REGLA CRÍTICA: El Corte de Caja debe basarse ÚNICAMENTE en picks efectivamente enviados a Telegram
    const isTelegramPick = p.dispatchedToTelegram === true || p.source === 'telegram';
    if (!isTelegramPick) {
      // Pick del Portal Web o Radar no enviado al chat de Telegram:
      // Se archiva en el ledger para que no ensucie el Corte de Caja diario
      if (providedCache[p.id]) {
        providedCache[p.id].reportedInTelegram = true;
        ledgerModified = true;
      }
      continue;
    }

    const gameCdmxDate = getCdmxDate(p.gameDate);
    const pickCdmxDate = getCdmxDate(p.timestamp);

    // Antigüedad del partido o pick en horas
    const gameMs = p.gameDate ? new Date(p.gameDate).getTime() : (p.timestamp || 0);
    const hoursSinceGame = (nowMs - gameMs) / (1000 * 60 * 60);

    // ¿Pertenece a la jornada de ayer (CDMX)? (Emitido ayer entre mañana/tarde o jugado ayer)
    const isSentYesterday = (pickCdmxDate === cdmxYesterdayStr);
    const isPlayedYesterday = (gameCdmxDate === cdmxYesterdayStr);
    const isRecentGame = !isNaN(hoursSinceGame) && hoursSinceGame >= 0 && hoursSinceGame <= maxAgeHours;
    const isOlderThanYesterday = gameCdmxDate && (gameCdmxDate < cdmxYesterdayStr) && hoursSinceGame > maxAgeHours;

    if (isOlderThanYesterday) {
      // Es un partido viejo anterior a ayer.
      // Se archiva en el ledger como auditado para no enviarlo en el corte diario ni dejarlo pendiente.
      if (providedCache[p.id]) {
        providedCache[p.id].reportedInTelegram = true;
        ledgerModified = true;
      }
      continue;
    }

    if (isSentYesterday || isPlayedYesterday || isRecentGame) {
      picksToReport.push(p);
    } else {
      // Si no cumple el criterio de temporalidad de ayer, archivar
      if (providedCache[p.id]) {
        providedCache[p.id].reportedInTelegram = true;
        ledgerModified = true;
      }
    }
  }
  let won = 0;
  let lost = 0;
  let push = 0;
  let totalStaked = 0;
  let netUnits = 0;

  let dailyComplete = true;
  picksToReport.forEach(p => {
    const st = observedStake(p.stakeUnits);
    const nu = observedNumber(p.netUnits);
    if (p.status !== 'void' && (st === null || nu === null || !observedOdds(p.odds ?? p.placedOdds))) dailyComplete = false;
    if (p.status === 'won') {
      won++;
      totalStaked += st;
      netUnits += nu;
    } else if (p.status === 'lost') {
      lost++;
      totalStaked += st;
      netUnits += nu;
    } else {
      push++;
    }
  });

  const resolvedCount = won + lost;
  const winRate = resolvedCount > 0 ? ((won / resolvedCount) * 100).toFixed(0) : '0';
  const roi = totalStaked > 0 ? ((netUnits / totalStaked) * 100).toFixed(1) : '0.0';
  const netSign = netUnits >= 0 ? '+' : '';
  const roiSign = parseFloat(roi) >= 0 ? '+' : '';

  let auditSent = false;
  if (sendToTelegram && picksToReport.length > 0) {
    const lines = picksToReport.slice(0, 25).map(p => {
      const icon = p.status === 'won' ? '✅' : (p.status === 'void' ? '➖' : '❌');
      const unitStr = observedNumber(p.netUnits) === null ? '—' : p.status === 'void' ? '`0.00u (Push)`' : `\`${p.netUnits >= 0 ? '+' : ''}${Number(p.netUnits).toFixed(2)}u\``;
      const clvLine = p.closingOdds ? ` | 🏁 Cierre: \`${p.closingOdds}\`${p.clvPct ? ` (${p.beatClosingLine ? '+' : ''}${p.clvPct}% CLV)` : ''}` : '';
      return `${icon} *${p.sport}:* ${p.game}\n   👉 _${p.pick}_ | \`${p.scoreDisplay}\` | ${unitStr}${clvLine}`;
    });
    if (picksToReport.length > 25) {
      lines.push(`_...y ${picksToReport.length - 25} pronóstico(s) adicional(es) de la jornada de ayer._`);
    }

    const penalizedTeams = Object.keys(runtimePenalties);
    const memoryLine = penalizedTeams.length > 0
      ? `🧠 *Memoria Forense:* _Castigo matemático (-6%) activado en: ${penalizedTeams.join(', ')}._`
      : `🧠 *Memoria Forense:* _Elo actualizado sin castigos requeridos._`;

    const pendingLine = pendingStillPlaying.length > 0
      ? `\n⏳ *En espera de juego:* _${pendingStillPlaying.length} selección(es) programada(s) en Memoria._`
      : '';

    const reportMsg = [
      `📊 *CORTE DE CAJA OFICIAL — AUDITORÍA STATS-AI PRO* 📊`,
      `🗓️ *Balance de Alertas Enviadas Ayer a Telegram (${cdmxYesterdayStr})*`,
      ``,
      ...lines,
      ``,
      `📈 *BALANCE CONTABLE (CRITERIO DE KELLY):*`,
      `🎯 *Récord Oficial:* \`${won} Ganadas - ${lost} Perdidas${push > 0 ? ` - ${push} Push` : ''} (${winRate}% Efectividad)\``,
      dailyComplete && resolvedCount ? `💼 *Unidades Netas:* \`${netSign}${netUnits.toFixed(2)} Unidades\`` : '*Unidades Netas:* Sin datos completos',
      dailyComplete && resolvedCount ? `💰 *ROI de la Jornada:* \`${roiSign}${roi}%\`` : '*ROI de la Jornada:* Sin datos completos',
      memoryLine + pendingLine,
      // Sección paper: simulación acumulada, separada del récord oficial.
      ...(paperReport ? paperReportSectionLines(paperReport) : [])
    ].join('\n');

    auditSent = await sendTelegramMessage(reportMsg, isDryRun, targetChatId);
    if (auditSent && !isDryRun) {
      picksToReport.forEach(p => {
        if (providedCache[p.id]) {
          providedCache[p.id].reportedInTelegram = true;
        }
      });
      ledgerModified = true;
    }
  }

  // ================= CORTE DE CAJA SEMANAL CONSOLIDADO (LUNES POR LA MAÑANA) =================
  let weeklyAuditSent = false;
  if (sendWeeklyAudit) {
    const now = Date.now();
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    const weeklyAudited = allAuditedRecent.filter(p => {
      const t = p.timestamp || p.auditedAt;
      return t && (now - t <= sevenDaysMs) && p.status && p.status !== 'pending';
    });

    if (weeklyAudited.length > 0) {
      const sportStats = {};
      let totalW = 0, totalL = 0, totalP = 0, totalStaked = 0, totalNet = 0;

      weeklyAudited.forEach(p => {
        const s = (p.sport || 'General').trim();
        if (!sportStats[s]) sportStats[s] = { won: 0, lost: 0, push: 0, netUnits: 0, staked: 0 };
        const st = observedStake(p.stakeUnits);
        const nu = observedNumber(p.netUnits);
        if (st === null || nu === null || !observedOdds(p.odds ?? p.placedOdds)) sportStats[s].incomplete = true;
        sportStats[s].staked += st;
        sportStats[s].netUnits += nu;
        totalStaked += st;
        totalNet += nu;

        if (p.status === 'won') {
          sportStats[s].won++;
          totalW++;
        } else if (p.status === 'lost') {
          sportStats[s].lost++;
          totalL++;
        } else {
          sportStats[s].push++;
          totalP++;
        }
      });

      const weeklyComplete = Object.values(sportStats).every(g => !g.incomplete);
      const sportLines = Object.keys(sportStats).map(s => {
        const st = sportStats[s];
        const sClean = s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        let icon = '🎯';
        if (sClean.includes('fut') || sClean.includes('soc')) icon = '⚽';
        else if (sClean.includes('mlb') || sClean.includes('beis')) icon = '⚾';
        else if (sClean.includes('nfl') || sClean.includes('americ')) icon = '🏈';
        const sNetSign = st.netUnits >= 0 ? '+' : '';
        return `${icon} *${s}:* \`${st.won}G - ${st.lost}P${st.push > 0 ? ` - ${st.push}E` : ''}\` | \`${st.incomplete ? '—' : sNetSign + st.netUnits.toFixed(2) + 'u'}\``;
      });

      const totalResolved = totalW + totalL;
      const winRate = totalResolved > 0 ? ((totalW / totalResolved) * 100).toFixed(0) : '0';
      const roi = totalStaked > 0 ? ((totalNet / totalStaked) * 100).toFixed(1) : '0.0';
      const netSign = totalNet >= 0 ? '+' : '';
      const roiSign = parseFloat(roi) >= 0 ? '+' : '';

      const weeklyReportMsg = [
        `🏛️ *CORTE DE CAJA SEMANAL CONSOLIDADO — STATS-AI PRO* 🏛️`,
        `🗓️ *Rendición de Cuentas de los Últimos 7 Días (Lunes de Auditoría)*`,
        ``,
        `📊 *DESGLOSE DE RENDIMIENTO POR DEPORTE:*`,
        ...sportLines,
        ``,
        `📈 *BALANCE GLOBAL ACUMULADO:*`,
        `🎯 *Récord Semanal:* \`${totalW} Ganadas - ${totalL} Perdidas${totalP > 0 ? ` - ${totalP} Push` : ''} (${winRate}% Efectividad)\``,
        weeklyComplete ? `💼 *Ganancia Neta:* \`${netSign}${totalNet.toFixed(2)} Unidades\`` : '*Ganancia Neta:* Sin datos completos',
        weeklyComplete ? `💰 *ROI Semanal:* \`${roiSign}${roi}%\`` : '*ROI Semanal:* Sin datos completos',
        `🏦 *Gestión de Banca (Kelly):* _${totalNet >= 0 ? 'Crecimiento sostenible de capital con varianza controlada.' : 'Preservación de banca y disciplina de control de riesgo activa.'}_`
      ].join('\n');

      weeklyAuditSent = await sendTelegramMessage(weeklyReportMsg, isDryRun, targetChatId);
      if (weeklyAuditSent && !isDryRun) {
        if (!providedCache._meta) providedCache._meta = {};
        const cdmxToday = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
        providedCache._meta.lastWeeklyAuditDate = cdmxToday;
        ledgerModified = true;
      }
    }
  }

  // Hidratar lecciones forenses en memoria de Node.js para que el Voto 3 del Tribunal las consulte de inmediato
  const cloudLessonsForMemory = allAuditedRecent
    .filter(p => p.status === 'lost')
    .map(p => ({
      id: `tg-lesson-${p.id}`,
      sport: (p.sport === 'Fútbol' || p.sport === 'futbol') ? 'futbol' : (p.sport || 'futbol').toLowerCase(),
      match: p.game,
      failedPick: p.pick,
      penaltyModifier: 6,
      lesson: `Auditoría Oficial: El modelo sobreestimó el pick "${p.pick}" en ${p.game} (Marcador Real: ${p.scoreDisplay}). Se activa penalización preventiva (-6%) sobre ${p.failedTeam || p.homeName}.`
    }));
  hydrateCloudLessons(cloudLessonsForMemory);

  // ================= AREA 11: SUGERENCIA DE RECALIBRACIÓN (PLATT SCALING) =================
  // R8 (2026-11-24): esto SOLO sugiere coeficientes; ya no recalibra el
  // despacho. Antes, recalibrateFromAudit mutaba PLATT_COEFFICIENTS en el
  // proceso (y la auditoría corre en el mismo proceso antes del despacho) y
  // persistía el resultado en `_meta.plattCoefficients`, que el siguiente
  // escaneo hidrataba: el despacho podía aplicar coeficientes no
  // documentados sin revisión. Ahora se calcula con persist:false y se
  // guarda como `plattCoefficientsSuggested` (solo lectura humana, futura R2).
  const mlbCal = recalibrateFromAudit(allAuditedRecent, 'mlb', { persist: false });
  const nflCal = recalibrateFromAudit(allAuditedRecent, 'nfl', { persist: false });
  const ncaafCal = recalibrateFromAudit(allAuditedRecent, 'ncaaf', { persist: false });
  const soccerCal = recalibrateFromAudit(allAuditedRecent, 'futbol', { persist: false });

  if (!providedCache._meta) providedCache._meta = {};
  providedCache._meta.plattCoefficientsSuggested = {
    mlb: mlbCal,
    nfl: nflCal,
    ncaaf: ncaafCal,
    futbol: soccerCal
  };
  ledgerModified = true;

  if (ledgerModified && !isDryRun) {
    await saveCloudLedger(providedCache);
  }

  return {
    auditSent,
    auditedPicks: allAuditedRecent,
    newlyGraded,
    pendingPicks: pendingStillPlaying,
    runtimePenalties,
    dynamicElo: getDynamicEloStore(),
    // R8: sugerencia de la auditoría (no la calibración aplicada en despacho).
    plattCoefficients: providedCache._meta.plattCoefficientsSuggested,
    summary: {
      total: picksToReport.length,
      won,
      lost,
      push,
      winRate: `${winRate}%`,
      netUnits: dailyComplete && resolvedCount ? Number(netUnits.toFixed(2)) : null,
      roi: dailyComplete && resolvedCount ? `${roiSign}${roi}%` : null
    }
  };
}

/**
 * Cruza los partidos de la programación con cuotas institucionales de Pinnacle / Bet365 en tiempo real.
 */
async function enrichMatchesWithSharpOdds(matches = [], sportKey = 'nfl') {
  if (!matches || matches.length === 0) return matches;
  try {
    const sharpEvents = await fetchPinnacleOdds(sportKey);
    if (!sharpEvents || sharpEvents.length === 0) return matches;

    let enrichedCount = 0;
    const stripAccents = (s = '') => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    const namesMatch = (a, b) => {
      const na = stripAccents(a);
      const nb = stripAccents(b);
      return (na.length >= 3 && nb.length >= 3 && (na === nb || na.includes(nb) || nb.includes(na))) || isTeamMatch(a, b);
    };
    const enriched = matches.map(m => {
      const hRaw = m.home?.baseName || m.home?.name || '';
      const aRaw = m.away?.baseName || m.away?.name || '';
      const gameTs = m.gameDate ? new Date(m.gameDate).getTime() : NaN;

      const candidates = sharpEvents.filter(s => {
        const sh = s.homeTeam || '';
        const sa = s.awayTeam || '';
        if (!namesMatch(sh, hRaw) || !namesMatch(sa, aRaw)) return false;
        // Mismo cruce en fechas distintas (series MLB, ida/vuelta): exigir proximidad de horario
        if (s.commenceTime && Number.isFinite(gameTs)) {
          return Math.abs(new Date(s.commenceTime).getTime() - gameTs) <= 15 * 60000;
        }
        return false;
      });
      if (!candidates.length) return m;
      if (candidates.length > 1) return { ...m, conflictingPrice: true };
      const matchedSharp = candidates[0];
      if (matchedSharp.conflict || !fresh(matchedSharp.observedAt, Date.now(), ESPN_ODDS_MAX_AGE_MS) ||
          (matchedSharp.updatedAt != null && !fresh(matchedSharp.updatedAt, Date.now(), ESPN_ODDS_MAX_AGE_MS))) {
        return { ...m, conflictingPrice: true };
      }

      enrichedCount++;
      const market = { ...(m.market || {}) };
      // Un proveedor nuevo no hereda precios o líneas del anterior.
      market.hasRealOdds = Boolean(matchedSharp.moneyline?.home && matchedSharp.moneyline?.away);
      for (const field of ['homeOdds','awayOdds','drawOdds','overOdds','underOdds','homeSpreadOdds','awaySpreadOdds',
        'homeSpreadPoint','awaySpreadPoint','vegasOverUnder','totalClose']) market[field] = null;
      market.sharpBookmaker = matchedSharp.bookmaker;
      market.isPinnacle = matchedSharp.isPinnacle;

      if (matchedSharp.moneyline?.home) {
        market.homeOdds = matchedSharp.moneyline.home.toString();
      }
      if (matchedSharp.moneyline?.away) {
        market.awayOdds = matchedSharp.moneyline.away.toString();
      }
      if (matchedSharp.moneyline?.draw) {
        market.drawOdds = matchedSharp.moneyline.draw.toString();
      }

      const vegas = { ...(m.vegas || {}), spreadHomeOdds:null, spreadAwayOdds:null, overOdds:null, underOdds:null };
      if (matchedSharp.spread?.homePoint !== null && matchedSharp.spread?.homePoint !== undefined) {
        vegas.spread = matchedSharp.spread.homePoint;
        market.homeSpreadPoint = vegas.spread;
        market.awaySpreadPoint = -vegas.spread;
        market.homeSpreadOdds = matchedSharp.spread.homeOdds ?? null;
        market.awaySpreadOdds = matchedSharp.spread.awayOdds ?? null;
        if (matchedSharp.spread.homeOdds) vegas.spreadHomeOdds = matchedSharp.spread.homeOdds.toString();
        if (matchedSharp.spread.awayOdds) vegas.spreadAwayOdds = matchedSharp.spread.awayOdds.toString();
      }
      if (matchedSharp.totals?.line !== null && matchedSharp.totals?.line !== undefined) {
        vegas.overUnder = matchedSharp.totals.line;
        if (matchedSharp.totals.overOdds) vegas.overOdds = matchedSharp.totals.overOdds.toString();
        if (matchedSharp.totals.underOdds) vegas.underOdds = matchedSharp.totals.underOdds.toString();
      }

      return {
        ...m,
        market,
        vegas,
        hasRealSpread: Boolean(m.hasRealSpread || (matchedSharp.spread?.homePoint !== null && matchedSharp.spread?.homePoint !== undefined)),
        hasRealTotal: Boolean(m.hasRealTotal || (matchedSharp.totals?.line !== null && matchedSharp.totals?.line !== undefined)),
        oddsFetchedAt: matchedSharp.observedAt,
        sharpValidated: true,
        sharpBook: matchedSharp.bookmaker
      };
    });

    if (enrichedCount > 0) {
      console.log(`🏛️ [Sharp Feed] ${enrichedCount} partidos de ${sportKey.toUpperCase()} validados con cuotas de ${sharpEvents[0]?.bookmaker || 'Pinnacle/Bet365'}.`);
    }
    return enriched;
  } catch (e) {
    console.warn(`[Sharp Feed] Error consultando cuotas de ${sportKey}:`, e.message);
    return matches;
  }
}

export async function enrichSoccerWithSharpOdds(soccerMatches = []) {
  if (!soccerMatches || soccerMatches.length === 0) return soccerMatches;

  // Regla 2026-11-17 (Tavo): las cuotas para registrar resultados son
  // PRIMERO de API-Sports (Pinnacle) y ESPN solo como respaldo. Antes este
  // enriquecimiento solo corría para 6 ligas (EPL, LaLiga, Champions, Liga MX,
  // Bundesliga, Serie A): las demás ligas (p. ej. Eliminatorias) nunca
  // consultaban API-Sports y se quedaban con precio ESPN o de modelo. El
  // comodín 'soccer' consulta el respaldo Pinnacle de API-Sports para TODAS
  // las ligas de la fecha; el loop de las 6 ligas después puede subir el
  // precio a The Odds API (también Pinnacle) donde haya saldo.
  let currentMatches = [...soccerMatches];
  currentMatches = await enrichMatchesWithSharpOdds(currentMatches, 'soccer');

  const leaguesToCheck = new Set();
  soccerMatches.forEach(m => {
    const l = (m.league || '').toLowerCase();
    if (l.includes('premier league')) leaguesToCheck.add('epl');
    else if (l.includes('la liga') || l.includes('laliga')) leaguesToCheck.add('laliga');
    else if (l.includes('champions league') || l.includes('uefa champions')) leaguesToCheck.add('champions');
    else if (l.includes('liga mx')) leaguesToCheck.add('ligamx');
    else if (l.includes('bundesliga')) leaguesToCheck.add('bundesliga');
    else if (l.includes('serie a')) leaguesToCheck.add('seriea');
  });

  for (const lKey of leaguesToCheck) {
    currentMatches = await enrichMatchesWithSharpOdds(currentMatches, lKey);
  }
  return currentMatches;
}

// 5. MOTOR PRINCIPAL DE EVALUACIÓN Y DESPACHO A TELEGRAM
export async function runAlertEngine(options = {}) {
  // Reutiliza el mismo motor, sin consultar la memoria privada ni ejecutar despachos.
  const monitorOnly = options.monitorOnly === true;
  const isDryRun = monitorOnly || options.dryRun || process.argv.includes('--dry-run');
  // MODO PAPER (2026-11-10): corre el motor completo pero NO despacha picks
  // reales. Registra emitidos + vetados en el ledger paper y manda el slate
  // paper al mismo destino que el despacho real (grupo por defecto; VIP
  // solo con --vip). Se activa con --paper, options.paper o PAPER_MODE=1
  // en Vercel (el cron de 9:30/3:30 corre en paper sin cambiar nada más).
  const isPaper = options.paper || process.argv.includes('--paper') || ['1', 'true'].includes(String(process.env.PAPER_MODE || '').toLowerCase());
  const isVerbose = options.verbose || process.argv.includes('--verbose');
  const isForce = options.force || process.argv.includes('--force');
  const forceAudit = options.audit || process.argv.includes('--audit');
  const isVipOnly = options.vip || process.argv.includes('--vip');
  const targetChatId = isVipOnly 
    ? (process.env.TELEGRAM_VIP_CHAT_ID || '1258878024') 
    : (options.chatId || null);

  const cdmxNow = new Date();
  const cdmxHour = parseInt(cdmxNow.toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', timeZone: 'America/Mexico_City' }), 10);
  const cdmxMinute = parseInt(cdmxNow.toLocaleTimeString('en-US', { hour12: false, minute: '2-digit', timeZone: 'America/Mexico_City' }), 10);
  const cdmxTimeDec = cdmxHour + (cdmxMinute / 60);
  const cdmxDateStr = cdmxNow.toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
  const cdmxDayOfWeek = cdmxNow.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'America/Mexico_City' });

  // En días regulares entre semana (Lunes, Martes, Miércoles, Viernes) se mantiene el cupo de hasta Top 6 por turno.
  // En días con cartelera de fútbol americano (Jueves con NFL TNF/NCAAF, y Sábados/Domingos con fin de semana completo),
  // el límite por turno se amplía hasta 10 selecciones, SIEMPRE Y CUANDO cumplan estrictamente todas las reglas del Tribunal.
  const isHighVolumeDay = cdmxDayOfWeek === 'Thu' || cdmxDayOfWeek === 'Sat' || cdmxDayOfWeek === 'Sun';
  const maxPicksToSend = options.maxPicks || (isHighVolumeDay ? 10 : 6);

  const shiftArg = process.argv.find(a => a.startsWith('--shift='));
  const cliShift = shiftArg ? shiftArg.split('=')[1] : null;
  const isWeekendNight = (cdmxDayOfWeek === 'Fri' || cdmxDayOfWeek === 'Sat') && cdmxHour >= 21;
  const isNightShift = options.shift === 'nocturno' || cliShift === 'nocturno' || process.argv.includes('--nocturno') || isWeekendNight;
  const isMorningShift = !isNightShift && (options.shift === 'matutino' || cliShift === 'matutino' || process.argv.includes('--matutino') || (cliShift !== 'vespertino' && options.shift !== 'vespertino' && cdmxTimeDec < 14.0));
  const isEveningShift = !isNightShift && !isMorningShift;

  const activeShiftType = isNightShift ? 'nocturno' : (isMorningShift ? 'matutino' : 'vespertino');

  const rangeArg = process.argv.find(a => a.startsWith('--range='));
  const defaultRange = isMorningShift ? 'hoy' : 'hoy_y_manana';
  // Horizontes calibrados para cero canibalización entre turnos:
  // - Matutino (9:30 AM): 6.0h (hasta 15:30 CDMX del mismo día)
  // - Vespertino (3:30 PM): 18.0h (hasta 09:30 CDMX del día siguiente)
  // - Nocturno fin de semana (11:00 PM Vie/Sáb): 10.5h (hasta 09:30 CDMX mañana siguiente)
  const defaultHorizon = isNightShift ? 10.5 : (isMorningShift ? 6.0 : 18.0);

  const dateRange = options.dateRange || (rangeArg ? rangeArg.split('=')[1] : defaultRange);
  const maxHoursAhead = options.maxHoursAhead !== undefined ? options.maxHoursAhead : defaultHorizon;

  const shiftLabel = isNightShift 
    ? '🌙 NOCTURNO [Viernes/Sábado] (23:00 -> 09:30 Mañana Siguiente)' 
    : (isMorningShift 
      ? '☀️ MATUTINO (09:30 -> 15:30 Mismo Día)' 
      : '🌆 VESPERTINO (15:30 -> 09:30 Día Siguiente)');
  console.log(`[${new Date().toISOString()}] 🚀 Iniciando Escaneo Cuantitativo Stats-AI Pro (Turno CDMX ${cdmxHour}h [${shiftLabel}], Rango: ${dateRange}, Cupo Máximo: ${maxPicksToSend})...`);
  if (isVipOnly) {
    console.log(`👑 MODO VIP ACTIVO: Despacho enrutado exclusivamente al Chat Privado ${targetChatId} (Grupo público protegido).`);
  }
  if (isDryRun) console.log('⚠️ Modo Dry-Run activo: no se mandarán mensajes reales.');

  const sentCache = monitorOnly ? {} : await loadCloudLedger();
  if (!sentCache._meta) sentCache._meta = {};

  // Candado anti-concurrencia: evita que dos ejecuciones del cron (o reintentos por timeout)
  // lean el mismo ledger y publiquen alertas duplicadas en el canal público.
  const usesLock = !isForce && !isDryRun && !isVipOnly;
  if (usesLock) {
    const lock = sentCache._meta.scanLock;
    if (lock && lock.expiresAt > Date.now()) {
      // C5 (2026-11-16): un turno omitido por candado ya no pasa en silencio:
      // se registra y se avisa al VIP con la causa.
      const lockDetail = `Otra ejecución mantiene el candado hasta ${new Date(lock.expiresAt).toISOString()}.`;
      console.warn(`⏸️ Escaneo omitido: ${lockDetail}`);
      recordShiftExecution({ outcome: 'skipped', reason: 'locked', detail: lockDetail, dryRun: isDryRun });
      await notifyShiftFailure({ reason: 'locked', detail: lockDetail, isDryRun });
      return { sentCount: 0, skipped: 'locked', totalOpportunities: 0, auditSent: false, auditSummary: null };
    }
    sentCache._meta.scanLock = { expiresAt: Date.now() + 90 * 1000, startedAt: new Date().toISOString() };
    await saveCloudLedger(sentCache);
  }

  // Determinar si es ventana de auditoría/corte en CDMX (6:00 AM a 4:30 PM / 16h) para enviar el Corte de Caja una vez al día
  // cubriendo la totalidad de las tandas previas (mañana y tarde)
  const isAuditWindow = cdmxHour >= 6 && cdmxHour <= 16;
  const shouldSendAuditReport = forceAudit || (isAuditWindow && sentCache._meta.lastAuditDate !== cdmxDateStr);
  const isMondayMorning = isAuditWindow && cdmxDayOfWeek === 'Mon';
  const shouldSendWeeklyAudit = (options.weekly !== undefined ? options.weekly : (process.argv.includes('--weekly') || process.argv.includes('--semanal'))) || (isMondayMorning && sentCache._meta.lastWeeklyAuditDate !== cdmxDateStr);

  // Ejecutar siempre la auditoría para calificar alertas pendientes, actualizar Elo y obtener castigos (salvo si se solicita skipAudit para velocidad)
  let auditResult = { auditedPicks: [], pendingPicks: [], runtimePenalties: {}, summary: null, auditSent: false };
  if (!monitorOnly && !options.skipAudit) {
    try {
      auditResult = await runDailyTelegramAudit({
        dryRun: isDryRun,
        sendToTelegram: shouldSendAuditReport,
        sendWeeklyAudit: shouldSendWeeklyAudit,
        forceAudit,
        ledger: sentCache,
        targetChatId
      });
      if (auditResult.auditSent && !isDryRun) {
        sentCache._meta.lastAuditDate = cdmxDateStr;
      }
    } catch (err) {
      console.error('Aviso en auditoría previa:', err.message);
    }
  }

  // Soporte para filtrado selectivo por deporte (ej. VIP por deporte) o cartelera general
  const targetSport = (options.sport || options.sportFilter || 'all').toLowerCase();
  const fetchSoccer = targetSport === 'all' || targetSport === 'futbol' || targetSport === 'soccer';
  const fetchMlb = targetSport === 'all' || targetSport === 'mlb';
  const fetchNfl = targetSport === 'all' || targetSport === 'nfl';
  const fetchNcaaf = targetSport === 'all' || targetSport === 'nfl' || targetSport === 'ncaaf';
  const fetchNba = targetSport === 'all' || targetSport === 'nba' || targetSport === 'basket';

  // Descargar programación completa desacoplada (Fútbol, MLB, NFL, NCAAF y NBA)
  // Utiliza Promise.allSettled para procesar de inmediato los deportes que sí respondieron rápido
  const scheduleBatches = await Promise.allSettled([
    fetchSoccer ? fetchDailySchedule('futbol', dateRange, {strict:monitorOnly}) : Promise.resolve([]),
    fetchMlb ? fetchDailySchedule('mlb', dateRange, {strict:monitorOnly}) : Promise.resolve([]),
    fetchNfl ? fetchDailySchedule('nfl', dateRange, {strict:monitorOnly}) : Promise.resolve([]),
    fetchNcaaf ? fetchDailySchedule('ncaaf', dateRange, {strict:monitorOnly}) : Promise.resolve([]),
    fetchNba ? fetchNbaSchedule(dateRange, {strict:monitorOnly}) : Promise.resolve([])
  ]);

  const { matches: scheduleResults, warnings: scheduleWarnings } = collectScheduleBatches(scheduleBatches);
  scheduleWarnings.forEach(warning => console.warn(`Aviso en calendario: ${warning}.`));
  const [soccerRaw, mlbRaw, nflRaw, ncaafRaw, nbaRaw] = scheduleResults;

  const filterUpcoming = (m) => {
    if (monitorOnly && options.precisionIds && !options.precisionIds.includes(m?.id)) return false;
    if (!m || m.isCompleted || m.isPostponed) return false;
    if (monitorOnly && !(Date.parse(m.gameDate)>Date.now())) return false;
    if (options.maxHoursAhead !== undefined) {
      return isMatchWithinHorizon(m.gameDate, options.maxHoursAhead);
    }
    return isMatchWithinShiftWindow(m.gameDate, activeShiftType);
  };

  const soccerMatches = soccerRaw.filter(filterUpcoming);
  const mlbMatches = mlbRaw.filter(filterUpcoming);
  const nflMatches = nflRaw.filter(filterUpcoming);
  const ncaafMatches = ncaafRaw.filter(filterUpcoming);
  const nbaMatches = nbaRaw.filter(filterUpcoming);

  if (isVerbose) {
    console.log(`⚽ Fútbol: ${soccerMatches.length} | ⚾ MLB: ${mlbMatches.length} | 🏈 NFL: ${nflMatches.length} | 🎓 NCAAF: ${ncaafMatches.length} | 🏀 NBA: ${nbaMatches.length}`);
  }
  // Partidos de copa saltados por falta de estadísticas reales (fail-closed
  // en el loader): se registran con su motivo, no desaparecen en silencio.
  (soccerRaw.skippedNoStats || []).forEach(s => {
    console.log(`⚽ Copa saltada sin estadísticas: ${s.game} (${s.league}) — ${s.reason}`);
  });

  // Pronóstico de la hora del partido para sedes identificadas.
  await Promise.allSettled(
    [...nflMatches, ...ncaafMatches, ...mlbMatches].map(async m => {
      try {
        const kind = m.id.split('-')[0];
        const weather = await getGameWeather(m.home?.name, kind, m.gameDate, m.venue, m.neutralSite);
        m.weather = weather;
        if (weather) {
          if (weather.impactOnTotal !== 0 && m.vegas) {
            m.weatherImpact = weather.impactOnTotal;
          }
        }
      } catch (e) {}
    })
  );

  // La publicación exige xG observado para ambos equipos en prepareSlate.
  // para Fútbol. Reemplaza al slot de FotMob (muerto, 401 x-mas desde
  // ~30 nov; ver xg-batch-flujo-2026-12-06.md §1.6). Fusión 70/30 por
  // equipo para compatibilidad. prepareSlate usa solo los xG observados
  // y descarta ambos lados cuando el lote es insuficiente.
  try {
    const xgTable = loadTeamXgTable();
    if (xgTable) {
      const { appliedTeams, stale } = fuseTeamXgIntoMatches(soccerMatches, xgTable);
      console.log(`📊 xG real (batch API-Sports): tabla ${xgTable.generatedAt || '?'} — ${appliedTeams} equipos con dato real en ${soccerMatches.length} partidos${stale ? ' — batch stale (>48 h), investigar' : ''}`);
    } else {
      console.log('📊 xG real (batch API-Sports): sin tabla válida para la fuente primaria');
    }
  } catch (e) {
    console.warn('📊 xG real (batch API-Sports): error al fusionar, sin publicación de fútbol:', e.message);
  }

  let footballBridge;
  if (monitorOnly && options.applyFootballXg) {
    try { footballBridge=options.applyFootballXg(soccerMatches); }
    catch { footballBridge={status:'unavailable'}; }
  }

  // 3. Enriquecimiento de Bajas y Lesiones Oficiales (Sleeper API) para NFL y NBA
  await Promise.allSettled(
    [...nflMatches, ...nbaMatches].map(async m => {
      try {
        const sportKey = (m.sport || '').toLowerCase().includes('nfl') ? 'nfl' : 'nba';
        await enrichMatchWithInjuries(m, sportKey);
      } catch (e) {}
    })
  );

  if (monitorOnly && options.precisionIds) {
    return prepareSlate({soccer:[],mlb:[],nba:nbaMatches,nfl:nflMatches,ncaaf:ncaafMatches});
  }

  // 4. Inteligencia de Colegiados y Árbitros para Fútbol
  soccerMatches.forEach(m => {
    try {
      const refName = m.referee || m.market?.referee;
      if (refName) {
        m.refereeInfo = getRefereeProfile(refName, m.league);
      }
    } catch (e) {}
  });

  // Enriquecimiento en tiempo real con cuotas institucionales de Pinnacle / Bet365
  let enrichedNfl = nflMatches;
  let enrichedMlb = mlbMatches;
  let enrichedNcaaf = ncaafMatches;
  let enrichedSoccer = soccerMatches;

  try {
    const [sharpNfl, sharpMlb, sharpNcaaf] = await Promise.all([
      enrichMatchesWithSharpOdds(nflMatches, 'nfl'),
      enrichMatchesWithSharpOdds(mlbMatches, 'mlb'),
      enrichMatchesWithSharpOdds(ncaafMatches, 'ncaaf')
    ]);
    enrichedNfl = sharpNfl;
    enrichedMlb = sharpMlb;
    enrichedNcaaf = sharpNcaaf;
    enrichedSoccer = await enrichSoccerWithSharpOdds(soccerMatches);
  } catch (err) {
    console.warn('Aviso enriqueciendo cuotas sharp:', err.message);
  }

  // Enriquecimiento PropLine (2026-11-20): precios reales DraftKings para
  // player props y totales de equipo (match.propLineProps / propLineTeamTotal).
  // El fútbol SIGUE con API-Sports como fuente principal de cuotas sharp (el
  // paso anterior no se toca): PropLine solo aporta props + totales de equipo,
  // y respaldo de líneas. Fail-safe: sin llave, con PropLine caído o sin
  // precio para un partido, los partidos quedan intactos y los props siguen
  // vetados como 'model' (sin cambio de conducta).
  let enrichedNba = nbaMatches;
  try {
    const [plNfl, plMlb, plNcaaf, plNba, plSoccer] = await Promise.all([
      enrichMatchesWithPropLine(enrichedNfl, 'nfl'),
      enrichMatchesWithPropLine(enrichedMlb, 'mlb'),
      enrichMatchesWithPropLine(enrichedNcaaf, 'ncaaf'),
      enrichMatchesWithPropLine(nbaMatches, 'nba'),
      enrichMatchesWithPropLine(enrichedSoccer, 'soccer')
    ]);
    enrichedNfl = plNfl;
    enrichedMlb = plMlb;
    enrichedNcaaf = plNcaaf;
    enrichedNba = plNba;
    enrichedSoccer = plSoccer;
  } catch (err) {
    console.warn('Aviso enriqueciendo PropLine:', err.message);
  }

  const { eligible, excluded, sources } = await prepareSlate({
    soccer: enrichedSoccer, mlb: enrichedMlb, nfl: enrichedNfl, ncaaf: enrichedNcaaf, nba: enrichedNba
  });
  if (excluded.length) console.log('Exclusiones por evidencia deportiva', JSON.stringify(excluded));
  const allMatchesWithOdds = Object.values(eligible).flat();
  try {
    if (!monitorOnly) await detectAndAlertSteamMoves(allMatchesWithOdds, isVipOnly);
  } catch (err) {
    console.warn('Aviso detectando steam moves:', err.message);
  }

  // 5. Análisis de Desplazamiento de Línea (Apertura vs Cierre / Steam Moves)
  allMatchesWithOdds.forEach(m => {
    try {
      const oddsData = m.rawOdds || m.vegas || m.market;
      if (oddsData) {
        m.lineMovement = analyzeLineMovement(oddsData);
      }
    } catch (e) {}
  });

  const { rawOpportunities, approvedOpps, topSlate, vetoedOpps } = buildOpportunitiesAndTopSlate({
    soccerMatches: eligible.soccer,
    mlbMatches: eligible.mlb,
    nflMatches: eligible.nfl,
    ncaafMatches: eligible.ncaaf,
    nbaMatches: eligible.nba,
    maxPicksToSend,
    runtimePenalties: auditResult.runtimePenalties,
    sentCache,
    isForce
  });

  if (monitorOnly) {
    const groups = { soccer:soccerMatches, mlb:mlbMatches, nfl:nflMatches, ncaaf:ncaafMatches, nba:nbaMatches };
    const coverage = Object.fromEntries(Object.keys(groups).map((kind, i) => [kind, {
      schedule: scheduleBatches[i].status === 'fulfilled' && Array.isArray(scheduleBatches[i].value)
        ? scheduleResults[i].length : null,
      upcoming: groups[kind].length, eligible: eligible[kind].length,
      providers: [...new Set(eligible[kind].map(m => m.market?.sharpBookmaker || m.market?.provider || m.vegas?.provider).filter(Boolean))]
    }]));
    if (footballBridge) coverage.soccer.xgBridge=footballBridge;
    if (soccerRaw.missingBoards?.length) {
      coverage.soccer.missingBoards = soccerRaw.missingBoards;
      scheduleWarnings.push('Fútbol: calendarios incompletos');
    }
    const precisionEvents = [...nbaMatches,...nflMatches,...ncaafMatches].map(m=>({id:m.id,start:m.gameDate}));
    return { sentCount:0, eligible, precisionEvents, coverage, sources, scheduleWarnings, excluded, approvedOpps, vetoedOpps, topSlate,
      skippedCups: soccerRaw.skippedNoStats?.length ?? 0 };
  }

  // topSlate ya viene filtrado contra sentCache y con prioridad estricta para los juegos de HOY
  let toSend = (targetSport && targetSport !== 'all')
    ? topSlate.filter(p => {
        const s = (p.sport || '').toLowerCase();
        const l = (p.league || '').toLowerCase();
        if (targetSport === 'futbol' || targetSport === 'soccer') return s.includes('fútbol') || s.includes('futbol') || s.includes('soccer');
        if (targetSport === 'nba' || targetSport === 'basket') return s.includes('baloncesto') || l.includes('nba');
        if (targetSport === 'nfl') return s === 'nfl' || s === 'ncaaf' || l.includes('nfl') || l.includes('ncaaf');
        if (targetSport === 'mlb') return s === 'mlb' || l.includes('mlb') || l.includes('baseball');
        return true;
      })
    : topSlate;

  // Además, identificar TODAS las oportunidades con Unanimidad 3/3 (incluyendo las que no entraron al Top 6 de Telegram)
  // para guardarlas automáticamente en la Memoria de Auditoría y calificarlas contra resultados oficiales
  const allUnanimousOpps = approvedOpps.filter(opp => opp.consensus && opp.consensus.votesPassed === 3);
  let autoSavedUnanimousCount = 0;

  for (const uPick of allUnanimousOpps) {
    // En modo paper no se auto-guardan unánimes en el cache real: los picks
    // paper viven en el ledger paper, no en la auditoría del récord real.
    if (!isPaper && !sentCache[uPick.id]) {
      sentCache[uPick.id] = {
        id: uPick.id,
        sport: uPick.sport,
        league: uPick.league,
        type: uPick.type,
        game: uPick.game,
        gameDate: uPick.gameDate,
        pick: uPick.pick,
        prob: uPick.prob,
        rawProb: uPick.rawProb,
        odds: uPick.odds,
        oddsSource: uPick.oddsSource ?? null,
        oddsProvider: uPick.oddsProvider ?? null,
        stakeUnits: (() => {
          const isUProp = (uPick.type || '').toUpperCase().includes('PROP') || (uPick.id && String(uPick.id).startsWith('prop-'));
          const isUElite = uPick.isEliteProp || 
                           uPick.consensus?.isEliteProp ||
                           (uPick.type || '').toUpperCase().includes('PONCHES') || 
                           (typeof uPick.pick === 'string' && uPick.pick.toLowerCase().includes('ponches')) ||
                           uPick.votesPassed === 3 || 
                           uPick.consensus?.votesPassed === 3;
          const cap = isUProp ? (isUElite ? 1.5 : 1.0) : 2.0;
          const parsed = parseFloat(uPick.consensus?.recommendedStake);
          return observedStake(parsed) ? Math.min(cap, parsed) : null;
        })(),
        homeName: uPick.match?.home?.name,
        awayName: uPick.match?.away?.name,
        argument: uPick.argument,
        votesPassed: 3,
        source: 'radar_3v3',
        dispatchedToTelegram: false,
        status: 'pending',
        audited: false,
        reportedInTelegram: false,
        timestamp: Date.now()
      };
      autoSavedUnanimousCount++;
    }
  }

  if (isVerbose) {
    console.log(`Top ${maxPicksToSend} de la jornada: ${topSlate.length}`);
    console.log(`Unánimes 3/3 totales detectadas: ${allUnanimousOpps.length} (${autoSavedUnanimousCount} nuevas en Memoria)`);
    allUnanimousOpps.forEach((u, idx) => {
      console.log(`  [${idx + 1}] ${u.sport} (${u.league}) | ${u.game} -> ${u.pick} (${u.type}) | Prob: ${u.prob} | Cuota: ${u.odds} | ${u.edgeStr}`);
    });
    console.log(`Pendientes por enviar a Telegram (no duplicadas): ${toSend.length}`);
  }

  // R1 (2026-11-24, fase 1): en modo real los spreads vetados por
  // 'spread_paused' TAMBIÉN se registran en el ledger paper (mismo formato
  // y misma función que en modo paper) para acumular los 20+ picks que
  // exige la re-activación (cover medio >= 0 y acierto >= 50%, medidos con
  // scripts/paperReport.mjs). No se despacha nada a suscriptores:
  // recordPaperPick solo escribe data/paper_ledger.jsonl y espeja al canal
  // privado de auditoría (prefijo PAPER_LEDGER). Va ANTES del retorno de
  // turno vacío: un turno con solo spreads tendría toSend 0 y si no, no se
  // registraría nunca. En dry-run no se registra nada (precedente C4).
  // En modo paper no se duplica: el bloque paper de abajo ya registra
  // TODOS los vetados (y recordPaperPick ignora duplicados por id).
  if (!isPaper && !isDryRun) {
    const pausedSpreads = (vetoedOpps || []).filter(opp => opp.vetoReason === 'spread_paused');
    if (pausedSpreads.length) {
      let brakeBlocked = false;
      try { brakeBlocked = Boolean(readBankrollState({ sentCache }).blocked); } catch (e) { brakeBlocked = false; }
      let recorded = 0;
      for (const opp of pausedSpreads) {
        const entry = buildPaperEntry(opp, { vetoReason: 'spread_paused', vetoDetail: opp.vetoDetail, shift: activeShiftType, brakeBlocked, wouldStake: null });
        if (recordPaperPick(entry)) recorded++;
      }
      console.log(`🧪 R1: ${pausedSpreads.length} spread(s) en pausa registrado(s) en el ledger paper (${recorded} nuevos).`);
    }
  }

  if (toSend.length === 0 && !isPaper) {
    if (usesLock) sentCache._meta.scanLock = null;
    if (!isDryRun && (usesLock || auditResult.auditSent || autoSavedUnanimousCount > 0)) {
      await saveCloudLedger(sentCache);
    }
    await flushLedgerMirrors();
    // C5 (2026-11-16): turno vacío con fuentes caídas es sospechoso (el
    // 9:30 del 2026-11-16 murió así, sin señal). Se registra siempre y se
    // avisa al VIP solo cuando hubo avisos de calendario; un slate vacío
    // con fuentes sanas es normal y no genera ruido.
    if (scheduleWarnings.length > 0) {
      const warnDetail = scheduleWarnings.join('; ');
      recordShiftExecution({ outcome: 'empty', reason: 'schedule_warnings', detail: warnDetail, dryRun: isDryRun });
      await notifyShiftFailure({ reason: 'turno_sin_picks', detail: `Sin picks y con fuentes caídas: ${warnDetail}`, isDryRun });
    } else {
      recordShiftExecution({ outcome: 'empty', reason: 'no_opportunities', dryRun: isDryRun });
    }
    console.log('✅ Mercado analizado. Las mejores selecciones de la jornada ya fueron notificadas hoy. Cero spam.');
    return {
      sentCount: 0,
      autoSavedUnanimousCount,
      excluded,
      totalAnalyzed: rawOpportunities.length,
      totalOpportunities: approvedOpps.length,
      auditSummary: auditResult.summary,
      auditSent: auditResult.auditSent,
      scheduleWarnings
    };
  }

  // MEJORA 4 (2026-11-10): freno de bankroll sobre el récord real.
  // No toca la matemática ni los candados: si el drawdown de 30 días llegó
  // al límite, no se despachan picks nuevos (la auditoría/corte de arriba ya
  // corrió). Si solo se agotó la exposición diaria, se recorta la cartelera
  // por edge en vez de bloquear todo.
  // C2 (2026-11-16): el freno se calcula desde el cloud ledger ya cargado
  // (sentCache) fusionado con el archivo; ver readBankrollState.
  const bankrollState = readBankrollState({ sentCache });
  // En modo paper el freno NO bloquea el registro: solo queda anotado
  // (brakeBlocked) en cada entrada paper, para medir qué habría pasado.
  if (bankrollState.blocked && !isPaper) {
    const stopMsg = `⛔ *FRENO DE BANCA ACTIVO — NO SE DESPACHAN PICKS*\n\n${bankrollState.reasons.join('\n')}\nDrawdown 30 días: ${bankrollState.drawdownUnits}u | Cerrados en ventana: ${bankrollState.settledInWindow} picks | Exposición hoy: ${bankrollState.exposureTodayUnits}u | Fuente: ${bankrollState.source}${bankrollState.unreliable ? ' (NO FIABLE)' : ''}\n\nEl freno se levanta solo cuando la ventana de 30 días rueda, o con un reinicio manual registrado (scripts/bankrollReset.mjs). El récord y la auditoría siguen intactos.`;
    console.warn(`⛔ Freno de banca activo: ${bankrollState.reasons.join(' ')} No se despachan ${toSend.length} picks aprobados.`);
    recordShiftExecution({ outcome: 'blocked', reason: 'bankroll-stop', detail: bankrollState.reasons.join('; '), drawdownUnits: bankrollState.drawdownUnits, settledInWindow: bankrollState.settledInWindow, source: bankrollState.source, unreliable: bankrollState.unreliable, dryRun: isDryRun });
    // C2: si el freno es no fiable (fail-closed), el aviso va también al VIP,
    // no solo al destino del turno (grupo).
    if (bankrollState.unreliable) {
      await notifyShiftFailure({ reason: 'bankroll_unreliable', detail: bankrollState.reasons.join('; '), isDryRun });
    }
    await sendTelegramMessage(stopMsg, isDryRun, targetChatId);
    if (usesLock) sentCache._meta.scanLock = null;
    if (!isDryRun) {
      try { await saveCloudLedger(sentCache); } catch (e) { console.warn('Aviso persistiendo ledger tras freno:', e.message); }
    }
    await flushLedgerMirrors();
    return {
      sentCount: 0,
      skipped: 'bankroll-stop',
      bankroll: bankrollState,
      autoSavedUnanimousCount,
      excluded,
      totalAnalyzed: rawOpportunities.length,
      totalOpportunities: approvedOpps.length,
      auditSummary: auditResult.summary,
      auditSent: auditResult.auditSent,
    };
  }
  // C2 (2026-11-16): freno no fiable pero no bloqueante (cloud vacío con
  // ledger local presente): el turno sigue con el freno del archivo, pero
  // el VIP recibe el aviso — no es "turno fallido", es freno degradado.
  // Sin token (CLI local) no hay a quién avisar.
  if (bankrollState.unreliable && !isPaper && process.env.TELEGRAM_BOT_TOKEN) {
    await notifyShiftFailure({ reason: 'bankroll_unreliable', detail: bankrollState.reasons.join('; '), isDryRun, proceeding: true });
  }
  if (bankrollState.remainingExposureUnits < BANKROLL.maxDailyExposureUnits) {
    const ranked = [...toSend]
      .map(pick => ({ pick, stake: calculatePickEffectiveStake(pick).effectiveStake, edge: Number(pick.evPct) || 0 }))
      .sort((a, b) => b.edge - a.edge);
    const trimmed = trimSlateToExposure(ranked, bankrollState.remainingExposureUnits);
    if (trimmed.dropped.length) {
      console.warn(`🏦 Tope de exposición diaria: se descartan ${trimmed.dropped.length} picks (quedan ${trimmed.usedUnits}u de ${bankrollState.remainingExposureUnits}u disponibles hoy).`);
      toSend = trimmed.kept.map(item => item.pick);
    }
  }

  // MODO PAPER (2026-11-10): a partir de aquí el flujo normal despacharía
  // picks reales a Telegram y los asentaría en el ledger real. En paper se
  // registra TODO lo que el motor habría hecho —emitidos, aprobados sin cupo
  // y vetados con su motivo— en el ledger paper, se manda el slate paper al
  // chat VIP de Tavo y se retorna sin tocar el ledger real ni el canal.
  if (isPaper) {
    const paperShift = activeShiftType;
    const wouldStake = (pick) => {
      try { return calculatePickEffectiveStake(pick).effectiveStake; } catch { return null; }
    };
    const emittedEntries = toSend.map(pick => buildPaperEntry(pick, { shift: paperShift, brakeBlocked: bankrollState.blocked, wouldStake: wouldStake(pick) }));
    const sentIds = new Set(toSend.map(p => p.id));
    const approvedNotInSlate = approvedOpps
      .filter(p => !sentIds.has(p.id) && !sentCache[p.id]?.dispatchedToTelegram)
      .map(pick => buildPaperEntry(pick, { vetoReason: 'slate_cupo', shift: paperShift, brakeBlocked: bankrollState.blocked, wouldStake: wouldStake(pick) }));
    const vetoedEntries = (vetoedOpps || []).map(opp => buildPaperEntry(opp, { vetoReason: opp.vetoReason, vetoDetail: opp.vetoDetail, shift: paperShift, brakeBlocked: bankrollState.blocked, wouldStake: null }));
    const allPaper = [...emittedEntries, ...approvedNotInSlate, ...vetoedEntries];
    let paperRecorded = 0;
    for (const entry of allPaper) { if (recordPaperPick(entry)) paperRecorded++; }
    // Stash compacto en el cloud cache (best-effort, tope 30 pendientes):
    // la auditoría lo califica en producción y lo resume en el Corte.
    if (!sentCache._meta) sentCache._meta = {};
    const stash = Array.isArray(sentCache._meta.paperLedger) ? [...sentCache._meta.paperLedger] : [];
    for (const entry of allPaper) stash.push(compactPaperEntry(entry));
    const trimmedStash = stash.slice(-PAPER_MAX_STASH_ENTRIES);
    if (JSON.stringify(trimmedStash).length <= PAPER_MAX_STASH_JSON_CHARS) {
      sentCache._meta.paperLedger = trimmedStash;
    } else {
      console.warn('Aviso modo paper: stash demasiado grande, no se persiste en el cloud cache (el espejo Telegram sigue siendo el registro).');
    }
    if (usesLock) sentCache._meta.scanLock = null;
    const paperText = paperSlateMessage({
      shiftLabel, dateStr: cdmxDateStr,
      emitted: emittedEntries, vetoed: vetoedEntries, approvedNotInSlate,
      brakeBlocked: bankrollState.blocked, brakeReasons: bankrollState.reasons,
    });
    const vipId = String(process.env.TELEGRAM_VIP_CHAT_ID || '1258878024');
    // Destino = el mismo que el despacho real (regla del usuario 2026-11-10):
    // programado → grupo (TELEGRAM_CHAT_ID, destino por defecto);
    // VIP solo bajo petición (--vip / ?vip=1). Antes el slate paper iba
    // siempre al VIP por error (el turno de las 3:30 del 2026-11-10 llegó
    // al VIP en vez de al grupo).
    const paperDestLabel = !targetChatId ? 'grupo (TELEGRAM_CHAT_ID)' : (String(targetChatId) === vipId ? 'VIP' : `chat ${targetChatId}`);
    await sendTelegramMessage(paperText, isDryRun, targetChatId);
    if (!isDryRun) {
      try { await saveCloudLedger(sentCache); } catch (e) { console.warn('Aviso persistiendo paper ledger:', e.message); }
    }
    await flushLedgerMirrors();
    console.log(`🧪 Modo paper: ${emittedEntries.length} emitidos, ${approvedNotInSlate.length} aprobados sin cupo, ${vetoedEntries.length} vetados registrados (${paperRecorded} nuevos) → ${paperDestLabel}.`);
    return {
      sentCount: 0,
      paper: true,
      paperEmitted: emittedEntries.length,
      paperApprovedNoCupo: approvedNotInSlate.length,
      paperVetoed: vetoedEntries.length,
      paperRecorded,
      excluded,
      totalAnalyzed: rawOpportunities.length,
      totalOpportunities: approvedOpps.length,
      bankroll: bankrollState,
      auditSummary: auditResult.summary,
      auditSent: auditResult.auditSent,
    };
  }

  console.log(`📢 Enviando ${toSend.length} nueva(s) selección(es) Élite con Consenso a Telegram...`);

  const cdmxDateFmt = cdmxNow.toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'America/Mexico_City' });
  const shiftBadge = isNightShift 
    ? 'EDICIÓN NOCTURNA [Cartelera Europa Temprana]' 
    : (isMorningShift 
      ? 'EDICIÓN MATUTINA [Cartelera 09:30 - 15:30]' 
      : 'EDICIÓN VESPERTINA [Cartelera Tarde/Noche & Madrugada]');

  let sentCount = 0;
  let aiExecutiveReportSent = false;

  // PASO 4: INTENTO DE SÍNTESIS CON IA SENIOR TIPSTER (DIRECTOR DE ANÁLISIS)
  // Consolida las selecciones en un único informe ejecutivo profesional con lenguaje natural, análisis táctico y estrategia de combinadas
  try {
    const aiReportText = await generateAiExecutiveReport(toSend, shiftBadge, cdmxDateFmt);
    if (aiReportText) {
      // Racha del sistema UNA vez por turno (no va en cada pick).
      const systemStreakLine = getSystemStreakLine();
      const aiReportWithStreak = systemStreakLine ? `${aiReportText}\n\n${systemStreakLine}` : aiReportText;
      console.log('🤖 Enviando Dictamen Consolidado de IA Senior Tipster a Telegram...');
      const reportOk = await sendTelegramMessage(aiReportWithStreak, isDryRun, targetChatId);
      if (reportOk) {
        aiExecutiveReportSent = true;
        for (const pick of toSend) {
          const { effectiveStake } = calculatePickEffectiveStake(pick);
          if (effectiveStake <= 0) {
            // P3b: defensa en profundidad (el veto 'kelly_zero' ya lo frena en
            // clasificación). No se registra un pick de stake 0.
            console.warn(`⛔ Kelly 0 en despacho IA (${pick.id}): no se registra.`);
            continue;
          }
          sentCount++;
          // PASO 2 AUDITORÍA: Persistencia automática e inmutable en disco
          // C4 (2026-11-16): en dry-run (/cheatsheet) NO se registra nada en
          // el ledger real: antes el append fallaba en Vercel (EROFS) y el
          // catch espejaba picks falsos como LEDGER reales al canal.
          if (!isDryRun) recordPickToLedger(pick, effectiveStake);

          sentCache[pick.id] = {
            ...(sentCache[pick.id] || {}),
            id: pick.id,
            sport: pick.sport,
            league: pick.league,
            type: pick.type,
            game: pick.game,
            gameDate: pick.gameDate,
            pick: pick.pick,
            prob: pick.prob,
            rawProb: pick.rawProb,
            odds: offeredPrice(pick),
            espnPrice:pick.espnPrice,
            ratingsSource: pick.ratingsSource || null,
            oddsSource: pick.oddsSource || null,
            oddsProvider: pick.oddsProvider || null,
            evOfferedPct: pick.evOfferedPct ?? null,
            marketEdgePp: pick.marketEdgePp ?? null,
            evNoVig: Boolean(pick.evNoVig),
            fairOdds: pick.fairOdds || null,
            stakeUnits: effectiveStake,
            homeName: pick.match?.home?.name,
            awayName: pick.match?.away?.name,
            argument: pick.argument,
            votesPassed: pick.consensus?.votesPassed ?? null,
            source: 'telegram',
            dispatchedToTelegram: true,
            auditVersion: isDryRun ? null : 2,
            oddsFetchedAt: pick.oddsSource === 'propline' ? pick.match?.propLineFetchedAt ?? null : pick.match?.oddsFetchedAt ?? null,
            evidence: pick.match?.evidence ?? null,
            evPct: pick.evPct ?? null,
            status: sentCache[pick.id]?.status || 'pending',
            audited: sentCache[pick.id]?.audited || false,
            reportedInTelegram: sentCache[pick.id]?.reportedInTelegram || false,
            timestamp: Date.now()
          };

          if (!isDryRun) {
            try {
              await saveCloudLedger(sentCache);
            } catch (e) {
              console.warn('Aviso persistiendo despacho:', e.message);
            }
          }
        }
      }
    }
  } catch (err) {
    console.warn('Aviso en generación de Reporte IA Senior Tipster:', err.message);
  }

  // PASO 4B: MODO DE RESPALDO RESILIENTE (Si la IA no estuvo disponible o falló, despachar en formato individual clásico)
  if (!aiExecutiveReportSent) {
    if (toSend.length >= 2) {
      const summaryLines = toSend.map((p, idx) => {
        const isProp = isPlayerIndividualProp(p);
        const tierBadge = idx === 0 ? '💎 [VIP]' : (isProp ? '⚡ [PROP]' : '🎯 [COBERTURA]');
        return `${idx + 1}. ${tierBadge} *${p.sport}:* ${p.game}\n   👉 \`${p.pick}\` @ \`${p.odds}\``;
      });

      // Racha del sistema UNA vez por turno (no en cada pick).
      const systemStreakLine = getSystemStreakLine();
      const slateHeader = [
        `🚀 *STATS-AI PRO — SLATE OFICIAL [${shiftBadge}]* 🚀`,
        `📅 *${cdmxDateFmt.toUpperCase()}* | CDMX`,
        `🔬 _Calibración Monte Carlo (10,000 Sims) & Consenso Tripartito_`,
        ...(systemStreakLine ? [systemStreakLine] : []),
        ``,
        `📊 *RESUMEN DEL SLATE (${toSend.length} SELECCIONES ACTIVAS):*`,
        ...summaryLines,
        ``,
        `💼 _A continuación el análisis cuantitativo individual de cada selección: 👇_`
      ].join('\n');

      await sendTelegramMessage(slateHeader, isDryRun, targetChatId);
    }

    for (const pick of toSend) {
    let timeStr = 'Hoy';
    try {
      const gDate = new Date(pick.gameDate);
      const dayFmt = gDate.toLocaleDateString('es-MX', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'America/Mexico_City' });
      const hourFmt = gDate.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Mexico_City' });
      timeStr = `${dayFmt} • ${hourFmt}`;
    } catch (e) {}

    const stabilityLine = pick.mcStats 
      ? `🎲 *Estabilidad de Simulación:* \`${pick.mcStats.stability}% (Riesgo ${pick.mcStats.risk})\`` 
      : `🎲 *Estabilidad de Simulación:* \`Sin dato — sin simulación específica para este mercado\``;

    const isPickProp = isPlayerIndividualProp(pick);
    const isPickElite = pick.isEliteProp || 
                        pick.consensus?.isEliteProp || 
                        (pick.type || '').toUpperCase().includes('PONCHES') || 
                        (typeof pick.pick === 'string' && pick.pick.toLowerCase().includes('ponches')) ||
                        pick.votesPassed === 3 || 
                        pick.consensus?.votesPassed === 3;
    const hasRlm = Boolean(pick.consensus?.rlmInfo?.isRlmDetected && pick.consensus?.rlmInfo?.rlmType === 'FAVORABLE');
    const isHighStabilityUnanimous = (pick.consensus?.votesPassed === 3) && (pick.mcStats?.stability >= 75);

    let effectiveStake = parseFloat(pick.consensus?.recommendedStake);
    if (isNaN(effectiveStake)) effectiveStake = isPickProp ? (isPickElite ? 1.5 : 1.0) : 1.5;

    // Ajuste institucional de Kelly para proteger banca
    let stakeLabel = pick.consensus?.recommendedStake || `${effectiveStake.toFixed(1)} Unidades`;
    if (!isPickProp && effectiveStake >= 1.0 && !hasRlm && !isHighStabilityUnanimous) {
      effectiveStake = 0.7;
      stakeLabel = '0.7 Unidades (Protección Institucional | Sin RLM/Estabilidad < 75%)';
    } else if (isPickProp) {
      const propCap = isPickElite ? 1.5 : 1.0;
      effectiveStake = Math.min(propCap, effectiveStake);
    }

    // Techo duro: nunca arriesgar más que Kelly fraccional × multiplicador del Tier de confianza
    const votes = pick.consensus?.votesPassed || 2;
    const kellyCap = kellyCapForPick(pick);
    if (kellyCap <= 0) {
      // P3b (2026-11-16): Kelly 0 ya no cobra 0.5u fijas ni se despacha.
      // El veto 'kelly_zero' lo frena en clasificación; esto es defensa en
      // profundidad: un pick sin ventaja no se envía ni se registra.
      console.warn(`⛔ Kelly 0 en despacho (${pick.id}): se omite el pick.`);
      continue;
    } else if (effectiveStake > kellyCap) {
      effectiveStake = kellyCap;
      stakeLabel = `${kellyCap.toFixed(1)} Unidades (Kelly ${votes === 3 ? '1/10' : '1/20'} × ${pick.confidence?.label || 'Tier'})`;
    }

    const consensusLines = pick.consensus ? [
      `🗳️ *Consenso Algorítmico:* \`${pick.consensus.badgeText}\``,
      ...pick.consensus.breakdown.map(b => `  ${b.icon} *${b.name}:* _${b.reason}_`),
      `💼 *Gestión de Banca:* \`${stakeLabel}\``
    ].join('\n') : `_Gestión Kelly Sugerida: 1.0 a 1.5 Unidades_`;

    const isSharpRlm = Boolean(pick.consensus?.rlmInfo?.isRlmDetected && pick.consensus?.rlmInfo?.rlmType === 'FAVORABLE');
    const isTopJoya = toSend.indexOf(pick) === 0 && (parseFloat(pick.prob) >= 60.5 || isPickElite);
    
    let headerTitle;
    if (isTopJoya) {
      headerTitle = `💎 *SELECCIÓN ESTELAR VIP — MÁXIMA VENTAJA CUANTITATIVA (+EV)* 💎\n🔬 *CALIBRACIÓN MONTE CARLO & CONSENSO 3v1*`;
    } else if (isNightShift) {
      headerTitle = `🌙 *ALERTA NOCTURNA — CARTELERA DE FIN DE SEMANA* 🌙\n🔬 *CALIBRACIÓN MONTE CARLO & CONSENSO 3v1*`;
    } else if (isSharpRlm) {
      headerTitle = `🚨 *SELECCIÓN SHARP VIP: DINERO PROFESIONAL (RLM)* 🚨\n💼 *RESPALDO INSTITUCIONAL & CONSENSO 3v1*`;
    } else if (isPickProp) {
      headerTitle = `⚡ *PLAYER PROP SABERMÉTRICO — MICRO-VENTAJA* ⚡\n🔬 *ANÁLISIS DE VOLUMEN INDIVIDUAL & RIVAL*`;
    } else {
      headerTitle = `🎯 *RADAR DE ACCIÓN & COBERTURAS — ALTA PROBABILIDAD* 🎯\n🔬 *CALIBRACIÓN MONTE CARLO & CONSENSO 3v1*`;
    }

    const rlmBlock = pick.consensus?.rlmInfo?.isRlmDetected
      ? [`🚨 *Dinero Inteligente (RLM):* \`${pick.consensus.rlmInfo.badgeText}\``, `  _${pick.consensus.rlmInfo.reason}_`, ``]
      : [];

    const corrBlock = pick.correlationNote
      ? [`🧩 *Sinergia Bivariada:* \`${pick.correlationNote}\``, ``]
      : [];

    const injuryBlock = pick.match?.injuryIntelligence?.summary
      ? [`🏥 *Estados reportados por Sleeper:*`, `  _${pick.match.injuryIntelligence.summary}_`, ``]
      : [];

    const refereeBlock = pick.match?.refereeInfo
      ? [`⚖️ *Colegiado Designado:* \`${pick.match.refereeInfo.name} (${pick.match.refereeInfo.avgYellows} tarj/juego - Severidad ${pick.match.refereeInfo.strictness})\``, `  _${pick.match.refereeInfo.tendencyNote}_`, ``]
      : [];

    const lineMoveBlock = pick.match?.lineMovement?.hasMovement
      ? [`📈 *Microestructura de Mercado (Desplazamiento):*`, ...pick.match.lineMovement.movements.map(m => `  ${m.badgeText}`), ``]
      : [];

    let selectionLabel;
    if (isTopJoya) {
      selectionLabel = `💎 *SELECCIÓN ESTELAR CONFIRMADA:*`;
    } else if (isSharpRlm || pick.consensus?.votesPassed === 3) {
      selectionLabel = `📌 *SELECCIÓN OFICIAL VIP (+EV):*`;
    } else if (isPickProp) {
      selectionLabel = `⚡ *PROPS SABERMÉTRICO RECOMENDADO:*`;
    } else {
      selectionLabel = `🔍 *SELECCIÓN CON COBERTURA PROTEGIDA:*`;
    }

    const message = [
      headerTitle,
      ``,
      `🏆 *${pick.sport}* | ${pick.league}`,
      `⚔️ *${pick.game}*`,
      `⏰ *Fecha y Hora:* ${timeStr} (CDMX)`,
      ``,
      selectionLabel,
      `👉 *${pick.pick}*`,
      ``,
      ...(pick.tipsterAudit ? [pick.tipsterAudit.badgeTitle, `  _${pick.tipsterAudit.reason}_`, ``] : []),
      `📊 *Probabilidad Calibrada:* \`${formatDisplayedProb(pick.prob)}\``,
      `🏷️ *Nivel de Confianza:* \`${pick.confidence?.label || 'N/D'}\``,
      stabilityLine,
      // E2 (2026-11-16): el tier se muestra siempre. 'espn' es precio real de
      // ESPN/DraftKings (segundo nivel, no sharp); 'market' es Pinnacle/Bet365.
      ...(pick.oddsSource === 'espn'
        ? [`💰 *Cuota ESPN (2º nivel):* \`${pick.odds}\` (${pick.oddsProvider || 'DraftKings'})`, `  _EV calculado con la cuota disponible en ESPN._`, ``]
        : [`💰 *Cuota de Mercado:* \`${pick.odds}\`${pick.sharpBookmaker ? ` (${pick.sharpBookmaker}${pick.isPinnacle ? ' Sharp' : ''})` : ''}`]),
      `📈 *Ventaja Cuantitativa:* *${pick.edgeStr}*`,
      ``,
      ...(() => {
        const hr = generateHitRateAndMatchup(pick);
        return [
          ...(hr.teamStreakStr ? [
            `🔥 *Racha:* \`${hr.teamStreakStr}\``,
            ``,
          ] : []),
          ...(hr.matchupBadge ? [hr.matchupBadge, `  _${hr.matchupDetail}_`, ``] : [])
        ];
      })(),
      ...rlmBlock,
      ...injuryBlock,
      ...refereeBlock,
      ...lineMoveBlock,
      ...corrBlock,
      `🧠 *Veredicto del Tribunal de Consenso:*`,
      consensusLines
    ].join('\n');

    const ok = await sendTelegramMessage(message, isDryRun, targetChatId);
    if (ok) {
      sentCount++;
      // PASO 2 AUDITORÍA: Persistencia automática e inmutable en disco
      // C4 (2026-11-16): en dry-run (/cheatsheet) NO se registra nada en el
      // ledger real (ver ruta IA arriba).
      if (!isDryRun) recordPickToLedger(pick, effectiveStake);

      sentCache[pick.id] = {
        ...(sentCache[pick.id] || {}),
        id: pick.id,
        sport: pick.sport,
        league: pick.league,
        type: pick.type,
        game: pick.game,
        gameDate: pick.gameDate,
        pick: pick.pick,
        prob: pick.prob,
        rawProb: pick.rawProb,
        odds: offeredPrice(pick),
        espnPrice:pick.espnPrice,
        ratingsSource: pick.ratingsSource || null,
        oddsSource: pick.oddsSource || null,
        oddsProvider: pick.oddsProvider || null,
        evOfferedPct: pick.evOfferedPct ?? null,
        marketEdgePp: pick.marketEdgePp ?? null,
        evNoVig: Boolean(pick.evNoVig),
        fairOdds: pick.fairOdds || null,
        stakeUnits: effectiveStake,
        homeName: pick.match?.home?.name,
        awayName: pick.match?.away?.name,
        argument: pick.argument,
        votesPassed: pick.consensus?.votesPassed ?? null,
        source: 'telegram',
        dispatchedToTelegram: true,
        auditVersion: isDryRun ? null : 2,
        oddsFetchedAt: pick.oddsSource === 'propline' ? pick.match?.propLineFetchedAt ?? null : pick.match?.oddsFetchedAt ?? null,
        evidence: pick.match?.evidence ?? null,
        evPct: pick.evPct ?? null,
        status: sentCache[pick.id]?.status || 'pending',
        audited: sentCache[pick.id]?.audited || false,
        reportedInTelegram: sentCache[pick.id]?.reportedInTelegram || false,
        timestamp: Date.now()
      };
      // Persistir inmediatamente: si la función serverless expira a mitad del lote, el siguiente
      // turno no volverá a publicar esta selección.
      if (!isDryRun) {
        try {
          await saveCloudLedger(sentCache);
        } catch (e) {
          console.warn('Aviso persistiendo despacho:', e.message);
        }
      }
    }
  }
  }

  if (usesLock) sentCache._meta.scanLock = null;
  if (!isDryRun && (usesLock || sentCount > 0 || auditResult.auditSent || autoSavedUnanimousCount > 0)) {
    await saveCloudLedger(sentCache);
  }
  await flushLedgerMirrors();

  // C5 (2026-11-16): cada turno deja una línea en el registro de ejecuciones.
  recordShiftExecution({ outcome: sentCount > 0 ? 'dispatched' : 'empty', reason: sentCount > 0 ? 'ok' : 'no_opportunities', sentCount, totalOpportunities: approvedOpps.length, bankrollSource: bankrollState.source, bankrollUnreliable: bankrollState.unreliable, dryRun: isDryRun });

  console.log(`✅ Proceso finalizado con éxito. ${sentCount} alertas enviadas a Telegram y ${autoSavedUnanimousCount} unánimes adicionales en Memoria.`);
  return {
    sentCount,
    autoSavedUnanimousCount,
    toSend,
    approvedOpps,
    totalAnalyzed: rawOpportunities.length,
    totalOpportunities: approvedOpps.length,
    auditSummary: auditResult.summary,
    auditSent: auditResult.auditSent,
    scheduleWarnings,
    excluded,
    vip: isVipOnly,
    targetChatId: targetChatId || process.env.TELEGRAM_CHAT_ID
  };
}

/**
 * 6. REGISTRO EN NUBE DE SELECCIONES UNÁNIMES (3/3) GENERADAS EN EL PORTAL WEB
 * Permite que cualquier apuesta con votación 3/3 detectada en el Radar o Simulador del Portal
 * quede respaldada en el Cloud Ledger para auditoría oficial.
 */
export async function registerPortalUnanimousPicks(picks = []) {
  if (!Array.isArray(picks) || picks.length === 0) return { registeredCount: 0 };
  const sentCache = await loadCloudLedger();
  let registeredCount = 0;

  for (const p of picks) {
    if (!p?.pick || (p.votesPassed ?? p.consensus?.votesPassed) !== 3 || !observedOdds(p.odds)
        || !probabilityPct(p.prob) || !hasRealPrice(p) || !p.oddsProvider
        || !fresh(p.oddsFetchedAt, Date.now(), ESPN_ODDS_MAX_AGE_MS)
        || !(Date.parse(p.gameDate) > Date.now())) continue;
    const homeName = p.homeName || p.match?.home?.name || 'Local';
    const awayName = p.awayName || p.match?.away?.name || 'Visitante';
    const id = p.id || `portal-3v3-${homeName.toLowerCase().replace(/[^a-z0-9]/g, '')}-${awayName.toLowerCase().replace(/[^a-z0-9]/g, '')}-${p.pick.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 18)}`;

    // Verificar si ya existe por ID o por mismo partido + pick
    const alreadyExists = Boolean(sentCache[id]) || Object.values(sentCache).some(entry =>
      entry && typeof entry === 'object' && entry.pick === p.pick &&
      isTeamMatch(entry.homeName || '', homeName) && isTeamMatch(entry.awayName || '', awayName)
    );

    if (!alreadyExists) {
      sentCache[id] = {
        id,
        sport: p.sport || 'Deporte',
        league: p.league || p.sport || 'Portal Web',
        type: p.type || '🗳️ UNANIMIDAD 3/3 PORTAL',
        game: `${homeName} vs ${awayName}`,
        gameDate: p.gameDate || p.match?.gameDate || null,
        pick: p.pick,
        prob: probabilityPct(p.prob),
        odds: observedOdds(p.odds),
        oddsSource: p.oddsSource ?? null,
        oddsProvider: p.oddsProvider ?? null,
        oddsFetchedAt: p.oddsFetchedAt,
        stakeUnits: observedStake(p.stakeUnits),
        homeName,
        awayName,
        argument: p.argument || p.reason || 'Unanimidad 3/3 detectada automáticamente en el Portal Web.',
        votesPassed: 3,
        source: 'portal_3v3',
        dispatchedToTelegram: false,
        status: 'pending',
        audited: false,
        reportedInTelegram: false,
        timestamp: Date.now()
      };
      recordPickToLedger(sentCache[id], sentCache[id].stakeUnits);
      registeredCount++;
    }
  }

  if (registeredCount > 0) {
    await saveCloudLedger(sentCache);
  }
  await flushLedgerMirrors();

  return { registeredCount };
}

// Ejecución directa por CLI si se invoca con `node scripts/alertEngine.js`
if (process.argv[1] && process.argv[1].endsWith('alertEngine.js')) {
  runAlertEngine().catch(err => {
    console.error('Error fatal en alertEngine:', err);
    process.exit(1);
  });
}
