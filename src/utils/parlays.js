// Piloto prospectivo. Los precios de los mercados sencillos nunca son el precio del boleto.
export const version = 'parlay-shadow-v1';
export const day = 86400000;
export const when = s => typeof s === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(s) ? Date.parse(s) : NaN;
export const iso = ms => new Date(ms).toISOString();
export const mxDay = ms => new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Mexico_City'}).format(ms);
export const hourMX = ms => new Intl.DateTimeFormat('es-MX',{timeZone:'America/Mexico_City',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(ms);
export const pct = p => Number.isFinite(p) ? (p*100).toFixed(1)+'%' : 'pendiente';
export const probability = p => Number.isFinite(p) && p>0 && p<1;
export const round = n => Math.round(n*1e6)/1e6;
export const labels = {double:'Doble',triple:'Triple',four:'Cuádruple',same:'Mismo juego',mixed:'Mixto',nba:'Doble NBA',nfl:'Doble NFL',ncaaf:'Doble NCAAF',mlb:'Doble MLB'};
export const sports={football:'Fútbol',nba:'NBA',nfl:'NFL',ncaaf:'NCAAF',mlb:'MLB'};
export const spreadSport=s=>s==='nfl'||s==='ncaaf';
export const duo=t=>[...new Set(t.legs.map(l=>l.sport))].sort().join('+');
export const pairName=key=>key.split('+').map(s=>sports[s]).join(' + ');
export const title=t=>t.kind==='mixed'?'Mixto · '+pairName(duo(t)):labels[t.kind];
export const norm = s => typeof s === 'string' ? s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]/g,'') : '';
export const fresh = (at,now) => when(at)<=now && now-when(at)<day;
export const open = (ticket,now) => Array.isArray(ticket?.legs) && ticket.legs.length>=2 && ticket.legs.every(l=>when(l?.start)>now);
export const matches = (a,b) => a.event===b.event && a.sport===b.sport && a.league===b.league &&
  a.start===b.start && a.home===b.home && a.away===b.away;

export function selection(l) {
  if (l.market==='goals') return 'Más de 1.5 goles';
  const name = l.side==='home'?l.home:l.side==='away'?l.away:'Empate';
  if (l.market==='spread') return name+' '+(l.line>0?'+':'')+l.line+' puntos';
  return name+(l.market==='dc'?' o empate':'');
}

export function leg(game,market,side) {
  if (!game || !Object.hasOwn(sports,game.sport) || !['home','away','draw','over'].includes(side)) return null;
  const i = {home:0,draw:1,away:2}[side];
  let p, line=null;
  if (market==='spread' && spreadSport(game.sport) && [0,2].includes(i) &&
      Number.isFinite(game.line) && Math.abs(game.line%1)===0.5) {
    line=side==='home'?game.line:-game.line;
    p=game.model?.[i];
  } else if (market==='winner' && !spreadSport(game.sport) && i!=null && (game.sport==='football'||side!=='draw')) p=game.model?.[i];
  else if (game.sport==='football') {
    if (market==='dc' && [0,2].includes(i)) p=game.model?.[i]+game.model?.[1];
    if (market==='goals' && side==='over' && validRates(game.rates)) {
      const sum=game.rates[0]+game.rates[1];
      p=1-Math.exp(-sum)*(1+sum);
      line=1.5;
    }
  }
  if (!probability(p) || !probability(round(p))) return null;
  const {event,sport,league,start,home,away,source,observedAt,ids}=game;
  return {event,sport,league,start,home,away,source,observedAt,ids,market,side,line,p:round(p),
    ...(game.starters?{starters:game.starters}:{}),
    period:sport==='football'?'90min':sport==='mlb'?'incl_extra':'incl_ot'};
}

function validRates(r) {
  return Array.isArray(r) && r.length===2 && r.every(x=>Number.isFinite(x)&&x>=0&&x<=15);
}

// Soporte cerrado. P(doble oportunidad y más de 1.5) descuenta 0-0 y 1-0 (o 0-1).
// P(victoria y más de 1.5) solo descuenta el triunfo por un gol a cero.
export function joint(legs, games) {
  if (!Array.isArray(legs) || legs.length<1 || legs.length>8) return null;
  const groups=new Map();
  for (const l of legs) {
    if (!l?.event || !probability(l.p)) return null;
    const group=groups.get(l.event)??[];
    group.push(l);
    groups.set(l.event,group);
  }
  let p=1;
  const used=new Set();
  for (const [event,list] of groups) {
    const candidates=games.filter(g=>g.event===event);
    const g=candidates[0];
    if (candidates.length!==1 || !list.every(l=>{
      const check=leg(g,l.market,l.side);
      return check && matches(g,l) && check.observedAt===l.observedAt && check.source===l.source &&
        JSON.stringify(check.ids)===JSON.stringify(l.ids) && JSON.stringify(check.starters)===JSON.stringify(l.starters) && check.p===l.p && check.line===l.line && check.period===l.period;
    })) return null;
    for (const team of [g.home,g.away]) {
      const id=g.sport+'|'+norm(team);
      if (!norm(team) || used.has(id)) return null;
      used.add(id);
    }
    if (list.length===1) {p*=list[0].p;continue;}
    const goal=list.find(l=>l.market==='goals');
    const base=list.find(l=>['dc','winner'].includes(l.market));
    if (list.length!==2 || !base || !goal || g.sport!=='football' || !validRates(g.rates)) return null;
    const [h,a]=g.rates;
    const single=base.side==='home'?h:base.side==='away'?a:0;
    const zero=base.market==='dc'||base.side==='draw'?1:0;
    const both=base.p-Math.exp(-h-a)*(single+zero);
    if (!probability(both) || both>Math.min(base.p,goal.p)+0.00002 || both<base.p+goal.p-1-0.00002) return null;
    p*=both;
  }
  return probability(round(p))?round(p):null;
}

export function study(legs,games) {
  const p=joint(legs,games);
  if (!p || legs.length<2) return null;
  const without=legs.map((_,i)=>joint(legs.filter((_,j)=>j!==i),games));
  if (without.some(x=>!probability(x))) return null;
  return {p,without,method:new Set(legs.map(l=>l.event)).size===legs.length?'independence':'score',
    offeredOdds:null,ev:null,stake:null,approved:false};
}

export function comparePrice(p, input) {
  if (!probability(p) || !/^\d{1,4}([.,]\d{1,4})?$/.test(String(input??''))) return null;
  const odds=Number(String(input).replace(',','.'));
  if (!(odds>1)) return null;
  return {odds,required:1/odds,margin:p-1/odds,verified:false};
}

export function currentTickets(feed,now=Date.now()) {
  if (feed?.version!==version || !fresh(feed.asOf,now) || !Array.isArray(feed.tickets)) return [];
  if (!Array.isArray(feed.games)) return [];
  return feed.tickets.filter(t=>{
    if (!open(t,now) || !probability(t.p) || !Object.hasOwn(labels,t.kind) ||
        !t.legs.every(l=>fresh(l.observedAt,now) && mxDay(when(l.start))===t.date)) return false;
    const stats=study(t.legs,feed.games);
    return stats?.p===t.p && stats.method===t.method && stats.without.every((v,i)=>t.without?.[i]===v);
  });
}
