# Cómo pedir y verificar un pronóstico de Stats AI

Abre [Análisis IA](https://stats-ai-pi.vercel.app/#analisis), elige deporte, fecha y partido. Pulsa **Actualizar** antes de consultar. **Copiar informe para otra IA** copia los datos y las instrucciones al portapapeles. Pégalos en el chat que quieras usar. Si el navegador deniega el permiso, abre «Informe completo y fuentes» y copia el texto. No se manda nada al chat automáticamente.

## Texto para un chat con acceso web

> Consulta https://stats-ai-pi.vercel.app/api/analysis y sigue https://github.com/rodarteggc-png/stats-ai/blob/main/docs/ANALISIS_IA.md para analizar [local] contra [visitante], [deporte], [fecha CDMX]. Abre el enlace del partido, confirma su identidad y fecha de actualización. Explica tanto el argumento favorable como el escenario de fallo, los vetos, el mercado sin margen y el tamaño de muestra. Usa el bloque experimental `context` si está disponible. Explica qué dato contradice tu lectura y qué la invalidaría. Separa el corte del modelo de los datos consultados ahora. Si no puedes leer el informe, pídeme que lo pegue. Nunca inventes datos ni conviertas un veto en recomendación.

## Consulta de solo lectura para cualquier IA

1. Obtén la hora real. Convierte hoy y mañana en fechas de Ciudad de México. Usa [el catálogo](https://stats-ai-pi.vercel.app/api/analysis) y comprueba [la revisión](https://stats-ai-pi.vercel.app/api/version). Una consulta sin filtros devuelve próximos partidos registrados. Para consultar por liga y día, usa `GET /api/analysis?sport=nba&date=AAAA-MM-DD`. Acepta `football` (fútbol), `nba`, `nfl`, `ncaaf` y `mlb`, desde hoy hasta ocho días después. En ligas estadounidenses selecciona deporte y fecha de hoy o mañana para incluir encuentros de ESPN aún sin modelo.
2. También puedes añadir `&team=nombre` codificado para URL. `ambiguous` exige elegir entre partidos. `no_coverage` indica que faltan datos. Sigue la propiedad `url` de la fila correcta o usa `?event=ID&sport=DEPORTE&date=AAAA-MM-DD`. No intercambies identificadores ESPN, Bzzoiro o MLB. Confirma liga, rivales, localía y hora exacta antes de comparar.
3. Exige `version=analysis-v1`, `status=verified_event` y un inicio futuro. Este estado solo confirma el evento. Ante conflicto, vencimiento, error o falta de cobertura, responde que no hay verificación suficiente. Solicita de nuevo la consulta si el informe tiene cinco minutos o más. Comprueba además `live.at` y `current.at` de cada mercado. Su vigencia es inferior a 15 minutos y baja a menos de 5 en la última media hora. La caché pública puede durar 30 segundos.
4. Respeta `decisions[].decision`, `veto` y `conclusion` mercado por mercado. Un veto de totales no decide un hándicap. Un pronóstico aprobado en el experimento sigue siendo experimental. `preV1` y `pilot` son referencias distintas del motor. No son votos adicionales. Si faltan decisiones, ofrece contexto sin aprobar una selección. No extrapoles precios, resultados ni probabilidades a líneas distintas.

## Respuesta esperada en ocho apartados

1. **Partido y corte.** Local, visitante, competición, sede neutral si se conoce, fecha CDMX, `scanAt`, `modelAt`, `live.at` y `checkedAt`. Un escaneo general de más de tres horas lleva aviso. Consultar la API actualiza el contexto disponible, no vuelve a entrenar ni recalcula la predicción.
2. **Rendimiento.** Usa `recent` y `live.teams[].form` en orden local/visitante. Indica cuántos partidos hay, rivales, puntos o goles anotados y recibidos, descanso entre inicios y diferencias de sede. El último juego listado puede no ser el último jugado. Distingue estas observaciones de `atCapture`. En fútbol reporta xG a favor y en contra y su muestra. En NBA revisa ritmo y ratings. En NFL y NCAAF compara yardas por jugada, pérdidas y defensa. En MLB identifica abridores, OPS y WHIP disponibles.
3. **Disponibilidad.** Cita jugador, estado y fecha de cada reporte relevante. No infieras una ausencia por la cantidad de reportes ni una alineación confirmada por la rotación anterior. Ausencia de reporte, sanciones, cambios de abridor y alineaciones sin verificar quedan pendientes.
4. **Mercado.** Expón `original`, `current` y `otherBooks` con sus horas. `line_changed` invalida la comparación. `price_changed` invalida la valoración inicial a ese precio. `unverified` exige abstención. Los movimientos de precio se comparan dentro de la misma casa y línea. `otherLines` no se promedia. La probabilidad sin margen normaliza los inversos de cuotas completas, incluido el empate en 1X2. Líneas enteras con posible devolución quedan sin comparación binaria. Una sola referencia no es consenso entre casas.
5. **Modelo.** Indica lado, período, línea, probabilidad y método. Multiplica las probabilidades de 0 a 1 por 100 para mostrarlas. `pilot.probabilities` sigue el orden local, empate, visitante. En fútbol se usa Poisson de xG a 90 minutos. Para NFL y NCAAF el modelo de hándicap mide cubrir la línea. Nunca lo presentes como probabilidad de victoria.
6. **Objeciones.** Explica `support`, `against`, `failure`, `missing` y discrepancias con el modelo defensivo si existe. Separa hechos del razonamiento. No atribuyas una variación a una lesión sin evidencia. Si falta respaldo, dilo.
7. **Histórico.** `original.qualityAtCapture` mide comprobaciones del registro original. Un 100/100 no significa 100 % de acierto ni vigencia actual. `history` compara decisiones resueltas del mismo deporte, mercado y estado de aprobación, excluyendo este evento. Informa selecciones y partidos únicos. El Brier de modelo y mercado se compara solo sobre los mismos pares. Un valor menor indica menos error. `preV1[].history` separa ventanas de captura y usa publicaciones verificadas. No mezcles muestras. `historicalConfidence=null` indica que no hay una confianza estadística calibrada para este partido.
8. **Conclusión.** Explica en una frase por mercado si está vetado, es insuficiente o cuenta con respaldo experimental. Indica qué dato falta o qué cambio obligaría a revisar. Nada de importes, garantías de acierto ni supuesta rentabilidad.

Para combinaciones consulta [el protocolo de parlays](PARLAY_AI.md). El informe individual no acredita una cuota conjunta.

## Fase 14 · Contexto para los ocho apartados

Comprueba que exista `context.version=context-v1` y que el evento siga vigente. Si falta, continúa con la evidencia disponible del informe original y especifica los límites. El bloque tiene `approved=false` siempre. Ningún dato de redes sociales interviene en las estimaciones. El registro oficial, el motor congelado y los vetos conservan sus reglas.

- **Cruce y calendario.** Usa `context.matchup` en el segundo apartado. Explica las cifras de ambos equipos en orden local y visitante, cita `source` dentro del informe y muestra la fecha `at`. Si el estado es `pending`, deja la comparación pendiente. `gap` resta la media permitida por el rival a la media de ataque propia. Un valor positivo también puede deberse a una defensa rival que permite muy poco. Evita interpretarlo como ventaja, margen proyectado o ajuste de probabilidad. `schedule` compara horas entre inicios de partidos listados. No acredita descanso efectivo, viajes ni fatiga.
- **Jugador.** En el tercer apartado distingue `live.teams` de `context.players`. Se consultan hasta seis actas anteriores de ESPN al abrir un partido con cobertura. Se exigen los tres juegos más recientes listados por equipo, distintos, de los últimos 30 días (60 en NFL y NCAAF), finalizados y congruentes en identidad, fecha, sede y marcador. Se omiten participantes sin minutos en NBA o sin estadísticas válidas en cualquiera de los tres partidos y jugadores con un reporte de lesión identificado. Se presentan hasta tres por equipo, ordenados por mediana de minutos en NBA o por volumen en el resto. La disponibilidad y la titularidad futura siguen pendientes.
- **Volumen NBA.** Para puntos, rebotes, asistencias, tiros de campo intentados y triples intentados, divide la suma observada entre los minutos totales y multiplica por los minutos mínimos, medianos y máximos de esos tres juegos. Los campos `atMin`, `atMedian` y `atMax` muestran sensibilidad al tiempo jugado. No son percentiles ni probabilidades de superar una línea. Si faltan actas o el estado del jugador cambia, abstente de extrapolar. Las actas llevan identificador y hora de lectura. La muestra sigue el orden de `games`.
- **Precio.** En el cuarto apartado usa `context.prices` solo si `comparison` existe y el mercado sigue vigente. Muestra casa, selección, línea, período, hora del modelo y de la cuota. La cuota de equilibrio es `1/model`, la probabilidad requerida es `1/odds` y `delta` resta esa probabilidad al modelo. Distingue el punto de equilibrio de `marketFair`, la probabilidad normalizada sin margen. Si el precio cambió, aclara que se trata de una comparación matemática a la nueva cuota. Se invalidó la valoración inicial. Un corte de más de tres horas, un conflicto o una línea distinta impiden el cálculo.
- **Objeciones.** En los apartados quinto y sexto contrasta `modelChecks` con el mercado original, siempre por ventana. En NFL y NCAAF `opposite=true` indica que las estimaciones base y defensiva quedaron a lados opuestos de la probabilidad sin margen. Reporta ambas y explica la incertidumbre. Usa `objections` y `matchup.risk` para plantear un escenario de fallo. Distingue los riesgos posibles de los hechos confirmados.
- **Parlays.** Si el usuario pregunta por una combinación, busca `context.tickets`. Cada entrada identifica una combinación vigente del piloto asociada al evento. `joint` es la estimación conjunta y `legs[].without` la estimación al retirar esa selección. Para dos selecciones del mismo partido usa únicamente el método conjunto `score` admitido. Para encuentros distintos, `independence` es un supuesto. Enumera eventos compartidos y vuelve a verificar cada partido. Sin cuota combinada real, deja pendiente el valor del boleto.

### Cobertura y medición

| Deporte | Evidencia que se compara | Límite |
| --- | --- | --- |
| NBA | Ritmo, eficiencia ofensiva y defensiva, minutos y volumen | Tres actas describen uso reciente. No acreditan un rol estable. |
| Fútbol | xG a favor y en contra con muestra, modelo a 90 minutos y 1X2 completo | Las alineaciones pueden seguir pendientes. |
| NFL y NCAAF | Yardas por jugada propias y permitidas, pérdidas, rivales clasificados si existen | Revisar por separado clima, ausencias y nivel del calendario. |
| MLB | OPS frente a WHIP del abridor y bullpen | Datos del corte histórico, sujetos a reconfirmación de abridores. |

Ejecuta `npm run context:audit` para contar partidos futuros únicos por deporte en los archivos disponibles. Las columnas piloto, decisiones y pre-v1 se solapan. Con `npm run context:audit -- --live` también se verifica el primer encuentro por deporte con cobertura. Un fallo de verificación produce salida distinta de cero. La muestra en vivo no valida al resto del catálogo. Un deporte sin eventos no se considera verificado.

En el apartado séptimo usa `npm run precision` para recalcular el Brier previo por deporte, mercado y ventana, con exclusiones y prueba de publicación. Un Brier menor indica menos error sobre los mismos partidos. El modelo defensivo previo existe solo para NFL y NCAAF. Esta comparación histórica no mide la fase 14. Las consultas individuales no escriben pronósticos. Para evaluar una variante futura hay que congelar el método, publicar sus estimaciones antes del evento y emparejarlas con el modelo base y el mercado de ese mismo corte. Para proyecciones de jugador hay que conservar minutos y estadísticas finales y medir error absoluto por métrica. Nunca reconstruyas predicciones después del partido.

## Comprobación técnica

La ruta pública es de lectura y consulta ESPN y, para decisiones compatibles, ScoresAndOdds. Los datos guardados provienen de los archivos experimentales de GitHub y la cartelera de Bzzoiro, ASA o MLB. No usa Gemini, Telegram, un reloj externo ni claves de pago. No devuelve un pronóstico inventado para partidos que solo tienen calendario. La disponibilidad de las fuentes varía por liga.

En main actualizado, ejecuta `npm run precision`, `npm run compare`, `npm test`, `npm run verify:real`, `npm run lint` y `npm run build`. El prebuild regenera el informe público. Verifica una respuesta real contra el ID y el horario de la fuente. Las pruebas aisladas de software no alimentan el historial ni acreditan efectividad.

## Fases 15 a 17 · Simulador, calibración y especialización

### 15 · Simulación y antecedentes

En **Simulador Manual** elige un encuentro programado. Cada fila representa un lado de un mercado. Exige proveedor, identificador, fecha, lados completos, línea idéntica a la modelada y cuota decimal mayor que uno. La fuente de precios del simulador es el mercado de ESPN del encuentro. Una cuota vence a los 15 minutos y en la última media hora el límite baja a 5 minutos. En fútbol se exige el empate del 1X2 y tiempo reglamentario. En NBA se exigen ratings recientes. Para comparar totales NFL o NCAAF se requiere evidencia de viento o estadio cubierto. La cobertura real puede variar. Los mercados ausentes, incompletos o con posible devolución quedan sin comparación.

La diferencia en puntos porcentuales es `100 × (p − 1/cuota)`. El valor esperado por unidad es `p × cuota − 1`. Conserva el signo, incluido el cero. Ninguna de esas diferencias prueba una ganancia. El simulador no elige una selección de forma automática. Las reglas del escáner oficial se evalúan por separado.

**Guardar simulación** conserva la fila elegida en el historial local del navegador. La verificación de resultados coteja identidad, hora prevista, equipos local y visitante, período y marcador final. Una reprogramación o final ambiguo deja el registro pendiente. No se atribuye una cuota de cierre. El historial local de simulaciones queda fuera del registro oficial y de la recalibración automática. La memoria del escáner y el simulador usa antecedentes activos del mismo deporte y equipo de hasta 45 días, sin descontar puntos por una derrota. Las reglas antiguas guardadas se conservan como antecedentes.

### 16 · Calibración

En **Inteligencia** abre el seguimiento experimental. Selecciona el deporte, mercado y ventana en **Calibración por mercado**. Elige base, defensivo cuando exista, o mercado sin margen. Los filtros de este bloque se aplican al registro pre-v1, independientemente de los demás filtros. En la API, lee `preV1[].history.bins` del partido o `analysis.history.groups` en `/performance.json`. Si falta el campo, informa que esa versión o grupo carece del desglose.

Los rangos avanzan en diez puntos porcentuales. Incluyen el límite inferior y excluyen el superior, excepto el último que incluye 100 %. Cada fila indica partidos, veces que ocurrió el resultado, probabilidad media, frecuencia observada e intervalo de Wilson nominal del 95 % para esa frecuencia. La brecha es probabilidad media menos frecuencia observada. Multiplica por 100 al informar en puntos porcentuales. Un intervalo amplio o dependencias entre eventos limitan la interpretación. Nunca conviertas la frecuencia de un grupo en la probabilidad del partido actual.

### 17 · Comparación por mercado

Cada clave separa deporte, mercado y ventana de la captura. `first` cubre de más de 90 minutos hasta 24 horas antes del inicio, `T90` de más de 30 a 90, `T30` de más de 10 a 30 y `T10` los últimos 10. El lado evaluado es local para ganador y hándicap, y más para total. Se exige publicación verificable previa al encuentro, precios de ambos lados y un único final de ESPN con los equipos correctos. Un partido cuenta una vez por clave.

En `comparisons`, cada `delta` resta el Brier del mercado sin margen al Brier del modelo para los mismos encuentros. Un valor negativo favorece al modelo en esa muestra. `withoutDay` informa extremos al repetir la comparación quitando cada fecha CDMX completa por turno. Si hay una sola fecha, la sensibilidad queda pendiente. Si el rango cruza o toca cero, la dirección se considera inestable. Esta prueba descriptiva no estima rentabilidad, significación estadística ni desempeño futuro. No mezcles ventanas ni promuevas un modelo automáticamente.

Ejecuta `npm run precision` para revisar el informe sin escribir datos. `npm run build` regenera la proyección pública. `npm run verify:real` verifica conteos, exclusiones, intervalos y diferencias con los registros reales. Los resultados describen pronósticos pre-v1 ya existentes. Siguen pendientes las comparaciones prospectivas de cualquier modelo nuevo.

## Fases 18 a 24 · Extensiones experimentales

Comprueba la presencia de cada campo en la versión consultada. Si falta, indica «sin cobertura» y conserva los ocho apartados. Estas extensiones funcionan con los datos observados y reglas locales. La interpretación en lenguaje natural la hace el chat que recibe el informe. No se programan llamadas a modelos de lenguaje.

### 18 y 19 · Mercado y revisión crítica

En el informe por partido, busca `context.review`. Identifica cada referencia por fuente, hora, ventana, mercado, lado y línea. Lee primero el veto y las objeciones. Explica qué respaldaría la hipótesis, cómo fallaría y qué habría que volver a verificar. Usa `support`, `objections`, `failure` y `recheck`. El veredicto es orientativo y conserva `approved=false`.

- En `path` cita proveedor y ambos momentos en CDMX. La primera lectura de la referencia puede ser posterior a la apertura. La consulta actual todavía puede cambiar. Si cambió la línea, informa las dos líneas y solicita una nueva estimación.
- Para una línea estable, `pricePct` es el cambio relativo del momio decimal. `breakEvenChangePP` y `fairChangePP` son cambios en puntos porcentuales del equilibrio y de la probabilidad sin margen, cuando se pueden calcular. Un movimiento no identifica quién apostó.
- `books` resume precios de la línea original entre casas en una lectura vigente. No mezcles ese rango con una línea nueva. Ante discrepancia o falta de evidencia, conserva la abstención.

### 20 y 21 · Jugadores y calendario

En `context.players` cita equipo, jugador y las tres actas de `games`. En NBA usa los escenarios por minutos, los tiros por 36 minutos y las titularidades observadas. Para otros deportes, `volume` muestra valores por partido y su media. Se ordena por tiros en fútbol, objetivos de pase en NFL, recepciones en NCAAF y turnos al bate en MLB. Hay sesgo de selección al exigir participación en las tres actas. Si un equipo queda sin muestra, explica el hueco. No extrapoles una cuota de jugador ni un porcentaje de acierto.

En `context.situation` distingue partidos y visitas listadas en los siete días anteriores al inicio, fechas consecutivas NBA en CDMX, sede neutral, reportes de lesiones y titulares publicados. El viento solo se muestra con fuente y hora de pronóstico compatibles con el evento. Distancia recorrida, adaptación a la altitud, descanso efectivo y decisiones futuras de los técnicos siguen sin determinarse.

### 22 · Combinaciones

Usa [la guía de parlays](PARLAY_AI.md) para interpretar `context.tickets[].audit`. El registro de un partido suelto no autoriza una combinación.

### 23 · Comparación prospectiva

En capturas nuevas de NBA, NFL y NCAAF, revisa `preV1[].lab` con versión `paired-v1`. Se escribe en `data/shadow_precision.jsonl` al emitir el pronóstico. No rellenes filas anteriores. La probabilidad registrada corresponde al local o al lado «más» en totales. Un valor nulo indica abstención o falta de cobertura.

| Variante | Qué mide |
| --- | --- |
| A | Estimación base |
| B | Ajuste defensivo de NFL o NCAAF |
| C | Probabilidad de mercado sin margen a la misma hora |
| D | Combinación de A y C con peso de A acotado entre 0 y 1 |
| E | Misma estimación D en los casos que pasan filtros de consenso, precio y clima |

D minimiza el error cuadrático previo en el mismo deporte, mercado y ventana. Excluye el mismo evento y resultados conocidos después o en el instante del corte. Exige 30 eventos distintos, cinco fechas CDMX y diferencias observables entre A y C. Son mínimos experimentales. Si el peso es cero, D reproduce C. E exige que las variantes del modelo superen el equilibrio para un mismo lado, que B coincida en dirección cuando corresponda y que exista viento verificable para totales al aire libre de fútbol americano. E es un filtro de reglas. No promueve picks.

Consulta `performance.json → analysis.history.lab.groups` o **Inteligencia → Auditoría experimental**. Usa solo pronósticos con publicación previa y final válido. Cada fila compara el error Brier de una variante con A y C en sus mismos eventos. Menor es mejor. Informa cobertura y exclusiones. No sumes ventanas como si fueran partidos independientes ni interpretes un grupo vacío como éxito.

### 24 · Calidad de la decisión

En `performance.json → analysis.audit`, separa deporte, mercado y decisión original. Cuenta aciertos y fallos solo con publicación anterior al inicio, evidencia de precio y resultado válido. `unpublished` es el subconjunto sin prueba de publicación válida dentro de `pendingOrExcluded`. Una decisión descartada sigue siendo una observación experimental. Varias filas pueden corresponder a un mismo partido.

El CLV compara el precio registrado con el último compatible observado dentro de los 90 minutos anteriores al inicio, en la misma casa, mercado, selección y línea. Se expresa en porcentaje como `100 × (precio inicial / precio final − 1)`. Informa siempre el número de comparables. Señala por separado `positiveLost` y `negativeWon` para evitar confundir el resultado con la calidad del precio. Estos conteos no prueban causalidad ni rentabilidad.

### Repetir las verificaciones

Desde la raíz del repositorio con Node 22 o superior, ejecuta `npm test`, `npm run verify:real` y `npm run verify:lab`. Este último comando lee los registros del repositorio, separa aprobadas y descartadas, muestra el error por segmento y revisa un acta histórica de ESPN por deporte. Si el servicio falla, conserva la verificación como pendiente. Ningún comando de esta secuencia publica picks. Anota el commit con `git rev-parse HEAD` y el corte de los datos antes de comparar dos revisiones.

## Fases 25 a 27 · Continuidad y calibración por segmento

- En `performance.json → analysis.coverage` consulta la fecha CDMX, agenda y ventanas observadas. Se mide la presencia de al menos un mercado por evento y ventana del día anterior al corte. La cobertura no acredita publicación ni distingue por sí sola retrasos, cambios de horario o falta de cuotas. Por debajo del 95 % se emite un aviso en GitHub. La vigilancia conserva el cron actual. Cuando hay un inicio en las próximas tres horas, añade revisiones a 31, 62 y 89 minutos si caben en el límite de seis y respetan la separación de cinco minutos. Cada revisión pasa por el control de concurrencia en main. GitHub puede retrasar también estos refuerzos.
- Consulta `preV1[].specialist` solo para el mercado, lado, línea y corte originales. La versión temperature-v1 estima una pendiente sobre el logit de la probabilidad base, por liga (NBA, NFL o NCAAF), mercado y ventana. Ajusta la confianza sin cambiar el lado favorito. Minimiza la suma de errores cuadrados más 0.25 por el cuadrado de la desviación de la pendiente respecto a 1. Se selecciona entre 1, 0.85, 1.15, 0.7, 1.3, 0.55 y 0.4.
- Se requieren 50 eventos distintos y siete fechas CDMX con resultado conocido antes de la lectura, tras validar precio, publicación y marcador. Son umbrales exploratorios. Con muestra insuficiente se registra p nula. Nunca completes filas antiguas. No cambies vetos ni alertas.
- En `analysis.history.specialists.groups` distingue el histórico de entrenamiento de los pares nuevos con resultado. Informa n, abstenciones y exclusiones. Compara Brier calibrado, base y mercado en esos mismos pares. Con cero pares, la mejora está pendiente. Para repetir la revisión usa `npm test`, `npm run verify:real`, `npm run verify:lab` y `npm run precision`.

## Piloto de revisión por partido · Rol de jugadores y sensibilidad al precio

Usa estas extensiones solo si aparecen en el informe. Mantén los ocho apartados de la respuesta y abre con la conclusión más restrictiva aplicable a la selección que se consultó.

### Jugadores con reporte en NBA

En el apartado de disponibilidad mira `context.players[].availability`. Compara el ID, el nombre, el estado y la fecha con `live.teams[].injuryReports`. Solo `matched` tiene identidad única y participación verificable en las tres actas ESPN del equipo. Indica minutos, tiros de campo intentados y asistencias **por partido**, titularidades cuando existan y cuántos reportes quedaron sin muestra (`unmatched`). Si el bloque falta, declara la falta de evidencia.

Explica qué responsabilidad habría que cubrir si el jugador falta. Describe qué revisar si se confirma su participación. No supongas que los minutos pasarán a un compañero concreto ni que el equipo perderá los puntos del jugador. Una lesión reportada no confirma la ausencia. El volumen de tres partidos no mide el impacto causal. Esta información se consulta bajo demanda y no se incorpora al modelo oficial ni a los cálculos de acierto.

### Sensibilidad de la estimación

En la revisión crítica, cita mercado, lado, línea, proveedor, precio y horas del modelo y de la consulta. Si `context.review[].sensitivity` está presente, informa el margen en puntos porcentuales sobre el equilibrio (100 × (probabilidad del modelo − 1/cuota decimal)). Muestra cómo cambiaría el margen si la estimación recorriera la mitad de la distancia hasta la probabilidad de mercado sin margen. El punto medio es una hipótesis fija. No lo presentes como pronóstico calibrado ni como una segunda fuente independiente.

- `below` indica que el modelo no supera el equilibrio.
- `fragile` indica que la ventaja desaparece en el escenario. La revisión pide abstenerse.
- `retained` indica que persiste en ese escenario. Conserva todas las objeciones, los vetos y la condición experimental.

Una referencia vencida, una línea cambiada o una cuota no comparable no permiten hacer este cálculo. Si falta el bloque, no lo rellenes. La conclusión original de una decisión corresponde a su corte y no autoriza una apuesta.

### Cómo evaluar la hipótesis

El monitor añade `sensitivity.version=half-gap-v1` a filas nuevas de `shadow_precision.jsonl` con precios válidos. En el registro se conserva el lado local o «más» en totales, con la cuota de ese instante. La lectura en vivo puede ser distinta. El experimento no contabiliza las conversaciones del usuario ni respuestas de otros chats.

En **Inteligencia → Auditoría experimental** o `performance.json → analysis.history.sensitivity.groups`, compara el Brier del modelo, el punto medio y el mercado sobre exactamente los mismos eventos dentro de cada categoría, deporte, mercado y ventana. Menor es mejor. Informa número de eventos, fechas y exclusiones. No sumes ventanas como partidos independientes. No compares porcentajes de acierto de grupos diferentes para declarar un ganador. La pregunta es si el punto medio reduce el error frente a ambos referentes en nuevos partidos. Ninguna categoría acredita rentabilidad. Se excluyen filas sin publicación previa o sin resultado verificado y no se reconstruyen pruebas antiguas.

Para reproducir, ejecuta `npm test`, `npm run verify:real` y `npm run precision`. En `nbaReview` una muestra vacía significa que la verificación correspondiente sigue pendiente.
