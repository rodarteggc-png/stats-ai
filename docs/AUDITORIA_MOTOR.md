# Prioridades del motor antes del ensayo A/B

Corte del 15 de diciembre de 2026 a las 21:31 UTC. Revisión de datos [d195749](https://github.com/rodarteggc-png/stats-ai/commit/d195749). [Captura verificada](https://github.com/rodarteggc-png/stats-ai/actions/runs/49652287155). El análisis es prospectivo. Los partidos todavía no habían comenzado.

> Este documento conserva el diagnóstico anterior a la [fase 10](FASE_10.md). Desde `9139166` se usa la cuota ofrecida, se acumula xG por separado y se registra el competidor en las decisiones nuevas. Consulta el [protocolo vigente del vigilante](../MONITOREO.md).

## 1. Separar precisión del modelo y valor económico

En `scripts/alertEngine.js`, el cálculo de `evPct` para ESPN y la clasificación de confianza usan la cuota teórica sin margen cuando está disponible. El filtro `MIN_EV_PCT` usa ese número. Una valoración favorable frente al mercado puede coexistir con una expectativa negativa al precio realmente disponible.

De diez observaciones corroboradas, nueve son totales o hándicaps de media unidad. Siete de las nueve alcanzan 2 % con la referencia teórica. Solo tres lo alcanzan con el precio observado. De las cuatro que cambian de categoría, tres tienen expectativa negativa al precio observado y una queda en +1,33 %. Otros filtros descartaron las cuatro. Se trata de un riesgo del filtro, sin evidencia de pérdida realizada.

| Evento ESPN y mercado | EV teórico registrado | EV al precio observado | Decisión experimental |
| --- | ---: | ---: | --- |
| 401874404 local −12,5 | +2,17 % | −2,48 % | Descartado |
| 401910115 visitante −4,5 | +2,51 % | −2,20 % | Descartado |
| 401910115 más de 224,5 | +3,02 % | −1,57 % | Descartado |
| 401910115 más de 223,5 | +6,05 % | +1,33 % | Descartado |
| 401910116 menos de 234,5 | +8,19 % | +3,22 % | Aprobado |

La única aprobación tiene probabilidad estimada de 55,2 % y cuota 1,87. El equilibrio es 53,48 %. El umbral del 2 % requiere 54,55 %, apenas 0,65 puntos por debajo de la predicción. Una sobreestimación de dos puntos llevaría la expectativa a −0,52 %. Es una prueba de sensibilidad, no una corrección observada.

**Cambio a evaluar en paralelo.** Guardar por separado `evOfferedPct` sobre el precio ofrecido y `marketEdgePp` frente a la probabilidad sin margen. Reservar el primero para evaluar valor económico y el segundo para estudiar discrepancias. Con reembolsos posibles usar probabilidades de ganar, perder y devolver, o abstenerse. Conservar el precio, casa, hora y línea de cada lado. Si solo hay un precio, el margen real es desconocido. Revalidar el precio antes del despacho. No ajustar el umbral a estos nueve casos.

### Reproducir en un clon limpio con Node 22.12 o posterior

Desde la raíz, usar la revisión indicada para el corte original o el último commit para actualizar el diagnóstico. El bloque solo consulta registros existentes. Verifica la correspondencia de las filas que el generador procesa en el mismo orden.

```bash
git rev-parse HEAD
node --input-type=module <<'JS'
import {readJsonLines} from './scripts/ledgerReport.mjs';
import {performanceData} from './scripts/performance.mjs';
import {expectedValuePct} from './src/utils/marketMath.js';
const {shadow}=performanceData();
const raw=readJsonLines('data/shadow_picks.jsonl');
if(raw.length!==shadow.length) throw Error('Conteo incompatible');
const sample=[];
for(const [i,r] of raw.entries()){
  const s=shadow[i];
  if(s.game!==r.game || s.pick!==r.pick || s.start!==r.gameDate || s.odds!==r.placedOdds) throw Error('Orden incompatible');
  if(!s.priceVerified || !r.evNoVig || !Number.isFinite(r.evPct) ||
     !['total','spread'].includes(r.market) || Math.abs(r.line%1)!==0.5 ||
     /\b(f5|innings|1h|1q|primer tiempo|primera mitad)\b/i.test(r.pick+' '+r.type)) continue;
  const offered=expectedValuePct(r.prob,r.placedOdds);
  if(Number.isFinite(offered)) sample.push({event:s.event,pick:r.pick,decision:r.decision,reference:r.evPct,offered});
}
console.table(sample.map(x=>({...x,offered:x.offered.toFixed(2)})));
const changed=sample.filter(x=>x.reference>=2 && x.offered<2);
console.log({rows:sample.length,events:new Set(sample.map(x=>x.event)).size,
  reference:sample.filter(x=>x.reference>=2).length,offered:sample.filter(x=>x.offered>=2).length,
  changed:changed.length,negative:changed.filter(x=>x.offered<0).length});
JS
```

## 2. Garantizar continuidad y cobertura

1. **Captura.** El flujo figuraba activo con intervalo de 15 minutos. Las cuatro ejecuciones registradas usaron `workflow_dispatch`. El responsable confirmó que la IA de vigilancia inicia capturas. El tipo de evento por sí solo no distingue al iniciador. Comprobar con `gh run list -w closing-capture.yml --event schedule`. Registrar un latido por ejecución incluso sin cambios. Detectar dos intervalos perdidos desde un servicio independiente. Verificar al menos un ciclo completo de precio previo, última cotización y resultado. Un escaneo de candidatos cada 150 minutos y la captura de cierres son tareas distintas.
2. **Telegram.** El registro de la ejecución indica que solo se procesaron archivos locales. Comprobar la variable de Actions `AUDIT_SYNC_TELEGRAM` y la disponibilidad del secreto en el entorno autorizado. Verificar la importación de una publicación real sin duplicados. No enviar alertas de prueba ni imprimir credenciales.
3. **Fútbol.** Cero de 17 encuentros próximos aptos. La tabla publicada de xG está vacía y vencida. Revisar la persistencia del proceso externo entre días, los IDs y la cobertura por liga. Comprobar tres observaciones válidas por equipo y lote vigente. El motivo de descanso puede aparecer porque el escaneo omite consultar el calendario cuando falta xG. Evitar contar ambas razones como fallas independientes.
4. **Proveedores.** Dos lecturas de ESPN/DraftKings corroboran un precio de la misma casa. Incorporar otra fuente autorizada para contraste por evento, mercado, periodo, selección, línea y hora. Distinguir variación normal entre casas de un error de identidad. Medir cobertura, antigüedad y fallos por proveedor antes de atribuirle ventaja.

## 3. Evitar conclusiones falsas

- Diez observaciones corresponden a tres partidos. Cuatro son líneas nuevas de candidatos ya vistos. Mantener todas para auditoría, definir de antemano qué observación cuenta por decisión y agrupar la incertidumbre por evento. No escoger la mejor línea después del partido.
- El monitor registra candidatos que superan la construcción inicial. Los eventos sin candidato no permiten estimar el efecto de todos los filtros. Documentar el recorrido desde calendario hasta despacho y guardar las causas de exclusión por etapa.
- Las simulaciones usan aleatoriedad. Versionar entradas, semilla y motor para repetir una decisión, medir variación entre semillas y comprobar si cambia la clasificación cerca del umbral.
- Implementar [fase 10](FASE_10.md) con ventana futura fija, mercado sin margen y los mismos pares para A y B. Comparar por separado la calidad de probabilidad y la política de selección. Para la primera usar Brier y calibración. Para la segunda, cobertura, CLV comparable, ROI con montos documentados y caída máxima. No interpretar una subida en aciertos como rentabilidad demostrada.
- Antes de aumentar exposición, medir concentración por partido, equipo y mercado correlacionado. Mantener los límites actuales durante el ensayo. Las fases de aprendizaje y especialización requieren validación temporal independiente.
