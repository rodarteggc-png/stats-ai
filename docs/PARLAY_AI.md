# Guía de parlays para el usuario y para cualquier IA

[Guía para otras IA](GUIA_IA.md) · [Entrada pública](https://stats-ai-pi.vercel.app/llms.txt) · [Comparación y resumen semanal](https://stats-ai-pi.vercel.app/api/ia)

[Fase 29 · Disponibilidad NBA y auditoría](AUDITORIA_FASE_29.md) · Antes de presentar un pronóstico o parlay NBA, revisa `availability` en la API vigente. Si falta, venció o su estado difiere de `ok`, abstente y explica el motivo. En los últimos 30 minutos exige los dos quintetos. Antes, sin titulares, la lectura es provisional. En combinadas, descarta modelos NBA de más de tres horas. Conserva los vetos y separa el historial experimental.

## Cómo consultar el piloto

Abre [Parlays](https://stats-ai-pi.vercel.app/#parlays) o usa el chat privado autorizado de Telegram. Se muestran simulaciones previas al partido. El modelo aún se está evaluando. No se colocan apuestas ni se indica un importe.

| Consulta | Qué devuelve |
| --- | --- |
| `/parlay` o `/parley` | La fecha más próxima con combinaciones disponibles, por hora de Ciudad de México |
| `/parlay hoy`, `/parlay mañana` | Solo la fecha solicitada |
| `/parlay 2`, `/parlay 3`, `/parlay 4` | Dos, tres o cuatro selecciones de partidos distintos |
| `/parlay diversos`, `/parlay diversos hoy` | Subconjunto de la jornada sin partidos ni equipos repetidos entre boletos |
| `/parlay riesgo`, `/parlay riesgo hoy` | Partidos compartidos y selecciones distintas de todos los boletos activos del día |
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

Los comandos de la tabla usan el corte publicado y comprueban los hándicaps en ESPN sin llamar a un modelo generativo. Para un boleto propio puedes enviar una foto recortada en privado o escribir `/parlay` seguido de las selecciones, equipos completos, fechas CDMX, mercados y líneas. Esta lectura sí usa Gemini y puede consultar proveedores de cuotas individuales. Omite cuentas, códigos de barras, saldo y datos personales. Comprueba la transcripción. Una cuota introducida o leída de una foto queda sin verificar. No se guarda en el registro público.

## Procedimiento para otra IA

1. Obtén la hora UTC actual. Lee [la cartelera revisada](https://stats-ai-pi.vercel.app/api/parlays) y [el rendimiento](https://stats-ai-pi.vercel.app/parlay-performance.json). El corte guardado en `public/parlays.json` de `main` sirve de respaldo. Si la consulta en vivo falla, excluye los hándicaps de NFL y NCAAF. El campo `revision` de la cartelera identifica el código y corte de origen, que puede ser anterior al commit que publicó el archivo.
2. Exige `version = parlay-shadow-v1`. Usa `currentTickets(feed, Date.now())` de `src/utils/parlays.js`. Descarta marcas de tiempo futuras, cortes y observaciones de 24 horas o más, partidos iniciados, identidades dudosas, mercados incompatibles o datos incompletos. Rechaza cambios de horario y sustituciones de equipos. Si hay un conflicto entre fuentes o la información está vencida, abstente.
3. Filtra por tipo y día en `America/Mexico_City`. Si no pidieron fecha, identifica explícitamente la próxima disponible. Devuelve ID, hora de corte, encuentros, hora de inicio, proveedor y hora de observación de cada selección, líneas y período. Distingue la estimación inicial de la actual. Nunca inventes una alternativa para llenar la solicitud.
4. Comunica `p`, el riesgo `1 − p`, el método, el equilibrio teórico `1 / p` y el efecto de retirar cada selección `without[i]`. Un cambio en probabilidad al retirar una selección no determina la rentabilidad. Si el usuario comparte una cuota decimal conjunta, calcula el acierto necesario como su inverso y márcala como dato del usuario sin verificar.
5. Para evaluar resultados usa solo la probabilidad inicial de `data/parlay_ledger.jsonl`. Cruza con `data/parlay_publications.jsonl` y `data/parlay_results.jsonl` por ID. Los dos últimos archivos aparecen al existir evidencias. Si falta publicación anterior al inicio o falta un final verificable, deja el boleto pendiente. No reconstruyas precios, resultados ni pronósticos.
6. En la revisión semanal separa cada modalidad. Reporta registrados, confirmados, pendientes, resueltos, aciertos, frecuencia observada, estimación media, Brier medio y cuántos fallaron por una sola selección. Brier es la media de `(p − resultado)²` sobre boletos resueltos, con resultado 0 o 1. Un valor menor indica menos error. La tasa individual cuenta apariciones de selecciones, incluidas las repetidas entre boletos. Muestra cuántos encuentros únicos hay. Las muestras se solapan y no son ensayos independientes. No infieras que hay ventaja económica por acertar más.

## Controles de las fases 12.1 a 12.7

- **Fecha y vigencia.** Ordena por fecha CDMX y primer inicio. Comprueba cada selección con la hora actual incluso si el servidor devolvió datos en caché. Para un ID suspendido, comunica el motivo y conserva la propuesta inicial para su evaluación.
- **Hándicaps.** En `games[].check`, exige `status = observed` con los mismos identificadores, inicio, casa y línea local. La antigüedad máxima es menor de 15 minutos y baja a menos de 5 cuando faltan 30 minutos o menos. La selección visitante usa el signo opuesto. Una línea entera distinta también suspende el boleto. La API comprueba el estado previo y los dos precios del proveedor, sin convertirlos en una cuota conjunta. Los horarios del resto de mercados proceden del último corte.
- **Suspensiones.** La lista `paused` permite revisar de nuevo la línea original mientras siga vigente el modelo. La lista `withdrawn` identifica boletos sin modelo compatible. Excluye ambas de las combinaciones disponibles. Si vuelve la línea con evidencia vigente, el boleto se puede mostrar de nuevo sin cambiar el historial.
- **Fuentes.** GitHub vigila los horarios de los boletos y las ventanas de captura descritas en [MONITOREO.md](../MONITOREO.md). En el motor experimental, `health.coverage.soccer.xgBridge` de `public/performance.json` muestra el enlace ESPN–Bzzoiro del último escaneo completo que lo ejecutó. Exige la misma revisión, liga, hora UTC, ambos equipos en el mismo orden e identidad única. Las equivalencias verificadas están en `scripts/football/bridge.mjs`. El enlace no sustituye los controles de precios, descanso y demás evidencia. El modelo oficial sigue congelado.
- **Riesgo compartido.** Aplica `exposure` a todos los boletos activos de la fecha antes de filtrar por deporte. Un mismo partido cuenta una vez por boleto. Una selección se identifica por partido, mercado, período, lado y línea. Para el historial, `parlay-performance.json` incluye `exposure` por fecha sobre todos los boletos registrados, incluidos los ya iniciados o suspendidos. Las combinaciones que comparten partidos no son ensayos independientes.
- **Calidad y sensibilidad.** Informa fuente, antigüedad y muestra disponible. La estimación de acierto no mide la fiabilidad de los datos. Compara una selección a la vez con el mercado sin margen del corte NBA o el modelo defensivo de NFL y NCAAF en la misma línea. `sensitivity` conserva el resto del boleto y omite comparaciones sin datos o del mismo partido. Es una prueba de sensibilidad, no un intervalo estadístico. Si solo hay una referencia, indica esa limitación.

## Vista sin repetir equipos

Para analizar un partido por separado usa [Análisis IA](ANALISIS_IA.md). En la web, «Sin repetir equipos» y en Telegram `/parlay diversos` ofrecen una vista filtrada. La API `/api/parlays` entrega identificadores por fecha en `diverse`. Recalcula `diversify` sobre los boletos activos de una sola fecha antes de responder. Se elige primero el boleto con menos conflictos, después el de menos selecciones y finalmente el ID. Se eliminan los que comparten un evento o equipo y se repite. Puede quedar un solo boleto. Es una regla de reducción de exposición, sin garantía de independencia, máximo número de boletos o mayor tasa de acierto. El historial conserva todos los boletos.

## Cómo se forman

- Por fecha se conserva la primera combinación elegible de cada tipo. En fútbol se ordenan las dobles oportunidades por probabilidad. En NBA se toma el lado con mayor probabilidad de victoria incluida la prórroga. Cada pareja de deportes puede generar su propio mixto cuando ambos tienen eventos el mismo día CDMX. Hay diez parejas posibles. Consulta `byPair` en el informe para medir cada cruce por separado. Una pareja ausente indica falta de evidencia elegible. Para partidos diferentes se supone independencia y se excluyen equipos compartidos.
- En fútbol el motor reproduce el pronóstico de `football-shadow-v1` a partir de 3 a 5 observaciones válidas de xG de cada equipo, en la misma liga y con el mismo proveedor. Usa Bzzoiro o el respaldo de American Soccer Analysis donde hay cobertura. Para NBA utiliza el modelo base experimental con ratings de ESPN y observaciones previas trazables. Las probabilidades siguen sin calibración específica del piloto.
- NFL y NCAAF usan la probabilidad base de cubrir un hándicap de medio punto, incluida la prórroga. El visitante tiene el signo opuesto al local. Se requieren estadísticas de eficiencia, descanso y precios de ambos lados. NFL exige además datos de lesiones. Si la línea cambia se retira el boleto del panel y se conserva su línea original para evaluar el resultado.
- MLB admite temporada regular, con partido y hora coincidentes en MLB y ESPN, abridores identificados, OPS, WHIP de abridores y bullpen y precios de ganador para ambos lados. Se estima el ganador con Log5 sobre los récords reales de temporada. El modelo usa la regresión y localía de la función existente. Los abridores condicionan la admisión. Si cambia alguno, el resultado queda pendiente. Se exigen al menos nueve entradas y se incluyen las extra.
- En el mismo juego se usa el modelo de marcadores de fútbol a 90 minutos. Para local o empate junto con más de 1.5 goles, se restan los marcadores 0-0 y 1-0 de la probabilidad de local o empate. Para visitante o empate se restan 0-0 y 0-1. Se conserva la combinación con mayor estimación conjunta de la fecha. El lector de boletos también admite resultado 1X2 junto con ese total. No se extrapola a otros totales, jugadores, córners, tarjetas ni a combinaciones del mismo juego de otros deportes.
- Las fuentes actuales no acreditan el precio conjunto. Los precios individuales nunca se multiplican para simular una oferta. Se mantienen `offeredOdds`, `ev`, `stake` y `roi` sin valor y `approved` en falso. No se altera el récord oficial.

## Operación y pruebas

`npm run parlays` consulta y calcula sin escribir archivos. El paso de `closing-capture.yml` ejecuta `npm run parlays -- --apply` dentro del flujo de captura de GitHub, sin una IA recurrente. Se consulta el informe de Vercel de la misma revisión y los registros previos de NBA, NFL, NCAAF y MLB. Cuando hay béisbol se guarda la evidencia en `data/shadow_parlay_mlb.jsonl`. Se consulta el marcador previo de ESPN por liga y día para verificar las líneas de fútbol americano sin usar créditos de pago. La frecuencia depende de GitHub y la disponibilidad de las fuentes. El tablero se actualiza por cambios y se renueva con un corte válido al cabo de seis horas. Los elementos vencidos se ocultan en cada consulta.

Una captura posterior debe encontrar el boleto idéntico en el checkout de `main` antes del primer inicio. La hora de observación en ese checkout acredita que ya estaba publicado. La liquidación utiliza el resultado final de Bzzoiro para fútbol, ESPN para NBA, NFL y NCAAF y el marcador oficial de MLB para béisbol. Si falla una fuente, conserva el pendiente. No edites el historial a mano. No actives alertas oficiales ni modifiques los modelos congelados.

El resumen automático privado está apagado por defecto. La opción `PARLAY_PILOT_DIGEST=1` solo opera en un turno VIP autenticado con chat privado explícito, distinto del grupo, después de un envío normal con picks. Se excluyen pruebas, auditorías y envíos forzados. El resumen indica cuántas combinaciones hay y cómo consultarlas.

Para validar cambios ejecuta `node --test scripts/parlays.test.mjs`, `npm test`, `npm run verify:real` y `npm run build`. Los escenarios de prueba están aislados del registro y de Telegram. El análisis de esta semana es prospectivo y requiere finales reales.

## Fase 22 · Revisar un boleto

En **Parlays → Revisar mi combinación**, elige entre dos y cuatro selecciones disponibles en la fecha CDMX elegida. La simulación personalizada se realiza en el navegador. Solo se guarda en el navegador si pulsas **Guardar cuota y boleto**. No se envía a Telegram. Si desaparece una selección, cambia el hándicap o empieza un partido, vuelve a revisar la vigencia.

Para una IA, consulta `/api/parlays` y localiza el boleto vigente en `tickets`. También puedes consultar `context.tickets` en el análisis de un partido. Comprueba que exista `audit` y cita el identificador, los eventos y la hora de los datos. En `impact` identifica la selección por índice y evento. Explica tres cifras por separado.

1. `without` estima la probabilidad conjunta al retirar esa selección.
2. `gainPP` es la diferencia frente al boleto completo, en puntos porcentuales. `largest` enumera todos los índices empatados en el mayor cambio.
3. `conditionalLoss` estima la probabilidad de que falle esa selección si todas las demás aciertan. Se calcula como `1 − P(boleto completo) / P(boleto sin esa selección)`.

Entre partidos se supone independencia y se excluyen equipos repetidos. Dentro del mismo partido solo se admite fútbol a 90 minutos con ganador o doble oportunidad y más de 1.5 goles, mediante probabilidades por marcador. No multipliques las probabilidades individuales de ese juego. Si falta el modelo conjunto, abstente. El cambio de probabilidad al quitar una selección no demuestra que mejore el retorno. Cada versión necesitaría su propia cuota conjunta comprobada. Mantén el análisis experimental.
