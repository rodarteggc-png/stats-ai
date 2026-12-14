// src/utils/ensemble.js
// MOTOR DE CONSENSO ALGORÍTMICO TRIPARTITO (ENSEMBLE VOTING)
// Audita cada selección deportiva sometiéndola a 3 votos independientes:
// Voto 1: Modelo Estructural (+EV Matemático)
// Voto 2: Prueba de Estrés Estocástica (Monte Carlo 10,000 Simulaciones)
// Voto 3: Filtro de Mercado y Memoria de Fallos Históricos

import { getAllLessons, isTeamMatch } from '../services/history.js';
import { formatDynamicStake, calculateKellyStake } from './kelly.js';
import { detectReverseLineMovement } from './rlmDetector.js';

/**
 * Evalúa el consenso de una oportunidad en función del deporte y sus motores analíticos.
 * @param {Object} params
 * @param {string} params.sport - 'futbol', 'mlb', 'nfl'
 * @param {Object} params.match - Datos del partido (equipos, cuotas, xG, pitcheo, spread, etc.)
 * @param {Object} params.probs - Probabilidades calculadas por el modelo estructural
 * @param {Object} params.mcStats - Resultados de la simulación Monte Carlo (10k)
 * @param {string} params.pickType - Tipo de pick (ej. '1X2', 'Doble Oportunidad', 'F5', 'Spread', 'Totales')
 * @param {number} params.edgeVal - Margen de ventaja cuantitativa estimada
 * @param {number|string} params.prob - Probabilidad explícita del pick
 * @param {number|string} params.odds - Cuota decimal del mercado
 * @returns {Object} Veredicto y desglose de los 3 votos con dimensionamiento Kelly
 */
export function evaluateEnsembleConsensus({
  sport = 'futbol',
  match = {},
  probs = {},
  mcStats = null,
  pickType = '1X2',
  pick = '',
  edgeVal = 0,
  prob = null,
  odds = null
}) {
  const sLower = (sport || '').toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const breakdown = [];

  // =========================================================================
  // VOTO 1: MODELO ESTRUCTURAL (+EV, CANDADO ANTI-UNDERDOG Y AMBOS ANOTAN)
  // =========================================================================
  let vote1Passed = false;
  let vote1Reason = '';
  const pTypeUpper = (pickType || '').toUpperCase();
  const numericOdds = parseFloat(odds) || 1.90;

  if (sLower.includes('futbol') || sLower.includes('soccer')) {
    const hWin = parseFloat(probs.homeWin || 0);
    const aWin = parseFloat(probs.awayWin || 0);
    const bttsYes = parseFloat(probs.bttsYes || 0);
    const hXg = parseFloat(match.home?.xG || 1.35);
    const aXg = parseFloat(match.away?.xG || 1.05);
    const totalXg = hXg + aXg;
    const isBttsPick = pTypeUpper.includes('AMBOS ANOTAN') || pTypeUpper.includes('BTTS');
    const isProtectedPick = pTypeUpper.includes('DOBLE') || pTypeUpper.includes('PROTEGIDO') || pTypeUpper.includes('1X') || pTypeUpper.includes('X2');
    const isAsianHandicap = pTypeUpper.includes('ASIÁTICO') || pTypeUpper.includes('ASIATICO') || (pTypeUpper.includes('HÁNDICAP') && !isProtectedPick) || (pTypeUpper.includes('HANDICAP') && !isProtectedPick) || (typeof pick === 'string' && (pick.includes('-1.5') || pick.includes('-2.5')));
    const isTotalsPick = pTypeUpper.includes('OVER') || pTypeUpper.includes('UNDER') || pTypeUpper.includes('GOLES');
    const isProp = pTypeUpper.includes('PROP') || pTypeUpper.includes('JUGADOR');
    const isOutright1X2 = !isBttsPick && !isProtectedPick && !isAsianHandicap && !isTotalsPick && !isProp;

    if (isProp) {
      if (edgeVal >= 3.0) {
        vote1Passed = true;
        vote1Reason = `Player Prop de alto valor detectado (Edge: +${edgeVal.toFixed(1)}%). El modelo supera el margen de Las Vegas.`;
      } else {
        vote1Reason = `Player Prop sin ventaja matemática suficiente (+${edgeVal.toFixed(1)}% EV).`;
      }
    } else if (isOutright1X2 && numericOdds > 2.05) {
      vote1Passed = false;
      vote1Reason = `⛔ Candado Anti-Underdog: Cuota ${numericOdds.toFixed(2)} (> 2.05) prohibida en Victoria Directa 1X2. Se exige Doble Oportunidad (1X/X2).`;
    } else if (isBttsPick) {
      if (bttsYes >= 60.0 && hXg >= 1.20 && aXg >= 1.10) {
        vote1Passed = true;
        vote1Reason = `Volumen ofensivo bilateral validado (xG: ${hXg.toFixed(2)} vs ${aXg.toFixed(2)} | BTTS: ${bttsYes.toFixed(0)}%). Alto caudal de llegada en ambas áreas.`;
      } else {
        vote1Passed = false;
        vote1Reason = `Ataque asimétrico (${hXg.toFixed(2)} vs ${aXg.toFixed(2)} xG); insuficiente para Ambos Anotan Élite.`;
      }
    } else if (isAsianHandicap) {
      if (numericOdds >= 1.55 && numericOdds <= 2.45 && (parseFloat(prob) >= 50.0 || edgeVal >= 2.5)) {
        vote1Passed = true;
        vote1Reason = `Hándicap Asiático validado por Poisson y xG (${parseFloat(prob || 55).toFixed(0)}% cobro, cuota ${numericOdds.toFixed(2)}, Edge: +${edgeVal.toFixed(1)}%). Dominio proyectado por 2+ goles.`;
      } else {
        vote1Passed = false;
        vote1Reason = `Cuota fuera de rango (${numericOdds.toFixed(2)}) o cobertura insuficiente (${parseFloat(prob || 0).toFixed(0)}%).`;
      }
    } else if (isProtectedPick) {
      if (numericOdds >= 1.36 && numericOdds <= 2.35 && (parseFloat(prob) >= 65 || edgeVal >= 3.0)) {
        vote1Passed = true;
        vote1Reason = `Doble Oportunidad blindada (${parseFloat(prob || 72).toFixed(0)}% cobro, cuota ${numericOdds.toFixed(2)}) protegiendo el empate.`;
      } else {
        vote1Passed = false;
        vote1Reason = `Cuota fuera de rango rentable (${numericOdds.toFixed(2)}) o cobertura insuficiente.`;
      }
    } else if (isTotalsPick) {
      // Candado 2 (2026-11-19): el veto de derbi/liga defensiva antes solo
      // cubría 'OVER 2.5'. Ahora el motor evalúa la línea del mercado (3.5,
      // 4.5, 6.5...), así que el veto cubre cualquier OVER en derbi o liga
      // defensiva — la razón es la misma (los derbis son de bajo ritmo) y un
      // OVER de línea alta en un derbi es aún más riesgoso. No se relaja nada.
      const isOverTotals = isTotalsPick && ((typeof pick === 'string' && pick.toLowerCase().includes('over')) || pTypeUpper.includes('OVER'));
      const hName = (match.home?.name || '').toLowerCase();
      const aName = (match.away?.name || '').toLowerCase();
      const lName = (match.league || '').toLowerCase();

      const isDerbyOrClasico = (
        (hName.includes('atlas') && aName.includes('guadalajara')) ||
        (hName.includes('guadalajara') && aName.includes('atlas')) ||
        (hName.includes('américa') && aName.includes('guadalajara')) ||
        (hName.includes('guadalajara') && aName.includes('américa')) ||
        (hName.includes('cruz azul') && aName.includes('américa')) ||
        (hName.includes('américa') && aName.includes('cruz azul')) ||
        (hName.includes('tigres') && aName.includes('monterrey')) ||
        (hName.includes('monterrey') && aName.includes('tigres')) ||
        (hName.includes('real madrid') && (aName.includes('villarreal') || aName.includes('atlético') || aName.includes('barcelona'))) ||
        (hName.includes('barcelona') && (aName.includes('real madrid') || aName.includes('espanyol') || aName.includes('atlético'))) ||
        (hName.includes('boca') && aName.includes('river')) ||
        (hName.includes('river') && aName.includes('boca')) ||
        (hName.includes('inter') && (aName.includes('milan') || aName.includes('juventus'))) ||
        (hName.includes('milan') && (aName.includes('inter') || aName.includes('juventus'))) ||
        (hName.includes('roma') && aName.includes('lazio')) ||
        (hName.includes('lazio') && aName.includes('roma')) ||
        (hName.includes('arsenal') && (aName.includes('tottenham') || aName.includes('chelsea'))) ||
        (hName.includes('tottenham') && aName.includes('arsenal'))
      );

      const isDefensiveLeague = lName.includes('liga mx') || lName.includes('femenil') || lName.includes('serie a') || lName.includes('ligue 1');

      if (isOverTotals && isDerbyOrClasico) {
        vote1Passed = false;
        vote1Reason = `⛔ Veto Táctico Derbi/Clásico: 'Más de 2.5 Goles' vetado en duelos de máxima rivalidad. Bloques bajos y tensión táctica reducen el ritmo. Exige Más de 1.5 o 1X/X2.`;
      } else if (isOverTotals && isDefensiveLeague && numericOdds >= 2.00) {
        vote1Passed = false;
        vote1Reason = `⛔ Veto Liga Defensiva: 'Más de 2.5 Goles' a cuota ${numericOdds.toFixed(2)} (> 2.00) en liga de baja anotación. Falso valor con alta varianza negativa.`;
      } else if (parseFloat(prob) >= 54 || totalXg >= 2.75 || edgeVal >= 3.0) {
        vote1Passed = true;
        vote1Reason = `Proyección de goles validada (${totalXg.toFixed(2)} xG combinados | Prob: ${parseFloat(prob || 60).toFixed(0)}%).`;
      } else {
        vote1Reason = `Proyección de totales sin ventaja suficiente (${totalXg.toFixed(2)} xG).`;
      }
    } else if (numericOdds >= 1.35 && (edgeVal >= 3.0 || (hWin >= 54 && edgeVal >= 1.8) || (aWin >= 53 && edgeVal >= 2.0))) {
      vote1Passed = true;
      vote1Reason = `Favorito con +EV confirmado (+${edgeVal.toFixed(1)}% vs Vegas, cuota ${numericOdds.toFixed(2)} <= 2.05). xG: ${hXg.toFixed(2)} vs ${aXg.toFixed(2)}.`;
    } else {
      vote1Reason = `Ventaja matemática insuficiente (+${edgeVal.toFixed(1)}% EV inferior al umbral del 3.0%).`;
    }
  } else if (sLower.includes('mlb') || sLower.includes('béisbol') || sLower.includes('beisbol')) {
    const f5Home = parseFloat(probs.f5?.homeMl || 50);
    const f5Away = parseFloat(probs.f5?.awayMl || 50);
    const isRunlinePlus = pTypeUpper.includes('+1.5') || pTypeUpper.includes('RUNLINE') || pTypeUpper.includes('HÁNDICAP') || pTypeUpper.includes('PROTEGIDO');
    const isTotalsMlb = pTypeUpper.includes('OVER') || pTypeUpper.includes('UNDER') || pTypeUpper.includes('CARRERAS');
    const isPropMlb = pTypeUpper.includes('PROP') || pTypeUpper.includes('STRIKEOUTS') || pTypeUpper.includes('BASES');

    if (isPropMlb) {
      if (edgeVal >= 2.5) {
        vote1Passed = true;
        vote1Reason = `Player Prop Sabermétrico de alto valor (Edge: +${edgeVal.toFixed(1)}%). Factores de estadio y vulnerabilidad del rival alineados.`;
      } else {
        vote1Reason = `Player Prop MLB sin ventaja matemática suficiente (+${edgeVal.toFixed(1)}% EV).`;
      }
    } else if (!isRunlinePlus && !isTotalsMlb && numericOdds > 2.05) {
      vote1Passed = false;
      vote1Reason = `⛔ Candado Anti-Underdog MLB: Cuota ${numericOdds.toFixed(2)} (> 2.05) en Moneyline directo. Convertir a Runline +1.5 Carreras.`;
    } else if (isRunlinePlus) {
      const rlProb = parseFloat(prob) || Math.max(parseFloat(probs.runline?.homePlus15 || 60), parseFloat(probs.runline?.awayPlus15 || 60));
      if (rlProb >= 63.0 && numericOdds <= 2.15) {
        vote1Passed = true;
        vote1Reason = `Hándicap Protegido +1.5 Carreras validado (${rlProb.toFixed(0)}% prob. de cubrir por duelo cerrado de pitcheo).`;
      } else {
        vote1Passed = false;
        vote1Reason = `Cobertura +1.5 insuficiente (${rlProb.toFixed(0)}% < 63% requerido).`;
      }
    } else if (f5Home >= 58 || f5Away >= 58 || edgeVal >= 5.0) {
      vote1Passed = true;
      vote1Reason = `Superioridad sabermétrica neta en pitcheo abridor (WHIP/ERA), Elo y OPS de alineación (Cuota segura ${numericOdds.toFixed(2)}).`;
    } else {
      vote1Reason = `Duelo monticular sin disparidad clara en las primeras 5 entradas.`;
    }
  } else if (sLower.includes('nfl') || (sLower.includes('ncaaf') && pTypeUpper.includes('DIRECTO'))) {
    // WORK B (2026-11-24): 'ncaaf' NO contiene 'nfl' ('n-c-a-a-f'), así que
    // la NCAAF nunca entraba a esta rama y su Voto 1 NUNCA pasaba
    // (verificado: un spread NCAAF con 70% de cobertura da votesPassed 2,
    // Voto 1 ❌ sin motivo). El enrutado NCAAF es SOLO para ML DIRECTO:
    // meter toda la NCAAF aquí cambiaría los vetos de sus spreads/totales
    // (Sucker/Heavy/Disparidad/Domo, calibrados para spreads NFL de hasta
    // 10.5 pts, no para los colegiales de hasta 24), y la tarea prohíbe
    // tocar vetos de spread/total. Los spreads/totales NCAAF conservan su
    // comportamiento actual (Voto 1 sin rama).
    const homeCover = parseFloat(probs.homeCoverProb || 50);
    const awayCover = parseFloat(probs.awayCoverProb || 50);
    const maxCover = Math.max(homeCover, awayCover);
    const spread = parseFloat(match.market?.spread !== undefined ? match.market.spread : (match.vegas?.spread !== undefined ? match.vegas.spread : -3.5));
    const absSpread = Math.abs(spread);
    const keyEval = probs.keyEvaluation || {};
    const isTotalsNfl = pTypeUpper.includes('TOTALES') || pTypeUpper.includes('OVER') || pTypeUpper.includes('UNDER');
    const pickStr = (typeof pick === 'string' ? pick : '').toLowerCase();

    // CANDADO 1: VETO A LA LÍNEA TRAMPA (+2.5 / -2.5) EN NFL
    const isSucker25Spread = !isTotalsNfl && (absSpread === 2.5 || pickStr.includes('+2.5') || pickStr.includes('-2.5'));

    // CANDADO 3: FILTRO ANTI-BLOWOUT EN PERROS INCOMPETENTES
    const isUnderdogSpread = !isTotalsNfl && ((spread < 0 && awayCover >= homeCover) || (spread > 0 && homeCover >= awayCover));
    const dogTeam = spread < 0 ? match.away : match.home;
    const dogYpp = parseFloat(dogTeam?.ypp || dogTeam?.stats?.ypp || 5.0);
    const dogEpa = parseFloat(dogTeam?.epa || dogTeam?.stats?.epa || 0.0);
    const dogTurnover = parseFloat(dogTeam?.turnoverMargin || dogTeam?.stats?.turnoverMargin || 0);
    const hasBlowoutRisk = isUnderdogSpread && (dogYpp < 4.65 || dogEpa < -0.12 || dogTurnover <= -5);

    // CANDADO 4: VETO A UNDERS EN DOMOS CON LÍNEA PESADA
    const isUnderNfl = isTotalsNfl && (pTypeUpper.includes('UNDER') || pickStr.includes('under'));
    const stadiumName = (match.stadium?.name || match.stadium || match.weather?.stadium || '').toLowerCase();
    const isDome = match.weather?.isDome === true ||
                   stadiumName.includes('dome') ||
                   stadiumName.includes('ford field') ||
                   stadiumName.includes('allegiant') ||
                   stadiumName.includes('sofi') ||
                   stadiumName.includes('mercedes-benz') ||
                   stadiumName.includes('att stadium') ||
                   stadiumName.includes('lucas oil') ||
                   stadiumName.includes('us bank') ||
                   stadiumName.includes('state farm');
    const vegasTotalNum = parseFloat(match.market?.overUnder || match.vegas?.overUnder || 45.5);

    // Veto preventivo a favoritos en spreads pesados (>= 7.5 puntos por gancho sobre TD y riesgo de Backdoor Cover)
    const isFavoriteCover = !isTotalsNfl && ((spread < 0 && homeCover >= awayCover) || (spread > 0 && awayCover >= homeCover));
    const isHeavySpread = absSpread >= 7.5;

    // ML DIRECTO (WORK B): la rama NFL no tenía camino de ML (está
    // construida para spreads/totales). Este camino va PRIMERO y solo se
    // activa para picks DIRECTO (no spread/total). Evalúa la prob de
    // victoria cruda (probs.homeWinProb/awayWinProb, mismo piso 55.0 del
    // ML NBA: backstop por debajo del piso 62.0 del builder — nunca manda
    // más que el builder — y por encima del piso 54.0 de classify para ML;
    // el chequeo matemático universal de abajo sigue aplicando con la
    // prob CALIBRADA vs la implícita). Vetoes:
    // - Sucker Line (±2.5): NO aplica al ML. Su propio texto dice
    //   "o Moneyline directo": el ML es la alternativa recomendada al
    //   spread trampa, no el spread vetado.
    // - Heavy Spread (>= 7.5) y Disparidad Extrema (> 10.5): NO aplican.
    //   Son sobre CUBRIR un spread (exigir >1 TD / riesgo de paliza en
    //   cobertura), no sobre ganar el partido.
    // - Dome Pace (UNDER en domo): NO aplica (veto de totales).
    // - Blowout Risk (Candado 3, uno de los 5 — NO se relaja para
    //   spreads): SÍ aplica al ML underdog. Respaldar a un underdog
    //   incompetente (YPP < 4.65 / EPA < -0.12 / pérdidas <= -5) a ganar
    //   el partido es el mismo riesgo que respaldarlo con puntos. NO
    //   aplica al pick favorito (el veto es sobre el underdog).
    const isPropNfl = pTypeUpper.includes('PROP') || pTypeUpper.includes('YARDAS');
    const isMlPick = pTypeUpper.includes('DIRECTO') && !isTotalsNfl && !isPropNfl;
    if (isPropNfl) {
      if (edgeVal >= 2.5) {
        vote1Passed = true;
        vote1Reason = `Player Prop NFL validado (Prob: ${parseFloat(prob || 60).toFixed(1)}% | Edge: +${edgeVal.toFixed(1)} pp) frente a línea de mercado.`;
      } else {
        vote1Reason = `Player Prop NFL sin ventaja matemática suficiente (+${edgeVal.toFixed(1)} pp).`;
      }
    } else if (isMlPick) {
      const mlLabel = sLower.includes('ncaaf') ? 'NCAAF' : 'NFL';
      const hWin = parseFloat(probs.homeWinProb ?? probs.homeWin ?? 50);
      const aWin = parseFloat(probs.awayWinProb ?? probs.awayWin ?? 50);
      const maxWin = Math.max(hWin, aWin);
      const isMlUnderdog = numericOdds > 2.05;
      let mlBlowout = false;
      let mlDogYpp = NaN;
      let mlDogEpa = NaN;
      let mlDogTurnover = NaN;
      if (isMlUnderdog) {
        const pickLower = (typeof pick === 'string' ? pick : '').toLowerCase();
        const isHomePick = Boolean(match.home?.name) && pickLower.includes(String(match.home.name).toLowerCase());
        const mlDogTeam = isHomePick ? match.home : match.away;
        mlDogYpp = parseFloat(mlDogTeam?.ypp || mlDogTeam?.stats?.ypp || 5.0);
        mlDogEpa = parseFloat(mlDogTeam?.epa || mlDogTeam?.stats?.epa || 0.0);
        mlDogTurnover = parseFloat(mlDogTeam?.turnoverMargin || mlDogTeam?.stats?.turnoverMargin || 0);
        mlBlowout = mlDogYpp < 4.65 || mlDogEpa < -0.12 || mlDogTurnover <= -5;
      }
      if (mlBlowout) {
        vote1Passed = false;
        vote1Reason = `⛔ Blowout Risk Veto: Underdog con ataque inerte (YPP ${mlDogYpp} < 4.65 / EPA ${mlDogEpa}) o sangrado de pérdidas (${mlDogTurnover}). Riesgo extremo de derrota por 20+ puntos.`;
      } else if (maxWin >= 55.0) {
        vote1Passed = true;
        vote1Reason = `Moneyline directo ${mlLabel} validado por Gridiron (Prob. de victoria ${maxWin.toFixed(1)}% en cuota ${numericOdds.toFixed(2)}).`;
      } else {
        vote1Reason = `Probabilidad de victoria directa insuficiente en ${mlLabel} (${maxWin.toFixed(1)}% < 55.0%).`;
      }
    } else if (isSucker25Spread) {
      vote1Passed = false;
      vote1Reason = `⛔ Sucker Line Veto: Spread de 2.5 puntos (+2.5/-2.5) prohibido en NFL. El margen de 3 puntos (15.2% de partidos) rompe la cobertura. Exige línea en 3.0/3.5 o Moneyline directo.`;
    } else if (hasBlowoutRisk) {
      vote1Passed = false;
      vote1Reason = `⛔ Blowout Risk Veto: Underdog con ataque inerte (YPP ${dogYpp} < 4.65 / EPA ${dogEpa}) o sangrado de pérdidas (${dogTurnover}). Riesgo extremo de derrota por 20+ puntos.`;
    } else if (isUnderNfl && isDome && vegasTotalNum >= 47.0) {
      vote1Passed = false;
      vote1Reason = `⛔ Dome Pace Veto: 'UNDER' vetado en estadio techado (domo) con total alto (${vegasTotalNum} pts). Sin viento y alto ritmo de juego favorecen el over.`;
    } else if (isHeavySpread && isFavoriteCover) {
      vote1Passed = false;
      vote1Reason = `⛔ Veto Preventivo NFL: Spread pesado con gancho (${absSpread} pts >= 7.5). Exige más de un TD y tiene alto riesgo de Backdoor Cover. No jugar al favorito.`;
    } else if (!isTotalsNfl && absSpread > 10.5) {
      vote1Passed = false;
      vote1Reason = `⛔ Veto de Disparidad Extrema (${absSpread} pts > 10.5): Riesgo de paliza (Blowout). Se descarta el underdog.`;
    } else if (isTotalsNfl && edgeVal >= 4.5) {
      vote1Passed = true;
      vote1Reason = `Ventaja cuantitativa en Totales NFL (+${edgeVal.toFixed(1)}% Edge) calibrada con ritmo ofensivo y clima.`;
    } else if (keyEval.trapWarning) {
      vote1Passed = true;
      vote1Reason = `Trampa de Medio Punto detectada en Las Vegas. Colchón de número clave a favor del Underdog (+${absSpread}).`;
    } else if (maxCover >= 56.5 || edgeVal >= 5.0) {
      vote1Passed = true;
      vote1Reason = `Diferencial de EPA/Net YPP otorga ${maxCover.toFixed(1)}% de probabilidad de cubrir la línea (Edge: +${(maxCover - 52.4).toFixed(1)}%).`;
    } else {
      vote1Reason = `Ventaja matemática insuficiente en NFL (${maxCover.toFixed(1)}% inferior al umbral preventivo del 56.5%).`;
    }
  } else if (sLower.includes('nba') || sLower.includes('baloncesto') || sLower.includes('basket')) {
    const isTotalsNba = pTypeUpper.includes('TOTAL') || pTypeUpper.includes('OVER') || pTypeUpper.includes('UNDER');
    const isSpreadNba = pTypeUpper.includes('SPREAD') || pTypeUpper.includes('CUBRE');
    const homeCover = parseFloat(probs.homeCoverProb || 50);
    const awayCover = parseFloat(probs.awayCoverProb || 50);
    const maxCover = Math.max(homeCover, awayCover);
    const underProb = parseFloat(probs.underProb || 50);
    const overProb = parseFloat(probs.overProb || 50);
    const maxTotalProb = Math.max(underProb, overProb);

    if (isTotalsNba) {
      if (maxTotalProb >= 56.5 || edgeVal >= 4.0) {
        vote1Passed = true;
        vote1Reason = `Ventaja en Totales NBA Dean Oliver: Proyección con ritmo (${probs.projectedPace || '99.2'} posesiones) supera el total de Vegas (Edge: +${edgeVal.toFixed(1)}%).`;
      } else {
        vote1Reason = `Ritmo proyectado y eficiencia sin ventaja suficiente en Totales (${maxTotalProb.toFixed(1)}% < 56.5%).`;
      }
    } else if (isSpreadNba) {
      if (maxCover >= 56.0 || edgeVal >= 4.0) {
        vote1Passed = true;
        vote1Reason = `Ventaja contra el Spread NBA (+${edgeVal.toFixed(1)}% Edge). Ratings ofensivos/defensivos netos superan el margen de Vegas.`;
      } else {
        vote1Reason = `Diferencial de rating insuficiente contra el Spread (${maxCover.toFixed(1)}% < 56.0%).`;
      }
    } else {
      const hWin = parseFloat(probs.homeWinProb || 50);
      const aWin = parseFloat(probs.awayWinProb || 50);
      const maxWin = Math.max(hWin, aWin);
      if (numericOdds <= 2.05 && maxWin >= 55.0) {
        vote1Passed = true;
        vote1Reason = `Favorito directo NBA validado por Modelo de Posesiones (Prob: ${maxWin.toFixed(1)}% en cuota segura ${numericOdds.toFixed(2)}).`;
      } else if (numericOdds > 2.05) {
        // WORK A (2026-11-24, decisión de Tavo 17:34 CST): excepción GAP1.
        // El builder ML visitante NBA ('VISITANTE DIRECTO') ya exige prob
        // cruda del visitante >= 62.0% y precio real; si el modelo valida
        // al underdog con ese piso, el Voto 1 pasa. Cualquier otro ML NBA
        // con cuota > 2.05 sigue vetado por el Candado Anti-Underdog.
        // El Candado Matemático Universal (abajo) sigue aplicando.
        const isGap1AwayMl = pTypeUpper.includes('VISITANTE DIRECTO');
        if (isGap1AwayMl && aWin >= 62.0) {
          vote1Passed = true;
          vote1Reason = `Underdog visitante NBA validado por Modelo de Posesiones (Prob visitante: ${aWin.toFixed(1)}% >= 62.0%, cuota ${numericOdds.toFixed(2)}).`;
        } else {
          vote1Passed = false;
          vote1Reason = `⛔ Candado Anti-Underdog NBA: Cuota ${numericOdds.toFixed(2)} (> 2.05) en Moneyline directo. Proteger con Spread o Hándicap positivo.`;
        }
      } else {
        vote1Reason = `Margen de victoria directo sin ventaja matemática suficiente.`;
      }
    }
  }

  // Candado Matemático Universal: Ningún pick puede aprobar el Voto 1 (+EV) si su probabilidad real no supera la probabilidad implícita de la cuota
  const parsedProb = parseFloat(prob);
  if (vote1Passed && !isNaN(parsedProb) && numericOdds > 1.05) {
    const impliedProb = (1 / numericOdds) * 100;
    const realMathEdge = parsedProb - impliedProb;
    if (realMathEdge < 1.5) {
      vote1Passed = false;
      vote1Reason = `⛔ Veto Matemático (+EV): La probabilidad real (${parsedProb.toFixed(1)}%) no supera con margen la implícita de la cuota ${numericOdds.toFixed(2)} (${impliedProb.toFixed(1)}%).`;
    }
  }

  breakdown.push({
    name: 'Modelo Estructural (+EV)',
    passed: vote1Passed,
    icon: vote1Passed ? '✅' : '❌',
    reason: vote1Reason
  });

  // =========================================================================
  // VOTO 2: PRUEBA DE ESTRÉS ESTOCÁSTICA (MONTE CARLO 10,000 ITERACIONES)
  // =========================================================================
  let vote2Passed = false;
  let vote2Reason = '';

  if (mcStats && Number.isFinite(parseFloat(mcStats.stability)) && mcStats.risk) {
    const stability = parseFloat(mcStats.stability);
    const risk = mcStats.risk;

    if (stability >= 68 && risk === 'Bajo') {
      vote2Passed = true;
      vote2Reason = `Resistencia de Roca: ${stability}% de estabilidad sin colapsos de cola en 10k partidos.`;
    } else if (stability >= 58 && risk === 'Medio') {
      vote2Passed = true;
      vote2Reason = `Estabilidad Aceptable (${stability}%). Sensible a varianza controlada.`;
    } else {
      vote2Reason = `Rechazado por Varianza: Riesgo Alto (${stability}% de estabilidad). Riesgo de colapso excesivo.`;
    }
  } else {
    // Si no vino precalculado, abstención explícita (no regalar el voto)
    vote2Passed = null;
    vote2Reason = `Monte Carlo pendiente de ejecución o sin datos. Voto en abstención.`;
  }

  breakdown.push({
    name: 'Monte Carlo (10,000 Sims)',
    passed: vote2Passed,
    icon: vote2Passed ? '✅' : '❌',
    reason: vote2Reason
  });

  // =========================================================================
  // VOTO 3: FILTRO DE MERCADO, SHARP MONEY (OPEN VS CLOSE) Y MEMORIA HISTÓRICA
  // =========================================================================
  let vote3Passed = true;
  let vote3Reason = 'Validado por mercado sin trampas institucionales activas.';

  const mkt = match.market || {};
  const pickStr = (pick || '').toString().toLowerCase();
  const hNameLower = (match.home?.name || '').toLowerCase();
  const aNameLower = (match.away?.name || '').toLowerCase();

  const isOverPick = pTypeUpper.includes('OVER') || (pickStr.includes('over') && !pickStr.includes('under'));
  const isUnderPick = pTypeUpper.includes('UNDER') || pickStr.includes('under');
  const isBttsPick = pTypeUpper.includes('AMBOS ANOTAN') || pTypeUpper.includes('BTTS');
  const isTotalsMarket = isOverPick || isUnderPick || isBttsPick;

  let isHomeSidePick = false;
  let isAwaySidePick = false;
  if (!isTotalsMarket) {
    if (pickStr && hNameLower && pickStr.includes(hNameLower)) {
      isHomeSidePick = true;
    } else if (pickStr && aNameLower && pickStr.includes(aNameLower)) {
      isAwaySidePick = true;
    } else if (pTypeUpper.includes('LOCAL') || pickStr.includes('(1x)')) {
      isHomeSidePick = true;
    } else if (pTypeUpper.includes('VISITANTE') || pickStr.includes('(x2)')) {
      isAwaySidePick = true;
    } else if (sLower.includes('nfl')) {
      const expLead = parseFloat(probs.expectedHomeLead || 0);
      const vSpread = match.vegas?.spread !== undefined ? parseFloat(match.vegas.spread) : -3.5;
      isHomeSidePick = (expLead + vSpread) >= 0;
      isAwaySidePick = !isHomeSidePick;
    } else if (sLower.includes('mlb')) {
      const f5H = parseFloat(probs.f5?.homeMl || 50);
      const f5A = parseFloat(probs.f5?.awayMl || 50);
      isHomeSidePick = f5H >= f5A;
      isAwaySidePick = !isHomeSidePick;
    } else if (sLower.includes('nba') || sLower.includes('baloncesto') || sLower.includes('basket')) {
      const expSpread = parseFloat(probs.projectedSpread || 0);
      isHomeSidePick = expSpread >= 0;
      isAwaySidePick = !isHomeSidePick;
    } else {
      const hW = parseFloat(probs.homeWin || 50);
      const aW = parseFloat(probs.awayWin || 50);
      isHomeSidePick = hW >= aW;
      isAwaySidePick = !isHomeSidePick;
    }
  }

  // 1. Candado Anti-Longshot en alertas de Smart Money (<= 2.55)
  if ((pTypeUpper.includes('SMART MONEY') || mkt.isSteamMove) && numericOdds > 2.55) {
    vote3Passed = false;
    vote3Reason = `⛔ Falso Smart Money descartado: Cuota de longshot (${numericOdds.toFixed(2)} > 2.55) fuera de rango institucional.`;
  }

  let isAggressiveSharpRlmTrap = false;

  // 1b. CANDADO 5: VETO PREVENTIVO POR MOVIMIENTO ADVERSO DE MERCADO (Steam Contrario / Línea en Fuga)
  const openOdds = parseFloat(mkt.open || (isHomeSidePick ? mkt.openHome : mkt.openAway) || 0);
  const currentOdds = parseFloat(mkt.current || numericOdds || 0);
  if (openOdds >= 1.25 && currentOdds >= openOdds * 1.035) {
    vote3Passed = false;
    isAggressiveSharpRlmTrap = true;
    vote3Reason = `⛔ VETO DE FLUJO ADVERSO: Cuota depreciada de ${openOdds.toFixed(2)} a ${currentOdds.toFixed(2)} (+${((currentOdds/openOdds - 1)*100).toFixed(1)}%). El dinero profesional institucional entró en contra del pick.`;
  }

  // Veto si hay Steam institucional explícito a favor del rival
  if (mkt.isSteamMove && mkt.steamTeam) {
    const isSteamAgainstPick = (isHomeSidePick && !isTeamMatch(mkt.steamTeam, match.home?.name)) ||
                               (isAwaySidePick && !isTeamMatch(mkt.steamTeam, match.away?.name));
    if (isSteamAgainstPick) {
      vote3Passed = false;
      isAggressiveSharpRlmTrap = true;
      vote3Reason = `⛔ VETO DE STEAM CONTRARIO: Fuerte entrada de dinero institucional sobre el rival (${mkt.steamTeam}). Flujo adverso directo.`;
    }
  }

  // 2. Detector Avanzado de Reverse Line Movement (RLM) y Flujo Institucional
  const rlm = detectReverseLineMovement({ sport, match, pick, pickType });
  
  if (rlm.isTrapForPick) {
    vote3Passed = false;
    vote3Reason = `${rlm.badgeText}: ${rlm.reason}`;
    // RLM Agresivo en Pinnacle (> 4.0% en contra del pick o veto oficial de microestructura)
    const isPinnacleOrSharp = (match.market?.sharpBookmaker || match.market?.bookmaker || match.sharpBook || '').toLowerCase().includes('pinnacle') ||
                              (match.bookmaker || '').toLowerCase().includes('pinnacle') ||
                              match.market?.isPinnacle === true;
    const adverseMovementPct = Math.abs(parseFloat(match.market?.homeRisePct || match.market?.awayRisePct || match.market?.homeDropPct || match.market?.awayDropPct || 0));
    if (rlm.isVetoedByMarket || adverseMovementPct >= 4.0 || isPinnacleOrSharp) {
      isAggressiveSharpRlmTrap = true;
    }
  } else if (rlm.isRlmDetected && rlm.rlmType === 'FAVORABLE') {
    vote3Reason = `${rlm.badgeText}: ${rlm.reason}`;
  }

  // 3. Interceptor de Lesiones Críticas (KeyPlayerOut en NBA y NFL)
  let keyPlayerOutVeto = false;
  let keyPlayerOutReason = '';
  const isNflOrNba = sLower.includes('nfl') || sLower.includes('nba') || sLower.includes('baloncesto') || sLower.includes('basquetbol');
  
  if (isNflOrNba) {
    const rawInjuries = match.injuries || match.payload?.injuries || [];
    const extractConfirmedStars = (report) => (Array.isArray(report?.starAbsences)
      ? report.starAbsences.filter(p => !p?.status || ['out', 'ir', 'doubtful'].includes(String(p.status).toLowerCase()))
      : []);
    const homeSleeperStars = extractConfirmedStars(match.injuryIntelligence?.home);
    const awaySleeperStars = extractConfirmedStars(match.injuryIntelligence?.away);
    const isHomeKeyOut = Boolean(
      match.keyPlayerOut?.home ||
      match.home?.keyPlayerOut ||
      homeSleeperStars.length > 0 ||
      (Array.isArray(rawInjuries) && rawInjuries.some(inj => (inj.isKeyPlayer || inj.impact === 'HIGH' || inj.status === 'OUT') && isTeamMatch(inj.team, match.home?.name)))
    );
    const isAwayKeyOut = Boolean(
      match.keyPlayerOut?.away ||
      match.away?.keyPlayerOut ||
      awaySleeperStars.length > 0 ||
      (Array.isArray(rawInjuries) && rawInjuries.some(inj => (inj.isKeyPlayer || inj.impact === 'HIGH' || inj.status === 'OUT') && isTeamMatch(inj.team, match.away?.name)))
    );

    // Si apostamos al lado del equipo con su jugador estrella descartado (no contemplado en rating inicial)
    if (isHomeSidePick && isHomeKeyOut) {
      keyPlayerOutVeto = true;
      const starNames = homeSleeperStars.map(p => `${p.name} (${p.status})`).join(', ');
      keyPlayerOutReason = `⛔ VETO DE LESIÓN CRÍTICA (KeyPlayerOut): Jugador estelar descartado en ${match.home?.name || 'Local'}${starNames ? ` [${starNames}]` : ''} no contemplado en rating original.`;
    } else if (isAwaySidePick && isAwayKeyOut) {
      keyPlayerOutVeto = true;
      const starNames = awaySleeperStars.map(p => `${p.name} (${p.status})`).join(', ');
      keyPlayerOutReason = `⛔ VETO DE LESIÓN CRÍTICA (KeyPlayerOut): Jugador estelar descartado en ${match.away?.name || 'Visitante'}${starNames ? ` [${starNames}]` : ''} no contemplado en rating original.`;
    }

    if (keyPlayerOutVeto) {
      vote3Passed = false;
      vote3Reason = keyPlayerOutReason;
    }
  }

  // 4. Consulta de Memoria de Lecciones Aprendidas (history.js + Auditoría Telegram)
  try {
    const lessons = getAllLessons();
    const hName = (match.home?.name || '').toLowerCase();
    const aName = (match.away?.name || '').toLowerCase();

    const matchingTrap = lessons.find(l => {
      if (l.active === false) return false;
      if (l.sport && sport && l.sport !== sport) return false;
      const combinedText = [
        l.diagnosisText || '',
        l.lesson || '',
        l.learnedRule || '',
        l.actualResult || ''
      ].join(' ').toLowerCase();

      const lTeam = (l.team || '').toLowerCase();

      const matchesHome = Boolean(hName && (
        (lTeam && (hName.includes(lTeam) || lTeam.includes(hName))) ||
        (hName.length >= 4 && combinedText.includes(hName))
      ));
      const matchesAway = Boolean(aName && (
        (lTeam && (aName.includes(lTeam) || lTeam.includes(aName))) ||
        (aName.length >= 4 && combinedText.includes(aName))
      ));

      if (!matchesHome && !matchesAway) return false;

      // Si la lección fue por fallar como favorito pesado (-Pts) y hoy el pick es Hándicap Positivo (+Pts), no vetar
      const isProtectedDogPick = (
        pTypeUpper.includes('UNDERDOG') ||
        pTypeUpper.includes('HÁNDICAP POSITIVO') ||
        pTypeUpper.includes('NÚMERO CLAVE') ||
        pTypeUpper.includes('DOBLE OPORTUNIDAD')
      );
      const lessonWasHeavyFav = (l.predictedPick || '').includes('-') || combinedText.includes('favorito');
      if (isProtectedDogPick && lessonWasHeavyFav) return false;

      const hasTrapKeyword = (
        combinedText.includes('trampa') ||
        combinedText.includes('inflado') ||
        combinedText.includes('cuidado') ||
        combinedText.includes('precaución') ||
        combinedText.includes('advertencia') ||
        combinedText.includes('colapso') ||
        combinedText.includes('sobreestimó') ||
        combinedText.includes('fallo en') ||
        combinedText.includes('penalización')
      );

      return hasTrapKeyword;
    });

    if (matchingTrap && vote3Passed) {
      vote3Passed = false;
      const trapExplanation = matchingTrap.learnedRule || matchingTrap.diagnosisText || matchingTrap.lesson || 'Patrón recurrente de fallo en este equipo';
      vote3Reason = `⚠️ Veto por Memoria Forense (${matchingTrap.team}): "${trapExplanation.slice(0, 75)}..."`;
    }
  } catch (e) {
    // history fallback seguro
  }

  breakdown.push({
    name: 'Mercado & Microestructura',
    passed: vote3Passed,
    icon: vote3Passed ? '✅' : '❌',
    reason: vote3Reason
  });

  // =========================================================================
  // CÓMPUTO FINAL DEL VEREDICTO DE CONSENSO (CON CANDADO DE VETO FULMINANTE)
  // =========================================================================
  const votesActive = breakdown.filter(b => b.passed !== null);
  const votesPassed = votesActive.filter(b => b.passed === true).length;
  const totalVotes = votesActive.length;
  let verdict = 'VETADO';
  let badgeText = `${votesPassed}/${totalVotes} Votos (Veto por Discrepancia)`;
  let badgeColor = '#ef4444';

  // REGLA CRÍTICA DE VETO FULMINANTE:
  // Si Voto 1 y Voto 2 pasan, pero Voto 3 detecta RLM adverso en Pinnacle (> 4.0%) o KeyPlayerOut:
  // El Voto 3 aplica VETO FULMINANTE automático y tumba por completo la alerta,
  // impidiendo que califique por mayoría (2/3) engañosa.
  const hasFulminantVeto = !vote3Passed && (isAggressiveSharpRlmTrap || keyPlayerOutVeto);

  if (hasFulminantVeto) {
    verdict = 'VETADO';
    badgeText = `⛔ VETO FULMINANTE VOTO 3 (${keyPlayerOutVeto ? 'Lesión Crítica' : 'RLM Adverso Sharp'})`;
    badgeColor = '#b91c1c';
  } else if (votesPassed === totalVotes && totalVotes >= 2) {
    verdict = 'UNANIMIDAD_ELITE';
    badgeText = `${votesPassed}/${totalVotes} Votos (Unanimidad Élite)`;
    badgeColor = '#10b981';
  } else if (votesPassed >= 2) {
    verdict = 'CONSENSO_MAYORITARIO';
    badgeText = `${votesPassed}/${totalVotes} Votos (Consenso con Cobertura)`;
    badgeColor = '#f59e0b';
  }

  // Extraer probabilidad y cuota para el dimensionamiento exacto de Kelly
  let effectiveProb = prob;
  if (!effectiveProb) {
    if (probs.homeWin) effectiveProb = probs.homeWin;
    else if (probs.f5?.homeMl) effectiveProb = probs.f5.homeMl;
    else if (probs.homeCoverProb) effectiveProb = probs.homeCoverProb;
    else effectiveProb = 50;
  }

  let effectiveOdds = odds;
  if (!effectiveOdds) {
    effectiveOdds = match.market?.current || match.market?.homeOdds || match.vegas?.homeMl || '1.91';
  }

  // Detección de selección sobre jugador individual (Player Prop)
  const isProp = pTypeUpper.includes('PROP') || 
    pTypeUpper.includes('JUGADOR') || 
    pTypeUpper.includes('BASES TOTALES') || 
    pTypeUpper.includes('PONCHES') || 
    pTypeUpper.includes('TIROS A PUERTA') ||
    (typeof pick === 'string' && (
      pick.toLowerCase().includes('bases totales') || 
      pick.toLowerCase().includes('tiros a puerta') || 
      pick.toLowerCase().includes('ponches')
    ));

  // Detección de Player Prop Élite (Opción B: Escalonado hasta 1.5u)
  // 1. Abridores / Ponches (Strikeouts) con amplia muestra
  // 2. O Bateador / Prop con unanimidad (3/3)
  const isPitcherProp = pTypeUpper.includes('PONCHES') || (typeof pick === 'string' && pick.toLowerCase().includes('ponches'));
  const isUnanimous = votesPassed === totalVotes && totalVotes >= 2;
  const isEliteProp = isProp && (isPitcherProp || isUnanimous || votesPassed === 3);

  // Cálculo matemático del Criterio de Kelly Fraccional con blindaje escalonado (Opción B)
  const maxUnitsCap = isProp 
    ? (isEliteProp ? 1.5 : (isUnanimous ? 1.0 : 0.75)) 
    : (isUnanimous ? 2.0 : 1.0);
  const kellyFraction = isProp
    ? (isEliteProp ? 0.075 : (isUnanimous ? 0.05 : 0.035))
    : (isUnanimous ? 0.10 : 0.05);

  const recommendedStake = formatDynamicStake({
    prob: effectiveProb,
    odds: effectiveOdds,
    votesPassed,
    isProp,
    isEliteProp
  });

  const kellyData = calculateKellyStake(
    effectiveProb,
    effectiveOdds,
    kellyFraction,
    maxUnitsCap
  );

  return {
    votesPassed,
    isUnanimous,
    isProp,
    isEliteProp,
    verdict,
    badgeText,
    badgeColor,
    breakdown,
    recommendedStake,
    kellyData,
    rlmInfo: {
      ...rlm,
      isTrapForPick: rlm.isTrapForPick || isAggressiveSharpRlmTrap,
      isVetoedByMarket: rlm.isVetoedByMarket || isAggressiveSharpRlmTrap
    }
  };
}
