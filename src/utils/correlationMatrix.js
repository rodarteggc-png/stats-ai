// src/utils/correlationMatrix.js
// MATRIZ DE CORRELACIÓN MATEMÁTICA Y OPTIMIZADOR DE PARLEYS / COMBOS
// Etiquetas históricas para el radar individual. El piloto no usa estos coeficientes.

/**
 * Matriz de coeficientes de correlación empíricos (\rho \in [-1, 1]) entre pares de mercados.
 * Un valor positivo (\rho > 0) significa que el acierto de A eleva matemáticamente la probabilidad de B.
 * Un valor negativo (\rho < 0) significa que los eventos se canibalizan y destruyen el valor de la combinada.
 */
const CORRELATION_RULES = [
  // FÚTBOL
  {
    sport: 'futbol',
    matchCondition: (typeA, typeB) => 
      (typeA.includes('VICTORIA') || typeA.includes('1X') || typeA.includes('LOCAL')) && 
      (typeB.includes('OVER') || typeB.includes('GOLES')),
    rho: 0.32,
    reason: 'Sinergia de Ataque: Cuando el equipo superior domina y gana, la probabilidad de Over se incrementa.'
  },
  {
    sport: 'futbol',
    matchCondition: (typeA, typeB) => 
      (typeA.includes('VICTORIA') || typeA.includes('1X') || typeA.includes('DOBLE')) && 
      (typeB.includes('BTTS') || typeB.includes('AMBOS')),
    rho: 0.22,
    reason: 'Intercambio Ofensivo: Partidos con doble oportunidad y goles en ambas porterías presentan correlación positiva.'
  },
  {
    sport: 'futbol',
    matchCondition: (typeA, typeB) => 
      (typeA.includes('UNDER') || typeA.includes('MENOS')) && 
      (typeB.includes('EMPATE') || typeB.includes('1X') || typeB.includes('X2') || typeB.includes('DNB')),
    rho: 0.35,
    reason: 'Cerrojo Defensivo: Duelos de baja anotación favorecen empates y hándicaps protegidos.'
  },
  {
    sport: 'futbol',
    matchCondition: (typeA, typeB) => 
      (typeA.includes('EMPATE') || typeA.includes('DRAW')) && 
      (typeB.includes('OVER 3.5') || typeB.includes('OVER 4.5')),
    rho: -0.45,
    reason: '⛔ Anti-Sinergia Severa: Empates a marcadores altos (2-2, 3-3) tienen probabilidad infinitesimal.'
  },

  // FÚTBOL AMERICANO (NFL / NCAAF)
  {
    sport: 'gridiron',
    matchCondition: (typeA, typeB) => 
      (typeA.includes('CUBRE') || typeA.includes('FAVORITO') || typeA.includes('CLAVE')) && 
      (typeB.includes('OVER')),
    rho: 0.24,
    reason: 'Correlación de Paliza: Si el favorito cubre una línea de spread amplia, suele impulsar el marcador al Over.'
  },
  {
    sport: 'gridiron',
    matchCondition: (typeA, typeB) => 
      (typeA.includes('HÁNDICAP POSITIVO') || typeA.includes('UNDERDOG') || typeA.includes('PROTECCIÓN')) && 
      (typeB.includes('UNDER')),
    rho: 0.30,
    reason: 'Ritmo Controlado: Un partido defensivo y cerrado con pocas posesiones beneficia directamente al Underdog con puntos.'
  },
  {
    sport: 'gridiron',
    matchCondition: (typeA, typeB) => 
      (typeA.includes('UNDERDOG') || typeA.includes('PROTECCIÓN')) && 
      (typeB.includes('OVER')),
    rho: -0.16,
    reason: '⚠️ Riesgo de Fuga: Si el juego se desborda en puntos, el favorito tiende a despegarse y romper el spread.'
  },

  // MLB (BÉISBOL)
  {
    sport: 'mlb',
    matchCondition: (typeA, typeB) => 
      (typeA.includes('UNDER') || typeA.includes('F5 UNDER')) && 
      (typeB.includes('PONCHES') || typeB.includes('STRIKEOUTS') || typeB.includes('PITCHER')),
    rho: 0.40,
    reason: 'Dominio Monticular: Un abridor ponchador sofoca la ofensiva rival en las primeras 5 entradas.'
  },
  {
    sport: 'mlb',
    matchCondition: (typeA, typeB) => 
      (typeA.includes('RUNLINE') || typeA.includes('PLUS15') || typeA.includes('+1.5')) && 
      (typeB.includes('UNDER')),
    rho: 0.28,
    reason: 'Colchón de 1.5 Carreras: En juegos de pocas carreras (Under), el runline positivo tiene una probabilidad de cobro superior.'
  }
];

/**
 * Obtiene el coeficiente de correlación (\rho) entre dos selecciones.
 * @param {Object} pickA 
 * @param {Object} pickB 
 * @returns {Object} { rho, synergyType: 'POSITIVA'|'NEUTRAL'|'NEGATIVA', reason }
 */
export function getPairCorrelation(pickA, pickB) {
  if (!pickA || !pickB) return { rho: 0, synergyType: 'NEUTRAL', reason: 'Selecciones incompletas' };

  const sameGame = (pickA.game && pickB.game && pickA.game === pickB.game) ||
                   (pickA.match?.id && pickB.match?.id && pickA.match.id === pickB.match.id);

  // Si no son del mismo partido, la correlación física es prácticamente independiente (\rho = 0)
  if (!sameGame) {
    return {
      rho: 0,
      synergyType: 'NEUTRAL',
      reason: 'Partidos independientes sin correlación física directa.'
    };
  }

  const typeA = ((pickA.type || '') + ' ' + (pickA.pick || '')).toUpperCase();
  const typeB = ((pickB.type || '') + ' ' + (pickB.pick || '')).toUpperCase();

  for (const rule of CORRELATION_RULES) {
    if (rule.matchCondition(typeA, typeB) || rule.matchCondition(typeB, typeA)) {
      const synergy = rule.rho > 0.15 ? 'POSITIVA' : rule.rho < -0.10 ? 'NEGATIVA' : 'NEUTRAL';
      return {
        rho: rule.rho,
        synergyType: synergy,
        reason: rule.reason
      };
    }
  }

  return {
    rho: 0.05,
    synergyType: 'NEUTRAL',
    reason: 'Mismo partido con correlación residual leve.'
  };
}

// Los registros históricos del radar no acreditan un precio de boleto ni una distribución.
export function evaluateCorrelatedCombo() {
  return {isValid:false,isApproved:false,cumulativeOdds:null,realJointProb:null,
    reason:'Consulta el piloto de parlays con evidencia previa.'};
}
