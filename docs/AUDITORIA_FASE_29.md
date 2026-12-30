# Fase 29 · Disponibilidad NBA y auditoría del 30 de diciembre de 2026

La primera prioridad es comprobar cuándo el pronóstico aporta algo frente al mercado y qué precio podía obtenerse. La fase 29 reduce la dependencia de bajas contradictorias. El efecto sobre acierto y rentabilidad queda por medir.

## Cómo verificar una consulta

1. Obtén la hora UTC real y abre el partido por su identificador en `/api/analysis`. Para hoy o mañana añade `sport=nba` y `date=AAAA-MM-DD` en Ciudad de México. `verified_event` verifica el evento. La disponibilidad se comprueba aparte.
2. Revisa `availability`. Exige el mismo evento, hora y equipos en orden local y visitante. El enlace `url` lleva al PDF del parte oficial en hora del Este. Comprueba `officialAt`, `espnAt`, `sleeperAt` y `checkedAt`. Las dos fuentes secundarias miden la antigüedad de la lectura, sin garantizar la hora del último cambio médico.
3. Informa de las diferencias por equipo y jugador en `teams[].players`. Las ausencias de una lista quedan desconocidas. Una baja frente a un estado probable o dudoso es una discrepancia. Los nombres se comparan dentro del mismo equipo, sin unir apellidos similares ni atribuir traspasos. La fuente médica oficial puede incluir jugadores de G League ausentes de las otras listas.
4. Si falta el control o su estado es distinto de `ok`, suspende la selección y cualquier combinación que la use. Un `ok` solo permite seguir comprobando precio, línea, modelo y vetos. Los titulares listados por ESPN tampoco garantizan que jueguen.
5. Para una combinada usa la respuesta vigente de `/api/parlays`, incluye las razones de suspensión y comprueba la antigüedad al responder. Evita convertir una probabilidad histórica en una recomendación actual. Consulta también el riesgo compartido en `/parlay riesgo`.

| Estado | Acción |
| --- | --- |
| `nba_missing` | Verificar cobertura, identidad y formato. No rellenar datos ausentes. |
| `nba_pending` | Algún equipo aún no entregó el parte. Esperar la siguiente publicación. |
| `nba_conflict` | Nombrar el jugador y los estados tal como los publica cada fuente. |
| `nba_uncertain` | Indicar dudas o nombres sin cruce, sin deducir una alta. |
| `nba_stale` | Volver a consultar las tres fuentes. |
| `nba_lineup` | Esperar dos quintetos completos en ESPN. |
| `nba_model` | Para parlays, esperar una medición de modelo más reciente. |

**Criterios iniciales de operación.** Se toma el PDF del cuarto de hora actual o el anterior si la edición actual devuelve 403 o 404. Se valida la cabecera de cada página, su numeración y el cruce en horario del Este. El parte debe tener menos de 30 minutos. Las revisiones de ESPN, Sleeper y el control deben tener menos de 15 minutos. A 30 minutos o menos del inicio, el límite baja a cinco minutos y se exigen cinco titulares distintos por equipo. Antes, la ausencia de quintetos obliga a marcar la lectura como provisional. Para parlays NBA se suspende un modelo de más de tres horas, igual que el corte que ya se usa para comparar precios en el informe individual. Estos límites son operativos y requieren evaluación prospectiva.

## Prueba con fuentes reales

- Se contrastaron nueve informes de Stats AI conservados del 29 de diciembre alrededor de las 19:58 UTC con el [parte NBA de las 14:45 ET](https://ak-static.cms.nba.com/referee/injury/Injury-Report_2026-12-29_02_45PM.pdf). Hubo 63 coincidencias por jugador y equipo en 65 entradas de ESPN. Cuatro figuraban como bajas en ESPN mientras la liga listaba a CJ McCollum, Moussa Diabate e Isaiah Jackson como probables y a Damian Lillard en duda. Los dos nombres no cruzados quedan pendientes.
- [A las 16:00 ET](https://ak-static.cms.nba.com/referee/injury/Injury-Report_2026-12-29_04_00PM.pdf) Lillard ya figuraba disponible. [A las 21:45 ET](https://ak-static.cms.nba.com/referee/injury/Injury-Report_2026-12-29_09_45PM.pdf) Luka Doncic figuraba disponible. Son cortes posteriores y no permiten reconstruir el resto de las fuentes previas, ni afirmar qué boleto habría ganado. Las respuestas históricas de ESPN consultadas localmente no se incluyen en el repositorio.
- En el ensayo del día 30, con [parte de las 12:45 ET](https://ak-static.cms.nba.com/referee/injury/Injury-Report_2026-12-30_12_45PM.pdf), quedaron en pausa Detroit y Toronto por discrepancias, Chicago, Phoenix y Golden State por partes pendientes y Utah por incertidumbre. El tablero, el endpoint de análisis, la consulta del radar y el monitor coincidieron. La vista previa de Telegram explicó las suspensiones. Se conservaron en memoria 18 mediciones para seis partidos en la prueba de captura, sin despachos.
- Una consulta posterior puede cambiar el estado. Una baja de cobertura puede ser legítima o indicar que una fuente no publica quintetos antes del partido. La prueba no demuestra aún cuántos eventos pasan el filtro en los últimos minutos.

## Auditoría de resultados

Base congelada del análisis en `f5ba2bb`. No se mezclan las sugerencias manuales de un chat, los experimentos y el registro oficial.

| Primera captura NBA, 77 partidos, 11 fechas | Brier modelo | Brier mercado sin margen | Diferencia |
| --- | ---: | ---: | ---: |
| Ganador | 0.2142 | 0.2050 | +0.0092 |
| Hándicap | 0.2595 | 0.2496 | +0.0099 |
| Total | 0.2587 | 0.2503 | +0.0084 |

Un Brier menor significa menor error. En los tres mercados el modelo quedó detrás al retirar cada jornada por separado. En ganador, el modelo acertó 52 de 77 y el favorito de mercado 54. Discreparon ocho veces y el modelo acertó tres. En 21 favoritos a los que el modelo daba al menos 70 %, la media fue 76.3 % y acertó 14 (66.7 %). Es una señal de posible exceso de confianza, con muestra pequeña. Las ventanas tardías reúnen únicamente 24, 10 y 9 partidos NBA de ganador en T90, T30 y T10. Cambian los encuentros disponibles en cada ventana.

**Parlays.** Se verificaron 81 identificadores y publicaciones, 55 boletos resueltos, 26 pendientes y 34 aciertos en nueve fechas. Las 120 selecciones resueltas representan 57 selecciones distintas en 52 partidos. De 21 pérdidas, 18 quedaron a una selección y 17 de esas eran dobles. Los 48 dobles tuvieron 28 aciertos, las cuatro triples tres y las tres cuádruples tres. La muestra de cuádruples es demasiado pequeña para preferirlas. Los ocho boletos registrados el día 29 acertaron, pero seis compartían el evento `bz-213437`. El historial experimental no acredita los boletos personales solicitados en otro chat. Sin cuota conjunta ejecutable no hay ROI verificable.

**Integridad.** De 541 mediciones de precisión, 508 tenían resultado comparable y 33 quedaron fuera por falta de final apto. Se encontraron cero identificadores repetidos de precisión, cero boletos idénticos y cero fechas de captura iguales o posteriores al inicio en precisión y precios experimentales. Los tres identificadores repetidos del archivo de cierres oficiales corresponden a correcciones documentadas. Dos registros antiguos de salud carecen de identificador de ejecución. No se eliminaron registros.

**Precio y trazabilidad.** En el laboratorio hubo 228 decisiones experimentales resueltas y solo 63 con cierre comparable. Entre las aprobadas se resolvieron diez, con tres aciertos y cuatro precios comparables. En la prueba estricta de reproducción de los 78 registros del historial oficial, 40 no eran originales, 35 carecían de cuota verificable, dos de evidencia de precio y uno no estaba resuelto. No quedó una muestra utilizable para esa calibración. Esta limitación no invalida por sí sola los marcadores.

**Operación.** Las 50 capturas de GitHub examinadas hasta la ejecución [52798621830](https://github.com/rodarteggc-png/stats-ai/actions/runs/52798621830) finalizaron con éxito. En 24 de 49 intervalos pasaron más de 30 minutos entre inicios, con un máximo de 626 minutos. Estos intervalos incluyen horas sin eventos. El día 29, antes de la fase 28, de nueve encuentros NBA solo dos tuvieron medición T90 y ninguno T30 o T10. Tras la fase 28 el evento `ncaaf-401874427` tuvo las cuatro ventanas. Un evento no basta para validar la continuidad. La vigilancia sigue en GitHub, sin reloj externo ni llamadas recurrentes a una IA.

**Control de acceso.** La revisión de código encontró que `api/scan.js` y `api/audit.js` usan una comprobación que permite continuar cuando falta `CRON_SECRET`. No se verificó la presencia de esa variable en producción ni se invocaron rutas de envío. Conviene comprobar la configuración y migrar a la variante que bloquea las solicitudes si falta el secreto, coordinando el cambio con el reloj y el portal.

## Prioridades y criterio de decisión

1. **Cobertura antes de ajustar.** Medir por ventana y encuentro programado cuántas observaciones existen, cuántas faltan y cuántas quedan bloqueadas. Separar problemas de reloj, falta de titulares y discrepancias. Comprobar primero si ESPN entrega quintetos con tiempo suficiente. Si falta cobertura, evaluar una segunda fuente oficial de quintetos.
2. **Comparación prospectiva.** Conservar la predicción original y la hora de la decisión. Comparar modelo y mercado sobre los mismos eventos y precios, por ventana, con y sin elegibilidad. Separar los cortes antiguos sin medición. Medir error, acierto, tasa de abstención y sensibilidad por jornada. Una menor tasa de error en una selección más fácil de partidos no demuestra por sí sola mejora.
3. **Calibración.** Probar en paralelo una referencia que combine mercado y modelo, usando únicamente jornadas previas para ajustar. Evaluar en fechas posteriores con el mismo universo. Mantener congelado el modelo oficial mientras falte evidencia consistente fuera de muestra.
4. **Boletos reales.** Registrar con consentimiento, antes del primer inicio, la composición exacta del boleto consultado, la casa, la hora y la cuota conjunta observada. Mantenerlo separado de los candidatos del laboratorio. Agrupar exposición compartida por evento y comparar contra selecciones individuales antes de atribuir ganancias a una estrategia.

## Repetición

En Node 22 o superior instala con `npm ci`. Ejecuta `npm run audit:29` para auditar archivos locales sin escribir, `npm run verify:nba` para los PDF archivados y el tablero actual, `npm run verify:real` y `npm run verify:lab` para las fuentes y comparaciones. Usa `npm run watch:check` en modo de vista previa. Para verificar el reloj usa `gh run list -R rodarteggc-png/stats-ai -w closing-capture.yml -b main -L 50 --json databaseId,createdAt,updatedAt,status,conclusion`. El historial del reloj cambia con el tiempo.

`npm test`, `npm run lint` y `npm run build` verifican el software. Compila en una copia de trabajo aislada porque el proceso genera archivos. Las pruebas simuladas nunca cuentan como evidencia deportiva. El registro prospectivo usa `evidence.nbaAvailability` en las mediciones nuevas de precisión y `coverage.nba.availability` en los escaneos completos. La auditoría agrupa las primeras capturas y conserva las observaciones anteriores como `unmeasured`.
