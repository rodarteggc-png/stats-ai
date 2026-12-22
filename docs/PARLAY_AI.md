# Guía de parlays para el usuario y para cualquier IA

## Cómo consultar el piloto

Abre [Parlays](https://stats-ai-pi.vercel.app/#parlays) o usa el chat privado autorizado de Telegram. Se muestran simulaciones previas al partido. El modelo aún se está evaluando. No se colocan apuestas ni se indica un importe.

| Consulta | Qué devuelve |
| --- | --- |
| `/parlay` o `/parley` | La fecha más próxima con combinaciones disponibles, por hora de Ciudad de México |
| `/parlay hoy`, `/parlay mañana` | Solo la fecha solicitada |
| `/parlay 2`, `/parlay 3`, `/parlay 4` | Dos, tres o cuatro selecciones de partidos distintos |
| `/parlay cobertura` | Partidos vigentes por deporte y total de mixtos |
| `/parlay futbol`, `/parlay nba`, `/parlay nfl`, `/parlay ncaaf`, `/parlay mlb` | Boletos que incluyen el deporte solicitado. Añade `doble` para dos partidos del mismo deporte |
| `/parlay mixto`, `/parlay mixto nba ncaaf hoy` | Cruces disponibles o una pareja y fecha específicas |
| `/parlay mismo`, `/parlay sgp` | Doble oportunidad y más de 1.5 goles del mismo encuentro de fútbol |
| `/parlay mismo AAAA-MM-DD` | Reemplaza la fecha por la que quieres consultar. También admite hoy o mañana |
| `/parlay validar ID` | Revisa las selecciones registradas y si los horarios siguen vigentes en el último corte |
| `/parlay validar ID CUOTA` | Escribe la cuota decimal total que muestra la casa. El bot devuelve el porcentaje de acierto que exige ese precio |
| `/parlay historial`, `/parlay ayuda` | Resultados experimentales por tipo o lista de instrucciones |

Si no hay un boleto para el filtro, el bot lo indica. La consulta por ID usa el último corte disponible. Comprueba personalmente el mercado, las reglas de anulación, la hora y la cuota total actual en la casa. En la web el campo de cuota no se transmite al servidor.

El menú independiente `/futuro` permite explorar los cinco deportes a 48 horas. Consulta proveedores, puede consumir créditos y tiene cobertura limitada. Sus simulaciones preliminares no forman parte del registro de parlays.

Los comandos de parlays de la tabla leen datos estáticos sin llamar a un modelo generativo. Para un boleto propio puedes enviar una foto recortada en privado o escribir `/parlay` seguido de las selecciones, equipos completos, fechas CDMX, mercados y líneas. Esta lectura sí usa Gemini y puede consultar proveedores de cuotas individuales. Omite cuentas, códigos de barras, saldo y datos personales. Comprueba la transcripción. Una cuota introducida o leída de una foto queda sin verificar. No se guarda en el registro público.

## Procedimiento para otra IA

1. Obtén la hora UTC actual. Lee [la cartelera](https://stats-ai-pi.vercel.app/parlays.json) y [el rendimiento](https://stats-ai-pi.vercel.app/parlay-performance.json). También están en `public/` de la rama `main`. El campo `revision` de la cartelera identifica el código y corte de origen, que puede ser anterior al commit que publicó el archivo.
2. Exige `version = parlay-shadow-v1`. Usa `currentTickets(feed, Date.now())` de `src/utils/parlays.js`. Descarta marcas de tiempo futuras, cortes y observaciones de 24 horas o más, partidos iniciados, identidades dudosas, mercados incompatibles o datos incompletos. Rechaza cambios de horario y sustituciones de equipos. Si hay un conflicto entre fuentes o la información está vencida, abstente.
3. Filtra por tipo y día en `America/Mexico_City`. Si no pidieron fecha, identifica explícitamente la próxima disponible. Devuelve ID, hora de corte, encuentros, hora de inicio, proveedor y hora de observación de cada selección, líneas y período. Distingue la estimación inicial de la actual. Nunca inventes una alternativa para llenar la solicitud.
4. Comunica `p`, el riesgo `1 − p`, el método, el equilibrio teórico `1 / p` y el efecto de retirar cada selección `without[i]`. Un cambio en probabilidad al retirar una selección no determina la rentabilidad. Si el usuario comparte una cuota decimal conjunta, calcula el acierto necesario como su inverso y márcala como dato del usuario sin verificar.
5. Para evaluar resultados usa solo la probabilidad inicial de `data/parlay_ledger.jsonl`. Cruza con `data/parlay_publications.jsonl` y `data/parlay_results.jsonl` por ID. Los dos últimos archivos aparecen al existir evidencias. Si falta publicación anterior al inicio o falta un final verificable, deja el boleto pendiente. No reconstruyas precios, resultados ni pronósticos.
6. En la revisión semanal separa cada modalidad. Reporta registrados, confirmados, pendientes, resueltos, aciertos, frecuencia observada, estimación media, Brier medio y cuántos fallaron por una sola selección. Brier es la media de `(p − resultado)²` sobre boletos resueltos, con resultado 0 o 1. Un valor menor indica menos error. La tasa individual cuenta apariciones de selecciones, incluidas las repetidas entre boletos. Muestra cuántos encuentros únicos hay. Las muestras se solapan y no son ensayos independientes. No infieras que hay ventaja económica por acertar más.

## Cómo se forman

- Por fecha se conserva la primera combinación elegible de cada tipo. En fútbol se ordenan las dobles oportunidades por probabilidad. En NBA se toma el lado con mayor probabilidad de victoria incluida la prórroga. Cada pareja de deportes puede generar su propio mixto cuando ambos tienen eventos el mismo día CDMX. Hay diez parejas posibles. Consulta `byPair` en el informe para medir cada cruce por separado. Una pareja ausente indica falta de evidencia elegible. Para partidos diferentes se supone independencia y se excluyen equipos compartidos.
- En fútbol el motor reproduce el pronóstico de `football-shadow-v1` a partir de 3 a 5 observaciones válidas de xG de cada equipo, en la misma liga y con el mismo proveedor. Usa Bzzoiro o el respaldo de American Soccer Analysis donde hay cobertura. Para NBA utiliza el modelo base experimental con ratings de ESPN y observaciones previas trazables. Las probabilidades siguen sin calibración específica del piloto.
- NFL y NCAAF usan la probabilidad base de cubrir un hándicap de medio punto, incluida la prórroga. El visitante tiene el signo opuesto al local. Se requieren estadísticas de eficiencia, descanso y precios de ambos lados. NFL exige además datos de lesiones. Si la línea cambia se retira el boleto del panel y se conserva su línea original para evaluar el resultado.
- MLB admite temporada regular, con partido y hora coincidentes en MLB y ESPN, abridores identificados, OPS, WHIP de abridores y bullpen y precios de ganador para ambos lados. Se estima el ganador con Log5 sobre los récords reales de temporada. El modelo usa la regresión y localía de la función existente. Los abridores condicionan la admisión. Si cambia alguno, el resultado queda pendiente. Se exigen al menos nueve entradas y se incluyen las extra.
- En el mismo juego se usa el modelo de marcadores de fútbol a 90 minutos. Para local o empate junto con más de 1.5 goles, se restan los marcadores 0-0 y 1-0 de la probabilidad de local o empate. Para visitante o empate se restan 0-0 y 0-1. Se conserva la combinación con mayor estimación conjunta de la fecha. El lector de boletos también admite resultado 1X2 junto con ese total. No se extrapola a otros totales, jugadores, córners, tarjetas ni a combinaciones del mismo juego de otros deportes.
- Las fuentes actuales no acreditan el precio conjunto. Los precios individuales nunca se multiplican para simular una oferta. Se mantienen `offeredOdds`, `ev`, `stake` y `roi` sin valor y `approved` en falso. No se altera el récord oficial.

## Operación y pruebas

`npm run parlays` consulta y calcula sin escribir archivos. El paso de `closing-capture.yml` ejecuta `npm run parlays -- --apply` dentro del flujo de captura de GitHub, sin una IA recurrente. Se consulta el informe de Vercel de la misma revisión y los registros previos de NBA, NFL, NCAAF y MLB. Cuando hay béisbol se guarda la evidencia en `data/shadow_parlay_mlb.jsonl`. No solicita cuotas nuevas. La frecuencia depende de GitHub y la disponibilidad de las fuentes. El tablero se actualiza por cambios y se renueva con un corte válido al cabo de seis horas. Los elementos vencidos se ocultan en cada consulta.

Una captura posterior debe encontrar el boleto idéntico en el checkout de `main` antes del primer inicio. La hora de observación en ese checkout acredita que ya estaba publicado. La liquidación utiliza el resultado final de Bzzoiro para fútbol, ESPN para NBA, NFL y NCAAF y el marcador oficial de MLB para béisbol. Si falla una fuente, conserva el pendiente. No edites el historial a mano. No actives alertas oficiales ni modifiques los modelos congelados.

El resumen automático privado está apagado por defecto. La opción `PARLAY_PILOT_DIGEST=1` solo opera en un turno VIP autenticado con chat privado explícito, distinto del grupo, después de un envío normal con picks. Se excluyen pruebas, auditorías y envíos forzados. El resumen indica cuántas combinaciones hay y cómo consultarlas.

Para validar cambios ejecuta `node --test scripts/parlays.test.mjs`, `npm test`, `npm run verify:real` y `npm run build`. Los escenarios de prueba están aislados del registro y de Telegram. El análisis de esta semana es prospectivo y requiere finales reales.
