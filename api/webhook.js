// api/webhook.js - Webhook interactivo de Telegram para Stats-AI Pro
import { runAlertEngine, runDailyTelegramAudit, sendTelegramMessage, answerTelegramCallback, generateCheatsheetReport } from '../scripts/alertEngine.js';
import { getApiSportsStatusAll } from '../src/services/apiSports.js';
import { getOddsApiKeys } from '../src/services/sportsApi.js';
import { extractTicketSelections, auditTicketLive, formatLiveTicketReport } from './_lib/parlayLive.js';
import { scanFutureMultiSport, formatFutureMultiSport } from './_lib/futureMultiSport.js';
import { getSafePicks, formatSafePicksMessage, recordSafePicks } from './_lib/safePicks.js';
import { isValidTelegramWebhook } from './_lib/security.js';
import { fetchWithRetry } from '../src/services/httpClient.js';

// Llave de respaldo Gemini para visión artificial de boletos (proxy / OCR seguro)
const FALLBACK_GEMINI_KEY = ''; // Sin llave en el codigo: solo GEMINI_API_KEY en variables de entorno.

// Teclado inferior simplificado (persistente en pantalla con 5 botones organizados)
const BASE_KEYBOARD_MENU = {
  keyboard: [
    [{ text: '/vip' }, { text: '/cheatsheet' }],
    [{ text: '/parlay' }, { text: '/corte' }],
    [{ text: '/cuota' }]
  ],
  resize_keyboard: true,
  one_time_keyboard: false
};

let futureScanRunning = false;

// Menú interactivo de botones táctiles en mensaje (Opción A)
const INLINE_SPORT_MENU = {
  inline_keyboard: [
    [
      { text: '⚽ Fútbol (Liga MX & Europa)', callback_data: 'sport_futbol' },
      { text: '🏀 Baloncesto (NBA)', callback_data: 'sport_nba' }
    ],
    [
      { text: '🏈 Fútbol Americano (NFL)', callback_data: 'sport_nfl' },
      { text: '⚾ Béisbol (MLB)', callback_data: 'sport_mlb' }
    ],
    [
      { text: '🌟 Cartelera Completa (Todos)', callback_data: 'sport_all' }
    ]
  ]
};

// Menú de /futuro (2026-11-16): un deporte por escaneo para no gastar el
// presupuesto en cinco deportes a la vez. 'Todos' = fútbol + NFL + NBA
// (sin NCAAF ni MLB: MLB fuera de temporada).
const INLINE_FUTURE_MENU = {
  inline_keyboard: [
    [
      { text: '⚽ Fútbol', callback_data: 'futuro_futbol' },
      { text: '🏀 NBA', callback_data: 'futuro_nba' }
    ],
    [
      { text: '🏈 NFL', callback_data: 'futuro_nfl' },
      { text: '🌐 Todos (Fútbol + NFL + NBA)', callback_data: 'futuro_all' }
    ]
  ]
};

async function respondWithLiveTicket(input, chatId, keyboard) {
  const selections = await extractTicketSelections(input, process.env.GEMINI_API_KEY || FALLBACK_GEMINI_KEY);
  const audit = await auditTicketLive(selections);
  await sendReport(formatLiveTicketReport(audit), chatId, keyboard);
}

async function sendReport(report, chatId, keyboard) {
  let chunk = '';
  for (const line of report.split('\n')) {
    if (chunk.length + line.length + 1 > 3500) {
      if (!await sendTelegramMessage(chunk, false, chatId, keyboard)) throw new Error('No se pudo entregar el reporte.');
      chunk = '';
    }
    chunk += `${line}\n`;
  }
  if (chunk && !await sendTelegramMessage(chunk, false, chatId, keyboard)) throw new Error('No se pudo entregar el reporte.');
}

export function getVipScanWindow(isPrivateVip) {
  return isPrivateVip ? { dateRange: 'hoy_y_manana', maxHoursAhead: 12 } : {};
}

/**
 * Sección de API-Sports para /cuota con el POOL completo (2026-12-06):
 * por llave, solo los últimos 4 caracteres enmascarados (****abcd), nunca
 * el valor. Una llave suspendida se muestra con SUSPENDIDA y nulls como —,
 * nunca se oculta. Compacto para Telegram. Función pura (testeable).
 */
export function formatApiSportsPoolSection(pool) {
  const summary = pool?.poolSummary || {};
  const keys = Array.isArray(pool?.keys) ? pool.keys : [];
  if (!keys.length) {
    return ['• *Llaves:* `sin llaves configuradas`'];
  }
  const healthy = summary.healthyKeys ?? keys.filter((k) => k.success && !k.suspended).length;
  const suspended = summary.suspendedKeys ?? keys.filter((k) => k.suspended).length;
  const lines = [
    `• *Plan:* \`Free (100 req/día por llave)\``,
    `• *Llaves:* \`${keys.length}\` (${healthy} sana${healthy === 1 ? '' : 's'}, ${suspended} suspendida${suspended === 1 ? '' : 's'})`,
    `• *Capacidad total:* \`${summary.totalCapacity ?? 0} req/día\``,
    `• *Usadas hoy:* \`${summary.totalUsed ?? 0} / ${summary.totalCapacity ?? 0}\``,
    `• *Margen libre:* \`${summary.totalRemaining ?? 0} requests disponibles\``,
    ``,
    `*Pool:*`,
  ];
  for (const k of keys) {
    const used = k.requestsUsedToday === null || k.requestsUsedToday === undefined ? '—' : k.requestsUsedToday;
    const remaining = k.remainingToday === null || k.remainingToday === undefined ? '—' : k.remainingToday;
    lines.push(`• \`${k.id} (${k.key})\` — ${k.status} — \`${used} / ${k.dailyLimit || 100}\` (quedan ${remaining})`);
  }
  return lines;
}

export default async function handler(req, res) {
  // Telegram envía las actualizaciones vía método POST
  if (req.method !== 'POST') {
    return res.status(200).json({ status: 'active' });
  }

  // Rechaza updates falsificados: solo Telegram conoce el secret_token registrado con setWebhook
  if (!isValidTelegramWebhook(req)) {
    return res.status(401).send('Unauthorized');
  }

  try {
    const update = req.body;
    if (!update || (!update.message && !update.edited_message && !update.callback_query)) {
      return res.status(200).send('OK');
    }

    const isCallback = Boolean(update.callback_query);
    const callback = update.callback_query;
    const message = isCallback ? callback.message : (update.message || update.edited_message);
    const senderId = isCallback ? callback.from?.id : message?.from?.id;
    const chatId = message?.chat?.id || (isCallback ? callback.from?.id : null);
    const rawText = isCallback ? (callback.data || '') : (message?.text || '').trim();
    const command = rawText.toLowerCase();

    const VIP_CHAT_ID = process.env.TELEGRAM_VIP_CHAT_ID
      ? Number(process.env.TELEGRAM_VIP_CHAT_ID)
      : 1258878024;
    const isPrivateVip = senderId === VIP_CHAT_ID && chatId === VIP_CHAT_ID && message?.chat?.type === 'private';
    const scanWindow = getVipScanWindow(isPrivateVip);
    const KEYBOARD_MENU = isPrivateVip ? {
      ...BASE_KEYBOARD_MENU,
      keyboard: [
        ...BASE_KEYBOARD_MENU.keyboard.slice(0, 2),
        [{ text: '/cuota' }, { text: '🔭 Próximas 48 h' }],
        [{ text: '🛡️ Picks Seguros' }]
      ]
    } : BASE_KEYBOARD_MENU;

    // 🔒 Candado de seguridad exclusivo: solo responde a Tavo Rodarte (1258878024) o ID configurado
    if (senderId !== VIP_CHAT_ID) {
      console.warn(`[Webhook] Intento no autorizado desde ID ${senderId} (${(isCallback ? callback.from : message?.from)?.first_name || 'Desconocido'})`);
      if (isCallback) await answerTelegramCallback(callback.id, 'Acceso restringido');
      await sendTelegramMessage(
        '⛔ *Acceso restringido.* Este asistente cuantitativo está configurado exclusivamente para uso administrativo VIP.',
        false,
        chatId
      );
      return res.status(200).send('OK');
    }

    // Si viene de un botón táctil en pantalla (callback), responder inmediatamente para retirar el reloj de arena
    if (isCallback) {
      await answerTelegramCallback(callback.id);
    }

    if (['/futuro', '/48h', '/72h', '🔭 próximas 48 h', 'próximas 48 h', 'proximas 48 h', '🔭 próximas 72 h', 'próximas 72 h', 'proximas 72 h'].includes(command)) {
      if (!isPrivateVip) {
        await sendTelegramMessage('El analisis de 48 horas solo esta disponible en tu chat privado VIP.', false, chatId);
        return res.status(200).send('OK');
      }
      if (futureScanRunning) {
        await sendTelegramMessage('Ya hay un analisis de 48 horas en curso. No se iniciaron nuevas consultas.', false, chatId, KEYBOARD_MENU);
        return res.status(200).send('OK');
      }
      const menuMsg = [
        `🔭 *PRÓXIMAS 48 HORAS — STATS-AI PRO*`,
        `Candidatos preliminares de alta probabilidad (calibrada >=65%, cuota real, consenso 2/3).`,
        ``,
        `_¿Qué deporte quieres explorar?_`
      ].join('\n');
      await sendTelegramMessage(menuMsg, false, chatId, INLINE_FUTURE_MENU);
      return res.status(200).send('OK');
    }

    // ==========================================
    // /futuro POR DEPORTE (callbacks futuro_*)
    // ==========================================
    let futureSports = null;
    let futureLabel = '';
    if (command === 'futuro_futbol') { futureSports = ['futbol']; futureLabel = '⚽ Fútbol'; }
    else if (command === 'futuro_nba') { futureSports = ['nba']; futureLabel = '🏀 NBA'; }
    else if (command === 'futuro_nfl') { futureSports = ['nfl']; futureLabel = '🏈 NFL'; }
    else if (command === 'futuro_all') { futureSports = ['futbol', 'nfl', 'nba']; futureLabel = '🌐 Todos (Fútbol + NFL + NBA)'; }

    if (futureSports) {
      if (!isPrivateVip) {
        await sendTelegramMessage('El analisis de 48 horas solo esta disponible en tu chat privado VIP.', false, chatId);
        return res.status(200).send('OK');
      }
      if (futureScanRunning) {
        await sendTelegramMessage('Ya hay un analisis de 48 horas en curso. No se iniciaron nuevas consultas.', false, chatId, KEYBOARD_MENU);
        return res.status(200).send('OK');
      }
      futureScanRunning = true;
      try {
        await sendTelegramMessage(`Explorando las proximas 48 horas de ${futureLabel}. Buscando probabilidad calibrada >=65% y combinacion opcional de dos partidos. Presupuesto ampliado: 60 peticiones de red, hasta 30 API-Football y reserva observada de 10; sin cambiar alertas ni registrar picks.`, false, chatId, KEYBOARD_MENU);
        const result = await scanFutureMultiSport({ sports: futureSports });
        await sendReport(formatFutureMultiSport(result), chatId, KEYBOARD_MENU);
      } catch (error) {
        await sendTelegramMessage(`No se completo el analisis de 48 horas: ${error.message}`, false, chatId, KEYBOARD_MENU);
      } finally {
        futureScanRunning = false;
      }
      return res.status(200).send('OK');
    }

    // ==========================================
    // DETECCIÓN DE FOTO / CAPTURA DE BOLETO O PARLAY
    // ==========================================
    const imageDocument = ['image/jpeg', 'image/png', 'image/webp'].includes(message?.document?.mime_type) ? message.document : null;
    if (message?.photo?.length || imageDocument) {
      const photo = imageDocument || message.photo[message.photo.length - 1];
      const botToken = process.env.TELEGRAM_BOT_TOKEN;
      await sendTelegramMessage('Leyendo boleto y contrastando cuotas prepartido (futbol, NBA, NFL, NCAAF, MLB)...', false, chatId, KEYBOARD_MENU);
      try {
        if (!botToken) throw new Error('Descarga de Telegram no configurada.');
        if (photo.file_size > 8 * 1024 * 1024) throw new Error('Envia una imagen de menos de 8 MB.');
        const fileRes = await fetchWithRetry(`https://api.telegram.org/bot${botToken}/getFile?file_id=${encodeURIComponent(photo.file_id)}`, {}, { retries: 0, timeoutMs: 4000 });
        const fileData = await fileRes.json();
        if (!fileRes.ok || !fileData.ok || !fileData.result?.file_path) throw new Error('Telegram no pudo entregar la imagen.');
        const imageRes = await fetchWithRetry(`https://api.telegram.org/file/bot${botToken}/${fileData.result.file_path}`, {}, { retries: 0, timeoutMs: 5000 });
        if (!imageRes.ok) throw new Error('No se pudo descargar la imagen.');
        const image = Buffer.from(await imageRes.arrayBuffer());
        if (image.length > 8 * 1024 * 1024) throw new Error('Envia una imagen de menos de 8 MB.');
        await respondWithLiveTicket({ imageBase64: image.toString('base64'), mimeType: imageDocument?.mime_type || 'image/jpeg', text: message.caption || '' }, chatId, KEYBOARD_MENU);
      } catch (error) {
        const reason = error.name === 'TimeoutError' ? 'El proveedor no respondio a tiempo.' : error.message;
        await sendTelegramMessage(`No se completo la lectura del boleto: ${reason}\nVuelve a intentar en un minuto. Si persiste, envia la captura como Archivo (sin comprimir) o usa /parlay con equipos, mercado y cuota.`, false, chatId, KEYBOARD_MENU);
      }
      return res.status(200).send('OK');
    }

    // ==========================================
    // OPCIÓN 1: /vip -> DESPLEGAR MENÚ DE DEPORTES
    // ==========================================
    if (command === '/vip' || command === '/cartelera' || command === '1' || command === 'vip' || command === 'cartelera') {
      const msg = [
        `👑 *PANEL VIP — SELECCIÓN DE CARTELERA*`,
        `¿Qué disciplina deportiva deseas escanear en tiempo real con los modelos cuantitativos?`,
        ``,
        `_Toca uno de los botones táctiles abajo para iniciar el escaneo:_`
      ].join('\n');

      await sendTelegramMessage(msg, false, chatId, INLINE_SPORT_MENU);
      return res.status(200).send('OK');
    }

    // ==========================================
    // EJECUCIÓN DE ESCANEO POR DEPORTE O GENERAL
    // ==========================================
    let targetSport = null;
    if (command === 'sport_futbol' || command === '/futbol' || command === '/soccer' || command === '/ligamx' || command === 'futbol') {
      targetSport = 'futbol';
    } else if (command === 'sport_nba' || command === '/nba' || command === '/basket' || command === '/baloncesto' || command === 'nba') {
      targetSport = 'nba';
    } else if (command === 'sport_nfl' || command === '/nfl' || command === '/ncaaf' || command === '/americano' || command === 'nfl') {
      targetSport = 'nfl';
    } else if (command === 'sport_mlb' || command === '/mlb' || command === '/beisbol' || command === 'mlb') {
      targetSport = 'mlb';
    } else if (command === 'sport_all' || command === '/todos' || command === '/all' || command === 'todos' || command === '/flash' || command === '/steam') {
      targetSport = 'all';
    }

    if (targetSport) {
      const sportNames = {
        futbol: '⚽ Fútbol (Liga MX y Europa)',
        nba: '🏀 Baloncesto NBA',
        nfl: '🏈 Fútbol Americano (NFL / NCAAF)',
        mlb: '⚾ Béisbol MLB',
        all: '🌟 Cartelera General Completa'
      };
      const sportLabel = sportNames[targetSport] || targetSport.toUpperCase();

      await sendTelegramMessage(
        isPrivateVip
          ? `⏳ *Escaneando ${sportLabel} | Próximas ${scanWindow.maxHoursAhead} h...*\n🔬 _Consultando calendarios y cuotas disponibles._`
          : `⏳ *Escaneando ${sportLabel} en tiempo real...*\n🔬 _Consultando cuotas Pinnacle en API-Sports, métricas avanzadas y simulación Monte Carlo 10k... Recibirás el análisis individual a continuación._`,
        false,
        chatId,
        KEYBOARD_MENU
      );

      try {
        const result = await runAlertEngine({ ...scanWindow, force: true, vip: true, sport: targetSport, skipAudit: true, targetChatId: chatId });
        if (result.sentCount === 0) {
          const reason = result.skipped
            ? `Escaneo sin despacho: ${result.skipped}.`
            : result.toSend?.length
              ? 'Hubo selecciones, pero no se confirmó su envío.'
              : 'No hubo selecciones aprobadas con los datos disponibles. Puede haber partidos sin cuota utilizable.';
          const warnings = result.scheduleWarnings?.length ? `\nCobertura parcial: ${result.scheduleWarnings.join('; ')}.` : '';
          await sendTelegramMessage(
            isPrivateVip
              ? `*${sportLabel} | Próximas ${scanWindow.maxHoursAhead} h*\n${reason}${warnings}`
              : `✅ *Mercado al día en ${sportLabel}:*\nNo se encontraron selecciones que superen los 5 Candados de Veto (+EV) en este momento o los partidos de hoy ya concluyeron.`,
            false,
            chatId,
            KEYBOARD_MENU
          );
        }
      } catch (err) {
        console.error('Error ejecutando runAlertEngine en webhook:', err);
        await sendTelegramMessage(
          `⚠️ *Aviso en escaneo (${sportLabel}):* ${err.message}`,
          false,
          chatId,
          KEYBOARD_MENU
        );
      }
      return res.status(200).send('OK');
    }

    // ==========================================
    // OPCIÓN 2: /cuota -> CONSULTAR SALDO APIS
    // ==========================================
    if (command === '/cuota' || command === '/quota' || command === '2' || command === 'cuota' || command === 'quota') {
      try {
        // Pool completo (2026-12-06): 1 /status por llave; cada /cuota
        // cuesta 1 request por llave del pool. La llave suspendida se
        // muestra, no se oculta (ver formatApiSportsPoolSection).
        const pool = await getApiSportsStatusAll();
        const keys = getOddsApiKeys();

        const msg = [
          `📊 *ESTADO OFICIAL DE CONSUMO DE APIS*`,
          ``,
          `🏛️ *API-Sports (Pinnacle & Bet365 Failover):*`,
          ...formatApiSportsPoolSection(pool),
          ``,
          `⚡ *The Odds API:*`,
          `• *Llaves configuradas:* \`${keys.length} llaves activas\``,
          `• *Capacidad total:* \`${(keys.length * 500).toLocaleString('en-US')} req/mes\``,
          ``,
          `🛡️ _Los boletos y el analisis de 48 horas bajo pedido comparten el saldo diario con las alertas._`
        ].join('\n');

        await sendTelegramMessage(msg, false, chatId, KEYBOARD_MENU);
      } catch (err) {
        console.error('Error consultando cuota:', err);
        await sendTelegramMessage(`⚠️ Error consultando saldo: ${err.message}`, false, chatId, KEYBOARD_MENU);
      }
      return res.status(200).send('OK');
    }

    // ==========================================
    // OPCIÓN 3: /cheatsheet -> RESUMEN ULTRA COMPACTO TOP PICKS
    // ==========================================
    if (command === '/cheatsheet' || command === 'cheatsheet' || command === '/hoja' || command === 'hoja' || command === '4') {
      await sendTelegramMessage('⏳ *Generando Cheatsheet VIP de Alto Impacto...*', false, chatId, KEYBOARD_MENU);
      try {
        const result = await runAlertEngine({ ...scanWindow, force: true, vip: true, sport: 'all', skipAudit: true, targetChatId: chatId, dryRun: true });
        const candidates = (result.toSend && result.toSend.length > 0) ? result.toSend : (result.approvedOpps || []);
        const todayStr = new Date().toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'America/Mexico_City' }).toUpperCase();
        const cheatsheetMsg = generateCheatsheetReport(candidates, todayStr);
        await sendTelegramMessage(cheatsheetMsg, false, chatId, KEYBOARD_MENU);
      } catch (err) {
        console.error('Error en cheatsheet:', err);
        await sendTelegramMessage(`⚠️ Error generando Cheatsheet: ${err.message}`, false, chatId, KEYBOARD_MENU);
      }
      return res.status(200).send('OK');
    }

    // ==========================================
    // OPCIÓN: /parlay -> AUDITORÍA FORENSE DE COMBINADAS
    // ==========================================
    if (command.startsWith('/parlay') || command === '/parlay' || command.startsWith('parlay') || command === 'parlay' || command === 'combinada' || command.startsWith('/combinada')) {
      const cleanArgs = rawText
        .replace(/^\/parlay\s*/i, '')
        .replace(/^parlay\s*/i, '')
        .replace(/^\/combinada\s*/i, '')
        .replace(/^combinada\s*/i, '')
        .trim();

      if (!cleanArgs) {
        const guideMsg = [
          `🎰 *AUDITOR DE PARLAYS Y COMBINADAS — STATS-AI PRO*`,
          `Contrasta partidos y cuotas prepartido de Pinnacle/Bet365: futbol (API-Football) y NBA, NFL, NCAAF, MLB (The Odds API).`,
          ``,
          `👉 *¿Cómo usarlo?*`,
          `Escribe \`/parlay\` con ambos equipos, fecha, seleccion y cuota individual. Maximo 8 selecciones.`,
          ``,
          `*Ejemplo:*`,
          `\`/parlay America vs Cruz Azul, 2026-11-02, America ML @ 1.90\``,
          ``,
          `📸 _También puedes enviar la foto o captura de tu ticket directamente aquí._`
        ].join('\n');

        await sendTelegramMessage(guideMsg, false, chatId, KEYBOARD_MENU);
        return res.status(200).send('OK');
      }

      await sendTelegramMessage('Contrastando tu boleto con cuotas publicadas en API-Sports...', false, chatId, KEYBOARD_MENU);
      try {
        await respondWithLiveTicket({ text: cleanArgs }, chatId, KEYBOARD_MENU);
      } catch (error) {
        await sendTelegramMessage(`No se pudo procesar el boleto: ${error.message}`, false, chatId, KEYBOARD_MENU);
      }
      return res.status(200).send('OK');
    }

    // ==========================================
    // OPCIÓN 4: /corte -> CORTE DE CAJA OFICIAL
    // ==========================================
    if (command === '/corte' || command === '3' || command === 'corte') {
      await sendTelegramMessage('⏳ *Generando Corte de Caja y Auditoría Oficial...*', false, chatId, KEYBOARD_MENU);
      try {
        const auditRes = await runDailyTelegramAudit({
          forceAudit: true,
          targetChatId: chatId,
          sendToTelegram: true
        });
        if (!auditRes.auditSent) {
          await sendTelegramMessage(
            'ℹ️ *Sin partidos finalizados ayer:* No hay selecciones pendientes de calificar o ya fueron reportadas con anterioridad.',
            false,
            chatId,
            KEYBOARD_MENU
          );
        }
      } catch (err) {
        console.error('Error en corte:', err);
        await sendTelegramMessage(`⚠️ Error generando corte de caja: ${err.message}`, false, chatId, KEYBOARD_MENU);
      }
      return res.status(200).send('OK');
    }

    // ==========================================
    // OPCIÓN: /seguros -> PICKS SEGUROS (solo chat privado VIP)
    // 2026-11-24: favoritos ML con probabilidad calibrada >= 55% y cuota
    // corta (1.13–1.50). NO son +EV; van con su propio registro aparte.
    // ==========================================
    if (command === '/seguros' || command === 'seguros' || command === '🛡️ picks seguros') {
      if (!isPrivateVip) {
        await sendTelegramMessage(
          '🛡️ *Picks Seguros* solo está disponible en el chat privado VIP.',
          false,
          chatId,
          KEYBOARD_MENU
        );
        return res.status(200).send('OK');
      }
      await sendTelegramMessage('⏳ *Buscando Picks Seguros...*\n🔬 _Favoritos con probabilidad alta del modelo y cuota corta._', false, chatId, KEYBOARD_MENU);
      try {
        const { picks, evaluated } = await getSafePicks();
        const todayStr = new Date().toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'America/Mexico_City' }).toUpperCase();
        await sendTelegramMessage(formatSafePicksMessage(picks, todayStr, evaluated), false, chatId, KEYBOARD_MENU);
        if (picks?.length) recordSafePicks(picks);
      } catch (err) {
        console.error('Error buscando Picks Seguros:', err);
        await sendTelegramMessage(`⚠️ Error buscando Picks Seguros: ${err.message}`, false, chatId, KEYBOARD_MENU);
      }
      return res.status(200).send('OK');
    }

    // ==========================================
    // MENÚ POR DEFECTO (/start, ayuda o cualquier otro texto)
    // ==========================================
    const menuMsg = [
      `👑 *PANEL DE CONTROL VIP — STATS-AI PRO*`,
      `👋 ¡Hola Tavo! Aquí tienes tus opciones de control:`,
      ``,
      `1️⃣ */vip* — Seleccionar deporte o cartelera general en tiempo real`,
      `2️⃣ */cheatsheet* — Hoja resumen compacta con Hit Rates (Top picks para redes)`,
      `3️⃣ */parlay* — Contrastar tu boleto con cuotas prepartido (futbol, NBA, NFL, NCAAF, MLB)`,
      `4️⃣ */corte* — Ver Corte de Caja y Rendimiento de las últimas 24h`,
      `5️⃣ */cuota* — Consultar saldo de requests (API-Sports y The Odds API)`,
      ...(isPrivateVip ? ['6. */futuro* — Explorar 48 horas multideporte y candidatos de alta probabilidad'] : []),
      ...(isPrivateVip ? ['7. */seguros* — Picks Seguros: favoritos con probabilidad alta y cuota corta (solo privado)'] : []),
      ``,
      `👉 *Toca cualquiera de los botones táctiles abajo en tu pantalla o manda foto de tu boleto.*`
    ].join('\n');

    await sendTelegramMessage(menuMsg, false, chatId, KEYBOARD_MENU);
    return res.status(200).send('OK');

  } catch (error) {
    console.error('Fallo no controlado en api/webhook:', error);
    // C5 (2026-11-16): se mantiene el 200 hacia Telegram (si no, reintenta),
    // pero el fallo se avisa al VIP en vez de tragarse solo con un log.
    try {
      const vipId = process.env.TELEGRAM_VIP_CHAT_ID ? Number(process.env.TELEGRAM_VIP_CHAT_ID) : 1258878024;
      await sendTelegramMessage(`⚠️ *TURNO FALLIDO — STATS-AI PRO*\n\nMotivo: \`webhook_error\`\n${String(error?.message || error).slice(0, 300)}`, false, vipId);
    } catch {}
    return res.status(200).send('OK'); // Telegram requiere siempre 200 para no reintentar
  }
}
