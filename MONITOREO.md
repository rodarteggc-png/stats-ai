# Seguimiento prospectivo

[Guía de fase 10 para cualquier IA](docs/FASE_10.md) · Consulta del panel actual y protocolo propuesto para el modelo competidor.

`npm run monitor` consulta datos reales y resume sin escribir. En un clon persistente, ejecutar `npm run monitor -- --apply` cada 15 minutos, con una sola ejecución simultánea. Añadir `--force` para solicitar un escaneo aunque hayan pasado menos de 150 minutos. Requiere Node 22 reciente o posterior.

El escaneo independiente toma hasta 24 horas de calendario disponible. El motor omite la memoria de Telegram, los ajustes de auditoría del turno y el despacho. Una aprobación experimental no acredita publicación ni ejecución de una apuesta. Los descartes previos a tener una cuota real solo alimentan el diagnóstico de cobertura. Los cinco vetos y parámetros del modelo siguen vigentes.

## Archivos acumulativos en data

- `shadow_health.jsonl` resume calendario, exclusiones, proveedores, disponibilidad de xG y motivos de veto. Un calendario nulo indica error y cero indica que el calendario devuelto está vacío. Las causas pueden coincidir en un mismo evento.
- `shadow_picks.jsonl` conserva la primera decisión por evento, mercado, selección y línea. `shadow_confirmations.jsonl` permite completar una lectura ausente dentro de 15 minutos, sin sustituir discrepancias.
- `shadow_prices.jsonl` registra observaciones dentro de los 90 minutos previos al inicio. La última disponible puede distar del cierre oficial.
- `shadow_results.jsonl` registra finales de ESPN. Los mercados que requieren otra liquidación quedan pendientes.

El informe compara aprobados y vetados con resultado ganado o perdido y cuota corroborada de ESPN/DraftKings. Dos lecturas del mismo proveedor no son dos casas independientes. Una línea distinta, otra casa, falta de confirmación, empate reembolsado o evento dudoso quedan fuera de la puntuación de Brier. Cero observaciones da una métrica nula. Los registros experimentales no afectan al histórico, al saldo ni a Telegram.

## Automatización

`closing-capture` tiene un intervalo nominal de 15 minutos. GitHub puede retrasarlo. Solo se importan publicaciones confirmadas si está habilitado `AUDIT_SYNC_TELEGRAM` y está configurado el secreto de Telegram. El resumen de salud, los candidatos aprobados y rechazados, las comprobaciones de precio y sus resultados quedan en archivos públicos separados del récord oficial. No representan alertas. No guardar datos privados en esos archivos.

La comparación de Brier usa exactamente los mismos registros para la probabilidad original, la calibrada y la del mercado. Menor es mejor. Requiere las dos cuotas de un mercado binario con líneas complementarias en la misma observación. No se reconstruye el lado opuesto de observaciones antiguas. Evaluar sobre jornadas futuras sin ajustar los parámetros con la muestra de evaluación. Varias selecciones de un partido pueden estar correlacionadas.

El proceso externo de xG debe conservar su tabla entre corridas incluso con cobertura insuficiente. Ahora incluye partidos terminados de la jornada anterior que coinciden en ambos equipos y hora. El umbral de publicación se calcula sobre la próxima jornada. Si esta está vacía, la cobertura queda sin definir. La ausencia de archivo actualizado en GitHub no revela el contenido del almacenamiento del proceso externo.
