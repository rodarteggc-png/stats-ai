# Comprobación de fuentes del 14 de diciembre de 2026

Ejecución de `npm run verify:real`. Las consultas de calendario y lesiones
cambian con el tiempo. Los partidos terminados solo sirven para comprobación
histórica.

| Fuente | Observación | Alcance |
|---|---|---|
| [ESPN NCAAF](https://site.api.espn.com/apis/site/v2/sports/football/college-football/summary?event=401869963) | James Madison Dukes 21–24 Troy Trojans. Over 52.5 y James Madison −17.5 perdidos | Dos liquidaciones concordantes. Cierres DraftKings 1.926 y 1.909. Sin prueba de precio al emitir |
| [ESPN fútbol](https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/summary?event=401879205) | 11 titulares identificados por equipo | Partido terminado. No acredita disponibilidad previa |
| [ESPN NBA](https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=20261214) | Evento 401910104. A las 22:28 UTC, Charlotte y Toronto tenían cinco resultados recientes cada uno, y 48 y 27 horas entre inicios | Previa observada. Una y tres incidencias de jugadores en Sleeper respectivamente |
| [MLB Stats API](https://statsapi.mlb.com/api/v1/schedule?sportId=1&date=2025-07-04) | 15 juegos del 4 de julio de 2025 | Calendario histórico |
| [Sleeper NBA](https://api.sleeper.app/v1/players/nba) y [NFL](https://api.sleeper.app/v1/players/nfl) | Jugadores activos de 30 y 32 equipos | Disponibilidad del reporte, sin garantía médica |

De 78 registros, 40 eran reconstrucciones o fuentes no originales, 35 carecían
de procedencia admisible, dos carecían de observación del precio y uno seguía
pendiente. Cero comparaciones estrictas. No hay evidencia suficiente para
medir una mejora. The Odds API, API-Sports y PropLine no se comprobaron en
este entorno por falta de credenciales.
