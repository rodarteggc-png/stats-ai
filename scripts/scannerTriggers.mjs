// scripts/scannerTriggers.mjs — Lógica pura del escáner de oportunidades v1.
// Sin I/O, sin red, sin tocar el motor: recibe el snapshot de una corrida
// (aprobadas/vetadas/crudas + mercados + Seguros) y el estado anterior, y
// devuelve los disparadores materiales T1–T7 del diseño
// (hidden_files/scanner-oportunidades-diseno-2026-12-06.md).
//
// Reglas duras (decisión de Tavo 2026-12-06):
// - El escáner AVISA, nunca aprueba ni veta nada. El despacho oficial sigue
//   siendo solo 9:30 / 15:30 (y 23:00 vie/sáb).
// - T3 (steam a favor) es CANDIDATA DE PIERNA, nunca aprobación. No hay RLM
//   verdadero: no existen splits público vs dinero en el sistema.
// - R3/R6/R7 en vigor (condicional por defecto; props solo se registran;
//   re-preciar profundidad). R1/R2/R4/R5 rechazadas.
// - Silencio = todo sigue igual. Máximo 1 mensaje por corrida.

export const SCANNER_VERSION = 1;
export const SCANNER_WINDOW_HOURS = 12;

// Umbrales de los disparadores (del diseño §5).
export const T3_STEAM_DROP_PCT = 5.0; // caída ML ≥5% hacia el lado del modelo
export const T3_REPEAT_DEEPEN_PP = 3.0; // re-aviso si el steam se profundiza ≥3 pp
export const T6_ODDS_MOVE_PCT = 10; // deriva de cuota ≥10% (relativo)
export const T6_EV_MOVE_PP = 5; // deriva de EV ≥5 pp
export const T7_LEG_MOVE_PCT = 5; // movimiento de pierna de boleto ≥5% (relativo)
export const MAX_TRIGGERS_PER_ALERT = 5;

// Motivos de veto que NO son candados: solo estos habilitan T3.
export const T3_ALLOWED_VETO_REASONS = ['ev_below_min', 'consensus_votes'];

// Movimiento de línea que habilita T3 por la vía de línea (totales/spreads).
export const T3_LINE_MOVE_PTS = 0.5; // línea movida ≥0.5 pts hacia el lado del modelo
export const T3_LINE_REPEAT_DEEPEN_PTS = 0.5; // re-aviso si se profundiza ≥0.5 pts más
// Piso de EV del motor (espejo de MIN_EV_PCT en scripts/alertEngine.js:46).
export const EV_FLOOR_PCT = 2.0;
// Pre-chequeo pre-inicio: ventana y anti-repetición.
export const PRECHECK_LOOKAHEAD_MIN = 45;
export const PRECHECK_MIN_SINCE_LAST_MIN = 25;
export const PRECHECK_EXPIRY_HOURS = 2; // kickoff+2h sin resolver → 'expired'
// Motivo canónico de "Seguro fuera de rango": lo usan el pre-chequeo (T5) y
// el escáner horario (T5-riesgo) para que el registro compartido de cambios
// reportados reconozca el mismo cambio en ambos trabajos (dedup GAP 1+3).
export const PRECHECK_T5_OUT_OF_RANGE_REASON = 'salió de la lista de Seguros (cuota fuera de 1.13–1.50 o cal bajo 55%)';
// Rango Seguro (espejo de api/_lib/safePicks.js: SAFE_MIN_CAL_PROB/ODDS).
export const SAFE_MIN_CAL_PROB = 55;
export const SAFE_MIN_ODDS = 1.13;
export const SAFE_MAX_ODDS = 1.5;

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  // El motor entrega prob/rawProb como texto con '%' ("54.1%"): Number()
  // directo da NaN y el snapshot las perdía (todas en null). Se quita un
  // '%' final antes de convertir; el resto del comportamiento no cambia.
  const s = typeof v === 'string' ? v.trim().replace(/%$/, '') : v;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

const hasWord = (s, w) => new RegExp(`(^|[^a-z])${w}([^a-z]|$)`, 'i').test(String(s || ''));

// Número para texto legible (1 decimal; '?' si falta).
const fmt1 = (v) => (v === null || v === undefined ? '?' : (Math.round(Number(v) * 10) / 10).toString());

// Probabilidad para texto: "54.1%" o "54.1% (cruda 63.5%)".
// "no disponible" si falta: nunca se inventa ni se muestra "?%".
const probText = (prob, rawProb) => {
  const p = num(prob);
  if (p === null || p === undefined) return 'no disponible';
  const r = num(rawProb);
  const base = `${Math.round(p * 10) / 10}%`;
  return (r !== null && r !== undefined && r !== p) ? `${base} (cruda ${Math.round(r * 10) / 10}%)` : base;
};

// Inicio en hora CDMX ("07/12, 19:00"); null si no hay fecha válida.
const fmtKickoff = (iso) => {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString('es-MX', { timeZone: 'America/Mexico_City', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
};

// Clave estable de una oportunidad entre corridas: partido + tipo + pick.
export function oppKey(o) {
  return `${o?.game || '?'}||${o?.type || '?'}||${o?.pick || '?'}`;
}

// Clave estable de un Seguro: partido + equipo.
export function seguroKey(p) {
  return `${p?.game || '?'}||${p?.team || '?'}`;
}

// Clave estable de una pierna de boleto activo.
export function legKey(leg) {
  return `${leg?.game || '?'}||${leg?.team || '?'}||${leg?.pick || '?'}`;
}

// Lado del modelo para un pick: 'home' | 'away' | null.
// Misma lógica que src/utils/rlmDetector.js: los totales no tienen lado de
// equipo; el lado se deduce del nombre del equipo en el pick.
export function pickSide(pick, type, homeName, awayName) {
  const pType = String(type || '').toUpperCase();
  const pStr = String(pick || '').toLowerCase();
  const isTotals =
    hasWord(pType, 'OVER') || hasWord(pType, 'UNDER') ||
    pType.includes('AMBOS ANOTAN') || pType.includes('BTTS') ||
    hasWord(pStr, 'over') || hasWord(pStr, 'under');
  if (isTotals) return null;
  const h = String(homeName || '').toLowerCase();
  const a = String(awayName || '').toLowerCase();
  if (h && pStr.includes(h)) return 'home';
  if (a && pStr.includes(a)) return 'away';
  if (pStr.includes('(1x)') || pType.includes('LOCAL')) return 'home';
  if (pStr.includes('(x2)') || pType.includes('VISITANTE')) return 'away';
  return null;
}

// Dirección de un pick de totales: 'over' | 'under' | null.
// Los totales no tienen lado de equipo (pickSide devuelve null), pero sí
// tienen dirección: la línea del total sube (OVER) o baja (UNDER).
export function totalDirection(pick, type) {
  const s = `${type || ''} ${pick || ''}`.toUpperCase();
  if (hasWord(s, 'OVER') || s.includes('MÁS DE') || s.includes('MAS DE')) return 'over';
  if (hasWord(s, 'UNDER') || s.includes('MENOS DE')) return 'under';
  return null;
}

// ¿El pick es spread/total? Espejo de la regla del motor
// (scripts/alertEngine.js:1934, classifyOpportunity): se decide por el
// texto del pick, no por el tipo. Sirve para el piso de prob y para saber
// si un pick con lado de equipo es un spread (y no un ML).
export function isSpreadOrTotalPick(pick) {
  const pickStr = String(pick || '').toLowerCase();
  return pickStr.includes('cubre') || pickStr.includes('hándicap') || pickStr.includes('handicap') ||
    pickStr.includes('over') || pickStr.includes('under') || /[+-]\d+/.test(pickStr);
}

// Piso de probabilidad del pick (espejo de scripts/alertEngine.js:1937-1943):
// spread/total 53%; ML/1X2 54% (58% si la cuota es ≤1.70). Solo lectura:
// no cambia el piso del motor, solo lo usa el pre-chequeo para comparar.
export function probFloorFor(opp) {
  if (isSpreadOrTotalPick(opp?.pick)) return 53;
  const odds = num(opp?.odds);
  return (odds !== null && odds <= 1.70) ? 58 : 54;
}

// Divide "Local vs Visitante" en [local, visitante].
export function splitGame(game) {
  const parts = String(game || '').split(' vs ');
  if (parts.length >= 2) return [parts[0].trim(), parts.slice(1).join(' vs ').trim()];
  return [null, null];
}

// ¿Hay steam hacia el lado `side` en este mercado?
// - isSteamMove (caída ≥4.5% vs apertura) con steamTeam = el lado, o
// - caída ML del lado ≥5.0%.
// Devuelve { drop, steam } o null.
export function steamTowardSide(market, side, homeName, awayName) {
  if (!market || !side) return null;
  const drop = side === 'home' ? num(market.homeDropPct) : num(market.awayDropPct);
  const sideName = String(side === 'home' ? homeName : awayName || '').toLowerCase();
  const steamTeam = String(market.steamTeam || '').toLowerCase();
  const steamToward = market.isSteamMove === true && !!sideName && steamTeam.includes(sideName);
  if (steamToward || (drop !== null && drop >= T3_STEAM_DROP_PCT)) {
    return { drop: drop ?? 0, steam: steamToward };
  }
  return null;
}

// ¿Había steam hacia el lado en el snapshot anterior?
export function hadSteamTowardSide(prevMarket, side, homeName, awayName) {
  if (!prevMarket || !side) return false;
  const drop = side === 'home' ? num(prevMarket.homeDropPct) : num(prevMarket.awayDropPct);
  const sideName = String(side === 'home' ? homeName : awayName || '').toLowerCase();
  const steamTeam = String(prevMarket.steamTeam || '').toLowerCase();
  const steamToward = prevMarket.isSteamMove === true && !!sideName && steamTeam.includes(sideName);
  return steamToward || (drop !== null && drop >= T3_STEAM_DROP_PCT);
}

// Referencia de línea (primera observada por componente) para un partido.
// Es el baseline de T3 cuando el mercado no trae apertura: la NBA no
// publica open en ESPN (nbaService.js solo trae spread/total actuales),
// así que sin esta referencia las líneas NBA nunca podrían moverse.
export function lineRefFromMarket(market) {
  if (!market) return null;
  const total = num(market.totalLine ?? market.totalClose);
  const spread = num(market.spreadLine ?? market.spreadHomeClose);
  if (total === null && spread === null) return null;
  return { total, spread };
}

// Movimiento de línea hacia el lado del modelo, en puntos, o null si no
// hay línea actual o baseline para medirlo.
// kind 'total': dirOrSide 'over'|'under'. kind 'spread': 'home'|'away'.
// Semántica verificada en src/services/sportsApi.js (buildMarket):
// - totalDelta = totalClose - totalOpen: >0 la línea SUBIÓ (a favor del
//   OVER), <0 BAJÓ (a favor del UNDER).
// - spreadDeltaHome = spreadHomeClose - spreadHomeOpen, línea del local:
//   <0 se movió a favor del LOCAL (ej. -1.5 -> -3.5), >0 a favor del
//   VISITANTE (ej. -1.5 -> +1.5). Confirmado también en
//   src/utils/rlmDetector.js:127-128.
// Baseline: la apertura cuando existe; si no hay apertura, la primera
// línea observada (lineRef, guardada en el estado por evaluateTriggers).
// OJO: totalDelta/spreadDeltaHome valen 0 cuando falta open o close, así
// que la validez se juzga por open/línea (no por delta != 0).
export function lineMoveTowardSide(market, lineRef, kind, dirOrSide) {
  if (!market || !kind || !dirOrSide) return null;
  let currentLine = null;
  let openLine = null;
  if (kind === 'total') {
    currentLine = num(market.totalLine ?? market.totalClose);
    openLine = num(market.totalOpen);
  } else if (kind === 'spread') {
    currentLine = num(market.spreadLine ?? market.spreadHomeClose);
    openLine = num(market.spreadHomeOpen);
  } else return null;
  if (currentLine === null) return null;
  const refLine = openLine !== null ? openLine : (kind === 'total' ? num(lineRef?.total) : num(lineRef?.spread));
  if (refLine === null || refLine === undefined) return null;
  let movePts;
  if (kind === 'total') movePts = dirOrSide === 'over' ? currentLine - refLine : refLine - currentLine;
  else movePts = dirOrSide === 'home' ? refLine - currentLine : currentLine - refLine;
  return { movePts, currentLine, baselineLine: refLine, usedOpen: openLine !== null };
}

// Construye el snapshot de una corrida del motor (solo lectura).
// approvedOpps / vetoedOpps / rawOpportunities: salida de
// buildOpportunitiesAndTopSlate. matches: partidos en ventana (con .market).
// seguros: { picks } de getSafePicks().
export function snapshotFromRun({ approvedOpps = [], vetoedOpps = [], rawOpportunities = [], matches = [], seguros = [], runAt = new Date().toISOString(), windowHours = SCANNER_WINDOW_HOURS } = {}) {
  const approvedKeys = new Set(approvedOpps.map(oppKey));
  const vetoedByKey = new Map(vetoedOpps.map((v) => [oppKey(v), v]));

  const gameToMatch = new Map();
  for (const m of matches) {
    const game = `${m?.home?.name || '?'} vs ${m?.away?.name || '?'}`;
    if (!gameToMatch.has(game)) gameToMatch.set(game, m);
  }

  const opps = {};
  const seen = new Set();
  const addOpp = (o, status, vetoReason, vetoDetail) => {
    const key = oppKey(o);
    if (seen.has(key)) return;
    seen.add(key);
    const match = gameToMatch.get(o.game);
    opps[key] = {
      game: o.game,
      type: o.type,
      pick: o.pick,
      sport: o.sport || '',
      league: o.league || '',
      status,
      vetoReason: vetoReason || null,
      vetoDetail: vetoDetail || null,
      odds: num(o.odds),
      prob: num(o.prob),
      rawProb: num(o.rawProb),
      ev: num(o.evPct ?? o.ev),
      oddsSource: o.oddsSource || null,
      kickoff: match?.gameDate || o.gameDate || null,
    };
  };
  for (const o of rawOpportunities) {
    if (approvedKeys.has(oppKey(o))) addOpp(o, 'approved', null, null);
    else if (vetoedByKey.has(oppKey(o))) {
      const v = vetoedByKey.get(oppKey(o));
      addOpp(o, 'vetoed', v.vetoReason, v.vetoDetail);
    } else addOpp(o, 'raw', null, null);
  }
  // Por si alguna aprobada/vetada no estuviera en raw (no debería pasar).
  for (const o of approvedOpps) if (!seen.has(oppKey(o))) addOpp(o, 'approved', null, null);
  for (const v of vetoedOpps) if (!seen.has(oppKey(v))) addOpp(v, 'vetoed', v.vetoReason, v.vetoDetail);

  const markets = {};
  for (const m of matches) {
    const game = `${m?.home?.name || '?'} vs ${m?.away?.name || '?'}`;
    const mk = m?.market || {};
    const homeOdds = num(mk.homeOdds);
    const awayOdds = num(mk.awayOdds);
    markets[game] = {
      game,
      kickoff: m?.gameDate || null,
      hasMarket: Boolean(mk && (mk.hasRealOdds === true || homeOdds !== null || awayOdds !== null)),
      homeOdds,
      awayOdds,
      openHome: num(mk.openHome),
      openAway: num(mk.openAway),
      homeDropPct: num(mk.homeDropPct),
      awayDropPct: num(mk.awayDropPct),
      homeRisePct: num(mk.homeRisePct),
      awayRisePct: num(mk.awayRisePct),
      isSteamMove: mk.isSteamMove === true,
      steamTeam: mk.steamTeam || null,
      steamDropPct: num(mk.steamDropPct),
      // Movimiento de línea (T3 totales/spreads). Campos verificados en
      // src/services/sportsApi.js (buildMarket): spreadDeltaHome y
      // totalDelta son close-open; los opens/closes se guardan para juzgar
      // validez (el delta vale 0 cuando falta open o close). La NBA no
      // trae opens ni deltas: trae la línea actual en spread/overUnder
      // (nbaService.js), que se captura como spreadLine/totalLine.
      spreadHomeOpen: num(mk.spreadHomeOpen),
      spreadHomeClose: num(mk.spreadHomeClose),
      spreadDeltaHome: num(mk.spreadDeltaHome),
      totalOpen: num(mk.totalOpen),
      totalClose: num(mk.totalClose),
      totalDelta: num(mk.totalDelta),
      spreadLine: num(mk.spread ?? mk.spreadHomeClose),
      totalLine: num(mk.overUnder ?? mk.totalClose),
    };
  }

  const segurosMap = {};
  for (const p of seguros) {
    segurosMap[seguroKey(p)] = {
      game: p.game,
      team: p.team,
      side: p.side || null,
      odds: num(p.odds),
      calProb: num(p.calProb),
      evCalPct: num(p.evCalPct),
      gameDate: p.gameDate || null,
      league: p.league || '',
    };
  }

  return {
    version: SCANNER_VERSION,
    runAt,
    windowHours,
    matchesInWindow: matches.length,
    rawCount: rawOpportunities.length,
    approvedCount: approvedOpps.length,
    vetoedCount: vetoedOpps.length,
    segurosCount: seguros.length,
    opps,
    markets,
    seguros: segurosMap,
  };
}

// ---- Registro de picks alertadas (WORK 1) y pre-chequeo (WORK 2) ----

// Marca como 'expired' las entradas alertadas cuyo kickoff+2h ya pasó sin
// resolución (honesto: nunca se supo si se jugó). Puro: no muta la entrada.
export function expireAlertedPicks(alertedPicks, nowMs) {
  const out = {};
  const expiredKeys = [];
  for (const [key, e] of Object.entries(alertedPicks || {})) {
    const kickoff = Date.parse(e?.kickoff || '');
    if (e?.status === 'alerted' && Number.isFinite(kickoff) &&
      kickoff + PRECHECK_EXPIRY_HOURS * 3600 * 1000 <= nowMs) {
      out[key] = { ...e, status: 'expired' };
      expiredKeys.push(key);
    } else {
      out[key] = e;
    }
  }
  return { alertedPicks: out, expiredKeys };
}

// Crea o actualiza una entrada alertada. Re-disparo de la misma clave:
// actualiza lastAlertedAt/alertCount y refresca el snapshot, sin duplicar;
// es un ciclo de alerta nuevo, así que preCheckedAt vuelve a null.
export function upsertAlertedPick(registry, entry, nowIso) {
  const prev = registry?.[entry.key];
  if (!prev || prev.status !== 'alerted') {
    registry[entry.key] = {
      ...entry,
      firstAlertedAt: nowIso, lastAlertedAt: nowIso, alertCount: 1,
      status: 'alerted', preCheckedAt: null, resolvedAt: null, ledgerId: null,
      reportedChange: null,
    };
  } else {
    registry[entry.key] = {
      ...prev, ...entry,
      lastAlertedAt: nowIso, alertCount: (prev.alertCount || 1) + 1,
      preCheckedAt: null,
      // Ciclo de alerta nuevo: el cambio reportado antes queda obsoleto y
      // se limpia, para que el pre-chequeo o el escáner puedan volver a
      // reportar ese cambio si reaparece (dedup GAP 1+3).
      reportedChange: null,
    };
  }
  return registry[entry.key];
}

// Picks alertadas a re-chequear antes del inicio: estado 'alerted', inicio
// en (0, lookaheadMin] minutos, y sin pre-chequeo en los últimos
// minSinceLastCheckMin minutos (un pick se chequea como mucho dos veces,
// típicamente una ~30 min antes del inicio).
export function selectPrecheckCandidates(alertedPicks, nowMs, { lookaheadMin = PRECHECK_LOOKAHEAD_MIN, minSinceLastCheckMin = PRECHECK_MIN_SINCE_LAST_MIN } = {}) {
  const selected = [];
  for (const e of Object.values(alertedPicks || {})) {
    if (e?.status !== 'alerted') continue;
    const kickoff = Date.parse(e?.kickoff || '');
    if (!Number.isFinite(kickoff)) continue;
    const diffMs = kickoff - nowMs;
    if (diffMs <= 0 || diffMs > lookaheadMin * 60 * 1000) continue;
    if (e.preCheckedAt) {
      const last = Date.parse(e.preCheckedAt);
      if (Number.isFinite(last) && nowMs - last <= minSinceLastCheckMin * 60 * 1000) continue;
    }
    selected.push(e);
  }
  selected.sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff));
  return selected;
}

// Re-evalúa UNA pick alertada contra el snapshot actual del motor.
// Devuelve { checked, stands, reasons, current, ... }: checked=false cuando
// no hay datos para evaluar (la oportunidad ya no aparece en la corrida);
// stands=true cuando nada cambió de forma material. Solo avisa (el runner
// decide el mensaje); nunca aprueba, veta ni escribe ledger.
export function evaluatePrecheckEntry(entry, curr, { nowMs = Date.now() } = {}) {
  const base = {
    key: entry.key, triggerId: entry.triggerId, game: entry.game,
    pick: entry.pick, type: entry.type,
    alerted: { odds: entry.odds, prob: entry.prob, ev: entry.ev, kickoff: entry.kickoff },
  };
  if (entry.triggerId === 'T5') {
    const s = curr?.seguros?.[entry.key];
    if (!s) {
      const kickoff = Date.parse(entry.kickoff || '');
      if (Number.isFinite(kickoff) && kickoff <= nowMs) {
        return { ...base, checked: false, stands: null, reasons: ['partido ya iniciado: sin re-chequeo'], current: null };
      }
      return {
        ...base, checked: true, stands: false,
        reasons: [PRECHECK_T5_OUT_OF_RANGE_REASON],
        current: null,
        id: 'PRECHECK', title: 'Seguro fuera de rango antes del inicio',
        detail: `${entry.pick} (${entry.game}) estaba alertado como Seguro @${entry.odds ?? '?'} (cal ${probText(entry.prob)}) y ya no está en Seguros.`,
        action: 'No jugarlo como Seguro.',
      };
    }
    const reasons = [];
    if (num(s.odds) !== null && (s.odds < SAFE_MIN_ODDS || s.odds > SAFE_MAX_ODDS)) {
      reasons.push(`cuota ${entry.odds ?? '?'} → ${s.odds} (fuera de 1.13–1.50)`);
    }
    if (num(s.calProb) !== null && s.calProb < SAFE_MIN_CAL_PROB) {
      reasons.push(`cal ${probText(entry.prob)} → ${probText(s.calProb)} (bajo 55%)`);
    }
    const stands = reasons.length === 0;
    return {
      ...base, checked: true, stands, reasons,
      current: { odds: s.odds, prob: s.calProb, ev: s.evCalPct },
      ...(stands ? {} : {
        id: 'PRECHECK', title: 'Seguro fuera de rango antes del inicio',
        detail: `${entry.pick} (${entry.game}): ${reasons.join('; ')}.`,
        action: 'No jugarlo como Seguro.',
      }),
    };
  }
  // T1 (pick aprobado).
  const o = curr?.opps?.[entry.key];
  if (!o) {
    return { ...base, checked: false, stands: null, reasons: ['sin datos: la oportunidad ya no aparece en la corrida del motor'], current: null };
  }
  const reasons = [];
  if (o.status === 'vetoed') {
    reasons.push(`vetado ahora: ${o.vetoReason || '?'}${o.vetoDetail ? ` — ${o.vetoDetail}` : ''}`);
  }
  const ev = num(o.ev);
  if (ev !== null && ev < EV_FLOOR_PCT) {
    reasons.push(`EV ${fmt1(entry.ev)}% → ${fmt1(ev)}% (bajo el piso de 2%)`);
  }
  const prob = num(o.prob);
  const floor = probFloorFor(o);
  if (prob !== null && prob < floor) {
    reasons.push(`prob cal ${probText(entry.prob, entry.rawProb)} → ${probText(prob, o.rawProb)} (bajo su piso de ${floor}%)`);
  }
  const odds = num(o.odds);
  const alertedOdds = num(entry.odds);
  if (odds !== null && alertedOdds !== null && alertedOdds > 0) {
    const move = Math.abs(odds - alertedOdds) / alertedOdds * 100;
    if (move >= T6_ODDS_MOVE_PCT) reasons.push(`cuota @${alertedOdds} → @${odds} (${move.toFixed(1)}%)`);
  }
  const stands = reasons.length === 0;
  return {
    ...base, checked: true, stands, reasons,
    current: { odds: o.odds, prob: o.prob, rawProb: o.rawProb, ev: o.ev, status: o.status, kickoff: o.kickoff },
    ...(stands ? {} : {
      id: 'PRECHECK', title: 'Cambio material antes del inicio',
      detail: `${entry.pick} (${entry.game}) @${entry.odds ?? '?'}: ${reasons.join('; ')}.`,
      action: 'Revisar antes de jugar: el pick cambió desde el aviso.',
    }),
  };
}

// Formatea el re-chequeo como UN solo mensaje (máx 1 por corrida), con
// cabecera distinta del escáner. Solo se llama si hay cambios materiales.
export function formatPrecheckAlert(results, nowMs = Date.now()) {
  const now = new Date(nowMs).toLocaleString('es-MX', {
    timeZone: 'America/Mexico_City', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', hourCycle: 'h23',
  });
  const changed = results.filter((r) => r.checked && !r.stands);
  const stood = results.filter((r) => r.checked && r.stands).length;
  const lines = [`⏰ RE-CHEQUEO PRE-INICIO — ${now} CDMX`];
  for (const r of changed) {
    lines.push('');
    lines.push(`[${r.triggerId}] ${r.title}`);
    lines.push(`${r.detail}`);
    if (r.action) lines.push(`→ ${r.action}`);
  }
  lines.push('');
  lines.push(`_Re-chequeadas ${results.filter((r) => r.checked).length} pick(s) alertadas; ${stood} siguen firmes._`);
  return lines.join('\n');
}

// ---- Registro compartido de cambios reportados (dedup GAP 1+3) ----

// Firma canónica de un cambio material: identifica el mismo cambio (misma
// pick, mismo motivo) en corridas y trabajos distintos. Las reasons llevan
// los valores actuales (veto, EV, cuota), así que un cambio genuinamente
// nuevo (otro veto, otra caída) da otra firma y sí alerta. La firma se
// guarda POR pick (en su entrada alertada), así que la identidad de la
// pick es implícita y no forma parte de la firma.
export function precheckChangeSignature(result) {
  if (!result || !Array.isArray(result.reasons) || result.reasons.length === 0) return null;
  return `${result.triggerId || '?'}|${result.reasons.join(' | ')}`;
}

// Aplica el registro de cambios reportados a un registro de picks alertadas,
// a partir de los resultados de un pre-chequeo. Puro (sin I/O). Devuelve el
// registro actualizado, los cambios NUEVOS (los únicos que deben alertar) y
// los suprimidos (mismo cambio ya reportado y sin resolver). Si la pick
// vuelve a estar firme, se borra el registro para que una futura reaparición
// del cambio vuelva a alertar. Sin datos no se toca nada (se reintentará).
export function applyReportedPrecheckChanges(registry, results, nowIso) {
  const next = { ...(registry || {}) };
  const newChanges = [];
  const suppressed = [];
  for (const r of results || []) {
    if (!r?.checked) continue;
    const entry = next[r.key];
    if (!entry) continue;
    if (r.stands) {
      if (entry.reportedChange) {
        const cleared = { ...entry };
        delete cleared.reportedChange;
        next[r.key] = cleared;
      }
      continue;
    }
    const sig = precheckChangeSignature(r);
    if (!sig) continue;
    if (entry.reportedChange?.signature === sig) {
      suppressed.push({ key: r.key, signature: sig, reportedAt: entry.reportedChange.reportedAt, source: entry.reportedChange.source || null });
      continue;
    }
    next[r.key] = { ...entry, reportedChange: { signature: sig, reportedAt: nowIso, source: 'precheck' } };
    newChanges.push(r);
  }
  return { alertedPicks: next, newChanges, suppressed };
}

// ---- Seguimiento de fallos (WORK 4) ----

// Suma una falla al registro del día (fecha CDMX YYYY-MM-DD). Puro: el
// runner pasa la fecha; un día nuevo reinicia el conteo a 1 por comparación
// de fecha (el conteo nunca se resetea a mitad de día en corridas ok).
export function bumpFailures(prevFailures, { date, error, at }) {
  const sameDay = prevFailures?.date === date;
  const failures = {
    date,
    count: sameDay ? (prevFailures.count || 0) + 1 : 1,
    lastError: error || null,
    lastAt: at || new Date().toISOString(),
  };
  return { failures, isFirstFailureToday: failures.count === 1 };
}

export function countUnresolvedAlerted(alertedPicks) {
  return Object.values(alertedPicks || {}).filter((e) => e?.status === 'alerted').length;
}

// Marca una pick alertada como jugada o no jugada (helper scanner-played).
// Nunca inventa un ledgerId: solo se guarda si se pasa uno. Lanza si la
// clave no existe en el registro.
export function markAlertedPickResolved(alertedPicks, key, { played, ledgerId = null, note = null, now = new Date().toISOString() } = {}) {
  const prev = alertedPicks?.[key];
  if (!prev) throw new Error(`sin entrada alertada con clave: ${key}`);
  const next = { ...alertedPicks };
  next[key] = {
    ...prev,
    status: played ? 'played' : 'not-played',
    resolvedAt: now,
    ...(ledgerId ? { ledgerId } : {}),
    ...(note ? { resolutionNote: note } : {}),
  };
  return { alertedPicks: next, entry: next[key] };
}

// Lista legible del registro: solo sin resolver, o todas con --list-all.
export function formatAlertedList(alertedPicks, { all = false } = {}) {
  const entries = Object.values(alertedPicks || {}).filter((e) => all || e?.status === 'alerted');
  entries.sort((a, b) => (Date.parse(a.kickoff || '') || 0) - (Date.parse(b.kickoff || '') || 0));
  if (entries.length === 0) return all ? 'Sin picks alertadas registradas.' : 'Sin picks alertadas sin resolver.';
  return entries.map((e) => {
    const ko = fmtKickoff(e.kickoff) ?? 'sin inicio';
    const first = fmtKickoff(e.firstAlertedAt) ?? '?';
    const extra = e.status === 'played' && e.ledgerId ? ` | ledger: ${e.ledgerId}` : '';
    const res = e.status !== 'alerted' && e.resolvedAt ? ` | resuelto: ${e.resolvedAt.slice(0, 10)}` : '';
    return `• ${e.game} — ${e.pick} @${e.odds ?? '?'} | ${e.triggerId} | inicio ${ko} | alertado ${first} (x${e.alertCount || 1}) | ${e.status}${extra}${res}`;
  }).join('\n');
}

// Evalúa los disparadores T1–T7 entre el estado anterior y el snapshot actual.
// prev: snapshot anterior (o null en la primera corrida: baseline, sin alertas).
// curr: snapshot actual (de snapshotFromRun).
// opts.activeTicket: { name, legs: [{ game, team, pick, odds }] } | null.
// Devuelve { triggers, nextState, meta }.
export function evaluateTriggers(prev, curr, opts = {}) {
  const triggers = [];
  const meta = { evaluated: { opps: 0, markets: 0, seguros: 0 }, skippedT7: null, counts: {} };
  const activeTicket = opts.activeTicket || prev?.activeTicket || null;
  const now = Date.parse(opts.now || curr.runAt || new Date().toISOString());

  // Estado siguiente: parte del snapshot actual y arrastra el bookkeeping
  // de alertas de las claves que siguen presentes. Las picks alertadas se
  // arrastran con expiración (kickoff+2h sin resolver → 'expired') y los
  // fallos del día se arrastran sin tocar (una corrida ok no los resetea).
  const expired = expireAlertedPicks(prev?.alertedPicks || {}, now);
  const nextState = {
    ...curr,
    opps: {},
    markets: curr.markets,
    seguros: curr.seguros,
    t7legs: {},
    alertedPicks: expired.alertedPicks,
    activeTicket: activeTicket || null,
    runs: (prev?.runs || 0) + 1,
  };
  if (prev?.failures) nextState.failures = { ...prev.failures };
  for (const [key, o] of Object.entries(curr.opps)) {
    const p = prev?.opps?.[key];
    nextState.opps[key] = { ...o };
    if (p?.t6) nextState.opps[key].t6 = { ...p.t6 };
    if (p?.t3) nextState.opps[key].t3 = { ...p.t3 };
    if (p?.t3line) nextState.opps[key].t3line = { ...p.t3line };
    // Referencia de línea (primera observada por componente): baseline de
    // T3 cuando el mercado no trae apertura (NBA). Se rellena lo que falte,
    // nunca se sobrescribe lo ya observado.
    const carried = p?.lineRef ? { ...p.lineRef } : {};
    const fresh = lineRefFromMarket(curr.markets[o.game]);
    if (fresh) {
      if (carried.total === null || carried.total === undefined) carried.total = fresh.total ?? carried.total ?? null;
      if (carried.spread === null || carried.spread === undefined) carried.spread = fresh.spread ?? carried.spread ?? null;
    }
    if (carried.total !== undefined || carried.spread !== undefined) {
      nextState.opps[key].lineRef = { total: carried.total ?? null, spread: carried.spread ?? null };
    }
  }

  if (!prev) {
    return { triggers, nextState, meta: { ...meta, baseline: true } };
  }

  const push = (t) => {
    triggers.push(t);
    meta.counts[t.id] = (meta.counts[t.id] || 0) + 1;
  };

  // ---- T1: nuevo pick aprobado (vetado→aprobado, crudo→aprobado, o nuevo) ----
  // ---- T2: pick aprobado en peligro (aprobado→vetado) ----
  // ---- T6: deriva de precio en pick vigente (aprobado→aprobado) ----
  for (const [key, o] of Object.entries(curr.opps)) {
    const p = prev.opps?.[key];
    meta.evaluated.opps += 1;
    if (o.status === 'approved' && (!p || p.status !== 'approved')) {
      push({
        id: 'T1', oppKey: key, game: o.game, pick: o.pick, type: o.type,
        title: 'Nuevo pick aprobado',
        detail: `${o.game} — ${o.type}: ${o.pick} @${o.odds ?? '?'} | cal ${probText(o.prob, o.rawProb)} | EV ${fmt1(o.ev)}% | inicio ${fmtKickoff(o.kickoff) ?? 'no disponible'}${p?.status === 'vetoed' ? ` (antes vetado: ${p.vetoReason || '?'})` : ' (nuevo en ventana)'}`,
        action: 'Revisar y, si se juega, confirmar como siempre.',
        value: { odds: o.odds, prob: o.prob, rawProb: o.rawProb, ev: o.ev, kickoff: o.kickoff },
      });
      nextState.opps[key].t6 = { odds: o.odds, ev: o.ev };
    } else if (o.status === 'vetoed' && p?.status === 'approved') {
      push({
        id: 'T2', oppKey: key, game: o.game, pick: o.pick, type: o.type,
        title: 'Pick aprobado en peligro',
        detail: `Estaba aprobado @${p.odds ?? '?'} (cal ${probText(p.prob, p.rawProb)}, EV ${fmt1(p.ev)}%) y ahora está vetado: ${o.vetoReason || '?'}${o.vetoDetail ? ` — ${o.vetoDetail}` : ''}`,
        action: 'NO jugarlo en estos términos; esperar al siguiente turno.',
        value: { vetoReason: o.vetoReason },
      });
    } else if (o.status === 'approved' && p?.status === 'approved') {
      const base = p.t6 || { odds: p.odds, ev: p.ev };
      const oddsMove = base.odds && o.odds ? Math.abs(o.odds - base.odds) / base.odds * 100 : 0;
      const evMove = base.ev !== null && base.ev !== undefined && o.ev !== null && o.ev !== undefined
        ? Math.abs(o.ev - base.ev) : 0;
      if (oddsMove >= T6_ODDS_MOVE_PCT || evMove >= T6_EV_MOVE_PP) {
        push({
          id: 'T6', oppKey: key, game: o.game, pick: o.pick, type: o.type,
          title: 'Deriva de precio en pick vigente',
          detail: `${o.pick} @${base.odds ?? '?'} → @${o.odds ?? '?'} (${oddsMove.toFixed(1)}%) | EV ${fmt1(base.ev)}% → ${fmt1(o.ev)}% (${evMove.toFixed(1)} pp)`,
          action: oddsMove >= T6_ODDS_MOVE_PCT ? 'Revisar antes de jugar: el precio se movió mucho.' : 'Revisar: el EV se movió mucho.',
          value: { odds: o.odds, ev: o.ev, oddsMove, evMove },
        });
        nextState.opps[key].t6 = { odds: o.odds, ev: o.ev };
      } else {
        // Sin disparo: el baseline se conserva para que la deriva ACUMULE
        // entre corridas (6% + 6% dispara aunque ningún salto pase 10%).
        nextState.opps[key].t6 = { ...base };
      }
    }
  }

  // ---- T3: steam a favor del modelo (candidata de pierna, NUNCA aprobación) ----
  // Dos vías (máx 1 aviso por oportunidad y corrida):
  // (a) Vía ML (existente, intacta): caída de cuota / steam hacia el lado
  //     del equipo. Los totales no tienen lado, así que nunca disparaban
  //     por aquí (pickSide null) — esa era la causa 1 de que T3 no
  //     disparara nunca en vivo.
  // (b) Vía línea (nueva): el total o el spread se mueve ≥0.5 pts hacia el
  //     lado del modelo. Ver lineMoveTowardSide para la semántica de
  //     dirección (totalDelta / spreadDeltaHome, o línea actual vs
  //     primera observada cuando no hay apertura, caso NBA).
  for (const [key, o] of Object.entries(curr.opps)) {
    if (o.status === 'approved') continue;
    if (!T3_ALLOWED_VETO_REASONS.includes(o.vetoReason)) continue;
    const [homeName, awayName] = splitGame(o.game);
    const mk = curr.markets[o.game];
    const prevMk = prev.markets?.[o.game];
    const prevLineRef = prev.opps?.[key]?.lineRef || null;
    let fired = false;

    // (a) Vía ML.
    const side = pickSide(o.pick, o.type, homeName, awayName);
    if (side) {
      const steam = steamTowardSide(mk, side, homeName, awayName);
      if (steam) {
        const wasSteaming = hadSteamTowardSide(prevMk, side, homeName, awayName);
        const lastAlertedDrop = o.t3?.dropPct ?? nextState.opps[key]?.t3?.dropPct ?? null;
        const deepened = lastAlertedDrop !== null && lastAlertedDrop !== undefined &&
          (steam.drop - lastAlertedDrop) >= T3_REPEAT_DEEPEN_PP;
        if (!wasSteaming || deepened) {
          push({
            id: 'T3', oppKey: key, game: o.game, pick: o.pick, type: o.type,
            title: 'Steam a favor del modelo (candidata de pierna)',
            detail: `${o.pick} — vetada solo por ${o.vetoReason} (cal ${probText(o.prob, o.rawProb)}, EV ${fmt1(o.ev)}%) y la cuota del lado del modelo cayó -${steam.drop.toFixed(1)}% vs apertura${steam.steam ? ' (steam confirmado)' : ''}. NO es RLM confirmado (no hay splits público/dinero).`,
            action: 'Candidata de pierna para parlay (piso ≥65% mercado, máx 2 por juego, condicional por defecto). No es pick aprobado.',
            value: { drop: steam.drop },
          });
          nextState.opps[key].t3 = { dropPct: steam.drop, at: curr.runAt };
          fired = true;
        }
      }
    }

    // (b) Vía línea: totales (OVER/UNDER) y spreads.
    if (!fired) {
      const dir = totalDirection(o.pick, o.type);
      let kind = null;
      let dirOrSide = null;
      if (dir) { kind = 'total'; dirOrSide = dir; }
      else if (side && isSpreadOrTotalPick(o.pick)) { kind = 'spread'; dirOrSide = side; }
      if (kind) {
        const lm = lineMoveTowardSide(mk, prevLineRef, kind, dirOrSide);
        if (lm && lm.movePts >= T3_LINE_MOVE_PTS) {
          const prevLine = nextState.opps[key]?.t3line;
          let fire = false;
          if (!prevLine || prevLine.kind !== kind) {
            // Primer aviso por esta vía: solo si el movimiento es nuevo en
            // esta corrida (si ya estaba movido en la anterior y no se
            // avisó —p. ej. el veto cambió de motivo—, no se re-anuncia
            // steam viejo; misma regla que la vía ML con wasSteaming).
            const prevLm = lineMoveTowardSide(prevMk, prevLineRef, kind, dirOrSide);
            const prevMove = prevLm ? prevLm.movePts : null;
            fire = prevMove === null || prevMove < T3_LINE_MOVE_PTS;
          } else {
            // Re-aviso solo si la línea se movió ≥0.5 pts más allá de la
            // línea alertada, en la misma dirección.
            const further = (dirOrSide === 'over' || dirOrSide === 'away')
              ? lm.currentLine - prevLine.lineAtAlert
              : prevLine.lineAtAlert - lm.currentLine;
            fire = further >= T3_LINE_REPEAT_DEEPEN_PTS;
          }
          if (fire) {
            const sideName = dirOrSide === 'over' ? 'el OVER' : dirOrSide === 'under' ? 'el UNDER'
              : dirOrSide === 'home' ? homeName : awayName;
            push({
              id: 'T3', oppKey: key, game: o.game, pick: o.pick, type: o.type,
              title: 'Steam a favor del modelo (candidata de pierna)',
              detail: `${o.pick} — vetada solo por ${o.vetoReason} (cal ${probText(o.prob, o.rawProb)}, EV ${fmt1(o.ev)}%) y la línea del ${kind === 'total' ? 'total' : 'spread'} se movió ${lm.movePts.toFixed(1)} pts hacia ${sideName} (${lm.baselineLine} → ${lm.currentLine}${lm.usedOpen ? ' vs apertura' : ' vs primera línea observada'}). NO es RLM confirmado (no hay splits público/dinero).`,
              action: 'Candidata de pierna para parlay (piso ≥65% mercado, máx 2 por juego, condicional por defecto). No es pick aprobado.',
              value: { lineMovePts: lm.movePts, lineKind: kind, lineAtAlert: lm.currentLine },
            });
            nextState.opps[key].t3line = { kind, lineAtAlert: lm.currentLine, movePts: lm.movePts, at: curr.runAt };
          }
        }
      }
    }
  }

  // ---- T4: nueva línea publicada ----
  const t1Games = new Set(triggers.filter((t) => t.id === 'T1').map((t) => t.game));
  for (const [game, mk] of Object.entries(curr.markets)) {
    meta.evaluated.markets += 1;
    const pm = prev.markets?.[game];
    if (mk.hasMarket && (!pm || pm.hasMarket === false)) {
      if (t1Games.has(game)) continue; // ya avisado como T1 para ese partido
      push({
        id: 'T4', game,
        title: 'Nueva línea publicada',
        detail: `${game} — ahora tiene cuotas DraftKings (antes sin mercado).`,
        action: 'Revisar en el siguiente turno; el motor ya lo evalúa.',
        value: { homeOdds: mk.homeOdds, awayOdds: mk.awayOdds },
      });
    }
  }

  // ---- T5: nuevo Seguro / Seguro en riesgo ----
  for (const [key, s] of Object.entries(curr.seguros)) {
    meta.evaluated.seguros += 1;
    if (!prev.seguros?.[key]) {
      push({
        id: 'T5', seguroKey: key, subtype: 'new', game: s.game, pick: `${s.team} ML`,
        title: 'Nuevo Seguro',
        detail: `${s.team} ML @${s.odds ?? '?'} | cal ${probText(s.calProb)} (${s.game})`,
        action: 'Seguro disponible (alta probabilidad, cuota corta, NO +EV).',
        value: { odds: s.odds, calProb: s.calProb },
      });
    }
  }
  for (const [key, s] of Object.entries(prev.seguros || {})) {
    if (curr.seguros[key]) continue;
    const kickoff = Date.parse(s.gameDate || '');
    if (Number.isFinite(kickoff) && kickoff <= now) continue; // el partido ya empezó: expira, no es riesgo
    // Dedup compartido con el pre-chequeo (GAP 3): si este mismo cambio
    // (Seguro fuera de rango) ya se reportó para esta pick —por el
    // pre-chequeo o por una corrida anterior— y sigue sin resolver, no se
    // re-emite. Un cambio nuevo (otra firma) sí alerta. La firma es la
    // misma que calcula el pre-chequeo para este evento.
    const sig = precheckChangeSignature({ triggerId: 'T5', reasons: [PRECHECK_T5_OUT_OF_RANGE_REASON] });
    const entry = nextState.alertedPicks[key];
    if (entry?.status === 'alerted' && entry.reportedChange?.signature === sig) {
      meta.suppressedT5 = meta.suppressedT5 || [];
      meta.suppressedT5.push({ key, signature: sig, reportedAt: entry.reportedChange.reportedAt, source: entry.reportedChange.source || null });
      continue;
    }
    push({
      id: 'T5', seguroKey: key, subtype: 'risk', game: s.game, pick: `${s.team} ML`,
      title: 'Seguro en riesgo',
      detail: `${s.team} ML estaba en Seguros @${s.odds ?? '?'} (cal ${probText(s.calProb)}) y salió de rango (cuota fuera de 1.13–1.50 o cal bajo 55%).`,
      action: 'No jugarlo como Seguro en estos términos.',
      value: { odds: s.odds, calProb: s.calProb },
    });
    // Registrar el cambio reportado en la entrada alertada (si existe y
    // sigue sin resolver), para que el pre-chequeo no lo re-emita (GAP 1).
    if (entry?.status === 'alerted') {
      nextState.alertedPicks[key] = { ...entry, reportedChange: { signature: sig, reportedAt: curr.runAt, source: 'scanner' } };
    }
  }

  // ---- T7: piernas de boleto activo ----
  if (!activeTicket || !Array.isArray(activeTicket.legs) || activeTicket.legs.length === 0) {
    meta.skippedT7 = 'sin boleto activo';
  } else {
    for (const leg of activeTicket.legs) {
      const key = legKey(leg);
      const mk = curr.markets[leg.game];
      if (!mk || !mk.hasMarket) continue; // sin mercado: no se puede evaluar
      const [homeName, awayName] = splitGame(leg.game);
      const teamLower = String(leg.team || '').toLowerCase();
      let side = null;
      if (homeName && teamLower.includes(homeName.toLowerCase())) side = 'home';
      else if (awayName && teamLower.includes(awayName.toLowerCase())) side = 'away';
      if (!side) {
        const s = pickSide(leg.pick, '', homeName, awayName);
        side = s;
      }
      if (!side) continue;
      const currOdds = side === 'home' ? mk.homeOdds : mk.awayOdds;
      const legOdds = num(leg.odds);
      if (currOdds === null || legOdds === null || legOdds <= 0) continue;
      const movePct = (currOdds - legOdds) / legOdds * 100;
      const rivalSide = side === 'home' ? 'away' : 'home';
      const rivalName = rivalSide === 'home' ? homeName : awayName;
      const steamAgainst = steamTowardSide(mk, rivalSide, homeName, awayName);
      let flag = null;
      if (movePct >= T7_LEG_MOVE_PCT) flag = 'alarga';
      else if (movePct <= -T7_LEG_MOVE_PCT) flag = 'acorta';
      const prevLeg = prev.t7legs?.[key];
      const flagChanged = flag && prevLeg?.flag !== flag;
      const movedSincePrev = prevLeg?.lastOdds
        ? Math.abs(currOdds - prevLeg.lastOdds) / prevLeg.lastOdds * 100 >= T7_LEG_MOVE_PCT : false;
      if (flag && (!prevLeg || flagChanged || movedSincePrev)) {
        push({
          id: 'T7', game: leg.game, pick: leg.pick,
          title: flag === 'alarga' ? 'Pierna de boleto activo en riesgo' : 'Pierna de boleto activo se acorta',
          detail: `${leg.pick} @${legOdds} → @${currOdds} (${movePct >= 0 ? '+' : ''}${movePct.toFixed(1)}%)${steamAgainst ? ` — steam en contra hacia ${rivalName} (-${steamAgainst.drop.toFixed(1)}%)` : ''}.`,
          action: flag === 'alarga'
            ? 'Bandera: el mercado va en contra de esta pierna. Revisar antes del inicio (re-chequeo obligatorio).'
            : 'El mercado coincide más con esta pierna.',
          value: { odds: currOdds, movePct },
        });
      }
      nextState.t7legs[key] = { lastOdds: currOdds, flag, at: curr.runAt };
    }
  }

  // ---- Registro de picks alertadas (WORK 1) ----
  // Solo T1 y T5-nuevo crean/actualizan entradas. T5-riesgo no: la entrada
  // ya existe desde el aviso original y sigue sin resolver (el pre-chequeo
  // la volverá a señalar si sigue fuera de rango cerca del inicio).
  for (const t of triggers) {
    if (t.id === 'T1') {
      const o = curr.opps[t.oppKey];
      if (!o) continue;
      upsertAlertedPick(nextState.alertedPicks, {
        key: t.oppKey, triggerId: 'T1', game: o.game, pick: o.pick, type: o.type,
        odds: o.odds, prob: o.prob, rawProb: o.rawProb, ev: o.ev, kickoff: o.kickoff,
      }, curr.runAt);
    } else if (t.id === 'T5' && t.subtype === 'new') {
      const s = curr.seguros[t.seguroKey];
      if (!s) continue;
      upsertAlertedPick(nextState.alertedPicks, {
        key: t.seguroKey, triggerId: 'T5', game: s.game, pick: `${s.team} ML`, type: 'SEGURO',
        odds: s.odds, prob: s.calProb, rawProb: null, ev: s.evCalPct, kickoff: s.gameDate,
      }, curr.runAt);
    }
  }

  return { triggers, nextState, meta };
}

// Formatea los disparadores como UN solo mensaje (máx 1 por corrida).
export function formatAlert(triggers, _meta = {}) {
  const now = new Date().toLocaleString('es-MX', {
    timeZone: 'America/Mexico_City', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit',
  });
  const lines = [`🔎 ESCÁNER — ${now} CDMX (fuera de turno)`];
  const shown = triggers.slice(0, MAX_TRIGGERS_PER_ALERT);
  for (const t of shown) {
    lines.push('');
    lines.push(`[${t.id}] ${t.title}`);
    lines.push(`${t.detail}`);
    if (t.action) lines.push(`→ ${t.action}`);
  }
  if (triggers.length > MAX_TRIGGERS_PER_ALERT) {
    lines.push('');
    lines.push(`…y ${triggers.length - MAX_TRIGGERS_PER_ALERT} disparador(es) más (ver log del escáner).`);
  }
  lines.push('');
  lines.push('_El despacho oficial sigue siendo 9:30 / 15:30. El escáner avisa; no registra picks en el ledger._');
  return lines.join('\n');
}
