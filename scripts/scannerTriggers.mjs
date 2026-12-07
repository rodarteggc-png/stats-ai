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
  // de alertas de las claves que siguen presentes.
  const nextState = {
    ...curr,
    opps: {},
    markets: curr.markets,
    seguros: curr.seguros,
    t7legs: {},
    activeTicket: activeTicket || null,
    runs: (prev?.runs || 0) + 1,
  };
  for (const [key, o] of Object.entries(curr.opps)) {
    const p = prev?.opps?.[key];
    nextState.opps[key] = { ...o };
    if (p?.t6) nextState.opps[key].t6 = { ...p.t6 };
    if (p?.t3) nextState.opps[key].t3 = { ...p.t3 };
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
  for (const [key, o] of Object.entries(curr.opps)) {
    if (o.status === 'approved') continue;
    if (!T3_ALLOWED_VETO_REASONS.includes(o.vetoReason)) continue;
    const [homeName, awayName] = splitGame(o.game);
    const side = pickSide(o.pick, o.type, homeName, awayName);
    if (!side) continue;
    const mk = curr.markets[o.game];
    const steam = steamTowardSide(mk, side, homeName, awayName);
    if (!steam) continue;
    const prevMk = prev.markets?.[o.game];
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
        id: 'T5', game: s.game, pick: `${s.team} ML`,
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
    push({
      id: 'T5', game: s.game, pick: `${s.team} ML`,
      title: 'Seguro en riesgo',
      detail: `${s.team} ML estaba en Seguros @${s.odds ?? '?'} (cal ${probText(s.calProb)}) y salió de rango (cuota fuera de 1.13–1.50 o cal bajo 55%).`,
      action: 'No jugarlo como Seguro en estos términos.',
      value: { odds: s.odds, calProb: s.calProb },
    });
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
