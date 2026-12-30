import {nbaState,nbaReasons} from './nbaStatus.js';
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
    if (!open(t,now) || blockReason(t,feed.games,now) || !probability(t.p) || !Object.hasOwn(labels,t.kind) ||
        !t.legs.every(l=>fresh(l.observedAt,now) && mxDay(when(l.start))===t.date)) return false;
    const stats=study(t.legs,feed.games);
    return stats?.p===t.p && stats.method===t.method && stats.without.every((v,i)=>t.without?.[i]===v);
  }).sort((a,b)=>a.date.localeCompare(b.date) ||
    Math.min(...a.legs.map(l=>when(l.start)))-Math.min(...b.legs.map(l=>when(l.start))) || a.id.localeCompare(b.id));
}

// El modelo y la comprobación de mercado tienen relojes independientes.
export function marketState(g,now) {
  if (!g || !fresh(g.observedAt,now) || !(when(g.start)>now)) return 'expired';
  if (g.sport==='nba') {
    const state=nbaState(g,now);
    return state==='ok' && now-when(g.observedAt)>10800000?'nba_model':state;
  }
  if (!spreadSport(g.sport)) return 'ok';
  const c=g.check, age=now-when(c?.at);
  if (when(c?.at)<when(g.observedAt) || !(age>=0 && age<(when(g.start)-now<=30*60000?5:15)*60000)) return 'unverified';
  if (c.status==='changed') return 'changed';
  if (c.status!=='observed' || !Number.isFinite(c.line) || c.event!==g.event ||
      c.start!==g.start || c.book!==g.book || JSON.stringify(c.ids)!==JSON.stringify(g.ids)) return 'unverified';
  return c.line===g.line?'ok':'moved';
}

export const reasons={...nbaReasons,nba_model:'modelo NBA de más de tres horas',expired:'datos vencidos o juego iniciado',changed:'cambio de evento u horario',
  moved:'cambió el hándicap',unverified:'hándicap sin confirmar',missing:'sin modelo compatible con el boleto original'};

export function blockReason(t,games,now) {
  for (const l of t.legs) {
    const g=games.find(x=>matches(x,l));
    if (!g) return 'missing';
    if (l.market==='spread' && l.line!==(l.side==='home'?g.line:-g.line)) return 'moved';
    const reason=marketState(g,now);
    if (reason!=='ok') return reason;
  }
  return null;
}

// Un juego compartido se cuenta una vez por boleto, también en mismo juego.
export function exposure(tickets) {
  const events=new Map(), selections=new Set();
  let total=0;
  for (const t of tickets) {
    const seen=new Set();
    for (const l of t.legs) {
      total++;
      selections.add(JSON.stringify([l.event,l.market,l.period,l.side,l.line]));
      if (seen.has(l.event)) continue;
      seen.add(l.event);
      const item=events.get(l.event)??{event:l.event,home:l.home,away:l.away,count:0};
      item.count++;
      events.set(l.event,item);
    }
  }
  const shared=[...events.values()].filter(x=>x.count>1).sort((a,b)=>b.count-a.count||a.event.localeCompare(b.event));
  return {tickets:tickets.length,games:events.size,total,unique:selections.size,shared};
}

export function quality(l,g,now) {
  const minutes=Math.floor((now-when(l.observedAt))/60000);
  const items=[(minutes>=60?Math.floor(minutes/60)+' h ':'')+minutes%60+' min desde el modelo'];
  if (l.sport==='football') items.push(g?.n?.length===2?'xG en '+g.n.join('/')+' partidos (local/visita)':'muestra pendiente');
  if (l.market==='spread') items.push(marketState(g,now)==='ok'?'hándicap revisado '+hourMX(when(g.check.at)):'hándicap pendiente');
  if (l.sport==='nba') items.push(marketState(g,now)==='ok'?
    'parte NBA '+hourMX(when(g.availability.officialAt))+' CDMX · '+(g.availability.startersListed?'titulares listados':'provisional, faltan titulares'):
    'disponibilidad sin confirmar');
  if (l.sport==='mlb') items.push('abridores del corte');
  if ((l.sport==='nba' || l.market==='spread') && !probability(g?.alternative?.p)) items.push('sin referencia adicional');
  if (probability(g?.alternative?.p)) {
    const p=l.side==='away'?1-g.alternative.p:g.alternative.p;
    items.push((g.alternative.kind==='defense'?'modelo defensivo ':'mercado sin margen al corte ')+pct(p));
  }
  return items.join(' · ');
}

// Cambiar una sola probabilidad, conservando lado, mercado y línea. No hay
// comparación para eventos correlacionados ni para selecciones sin referencia.
export function sensitivity(t,games) {
  if (t.method!=='independence' || new Set(t.legs.map(l=>l.event)).size!==t.legs.length) return [];
  return t.legs.flatMap((l,i)=>{
    const g=games.find(g=>matches(g,l));
    const alt=g?.alternative;
    if (!probability(alt?.p) || !probability(t.without[i]) || !['home','away'].includes(l.side)) return [];
    const market=l.sport==='nba' && l.market==='winner' && alt.kind==='market';
    const defense=spreadSport(l.sport) && l.market==='spread' && alt.kind==='defense' &&
      l.line===(l.side==='home'?g.line:-g.line);
    if (!market && !defense) return [];
    const p=round(t.without[i]*(l.side==='away'?1-alt.p:alt.p));
    if (!probability(p)) return [];
    return ['Con '+(defense?'el modelo defensivo':'el mercado sin margen del corte')+
      ' solo en la selección '+(i+1)+', el boleto pasa de '+pct(t.p)+' a '+pct(p)+'.'];
  });
}

// Vista adicional de los boletos originales. Primero los que generan menos
// conflictos. No cambia la muestra prospectiva ni busca una rentabilidad.
export function diversify(tickets) {
  const keys=t=>new Set(t.legs.flatMap(l=>['event:'+l.event,...[l.home,l.away].map(n=>l.sport+':'+norm(n))]));
  const overlaps=(a,b)=>[...a].some(k=>b.has(k));
  let pool=tickets.map(t=>({t,keys:keys(t)}));
  // En una jornada normal buscamos la mayor cantidad de boletos sin
  // cruces. Desempatar por menor número total de selecciones y luego ID.
  if (pool.length<=18) {
    pool.sort((a,b)=>a.t.id.localeCompare(b.t.id));
    let best=[],minimum=Infinity;
    function choose(i,used,chosen,total) {
      if (chosen.length+pool.length-i<best.length) return;
      if (i===pool.length) {
        if (chosen.length>best.length || (chosen.length===best.length && total<minimum)) {
          best=chosen;
          minimum=total;
        }
        return;
      }
      const {t,keys:next}=pool[i];
      if (!overlaps(next,used)) choose(i+1,new Set([...used,...next]),[...chosen,t],total+t.legs.length);
      choose(i+1,used,chosen,total);
    }
    choose(0,new Set(),[],0);
    return best;
  }
  const selected=[];
  while (pool.length) {
    for (const item of pool) item.conflicts=pool.filter(x=>overlaps(item.keys,x.keys)).length;
    pool.sort((a,b)=>a.conflicts-b.conflicts || a.t.legs.length-b.t.legs.length || a.t.id.localeCompare(b.t.id));
    const next=pool[0];
    selected.push(next.t);
    pool=pool.filter(x=>!overlaps(next.keys,x.keys));
  }
  return selected;
}

// P(falla i | acertaron las demás) y cambio marginal, usando el modelo
// conjunto también para combinaciones del mismo evento.
export function ticketAudit(t,games,now) {
  if (!open(t,now) || blockReason(t,games,now) || !t.legs.every(l=>fresh(l.observedAt,now))) return null;
  const stats=study(t.legs,games);
  if (!stats || stats.p!==t.p || stats.method!==t.method || stats.without.some((p,i)=>p!==t.without?.[i] || p<t.p)) return null;
  const impact=t.legs.map((l,i)=>({index:i,event:l.event,selection:selection(l),without:stats.without[i],
    conditionalLoss:round(1-stats.p/stats.without[i]),gainPP:round(100*(stats.without[i]-stats.p)),
    dependent:t.legs.some((other,j)=>j!==i && other.event===l.event)}));
  const max=Math.max(...impact.map(x=>x.gainPP));
  return {impact,largest:impact.filter(x=>x.gainPP===max).map(x=>x.index),
    method:stats.method,approved:false,offeredOdds:null,ev:null};
}

export function customStudy(legs,games,now) {
  if (!Array.isArray(legs) || legs.length<2 || legs.length>4 || !legs.every(l=>when(l?.start)>now && fresh(l?.observedAt,now)) ||
      new Set(legs.map(l=>mxDay(when(l.start)))).size!==1) return null;
  const stats=study(legs,games);
  if (!stats) return null;
  const ticket={legs,...stats};
  const audit=ticketAudit(ticket,games,now);
  return audit?{...ticket,audit}:null;
}
