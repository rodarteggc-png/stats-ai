import { calculateNflProbabilities } from './gridiron.js';

export function getNflGameAnalysis(game, now = Date.now()) {
  if (game.isCompleted) {
    const score = [game.awayScore, game.homeScore].every(Number.isFinite)
      ? ` · ${game.away.abbr} ${game.awayScore} – ${game.homeScore} ${game.home.abbr}` : '';
    return { reason: 'Finalizado' + score };
  }
  if (game.isPostponed) return { reason: 'Partido suspendido, aplazado o cancelado' };
  if (!game.gameDate) return { reason: game.hasRealSpread ? 'Horario por confirmar' : 'Sin línea de hándicap en ESPN' };
  if (game.gameStatus !== 'STATUS_SCHEDULED' || !(Date.parse(game.gameDate) > now))
    return { reason: 'Fuera de la ventana previa al partido' };
  if (!game.hasRealSpread || !Number.isFinite(game.vegas?.spread))
    return { reason: 'Sin línea de hándicap en ESPN' };
  if (![game.home, game.away].every(t => t.statsSource === 'espn' && t.season === game.seasonYear &&
      Number.isFinite(t.ypp) && t.ypp > 0 && Number.isFinite(t.turnoverDiff)))
    return { reason: 'Estadísticas de temporada incompletas' };
  if (!(Math.abs(now - Date.parse(game.oddsFetchedAt)) <= 15 * 60000))
    return { reason: 'Línea vencida. Actualiza la semana.' };
  const vegasTotal = game.hasRealTotal ? game.vegas.overUnder : null;
  const windMph = game.weather?.windMph || 0;
  const probs = calculateNflProbabilities(
    game.home.ypp, game.home.turnoverDiff,
    game.away.ypp, game.away.turnoverDiff,
    0, 0,
    game.vegas.spread,
    null, null,
    vegasTotal,
    windMph, false, undefined, undefined, game.neutralSite
  );
  const hWin = parseFloat(probs.homeWin);
  const aWin = parseFloat(probs.awayWin);
  const modelSpread = parseFloat(probs.predictedSpread);
  const expectedHomeLead = -modelSpread;
  const vegasSpread = game.vegas.spread;
  const homeCoversVegas = (expectedHomeLead + vegasSpread) > 0;

  // Diferencia de puntos respecto al hándicap, sin inferir rentabilidad
  const homeSpreadValue = expectedHomeLead - (-vegasSpread);
  const awaySpread = -vegasSpread;
  const homeSpreadFmt = vegasSpread > 0 ? `+${vegasSpread}` : `${vegasSpread}`;
  const awaySpreadFmt = awaySpread > 0 ? `+${awaySpread}` : `${awaySpread}`;

  // Determinar el pick principal considerando EV (Expected Value) y Veto Preventivo de Spreads Pesados (> 7.5 pts)
  let pick, pickType, confidence, evMessage;
  const isHeavySpread = Math.abs(vegasSpread) > 7.5;

  if (homeSpreadValue >= 3.5 && (vegasSpread > 0 || !isHeavySpread)) {
    pick = { team: game.home.name, abbr: game.home.abbr, type: vegasSpread > 0 ? "Protección Underdog" : "Spread Local", detail: homeSpreadFmt };
    pickType = vegasSpread > 0 ? "underdog" : "ev_plus";
    confidence = "ALTA";
    evMessage = `+${homeSpreadValue.toFixed(1)} pts vs línea`;
  } else if (homeSpreadValue <= -3.5 && (awaySpread > 0 || !isHeavySpread)) {
    pick = { team: game.away.name, abbr: game.away.abbr, type: awaySpread > 0 ? "Protección Underdog" : "Spread Visita", detail: awaySpreadFmt };
    pickType = awaySpread > 0 ? "underdog" : "ev_plus";
    confidence = "ALTA";
    evMessage = `+${Math.abs(homeSpreadValue).toFixed(1)} pts vs línea`;
  } else if (homeCoversVegas && hWin >= 57 && !isHeavySpread) {
    pick = { team: game.home.name, abbr: game.home.abbr, type: "Cubre Spread", detail: homeSpreadFmt };
    pickType = "spread_cover";
    confidence = hWin >= 70 ? "ALTA" : "MEDIA";
  } else if (hWin >= 55 && vegasSpread <= 0) {
    pick = { team: game.home.name, abbr: game.home.abbr, type: "Moneyline", detail: "ML" };
    pickType = "moneyline";
    confidence = hWin >= 70 ? "ALTA" : hWin >= 60 ? "MEDIA" : "BAJA";
  } else if (aWin >= 55 && vegasSpread >= 0) {
    pick = { team: game.away.name, abbr: game.away.abbr, type: "Moneyline", detail: "ML" };
    pickType = "moneyline";
    confidence = aWin >= 70 ? "ALTA" : aWin >= 60 ? "MEDIA" : "BAJA";
  } else {
    const underdogTeam = vegasSpread < 0 ? game.away : game.home;
    pick = { team: underdogTeam.name, abbr: underdogTeam.abbr, type: "Underdog +Pts", detail: `+${Math.abs(vegasSpread)}` };
    pickType = "underdog";
    confidence = isHeavySpread ? "MEDIA" : "BAJA";
  }

  // El equipo que cubre la línea puede ser el menos probable de ganar el juego.
  const homePick = pick.team === game.home.name;
  const pickProbability = pickType === 'moneyline'
    ? (homePick ? hWin : aWin)
    : Number(homePick ? probs.homeCoverProb : probs.awayCoverProb);
  return {
    pickProbability,
    winner: hWin === aWin ? null : hWin > aWin ? game.home : game.away,
    winProbability: Math.max(hWin, aWin),
    homeWin: hWin,
    awayWin: aWin,
    predictedSpread: probs.predictedSpread,
    predictedTotal: probs.predictedTotal,
    expectedHomeLead,
    homeCoversVegas,
    pick,
    pickType,
    confidence,
    evMessage,
    totalsEvaluation: probs.totalsEvaluation
  };
}
