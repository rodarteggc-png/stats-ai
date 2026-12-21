# Comprobación de Bzzoiro y OddsPapi

Es una prueba de lectura. Los resultados no alimentan el modelo, el historial ni las alertas.

1. Configurar `BZZOIRO_API_KEY` y `ODDSPAPI_API_KEY` solo en Production de Vercel. Nunca imprimir las URL de OddsPapi, las respuestas ni los errores del cliente. La cuenta devuelve la propia clave.
2. Ejecutar `npm test`, `npm run verify:real` y `npm run build`. Verificar que el comando de construcción en Vercel es `npm run build` y que expone las variables de sistema de Git.
3. Con autorización para desplegar, usar un commit en main cuyo título comience exactamente con `[check-providers]`. El postbuild consulta los proveedores una vez por compilación marcada. Repetir ese despliegue puede gastar otra consulta.
4. Verificar el SHA en `/api/version` y consultar `/provider-check.json` en el mismo despliegue. Comprobar la fecha UTC. El archivo estático desaparece en la próxima compilación sin marca. Si falta, verificar el registro del postbuild y la rama antes de diagnosticar las claves.
5. Registrar únicamente estado y conteos. Un 401 o 403 requiere revisar credenciales y permisos. Ante 429 esperar a la renovación. Los errores de red o formato no demuestran suspensión.

## Lectura de la muestra

- [Bzzoiro](https://sports.bzzoiro.com/docs/football/events/) consulta hasta tres partidos terminados. Comprueba datos de ambos lados. Solo acepta xG si las marcas del evento y de ambos equipos son explícitamente falsas. Conserva ceros y evalúa córners aparte. Un evento válido por liga no garantiza cobertura.
- [OddsPapi](https://oddspapi.io/docs/get-account) comprueba la suscripción activa. Con permiso para fútbol y saldo superior a diez pide una sola muestra de Premier League, por orden de preferencia Pinnacle con retraso, Pinnacle o Bet365. Un resultado vacío deja la cobertura pendiente. El conteo de mercados completos no garantiza frescura suficiente para apostar.
- Antes de reemplazar API-Sports, validar identidad, horarios y muestras por liga y proveedor. Probar la captura experimental de precios con hora, casa, línea y selección. Mantener los datos originales de los proveedores fuera del repositorio público. No completar huecos con precios posteriores.

## Piloto de fútbol, fases 11.2 a 11.5

El [informe experimental](https://stats-ai-pi.vercel.app/football-shadow.json) se actualiza en el postbuild de producción de main. La marca de diagnóstico anterior usa una compilación distinta. Abrir el JSON o ejecutar `npm run football:status` en el mismo commit no gasta consultas deportivas. El comando comprueba la revisión y rechaza informes de más de 24 horas. En un entorno con proxy, Node 24 admite `NODE_USE_ENV_PROXY=1 npm run football:status`.

- `coverage` muestra descargas, errores, muestras elegibles y cruces. Los contadores de cobertura describen esta ejecución. Un cero no demuestra que una liga carezca de estadísticas. El estado del antiguo `team_xg.json` sigue siendo independiente.
- `tables` reúne promedios por proveedor, liga e identificador. Se usan hasta cinco partidos finalizados dentro de 120 días, con mínimo tres observaciones por variable. Para predecir, el último partido debe tener como máximo 60 días. No se mezclan proveedores. El historial se recalcula desde los servicios originales. No se publica la descarga cruda ni se altera el archivo anterior.
- Bzzoiro excluye prórrogas, reemplazos y xG estimado o sin procedencia. Prioriza equipos con partidos próximos y Liga MX. Las dos ramas mexicanas y las competiciones femeniles tienen espacios de identificadores separados.
- American Soccer Analysis aporta xG de equipo para MLS y NWSL cuando falta la pareja completa de Bzzoiro. Exige dos coincidencias únicas en la misma liga. Los promedios derivados de ASA se ofrecen bajo [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) con [atribución](https://www.americansocceranalysis.com/).
- OddsPapi consulta hasta cinco torneos en una casa. Resuelve participantes, competición, localía e inicio UTC exactos. Requiere mercado activo 101 completo, sin inicio ni suspensión. Los precios se transforman en probabilidades sin margen con la función del proyecto. La hora de cambio puede preceder a la observación. Estos valores no acreditan una cuota ejecutable ni un cierre.
- `events` tiene proyecciones de córners y vectores 1X2 ordenados local, empate, visitante. El modelo de referencia usa Poisson independiente con la media de xG a favor y xG en contra del rival. Un campo nulo indica evidencia insuficiente. `delta` es modelo menos mercado en unidades de probabilidad. No es rendimiento.
- El monitor de GitHub añade `footballPilot` a las nuevas entradas de `data/shadow_health.jsonl` en escaneos completos. Solo conserva pronósticos de la misma revisión todavía previos al inicio. Para evaluar después, exigir prueba de publicación anterior al partido, seleccionar una única observación por partido y comparar sobre los mismos partidos. No completar huecos ni sumar esta muestra al récord oficial.

### Límites y primera muestra

Cada build ordinario de producción consulta hasta 320 recursos de Bzzoiro, con cuatro consultas simultáneas como máximo y con límite de tiempo. Si el encabezado de saldo indica 500 o menos se detienen nuevas tandas. No reintentar errores de cuota. Una lista con paginación pendiente se reduce a 40 días y se marca en `truncated`. El número de partidos del calendario no equivale al número de fichas estadísticas consultadas.

OddsPapi permite consultar la cuenta sin cargo. El piloto exige saldo confirmado para tres consultas y deja al menos 15 de reserva. Tras la primera validación, si ya hay consumo se exige que hayan pasado diez horas desde la última consulta indicada por el proveedor. `cooldown` significa que se omitió el mercado de esta observación. No reutilizar la cuota anterior. La frecuencia depende de los despliegues, sin garantía de observar el cierre.

El [primer corte real](../data/football_pilot_20261221.json) conserva 22 proyecciones de córners, 21 pronósticos y 14 pares con mercado. Se archivó antes del inicio, sin tablas ni respuestas crudas. No contarlo dos veces si aparece también en el monitor. La cobertura no mide precisión. Quedan pendientes los marcadores definitivos y la comparación prospectiva.

Se descargan fichas para equipos con partido próximo y para las ventanas mexicanas entre torneos. Un error de red o JSON permite un único reintento dentro del presupuesto. Una ficha no recuperada invalida toda ventana que dependa de ella. Un xG estimado, en cambio, es una ausencia conocida y deja disponibles los demás campos. `incomplete` cuenta fichas seleccionadas que no se recuperaron. El límite de 275 fichas prioriza los partidos más cercanos.
