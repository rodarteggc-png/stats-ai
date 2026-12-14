import { observedNumber, observedOdds, probabilityPct } from './observations.js';
import { parsePickMarket } from './pickMarket.js';

// Releer el precio de la selección exacta antes de valorar o guardar un candidato.
export function priceRadarPick(opp, now = Date.now()) {
  const m = opp?.match;
  const age = now - Date.parse(m?.oddsFetchedAt);
  if (!m?.evidence || !(age >= 0 && age <= 900000) || !(Date.parse(m.gameDate) > now)
      || !probabilityPct(opp.prob) || m.conflictingPrice || m.isCompleted || m.isPostponed) return null;
  const market = m.market ?? {};
  const provider = market.bookmaker || market.provider || m.vegas?.provider;
  const source = /pinnacle|bet365/i.test(provider) ? 'market' : /draft\s*kings|espn\s*bet/i.test(provider) ? 'espn' : null;
  if (!source || /\bF5\b/i.test(opp.pick)) return null;
  const text = String(opp.pick).replace(/^más de /i,'OVER ').replace(/^menos de /i,'UNDER ');
  const pick = parsePickMarket(text,opp.type);
  const home = pick.team === m.home?.name;
  const away = pick.team === m.away?.name;
  let price;
  if (pick.kind === 'moneyline' && market.hasRealOdds && (home || away)) {
    price = home ? market.homeOdds : market.awayOdds;
  } else if (pick.kind === 'spread' && (home || away)) {
    const line = observedNumber(m.vegas?.spread ?? market.spreadHomeClose ?? market.homeSpreadPoint);
    if (line === null || pick.line !== (home ? line : -line)) return null;
    price = home ? market.homeSpreadOdds : market.awaySpreadOdds;
  } else if (pick.kind === 'total') {
    const line = observedNumber(m.vegas?.overUnder ?? market.totalClose);
    if (pick.line !== line || (['mlb','nfl','ncaaf'].includes(m.evidenceKind) &&
      !m.weather?.isDome && !Number.isFinite(m.weather?.windMph))) return null;
    price = pick.side === 'over' ? market.overOdds : market.underOdds;
  }
  const odds = observedOdds(price);
  if (odds === null) return null;
  return { ...opp, odds:odds.toFixed(2), oddsSource:source, oddsProvider:provider };
}
