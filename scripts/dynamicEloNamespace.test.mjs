import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getDynamicElo,
  getDynamicEloStore,
  updateDynamicElo,
  hydrateDynamicEloFromCloud,
  hydrateCloudLessons,
  isTeamMatch,
  normalizeEloSport,
  getLearnedAdjustmentsForMatch,
} from '../src/services/history.js';

// FIX (2026-12-03): el store de Elo dinámico era plano (una sola llave por
// nombre de equipo) y getDynamicElo devolvía la PRIMERA llave que casara
// con isTeamMatch, sin importar el deporte. 'San Francisco 49ers' (NFL)
// heredaba el Elo 1384 de 'san francisco giants' (MLB) por la palabra
// 'francisco', y 'New York Giants' (NFL) por el alias suelto 'giants'.
// Desde el fix las llaves llevan espacio `deporte:nombre` y el lookup solo
// lee dentro de ese espacio. Las llaves planas legacy quedan huérfanas.

// Siembra llaves namespaced (mundo post-fix) en el store vivo (Node).
function seedNamespaced(entries) {
  hydrateDynamicEloFromCloud(entries);
}

// Siembra una llave plana legacy directo en el store vivo: solo para probar
// que ya no casa con lecturas con deporte. (hydrateDynamicEloFromCloud ya
// no acepta planas.)
function seedLegacyFlat(key, elo) {
  getDynamicEloStore()[key] = elo;
}

test('normalizeEloSport: variantes en español/inglés mapean al canónico, desconocido es null', () => {
  assert.equal(normalizeEloSport('futbol'), 'futbol');
  assert.equal(normalizeEloSport('Fútbol'), 'futbol');
  assert.equal(normalizeEloSport('soccer'), 'futbol');
  assert.equal(normalizeEloSport('nfl'), 'nfl');
  assert.equal(normalizeEloSport('Fútbol Americano'), 'nfl');
  assert.equal(normalizeEloSport('ncaaf'), 'ncaaf');
  assert.equal(normalizeEloSport('Baloncesto'), 'nba');
  assert.equal(normalizeEloSport('basketball'), 'nba');
  assert.equal(normalizeEloSport('mlb'), 'mlb');
  assert.equal(normalizeEloSport('Béisbol'), 'mlb');
  assert.equal(normalizeEloSport('desconocido'), null);
  assert.equal(normalizeEloSport(null), null);
  assert.equal(normalizeEloSport(undefined), null);
});

test('aislamiento cross-sport: una llave MLB no contamina el lookup NFL ni el de fútbol', () => {
  seedNamespaced({
    'mlb:san francisco giants': 1384,
    'mlb:los angeles dodgers': 1520,
    'futbol:real madrid': 1700,
  });
  // Los dos casos reportados: antes devolvían 1384 (Elo de béisbol).
  assert.equal(getDynamicElo('San Francisco 49ers', 1500, 'nfl'), 1500, '49ers no hereda Elo MLB');
  assert.equal(getDynamicElo('New York Giants', 1500, 'nfl'), 1500, 'NY Giants no hereda Elo MLB');
  // Mismo deporte sí resuelve.
  assert.equal(getDynamicElo('San Francisco Giants', 1500, 'mlb'), 1384, 'MLB resuelve su propia llave');
  assert.equal(getDynamicElo('Real Madrid', 1500, 'futbol'), 1700, 'fútbol resuelve su propia llave');
  // Misma llave, otro deporte: no resuelve.
  assert.equal(getDynamicElo('Real Madrid', 1500, 'nfl'), 1500, 'Real Madrid no existe en NFL');
  assert.equal(getDynamicElo('Los Angeles Dodgers', 1500, 'nfl'), 1500, 'Dodgers no existe en NFL');
});

test('llaves planas legacy: nunca casan con una lectura con deporte', () => {
  seedLegacyFlat('san francisco giants', 1384);
  assert.equal(getDynamicElo('San Francisco 49ers', 1500, 'nfl'), 1500, 'plana legacy no contamina NFL');
  assert.equal(getDynamicElo('New York Giants', 1500, 'nfl'), 1500, 'plana legacy no contamina NY Giants');
  // El fallback sin deporte sigue leyendo planas (compat hacia atrás).
  assert.equal(getDynamicElo('San Francisco Giants', 1500), 1384, 'sin deporte, la plana legacy sigue legible');
});

test('poda: updateDynamicElo elimina las llaves planas legacy al guardar', () => {
  seedLegacyFlat('san francisco giants', 1384);
  assert.equal(getDynamicEloStore()['san francisco giants'], 1384, 'plana presente antes del update');
  updateDynamicElo('nfl', 'Kansas City Chiefs', 'Buffalo Bills', 24, 21);
  assert.equal(getDynamicEloStore()['san francisco giants'], undefined, 'plana podada tras el update');
  assert.ok('nfl:kansas city chiefs' in getDynamicEloStore(), 'la escritura nueva ya es namespaced');
});

test('round-trip namespaced: update escribe y get lee solo dentro del deporte', () => {
  const r = updateDynamicElo('nfl', 'Green Bay Packers', 'New Orleans Saints', 27, 20);
  assert.equal(getDynamicElo('Green Bay Packers', 1500, 'nfl'), r.homeElo, 'local NFL resuelve su Elo actualizado');
  assert.equal(getDynamicElo('New Orleans Saints', 1500, 'nfl'), r.awayElo, 'visitante NFL resuelve su Elo actualizado');
  assert.equal(getDynamicElo('Green Bay Packers', 1500, 'mlb'), 1500, 'el Elo NFL no se lee desde MLB');
  assert.equal(getDynamicElo('Green Bay Packers', 1500, 'futbol'), 1500, 'el Elo NFL no se lee desde fútbol');
  assert.ok('nfl:green bay packers' in getDynamicEloStore(), 'llave namespaced en el store');
  assert.ok(!('green bay packers' in getDynamicEloStore()), 'no queda llave plana del update');
});

test('hydrateDynamicEloFromCloud: descarta planas, conserva namespaced', () => {
  hydrateDynamicEloFromCloud({ 'san francisco giants': 1384, 'mlb:chicago cubs': 1490 });
  assert.equal(getDynamicEloStore()['san francisco giants'], undefined, 'plana del cloud descartada');
  assert.equal(getDynamicEloStore()['mlb:chicago cubs'], 1490, 'namespaced del cloud conservada');
  assert.equal(getDynamicElo('Chicago Cubs', 1500, 'mlb'), 1490, 'Cubs resuelve desde el cloud');
});

test('isTeamMatch: ciudades y apodos compartidos entre deportes ya no casan', () => {
  // Casos reportados (antes: true por 'francisco' y por el alias 'giants').
  assert.equal(isTeamMatch('New York Giants', 'San Francisco Giants'), false, 'NY Giants vs SF Giants');
  assert.equal(isTeamMatch('San Francisco 49ers', 'San Francisco Giants'), false, '49ers vs SF Giants');
  // Misma clase de colisión en otras ciudades y apodos.
  assert.equal(isTeamMatch('Chicago Cubs', 'Chicago White Sox'), false, 'Cubs vs White Sox');
  assert.equal(isTeamMatch('Boston Red Sox', 'Boston Celtics'), false, 'Red Sox vs Celtics');
  assert.equal(isTeamMatch('Dallas Cowboys', 'FC Dallas'), false, 'Cowboys vs FC Dallas');
  assert.equal(isTeamMatch('Houston Astros', 'Houston Texans'), false, 'Astros vs Texans');
  assert.equal(isTeamMatch('St. Louis Cardinals', 'Arizona Cardinals'), false, 'Cardinals MLB vs NFL');
  assert.equal(isTeamMatch('Detroit Tigers', 'Auburn Tigers'), false, 'Tigers MLB vs NCAAF');
  assert.equal(isTeamMatch('Atlanta Braves', 'Atlanta Falcons'), false, 'Braves vs Falcons');
  assert.equal(isTeamMatch('Seattle Mariners', 'Seattle Seahawks'), false, 'Mariners vs Seahawks');
  // Controles positivos: el mismo equipo por alias o apodo SÍ sigue casando.
  assert.equal(isTeamMatch('Real Madrid', 'Madrid'), true, 'Real Madrid vs Madrid (alias)');
  assert.equal(isTeamMatch('San Francisco Giants', 'SF Giants'), true, 'SF Giants vs SF Giants (alias)');
  assert.equal(isTeamMatch('Los Angeles Dodgers', 'Dodgers'), true, 'Dodgers (alias)');
  assert.equal(isTeamMatch('Manchester United', 'Man Utd'), true, 'Man Utd (alias)');
  assert.equal(isTeamMatch('Kansas City Chiefs', 'Chiefs'), true, 'Chiefs (apodo)');
  assert.equal(isTeamMatch('Real Madrid', 'Real Madrid'), true, 'exacto');
});

test('lecciones: mismo equipo, otro deporte, no aplica la penalización', async () => {
  // Lección fresca (hoy) para Dallas Cowboys en NFL. Las semillas de
  // lessons.json son de 2026-09-01 y ya expiraron (>45 días), así que se
  // inyecta una vigente con hydrateCloudLessons.
  hydrateCloudLessons([{
    id: 'lesson-test-dallas-nfl',
    date: new Date().toISOString(),
    team: 'Dallas Cowboys',
    opponent: 'Philadelphia Eagles',
    sport: 'nfl',
    predictedPick: 'Dallas Cowboys -7.5',
    actualResult: 'No cubrió la línea',
    diagnosisText: 'Lección de prueba (test, no real).',
    penaltyModifier: 0.04,
    active: true,
  }]);
  const nfl = await getLearnedAdjustmentsForMatch({
    sport: 'nfl',
    home: { name: 'Dallas Cowboys' },
    away: { name: 'Philadelphia Eagles' },
  });
  assert.equal(nfl.homePenalty, 0, 'mismo deporte conserva contexto sin penalizar');
  assert.equal(nfl.lessons.length, 1, 'una lección relevante en NFL');

  // Mismo equipo por nombre, pero el partido es de fútbol: la lección NFL
  // no debe aplicar (antes del fix, el filtro era solo por nombre).
  const futbol = await getLearnedAdjustmentsForMatch({
    sport: 'futbol',
    home: { name: 'Dallas Cowboys' },
    away: { name: 'Philadelphia Eagles' },
  });
  assert.equal(futbol.homePenalty, 0, 'otro deporte: la lección no aplica');
  assert.equal(futbol.lessons.length, 0, 'sin lecciones relevantes en fútbol');

  // Sin deporte no se atribuye la lección por nombre.
  const sinDeporte = await getLearnedAdjustmentsForMatch({
    home: { name: 'Dallas Cowboys' },
    away: { name: 'Philadelphia Eagles' },
  });
  assert.equal(sinDeporte.homePenalty, 0, 'sin deporte no aplicar castigos');
  assert.equal(sinDeporte.lessons.length,0);
});
