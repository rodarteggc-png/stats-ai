import React, { useState, useRef, useEffect } from "react";
import { toPng } from "html-to-image";
import { calculateMatchProbabilities, getFairOddsDecimal, calculatePropProbabilities } from "./utils/poisson";
import { calculateMlbProbabilities, isExtremeAltitudePark, calculateMlbTotalProbabilities } from "./utils/sabermetrics";
import { calculateNflProbabilities, calculateSpreadCoverProbability } from "./utils/gridiron";
import { calculateNbaProbabilities, getNbaTeamBaseline } from "./utils/hoops";
import { simulateSoccerMatch, simulateMlbMatch, simulateNflMatch, simulateNbaMatch } from "./utils/monteCarlo";
import { evaluateEnsembleConsensus } from "./utils/ensemble";
import { calculateKellyStake } from "./utils/kelly";
import { generateDailyMlbProps } from "./utils/mlbProps";
import { applyPlattCalibration } from "./utils/calibration";
import { evaluateCorrelatedCombo, getPairCorrelation } from "./utils/correlationMatrix";
import { detectReverseLineMovement } from "./utils/rlmDetector";
import { fetchMatchData, fetchDailySchedule, fetchNflWeekSchedule, checkOddsApiUsage, clearOddsCache, getOddsApiKeys } from "./services/sportsApi";
import { 
  getHistory, 
  savePrediction, 
  saveRadarOpportunities,
  autoSaveUnanimousPicks,
  saveParleyToHistory,
  updatePredictionStatus, 
  getStats, 
  getContextForPrompt,
  getLearnedAdjustmentsForMatch,
  diagnoseFailureWithAI,
  autoVerifyResultsWithAPIs,
  getAllLessons,
  deleteLesson,
  clearAllHistory
} from "./services/history";
import { runBatchMonteCarlo } from "./services/simulationBridge";
import { callGemini } from "./services/geminiClient";
import { fetchRealCorners, resolveCornersValue } from "./services/cornersClient";
const MODEL = "gemini-3.8-flash"; 

function buildSystemPrompt() {
  return [
    `Eres el Director Cuantitativo y Auditor Forense de Stats-AI Pro, combinando modelado matemático Monte Carlo con análisis de riesgo implacable ('Devil's Advocate / Stress Testing').`,
    `Te proporcionaré datos reales de partidos, la salida del motor matemático (Monte Carlo 10k, Poisson Bivariado, Sabermetría, Gridiron, RLM institucional) y las LECCIONES APRENDIDAS DE FALLOS ANTERIORES.`,
    `TU TAREA: Redactar un ANÁLISIS PROFUNDO DEL PICK EN 3 BLOQUES ESTRUCTURADOS Y EJECUTIVOS:`,
    `Usa emojis deportivos y un tono profesional, riguroso y analítico ('sharp investor').`,
    `[BLOQUE 1 - DIAGNÓSTICO CUANTITATIVO & RLM]: El Pick Recomendado, probabilidad calibrada por Platt Scaling (Monte Carlo 10k), cuota de valor (+EV), margen proyectado y detección de Dinero Inteligente (Reverse Line Movement / Sharp Money).`,
    `[BLOQUE 2 - STRESS TEST: ABOGADO DEL DIABLO]: Actúa como el más severo contradictor de la apuesta. Simula el peor escenario táctico (rotación, fatiga de calendario, expulsión, condición climática, trampa de mercado o desmotivación). Califica explícitamente el 'ÍNDICE DE FRAGILIDAD: [1 a 5]/5' (donde 1 es Blindado y 5 es Altamente Frágil) y explica qué evento imprevisto podría sabotear el pick.`,
    `[BLOQUE 3 - ESTRATEGIA DE INVERSIÓN & GESTIÓN KELLY]: Mercados alternos correlacionados (+EV), recomendación de tamaño de apuesta según Criterio de Kelly (unidades) ajustado según el Índice de Fragilidad.`,
    `Separa cada bloque usando estrictamente "---" en una línea nueva.`
  ].join("\n");
}

export default function App() {
  const [activeTab, setActiveTab] = useState("simulador");
  const [activeSport, setActiveSport] = useState("futbol"); 
  const [footballLeague, setFootballLeague] = useState("nfl"); // "nfl" | "ncaaf"
  const [ncaafFilter, setNcaafFilter] = useState("top25"); // "top25" | "all"
  
  // Simulador State
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [step, setStep] = useState("");
  const [analysisResult, setAnalysisResult] = useState(null);
  const cardRef = useRef(null);

  // Radar State
  const [radarLoading, setRadarLoading] = useState(false);
  const [radarResults, setRadarResults] = useState([]);
  const [radarDateRange, setRadarDateRange] = useState("hoy"); // hoy, manana, fin_de_semana
  const [radarFilter, setRadarFilter] = useState("all"); // "all" | "approved" | "unanimous" | "consensus"
  const [rawScheduleCount, setRawScheduleCount] = useState(0);
  const [parleyMode, setParleyMode] = useState("blindado"); // "blindado" o "alto_rendimiento"
  const [mlbPropsView, setMlbPropsView] = useState("partidos"); // "partidos" | "props"
  const [dailyMlbProps, setDailyMlbProps] = useState({ topStrikeouts: [], topTotalBases: [] });

  // History & Learning State
  const [history, setHistory] = useState([]);
  // Récord verificado del ledger publicado (mejora 5, 2026-11-10): se lee de
  // /record.json, generado por scripts/ledgerReport.mjs desde
  // data/pick_ledger.jsonl. Es el récord REAL (no el backtest del 83.9%).
  // Si el archivo no existe (dev local), la tarjeta simplemente no aparece.
  const [verifiedRecord, setVerifiedRecord] = useState(null);
  useEffect(() => {
    let cancelled = false;
    fetch('/record.json')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (!cancelled && data && data.overall) setVerifiedRecord(data); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const [lessons, setLessons] = useState([]);
  const [globalStats, setGlobalStats] = useState({ total: 0, won: 0, lost: 0, accuracy: 0, roi: 0 });
  const [diagnosingId, setDiagnosingId] = useState(null);

  // Settings State
  const [showSettings, setShowSettings] = useState(false);
  const [oddsApiKey, setOddsApiKey] = useState(() => getOddsApiKeys().join('\n'));
  const [oddsRemaining, setOddsRemaining] = useState(() => {
    const val = localStorage.getItem('fstats_odds_remaining');
    return val !== null ? parseInt(val, 10) : null;
  });
  const [oddsCapacity, setOddsCapacity] = useState(() => {
    const count = getOddsApiKeys().length || 1;
    return Math.max(1, count) * 500;
  });
  const [keyDetails, setKeyDetails] = useState([]);
  const [checkingQuota, setCheckingQuota] = useState(false);
  const [quotaCheckMsg, setQuotaCheckMsg] = useState("");
  const [failureInputs] = useState({});
  const [autoVerifying, setAutoVerifying] = useState(false);
  const [autoVerifyMsg, setAutoVerifyMsg] = useState("");
  const [saveActionMsg, setSaveActionMsg] = useState("");
  const [backgroundVerifiedBanner, setBackgroundVerifiedBanner] = useState(null);

  // Background Auto-Resolver & Sincronizador de Telegram al cargar la app
  useEffect(() => {
    checkOddsApiUsage().catch(() => {});
    autoVerifyResultsWithAPIs(null).then(res => {
      loadHistoryAndLessons();
      if (res && res.verifiedCount > 0) {
        setBackgroundVerifiedBanner({
          verifiedCount: res.verifiedCount,
          wonCount: res.wonCount || 0,
          lostCount: res.lostCount || 0,
          pushCount: res.pushCount || 0,
          message: res.message
        });
      }
    }).catch(err => {
      console.warn("Background auto-verify:", err);
    });
  }, []);

  // Auto-registro de apuestas enviadas desde alertas de Telegram (1-Click Bet Register)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const betDataRaw = params.get('regBet');
    if (betDataRaw) {
      try {
        const jsonStr = decodeURIComponent(escape(atob(betDataRaw)));
        const d = JSON.parse(jsonStr);
        const matchObj = {
          home: { name: d.home || 'Local' },
          away: { name: d.away || 'Visitante' },
          gameDate: d.date || new Date().toISOString(),
          league: d.league || 'Liga'
        };
        const saved = savePrediction(
          matchObj,
          { probs: { homeWin: parseFloat(d.prob) || 50 } },
          d.reason || 'Alerta de valor cuantitativo enviada a Telegram',
          d.pick,
          d.sport || 'futbol',
          d.odds || '1.90',
          '1.0'
        );
        loadHistoryAndLessons();
        if (saved) {
          setSaveActionMsg(`✅ ¡Apuesta de Telegram registrada en el Historial! "${d.pick}" a cuota ${d.odds} (Stake: 1.0u).`);
        } else {
          setSaveActionMsg(`ℹ️ Esta apuesta de Telegram ya estaba registrada previamente en tu Historial.`);
        }
        window.history.replaceState({}, document.title, window.location.pathname);
        setTimeout(() => setSaveActionMsg(""), 6000);
      } catch (err) {
        console.warn("Error decodificando apuesta de Telegram:", err);
      }
    }
  }, []);

  function handleSaveRadarToHistory() {
    const validOpps = radarResults.filter(r => r.tier !== 3);
    if (validOpps.length === 0) {
      alert("No hay oportunidades válidas (Tier 1 o Tier 2) para guardar.");
      return;
    }
    const count = saveRadarOpportunities(validOpps, activeSport);
    loadHistoryAndLessons();
    if (count > 0) {
      setSaveActionMsg(`✅ ¡${count} selecciones del Radar registradas en tu Historial como pendientes!`);
    } else {
      setSaveActionMsg(`ℹ️ Las selecciones del Radar ya estaban registradas en tu Historial.`);
    }
    setTimeout(() => setSaveActionMsg(""), 5000);
  }

  function handleSaveSingleOpp(opp) {
    const cardKelly = calculateKellyStake(parseFloat(opp.prob) || 50, parseFloat(opp.odds) || 1.90, 0.25);
    const stakeUnits = parseFloat(cardKelly.units) > 0 ? cardKelly.units : "1.0";
    const saved = savePrediction(
      opp.match,
      { probs: { homeWin: parseFloat(opp.prob) || 50 } },
      opp.reason || 'Oportunidad detectada en Radar Cuantitativo',
      opp.pick,
      activeSport,
      opp.odds,
      stakeUnits
    );
    loadHistoryAndLessons();
    if (saved) {
      setSaveActionMsg(`✅ Pick "${opp.pick}" guardado en el Historial (${stakeUnits}u stake).`);
    } else {
      setSaveActionMsg(`ℹ️ Este pick ya estaba registrado en tu Historial.`);
    }
    setTimeout(() => setSaveActionMsg(""), 4000);
  }

  function handleSaveProp(prop) {
    const cardKelly = calculateKellyStake(parseFloat(prop.prob) || 50, parseFloat(prop.marketOdds || prop.fairOdds || 1.90), 0.10, 1.5);
    const stakeUnits = parseFloat(cardKelly.units) > 0 ? cardKelly.units : "1.0";
    const fakeMatch = {
      id: prop.matchId || `prop-${Date.now()}`,
      gameDate: prop.gameDate || new Date().toISOString(),
      sport: 'mlb',
      home: { name: prop.team || 'Local' },
      away: { name: prop.opponent || 'Visitante' }
    };
    const saved = savePrediction(
      fakeMatch,
      { probs: { homeWin: parseFloat(prop.prob) || 50 } },
      prop.reason || 'Prop de micro-nivel Statcast (Ponches / Bases Totales)',
      prop.fullPick,
      'mlb',
      prop.marketOdds || prop.fairOdds,
      stakeUnits
    );
    loadHistoryAndLessons();
    if (saved) {
      setSaveActionMsg(`✅ Prop "${prop.fullPick}" guardado en el Historial (${stakeUnits}u stake).`);
    } else {
      setSaveActionMsg(`ℹ️ Este prop ya estaba registrado en tu Historial.`);
    }
    setTimeout(() => setSaveActionMsg(""), 4000);
  }

  function handleSaveParleyToHistory(selections, parleyStake = "1.0") {
    if (!selections || selections.length === 0) return;
    const count = saveParleyToHistory(selections, activeSport, parleyStake);
    loadHistoryAndLessons();
    if (count > 0) {
      setSaveActionMsg(`✅ ¡Parley guardado con éxito! Se registraron ${count} selecciones en el Historial (Stake Kelly: ${parleyStake}u).`);
    } else {
      setSaveActionMsg(`ℹ️ Las selecciones de este parley ya estaban registradas en el Historial.`);
    }
    setTimeout(() => setSaveActionMsg(""), 5000);
  }

  // NFL Weeks State
  const [nflWeekNumber, setNflWeekNumber] = useState(null); // null = semana actual
  const [nflWeekData, setNflWeekData] = useState(null); // { weekNumber, seasonYear, games[] }
  const [nflWeekLoading, setNflWeekLoading] = useState(false);
  const [nflWeekLoadedAt, setNflWeekLoadedAt] = useState(null); // hora de la última carga exitosa (prueba visible de recarga)
  const [nflWeekError, setNflWeekError] = useState(""); // error de carga (antes fallaba en silencio)

  useEffect(() => {
    const handleUsage = (e) => {
      if (e.detail) {
        setOddsRemaining(e.detail.remaining);
        setOddsUsed(e.detail.used);
        if (e.detail.totalCapacity) setOddsCapacity(e.detail.totalCapacity);
        if (e.detail.keyDetails) setKeyDetails(e.detail.keyDetails);
      }
    };
    window.addEventListener('fstats_odds_usage_updated', handleUsage);
    return () => window.removeEventListener('fstats_odds_usage_updated', handleUsage);
  }, []);

  async function handleCheckQuota(keyToTest = null) {
    setCheckingQuota(true);
    setQuotaCheckMsg("");
    try {
      const res = await checkOddsApiUsage(keyToTest || oddsApiKey);
      if (res && res.success) {
        setOddsRemaining(res.remaining);
        setOddsUsed(res.used);
        setOddsCapacity(res.totalCapacity);
        if (res.keyDetails) setKeyDetails(res.keyDetails);
        setQuotaCheckMsg(`✅ Conexión exitosa: ${res.remaining} consultas restantes disponibles de ${res.totalCapacity} (${res.keysCount} ${res.keysCount === 1 ? 'llave registrada' : 'llaves en el pool'}).`);
      } else {
        setQuotaCheckMsg(`⚠️ No se pudo verificar la llave: ${res?.error || "Error de red o API key inválida"}`);
      }
    } catch (err) {
      setQuotaCheckMsg(`❌ Error: ${err.message}`);
    } finally {
      setCheckingQuota(false);
    }
  }

  useEffect(() => {
    loadHistoryAndLessons();
    setAnalysisResult(null); 
    setRadarResults([]);
    setRawScheduleCount(0);
    setAutoVerifyMsg("");
    if (activeTab === 'simulador' && !analysisResult) setQuery("");
    if (activeTab === 'radar') {
      runRadar();
    }
  }, [activeTab, activeSport, footballLeague, ncaafFilter]);

  function loadHistoryAndLessons() {
    setHistory(getHistory(activeSport));
    setLessons(getAllLessons(activeSport));
    setGlobalStats(getStats(activeSport));
  }

  async function handleAutoVerify() {
    setAutoVerifying(true);
    setAutoVerifyMsg("Conectando con APIs oficiales para consultar marcadores finales...");
    try {
      const res = await autoVerifyResultsWithAPIs(activeSport);
      setAutoVerifyMsg(res.message);
      loadHistoryAndLessons();
    } catch (err) {
      setAutoVerifyMsg("Error al auto-verificar: " + err.message);
    } finally {
      setAutoVerifying(false);
    }
  }

  async function handleMarkStatus(id, status) {
    const item = (history || []).find(h => h.id === id);
    const existingClosing = item?.closingOdds || '';
    const closingInput = prompt(`Paso 11 Post-Partido: Ingresa la Cuota de Cierre (Closing Line / Pinnacle):`, existingClosing);
    const closingOdds = closingInput ? parseFloat(closingInput) : (existingClosing ? parseFloat(existingClosing) : null);

    if (status === 'lost') {
      const details = failureInputs[id] || prompt("¿Qué ocurrió en el partido? (Ej. Perdió 0-1, Expulsión min 25, Colapso de relevistas):") || "Derrota o fallo de línea";
      updatePredictionStatus(id, 'lost', details, closingOdds);
      loadHistoryAndLessons();
      handleDiagnose(id, details);
    } else {
      updatePredictionStatus(id, status, '', closingOdds);
      loadHistoryAndLessons();
    }
  }

  async function handleDiagnose(id, details = '') {
    setDiagnosingId(id);
    try {
      await diagnoseFailureWithAI(id, details || failureInputs[id] || "Fallo del pick recomendado");
      loadHistoryAndLessons();
    } catch (err) {
      alert("Error al diagnosticar con IA: " + err.message);
    } finally {
      setDiagnosingId(null);
    }
  }

  function handleDeleteLesson(lessonId) {
    if (confirm("¿Eliminar este aprendizaje de la memoria del sistema?")) {
      deleteLesson(lessonId);
      loadHistoryAndLessons();
    }
  }

  async function loadNflWeek(week = null, options = {}) {
    // force=true (botón "Cargar Semana") recarga sin usar cachés: antes la
    // recarga devolvía datos cacheados en milisegundos y React ni pintaba
    // el estado de carga, así que el botón parecía muerto.
    const force = options.force === true;
    setNflWeekLoading(true);
    setNflWeekError("");
    try {
      const data = await fetchNflWeekSchedule(week, { force });
      setNflWeekData(data);
      setNflWeekNumber(data.weekNumber);
      setNflWeekLoadedAt(new Date());

      // Auto-evaluar y guardar en Historial y Memoria los mejores picks semanales con Unanimidad 3/3
      if (data && Array.isArray(data.games) && data.games.length > 0) {
        const weekOpps = [];
        for (const g of data.games) {
          const a = getNflGameAnalysis(g);
          if (a.confidence === "ALTA") {
            const vegasSpread = g.vegas?.spread !== undefined ? g.vegas.spread : -3.5;
            const vegasTotal = g.vegas?.overUnder !== undefined ? g.vegas.overUnder : 44.5;
            const windMph = g.weather?.windMph || 0;
            const mcNfl = simulateNflMatch(a.expectedHomeLead, vegasSpread, vegasTotal, windMph, 10000);
            const isDogPick = a.pickType === 'underdog';
            const coverProb = Math.max(a.homeWin, a.awayWin, 58.0);
            const opp = {
              match: g,
              probs: { homeWin: a.homeWin, awayWin: a.awayWin, expectedHomeLead: a.expectedHomeLead },
              mcStats: { stability: mcNfl.stabilityScore, risk: mcNfl.riskLevel },
              tier: 1,
              type: isDogPick ? '🛡️ HÁNDICAP POSITIVO NFL (UNDERDOG PROTEGIDO)' : '🏈 VENTAJA CONTRA EL SPREAD (NFL)',
              pick: `${a.pick.team} ${a.pick.detail} (${a.pick.type})`,
              prob: `${coverProb.toFixed(1)}%`,
              odds: "1.91",
              edgeVal: Math.max(4.5, Math.abs(a.expectedHomeLead + vegasSpread) * 1.5)
            };
            opp.consensus = evaluateEnsembleConsensus({
              sport: 'nfl',
              match: g,
              probs: opp.probs,
              mcStats: opp.mcStats,
              pickType: opp.type,
              pick: opp.pick,
              edgeVal: opp.edgeVal,
              prob: opp.prob,
              odds: opp.odds
            });
            weekOpps.push(opp);
          }
        }
        const autoSaved = autoSaveUnanimousPicks(weekOpps, 'nfl');
        if (autoSaved.savedCount > 0) {
          loadHistoryAndLessons();
          setSaveActionMsg(`🧠 NFL Semana ${data.weekNumber}: ${autoSaved.savedCount} pick(s) de Confianza Alta (Unanimidad 3/3) se guardaron automáticamente en Historial y Auditoría.`);
          setTimeout(() => setSaveActionMsg(""), 7000);
        }
      }
    } catch (err) {
      console.error("Error al cargar semana NFL:", err);
      setNflWeekError(err?.message || "No se pudo cargar la semana NFL");
    } finally {
      setNflWeekLoading(false);
    }
  }

  function getNflGameAnalysis(game, homePenalty = 0, awayPenalty = 0) {
    const vegasTotal = game.vegas?.overUnder !== undefined ? game.vegas.overUnder : (game.market?.vegasOverUnder || null);
    const windMph = game.weather?.windMph || 0;
    const probs = calculateNflProbabilities(
      game.home.ypp, game.home.turnoverDiff,
      game.away.ypp, game.away.turnoverDiff,
      homePenalty, awayPenalty,
      game.vegas.spread,
      game.home.epaNet, game.away.epaNet,
      vegasTotal,
      windMph
    );
    const hWin = parseFloat(probs.homeWin);
    const aWin = parseFloat(probs.awayWin);
    const modelSpread = parseFloat(probs.predictedSpread);
    const expectedHomeLead = -modelSpread;
    const vegasSpread = game.vegas.spread;
    const homeCoversVegas = (expectedHomeLead + vegasSpread) > 0;
    
    // Calcular la ventaja (Value) real en puntos respecto a Vegas
    const homeSpreadValue = expectedHomeLead - (-vegasSpread);
    const awaySpread = -vegasSpread;
    const homeSpreadFmt = vegasSpread > 0 ? `+${vegasSpread}` : `${vegasSpread}`;
    const awaySpreadFmt = awaySpread > 0 ? `+${awaySpread}` : `${awaySpread}`;
    
    // Determinar el pick principal considerando EV (Expected Value) y Veto Preventivo de Spreads Pesados (> 7.5 pts)
    let pick, pickType, confidence, evMessage;
    const isHeavySpread = Math.abs(vegasSpread) > 7.5;
    
    if (homeSpreadValue >= 3.5 && (vegasSpread > 0 || !isHeavySpread)) {
      pick = { team: game.home.name, abbr: game.home.abbr, type: vegasSpread > 0 ? "Protección Underdog" : "EV+ Spread Local", detail: homeSpreadFmt };
      pickType = vegasSpread > 0 ? "underdog" : "ev_plus";
      confidence = "ALTA";
      evMessage = `+${homeSpreadValue.toFixed(1)} pts de Valor vs Vegas`;
    } else if (homeSpreadValue <= -3.5 && (awaySpread > 0 || !isHeavySpread)) {
      pick = { team: game.away.name, abbr: game.away.abbr, type: awaySpread > 0 ? "Protección Underdog" : "EV+ Spread Visita", detail: awaySpreadFmt };
      pickType = awaySpread > 0 ? "underdog" : "ev_plus";
      confidence = "ALTA";
      evMessage = `+${Math.abs(homeSpreadValue).toFixed(1)} pts de Valor vs Vegas`;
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
    
    return {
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

  async function runRadar() {
    setRadarLoading(true);
    setRadarResults([]);
    try {
      const targetSport = (activeSport === 'nfl' && footballLeague === 'ncaaf') ? 'ncaaf' : activeSport;
      const schedule = await fetchDailySchedule(targetSport, radarDateRange, { top25Only: ncaafFilter === 'top25' });
      setRawScheduleCount(schedule.length);

      if (activeSport === 'mlb') {
        const propsObj = generateDailyMlbProps(schedule);
        setDailyMlbProps(propsObj);
      }

      // Filtrar partidos que ya terminaron
      const activeSchedule = schedule.filter(match => {
        if (match.isCompleted) return false;
        
        // Backup: Si la API tarda en actualizar el estado, asumimos que después de 4 horas ya terminó.
        const diffHours = (new Date() - new Date(match.gameDate)) / (1000 * 60 * 60);
        if (diffHours > 4.5) return false;

        return true;
      });

      // Preparar lote de simulación asíncrona en segundo plano (Web Worker con fallback automático)
      const mcBatchItems = activeSchedule.map(m => {
        const mKey = m.id || `${m.home?.name}_${m.away?.name}`;
        if (activeSport === 'futbol') {
          return { id: mKey, sport: 'futbol', params: { homeXg: m.home?.xG, awayXg: m.away?.xG, iterations: 10000 } };
        } else if (activeSport === 'mlb') {
          return {
            id: mKey, sport: 'mlb',
            params: {
              homeWhip: m.home?.pitcher?.whip,
              awayWhip: m.away?.pitcher?.whip,
              homeOps: m.home?.ops,
              awayOps: m.away?.ops,
              iterations: 10000,
              homeElo: m.home?.elo,
              awayElo: m.away?.elo
            }
          };
        } else if (activeSport === 'nfl') {
          const isCol = m.isCollege || m.sport === 'ncaaf' || footballLeague === 'ncaaf';
          const spread = m.vegas?.spread !== undefined ? m.vegas.spread : -3.5;
          const total = m.vegas?.overUnder !== undefined ? m.vegas.overUnder : (isCol ? 52.5 : 44.5);
          const wind = m.weather?.windMph || 0;
          return { id: mKey, sport: isCol ? 'ncaaf' : 'nfl', params: { lead: 0, spread, total, wind, iterations: 10000, isCollege: isCol } };
        } else if (activeSport === 'nba') {
          const spread = m.spread !== undefined && m.spread !== null ? m.spread : (m.odds?.spread !== undefined ? m.odds.spread : 0);
          const total = m.total !== undefined && m.total !== null ? m.total : (m.odds?.overUnder !== undefined ? m.odds.overUnder : 224.5);
          return { id: mKey, sport: 'nba', params: { lead: 0, spread, total, iterations: 10000 } };
        }
        return null;
      }).filter(Boolean);

      const mcResultsMap = await runBatchMonteCarlo(mcBatchItems);
      let opportunities = [];

      for (const matchData of activeSchedule) {
        const mKey = matchData.id || `${matchData.home?.name}_${matchData.away?.name}`;
        const learned = await getLearnedAdjustmentsForMatch(matchData);

        if (activeSport === 'futbol') {
          const probs = calculateMatchProbabilities(
            matchData.home.xG, matchData.away.xG, 
            matchData.home.elo, matchData.away.elo, 
            matchData.home.daysRest, matchData.away.daysRest,
            learned.homePenalty, learned.awayPenalty
          );
          const mc = mcResultsMap[mKey] || simulateSoccerMatch(matchData.home?.xG, matchData.away?.xG, 10000);
          
          const hWin = parseFloat(probs.homeWin);
          const aWin = parseFloat(probs.awayWin);
          const drWin = parseFloat(probs.draw);
          const o15 = parseFloat(probs.over15);
          const o25 = parseFloat(probs.over25);
          const o35 = parseFloat(probs.over35 || 0);
          const bttsYes = parseFloat(mc.calibratedBtts || probs.bttsYes);
          const hXg = parseFloat(matchData.home.xG || 1.25);
          const aXg = parseFloat(matchData.away.xG || 1.10);
          const totalXG = (hXg + aXg).toFixed(2);

          const hasRealOdds = Boolean(matchData.market?.hasRealOdds && matchData.market?.homeOdds && matchData.market?.awayOdds);
          const homeOddsNum = parseFloat(matchData.market?.homeOdds || getFairOddsDecimal(probs.homeWin));
          const awayOddsNum = parseFloat(matchData.market?.awayOdds || getFairOddsDecimal(probs.awayWin));

          const vegasImpliedHome = hasRealOdds ? (1 / homeOddsNum) * 100 : hWin;
          const vegasImpliedAway = hasRealOdds ? (1 / awayOddsNum) * 100 : aWin;

          const homeEV = hasRealOdds ? (hWin - vegasImpliedHome) : 0;
          const awayEV = hasRealOdds ? (aWin - vegasImpliedAway) : 0;

          // 1. Detección de Smart Money REAL (Steam Move >= 5% solo en favoritos o competitivos <= 2.40)
          if (matchData.market?.isSteamMove) {
            const teamFavored = matchData.market.steamTeam || matchData.home.name;
            const steamIsHome = teamFavored === matchData.home.name;
            const steamOdds = parseFloat(matchData.market.current) || 1.90;
            const dropPct = matchData.market.steamDropPct || "5.0";
            const dcProb = steamIsHome ? parseFloat(probs.doubleChance.dc1X) : parseFloat(probs.doubleChance.dcX2);
            const dcOdds = steamIsHome ? probs.doubleChance.odds1X : probs.doubleChance.oddsX2;

            if (steamOdds <= 2.40 && dcProb >= 64) {
              opportunities.push({
                match: matchData,
                probs,
                mcStats: { stability: mc.stabilityScore, risk: mc.riskLevel },
                tier: 1,
                type: `⚠️ SMART MONEY (STEAM -${dropPct}%)`,
                pick: `${teamFavored} o Empate (${steamIsHome ? '1X' : 'X2'})`,
                reason: matchData.market.steamDetails || `Movimiento institucional hacia ${teamFavored}. La cuota cayó de ${matchData.market.open} a ${matchData.market.current} (-${dropPct}%). Protegido con Doble Oportunidad.`,
                prob: `${dcProb.toFixed(0)}%`,
                odds: dcOdds,
                edgeVal: parseFloat(dropPct),
                color: "#f59e0b",
                meta: `Steam Move: ${matchData.market.open} -> ${matchData.market.current} (-${dropPct}%)`
              });
            }
          }
          // 2. Valor Esperado en Favorito o Paridad (Candado Anti-Underdog: cuota <= 2.05 para 1X2 directo)
          else if (hasRealOdds && homeEV >= 5.0 && hWin >= 49 && homeOddsNum <= 2.05) {
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mc.stabilityScore, risk: mc.riskLevel },
              tier: 1,
              type: '💰 ALERTA DE VALOR (EV+)',
              pick: `Victoria ${matchData.home.name} (1X2)`,
              reason: `El modelo arroja ${hWin.toFixed(0)}% basado en xG vivo de ${matchData.home.xG}, mientras Vegas paga cuota ${matchData.market.homeOdds} (${vegasImpliedHome.toFixed(0)}% implícito). Ventaja matemática sobre favorito/local de +${homeEV.toFixed(1)}%.`,
              prob: `${hWin.toFixed(0)}%`,
              odds: matchData.market.homeOdds,
              edgeVal: homeEV,
              color: "#14b8a6",
              meta: `Edge: +${homeEV.toFixed(1)}% vs Vegas`
            });
          }
          else if (hasRealOdds && awayEV >= 5.0 && aWin >= 49 && awayOddsNum <= 2.05) {
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mc.stabilityScore, risk: mc.riskLevel },
              tier: 1,
              type: '💰 ALERTA DE VALOR (EV+)',
              pick: `Victoria ${matchData.away.name} (1X2)`,
              reason: `Favorito visitante con respaldo estadístico (Cuota ${matchData.market.awayOdds} = ${vegasImpliedAway.toFixed(0)}%). xG proyecta un ${aWin.toFixed(0)}% de probabilidad real. Edge: +${awayEV.toFixed(1)}%.`,
              prob: `${aWin.toFixed(0)}%`,
              odds: matchData.market.awayOdds,
              edgeVal: awayEV,
              color: "#14b8a6",
              meta: `Edge: +${awayEV.toFixed(1)}% vs Vegas`
            });
          }
          // 3. Hándicap Protegido para No-Favoritos Competitivos (Cuota 2.06 a 2.65 -> se convierte en 1X / X2)
          else if (
            hasRealOdds &&
            homeOddsNum > 2.05 && homeOddsNum <= 2.65 &&
            homeEV >= 4.0 &&
            parseFloat(probs.doubleChance.dc1X) >= 66 &&
            (matchData.home.elo - matchData.away.elo) >= -65 &&
            (hXg - aXg) >= -0.20
          ) {
            const dcProb = parseFloat(probs.doubleChance.dc1X);
            const dcOdds = probs.doubleChance.odds1X;
            const dcImplied = (1 / parseFloat(dcOdds)) * 100;
            const dcEdge = Math.max(3.5, dcProb - dcImplied);
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mc.stabilityScore, risk: mc.riskLevel },
              tier: 1,
              type: '🛡️ HÁNDICAP PROTEGIDO (+0.5 / DOBLE OPORTUNIDAD)',
              pick: `${matchData.home.name} o Empate (1X)`,
              reason: `Candado Anti-Underdog activo: En lugar de arriesgar al local no-favorito directo (@${homeOddsNum.toFixed(2)}), aseguramos el Hándicap +0.5 (1X) con ${dcProb.toFixed(0)}% de probabilidad real cobrando tanto con victoria como con empate.`,
              prob: `${dcProb.toFixed(0)}%`,
              odds: dcOdds,
              edgeVal: dcEdge,
              color: "#10b981",
              meta: `Hándicap +0.5 (1X) | Cobertura: ${dcProb.toFixed(0)}%`
            });
          }
          else if (
            hasRealOdds &&
            awayOddsNum > 2.05 && awayOddsNum <= 2.65 &&
            awayEV >= 4.0 &&
            parseFloat(probs.doubleChance.dcX2) >= 66 &&
            (matchData.away.elo - matchData.home.elo) >= -50 &&
            (aXg - hXg) >= -0.15
          ) {
            const dcProb = parseFloat(probs.doubleChance.dcX2);
            const dcOdds = probs.doubleChance.oddsX2;
            const dcImplied = (1 / parseFloat(dcOdds)) * 100;
            const dcEdge = Math.max(3.5, dcProb - dcImplied);
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mc.stabilityScore, risk: mc.riskLevel },
              tier: 1,
              type: '🛡️ HÁNDICAP PROTEGIDO (+0.5 / DOBLE OPORTUNIDAD)',
              pick: `${matchData.away.name} o Empate (X2)`,
              reason: `Candado Anti-Underdog activo: En lugar de arriesgar visita directa (@${awayOddsNum.toFixed(2)}), protegemos con Hándicap +0.5 (X2) respaldado por ${aXg} xG y ${dcProb.toFixed(0)}% de cobertura.`,
              prob: `${dcProb.toFixed(0)}%`,
              odds: dcOdds,
              edgeVal: dcEdge,
              color: "#10b981",
              meta: `Hándicap +0.5 (X2) | Cobertura: ${dcProb.toFixed(0)}%`
            });
          }
          // 4. Mercado Protegido por Alto Empate (Doble Oportunidad / DNB) -> Tasa de Acierto 68%+
          else if (drWin >= 26 && (hWin >= 42 || aWin >= 42)) {
            const isHome = hWin >= aWin;
            const chosenTeam = isHome ? matchData.home.name : matchData.away.name;
            const rawTeamOdds = isHome ? homeOddsNum : awayOddsNum;
            const dcProb = parseFloat(isHome ? probs.doubleChance.dc1X : probs.doubleChance.dcX2);
            const dcOdds = isHome ? probs.doubleChance.odds1X : probs.doubleChance.oddsX2;

            if (rawTeamOdds <= 2.50 && dcProb >= 68) {
              opportunities.push({
                match: matchData,
                probs,
                mcStats: { stability: mc.stabilityScore, risk: mc.riskLevel },
                tier: 1,
                type: '🛡️ MERCADO PROTEGIDO (ALTA EFECTIVIDAD)',
                pick: `${chosenTeam} o Empate (${isHome ? '1X' : 'X2'})`,
                reason: `Riesgo de empate elevado (${drWin}%). Se activa Doble Oportunidad para garantizar el cobro aún con empate final.`,
                prob: `${dcProb.toFixed(0)}%`,
                odds: dcOdds,
                edgeVal: Math.max(3.8, dcProb - 64),
                color: "#10b981",
                meta: `Acierto Estimado: ${dcProb.toFixed(0)}%`
              });
            }
          }
          // 5. Ventaja Dominante Directa (Tier 1 - solo favoritos con cuota <= 1.95)
          else if (hWin >= 57 && homeOddsNum <= 1.95 && (!hasRealOdds || homeEV >= 2.5)) {
            const effEdge = hasRealOdds ? homeEV : Math.max(3.5, hWin - 53);
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mc.stabilityScore, risk: mc.riskLevel },
              tier: 1,
              type: '💎 VICTORIA LOCAL',
              pick: `Victoria ${matchData.home.name} (1X2)`,
              reason: `Dominio proyectado con ${matchData.home.xG} xG local frente a ${matchData.away.xG} visitante y Elo superior (${matchData.home.elo} vs ${matchData.away.elo}). Edge de +${effEdge.toFixed(1)}%.`,
              prob: `${hWin.toFixed(0)}%`,
              odds: matchData.market?.homeOdds || getFairOddsDecimal(probs.homeWin),
              edgeVal: effEdge,
              color: "#3b82f6",
              meta: `Edge: +${effEdge.toFixed(1)}% | Win: ${hWin.toFixed(0)}%`
            });
          }
          else if (aWin >= 56 && awayOddsNum <= 1.95 && (!hasRealOdds || awayEV >= 2.5)) {
            const effEdge = hasRealOdds ? awayEV : Math.max(3.5, aWin - 52);
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mc.stabilityScore, risk: mc.riskLevel },
              tier: 1,
              type: '💎 VICTORIA VISITANTE',
              pick: `Victoria ${matchData.away.name} (1X2)`,
              reason: `${matchData.away.name} llega con racha superior (${matchData.away.recentForm}) y Elo de ${matchData.away.elo}, superando la localía rival con Edge de +${effEdge.toFixed(1)}%.`,
              prob: `${aWin.toFixed(0)}%`,
              odds: matchData.market?.awayOdds || getFairOddsDecimal(probs.awayWin),
              edgeVal: effEdge,
              color: "#ec4899",
              meta: `Edge: +${effEdge.toFixed(1)}% | Win: ${aWin.toFixed(0)}%`
            });
          }

          // 6. TIER 1: AMBOS EQUIPOS ANOTAN (BTTS - SÍ) -> Promovido a Tier 1 cuando ambas ofensivas generan xG alto
          if (hXg >= 1.25 && aXg >= 1.15 && bttsYes >= 61) {
            const bttsOdds = getFairOddsDecimal(Math.min(bttsYes - 4.5, 68));
            const bttsEdge = Math.max(4.2, bttsYes - 55.5);
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mc.bttsStability || mc.stabilityScore, risk: mc.bttsRisk || mc.riskLevel },
              tier: 1,
              type: '⚽ AMBOS EQUIPOS ANOTAN (BTTS - TIER 1)',
              pick: 'Ambos Equipos Anotan (Sí)',
              reason: `Potencia ofensiva bilateral confirmada (${matchData.home.name}: ${hXg.toFixed(2)} xG vs ${matchData.away.name}: ${aXg.toFixed(2)} xG; total ${totalXG} xG). Simulación Monte Carlo arroja ${bttsYes.toFixed(0)}% de probabilidad de gol en ambas porterías.`,
              prob: `${bttsYes.toFixed(0)}%`,
              odds: bttsOdds,
              edgeVal: bttsEdge,
              color: "#10b981",
              meta: `BTTS Sí: ${bttsYes.toFixed(0)}% | xG: ${hXg.toFixed(2)} + ${aXg.toFixed(2)}`
            });
          }

          // 7. TIER 2: MERCADOS ALTERNOS (Over/Under 1.5, 2.5, 3.5 y Córners con GameStateModifier)
          // NOTA CÓRNERS REALES (2026-11-25): el radar recorre TODA la cartelera,
          // así que pedir el dato real aquí costaría 2 requests de API-Sports por
          // partido y agotaría la cuota diaria (100/día). El dato real solo se
          // usa en el simulador de un partido (analyze, línea ~1590). Este Tier 2
          // sigue con cornersAvg (proyección derivada del xG) y propProbs no se
          // usa para generar oportunidades (solo goles Over/Under).
          const propProbs = calculatePropProbabilities(
            matchData.home.cornersAvg, matchData.away.cornersAvg,
            matchData.home.cardsAvg, matchData.away.cardsAvg,
            matchData.home.keyPlayer?.shotsOnTargetAvg,
            probs
          );

          if (o35 >= 38 && parseFloat(totalXG) >= 3.15) {
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mc.stabilityScore, risk: mc.riskLevel },
              tier: 2,
              type: '🔥 MERCADO ALTERNO: OVER 3.5 GOLES',
              pick: 'Más de 3.5 Goles',
              reason: `Partido de alto voltaje ofensivo con ${totalXG} xG combinados. El modelo proyecta un ${o35}% de probabilidad de 4 o más goles.`,
              prob: `${o35}%`,
              odds: getFairOddsDecimal(probs.over35),
              edgeVal: Math.max(3.5, o35 - 34),
              color: "#f97316",
              meta: `xG Total: ${totalXG} | Over 3.5: ${o35}%`
            });
          } else if (o25 >= 56 || parseFloat(totalXG) >= 2.75) {
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mc.stabilityScore, risk: mc.riskLevel },
              tier: 2,
              type: '⚽ MERCADO ALTERNO: OVER 2.5 GOLES',
              pick: 'Más de 2.5 Goles',
              reason: `Generación combinada proyectada de ${totalXG} xG con un ${o25}% de probabilidad de 3 o más goles en el encuentro.`,
              prob: `${o25}%`,
              odds: getFairOddsDecimal(probs.over25),
              edgeVal: Math.max(3.5, o25 - 52),
              color: "#f59e0b",
              meta: `xG Total: ${totalXG} | Over 2.5: ${o25}%`
            });
          } else if (o15 >= 74 && parseFloat(totalXG) >= 2.45) {
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mc.stabilityScore, risk: mc.riskLevel },
              tier: 2,
              type: '⚽ MERCADO ALTERNO: OVER 1.5 GOLES',
              pick: 'Más de 1.5 Goles',
              reason: `Colchón ofensivo de alta seguridad (${totalXG} xG combinados) con ${o15}% de probabilidad de al menos 2 goles en el partido.`,
              prob: `${o15}%`,
              odds: getFairOddsDecimal(probs.over15),
              edgeVal: Math.max(3.2, o15 - 70),
              color: "#eab308",
              meta: `xG Total: ${totalXG} | Over 1.5: ${o15}%`
            });
          } else if (parseFloat(probs.under25) >= 60 && parseFloat(totalXG) <= 2.1) {
            const u25 = parseFloat(probs.under25);
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mc.stabilityScore, risk: mc.riskLevel },
              tier: 2,
              type: '🛡️ MERCADO ALTERNO: UNDER 2.5 GOLES',
              pick: 'Menos de 2.5 Goles',
              reason: `Ritmo bajo proyectado con apenas ${totalXG} xG combinados. Defensas sólidas con ${probs.under25}% de probabilidad de trámite cerrado.`,
              prob: `${probs.under25}%`,
              odds: getFairOddsDecimal(probs.under25),
              edgeVal: Math.max(3.5, u25 - 55),
              color: "#38bdf8",
              meta: `xG Total: ${totalXG} | Under 2.5: ${probs.under25}%`
            });
          }
        } else if (activeSport === 'mlb') {
          const [hWins, hLosses] = (matchData.home?.record || '0-0').split('-').map(Number);
          const [aWins, aLosses] = (matchData.away?.record || '0-0').split('-').map(Number);
          const hGames = (hWins || 0) + (hLosses || 0);
          const aGames = (aWins || 0) + (aLosses || 0);

          const probs = calculateMlbProbabilities(
            matchData.home.ops, matchData.away.pitcher.whip, 
            matchData.away.ops, matchData.home.pitcher.whip,
            matchData.home.elo, matchData.away.elo,
            matchData.home.daysRest, matchData.away.daysRest,
            learned.homePenalty, learned.awayPenalty,
            matchData.home.name,
            1.28, 1.28,
            hWins, hGames, aWins, aGames
          );
          const mcMlb = mcResultsMap[mKey] || simulateMlbMatch(
            matchData.home.pitcher?.whip, matchData.away.pitcher?.whip,
            matchData.home.ops, matchData.away.ops, 10000,
            matchData.home.elo, matchData.away.elo
          );

          const hWin = parseFloat(probs.homeWin);
          const aWin = parseFloat(probs.awayWin);
          const f5H = parseFloat(probs.f5?.homeMl || 50);
          const f5A = parseFloat(probs.f5?.awayMl || 50);

          const hasRealOdds = Boolean(matchData.market?.hasRealOdds && matchData.market?.homeOdds && matchData.market?.awayOdds);
          const homeOddsNum = parseFloat(matchData.market?.homeOdds || getFairOddsDecimal(probs.homeWin));
          const awayOddsNum = parseFloat(matchData.market?.awayOdds || getFairOddsDecimal(probs.awayWin));

          const vegasImpliedHome = hasRealOdds ? (1 / homeOddsNum) * 100 : hWin;
          const vegasImpliedAway = hasRealOdds ? (1 / awayOddsNum) * 100 : aWin;

          const homeEV = hasRealOdds ? (hWin - vegasImpliedHome) : 0;
          const awayEV = hasRealOdds ? (aWin - vegasImpliedAway) : 0;

          const homePitcherWhip = parseFloat(matchData.home.pitcher?.whip || "1.30");
          const awayPitcherWhip = parseFloat(matchData.away.pitcher?.whip || "1.30");
          const expectedRunDiff = Math.abs(parseFloat(probs.homeRuns || 4.4) - parseFloat(probs.awayRuns || 4.4));

          // 1. Detección de Smart Money en MLB (Steam Move solo en cuotas competitivas <= 2.25)
          if (matchData.market?.isSteamMove) {
            const teamFavored = matchData.market.steamTeam || matchData.home.name;
            const steamIsHome = teamFavored === matchData.home.name;
            const steamWinProb = steamIsHome ? hWin : aWin;
            const steamOdds = parseFloat(matchData.market.current) || 1.90;
            const dropPct = matchData.market.steamDropPct || "5.0";
            if (steamOdds <= 2.25 && steamWinProb >= 48) {
              opportunities.push({
                match: matchData,
                probs,
                mcStats: { stability: mcMlb.f5Stability, risk: mcMlb.bullpenRisk },
                tier: 1,
                type: `⚠️ SMART MONEY MLB (STEAM -${dropPct}%)`,
                pick: `${teamFavored} Moneyline (ML)`,
                reason: matchData.market.steamDetails || `Desplome institucional hacia ${teamFavored}. La cuota cayó de ${matchData.market.open} a ${matchData.market.current} (-${dropPct}%).`,
                prob: `${steamWinProb.toFixed(0)}%`,
                odds: matchData.market.current,
                edgeVal: parseFloat(dropPct),
                color: "#f59e0b",
                meta: `Steam Move: ${matchData.market.open} -> ${matchData.market.current}`
              });
            }
          }
          // 2. Mercado F5 Profesional (Primeras 5 Entradas) por ventaja clara de abridor y prob F5 >= 55%
          else if (homePitcherWhip <= 1.22 && awayPitcherWhip >= 1.34 && f5H >= 55) {
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mcMlb.f5Stability, risk: mcMlb.bullpenRisk },
              tier: 1,
              type: '⚾ MERCADO F5 (PRIMERAS 5 ENTRADAS)',
              pick: `${matchData.home.name} F5 Moneyline (Lanzador Abridor)`,
              reason: `Ventaja en montículo para ${matchData.home.pitcher?.name} (WHIP ${homePitcherWhip} vs ${awayPitcherWhip}). La apuesta se decide en los primeros 5 innings eliminando el riesgo del bullpen.`,
              prob: `${probs.f5.homeMl}%`,
              odds: probs.f5.homeOdds,
              edgeVal: Math.max(4.0, f5H - 51.5),
              color: "#3b82f6",
              meta: `Abridor: ${matchData.home.pitcher?.name} | F5: ${probs.f5.homeMl}%`
            });
          }
          else if (awayPitcherWhip <= 1.22 && homePitcherWhip >= 1.34 && f5A >= 55) {
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mcMlb.f5Stability, risk: mcMlb.bullpenRisk },
              tier: 1,
              type: '⚾ MERCADO F5 (PRIMERAS 5 ENTRADAS)',
              pick: `${matchData.away.name} F5 Moneyline (Lanzador Visitante)`,
              reason: `Abridor visitante superior: ${matchData.away.pitcher?.name} (WHIP ${awayPitcherWhip} vs ${homePitcherWhip}) frente al OPS de ${matchData.home.ops}.`,
              prob: `${probs.f5.awayMl}%`,
              odds: probs.f5.awayOdds,
              edgeVal: Math.max(4.0, f5A - 51.5),
              color: "#ec4899",
              meta: `Abridor: ${matchData.away.pitcher?.name} | F5: ${probs.f5.awayMl}%`
            });
          }
          // 3. Valor en Favorito MLB (Candado Anti-Underdog: cuota <= 2.05 para Moneyline directo)
          else if (hasRealOdds && homeEV >= 4.5 && hWin >= 50 && homeOddsNum <= 2.05) {
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mcMlb.f5Stability, risk: mcMlb.bullpenRisk },
              tier: 1,
              type: '💰 ALERTA DE VALOR (EV+)',
              pick: `${matchData.home.name} ML`,
              reason: `Vegas asume ${vegasImpliedHome.toFixed(0)}% (Cuota ${matchData.market.homeOdds}), sabermetría ponderada proyecta ${hWin.toFixed(0)}%. Edge en favorito/local: +${homeEV.toFixed(1)}%.`,
              prob: `${hWin.toFixed(0)}%`,
              odds: matchData.market.homeOdds,
              edgeVal: homeEV,
              color: "#14b8a6",
              meta: `Edge: +${homeEV.toFixed(1)}% vs Vegas`
            });
          }
          else if (hasRealOdds && awayEV >= 4.5 && aWin >= 50 && awayOddsNum <= 2.05) {
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mcMlb.f5Stability, risk: mcMlb.bullpenRisk },
              tier: 1,
              type: '💰 ALERTA DE VALOR (EV+)',
              pick: `${matchData.away.name} ML`,
              reason: `Vegas asume ${vegasImpliedAway.toFixed(0)}% (Cuota ${matchData.market.awayOdds}), sabermetría proyecta ${aWin.toFixed(0)}%. Edge: +${awayEV.toFixed(1)}%.`,
              prob: `${aWin.toFixed(0)}%`,
              odds: matchData.market.awayOdds,
              edgeVal: awayEV,
              color: "#14b8a6",
              meta: `Edge: +${awayEV.toFixed(1)}% vs Vegas`
            });
          }
          // 4. Hándicap Protegido MLB (Runline +1.5 Carreras) para Underdogs Competitivos con abridor sólido (WHIP <= 1.26)
          else if (
            homeOddsNum > 2.05 && homeOddsNum <= 2.55 &&
            homePitcherWhip <= 1.26 &&
            expectedRunDiff <= 0.85 &&
            parseFloat(probs.runline?.homePlus15 || 0) >= 64
          ) {
            const rlProb = parseFloat(probs.runline.homePlus15);
            const rlOdds = matchData.market?.homeSpreadOdds && matchData.market?.homeSpread === 1.5
              ? matchData.market.homeSpreadOdds
              : (probs.runline.homePlus15Odds || "1.62");
            const rlImplied = (1 / parseFloat(rlOdds)) * 100;
            const rlEdge = Math.max(4.0, rlProb - rlImplied);
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mcMlb.f5Stability, risk: mcMlb.bullpenRisk },
              tier: 1,
              type: '🛡️ HÁNDICAP PROTEGIDO MLB (RUNLINE +1.5)',
              pick: `${matchData.home.name} +1.5 Carreras (Runline Protegido)`,
              reason: `Candado Anti-Underdog activo: En lugar de arriesgar Moneyline directo (@${homeOddsNum.toFixed(2)}), protegemos a ${matchData.home.name} con +1.5 carreras respaldado por el abridor ${matchData.home.pitcher?.name} (WHIP ${homePitcherWhip}) y duelo cerrado (${rlProb.toFixed(0)}% de cobertura).`,
              prob: `${rlProb.toFixed(0)}%`,
              odds: rlOdds,
              edgeVal: rlEdge,
              color: "#10b981",
              meta: `Runline +1.5 | Cobertura: ${rlProb.toFixed(0)}%`
            });
          }
          else if (
            awayOddsNum > 2.05 && awayOddsNum <= 2.55 &&
            awayPitcherWhip <= 1.26 &&
            expectedRunDiff <= 0.85 &&
            parseFloat(probs.runline?.awayPlus15 || 0) >= 64
          ) {
            const rlProb = parseFloat(probs.runline.awayPlus15);
            const rlOdds = matchData.market?.awaySpreadOdds && matchData.market?.awaySpread === 1.5
              ? matchData.market.awaySpreadOdds
              : (probs.runline.awayPlus15Odds || "1.62");
            const rlImplied = (1 / parseFloat(rlOdds)) * 100;
            const rlEdge = Math.max(4.0, rlProb - rlImplied);
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mcMlb.f5Stability, risk: mcMlb.bullpenRisk },
              tier: 1,
              type: '🛡️ HÁNDICAP PROTEGIDO MLB (RUNLINE +1.5)',
              pick: `${matchData.away.name} +1.5 Carreras (Runline Protegido)`,
              reason: `Candado Anti-Underdog activo: En lugar de arriesgar Moneyline visitante (@${awayOddsNum.toFixed(2)}), protegemos a ${matchData.away.name} con +1.5 carreras gracias al abridor ${matchData.away.pitcher?.name} (WHIP ${awayPitcherWhip}, ${rlProb.toFixed(0)}% de cobertura).`,
              prob: `${rlProb.toFixed(0)}%`,
              odds: rlOdds,
              edgeVal: rlEdge,
              color: "#10b981",
              meta: `Runline +1.5 | Cobertura: ${rlProb.toFixed(0)}%`
            });
          }
          else if (hWin >= 55 && homeOddsNum <= 2.00) {
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mcMlb.f5Stability, risk: mcMlb.bullpenRisk },
              tier: 2,
              type: '⚾ VENTAJA SABERMÉTRICA',
              pick: `${matchData.home.name} Moneyline`,
              reason: `El abridor ${matchData.home.pitcher?.name} (WHIP ${matchData.home.pitcher?.whip}) tiene respaldo ofensivo favorable frente a ${matchData.away.name}.`,
              prob: `${hWin}%`,
              odds: matchData.market?.homeOdds || getFairOddsDecimal(probs.homeWin),
              edgeVal: Math.max(3.5, hWin - 51.5),
              color: "#3b82f6",
              meta: `Abridor: ${matchData.home.pitcher?.name}`
            });
          } else if (aWin >= 55 && awayOddsNum <= 2.00) {
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mcMlb.f5Stability, risk: mcMlb.bullpenRisk },
              tier: 2,
              type: '⚾ VENTAJA SABERMÉTRICA',
              pick: `${matchData.away.name} Moneyline`,
              reason: `Ventaja de pitcheo abridor para ${matchData.away.name} (${matchData.away.pitcher?.name}) frente al OPS local.`,
              prob: `${aWin}%`,
              odds: matchData.market?.awayOdds || getFairOddsDecimal(probs.awayWin),
              edgeVal: Math.max(3.5, aWin - 51.5),
              color: "#ec4899",
              meta: `Abridor: ${matchData.away.pitcher?.name}`
            });
          }

          // Evaluación de Mercados Alternos en MLB (Tier 2: Totales Over/Under y Runline +1.5)
          const isExtremeAlt = isExtremeAltitudePark(matchData.home?.name);
          const vegasTotalLine = parseFloat(matchData.market?.vegasOverUnder || matchData.vegas?.overUnder || (isExtremeAlt ? 11.5 : 8.5));
          const totalsAnalysis = calculateMlbTotalProbabilities(probs.expectedTotal, vegasTotalLine);

          const windMph = parseFloat(matchData.weather?.windMph || matchData.weather?.windSpeed || 0);
          const windDir = (matchData.weather?.windDirection || '').toLowerCase();
          const isBlowingIn = windDir.includes('in') || windDir.includes('adentro');

          // REGLA 9.3: TRAMPAS DE ESTADIOS EXTREMOS (Coors Field, Estadio Alfredo Harp Helú)
          // NO hay "Overs automáticos". El mercado ya ajustó la línea a la altitud.
          // Buscar el valor contrario (Unders) cuando la línea se infla irracionalmente por dinero público (ej. líneas de 12.5+ con viento soplando hacia adentro).
          // Apostar la cuota, no el estadio.
          if (isExtremeAlt) {
            const isInflatedLine = vegasTotalLine >= 11.5;
            const hasWindSupport = windMph >= 7 && isBlowingIn;
            const underProb = totalsAnalysis.underProb;

            // Detección de Under Contrario de Alto Valor
            if ((isInflatedLine && (hasWindSupport || vegasTotalLine >= 12.5)) || underProb >= 55.0) {
              const underOdds = matchData.market?.underOdds || totalsAnalysis.fairUnderOdds;
              const impliedUnder = (1 / parseFloat(underOdds)) * 100;
              const underEdge = Math.max(3.8, underProb - impliedUnder);

              opportunities.push({
                match: matchData,
                probs,
                mcStats: { stability: mcMlb.f5Stability, risk: mcMlb.bullpenRisk },
                tier: 1,
                type: '🛡️ VALOR CONTRARIO (UNDER EN ALTITUD EXTREMA)',
                pick: `Menos de ${vegasTotalLine} Carreras (Under Inflado)`,
                reason: `Trampa de altitud extrema en ${matchData.home.name}: el mercado infló la línea a ${vegasTotalLine} carreras por sesgo público. ${hasWindSupport ? `Viento de ${windMph} mph hacia adentro frena extrabases.` : 'La proyección sabermétrica no convalida el sobreprecio público.'} Valor matemático real en cuota Under (+${underEdge.toFixed(1)}% EV).`,
                prob: `${underProb}%`,
                odds: underOdds,
                edgeVal: underEdge,
                color: "#06b6d4",
                meta: `Línea Inflada: ${vegasTotalLine} | Under Est: ${underProb}% | EV: +${underEdge.toFixed(1)}%`
              });
            }
            // VETO CATEGÓRICO: En estadios extremos NO hay "Overs automáticos". Solo califica si la línea es < 9.5 con edge real (anomalía de mercado)
            else if (vegasTotalLine < 9.5 && totalsAnalysis.overProb >= 60.0) {
              const overProb = totalsAnalysis.overProb;
              opportunities.push({
                match: matchData,
                probs,
                mcStats: { stability: mcMlb.f5Stability, risk: mcMlb.bullpenRisk },
                tier: 2,
                type: '⚾ MERCADO ALTERNO: TOTALES OVER (LÍNEA DESAJUSTADA)',
                pick: `Más de ${vegasTotalLine} Carreras (Over MLB)`,
                reason: `Anomalía de mercado: línea de ${vegasTotalLine} anormalmente baja para ${matchData.home.name} con proyección de ${probs.expectedTotal} carreras combinadas.`,
                prob: `${overProb}%`,
                odds: matchData.market?.overOdds || totalsAnalysis.fairOverOdds,
                edgeVal: Math.max(3.5, overProb - 53),
                color: "#f59e0b",
                meta: `Carreras Est: ${probs.expectedTotal} | Over ${vegasTotalLine}: ${overProb}%`
              });
            }
          } else {
            // Estadios estándar: Evaluar contra la línea real del partido (no una fija 8.5)
            if (totalsAnalysis.underProb >= 58.0) {
              const uProb = totalsAnalysis.underProb;
              opportunities.push({
                match: matchData,
                probs,
                mcStats: { stability: mcMlb.f5Stability, risk: mcMlb.bullpenRisk },
                tier: 2,
                type: '⚾ MERCADO ALTERNO: TOTALES UNDER',
                pick: `Menos de ${vegasTotalLine} Carreras (Under MLB)`,
                reason: `Duelo monticular favorable (${matchData.home.pitcher?.name} vs ${matchData.away.pitcher?.name}). Proyección de carreras combinadas: ${probs.expectedTotal} vs línea ${vegasTotalLine}.`,
                prob: `${uProb}%`,
                odds: matchData.market?.underOdds || totalsAnalysis.fairUnderOdds,
                edgeVal: Math.max(3.5, uProb - 54),
                color: "#38bdf8",
                meta: `Carreras Est: ${probs.expectedTotal} | Under ${vegasTotalLine}: ${uProb}%`
              });
            } else if (totalsAnalysis.overProb >= 58.0) {
              const oProb = totalsAnalysis.overProb;
              opportunities.push({
                match: matchData,
                probs,
                mcStats: { stability: mcMlb.f5Stability, risk: mcMlb.bullpenRisk },
                tier: 2,
                type: '⚾ MERCADO ALTERNO: TOTALES OVER',
                pick: `Más de ${vegasTotalLine} Carreras (Over MLB)`,
                reason: `Parque favorable y abridores vulnerables. Proyección de alta producción con ${probs.expectedTotal} carreras combinadas vs línea ${vegasTotalLine}.`,
                prob: `${oProb}%`,
                odds: matchData.market?.overOdds || totalsAnalysis.fairOverOdds,
                edgeVal: Math.max(3.5, oProb - 54),
                color: "#f59e0b",
                meta: `Carreras Est: ${probs.expectedTotal} | Over ${vegasTotalLine}: ${oProb}%`
              });
            }
          }

          if (Math.abs(hWin - aWin) <= 7) {
            const dogIsAway = hWin >= aWin;
            const dogTeam = dogIsAway ? matchData.away.name : matchData.home.name;
            const dogRlProb = dogIsAway ? parseFloat(probs.runline?.awayPlus15 || (probs.awayPlus15 * 100)) : parseFloat(probs.runline?.homePlus15 || (probs.homePlus15 * 100));
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mcMlb.f5Stability, risk: mcMlb.bullpenRisk },
              tier: 2,
              type: '⚾ MERCADO ALTERNO: RUNLINE +1.5',
              pick: `${dogTeam} +1.5 Carreras (Runline Positivo)`,
              reason: `Duelo cerrado y parejo donde ${dogTeam} cuenta con el colchón de 1.5 carreras (${dogRlProb.toFixed(0)}% de probabilidad estimada).`,
              prob: `${dogRlProb.toFixed(0)}%`,
              odds: "1.65",
              edgeVal: Math.max(3.5, dogRlProb - 60.5),
              color: "#10b981",
              meta: `Runline +1.5 | Cobertura: ${dogRlProb.toFixed(0)}%`
            });
          }

        } else if (activeSport === 'nfl') {
          const isCol = Boolean(matchData.isCollege || matchData.sport === 'ncaaf' || footballLeague === 'ncaaf');
          const vegasSpread = matchData.vegas?.spread !== undefined ? matchData.vegas.spread : (isCol ? -7.0 : -3.5);
          const vegasTotal = matchData.vegas?.overUnder !== undefined ? matchData.vegas.overUnder : (matchData.market?.vegasOverUnder || (isCol ? 52.8 : null));
          const windMph = matchData.weather?.windMph || 0;
          const homeYpp = matchData.home?.ypp !== undefined ? matchData.home.ypp : (matchData.home?.netYardsPerPlay || (isCol ? 5.8 : 5.2));
          const awayYpp = matchData.away?.ypp !== undefined ? matchData.away.ypp : (matchData.away?.netYardsPerPlay || (isCol ? 5.8 : 5.2));
          const homeTo = matchData.home?.turnoverDiff !== undefined ? matchData.home.turnoverDiff : (matchData.home?.turnoverDifferential || 0);
          const awayTo = matchData.away?.turnoverDiff !== undefined ? matchData.away.turnoverDiff : (matchData.away?.turnoverDifferential || 0);
          const homeEpa = matchData.home?.epaNet !== undefined ? matchData.home.epaNet : null;
          const awayEpa = matchData.away?.epaNet !== undefined ? matchData.away.epaNet : null;

          const probs = calculateNflProbabilities(
            homeYpp, homeTo,
            awayYpp, awayTo,
            learned.homePenalty, learned.awayPenalty,
            vegasSpread,
            homeEpa, awayEpa,
            vegasTotal,
            windMph,
            isCol
          );
          const expectedHomeLead = parseFloat(probs.expectedHomeLead);
          const mcNfl = mcResultsMap[mKey] || simulateNflMatch(expectedHomeLead, vegasSpread, vegasTotal || (isCol ? 52.8 : 44.5), windMph, 10000, isCol);
          const awaySpread = -vegasSpread;
          const homeSpreadFmt = vegasSpread > 0 ? `+${vegasSpread}` : `${vegasSpread}`;
          const awaySpreadFmt = awaySpread > 0 ? `+${awaySpread}` : `${awaySpread}`;

          const homeCoversVegas = (expectedHomeLead + vegasSpread) > 0;
          const keyEval = probs.keyEvaluation || {};
          const homeCoverProb = parseFloat(probs.homeCoverProb || calculateSpreadCoverProbability(expectedHomeLead, vegasSpread, true, isCol));
          const awayCoverProb = parseFloat(probs.awayCoverProb || calculateSpreadCoverProbability(expectedHomeLead, vegasSpread, false, isCol));

          const underdogIsAway = vegasSpread < 0;
          const underdogTeam = underdogIsAway ? matchData.away.name : matchData.home.name;
          const underdogCoverProb = underdogIsAway ? awayCoverProb : homeCoverProb;
          const underdogSpread = Math.abs(vegasSpread);
          const favIsHome = vegasSpread < 0;
          const favTeam = favIsHome ? matchData.home.name : matchData.away.name;
          const favCoverProb = favIsHome ? homeCoverProb : awayCoverProb;
          const favSpreadFmt = favIsHome ? homeSpreadFmt : awaySpreadFmt;
          const is25 = Math.abs(vegasSpread) === 2.5;
          const openingChosenProb = is25 ? favCoverProb : underdogCoverProb;
          const maxFavSpread = isCol ? 17.5 : 7.0;
          const maxDogSpread = isCol ? 24.0 : 7.5;

          // 1. Detección de Trampa de Medio Punto en Números Clave o Colchón Colegial -> Tier 1
          if (keyEval.trapWarning && underdogCoverProb >= 55.5 && underdogSpread <= maxDogSpread) {
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mcNfl.stabilityScore, risk: mcNfl.riskLevel },
              tier: 1,
              type: isCol ? '🎓 PROTECCIÓN UNDERDOG COLEGIAL (NCAAF)' : '🏈 PROTECCIÓN NÚMERO CLAVE (SHARP)',
              pick: `${underdogTeam} +${underdogSpread} (Hándicap Positivo)`,
              reason: `${keyEval.trapWarning} El juego proyecta un margen de ${expectedHomeLead.toFixed(1)} pts, protegiéndonos con el colchón de puntos en ${isCol ? 'fútbol colegial' : 'número clave'}.`,
              prob: `${underdogCoverProb.toFixed(1)}%`,
              odds: "1.91",
              edgeVal: Math.max(4.0, underdogCoverProb - 52.4),
              color: "#10b981",
              meta: isCol ? `Colchón Colegial (+${underdogSpread})` : `Número Clave NFL (+${underdogSpread})`
            });
          }
          // 2. Oportunidad Clave (Favorito en -2.5 por debajo del 3 con >= 55.5% de cubrir)
          else if (keyEval.keyAlert && favCoverProb >= 55.5) {
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mcNfl.stabilityScore, risk: mcNfl.riskLevel },
              tier: 1,
              type: isCol ? '💎 NÚMERO CLAVE COLEGIAL (-2.5)' : '💎 NÚMERO CLAVE FAVORABLE',
              pick: `${favTeam} ${favSpreadFmt} (Cubre Línea)`,
              reason: `${keyEval.keyAlert} Proyección favorable superando la línea corta de ${favSpreadFmt}.`,
              prob: `${favCoverProb.toFixed(1)}%`,
              odds: "1.91",
              edgeVal: Math.max(4.0, favCoverProb - 52.4),
              color: "#3b82f6",
              meta: `Clave ${favSpreadFmt}`
            });
          }
          // 3. Detección Caza-Líneas de Apertura en NFL (solo si el lado cazado supera >= 56.0% de probabilidad de cubrir)
          else if (!isCol && matchData.vegas?.isOpeningHunt && openingChosenProb >= 56.0) {
            const pickText = is25 
              ? `${favTeam} -2.5 (Cubre Línea)`
              : `${underdogTeam} +${Math.abs(vegasSpread)} (Hándicap Apertura)`;

            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mcNfl.stabilityScore, risk: mcNfl.riskLevel },
              tier: 1,
              type: '💎 CAZA-LÍNEAS APERTURA NFL',
              pick: pickText,
              reason: `${matchData.vegas.openingHuntAlert || 'Oportunidad temprana en número clave'}. Proyección de margen: ${expectedHomeLead.toFixed(1)} pts. Ventaja para entrar antes de que el mercado mueva la línea.`,
              prob: `${openingChosenProb.toFixed(1)}%`,
              odds: "1.91",
              edgeVal: Math.max(4.0, openingChosenProb - 52.4),
              color: "#38bdf8",
              meta: `Apertura Clave: ${homeSpreadFmt}`
            });
          }
          // 4. Ventaja Clara contra el Spread Local o Visitante
          else if (homeCoversVegas && homeCoverProb >= 55.5 && (vegasSpread > 0 ? Math.abs(vegasSpread) <= maxDogSpread : Math.abs(vegasSpread) <= maxFavSpread)) {
            const isHomeUnderdog = vegasSpread > 0;
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mcNfl.stabilityScore, risk: mcNfl.riskLevel },
              tier: 1,
              type: isHomeUnderdog 
                ? (isCol ? '🛡️ HÁNDICAP POSITIVO LOCAL (NCAAF)' : '🛡️ HÁNDICAP POSITIVO NFL (UNDERDOG PROTEGIDO)')
                : (isCol ? '🎓 VENTAJA SPREAD COLEGIAL (NCAAF)' : '🏈 VENTAJA CONTRA EL SPREAD (NFL)'),
              pick: `${matchData.home.name} ${homeSpreadFmt} (${isHomeUnderdog ? 'Hándicap Positivo' : 'Cubre Línea de Vegas'})`,
              reason: `El modelo proyecta margen local de ${expectedHomeLead.toFixed(1)} puntos frente a la línea de ${homeSpreadFmt} de Las Vegas (Prob. Cubrir: ${homeCoverProb.toFixed(1)}%, Edge: +${(homeCoverProb - 52.4).toFixed(1)}%).`,
              prob: `${homeCoverProb.toFixed(1)}%`,
              odds: "1.91",
              edgeVal: Math.max(4.0, homeCoverProb - 52.4),
              color: isHomeUnderdog ? "#10b981" : "#3b82f6",
              meta: `Vegas: ${homeSpreadFmt} | Edge: +${(homeCoverProb - 52.4).toFixed(1)}%`
            });
          } else if (!homeCoversVegas && awayCoverProb >= 55.5 && (awaySpread > 0 ? Math.abs(awaySpread) <= maxDogSpread : Math.abs(awaySpread) <= maxFavSpread)) {
            const isAwayUnderdog = awaySpread > 0;
            const isHeavySpread = Math.abs(vegasSpread) >= 7.5;
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mcNfl.stabilityScore, risk: mcNfl.riskLevel },
              tier: isAwayUnderdog ? 1 : 2,
              type: isAwayUnderdog
                ? (isCol ? '🛡️ HÁNDICAP POSITIVO VISITANTE (NCAAF)' : (isHeavySpread ? '🛡️ PROTECCIÓN UNDERDOG ANTE SPREAD PESADO' : '🛡️ HÁNDICAP POSITIVO NFL (UNDERDOG PROTEGIDO)'))
                : (isCol ? '🎓 VENTAJA SPREAD COLEGIAL (NCAAF)' : '🏈 VENTAJA CONTRA EL SPREAD (NFL)'),
              pick: `${matchData.away.name} ${awaySpreadFmt} (${isAwayUnderdog ? 'Hándicap Positivo' : 'Cubre Línea de Vegas'})`,
              reason: isAwayUnderdog
                ? `Valor en ${matchData.away.name} con colchón de puntos (${awaySpreadFmt}) ante la línea de Las Vegas (+${(awayCoverProb - 52.4).toFixed(1)}% Edge).`
                : `Superioridad de ${matchData.away.name} para cubrir la línea (${awaySpreadFmt}) como visitante (+${(awayCoverProb - 52.4).toFixed(1)}% Edge).`,
              prob: `${awayCoverProb.toFixed(1)}%`,
              odds: "1.91",
              edgeVal: Math.max(4.0, awayCoverProb - 52.4),
              color: isAwayUnderdog ? "#10b981" : "#3b82f6",
              meta: `Vegas: ${awaySpreadFmt} | Edge: +${(awayCoverProb - 52.4).toFixed(1)}%`
            });
          }

          // 5. Evaluación de Totales (Over/Under) contra Vegas y Clima (Edge >= 5.0%)
          const totalsEval = probs.totalsEvaluation;
          if (totalsEval && totalsEval.isValue && parseFloat(totalsEval.edge) >= 5.0) {
            opportunities.push({
              match: matchData,
              probs,
              mcStats: { stability: mcNfl.stabilityScore, risk: mcNfl.riskLevel },
              tier: parseFloat(totalsEval.edge) >= 6.5 ? 1 : 2,
              type: totalsEval.isUnder 
                ? (isCol ? '💨 TOTALES COLEGIAL (VALOR UNDER)' : '💨 TOTALES NFL (VALOR UNDER)') 
                : (isCol ? '🔥 TOTALES COLEGIAL (VALOR OVER)' : '🔥 TOTALES NFL (VALOR OVER)'),
              pick: totalsEval.pick,
              reason: `El modelo proyecta un total calibrado de ${totalsEval.effectiveTotal} pts frente a los ${vegasTotal} pts de Las Vegas (Edge: +${totalsEval.edge}%). ${parseFloat(totalsEval.windPenalty) > 0 ? `Viento adverso de ${windMph} mph en estadio abierto reduce anotación y FGs.` : 'Diferencial en ritmo ofensivo y tempo colegial/profesional.'}`,
              prob: `${totalsEval.isUnder ? totalsEval.underProb : totalsEval.overProb}%`,
              odds: totalsEval.odds || "1.91",
              edgeVal: parseFloat(totalsEval.edge),
              color: totalsEval.isUnder ? "#38bdf8" : "#f59e0b",
              meta: `Línea Vegas: ${vegasTotal} pts | Proy: ${totalsEval.effectiveTotal} pts (Edge +${totalsEval.edge}%)`
            });
          }
        } else if (activeSport === 'nba') {
          const probs = matchData.probabilities || calculateNbaProbabilities(matchData);
          if (probs) {
            const spread = matchData.spread !== null && matchData.spread !== undefined ? matchData.spread : (matchData.odds?.spread !== undefined ? matchData.odds.spread : null);
            const total = matchData.total !== null && matchData.total !== undefined ? matchData.total : (matchData.odds?.overUnder !== undefined ? matchData.odds.overUnder : null);
            const mcNba = mcResultsMap[mKey] || simulateNbaMatch(probs.projectedSpread, spread || 0, total || 224.5, 10000);

            // 1. Spreads de NBA
            if (probs.homeCoverProb >= 56.0 && spread !== null) {
              const ev = Number((probs.homeCoverProb - 52.4).toFixed(1));
              const spreadFmt = spread > 0 ? `+${spread}` : `${spread}`;
              opportunities.push({
                match: matchData,
                probs,
                mcStats: { stability: mcNba.stabilityScore, risk: mcNba.riskLevel },
                tier: probs.homeCoverProb >= 65 ? 1 : 2,
                type: '🏀 VENTAJA SPREAD (NBA)',
                pick: `${matchData.home.name} ${spreadFmt} (Cubre Línea)`,
                reason: `Modelo Dean Oliver proyecta margen de ${probs.projectedSpread > 0 ? '+' : ''}${probs.projectedSpread} pts con ritmo de ${probs.projectedPace} posesiones. Ventaja contra el spread de Las Vegas.`,
                prob: `${probs.homeCoverProb}%`,
                odds: matchData.odds?.spreadOdds ? matchData.odds.spreadOdds.toString() : '1.91',
                edgeVal: Math.max(4.0, ev),
                color: '#38bdf8',
                meta: `Spread: ${spreadFmt} | Proy: ${probs.projectedSpread} pts (Edge +${ev}%)`
              });
            } else if (probs.awayCoverProb >= 56.0 && spread !== null) {
              const ev = Number((probs.awayCoverProb - 52.4).toFixed(1));
              const spreadVal = -spread;
              const spreadFmt = spreadVal > 0 ? `+${spreadVal}` : `${spreadVal}`;
              opportunities.push({
                match: matchData,
                probs,
                mcStats: { stability: mcNba.stabilityScore, risk: mcNba.riskLevel },
                tier: probs.awayCoverProb >= 65 ? 1 : 2,
                type: '🏀 VENTAJA SPREAD (NBA)',
                pick: `${matchData.away.name} ${spreadFmt} (Cubre Línea)`,
                reason: `Modelo Dean Oliver proyecta ventaja para ${matchData.away.name} cubriendo línea de ${spreadFmt} (Pace: ${probs.projectedPace}).`,
                prob: `${probs.awayCoverProb}%`,
                odds: matchData.odds?.spreadOdds ? matchData.odds.spreadOdds.toString() : '1.91',
                edgeVal: Math.max(4.0, ev),
                color: '#38bdf8',
                meta: `Spread: ${spreadFmt} | Proy: ${probs.projectedSpread} pts (Edge +${ev}%)`
              });
            }

            // 2. Totales NBA (Under / Over)
            if (probs.underProb >= 57.0 && total !== null) {
              const ev = Number((probs.underProb - 52.4).toFixed(1));
              opportunities.push({
                match: matchData,
                probs,
                mcStats: { stability: mcNba.stabilityScore, risk: mcNba.riskLevel },
                tier: probs.underProb >= 65 ? 1 : 2,
                type: '🏀 TOTALES NBA (UNDER)',
                pick: `UNDER ${total} Pts`,
                reason: `Ritmo proyectado de ${probs.projectedPace} posesiones genera expectativa de ${probs.projectedTotal} pts, marcando fuerte valor bajista frente a la línea de ${total} de Las Vegas.`,
                prob: `${probs.underProb}%`,
                odds: matchData.odds?.totalOdds ? matchData.odds.totalOdds.toString() : '1.91',
                edgeVal: Math.max(4.5, ev),
                color: '#10b981',
                meta: `Total Vegas: ${total} | Proy: ${probs.projectedTotal} (Edge +${ev}%)`
              });
            } else if (probs.overProb >= 57.0 && total !== null) {
              const ev = Number((probs.overProb - 52.4).toFixed(1));
              opportunities.push({
                match: matchData,
                probs,
                mcStats: { stability: mcNba.stabilityScore, risk: mcNba.riskLevel },
                tier: probs.overProb >= 65 ? 1 : 2,
                type: '🔥 TOTALES NBA (OVER)',
                pick: `OVER ${total} Pts`,
                reason: `Ritmo vertiginoso proyectado de ${probs.projectedPace} posesiones genera expectativa de ${probs.projectedTotal} pts frente a la línea de ${total} de Las Vegas.`,
                prob: `${probs.overProb}%`,
                odds: matchData.odds?.totalOdds ? matchData.odds.totalOdds.toString() : '1.91',
                edgeVal: Math.max(4.5, ev),
                color: '#f59e0b',
                meta: `Total Vegas: ${total} | Proy: ${probs.projectedTotal} (Edge +${ev}%)`
              });
            }
          }
        }
      }

      // Enriquecer todas las oportunidades con Calibración de Platt, Tribunal de Consenso Tripartito (3v1) y RLM
      opportunities.forEach(opp => {
        if (opp.match) {
          try {
            // 1. Calibración Bayesiana de Platt para alinear la probabilidad calculada con la tasa empírica real
            const rawProbNum = parseFloat(opp.prob) || 60;
            const calibratedVal = applyPlattCalibration(rawProbNum, activeSport);
            opp.rawProb = opp.prob;
            opp.prob = `${calibratedVal}%`;

            if (!opp.mcStats) {
              if (activeSport === 'futbol') {
                const mc = simulateSoccerMatch(opp.match.home?.xG, opp.match.away?.xG, 10000);
                opp.mcStats = { stability: mc.stabilityScore, risk: mc.riskLevel };
              } else if (activeSport === 'mlb') {
                const mc = simulateMlbMatch(
                  opp.match.home?.pitcher?.whip, opp.match.away?.pitcher?.whip,
                  opp.match.home?.ops, opp.match.away?.ops, 10000,
                  opp.match.home?.elo, opp.match.away?.elo
                );
                opp.mcStats = { stability: mc.f5Stability, risk: mc.bullpenRisk };
              } else if (activeSport === 'nfl') {
                const isCol = opp.match.isCollege || opp.match.sport === 'ncaaf' || footballLeague === 'ncaaf';
                const spread = opp.match.vegas?.spread !== undefined ? opp.match.vegas.spread : -3.5;
                const total = opp.match.vegas?.overUnder !== undefined ? opp.match.vegas.overUnder : (isCol ? 52.8 : 44.5);
                const wind = opp.match.weather?.windMph || 0;
                const lead = parseFloat(opp.probs?.expectedHomeLead || 0);
                const mc = simulateNflMatch(lead, spread, total, wind, 10000, isCol);
                opp.mcStats = { stability: mc.stabilityScore, risk: mc.riskLevel };
              } else if (activeSport === 'nba') {
                const spread = opp.match.spread !== undefined && opp.match.spread !== null ? opp.match.spread : (opp.match.odds?.spread !== undefined ? opp.match.odds.spread : 0);
                const total = opp.match.total !== undefined && opp.match.total !== null ? opp.match.total : (opp.match.odds?.overUnder !== undefined ? opp.match.odds.overUnder : 224.5);
                const lead = parseFloat(opp.probs?.projectedSpread || 0);
                const mc = simulateNbaMatch(lead, spread, total, 10000);
                opp.mcStats = { stability: mc.stabilityScore, risk: mc.riskLevel };
              }
            }

            opp.consensus = evaluateEnsembleConsensus({
              sport: activeSport,
              match: opp.match,
              probs: opp.probs || {},
              mcStats: opp.mcStats,
              pickType: opp.type,
              pick: opp.pick,
              edgeVal: opp.edgeVal !== undefined ? opp.edgeVal : 4.0,
              prob: opp.prob,
              odds: opp.odds
            });
          } catch (e) {}
        }
      });
      
      // Filtrar para mostrar ÚNICAMENTE picks aprobados por el Tribunal (>= 2/3 votos) y sin vetos RLM
      // Se admiten hasta 2 apuestas distintas de un mismo encuentro SOLO si tienen correlación no-negativa
      const gamePicksTracker = new Map();
      opportunities = opportunities.filter((v) => {
        if (v.tier === 3 || v.pick.includes('⛔')) return false;
        if (v.consensus && v.consensus.votesPassed < 2) return false;
        if (v.consensus?.rlmInfo?.isTrapForPick || v.consensus?.rlmInfo?.isVetoedByMarket) return false; // Veto preventivo de trampa institucional o flujo adverso

        const homeName = v.match?.home?.name || 'unknown';
        const gamePicks = gamePicksTracker.get(homeName) || [];
        if (gamePicks.length === 0) {
          gamePicksTracker.set(homeName, [v]);
          return true;
        } else if (gamePicks.length === 1) {
          const firstPick = gamePicks[0];
          const corr = getPairCorrelation(firstPick, v);
          // Rechazar si hay conflicto o canibalización de mercados
          if (corr.synergyType === 'NEGATIVA') return false;
          if (corr.synergyType === 'POSITIVA') {
            v.correlationNote = corr.reason;
          }
          gamePicksTracker.set(homeName, [...gamePicks, v]);
          return true;
        }
        return false;
      });

      // Ordenar: Prioridad 1: Votos de Consenso (3/3 Unánimes primero, luego 2/3), Prioridad 2: Mayor Probabilidad Calibrada, Prioridad 3: Edge
      opportunities.sort((a, b) => {
        const vA = a.consensus?.votesPassed || 0;
        const vB = b.consensus?.votesPassed || 0;
        if (vB !== vA) return vB - vA;
        const pA = parseFloat(a.prob) || 0;
        const pB = parseFloat(b.prob) || 0;
        if (Math.abs(pB - pA) >= 1.0) return pB - pA;
        return (b.edgeVal || 0) - (a.edgeVal || 0);
      });

      const displayedOpps = opportunities.slice(0, 16);
      setRadarResults(displayedOpps);

      // Auto-guardar en Memoria de Auditoría (Local + Nube) todas las apuestas con Unanimidad 3/3
      const autoSaved = autoSaveUnanimousPicks(opportunities, activeSport);
      if (autoSaved.savedCount > 0) {
        loadHistoryAndLessons();
        setSaveActionMsg(`🧠 Memoria de Auditoría Activa: ${autoSaved.savedCount} selección(es) con Unanimidad 3/3 se guardaron automáticamente para calificación oficial.`);
        setTimeout(() => setSaveActionMsg(""), 7000);
      } else if (autoSaved.totalUnanimous > 0) {
        loadHistoryAndLessons();
      }

    } catch (err) {
      console.error("Error corriendo radar:", err);
    } finally {
      setRadarLoading(false);
    }
  }

  function launchSimulatorWith(matchName) {
    setQuery(matchName);
    setActiveTab("simulador");
    setTimeout(() => {
      analyze(matchName);
    }, 50);
  }

  async function analyze(overrideQuery = null) {
    const targetQuery = typeof overrideQuery === 'string' ? overrideQuery : query;
    if (!targetQuery.trim()) return;
    
    setLoading(true);
    setAnalysisResult(null);

    try {
      const targetSport = (activeSport === 'nfl' && footballLeague === 'ncaaf') ? 'ncaaf' : activeSport;
      setStep(`📥 Consultando Big Data en vivo de ${targetSport === 'ncaaf' ? 'NCAAF Colegial' : activeSport.toUpperCase()}...`);
      const matchData = await fetchMatchData(targetQuery, targetSport);

      const learned = await getLearnedAdjustmentsForMatch(matchData);

      setStep("🧮 Corriendo modelo matemático con Memoria IA...");
      let mathProbs = {};
      let recommendedPick = "";
      let llmPrompt = `Partido: ${matchData.home.name} vs ${matchData.away.name}\nLiga / Torneo: ${matchData.league || activeSport.toUpperCase()}\nDeporte: ${activeSport.toUpperCase()}\n`;
      llmPrompt += `-- DATOS REALES EN VIVO --\n`;
      llmPrompt += `Local: ${matchData.home.name} (Racha: ${matchData.home.recentForm}, Elo: ${matchData.home.elo})\n`;
      llmPrompt += `Visitante: ${matchData.away.name} (Racha: ${matchData.away.recentForm}, Elo: ${matchData.away.elo})\n`;
      if (matchData.market?.details) {
        llmPrompt += `Línea de Vegas / Mercado: ${matchData.market.details}\n`;
      }

      let backgroundColor = "#0b1120"; 
      let accentColor = "#3b82f6";

      let simProbVal = 55;
      let simOdds = "1.85";
      let simPickType = "SIMULADOR MANUAL";
      let simEdgeVal = 4.5;

      if (activeSport === 'futbol') {
        const probs = calculateMatchProbabilities(
          matchData.home.xG, matchData.away.xG,
          matchData.home.elo, matchData.away.elo,
          matchData.home.daysRest, matchData.away.daysRest,
          learned.homePenalty, learned.awayPenalty
        );
        // CÓRNERS REALES (2026-11-25): intenta el promedio real de API-Sports
        // vía /api/corners (serverless, sin llave en el navegador). Si existe
        // para un equipo se usa ese valor; si no, el fallback xG (cornersAvg)
        // queda intacto. cornersAvg NUNCA se sobreescribe: el real se adjunta
        // como cornersAvgReal y la fuente por equipo en cornersSource.
        // Sin dato real el comportamiento es idéntico al actual.
        const realCorners = await fetchRealCorners(matchData.home.name, matchData.away.name);
        const homeCornersResolved = resolveCornersValue(realCorners.home, matchData.home.cornersAvg);
        const awayCornersResolved = resolveCornersValue(realCorners.away, matchData.away.cornersAvg);
        matchData.home.cornersAvgReal = homeCornersResolved.realAvg;
        matchData.away.cornersAvgReal = awayCornersResolved.realAvg;
        const cornersSource = { home: homeCornersResolved.source, away: awayCornersResolved.source };
        const corners = calculatePropProbabilities(homeCornersResolved.value, awayCornersResolved.value, 9.5, probs);
        const cards = calculatePropProbabilities(matchData.home.cardsAvg, matchData.away.cardsAvg, 4.5);
        mathProbs = { type: 'futbol', probs, props: { corners, cards }, cornersSource };
        
        const hw = parseFloat(probs.homeWin);
        const aw = parseFloat(probs.awayWin);
        const dr = parseFloat(probs.draw);
        const bttsYes = parseFloat(probs.bttsYes);
        const hXg = parseFloat(matchData.home.xG || 1.25);
        const aXg = parseFloat(matchData.away.xG || 1.10);
        const homeOddsNum = parseFloat(matchData.market?.homeOdds || getFairOddsDecimal(probs.homeWin));
        const awayOddsNum = parseFloat(matchData.market?.awayOdds || getFairOddsDecimal(probs.awayWin));

        if (hw >= 52 && homeOddsNum <= 2.05 && dr < 27) {
          recommendedPick = `Victoria ${matchData.home.name} (1X2)`;
          simProbVal = hw;
          simOdds = matchData.market?.homeOdds || getFairOddsDecimal(probs.homeWin);
          simPickType = '💎 VICTORIA LOCAL';
          simEdgeVal = Math.max(3.5, hw - (100 / homeOddsNum));
        } else if (aw >= 52 && awayOddsNum <= 2.05 && dr < 27) {
          recommendedPick = `Victoria ${matchData.away.name} (1X2)`;
          simProbVal = aw;
          simOdds = matchData.market?.awayOdds || getFairOddsDecimal(probs.awayWin);
          simPickType = '💎 VICTORIA VISITANTE';
          simEdgeVal = Math.max(3.5, aw - (100 / awayOddsNum));
        } else if (hXg >= 1.25 && aXg >= 1.15 && bttsYes >= 62) {
          recommendedPick = `Ambos Equipos Anotan (Sí)`;
          simProbVal = bttsYes;
          simOdds = getFairOddsDecimal(Math.min(bttsYes - 4.5, 68));
          simPickType = '⚽ AMBOS EQUIPOS ANOTAN (BTTS - TIER 1)';
          simEdgeVal = Math.max(4.2, bttsYes - 55.5);
        } else if (hw >= aw) {
          recommendedPick = `${matchData.home.name} o Empate (1X)`;
          simProbVal = parseFloat(probs.doubleChance.dc1X);
          simOdds = probs.doubleChance.odds1X;
          simPickType = '🛡️ HÁNDICAP PROTEGIDO (+0.5 / DOBLE OPORTUNIDAD)';
          simEdgeVal = Math.max(3.5, simProbVal - 64);
        } else {
          recommendedPick = `${matchData.away.name} o Empate (X2)`;
          simProbVal = parseFloat(probs.doubleChance.dcX2);
          simOdds = probs.doubleChance.oddsX2;
          simPickType = '🛡️ HÁNDICAP PROTEGIDO (+0.5 / DOBLE OPORTUNIDAD)';
          simEdgeVal = Math.max(3.5, simProbVal - 64);
        }

        llmPrompt += `
        Probabilidades (Poisson Bivariado con Ajuste por Memoria IA):
        Local: ${probs.homeWin}% | Empate: ${probs.draw}% | Visita: ${probs.awayWin}%
        Doble Oportunidad 1X: ${probs.doubleChance.dc1X}% | Doble Oportunidad X2: ${probs.doubleChance.dcX2}%
        Over 1.5 Goles: ${probs.over15}% | Over 2.5 Goles: ${probs.over25}% | Over 3.5 Goles: ${probs.over35}% | Ambos Anotan: ${probs.bttsYes}% | Córners >9.5: ${corners.over}% (fuente córners — local: ${cornersSource.home === 'real' ? `dato real API-Sports (${matchData.home.cornersAvgReal} prom.)` : 'proyección derivada del xG'}; visita: ${cornersSource.away === 'real' ? `dato real API-Sports (${matchData.away.cornersAvgReal} prom.)` : 'proyección derivada del xG'})
        Marcadores más probables: ${probs.mostLikelyScores.map(s => s.score + ' (' + s.prob + ')').join(', ')}
        `;
      } else if (activeSport === 'mlb') {
        backgroundColor = "#171717";
        accentColor = "#ef4444";
        const [hWins, hLosses] = (matchData.home?.record || '0-0').split('-').map(Number);
        const [aWins, aLosses] = (matchData.away?.record || '0-0').split('-').map(Number);
        const hGames = (hWins || 0) + (hLosses || 0);
        const aGames = (aWins || 0) + (aLosses || 0);

        const probs = calculateMlbProbabilities(
          matchData.home.ops, matchData.away.pitcher.whip, 
          matchData.away.ops, matchData.home.pitcher.whip,
          matchData.home.elo, matchData.away.elo,
          matchData.home.daysRest, matchData.away.daysRest,
          learned.homePenalty, learned.awayPenalty, matchData.home.name,
          1.28, 1.28,
          hWins, hGames, aWins, aGames
        );
        mathProbs = { type: 'mlb', probs };

        const f5H = parseFloat(probs.f5?.homeMl || 50);
        const f5A = parseFloat(probs.f5?.awayMl || 50);
        const fullH = parseFloat(probs.homeWin);
        const fullA = parseFloat(probs.awayWin);
        const homeOddsNum = parseFloat(matchData.market?.homeOdds || getFairOddsDecimal(probs.homeWin));
        const awayOddsNum = parseFloat(matchData.market?.awayOdds || getFairOddsDecimal(probs.awayWin));

        // Si la ventaja de abridor en F5 es superior al juego completo, recomendar F5 ML
        const f5EdgeH = f5H - fullH;
        const f5EdgeA = f5A - fullA;

        if (f5EdgeH >= 4.0 && f5H >= 55) {
          recommendedPick = `${matchData.home.name} F5 Moneyline (1ras 5 Entradas)`;
          simProbVal = f5H;
          simOdds = probs.f5?.homeOdds || getFairOddsDecimal(f5H);
          simPickType = '⚾ MERCADO F5 (PRIMERAS 5 ENTRADAS)';
          simEdgeVal = Math.max(4.0, f5H - 51.5);
        } else if (f5EdgeA >= 4.0 && f5A >= 55) {
          recommendedPick = `${matchData.away.name} F5 Moneyline (1ras 5 Entradas)`;
          simProbVal = f5A;
          simOdds = probs.f5?.awayOdds || getFairOddsDecimal(f5A);
          simPickType = '⚾ MERCADO F5 (PRIMERAS 5 ENTRADAS)';
          simEdgeVal = Math.max(4.0, f5A - 51.5);
        } else if (fullH >= fullA) {
          if (homeOddsNum <= 2.05) {
            recommendedPick = `${matchData.home.name} Moneyline (ML)`;
            simProbVal = fullH;
            simOdds = matchData.market?.homeOdds || getFairOddsDecimal(fullH);
            simPickType = '💰 ALERTA DE VALOR (EV+)';
            simEdgeVal = Math.max(3.5, fullH - (100 / homeOddsNum));
          } else {
            recommendedPick = `${matchData.home.name} +1.5 Carreras (Runline Protegido)`;
            simProbVal = parseFloat(probs.runline?.homePlus15 || 65);
            simOdds = probs.runline?.homePlus15Odds || "1.62";
            simPickType = '🛡️ HÁNDICAP PROTEGIDO MLB (RUNLINE +1.5)';
            simEdgeVal = Math.max(4.0, simProbVal - 61);
          }
        } else {
          if (awayOddsNum <= 2.05) {
            recommendedPick = `${matchData.away.name} Moneyline (ML)`;
            simProbVal = fullA;
            simOdds = matchData.market?.awayOdds || getFairOddsDecimal(fullA);
            simPickType = '💰 ALERTA DE VALOR (EV+)';
            simEdgeVal = Math.max(3.5, fullA - (100 / awayOddsNum));
          } else {
            recommendedPick = `${matchData.away.name} +1.5 Carreras (Runline Protegido)`;
            simProbVal = parseFloat(probs.runline?.awayPlus15 || 65);
            simOdds = probs.runline?.awayPlus15Odds || "1.62";
            simPickType = '🛡️ HÁNDICAP PROTEGIDO MLB (RUNLINE +1.5)';
            simEdgeVal = Math.max(4.0, simProbVal - 61);
          }
        }

        llmPrompt += `
        Lanzador Local: ${matchData.home.pitcher?.name || 'TBD'} (WHIP: ${matchData.home.pitcher?.whip}) | Récord: ${matchData.home.record || 'N/A'}
        Lanzador Visita: ${matchData.away.pitcher?.name || 'TBD'} (WHIP: ${matchData.away.pitcher?.whip}) | Récord: ${matchData.away.record || 'N/A'}
        Prob. Victoria Local (9 Inn): ${probs.homeWin}% | Prob. Victoria Visita: ${probs.awayWin}%
        Mercado F5 (Primeras 5 Entradas): Local ${probs.f5?.homeMl}% | Visita ${probs.f5?.awayMl}%
        Runline Protegido (+1.5): Local ${probs.runline?.homePlus15}% | Visita ${probs.runline?.awayPlus15}%
        Total Carreras Esperadas: ${probs.expectedTotal} | Over 8.5 Carreras: ${probs.over85}%
        `;
      } else if (activeSport === 'nfl') {
        const isCol = Boolean(matchData.isCollege || matchData.sport === 'ncaaf' || footballLeague === 'ncaaf');
        backgroundColor = isCol ? "#1e1b4b" : "#022c22"; 
        accentColor = isCol ? "#8b5cf6" : "#f59e0b";
        const homeYpp = matchData.home?.ypp !== undefined ? matchData.home.ypp : (matchData.home?.netYardsPerPlay || (isCol ? 5.8 : 5.2));
        const awayYpp = matchData.away?.ypp !== undefined ? matchData.away.ypp : (matchData.away?.netYardsPerPlay || (isCol ? 5.8 : 5.2));
        const homeTo = matchData.home?.turnoverDiff !== undefined ? matchData.home.turnoverDiff : (matchData.home?.turnoverDifferential || 0);
        const awayTo = matchData.away?.turnoverDiff !== undefined ? matchData.away.turnoverDiff : (matchData.away?.turnoverDifferential || 0);

        const vegasSpread = parseFloat(matchData.vegas?.spread !== undefined ? matchData.vegas.spread : (matchData.market?.spread || (isCol ? -7.0 : -3.5)));
        const vegasTotal = parseFloat(matchData.vegas?.overUnder !== undefined ? matchData.vegas.overUnder : (matchData.market?.vegasOverUnder || (isCol ? 52.8 : 44.5)));
        const windMph = parseFloat(matchData.weather?.windMph || 0);

        const probs = calculateNflProbabilities(
          homeYpp, homeTo,
          awayYpp, awayTo,
          learned.homePenalty, learned.awayPenalty,
          vegasSpread,
          matchData.home?.epaNet, matchData.away?.epaNet,
          vegasTotal,
          windMph,
          isCol
        );
        mathProbs = { type: isCol ? 'ncaaf' : 'nfl', probs };

        const expectedLead = parseFloat(probs.expectedHomeLead);
        const homeCover = parseFloat(probs.homeCoverProb || calculateSpreadCoverProbability(expectedLead, vegasSpread, true, isCol));
        const awayCover = parseFloat(probs.awayCoverProb || calculateSpreadCoverProbability(expectedLead, vegasSpread, false, isCol));
        const keyEval = probs.keyEvaluation || {};
        const awaySpread = -vegasSpread;
        const homeSpreadFmt = vegasSpread > 0 ? `+${vegasSpread}` : `${vegasSpread}`;
        const awaySpreadFmt = awaySpread > 0 ? `+${awaySpread}` : `${awaySpread}`;

        if (keyEval.trapWarning) {
          const underdogIsAway = vegasSpread < 0;
          const underdogTeam = underdogIsAway ? matchData.away.name : matchData.home.name;
          const underdogSpread = Math.abs(vegasSpread);
          recommendedPick = `${underdogTeam} +${underdogSpread} (Hándicap Positivo)`;
          simProbVal = underdogIsAway ? awayCover : homeCover;
          simOdds = "1.91";
          simPickType = isCol ? '🎓 PROTECCIÓN UNDERDOG COLEGIAL (NCAAF)' : '🏈 PROTECCIÓN NÚMERO CLAVE (SHARP)';
          simEdgeVal = Math.max(4.0, simProbVal - 52.4);
        } else if (keyEval.keyAlert) {
          const favIsHome = vegasSpread < 0;
          const favTeam = favIsHome ? matchData.home.name : matchData.away.name;
          const favSpreadFmt = favIsHome ? homeSpreadFmt : awaySpreadFmt;
          recommendedPick = `${favTeam} ${favSpreadFmt} (Cubre Línea)`;
          simProbVal = favIsHome ? homeCover : awayCover;
          simOdds = "1.91";
          simPickType = isCol ? '💎 NÚMERO CLAVE COLEGIAL (-2.5)' : '💎 NÚMERO CLAVE FAVORABLE';
          simEdgeVal = Math.max(4.0, simProbVal - 52.4);
        } else if (probs.totalsEvaluation?.isValue && parseFloat(probs.totalsEvaluation?.edge) >= 6.0) {
          recommendedPick = probs.totalsEvaluation.pick;
          simProbVal = parseFloat(probs.totalsEvaluation.isUnder ? probs.totalsEvaluation.underProb : probs.totalsEvaluation.overProb);
          simOdds = probs.totalsEvaluation.odds || "1.91";
          simPickType = probs.totalsEvaluation.isUnder 
            ? (isCol ? '💨 TOTALES COLEGIAL (VALOR UNDER)' : '💨 TOTALES NFL (VALOR UNDER)') 
            : (isCol ? '🔥 TOTALES COLEGIAL (VALOR OVER)' : '🔥 TOTALES NFL (VALOR OVER)');
          simEdgeVal = parseFloat(probs.totalsEvaluation.edge);
        } else if (homeCover >= awayCover) {
          recommendedPick = `${matchData.home.name} ${homeSpreadFmt} (${vegasSpread > 0 ? 'Hándicap Positivo' : 'Cubre Línea de Vegas'})`;
          simProbVal = homeCover;
          simOdds = "1.91";
          simPickType = vegasSpread > 0 
            ? (isCol ? '🛡️ HÁNDICAP POSITIVO LOCAL (NCAAF)' : '🛡️ HÁNDICAP POSITIVO NFL (UNDERDOG PROTEGIDO)') 
            : (isCol ? '🎓 VENTAJA SPREAD COLEGIAL (NCAAF)' : '🏈 VENTAJA CONTRA EL SPREAD (NFL)');
          simEdgeVal = Math.max(3.5, homeCover - 52.4);
        } else {
          recommendedPick = `${matchData.away.name} ${awaySpreadFmt} (${awaySpread > 0 ? 'Hándicap Positivo' : 'Cubre Línea de Vegas'})`;
          simProbVal = awayCover;
          simOdds = "1.91";
          simPickType = awaySpread > 0 
            ? (isCol ? '🛡️ HÁNDICAP POSITIVO VISITANTE (NCAAF)' : '🛡️ HÁNDICAP POSITIVO NFL (UNDERDOG PROTEGIDO)') 
            : (isCol ? '🎓 VENTAJA SPREAD COLEGIAL (NCAAF)' : '🏈 VENTAJA CONTRA EL SPREAD (NFL)');
          simEdgeVal = Math.max(3.5, awayCover - 52.4);
        }

        llmPrompt += `
        Local Net YPP: ${homeYpp} | Diferencial Turnovers: ${homeTo}
        Visita Net YPP: ${awayYpp} | Diferencial Turnovers: ${awayTo}
        Prob. Victoria Local: ${probs.homeWin}% | Prob. Victoria Visita: ${probs.awayWin}%
        Spread Proyectado por Motor: ${probs.predictedSpread} (Línea Vegas: ${vegasSpread})
        Prob. Cobertura Spread: Local (${homeCover}%) vs Visita (${awayCover}%)
        Total Proyectado: ${probs.predictedTotal} pts (Línea Vegas: ${vegasTotal}) | Viento: ${windMph} mph (${matchData.weather?.notice || 'Clima estándar'})
        Evaluación de Totales: ${probs.totalsEvaluation?.pick} (Prob: ${probs.totalsEvaluation?.isUnder ? probs.totalsEvaluation?.underProb : probs.totalsEvaluation?.overProb}%, Edge: ${probs.totalsEvaluation?.edge}%)
        `;
      } else if (activeSport === 'nba') {
        backgroundColor = "#0b1329";
        accentColor = "#f59e0b";
        const probs = calculateNbaProbabilities(matchData);
        mathProbs = { type: 'nba', probs };

        const homeSpread = matchData.spread !== undefined && matchData.spread !== null ? matchData.spread : (matchData.odds?.spread !== undefined ? matchData.odds.spread : 0);
        const awaySpread = -homeSpread;
        const homeSpreadFmt = homeSpread > 0 ? `+${homeSpread}` : `${homeSpread}`;
        const awaySpreadFmt = awaySpread > 0 ? `+${awaySpread}` : `${awaySpread}`;
        const vegasTotal = matchData.total !== undefined && matchData.total !== null ? matchData.total : (matchData.odds?.overUnder !== undefined ? matchData.odds.overUnder : Math.round(probs.projectedTotal));

        const homeCover = probs.homeCoverProb;
        const awayCover = probs.awayCoverProb;
        const underProb = probs.underProb;
        const overProb = probs.overProb;

        if (underProb >= 58.0) {
          recommendedPick = `UNDER ${vegasTotal} Pts`;
          simProbVal = underProb;
          simOdds = "1.91";
          simPickType = '🏀 TOTALES NBA (UNDER)';
          simEdgeVal = Math.max(4.0, underProb - 52.4);
        } else if (overProb >= 58.0) {
          recommendedPick = `OVER ${vegasTotal} Pts`;
          simProbVal = overProb;
          simOdds = "1.91";
          simPickType = '🔥 TOTALES NBA (OVER)';
          simEdgeVal = Math.max(4.0, overProb - 52.4);
        } else if (homeCover >= awayCover) {
          recommendedPick = `${matchData.home.name} ${homeSpreadFmt} (Cubre Línea NBA)`;
          simProbVal = homeCover;
          simOdds = "1.91";
          simPickType = '🏀 VENTAJA SPREAD (NBA)';
          simEdgeVal = Math.max(3.5, homeCover - 52.4);
        } else {
          recommendedPick = `${matchData.away.name} ${awaySpreadFmt} (Cubre Línea NBA)`;
          simProbVal = awayCover;
          simOdds = "1.91";
          simPickType = '🏀 VENTAJA SPREAD (NBA)';
          simEdgeVal = Math.max(3.5, awayCover - 52.4);
        }

        llmPrompt += `
        Ritmo Proyectado (Pace): ${probs.projectedPace} posesiones
        Puntos Esperados: Local (${probs.homeExpectedScore}) vs Visita (${probs.awayExpectedScore})
        Total Proyectado: ${probs.projectedTotal} pts (Línea de Vegas: ${vegasTotal})
        Margen Proyectado: ${probs.projectedSpread > 0 ? '+' : ''}${probs.projectedSpread} pts
        Prob. Victoria Directa: Local (${probs.homeWinProb}%) vs Visita (${probs.awayWinProb}%)
        Prob. Cobertura de Spread: Local ${homeSpreadFmt} (${homeCover}%) vs Visita ${awaySpreadFmt} (${awayCover}%)
        Totales: Over ${vegasTotal} (${overProb}%) vs Under ${vegasTotal} (${underProb}%)
        `;
      }

      const historicalContext = getContextForPrompt(matchData.home.name, matchData.away.name, learned);
      llmPrompt += `\n${historicalContext}\n\nRedacta el Análisis Profundo del Pick oficial en 3 bloques siguiendo las instrucciones.`;

      setStep("🤖 Generando Radiografía Cuantitativa & Análisis Profundo con Gemini...");
      // La narrativa de Gemini es un adorno: si falla (saturación 503, cuota
      // 429, modelo retirado 404 o error de red), la simulación NO se pierde.
      // Se muestra el resultado matemático completo con un aviso (2026-11-19).
      let llmText = "";
      let aiNarrativeFailed = false;
      try {
        const { ok: llmOk, data: llmData } = await callGemini(MODEL, "generateContent", {
          systemInstruction: { parts: [{ text: buildSystemPrompt() }] },
          contents: [{ role: "user", parts: [{ text: llmPrompt }] }],
          generationConfig: { temperature: 0.4 }
        });
        if (!llmOk) throw new Error(llmData.error?.message || llmData.error || "Error en Gemini API");
        llmText = llmData.candidates?.[0]?.content?.parts?.[0]?.text || "";
        if (!llmText.trim()) throw new Error("Gemini devolvió una respuesta vacía.");
      } catch (geminiErr) {
        console.warn('Narrativa Gemini no disponible, se muestra solo el resultado matemático:', geminiErr.message);
        aiNarrativeFailed = true;
      }

      const tweets = aiNarrativeFailed
        ? ['⚠️ Análisis de IA no disponible (Gemini saturado o sin cuota). El resultado matemático de esta simulación es completo: probabilidad, consenso y stake están calculados y se muestran en esta tarjeta.']
        : llmText.split('---').map(t => t.trim()).filter(t => t.length > 0);

      // Evaluar Consenso Tripartito 3v1 y Kelly Stake también en el Simulador Manual
      let simMcStats = { stability: 65, risk: 'Medio' };
      try {
        if (activeSport === 'futbol') {
          const mc = simulateSoccerMatch(matchData.home?.xG, matchData.away?.xG, 10000);
          simMcStats = simPickType.includes('AMBOS EQUIPOS ANOTAN')
            ? { stability: mc.bttsStability || mc.stabilityScore, risk: mc.bttsRisk || mc.riskLevel }
            : { stability: mc.stabilityScore, risk: mc.riskLevel };
        } else if (activeSport === 'mlb') {
          const mc = simulateMlbMatch(
            matchData.home?.pitcher?.whip, matchData.away?.pitcher?.whip,
            matchData.home?.ops, matchData.away?.ops, 10000,
            matchData.home?.elo, matchData.away?.elo
          );
          simMcStats = { stability: mc.f5Stability, risk: mc.bullpenRisk };
        } else if (activeSport === 'nfl') {
          const isCol = Boolean(matchData.isCollege || matchData.sport === 'ncaaf' || footballLeague === 'ncaaf');
          const spread = matchData.vegas?.spread !== undefined ? matchData.vegas.spread : (isCol ? -7.0 : -3.5);
          const total = matchData.vegas?.overUnder !== undefined ? matchData.vegas.overUnder : (isCol ? 52.8 : 44.5);
          const wind = matchData.weather?.windMph || 0;
          const lead = parseFloat(mathProbs.probs?.expectedHomeLead || 0);
          const mc = simulateNflMatch(lead, spread, total, wind, 10000, isCol);
          simMcStats = { stability: mc.stabilityScore, risk: mc.riskLevel };
        } else if (activeSport === 'nba') {
          const spread = matchData.spread !== undefined && matchData.spread !== null ? matchData.spread : (matchData.odds?.spread !== undefined ? matchData.odds.spread : 0);
          const total = matchData.total !== undefined && matchData.total !== null ? matchData.total : (matchData.odds?.overUnder !== undefined ? matchData.odds.overUnder : 224.5);
          const lead = parseFloat(mathProbs.probs?.projectedSpread || 0);
          const mc = simulateNbaMatch(lead, spread, total, 10000);
          simMcStats = { stability: mc.stabilityScore, risk: mc.riskLevel };
        }
      } catch (e) {}

      const isColSport = activeSport === 'nfl' && (matchData.isCollege || matchData.sport === 'ncaaf' || footballLeague === 'ncaaf');
      const simConsensus = evaluateEnsembleConsensus({
        sport: isColSport ? 'ncaaf' : activeSport,
        match: matchData,
        probs: mathProbs.probs || {},
        mcStats: simMcStats,
        pickType: simPickType,
        edgeVal: simEdgeVal,
        prob: `${simProbVal.toFixed(0)}%`,
        odds: simOdds
      });

      const simStake = simConsensus?.kellyData?.units || parseFloat(simConsensus?.recommendedStake) || "1.0";

      if (simConsensus?.votesPassed === 3 || simConsensus?.isUnanimous) {
        autoSaveUnanimousPicks([{
          match: matchData,
          tier: 1,
          type: simPickType,
          pick: recommendedPick,
          reason: tweets[0],
          prob: `${simProbVal.toFixed(0)}%`,
          odds: simOdds,
          consensus: simConsensus
        }], activeSport);
      } else {
        savePrediction(matchData, mathProbs, tweets[0], recommendedPick, activeSport, simOdds, simStake);
      }
      loadHistoryAndLessons();

      setAnalysisResult({ 
        match: matchData, 
        mathProbs, 
        tweets, 
        consensus: simConsensus,
        learnedLessons: learned.lessons,
        aiNarrativeFailed,
        style: { bg: backgroundColor, accent: accentColor } 
      });

    } catch (err) {
      console.error(err);
      alert("Error: " + err.message);
    } finally {
      setLoading(false);
      setStep("");
    }
  }

  const exportAsImage = async () => {
    if (cardRef.current === null) return;
    try {
      const dataUrl = await toPng(cardRef.current, { cacheBust: true, backgroundColor: "#06080f" });
      const link = document.createElement("a");
      link.download = `FStats_${activeSport}_${analysisResult.match.home.name}.png`;
      link.href = dataUrl;
      link.click();
    } catch (err) {
      console.error("Error exporting image", err);
    }
  };

  return (
    <div className="min-h-screen p-3 sm:p-6 font-sans app-main-wrapper" style={{ background: "#070D1E", color: "#F8FAFC", minHeight: "100vh" }}>
      <div className="max-w-4xl mx-auto" style={{ maxWidth: 960, margin: "0 auto" }}>
        
        {/* Top Header Card */}
        <header className="terminal-header-card" style={{ background: "#0B132B", border: "1px solid #1E293B", borderRadius: 16, boxShadow: "0 4px 25px rgba(0,0,0,0.4)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12, marginBottom: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <div style={{ fontSize: 20, fontWeight: 900, color: "#FFFFFF", letterSpacing: -0.3 }}>
                FStats.mx Hub
              </div>
              <span style={{ background: "rgba(16, 185, 129, 0.15)", border: "1px solid rgba(16, 185, 129, 0.4)", color: "#34D399", fontSize: 11, fontWeight: 800, padding: "3px 12px", borderRadius: 9999, display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#10B981" }}></span> LIVE DATA ON
              </span>
              <span style={{ background: "rgba(217, 119, 6, 0.18)", border: "1px solid rgba(217, 119, 6, 0.45)", color: "#FBBF24", fontSize: 11, fontWeight: 800, padding: "3px 12px", borderRadius: 9999, display: "inline-flex", alignItems: "center", gap: 6 }}>
                📋 {lessons.length > 0 ? `${lessons.length} AUDITORÍAS` : '2 AUDITORÍAS'}
              </span>
            </div>
          </div>
          <div className="font-mono" style={{ fontSize: 10, color: "#64748B", letterSpacing: 0.8, textTransform: "uppercase", marginBottom: 14 }}>
            OFFICIAL MLB STATS API &bull; ESPN SCOREBOARDS &bull; DIXON-COLES ENGINE &bull; AUTO-VERIFIER
          </div>
          <div className="terminal-mini-metrics">
            <button 
              onClick={() => setShowSettings(true)}
              style={{ background: "#0F172A", border: "1px solid #334155", borderRadius: 8, padding: "6px 12px", cursor: "pointer", display: "flex", alignItems: "center", gap: 8, transition: "background 0.2s" }}
              title="Configuración The Odds API"
            >
              <span style={{ fontSize: 14 }}>⚙️</span>
              <div style={{ textAlign: "left" }}>
                <div style={{ fontSize: 9, color: "#94A3B8", fontWeight: 800, letterSpacing: 0.5 }}>THE ODDS API</div>
                <div className="font-mono" style={{ fontSize: 11, color: oddsApiKey.trim() ? "#10B981" : "#EF4444", fontWeight: 700 }}>
                  {oddsRemaining !== null ? `${oddsRemaining}/${oddsCapacity}` : '0 / 1000'}
                </div>
              </div>
            </button>
            <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
              <span style={{ fontSize: 10, fontWeight: 800, color: "#94A3B8", textTransform: "uppercase" }}>ACCURACY</span>
              <span className="font-mono" style={{ fontSize: 14, fontWeight: 800, color: "#FFFFFF" }}>{globalStats.accuracy}%</span>
            </div>
            <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
              <span style={{ fontSize: 10, fontWeight: 800, color: "#94A3B8", textTransform: "uppercase" }}>ROI (FLAT 1U)</span>
              <span className="font-mono" style={{ fontSize: 14, fontWeight: 800, color: parseFloat(globalStats.roi || 0) >= 0 ? "#10B981" : "#EF4444" }}>
                {parseFloat(globalStats.roi || 0) >= 0 ? `+${globalStats.roi}%` : `${globalStats.roi}%`}
              </span>
            </div>
            <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
              <span style={{ fontSize: 10, fontWeight: 800, color: "#C084FC", textTransform: "uppercase" }}>ROI (KELLY)</span>
              <span className="font-mono" style={{ fontSize: 14, fontWeight: 800, color: parseFloat(globalStats.kellyRoi || 0) >= 0 ? "#10B981" : "#EF4444" }}>
                {parseFloat(globalStats.kellyRoi || 0) >= 0 ? `+${globalStats.kellyRoi}%` : `${globalStats.kellyRoi}%`}
              </span>
            </div>
          </div>
        </header>

        {/* SECCIÓN 1: REESTRUCTURACIÓN DE KPIS */}
        <div style={{ marginBottom: 28 }}>
          <h3 className="section-title">
            REESTRUCTURACIÓN DE KPIS (MÉTRICAS FINANCIERAS)
          </h3>
          <div className="kpi-grid-container grid grid-cols-1 md:grid-cols-3 gap-3 md:gap-4">
            {/* Card 1: ACCURACY */}
            <div className="kpi-metric-card bg-slate-800 border border-slate-700 rounded-2xl p-4 sm:p-5" style={{ background: "#0B132B", border: "1px solid #1E293B", borderRadius: 16 }}>
              <div className="kpi-metric-title text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
                ACCURACY
              </div>
              <div className="kpi-metric-value font-mono font-extrabold text-white" style={{ fontFamily: "'JetBrains Mono', monospace", color: "#FFFFFF" }}>
                {globalStats.accuracy}%
              </div>
            </div>

            {/* Card 2: ROI (FLAT 1U) */}
            <div className="kpi-metric-card bg-slate-800 border border-slate-700 rounded-2xl p-4 sm:p-5" style={{ background: "#0B132B", border: "1px solid #1E293B", borderRadius: 16 }}>
              <div className="kpi-metric-title text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
                ROI (FLAT 1U)
              </div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div className={`kpi-metric-value font-mono font-extrabold ${parseFloat(globalStats.roi || 0) >= 0 ? 'text-emerald-400' : 'text-rose-500'}`} style={{ fontFamily: "'JetBrains Mono', monospace", color: parseFloat(globalStats.roi || 0) >= 0 ? "#10B981" : "#EF4444" }}>
                  {parseFloat(globalStats.roi || 0) >= 0 ? `+${globalStats.roi}%` : `${globalStats.roi}%`}
                </div>
                {/* Sparkline chart */}
                <svg className="flex-shrink-0" width="72" height="34" viewBox="0 0 72 34" fill="none">
                  {parseFloat(globalStats.roi || 0) >= 0 ? (
                    <>
                      <path d="M4 28 L18 20 L28 24 L44 10 L54 14 L66 4" stroke="#10B981" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
                      <path d="M56 4 L66 4 L66 14" stroke="#10B981" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
                    </>
                  ) : (
                    <>
                      <path d="M4 6 L18 14 L28 10 L44 24 L54 20 L66 30" stroke="#EF4444" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
                      <path d="M56 30 L66 30 L66 20" stroke="#EF4444" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
                    </>
                  )}
                </svg>
              </div>
            </div>

            {/* Card 3: ROI (KELLY) */}
            <div className="kpi-metric-card bg-slate-800 border border-slate-700 rounded-2xl p-4 sm:p-5" style={{ background: "#0B132B", border: "1px solid #1E293B", borderRadius: 16 }}>
              <div className="kpi-metric-title text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
                ROI (KELLY)
              </div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div className={`kpi-metric-value font-mono font-extrabold ${parseFloat(globalStats.kellyRoi || 0) >= 0 ? 'text-emerald-400' : 'text-rose-500'}`} style={{ fontFamily: "'JetBrains Mono', monospace", color: parseFloat(globalStats.kellyRoi || 0) >= 0 ? "#10B981" : "#EF4444" }}>
                  {parseFloat(globalStats.kellyRoi || 0) >= 0 ? `+${globalStats.kellyRoi}%` : `${globalStats.kellyRoi}%`}
                </div>
                <svg className="flex-shrink-0" width="72" height="34" viewBox="0 0 72 34" fill="none">
                  {parseFloat(globalStats.kellyRoi || 0) >= 0 ? (
                    <>
                      <path d="M4 28 L18 20 L28 24 L44 10 L54 14 L66 4" stroke="#10B981" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
                      <path d="M56 4 L66 4 L66 14" stroke="#10B981" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
                    </>
                  ) : (
                    <>
                      <path d="M4 6 L18 14 L28 10 L44 24 L54 20 L66 30" stroke="#EF4444" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
                      <path d="M56 30 L66 30 L66 20" stroke="#EF4444" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/>
                    </>
                  )}
                </svg>
              </div>
            </div>
          </div>
        </div>

        {/* BANNER DE AUTO-VERIFICACIÓN DE RESULTADOS OFICIALES */}
        {backgroundVerifiedBanner && (
          <div style={{
            background: "linear-gradient(135deg, #064e3b, #022c22)",
            border: "1px solid #10b981",
            borderRadius: 14,
            padding: "14px 20px",
            marginBottom: 20,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            boxShadow: "0 8px 25px rgba(16, 185, 129, 0.25)",
            flexWrap: "wrap",
            gap: 12
          }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <span style={{ fontSize: 24 }}>🔔</span>
              <div>
                <div style={{ fontSize: 13, fontWeight: 900, color: "#a7f3d0", letterSpacing: 0.5 }}>
                  AUTO-VERIFICACIÓN DE RESULTADOS OFICIALES (EN VIVO)
                </div>
                <div style={{ fontSize: 12, color: "#e2e8f0", marginTop: 2 }}>
                  Se consultaron marcadores oficiales en ESPN y MLB: <b>{backgroundVerifiedBanner.wonCount} Acertadas</b>, <b>{backgroundVerifiedBanner.lostCount} Fallidas</b>{backgroundVerifiedBanner.pushCount > 0 ? `, ${backgroundVerifiedBanner.pushCount} Push` : ''}. Tu banca y ROI han sido actualizados.
                </div>
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <button
                onClick={() => setActiveTab("historial")}
                style={{
                  background: "#10b981",
                  color: "#064e3b",
                  border: "none",
                  borderRadius: 6,
                  padding: "6px 14px",
                  fontSize: 11,
                  fontWeight: 900,
                  cursor: "pointer"
                }}
              >
                Ver Historial →
              </button>
              <button
                onClick={() => setBackgroundVerifiedBanner(null)}
                style={{
                  background: "transparent",
                  color: "#a7f3d0",
                  border: "none",
                  fontSize: 18,
                  cursor: "pointer",
                  padding: "2px 6px"
                }}
                title="Cerrar notificación"
              >
                ✕
              </button>
            </div>
          </div>
        )}

        {/* SECCIÓN 2: NAVEGACIÓN Y FILTROS DE DEPORTES */}
        <div style={{ marginBottom: activeSport === 'nfl' ? 12 : 28 }}>
          <h3 className="section-title" style={{ fontSize: 13, fontWeight: 800, letterSpacing: 0.6, textTransform: "uppercase", color: "#E2E8F0", marginBottom: 12 }}>
            NAVEGACIÓN Y FILTROS DE DEPORTES
          </h3>
          <div className="sport-segmented-bar flex bg-slate-800/50 p-1 rounded-xl w-full">
            <button
              onClick={() => setActiveSport("futbol")}
              className={`sport-segment-btn flex-1 ${activeSport === "futbol" ? "active" : ""}`}
            >
              <span>⚽</span> Fútbol
            </button>
            <button
              onClick={() => setActiveSport("mlb")}
              className={`sport-segment-btn flex-1 ${activeSport === "mlb" ? "active" : ""}`}
            >
              <span>⚾</span> MLB <span className="hidden sm:inline">(Grandes Ligas)</span>
            </button>
            <button
              onClick={() => setActiveSport("nfl")}
              className={`sport-segment-btn flex-1 ${activeSport === "nfl" ? "active" : ""}`}
            >
              <span>🏈</span> <span className="hidden sm:inline">Fútbol Americano </span>(NFL / NCAAF)
            </button>
            <button
              onClick={() => setActiveSport("nba")}
              className={`sport-segment-btn flex-1 ${activeSport === "nba" ? "active" : ""}`}
            >
              <span>🏀</span> Baloncesto <span className="hidden sm:inline">(NBA)</span>
            </button>
          </div>
        </div>

        {/* Sub-Liga Selector (NFL vs NCAAF Colegial) */}
        {activeSport === 'nfl' && (
          <div style={{ display: "flex", gap: 10, justifyContent: "center", alignItems: "center", marginBottom: 24, flexWrap: "wrap" }}>
            <div style={{ background: "rgba(30, 41, 59, 0.5)", padding: 4, borderRadius: 8, border: "1px solid #334155", display: "inline-flex", gap: 4 }}>
              <button
                onClick={() => setFootballLeague("nfl")}
                style={{
                  padding: "6px 14px",
                  background: footballLeague === "nfl" ? "#334155" : "transparent",
                  color: footballLeague === "nfl" ? "#FFFFFF" : "#94A3B8",
                  border: "none",
                  borderRadius: 6,
                  fontWeight: footballLeague === "nfl" ? 700 : 500,
                  fontSize: 12,
                  cursor: "pointer",
                  boxShadow: footballLeague === "nfl" ? "0 1px 3px rgba(0,0,0,0.3)" : "none",
                  transition: "all 0.15s"
                }}
              >
                🏈 NFL Profesional
              </button>
              <button
                onClick={() => setFootballLeague("ncaaf")}
                style={{
                  padding: "6px 14px",
                  background: footballLeague === "ncaaf" ? "#334155" : "transparent",
                  color: footballLeague === "ncaaf" ? "#FFFFFF" : "#94A3B8",
                  border: "none",
                  borderRadius: 6,
                  fontWeight: footballLeague === "ncaaf" ? 700 : 500,
                  fontSize: 12,
                  cursor: "pointer",
                  boxShadow: footballLeague === "ncaaf" ? "0 1px 3px rgba(0,0,0,0.3)" : "none",
                  transition: "all 0.15s"
                }}
              >
                🎓 NCAAF Colegial FBS
              </button>
            </div>

            {footballLeague === "ncaaf" && (
              <div style={{ background: "rgba(30, 41, 59, 0.5)", padding: 4, borderRadius: 8, border: "1px solid #334155", display: "inline-flex", gap: 4 }}>
                <button
                  onClick={() => setNcaafFilter("top25")}
                  style={{
                    padding: "6px 12px",
                    background: ncaafFilter === "top25" ? "#F59E0B" : "transparent",
                    color: ncaafFilter === "top25" ? "#0F172A" : "#94A3B8",
                    border: "none",
                    borderRadius: 6,
                    fontWeight: 700,
                    fontSize: 11,
                    cursor: "pointer",
                    transition: "all 0.15s"
                  }}
                >
                  ⭐ Top 25
                </button>
                <button
                  onClick={() => setNcaafFilter("all")}
                  style={{
                    padding: "6px 12px",
                    background: ncaafFilter === "all" ? "#334155" : "transparent",
                    color: ncaafFilter === "all" ? "#FFFFFF" : "#94A3B8",
                    border: "none",
                    borderRadius: 6,
                    fontWeight: 600,
                    fontSize: 11,
                    cursor: "pointer",
                    transition: "all 0.15s"
                  }}
                >
                  🌐 Todos FBS
                </button>
              </div>
            )}
          </div>
        )}

        {/* SECCIÓN 3: PESTAÑAS DE ACCIÓN DISCRETAS */}
        <div style={{ marginBottom: 28 }}>
          <h3 className="section-title" style={{ fontSize: 13, fontWeight: 800, letterSpacing: 0.6, textTransform: "uppercase", color: "#E2E8F0", marginBottom: 12 }}>
            PESTAÑAS DE ACCIÓN DISCRETAS
          </h3>
          <div className="action-tabs-bar flex border-b border-slate-800">
            <button 
              onClick={() => setActiveTab("simulador")} 
              className={`action-tab-btn ${activeTab === "simulador" ? "active" : ""}`}
            >
              Simulador Manual
            </button>
            <button 
              onClick={() => setActiveTab("radar")} 
              className={`action-tab-btn ${activeTab === "radar" ? "active" : ""}`}
            >
              <span>📡</span> Radar en Vivo {rawScheduleCount > 0 && <span className="font-mono text-xs opacity-80">({rawScheduleCount})</span>}
            </button>
            <button 
              onClick={() => setActiveTab("historial")} 
              className={`action-tab-btn ${activeTab === "historial" ? "active" : ""}`}
            >
              Historial y Rendimiento ({history.length || 1})
            </button>
            {activeSport === 'nfl' && (
              <button 
                onClick={() => { setActiveTab("nflweeks"); if (!nflWeekData) loadNflWeek(); }} 
                className={`action-tab-btn ${activeTab === "nflweeks" ? "active" : ""}`}
              >
                🏈 NFL Semanas {nflWeekData ? `(Week ${nflWeekData.weekNumber})` : ""}
              </button>
            )}
          </div>
        </div>

        {/* TAB RADAR DE OPORTUNIDADES */}
        {activeTab === "radar" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
            <div style={{ background: "linear-gradient(to right, #0f172a, #1e1b4b)", padding: 30, borderRadius: 16, border: "1px solid #312e81", textAlign: "center" }}>
              <div style={{ fontSize: 32, marginBottom: 10 }}>📡</div>
              <h2 style={{ margin: "0 0 10px 0", color: "#a5b4fc" }}>
                Radar de Oportunidades en Vivo ({activeSport === 'nfl' ? (footballLeague === 'ncaaf' ? 'NCAAF COLEGIAL FBS' : 'NFL') : activeSport === 'nba' ? 'BALONCESTO NBA' : activeSport.toUpperCase()})
              </h2>
              <p style={{ color: "#94a3b8", fontSize: 14, maxWidth: 580, margin: "0 auto 20px auto" }}>
                Revisión de partidos en tiempo real integrando <b>Big Data</b>, <b>Líneas de Vegas</b> y <b>Memoria de Aprendizaje IA</b> sobre fallos previos.
              </p>
              
              <div className="radar-header-actions" style={{ display: "flex", justifyContent: "center", gap: 15, marginBottom: 10 }}>
                <select 
                  value={radarDateRange} 
                  onChange={(e) => setRadarDateRange(e.target.value)}
                  style={{ padding: "10px 15px", borderRadius: 8, background: "#0b1120", color: "#fff", border: "1px solid #312e81", outline: "none", fontWeight: 700 }}>
                  <option value="hoy">🔴 Partidos de Hoy</option>
                  <option value="manana">🔵 Partidos de Mañana</option>
                  <option value="fin_de_semana">🟢 Próximos 3 Días</option>
                </select>
                <button 
                  onClick={runRadar} 
                  disabled={radarLoading}
                  style={{ padding: "10px 25px", background: "#8b5cf6", border: "none", borderRadius: 8, color: "#fff", fontWeight: 800, cursor: radarLoading ? "not-allowed" : "pointer" }}>
                  {radarLoading ? "Descargando Big Data..." : "Escanear Jornada Oficial"}
                </button>
              </div>
              {rawScheduleCount > 0 && (
                <div style={{ fontSize: 12, color: "#818cf8", marginTop: 10 }}>
                  ✓ {rawScheduleCount} partidos reales analizados en el feed oficial
                </div>
              )}
            </div>

            {radarResults.length > 0 && (() => {
              const isApprovedRadarPick = (r) => {
                if (!r) return false;
                const isUnan = Boolean(r.consensus?.isUnanimous || r.consensus?.votesPassed === 3);
                const isCons = Boolean(r.consensus?.votesPassed === 2 && !r.consensus?.rlmInfo?.isTrapForPick);
                const pNum = parseFloat(r.prob) || 0;
                const pStr = (r.pick || '').toLowerCase();
                const isST = pStr.includes('cubre') || pStr.includes('hándicap') || pStr.includes('handicap') || pStr.includes('over') || pStr.includes('under') || /[+-]\d+/.test(pStr);
                const mProb = isST ? pNum >= 55.5 : pNum >= 60.0;
                return (isUnan || isCons) && mProb && !r.consensus?.rlmInfo?.isTrapForPick;
              };

              const approvedRadarCount = radarResults.filter(isApprovedRadarPick).length;
              const unanimousRadarCount = radarResults.filter(r => r.consensus?.isUnanimous || r.consensus?.votesPassed === 3).length;
              const consensusRadarCount = radarResults.filter(r => r.consensus?.votesPassed === 2 && !r.consensus?.rlmInfo?.isTrapForPick).length;

              const displayedRadarResults = radarResults.filter(r => {
                if (radarFilter === "approved") return isApprovedRadarPick(r);
                if (radarFilter === "unanimous") return r.consensus?.isUnanimous || r.consensus?.votesPassed === 3;
                if (radarFilter === "consensus") return r.consensus?.votesPassed === 2 && !r.consensus?.rlmInfo?.isTrapForPick;
                return true;
              });

              return (
                <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
                    <div style={{ fontSize: 13, fontWeight: 800, color: "#94a3b8", letterSpacing: 0.5 }}>
                      💎 OPORTUNIDADES ({displayedRadarResults.length} de {radarResults.length})
                    </div>
                    <div style={{ display: "flex", gap: 8, fontSize: 11, fontWeight: 800, flexWrap: "wrap", alignItems: "center" }}>
                      <button
                        onClick={() => setRadarFilter(radarFilter === "approved" ? "all" : "approved")}
                        style={{
                          padding: "7px 14px",
                          background: radarFilter === "approved" ? "linear-gradient(135deg, #10b981, #059669)" : "#0f172a",
                          color: radarFilter === "approved" ? "#fff" : "#34d399",
                          border: radarFilter === "approved" ? "1.5px solid #34d399" : "1px solid #10b98155",
                          borderRadius: 8,
                          cursor: "pointer",
                          fontWeight: 900,
                          boxShadow: radarFilter === "approved" ? "0 0 16px rgba(16, 185, 129, 0.45)" : "none",
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          transition: "all 0.2s ease"
                        }}
                        title="Muestra únicamente selecciones que cumplen los mismos 7 filtros de Telegram"
                      >
                        ⭐ Solo Aprobadas ({approvedRadarCount})
                      </button>

                      <button
                        onClick={() => setRadarFilter(radarFilter === "unanimous" ? "all" : "unanimous")}
                        style={{
                          padding: "7px 13px",
                          background: radarFilter === "unanimous" ? "#10b981" : "#0f172a",
                          color: radarFilter === "unanimous" ? "#fff" : "#10b981",
                          border: radarFilter === "unanimous" ? "1.5px solid #10b981" : "1px solid #10b98133",
                          borderRadius: 8,
                          cursor: "pointer",
                          fontWeight: 800,
                          boxShadow: radarFilter === "unanimous" ? "0 0 14px rgba(16, 185, 129, 0.4)" : "none",
                          display: "flex",
                          alignItems: "center",
                          gap: 5,
                          transition: "all 0.2s ease"
                        }}
                      >
                        🗳️ 3/3 Élite ({unanimousRadarCount})
                      </button>

                      <button
                        onClick={() => setRadarFilter(radarFilter === "consensus" ? "all" : "consensus")}
                        style={{
                          padding: "7px 13px",
                          background: radarFilter === "consensus" ? "#06b6d4" : "#0f172a",
                          color: radarFilter === "consensus" ? "#fff" : "#22d3ee",
                          border: radarFilter === "consensus" ? "1.5px solid #06b6d4" : "1px solid #06b6d433",
                          borderRadius: 8,
                          cursor: "pointer",
                          fontWeight: 800,
                          boxShadow: radarFilter === "consensus" ? "0 0 14px rgba(6, 182, 212, 0.4)" : "none",
                          display: "flex",
                          alignItems: "center",
                          gap: 5,
                          transition: "all 0.2s ease"
                        }}
                      >
                        🚨 RLM / 2/3 ({consensusRadarCount})
                      </button>

                      <button
                        onClick={() => setRadarFilter("all")}
                        style={{
                          padding: "7px 13px",
                          background: radarFilter === "all" ? "#334155" : "#0f172a",
                          color: radarFilter === "all" ? "#fff" : "#94a3b8",
                          border: radarFilter === "all" ? "1.5px solid #64748b" : "1px solid #334155",
                          borderRadius: 8,
                          cursor: "pointer",
                          fontWeight: 800,
                          transition: "all 0.2s ease"
                        }}
                      >
                        📋 Todas ({radarResults.length})
                      </button>

                      <button
                        onClick={handleSaveRadarToHistory}
                        style={{
                          padding: "7px 14px",
                          background: "#10b981",
                          border: "none",
                          borderRadius: 8,
                          color: "#fff",
                          fontSize: 11,
                          fontWeight: 800,
                          cursor: "pointer",
                          display: "flex",
                          alignItems: "center",
                          gap: 5,
                          marginLeft: 4
                        }}
                      >
                        💾 Guardar en Historial ({radarResults.filter(r => r.tier !== 3).length})
                      </button>
                    </div>
                  </div>

                {saveActionMsg && (
                  <div style={{ background: "#064e3b", border: "1px solid #10b981", color: "#a7f3d0", padding: "12px 18px", borderRadius: 8, fontSize: 13, fontWeight: 800, display: "flex", alignItems: "center", gap: 8 }}>
                    <span>{saveActionMsg}</span>
                  </div>
                )}

                {/* Selector de Vista en MLB: Partidos vs Props */}
                {activeSport === 'mlb' && (
                  <div style={{ display: "flex", justifyContent: "center", gap: 12, margin: "6px 0 10px 0" }}>
                    <button
                      onClick={() => setMlbPropsView("partidos")}
                      style={{
                        padding: "8px 20px",
                        borderRadius: 8,
                        border: mlbPropsView === "partidos" ? "2px solid #3b82f6" : "1px solid #334155",
                        background: mlbPropsView === "partidos" ? "#1e3a8a" : "#0f172a",
                        color: mlbPropsView === "partidos" ? "#60a5fa" : "#94a3b8",
                        fontWeight: 800,
                        cursor: "pointer",
                        fontSize: 13,
                        display: "flex",
                        alignItems: "center",
                        gap: 6
                      }}
                    >
                      ⚾ Partidos & F5 ({radarResults.length})
                    </button>
                    <button
                      onClick={() => setMlbPropsView("props")}
                      style={{
                        padding: "8px 20px",
                        borderRadius: 8,
                        border: mlbPropsView === "props" ? "2px solid #a855f7" : "1px solid #334155",
                        background: mlbPropsView === "props" ? "#581c87" : "#0f172a",
                        color: mlbPropsView === "props" ? "#d8b4fe" : "#94a3b8",
                        fontWeight: 800,
                        cursor: "pointer",
                        fontSize: 13,
                        display: "flex",
                        alignItems: "center",
                        gap: 8
                      }}
                    >
                      👤 Laboratorio de Props (Ponches & Bases)
                      {(dailyMlbProps.topStrikeouts.length > 0 || dailyMlbProps.topTotalBases.length > 0) && (
                        <span style={{ background: "#a855f7", color: "#fff", padding: "1px 7px", borderRadius: 10, fontSize: 10, fontWeight: 900 }}>
                          {dailyMlbProps.topStrikeouts.length + dailyMlbProps.topTotalBases.length}
                        </span>
                      )}
                    </button>
                  </div>
                )}

                {activeSport === 'mlb' && mlbPropsView === 'props' ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
                    <div style={{ background: "#0b0f19", border: "1px solid #6b21a8", borderRadius: 12, padding: "16px 20px", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
                      <div>
                        <div style={{ fontSize: 16, fontWeight: 900, color: "#d8b4fe", display: "flex", alignItems: "center", gap: 8 }}>
                          <span>🔬 Laboratorio Statcast de Props MLB</span>
                          <span style={{ fontSize: 10, background: "#a855f722", color: "#c084fc", padding: "2px 8px", borderRadius: 6, border: "1px solid #a855f744" }}>MICRO-NIVEL OFICIAL</span>
                        </div>
                        <div style={{ fontSize: 12, color: "#94a3b8", marginTop: 4 }}>
                          Proyección de K/9 vs K% rival (Poisson) y poder aislado (ISO) vs lanzadores con alto WHIP.
                        </div>
                      </div>
                      <div style={{ fontSize: 11, color: "#64748b" }}>
                        Totalmente desacoplado de las líneas de equipo
                      </div>
                    </div>

                    {/* SECCIÓN 1: PONCHES DE PITCHERS */}
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 900, color: "#38bdf8", marginBottom: 12, display: "flex", alignItems: "center", gap: 6 }}>
                        <span>🎯 PONCHES DE LANZADORES ABRIDORES (STRIKEOUTS)</span>
                        <span style={{ fontSize: 10, color: "#64748b", fontWeight: 600 }}>(Top Picks por Ventaja Matemática)</span>
                      </div>
                      {dailyMlbProps.topStrikeouts.length === 0 ? (
                        <div style={{ background: "#0f172a", padding: 18, borderRadius: 10, color: "#64748b", fontSize: 13, textAlign: "center" }}>
                          No hay abridores anunciados con ventaja suficiente en el feed de hoy.
                        </div>
                      ) : (
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 14 }}>
                          {dailyMlbProps.topStrikeouts.map((prop, idx) => (
                            <div key={idx} style={{ background: "#0f172a", border: "1px solid #0284c744", borderRadius: 12, padding: 18, display: "flex", flexDirection: "column", gap: 12 }}>
                              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                                <div>
                                  <div style={{ fontSize: 10, color: "#38bdf8", fontWeight: 800 }}>{prop.team} vs {prop.opponent}</div>
                                  <div style={{ fontSize: 17, fontWeight: 900, color: "#f8fafc", marginTop: 2 }}>{prop.pitcherName}</div>
                                </div>
                                <span style={{ fontSize: 11, background: prop.isSharp ? "#10b98122" : "#38bdf822", color: prop.isSharp ? "#10b981" : "#38bdf8", padding: "2px 8px", borderRadius: 6, fontWeight: 800, border: `1px solid ${prop.isSharp ? '#10b98144' : '#38bdf844'}` }}>
                                  {prop.isSharp ? "🟢 SHARP EDGE" : "🔵 VALOR"}
                                </span>
                              </div>

                              <div style={{ background: "#0b1120", padding: "10px 14px", borderRadius: 8, display: "flex", justifyContent: "space-between", alignItems: "center", border: "1px solid #1e293b" }}>
                                <div>
                                  <div style={{ fontSize: 10, color: "#94a3b8" }}>LÍNEA ESTIMADA</div>
                                  <div style={{ fontSize: 16, fontWeight: 900, color: "#f8fafc" }}>{prop.line} K's</div>
                                </div>
                                <div>
                                  <div style={{ fontSize: 10, color: "#94a3b8" }}>PROYECCIÓN MODELO</div>
                                  <div style={{ fontSize: 16, fontWeight: 900, color: "#38bdf8" }}>{prop.projectedKs} K's</div>
                                </div>
                                <div>
                                  <div style={{ fontSize: 10, color: "#94a3b8" }}>PROB / EDGE</div>
                                  <div style={{ fontSize: 16, fontWeight: 900, color: "#10b981" }}>{prop.prob}% <span style={{ fontSize: 11, color: "#34d399" }}>({prop.edge > 0 ? `+${prop.edge}%` : `${prop.edge}%`})</span></div>
                                </div>
                              </div>

                              <div style={{ fontSize: 12, color: "#cbd5e1", lineHeight: 1.4, background: "#06080f", padding: "8px 12px", borderRadius: 6, borderLeft: "3px solid #38bdf8" }}>
                                <b style={{ color: "#38bdf8" }}>{prop.fullPick}:</b> {prop.reason}
                              </div>

                              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingTop: 4, borderTop: "1px solid #1e293b" }}>
                                <div style={{ fontSize: 11, color: "#64748b" }}>
                                  K/9: <b>{prop.k9}</b> | WHIP: <b>{prop.whip}</b> | K% Rival: <b>{prop.oppKRate}</b>
                                </div>
                                <button
                                  onClick={() => handleSaveProp(prop)}
                                  style={{ padding: "5px 12px", background: "#1e293b", border: "1px solid #10b981", color: "#10b981", borderRadius: 6, fontSize: 11, fontWeight: 800, cursor: "pointer" }}
                                >
                                  💾 Guardar Prop
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* SECCIÓN 2: BASES TOTALES (OVER 1.5 EXTRABASE) */}
                    <div style={{ marginTop: 10 }}>
                      <div style={{ fontSize: 14, fontWeight: 900, color: "#f59e0b", marginBottom: 12, display: "flex", alignItems: "center", gap: 6 }}>
                        <span>⚡ BASES TOTALES DE BATEADORES (OVER 1.5 EXTRABASE)</span>
                        <span style={{ fontSize: 10, color: "#94a3b8", fontWeight: 600 }}>*Boletos NO cuentan*</span>
                      </div>
                      {dailyMlbProps.topTotalBases.length === 0 ? (
                        <div style={{ background: "#0f172a", padding: 18, borderRadius: 10, color: "#64748b", fontSize: 13, textAlign: "center" }}>
                          No hay bateadores de alto ISO frente a abridores vulnerables en la cartelera de hoy.
                        </div>
                      ) : (
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 14 }}>
                          {dailyMlbProps.topTotalBases.map((prop, idx) => (
                            <div key={idx} style={{ background: "#0f172a", border: "1px solid #f59e0b44", borderRadius: 12, padding: 18, display: "flex", flexDirection: "column", gap: 12 }}>
                              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start" }}>
                                <div>
                                  <div style={{ fontSize: 10, color: "#f59e0b", fontWeight: 800 }}>{prop.team} vs {prop.opposingPitcher} ({prop.opponent})</div>
                                  <div style={{ fontSize: 17, fontWeight: 900, color: "#f8fafc", marginTop: 2 }}>{prop.batterName}</div>
                                </div>
                                <span style={{ fontSize: 11, background: "#f59e0b22", color: "#f59e0b", padding: "2px 8px", borderRadius: 6, fontWeight: 800, border: "1px solid #f59e0b44" }}>
                                  CUOTA ~{prop.marketOdds}
                                </span>
                              </div>

                              <div style={{ background: "#0b1120", padding: "10px 14px", borderRadius: 8, display: "flex", justifyContent: "space-between", alignItems: "center", border: "1px solid #1e293b" }}>
                                <div>
                                  <div style={{ fontSize: 10, color: "#94a3b8" }}>PODER (ISO / SLG)</div>
                                  <div style={{ fontSize: 14, fontWeight: 900, color: "#f8fafc" }}>.{prop.iso.split('.')[1]} / .{prop.slg.split('.')[1]}</div>
                                </div>
                                <div>
                                  <div style={{ fontSize: 10, color: "#94a3b8" }}>TB PROYECTADAS</div>
                                  <div style={{ fontSize: 15, fontWeight: 900, color: "#f59e0b" }}>{prop.projectedTB} TB</div>
                                </div>
                                <div>
                                  <div style={{ fontSize: 10, color: "#94a3b8" }}>PROBABILIDAD</div>
                                  <div style={{ fontSize: 15, fontWeight: 900, color: "#10b981" }}>{prop.prob}%</div>
                                </div>
                              </div>

                              <div style={{ fontSize: 12, color: "#cbd5e1", lineHeight: 1.4, background: "#06080f", padding: "8px 12px", borderRadius: 6, borderLeft: "3px solid #f59e0b" }}>
                                <b style={{ color: "#f59e0b" }}>{prop.fullPick}:</b> {prop.reason}
                              </div>

                              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingTop: 4, borderTop: "1px solid #1e293b" }}>
                                <div style={{ fontSize: 11, color: "#64748b" }}>
                                  Pitcher Rival WHIP: <b>{prop.pitcherWhip}</b> | Cuota Justa: <b>{prop.fairOdds}</b>
                                </div>
                                <button
                                  onClick={() => handleSaveProp(prop)}
                                  style={{ padding: "5px 12px", background: "#1e293b", border: "1px solid #10b981", color: "#10b981", borderRadius: 6, fontSize: 11, fontWeight: 800, cursor: "pointer" }}
                                >
                                  💾 Guardar Prop
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ) : displayedRadarResults.length === 0 ? (
                  <div style={{ background: "#0f172a", border: "1px solid #1e293b", padding: 36, borderRadius: 14, textAlign: "center", color: "#94a3b8", display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}>
                    <div style={{ fontSize: 32 }}>🔍</div>
                    <div style={{ fontSize: 16, fontWeight: 900, color: "#f8fafc" }}>
                      No hay selecciones que coincidan con el filtro activo.
                    </div>
                    <div style={{ fontSize: 13, color: "#64748b" }}>
                      Prueba seleccionando "Todas" para explorar la cartelera completa de partidos disponibles.
                    </div>
                    <button 
                      onClick={() => setRadarFilter("all")}
                      style={{ padding: "8px 20px", background: "#334155", color: "#fff", border: "none", borderRadius: 8, fontWeight: 800, cursor: "pointer", fontSize: 12, marginTop: 4 }}>
                      Mostrar Todas las Oportunidades ({radarResults.length})
                    </button>
                  </div>
                ) : (
                  displayedRadarResults.map((res, i) => {
                    const isUnan = Boolean(res.consensus?.isUnanimous || res.consensus?.votesPassed === 3);
                    const isCons = Boolean(res.consensus?.votesPassed === 2 && !res.consensus?.rlmInfo?.isTrapForPick);
                    const pNum = parseFloat(res.prob) || 0;
                    const pStr = (res.pick || '').toLowerCase();
                    const isST = pStr.includes('cubre') || pStr.includes('hándicap') || pStr.includes('handicap') || pStr.includes('over') || pStr.includes('under') || /[+-]\d+/.test(pStr);
                    const mProb = isST ? pNum >= 55.5 : pNum >= 60.0;
                    const isApp = (isUnan || isCons) && mProb && !res.consensus?.rlmInfo?.isTrapForPick;
                    const isRlm = Boolean(isCons && (res.consensus?.rlmInfo?.isRlmDetected || res.type?.includes('SMART MONEY') || res.type?.includes('STEAM')));

                    let cardBorder = `1px solid ${res.color}44`;
                    let cardBg = "#0f172a";
                    let cardShadow = "0 4px 20px rgba(0,0,0,0.2)";
                    let cardOpacity = 1;

                    if (isUnan && isApp) {
                      cardBorder = "1.5px solid #10b981";
                      cardBg = "linear-gradient(145deg, rgba(6, 44, 34, 0.45) 0%, #0c1522 100%)";
                      cardShadow = "0 0 25px rgba(16, 185, 129, 0.22), inset 0 0 15px rgba(16, 185, 129, 0.04), 0 8px 32px rgba(0, 0, 0, 0.4)";
                    } else if (isApp && (isRlm || isCons)) {
                      cardBorder = "1.5px solid #06b6d4";
                      cardBg = "linear-gradient(145deg, rgba(8, 38, 53, 0.5) 0%, #0c1522 100%)";
                      cardShadow = "0 0 25px rgba(6, 182, 212, 0.22), inset 0 0 15px rgba(6, 182, 212, 0.04), 0 8px 32px rgba(0, 0, 0, 0.4)";
                    } else {
                      cardBorder = "1px solid #334155";
                      cardBg = "#090d16";
                      cardShadow = "0 4px 15px rgba(0, 0, 0, 0.25)";
                      cardOpacity = 0.72;
                    }

                    return (
                    <div key={i} style={{ 
                      background: cardBg, 
                      border: cardBorder, 
                      borderRadius: 14, 
                      padding: 22, 
                      display: "flex", 
                      flexDirection: "column", 
                      gap: 14, 
                      boxShadow: cardShadow,
                      opacity: cardOpacity,
                      transition: "all 0.25s ease"
                    }}>
                      {/* Sello de Garantía y Estatus de Aprobación */}
                      {isUnan && isApp ? (
                        <div style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          background: "linear-gradient(90deg, rgba(16, 185, 129, 0.22), rgba(16, 185, 129, 0.04))",
                          border: "1px solid #10b98177",
                          borderRadius: 8,
                          padding: "6px 12px",
                          boxShadow: "0 0 14px rgba(16, 185, 129, 0.22)"
                        }}>
                          <span style={{ fontSize: 11, fontWeight: 900, color: "#34d399", display: "flex", alignItems: "center", gap: 6 }}>
                            <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#10b981", boxShadow: "0 0 10px #10b981" }}></span>
                            ✨ APROBADA POR TRIBUNAL • CALIFICADA PARA TELEGRAM
                          </span>
                          <span style={{ fontSize: 10, fontWeight: 800, color: "#10b981", background: "#10b98122", padding: "2px 8px", borderRadius: 4, border: "1px solid #10b98144" }}>
                            🗳️ 3/3 VOTOS ÉLITE • STAKE 1.0u - 2.0u
                          </span>
                        </div>
                      ) : isApp ? (
                        <div style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          background: "linear-gradient(90deg, rgba(6, 182, 212, 0.22), rgba(6, 182, 212, 0.04))",
                          border: "1px solid #06b6d477",
                          borderRadius: 8,
                          padding: "6px 12px",
                          boxShadow: "0 0 14px rgba(6, 182, 212, 0.22)"
                        }}>
                          <span style={{ fontSize: 11, fontWeight: 900, color: "#22d3ee", display: "flex", alignItems: "center", gap: 6 }}>
                            <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#06b6d4", boxShadow: "0 0 10px #06b6d4" }}></span>
                            🚨 DINERO INTELIGENTE (RLM) • STEAM INSTITUCIONAL
                          </span>
                          <span style={{ fontSize: 10, fontWeight: 800, color: "#06b6d4", background: "#06b6d422", padding: "2px 8px", borderRadius: 4, border: "1px solid #06b6d444" }}>
                            ⚖️ 2/3 CONSENSO • STAKE 0.4u
                          </span>
                        </div>
                      ) : (
                        <div style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          background: "rgba(30, 41, 59, 0.3)",
                          border: "1px solid #334155",
                          borderRadius: 8,
                          padding: "5px 12px"
                        }}>
                          <span style={{ fontSize: 11, fontWeight: 700, color: "#94a3b8", display: "flex", alignItems: "center", gap: 6 }}>
                            ⚠️ EN OBSERVACIÓN • SIN CONSENSO COMPLETO
                          </span>
                          <span style={{ fontSize: 10, color: "#64748b", background: "#1e293b", padding: "2px 6px", borderRadius: 4 }}>
                            FUERA DE TELEGRAM
                          </span>
                        </div>
                      )}

                      {/* Header de la tarjeta */}
                    <div className="radar-card-top" style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 10 }}>
                      <div>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                          <span style={{ fontSize: 10, background: "#1e293b", color: "#94a3b8", padding: "3px 8px", borderRadius: 4, fontWeight: 700 }}>
                            {res.match.league || activeSport.toUpperCase()}
                          </span>
                          {res.match.gameDate && (
                            <span style={{ fontSize: 11, color: "#64748b" }}>
                              🕒 {new Date(res.match.gameDate).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
                          )}
                          {res.match.lineupStatus && (
                            <span style={{ 
                              fontSize: 10, 
                              background: `${res.match.lineupStatus.color}22`, 
                              color: res.match.lineupStatus.color, 
                              padding: "2px 8px", 
                              borderRadius: 4, 
                              fontWeight: 800,
                              border: `1px solid ${res.match.lineupStatus.color}44` 
                            }}>
                              {res.match.lineupStatus.label}
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: 20, fontWeight: 900, color: "#f8fafc" }}>
                          {res.match.home.name} <span style={{ color: "#64748b", fontWeight: 400 }}>vs</span> {res.match.away.name}
                        </div>
                      </div>

                      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                        {res.tier === 1 && (
                          <span style={{ fontSize: 10, background: '#10b98122', color: '#10b981', padding: '3px 8px', borderRadius: 6, fontWeight: 800, border: '1px solid #10b98155' }}>
                            💎 TIER 1: JUGADA ÉLITE
                          </span>
                        )}
                        {res.tier === 2 && (
                          <span style={{ fontSize: 10, background: '#f59e0b22', color: '#f59e0b', padding: '3px 8px', borderRadius: 6, fontWeight: 800, border: '1px solid #f59e0b55' }}>
                            ⚡ TIER 2: MERCADO ALTERNO
                          </span>
                        )}
                        <span style={{ fontSize: 12, color: res.color, fontWeight: 800, background: `${res.color}22`, padding: "4px 10px", borderRadius: 6, border: `1px solid ${res.color}55` }}>
                          {res.type}
                        </span>
                      </div>
                    </div>

                    {/* SECCIÓN DEL PICK RECOMENDADO Y GESTIÓN DE BANCA */}
                    {(() => {
                      const pVal = parseFloat(res.prob) || 50;
                      const oddsVal = parseFloat(res.odds) || 1.90;
                      const cardKelly = calculateKellyStake(pVal, oddsVal);

                      return (
                        <div>
                          <div className="radar-card-recommendation" style={{ background: "linear-gradient(135deg, #1e293b, #0f172a)", border: "1px solid #334155", borderRadius: "10px 10px 0 0", padding: "12px 16px", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
                            <div>
                              <div style={{ fontSize: 10, fontWeight: 800, color: "#10b981", letterSpacing: 0.8 }}>🎯 PICK RECOMENDADO:</div>
                              <div style={{ fontSize: 16, fontWeight: 900, color: "#f8fafc", marginTop: 2 }}>{res.pick}</div>
                            </div>
                            <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
                              {res.prob && res.prob !== "?" && (
                                <div style={{ textAlign: "right" }}>
                                  <div style={{ fontSize: 10, color: "#94a3b8", fontWeight: 700 }}>PROBABILIDAD</div>
                                  <div style={{ fontSize: 15, fontWeight: 900, color: "#10b981" }}>{res.prob}</div>
                                </div>
                              )}
                              {res.odds && (
                                <div style={{ textAlign: "right" }}>
                                  <div style={{ fontSize: 10, color: "#94a3b8", fontWeight: 700 }}>CUOTA</div>
                                  <div style={{ fontSize: 15, fontWeight: 900, color: "#38bdf8" }}>{res.odds}</div>
                                </div>
                              )}
                              <div style={{ textAlign: "right", background: "#0b1120", padding: "4px 10px", borderRadius: 8, border: "1px solid #4c1d95" }}>
                                <div style={{ fontSize: 9, color: "#c084fc", fontWeight: 800 }}>STAKE KELLY</div>
                                <div style={{ fontSize: 14, fontWeight: 900, color: parseFloat(cardKelly.units) > 0 ? "#a855f7" : "#64748b" }}>
                                  {parseFloat(cardKelly.units) > 0 ? `${cardKelly.units}u (${cardKelly.kellyPct}%)` : "0.5u (Flat)"}
                                </div>
                              </div>
                            </div>
                          </div>
                          
                          {/* Barra de Gestión de Capital Kelly */}
                          <div style={{ background: "#090d16", border: "1px solid #1e293b", borderTop: "none", borderRadius: "0 0 10px 10px", padding: "6px 14px", display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11, color: "#94a3b8", flexWrap: "wrap", gap: 6 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                              <span>📊 Gestión Bankroll:</span>
                              <span style={{ fontWeight: 800, color: cardKelly.riskLevel.includes('🟢') ? '#10b981' : cardKelly.riskLevel.includes('🟡') ? '#f59e0b' : cardKelly.riskLevel.includes('🔴') ? '#ef4444' : '#64748b' }}>
                                {cardKelly.riskLevel}
                              </span>
                            </div>
                            {parseFloat(cardKelly.edge) !== 0 && (
                              <div style={{ fontWeight: 700, color: parseFloat(cardKelly.edge) > 0 ? '#10b981' : '#64748b' }}>
                                {parseFloat(cardKelly.edge) > 0 ? `Edge Matemático: +${cardKelly.edge}%` : `Línea ajustada sin sobreprecio`}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })()}

                    {/* SECCIÓN DE LA JUSTIFICACIÓN / POR QUÉ */}
                    <div style={{ background: "#06080f", borderLeft: `3px solid ${res.color}`, borderRadius: "0 8px 8px 0", padding: "10px 14px", fontSize: 13, color: "#cbd5e1", lineHeight: 1.4 }}>
                      <b style={{ color: "#e2e8f0" }}>¿Por qué se detectó?</b> {res.reason}
                    </div>

                    {/* DESGLOSE DEL TRIBUNAL DE CONSENSO (3v1) */}
                    {res.consensus && (
                      <div style={{ background: "#0b0f19", border: `1px solid ${res.consensus.badgeColor}44`, borderRadius: 8, padding: "10px 14px", display: "flex", flexDirection: "column", gap: 6, fontSize: 11 }}>
                        <div style={{ fontWeight: 800, color: res.consensus.badgeColor, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
                          <span>🗳️ Tribunal de Consenso (3v1): <b style={{ color: "#f8fafc" }}>{res.consensus.badgeText}</b></span>
                          <span style={{ fontSize: 10, color: "#94a3b8" }}>{res.consensus.recommendedStake}</span>
                        </div>
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 6, marginTop: 4 }}>
                          {res.consensus.breakdown.map((b, bIdx) => (
                            <div key={bIdx} style={{ background: "#06080f", padding: "6px 8px", borderRadius: 6, border: "1px solid #1e293b", display: "flex", alignItems: "flex-start", gap: 6 }}>
                              <span style={{ fontSize: 12 }}>{b.icon}</span>
                              <div>
                                <div style={{ fontWeight: 700, color: b.passed ? "#e2e8f0" : "#64748b" }}>{b.name}</div>
                                <div style={{ fontSize: 10, color: b.passed ? "#cbd5e1" : "#94a3b8" }}>{b.reason}</div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Footer con métricas y botón opcional de IA */}
                    <div className="radar-card-footer" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderTop: "1px solid #1e293b", paddingTop: 10, flexWrap: "wrap", gap: 10 }}>
                      <div style={{ display: "flex", gap: 10, fontSize: 11, color: "#64748b", flexWrap: "wrap", alignItems: "center" }}>
                        {res.consensus && (
                          <span style={{ 
                            color: res.consensus.badgeColor, 
                            fontWeight: 800, 
                            background: res.consensus.isUnanimous ? 'rgba(16, 185, 129, 0.12)' : 'rgba(245, 158, 11, 0.12)', 
                            border: `1px solid ${res.consensus.badgeColor}`, 
                            padding: '2px 8px', 
                            borderRadius: 4,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4
                          }}>
                            🗳️ {res.consensus.badgeText}
                          </span>
                        )}
                        {res.consensus?.rlmInfo?.isRlmDetected && (
                          <span style={{
                            color: res.consensus.rlmInfo.rlmType === 'FAVORABLE' ? '#10b981' : '#f59e0b',
                            fontWeight: 800,
                            background: res.consensus.rlmInfo.rlmType === 'FAVORABLE' ? 'rgba(16, 185, 129, 0.15)' : 'rgba(245, 158, 11, 0.15)',
                            border: `1px solid ${res.consensus.rlmInfo.rlmType === 'FAVORABLE' ? '#10b981' : '#f59e0b'}`,
                            padding: '2px 8px',
                            borderRadius: 4,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4
                          }} title={res.consensus.rlmInfo.reason}>
                            {res.consensus.rlmInfo.badgeText}
                          </span>
                        )}
                        {res.correlationNote && (
                          <span style={{
                            color: '#818cf8',
                            fontWeight: 800,
                            background: 'rgba(129, 140, 248, 0.12)',
                            border: '1px solid rgba(129, 140, 248, 0.3)',
                            padding: '2px 8px',
                            borderRadius: 4,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4
                          }} title={res.correlationNote}>
                            🧩 Combo Sinergia Positiva
                          </span>
                        )}
                        {res.mcStats && (
                          <span style={{ 
                            color: res.mcStats.risk === 'Bajo' ? '#10b981' : (res.mcStats.risk === 'Medio' ? '#f59e0b' : '#ef4444'), 
                            fontWeight: 800, 
                            background: res.mcStats.risk === 'Bajo' ? 'rgba(16, 185, 129, 0.12)' : (res.mcStats.risk === 'Medio' ? 'rgba(245, 158, 11, 0.12)' : 'rgba(239, 68, 68, 0.12)'), 
                            border: `1px solid ${res.mcStats.risk === 'Bajo' ? 'rgba(16, 185, 129, 0.3)' : (res.mcStats.risk === 'Medio' ? 'rgba(245, 158, 11, 0.3)' : 'rgba(239, 68, 68, 0.3)')}`, 
                            padding: '2px 8px', 
                            borderRadius: 4 
                          }}>
                            🎲 Monte Carlo 10k: {res.mcStats.stability}% Estabilidad [{res.mcStats.risk}]
                          </span>
                        )}
                        {res.match.weather?.notice && (
                          <span style={{ color: "#38bdf8", fontWeight: 800, background: "rgba(56, 189, 248, 0.12)", border: "1px solid rgba(56, 189, 248, 0.3)", padding: "2px 8px", borderRadius: 4 }}>
                            {res.match.weather.notice}
                          </span>
                        )}
                        {res.match.home.pitcher?.name && (
                          <span>⚾ Abridores: <b>{res.match.home.pitcher.name}</b> vs <b>{res.match.away.pitcher?.name || 'TBD'}</b></span>
                        )}
                        {res.match.home.record && (
                          <span>Récords: <b>{res.match.home.record}</b> vs <b>{res.match.away.record}</b></span>
                        )}
                        <span>Elo: <b>{res.match.home.elo}</b> vs <b>{res.match.away.elo}</b></span>
                        {res.meta && (
                          <span style={{ color: "#f59e0b" }}>({res.meta})</span>
                        )}
                      </div>

                      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                        {res.consensus?.isUnanimous ? (
                          <span style={{ padding: "6px 12px", background: "#064e3b", border: "1px solid #10b981", color: "#a7f3d0", borderRadius: 6, fontSize: 11, fontWeight: 800, display: "flex", alignItems: "center", gap: 5 }}>
                            ✅ Auto-Guardado en Auditoría (3/3)
                          </span>
                        ) : (
                          <button 
                            onClick={() => handleSaveSingleOpp(res)}
                            style={{ padding: "6px 14px", background: "#1e293b", border: "1px solid #10b981", color: "#10b981", borderRadius: 6, fontSize: 12, fontWeight: 800, cursor: "pointer", display: "flex", alignItems: "center", gap: 5 }}>
                            💾 Guardar Pick
                          </button>
                        )}
                        <button 
                          onClick={() => launchSimulatorWith(`${res.match.home.name} vs ${res.match.away.name}`)}
                          style={{ padding: "6px 14px", background: "transparent", border: "1px solid #3b82f6", color: "#3b82f6", borderRadius: 6, fontSize: 12, fontWeight: 800, cursor: "pointer", display: "flex", alignItems: "center", gap: 6 }}>
                          🔬 Análisis Profundo del Pick →
                        </button>
                      </div>
                    </div>
                  </div>
                );
              }))}
            </div>
          );
        })()}

            {/* COMBOS DE VALOR DEL MISMO JUEGO Y PARLEYS */}
            {radarResults.length > 0 && !radarLoading && (() => {
              // Agrupar picks por juego para detectar COMBOS DEL MISMO JUEGO (Same-Game Value)
              const gameGroups = {};
              radarResults.forEach(r => {
                const gKey = `${r.match.home.name} vs ${r.match.away.name}`;
                if (!gameGroups[gKey]) gameGroups[gKey] = [];
                gameGroups[gKey].push(r);
              });
              const sameGameCombos = Object.entries(gameGroups).filter(([_, picks]) => picks.length >= 2);

              // Filtrar para el parley: descartar picks Tier 3 o que indiquen pasar
              let availablePicks = [];
              if (parleyMode === "blindado") {
                // Parley Blindado: picks Tier 1 o 2 con prob >= 65% buscando alta tasa de acierto (75%+)
                availablePicks = radarResults.filter(r => r.tier <= 2 && parseFloat(r.prob) >= 65 && !r.pick.includes('⛔'));
                availablePicks.sort((a, b) => (parseFloat(b.prob) || 0) - (parseFloat(a.prob) || 0));
              } else {
                // Parley Alto Rendimiento: los de mayor EV+ y cuota atractiva
                availablePicks = radarResults.filter(r => r.tier <= 2 && !r.pick.includes('⛔'));
                availablePicks.sort((a, b) => {
                  let scoreA = 0, scoreB = 0;
                  if (a.type.includes('EV+')) scoreA += 100;
                  if (b.type.includes('EV+')) scoreB += 100;
                  if (a.meta && a.meta.includes('Edge: +')) scoreA += 50;
                  if (b.meta && b.meta.includes('Edge: +')) scoreB += 50;
                  return scoreB - scoreA;
                });
              }

              const topParley = [];
              const usedParleyGames = new Set();
              for (const p of availablePicks) {
                if (topParley.length >= 3) break;
                const gKey = `${p.match?.home?.name} vs ${p.match?.away?.name}`;
                if (!usedParleyGames.has(gKey)) {
                  topParley.push(p);
                  usedParleyGames.add(gKey);
                }
              }
              const parleyEval = topParley.length >= 2 ? evaluateCorrelatedCombo(topParley) : null;
              const combinedOdds = parleyEval ? parleyEval.cumulativeOdds : topParley.reduce((acc, curr) => acc * (parseFloat(curr.odds) || 1.5), 1).toFixed(2);
              const parleyProb = parleyEval ? (parseFloat(parleyEval.realJointProb) || 45) : topParley.reduce((acc, curr) => acc * ((parseFloat(curr.prob) || 50) / 100), 1) * 100;
              const parleyKelly = calculateKellyStake(parleyProb, parseFloat(combinedOdds) || 2.0, parleyMode === 'blindado' ? 0.25 : 0.15);

              const isBlindado = parleyMode === 'blindado';

              return (
                <div style={{ display: "flex", flexDirection: "column", gap: 30, marginTop: 40 }}>
                  {/* COMBOS DE VALOR DEL MISMO JUEGO (SAME-GAME VALUE) */}
                  {sameGameCombos.length > 0 && (
                    <div style={{ background: "linear-gradient(135deg, #090d16, #1e1b4b)", borderRadius: 16, border: "2px solid #818cf8", overflow: "hidden", boxShadow: "0 20px 25px -5px rgba(0, 0, 0, 0.5)" }}>
                      <div style={{ background: "#1e1b4b", padding: "16px 24px", display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid #4338ca", flexWrap: "wrap", gap: 12 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                          <div style={{ fontSize: 26 }}>🎯</div>
                          <div>
                            <h3 style={{ margin: 0, color: "#fff", fontSize: 18, fontWeight: 900, letterSpacing: 0.5 }}>
                              COMBOS DE VALOR EN EL MISMO JUEGO (SAME GAME VALUE)
                            </h3>
                            <div style={{ fontSize: 12, color: "#c7d2fe", marginTop: 2 }}>
                              Oportunidades con valor matemático simultáneo en el mismo encuentro (ej. Ganador + Mercado Alterno de Goles/Córners).
                            </div>
                          </div>
                        </div>
                        <span style={{ fontSize: 11, background: "#312e81", color: "#a5b4fc", padding: "4px 10px", borderRadius: 6, fontWeight: 800 }}>
                          {sameGameCombos.length} {sameGameCombos.length === 1 ? 'Combo Detectado' : 'Combos Detectados'}
                        </span>
                      </div>

                      <div style={{ padding: 20, display: "flex", flexDirection: "column", gap: 16 }}>
                        {sameGameCombos.map(([matchTitle, picks], idx) => {
                          const comboEval = evaluateCorrelatedCombo(picks);
                          const comboOdds = comboEval.cumulativeOdds || picks.reduce((acc, p) => acc * (parseFloat(p.odds) || 1.5), 1).toFixed(2);
                          const comboProbNum = parseFloat(comboEval.realJointProb) || (picks.reduce((acc, p) => acc * ((parseFloat(p.prob) || 50) / 100), 1) * 100);
                          const comboKelly = calculateKellyStake(comboProbNum, parseFloat(comboOdds) || 2.0, 0.20);

                          return (
                            <div key={idx} style={{ background: "#0b0f19", border: "1px solid #334155", borderRadius: 12, padding: 18 }}>
                              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, flexWrap: "wrap", gap: 8 }}>
                                <span style={{ fontSize: 15, fontWeight: 900, color: "#f8fafc" }}>
                                  🏟️ {matchTitle}
                                </span>
                                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                                  <span style={{ fontSize: 12, color: "#94a3b8" }}>Cuota Combinada:</span>
                                  <span style={{ fontSize: 18, fontWeight: 900, color: "#38bdf8", background: "#0f172a", padding: "2px 10px", borderRadius: 6, border: "1px solid #1e293b" }}>
                                    {comboOdds}
                                  </span>
                                </div>
                              </div>

                              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 10, marginBottom: 14 }}>
                                {picks.map((p, pIdx) => (
                                  <div key={pIdx} style={{ background: "#111827", border: `1px solid ${p.color}44`, borderRadius: 8, padding: "10px 14px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                                    <div>
                                      <span style={{ fontSize: 10, color: p.color, fontWeight: 800 }}>
                                        {p.tier === 1 ? '💎 TIER 1' : '⚡ TIER 2'} • {p.type}
                                      </span>
                                      <div style={{ fontSize: 14, fontWeight: 800, color: "#f8fafc", marginTop: 2 }}>
                                        {p.pick}
                                      </div>
                                    </div>
                                    <div style={{ textAlign: "right" }}>
                                      <div style={{ fontSize: 10, color: "#64748b" }}>Cuota</div>
                                      <div style={{ fontSize: 14, fontWeight: 800, color: "#38bdf8" }}>{p.odds}</div>
                                    </div>
                                  </div>
                                ))}
                              </div>

                              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderTop: "1px solid #1e293b", paddingTop: 12, flexWrap: "wrap", gap: 10 }}>
                                <div style={{ fontSize: 11, color: "#94a3b8", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                                  <span>🎯 Stake Sugerido: <b>{parseFloat(comboKelly.units) > 0 ? `${comboKelly.units}u` : '0.5u (Micro-Stake)'}</b></span>
                                  <span style={{ color: "#a5b4fc", fontWeight: 700 }}>• {comboEval.badgeText || 'Correlación en mismo juego'}</span>
                                  {comboEval.realJointProb && (
                                    <span style={{ color: "#38bdf8", fontWeight: 800, background: "rgba(56, 189, 248, 0.12)", border: "1px solid rgba(56, 189, 248, 0.3)", padding: "1px 6px", borderRadius: 4 }}>
                                      Prob: {comboEval.realJointProb} (Edge: {comboEval.parleyEdge})
                                    </span>
                                  )}
                                </div>
                                <button
                                  onClick={() => handleSaveParleyToHistory(picks, parseFloat(comboKelly.units) > 0 ? comboKelly.units : "0.5")}
                                  style={{
                                    padding: "7px 16px",
                                    background: "#4f46e5",
                                    border: "none",
                                    borderRadius: 8,
                                    color: "#fff",
                                    fontWeight: 800,
                                    fontSize: 12,
                                    cursor: "pointer",
                                    display: "flex",
                                    alignItems: "center",
                                    gap: 6
                                  }}
                                >
                                  💾 Guardar Combo Mismo Juego
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* PARLEY MULTI-JUEGO (IA PROFESIONAL) */}
                  {topParley.length >= 2 && (
                    <div style={{ background: isBlindado ? "linear-gradient(135deg, #020617, #064e3b)" : "linear-gradient(135deg, #020617, #312e81)", borderRadius: 16, border: `2px solid ${isBlindado ? '#10b981' : '#6366f1'}`, overflow: "hidden", boxShadow: "0 20px 25px -5px rgba(0, 0, 0, 0.5)" }}>
                  
                    {/* Header con Switch de Modo */}
                    <div style={{ background: isBlindado ? "#064e3b" : "#1e1b4b", padding: "16px 24px", display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: `1px solid ${isBlindado ? '#047857' : '#4338ca'}`, flexWrap: "wrap", gap: 12 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                        <div style={{ fontSize: 28 }}>{isBlindado ? '🛡️' : '🚀'}</div>
                        <div>
                          <h3 style={{ margin: 0, color: "#fff", fontSize: 18, fontWeight: 900, letterSpacing: 0.5 }}>
                            {isBlindado ? 'Combinada de Coberturas Protegidas (Doble Oportunidad & F5)' : 'Combinada de Alto Rendimiento (Max EV+)'}
                          </h3>
                          <div style={{ fontSize: 12, color: isBlindado ? "#a7f3d0" : "#c7d2fe", marginTop: 2 }}>
                            {isBlindado 
                              ? 'Combina selecciones de alta probabilidad individual (Doble Oportunidad 1X/X2 o F5 MLB) con gestión de micro-stake.'
                              : 'Combinada buscando el mayor desajuste de cuotas contra Las Vegas con riesgo recreativo.'}
                          </div>
                        </div>
                      </div>

                      <div style={{ display: "flex", gap: 6, background: "#0b0f19", padding: "4px", borderRadius: 8, border: "1px solid #1e293b" }}>
                        <button
                          onClick={() => setParleyMode('blindado')}
                          style={{ padding: "6px 14px", borderRadius: 6, border: "none", background: isBlindado ? "#10b981" : "transparent", color: isBlindado ? "#fff" : "#94a3b8", fontWeight: 800, fontSize: 11, cursor: "pointer", display: "flex", alignItems: "center", gap: 4 }}>
                          🛡️ Cobertura Protegida
                        </button>
                        <button
                          onClick={() => setParleyMode('alto_rendimiento')}
                          style={{ padding: "6px 14px", borderRadius: 6, border: "none", background: !isBlindado ? "#6366f1" : "transparent", color: !isBlindado ? "#fff" : "#94a3b8", fontWeight: 800, fontSize: 11, cursor: "pointer", display: "flex", alignItems: "center", gap: 4 }}>
                          🚀 Alto Rendimiento
                        </button>
                      </div>
                    </div>

                    {/* Advertencia Cuantitativa de Probabilidad Conjunta */}
                    <div style={{ background: "rgba(245, 158, 11, 0.08)", borderBottom: "1px solid rgba(245, 158, 11, 0.2)", padding: "10px 24px", display: "flex", alignItems: "center", gap: 10, fontSize: 12, color: "#fcd34d" }}>
                      <span>⚠️</span>
                      <div>
                        <b>Auditoría Cuantitativa:</b> Probabilidad real conjunta estimada: <b>{parleyProb.toFixed(1)}%</b>. En combinadas, las probabilidades y el margen del casino se multiplican. Juega únicamente como jugada secundaria recreativa (Stake máx. 0.5u).
                      </div>
                    </div>
                  
                  <div style={{ padding: 24, display: "flex", flexDirection: "column", gap: 16 }}>
                    {topParley.map((pick, i) => (
                      <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingBottom: 16, borderBottom: i !== topParley.length - 1 ? "1px dashed #334155" : "none" }}>
                        <div>
                          <div style={{ fontSize: 11, color: "#94a3b8", fontWeight: 700, marginBottom: 4 }}>
                            {pick.match.home.name} vs {pick.match.away.name}
                          </div>
                          <div style={{ fontSize: 16, fontWeight: 900, color: "#f8fafc" }}>
                            {pick.pick}
                          </div>
                          <div style={{ fontSize: 12, color: pick.color, fontWeight: 700, marginTop: 4 }}>
                            Motivo: {pick.type} {pick.meta && `(${pick.meta})`}
                          </div>
                        </div>
                        <div style={{ textAlign: "right", background: "#0f172a", padding: "8px 16px", borderRadius: 8, border: "1px solid #1e293b" }}>
                          <div style={{ fontSize: 10, color: "#64748b", fontWeight: 700 }}>CUOTA</div>
                          <div style={{ fontSize: 18, fontWeight: 900, color: "#38bdf8" }}>{pick.odds}</div>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div style={{ background: "#0f172a", padding: "20px 24px", display: "flex", justifyContent: "space-between", alignItems: "center", borderTop: "1px solid #1e293b", flexWrap: "wrap", gap: 15 }}>
                    <div>
                      <div style={{ fontSize: 12, color: "#94a3b8", fontWeight: 700 }}>CUOTA COMBINADA DEL PARLEY</div>
                      <div style={{ fontSize: 13, color: isBlindado ? "#34d399" : "#a5b4fc", marginTop: 4, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <span>🎯 Stake Kelly Recomendado: <b>{parseFloat(parleyKelly.units) > 0 ? `${parleyKelly.units}u (${parleyKelly.kellyPct}%)` : '0.5u (Micro-Stake)'}</b></span>
                        <span style={{ background: isBlindado ? "#064e3b" : "#312e81", color: isBlindado ? "#a7f3d0" : "#c7d2fe", padding: "2px 8px", borderRadius: 4, fontSize: 11, fontWeight: 800 }}>
                          {parleyKelly.riskLevel}
                        </span>
                      </div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
                      <div style={{ fontSize: 32, fontWeight: 900, color: isBlindado ? "#10b981" : "#818cf8", textShadow: `0 2px 10px ${isBlindado ? 'rgba(16, 185, 129, 0.4)' : 'rgba(99, 102, 241, 0.4)'}` }}>
                        {combinedOdds}
                      </div>
                      <button
                        onClick={() => handleSaveParleyToHistory(topParley, parseFloat(parleyKelly.units) > 0 ? parleyKelly.units : "0.5")}
                        style={{
                          padding: "10px 18px",
                          background: isBlindado ? "#10b981" : "#6366f1",
                          border: "none",
                          borderRadius: 8,
                          color: "#fff",
                          fontWeight: 800,
                          fontSize: 13,
                          cursor: "pointer",
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          boxShadow: "0 4px 12px rgba(0,0,0,0.3)"
                        }}
                      >
                        💾 Guardar Parley en Historial
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })()}

          </div>
        )}

        {/* TAB NFL SEMANAS */}
        {activeTab === "nflweeks" && activeSport === 'nfl' && (
          <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
            <div style={{ background: "linear-gradient(to right, #1c1917, #450a0a)", padding: 30, borderRadius: 16, border: "1px solid #7f1d1d", textAlign: "center" }}>
              <div style={{ fontSize: 38, marginBottom: 10 }}>🏈</div>
              <h2 style={{ margin: "0 0 8px 0", color: "#fca5a5" }}>
                NFL Semanas — Análisis Completo de la Jornada
              </h2>
              <p style={{ color: "#a8a29e", fontSize: 14, maxWidth: 600, margin: "0 auto 20px auto" }}>
                Todos los juegos de la semana con probabilidades matemáticas, picks recomendados y líneas de Las Vegas en un solo lugar.
              </p>
              
              <div style={{ display: "flex", justifyContent: "center", gap: 10, flexWrap: "wrap", marginBottom: 15 }}>
                <select 
                  value={nflWeekNumber || ''} 
                  onChange={(e) => loadNflWeek(parseInt(e.target.value))}
                  style={{ padding: "10px 15px", borderRadius: 8, background: "#1c1917", color: "#fff", border: "1px solid #7f1d1d", outline: "none", fontWeight: 700 }}>
                  {Array.from({ length: 18 }, (_, i) => i + 1).map(w => (
                    <option key={w} value={w}>Semana {w}</option>
                  ))}
                </select>
                <button 
                  onClick={() => loadNflWeek(nflWeekNumber, { force: true })}
                  disabled={nflWeekLoading}
                  style={{ padding: "10px 25px", background: "#ef4444", border: "none", borderRadius: 8, color: "#fff", fontWeight: 800, cursor: nflWeekLoading ? "not-allowed" : "pointer" }}>
                  {nflWeekLoading ? "Cargando..." : "Cargar Semana"}
                </button>
              </div>

              {nflWeekData && (
                <div style={{ fontSize: 12, color: "#f87171", marginTop: 5 }}>
                  ✓ Temporada {nflWeekData.seasonYear} — Semana {nflWeekData.weekNumber} — {nflWeekData.games.length} juegos cargados
                  {nflWeekLoadedAt && (
                    <span style={{ color: "#a8a29e" }}> · Actualizada {nflWeekLoadedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
                  )}
                </div>
              )}
            </div>

            {nflWeekError && !nflWeekLoading && (
              <div style={{ padding: 20, textAlign: "center", background: "#450a0a", borderRadius: 12, border: "1px solid #7f1d1d" }}>
                <div style={{ color: "#fca5a5", fontWeight: 700, fontSize: 14, marginBottom: 8 }}>⚠️ No se pudo cargar la semana NFL: {nflWeekError}</div>
                <button
                  onClick={() => loadNflWeek(nflWeekNumber, { force: true })}
                  style={{ padding: "8px 20px", background: "#ef4444", border: "none", borderRadius: 8, color: "#fff", fontWeight: 800, cursor: "pointer" }}>
                  Reintentar
                </button>
              </div>
            )}

            {nflWeekLoading && !nflWeekData && (
              <div style={{ padding: 40, textAlign: "center", background: "#0f172a", borderRadius: 12, border: "1px solid #1e293b" }}>
                <div style={{ fontSize: 24, marginBottom: 15, animation: "spin 1s linear infinite", display: "inline-block" }}>🏈</div>
                <div style={{ color: "#f87171", fontWeight: 600, fontSize: 14 }}>Descargando calendario NFL de ESPN...</div>
                <div style={{ color: "#94a3b8", fontSize: 12, marginTop: 6 }}>La primera carga puede tardar ~20 segundos (calendario + estadísticas + clima de los 16 juegos).</div>
              </div>
            )}

            {nflWeekLoading && nflWeekData && (
              <div style={{ padding: 12, textAlign: "center", background: "#0f172a", borderRadius: 12, border: "1px solid #1e293b" }}>
                <span style={{ fontSize: 16, animation: "spin 1s linear infinite", display: "inline-block" }}>🏈</span>
                <span style={{ color: "#f87171", fontWeight: 600, fontSize: 13, marginLeft: 8 }}>Actualizando semana {nflWeekNumber}… (la tabla se mantiene visible mientras se recarga)</span>
              </div>
            )}

            {nflWeekData && (
              <div style={{ display: "flex", flexDirection: "column", gap: 0, opacity: nflWeekLoading ? 0.55 : 1, transition: "opacity 0.3s" }}>
                {/* Header de la tabla */}
                <div className="nfl-grid-header" style={{ gap: 0, background: "#1e293b", borderRadius: "12px 12px 0 0", padding: "12px 16px", fontWeight: 800, fontSize: 11, color: "#94a3b8", textTransform: "uppercase", letterSpacing: 0.5 }}>
                  <div>Partido</div>
                  <div style={{ textAlign: "center" }}>Local %</div>
                  <div style={{ textAlign: "center" }}>Visita %</div>
                  <div style={{ textAlign: "center" }}>Línea Vegas</div>
                  <div style={{ textAlign: "center" }}>O/U Total</div>
                  <div style={{ textAlign: "center" }}>Pick FStats</div>
                </div>
                
                {nflWeekData.games.map((game, idx) => {
                  const analysis = getNflGameAnalysis(game);
                  const isEven = idx % 2 === 0;
                  const gameDate = new Date(game.gameDate);
                  const dayStr = gameDate.toLocaleDateString('es-MX', { weekday: 'short', month: 'short', day: 'numeric' });
                  const timeStr = gameDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                  
                  const confColor = analysis.confidence === "ALTA" ? "#10b981" : analysis.confidence === "MEDIA" ? "#f59e0b" : "#64748b";
                  const homeWinColor = analysis.homeWin >= 60 ? "#10b981" : analysis.homeWin >= 50 ? "#3b82f6" : "#ef4444";
                  const awayWinColor = analysis.awayWin >= 60 ? "#10b981" : analysis.awayWin >= 50 ? "#3b82f6" : "#ef4444";
                  
                  return (
                    <div key={game.id} className="nfl-grid-row" style={{
                      gap: 0,
                      background: isEven ? "#0f172a" : "#0b1120",
                      padding: "14px 16px",
                      alignItems: "center",
                      borderBottom: "1px solid #1e293b22",
                      ...(idx === nflWeekData.games.length - 1 ? { borderRadius: "0 0 12px 12px" } : {})
                    }}>
                      {/* Partido */}
                      <div>
                        <span className="mobile-label">Partido</span>
                        <div>
                          <div style={{ fontSize: 11, color: "#64748b", marginBottom: 3, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <span>{dayStr} · {timeStr}</span>
                            {game.lineupStatus && (
                              <span style={{ 
                                fontSize: 9, 
                                background: `${game.lineupStatus.color}22`, 
                                color: game.lineupStatus.color, 
                                padding: "1px 6px", 
                                borderRadius: 4, 
                                fontWeight: 800,
                                border: `1px solid ${game.lineupStatus.color}44` 
                              }}>
                                {game.lineupStatus.label}
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 14, fontWeight: 800, color: "#f8fafc" }}>
                            {game.away.abbr} <span style={{ color: "#64748b", fontWeight: 400 }}>@</span> {game.home.abbr}
                          </div>
                          <div style={{ fontSize: 11, color: "#94a3b8" }}>
                            {game.away.name} @ {game.home.name}
                          </div>
                          <div style={{ fontSize: 10, color: "#475569", marginTop: 2 }}>
                            QB: {game.home.qb || 'por confirmar'}{game.home.keyPlayer?.statsSource === 'espn' && game.home.keyPlayer?.passYardsAvg != null ? ` (${game.home.keyPlayer.passYardsAvg} yd/j, ${game.home.keyPlayer.passTd ?? 0} TD, ${game.home.keyPlayer.passInt ?? 0} INT)` : ''} vs {game.away.qb || 'por confirmar'}{game.away.keyPlayer?.statsSource === 'espn' && game.away.keyPlayer?.passYardsAvg != null ? ` (${game.away.keyPlayer.passYardsAvg} yd/j, ${game.away.keyPlayer.passTd ?? 0} TD, ${game.away.keyPlayer.passInt ?? 0} INT)` : ''}
                          </div>
                        </div>
                      </div>

                      {/* Local Win % */}
                      <div style={{ textAlign: "center" }}>
                        <span className="mobile-label">Local %</span>
                        <div>
                          <div style={{ fontSize: 22, fontWeight: 900, color: homeWinColor }}>
                            {analysis.homeWin.toFixed(0)}%
                          </div>
                          <div style={{ fontSize: 9, color: "#64748b" }}>Elo {game.home.elo}</div>
                        </div>
                      </div>

                      {/* Away Win % */}
                      <div style={{ textAlign: "center" }}>
                        <span className="mobile-label">Visita %</span>
                        <div>
                          <div style={{ fontSize: 22, fontWeight: 900, color: awayWinColor }}>
                            {analysis.awayWin.toFixed(0)}%
                          </div>
                          <div style={{ fontSize: 9, color: "#64748b" }}>Elo {game.away.elo}</div>
                        </div>
                      </div>

                      {/* Vegas Spread */}
                      <div style={{ textAlign: "center" }}>
                        <span className="mobile-label">Línea Vegas</span>
                        <div>
                          <div style={{ fontSize: 14, fontWeight: 800, color: game.hasRealSpread ? "#e2e8f0" : "#64748b" }}>
                            {game.hasRealSpread ? game.vegas.details : 'sin línea'}
                          </div>
                          <div style={{ fontSize: 10, color: "#64748b" }}>
                            Modelo: {analysis.predictedSpread}
                          </div>
                        </div>
                      </div>

                      {/* O/U Total */}
                      <div style={{ textAlign: "center" }}>
                        <span className="mobile-label">O/U Total</span>
                        <div>
                          <div style={{ fontSize: 14, fontWeight: 800, color: game.hasRealTotal ? "#e2e8f0" : "#64748b" }}>
                            {game.hasRealTotal ? game.vegas.overUnder : 'sin línea'}
                          </div>
                          <div style={{ fontSize: 10, color: "#64748b" }}>
                            Proy: {analysis.predictedTotal}
                          </div>
                          {analysis.totalsEvaluation?.isValue && (
                            <div style={{ fontSize: 10, color: analysis.totalsEvaluation.isUnder ? "#38bdf8" : "#f59e0b", fontWeight: 800, marginTop: 2 }}>
                              {analysis.totalsEvaluation.pick}
                            </div>
                          )}
                          {game.weather?.notice && (
                            <div style={{ fontSize: 9, color: "#94a3b8", marginTop: 2 }}>
                              {game.weather.notice}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Pick FStats */}
                      <div style={{ textAlign: "center", display: "flex", flexDirection: "column", alignItems: "center" }}>
                        <span className="mobile-label">Pick FStats</span>
                        <div style={{ display: "flex", flexDirection: "column", alignItems: "center" }}>
                          <div style={{
                            display: "inline-block",
                            padding: "4px 10px",
                            borderRadius: 6,
                            background: `${confColor}22`,
                            color: confColor,
                            border: `1px solid ${confColor}55`,
                            fontWeight: 800,
                            fontSize: 12,
                            marginBottom: 4
                          }}>
                            {analysis.pick.team}
                          </div>
                          <div style={{ fontSize: 10, color: "#94a3b8" }}>
                            {analysis.pick.type} {analysis.pick.detail}
                          </div>
                          {analysis.evMessage && (
                            <div style={{ fontSize: 10, color: "#14b8a6", fontWeight: 800, marginTop: 4 }}>
                              {analysis.evMessage} 💰
                            </div>
                          )}
                          <div style={{ fontSize: 9, color: confColor, fontWeight: 700, marginTop: 4 }}>
                            {analysis.confidence === "ALTA" ? "🔥 ALTA" : analysis.confidence === "MEDIA" ? "⚡ MEDIA" : "🔘 BAJA"}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}

                {/* Resumen al fondo */}
                {nflWeekData.games.length > 0 && (() => {
                  const allAnalysis = nflWeekData.games.map(g => getNflGameAnalysis(g));
                  const highConf = allAnalysis.filter(a => a.confidence === "ALTA");
                  const medConf = allAnalysis.filter(a => a.confidence === "MEDIA");
                  return (
                    <div style={{ background: "linear-gradient(135deg, #1e293b, #0f172a)", borderRadius: 12, padding: 20, marginTop: 20, border: "1px solid #334155" }}>
                      <h3 style={{ margin: "0 0 12px 0", color: "#f8fafc", fontSize: 16 }}>📊 Resumen Semana {nflWeekData.weekNumber}</h3>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 12 }}>
                        <div style={{ background: "#0f172a", padding: 14, borderRadius: 8, borderLeft: "3px solid #ef4444" }}>
                          <div style={{ fontSize: 10, color: "#94a3b8", fontWeight: 700 }}>TOTAL JUEGOS</div>
                          <div style={{ fontSize: 26, fontWeight: 900, color: "#ef4444" }}>{nflWeekData.games.length}</div>
                        </div>
                        <div style={{ background: "#0f172a", padding: 14, borderRadius: 8, borderLeft: "3px solid #10b981" }}>
                          <div style={{ fontSize: 10, color: "#94a3b8", fontWeight: 700 }}>PICKS CONFIANZA ALTA</div>
                          <div style={{ fontSize: 26, fontWeight: 900, color: "#10b981" }}>{highConf.length} 🔥</div>
                        </div>
                        <div style={{ background: "#0f172a", padding: 14, borderRadius: 8, borderLeft: "3px solid #f59e0b" }}>
                          <div style={{ fontSize: 10, color: "#94a3b8", fontWeight: 700 }}>PICKS CONFIANZA MEDIA</div>
                          <div style={{ fontSize: 26, fontWeight: 900, color: "#f59e0b" }}>{medConf.length} ⚡</div>
                        </div>
                        <div style={{ background: "#0f172a", padding: 14, borderRadius: 8, borderLeft: "3px solid #3b82f6" }}>
                          <div style={{ fontSize: 10, color: "#94a3b8", fontWeight: 700 }}>JUEGOS PAREJOS</div>
                          <div style={{ fontSize: 26, fontWeight: 900, color: "#3b82f6" }}>{nflWeekData.games.length - highConf.length - medConf.length}</div>
                        </div>
                      </div>
                      {highConf.length > 0 && (
                        <div style={{ marginTop: 15, padding: 12, background: "#10b98122", borderRadius: 8, border: "1px solid #10b98144" }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
                            <div style={{ fontSize: 12, fontWeight: 800, color: "#10b981" }}>🔥 MEJORES PICKS DE LA SEMANA (AUTO-SINCRONIZADOS CON AUDITORÍA):</div>
                            <button
                              onClick={() => {
                                let savedCount = 0;
                                nflWeekData.games.forEach((g, i) => {
                                  const a = allAnalysis[i];
                                  if (a.confidence !== "ALTA") return;
                                  savePrediction({
                                    sport: "nfl",
                                    match: `${g.home.name} vs ${g.away.name}`,
                                    league: "NFL",
                                    date: g.dateFormatted || new Date().toLocaleDateString('es-MX'),
                                    pick: `${a.pick.team} ${a.pick.detail} (${a.pick.type})`,
                                    confidence: `${Math.max(a.homeWin, a.awayWin).toFixed(0)}%`,
                                    odds: "1.91",
                                    homeTeam: g.home.name,
                                    awayTeam: g.away.name,
                                    consensusVotes: 3,
                                    consensusVerdict: "UNANIMIDAD_ELITE",
                                    source: "portal_nfl_week"
                                  });
                                  savedCount++;
                                });
                                loadHistoryAndLessons();
                                setSaveActionMsg(`✅ ${savedCount} pick(s) de Confianza Alta de la Semana ${nflWeekData.weekNumber} guardados en Historial y Rendimiento.`);
                                setTimeout(() => setSaveActionMsg(""), 6000);
                              }}
                              style={{ background: "#10b981", color: "#022c22", border: "none", padding: "6px 12px", borderRadius: 6, fontSize: 11, fontWeight: 800, cursor: "pointer" }}
                            >
                              💾 Guardar Picks en Historial ({highConf.length})
                            </button>
                          </div>
                          {nflWeekData.games.map((g, i) => {
                            const a = allAnalysis[i];
                            if (a.confidence !== "ALTA") return null;
                            return (
                              <div key={g.id} style={{ fontSize: 13, color: "#e2e8f0", marginBottom: 4 }}>
                                ✅ <b>{a.pick.team}</b> {a.pick.detail} ({a.pick.type}) — <span style={{ color: "#10b981" }}>{Math.max(a.homeWin, a.awayWin).toFixed(0)}%</span> | Vegas: {g.hasRealSpread ? g.vegas.details : 'sin línea'}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            )}
          </div>
        )}

        {/* TAB SIMULADOR */}
        {activeTab === "simulador" && (
          <>
            {/* SECCIÓN 4: BÚSQUEDA Y EJECUCIÓN (EL MOTOR) */}
            <div style={{ marginBottom: 28 }}>
              <h3 className="section-title" style={{ fontSize: 13, fontWeight: 800, letterSpacing: 0.6, textTransform: "uppercase", color: "#E2E8F0", marginBottom: 12 }}>
                BÚSQUEDA Y EJECUCIÓN (EL MOTOR)
              </h3>
              <div className="engine-flex-container w-full">
                <input 
                  value={query} 
                  onChange={e => setQuery(e.target.value)} 
                  onKeyDown={e => e.key === "Enter" && !loading && analyze()}
                  placeholder={`Buscar partido real, ej: ${activeSport === 'futbol' ? 'América vs Cruz Azul...' : activeSport === 'mlb' ? 'Yankees vs Dodgers...' : activeSport === 'nba' ? 'Lakers vs Celtics...' : 'Chiefs vs Ravens...'}`} 
                  disabled={loading}
                  className="engine-input-box bg-slate-800 border border-slate-700"
                />
                <button 
                  onClick={() => analyze()} 
                  disabled={loading || !query.trim()}
                  className="engine-exec-btn bg-slate-700 font-mono text-white"
                  style={{
                    cursor: (loading || !query.trim()) ? "not-allowed" : "pointer",
                    opacity: (loading || !query.trim()) ? 0.6 : 1
                  }}
                >
                  {loading ? (
                    <>
                      <svg style={{ width: 16, height: 16, animation: "spin 1s linear infinite" }} viewBox="0 0 24 24" fill="none">
                        <circle cx="12" cy="12" r="10" stroke="#64748B" strokeWidth="4" />
                        <path d="M4 12a8 8 0 018-8" stroke="#38BDF8" strokeWidth="4" strokeLinecap="round" />
                      </svg>
                      <span>EJECUTANDO...</span>
                    </>
                  ) : (
                    <>
                      <span className="engine-badge-tag">&gt;_</span>
                      <span>EJECUTAR SIMULACIÓN</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {loading && (
              <div style={{ padding: 40, textAlign: "center", background: "#0f172a", borderRadius: 12, border: "1px solid #1e293b" }}>
                <div style={{ fontSize: 24, marginBottom: 15, animation: "spin 1s linear infinite", display: "inline-block" }}>⚙️</div>
                <div style={{ color: "#3b82f6", fontWeight: 600, fontSize: 14 }}>{step}</div>
                <style>{`@keyframes spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}`}</style>
              </div>
            )}

            {analysisResult && !loading && (
              <div style={{ display: "flex", gap: 20, alignItems: "flex-start", flexWrap: "wrap" }}>
                
                {/* 1. MATCH CARD (EXPORTABLE) */}
                <div style={{ flex: "1 1 400px", display: "flex", flexDirection: "column", gap: 15 }}>
                  <button onClick={exportAsImage} style={{ alignSelf: "flex-end", padding: "8px 16px", background: "#10b981", color: "#fff", border: "none", borderRadius: 6, fontWeight: 700, cursor: "pointer", display: "flex", alignItems: "center", gap: 8 }}>
                    📸 Guardar PNG
                  </button>
                  
                  <div ref={cardRef} style={{ background: analysisResult.style.bg, border: "1px solid #1e293b", borderRadius: 16, overflow: "hidden", position: "relative" }}>
                    <div style={{ background: "#1e293b", padding: "12px 20px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span style={{ fontSize: 12, fontWeight: 800, color: "#94a3b8", letterSpacing: 1 }}>
                        {analysisResult.match.league || "FSTATS HUB"}
                      </span>
                      <span style={{ fontSize: 12, fontWeight: 800, color: analysisResult.style.accent, letterSpacing: 1 }}>
                        OFICIAL DATA
                      </span>
                    </div>

                    <div style={{ padding: "30px 24px" }}>
                      
                      {/* Alerta de Lección Aprendida */}
                      {analysisResult.learnedLessons && analysisResult.learnedLessons.length > 0 && (
                        <div style={{ background: "#a855f722", border: "1px solid #a855f755", color: "#d8b4fe", padding: "10px 14px", borderRadius: 8, fontSize: 11, fontWeight: 700, marginBottom: 15 }}>
                          🧠 MEMORIA IA APLICADA: Fallos previos recordados para este equipo. Se aplicó una penalización matemática preventiva del {(analysisResult.learnedLessons[0].penaltyModifier * 100).toFixed(0)}%.
                        </div>
                      )}

                      {analysisResult.match.market?.details && (
                         <div style={{ background: "#f59e0b22", color: "#f59e0b", padding: "8px 12px", borderRadius: 6, fontSize: 11, fontWeight: 800, textAlign: "center", marginBottom: 20 }}>
                           🎰 LÍNEA DE VEGAS: {analysisResult.match.market.details}
                         </div>
                      )}

                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 30 }}>
                        <div style={{ textAlign: "center", flex: 1 }}>
                          <div style={{ fontSize: 22, fontWeight: 900, color: "#f8fafc" }}>{analysisResult.match.home.name}</div>
                          {analysisResult.match.home.record && (
                            <div style={{ fontSize: 12, color: "#38bdf8", fontWeight: 700, marginTop: 2 }}>Récord: {analysisResult.match.home.record}</div>
                          )}
                          {analysisResult.match.home.pitcher?.name && (
                            <div style={{ fontSize: 11, color: "#f59e0b", marginTop: 2 }}>⚾ Abridor: {analysisResult.match.home.pitcher.name}</div>
                          )}
                          <div style={{ fontSize: 11, color: "#64748b", marginTop: 4 }}>ELO: {analysisResult.match.home.elo} | Forma: {analysisResult.match.home.recentForm}</div>
                        </div>

                        <div style={{ fontSize: 16, fontWeight: 800, color: "#475569", padding: "0 10px" }}>VS</div>

                        <div style={{ textAlign: "center", flex: 1 }}>
                          <div style={{ fontSize: 22, fontWeight: 900, color: "#f8fafc" }}>{analysisResult.match.away.name}</div>
                          {analysisResult.match.away.record && (
                            <div style={{ fontSize: 12, color: "#38bdf8", fontWeight: 700, marginTop: 2 }}>Récord: {analysisResult.match.away.record}</div>
                          )}
                          {analysisResult.match.away.pitcher?.name && (
                            <div style={{ fontSize: 11, color: "#f59e0b", marginTop: 2 }}>⚾ Abridor: {analysisResult.match.away.pitcher.name}</div>
                          )}
                          <div style={{ fontSize: 11, color: "#64748b", marginTop: 4 }}>ELO: {analysisResult.match.away.elo} | Forma: {analysisResult.match.away.recentForm}</div>
                        </div>
                      </div>

                      {/* FUTBOL UI */}
                      {analysisResult.mathProbs.type === 'futbol' && (
                        <>
                          <div style={{ marginBottom: 25 }}>
                            <ProgressBar label="LOCAL" prob={analysisResult.mathProbs.probs.homeWin} color={analysisResult.style.accent} />
                            <ProgressBar label="EMPATE" prob={analysisResult.mathProbs.probs.draw} color="#64748b" />
                            <ProgressBar label="VISITA" prob={analysisResult.mathProbs.probs.awayWin} color="#ec4899" />
                          </div>
                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 15, marginBottom: 15 }}>
                            <ProbBox label="OVER 2.5 GOLES" prob={analysisResult.mathProbs.probs.over25} color="#10b981" />
                            <ProbBox label="AMBOS ANOTAN" prob={analysisResult.mathProbs.probs.bttsYes} color="#f59e0b" />
                          </div>
                          {/* CÓRNERS REALES (2026-11-25): fuente por equipo — dato real de
                              API-Sports cuando existe, o proyección derivada del xG. */}
                          {analysisResult.mathProbs.props?.corners && (
                            <div style={{ fontSize: 12, color: "#94a3b8", marginBottom: 15 }}>
                              Córners &gt;9.5: {analysisResult.mathProbs.props.corners.over}% (esperados {analysisResult.mathProbs.props.corners.expectedTotal}) — Local: {analysisResult.mathProbs.cornersSource?.home === 'real' ? `dato real (API-Sports, ${analysisResult.match.home.cornersAvgReal} prom.)` : 'proyección derivada del xG'} · Visita: {analysisResult.mathProbs.cornersSource?.away === 'real' ? `dato real (API-Sports, ${analysisResult.match.away.cornersAvgReal} prom.)` : 'proyección derivada del xG'}
                            </div>
                          )}
                        </>
                      )}

                      {/* MLB UI */}
                      {analysisResult.mathProbs.type === 'mlb' && (
                        <>
                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 15, marginBottom: 15 }}>
                            <ProbBox label="WIN LOCAL" prob={analysisResult.mathProbs.probs.homeWin} color={analysisResult.style.accent} />
                            <ProbBox label="WIN VISITA" prob={analysisResult.mathProbs.probs.awayWin} color="#ec4899" />
                          </div>
                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 15 }}>
                            <ProbBox label="CARRERAS TOTALES" prob={analysisResult.mathProbs.probs.expectedTotal} color="#10b981" />
                            <ProbBox label="OVER 8.5 RUNS" prob={analysisResult.mathProbs.probs.over85} color="#f59e0b" />
                          </div>
                        </>
                      )}

                      {/* NFL UI */}
                      {analysisResult.mathProbs.type === 'nfl' && (
                        <div className="mobile-stack" style={{ display: "flex", gap: 15 }}>
                          <div style={{ flex: 1, background: "#0f172a", border: "1px solid #1e293b", borderRadius: 12, padding: "16px", textAlign: "center" }}>
                            <div style={{ fontSize: 11, fontWeight: 800, color: "#94a3b8" }}>SPREAD PROYECTADO</div>
                            <div style={{ fontSize: 24, fontWeight: 900, color: analysisResult.style.accent, marginTop: 5 }}>{analysisResult.mathProbs.probs.predictedSpread}</div>
                          </div>
                          <div style={{ flex: 1, background: "#0f172a", border: "1px solid #1e293b", borderRadius: 12, padding: "16px", textAlign: "center" }}>
                            <div style={{ fontSize: 11, fontWeight: 800, color: "#94a3b8" }}>WIN LOCAL</div>
                            <div style={{ fontSize: 24, fontWeight: 900, color: "#10b981", marginTop: 5 }}>{analysisResult.mathProbs.probs.homeWin}%</div>
                          </div>
                        </div>
                      )}

                      {/* NBA UI */}
                      {analysisResult.mathProbs.type === 'nba' && (
                        <div>
                          <div className="mobile-stack" style={{ display: "flex", gap: 12, marginBottom: 15 }}>
                            <div style={{ flex: 1, background: "#0f172a", border: "1px solid #1e293b", borderRadius: 12, padding: "14px", textAlign: "center" }}>
                              <div style={{ fontSize: 11, fontWeight: 800, color: "#94a3b8" }}>SPREAD ESPERADO</div>
                              <div style={{ fontSize: 22, fontWeight: 900, color: analysisResult.style.accent, marginTop: 4 }}>
                                {analysisResult.mathProbs.probs.projectedSpread > 0 ? `+${analysisResult.mathProbs.probs.projectedSpread}` : analysisResult.mathProbs.probs.projectedSpread} pts
                              </div>
                            </div>
                            <div style={{ flex: 1, background: "#0f172a", border: "1px solid #1e293b", borderRadius: 12, padding: "14px", textAlign: "center" }}>
                              <div style={{ fontSize: 11, fontWeight: 800, color: "#94a3b8" }}>TOTAL PROYECTADO</div>
                              <div style={{ fontSize: 22, fontWeight: 900, color: "#10b981", marginTop: 4 }}>
                                {analysisResult.mathProbs.probs.projectedTotal} pts
                              </div>
                            </div>
                            <div style={{ flex: 1, background: "#0f172a", border: "1px solid #1e293b", borderRadius: 12, padding: "14px", textAlign: "center" }}>
                              <div style={{ fontSize: 11, fontWeight: 800, color: "#94a3b8" }}>RITMO (PACE)</div>
                              <div style={{ fontSize: 22, fontWeight: 900, color: "#38bdf8", marginTop: 4 }}>
                                {analysisResult.mathProbs.probs.projectedPace} pos
                              </div>
                            </div>
                          </div>
                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                            <ProbBox label="WIN LOCAL" prob={analysisResult.mathProbs.probs.homeWinProb} color={analysisResult.style.accent} />
                            <ProbBox label="WIN VISITA" prob={analysisResult.mathProbs.probs.awayWinProb} color="#ec4899" />
                          </div>
                        </div>
                      )}

                      {/* GESTIÓN DE CAPITAL (CRITERIO DE KELLY) */}
                      {(() => {
                        let topProb = 50;
                        if (analysisResult.mathProbs.type === 'futbol') {
                          topProb = Math.max(parseFloat(analysisResult.mathProbs.probs.homeWin), parseFloat(analysisResult.mathProbs.probs.awayWin), parseFloat(analysisResult.mathProbs.probs.draw));
                        } else if (analysisResult.mathProbs.type === 'mlb') {
                          topProb = Math.max(parseFloat(analysisResult.mathProbs.probs.homeWin), parseFloat(analysisResult.mathProbs.probs.awayWin));
                        } else if (analysisResult.mathProbs.type === 'nba') {
                          topProb = Math.max(parseFloat(analysisResult.mathProbs.probs.homeWinProb), parseFloat(analysisResult.mathProbs.probs.awayWinProb));
                        } else {
                          topProb = Math.max(parseFloat(analysisResult.mathProbs.probs.homeWin), parseFloat(analysisResult.mathProbs.probs.awayWin));
                        }

                        const marketDecimal = parseFloat(analysisResult.match.market?.current || analysisResult.match.market?.homeOdds || (100 / topProb).toFixed(2));
                        const simKelly = calculateKellyStake(topProb, marketDecimal);

                        return (
                          <div style={{ marginTop: 20, background: "linear-gradient(135deg, #0b1120, #0f172a)", border: "1px solid #334155", borderRadius: 12, padding: "14px 18px" }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, flexWrap: "wrap", gap: 8 }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                <span style={{ fontSize: 16 }}>💰</span>
                                <span style={{ fontSize: 11, fontWeight: 800, color: "#38bdf8", letterSpacing: 0.5 }}>GESTIÓN DE BANKROLL (CRITERIO DE KELLY)</span>
                              </div>
                              <span style={{ fontSize: 10, background: "#1e293b", color: "#94a3b8", padding: "2px 8px", borderRadius: 4, fontWeight: 700 }}>Quarter-Kelly (Protección Anti-Quiebra)</span>
                            </div>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
                              <div>
                                <div style={{ fontSize: 10, color: "#64748b", fontWeight: 700 }}>STAKE RECOMENDADO:</div>
                                <div style={{ fontSize: 18, fontWeight: 900, color: parseFloat(simKelly.units) > 0 ? "#10b981" : "#94a3b8", marginTop: 2 }}>
                                  {parseFloat(simKelly.units) > 0 ? `${simKelly.units} Unidades (${simKelly.kellyPct}% del Bank)` : "0.5 Unidades (Flat Stake)"}
                                </div>
                              </div>
                              <div style={{ textAlign: "right" }}>
                                <div style={{ fontSize: 10, color: "#64748b", fontWeight: 700 }}>PERFIL DE RIESGO:</div>
                                <div style={{ fontSize: 13, fontWeight: 800, color: simKelly.riskLevel.includes('🟢') ? '#10b981' : simKelly.riskLevel.includes('🟡') ? '#f59e0b' : '#94a3b8', marginTop: 2 }}>
                                  {simKelly.riskLevel}
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                </div>

                {/* 2. ANÁLISIS PROFUNDO DEL PICK (TEXT OUTPUT) */}
                <div style={{ flex: "1 1 350px", display: "flex", flexDirection: "column", gap: 15 }}>
                  <div style={{ padding: "8px 16px", background: "#1e293b", color: "#e2e8f0", borderRadius: 6, fontWeight: 700, display: "inline-block" }}>
                    📊 Radiografía Cuantitativa & Análisis Profundo del Pick (IA Big Data)
                  </div>
                  {analysisResult.aiNarrativeFailed && (
                    <div style={{ background: "#451a03", border: "1px solid #f59e0b", borderRadius: 12, padding: "12px 16px", fontSize: 13, color: "#fde68a", fontWeight: 700 }}>
                      ⚠️ La narrativa de IA no se generó (Gemini saturado o sin cuota). El resultado matemático de la simulación está completo abajo.
                    </div>
                  )}
                  {analysisResult.tweets.map((tweet, idx) => (
                    <div key={idx} style={{ background: "#0f172a", border: "1px solid #1e293b", borderRadius: 12, padding: "20px", position: "relative" }}>
                      <div style={{ position: "absolute", top: 10, right: 15, fontSize: 10, color: "#64748b", fontWeight: 800 }}>
                        {idx === 0 ? 'BLOQUE 1: DIAGNÓSTICO CUANTITATIVO' : (idx === 1 ? 'BLOQUE 2: FACTORES CLAVE & MATCHUP' : 'BLOQUE 3: ESTRATEGIA & KELLY')}
                      </div>
                      <div style={{ fontSize: 15, color: "#e2e8f0", lineHeight: 1.5, whiteSpace: "pre-wrap", marginTop: 10 }}>
                        {tweet}
                      </div>
                      <button 
                        onClick={() => navigator.clipboard.writeText(tweet)}
                        style={{ marginTop: 15, background: "transparent", border: "1px solid #3b82f6", color: "#3b82f6", padding: "6px 12px", borderRadius: 6, fontSize: 12, cursor: "pointer" }}>
                        Copiar Bloque
                      </button>
                    </div>
                  ))}
                </div>

              </div>
            )}
          </>
        )}

        {/* TAB HISTORIAL & MEMORIA IA */}
        {activeTab === "historial" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 25 }}>
            
            {/* Header con botón de Auto-Verificación */}
            <div style={{ background: "#0f172a", border: "1px solid #1e293b", borderRadius: 14, padding: "20px 24px", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 15 }}>
              <div>
                <h3 style={{ margin: "0 0 6px 0", fontSize: 18, color: "#f8fafc", fontWeight: 900 }}>
                  🧠 Auditoría Automática con Fuentes Oficiales
                </h3>
                <p style={{ margin: 0, fontSize: 13, color: "#94a3b8" }}>
                  Consulta los marcadores finales reales en {activeSport === 'mlb' ? 'MLB Stats API' : activeSport === 'futbol' ? 'ESPN Soccer' : activeSport === 'nba' ? 'ESPN NBA' : 'ESPN NFL'} para resolver automáticamente los picks pendientes y auditar fallos con IA.
                </p>
              </div>

              <button 
                onClick={handleAutoVerify} 
                disabled={autoVerifying}
                style={{ 
                  padding: "12px 20px", 
                  background: "linear-gradient(135deg, #10b981, #059669)", 
                  color: "#fff", 
                  border: "none", 
                  borderRadius: 8, 
                  fontWeight: 800, 
                  fontSize: 13, 
                  cursor: autoVerifying ? "not-allowed" : "pointer",
                  display: "flex", alignItems: "center", gap: 8,
                  boxShadow: "0 4px 15px rgba(16, 185, 129, 0.3)"
                }}>
                {autoVerifying ? "🔄 Consultando Resultados Oficiales..." : `🔄 Auto-Verificar con APIs Oficiales (${activeSport === 'mlb' ? 'MLB Stats API' : activeSport === 'futbol' ? 'ESPN Soccer' : activeSport === 'nba' ? 'ESPN NBA' : 'ESPN NFL'})`}
              </button>
            </div>

            {autoVerifyMsg && (
              <div style={{ background: "#10b98122", border: "1px solid #10b98155", color: "#6ee7b7", padding: "12px 16px", borderRadius: 8, fontSize: 13, fontWeight: 700 }}>
                ℹ️ {autoVerifyMsg}
              </div>
            )}

            {/* Tarjetas de Estadísticas Globales */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 15 }}>
              <div style={{ background: "#0f172a", border: "1px solid #1e293b", borderRadius: 12, padding: "16px 20px" }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: "#94a3b8" }}>TOTAL PICKS ANALIZADOS</div>
                <div style={{ fontSize: 24, fontWeight: 900, color: "#f8fafc", marginTop: 4 }}>{history.length}</div>
              </div>
              <div style={{ background: "#0f172a", border: "1px solid #1e293b", borderRadius: 12, padding: "16px 20px" }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: "#10b981" }}>ACERTADOS (WINS)</div>
                <div style={{ fontSize: 24, fontWeight: 900, color: "#10b981", marginTop: 4 }}>{globalStats.won}</div>
              </div>
              <div style={{ background: "#0f172a", border: "1px solid #1e293b", borderRadius: 12, padding: "16px 20px" }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: "#ef4444" }}>FALLADOS (LOSSES)</div>
                <div style={{ fontSize: 24, fontWeight: 900, color: "#ef4444", marginTop: 4 }}>{globalStats.lost}</div>
              </div>
              <div style={{ background: "#0f172a", border: "1px solid #1e293b", borderRadius: 12, padding: "16px 20px" }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: "#10b981" }}>ROI PLANO (1 UNIDAD)</div>
                <div style={{ fontSize: 24, fontWeight: 900, color: parseFloat(globalStats.roi || 0) >= 0 ? "#10b981" : "#ef4444", marginTop: 4 }}>
                  {parseFloat(globalStats.roi || 0) >= 0 ? `+${globalStats.roi}%` : `${globalStats.roi}%`}
                  <span style={{ fontSize: 12, color: "#94a3b8", fontWeight: 700, marginLeft: 6 }}>
                    ({parseFloat(globalStats.flatNetUnits || 0) >= 0 ? `+${globalStats.flatNetUnits}u` : `${globalStats.flatNetUnits}u`})
                  </span>
                </div>
              </div>
              <div style={{ background: "#0f172a", border: "1px solid #1e293b", borderRadius: 12, padding: "16px 20px" }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: "#38bdf8" }}>ROI BANCA (KELLY FRAC.)</div>
                <div style={{ fontSize: 24, fontWeight: 900, color: parseFloat(globalStats.kellyRoi || 0) >= 0 ? "#38bdf8" : "#ef4444", marginTop: 4 }}>
                  {parseFloat(globalStats.kellyRoi || 0) >= 0 ? `+${globalStats.kellyRoi}%` : `${globalStats.kellyRoi}%`}
                  <span style={{ fontSize: 12, color: "#94a3b8", fontWeight: 700, marginLeft: 6 }}>
                    ({parseFloat(globalStats.netKellyUnits || 0) >= 0 ? `+${globalStats.netKellyUnits}u` : `${globalStats.netKellyUnits}u`})
                  </span>
                </div>
              </div>
              <div style={{ background: "#0f172a", border: "1px solid #1e293b", borderRadius: 12, padding: "16px 20px" }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: "#a855f7" }}>LECCIONES APRENDIDAS</div>
                <div style={{ fontSize: 24, fontWeight: 900, color: "#a855f7", marginTop: 4 }}>{lessons.length}</div>
              </div>
              <div style={{ background: "#0f172a", border: "1px solid #1e293b", borderRadius: 12, padding: "16px 20px" }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: "#f59e0b" }}>BEAT CLV (LÍNEA CIERRE)</div>
                <div style={{ fontSize: 24, fontWeight: 900, color: "#f59e0b", marginTop: 4 }}>
                  {globalStats.beatClvRate || "0.0"}%
                  <span style={{ fontSize: 12, color: "#94a3b8", fontWeight: 700, marginLeft: 6 }}>
                    ({parseFloat(globalStats.avgClv || 0) >= 0 ? `+${globalStats.avgClv}%` : `${globalStats.avgClv}%`})
                  </span>
                </div>
              </div>
            </div>

            {/* RÉCORD VERIFICADO DEL LEDGER (mejora 5, 2026-11-10) */}
            {verifiedRecord && (
              <div style={{ background: verifiedRecord.overall.roiPct >= 0 ? "#10b98111" : "#ef444411", border: `1px solid ${verifiedRecord.overall.roiPct >= 0 ? "#10b98155" : "#ef444455"}`, borderRadius: 12, padding: "16px 20px", marginTop: 15 }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: "#94a3b8" }}>
                  📜 RÉCORD VERIFICADO DEL LEDGER — PICKS PUBLICADOS EN TELEGRAM, CALIFICADOS CON MARCADOR FINAL
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "8px 28px", marginTop: 8, fontSize: 15, fontWeight: 800, color: "#f8fafc" }}>
                  <span>{verifiedRecord.overall.wins}W - {verifiedRecord.overall.losses}L - {verifiedRecord.overall.pushes}P ({verifiedRecord.overall.hitRate}% acierto)</span>
                  <span style={{ color: verifiedRecord.overall.roiPct >= 0 ? "#10b981" : "#ef4444" }}>
                    {verifiedRecord.overall.roiPct == null ? "ROI: sin datos" : `ROI ${verifiedRecord.overall.roiPct >= 0 ? "+" : ""}${verifiedRecord.overall.roiPct}% (${verifiedRecord.overall.netUnits >= 0 ? "+" : ""}${verifiedRecord.overall.netUnits}u)`}
                    {verifiedRecord.overall.financialN != null && ` · ${verifiedRecord.overall.financialN}/${verifiedRecord.closed} cierres con datos financieros`}
                  </span>
                  <span style={{ color: "#94a3b8", fontWeight: 700 }}>
                    {verifiedRecord.overall.calibrationN > 0
                      ? `Calibración: ${verifiedRecord.overall.avgProbPct}% previsto vs. ${verifiedRecord.overall.calibrationHitRatePct}% observado (${verifiedRecord.overall.calibrationN} picks)`
                      : "Calibración: sin datos comparables"} · CLV: {verifiedRecord.clv.n === 0 ? "sin datos" : `${verifiedRecord.clv.beatRatePct}%`}
                  </span>
                  <span style={{ color: "#94a3b8", fontWeight: 700 }}>
                    Drawdown máx. {verifiedRecord.drawdown.maxDrawdownUnits}u
                  </span>
                </div>
                <div style={{ fontSize: 12, color: "#94a3b8", marginTop: 6 }}>
                  {verifiedRecord.closed} picks cerrados de {verifiedRecord.totalPicks} publicados
                  {verifiedRecord.pending > 0 ? ` · ${verifiedRecord.pending} pendiente(s)` : ""} · Actualizado {new Date(verifiedRecord.generatedAt).toLocaleDateString("es-MX")}
                  {verifiedRecord.warnings && verifiedRecord.warnings.length > 0 ? ` · ${verifiedRecord.warnings[0]}` : ""}
                  {" "}· El 83.9% publicitado es un backtest, no este récord.
                </div>
                {/* VISUALIZACIÓN DE ACIERTOS/DERROTAS (2026-11-11): por deporte, mercado y probabilidad + forma reciente + curva de unidades */}
                {verifiedRecord.bySport && verifiedRecord.bySport.length > 0 && (
                  <div style={{ marginTop: 12, borderTop: "1px solid #ffffff14", paddingTop: 10 }}>
                    <div style={{ fontSize: 11, fontWeight: 800, color: "#94a3b8", marginBottom: 6 }}>✅ ACIERTOS Y DERROTAS — POR DEPORTE / MERCADO / PROBABILIDAD</div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      {verifiedRecord.bySport.map((g) => (
                        <span key={`s-${g.key}`} style={{ fontSize: 12, fontWeight: 700, color: "#f8fafc", background: "#1e293b", border: "1px solid #334155", borderRadius: 6, padding: "4px 8px" }}>
                          {g.key}: {g.wins}W-{g.losses}L ({g.roiPct == null ? "ROI sin datos" : `${g.roiPct >= 0 ? "+" : ""}${g.roiPct}%`})
                        </span>
                      ))}
                      {verifiedRecord.byMarket && verifiedRecord.byMarket.map((g) => (
                        <span key={`m-${g.key}`} style={{ fontSize: 12, fontWeight: 700, color: "#f8fafc", background: "#1e293b", border: "1px solid #334155", borderRadius: 6, padding: "4px 8px" }}>
                          {g.key}: {g.wins}W-{g.losses}L ({g.roiPct == null ? "ROI sin datos" : `${g.roiPct >= 0 ? "+" : ""}${g.roiPct}%`})
                        </span>
                      ))}
                    </div>
                    {verifiedRecord.byProbBucket && verifiedRecord.byProbBucket.length > 0 && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
                        {verifiedRecord.byProbBucket.map((g) => (
                          <span key={`b-${g.key}`} style={{ fontSize: 12, fontWeight: 700, color: "#f8fafc", background: "#1e293b", border: "1px solid #334155", borderRadius: 6, padding: "4px 8px" }}>
                            {g.key}: acierto {g.hitRate == null ? "sin datos" : `${g.hitRate}%`}
                            {g.calibrationN > 0 && ` (modelo ${g.avgProbPct}% sobre ${g.calibrationN})`}
                          </span>
                        ))}
                      </div>
                    )}
                    {verifiedRecord.recentForm && verifiedRecord.recentForm.length > 0 && (
                      <div style={{ marginTop: 10, fontSize: 12, color: "#94a3b8" }}>
                        <span style={{ fontWeight: 800, color: "#f8fafc" }}>Últimos {verifiedRecord.recentForm.length}: </span>
                        {verifiedRecord.recentForm.map((r, i) => (
                          <span key={r.id || i} title={`${r.game} — ${r.pick}`} style={{ display: "inline-block", width: 18, height: 18, lineHeight: "18px", textAlign: "center", borderRadius: 4, marginRight: 3, fontSize: 11, fontWeight: 800, color: "#fff", background: r.result === "WON" ? "#10b981" : r.result === "LOST" ? "#ef4444" : "#64748b" }}>
                            {r.result === "WON" ? "W" : r.result === "LOST" ? "L" : "P"}
                          </span>
                        ))}
                        {verifiedRecord.streaks && verifiedRecord.streaks.current && verifiedRecord.streaks.current.type && (
                          <span style={{ marginLeft: 8 }}>
                            Racha: {verifiedRecord.streaks.current.count}x {verifiedRecord.streaks.current.type === "W" ? "ganadas" : "perdidas"} · Más larga perdida: {verifiedRecord.streaks.longestLoss}
                          </span>
                        )}
                      </div>
                    )}
                    {verifiedRecord.equityCurve && verifiedRecord.equityCurve.length > 1 && (() => {
                      const pts = verifiedRecord.equityCurve;
                      const vals = pts.map((p) => p.units);
                      const min = Math.min(...vals, 0);
                      const max = Math.max(...vals, 0);
                      const span = max - min || 1;
                      const xy = pts.map((p, i) => `${(i / (pts.length - 1)) * 100},${36 - ((p.units - min) / span) * 32}`).join(" ");
                      const last = pts[pts.length - 1].units;
                      const zeroY = 36 - ((0 - min) / span) * 32;
                      return (
                        <div style={{ marginTop: 10 }}>
                          <div style={{ fontSize: 11, fontWeight: 800, color: "#94a3b8" }}>CURVA DE UNIDADES (ACUMULADO) — ÚLTIMO: {last >= 0 ? "+" : ""}{last}u</div>
                          <svg viewBox="0 0 100 40" preserveAspectRatio="none" style={{ width: "100%", height: 44, marginTop: 4 }}>
                            <line x1="0" y1={zeroY} x2="100" y2={zeroY} stroke="#334155" strokeWidth="0.6" />
                            <polyline points={xy} fill="none" stroke={last >= 0 ? "#10b981" : "#ef4444"} strokeWidth="1.6" />
                          </svg>
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>
            )}

            {/* SECCIÓN 1: BASE DE CONOCIMIENTOS (LECCIONES ACTIVAS) */}
            {lessons.length > 0 && (
              <div style={{ background: "linear-gradient(135deg, #1e1b4b, #0f172a)", border: "1px solid #4c1d95", borderRadius: 14, padding: 22 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 15, flexWrap: "wrap", gap: 10 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span style={{ fontSize: 20 }}>🧠</span>
                    <h3 style={{ margin: 0, fontSize: 16, color: "#c084fc", fontWeight: 800 }}>
                      Base de Conocimiento Activa (Reglas Aprendidas de Fallos Previos)
                    </h3>
                  </div>
                  <span style={{ fontSize: 11, color: "#a855f7", background: "#a855f722", padding: "4px 8px", borderRadius: 6, fontWeight: 700 }}>
                    Estas reglas penalizan automáticamente al equipo en el Radar y el Simulador
                  </span>
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {lessons.map(l => {
                    const createdDate = new Date(l.date || l.createdAt || Date.now()).getTime();
                    const daysOld = Math.max(0, Math.floor((Date.now() - createdDate) / (1000 * 60 * 60 * 24)));
                    let decayPct = 100;
                    if (daysOld > 35) decayPct = 25;
                    else if (daysOld > 20) decayPct = 50;
                    else if (daysOld > 10) decayPct = 75;

                    const basePenalty = (l.penaltyModifier || 0.05) * 100;
                    const effectivePenalty = (basePenalty * (decayPct / 100)).toFixed(1);

                    return (
                      <div key={l.id} style={{ background: "#06080f", border: "1px solid #3b0764", borderRadius: 10, padding: "12px 16px", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
                        <div style={{ flex: 1, minWidth: 260 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4, flexWrap: "wrap" }}>
                            <span style={{ fontWeight: 900, color: "#f8fafc", fontSize: 14 }}>{l.team}</span>
                            <span style={{ fontSize: 10, color: "#94a3b8" }}>vs {l.opponent}</span>
                            <span style={{ fontSize: 10, background: "#ef444422", color: "#ef4444", padding: "2px 6px", borderRadius: 4, fontWeight: 700 }}>
                              {l.actualResult}
                            </span>
                            <span style={{ fontSize: 10, background: "#1e293b", color: "#38bdf8", padding: "2px 6px", borderRadius: 4, fontWeight: 700 }}>
                              ⏳ {daysOld === 0 ? "Hoy" : `Hace ${daysOld}d`} ({decayPct}% fuerza)
                            </span>
                          </div>
                          <div style={{ fontSize: 12, color: "#d8b4fe", lineHeight: 1.4 }}>
                            <b>Diagnóstico IA:</b> {l.diagnosisText?.slice(0, 180)}...
                          </div>
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                          <span style={{ fontSize: 12, fontWeight: 800, color: "#a855f7", background: "#a855f722", padding: "4px 10px", borderRadius: 6 }}>
                            Castigo Efectivo: -{effectivePenalty}%
                          </span>
                          <button 
                            onClick={() => handleDeleteLesson(l.id)}
                            style={{ background: "transparent", border: "1px solid #475569", color: "#94a3b8", borderRadius: 6, padding: "4px 8px", fontSize: 11, cursor: "pointer" }}>
                            Olvidar 🗑️
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* SECCIÓN 2: HISTORIAL DE PREDICCIONES CON AUDITORÍA */}
            <div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 15 }}>
                <div style={{ fontSize: 14, fontWeight: 800, color: "#94a3b8", letterSpacing: 0.5 }}>
                  REGISTRO DE PICKS Y EVALUACIÓN POST-PARTIDO
                </div>
                {history.length > 0 && (
                  <button 
                    onClick={() => { if(confirm("¿Seguro que deseas reiniciar todo el historial?")) { clearAllHistory(); loadHistoryAndLessons(); } }}
                    style={{ background: "transparent", border: "none", color: "#64748b", fontSize: 12, cursor: "pointer", textDecoration: "underline" }}>
                    Limpiar Historial Completo
                  </button>
                )}
              </div>

              {history.length === 0 ? (
                <div style={{ textAlign: "center", padding: 40, background: "#0f172a", borderRadius: 12, border: "1px solid #1e293b", color: "#64748b" }}>
                  No hay predicciones guardadas todavía. Corre el Simulador o el Radar para empezar a registrar.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 15 }}>
                  {history.map(item => (
                    <div key={item.id} style={{ background: "#0f172a", border: `1px solid ${item.status === 'won' ? '#10b98144' : item.status === 'lost' ? '#ef444444' : '#1e293b'}`, borderRadius: 12, padding: 20, display: "flex", flexDirection: "column", gap: 12 }}>
                      
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 10 }}>
                        <div>
                          <div style={{ fontSize: 11, color: "#64748b", marginBottom: 4 }}>
                            {new Date(item.date).toLocaleDateString()} &bull; {item.match?.sport?.toUpperCase()} &bull; {item.match?.league || "Oficial"}
                          </div>
                          <div style={{ fontSize: 18, fontWeight: 900, color: "#f8fafc" }}>
                            {item.match?.home?.name} vs {item.match?.away?.name}
                          </div>
                          <div style={{ fontSize: 13, color: "#38bdf8", fontWeight: 700, marginTop: 4 }}>
                            🎯 Pick: {item.pick}
                          </div>
                          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 6 }}>
                            {item.placedOdds && (
                              <span style={{ fontSize: 11, background: "#1e293b", color: "#e2e8f0", padding: "2px 8px", borderRadius: 4, fontWeight: 700 }}>
                                💵 Entrada: <b>{item.placedOdds}</b> ({item.bookmaker || 'Pinnacle/Bet365'})
                              </span>
                            )}
                            {item.closingOdds && (
                              <span style={{ fontSize: 11, background: "#1e293b", color: "#94a3b8", padding: "2px 8px", borderRadius: 4, fontWeight: 700 }}>
                                🏁 Cierre: <b>{item.closingOdds}</b>
                              </span>
                            )}
                            {item.clvPct !== undefined && item.clvPct !== null && (
                              <span style={{ 
                                fontSize: 11, fontWeight: 800, padding: "2px 8px", borderRadius: 4, 
                                background: item.beatClosingLine ? "#10b98122" : "#33415544", 
                                color: item.beatClosingLine ? "#10b981" : "#94a3b8", 
                                border: `1px solid ${item.beatClosingLine ? '#10b98155' : '#334155'}` 
                              }}>
                                {item.beatClosingLine ? `📈 BEAT CLV: +${item.clvPct}%` : `📉 CLV: ${item.clvPct}%`}
                              </span>
                            )}
                          </div>
                          {item.resultDetails && (
                            <div style={{ fontSize: 12, color: item.status === 'won' ? '#34d399' : '#f87171', fontWeight: 700, marginTop: 4 }}>
                              🏟️ {item.resultDetails}
                            </div>
                          )}
                        </div>

                        {/* Botones de Estado */}
                        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                          {item.status === 'pending' ? (
                            <>
                              <button 
                                onClick={() => handleMarkStatus(item.id, 'won')}
                                style={{ padding: "6px 12px", background: "#10b98122", color: "#10b981", border: "1px solid #10b98155", borderRadius: 6, fontWeight: 800, fontSize: 12, cursor: "pointer" }}>
                                ✅ Acertado
                              </button>
                              <button 
                                onClick={() => handleMarkStatus(item.id, 'lost')}
                                style={{ padding: "6px 12px", background: "#ef444422", color: "#ef4444", border: "1px solid #ef444455", borderRadius: 6, fontWeight: 800, fontSize: 12, cursor: "pointer" }}>
                                ❌ Fallado
                              </button>
                            </>
                          ) : (
                            <span style={{ 
                              fontSize: 12, fontWeight: 800, 
                              color: item.status === 'won' ? '#10b981' : '#ef4444',
                              background: item.status === 'won' ? '#10b98122' : '#ef444422',
                              padding: "4px 10px", borderRadius: 6, border: `1px solid ${item.status === 'won' ? '#10b98155' : '#ef444455'}`
                            }}>
                              {item.status === 'won' ? '✓ GANADA' : '✗ PERDIDA'}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Si se marcó como perdida, mostrar diagnóstico o botón para diagnosticar */}
                      {item.status === 'lost' && (
                        <div style={{ background: "#06080f", border: "1px solid #3b0764", borderRadius: 8, padding: 14, marginTop: 6 }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                            <span style={{ fontSize: 12, fontWeight: 800, color: "#a855f7", display: "flex", alignItems: "center", gap: 6 }}>
                              🧠 Auditoría y Diagnóstico de Fallo (IA)
                            </span>
                          </div>

                          {item.diagnosis ? (
                            <div style={{ fontSize: 12, color: "#cbd5e1", lineHeight: 1.5, whiteSpace: "pre-wrap" }}>
                              {item.diagnosis}
                            </div>
                          ) : (
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                              <span style={{ fontSize: 12, color: "#94a3b8" }}>
                                ¿Quieres que Gemini audite el fallo y cree una regla de aprendizaje para este equipo?
                              </span>
                              <button 
                                onClick={() => handleDiagnose(item.id, item.resultDetails)}
                                disabled={diagnosingId === item.id}
                                style={{ padding: "6px 14px", background: "#a855f7", color: "#fff", border: "none", borderRadius: 6, fontWeight: 800, fontSize: 11, cursor: diagnosingId === item.id ? "not-allowed" : "pointer" }}>
                                {diagnosingId === item.id ? "Auditando con IA..." : "🔍 Diagnosticar con IA"}
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                    </div>
                  ))}
                </div>
              )}
            </div>

          </div>
        )}

        {/* SETTINGS MODAL */}
        {showSettings && (
          <div style={{ position: "fixed", top: 0, left: 0, right: 0, bottom: 0, background: "rgba(0,0,0,0.8)", display: "flex", justifyContent: "center", alignItems: "center", zIndex: 999, padding: 20 }}>
            <div style={{ background: "#0f172a", border: "1px solid #1e293b", borderRadius: 16, padding: 30, maxWidth: 540, width: "100%", maxHeight: "90vh", overflowY: "auto", boxShadow: "0 10px 40px rgba(0,0,0,0.5)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
                <h3 style={{ margin: 0, fontSize: 20, color: "#f8fafc" }}>⚙️ Configuración y Pool de Cuotas</h3>
                <button onClick={() => setShowSettings(false)} style={{ background: "transparent", border: "none", color: "#94a3b8", fontSize: 20, cursor: "pointer" }}>✕</button>
              </div>
              
              <div style={{ marginBottom: 20 }}>
                <label style={{ display: "block", fontSize: 13, fontWeight: 700, color: "#94a3b8", marginBottom: 6 }}>
                  THE ODDS API KEYS (Momios en Vivo Pinnacle / Bet365)
                </label>
                <p style={{ fontSize: 12, color: "#64748b", margin: "0 0 10px 0", lineHeight: 1.4 }}>
                  Puedes registrar <b>una o múltiples llaves</b> (separadas por saltos de línea o comas). El sistema rotará automáticamente entre ellas y si una se agota pasará a la siguiente sin interrupciones.
                </p>
                <textarea 
                  value={oddsApiKey}
                  onChange={(e) => setOddsApiKey(e.target.value)}
                  placeholder={"Pega tus API Keys aquí (una por línea o separadas por comas):\nejemplo_llave_1\nejemplo_llave_2"}
                  rows={3}
                  style={{ width: "100%", boxSizing: "border-box", padding: "12px", borderRadius: 8, border: "1px solid #1e293b", background: "#06080f", color: "#f8fafc", fontSize: 13, fontFamily: "monospace", resize: "vertical", marginBottom: 10 }}
                />
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap", justifyContent: "space-between" }}>
                  <button 
                    onClick={() => handleCheckQuota(oddsApiKey)}
                    disabled={checkingQuota || !oddsApiKey.trim()}
                    style={{ padding: "8px 16px", background: "#3b82f6", color: "#fff", border: "none", borderRadius: 8, fontWeight: 800, fontSize: 12, cursor: checkingQuota ? "not-allowed" : "pointer", display: "flex", alignItems: "center", gap: 6 }}
                  >
                    {checkingQuota ? "Consultando Pool..." : "🔄 Probar Saldo del Pool"}
                  </button>

                  <button 
                    onClick={() => {
                      clearOddsCache();
                      alert("🧹 Caché de cuotas vaciado con éxito. La próxima consulta descargará cuotas frescas.");
                    }}
                    style={{ padding: "8px 14px", background: "#1e293b", color: "#cbd5e1", border: "1px solid #334155", borderRadius: 8, fontWeight: 700, fontSize: 12, cursor: "pointer" }}
                    title="Borra el almacenamiento temporal de 3 horas para forzar actualización inmediata"
                  >
                    🧹 Limpiar Caché (3h)
                  </button>
                </div>

                {quotaCheckMsg && (
                  <div style={{ marginTop: 12, fontSize: 12, color: quotaCheckMsg.includes('✅') ? '#34d399' : '#f87171', background: quotaCheckMsg.includes('✅') ? '#064e3b33' : '#7f1d1d33', padding: '10px 14px', borderRadius: 6, border: `1px solid ${quotaCheckMsg.includes('✅') ? '#05966955' : '#dc262655'}` }}>
                    {quotaCheckMsg}
                    {keyDetails && keyDetails.length > 1 && (
                      <div style={{ marginTop: 8, borderTop: "1px solid rgba(255,255,255,0.1)", paddingTop: 6, display: "flex", flexDirection: "column", gap: 4 }}>
                        {keyDetails.map(kd => (
                          <div key={kd.keyIndex} style={{ fontSize: 11, display: "flex", justifyContent: "space-between" }}>
                            <span>Llave #{kd.keyIndex}:</span>
                            <span style={{ fontWeight: 800 }}>{kd.active ? `${kd.remaining} / 500 disponibles` : `❌ Error`}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                
                <div style={{ fontSize: 11, color: "#64748b", marginTop: 10, lineHeight: 1.4 }}>
                  Obtén llaves gratis de 500 peticiones/mes en <a href="https://the-odds-api.com/" target="_blank" rel="noreferrer" style={{ color: "#3b82f6" }}>the-odds-api.com</a>. Cada cuenta o correo adicional te da 500 consultas extra.
                </div>
              </div>

              {/* Monitor de Consumo Mensual y Caché */}
              <div style={{ background: "#0b1120", border: "1px solid #1e293b", borderRadius: 12, padding: "16px", marginBottom: 20 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, flexWrap: "wrap", gap: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 800, color: "#e2e8f0" }}>CAPACIDAD TOTAL DEL POOL</span>
                  <span style={{ 
                    fontSize: 11, fontWeight: 800, 
                    color: (oddsRemaining !== null && oddsRemaining < 50) ? '#f59e0b' : '#10b981',
                    background: (oddsRemaining !== null && oddsRemaining < 50) ? '#f59e0b22' : '#10b98122',
                    padding: "2px 8px", borderRadius: 4
                  }}>
                    {oddsRemaining !== null ? `${oddsRemaining} / ${oddsCapacity} Disponibles` : 'Presiona "Probar Saldo"'}
                  </span>
                </div>

                {/* Progress bar */}
                <div style={{ height: 8, background: "#1e293b", borderRadius: 4, overflow: "hidden", marginBottom: 10 }}>
                  <div style={{ 
                    width: `${oddsRemaining !== null ? Math.min(100, Math.max(0, ((oddsCapacity - oddsRemaining) / oddsCapacity) * 100)) : 0}%`, 
                    height: "100%", 
                    background: (oddsRemaining !== null && oddsRemaining < 50) ? '#f59e0b' : '#3b82f6', 
                    borderRadius: 4 
                  }} />
                </div>

                <div style={{ fontSize: 11, color: "#94a3b8", lineHeight: 1.5 }}>
                  🛡️ <b>Caché Persistente de 3 Horas Activo:</b> Las cuotas se guardan de forma local durante 3 horas. Puedes analizar y recargar la página cuantas veces quieras sin gastar tus tokens.
                </div>
              </div>

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
                <button 
                  onClick={() => setShowSettings(false)}
                  style={{ background: "transparent", border: "1px solid #334155", color: "#94a3b8", padding: "10px 18px", borderRadius: 8, fontWeight: 700, cursor: "pointer" }}
                >
                  Cerrar
                </button>
                <button 
                  onClick={() => {
                    localStorage.setItem('fstats_odds_api_key', oddsApiKey.trim());
                    setShowSettings(false);
                    alert("Configuración y llaves guardadas con éxito.");
                  }}
                  style={{ background: "#10b981", color: "#fff", border: "none", padding: "10px 20px", borderRadius: 8, fontWeight: 800, cursor: "pointer" }}
                >
                  Guardar Cambios
                </button>
              </div>
            </div>
          </div>
        )}

      </div>
    </div>
  );
}

function SportBtn({ id, icon, label, active, set }) {
  const isActive = active === id;
  return (
    <button 
      onClick={() => set(id)}
      style={{
        padding: "8px 18px",
        borderRadius: 6,
        border: "none",
        background: isActive ? "#334155" : "transparent",
        color: isActive ? "#FFFFFF" : "#94A3B8",
        fontWeight: isActive ? 700 : 500,
        fontSize: 13,
        cursor: "pointer",
        display: "flex",
        alignItems: "center",
        gap: 8,
        boxShadow: isActive ? "0 1px 3px rgba(0, 0, 0, 0.3)" : "none",
        transition: "all 0.15s ease-in-out"
      }}>
      <span>{icon}</span> {label}
    </button>
  );
}

function ProgressBar({ label, prob, color }) {
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
        <span style={{ fontSize: 12, fontWeight: 800, color: "#e2e8f0" }}>{label}</span>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <div style={{ flex: 1, height: 8, background: "#1e293b", borderRadius: 4, overflow: "hidden" }}>
          <div style={{ width: `${prob}%`, height: "100%", background: color, borderRadius: 4 }} />
        </div>
        <span className="font-mono" style={{ fontSize: 14, fontWeight: 900, color: color, minWidth: 50, textAlign: "right" }}>{prob}%</span>
      </div>
    </div>
  );
}

function ProbBox({ label, prob, color }) {
  return (
    <div style={{ background: "#1E293B", border: "1px solid #334155", borderRadius: 12, padding: "16px", display: "flex", justifyContent: "space-between", alignItems: "center", borderLeft: `3px solid ${color}` }}>
      <div style={{ fontSize: 11, fontWeight: 800, color: "#94A3B8", letterSpacing: 0.5 }}>{label}</div>
      <div className="font-mono" style={{ fontSize: 24, fontWeight: 900, color: color }}>{prob}%</div>
    </div>
  );
}
