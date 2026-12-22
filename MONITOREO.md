# Fase 12 · Vigilancia automática sin IA

El único reloj activo previsto es [Vigilancia sin IA](https://github.com/rodarteggc-png/stats-ai/actions/workflows/watchdog.yml). Cada cinco minutos nominales, desde el minuto 2 UTC, consulta las últimas 50 ejecuciones de [closing-capture](https://github.com/rodarteggc-png/stats-ai/actions/workflows/closing-capture.yml) en main y las agendas de `public/performance.json` y `public/parlays.json`. GitHub puede retrasar u omitir ejecuciones. Una ejecución verde del vigilante solo acredita la comprobación o solicitud. Verifica además el resultado del flujo de captura.

El vigilante utiliza el token efímero de Actions con lectura del repositorio y escritura de acciones. No invoca ChatGPT, Gemini ni servicios deportivos. Solo closing-capture escribe los datos. El monitor conserva los presupuestos y filtros de fuentes, no envía mensajes y no fuerza escaneos completos. Los escaneos completos siguen espaciados 150 minutos y el lote xG mantiene su límite diario. Las ventanas de la fase 11 guardan la primera observación válida por evento, horario, mercado y ventana. Una comprobación no equivale a un pronóstico nuevo.

| Próximo inicio conocido | Intervalo objetivo entre solicitudes |
| --- | --- |
| Más de 90 minutos o sin próximos eventos | 30 min |
| Más de 30 y hasta 90 minutos | 15 min |
| Más de 0 y hasta 30 minutos | 5 min |

La agenda combina los eventos de precisión y las selecciones sin resolver. Al inicio se retira ese evento del cálculo. La hora de referencia de un éxito es la creación de la ejecución, con un mínimo de un minuto tras su fin. En caso de fallo se espera 5 minutos tras el primer fallo, 15 tras el segundo y 60 tras el tercero y siguientes. Una nueva ejecución exitosa reinicia la cuenta. La espera depende de cuándo GitHub ejecute el siguiente control. El vigilante consulta de nuevo antes de despachar, se abstiene cuando hay trabajo sin terminar y falla ante una consulta inválida. Ambos flujos tienen grupos de concurrencia separados.

## Refuerzos de GitHub para las ventanas previas

El reloj considera cada hora de inicio futura de los parlays vigentes o suspendidos por línea, además de los eventos experimentales de precisión y las selecciones pendientes. Agrupa los inicios coincidentes. Si hay una ejecución programada, el trabajo `checkpoints` puede solicitar hasta seis revisiones en los próximos 90 minutos, con objetivos a 85, 25 y 8 minutos del inicio y al menos cinco minutos entre objetivos. El trabajo de espera está separado del control habitual. Consume minutos del ejecutor estándar de GitHub Actions del repositorio público y cero tokens de IA.

Cada refuerzo solicita únicamente otra ejecución de `watchdog.yml` por `workflow_dispatch`. Esta lee de nuevo `main`, aplica los mismos intervalos y comprueba dos veces las ejecuciones antes de solicitar una captura. Los despachos manuales y los refuerzos no pueden armar nuevos refuerzos. Si GitHub omite el evento programado o se retrasa, pueden quedar ventanas vacías. El historial conserva esas ausencias. El resumen de `npm run watch:check` muestra los objetivos posibles en UTC, sin programarlos.

## Consulta y recuperación manual

En un clon actualizado con Node 22.12 o superior y GitHub CLI autenticado, ejecutar las consultas de lectura.

```bash
npm run watch:check
npm run watch:daily
npm run monitor:status
gh run list -w watchdog.yml -b main -L 10
gh run list -w closing-capture.yml -b main -L 10
```

La indicación dispatch en modo preview es la decisión calculada. El informe diario también se guarda en el resumen de cada captura y cubre el día anterior en Ciudad de México. Cuenta partidos conocidos por ventana, precios, cambios de línea, finales observados y fallos registrados por los escaneos completos. Las ausencias incluyen partidos sin evidencia suficiente. Un informe sin datos no acredita cobertura.

Si GitHub retrasa el horario, se puede solicitar una comprobación segura sin saltarse los intervalos.

```bash
gh workflow run watchdog.yml --ref main
```

Consultar el resultado con `gh run view RUN_ID`. Si falla, revisar `gh run view RUN_ID --log-failed`. Una agenda con más de tres horas o tres fallos consecutivos genera un aviso en Actions. Si Actions deniega el despacho, revisar permisos de escritura de acciones del vigilante. No reactivar la automatización de ChatGPT. Para parar el reloj basta deshabilitar watchdog.yml. El escritor sigue disponible para recuperación manual.

## Reloj externo opcional, sin activar

Cron-job.org puede llamar al mismo vigilante con una petición POST cada cinco minutos. Usar la URL `https://api.github.com/repos/rodarteggc-png/stats-ai/actions/workflows/watchdog.yml/dispatches` y el cuerpo `{"ref":"main"}`. Configurar las cabeceras `Accept: application/vnd.github+json`, `Content-Type: application/json` y `Authorization: Bearer TOKEN`. Solo si se acepta confiar ese permiso a Cron-job.org, usar una credencial de corta duración limitada a stats-ai con Actions de escritura. Este permiso abarca otros flujos del repositorio. Proteger el encabezado, desactivar el almacenamiento de respuestas y nunca publicar credenciales en URL, código o logs. Revisar la caducidad y revocar al retirar el reloj. Para evitar compartir esa credencial, una alternativa futura es un intermediario autenticado que solo permita invocar watchdog.yml.

No llamar a scan, al bot ni directamente al escritor. Comprobar una respuesta 2xx y verificar la ejecución en Actions antes de habilitar recurrencia. Este reloj también depende de la disponibilidad de runners. Puede convivir con el horario de respaldo por la concurrencia y la doble verificación.

La cuota, el cierre y el marcador se almacenan por separado. Una selección experimental nunca implica una apuesta realizada. El monitor no envía a Telegram, no usa la memoria de alertas y no modifica el récord. La auditoría independiente de publicaciones oficiales solo lee Telegram si se habilitó `AUDIT_SYNC_TELEGRAM` y se configuró el secreto correspondiente. No actives esa opción para probar A/B.

## Archivos públicos

| Archivo en data | Contenido |
| --- | --- |
| shadow_health.jsonl | Escaneo global, cobertura y causas de exclusión. Un calendario nulo indica error. Cero indica un calendario vacío. |
| shadow_picks.jsonl | Primera decisión por evento, mercado, selección y línea. Las nuevas filas llevan revisión, origen declarado y pronóstico B o motivo de abstención. |
| shadow_confirmations.jsonl | Reintento de una lectura ausente dentro de 15 minutos. Nunca reemplaza una discrepancia ni crea B. |
| shadow_publications.jsonl | Hora límite de publicación según el paso de GitHub que hizo push. Se obtiene en una ejecución posterior para las filas con B. |
| shadow_prices.jsonl | Cotizaciones observadas hasta 90 minutos antes del inicio. La última puede diferir del cierre de la casa. |
| shadow_results.jsonl | Marcador final y liquidación verificables en ESPN. Los mercados con otra liquidación quedan pendientes. |
| team_xg_history.json | Historial móvil de xG y córners reales por equipo, con identificadores, fecha del partido y hora de observación. |
| team_xg.json | Tabla apta para el motor, separada de la acumulación. |

## Fútbol

El mismo flujo ejecuta `npm run xg:daily` después de guardar las predicciones. El primer intento desde las 08:00 CDMX marca el día de recolección. Consulta los finales de ayer y hoy. Para conservar una observación se exigen pareja, categoría, orientación y hora coincidentes en ESPN y API-Sports, estadísticas por ID y valores válidos de ambos equipos. Se conservan los ceros. No se rellenan huecos. Revisa `collectionDate`, `lastAttempt`, `stats`, `generatedAtUtc` y alertas del flujo. El contador de solicitudes corresponde a las llamadas del lote, sin incluir respuestas reutilizadas de una consulta anterior.

Se promedian hasta cinco partidos por estadística con un mínimo de tres. La tabla operativa exige cobertura de al menos la mitad de los equipos de la próxima jornada, calendarios completos y un lote correcto. Si la jornada está vacía la cobertura queda indefinida. El motor exige una tabla vigente de hasta 48 horas y datos utilizables para ambos equipos. Una interrupción puede perder fechas por la ventana del plan de API-Sports. No ejecutes un segundo recolector sobre los mismos archivos. El modo anterior `xg:batch` escribe directamente en su destino y se reserva para copias de trabajo aisladas.

## Diagnóstico local

Usa `npm run quality` para consultar la calidad y `npm run compare` para consultar el ensayo A/B. La [guía de verificación](docs/FASE_10.md#6-calidad-de-datos--101-a-104) explica la precisión de las cuotas, los IDs, los cambios de hora y las exclusiones. Las cotizaciones ausentes siguen ausentes.

`npm run monitor -- --force` consulta fuentes en modo de lectura. No uses `--apply` en un clon que compite con el flujo. Los pares locales carecen de comprobante de publicación de GitHub. Los resultados sintéticos solo se usan en pruebas aisladas.
