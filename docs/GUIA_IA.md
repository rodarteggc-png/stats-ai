# Consultar Stats AI desde otro chat

Con acceso web, pega esta instrucción en el chat.

> Lee https://stats-ai-pi.vercel.app/llms.txt y https://stats-ai-pi.vercel.app/api/ia antes de responder. Busca mi encuentro en el catálogo, verifica los datos en su URL y explica primero la objeción principal. Separa los vetos, la estimación al corte y el precio actual. Compara las tres variantes sobre la misma muestra. Para parlays revisa el riesgo compartido y descarta selecciones suspendidas. Si faltan datos, dime cuáles y abstente.

Si el chat no puede abrir enlaces, entra en [Análisis](https://stats-ai-pi.vercel.app/#analisis) y pulsa **Copiar informe para otra IA**. Pega ese contenido y la pregunta. En Telegram, `/parlay ia` devuelve los enlaces públicos. Ningún asistente recibe automáticamente tus conversaciones.

## Protocolo de lectura

1. Comprueba UTC y convierte la fecha solicitada a Ciudad de México. Abre [el resumen](https://stats-ai-pi.vercel.app/api/ia) y [la versión](https://stats-ai-pi.vercel.app/api/version). Compara `guide.revision` con `commit`. Si difieren, vuelve a cargar los datos. Si `state` difiere de `current`, utiliza el resumen solo como historial.
2. En [el catálogo](https://stats-ai-pi.vercel.app/api/analysis) especifica `sport` y `date` con fecha AAAA-MM-DD. Elige una fila por local, visitante e inicio y abre su `url`. No supongas un partido cuando hay varias coincidencias. En cada consulta vuelve a comprobar hora y fuentes. Las instrucciones completas están en [Análisis por partido](ANALISIS_IA.md).
3. Explica la objeción principal, el veto y lo que falta. Para NBA aplica siempre los [controles de disponibilidad](AUDITORIA_FASE_29.md). `verified_event` solo confirma el partido. Una discrepancia, parte pendiente, dato vencido o falta de quintetos en los últimos 30 minutos impide presentar la selección como vigente.
4. Contrasta el mercado, período, lado, línea, casa y hora. Una cuota observada en otro corte no demuestra el precio actual. Informa el posible escenario de fallo. Distingue los resultados del laboratorio de los del usuario.
5. Para combinadas consulta [el tablero](https://stats-ai-pi.vercel.app/api/parlays) y la [guía de parlays](PARLAY_AI.md). Descarta cualquier boleto suspendido, retirado, iniciado o con selecciones vetadas. Sin precio conjunto observado no calcules rentabilidad.

## Fases 30, 31 y 35 · Qué modelos comparar

`segments` identifica deporte, mercado y ventana. En el informe individual consulta `preV1[].comparison`. Los modelos conservan los identificadores de `paired-v1`. A es el modelo base, B la defensa cuando existe, C el mercado sin margen, D la mezcla estimada con resultados anteriores y E el filtro de consistencia. Los cambios de presentación no modifican la predicción histórica.

- `all` evalúa A y C sobre pares con publicación anterior al inicio, identidad y resultado verificados. `preferred70` describe el lado favorito según el modelo cuando su probabilidad era al menos 70 %. `disagreements` excluye empates. `availability.unmeasured` significa que falta el control en ese corte.
- `paired` evalúa A, C y D en los mismos partidos donde D quedó registrada. Un Brier menor indica menor error. `marketCopies` cuenta mezclas iguales a C redondeando a seis decimales. `distinct` cuenta estimaciones distintas tanto de A como de C. No cuentes una copia como voto adicional.
- `comparisons` muestra la diferencia respecto al mercado y lo que ocurre al retirar cada fecha completa. `no_pairs` indica ausencia de pares. `collecting` señala menos de 30 partidos o cinco fechas. `no_distinct_blend` indica que la mezcla no se apartó de sus referencias. `review_only` permite revisar resultados. Estos criterios de seguimiento no autorizan cambiar el modelo ni garantizan relevancia estadística.
- `weekly` cubre las siete fechas completas de CDMX anteriores al corte del informe. Solo incluye resultados conocidos al corte. Una fecha puede quedar sin observaciones y los cierres tardíos pueden cambiar la muestra. No promedies las ventanas como eventos independientes.
- Sin segmento comparable para fútbol, MLB u otros mercados, conserva el análisis disponible y declara esa limitación. Una ausencia de pares no implica cero aciertos.

## Fases 32 a 34 · Concentración, privacidad y resultados

`portfolio[fecha]` enumera partidos compartidos y boletos afectados. `diverse` evita repetir equipos y eventos. Hasta 18 boletos por grupo se maximiza el número de combinaciones sin cruces, desempatando por menor número total de selecciones y luego por ID. Para grupos mayores se mantiene la selección por menor número de conflictos. No hay una mejora de acierto implícita. Usa `audit.impact` para describir el cambio al retirar una selección.

El resumen de parlays diferencia cada boleto de las selecciones únicas. `byMarket` usa la primera observación publicada por selección, con línea, lado, periodo y participantes idénticos. Los resultados contradictorios quedan fuera. `sharedLosses` cuenta boletos afectados por el mismo partido y `missedOne` cuenta boletos que fallaron por una selección. Un resultado no establece la causa del fallo.

En **Parlays → Revisar mi combinación** o en un boleto vigente, escribe la casa y la cuota total observada. Solo **Guardar cuota y boleto** crea una copia en este navegador. Puedes eliminarla o copiarla desde **Mis boletos**. Los precios son declaraciones privadas sin verificar. El navegador descarga los resultados públicos de `/api/ia?grades=1` sin enviar la combinación. Si falta un resultado exacto, el boleto sigue pendiente. Un dato local no acredita ejecución, hora independiente, ganancia ni ROI. Revisa el contenido antes de compartirlo.

## Fase 36 · Operación y límites

El resumen se actualiza en el proceso existente de generación de `performance.json`. No requiere una IA periódica. `coverage` corresponde a la jornada anterior al corte. Una ventana sin captura puede tener una causa desconocida. Una tarea completada en GitHub no prueba por sí misma la cobertura.

Ejecuta `npm run verify:ia` para contrastar la integración con fuentes reales y `npm run verify:ia -- --live` para comprobar las rutas públicas, la revisión publicada y los boletos vigentes. Complementa con `npm test`, `npm run verify:real`, `npm run verify:lab`, `npm run verify:nba` y `npm run audit:29`.

En un entorno que ya tenga las variables de despliegue, `npm run verify:ia -- --check-env` revisa únicamente si están presentes los secretos del reloj y del webhook. No muestra los valores. No demuestra que las credenciales estén configuradas en otro entorno. Antes de exigir autenticación estricta en las rutas heredadas de escaneo y auditoría, verifica la integración del portal y el reloj. Esta guía y los controles públicos son de solo lectura.
