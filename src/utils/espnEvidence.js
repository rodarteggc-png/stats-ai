// El entero americano identifica el precio. El decimal redondeado solo es presentación.
import {observedNumber} from './observations.js';
import {parsePickMarket} from './pickMarket.js';

export function american(value) {
  const n=observedNumber(value);
  return Number.isSafeInteger(n) && Math.abs(n)>=100 ? n : null;
}

export function decimal(value) {
  const n=american(value);
  return n===null ? null : n>0 ? 1+n/100 : 1+100/Math.abs(n);
}

// Solo metadatos de los mercados principales. No persistir URLs ni cuerpos del proveedor.
export function espnBook(odds, closingOnly=false) {
  if (!odds) return null;
  const book={provider:odds.provider?.name ?? odds.provider?.displayName ?? null};
  for (const [market,group,sides] of [
    ['total',odds.total,['over','under']],['spread',odds.pointSpread,['home','away']],
    ['moneyline',odds.moneyline,['home','away','draw']]
  ]) {
    book[market]={};
    for (const side of sides) {
      const node=group?.[side];
      const point=!closingOnly && node?.current?.odds!=null ? node.current : node?.close;
      const flat=market==='moneyline' && !closingOnly ? odds[side+'TeamOdds']?.moneyLine : null;
      const price=american(point?.odds ?? flat);
      if (price===null) continue;
      let line=null;
      if (market!=='moneyline') {
        const text=String(point.line ?? '').trim();
        if (market==='total' && /^[ou]/i.test(text) && text[0].toLowerCase()!==side[0]) continue;
        line=observedNumber(market==='total'?text.replace(/^[ou]\s*/i,''):text);
        if (line===null) continue;
      }
      book[market][side]={line,american:price};
    }
  }
  return book;
}

export const sameBook=(a,b)=>typeof a==='string' && !!a.trim() && typeof b==='string' &&
  (a===b || [a,b].every(name=>/^draft\s?kings$/i.test(name)));

export function teamLabel(name,sport) {
  return sport==='ncaaf' ? name?.replace(/^#\d{1,3}\s+/,'') : name;
}

export function espnSelection(pick,book,game) {
  const m=parsePickMarket(pick.pick,pick.type,pick.market);
  if (!book?.[m.kind] || !['total','spread','moneyline'].includes(m.kind)) return null;
  const sport=pick.evidence?.sport ?? pick.match?.evidence?.sport;
  const teams=String(game).split(' vs ').map(n=>teamLabel(n,sport));
  if (teams.length!==2 || !teams[0] || !teams[1] || teams[0]===teams[1]) return null;
  const team=teamLabel(m.team,sport);
  const side=m.side ?? (teams[0]===team?'home':teams[1]===team?'away':null);
  const point=book[m.kind][side];
  if (!point || point.line!==(m.line ?? null)) return null;
  return {market:m.kind,side,...point};
}

export function entryPrice(pick) {
  const match=pick.match;
  if (pick.oddsSource!=='espn' || !sameBook(pick.oddsProvider,match?.espnBook?.provider)) return null;
  const game=pick.game ?? (match.home?.name+' vs '+match.away?.name);
  const price=espnSelection(pick,match.espnBook,game);
  if (!price || Number(decimal(price.american).toFixed(2))!==Number(pick.odds)) return null;
  return price;
}

export function leagueOf(evidence) {
  return ({nba:'nba',nfl:'nfl',ncaaf:'college-football',mlb:'mlb'})[evidence?.sport]
    ?? (evidence?.sport==='soccer'?evidence.espnLeague:null);
}

export function teamIds(evidence) {
  // Los IDs nativos de MLB no pertenecen al catálogo ESPN.
  return evidence?.espnTeamIds ?? (evidence?.sport==='mlb'?null:evidence?.teams?.map(t=>t.id));
}

export function verifiedIdentity(row,obs) {
  const ev=row.evidence, ids=teamIds(ev);
  const league=leagueOf(ev);
  if (!league || (ev.espnLeague && ev.espnLeague!==league) || league!==obs?.espnLeague || !ev.espnEventId || ev.espnEventId!==obs.eventId ||
      !Array.isArray(ids) || ids.length!==2 || !Array.isArray(obs.teamIds) || obs.teamIds.length!==2 ||
      String(ids[0])===String(ids[1])) return false;
  const original=String(row.game).split(' vs '), names=String(obs.observedGame).split(' vs ');
  return original.length===2 && names.length===2 && ids.every((id,i)=>
    /^[1-9]\d*$/.test(id) && String(id)===String(obs.teamIds[i]) && names[i] &&
    teamLabel(original[i],ev.sport)===teamLabel(names[i],ev.sport));
}

// En registros anteriores sin IDs en la segunda lectura solo vale el texto exacto.
export function sameEvent(row,obs) {
  if (!obs) return false;
  if (row.evidence?.espnLeague || Object.hasOwn(row,'espnPrice') || (obs.teamIds && teamIds(row.evidence)))
    return verifiedIdentity(row,obs);
  return row.game===obs.observedGame;
}

export function samePrice(row,q) {
  if (!Number.isFinite(row.placedOdds) || !Number.isFinite(q?.closingOdds)) return false;
  if (!Object.hasOwn(row,'espnPrice')) return !row.evidence?.espnLeague && row.placedOdds.toFixed(2)===q.closingOdds.toFixed(2);
  const p=row.espnPrice;
  if (!p || !Number.isSafeInteger(p.american) || !['total','moneyline','spread'].includes(p.market)) return false;
  const expected=parsePickMarket(row.pick,row.type,row.market);
  if (row.selection!==(expected.team ?? expected.side) || expected.kind!==p.market) return false;
  const parsed=espnSelection(row,{[p.market]:{[p.side]:p}},row.game);
  return !!parsed && p.market===row.market && p.line===(row.line??null) &&
    q.market===p.market && q.period==='full_game' && q.closingLine===p.line &&
    p.side===q.side && p.american===q.closingAmerican &&
    decimal(p.american)===row.placedOdds && row.placedOdds===q.closingOdds;
}
