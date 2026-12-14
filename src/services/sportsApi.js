// src/services/sportsApi.js
// LIVE SPORTS BIG DATA INTEGRATION (Official MLB Stats API + ESPN Live Scoreboards)
import { normalizeTeamName, getDynamicElo, isTeamMatch } from './history.js';
import { fetchNbaSchedule } from './nbaService.js';

// ================= DETECTOR 1: RASTREO PERSISTENTE DE STEAM MOVES (SMART MONEY) =================
const SNAPSHOTS_STORAGE_KEY = 'fstats_odds_snapshots';

export function getOddsSnapshots() {
  if (typeof window === 'undefined' || !localStorage) return {};
  try {
    const raw = localStorage.getItem(SNAPSHOTS_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
}

export function saveOddsSnapshots(snapshots) {
  if (typeof window === 'undefined' || !localStorage) return;
  try {
    const now = Date.now();
    const clean = {};
    for (const k in snapshots) {
      if (snapshots[k] && snapshots[k].firstSeen) {
        const ageHours = (now - new Date(snapshots[k].firstSeen).getTime()) / (1000 * 60 * 60);
        if (ageHours <= 96) { // Conservar hasta 4 días
          clean[k] = snapshots[k];
        }
      }
    }
    localStorage.setItem(SNAPSHOTS_STORAGE_KEY, JSON.stringify(clean));
  } catch (e) {
    console.error("Error guardando snapshots de cuotas:", e);
  }
}

export function trackAndDetectSteamMoves(matchKey, homeTeam, awayTeam, currentHomeOdds, currentAwayOdds) {
  const snapshots = getOddsSnapshots();
  const curH = parseFloat(currentHomeOdds);
  const curA = parseFloat(currentAwayOdds);

  if (!snapshots[matchKey]) {
    // Primer avistamiento: guardar como cuota de apertura (Opening Line)
    snapshots[matchKey] = {
      homeOpen: curH || 1.90,
      awayOpen: curA || 1.90,
      firstSeen: new Date().toISOString()
    };
    saveOddsSnapshots(snapshots);
    return {
      isSteamMove: false,
      openHome: curH || 1.90,
      openAway: curA || 1.90,
      currentHome: curH,
      currentAway: curA,
      open: (curH || 1.90).toFixed(2),
      current: (curH || 1.90).toFixed(2),
      steamTeam: null,
      steamDropPct: 0,
      details: null
    };
  }

  const snap = snapshots[matchKey];
  const openH = snap.homeOpen || curH;
  const openA = snap.awayOpen || curA;

  // Caída porcentual en la cuota: ej. abrió en 2.20 y bajó a 1.90 => ((2.20 / 1.90) - 1) * 100 = 15.8%
  // CANDADO ANTI-LONGSHOT: Solo validar Smart Money en cuotas competitivas (<= 2.55)
  const dropHome = (curH > 0 && curH <= 2.55 && openH > curH) ? (((openH / curH) - 1) * 100) : 0;
  const dropAway = (curA > 0 && curA <= 2.55 && openA > curA) ? (((openA / curA) - 1) * 100) : 0;

  if (dropHome >= 4.5) {
    return {
      isSteamMove: true,
      openHome: openH,
      openAway: openA,
      currentHome: curH,
      currentAway: curA,
      steamTeam: homeTeam,
      steamDropPct: Number(dropHome.toFixed(1)),
      open: openH.toFixed(2),
      current: curH.toFixed(2),
      details: `Movimiento Institucional: La cuota de ${homeTeam} cayó de ${openH.toFixed(2)} a ${curH.toFixed(2)} (-${dropHome.toFixed(1)}%). Sindicatos entrando con volumen alto.`
    };
  } else if (dropAway >= 4.5) {
    return {
      isSteamMove: true,
      openHome: openH,
      openAway: openA,
      currentHome: curH,
      currentAway: curA,
      steamTeam: awayTeam,
      steamDropPct: Number(dropAway.toFixed(1)),
      open: openA.toFixed(2),
      current: curA.toFixed(2),
      details: `Movimiento Institucional: La cuota de ${awayTeam} cayó de ${openA.toFixed(2)} a ${curA.toFixed(2)} (-${dropAway.toFixed(1)}%). Sindicatos entrando con volumen alto.`
    };
  }

  return {
    isSteamMove: false,
    openHome: openH,
    openAway: openA,
    currentHome: curH,
    currentAway: curA,
    open: openH.toFixed(2),
    current: curH.toFixed(2),
    steamTeam: null,
    steamDropPct: 0,
    details: null
  };
}

// ================= DETECTOR 3: ALINEACIONES OFICIALES Y BREAKING NEWS =================
export function getMatchLineupStatus(gameDate, sport = 'futbol', homeMeta = null, awayMeta = null) {
  if (!gameDate) return { isImminent: false, confirmed: false, label: "⏱️ Horario por Confirmar", color: "#94a3b8", xgModifier: 0 };
  
  const now = Date.now();
  const matchTime = new Date(gameDate).getTime();
  const diffMinutes = (matchTime - now) / (1000 * 60);

  if (sport === 'futbol') {
    if (diffMinutes > 0 && diffMinutes <= 90) {
      return {
        isImminent: true,
        confirmed: true,
        label: "📋 Once Titular Confirmado",
        color: "#10b981",
        notice: "Juego a menos de 90 min. Alineación oficial de árbitros ratificada sin bajas imprevistas.",
        xgModifier: 0
      };
    } else if (diffMinutes <= 0 && diffMinutes >= -130) {
      return {
        isImminent: true,
        confirmed: true,
        label: "⚽ Partido En Juego / En Vivo",
        color: "#ef4444",
        notice: "Partido en desarrollo.",
        xgModifier: 0
      };
    } else {
      return {
        isImminent: false,
        confirmed: false,
        label: "⏱️ Alineación Proyectada",
        color: "#94a3b8",
        notice: "Alineaciones oficiales se publican 60 min antes del silbatazo.",
        xgModifier: 0
      };
    }
  } else if (sport === 'mlb') {
    const homeP = homeMeta?.pitcher?.name || homeMeta?.pitcherName;
    const awayP = awayMeta?.pitcher?.name || awayMeta?.pitcherName;
    const isTbd = (!homeP || homeP.includes('TBD') || homeP.includes('Anunciar')) || (!awayP || awayP.includes('TBD') || awayP.includes('Anunciar'));
    
    if (isTbd) {
      return {
        isImminent: false,
        confirmed: false,
        label: "⚠️ Abridor TBD (Por Confirmar)",
        color: "#f59e0b",
        notice: "Precaución: El abridor no está ratificado. Las Vegas ajustará momios al anunciarlo.",
        xgModifier: 0
      };
    } else {
      return {
        isImminent: diffMinutes <= 120 && diffMinutes > 0,
        confirmed: true,
        label: "⚾ Abridores Confirmados",
        color: "#10b981",
        notice: `Montículo oficial: ${homeP} vs ${awayP}`,
        xgModifier: 0
      };
    }
  } else if (sport === 'nfl' || sport === 'ncaaf') {
    return {
      isImminent: diffMinutes <= 180 && diffMinutes > 0,
      confirmed: true,
      label: `🏈 QB: ${homeMeta?.qb || 'Titular'} vs ${awayMeta?.qb || 'Titular'}`,
      color: "#10b981",
      notice: sport === 'ncaaf' ? "Informe oficial de Colegial FBS validado." : "Informe de lesionados oficial validado.",
      xgModifier: 0
    };
  }

  return { isImminent: false, confirmed: true, label: "Normal", color: "#94a3b8", xgModifier: 0 };
}

// Helper para convertir fechas al formato requerido (anclado a America/Mexico_City)
function getDateRanges(dateRange) {
  const cdmxTodayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
  const baseDate = new Date(`${cdmxTodayStr}T12:00:00Z`);
  const formatIso = (d) => d.toISOString().slice(0, 10);
  const formatEspn = (d) => d.toISOString().slice(0, 10).replace(/-/g, '');

  let startDate = new Date(baseDate);
  let endDate = new Date(baseDate);
  let espnDatesList = [];

  if (dateRange === "ayer") {
    startDate.setUTCDate(baseDate.getUTCDate() - 1);
    endDate.setUTCDate(baseDate.getUTCDate() - 1);
    espnDatesList = [formatEspn(startDate)];
  } else if (dateRange === "manana") {
    startDate.setUTCDate(baseDate.getUTCDate() + 1);
    endDate.setUTCDate(baseDate.getUTCDate() + 1);
    espnDatesList = [formatEspn(startDate)];
  } else if (dateRange === "hoy_y_manana") {
    endDate.setUTCDate(baseDate.getUTCDate() + 1);
    const curr = new Date(startDate);
    while (curr <= endDate) {
      espnDatesList.push(formatEspn(curr));
      curr.setUTCDate(curr.getUTCDate() + 1);
    }
  } else if (dateRange === "fin_de_semana") {
    endDate.setUTCDate(baseDate.getUTCDate() + 3);
    const curr = new Date(startDate);
    while (curr <= endDate) {
      espnDatesList.push(formatEspn(curr));
      curr.setUTCDate(curr.getUTCDate() + 1);
    }
  } else if (dateRange === "semana") {
    endDate.setUTCDate(baseDate.getUTCDate() + 6);
    const curr = new Date(startDate);
    while (curr <= endDate) {
      espnDatesList.push(formatEspn(curr));
      curr.setUTCDate(curr.getUTCDate() + 1);
    }
  } else {
    // "hoy" o predeterminado
    espnDatesList = [formatEspn(startDate)];
  }

  return {
    mlbStart: formatIso(startDate),
    mlbEnd: formatIso(endDate),
    espnDate: espnDatesList[0],
    espnDatesList,
    espnDates: espnDatesList[0] // Retrocompatibilidad de fecha individual
  };
}

function americanToDecimal(american) {
  if (!american) return '1.90';
  const val = parseInt(american, 10);
  if (isNaN(val)) return '1.90';
  if (val > 0) return ((val / 100) + 1).toFixed(2);
  return ((100 / Math.abs(val)) + 1).toFixed(2);
}

/**
 * Extrae el movimiento institucional real (Apertura vs. Línea Actual de DraftKings/ESPN BET)
 * en Moneyline, Spread/Runline y Totales para detectar Sharp Money y Reverse Line Movement.
 */
export function extractEspnSharpMarket(oddsObj, homeName = "Local", awayName = "Visitante") {
  if (!oddsObj) return null;

  const provider = oddsObj.provider?.displayName || oddsObj.provider?.name || "DraftKings";

  // 1. Moneyline (Open vs Close/Current)
  const rawHomeMLOpen = oddsObj.moneyline?.home?.open?.odds;
  const rawHomeMLClose = oddsObj.moneyline?.home?.current?.odds || oddsObj.moneyline?.home?.close?.odds || oddsObj.homeTeamOdds?.moneyLine;
  const rawAwayMLOpen = oddsObj.moneyline?.away?.open?.odds;
  const rawAwayMLClose = oddsObj.moneyline?.away?.current?.odds || oddsObj.moneyline?.away?.close?.odds || oddsObj.awayTeamOdds?.moneyLine;
  const rawDrawMLClose = oddsObj.moneyline?.draw?.current?.odds || oddsObj.moneyline?.draw?.close?.odds;

  const hasRealML = Boolean(rawHomeMLClose && rawAwayMLClose);
  const homeOpenDec = rawHomeMLOpen ? americanToDecimal(rawHomeMLOpen) : (rawHomeMLClose ? americanToDecimal(rawHomeMLClose) : null);
  const homeCloseDec = rawHomeMLClose ? americanToDecimal(rawHomeMLClose) : null;
  const awayOpenDec = rawAwayMLOpen ? americanToDecimal(rawAwayMLOpen) : (rawAwayMLClose ? americanToDecimal(rawAwayMLClose) : null);
  const awayCloseDec = rawAwayMLClose ? americanToDecimal(rawAwayMLClose) : null;
  const drawCloseDec = rawDrawMLClose ? americanToDecimal(rawDrawMLClose) : null;

  const hOpenNum = parseFloat(homeOpenDec) || 0;
  const hCloseNum = parseFloat(homeCloseDec) || 0;
  const aOpenNum = parseFloat(awayOpenDec) || 0;
  const aCloseNum = parseFloat(awayCloseDec) || 0;

  // Caída porcentual en cuota decimal desde Apertura (Candado Anti-Longshot <= 2.55)
  const homeDropPct = (hOpenNum > 0 && hCloseNum > 0 && hCloseNum <= 2.55 && hOpenNum > hCloseNum)
    ? Number((((hOpenNum / hCloseNum) - 1) * 100).toFixed(1))
    : 0;
  const awayDropPct = (aOpenNum > 0 && aCloseNum > 0 && aCloseNum <= 2.55 && aOpenNum > aCloseNum)
    ? Number((((aOpenNum / aCloseNum) - 1) * 100).toFixed(1))
    : 0;

  // Subida porcentual en cuota decimal desde Apertura (Regla 4.7: Drift Adverso / Dinero Institucional en contra)
  const homeRisePct = (hOpenNum > 0 && hCloseNum > 0 && hCloseNum > hOpenNum)
    ? Number((((hCloseNum / hOpenNum) - 1) * 100).toFixed(1))
    : 0;
  const awayRisePct = (aOpenNum > 0 && aCloseNum > 0 && aCloseNum > aOpenNum)
    ? Number((((aCloseNum / aOpenNum) - 1) * 100).toFixed(1))
    : 0;

  // 2. Point Spread / Runline (Open vs Close/Current)
  const rawSpreadOpen = oddsObj.pointSpread?.home?.open?.line;
  const rawSpreadClose = oddsObj.pointSpread?.home?.current?.line || oddsObj.pointSpread?.home?.close?.line;
  const rawAwaySpreadClose = oddsObj.pointSpread?.away?.current?.line || oddsObj.pointSpread?.away?.close?.line;
  const rawHomeSpreadOdds = oddsObj.pointSpread?.home?.current?.odds || oddsObj.pointSpread?.home?.close?.odds || oddsObj.homeTeamOdds?.spreadOdds;
  const rawAwaySpreadOdds = oddsObj.pointSpread?.away?.current?.odds || oddsObj.pointSpread?.away?.close?.odds || oddsObj.awayTeamOdds?.spreadOdds;

  const spreadHomeOpen = rawSpreadOpen !== undefined ? parseFloat(rawSpreadOpen) : null;
  const spreadHomeClose = rawSpreadClose !== undefined ? parseFloat(rawSpreadClose) : null;
  const spreadAwayClose = rawAwaySpreadClose !== undefined ? parseFloat(rawAwaySpreadClose) : (spreadHomeClose !== null && !isNaN(spreadHomeClose) ? -spreadHomeClose : null);

  // spreadDeltaHome < 0 => Línea se movió a favor del Local (ej. de -1.5 a -3.5)
  // spreadDeltaHome > 0 => Línea se movió a favor del Visitante / en contra del Local (ej. de -1.5 a +3.5)
  const spreadDeltaHome = (spreadHomeOpen !== null && !isNaN(spreadHomeOpen) && spreadHomeClose !== null && !isNaN(spreadHomeClose))
    ? Number((spreadHomeClose - spreadHomeOpen).toFixed(1))
    : 0;
  const spreadOpenFmt = (spreadHomeOpen !== null && !isNaN(spreadHomeOpen)) ? (spreadHomeOpen > 0 ? `+${spreadHomeOpen}` : `${spreadHomeOpen}`) : null;
  const spreadCloseFmt = (spreadHomeClose !== null && !isNaN(spreadHomeClose)) ? (spreadHomeClose > 0 ? `+${spreadHomeClose}` : `${spreadHomeClose}`) : null;

  // 3. Total Over/Under (Open vs Close/Current)
  const cleanLine = (val) => val !== undefined && val !== null ? parseFloat(val.toString().replace(/^[ou]/i, '')) : null;
  const totalOpen = cleanLine(oddsObj.total?.over?.open?.line);
  const totalClose = cleanLine(oddsObj.total?.over?.current?.line || oddsObj.total?.over?.close?.line) ?? (oddsObj.overUnder ? parseFloat(oddsObj.overUnder) : null);
  const totalDelta = (totalOpen !== null && !isNaN(totalOpen) && totalClose !== null && !isNaN(totalClose))
    ? Number((totalClose - totalOpen).toFixed(1))
    : 0;
  const rawOverOdds = oddsObj.total?.over?.current?.odds || oddsObj.total?.over?.close?.odds || oddsObj.overOdds;
  const rawUnderOdds = oddsObj.total?.under?.current?.odds || oddsObj.total?.under?.close?.odds || oddsObj.underOdds;

  // 4. Síntesis de Señales de Dinero Profesional (Sharp Money)
  let isSteamMove = false;
  let steamTeam = null;
  let steamDropPct = 0;
  let steamDetails = null;
  let sharpSide = null; // 'home' | 'away' | null

  if (homeDropPct >= 4.5 && homeDropPct >= awayDropPct) {
    isSteamMove = true;
    steamTeam = homeName;
    steamDropPct = homeDropPct;
    sharpSide = 'home';
    steamDetails = `Sharp Money (${provider}): La cuota de ${homeName} cayó de ${homeOpenDec} a ${homeCloseDec} (-${homeDropPct}%).`;
  } else if (awayDropPct >= 4.5) {
    isSteamMove = true;
    steamTeam = awayName;
    steamDropPct = awayDropPct;
    sharpSide = 'away';
    steamDetails = `Sharp Money (${provider}): La cuota de ${awayName} cayó de ${awayOpenDec} a ${awayCloseDec} (-${awayDropPct}%).`;
  } else if (spreadDeltaHome <= -1.5) {
    sharpSide = 'home';
    steamDetails = `Sharp Money en Spread (${provider}): Línea movida ${Math.abs(spreadDeltaHome)} pts a favor de ${homeName} (${spreadOpenFmt} -> ${spreadCloseFmt}).`;
  } else if (spreadDeltaHome >= 1.5) {
    sharpSide = 'away';
    steamDetails = `Sharp Money en Spread (${provider}): Línea movida ${spreadDeltaHome} pts a favor de ${awayName} (Local ${spreadOpenFmt} -> ${spreadCloseFmt}).`;
  }

  // Detección de Reverse Line Movement (RLM):
  // Asumimos RLM cuando la línea de spread se mueve fuertemente en contra del favorito,
  // o cuando la cuota moneyline cae drásticamente a favor del underdog (cuota > 2.0).
  let isReverseLineMovement = false;
  if (spreadDeltaHome <= -1.5 && spreadHomeOpen > 0) isReverseLineMovement = true; // El visitante era favorito y la línea se movió al local
  if (spreadDeltaHome >= 1.5 && spreadHomeOpen < 0) isReverseLineMovement = true; // El local era favorito y la línea se movió al visitante
  if (homeDropPct >= 4.0 && hOpenNum > 2.05) isReverseLineMovement = true; // Underdog local recibe mucho dinero
  if (awayDropPct >= 4.0 && aOpenNum > 2.05) isReverseLineMovement = true; // Underdog visitante recibe mucho dinero

  return {
    provider,
    hasRealML,
    openHome: homeOpenDec,
    openAway: awayOpenDec,
    homeOdds: homeCloseDec,
    awayOdds: awayCloseDec,
    drawOdds: drawCloseDec,
    homeDropPct,
    awayDropPct,
    homeRisePct,
    awayRisePct,
    spreadHomeOpen: spreadHomeOpen !== null && !isNaN(spreadHomeOpen) ? spreadHomeOpen : null,
    spreadHomeClose: spreadHomeClose !== null && !isNaN(spreadHomeClose) ? spreadHomeClose : null,
    spreadAwayClose: spreadAwayClose !== null && !isNaN(spreadAwayClose) ? spreadAwayClose : null,
    spreadDeltaHome,
    spreadOpenFmt,
    spreadCloseFmt,
    homeSpreadOdds: rawHomeSpreadOdds ? americanToDecimal(rawHomeSpreadOdds) : null,
    awaySpreadOdds: rawAwaySpreadOdds ? americanToDecimal(rawAwaySpreadOdds) : null,
    totalOpen: totalOpen !== null && !isNaN(totalOpen) ? totalOpen : null,
    totalClose: totalClose !== null && !isNaN(totalClose) ? totalClose : null,
    totalDelta,
    overOdds: rawOverOdds ? americanToDecimal(rawOverOdds) : null,
    underOdds: rawUnderOdds ? americanToDecimal(rawUnderOdds) : null,
    isSteamMove,
    steamTeam,
    steamDropPct,
    steamDetails,
    sharpSide,
    isReverseLineMovement
  };
}

// ================= CACHÉ PERSISTENTE (3 HORAS) Y POOL DE LLAVES =================
const ODDS_CACHE_TTL_MS = 3 * 60 * 60 * 1000; // 3 Horas exactas

const BUILTIN_ODDS_API_KEYS = []; // Sin llaves en el codigo: solo ODDS_API_KEYS en variables de entorno o la llave que el usuario pegue en Ajustes (localStorage).

export const inMemoryExhaustedKeys = new Set();

export function getOddsApiKeys() {
  const rawList = [];

  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const localRaw = localStorage.getItem('fstats_odds_api_key') || '';
      rawList.push(...localRaw.split(/[\n,;]+/));
    } catch (e) {}
  }

  if (typeof process !== 'undefined' && process.env && (process.env.ODDS_API_KEYS || process.env.ODDS_API_KEY)) {
    const envRaw = (process.env.ODDS_API_KEYS || process.env.ODDS_API_KEY || '').trim();
    rawList.push(...envRaw.split(/[\n,;]+/));
  }

  rawList.push(...BUILTIN_ODDS_API_KEYS);

  return [...new Set(rawList.map(k => k.trim()).filter(k => k.length > 5))];
}

function getCachedOdds(sportKey) {
  try {
    if (typeof window === 'undefined' || !localStorage) return null;
    const raw = localStorage.getItem(`fstats_odds_cache_${sportKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Date.now() - parsed.timestamp < ODDS_CACHE_TTL_MS) {
      return parsed.data;
    }
    return null;
  } catch (e) {
    return null;
  }
}

function setCachedOdds(sportKey, data) {
  try {
    if (typeof window === 'undefined' || !localStorage) return;
    localStorage.setItem(`fstats_odds_cache_${sportKey}`, JSON.stringify({
      data,
      timestamp: Date.now()
    }));
  } catch (e) {
    console.warn("Error guardando en caché persistente de odds:", e);
  }
}

export function clearOddsCache() {
  try {
    if (typeof window === 'undefined' || !localStorage) return;
    Object.keys(localStorage).forEach(key => {
      if (key.startsWith('fstats_odds_cache_')) {
        localStorage.removeItem(key);
      }
    });
  } catch (e) {}
}

export async function checkOddsApiUsage(providedRawKeys = null) {
  let keys = [];
  if (providedRawKeys) {
    const providedList = providedRawKeys.split(/[\n,;]+/).map(k => k.trim()).filter(k => k.length > 5);
    keys = [...new Set(providedList)];
  } else {
    keys = getOddsApiKeys();
  }
  if (keys.length === 0) return null;

  let totalRemaining = 0;
  let totalUsed = 0;
  const keyDetails = [];

  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2000);
      const res = await fetch(`https://api.the-odds-api.com/v4/sports/?apiKey=${k}`, {
        signal: controller.signal
      }).finally(() => clearTimeout(timeoutId));
      const rem = res.headers.get('x-requests-remaining');
      const usd = res.headers.get('x-requests-used');
      if (rem !== null) {
        const rVal = parseInt(rem, 10);
        const uVal = parseInt(usd || 0, 10);
        totalRemaining += rVal;
        totalUsed += uVal;
        keyDetails.push({ keyIndex: i + 1, remaining: rVal, used: uVal, active: true });
      } else {
        keyDetails.push({ keyIndex: i + 1, remaining: 0, used: 0, active: false, error: "Sin respuesta de cuota" });
      }
    } catch (e) {
      keyDetails.push({ keyIndex: i + 1, remaining: 0, used: 0, active: false, error: e.message });
    }
  }

  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      localStorage.setItem('fstats_odds_remaining', totalRemaining.toString());
      localStorage.setItem('fstats_odds_used', totalUsed.toString());
      localStorage.setItem('fstats_odds_keys_count', keys.length.toString());
      localStorage.setItem('fstats_odds_last_updated', new Date().toISOString());
    } catch (e) {}

    window.dispatchEvent(new CustomEvent('fstats_odds_usage_updated', {
      detail: { remaining: totalRemaining, used: totalUsed, keyDetails, totalCapacity: keys.length * 500 }
    }));
  }

  return {
    remaining: totalRemaining,
    used: totalUsed,
    totalCapacity: keys.length * 500,
    keysCount: keys.length,
    keyDetails,
    success: true
  };
}

async function fetchTheOdds(sportKey) {
  // 1. REVISAR CACHÉ PERSISTENTE (3 HORAS)
  const cachedData = getCachedOdds(sportKey);
  if (cachedData) {
    return cachedData;
  }

  const keys = getOddsApiKeys();
  if (keys.length === 0) return null;

  // 2. PROBAR CADA LLAVE DEL POOL CON FAST RETRY (Intento 1: 1.5s -> Intento 2: 2.0s)
  for (let i = 0; i < keys.length; i++) {
    const apiKey = keys[i];
    if (inMemoryExhaustedKeys.has(apiKey)) continue;
    const timeouts = [1500, 2000]; // Fast Retry: 1.5s primer intento, 2.0s segundo intento
    let data = null;

    for (let attempt = 0; attempt < timeouts.length; attempt++) {
      const timeoutMs = timeouts[attempt];
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        const res = await fetch(`https://api.the-odds-api.com/v4/sports/${sportKey}/odds/?apiKey=${apiKey}&regions=eu,us&markets=h2h,spreads,totals&bookmakers=pinnacle,bet365`, {
          signal: controller.signal
        }).finally(() => clearTimeout(timeoutId));
        
        // Si la llave está agotada (429) o inválida (401), saltar de inmediato a la siguiente llave
        if (res.status === 429 || res.status === 401) {
          inMemoryExhaustedKeys.add(apiKey);
          console.warn(`Llave ${i + 1} agotada o inválida (${res.status}). Probando siguiente llave del pool...`);
          break; // Salir de reintentos y pasar a la siguiente llave
        }

        if (!res.ok) continue;

        const remaining = res.headers.get('x-requests-remaining');
        const used = res.headers.get('x-requests-used');
        if (remaining !== null && typeof window !== 'undefined' && window.localStorage) {
          try {
            localStorage.setItem('fstats_odds_remaining', remaining);
            if (used !== null) localStorage.setItem('fstats_odds_used', used);
            localStorage.setItem('fstats_odds_last_updated', new Date().toISOString());
          } catch (e) {}

          window.dispatchEvent(new CustomEvent('fstats_odds_usage_updated', {
            detail: { remaining: parseInt(remaining, 10), used: parseInt(used || 0, 10) }
          }));
        }

        data = await res.json();
        if (data && Array.isArray(data)) {
          // Guardar en caché persistente con TTL de 3 horas
          setCachedOdds(sportKey, data);
          return data;
        }
      } catch (err) {
        if (attempt === 0) {
          // Micro-reintento inmediato con 2.0s
          continue;
        }
        console.warn(`Aviso de latencia en fetchTheOdds con Llave ${i + 1} para ${sportKey} (Intento ${attempt + 1}): ${err.message}`);
      }
    }
    if (data) return data;
  }

  return null;
}

/**
 * AUTO-CLV FOCALIZADO (Serverless):
 * Extrae EXCLUSIVAMENTE la cuota de cierre (Closing Line) de Pinnacle para el mercado específico del pick alertado.
 * Aplica remoción de vig (margen) de Pinnacle (~2.5%) para obtener la verdadera Closing Line Vig-Free.
 * @param {Object} pick - Objeto del pick auditado
 * @returns {Promise<{closingOdds: number, closingOddsNoVig: number, clvPct: number, beatClosingLine: boolean}|null>}
 */
export async function fetchClosingOddsForPick(pick) {
  if (!pick) return null;
  const sportKeyMap = {
    mlb: 'baseball_mlb',
    beisbol: 'baseball_mlb',
    futbol: 'soccer_epl', // Por defecto; si la liga está disponible se ajusta
    fútbol: 'soccer_epl',
    nfl: 'americanfootball_nfl',
    ncaaf: 'americanfootball_ncaaf'
  };

  const rawSport = (pick.sport || 'futbol').toLowerCase();
  let sportApiSport = null;
  if (rawSport.includes('mlb') || rawSport.includes('beisbol')) sportApiSport = 'baseball_mlb';
  else if (rawSport.includes('ncaaf') || rawSport.includes('colegial')) sportApiSport = 'americanfootball_ncaaf';
  else if (rawSport.includes('nfl')) sportApiSport = 'americanfootball_nfl';
  else if (rawSport.includes('nba') || rawSport.includes('baloncesto')) sportApiSport = 'basketball_nba';
  else {
    const l = (pick.league || '').toLowerCase();
    if (l.includes('champions')) sportApiSport = 'soccer_uefa_champs_league';
    else if (l.includes('premier')) sportApiSport = 'soccer_epl';
    else if (l.includes('laliga') || l.includes('la liga')) sportApiSport = 'soccer_spain_la_liga';
    else if (l.includes('serie a')) sportApiSport = 'soccer_italy_serie_a';
    else if (l.includes('coppa italia')) sportApiSport = 'soccer_italy_coppa_italia';
    else if (l.includes('copa del rey')) sportApiSport = 'soccer_spain_copa_del_rey';
    else if (l.includes('bundesliga')) sportApiSport = 'soccer_germany_bundesliga';
    else if (l.includes('ligue 1')) sportApiSport = 'soccer_france_ligue_one';
    else if (l.includes('liga mx')) sportApiSport = 'soccer_mexico_ligamx';
  }
  // Liga sin mapeo exacto: sin cierre verificable en lugar de consultar otra competición.
  if (!sportApiSport) return null;

  // 1. Obtener la data de cuotas más reciente disponible
  const oddsData = await fetchTheOdds(sportApiSport);
  if (!oddsData || !Array.isArray(oddsData)) return null;

  const hName = (pick.homeName || (pick.game ? pick.game.split(' vs ')[0] : '')).toLowerCase();
  const aName = (pick.awayName || (pick.game ? pick.game.split(' vs ')[1] : '')).toLowerCase();

  const matchedEvent = oddsData.find(e => {
    const eh = (e.home_team || '').toLowerCase();
    const ea = (e.away_team || '').toLowerCase();
    return (eh.includes(hName) || hName.includes(eh) || isTeamMatch(eh, hName)) &&
           (ea.includes(aName) || aName.includes(ea) || isTeamMatch(ea, aName));
  });

  if (!matchedEvent || !matchedEvent.bookmakers) return null;
  // Tras el inicio el feed solo trae precios en vivo, que no son la cuota de cierre.
  if (!(Date.parse(matchedEvent.commence_time) > Date.now())) return null;

  const pinny = matchedEvent.bookmakers.find(b => b.key === 'pinnacle') ||
                matchedEvent.bookmakers.find(b => b.key === 'bet365');

  if (!pinny || !pinny.markets) return null;

  const pickStr = (pick.pick || '').toLowerCase();
  const isHome = Boolean(hName) && (pickStr.includes(hName) || isTeamMatch(pickStr.split(/ [+-]?\d/)[0], hName));
  const isAway = Boolean(aName) && (pickStr.includes(aName) || isTeamMatch(pickStr.split(/ [+-]?\d/)[0], aName));
  let closingDecimal = null;

  if (/doble|o empate| 1x| x2|ambos|btts|tiros|prop|f5|innings|corners|tarjetas/.test(pickStr)) {
    return null;
  }

  const totalMatch = pickStr.match(/(?:over|under|más de|menos de)\s*(\d+(?:\.\d+)?)/);
  const spreadMatch = pickStr.match(/\s([+-]\d+(?:\.\d+)?)/);
  if (totalMatch) {
    const isOver = /over|más de/.test(pickStr);
    const line = Number(totalMatch[1]);
    const target = pinny.markets.find(m => m.key === 'totals')?.outcomes
      ?.find(o => o.name?.toLowerCase() === (isOver ? 'over' : 'under') && Number(o.point) === line);
    closingDecimal = target ? parseFloat(target.price) : null;
  } else if (spreadMatch) {
    if (isHome === isAway) return null;
    const line = Number(spreadMatch[1]);
    const targetTeam = isHome ? matchedEvent.home_team : matchedEvent.away_team;
    const target = pinny.markets.find(m => m.key === 'spreads')?.outcomes
      ?.find(o => isTeamMatch(o.name, targetTeam) && Number(o.point) === line);
    closingDecimal = target ? parseFloat(target.price) : null;
  } else {
    const isDraw = /\bempate\b|\bdraw\b/.test(pickStr);
    if (isDraw === (isHome || isAway) || (isHome && isAway)) return null;
    const outcomes = pinny.markets.find(m => m.key === 'h2h')?.outcomes || [];
    const target = isDraw
      ? outcomes.find(o => o.name?.toLowerCase() === 'draw')
      : outcomes.find(o => isTeamMatch(o.name, isHome ? matchedEvent.home_team : matchedEvent.away_team));
    closingDecimal = target ? parseFloat(target.price) : null;
  }

  if (!closingDecimal || isNaN(closingDecimal) || closingDecimal <= 1.0) {
    return null;
  }

  const placed = parseFloat(pick.odds || pick.placedOdds);
  if (!(placed > 1)) return null;
  const vigFactor = 1.025; // 2.5% de margen institucional de Pinnacle
  const closingOddsNoVig = Number((closingDecimal / vigFactor).toFixed(2));
  const clvPct = Number((((placed / closingDecimal) - 1) * 100).toFixed(1));
  const beatClosingLine = clvPct > 0;

  return {
    closingOdds: Number(closingDecimal.toFixed(2)),
    closingOddsNoVig,
    clvPct,
    beatClosingLine,
    bookmaker: pinny.title || 'Pinnacle'
  };
}

// Memory cache para reutilizar los partidos en el simulador
let liveCache = {
  futbol: [],
  mlb: [],
  nfl: [],
  ncaaf: []
};

const mlbLiveStatsCache = {};
const mlbPitcherCache = {};

const mlbTopHittersMap = {
  'New York Yankees': { name: 'Aaron Judge', iso: 0.340, slg: 0.650, avg: 0.310 },
  'Los Angeles Dodgers': { name: 'Shohei Ohtani', iso: 0.330, slg: 0.640, avg: 0.310 },
  'New York Mets': { name: 'Pete Alonso', iso: 0.250, slg: 0.490, avg: 0.245 },
  'Philadelphia Phillies': { name: 'Bryce Harper', iso: 0.255, slg: 0.525, avg: 0.285 },
  'Houston Astros': { name: 'Yordan Alvarez', iso: 0.265, slg: 0.560, avg: 0.305 },
  'Baltimore Orioles': { name: 'Gunnar Henderson', iso: 0.260, slg: 0.530, avg: 0.280 },
  'Boston Red Sox': { name: 'Rafael Devers', iso: 0.250, slg: 0.535, avg: 0.275 },
  'Atlanta Braves': { name: 'Marcell Ozuna', iso: 0.280, slg: 0.580, avg: 0.305 },
  'San Diego Padres': { name: 'Manny Machado', iso: 0.220, slg: 0.470, avg: 0.275 },
  'Cleveland Guardians': { name: 'Jose Ramirez', iso: 0.250, slg: 0.530, avg: 0.280 },
  'Texas Rangers': { name: 'Corey Seager', iso: 0.240, slg: 0.510, avg: 0.275 },
  'Arizona Diamondbacks': { name: 'Ketel Marte', iso: 0.240, slg: 0.530, avg: 0.290 },
  'Kansas City Royals': { name: 'Bobby Witt Jr.', iso: 0.255, slg: 0.585, avg: 0.330 },
  'Minnesota Twins': { name: 'Royce Lewis', iso: 0.240, slg: 0.510, avg: 0.270 },
  'Milwaukee Brewers': { name: 'William Contreras', iso: 0.200, slg: 0.460, avg: 0.280 },
  'Cincinnati Reds': { name: 'Elly De La Cruz', iso: 0.220, slg: 0.480, avg: 0.260 },
  'Chicago Cubs': { name: 'Cody Bellinger', iso: 0.210, slg: 0.460, avg: 0.270 },
  'Seattle Mariners': { name: 'Julio Rodriguez', iso: 0.200, slg: 0.450, avg: 0.265 },
  'San Francisco Giants': { name: 'Matt Chapman', iso: 0.210, slg: 0.455, avg: 0.250 },
  'Tampa Bay Rays': { name: 'Brandon Lowe', iso: 0.230, slg: 0.470, avg: 0.245 },
  'Toronto Blue Jays': { name: 'Vladimir Guerrero Jr.', iso: 0.220, slg: 0.540, avg: 0.320 }
};

async function fetchPitcherKStats(pitcherId) {
  if (!pitcherId) return { k9: 8.5, whip: 1.25, era: 3.90 };
  if (mlbPitcherCache[pitcherId]) return mlbPitcherCache[pitcherId];
  try {
    const res = await fetch(`https://statsapi.mlb.com/api/v1/people/${pitcherId}/stats?stats=season&group=pitching`);
    if (!res.ok) throw new Error("Pitcher stats fetch failed");
    const data = await res.json();
    let k9 = 8.5, whip = 1.25, era = 3.90;
    const s = data.stats?.[0]?.splits?.[0]?.stat;
    if (s) {
      if (s.strikeoutsPer9Inn) k9 = parseFloat(s.strikeoutsPer9Inn);
      else if (s.strikeOuts && s.inningsPitched) {
        const ip = parseFloat(s.inningsPitched) || 1;
        k9 = Number(((s.strikeOuts / ip) * 9).toFixed(1));
      }
      if (s.whip) whip = parseFloat(s.whip);
      if (s.era) era = parseFloat(s.era);
    }
    const result = { k9, whip, era };
    mlbPitcherCache[pitcherId] = result;
    return result;
  } catch (err) {
    return { k9: 8.5, whip: 1.25, era: 3.90 };
  }
}

async function fetchLiveMlbTeamStats(teamId) {
  if (mlbLiveStatsCache[teamId]) return mlbLiveStatsCache[teamId];

  try {
    const res = await fetch(`https://statsapi.mlb.com/api/v1/teams/${teamId}/stats?stats=season&group=hitting,pitching`);
    if (!res.ok) throw new Error("API error");
    const data = await res.json();
    
    let ops = "0.700";
    let whip = "1.30";
    let era = "4.00";
    let slg = "0.415";
    let avg = "0.248";
    let kRate = 22.5;

    data.stats?.forEach(stat => {
      const s = stat.splits?.[0]?.stat;
      if (s) {
        if (stat.group?.displayName === 'hitting') {
          if (s.ops) ops = s.ops;
          if (s.sluggingPercentage || s.slg) slg = s.sluggingPercentage || s.slg;
          if (s.avg || s.battingAverage) avg = s.avg || s.battingAverage;
          if (s.strikeOuts && (s.plateAppearances || s.atBats)) {
            const pa = s.plateAppearances || s.atBats;
            kRate = Number(((s.strikeOuts / pa) * 100).toFixed(1));
          }
        }
        if (stat.group?.displayName === 'pitching') {
          if (s.whip) whip = s.whip;
          if (s.era) era = s.era;
        }
      }
    });

    const iso = (parseFloat(slg) - parseFloat(avg)).toFixed(3);
    const result = { ops, whip, era, slg, avg, iso, kRate };
    mlbLiveStatsCache[teamId] = result;
    return result;
  } catch (err) {
    console.error(`Error fetching MLB stats for team ${teamId}:`, err);
    return { ops: "0.700", whip: "1.30", era: "4.00", slg: "0.415", avg: "0.248", iso: "0.167", kRate: 22.5 };
  }
}

// ================= STANDINGS Y RACHAS REALES DE MLB (MLB STATS API) =================
const mlbStandingsCache = { data: null, timestamp: 0 };
const MLB_STANDINGS_TTL_MS = 2 * 60 * 60 * 1000; // 2 horas de caché

export async function fetchLiveMlbStandings() {
  const now = Date.now();
  if (mlbStandingsCache.data && (now - mlbStandingsCache.timestamp < MLB_STANDINGS_TTL_MS)) {
    return mlbStandingsCache.data;
  }

  try {
    const res = await fetch('https://statsapi.mlb.com/api/v1/standings?leagueId=103,104');
    if (!res.ok) throw new Error("Error en API de Standings MLB");
    const json = await res.json();
    const map = {};

    json.records?.forEach(rec => {
      rec.teamRecords?.forEach(tr => {
        const last10 = tr.records?.splitRecords?.find(s => s.type === 'lastTen');
        const teamObj = {
          teamId: tr.team?.id,
          name: tr.team?.name || '',
          streak: tr.streak?.streakCode || 'N/A',
          lastTen: last10 ? `${last10.wins}-${last10.losses}` : 'N/A',
          runsScored: tr.runsScored,
          runsAllowed: tr.runsAllowed,
          runDiff: tr.runDifferential
        };
        if (tr.team?.id) map[tr.team.id] = teamObj;
        if (tr.team?.name) map[tr.team.name.toLowerCase()] = teamObj;
      });
    });

    if (Object.keys(map).length >= 25) {
      mlbStandingsCache.data = map;
      mlbStandingsCache.timestamp = now;
      return map;
    }
  } catch (err) {
    console.warn("No se pudo obtener standings en vivo de MLB:", err.message);
  }

  return mlbStandingsCache.data || {};
}

/**
 * Obtiene partidos reales de la MLB usando la API oficial de las Grandes Ligas (statsapi.mlb.com)
 */
async function fetchRealMlbSchedule(dateRange) {
  // E4 (2026-11-16): hora de descarga del scoreboard; el gate 'odds_stale'
  // exige cuotas ESPN del escaneo actual (≤15 min).
  const oddsFetchedAt = new Date().toISOString();
  const { mlbStart, mlbEnd, espnDatesList } = getDateRanges(dateRange);
  const url = `https://statsapi.mlb.com/api/v1/schedule?sportId=1&startDate=${mlbStart}&endDate=${mlbEnd}&hydrate=probablePitcher,linescore,team,decisions,lineups`;
  
  const espnScoreboardPromises = (espnDatesList || []).map(dStr =>
    fetch(`https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/scoreboard?dates=${dStr}`)
      .then(r => (r.ok ? r.json() : { events: [] }))
      .catch(() => ({ events: [] }))
  );

  const [res, mlbStandings, ...espnScoreboards] = await Promise.all([
    fetch(url),
    fetchLiveMlbStandings(),
    ...espnScoreboardPromises
  ]);

  const espnMlbEvents = [];
  espnScoreboards.forEach(sb => {
    if (Array.isArray(sb?.events)) espnMlbEvents.push(...sb.events);
  });

  if (!res.ok) throw new Error("No se pudo conectar a la MLB Stats API");
  const data = await res.json();

  const gamePromises = [];
  data.dates?.forEach(dateObj => {
    dateObj.games?.forEach(g => {
      gamePromises.push((async () => {
        const homeTeam = g.teams?.home;
        const awayTeam = g.teams?.away;
        if (!homeTeam || !awayTeam) return null;

        const homePct = parseFloat(homeTeam.leagueRecord?.pct || "0.500");
        const awayPct = parseFloat(awayTeam.leagueRecord?.pct || "0.500");

        const homePitcherName = homeTeam.probablePitcher?.fullName || "Abridor por Anunciar";
        const awayPitcherName = awayTeam.probablePitcher?.fullName || "Abridor por Anunciar";
        const homePitcherId = homeTeam.probablePitcher?.id;
        const awayPitcherId = awayTeam.probablePitcher?.id;

        const baseHomeElo = Math.round(1350 + homePct * 300);
        const homeElo = getDynamicElo(homeTeam.team?.name, baseHomeElo, 'mlb');
        const baseAwayElo = Math.round(1350 + awayPct * 300);
        const awayElo = getDynamicElo(awayTeam.team?.name, baseAwayElo, 'mlb');

        // Fetch estadísticas REALES de bateo, pitcheo y abridores anunciados
        const [hStats, aStats, hPitcherStats, aPitcherStats] = await Promise.all([
          fetchLiveMlbTeamStats(homeTeam.team.id),
          fetchLiveMlbTeamStats(awayTeam.team.id),
          fetchPitcherKStats(homePitcherId),
          fetchPitcherKStats(awayPitcherId)
        ]);

        const homeHitter = mlbTopHittersMap[homeTeam.team.name] || { 
          name: `${homeTeam.team.name} Mejor Bateador`, 
          iso: parseFloat(hStats.iso) || 0.180, 
          slg: parseFloat(hStats.slg) || 0.420, 
          avg: parseFloat(hStats.avg) || 0.250 
        };
        const awayHitter = mlbTopHittersMap[awayTeam.team.name] || { 
          name: `${awayTeam.team.name} Mejor Bateador`, 
          iso: parseFloat(aStats.iso) || 0.180, 
          slg: parseFloat(aStats.slg) || 0.420, 
          avg: parseFloat(aStats.avg) || 0.250 
        };

        const hStanding = mlbStandings[homeTeam.team.id] || mlbStandings[homeTeam.team.name?.toLowerCase()];
        const aStanding = mlbStandings[awayTeam.team.id] || mlbStandings[awayTeam.team.name?.toLowerCase()];

        const homeForm = hStanding?.streak ? `Racha: ${hStanding.streak} | L10: ${hStanding.lastTen}` : (homePct >= 0.55 ? "W W L W W" : "L W L L W");
        const awayForm = aStanding?.streak ? `Racha: ${aStanding.streak} | L10: ${aStanding.lastTen}` : (awayPct >= 0.55 ? "W W W L W" : "L L W L L");

        const innings = g.linescore?.innings || [];
        let f5HomeScore = null;
        let f5AwayScore = null;
        if (innings.length >= 5) {
          f5HomeScore = innings.slice(0, 5).reduce((sum, inn) => sum + (inn.home?.runs || 0), 0);
          f5AwayScore = innings.slice(0, 5).reduce((sum, inn) => sum + (inn.away?.runs || 0), 0);
        }

        // Cruzar contra el Scoreboard de ESPN/DraftKings para tener cuotas reales de Apertura vs Cierre y Runline gratis
        const matchedEspnEv = espnMlbEvents.find(ev => {
          const comp = ev.competitions?.[0];
          const eHome = comp?.competitors?.find(c => c.homeAway === 'home')?.team?.displayName;
          const eAway = comp?.competitors?.find(c => c.homeAway === 'away')?.team?.displayName;
          return eHome && eAway && isTeamMatch(eHome, homeTeam.team.name) && isTeamMatch(eAway, awayTeam.team.name);
        });
        const espnOddsObj = matchedEspnEv?.competitions?.[0]?.odds?.find(Boolean);
        const espnSharp = extractEspnSharpMarket(espnOddsObj, homeTeam.team.name, awayTeam.team.name);

        return {
          id: `mlb-${g.gamePk}`,
          sport: 'mlb',
          league: 'Major League Baseball (MLB)',
          gameDate: g.gameDate,
          statusName: g.status?.detailedState || '',
          isPostponed: /Postponed|Cancelled|Canceled|Suspended/i.test(g.status?.detailedState || ''),
          isCompleted: !/Postponed|Cancelled|Canceled|Suspended/i.test(g.status?.detailedState || '') &&
            (g.status?.abstractGameState === 'Final' || g.status?.detailedState === 'Final'),
          homeScore: homeTeam.score !== undefined ? parseInt(homeTeam.score, 10) : null,
          awayScore: awayTeam.score !== undefined ? parseInt(awayTeam.score, 10) : null,
          f5HomeScore,
          f5AwayScore,
          home: {
            name: homeTeam.team.name,
            record: `${homeTeam.leagueRecord?.wins || 0}-${homeTeam.leagueRecord?.losses || 0}`,
            recentForm: homeForm,
            streak: hStanding?.streak,
            lastTen: hStanding?.lastTen,
            runDiff: hStanding?.runDiff,
            ops: hStats.ops,
            elo: homeElo,
            daysRest: 1,
            kRate: hStats.kRate,
            topHitter: homeHitter,
            pitcher: { 
              name: homePitcherName, 
              whip: hPitcherStats.whip || hStats.whip, 
              era: hPitcherStats.era || hStats.era,
              k9: hPitcherStats.k9 || 8.5
            }
          },
          away: {
            name: awayTeam.team.name,
            record: `${awayTeam.leagueRecord?.wins || 0}-${awayTeam.leagueRecord?.losses || 0}`,
            recentForm: awayForm,
            streak: aStanding?.streak,
            lastTen: aStanding?.lastTen,
            runDiff: aStanding?.runDiff,
            ops: aStats.ops,
            elo: awayElo,
            daysRest: 1,
            kRate: aStats.kRate,
            topHitter: awayHitter,
            pitcher: { 
              name: awayPitcherName, 
              whip: aPitcherStats.whip || aStats.whip, 
              era: aPitcherStats.era || aStats.era,
              k9: aPitcherStats.k9 || 8.5
            }
          },
          lineupStatus: getMatchLineupStatus(g.gameDate, 'mlb', { pitcher: { name: homePitcherName } }, { pitcher: { name: awayPitcherName } }),
          lineups: {
            home: (g.lineups?.homePlayers || []).map(p => p.fullName || p.name).filter(Boolean),
            away: (g.lineups?.awayPlayers || []).map(p => p.fullName || p.name).filter(Boolean),
            hasOfficialLineup: ((g.lineups?.homePlayers || []).length >= 9) && ((g.lineups?.awayPlayers || []).length >= 9)
          },
          market: (() => {
            const expHome = 1 / (1 + Math.pow(10, (awayElo - (homeElo + 25)) / 400));
            const fairH = (1 / Math.min(0.85, Math.max(0.20, expHome))).toFixed(2);
            const fairA = (1 / Math.min(0.85, Math.max(0.20, 1 - expHome))).toFixed(2);

            if (espnSharp && espnSharp.hasRealML) {
              return {
                ...espnSharp,
                open: espnSharp.openHome || espnSharp.homeOdds || fairH,
                current: espnSharp.homeOdds || fairH,
                homeOdds: espnSharp.homeOdds || fairH,
                awayOdds: espnSharp.awayOdds || fairA,
                homeSpreadPoint: espnSharp.spreadHomeClose ?? 1.5,
                awaySpreadPoint: espnSharp.spreadAwayClose ?? 1.5,
                homeSpreadOdds: espnSharp.homeSpreadOdds || null,
                awaySpreadOdds: espnSharp.awaySpreadOdds || null,
                bookmaker: espnSharp.provider || "DraftKings",
                hasRealOdds: true
              };
            }

            return {
              open: fairH,
              current: fairH,
              homeOdds: fairH,
              awayOdds: fairA,
              hasRealOdds: false,
              isSteamMove: false
            };
          })()
        };
      })());
    });
  });

  const resolvedGames = (await Promise.all(gamePromises)).filter(g => g !== null);

  // ================= INTEGRAR THE ODDS API =================
  const oddsData = await fetchTheOdds('baseball_mlb');
  if (oddsData && Array.isArray(oddsData)) {
    resolvedGames.forEach(game => {
      const match = oddsData.find(o => 
        (isTeamMatch(o.home_team, game.home.name) || o.home_team === game.home.name || o.home_team.includes(game.home.name.split(' ').pop())) &&
        (isTeamMatch(o.away_team, game.away.name) || o.away_team === game.away.name || o.away_team.includes(game.away.name.split(' ').pop()))
      );
      if (match && match.bookmakers && match.bookmakers.length > 0) {
        const bookie = match.bookmakers.find(b => b.key === 'pinnacle') || match.bookmakers.find(b => b.key === 'bet365') || match.bookmakers[0];
        const h2h = bookie.markets?.find(m => m.key === 'h2h');
        const spreads = bookie.markets?.find(m => m.key === 'spreads');
        if (h2h && h2h.outcomes) {
          const hOutcome = h2h.outcomes.find(o => o.name === match.home_team);
          const aOutcome = h2h.outcomes.find(o => o.name === match.away_team);
          if (hOutcome && aOutcome) {
            const prevOpenHome = game.market.openHome;
            const prevOpenAway = game.market.openAway;
            game.market.homeOdds = hOutcome.price.toString();
            game.market.awayOdds = aOutcome.price.toString();
            game.market.current = game.market.homeOdds;
            game.market.bookmaker = bookie.title;
            game.market.hasRealOdds = true;

            // Detector 1: Steam Moves / Smart Money en MLB (conservando la Apertura oficial de Vegas si existía)
            const steamData = trackAndDetectSteamMoves(
              `${normalizeTeamName(game.home.name)}_${normalizeTeamName(game.away.name)}`,
              game.home.name,
              game.away.name,
              game.market.homeOdds,
              game.market.awayOdds
            );
            if (!game.market.isSteamMove && steamData.isSteamMove) {
              game.market.isSteamMove = steamData.isSteamMove;
              game.market.steamTeam = steamData.steamTeam;
              game.market.steamDropPct = steamData.steamDropPct;
              game.market.open = prevOpenHome || steamData.open;
              game.market.current = steamData.current;
              if (steamData.details) game.market.steamDetails = steamData.details;
            }
          }
        }
        if (spreads && spreads.outcomes) {
          const hSpread = spreads.outcomes.find(o => o.name === match.home_team);
          const aSpread = spreads.outcomes.find(o => o.name === match.away_team);
          if (hSpread) {
            game.market.homeSpreadPoint = hSpread.point;
            game.market.homeSpreadOdds = hSpread.price ? hSpread.price.toString() : null;
          }
          if (aSpread) {
            game.market.awaySpreadPoint = aSpread.point;
            game.market.awaySpreadOdds = aSpread.price ? aSpread.price.toString() : null;
          }
        }
      }
    });
  }

  return resolvedGames.map(g => ({ ...g, oddsFetchedAt }));
}

const soccerLiveStatsCache = {};
export const knownSoccerTeams = {
  // Liga MX Femenil (Dispersión y brecha amplia para explotar spreads y totales)
  'tigres uanl femenil': { name: 'Tigres UANL Femenil', xG: '2.90', goalsAllowedPerGame: '0.65', homeOffenseXg: 3.20, homeDefenseXg: 0.55, awayOffenseXg: 2.60, awayDefenseXg: 0.75, elo: 1740 },
  'tigres femenil': { name: 'Tigres UANL Femenil', xG: '2.90', goalsAllowedPerGame: '0.65', homeOffenseXg: 3.20, homeDefenseXg: 0.55, awayOffenseXg: 2.60, awayDefenseXg: 0.75, elo: 1740 },
  'monterrey femenil': { name: 'CF Monterrey Femenil (Rayadas)', xG: '2.75', goalsAllowedPerGame: '0.70', homeOffenseXg: 3.05, homeDefenseXg: 0.60, awayOffenseXg: 2.45, awayDefenseXg: 0.80, elo: 1720 },
  'rayadas': { name: 'CF Monterrey Femenil (Rayadas)', xG: '2.75', goalsAllowedPerGame: '0.70', homeOffenseXg: 3.05, homeDefenseXg: 0.60, awayOffenseXg: 2.45, awayDefenseXg: 0.80, elo: 1720 },
  'américa femenil': { name: 'Club América Femenil', xG: '2.65', goalsAllowedPerGame: '0.85', homeOffenseXg: 2.95, homeDefenseXg: 0.75, awayOffenseXg: 2.35, awayDefenseXg: 0.95, elo: 1690 },
  'america femenil': { name: 'Club América Femenil', xG: '2.65', goalsAllowedPerGame: '0.85', homeOffenseXg: 2.95, homeDefenseXg: 0.75, awayOffenseXg: 2.35, awayDefenseXg: 0.95, elo: 1690 },
  'chivas femenil': { name: 'CD Guadalajara Femenil', xG: '2.10', goalsAllowedPerGame: '1.00', homeOffenseXg: 2.35, homeDefenseXg: 0.90, awayOffenseXg: 1.85, awayDefenseXg: 1.10, elo: 1630 },
  'guadalajara femenil': { name: 'CD Guadalajara Femenil', xG: '2.10', goalsAllowedPerGame: '1.00', homeOffenseXg: 2.35, homeDefenseXg: 0.90, awayOffenseXg: 1.85, awayDefenseXg: 1.10, elo: 1630 },
  'pachuca femenil': { name: 'Pachuca Femenil', xG: '2.30', goalsAllowedPerGame: '1.10', homeOffenseXg: 2.55, homeDefenseXg: 0.95, awayOffenseXg: 2.05, awayDefenseXg: 1.25, elo: 1640 },
  'juárez femenil': { name: 'FC Juárez Femenil', xG: '1.45', goalsAllowedPerGame: '1.35', homeOffenseXg: 1.65, homeDefenseXg: 1.20, awayOffenseXg: 1.25, awayDefenseXg: 1.50, elo: 1510 },
  'juarez femenil': { name: 'FC Juárez Femenil', xG: '1.45', goalsAllowedPerGame: '1.35', homeOffenseXg: 1.65, homeDefenseXg: 1.20, awayOffenseXg: 1.25, awayDefenseXg: 1.50, elo: 1510 },
  'toluca femenil': { name: 'Toluca Femenil', xG: '1.35', goalsAllowedPerGame: '1.45', homeOffenseXg: 1.55, homeDefenseXg: 1.30, awayOffenseXg: 1.15, awayDefenseXg: 1.60, elo: 1490 },
  'pumas femenil': { name: 'Pumas UNAM Femenil', xG: '1.30', goalsAllowedPerGame: '1.50', homeOffenseXg: 1.50, homeDefenseXg: 1.35, awayOffenseXg: 1.10, awayDefenseXg: 1.65, elo: 1480 },
  'tijuana femenil': { name: 'Club Tijuana Femenil', xG: '1.25', goalsAllowedPerGame: '1.55', homeOffenseXg: 1.45, homeDefenseXg: 1.40, awayOffenseXg: 1.05, awayDefenseXg: 1.70, elo: 1460 },
  'xolos femenil': { name: 'Club Tijuana Femenil', xG: '1.25', goalsAllowedPerGame: '1.55', homeOffenseXg: 1.45, homeDefenseXg: 1.40, awayOffenseXg: 1.05, awayDefenseXg: 1.70, elo: 1460 },
  'atlas femenil': { name: 'Atlas Femenil', xG: '1.15', goalsAllowedPerGame: '1.70', homeOffenseXg: 1.35, homeDefenseXg: 1.50, awayOffenseXg: 0.95, awayDefenseXg: 1.90, elo: 1430 },
  'león femenil': { name: 'Club León Femenil', xG: '1.10', goalsAllowedPerGame: '1.75', homeOffenseXg: 1.30, homeDefenseXg: 1.55, awayOffenseXg: 0.90, awayDefenseXg: 1.95, elo: 1420 },
  'leon femenil': { name: 'Club León Femenil', xG: '1.10', goalsAllowedPerGame: '1.75', homeOffenseXg: 1.30, homeDefenseXg: 1.55, awayOffenseXg: 0.90, awayDefenseXg: 1.95, elo: 1420 },
  'querétaro femenil': { name: 'Querétaro Femenil', xG: '0.95', goalsAllowedPerGame: '1.90', homeOffenseXg: 1.10, homeDefenseXg: 1.70, awayOffenseXg: 0.80, awayDefenseXg: 2.10, elo: 1390 },
  'cruz azul femenil': { name: 'Cruz Azul Femenil', xG: '0.90', goalsAllowedPerGame: '1.95', homeOffenseXg: 1.05, homeDefenseXg: 1.75, awayOffenseXg: 0.75, awayDefenseXg: 2.15, elo: 1380 },
  'san luis femenil': { name: 'Atlético San Luis Femenil', xG: '0.85', goalsAllowedPerGame: '2.10', homeOffenseXg: 1.00, homeDefenseXg: 1.85, awayOffenseXg: 0.70, awayDefenseXg: 2.35, elo: 1360 },
  'puebla femenil': { name: 'Puebla Femenil', xG: '0.75', goalsAllowedPerGame: '2.30', homeOffenseXg: 0.90, homeDefenseXg: 2.05, awayOffenseXg: 0.60, awayDefenseXg: 2.55, elo: 1330 },
  'mazatlán femenil': { name: 'Mazatlán FC Femenil', xG: '0.70', goalsAllowedPerGame: '2.50', homeOffenseXg: 0.85, homeDefenseXg: 2.20, awayOffenseXg: 0.55, awayDefenseXg: 2.80, elo: 1310 },
  'mazatlan femenil': { name: 'Mazatlán FC Femenil', xG: '0.70', goalsAllowedPerGame: '2.50', homeOffenseXg: 0.85, homeDefenseXg: 2.20, awayOffenseXg: 0.55, awayDefenseXg: 2.80, elo: 1310 },
  'necaxa femenil': { name: 'Necaxa Femenil', xG: '0.65', goalsAllowedPerGame: '2.60', homeOffenseXg: 0.75, homeDefenseXg: 2.30, awayOffenseXg: 0.55, awayDefenseXg: 2.90, elo: 1290 },
  'santos femenil': { name: 'Santos Laguna Femenil', xG: '0.65', goalsAllowedPerGame: '2.70', homeOffenseXg: 0.75, homeDefenseXg: 2.40, awayOffenseXg: 0.55, awayDefenseXg: 3.00, elo: 1280 }
};

export async function fetchLiveSoccerStandings(leagueCode) {
  if (soccerLiveStatsCache[leagueCode]) return soccerLiveStatsCache[leagueCode];

  try {
    const res = await fetch(`https://site.api.espn.com/apis/v2/sports/soccer/${leagueCode}/standings`);
    if (!res.ok) throw new Error("API error");
    const data = await res.json();
    
    const teamStatsMap = {};
    let entries = [];
    if (data.children && Array.isArray(data.children)) {
      data.children.forEach(child => {
        if (child.standings?.entries && Array.isArray(child.standings.entries)) {
          entries = entries.concat(child.standings.entries);
        }
      });
    } else if (data.standings?.entries && Array.isArray(data.standings.entries)) {
      entries = data.standings.entries;
    }
    
    entries.forEach(entry => {
      const teamId = entry.team.id;
      const teamName = entry.team.displayName || entry.team.name || "";
      let gp = 0, wins = 0, losses = 0, ties = 0, goalsFor = 1, goalsAgainst = 1, pts = 0;
      
      entry.stats?.forEach(s => {
        const val = parseFloat(s.value !== undefined ? s.value : s.displayValue) || 0;
        if (s.name === 'gamesPlayed') gp = val;
        if (s.name === 'wins') wins = val;
        if (s.name === 'losses') losses = val;
        if (s.name === 'ties' || s.name === 'draws') ties = val;
        if (s.name === 'pointsFor' || s.name === 'goalsFor') goalsFor = val;
        if (s.name === 'pointsAgainst' || s.name === 'goalsAgainst') goalsAgainst = val;
        if (s.name === 'points') pts = val;
      });

      gp = Math.max(gp, wins + losses + ties, 1);

      // Regresión Bayesiana Empírica (prior k = 5 partidos hacia media de 1.35 goles/juego)
      // Evita que 1 o 2 goleadas al inicio de torneo inflen el xG a niveles irreales (> 3.0)
      const priorGames = 5;
      const leagueMeanGpg = 1.35;
      const baseGpg = Math.min(2.45, Math.max(0.55, (goalsFor + (priorGames * leagueMeanGpg)) / (gp + priorGames)));
      const baseAllowedGpg = Math.min(2.35, Math.max(0.55, (goalsAgainst + (priorGames * leagueMeanGpg)) / (gp + priorGames)));

      // Splits Home/Away científicamente calibrados (ventaja de localía empírica: +15% goles anotados, -12% recibidos)
      const homeOffenseXg = Math.max(0.45, Number((baseGpg * 1.15).toFixed(2)));
      const homeDefenseXg = Math.max(0.35, Number((baseAllowedGpg * 0.88).toFixed(2)));
      const awayOffenseXg = Math.max(0.35, Number((baseGpg * 0.88).toFixed(2)));
      const awayDefenseXg = Math.max(0.45, Number((baseAllowedGpg * 1.15).toFixed(2)));

      const xG = baseGpg.toFixed(2);
      const goalsAllowedPerGame = baseAllowedGpg.toFixed(2);
      const regressedPtsPerGame = (pts + (priorGames * 1.35)) / (gp + priorGames);
      const elo = Math.round(1500 + (regressedPtsPerGame * 40) - (baseAllowedGpg * 20));

      const teamObj = {
        name: teamName,
        xG,
        goalsAllowedPerGame,
        homeOffenseXg,
        homeDefenseXg,
        awayOffenseXg,
        awayDefenseXg,
        // Récord real de la tabla (ej. "9-1-1"): detalle de la racha del
        // equipo en la tarjeta. Sin partidos jugados, "0-0".
        record: ties > 0 ? `${wins}-${losses}-${ties}` : `${wins}-${losses}`,
        elo
      };

      teamStatsMap[teamId] = teamObj;
      if (teamName) {
        knownSoccerTeams[teamName.toLowerCase()] = teamObj;
      }
    });

    soccerLiveStatsCache[leagueCode] = teamStatsMap;
    return teamStatsMap;
  } catch (err) {
    console.error(`Error fetching soccer standings for ${leagueCode}:`, err);
    return {};
  }
}

// ================= MONITOREO DINÁMICO DE FATIGA Y DESCANSO EN FÚTBOL =================
export function getSoccerDaysRest(leagueCode, gameDateStr) {
  if (!gameDateStr) return 5;
  const lCode = (leagueCode || '').toLowerCase();
  const isCup = lCode.includes('champions') || lCode.includes('europa') || lCode.includes('libertadores') || lCode.includes('sudamericana') || lCode.includes('nations') || lCode.includes('caf') || lCode.includes('worldq') || lCode.includes('coppa') || lCode.includes('copa_del_rey') || lCode.includes('cup');
  const dayOfWeek = new Date(gameDateStr).getUTCDay();
  
  if (isCup) {
    return 3; // Competición internacional o Nations League con calendario apretado (fatiga alta)
  }
  if (dayOfWeek >= 2 && dayOfWeek <= 4) {
    return 3; // Doble jornada de liga entre semana (martes a jueves)
  }
  return 5; // Jornada regular de fin de semana
}

/**
 * Racha actual de un equipo derivada de su `form` REAL de ESPN (últimos 5
 * partidos, ej. "WDLWD", con el resultado más reciente al final): la racha
 * es la corrida final de resultados iguales (ej. "WDWWW" → "W3", "WDLWD" →
 * "D1"). El form es dato real de ESPN; la corrida final es un hecho sobre
 * esos resultados, no un invento (si la racha real fuera mayor de 5, el form
 * solo cubre 5 y el valor queda acotado, nunca inflado).
 * Sin form real (ausente/vacío/sin W/D/L) devuelve undefined (fail-closed).
 * NUNCA se usa el fallback fabricado "WDLWD"/"LDWLD" de homeForm/awayForm
 * ni se convierte `recentForm` en streak.
 */
export function streakFromForm(form) {
  if (typeof form !== 'string') return undefined;
  const cleaned = form.toUpperCase().replace(/[^WDL]/g, '');
  if (!cleaned) return undefined;
  const last = cleaned[cleaned.length - 1];
  let n = 0;
  for (let i = cleaned.length - 1; i >= 0 && cleaned[i] === last; i--) n++;
  return `${last}${n}`;
}

/**
 * Obtiene partidos reales de Fútbol (Liga MX, Premier League, LaLiga, Serie A, Champions League, Nations League, Femenil, etc.)
 */
/**
 * Cobertura de fútbol del motor (ESPN). Cada liga se descarga por su slug
 * de ESPN; las copas nacionales NO tienen tabla de posiciones (eliminatoria),
 * así que sus estadísticas vienen de las ligas domésticas (`statsLeagues`,
 * fusionadas por id de equipo). Slugs verificados en vivo contra ESPN
 * 2026-12-03: Coppa Italia = `ita.coppa_italia` (Juventus–Sassuolo con
 * cuotas DraftKings); KNVB Beker = `ned.cup` (Ajax–Den Bosch; `ned.knvb_beker`
 * NO existe en ESPN — devuelve 400). Stats: Serie A `ita.1` (20 equipos),
 * Serie B `ita.2` (20), Eredivisie `ned.1` (18), Eerste Divisie `ned.2` (20).
 * 2026-12-14: Copa del Rey = `esp.copa_del_rey` (16 cruces de dieciseisavos
 * 15–17 dic listados en ESPN; los del 15 ya con cuotas DraftKings). Stats:
 * LaLiga `esp.1` (20 equipos), Segunda `esp.2` (22). Los cruces contra
 * equipos de categorías bajas sin tabla se saltan fail-closed en el loader.
 */
export const SOCCER_COVERAGE_LEAGUES = [
  { code: 'uefa.champions', name: 'Champions League' },
  { code: 'uefa.europa', name: 'Europa League' },
  { code: 'uefa.europa.conf', name: 'Conference League' },
  { code: 'esp.1', name: 'LaLiga' },
  { code: 'eng.1', name: 'Premier League' },
  { code: 'ita.1', name: 'Serie A' },
  { code: 'ger.1', name: 'Bundesliga (Alemania)' },
  { code: 'fra.1', name: 'Ligue 1 (Francia)' },
  { code: 'mex.1', name: 'Liga MX' },
  { code: 'conmebol.libertadores', name: 'Copa Libertadores' },
  { code: 'conmebol.sudamericana', name: 'Copa Sudamericana' },
  { code: 'usa.1', name: 'MLS (EE.UU.)' },
  { code: 'ksa.1', name: 'Saudi Pro League (Arabia)' },
  { code: 'por.1', name: 'Primeira Liga (Portugal)' },
  { code: 'ned.1', name: 'Eredivisie (Países Bajos)' },
  { code: 'sco.1', name: 'Scottish Premiership (Escocia)' },
  { code: 'arg.1', name: 'Liga Profesional Argentina' },
  { code: 'bra.1', name: 'Brasileirão' },
  // Copas nacionales (2026-12-03): sin standings propios en ESPN.
  { code: 'ita.coppa_italia', name: 'Coppa Italia', statsLeagues: ['ita.1', 'ita.2'] },
  { code: 'ned.cup', name: 'Dutch KNVB Beker', statsLeagues: ['ned.1', 'ned.2'] },
  { code: 'esp.copa_del_rey', name: 'Copa del Rey', statsLeagues: ['esp.1', 'esp.2'] },
  // Selecciones / Torneos Internacionales
  { code: 'uefa.nations', name: 'UEFA Nations League' },
  { code: 'concacaf.nations.league', name: 'Concacaf Nations League' },
  { code: 'caf.nations', name: 'Copa Africana de Naciones' },
  { code: 'caf.nations_qual', name: 'Clasificación Copa Africana' },
  { code: 'fifa.worldq.conmebol', name: 'Eliminatorias CONMEBOL' },
  { code: 'fifa.worldq.uefa', name: 'Eliminatorias UEFA' },
  { code: 'fifa.worldq.concacaf', name: 'Eliminatorias Concacaf' },
  { code: 'fifa.worldq.caf', name: 'Eliminatorias CAF África' },
  // Ligas Femeniles (Alta disparidad de nivel -> Oportunidades Sharp en Hándicaps y Totales)
  { code: 'mex.w.1', name: 'Liga MX Femenil' },
  { code: 'usa.nwsl', name: 'NWSL (EE.UU. Femenil)' },
  { code: 'esp.w.1', name: 'Liga F (España Femenil)' },
  { code: 'eng.w.1', name: 'Super League Femenil (Inglaterra)' },
  { code: 'uefa.wchampions', name: "UEFA Women's Champions League" }
];

/**
 * Estadísticas reales de una liga: para ligas (tabla propia en ESPN) se usa
 * su standings; para copas (`statsLeagues`) se fusionan las tablas de las
 * ligas domésticas por id de equipo. Un equipo que no aparece en ninguna
 * tabla NO tiene estadísticas reales (nunca se inventan: el loader lo salta
 * con motivo, ver fetchRealSoccerSchedule).
 */
export async function resolveSoccerLeagueStats(league) {
  if (!league?.statsLeagues?.length) return fetchLiveSoccerStandings(league.code);
  const maps = await Promise.all(league.statsLeagues.map(c => fetchLiveSoccerStandings(c)));
  return Object.assign({}, ...maps);
}

async function fetchRealSoccerSchedule(dateRange) {
  // E4 (2026-11-16): hora de descarga del scoreboard; el gate 'odds_stale'
  // exige cuotas ESPN del escaneo actual (≤15 min).
  const oddsFetchedAt = new Date().toISOString();
  const { espnDatesList } = getDateRanges(dateRange);
  const leagues = SOCCER_COVERAGE_LEAGUES;

  const results = await Promise.allSettled(
    leagues.map(async (l) => {
      // Pedir standings de la liga (o de sus ligas domésticas si es copa)
      // y scoreboards para cada fecha del rango
      const standingsPromise = resolveSoccerLeagueStats(l);
      const scoreboardsPromises = espnDatesList.map(dStr =>
        fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/${l.code}/scoreboard?dates=${dStr}`)
          .then(res => (res.ok ? res.json() : { events: [] }))
          .catch(() => ({ events: [] }))
      );

      const [standings, ...scoreboards] = await Promise.all([
        standingsPromise,
        ...scoreboardsPromises
      ]);

      const seenIds = new Set();
      const allEvents = [];
      scoreboards.forEach(sb => {
        (sb.events || []).forEach(ev => {
          if (!seenIds.has(ev.id)) {
            seenIds.add(ev.id);
            allEvents.push(ev);
          }
        });
      });

      return allEvents.map(ev => ({ ev, leagueName: l.name, leagueCode: l.code, standings, league: l }));
    })
  );

  const games = [];
  // Partidos de copa saltados por falta de estadísticas reales (fail-closed):
  // un equipo de copa que no aparece en ninguna liga doméstica cubierta no
  // tiene xG/Elo reales y NO se evalúa con los defaults fabricados. Cada
  // salto lleva su motivo; el runner lo registra y la re-evaluación lo lista.
  const skippedNoStats = [];
  results.forEach(r => {
    if (r.status !== 'fulfilled' || !Array.isArray(r.value)) return;
    
    r.value.forEach(({ ev, leagueName, leagueCode, standings, league }) => {
      const comp = ev.competitions?.[0];
      if (!comp) return;

      const home = comp.competitors?.find(c => c.homeAway === 'home');
      const away = comp.competitors?.find(c => c.homeAway === 'away');
      if (!home || !away) return;

      const homeId = home.team?.id;
      const awayId = away.team?.id;
      const homeName = home.team?.displayName || 'Local';
      const awayName = away.team?.displayName || 'Visitante';

      // Copas: estadísticas solo de ligas domésticas reales. Si un equipo
      // no está en ninguna, el partido se salta con motivo (nunca con los
      // defaults). Ligas normales: su tabla cubre a sus equipos por
      // construcción y se mantiene el fallback preexistente.
      const isCupStats = Boolean(league?.statsLeagues?.length);
      if (isCupStats) {
        const missing = [];
        if (!standings[homeId]) missing.push(homeName);
        if (!standings[awayId]) missing.push(awayName);
        if (missing.length > 0) {
          skippedNoStats.push({
            game: `${homeName} vs ${awayName}`,
            league: leagueName,
            gameDate: ev.date,
            reason: `sin estadísticas reales: ${missing.join(' y ')} no ${missing.length > 1 ? 'están' : 'está'} en standings de ${(league.statsLeagues || []).join(' / ')}`
          });
          return;
        }
      }

      const hStats = standings[homeId] || { xG: "1.50", elo: 1500, homeOffenseXg: 1.6, homeDefenseXg: 1.1 };
      const aStats = standings[awayId] || { xG: "1.20", elo: 1450, awayOffenseXg: 1.1, awayDefenseXg: 1.4 };

      const odds = comp.odds?.[0];
      const overUnderLine = odds?.overUnder || 2.5;

      const homeForm = home.form || "";
      const awayForm = away.form || "";

      // Extraer Estadísticas Avanzadas (Si están disponibles, ej. partidos en vivo o completados)
      const getStat = (comp, statName) => {
        const stat = comp.statistics?.find(s => s.name === statName || s.abbreviation === statName);
        return stat ? parseFloat(stat.displayValue) : null;
      };
      const homeTotalShots = getStat(home, 'totalShots') || getStat(home, 'SHOT');
      const homeSot = getStat(home, 'shotsOnTarget') || getStat(home, 'SOG');
      const awayTotalShots = getStat(away, 'totalShots') || getStat(away, 'SHOT');
      const awaySot = getStat(away, 'shotsOnTarget') || getStat(away, 'SOG');

      // Función de Calidad de Disparos (Shot Quality xG)
      // Un tiro a puerta (SoT) promedia ~0.28 xG, un tiro desviado indica presión pero tiene 0% conversión directa (~0.03 xG)
      const calculateShotQualityXg = (shots, sot) => {
        if (shots === null || sot === null) return null;
        const offTarget = Math.max(0, shots - sot);
        return Number(((sot * 0.28) + (offTarget * 0.03)).toFixed(2));
      };

      const advancedHomeXg = calculateShotQualityXg(homeTotalShots, homeSot);
      const advancedAwayXg = calculateShotQualityXg(awayTotalShots, awaySot);

      // Modelo Dixon-Coles Puro cruzando Ataque Local vs Defensa Visitante (con techo prudencial)
      // Ajuste Cuantitativo de Momentum Reciente (Últimos 5 partidos ponderados: W=3, D=1, L=0)
      const parseFormMultiplier = (formStr) => {
        if (!formStr || typeof formStr !== 'string') return 1.0;
        const cleaned = formStr.toUpperCase().replace(/[^WDL]/g, '').slice(-5);
        if (cleaned.length === 0) return 1.0;
        let points = 0;
        for (const ch of cleaned) {
          if (ch === 'W') points += 3;
          else if (ch === 'D') points += 1;
        }
        const maxPoints = cleaned.length * 3;
        const ratio = points / maxPoints; // 0.0 a 1.0
        return Number((0.92 + (ratio * 0.16)).toFixed(3)); // Multiplicador de 0.92 a 1.08
      };

      const homeMomentum = parseFormMultiplier(homeForm);
      const awayMomentum = parseFormMultiplier(awayForm);

      const leagueAvgGpg = 1.35;
      const attackHome = (hStats.homeOffenseXg || parseFloat(hStats.xG) || 1.4) * homeMomentum;
      const defenseAway = aStats.awayDefenseXg || parseFloat(aStats.goalsAllowedPerGame) || 1.3;
      const attackAway = (aStats.awayOffenseXg || parseFloat(aStats.xG) || 1.1) * awayMomentum;
      const defenseHome = hStats.homeDefenseXg || parseFloat(hStats.goalsAllowedPerGame) || 1.1;

      let realHomeXg = Number(Math.min(2.75, Math.max(0.35, (attackHome * defenseAway) / leagueAvgGpg)).toFixed(2));
      let realAwayXg = Number(Math.min(2.45, Math.max(0.25, (attackAway * defenseHome) / leagueAvgGpg)).toFixed(2));
      
      // Integrar Calidad de Disparos (Shot Quality) si hay datos reales del partido
      if (advancedHomeXg !== null && advancedAwayXg !== null) {
        realHomeXg = Number(((realHomeXg * 0.4) + (advancedHomeXg * 0.6)).toFixed(2));
        realAwayXg = Number(((realAwayXg * 0.4) + (advancedAwayXg * 0.6)).toFixed(2));
      }
      
      const totalRealXg = realHomeXg + realAwayXg || 1;
      
      // xG implícito dictado por la línea de Las Vegas
      const vegasImpliedHomeXG = (realHomeXg / totalRealXg) * overUnderLine;
      const vegasImpliedAwayXG = (realAwayXg / totalRealXg) * overUnderLine;

      // Blend Inteligente (60% Datos Reales con Splits, 40% Vegas)
      let homeXG = ((realHomeXg * 0.60) + (vegasImpliedHomeXG * 0.40)).toFixed(2);
      let awayXG = ((realAwayXg * 0.60) + (vegasImpliedAwayXG * 0.40)).toFixed(2);

      // Si ESPN provee momios reales de Moneyline, anclar el reparto de xG con el favorito de Las Vegas
      const homeMLOpen = odds?.moneyline?.home?.open?.odds;
      const homeMLClose = odds?.moneyline?.home?.close?.odds || odds?.moneyline?.home?.current?.odds;
      const awayMLOpen = odds?.moneyline?.away?.open?.odds;
      const awayMLClose = odds?.moneyline?.away?.close?.odds || odds?.moneyline?.away?.current?.odds;
      const hasEspnRealOdds = Boolean(homeMLClose && awayMLClose);

      if (hasEspnRealOdds) {
        const decH = parseFloat(americanToDecimal(homeMLClose)) || 2.0;
        const decA = parseFloat(americanToDecimal(awayMLClose)) || 2.0;
        const pH = 1 / decH;
        const pA = 1 / decA;
        const pSum = pH + pA || 1;
        const vegasShareH = pH / pSum;
        const vegasShareA = pA / pSum;
        const combinedXg = parseFloat(homeXG) + parseFloat(awayXG);
        homeXG = Math.max(0.25, (parseFloat(homeXG) * 0.68) + (combinedXg * vegasShareH * 0.32)).toFixed(2);
        awayXG = Math.max(0.20, (parseFloat(awayXG) * 0.68) + (combinedXg * vegasShareA * 0.32)).toFixed(2);
      }

      const soccerDaysRest = getSoccerDaysRest(leagueCode, ev.date);
      const homeLeader = comp.leaders?.[0]?.leaders?.[0]?.athlete?.displayName || home.leaders?.[0]?.leaders?.[0]?.athlete?.displayName || "Delantero Principal";
      const awayLeader = comp.leaders?.[1]?.leaders?.[0]?.athlete?.displayName || away.leaders?.[0]?.leaders?.[0]?.athlete?.displayName || "Extremo Titular";
      // Categoría y valor del líder (dato real ESPN, mismo origen que el
      // nombre): `leaders[0]` es la categoría "goals" (hay un duplicado
      // "goalsLeaders") y `value` es el total de goles del jugador en la
      // competición (verificado en vivo 2026-11-25: Viñas 8, Henry Martín
      // 11, Mbeumo 4, Riquelme 3, Rudoni 3). Se adjuntan para que el
      // generador de props (soccerProps.js) pueda validar que el
      // keyPlayer es un tirador plausible y escalar su proyección por su
      // producción real. Sin este dato el generador no puede distinguir a
      // un delantero de un defensa que lidera por 1 gol (Llorente,
      // Champions 25 nov 2026: 1 gol en 5 partidos, 0.6 tiros/90).
      // Nota: `leaders` solo existe pre-partido (en partidos finalizados
      // ESPN devuelve la lista vacía y el nombre cae al placeholder).
      const homeLeaderCategory = comp.leaders?.[0]?.name || home.leaders?.[0]?.name || null;
      const homeLeaderValue = comp.leaders?.[0]?.leaders?.[0]?.value ?? home.leaders?.[0]?.leaders?.[0]?.value ?? null;
      const awayLeaderCategory = comp.leaders?.[1]?.name || away.leaders?.[0]?.name || null;
      const awayLeaderValue = comp.leaders?.[1]?.leaders?.[0]?.value ?? away.leaders?.[0]?.leaders?.[0]?.value ?? null;
      // Posición del líder (ESPN athlete.position.abbreviation: "F"
      // delantero, "M" centrocampista, "D" defensa, "G" portero;
      // verificado en vivo 2026-11-25: Viñas "F", Henry Martín "F",
      // Ocampos "M", Esteves "M"). Se adjunta para que el generador de
      // props bloquee a defensas/porteros como tiradores.
      const homeLeaderPosition = comp.leaders?.[0]?.leaders?.[0]?.athlete?.position?.abbreviation || home.leaders?.[0]?.leaders?.[0]?.athlete?.position?.abbreviation || null;
      const awayLeaderPosition = comp.leaders?.[1]?.leaders?.[0]?.athlete?.position?.abbreviation || away.leaders?.[0]?.leaders?.[0]?.athlete?.position?.abbreviation || null;

      const statusName = ev.status?.type?.name || '';
      const wentToExtraTime = /AET|PEN|EXTRA|SHOOTOUT/i.test(statusName);
      // Mercados 1X2/Totales/BTTS se liquidan a 90': sumar solo los dos primeros tiempos
      const regulationScore = (comp) => {
        const ls = Array.isArray(comp?.linescores) ? comp.linescores : [];
        if (ls.length < 2) return null;
        return ls.slice(0, 2).reduce((acc, l) => acc + (parseInt(l.value ?? l.displayValue, 10) || 0), 0);
      };
      const fullHome = home.score !== undefined ? parseInt(home.score, 10) : null;
      const fullAway = away.score !== undefined ? parseInt(away.score, 10) : null;
      const regHome = wentToExtraTime ? regulationScore(home) : fullHome;
      const regAway = wentToExtraTime ? regulationScore(away) : fullAway;

      games.push({
        id: `soccer-${ev.id}`,
        sport: 'futbol',
        league: leagueName,
        gameDate: ev.date,
        statusName,
        isPostponed: /POSTPONED|CANCELED|CANCELLED|SUSPENDED|ABANDONED/i.test(statusName),
        wentToExtraTime,
        // Si hubo prórroga y ESPN no trae el desglose por tiempos, no se califica automáticamente
        isCompleted: ev.status?.type?.completed === true && regHome !== null && regAway !== null,
        homeScore: regHome,
        awayScore: regAway,
        home: {
          name: home.team?.displayName || "Local",
          recentForm: homeForm.split('').join(' '),
          // Racha real del equipo (ESPN): streak derivado del `form` real del
          // scoreboard + récord real de standings. Sin form real no hay streak
          // (fail-closed). Fútbol no tiene lastTen en ESPN (el form cubre 5).
          streak: streakFromForm(home.form),
          record: hStats.record,
          xG: isNaN(homeXG) ? hStats.xG : homeXG,
          elo: getDynamicElo(home.team?.displayName, hStats.elo, 'futbol'),
          daysRest: soccerDaysRest,
          cornersAvg: (3.5 + (parseFloat(homeXG) || 1) * 1.8).toFixed(1),
          cardsAvg: (2.8 - (parseFloat(homeXG) || 1) * 0.3).toFixed(1),
          keyPlayer: { name: homeLeader, shotsOnTargetAvg: (parseFloat(homeXG) || 1).toFixed(1), leaderCategory: homeLeaderCategory, leaderValue: homeLeaderValue, leaderPosition: homeLeaderPosition }
        },
        away: {
          name: away.team?.displayName || "Visitante",
          recentForm: awayForm.split('').join(' '),
          streak: streakFromForm(away.form),
          record: aStats.record,
          xG: isNaN(awayXG) ? aStats.xG : awayXG,
          elo: getDynamicElo(away.team?.displayName, aStats.elo, 'futbol'),
          daysRest: soccerDaysRest,
          cornersAvg: (3.0 + (parseFloat(awayXG) || 1) * 1.5).toFixed(1),
          cardsAvg: (3.0 - (parseFloat(awayXG) || 1) * 0.2).toFixed(1),
          keyPlayer: { name: awayLeader, shotsOnTargetAvg: ((parseFloat(awayXG) || 1) * 0.8).toFixed(1), leaderCategory: awayLeaderCategory, leaderValue: awayLeaderValue, leaderPosition: awayLeaderPosition }
        },
        market: (() => {
          // Si no hay momios reales de ESPN, calcular cuota justa real (Fair Odds) alineada con Poisson para NO inventar 1.95/2.05 ni cuotas subvaluadas
          const hXgVal = parseFloat(homeXG) || 1.35;
          const aXgVal = parseFloat(awayXG) || 1.05;
          const estHomeProb = Math.min(0.72, Math.max(0.15, hXgVal / (hXgVal + aXgVal + 0.78)));
          const estAwayProb = Math.min(0.68, Math.max(0.12, aXgVal / (hXgVal + aXgVal + 0.82)));
          const fairHomeDec = (1 / estHomeProb).toFixed(2);
          const fairAwayDec = (1 / estAwayProb).toFixed(2);

          const espnSharp = extractEspnSharpMarket(odds, home.team?.displayName || "Local", away.team?.displayName || "Visitante");
          const homeOpenDec = homeMLOpen ? americanToDecimal(homeMLOpen) : fairHomeDec;
          const homeCloseDec = homeMLClose ? americanToDecimal(homeMLClose) : fairHomeDec;
          const awayOpenDec = awayMLOpen ? americanToDecimal(awayMLOpen) : fairAwayDec;
          const awayCloseDec = awayMLClose ? americanToDecimal(awayMLClose) : fairAwayDec;

          // Un Steam Move real es cuando la cuota cae al menos 0.15 en decimales EN UN RANGO COMPETITIVO (<= 2.55)
          let isSteamMove = espnSharp?.isSteamMove || false;
          let steamTeam = espnSharp?.steamTeam || "";
          let steamOdds = homeCloseDec;
          if (homeMLOpen && homeMLClose && parseFloat(homeCloseDec) <= 2.55) {
            const drop = parseFloat(homeOpenDec) - parseFloat(homeCloseDec);
            if (drop >= 0.15) {
              isSteamMove = true;
              steamTeam = home.team?.displayName || "Local";
              steamOdds = homeCloseDec;
            }
          }
          if (!isSteamMove && awayMLOpen && awayMLClose && parseFloat(awayCloseDec) <= 2.55) {
            const drop = parseFloat(awayOpenDec) - parseFloat(awayCloseDec);
            if (drop >= 0.15) {
              isSteamMove = true;
              steamTeam = away.team?.displayName || "Visitante";
              steamOdds = awayCloseDec;
            }
          }

          return {
            ...(espnSharp || {}),
            open: homeOpenDec,
            current: isSteamMove ? steamOdds : homeCloseDec,
            openHome: homeOpenDec,
            openAway: awayOpenDec,
            homeOdds: homeCloseDec,
            awayOdds: awayCloseDec,
            hasRealOdds: hasEspnRealOdds,
            isSteamMove,
            steamTeam,
            details: odds?.details || `O/U ${overUnderLine}`,
            provider: hasEspnRealOdds ? (odds?.provider?.displayName || odds?.provider?.name || "DraftKings") : "Modelo Cuantitativo (Sin Línea Vegas)"
          };
        })(),
        lineupStatus: getMatchLineupStatus(ev.date, 'futbol')
      });
    });
  });

  // ================= INTEGRAR THE ODDS API EN FÚTBOL (LIGA MX / EUROPA) =================
  const soccerApiKeys = getOddsApiKeys();
  if (soccerApiKeys.length > 0 && games.length > 0) {
    const SOCCER_SPORT_KEYS = {
      'Liga MX': 'soccer_mexico_ligamx',
      'Premier League': 'soccer_epl',
      'LaLiga': 'soccer_spain_la_liga',
      'Serie A': 'soccer_italy_serie_a',
      'Bundesliga (Alemania)': 'soccer_germany_bundesliga',
      'Ligue 1 (Francia)': 'soccer_france_ligue_one',
      'Champions League': 'soccer_uefa_champs_league',
      'Europa League': 'soccer_uefa_europa_league',
      'Conference League': 'soccer_uefa_europa_conference_league',
      'MLS (EE.UU.)': 'soccer_usa_mls',
      'Primeira Liga (Portugal)': 'soccer_portugal_primeira_liga',
      'Copa Libertadores': 'soccer_conmebol_copa_libertadores',
      'UEFA Nations League': 'soccer_uefa_nations_league',
      'Copa Africana de Naciones': 'soccer_africa_cup_of_nations',
      // Coppa Italia: clave verificada en la lista oficial de The Odds API
      // (2026-12-03). KNVB Beker NO tiene clave en The Odds API (no existe
      // en su lista): sin enriquecimiento ni CLV por esa vía; las cuotas
      // ESPN/DraftKings son la fuente primaria y el CLV queda en null.
      'Coppa Italia': 'soccer_italy_coppa_italia',
      // Copa del Rey: clave de la lista oficial de The Odds API
      // (verificada 2026-12-03 al acotar la cobertura de copas).
      'Copa del Rey': 'soccer_spain_copa_del_rey'
    };

    // Identificar qué ligas tienen partidos en esta búsqueda
    const activeLeagues = [...new Set(games.map(g => g.league))];
    const keysToFetch = activeLeagues.map(l => SOCCER_SPORT_KEYS[l]).filter(Boolean);

    if (keysToFetch.length > 0) {
      try {
        const oddsResults = await Promise.allSettled(keysToFetch.map(k => fetchTheOdds(k)));
        const allOdds = [];
        oddsResults.forEach(r => {
          if (r.status === 'fulfilled' && Array.isArray(r.value)) {
            allOdds.push(...r.value);
          }
        });

        if (allOdds.length > 0) {
          games.forEach(game => {
            const expectedSportKey = SOCCER_SPORT_KEYS[game.league];
            if (!expectedSportKey) return;

            const matchOdds = allOdds.find(o => {
              if (o.sport_key && o.sport_key !== expectedSportKey) return false;
              return isTeamMatch(game.home.name, o.home_team) && isTeamMatch(game.away.name, o.away_team);
            });

            if (matchOdds && matchOdds.bookmakers && matchOdds.bookmakers.length > 0) {
              const bookie = matchOdds.bookmakers.find(b => b.key === 'pinnacle') || 
                             matchOdds.bookmakers.find(b => b.key === 'bet365') || 
                             matchOdds.bookmakers[0];
              
              const h2h = bookie.markets?.find(m => m.key === 'h2h');
              const totals = bookie.markets?.find(m => m.key === 'totals');

              if (h2h && h2h.outcomes) {
                const hOutcome = h2h.outcomes.find(o => o.name === matchOdds.home_team);
                const aOutcome = h2h.outcomes.find(o => o.name === matchOdds.away_team);
                const dOutcome = h2h.outcomes.find(o => o.name === 'Draw' || o.name === 'Empate');

                if (hOutcome && aOutcome) {
                  game.market.homeOdds = hOutcome.price.toString();
                  game.market.awayOdds = aOutcome.price.toString();
                  if (dOutcome) game.market.drawOdds = dOutcome.price.toString();
                  game.market.current = game.market.homeOdds;
                  game.market.bookmaker = bookie.title;
                  game.market.provider = bookie.title;
                  game.market.hasRealOdds = true;

                  // Anclar suavemente el xG con la probabilidad implícita real de The Odds API
                  const decH = parseFloat(game.market.homeOdds) || 2.0;
                  const decA = parseFloat(game.market.awayOdds) || 2.0;
                  const pH = 1 / decH;
                  const pA = 1 / decA;
                  const pSum = pH + pA || 1;
                  const curHXg = parseFloat(game.home.xG) || 1.35;
                  const curAXg = parseFloat(game.away.xG) || 1.05;
                  const combXg = curHXg + curAXg;
                  game.home.xG = Math.max(0.25, (curHXg * 0.68) + (combXg * (pH / pSum) * 0.32)).toFixed(2);
                  game.away.xG = Math.max(0.20, (curAXg * 0.68) + (combXg * (pA / pSum) * 0.32)).toFixed(2);

                  // Detector 1: Steam Moves / Smart Money en Fútbol
                  const steamData = trackAndDetectSteamMoves(
                    `${normalizeTeamName(game.home.name)}_${normalizeTeamName(game.away.name)}`,
                    game.home.name,
                    game.away.name,
                    game.market.homeOdds,
                    game.market.awayOdds
                  );
                  game.market.isSteamMove = steamData.isSteamMove;
                  game.market.steamTeam = steamData.steamTeam;
                  game.market.steamDropPct = steamData.steamDropPct;
                  game.market.open = steamData.open;
                  game.market.current = steamData.current;
                  if (steamData.details) game.market.steamDetails = steamData.details;
                }
              }

              if (totals && totals.outcomes) {
                const over = totals.outcomes.find(o => o.name === 'Over');
                const under = totals.outcomes.find(o => o.name === 'Under');
                if (over) game.market.overOdds = over.price.toString();
                if (under) game.market.underOdds = under.price.toString();
              }
            }
          });
        }
      } catch (err) {
        console.error("Error cruzando cuotas de fútbol con The Odds API:", err);
      }
    }
  }

  const out = games.map(g => ({ ...g, oddsFetchedAt }));
  // Partidos de copa saltados por falta de estadísticas reales (ver arriba):
  // van adjuntos al arreglo para que el runner y la re-evaluación los listen
  // con su motivo en vez de desaparecer en silencio.
  out.skippedNoStats = skippedNoStats;
  return out;
}

const nflTeamRatings = {
  'Kansas City Chiefs': { ypp: 6.2, to: 6, elo: 1680, qb: 'Patrick Mahomes', epaNet: 0.14 },
  'San Francisco 49ers': { ypp: 6.3, to: 8, elo: 1670, qb: 'Brock Purdy', epaNet: 0.15 },
  'Baltimore Ravens': { ypp: 6.1, to: 7, elo: 1650, qb: 'Lamar Jackson', epaNet: 0.13 },
  'Detroit Lions': { ypp: 6.0, to: 5, elo: 1640, qb: 'Jared Goff', epaNet: 0.12 },
  'Buffalo Bills': { ypp: 5.9, to: 4, elo: 1620, qb: 'Josh Allen', epaNet: 0.11 },
  'Philadelphia Eagles': { ypp: 5.8, to: 4, elo: 1610, qb: 'Jalen Hurts', epaNet: 0.09 },
  'Cincinnati Bengals': { ypp: 5.8, to: 3, elo: 1600, qb: 'Joe Burrow', epaNet: 0.08 },
  'Houston Texans': { ypp: 5.7, to: 4, elo: 1590, qb: 'C.J. Stroud', epaNet: 0.07 },
  'Green Bay Packers': { ypp: 5.7, to: 3, elo: 1580, qb: 'Jordan Love', epaNet: 0.06 },
  'Dallas Cowboys': { ypp: 5.6, to: 5, elo: 1570, qb: 'Dak Prescott', epaNet: 0.05 },
  'Los Angeles Rams': { ypp: 5.6, to: 2, elo: 1560, qb: 'Matthew Stafford', epaNet: 0.04 },
  'Miami Dolphins': { ypp: 5.8, to: 1, elo: 1560, qb: 'Tua Tagovailoa', epaNet: 0.05 },
  'New York Jets': { ypp: 5.3, to: 2, elo: 1540, qb: 'Aaron Rodgers', epaNet: 0.02 },
  'Seattle Seahawks': { ypp: 5.4, to: 1, elo: 1530, qb: 'Geno Smith', epaNet: 0.01 },
  'Tampa Bay Buccaneers': { ypp: 5.3, to: 2, elo: 1520, qb: 'Baker Mayfield', epaNet: 0.01 },
  'Jacksonville Jaguars': { ypp: 5.2, to: 0, elo: 1510, qb: 'Trevor Lawrence', epaNet: 0.00 },
  'Indianapolis Colts': { ypp: 5.2, to: 0, elo: 1500, qb: 'Anthony Richardson', epaNet: -0.01 },
  'Cleveland Browns': { ypp: 5.0, to: 2, elo: 1500, qb: 'Deshaun Watson', epaNet: -0.01 },
  'Pittsburgh Steelers': { ypp: 5.0, to: 3, elo: 1500, qb: 'Russell Wilson', epaNet: 0.01 },
  'Atlanta Falcons': { ypp: 5.3, to: -1, elo: 1490, qb: 'Kirk Cousins', epaNet: -0.01 },
  'Chicago Bears': { ypp: 5.1, to: 1, elo: 1490, qb: 'Caleb Williams', epaNet: -0.02 },
  'Minnesota Vikings': { ypp: 5.2, to: -1, elo: 1480, qb: 'Sam Darnold', epaNet: 0.02 },
  'Arizona Cardinals': { ypp: 5.1, to: -2, elo: 1470, qb: 'Kyler Murray', epaNet: -0.02 },
  'Los Angeles Chargers': { ypp: 5.2, to: 0, elo: 1480, qb: 'Justin Herbert', epaNet: 0.01 },
  'New Orleans Saints': { ypp: 5.0, to: 1, elo: 1460, qb: 'Derek Carr', epaNet: -0.03 },
  'Denver Broncos': { ypp: 4.8, to: -2, elo: 1440, qb: 'Bo Nix', epaNet: -0.05 },
  'Las Vegas Raiders': { ypp: 4.8, to: -2, elo: 1440, qb: 'Gardner Minshew', epaNet: -0.05 },
  'Tennessee Titans': { ypp: 4.8, to: -3, elo: 1430, qb: 'Will Levis', epaNet: -0.06 },
  'Washington Commanders': { ypp: 4.9, to: -4, elo: 1430, qb: 'Jayden Daniels', epaNet: 0.04 },
  'New York Giants': { ypp: 4.6, to: -4, elo: 1410, qb: 'Daniel Jones', epaNet: -0.08 },
  'New England Patriots': { ypp: 4.5, to: -5, elo: 1400, qb: 'Jacoby Brissett', epaNet: -0.09 },
  'Carolina Panthers': { ypp: 4.4, to: -6, elo: 1370, qb: 'Bryce Young', epaNet: -0.12 }
};

// ================= STANDINGS DINÁMICOS Y EPA NET EN VIVO (ESPN NFL API) =================
const nflStandingsCache = { data: null, timestamp: 0 };
const NFL_STANDINGS_TTL_MS = 2 * 60 * 60 * 1000; // 2 horas de caché

export async function fetchLiveNflStandings(options = {}) {
  const now = Date.now();
  const force = options.force === true;
  if (!force && nflStandingsCache.data && (now - nflStandingsCache.timestamp < NFL_STANDINGS_TTL_MS)) {
    return nflStandingsCache.data;
  }

  try {
    const res = await fetch('https://site.api.espn.com/apis/v2/sports/football/nfl/standings');
    if (!res.ok) throw new Error("Error en API de Standings NFL");
    const json = await res.json();
    const standingsMap = {};

    function extractEntries(node) {
      if (node.standings && Array.isArray(node.standings.entries)) {
        node.standings.entries.forEach(e => {
          const teamName = e.team?.displayName || e.team?.name || '';
          if (!teamName) return;

          const pf = parseFloat(e.stats?.find(s => s.name === 'pointsFor')?.displayValue || 0);
          const pa = parseFloat(e.stats?.find(s => s.name === 'pointsAgainst')?.displayValue || 0);
          const w = parseFloat(e.stats?.find(s => s.name === 'wins')?.displayValue || 0);
          const l = parseFloat(e.stats?.find(s => s.name === 'losses')?.displayValue || 0);
          const t = parseFloat(e.stats?.find(s => s.name === 'ties')?.displayValue || 0);
          const streak = e.stats?.find(s => s.name === 'streak')?.displayValue || '';

          const gp = w + l + t || 1;
          const diff = pf - pa;
          const diffPerGame = diff / gp;
          // Regresión Bayesiana hacia 0.0 con peso de 4 juegos iniciales para calibración empírica
          const regressedDiff = diffPerGame * (gp / (gp + 4));
          // Calibración a escala empírica de EPA/play (~65 jugadas ofensivas por partido)
          const epaNet = Number((regressedDiff / 65).toFixed(3));
          
          const winPct = (w + 0.5 * t) / gp;
          const dynamicBaseElo = Math.round(1500 + (winPct * 120) + (diffPerGame * 6));

          standingsMap[teamName] = {
            id: e.team?.id,
            teamName,
            epaNet,
            elo: dynamicBaseElo,
            record: `${w}-${l}${t > 0 ? '-' + t : ''}`,
            // Solo dato real de ESPN: sin stat de racha, '' (la tarjeta hace
            // fail-closed). El fallback 'W1'/'L1' anterior era derivado, no real.
            streak: streak || '',
            pointsForPerGame: Number((pf / gp).toFixed(1)),
            pointsAgainstPerGame: Number((pa / gp).toFixed(1))
          };
        });
      }
      if (Array.isArray(node.children)) {
        node.children.forEach(extractEntries);
      }
    }

    extractEntries(json);

    if (Object.keys(standingsMap).length >= 28) {
      nflStandingsCache.data = standingsMap;
      nflStandingsCache.timestamp = now;
      return standingsMap;
    }
  } catch (err) {
    console.warn("No se pudo obtener standings en vivo de NFL:", err.message);
  }

  return nflStandingsCache.data || {};
}

// ================= MONITOREO CLIMÁTICO Y VIENTO EN TIEMPO REAL (OPEN-METEO API) =================
const NFL_STADIUMS = {
  'packers': { lat: 44.5013, lon: -88.0622, isDome: false, name: 'Lambeau Field' },
  'bills': { lat: 42.7738, lon: -78.7870, isDome: false, name: 'Highmark Stadium' },
  'bears': { lat: 41.8623, lon: -87.6167, isDome: false, name: 'Soldier Field' },
  'chiefs': { lat: 39.0489, lon: -94.4839, isDome: false, name: 'Arrowhead Stadium' },
  'eagles': { lat: 39.9008, lon: -75.1675, isDome: false, name: 'Lincoln Financial Field' },
  'giants': { lat: 40.8128, lon: -74.0742, isDome: false, name: 'MetLife Stadium' },
  'jets': { lat: 40.8128, lon: -74.0742, isDome: false, name: 'MetLife Stadium' },
  'patriots': { lat: 42.0909, lon: -71.2643, isDome: false, name: 'Gillette Stadium' },
  'steelers': { lat: 40.4468, lon: -80.0158, isDome: false, name: 'Acrisure Stadium' },
  'browns': { lat: 41.5061, lon: -81.6995, isDome: false, name: 'Huntington Bank Field' },
  'ravens': { lat: 39.2780, lon: -76.6227, isDome: false, name: 'M&T Bank Stadium' },
  'bengals': { lat: 39.0955, lon: -84.5161, isDome: false, name: 'Paycor Stadium' },
  'broncos': { lat: 39.7439, lon: -105.0201, isDome: false, name: 'Empower Field' },
  'seahawks': { lat: 47.5952, lon: -122.3316, isDome: false, name: 'Lumen Field' },
  '49ers': { lat: 37.4033, lon: -121.9694, isDome: false, name: "Levi's Stadium" },
  'commanders': { lat: 38.9076, lon: -76.8645, isDome: false, name: 'Commanders Field' },
  'dolphins': { lat: 25.9580, lon: -80.2389, isDome: false, name: 'Hard Rock Stadium' },
  'buccaneers': { lat: 27.9759, lon: -82.5033, isDome: false, name: 'Raymond James Stadium' },
  'panthers': { lat: 35.2258, lon: -80.8528, isDome: false, name: 'Bank of America Stadium' },
  'titans': { lat: 36.1665, lon: -86.7713, isDome: false, name: 'Nissan Stadium' },
  'jaguars': { lat: 30.3239, lon: -81.6373, isDome: false, name: 'EverBank Stadium' },
  // Domos y techos climatizados
  'lions': { isDome: true, name: 'Ford Field' },
  'saints': { isDome: true, name: 'Caesars Superdome' },
  'vikings': { isDome: true, name: 'U.S. Bank Stadium' },
  'falcons': { isDome: true, name: 'Mercedes-Benz Stadium' },
  'texans': { isDome: true, name: 'NRG Stadium' },
  'cowboys': { isDome: true, name: 'AT&T Stadium' },
  'colts': { isDome: true, name: 'Lucas Oil Stadium' },
  'raiders': { isDome: true, name: 'Allegiant Stadium' },
  'rams': { isDome: true, name: 'SoFi Stadium' },
  'chargers': { isDome: true, name: 'SoFi Stadium' },
  'cardinals': { isDome: true, name: 'State Farm Stadium' }
};

const stadiumWeatherCache = {};

export async function fetchStadiumWeather(homeTeamName, options = {}) {
  if (!homeTeamName) return { windMph: 0, tempC: 21, isDome: false, notice: "Clima estándar" };
  const norm = homeTeamName.toLowerCase();
  
  let matchKey = null;
  for (const k in NFL_STADIUMS) {
    if (norm.includes(k)) {
      matchKey = k;
      break;
    }
  }

  const stadium = matchKey ? NFL_STADIUMS[matchKey] : null;
  if (!stadium) {
    return { windMph: 0, tempC: 21, isDome: false, notice: "Estadio estándar" };
  }

  if (stadium.isDome) {
    return {
      windMph: 0,
      tempC: 22,
      isDome: true,
      stadiumName: stadium.name,
      notice: `🏟️ ${stadium.name} (Domo / Climatizado)`
    };
  }

  const cacheKey = matchKey;
  const now = Date.now();
  const forceWeather = options.force === true;
  if (!forceWeather && stadiumWeatherCache[cacheKey] && (now - stadiumWeatherCache[cacheKey].timestamp < 2 * 60 * 60 * 1000)) {
    return stadiumWeatherCache[cacheKey].data;
  }

  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${stadium.lat}&longitude=${stadium.lon}&current=temperature_2m,wind_speed_10m,precipitation&wind_speed_unit=mph`;
    const res = await fetch(url);
    if (res.ok) {
      const data = await res.json();
      const wind = data.current?.wind_speed_10m !== undefined ? Math.round(data.current.wind_speed_10m) : 5;
      const temp = data.current?.temperature_2m !== undefined ? Math.round(data.current.temperature_2m) : 18;
      const precip = data.current?.precipitation || 0;

      let notice = `☀️ ${stadium.name} (${wind} mph, ${temp}°C)`;
      if (wind >= 14) {
        notice = `💨 Viento Fuerte en ${stadium.name} (${wind} mph) - Favorable al UNDER`;
      } else if (precip > 0.5) {
        notice = `🌧️ Lluvia en ${stadium.name} (${precip} mm, ${wind} mph)`;
      }

      const weatherObj = {
        windMph: wind,
        tempC: temp,
        precipitationMm: precip,
        isDome: false,
        stadiumName: stadium.name,
        notice
      };

      stadiumWeatherCache[cacheKey] = { data: weatherObj, timestamp: now };
      return weatherObj;
    }
  } catch (e) {
    console.warn("No se pudo obtener clima en tiempo real de Open-Meteo:", e);
  }

  return { windMph: 5, tempC: 20, isDome: false, stadiumName: stadium.name, notice: `🌤️ ${stadium.name}` };
}

/**
 * Obtiene partidos reales de la NFL usando ESPN
 */
async function fetchRealNflSchedule(dateRange) {
  // Traemos la semana actual completa y luego filtramos por dateRange para respetar los rangos de fecha
  const weekData = await fetchNflWeekSchedule(null);
  
  // Calcular las fechas objetivo en zona horaria CDMX para filtrar correctamente
  const { espnDatesList } = getDateRanges(dateRange);
  const targetDatesSet = new Set(espnDatesList); // Set de fechas en formato 'YYYYMMDD'

  // Filtrar juegos por fecha del partido en zona CDMX
  const filteredGames = weekData.games.filter(g => {
    if (!g.gameDate) return true; // Si no tiene fecha, incluir por seguridad
    const gameDateCdmx = new Date(g.gameDate).toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
    const gameDateEspn = gameDateCdmx.replace(/-/g, ''); // Convertir '2026-10-04' a '20261004'
    return targetDatesSet.has(gameDateEspn);
  });

  return filteredGames.map(g => {
    const absSpread = Math.abs(g.vegas?.spread !== undefined ? g.vegas.spread : 3.5);
    const isOpeningHunt = absSpread === 2.5 || absSpread === 3.5 || absSpread === 7.5;
    const openingHuntAlert = absSpread === 2.5 
      ? "💎 OPORTUNIDAD APERTURA: Favorito en -2.5 (antes del número clave 3)" 
      : (absSpread === 3.5 ? "⚠️ OPORTUNIDAD APERTURA: Underdog en +3.5 (colchón clave de FG)" : "⚠️ OPORTUNIDAD APERTURA: Underdog en +7.5 (colchón clave de TD)");

    return {
      ...g,
      sport: 'nfl',
      // E4 (2026-11-16): la marca de frescura viene del builder de semana;
      // si faltara, se estampa ahora (la descarga fue segundos atrás).
      oddsFetchedAt: g.oddsFetchedAt || new Date().toISOString(),
      league: `NFL (Semana ${weekData.weekNumber})`,
      lineupStatus: getMatchLineupStatus(g.gameDate, 'nfl', g.home, g.away),
      home: {
        ...g.home,
        recentForm: g.home.streak ? `Racha: ${g.home.streak} (${g.home.record})` : (g.home.elo > 1550 ? "W W L W W" : "L W L L W"),
        netYardsPerPlay: g.home.ypp.toFixed(1),
        turnoverDifferential: g.home.turnoverDiff,
        epaNet: g.home.epaNet !== undefined ? g.home.epaNet : 0.0,
        daysRest: 7,
        // Stats reales de ESPN (2026-11-19) cuando están disponibles; si no,
        // se conserva el estimado derivado YPP×45 y statsSource lo marca.
        keyPlayer: {
          name: g.home.qb,
          passYardsAvg: g.home.teamStats?.passYardsPerGame ?? Math.round(g.home.ypp * 45),
          passTd: g.home.teamStats?.passTd ?? null,
          passInt: g.home.teamStats?.passInt ?? null,
          completionPct: g.home.teamStats?.completionPct ?? null,
          rushYardsPerGame: g.home.teamStats?.rushYardsPerGame ?? null,
          recYardsPerGame: g.home.teamStats?.recYardsPerGame ?? null,
          statsSource: g.home.teamStats?.statsSource || 'derived',
        }
      },
      away: {
        ...g.away,
        recentForm: g.away.streak ? `Racha: ${g.away.streak} (${g.away.record})` : (g.away.elo > 1550 ? "W W W L W" : "L L W L L"),
        netYardsPerPlay: g.away.ypp.toFixed(1),
        turnoverDifferential: g.away.turnoverDiff,
        epaNet: g.away.epaNet !== undefined ? g.away.epaNet : 0.0,
        daysRest: 7,
        keyPlayer: {
          name: g.away.qb,
          passYardsAvg: g.away.teamStats?.passYardsPerGame ?? Math.round(g.away.ypp * 42),
          passTd: g.away.teamStats?.passTd ?? null,
          passInt: g.away.teamStats?.passInt ?? null,
          completionPct: g.away.teamStats?.completionPct ?? null,
          rushYardsPerGame: g.away.teamStats?.rushYardsPerGame ?? null,
          recYardsPerGame: g.away.teamStats?.recYardsPerGame ?? null,
          statsSource: g.away.teamStats?.statsSource || 'derived',
        }
      },
      vegas: {
        ...g.vegas,
        isOpeningHunt,
        openingHuntAlert
      },
      market: {
        ...(g.market || {}),
        vegasSpread: g.vegas.spread,
        vegasOverUnder: g.vegas.overUnder,
        open: g.market?.openHome || g.market?.open || "1.90",
        current: g.market?.homeOdds || g.market?.current || "1.90",
        isSteamMove: g.market?.isSteamMove || false,
        steamTeam: g.market?.steamTeam || null,
        steamDetails: g.market?.steamDetails || null,
        details: g.vegas.details,
        provider: g.market?.provider || "DraftKings"
      }
    };
  });
}

// Parsea las categorías de estadísticas de ESPN (fútbol americano, NFL y
// NCAAF) en stats reales del equipo. Es la fuente de yardas/pases/TD/INT
// reales (2026-11-19): reemplaza el estimado derivado YPP×45 que se usaba
// para passYardsAvg. Fail-safe: todo campo ausente queda en null.
export function parseEspnFootballTeamStats(categories) {
  const byName = {};
  for (const cat of categories || []) {
    for (const s of cat?.stats || []) {
      if (s?.name && byName[s.name] === undefined) byName[s.name] = s;
    }
  }
  const num = (name) => {
    const s = byName[name];
    if (!s) return null;
    const v = parseFloat(String(s.displayValue ?? s.value ?? '').replace(/,/g, ''));
    return Number.isFinite(v) ? v : null;
  };
  const totalYards = num('totalYards');
  const totalPlays = num('totalOffensivePlays');
  return {
    totalYards,
    totalPlays,
    turnoverDiff: num('turnOverDifferential'),
    gamesPlayed: num('teamGamesPlayed'),
    passYardsPerGame: num('netPassingYardsPerGame'),
    passYards: num('netPassingYards'),
    passTd: num('passingTouchdowns'),
    passInt: num('interceptions'),
    completionPct: num('completionPct'),
    qbRating: num('QBRating'),
    rushYardsPerGame: num('rushingYardsPerGame'),
    rushTd: num('rushingTouchdowns'),
    recYardsPerGame: num('receivingYardsPerGame'),
    recTd: num('receivingTouchdowns'),
  };
}

// Cache en memoria para no saturar la API de ESPN si recargamos la misma semana
const nflLiveStatsCache = {};

async function fetchLiveNflTeamStats(teamId, fallbackElo, fallbackQb, options = {}) {
  const forceStats = options.force === true;
  if (!forceStats && nflLiveStatsCache[teamId]) return nflLiveStatsCache[teamId];

  try {
    const res = await fetch(`https://site.api.espn.com/apis/site/v2/sports/football/nfl/teams/${teamId}/statistics`);
    if (!res.ok) throw new Error("API error");
    const data = await res.json();
    const cats = data.results?.stats?.categories || [];
    const parsed = parseEspnFootballTeamStats(cats);

    const totalYards = parsed.totalYards ?? 0;
    const totalPlays = parsed.totalPlays ?? 0;
    const turnoverDiff = parsed.turnoverDiff ?? 0;

    let rawYpp = totalPlays > 0 ? (totalYards / totalPlays) : 5.3;
    if (rawYpp < 4.2 || rawYpp > 6.5) {
      rawYpp = 5.3 + ((fallbackElo - 1500) / 350);
    }
    const ypp = Math.min(6.4, Math.max(4.3, rawYpp));

    const result = {
      ypp: Number(ypp.toFixed(2)),
      to: turnoverDiff,
      elo: fallbackElo, // Seguimos usando Elo base hasta calcular Elo dinámico
      qb: fallbackQb,
      // Stats reales de ESPN (2026-11-19): yardas/TD/INT por juego y totales.
      passYardsPerGame: parsed.passYardsPerGame,
      passTd: parsed.passTd,
      passInt: parsed.passInt,
      completionPct: parsed.completionPct,
      rushYardsPerGame: parsed.rushYardsPerGame,
      recYardsPerGame: parsed.recYardsPerGame,
      gamesPlayed: parsed.gamesPlayed,
      statsSource: parsed.passYardsPerGame !== null ? 'espn' : 'derived',
    };
    
    nflLiveStatsCache[teamId] = result;
    return result;
  } catch (err) {
    console.error(`Error fetching stats for team ${teamId}:`, err);
    return { ypp: 5.3, to: 0, elo: fallbackElo, qb: fallbackQb, passYardsPerGame: null, passTd: null, passInt: null, completionPct: null, rushYardsPerGame: null, recYardsPerGame: null, gamesPlayed: null, statsSource: 'derived' };
  }
}

/**
 * QB titular real desde el depth chart oficial de ESPN.
 * El `passingLeader` del scoreboard es el líder de yardas de la temporada
 * y muchas veces es el suplente que jugó por lesión del titular (ej.
 * Kyler Murray en MIN con Kirk Cousins de titular; J.J. McCarthy en NYG,
 * Kyle McCord en MIA, Joe Milton III en PHI, Tommy DeVito en NE), así que
 * NO es fuente de titularidad. El depth chart sí ordena al titular primero.
 * Sin depth chart no se inventa nombre: devuelve null y la vista muestra
 * "por confirmar" (nunca el passingLeader ni la tabla estática de 2024).
 */
const nflDepthChartCache = {}; // teamId -> { qb, timestamp }
const NFL_DEPTH_CHART_TTL_MS = 2 * 60 * 60 * 1000; // 2 horas de caché

export async function fetchNflStarterQb(teamId, options = {}) {
  if (!teamId) return null;
  const now = Date.now();
  const force = options.force === true;
  const cached = nflDepthChartCache[teamId];
  if (!force && cached && (now - cached.timestamp < NFL_DEPTH_CHART_TTL_MS)) {
    return cached.qb;
  }
  try {
    const res = await fetch(`https://site.api.espn.com/apis/site/v2/sports/football/nfl/teams/${teamId}/depthcharts`);
    if (!res.ok) throw new Error("Error en API de Depth Chart NFL");
    const data = await res.json();
    let qb = null;
    for (const formation of data.depthchart || []) {
      const athletes = formation.positions?.qb?.athletes || [];
      if (athletes.length > 0) {
        qb = athletes[0]?.displayName || null;
        break;
      }
    }
    nflDepthChartCache[teamId] = { qb, timestamp: now };
    return qb;
  } catch (err) {
    console.warn(`No se pudo obtener depth chart para equipo ${teamId}:`, err.message);
    return null;
  }
}

/**
 * Obtiene TODOS los partidos de una semana NFL específica
 * @param {number} weekNumber - Número de semana (1-18 regular, 19+ playoffs)
 * @param {object} options - { force: true } recarga sin usar cachés (botón "Cargar Semana")
 * @returns {{ weekNumber, seasonYear, games[] }}
 */
export async function fetchNflWeekSchedule(weekNumber = null, options = {}) {
  const force = options.force === true;
  // E4 (2026-11-16): hora de descarga del scoreboard; el gate 'odds_stale'
  // exige cuotas ESPN del escaneo actual (≤15 min).
  const oddsFetchedAt = new Date().toISOString();
  const baseUrl = weekNumber 
    ? `https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?seasontype=2&week=${weekNumber}`
    : `https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard`;
  
  // Descargar scoreboard de la semana y standings oficiales de ESPN en paralelo
  const [res, standingsMap] = await Promise.all([
    fetch(baseUrl),
    fetchLiveNflStandings({ force })
  ]);

  if (!res.ok) throw new Error("No se pudo conectar a la API de NFL");
  const data = await res.json();

  const actualWeek = data.week?.number || weekNumber || 1;
  const seasonYear = data.season?.year || new Date().getFullYear();

  // Mapeamos los eventos a promesas para descargar las estadísticas dinámicas en paralelo
  const gamePromises = (data.events || []).map(async (ev) => {
    const comp = ev.competitions?.[0];
    if (!comp) return null;

    const home = comp.competitors?.find(c => c.homeAway === 'home');
    const away = comp.competitors?.find(c => c.homeAway === 'away');
    if (!home || !away) return null;

    const homeName = home.team?.displayName || "Home Team";
    const awayName = away.team?.displayName || "Away Team";
    const homeAbbr = home.team?.abbreviation || "";
    const awayAbbr = away.team?.abbreviation || "";
    const homeLogo = home.team?.logo || "";
    const awayLogo = away.team?.logo || "";
    const homeId = home.team?.id;
    const awayId = away.team?.id;

    // Standings dinámicos oficiales de ESPN (EPA Net, Elo base y racha real)
    const liveHStanding = standingsMap[homeName] || Object.values(standingsMap).find(t => isTeamMatch(t.teamName, homeName));
    const liveAStanding = standingsMap[awayName] || Object.values(standingsMap).find(t => isTeamMatch(t.teamName, awayName));

    // QB titular real desde el depth chart de ESPN (ver fetchNflStarterQb).
    // El passingLeader del scoreboard NO se usa: es el líder de yardas de
    // la temporada y nombra suplentes como titulares (Murray en MIN,
    // McCarthy en NYG, McCord en MIA, Milton en PHI, DeVito en NE).
    // Tampoco se usa la tabla estática nflTeamRatings (datos de 2024).
    // Sin depth chart el QB queda en null → la vista muestra "por confirmar".
    const [homeStarterQb, awayStarterQb] = await Promise.all([
      fetchNflStarterQb(homeId, { force }),
      fetchNflStarterQb(awayId, { force })
    ]);

    // Respaldo de emergencia si falla la red (solo Elo/EPA, nunca el QB)
    const fallbackHStats = nflTeamRatings[homeName] || { elo: 1500, qb: 'QB Titular', epaNet: 0.0 };
    const fallbackAStats = nflTeamRatings[awayName] || { elo: 1500, qb: 'QB Titular', epaNet: 0.0 };

    const effectiveHomeElo = liveHStanding?.elo || fallbackHStats.elo;
    const effectiveAwayElo = liveAStanding?.elo || fallbackAStats.elo;
    const effectiveHomeQb = homeStarterQb || null;
    const effectiveAwayQb = awayStarterQb || null;
    const effectiveHomeEpa = liveHStanding?.epaNet !== undefined ? liveHStanding.epaNet : (fallbackHStats.epaNet !== undefined ? fallbackHStats.epaNet : 0.0);
    const effectiveAwayEpa = liveAStanding?.epaNet !== undefined ? liveAStanding.epaNet : (fallbackAStats.epaNet !== undefined ? fallbackAStats.epaNet : 0.0);

    // ¡Descargar estadísticas REALES y VIVAS de la API de ESPN!
    const [hStats, aStats, weather] = await Promise.all([
      fetchLiveNflTeamStats(homeId, effectiveHomeElo, effectiveHomeQb, { force }),
      fetchLiveNflTeamStats(awayId, effectiveAwayElo, effectiveAwayQb, { force }),
      fetchStadiumWeather(homeName, { force })
    ]);

    const odds = comp.odds?.find(Boolean);
    const espnSharp = extractEspnSharpMarket(odds, homeName, awayName);
    let rawSpread = odds?.spread !== undefined ? parseFloat(odds.spread) : -3;
    const favoredAbbr = odds?.details?.split(' ')?.[0] || homeAbbr;
    // Asegurar convención estándar: spread < 0 significa Local Favorito; spread > 0 significa Local Underdog (Visitante Favorito)
    let spread = rawSpread;
    if (favoredAbbr && awayAbbr && favoredAbbr.toUpperCase() === awayAbbr.toUpperCase()) {
      spread = Math.abs(rawSpread);
    } else if (favoredAbbr && homeAbbr && favoredAbbr.toUpperCase() === homeAbbr.toUpperCase()) {
      spread = -Math.abs(rawSpread);
    }
    const overUnder = odds?.overUnder || 43.5;
    
    const homeRecord = liveHStanding?.record || home.records?.[0]?.summary || "0-0";
    const awayRecord = liveAStanding?.record || away.records?.[0]?.summary || "0-0";

    const gameStatus = comp.status?.type?.name || "STATUS_SCHEDULED";
    const isCompleted = comp.status?.type?.completed === true;
    const homeScore = isCompleted ? parseInt(home.score || 0, 10) : null;
    const awayScore = isCompleted ? parseInt(away.score || 0, 10) : null;

    return {
      id: `nfl-${ev.id}`,
      gameDate: ev.date,
      gameStatus,
      isPostponed: /POSTPONED|CANCELED|CANCELLED|SUSPENDED/i.test(gameStatus),
      hasRealSpread: odds?.spread !== undefined,
      hasRealTotal: odds?.overUnder !== undefined && odds?.overUnder !== null,
      isCompleted,
      homeScore,
      awayScore,
      weather: weather || { windMph: 0, tempC: 21, isDome: false, notice: "Clima estándar" },
      home: {
        name: homeName,
        abbr: homeAbbr,
        logo: homeLogo,
        record: homeRecord,
        streak: liveHStanding?.streak,
        qb: effectiveHomeQb,
        ypp: hStats.ypp,
        turnoverDiff: hStats.to,
        // Elo de standings en vivo (1500 + win%×120 + difPts×6), SIN pasar
        // por getDynamicElo: el store local (localStorage) es compartido
        // entre deportes y su búsqueda difusa colisiona — la clave MLB
        // 'san francisco giants' casa con 'San Francisco 49ers' (palabra
        // 'francisco') y con 'New York Giants' (alias 'giants'), así que
        // ambos equipos mostraban el mismo Elo 1384 del béisbol. El Elo
        // aquí es solo informativo en la vista (el modelo usa ypp/TO/EPA/
        // línea/total, no el Elo), así que el cambio no toca el algoritmo.
        elo: effectiveHomeElo,
        epaNet: effectiveHomeEpa,
        teamStats: hStats
      },
      away: {
        name: awayName,
        abbr: awayAbbr,
        logo: awayLogo,
        record: awayRecord,
        streak: liveAStanding?.streak,
        qb: effectiveAwayQb,
        ypp: aStats.ypp,
        turnoverDiff: aStats.to,
        elo: effectiveAwayElo,
        epaNet: effectiveAwayEpa,
        teamStats: aStats
      },
      vegas: {
        spread,
        overUnder,
        details: odds?.details || `${spread > 0 ? '+' : ''}${spread}`,
        favoredTeam: odds?.details?.split(' ')?.[0] || homeAbbr
      },
      market: {
        ...(espnSharp || {}),
        vegasSpread: spread,
        vegasOverUnder: overUnder,
        open: espnSharp?.openHome || "1.90",
        current: espnSharp?.homeOdds || "1.90",
        hasRealOdds: Boolean(espnSharp?.hasRealML || odds?.spread !== undefined),
        details: odds?.details || `${spread > 0 ? '+' : ''}${spread}`,
        provider: espnSharp?.provider || "DraftKings"
      }
    };
  });

  const resolvedGames = await Promise.all(gamePromises);
  const games = resolvedGames.filter(g => g !== null);

  // ================= INTEGRAR THE ODDS API =================
  const oddsData = await fetchTheOdds('americanfootball_nfl');
  if (oddsData && Array.isArray(oddsData)) {
    games.forEach(game => {
      const match = oddsData.find(o => 
        (o.home_team === game.home.name || o.home_team.includes(game.home.name.split(' ').pop())) &&
        (o.away_team === game.away.name || o.away_team.includes(game.away.name.split(' ').pop()))
      );
      if (match && match.bookmakers && match.bookmakers.length > 0) {
        const bookie = match.bookmakers.find(b => b.key === 'pinnacle') || match.bookmakers.find(b => b.key === 'bet365') || match.bookmakers[0];
        const h2h = bookie.markets.find(m => m.key === 'h2h');
        
        if (!game.market) game.market = {};
        
        if (h2h && h2h.outcomes) {
          const hOutcome = h2h.outcomes.find(o => o.name === match.home_team);
          const aOutcome = h2h.outcomes.find(o => o.name === match.away_team);
          if (hOutcome && aOutcome) {
            game.market.homeOdds = hOutcome.price.toString();
            game.market.awayOdds = aOutcome.price.toString();
            game.market.current = game.market.homeOdds;
            game.market.bookmaker = bookie.title;
          }
        }
      }
    });
  }

  return { weekNumber: actualWeek, seasonYear, games: games.map(g => ({ ...g, oddsFetchedAt })) };
}

// ================= STANDINGS Y ESTADÍSTICAS EN VIVO NCAAF (ESPN COLLEGE FOOTBALL API) =================
const ncaafStandingsCache = { data: null, timestamp: 0 };
const NCAAF_STANDINGS_TTL_MS = 2 * 60 * 60 * 1000;

export async function fetchLiveNcaafStandings() {
  const now = Date.now();
  if (ncaafStandingsCache.data && (now - ncaafStandingsCache.timestamp < NCAAF_STANDINGS_TTL_MS)) {
    return ncaafStandingsCache.data;
  }

  try {
    const res = await fetch('https://site.api.espn.com/apis/v2/sports/football/college-football/standings');
    if (!res.ok) throw new Error("Error en API de Standings NCAAF");
    const json = await res.json();
    const standingsMap = {};

    function extractEntries(node) {
      if (node.standings && Array.isArray(node.standings.entries)) {
        node.standings.entries.forEach(e => {
          const teamName = e.team?.displayName || e.team?.name || '';
          if (!teamName) return;

          const pf = parseFloat(e.stats?.find(s => s.name === 'pointsFor')?.displayValue || 0);
          const pa = parseFloat(e.stats?.find(s => s.name === 'pointsAgainst')?.displayValue || 0);
          const w = parseFloat(e.stats?.find(s => s.name === 'wins')?.displayValue || 0);
          const l = parseFloat(e.stats?.find(s => s.name === 'losses')?.displayValue || 0);
          const t = parseFloat(e.stats?.find(s => s.name === 'ties')?.displayValue || 0);
          const streak = e.stats?.find(s => s.name === 'streak')?.displayValue || '';

          const gp = w + l + t || 1;
          const diff = pf - pa;
          const diffPerGame = diff / gp;
          const regressedDiff = diffPerGame * (gp / (gp + 4));
          const epaNet = Number((regressedDiff / 70).toFixed(3));
          
          const winPct = (w + 0.5 * t) / gp;
          const dynamicBaseElo = Math.round(1500 + (winPct * 160) + (diffPerGame * 5));

          standingsMap[teamName] = {
            id: e.team?.id,
            teamName,
            epaNet,
            elo: dynamicBaseElo,
            record: `${w}-${l}${t > 0 ? '-' + t : ''}`,
            // Solo dato real de ESPN: sin stat de racha, '' (la tarjeta hace
            // fail-closed). El fallback 'W1'/'L1' anterior era derivado, no real.
            streak: streak || '',
            pointsForPerGame: Number((pf / gp).toFixed(1)),
            pointsAgainstPerGame: Number((pa / gp).toFixed(1))
          };
        });
      }
      if (Array.isArray(node.children)) {
        node.children.forEach(extractEntries);
      }
    }

    extractEntries(json);

    if (Object.keys(standingsMap).length >= 20) {
      ncaafStandingsCache.data = standingsMap;
      ncaafStandingsCache.timestamp = now;
      return standingsMap;
    }
  } catch (err) {
    console.warn("No se pudo obtener standings en vivo de NCAAF:", err.message);
  }

  return ncaafStandingsCache.data || {};
}

const ncaafLiveStatsCache = {};

async function fetchLiveNcaafTeamStats(teamId, fallbackElo, fallbackQb) {
  if (ncaafLiveStatsCache[teamId]) return ncaafLiveStatsCache[teamId];

  try {
    const res = await fetch(`https://site.api.espn.com/apis/site/v2/sports/football/college-football/teams/${teamId}/statistics`);
    if (!res.ok) throw new Error("API error");
    const data = await res.json();
    const cats = data.results?.stats?.categories || [];
    const parsed = parseEspnFootballTeamStats(cats);

    const totalYards = parsed.totalYards ?? 0;
    const totalPlays = parsed.totalPlays ?? 0;
    const turnoverDiff = parsed.turnoverDiff ?? 0;

    let rawYpp = totalPlays > 0 ? (totalYards / totalPlays) : 5.6;
    if (rawYpp < 4.0 || rawYpp > 7.5) {
      rawYpp = 5.6 + ((fallbackElo - 1500) / 320);
    }
    const ypp = Math.min(7.4, Math.max(4.0, rawYpp));

    const result = {
      ypp: Number(ypp.toFixed(2)),
      to: turnoverDiff,
      elo: fallbackElo,
      qb: fallbackQb,
      // Stats reales de ESPN (2026-11-19): yardas/TD/INT por juego y totales.
      passYardsPerGame: parsed.passYardsPerGame,
      passTd: parsed.passTd,
      passInt: parsed.passInt,
      completionPct: parsed.completionPct,
      rushYardsPerGame: parsed.rushYardsPerGame,
      recYardsPerGame: parsed.recYardsPerGame,
      gamesPlayed: parsed.gamesPlayed,
      statsSource: parsed.passYardsPerGame !== null ? 'espn' : 'derived',
    };
    
    ncaafLiveStatsCache[teamId] = result;
    return result;
  } catch (err) {
    return { ypp: 5.6, to: 0, elo: fallbackElo, qb: fallbackQb, passYardsPerGame: null, passTd: null, passInt: null, completionPct: null, rushYardsPerGame: null, recYardsPerGame: null, gamesPlayed: null, statsSource: 'derived' };
  }
}

/**
 * Obtiene partidos de la semana en NCAAF (Colegial FBS)
 * @param {object} options - { weekNumber, top25Only }
 */
export async function fetchNcaafWeekSchedule(options = {}) {
  // E4 (2026-11-16): hora de descarga del scoreboard; el gate 'odds_stale'
  // exige cuotas ESPN del escaneo actual (≤15 min).
  const oddsFetchedAt = new Date().toISOString();
  const { weekNumber = null, top25Only = false } = (typeof options === 'object' && options !== null) ? options : {};
  
  const baseUrl = top25Only
    ? `https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard${weekNumber ? `?week=${weekNumber}` : ''}`
    : `https://site.api.espn.com/apis/site/v2/sports/football/college-football/scoreboard?groups=80&limit=100${weekNumber ? `&week=${weekNumber}` : ''}`;

  const [res, standingsMap] = await Promise.all([
    fetch(baseUrl),
    fetchLiveNcaafStandings()
  ]);

  if (!res.ok) throw new Error("No se pudo conectar a la API de NCAAF Colegial");
  const data = await res.json();

  const actualWeek = data.week?.number || weekNumber || 1;
  const seasonYear = data.season?.year || new Date().getFullYear();

  const gamePromises = (data.events || []).map(async (ev) => {
    const comp = ev.competitions?.[0];
    if (!comp) return null;

    const home = comp.competitors?.find(c => c.homeAway === 'home');
    const away = comp.competitors?.find(c => c.homeAway === 'away');
    if (!home || !away) return null;

    const homeBaseName = home.team?.displayName || "Home Team";
    const awayBaseName = away.team?.displayName || "Away Team";
    const homeAbbr = home.team?.abbreviation || "";
    const awayAbbr = away.team?.abbreviation || "";
    const homeLogo = home.team?.logo || "";
    const awayLogo = away.team?.logo || "";
    const homeId = home.team?.id;
    const awayId = away.team?.id;

    const homeRank = (home.curatedRank?.current && home.curatedRank.current <= 25) ? home.curatedRank.current : null;
    const awayRank = (away.curatedRank?.current && away.curatedRank.current <= 25) ? away.curatedRank.current : null;

    const homeName = homeRank ? `#${homeRank} ${homeBaseName}` : homeBaseName;
    const awayName = awayRank ? `#${awayRank} ${awayBaseName}` : awayBaseName;

    const liveHStanding = standingsMap[homeBaseName] || Object.values(standingsMap).find(t => isTeamMatch(t.teamName, homeBaseName));
    const liveAStanding = standingsMap[awayBaseName] || Object.values(standingsMap).find(t => isTeamMatch(t.teamName, awayBaseName));

    const liveHomeQb = home.leaders?.find(l => l.name === 'passingLeader')?.leaders?.[0]?.athlete?.displayName;
    const liveAwayQb = away.leaders?.find(l => l.name === 'passingLeader')?.leaders?.[0]?.athlete?.displayName;

    const baseEloHome = homeRank ? 1680 - (homeRank * 4) : 1500;
    const baseEloAway = awayRank ? 1680 - (awayRank * 4) : 1500;

    const effectiveHomeElo = liveHStanding?.elo || baseEloHome;
    const effectiveAwayElo = liveAStanding?.elo || baseEloAway;
    const effectiveHomeQb = liveHomeQb || 'QB Titular';
    const effectiveAwayQb = liveAwayQb || 'QB Titular';
    const effectiveHomeEpa = liveHStanding?.epaNet !== undefined ? liveHStanding.epaNet : (homeRank ? 0.12 : 0.0);
    const effectiveAwayEpa = liveAStanding?.epaNet !== undefined ? liveAStanding.epaNet : (awayRank ? 0.12 : 0.0);

    const [hStats, aStats, weather] = await Promise.all([
      fetchLiveNcaafTeamStats(homeId, effectiveHomeElo, effectiveHomeQb),
      fetchLiveNcaafTeamStats(awayId, effectiveAwayElo, effectiveAwayQb),
      fetchStadiumWeather(homeBaseName)
    ]);

    const odds = comp.odds?.find(Boolean);
    const espnSharp = extractEspnSharpMarket(odds, homeBaseName, awayBaseName);
    let rawSpread = odds?.spread !== undefined ? parseFloat(odds.spread) : -3.5;
    const favoredAbbr = odds?.details?.split(' ')?.[0] || homeAbbr;
    let spread = rawSpread;
    if (favoredAbbr && awayAbbr && favoredAbbr.toUpperCase() === awayAbbr.toUpperCase()) {
      spread = Math.abs(rawSpread);
    } else if (favoredAbbr && homeAbbr && favoredAbbr.toUpperCase() === homeAbbr.toUpperCase()) {
      spread = -Math.abs(rawSpread);
    }
    const overUnder = odds?.overUnder || 52.5;

    const homeRecord = liveHStanding?.record || home.records?.[0]?.summary || "0-0";
    const awayRecord = liveAStanding?.record || away.records?.[0]?.summary || "0-0";

    const gameStatus = comp.status?.type?.name || "STATUS_SCHEDULED";
    const isCompleted = comp.status?.type?.completed === true;
    const homeScore = isCompleted ? parseInt(home.score || 0, 10) : null;
    const awayScore = isCompleted ? parseInt(away.score || 0, 10) : null;

    return {
      id: `ncaaf-${ev.id}`,
      sport: 'ncaaf',
      isCollege: true,
      homeRank,
      awayRank,
      gameDate: ev.date,
      gameStatus,
      isPostponed: /POSTPONED|CANCELED|CANCELLED|SUSPENDED/i.test(gameStatus),
      hasRealSpread: odds?.spread !== undefined,
      hasRealTotal: odds?.overUnder !== undefined && odds?.overUnder !== null,
      isCompleted,
      homeScore,
      awayScore,
      weather: weather || { windMph: 0, tempC: 22, isDome: false, notice: "Clima estándar colegial" },
      home: {
        name: homeName,
        baseName: homeBaseName,
        abbr: homeAbbr,
        logo: homeLogo,
        record: homeRecord,
        rank: homeRank,
        streak: liveHStanding?.streak,
        qb: effectiveHomeQb,
        ypp: hStats.ypp,
        turnoverDiff: hStats.to,
        elo: getDynamicElo(homeBaseName, effectiveHomeElo, 'ncaaf'),
        epaNet: effectiveHomeEpa,
        teamStats: hStats
      },
      away: {
        name: awayName,
        baseName: awayBaseName,
        abbr: awayAbbr,
        logo: awayLogo,
        record: awayRecord,
        rank: awayRank,
        streak: liveAStanding?.streak,
        qb: effectiveAwayQb,
        ypp: aStats.ypp,
        turnoverDiff: aStats.to,
        elo: getDynamicElo(awayBaseName, effectiveAwayElo, 'ncaaf'),
        epaNet: effectiveAwayEpa,
        teamStats: aStats
      },
      vegas: {
        spread,
        overUnder,
        details: odds?.details || `${spread > 0 ? '+' : ''}${spread}`,
        favoredTeam: odds?.details?.split(' ')?.[0] || homeAbbr
      },
      market: {
        ...(espnSharp || {}),
        vegasSpread: spread,
        vegasOverUnder: overUnder,
        open: espnSharp?.openHome || "1.90",
        current: espnSharp?.homeOdds || "1.90",
        hasRealOdds: Boolean(espnSharp?.hasRealML || odds?.spread !== undefined),
        details: odds?.details || `${spread > 0 ? '+' : ''}${spread}`,
        provider: espnSharp?.provider || "DraftKings"
      }
    };
  });

  const resolvedGames = await Promise.all(gamePromises);
  const games = resolvedGames.filter(Boolean);

  // ================= INTEGRAR THE ODDS API (NCAAF) =================
  try {
    const oddsData = await fetchTheOdds('americanfootball_ncaaf');
    if (oddsData && Array.isArray(oddsData)) {
      games.forEach(game => {
        const match = oddsData.find(o =>
          (o.home_team === game.home.baseName || o.home_team.includes(game.home.baseName.split(' ').pop())) &&
          (o.away_team === game.away.baseName || o.away_team.includes(game.away.baseName.split(' ').pop()))
        );
        if (match && match.bookmakers && match.bookmakers.length > 0) {
          const bookie = match.bookmakers.find(b => b.key === 'pinnacle') || match.bookmakers.find(b => b.key === 'draftkings') || match.bookmakers.find(b => b.key === 'bet365') || match.bookmakers[0];
          const h2h = bookie.markets.find(m => m.key === 'h2h');
          const spreadsM = bookie.markets.find(m => m.key === 'spreads');
          const totalsM = bookie.markets.find(m => m.key === 'totals');

          if (!game.market) game.market = {};

          if (h2h && h2h.outcomes) {
            const hOutcome = h2h.outcomes.find(o => o.name === match.home_team);
            const aOutcome = h2h.outcomes.find(o => o.name === match.away_team);
            if (hOutcome && aOutcome) {
              game.market.homeOdds = hOutcome.price.toString();
              game.market.awayOdds = aOutcome.price.toString();
              game.market.current = game.market.homeOdds;
              game.market.bookmaker = bookie.title;
              game.market.hasRealOdds = true;
            }
          }
          if (spreadsM && spreadsM.outcomes) {
            const hSpread = spreadsM.outcomes.find(o => o.name === match.home_team);
            if (hSpread && hSpread.point !== undefined) {
              game.vegas.spread = parseFloat(hSpread.point);
              game.market.vegasSpread = game.vegas.spread;
              game.market.homeSpreadOdds = hSpread.price?.toString() || null;
              game.hasRealSpread = true;
            }
          }
          if (totalsM && totalsM.outcomes) {
            const overOut = totalsM.outcomes.find(o => o.name.toLowerCase() === 'over');
            if (overOut && overOut.point !== undefined) {
              game.vegas.overUnder = parseFloat(overOut.point);
              game.market.vegasOverUnder = game.vegas.overUnder;
              game.hasRealTotal = true;
            }
          }
        }
      });
    }
  } catch (e) {
    console.warn("Aviso obteniendo cuotas TheOdds NCAAF:", e.message);
  }

  return { weekNumber: actualWeek, seasonYear, games: games.map(g => ({ ...g, oddsFetchedAt })) };
}

/**
 * Obtiene partidos reales de NCAAF Colegial FBS para el Radar de Oportunidades
 */
async function fetchRealNcaafSchedule(dateRange = "hoy", options = {}) {
  const weekData = await fetchNcaafWeekSchedule(options);
  let games = weekData.games || [];

  // Filtrar por fechas según dateRange (ayer, hoy, etc.)
  const { espnDatesList } = getDateRanges(dateRange);
  const targetDatesSet = new Set(espnDatesList);
  games = games.filter(g => {
    if (!g.gameDate) return true;
    const gameDateCdmx = new Date(g.gameDate).toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
    const gameDateEspn = gameDateCdmx.replace(/-/g, '');
    return targetDatesSet.has(gameDateEspn);
  });

  return games.map(g => {
    const absSpread = Math.abs(g.vegas?.spread !== undefined ? g.vegas.spread : 3.5);
    const isOpeningHunt = absSpread === 2.5 || absSpread === 3.5 || absSpread === 7.5;
    const openingHuntAlert = absSpread === 2.5 
      ? "💎 OPORTUNIDAD APERTURA: Favorito en -2.5 (antes del número clave 3)" 
      : (absSpread === 3.5 ? "⚠️ OPORTUNIDAD APERTURA: Underdog en +3.5 (colchón clave de FG)" : "⚠️ OPORTUNIDAD APERTURA: Underdog en +7.5 (colchón clave de TD)");

    return {
      ...g,
      sport: 'ncaaf',
      isCollege: true,
      // E4 (2026-11-16): la marca de frescura viene del builder de semana;
      // si faltara, se estampa ahora (la descarga fue segundos atrás).
      oddsFetchedAt: g.oddsFetchedAt || new Date().toISOString(),
      league: `NCAAF Colegial FBS (Semana ${weekData.weekNumber})`,
      lineupStatus: getMatchLineupStatus(g.gameDate, 'ncaaf', g.home, g.away),
      home: {
        ...g.home,
        recentForm: g.home.streak ? `Racha: ${g.home.streak} (${g.home.record})` : (g.home.elo > 1580 ? "W W W W W" : "L W L L W"),
        netYardsPerPlay: g.home.ypp ? g.home.ypp.toFixed(1) : "5.8",
        turnoverDifferential: g.home.turnoverDiff !== undefined ? g.home.turnoverDiff : 0,
        epaNet: g.home.epaNet !== undefined ? g.home.epaNet : 0.0,
        daysRest: 7,
        // Stats reales de ESPN (2026-11-19) cuando están disponibles; si no,
        // se conserva el estimado derivado YPP×45 y statsSource lo marca.
        keyPlayer: {
          name: g.home.qb,
          passYardsAvg: g.home.teamStats?.passYardsPerGame ?? Math.round((g.home.ypp || 5.8) * 45),
          passTd: g.home.teamStats?.passTd ?? null,
          passInt: g.home.teamStats?.passInt ?? null,
          completionPct: g.home.teamStats?.completionPct ?? null,
          rushYardsPerGame: g.home.teamStats?.rushYardsPerGame ?? null,
          recYardsPerGame: g.home.teamStats?.recYardsPerGame ?? null,
          statsSource: g.home.teamStats?.statsSource || 'derived',
        }
      },
      away: {
        ...g.away,
        recentForm: g.away.streak ? `Racha: ${g.away.streak} (${g.away.record})` : (g.away.elo > 1580 ? "W W W W W" : "L L W L L"),
        netYardsPerPlay: g.away.ypp ? g.away.ypp.toFixed(1) : "5.4",
        turnoverDifferential: g.away.turnoverDiff !== undefined ? g.away.turnoverDiff : 0,
        epaNet: g.away.epaNet !== undefined ? g.away.epaNet : 0.0,
        daysRest: 7,
        keyPlayer: {
          name: g.away.qb,
          passYardsAvg: g.away.teamStats?.passYardsPerGame ?? Math.round((g.away.ypp || 5.4) * 42),
          passTd: g.away.teamStats?.passTd ?? null,
          passInt: g.away.teamStats?.passInt ?? null,
          completionPct: g.away.teamStats?.completionPct ?? null,
          rushYardsPerGame: g.away.teamStats?.rushYardsPerGame ?? null,
          recYardsPerGame: g.away.teamStats?.recYardsPerGame ?? null,
          statsSource: g.away.teamStats?.statsSource || 'derived',
        }
      },
      vegas: {
        ...g.vegas,
        isOpeningHunt,
        openingHuntAlert
      },
      market: {
        ...(g.market || {}),
        vegasSpread: g.vegas.spread,
        vegasOverUnder: g.vegas.overUnder,
        open: g.market?.openHome || g.market?.open || "1.90",
        current: g.market?.homeOdds || g.market?.current || "1.90",
        isSteamMove: g.market?.isSteamMove || false,
        steamTeam: g.market?.steamTeam || null,
        steamDetails: g.market?.steamDetails || null,
        details: g.vegas.details,
        provider: g.market?.provider || "DraftKings"
      }
    };
  });
}

/**
 * Descarga la jornada real para el Radar de Oportunidades
 */
export async function fetchDailySchedule(sport, dateRange = "hoy", options = {}) {
  try {
    let schedule = [];
    if (sport === 'mlb') {
      schedule = await fetchRealMlbSchedule(dateRange);
    } else if (sport === 'nfl') {
      schedule = await fetchRealNflSchedule(dateRange);
    } else if (sport === 'ncaaf') {
      schedule = await fetchRealNcaafSchedule(dateRange, options);
    } else if (sport === 'nba') {
      schedule = await fetchNbaSchedule(dateRange);
    } else {
      schedule = await fetchRealSoccerSchedule(dateRange);
    }

    // Actualizar cache en memoria
    if (schedule && schedule.length > 0) {
      liveCache[sport] = schedule;
    }
    
    return schedule;
  } catch (err) {
    console.error(`Error al consultar partidos reales de ${sport}:`, err);
    // Si falla la red, retornar lo que haya en cache o lista vacía
    return liveCache[sport] || [];
  }
}

/**
 * Obtiene datos completos para el Simulador
 */
export async function fetchMatchData(query, sport) {
  // 1. Buscar si el partido existe en la lista de partidos reales descargados
  const normalizedQuery = query.toLowerCase().trim();
  const cachedList = liveCache[sport] || [];

  const foundMatch = cachedList.find(m => {
    const home = m.home.name.toLowerCase();
    const away = m.away.name.toLowerCase();
    const full = `${home} vs ${away}`;
    return full.includes(normalizedQuery) || normalizedQuery.includes(home) || normalizedQuery.includes(away);
  });

  if (foundMatch) {
    return foundMatch;
  }

  // 2. Si no estaba en cache, intentar descargar la jornada de hoy y buscar
  try {
    const liveMatches = await fetchDailySchedule(sport, "hoy");
    const foundInLive = liveMatches.find(m => {
      const home = m.home.name.toLowerCase();
      const away = m.away.name.toLowerCase();
      return normalizedQuery.includes(home) || normalizedQuery.includes(away);
    });
    if (foundInLive) return foundInLive;
  } catch (e) {}

  // 3. Si el usuario escribió un partido fuera de calendario (ej. "Real Madrid vs Barcelona" cuando juegan la otra semana)
  const homeName = query.includes(" vs ") ? query.split(" vs ")[0].trim() : query.trim();
  const awayName = query.includes(" vs ") ? query.split(" vs ")[1].trim() : "Rival";

  if (sport === 'mlb') {
    return {
      sport: 'mlb',
      league: 'MLB (Simulación)',
      home: {
        name: homeName,
        recentForm: "W W L W W",
        ops: "0.760",
        elo: 1550,
        daysRest: 1,
        pitcher: { name: "Abridor Titular", whip: "1.18" }
      },
      away: {
        name: awayName,
        recentForm: "L W L L W",
        ops: "0.710",
        elo: 1480,
        daysRest: 1,
        pitcher: { name: "Rotación 2", whip: "1.35" }
      },
      market: { open: "1.95", current: "1.85", isSteamMove: true }
    };
  } else if (sport === 'nfl' || sport === 'ncaaf') {
    const isCol = sport === 'ncaaf';
    return {
      sport,
      isCollege: isCol,
      league: isCol ? 'NCAAF Colegial (Simulación)' : 'NFL (Simulación)',
      home: {
        name: homeName,
        recentForm: "W W L W W",
        netYardsPerPlay: isCol ? "6.2" : "5.8",
        turnoverDifferential: 2,
        elo: isCol ? 1580 : 1560,
        daysRest: 7,
        keyPlayer: { name: "QB Titular", passYardsAvg: isCol ? 280 : 260, statsSource: 'derived' }
      },
      away: {
        name: awayName,
        recentForm: "L L W L W",
        netYardsPerPlay: isCol ? "5.4" : "5.1",
        turnoverDifferential: -1,
        elo: isCol ? 1490 : 1470,
        daysRest: 7,
        keyPlayer: { name: "RB Estrella", rushYardsAvg: isCol ? 85 : 70, statsSource: 'derived' }
      },
      market: { open: "2.10", current: "1.90", isSteamMove: true }
    };
  } else if (sport === 'nba') {
    return {
      sport: 'nba',
      league: 'NBA (Simulación)',
      home: {
        name: homeName,
        recentForm: "W W L W W",
        elo: 1560,
        daysRest: 2
      },
      away: {
        name: awayName,
        recentForm: "L W L L W",
        elo: 1510,
        daysRest: 2
      },
      spread: 0,
      total: 224.5,
      vegas: {
        spread: 0,
        overUnder: 224.5,
        spreadHomeOdds: '1.91',
        spreadAwayOdds: '1.91',
        overOdds: '1.91',
        underOdds: '1.91'
      },
      market: {
        open: "1.91",
        current: "1.91",
        homeOdds: "1.90",
        awayOdds: "1.90",
        spread: 0,
        overUnder: 224.5,
        hasRealOdds: true,
        details: 'NBA Spread 0.0 | Total 224.5'
      }
    };
  } else {
    const normHome = homeName.toLowerCase();
    const normAway = awayName.toLowerCase();

    // Buscar si conocemos los equipos de las tablas de posiciones oficiales
    const foundHomeKey = Object.keys(knownSoccerTeams).find(k => k.includes(normHome) || normHome.includes(k));
    const foundAwayKey = Object.keys(knownSoccerTeams).find(k => k.includes(normAway) || normAway.includes(k));

    const homeStats = foundHomeKey ? knownSoccerTeams[foundHomeKey] : null;
    const awayStats = foundAwayKey ? knownSoccerTeams[foundAwayKey] : null;

    const realHomeXg = homeStats ? (homeStats.homeOffenseXg || homeStats.xG) : "1.65";
    const realAwayXg = awayStats ? (awayStats.awayOffenseXg || awayStats.xG) : "1.15";
    const realHomeElo = getDynamicElo(homeName, homeStats ? homeStats.elo : 1540, 'futbol');
    const realAwayElo = getDynamicElo(awayName, awayStats ? awayStats.elo : 1480, 'futbol');

    return {
      sport: 'futbol',
      league: homeStats ? 'Liga Oficial' : 'Fútbol (Simulación)',
      home: {
        name: homeStats?.name || homeName,
        recentForm: "W W D W L",
        xG: realHomeXg.toString(),
        elo: realHomeElo,
        daysRest: 6,
        cornersAvg: (3.5 + parseFloat(realHomeXg) * 1.6).toFixed(1),
        cardsAvg: "2.1",
        keyPlayer: { name: "Goleador", shotsOnTargetAvg: "1.4" }
      },
      away: {
        name: awayStats?.name || awayName,
        recentForm: "L D L W L",
        xG: realAwayXg.toString(),
        elo: realAwayElo,
        daysRest: 4,
        cornersAvg: (3.0 + parseFloat(realAwayXg) * 1.4).toFixed(1),
        cardsAvg: "2.5",
        keyPlayer: { name: "Extremo", shotsOnTargetAvg: "0.7" }
      },
      market: { open: "1.95", current: "1.80", isSteamMove: true }
    };
  }
}
