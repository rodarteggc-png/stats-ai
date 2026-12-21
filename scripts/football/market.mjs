import { instant, key, unique, validId } from './history.mjs';
import { request } from './sources.mjs';
import { removeVig } from '../../src/utils/marketMath.js';

// IDs de Bzzoiro. Resolver el ID de OddsPapi por categoría y torneo.
const competitions = new Map([
  ['england/premier-league',1],['spain/laliga',3],['spain/la-liga',3],
  ['italy/serie-a',4],['germany/bundesliga',5],['france/ligue-1',6],
  ['international-clubs/uefa-champions-league',7],['international-clubs/uefa-europa-league',8],
  ['portugal/liga-portugal',2],['netherlands/eredivisie',10],
  ['mexico/liga-mx-apertura',19],['mexico/liga-mx-clausura',20],
  ['usa/mls',18],['usa/nwsl',72],['brazil/brasileirao-serie-a',9],
]);
const aliases = new Map([['manutd','manchesterunited'],['manunited','manchesterunited'],
  ['mancity','manchestercity'],['tottenhamhotspur','tottenham'],['newcastleunited','newcastle'],
  ['wolverhamptonwanderers','wolves'],['brightonhovealbion','brighton'],['nottmforest','nottinghamforest']]);
function name(value,league) {
  const k = key(value);
  return league === 1 ? aliases.get(k) ?? k : k;
}

export function matchEvent(e, league, names, next) {
  if (!validId(e.participant1Id) || !validId(e.participant2Id) || e.participant1Id === e.participant2Id) return null;
  const home = name(names[e.participant1Id],league), away = name(names[e.participant2Id],league);
  if (!home || !away || home === away) return null;
  const found = next.filter(g=>g.league === league && g.time === instant(e.startTime) &&
    home === name(g.home,league) && away === name(g.away,league));
  return found.length === 1 ? found[0] : null;
}

// OddsPapi v4, mercado 101. El orden de las propiedades JSON no define el lado.
export function prices(e, book, now) {
  const start = instant(e?.startTime);
  const b = e?.bookmakerOdds?.[book], m = b?.markets?.[101];
  if (typeof e?.fixtureId !== 'string' || !e.fixtureId || e.sportId !== 10 || e.statusId !== 0 ||
    !(start > now) || e.trueStartTime || e.trueEndTime || b?.bookmakerIsActive !== true ||
    b.suspended !== false || m?.marketActive !== true || Object.keys(m.outcomes ?? {}).length !== 3) return null;
  const sides = [101,102,103].map(id=>m.outcomes[id]?.players?.[0]);
  if (!sides.every(p=>p?.active === true && Number.isFinite(p.price) && p.price>1 &&
    instant(p.changedAt)<=now && instant(p.changedAt)>0)) return null;
  const result = removeVig(sides.map(p=>p.price));
  if (!result || result.overround < 1 || result.overround > 1.25) return null;
  return {provider:'oddspapi',fixture:e.fixtureId,book,market:'1X2',period:'fulltime',line:null,
    observedAt:new Date(now).toISOString(),changedAt:sides.map(p=>new Date(instant(p.changedAt)).toISOString()),
    fair:result.probs.map(x=>Math.round(x*1e5)/1e5)};
}

export function permission(sub, now, pilot) {
  if (!sub?.sport_ids?.includes?.(10)) return 'no_soccer';
  const {request_limit:limit,request_count:used,last_request:last} = sub;
  if (![limit,used].every(Number.isSafeInteger) || used < 0 || used+3 > limit-15) return 'reserve';
  if (!pilot && used>0 && !(instant(last)<=now-8*3600000)) return 'cooldown';
  return null;
}

export async function odds(token,next,fetcher,clock=Date.now,pilot=false) {
  const coverage = {calls:0,billable:0,rows:0,valid:0,matched:0};
  const finish = (status,quotes = new Map())=>({coverage:{...coverage,status},quotes});
  if (!token || !next.length) return finish(!token?'missing':'no_upcoming_games');
  const get = (path,params = {}) => {
    coverage.calls++;
    if (path !== 'account') coverage.billable++;
    return request('https://api.oddspapi.io/v4/'+path+'?'+new URLSearchParams({...params,apiKey:token}),{},fetcher);
  };
  const account = await get('account');
  if (account.error) return finish(account.error);
  const sub = account.data?.subscriptions?.find?.(s=>s?.is_active === true && s.subscription_id &&
    s.subscription_id === account.data.current_subscription_id);
  const reason = permission(sub,clock(),pilot);
  if (reason) return finish(reason);
  const book = ['pinnacle+30','pinnacle','bet365'].find(b=>sub.bookmakers?.[b]);
  if (!book) return finish('no_book');
  coverage.book = book;
  const catalog = await get('tournaments',{sportId:10});
  if (!Array.isArray(catalog.data)) return finish(catalog.error ?? 'invalid_catalog');
  const active = [...new Set(next.map(g=>g.league))];
  const tournaments = new Map();
  for (const league of active) {
    const choices = catalog.data.filter(t=>validId(t?.tournamentId) &&
      competitions.get(t.categorySlug+'/'+t.tournamentSlug) === league);
    if (choices.length === 1) tournaments.set(choices[0].tournamentId,league);
    if (tournaments.size === 5) break;
  }
  coverage.leagues = [...tournaments.values()];
  if (!tournaments.size) return finish('no_tournament');
  const participants = await get('participants',{sportId:10});
  if (!participants.data || typeof participants.data !== 'object') return finish(participants.error ?? 'invalid_names');
  const events = await get('odds-by-tournaments',{bookmaker:book,tournamentIds:[...tournaments.keys()].join(',')});
  if (!Array.isArray(events.data)) return finish(events.error ?? 'invalid_events');
  const now = clock(), matched = [];
  coverage.rows = events.data.length;
  for (const e of unique(events.data.filter(e=>e?.fixtureId),e=>e.fixtureId)) {
    const league = tournaments.get(e.tournamentId);
    if (!league) continue;
    const quote = prices(e,book,now);
    if (!quote) continue;
    coverage.valid++;
    const game = matchEvent(e,league,participants.data,next);
    if (game) matched.push([game.id,quote]);
  }
  const quotes = new Map(unique(matched,row=>row[0]));
  coverage.matched = quotes.size;
  return finish(quotes.size?'ok':'unmatched',quotes);
}
