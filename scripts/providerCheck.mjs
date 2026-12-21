// Lectura puntual en el servidor. Nunca serializar respuestas, excepciones ni URLs.
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

async function read(url, headers, fetcher) {
  try {
    const r = await fetcher(url, { headers, redirect: 'error', signal: AbortSignal.timeout(9000) });
    if (!r.ok) return { status: 'http_' + r.status };
    return { data: await r.json() };
  } catch {
    return { status: 'network_or_json_error' };
  }
}

export function statsEvidence(data, id) {
  if (data?.event_id !== id || !data.stats?.home || !data.stats.away) return { status: 'invalid' };
  const sides = [data.stats.home, data.stats.away];
  const corners = sides.every(s => Number.isInteger(s.corner_kicks) && s.corner_kicks >= 0);
  const xg = data.xg_estimated === false && sides.every(s =>
    s.xg?.estimated === false && Number.isFinite(s.xg.actual) && s.xg.actual >= 0);
  return { status: 'ok', corners, xg, estimated: data.xg_estimated === true };
}

async function checkStats(key, fetcher) {
  if (!key) return { status: 'missing' };
  const checks = {};
  // Partidos finalizados de referencia, incluido un caso con xG estimado.
  for (const [league, id] of Object.entries({ ligaMX: 655526, premier: 642951, ligaMXFemenil: 657411 })) {
    const r = await read('https://sports.bzzoiro.com/api/v2/events/' + id + '/stats/',
      { Authorization: 'Token ' + key }, fetcher);
    checks[league] = r.status ? { status: r.status } : statsEvidence(r.data, id);
    if (r.status && r.status !== 'http_404') break;
  }
  return checks;
}

export function hasPregameMarket(event, book, now) {
  const start = Date.parse(event?.startTime);
  const b = event?.bookmakerOdds?.[book];
  const market = b?.markets?.['101'];
  if (!event?.fixtureId || event.sportId !== 10 || event.tournamentId !== 17 ||
      event.statusId !== 0 || !(start > now) || event.trueStartTime ||
      b?.bookmakerIsActive !== true || b.suspended !== false || market?.marketActive !== true) return false;
  const outcomes = Object.values(market.outcomes ?? {});
  return outcomes.length === 3 && outcomes.every(o => {
    const p = o?.players?.['0'];
    return p?.active === true && Number.isFinite(p.price) && p.price > 1 && Date.parse(p.changedAt) <= now;
  });
}

async function checkOdds(key, fetcher) {
  if (!key) return { status: 'missing' };
  const get = (path, params = {}) => read('https://api.oddspapi.io/v4/' + path + '?' +
    new URLSearchParams({ ...params, apiKey: key }), {}, fetcher);
  const r = await get('account');
  if (r.status) return { status: r.status };
  const sub = r.data?.subscriptions?.find?.(s => s.is_active === true &&
    s.subscription_id && s.subscription_id === r.data.current_subscription_id);
  if (!sub) return { status: 'no_active_subscription_confirmed' };
  const books = ['pinnacle+30', 'pinnacle', 'bet365'].filter(b => sub.bookmakers?.[b]);
  const soccer = Array.isArray(sub.sport_ids) ? sub.sport_ids.includes(10) : null;
  const report = { status: 'account_ok', soccer, books, sample: 'skipped' };
  // Solo una consulta con saldo confirmado y reserva para el motor.
  if (!books.length || !soccer || !Number.isInteger(sub.request_limit) ||
      !Number.isInteger(sub.request_count) || sub.request_limit - sub.request_count <= 10) return report;
  const bookmaker = books[0];
  const result = await get('odds-by-tournaments', { bookmaker, tournamentIds: '17' });
  if (!Array.isArray(result.data)) return { ...report, sample: result.status ?? 'invalid' };
  const now = Date.now();
  const ids = result.data.filter(e => hasPregameMarket(e, bookmaker, now)).map(e => e.fixtureId);
  return { ...report, bookmaker, sample: 'received', rows: result.data.length, complete1X2: new Set(ids).size };
}

export async function checkProviders(env, fetcher = fetch) {
  const [bzzoiro, oddsPapi] = await Promise.all([
    checkStats(env.BZZOIRO_API_KEY?.trim(), fetcher),
    checkOdds(env.ODDSPAPI_API_KEY?.trim(), fetcher)
  ]);
  return { checkedAt: new Date().toISOString(), bzzoiro, oddsPapi };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href &&
    process.env.VERCEL_ENV === 'production' && process.env.VERCEL_GIT_COMMIT_REF === 'main' &&
    process.env.VERCEL_GIT_COMMIT_MESSAGE?.startsWith('[check-providers]')) {
  const report = await checkProviders(process.env);
  await writeFile('dist/provider-check.json', JSON.stringify(report));
}
