# Operación de la IA que vigila Stats AI

La vigilancia en tiempo real puede iniciar el flujo de GitHub. El evento `workflow_dispatch` indica el mecanismo de inicio. Por sí solo no identifica a una persona o una IA. La etiqueta opcional `origin=external-ai` permite que la IA se identifique en las próximas ejecuciones. Las invocaciones anteriores siguen funcionando.

## Rutina del vigilante

Trabaja en un clon actualizado de `rodarteggc-png/stats-ai` con Node 22.12 o posterior y GitHub CLI autenticado. Usa un único flujo para escribir datos en `main`. Conserva el horario de la vigilancia externa y evita lanzar dos capturas simultáneas. GitHub tiene una programación nominal cada 15 minutos que puede sufrir retrasos.

1. Consulta `npm run monitor:status`. El comando no modifica datos. Si `active=true`, espera la ejecución en curso. Si `overdue=true`, han pasado al menos 30 minutos sin éxito o faltan ejecuciones exitosas en las últimas 50. El código de salida es 2 en ese caso. Un error de acceso a GitHub requiere revisar la conexión.
2. Cuando corresponda una captura y no haya otra en curso, ejecuta el siguiente comando desde el clon. Evita repetirlo inmediatamente si GitHub ya completó la captura de ese intervalo.

```bash
gh workflow run closing-capture.yml --ref main -f origin=external-ai
gh run list -w closing-capture.yml -b main -L 5
```

3. Identifica la ejecución por hora, rama y evento. Sustituye RUN_ID por su número y usa `gh run watch RUN_ID --exit-status`. Si falla, revisa `gh run view RUN_ID --log-failed` y comprueba si guardó datos parciales antes de reintentar. No publiques credenciales ni respuestas completas de proveedores.
4. Cada ejecución revisa precios pendientes, cierres de los últimos 90 minutos y resultados. El escaneo de nuevas selecciones usa una ventana de hasta 24 horas y se repite después de 150 minutos. Si hace falta comprobar una actualización de la cartelera, añade `-f force_scan=true` al comando de captura. Conserva la primera decisión. El resumen de cada ejecución incluye `checkedAt` y `lastScan` aunque no haya cambios para guardar.
5. Tras una captura, actualiza el clon limpio con `git pull --ff-only` y consulta `npm run compare`. La [guía de fase 10](docs/FASE_10.md) explica las métricas y cómo informar exclusiones. Para consultar sin capturar, basta con actualizar el clon y ejecutar el resumen.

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
