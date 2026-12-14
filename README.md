# 🧠 Stats-AI Pro — Motor Cuantitativo de Inteligencia Deportiva

Plataforma cuantitativa de análisis deportivo, modelado matemático predictivo y auditoría forense automatizada. Diseñada para detectar ineficiencias matemáticas en los mercados de apuestas deportivas (+EV) a través de simulaciones Monte Carlo, modelos estructurales Poisson/Sabermétricos/Gridiron y confirmación institucional (Sharp Money).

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
