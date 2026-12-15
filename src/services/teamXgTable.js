// src/services/teamXgTable.js — Tabla persistida del batch diario de xG real
// + córners (API-Sports). Ver
// ~/workspace/goals/stats-ai-pro-tipster-platform/hidden_files/
// xg-batch-flujo-2026-12-06.md §§1.5–1.6.
//
// El archivo data/team_xg.json lo escribe el batch (scripts/updateTeamXg.mjs)
// y llega al bundle de Vercel con el push + redespliegue, igual que
// data/dynamicElo.json (history.js). La carga es un import estático con
// `with { type: 'json' }` — mismo precedente que el Elo — y la forma se
// valida antes de usarla: archivo con forma incorrecta → null → el scan
// sigue con la tabla estática (fail-closed). El batch escribe el archivo
// con JSON.stringify y lo valida antes del push, así que un JSON corrupto
// en el bundle es un fallo de despliegue ruidoso, no un fallo silencioso
// del scan.
//
// Reglas de consumo (spec §1.6):
// - xG: fusión 70% tabla estática / 30% real, POR EQUIPO e independiente
//   (un equipo sin dato real usa tabla; el otro, fusión). xgAgainst se
//   guarda pero NO se usa en v1.
// - Córners: el promedio real REEMPLAZA la proyección derivada del xG
//   (sin fusión 70/30). Solo si nCorners >= 3; si no, proyección xG.
// - Se excluyen tablas sin fecha, futuras o con antigüedad mayor de 48 h.
import teamXgData from '../../data/team_xg.json' with { type: 'json' };
import { teamKey } from './teamKey.js';

export const TEAM_XG_STALE_MS = 48 * 60 * 60 * 1000; // 48 h
export const TEAM_XG_MIN_N = 3;

/** Valida la forma mínima del archivo (schemaVersion 1, teams objeto). */
export function isValidTeamXgTable(data) {
  if (!data || typeof data !== 'object') return false;
  if (data.schemaVersion !== 1) return false;
  if (!data.teams || typeof data.teams !== 'object' || Array.isArray(data.teams)) return false;
  return true;
}

/**
 * Devuelve la tabla validada o null (ausente / forma incorrecta).
 * Nunca throw: el scan no debe fallar por la tabla.
 */
export function loadTeamXgTable() {
  try {
    return isValidTeamXgTable(teamXgData) && !isTeamXgStale(teamXgData) ? teamXgData : null;
  } catch {
    return null;
  }
}

/** Entrada de un equipo por nombre (normalizado) o null. */
export function getTeamXgEntry(table, teamName, league) {
  if (!table || !teamName) return null;
  const key = teamKey(teamName, league);
  if (!key) return null;
  const entry = table.teams?.[key];
  if (!entry || typeof entry !== 'object') return null;
  return entry;
}

/** xG real de un equipo ({ xgFor, n } o null si no hay dato publicable). */
export function getTeamXg(table, teamName, league) {
  const entry = getTeamXgEntry(table, teamName, league);
  if (!entry) return null;
  if (typeof entry.xgFor !== 'number' || !Number.isFinite(entry.xgFor)) return null;
  if (!Number.isInteger(entry.n) || entry.n < TEAM_XG_MIN_N) return null;
  return { xgFor: entry.xgFor, n: entry.n };
}

/** Córners reales de un equipo ({ avg, n } o null si no hay dato publicable). */
export function getTeamCorners(table, teamName, league) {
  const entry = getTeamXgEntry(table, teamName, league);
  if (!entry) return null;
  if (typeof entry.cornersFor !== 'number' || !Number.isFinite(entry.cornersFor)) return null;
  if (!Number.isInteger(entry.nCorners) || entry.nCorners < TEAM_XG_MIN_N) return null;
  return { avg: entry.cornersFor, n: entry.nCorners };
}

/** true si el archivo tiene más de 48 h o una fecha inválida. */
export function isTeamXgStale(table, nowMs = Date.now()) {
  if (!table) return false;
  const gen = Date.parse(table.generatedAtUtc || table.generatedAt || '');
  if (!Number.isFinite(gen)) return true;
  return gen > nowMs || nowMs - gen > TEAM_XG_STALE_MS;
}

/**
 * Fusión 70/30 del xG real en los partidos de fútbol (spec §1.6).
 * Mutación por partido, igual que hacía FotMob: m.home.xG / m.away.xG se
 * ajustan solo para el equipo con dato real; m.teamXg deja el rastro de
 * auditoría (source, generatedAt, home/away o null). Devuelve cuántos
 * equipos recibieron dato real. Nunca throw: sin tabla, no hace nada.
 */
export function fuseTeamXgIntoMatches(soccerMatches, table) {
  if (!table || !Array.isArray(soccerMatches)) return { appliedTeams: 0, stale: false };
  const stale = isTeamXgStale(table);
  if (stale) return { appliedTeams:0, stale };
  let appliedTeams = 0;
  for (const m of soccerMatches) {
    try {
      const hX = parseFloat(m.home?.xG);
      const aX = parseFloat(m.away?.xG);
      const homeReal = getTeamXg(table, m.home?.name, m.league);
      const awayReal = getTeamXg(table, m.away?.name, m.league);
      if (homeReal) {
        m.home.xG = !Number.isFinite(hX) ? homeReal.xgFor : Number((hX * 0.70 + homeReal.xgFor * 0.30).toFixed(2));
        appliedTeams += 1;
      }
      if (awayReal) {
        m.away.xG = !Number.isFinite(aX) ? awayReal.xgFor : Number((aX * 0.70 + awayReal.xgFor * 0.30).toFixed(2));
        appliedTeams += 1;
      }
      m.teamXg = {
        source: 'api-sports-batch',
        generatedAt: table.generatedAt || null,
        home: homeReal || null,
        away: awayReal || null,
      };
    } catch {
      // Un partido roto no tumba la fusión de los demás.
    }
  }
  return { appliedTeams, stale };
}
