# 🧠 Stats-AI Pro — Motor Cuantitativo de Inteligencia Deportiva

[Guía para otras IA](docs/GUIA_IA.md) · [Entrada pública](https://stats-ai-pi.vercel.app/llms.txt) · [Comparación y resumen semanal](https://stats-ai-pi.vercel.app/api/ia)

[Análisis individual para otra IA](docs/ANALISIS_IA.md) · Para pronósticos de un partido consulta [la API de análisis](https://stats-ai-pi.vercel.app/api/analysis) y aplica el protocolo de ocho apartados. Conserva los vetos y separa la probabilidad de la calidad de captura.

[Guía de fase 10 para cualquier IA](docs/FASE_10.md) · Consulta del panel actual y protocolo propuesto para el modelo competidor.

Plataforma cuantitativa de análisis deportivo, modelado matemático predictivo y auditoría forense automatizada. Diseñada para detectar ineficiencias matemáticas en los mercados de apuestas deportivas (+EV) a través de simulaciones Monte Carlo, modelos estructurales Poisson/Sabermétricos/Gridiron y confirmación institucional (Sharp Money).

## Regla de datos reales en todas las fases

**Dato inexistente = dato desconocido. Nunca inventar información para completar un pronóstico.**

- Consultar las fuentes habilitadas para el deporte y mercado. Comprobar evento, período, selección, línea y momento de captura. Conservar proveedor y hora de observación. Si las fuentes discrepan y no se puede resolver la diferencia, dejar el dato pendiente.
- Registrar ausencias como `null`. Conservar los ceros válidos. Si falta un dato indispensable para publicar, bloquear la alerta. Una cuota de cierre no acredita el precio al publicar.
- Separar mediciones, estimaciones del modelo y simulaciones. Ningún supuesto, precio de otro mercado o dato de prueba cuenta como evidencia. No reconstruir datos previos con información posterior ni reescribir el historial.
- Exigir evidencia para cada métrica. Sin marcador o estadística decisiva, dejar pendiente el resultado. Sin cuota y monto comprobables, omitir la rentabilidad. Para calibrar, usar solo probabilidades registradas antes del evento. Informar tamaño de muestra, exclusiones y motivos.
- Cada fase requiere pruebas de integridad y validación con fuentes reales mediante `npm test` y `npm run verify:real`. Las pruebas sintéticas solo comprueban el comportamiento del software. Una consulta exitosa o una muestra vacía no demuestra efectividad.

---

## ⚡ Características Principales

### 1. 🏈 Cobertura Multideporte Completa
- **Fútbol Americano:**
  - **NFL Profesional:** Modelado EPA, Yardas Netas por Jugada (YPP), diferencial de entregas y números clave de Las Vegas (3 y 7).
  - **NCAAF Colegial FBS:** Calibración específica para fútbol colegial ($\sigma = 16.5$, HFA de 3.2 pts, totales base de 52.8 pts) con acceso a más de 60 partidos semanales y filtros de *Top 25 Rankings* vs *Todos los FBS*.
- **Fútbol Soccer (Internacional & Ligas):**
  - Modelado bivariado de Poisson con goles esperados ($xG$), ritmo de tiros de esquina, tarjetas, doble oportunidad (1X / X2) y Ambos Equipos Anotan (BTTS).
- **MLB (Grandes Ligas):**
  - Sabermetría F5 (Primeras 5 Entradas), WHIP de abridores, OPS ponderado, colapso de bullpen y props de bases totales.

### 2. 🗳️ Tribunal de Consenso Tripartito (3v1)
Ninguna selección se aprueba sin someterse a tres filtros independientes:
1. **Motor Estructural (+EV):** Verifica una ventaja matemática mínima del $+4.5\%$ frente a las cuotas justas de mercado.
2. **Simulador Monte Carlo (10,000 Iteraciones):** Evalúa la estabilidad porcentual y descarta escenarios con alto riesgo de colapso de cola.
3. **Mercado Institucional & Sharp Money:** Detecta caídas de cuotas institucionales en DraftKings (movimientos de $-5\%$ a $-26\%$) y cruza con la memoria de lecciones previas.

### 3. 🎯 Meritocracia Pura en Alertas
- **Priorización por Probabilidad Real:** Las selecciones se ordenan estrictamente por máxima probabilidad calibrada de ganar, sin forzar repartos artificiales por deporte.
- **Top 8 Diario / Top 10 en Fin de Semana:** Ampliación dinámica del cupo para capturar el valor masivo de las jornadas de sábado y domingo.
- **Picks Complementarios en Mismo Juego:** Capacidad de capturar hasta 2 selecciones de alto valor en un solo partido si pertenecen a mercados independientes (ej. Hándicap/Ganador + Totales/Goles).

### 4. 💼 Gestión de Banca con Criterio de Kelly Adaptativo
- Recomendación automatizada de unidades de riesgo ($0.5u$ a $2.0u$) calculada según el tamaño del Edge (+EV) y la estabilidad de simulación.

### 5. 🧠 Memoria IA y Aprendizaje Forense Continuo
- **Auditoría Automática Diaria:** Verificación en segundo plano de resultados oficiales contra marcadores reales de ESPN y MLB.
- **Lecciones Aprendidas:** En caso de fallo, el sistema extrae un diagnóstico táctico y aplica penalizaciones matemáticas preventivas con decaimiento temporal (10 a 45 días) para futuros partidos de ese equipo.
- **Cloud Ledger en Telegram:** Persistencia en la nube de Telegram (Deflate + Base64) que sobrevive a reinicios serverless en Vercel.

---

## 🛠️ Stack Tecnológico

- **Frontend:** React 19, Vite 8, Vanilla CSS (Diseño Glassmorphism / Dark Mode).
- **Motores Matemáticos:** Poisson Bivariado, Sabermetría MLB, Modelado Gridiron EPA/YPP, Simulación Monte Carlo (Web Worker dedicado para 60fps).
- **APIs de Datos:** ESPN API oficial (Scores, Standings, Team Stats, DraftKings embedded odds), The Odds API.
- **Despliegue & Serverless:** Vercel Cron Jobs (`/api/scan`, `/api/audit`), Node.js ES Modules.

---

## 🚀 Instalación y Uso Local

```bash
# Clonar el repositorio
git clone https://github.com/tu-usuario/stats-ai-pro.git
cd stats-ai-pro

# Instalar dependencias
npm install

# Iniciar servidor de desarrollo Vite
npm run dev

# Compilar para producción
npm run build

# Ejecutar escaneo de alertas en modo Dry-Run (sin enviar a Telegram)
npm run alert:telegram -- --dry-run --verbose

# Reproducir pronósticos originales con cuota documentada antes del inicio
npm run backtest
```

---

## ⚙️ Variables de Entorno (`.env`)

Copia `.env.example` a `.env` y configura tus credenciales:

```env
# Configuración del Bot de Telegram (Alertas y Cloud Ledger)
TELEGRAM_BOT_TOKEN=tu_telegram_bot_token_aqui
TELEGRAM_CHAT_ID=tu_telegram_chat_id_aqui

# The Odds API (Opcional)
ODDS_API_KEY=tu_odds_api_key_aqui
```

---

## 📄 Licencia
Privado © Stats-AI Pro. Todos los derechos reservados.

### Validación de pronósticos

`npm run backtest` imprime un JSON reproducible con la probabilidad del mercado
elegido, Brier, retorno plano, Kelly 1/10 con tope de 2 unidades y cobertura CLV.
Exige alerta original, fecha con zona anterior al inicio, resultado y precio de
fuente market, espn o propline. Informa las exclusiones. Una fuente declarada
no prueba que la cuota fuera ejecutable. El escenario Kelly ignora los topes
diarios y las correlaciones. Este análisis mide las decisiones almacenadas,
sin simular versiones nuevas ni consultar clasificaciones actuales.
El informe de octubre en reports/backtest-latest.json es histórico y no válido
para estimar la eficacia. El simulador anterior se conserva en Git (6ec3444).

### Auditoría automática V2

- `npm run audit:sync` simula la sincronización sin escribir archivos.
  `npm run audit:sync -- --apply` agrega publicaciones y resultados a
  `data/audit_picks.jsonl` y `data/audit_results.jsonl`, y precios a
  `data/closing_ledger.jsonl`. `npm run ledger:report` actualiza las dos
  copias del informe. El libro histórico tiene prioridad por ID.
- El flujo closing-capture está programado cada 15 minutos UTC en la rama
  predeterminada. La hora efectiva depende de GitHub Actions. Requiere permiso
  de escritura para sus archivos de datos. El flujo funciona con las filas
  locales si no se habilita Telegram.
- Para sincronizar las nuevas alertas del motor desplegado, configurar en
  Actions el secreto TELEGRAM_BOT_TOKEN del mismo bot y la variable
  AUDIT_SYNC_TELEGRAM=true. Activar solo si se acepta que las selecciones,
  cuotas e importes sean visibles a quienes lean el repositorio antes del
  partido. El lector solo importa despachos confirmados con auditVersion 2.
  No reenvía mensajes. El almacenamiento temporal del bot tiene capacidad
  limitada, así que una interrupción prolongada puede requerir importar
  el espejo por separado.
- El cierre es la última cuota observada antes del inicio en la ventana
  de 90 minutos. No garantiza la última operación del mercado. Si cambia la
  línea se conserva el movimiento sin atribuir CLV. Capturas consecutivas
  idénticas se compactan. Los resultados ambiguos, props y mercados sin
  cobertura quedan pendientes. Revisar missingQuote y pendingReview en Actions.
- Para detener la automatización, deshabilitar closing-capture en Actions.
  Conservar los archivos JSONL incluso al revertir el código.

### Fase 3 · Calibración experimental

Ejecutar `npm run calibration:shadow` para ver el detalle o
`npm run calibration:shadow -- --summary` para obtener solo métricas.
El flujo closing-capture imprime el resumen después de la auditoría.
La ejecución programada requiere que el flujo esté en la rama predeterminada.
El análisis se reconstruye desde el registro y no escribe en Telegram,
en el libro ni en los parámetros del motor.

**Muestra.** Se aplican los filtros de procedencia, hora y precio del
backtest. Solo se aceptan resultados binarios con hora de liquidación
posterior al inicio. Los pendientes pueden recibir una estimación, pero
no cuentan para entrenar ni para evaluar. Cada pronóstico usa únicamente
cierres anteriores a su publicación. Los marcadores corregidos se habilitan
36 horas después de las 00:00 UTC de la fecha de verificación. Se separan
deporte, mercado y formato de auditoría (legacy o V2). Este último no
identifica cada versión del modelo. Para el ajuste se toma el primer
pronóstico disponible por partido, identificado por deporte, hora y equipos.

**Hipótesis experimental.** A partir de 30 partidos previos en el segmento
se ajusta un desplazamiento de los log-odds publicados mediante regresión
logística con pendiente fija y prior normal de desviación 0.5. El límite
inferior unilateral aproximado del 95 % usa la curvatura del ajuste y
solo refleja incertidumbre del desplazamiento. El escenario paper requiere
que incluso ese límite produzca al menos 2 % de valor esperado con la
cuota registrada. El mínimo de partidos y la regularización son decisiones
experimentales. No acreditan rentabilidad ni autorizan cambios automáticos.

**Lectura.** paired cuenta pronósticos cerrados con estimación experimental.
Sobre esas mismas filas se comparan Brier y pérdida logarítmica (menor es
mejor), y brecha en puntos porcentuales (positiva indica sobreconfianza)
para la probabilidad publicada, la ajustada y 1/cuota con margen.
El ROI simula una unidad por pronóstico y excluye anulaciones. La comparación
entre todos y el subconjunto paper debe interpretarse junto con paperCount.
Un valor null indica falta de observaciones. El análisis solo cubre las
alertas registradas y no permite inferir cómo rendirían los mercados vetados.

### Fase 4 · Evidencia real y control de cobertura

`npm run verify:real` consulta ESPN, MLB Stats API y Sleeper sin credenciales.
Revisa también el registro local con las fases 1 a 3. No modifica el histórico.
La prueba requiere red. Si Node necesita el proxy del entorno, usar
`NODE_USE_ENV_PROXY=1 npm run verify:real` con Node 24 compatible.
Las pruebas unitarias con datos simulados validan reglas de software y
quedan fuera de los informes de rendimiento.

**Requisito adicional para las fases 1 a 3.** La etiqueta de fuente por sí
sola es insuficiente. Al ejecutar la auditoría, la primera observación ESPN
con proveedor explícito dentro de los 15 minutos posteriores a publicar
se guarda en data/audit_prices.jsonl. La evaluación estricta exige que
coincidan DraftKings, evento, equipos, horario, selección, línea, precio
a dos decimales y, al liquidar, ID de evento del marcador oficial.
Solo acredita un precio observado después del envío. No garantiza que se
ejecutara ni que estuviera disponible en el instante exacto de publicación.
Los retrasos de Actions, mercados sin cobertura y cambios de precio reducen
la muestra y pueden sesgarla. La captura para CLV conserva su ventana propia
de 90 minutos. Los resultados contables siguen incluyendo el histórico.
Los precios de otros proveedores quedan fuera de la validación estricta
hasta tener capturas comparables de la misma casa y del mismo mercado.

**Contexto.** data/audit_context.jsonl conserva la hora de consulta y los
IDs de eventos y equipos antes del inicio. Se guardan hasta cinco finales de
la competición por equipo y horas entre inicios, que son un indicador de
carga de calendario. No mide descanso efectivo ni fatiga física. Sleeper
reporta estados de jugadores activos en NBA y NFL. Una consulta fallida
o un equipo desconocido no equivale a cero lesiones. Los datos recogidos
después de emitir la alerta no se usan para recalibrarla retroactivamente.

Para fútbol se consulta el resumen ESPN de hasta diez partidos próximos
en los 90 minutos previos. El XI requiere 11 titulares por equipo con IDs
distintos antes del inicio. Un prop de tiros a puerta en alertEngine exige
al jugador en ese XI. El buscador rechaza encuentros desconocidos y las
tablas xG de más de 48 horas no se cargan. Siguen existiendo estimaciones
de modelo en otros módulos, por ejemplo Elo, días de descanso por liga
y proyecciones de córners. No se deben interpretar como observaciones.

## Fases 5 y 6 en la rama stats-ai-v2

El radar y el despacho consultan `prepareSlate` antes de generar candidatos. Se excluyen partidos iniciados, duplicados, sin identidad inequívoca de los equipos o con precios de más de 15 minutos o del futuro. El motor devuelve los códigos de exclusión en `excluded`. El portal muestra el recuento. La vista semanal NFL queda para consulta y el guardado automático se realiza en el radar.

| Deporte | Comprobaciones y contexto | Límites |
| --- | --- | --- |
| Fútbol | xG de ambos equipos en el lote de API-Sports, al menos tres muestras por equipo y antigüedad máxima de 48 horas. Calendario ESPN para descanso y resultados por sede. Titularidad por ID para tiros a puerta. | Sin lote válido se excluye el partido. El historial de una competición puede omitir encuentros de otras competiciones. |
| MLB | Identidad de ambos abridores probables, WHIP individual, OPS y WHIP de relevistas por temporada. El último juego terminado aporta pitcheos de relevo y velocidad de salida cuando están disponibles. | Un abridor probable puede cambiar. El rendimiento de un bateador no se sustituye por el promedio del equipo. |
| NBA | Ratings de ambos equipos en vivo, minutos y titulares del último juego, horas entre inicios y reporte de Sleeper. | Una baja Out o IR del quinteto anterior, identificada por nombre completo, excluye el partido. La rotación previa no confirma la próxima. |
| NFL | ESPN para yardas por jugada a favor y en contra, pérdidas de balón, calendario y líneas. Sleeper para bajas. | Sin EPA observado se utiliza la ruta existente por yardas. El promedio del equipo no permite publicar yardas personales del QB. |
| NCAAF | Eficiencia de temporada, margen reciente, rivales del top 25 según ESPN y descanso. En postemporada se consulta también la temporada regular. | Un ranking ausente se deja sin clasificar. La muestra de cinco partidos describe el calendario reciente. |

Los totales de fútbol americano y béisbol requieren una sede techada identificada o viento disponible. El pronóstico horario de Open-Meteo se guarda como pronóstico. La carga de relevistas, el contacto, los rivales clasificados y los desgloses por sede se registran para evaluación. Sus pesos predictivos quedan pendientes de validación. Los parámetros de Poisson, Dixon-Coles y Monte Carlo permanecen intactos. Los mercados sin simulación específica se abstienen en el voto de Monte Carlo del motor de alertas.

Ejecutar `npm test`, `npm run build` y `npm run verify:real`. Esta última comprobación consulta proveedores públicos y distingue muestras históricas de previas. Los datos locales de prueba no alimentan el historial ni demuestran rentabilidad. Para comprobar el universo de fútbol sin escribir datos ni consumir cuotas privadas se puede ejecutar `npm run xg:batch:dry`.
