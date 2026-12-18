// src/utils/monteCarlo.js
// Motor Cuantitativo de Simulación Monte Carlo (10,000 iteraciones) & Calibración Bayesiana
// Diseñado para erradicar la sobreconfianza estadística y cuantificar el riesgo de cola (Tail Risk).

/**
 * Generador rápido de distribución de Poisson (Algoritmo de Knuth con aproximación Gaussiana para valores altos).
 */
function randomPoisson(lambda) {
  if (lambda <= 0) return 0;
  if (lambda < 25) {
    const L = Math.exp(-lambda);
    let k = 0;
    let p = 1;
    do {
      k++;
      p *= Math.random();
    } while (p > L);
    return k - 1;
  }
  // Aproximación Gaussiana para lambdas grandes
  const u1 = Math.random() || 0.0001;
  const u2 = Math.random();
  const z = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * z));
}

/**
 * Generador Normal Box-Muller.
 */
function randomNormal(mean = 0, stdDev = 1, random = Math.random) {
  const u1 = random() || 0.0001;
  const u2 = random();
  const z = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  return mean + z * stdDev;
}

/**
 * Calibración Bayesiana (Shrinkage hacia la media empírica).
 * En deportes profesionales, los favoritos con probabilidades proyectadas de 80%+
 * históricamente ganan entre el 68% y el 73% de las veces debido a la varianza inherente.
 * Esta función comprime los extremos para evitar sobre-apostar con Kelly inflado.
 */
const SPORT_PRIORS = {
  futbol_1x2: 46.0,    // Tasa base victoria directa favorito en casa
  futbol_btts: 52.0,    // Tasa base BTTS en ligas top
  futbol_dc: 72.0,      // Tasa base Doble Oportunidad favorito
  mlb_ml: 56.8,          // Tasa base ML favorito
  mlb_f5: 54.2,          // Tasa base F5 favorito
  nfl_ats: 51.5,         // Tasa base ATS (ni favorito ni underdog)
  nfl_totals: 50.0,      // Over/Under sin sesgo direccional
  nba_ats: 50.8,         // Tasa base ATS NBA
  nba_totals: 50.0,      // Over/Under NBA
  nba_ml: 67.5           // Tasa base ML favorito NBA
};

export function bayesianCalibrate(rawProb, sampleSize = 50, sport = 'mlb_ml') {
  const prior = SPORT_PRIORS[sport] || 50.0;
  // Confidence dinámico basado en tamaño muestral (más partidos = menos shrinkage)
  let shrinkage = Math.min(0.95, 0.60 + (sampleSize / 500));
  const p = Math.max(1, Math.min(99, parseFloat(rawProb) || prior));
  
  // Mayor compresión en extremos (> 75% o < 25%) donde el sesgo de sobreconfianza es más severo
  if (p > 75 || p < 25) {
    shrinkage = shrinkage * 0.88;
  }
  const calibrated = (p * shrinkage) + (prior * (1 - shrinkage));
  return Number(calibrated.toFixed(1));
}

/**
 * 1. SIMULACIÓN MONTE CARLO PARA FÚTBOL (10,000 Iteraciones)
 * Modela goles con inyección estocástica de tarjetas rojas y varianza de penales.
 */
export function simulateSoccerMatch(homeXg, awayXg, iterations = 10000) {
  const numIterations = (typeof iterations === 'number' && iterations > 0) ? iterations : 10000;
  const hLambda = Math.max(0.2, parseFloat(homeXg) || 1.35);
  const aLambda = Math.max(0.2, parseFloat(awayXg) || 1.05);

  let homeWins = 0;
  let draws = 0;
  let awayWins = 0;
  let over15 = 0;
  let over25 = 0;
  let over35 = 0;
  // Líneas altas (Fase 2, 2026-11-19): misma simulación, nuevos contadores.
  let over45 = 0;
  let over55 = 0;
  let over65 = 0;
  let btts = 0;
  let homeMinus15 = 0;
  let awayMinus15 = 0;
  let collapseEvents = 0; // Ocasiones en que el favorito proyectado no gana por eventos de varianza

  const isHomeFav = hLambda >= aLambda;

  for (let i = 0; i < numIterations; i++) {
    let curHLambda = hLambda;
    let curALambda = aLambda;

    // Varianza 1: Tarjetas Rojas (probabilidad ~10% por partido)
    const redRoll = Math.random();
    if (redRoll < 0.05) {
      // Roja local
      curHLambda *= 0.65;
      curALambda *= 1.25;
    } else if (redRoll < 0.10) {
      // Roja visitante
      curALambda *= 0.65;
      curHLambda *= 1.25;
    }

    // Varianza 2: Penal fortuito (~18% chance)
    if (Math.random() < 0.09) curHLambda += 0.4;
    if (Math.random() < 0.09) curALambda += 0.4;

    let hGoals = randomPoisson(curHLambda);
    let aGoals = randomPoisson(curALambda);

    // Aplicar corrección Dixon-Coles estocásticamente
    if (hGoals <= 1 && aGoals <= 1) {
      let dcAdj = 1.0;
      if (hGoals === 0 && aGoals === 0) dcAdj = 1 - (-0.15 * curHLambda * curALambda);
      else if (hGoals === 0 && aGoals === 1) dcAdj = 1 + (-0.15 * curHLambda);
      else if (hGoals === 1 && aGoals === 0) dcAdj = 1 + (-0.15 * curALambda);
      else if (hGoals === 1 && aGoals === 1) dcAdj = 1 - (-0.15);
      
      if (dcAdj < 1.0 && Math.random() > dcAdj) {
        // Rechazar este resultado y re-simular (rejection sampling)
        hGoals = randomPoisson(curHLambda);
        aGoals = randomPoisson(curALambda);
      }
    }

    const totalGoals = hGoals + aGoals;

    if (hGoals > aGoals) homeWins++;
    else if (hGoals === aGoals) draws++;
    else awayWins++;

    if (hGoals - aGoals >= 2) homeMinus15++;
    if (aGoals - hGoals >= 2) awayMinus15++;

    if (totalGoals > 1.5) over15++;
    if (totalGoals > 2.5) over25++;
    if (totalGoals > 3.5) over35++;
    if (totalGoals > 4.5) over45++;
    if (totalGoals > 5.5) over55++;
    if (totalGoals > 6.5) over65++;
    if (hGoals > 0 && aGoals > 0) btts++;

    // Medir colapso real del favorito (derrota directa = 1.0, empate = 0.45)
    if (isHomeFav) {
      if (hGoals < aGoals) collapseEvents += 1.0;
      else if (hGoals === aGoals) collapseEvents += 0.45;
    } else {
      if (aGoals < hGoals) collapseEvents += 1.0;
      else if (aGoals === hGoals) collapseEvents += 0.45;
    }
  }

  const hProb = Number(((homeWins / numIterations) * 100).toFixed(1));
  const dProb = Number(((draws / numIterations) * 100).toFixed(1));
  const aProb = Number(((awayWins / numIterations) * 100).toFixed(1));
  const o15Prob = Number(((over15 / numIterations) * 100).toFixed(1));
  const o25Prob = Number(((over25 / numIterations) * 100).toFixed(1));
  const o35Prob = Number(((over35 / numIterations) * 100).toFixed(1));
  const o45Prob = Number(((over45 / numIterations) * 100).toFixed(1));
  const o55Prob = Number(((over55 / numIterations) * 100).toFixed(1));
  const o65Prob = Number(((over65 / numIterations) * 100).toFixed(1));
  const bttsProb = Number(((btts / numIterations) * 100).toFixed(1));
  const hMinus15Prob = Number(((homeMinus15 / numIterations) * 100).toFixed(1));
  const aMinus15Prob = Number(((awayMinus15 / numIterations) * 100).toFixed(1));
  const collapseRate = Number(((collapseEvents / numIterations) * 100).toFixed(1));

  // Puntuación de Estabilidad (0 a 100) basada en el Coeficiente de Variación (CV) real
  const p1 = homeWins / numIterations;
  const pX = draws / numIterations;
  const p2 = awayWins / numIterations;
  const mean = (p1 + pX + p2) / 3;
  const variance = (Math.pow(p1 - mean, 2) + Math.pow(pX - mean, 2) + Math.pow(p2 - mean, 2)) / 3;
  const cv = Math.sqrt(variance) / mean; // Máx CV aprox 1.41 (100% win)
  // Escalar CV al rango 30-95
  const stabilityScore = Number(Math.max(30, Math.min(95, 30 + (cv / 1.41) * 65)).toFixed(0));

  // Estabilidad específica para Ambos Anotan (BTTS) cuando ambos equipos atacan
  const bttsStability = Number(Math.max(40, Math.min(92, bttsProb * 1.12)).toFixed(0));
  const bttsRisk = bttsStability >= 68 ? 'Bajo' : (bttsStability >= 58 ? 'Medio' : 'Alto');

  let riskLevel = 'Bajo';
  if (stabilityScore < 55 || collapseRate > 42) riskLevel = 'Alto';
  else if (stabilityScore < 68 || collapseRate > 32) riskLevel = 'Medio';

  return {
    iterations: numIterations,
    homeWinProb: hProb,
    drawProb: dProb,
    awayWinProb: aProb,
    over15Prob: o15Prob,
    over25Prob: o25Prob,
    over35Prob: o35Prob,
    over45Prob: o45Prob,
    over55Prob: o55Prob,
    over65Prob: o65Prob,
    bttsProb: bttsProb,
    homeMinus15Prob: hMinus15Prob,
    awayMinus15Prob: aMinus15Prob,
    calibratedHomeMinus15: bayesianCalibrate(hMinus15Prob, 40, 'futbol_1x2'),
    calibratedAwayMinus15: bayesianCalibrate(aMinus15Prob, 30, 'futbol_1x2'),
    calibratedHomeWin: bayesianCalibrate(hProb, 45, 'futbol_1x2'),
    calibratedAwayWin: bayesianCalibrate(aProb, 30, 'futbol_1x2'),
    calibratedBtts: bayesianCalibrate(bttsProb, 52, 'futbol_btts'),
    stabilityScore,
    bttsStability,
    bttsRisk,
    riskLevel,
    collapseRate,
    tailRiskAlert: collapseRate > 35 
      ? `⚠️ Varianza Elevada: Riesgo de colapso del favorito de ${collapseRate}% ante empates o rojas tempranas.` 
      : null
  };
}

/**
 * 2. SIMULACIÓN MONTE CARLO PARA BÉISBOL MLB (10,000 Iteraciones)
 * Aísla la estabilidad real de Primeros 5 Innings (F5), Hándicap +1.5 (Runline) y Colapsos del Bullpen en Innings 6-9.
 */
export function simulateMlbMatch(
  homeStarterWhip, awayStarterWhip,
  homeOps, awayOps,
  iterations = 10000,
  homeElo = 1500,
  awayElo = 1500
) {
  const numIterations = (typeof iterations === 'number' && iterations > 0) ? iterations : 10000;
  const hWhip = parseFloat(homeStarterWhip) || 1.30;
  const aWhip = parseFloat(awayStarterWhip) || 1.30;
  const hOps = parseFloat(homeOps) || 0.730;
  const aOps = parseFloat(awayOps) || 0.710;
  const eloDiff = (parseFloat(homeElo) || 1500) - (parseFloat(awayElo) || 1500);

  // Tasas de carreras esperadas por cada 5 innings (incluyendo diferencial de Elo y localía)
  const hF5Expected = Math.max(0.5, (hOps * 3.55 * aWhip * 0.78) + 0.10 + (eloDiff / 4000));
  const aF5Expected = Math.max(0.5, (aOps * 3.55 * hWhip * 0.78) - (eloDiff / 4000));

  let f5HomeWins = 0;
  let f5Ties = 0;
  let f5AwayWins = 0;
  let fullHomeWins = 0;
  let homePlus15Covers = 0;
  let awayPlus15Covers = 0;
  let bullpenFlips = 0; // Ocasiones en que el ganador de F5 se cae por culpa del relevo

  for (let i = 0; i < numIterations; i++) {
    // Simular F5 con abridores
    const hF5 = randomPoisson(hF5Expected);
    const aF5 = randomPoisson(aF5Expected);

    if (hF5 > aF5) f5HomeWins++;
    else if (hF5 === aF5) f5Ties++;
    else f5AwayWins++;

    // Simular Innings 6 a 9 con Bullpen (Inyección de Varianza de Relevo ~18% blowup)
    let hBullpen = randomPoisson(1.5);
    let aBullpen = randomPoisson(1.5);

    // Ruido de bullpen: bases por bolas o cuadrangulares tardíos
    if (Math.random() < 0.16) aBullpen += randomPoisson(1.8);
    if (Math.random() < 0.16) hBullpen += randomPoisson(1.8);

    const hTotal = hF5 + hBullpen;
    const aTotal = aF5 + aBullpen;

    const f5Leader = hF5 > aF5 ? 'home' : (aF5 > hF5 ? 'away' : 'tie');
    let fullWinner;
    let finalH = hTotal;
    let finalA = aTotal;
    if (hTotal > aTotal) {
      fullWinner = 'home';
    } else if (aTotal > hTotal) {
      fullWinner = 'away';
    } else {
      // Extra innings (normalmente se define por 1 carrera con corredor fantasma en 2da)
      if (Math.random() < 0.535) {
        fullWinner = 'home';
        finalH += 1;
      } else {
        fullWinner = 'away';
        finalA += 1;
      }
    }

    if (fullWinner === 'home') fullHomeWins++;
    if ((finalH + 1.5) > finalA) homePlus15Covers++;
    if ((finalA + 1.5) > finalH) awayPlus15Covers++;

    // Detectar si el bullpen arruinó la ventaja de F5
    if (f5Leader === 'home' && fullWinner === 'away') bullpenFlips++;
    if (f5Leader === 'away' && fullWinner === 'home') bullpenFlips++;
  }

  const f5HomeProb = Number(((f5HomeWins / numIterations) * 100).toFixed(1));
  const f5AwayProb = Number(((f5AwayWins / numIterations) * 100).toFixed(1));
  const f5ResolvedTotal = Math.max(1, f5HomeWins + f5AwayWins);
  const f5HomeMlSim = (f5HomeWins / f5ResolvedTotal) * 100;
  const f5AwayMlSim = (f5AwayWins / f5ResolvedTotal) * 100;
  const maxF5MlSim = Math.max(f5HomeMlSim, f5AwayMlSim);
  const maxF5NoLossPct = (Math.max(f5HomeWins + f5Ties, f5AwayWins + f5Ties) / numIterations) * 100;

  const fullHomeProb = Number(((fullHomeWins / numIterations) * 100).toFixed(1));
  const homePlus15Prob = Number(((homePlus15Covers / numIterations) * 100).toFixed(1));
  const awayPlus15Prob = Number(((awayPlus15Covers / numIterations) * 100).toFixed(1));
  const flipRate = Number(((bullpenFlips / numIterations) * 100).toFixed(1));

  // Estabilidad F5 Real: Basada en la ventaja monticular real (no solo en 100 - flipRate)
  const f5Stability = Number(Math.max(45, Math.min(92, (maxF5MlSim * 0.65) + (maxF5NoLossPct * 0.42) - (flipRate * 0.25))).toFixed(0));

  let bullpenRisk = 'Bajo';
  if (f5Stability < 58 || flipRate > 22) bullpenRisk = 'Alto';
  else if (f5Stability < 68 || flipRate > 16) bullpenRisk = 'Medio';

  return {
    iterations: numIterations,
    f5HomeWinProb: f5HomeProb,
    f5AwayWinProb: f5AwayProb,
    fullHomeWinProb: fullHomeProb,
    homePlus15Prob,
    awayPlus15Prob,
    calibratedF5Home: bayesianCalibrate(f5HomeMlSim, 50, 'mlb_f5'),
    calibratedF5Away: bayesianCalibrate(f5AwayMlSim, 50, 'mlb_f5'),
    calibratedFullHome: bayesianCalibrate(fullHomeProb, 50, 'mlb_ml'),
    bullpenFlipRate: flipRate,
    bullpenRisk,
    f5Stability,
    bullpenWarning: bullpenRisk === 'Alto'
      ? `⚠️ Alerta Bullpen: ${flipRate}% de riesgo de voltereta tardía en entradas 6-9. Se recomienda aislar apostando F5.`
      : null
  };
}

/**
 * 3. SIMULACIÓN MONTE CARLO PARA NFL (10,000 Iteraciones)
 * Modela dispersión de puntos con clusters en números clave (3 y 7) y varianza de entregas de balón.
 */
export function simulateNflMatch(
  expectedHomeLead,
  vegasSpread = -3.5,
  vegasTotal = 44.5,
  windMph = 0,
  iterations = 10000,
  isCollege = false
) {
  const isObj = typeof iterations === 'object' && iterations !== null;
  const numIterations = isObj
    ? (iterations.iterations || 10000)
    : ((typeof iterations === 'number' && iterations > 0) ? iterations : 10000);
  const lead = isObj && iterations.expectedHomeLead !== undefined
    ? parseFloat(iterations.expectedHomeLead)
    : (parseFloat(expectedHomeLead) || 0);
  const spread = Number.isFinite(parseFloat(vegasSpread)) ? parseFloat(vegasSpread) : -3.5;
  const total = parseFloat(vegasTotal) || (isCollege ? 53.5 : 44.5);
  const wind = parseFloat(windMph) || 0;
  const isCol = isObj ? Boolean(iterations.isCollege) : Boolean(isCollege);

  const seed = isObj && Number.isSafeInteger(iterations.seed) ? iterations.seed >>> 0 : null;
  let state = seed;
  const random = seed === null ? Math.random : () => {
    state = (Math.imul(1664525,state)+1013904223) >>> 0;
    return state / 4294967296;
  };
  let homeCovers = 0;
  let awayCovers = 0;
  let homeWins = 0;
  let overHits = 0;
  let keyNumberHits = 0; // Margen de exactamente 3 o 7
  let homeBlowoutLoss = 0;
  let awayBlowoutLoss = 0;

  // Penalización por viento en puntos totales si es estadio abierto
  const windPen = wind > 14 ? (wind - 14) * 0.35 : 0;
  const adjTotal = Math.max(25, total - windPen);
  const sigma = isCol ? 16.5 : 13.45;
  // R6 (Fase 4, 2026-11-24): dispersión de totales colegial 14.5 → 21.0
  // (DE observada NCAAF 21.43, §2.1 del informe forense). Solo totales: la
  // σ de margen (16.5/13.45) NO cambia. NFL queda en 9.8 (n=0, sin evidencia).
  // Nota: en el despacho, los totales NFL/NCAAF viven en gridiron.js
  // (calculateTotalOverUnderProbability); este σTot solo alimenta el
  // overProb del simulador web y la cobertura de spread no lo usa.
  const sigmaTot = isCol ? 21.0 : 9.8;
  const blowoutThresh = isCol ? 14.5 : 10.5;

  for (let i = 0; i < numIterations; i++) {
    // Varianza 1: Diferencial de puntos con distribución Normal (σ = 16.5 en Colegial / 13.45 en NFL)
    let simLead = randomNormal(lead, sigma, random);

    // Varianza 2: Entregas de balón inesperadas (Turnovers aleatorios: ~3.5-4.0 pts por pérdida)
    const toSwing = (random() - 0.5) * (isCol ? 2.5 : 2.2);
    simLead += toSwing * (isCol ? 4.0 : 3.5);

    // Cluster empírico en números clave (3 y 7 más acentuados en NFL, presentes pero más dispersos en Colegial)
    const rounded = Math.round(simLead);
    const keyProb3 = isCol ? 0.12 : 0.20;
    const keyProb7 = isCol ? 0.12 : 0.18;
    if (Math.abs(Math.abs(rounded) - 3) <= 1 && random() < keyProb3) simLead = rounded >= 0 ? 3 : -3;
    if (Math.abs(Math.abs(rounded) - 7) <= 1 && random() < keyProb7) simLead = rounded >= 0 ? 7 : -7;

    // Cobertura de spread
    const atsMargin = simLead + spread;
    if (atsMargin > 0) homeCovers++;
    else awayCovers++;

    // Medir riesgo de cola real (fallar el spread por más de blowoutThresh puntos en contra)
    if (atsMargin < -blowoutThresh) homeBlowoutLoss++;
    if (atsMargin > blowoutThresh) awayBlowoutLoss++;

    if (simLead > 0) homeWins++;

    const absMargin = Math.abs(Math.round(simLead));
    if (absMargin === 3 || absMargin === 7) keyNumberHits++;

    // Total de puntos simulado
    const simTotal = Math.max(16, randomNormal(adjTotal, sigmaTot, random));
    if (simTotal > total) overHits++;
  }

  const hCoverProb = Number(((homeCovers / numIterations) * 100).toFixed(1));
  const aCoverProb = Number(((awayCovers / numIterations) * 100).toFixed(1));
  const hWinProb = Number(((homeWins / numIterations) * 100).toFixed(1));
  const oProb = Number(((overHits / numIterations) * 100).toFixed(1));
  const keyHitRate = Number(((keyNumberHits / numIterations) * 100).toFixed(1));

  // El riesgo de colapso (upsetRate) se mide sobre el lado con ventaja ATS, nunca castigando que el underdog gane directo
  const relevantBlowoutEvents = hCoverProb >= aCoverProb ? homeBlowoutLoss : awayBlowoutLoss;
  const upsetRate = Number(((relevantBlowoutEvents / numIterations) * 100).toFixed(1));

  // Escala calibrada de estabilidad ATS (donde 56%+ de cover equivale a >=65% de estabilidad estructural)
  const maxCover = Math.max(hCoverProb, aCoverProb);
  const stabilityScore = Number(Math.min(92, Math.max(48, Math.round(maxCover * 1.16))).toFixed(0));

  let riskLevel = 'Bajo';
  if (upsetRate > (isCol ? 38 : 34) || stabilityScore < 58) riskLevel = 'Alto';
  else if (upsetRate > (isCol ? 28 : 25) || stabilityScore < 64) riskLevel = 'Medio';

  return {
    iterations: numIterations,
    seed,
    homeCoverProb: hCoverProb,
    awayCoverProb: aCoverProb,
    homeWinProb: hWinProb,
    overProb: oProb,
    underProb: Number((100 - oProb).toFixed(1)),
    calibratedHomeCover: bayesianCalibrate(hCoverProb, 50, 'nfl_ats'),
    calibratedAwayCover: bayesianCalibrate(aCoverProb, 50, 'nfl_ats'),
    keyNumberHitRate: keyHitRate,
    upsetRate,
    stabilityScore,
    riskLevel,
    keyNumberNotice: keyHitRate > 18 
      ? `📌 ${isCol ? 'Colegial FBS' : 'NFL'} - Densidad en Números Clave: ${keyHitRate}% de probabilidad en 3 o 7 pts.` 
      : null
  };
}

/**
 * 4. SIMULACIÓN MONTE CARLO PARA NBA (10,000 Iteraciones)
 * Basado en posesiones, dispersión de margen (σ = 11.2 pts) y dispersión de totales (σ = 17.5 pts).
 */
export function simulateNbaMatch(
  projectedLead = 0,
  vegasSpread = 0,
  vegasTotal = 224.5,
  iterations = 10000
) {
  const isObj = typeof iterations === 'object' && iterations !== null;
  const numIterations = isObj
    ? (iterations.iterations || 10000)
    : ((typeof iterations === 'number' && iterations > 0) ? iterations : 10000);
  const lead = isObj && iterations.projectedLead !== undefined
    ? parseFloat(iterations.projectedLead)
    : (parseFloat(projectedLead) || 0);
  const spread = parseFloat(vegasSpread) || 0;
  const total = parseFloat(vegasTotal) || 224.5;

  let homeCovers = 0;
  let awayCovers = 0;
  let homeWins = 0;
  let overHits = 0;
  let homeBlowoutLoss = 0;
  let awayBlowoutLoss = 0;

  const sigmaMargin = 11.2;
  const sigmaTotal = 17.5;
  const blowoutThresh = 15.0;

  for (let i = 0; i < numIterations; i++) {
    const simMargin = randomNormal(lead, sigmaMargin);
    const simTotal = Math.max(140, randomNormal(total, sigmaTotal));

    const atsMargin = simMargin + spread;
    if (atsMargin > 0) homeCovers++;
    else awayCovers++;

    if (simMargin > 0) homeWins++;
    if (simTotal > total) overHits++;

    if (atsMargin < -blowoutThresh) homeBlowoutLoss++;
    if (atsMargin > blowoutThresh) awayBlowoutLoss++;
  }

  const hCoverProb = Number(((homeCovers / numIterations) * 100).toFixed(1));
  const aCoverProb = Number(((awayCovers / numIterations) * 100).toFixed(1));
  const hWinProb = Number(((homeWins / numIterations) * 100).toFixed(1));
  const oProb = Number(((overHits / numIterations) * 100).toFixed(1));
  const uProb = Number((100 - oProb).toFixed(1));

  const relevantBlowouts = hCoverProb >= aCoverProb ? homeBlowoutLoss : awayBlowoutLoss;
  const upsetRate = Number(((relevantBlowouts / numIterations) * 100).toFixed(1));

  const maxCover = Math.max(hCoverProb, aCoverProb);
  const stabilityScore = Number(Math.min(92, Math.max(50, Math.round(maxCover * 1.15))).toFixed(0));

  let riskLevel = 'Bajo';
  if (upsetRate > 28 || stabilityScore < 60) riskLevel = 'Alto';
  else if (upsetRate > 20 || stabilityScore < 68) riskLevel = 'Medio';

  return {
    iterations: numIterations,
    homeCoverProb: hCoverProb,
    awayCoverProb: aCoverProb,
    homeWinProb: hWinProb,
    awayWinProb: Number((100 - hWinProb).toFixed(1)),
    overProb: oProb,
    underProb: uProb,
    calibratedHomeCover: bayesianCalibrate(hCoverProb, 50, 'nba_ats'),
    calibratedAwayCover: bayesianCalibrate(aCoverProb, 50, 'nba_ats'),
    upsetRate,
    stabilityScore,
    riskLevel
  };
}
