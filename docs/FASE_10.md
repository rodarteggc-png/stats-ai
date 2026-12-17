# Fase 10 · Cómo comparar las predicciones A y B

Implementada el 15 de diciembre de 2026 en [9139166](https://github.com/rodarteggc-png/stats-ai/commit/9139166). La [auditoría previa](AUDITORIA_MOTOR.md) explica el cambio de EV. Lee [MONITOREO.md](../MONITOREO.md) para operar el vigilante y [AGENTS.md](../AGENTS.md) antes de modificar código.

## 1. Consulta para cualquier IA

Abre [Inteligencia](https://stats-ai-pi.vercel.app/#inteligencia), selecciona **Experimental**, limpia los filtros y busca **Comparativa A/B**. El bloque anterior, **Brier frente al mercado**, compara la probabilidad original, la calibrada y la del mercado. Usa una muestra distinta que puede incluir decisiones anteriores al ensayo.

En un clon limpio de `main` actualizado con Node 22.12 o posterior, ejecuta los siguientes comandos de lectura.

```bash
git rev-parse HEAD
git status --short
npm run monitor:status
npm run compare
```

El estado requiere GitHub CLI. El resumen funciona sin conexión y usa los mismos cálculos que la web. Comprueba [la revisión desplegada](https://stats-ai-pi.vercel.app/api/version), [el informe público](https://stats-ai-pi.vercel.app/performance.json) y [las ejecuciones de captura](https://github.com/rodarteggc-png/stats-ai/actions/workflows/closing-capture.yml). Informa si hay datos locales pendientes o diferencias de revisión. Para reproducir un corte antiguo usa un clon limpio del SHA de ese informe. Nunca ejecutes una captura para responder una consulta histórica.

Para aislar una liga deportiva, mercado, aprobación o motivo de veto, aplica los filtros a las filas antes de calcular las tres series. Por ejemplo, este bloque muestra los totales de NBA de la versión actual y después el resumen general de cada registro.

```bash
node --input-type=module <<'JS'
import {performanceData} from './scripts/performance.mjs';
import {compare,summarize} from './src/utils/performance.js';
const d=performanceData();
console.log(compare(d.shadow.filter(r=>r.sport==='nba' && r.market==='total')));
console.log('Experimental',summarize(d.shadow));
console.log('Oficial',summarize(d.official));
console.log('Acumulación xG',d.accumulation);
JS
```

## 2. Diseño fijado antes del ensayo

La especificación está en [market50-v1.json](../experiments/market50-v1.json). La ventana de **inicios de partido** comienza el 16 de diciembre de 2026 a las 00:00 UTC y excluye el 1 de febrero de 2027 desde las 00:00 UTC. Se admiten finales observados hasta el 8 de febrero de 2027 a las 00:00 UTC. La ventana, el peso del 50 % y el corte son decisiones experimentales. Sin un cálculo previo de potencia, el alcance es descriptivo.

- **A** es `platt-offered-v1`, la probabilidad calibrada del motor vigente. La selección usa EV al precio ofrecido. Para mercados binarios sin reembolso se calcula `100 × (pA × cuota − 1)`. El registro guarda `evOfferedPct` y por separado `marketEdgePp` si hay una referencia sin margen. Las líneas enteras o de cuarto de unidad en totales y hándicaps requieren otro cálculo y quedan fuera.
- **B** es `market50-v1`. [challenger.js](../src/utils/challenger.js) toma `pA = row.prob / 100`, `q = priceObservation.closingOdds`, `r = priceObservation.oppositeOdds`, `pMarket = r / (q + r)` y `pB = (pA + pMarket) / 2`. Se usa normalización proporcional sin redondeo intermedio. El campo llamado `closingOdds` aquí es la segunda lectura durante el escaneo previo al partido. Nunca se usan cotizaciones posteriores de `shadow_prices.jsonl`.
- La pregunta es si B estima mejor la probabilidad en las mismas selecciones que A. El ensayo no evalúa la capacidad de descubrir otras oportunidades. El modelo B no altera alertas, vetos, montos, apuestas ni Telegram. Si cambia la fórmula o el modelo base, crea otra versión y otra ventana. Conserva la especificación anterior junto a su evaluación.

## 3. Verificación de cada fila

1. [monitor.mjs](../scripts/monitor.mjs) toma la primera decisión por evento, mercado, línea y selección, tanto aprobada como vetada. Guarda el objeto `challenger` con la revisión y las probabilidades en la misma fila de `data/shadow_picks.jsonl`. Ante un fallo de B se conserva A. Las filas históricas sin B no se rellenan.
2. Solo valen totales y hándicaps de partido completo con media unidad. [captureClosingOdds.mjs](../scripts/captureClosingOdds.mjs) obtiene ambas líneas y precios desde el mismo mercado de ESPN/DraftKings. Deben coincidir identidad ESPN, equipos, inicio, proveedor, periodo, selección y cuota a la precisión publicada. Las líneas son iguales en totales y opuestas en hándicaps. Las dos cuotas deben ser finitas y mayores que uno. Dos lecturas de la misma casa no implican dos fuentes independientes.
3. Se exige `timestamp ≤ capturedAt ≤ predictedAt < gameDate` y hasta 15 minutos entre decisión y confirmación. Una confirmación posterior puede corroborar A. B queda en blanco si faltaba evidencia en la primera decisión.
4. En la siguiente ejecución [publicationProof.mjs](../scripts/publicationProof.mjs) consulta el paso de GitHub que hizo el push anterior. Comprueba rama, flujo, ejecución, intento, trabajo y SHA. `data/shadow_publications.jsonl` guarda la hora de fin de ese paso. Para cubrir la precisión del reloj se usa el último milisegundo del segundo informado. Sin comprobante o con publicación tardía se excluye el par. Si el flujo no volvió a ejecutarse revisa `npm run monitor:status`.
5. [performance.mjs](../scripts/performance.mjs) recalcula la predicción con su evidencia inicial y exige un final único de ESPN en `shadow_results.jsonl`, por selección y evento, observado después del inicio. Liquida otra vez con el marcador. Excluye contradicciones, duplicados, datos incompletos, versiones ajenas, reembolsos y registros fuera del corte.

## 4. Interpretación y entrega

[performance.js](../src/utils/performance.js) calcula en cada selección `(p − y)²` con `y=1` para un acierto y `y=0` para un fallo. A, B y mercado usan exactamente las mismas filas. Brier menor indica menor error. Una brecha de calibración positiva indica que la probabilidad superó la frecuencia observada.

Informa siempre la revisión, ventana, fecha del escaneo y enlace al panel. Incluye candidatos, pronósticos B, abstenciones, motivos de exclusión, pendientes con publicación verificada, pares evaluados, cobertura y partidos distintos. `missingPublication` cuenta por separado los comprobantes que faltan. Con cero pares indica **sin evidencia comparativa**. Reporta las métricas ausentes como nulas.

Entrega Brier A, B y mercado, brechas y Δ igual a Brier B menos Brier A. Un Δ negativo favorece a B en esa muestra. Desde dos eventos el intervalo descriptivo remuestrea partidos completos con reemplazo 10 000 veces, con xorshift32, semilla 20261215 y percentiles 2,5 y 97,5. Con un solo partido no hay intervalo. Las selecciones del mismo partido permanecen juntas. Puede existir dependencia adicional entre jornadas.

No declares un ganador por los filtros ni por un periodo parcial. Al corte, documenta cobertura y sesgos. Si el intervalo incluye cero el resultado es inconcluso. Una mejora aparente requiere otra ventana futura con potencia justificada. El ROI y el CLV oficiales se consultan aparte. No promociones automáticamente B ni aumentes exposición.

## 5. Validación de cambios

```bash
npm ci
npm test
npm run verify:real
npm run monitor -- --force
npm run build
npm run preview
```

El monitor sin `--apply` consulta proveedores y no persiste. La compilación regenera `public/performance.json`. Revisa `/#inteligencia` en móvil y escritorio, filtros, muestras vacías y consistencia con `npm run compare`. Los ejemplos de pruebas aisladas nunca se exportan a los datos del ensayo. Comprueba con `git diff` que el histórico oficial sigue intacto.

## 6. Calidad de datos · 10.1 a 10.4

En [Inteligencia](https://stats-ai-pi.vercel.app/#inteligencia) abre **Experimental → Calidad de datos**. El bloque es global. Para reproducir la misma revisión, usa un clon actualizado de `main` y ejecuta en la raíz

```bash
git rev-parse HEAD
npm run quality
npm run compare
```

Los dos informes leen los archivos locales. Para consultar la copia publicada usa `public/performance.json`, claves `quality`, `health`, `accumulation` y `shadow`. Comprueba la revisión en [/api/version](https://stats-ai-pi.vercel.app/api/version). El corte `quality.asOf` es la observación persistida más reciente entre el escaneo, las decisiones, las confirmaciones, los cierres y los resultados. No representa la hora de la consulta.

### 10.1. Comprobar el precio

- Une `shadow_picks.jsonl` por `id` con los demás registros por `pickId`. Conserva la primera observación. Solo si está ausente, consulta la primera fila de `shadow_confirmations.jsonl`. Esta confirmación tardía nunca genera B.
- Para las nuevas decisiones principales de ESPN se guarda `espnPrice` con mercado, lado, línea y momio americano. En la segunda lectura exige `closingAmerican` idéntico, mismo período, lado, línea, evento y proveedor. Para B comprueba también `oppositeAmerican` y la línea contraria. Las dos lecturas proceden de la misma casa. Se calcula con el decimal completo del momio y se redondea para mostrarlo.
- La decisión de cada candidato queda fijada antes de consultar las cuotas de confirmación del lote. Si se comparte un calendario, todas sus lecturas conservan la hora de recepción. La edad se mide desde la descarga local, no desde un cambio de precio en la casa.
- Las filas antiguas conservan la prueba decimal original. `legacyVerified` y `exact` separan ambas precisiones. Una diferencia de 0.005 con la misma línea puede deberse a dos redondeos. `possibleDoubleRound` es un diagnóstico y la fila sigue excluida. Nunca infieras el momio antiguo desde un decimal o una lectura posterior.

### 10.2. Identificar el evento

Contrasta liga, evento ESPN y dos IDs de equipo distintos en orden local y visitante. MLB usa IDs ESPN separados de los nativos. Solo para NCAAF se puede omitir el prefijo de clasificación como `#13` si coinciden los identificadores. Una fila histórica sin IDs en la segunda lectura sigue exigiendo el texto exacto. `rankLabel` conserva esa discrepancia. Un cambio de ranking por sí solo tampoco abre otra decisión.

### 10.3. Conciliar un inicio modificado

Solo el monitor experimental puede conciliar un desfase de hasta 30 minutos, en ambos sentidos. Exige un final completado, único, marcador válido, identidad verificada y cuota corroborada. La decisión, la evidencia, la confirmación y la predicción registrada deben preceder al inicio más temprano. Ante datos incompatibles se mantiene pendiente. El monitor añade a `shadow_results.jsonl` los campos `scheduledKickoff` y `observedKickoff`, equipos, liga y estado. La vista comprueba la liquidación con el marcador. Los resultados conciliados cuentan en el diagnóstico experimental y quedan fuera de los pares de `market50-v1` con motivo `reconciledKickoff`. No alteran alertas, predicciones ni el libro oficial.

### 10.4. Leer la cobertura

| Campo en `quality` | Interpretación |
| --- | --- |
| `started`, `startedEvents`, `upcoming` | Selecciones con inicio alcanzado, sus partidos únicos y selecciones futuras. |
| `finals`, `evaluated`, `reconciled` | Resultados registrados válidos, aciertos o fallos con precio corroborado y decisiones con horario conciliado. |
| `closingObserved`, `lineMoved`, `comparableClv` | Selecciones iniciadas con última observación en los 90 minutos previos, línea cambiada y CLV comparable. Cada selección cuenta una vez. Un cambio de línea impide comparar el precio. |
| `sources` | Cobertura por fuente, casa y deporte entre las decisiones. Edad al decidir y demora de confirmación en segundos con tamaño de muestra, mediana y percentil 95. |
| `contextRequests` | Peticiones, respuestas, fallos y duración máxima en ms del último escaneo completo instrumentado. Para cuotas y finales se cuentan respuestas HTTP correctas. En calendario de equipos y estadísticas se exige además JSON legible. Una respuesta puede carecer del dato buscado. `null` indica que faltaba la medición. |
| `missingSchedules`, `missingBoards`, `xg` | Calendarios fallidos, tableros parciales de fútbol e historial de goles esperados. Córners sin xG se cuentan aparte. |

En cada ejecución de **closing-capture**, consulta también `requests` en el resumen del monitor para los intentos de cuotas y resultados. Una fuente ausente de la tabla de decisiones puede carecer de candidatos. Para investigar, cruza `health.coverage`, `health.reasons` y `health.scheduleWarnings`. Sin eventos, informa muestra vacía. Sin precio o marcador observado, deja el campo pendiente y no reconstruyas.

Para verificar cambios ejecuta `npm test`, `npm run verify:real` y `npm run build`. La verificación externa comprueba, entre otros casos, las dos decisiones originales de Minnesota contra Lakers (evento ESPN 401910129). Si una fuente falla, revisa el error y repite la comprobación con datos reales. No sustituyas una respuesta ausente por un valor de prueba.
