// Comparador de solo lectura. Se consultan exclusivamente las páginas públicas
// de resultados de ScoresAndOdds. Ningún enlace de las casas se sigue o guarda.
import {american,decimal,leagueOf,teamIds,teamLabel} from '../src/utils/espnEvidence.js';
import {parsePickMarket} from '../src/utils/pickMarket.js';
import {when as instant} from '../src/utils/parlays.js';

const host='https://www.scoresandodds.com';
export const books=new Set(['bet365','betmgm','draftkings','caesars','fanduel','fanatics','betrivers','espnbet','pinnacle']);
const sports=new Set(['nba','nfl','ncaaf','mlb']);
const clean=value=>String(value??'').replace(/&amp;/g,'&').replace(/&#(?:39|x27);/g,"'").trim().replace(/\s+/g,' ');
const attr=(text,name)=>text.match(new RegExp('\\b'+name+'="([^"]*)"'))?.[1];
const sidePairs={over:'under',under:'over',home:'away',away:'home'};

export function selection(row) {
  const sport=row.evidence?.sport;
  const ids=teamIds(row.evidence);
  const teams=String(row.game).split(' vs ').map(n=>teamLabel(n,sport));
  const event=row.evidence?.espnEventId;
  const m=parsePickMarket(row.pick,row.type,row.market);
  if (row.source!=='shadow' || row.origin!=='shadow' || !sports.has(sport) ||
      !/^[1-9]\d*$/.test(event) || (row.evidence.espnLeague && leagueOf(row.evidence)!==row.evidence.espnLeague) ||
      !Array.isArray(ids) || ids.length!==2 || !ids.every(i=>/^[1-9]\d*$/.test(i)) || String(ids[0])===String(ids[1]) ||
      teams.length!==2 || !teams.every(Boolean) || teams[0]===teams[1] ||
      !['moneyline','total','spread'].includes(m.kind) || m.kind!==row.market || m.isThreeWay ||
      (m.line??null)!==row.line || (m.side??m.team)!==row.selection ||
      /\b(half|quarters?|[1-4]q|q[1-4]|[12]h|periodo|parcial|cuarto|mitad|tiempo|inning|set|team total|f5)\b/i.test(row.pick+' '+row.type)) return null;
  const side=m.side ?? ['home','away'][teams.indexOf(teamLabel(m.team,sport))];
  if (!sidePairs[side] || (m.kind!=='moneyline' && !Number.isFinite(row.line))) return null;
  return {sport,event,ids,teams,market:m.kind,side,line:row.line};
}

function dateKey(kickoff) {
  return new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'}).format(new Date(kickoff));
}

export function findListing(html,info,start) {
  const matches=[];
  for (const item of html.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/g)) {
    let e;
    try { e=JSON.parse(item[1]); } catch { continue; }
    if (e['@type']!=='SportsEvent' || e.eventStatus!=='https://schema.org/EventScheduled' ||
        instant(e.startDate)!==start || !Number.isSafeInteger(e.identifier) || e.identifier<1 ||
        !['homeTeam','awayTeam'].every((key,i)=>{
          const t=e[key],nickname=clean(t?.name).replace(/^[A-Z0-9]+ /,'');
          return t?.sport===info.sport.toUpperCase() && nickname && info.teams[i].endsWith(' '+nickname);
        })) continue;
    const prefix=host+'/'+info.sport+'/';
    if (typeof e.url==='string' && e.url.startsWith(prefix) && /^[a-z0-9-]+-vs-[a-z0-9-]+$/.test(e.url.slice(prefix.length)))
      matches.push({id:String(e.identifier),url:e.url});
  }
  return matches.length===1?matches[0]:null;
}

function readSide(cell,kind,side) {
  const text=cls=>{
    const tags=[...cell.matchAll(/<(span|small) class="(data-value|data-odds|data-moneyline)">([^<>]+)<\/\1>/g)].filter(m=>m[2]===cls);
    return tags.length===1?clean(tags[0][3]):null;
  };
  const price=american(text(kind==='moneyline'?'data-moneyline':'data-odds'));
  if (price===null) return null;
  if (kind==='moneyline') return {price,line:null};
  const raw=text('data-value');
  if (!raw) return null;
  if (kind==='total' && (raw[0].toLowerCase()!==side[0] || !/^[ou]\d+(?:\.\d+)?$/i.test(raw))) return null;
  if (kind==='spread' && !/^[+-]?\d+(?:\.\d+)?$/.test(raw)) return null;
  const line=Number(kind==='total'?raw.slice(1):raw);
  return Number.isFinite(line)?{price,line}:null;
}

// Se conservan las celdas vacías para que no se desplacen las columnas.
// Exigir una tabla completa, dos filas, horario, título y orientación del partido.
export function parseBoard(html,info,start,id) {
  const title=html.match(/<h1>([^<]+)<\/h1>/)?.[1];
  const [home,away]=info.teams;
  if (clean(title)!==away+' @ '+home+' Lines and Odds') return null;
  const key='odds-table-'+info.market+'--'+id;
  const tables=[...html.matchAll(/<table\b[^>]*class="odds-table game-table [^"]*"[^>]*>([\s\S]*?)<\/table>/g)]
    .map(m=>m[1]).filter(t=>t.includes('id="'+key+'"'));
  if (tables.length!==1) return null;
  const head=tables[0].split('</thead>')[0];
  const columns=[...head.matchAll(/<th class="book-logo">([\s\S]*?)<\/th>/g)].map(m=>attr(m[1],'alt'));
  if (!columns.length || !columns.every(Boolean) || new Set(columns).size!==columns.length) return null;
  const bodies=tables[0].split('<tbody id="'+key+'"');
  if (bodies.length!==2) return null;
  const body=bodies[1].split('</tbody>')[0];
  const date=body.match(/<td class="game-time"[^>]*>\s*<a [^>]*data-role="localtime"[^>]*>/)?.[0];
  if (!date || instant(attr(date,'data-value'))!==start) return null;
  const rows=[...body.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(m=>m[1]);
  if (rows.length!==2) return null;
  const cells=[];
  for (const [i,row] of rows.entries()) {
    const label=clean(row.match(/class="team-name">\s*<a [^>]*aria-label="([^"]+)"/)?.[1]);
    const team=i?home:away;
    if (!label || !(team===label || team.startsWith(label+' ') || team.endsWith(' '+label))) return null;
    const prices=[...row.matchAll(/<td class="game-odds"[^>]*>([\s\S]*?)<\/td>/g)].map(m=>m[1]);
    if (prices.length!==columns.length) return null;
    cells.push(prices);
  }
  const quotes=[], moved=[], missing=[];
  const idx=['over','away'].includes(info.side)?0:1;
  for (const [i,book] of columns.entries()) {
    if (!books.has(book)) continue;
    const a=readSide(cells[idx][i],info.market,info.side);
    const b=readSide(cells[1-idx][i],info.market,sidePairs[info.side]);
    if (!a || !b || b.line!==(info.market==='spread'?-a.line:a.line)) { missing.push(book); continue; }
    if (a.line!==info.line) { moved.push({book,line:a.line}); continue; }
    quotes.push({book,american:a.price,oppositeAmerican:b.price});
  }
  return {quotes,moved,missing};
}

export function quoteProbability(q) {
  const a=decimal(q.american),b=decimal(q.oppositeAmerican);
  if (!a || !b) return null;
  return b/(a+b);
}

export function boardReader(fetchImpl=fetch,clock=Date.now) {
  const cache=new Map();
  const read=url=>{
    if (!cache.has(url)) cache.set(url,(async()=>{
      const response=await fetchImpl(url,{redirect:'error',signal:AbortSignal.timeout(6500)});
      if (!response.ok) throw Error('http'+response.status);
      const html=await response.text(), received=clock();
      const age=response.headers.get('age');
      const date=Date.parse(response.headers.get('date'));
      if ((age!==null && (!/^\d+$/.test(age) || Number(age)>900)) ||
          (Number.isFinite(date) && (received-date>900000 || date-received>60000))) throw Error('stale');
      return {html,received};
    })());
    return cache.get(url);
  };
  return async row=>{
    const info=selection(row),start=instant(row.gameDate);
    if (!info || !(start>clock())) return {reason:'ineligible'};
    try {
      const list=await read(host+'/'+info.sport+'?date='+dateKey(start));
      const match=findListing(list.html,info,start);
      if (!match) return {reason:'unmatchedEvent'};
      const {html,received}=await read(match.url);
      if (!(instant(row.timestamp)<=received && received<start && clock()<start)) return {reason:'invalidTime'};
      const board=parseBoard(html,info,start,match.id);
      if (!board) return {reason:'unconfirmedBoard'};
      return {...board,boardId:match.id,capturedAt:new Date(received).toISOString()};
    } catch(e) {
      return {reason:/^(http\d{3}|stale)$/.test(e.message)?e.message:'feedUnavailable'};
    }
  };
}
