# Fase 10 · Guía reproducible para comparar modelos

[Auditoría de precios, cobertura y prioridades de validación](AUDITORIA_MOTOR.md)

**Estado al redactar la guía, con base en `61488fa`**

La fase 9 está operativa. La fase 10 es un diseño pendiente de implementación. Antes de trabajar, lee [AGENTS.md](../AGENTS.md) y [MONITOREO.md](../MONITOREO.md). Comprueba el estado de la rama y los archivos reales. Si solo te piden consultar resultados, realiza únicamente la sección 1. Para implementar, sigue las secciones 2 a 6 y actualiza este estado con el commit y la fecha de activación.

## 1. Consultar sin modificar datos

1. Abre [Inteligencia](https://stats-ai-pi.vercel.app/#inteligencia) y selecciona **Experimental**. Limpia los filtros. Revisa las cuotas corroboradas, pendientes y evaluadas. Los aprobados y descartados son decisiones del mismo motor. El registro oficial se audita aparte.
2. En **Brier frente al mercado**, «Original» es la probabilidad previa a calibración y «Calibrado» es la probabilidad del modelo actual. «Mercado sin margen» usa las dos cuotas del mismo mercado. Ninguna de esas tres columnas representa todavía al competidor.
3. Para reproducir el corte desde un clon actualizado, usa Node 22.12 o posterior, desde la raíz del repositorio. Guarda el SHA junto al informe. El siguiente bloque solo lee archivos locales.

```bash
git rev-parse HEAD
git status --short
node --input-type=module <<'JS'
import {performanceData} from './scripts/performance.mjs';
import {summarize} from './src/utils/performance.js';
const data = performanceData();
console.log('Último escaneo UTC', data.health?.observedAt ?? null);
for (const group of ['shadow','official']) {
  const rows = data[group];
  console.log(group, summarize(rows));
  console.table(Object.entries(Object.groupBy(rows,r=>r.reason ?? 'evaluado'))
    .map(([motivo,items])=>({motivo,registros:items.length})));
}
JS
```

Si hay cambios locales en los datos, indícalo. Para reproducir una revisión concreta, usa una copia limpia de ese SHA. Contrasta [el informe publicado](https://stats-ai-pi.vercel.app/performance.json) con [la versión desplegada](https://stats-ai-pi.vercel.app/api/version) y [las ejecuciones de captura](https://github.com/rodarteggc-png/stats-ai/actions/workflows/closing-capture.yml). No uses `--apply` para consultar. Una cuota confirmada no es un resultado. Con cero pares informa **sin evidencia comparativa**.

## 2. Ubicación y alcance propuestos

| Pieza | Dónde trabajar | Responsabilidad |
| --- | --- | --- |
| Especificación | Crear `experiments/market50-v1.json` | Fijar versión de A, versión de B, fórmula, mercados, fechas UTC y regla de decisión antes de observar los resultados |
| Modelo B | Crear `src/utils/challenger.js` | Función pura que recibe la observación previa y devuelve una probabilidad o un motivo de abstención |
| Captura | Extender `scripts/monitor.mjs` | Ejecutar B cuando se registra por primera vez la decisión A, antes de `entries.push(row)` |
| Persistencia | Extender solo las filas nuevas de `data/shadow_picks.jsonl` | Guardar A y B juntos bajo el mismo identificador y en la misma escritura |
| Evaluación | Extender `scripts/performance.mjs` y `src/utils/performance.js` | Validar evidencias, unir resultados y generar métricas pareadas. Reutilizar esas funciones para el resumen de consola |
| Consulta | Extender `src/Performance.jsx` | Añadir **Inteligencia → Experimental → Comparativa A/B**, debajo del Brier actual |
| Automatización | Revisar `.github/workflows/closing-capture.yml` | Usar la captura existente y regenerar `public/performance.json` cuando cambien los registros |

Mantén el modo silencioso. No modifiques el motor oficial, sus cinco vetos, los envíos, las apuestas ni `data/pick_ledger.jsonl`. La muestra experimental se publica en GitHub. Solo admite información deportiva pública. No vuelques variables de entorno ni respuestas completas de proveedores.

## 3. Primer experimento propuesto

**Hipótesis:** combinar a partes iguales el modelo calibrado y el mercado podría reducir el exceso de confianza. El peso del 50 % es una decisión experimental fija, no un valor aprendido. El objetivo es comparar probabilidades sobre las mismas selecciones del motor actual. Este ensayo no mide la capacidad de B para descubrir oportunidades nuevas.

1. Congela la especificación antes del primer partido. Define por adelantado la ventana de inclusión por hora de inicio, el corte de resultados, la muestra mínima de partidos independientes justificada con un análisis de potencia y las exclusiones. Si falta esa justificación, limita el informe a resultados descriptivos. Un cambio de fórmula o de modelo base inicia otra versión.
2. Incluye aprobados y vetados con evidencia válida. Empieza con totales y hándicaps de partido completo de media unidad, sin posibilidad de reembolso por igualdad. Exige coincidencia de evento, inicio, equipos, periodo, mercado, selección, línea y casa. Usa solo la primera decisión. Excluye duplicados ambiguos.
3. Para la versión inicial exige que la segunda lectura de ESPN/DraftKings en el escaneo confirme la cuota de entrada según `evidenceExclusion`. Exige además que la otra cuota corresponda al lado complementario de esa misma observación. En totales la línea es igual y en hándicaps tiene signo contrario. Guarda ambas líneas explícitamente desde `scripts/captureClosingOdds.mjs`. Ambas cuotas decimales deben ser finitas y mayores que uno. Si hay discrepancia o faltan datos, conserva el motivo y deja B en `null`. Una confirmación posterior puede validar A, pero no crear B retroactivamente.
4. Usa probabilidades entre cero y uno, sin redondear durante el cálculo. Si `pA = row.prob / 100`, `q = priceObservation.closingOdds` y `r = priceObservation.oppositeOdds`, calcula `pMercado = (1/q) / (1/q + 1/r)` y `pB = (pA + pMercado) / 2`. Aquí el campo llamado `closingOdds` pertenece a la lectura de confirmación previa. Nunca uses `shadow_prices.jsonl`, el resultado final ni una estimación del margen como entrada.
5. Añade el objeto `challenger` con `experimentId`, `baselineVersion`, `revision`, `predictedAt`, `period`, `pA`, `pMarket`, `pB` y `reason`. Conserva en la fila la evidencia original y sus marcas UTC. Exige `timestamp <= capturedAt <= predictedAt < gameDate` y como máximo 15 minutos entre decisión y confirmación. La revisión debe identificarse mediante el SHA real. Guarda el primer registro una sola vez. Si el fallo de B ocurre durante la captura, conserva A e informa del fallo.
6. Verifica que la publicación del par ocurrió antes del inicio con el registro temporal de la ejecución de GitHub. Si falta esa prueba, sepáralo de la evaluación confirmatoria. Nunca completes filas anteriores al experimento.

## 4. Comparar después del partido

- Une por `pickId` y verifica además el identificador ESPN. Exige un único final oficial, marcador válido, liquidación del mercado correcto y observación posterior al inicio. Usa `shadow_results.jsonl` y la misma validación que el panel. Duplicados, contradicciones, pendientes, anulaciones y reembolsos quedan fuera. Conserva sus conteos.
- Para un acierto usa `y=1` y para un fallo `y=0`. Calcula en cada fila `errorX=(pX-y)^2` para A, B y mercado. Calcula las tres medias **sobre los mismos pares**. Informa `Δ = Brier B − Brier A`. Un valor negativo favorece a B. Si no hay pares, las métricas son `null`.
- Muestra también el número de partidos distintos, cobertura sobre candidatos iniciales, motivos de exclusión y brecha de calibración. Permite filtrar por versión, deporte, mercado, aprobación y veto. Nunca unas versiones para declarar un ganador. El CLV y el ROI del registro oficial no son rentabilidad de B.
- Para cuantificar incertidumbre agrupa las filas por evento. Remuestrea tantos eventos con reemplazo como partidos distintos, incluyendo todas sus filas, y recalcula Δ. Usa 10 000 repeticiones, fija y registra el generador y semilla en la especificación y presenta los percentiles 2,5 y 97,5. No calcules un intervalo con un solo partido. Si los partidos presentan dependencia temporal, define bloques por jornada antes del ensayo.
- Al corte prefijado, si falta muestra, hay sesgo de cobertura sin resolver o el intervalo incluye cero, informa **inconcluso**. Si todo el intervalo es negativo, B es candidato a validación en otra ventana futura. Si es positivo, A tuvo menor error. Los filtros exploratorios no justifican cambiar el modelo. Nunca promociones B automáticamente.

## 5. Pruebas de aceptación

Crea `scripts/challenger.test.mjs` e inclúyelo en `npm test` y en el flujo de integridad. Prueba conversiones de porcentaje, signos de líneas, cuota ausente, precio cambiado, instante igual al inicio, fallo aislado de B, doble ejecución, confirmación tardía, resultado de otro evento, datos antiguos sin B, reembolso, versiones mezcladas y varias selecciones del mismo partido. Verifica que el filtro afecta por igual a las tres series y que un empate de Brier da Δ cero. Usa datos sintéticos solo dentro de pruebas aisladas.

```bash
npm ci
npm test
npm run verify:real
npm run monitor -- --force
npm run build
npm run preview
```

El monitor sin `--apply` consulta proveedores y no persiste. La compilación regenera `public/performance.json`. Abre la URL de vista previa con `/#inteligencia`. Comprueba en móvil y escritorio los filtros, muestras vacías y coherencia con el informe local. Revisa `git diff` y que no se haya modificado el histórico. Si una fuente falla, documenta la consulta pendiente. No sustituyas la evidencia.

## 6. Entrega obligatoria de la IA

Indica estado de implementación, revisión evaluada, versión del experimento, ventana UTC, fecha del último escaneo y enlace al panel. Entrega candidatos iniciales, abstenciones por motivo, pendientes, pares, partidos distintos, Brier A/B/mercado, Δ e intervalo cuando proceda. Distingue pruebas locales, validación real, publicación y despliegue. Si no hay datos suficientes, explica qué falta y conserva el modelo oficial.
