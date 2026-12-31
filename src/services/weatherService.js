// src/services/weatherService.js
// SERVICIO DE CLIMA Y VIENTO EN TIEMPO REAL VÍA OPEN-METEO API (100% GRATUITO Y SIN LÍMITES)
// Provee micro-inteligencia meteorológica para Totales (Over/Under) en NFL, NCAAF y MLB al aire libre.

const WEATHER_CACHE = new Map();
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 horas

// Mapeo exhaustivo de coordenadas de estadios NFL
const NFL_STADIUMS = {
  // Domos / Techo Retráctil cerrado
  'dallas cowboys': { isDome: true, name: 'AT&T Stadium' },
  'atlanta falcons': { isDome: true, name: 'Mercedes-Benz Stadium' },
  'new orleans saints': { isDome: true, name: 'Caesars Superdome' },
  'detroit lions': { isDome: true, name: 'Ford Field' },
  'minnesota vikings': { isDome: true, name: 'U.S. Bank Stadium' },
  'las vegas raiders': { isDome: true, name: 'Allegiant Stadium' },
  'houston texans': { isDome: true, name: 'NRG Stadium' },
  'indianapolis colts': { isDome: true, name: 'Lucas Oil Stadium' },
  'arizona cardinals': { isDome: true, name: 'State Farm Stadium' },
  'los angeles rams': { isDome: true, name: 'SoFi Stadium' },
  'los angeles chargers': { isDome: true, name: 'SoFi Stadium' },

  // Estadios al aire libre (Críticos para viento y clima frío)
  'green bay packers': { lat: 44.5013, lon: -88.0622, name: 'Lambeau Field' },
  'chicago bears': { lat: 41.8623, lon: -87.6167, name: 'Soldier Field' },
  'buffalo bills': { lat: 42.7738, lon: -78.7870, name: 'Highmark Stadium' },
  'new york jets': { lat: 40.8128, lon: -74.0742, name: 'MetLife Stadium' },
  'new york giants': { lat: 40.8128, lon: -74.0742, name: 'MetLife Stadium' },
  'philadelphia eagles': { lat: 39.9008, lon: -75.1675, name: 'Lincoln Financial Field' },
  'new england patriots': { lat: 42.0909, lon: -71.2643, name: 'Gillette Stadium' },
  'pittsburgh steelers': { lat: 40.4468, lon: -80.0158, name: 'Acrisure Stadium' },
  'cleveland browns': { lat: 41.5061, lon: -81.6995, name: 'Cleveland Browns Stadium' },
  'kansas city chiefs': { lat: 39.0489, lon: -94.4839, name: 'GEHA Field at Arrowhead' },
  'denver broncos': { lat: 39.7439, lon: -105.0201, name: 'Empower Field at Mile High' },
  'seattle seahawks': { lat: 47.5952, lon: -122.3316, name: 'Lumen Field' },
  'baltimore ravens': { lat: 39.2780, lon: -76.6227, name: 'M&T Bank Stadium' },
  'cincinnati bengals': { lat: 39.0955, lon: -84.5161, name: 'Paycor Stadium' },
  'jacksonville jaguars': { lat: 30.3239, lon: -81.6373, name: 'EverBank Stadium' },
  'tampa bay buccaneers': { lat: 27.9759, lon: -82.5033, name: 'Raymond James Stadium' },
  'miami dolphins': { lat: 25.9580, lon: -80.2389, name: 'Hard Rock Stadium' },
  'carolina panthers': { lat: 35.2258, lon: -80.8528, name: 'Bank of America Stadium' },
  'tennessee titans': { lat: 36.1665, lon: -86.7713, name: 'Nissan Stadium' },
  'san francisco 49ers': { lat: 37.4032, lon: -121.9698, name: "Levi's Stadium" },
  'washington commanders': { lat: 38.9076, lon: -76.8645, name: 'Northwest Stadium' }
};

/**
 * Consulta el clima exacto en tiempo real para el estadio del equipo local.
 * Retorna variables estandarizadas de viento, temperatura y su impacto en puntos para Totales.
 */
export async function getGameWeather(homeTeamName = '', sport = 'nfl', kickoff = null, venue = null, neutralSite = false, { force = false } = {}) {
  if (!homeTeamName) return null;
  const cleanHome = homeTeamName.toLowerCase().trim();

  const coords = venue?.location?.defaultCoordinates ?? venue?.coordinates;
  // Un bowl puede jugarse en un estadio NFL. Exigir el nombre exacto de la sede.
  const byName = Object.values(NFL_STADIUMS).find(s=>s.name && s.name===(venue?.fullName ?? venue?.name));
  const stadiumInfo = byName ?? (!venue && !neutralSite && sport === 'nfl' ? NFL_STADIUMS[cleanHome] : null);
  const stadiumName = venue?.fullName ?? venue?.name ?? stadiumInfo?.name;
  if (venue?.indoor === true || venue?.fieldInfo?.roofType === 'Dome' || (venue?.indoor !== false && stadiumInfo?.isDome)) {
    return { isDome:true, stadiumName, windMph:null, tempF:null, impactOnTotal:0,
      badgeText:'🏟️ Estadio techado', weatherNote:'Sin exposición directa al viento exterior.' };
  }
  const lat = coords ? coords.latitude : stadiumInfo?.lat;
  const lon = coords ? coords.longitude : stadiumInfo?.lon;
  if (![lat,lon].every(Number.isFinite) || Math.abs(lat)>90 || Math.abs(lon)>180) return null;
  const time = kickoff ? Date.parse(kickoff) : Date.now();
  if (!Number.isFinite(time)) return null;
  const slot = new Date(time).toISOString().slice(0,13) + ':00';

  // Revisar caché
  const cacheKey = `${lat.toFixed(3)},${lon.toFixed(3)},${slot}`;
  const cached = WEATHER_CACHE.get(cacheKey);
  if (!force && cached && (Date.now() - cached.timestamp < CACHE_TTL_MS)) {
    return cached.data;
  }

  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=temperature_2m,precipitation,wind_speed_10m,wind_gusts_10m&wind_speed_unit=mph&temperature_unit=fahrenheit&precipitation_unit=inch&timezone=UTC`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(3500), headers: { 'User-Agent': 'StatsAIPro/1.0 (QuantSportsModel)' }
    });

    if (!res.ok) {
      throw new Error(`Open-Meteo HTTP ${res.status}`);
    }

    const data = await res.json();
    const index = data.hourly?.time?.indexOf(slot);
    if (!(index >= 0)) return null;
    const current = Object.fromEntries(Object.entries(data.hourly).map(([k,v]) => [k,v[index]]));
    if (!Number.isFinite(current.temperature_2m) || !Number.isFinite(current.wind_speed_10m)) return null;
    const tempF = Math.round(current.temperature_2m);
    const windMph = Math.round(current.wind_speed_10m);
    const windGustsMph = Number.isFinite(current.wind_gusts_10m) ? Math.round(current.wind_gusts_10m) : null;
    const precip = current.precipitation ?? null;

    // FÓRMULA CUANTITATIVA INSTITUCIONAL DE IMPACTO EN PUNTOS TOTALES:
    // En fútbol americano, vientos sostenidos >= 15 mph reducen drásticamente la precisión aérea
    // y goles de campo largos. Cada mph adicional sobre 12 mph resta aprox. 0.45 puntos del total esperado.
    let impactOnTotal = 0;
    let isHeavyWind = false;

    if (windMph >= 14) {
      impactOnTotal = -Math.round((windMph - 12) * 0.45 * 10) / 10;
      isHeavyWind = windMph >= 17;
    }

    if (tempF <= 28) {
      impactOnTotal -= 1.5; // Penalización por balón duro y congelamiento de manos
    }

    if (precip >= 0.15) {
      impactOnTotal -= 1.8; // Penalización por lluvia/nieve moderada a fuerte
    }

    let badgeText = `🌤️ ${tempF}°F | Viento ${windMph} mph`;
    let weatherNote = 'Clima favorable para ambos ataques.';

    if (isHeavyWind) {
      badgeText = `💨 VIENTO CRÍTICO (${windMph} mph, Ráfagas ${windGustsMph ?? '—'} mph) | ${tempF}°F`;
      weatherNote = `⚠️ Microclima adverso: Viento sostenido de ${windMph} mph induce sesgo fuertemente bajista en Totales (${impactOnTotal} pts).`;
    } else if (windMph >= 13) {
      badgeText = `🌬️ Viento Moderado (${windMph} mph) | ${tempF}°F`;
      weatherNote = `Viento de ${windMph} mph reduce ligeramente la efectividad de goles de campo largos (${impactOnTotal} pts).`;
    }

    const result = {
      source: 'Open-Meteo', forecastFor: slot + 'Z', observedAt:new Date().toISOString(),
      isDome: false,
      stadiumName,
      tempF,
      windMph,
      windGustsMph,
      precipitationInches: precip,
      impactOnTotal,
      isHeavyWind,
      badgeText,
      weatherNote
    };

    WEATHER_CACHE.set(cacheKey, { timestamp: Date.now(), data: result });
    return result;
  } catch (err) {
    console.warn(`[weatherService] Aviso consultando Open-Meteo para ${homeTeamName}:`, err.message);
    return null;
  }
}
