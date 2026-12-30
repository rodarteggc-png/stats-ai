import {liveBoard} from './parlayLines.js';
import board from '../../public/parlays.json' with {type:'json'};
import stats from '../../public/parlay-performance.json' with {type:'json'};
import {labels,title,pairName,sports,selection,pct,hourMX,mxDay,day,norm,currentTickets,comparePrice,when,fresh,diversify,sensitivity,exposure,quality,marketState,blockReason,reasons} from '../../src/utils/parlays.js';
import {auditParlayLegs} from '../../src/utils/parlayAuditor.js';

const help = [
  '*/parlay* · Laboratorio privado',
  'Usa 2, 3, 4, futbol, nba, nfl, ncaaf, mlb, mixto o mismo. Añade hoy, mañana o una fecha AAAA-MM-DD para filtrar en CDMX.',
  'Para combinar dos deportes usa /parlay mixto seguido de sus nombres. Consulta /parlay cobertura para ver las fuentes disponibles.',
  'Para revisar un boleto usa /parlay validar ID seguido de la cuota decimal total si la tienes.',
  'También puedes enviar foto o texto con equipos, fecha CDMX, mercado y selección. No incluyas datos personales.',
  '/parlay diversos · Sin partidos ni equipos repetidos.',
  '/parlay ia · Acceso para otro chat.',
  '/parlay riesgo · Partidos compartidos en la jornada.',
  '/parlay historial · Seguimiento separado del récord oficial.'
].join('\n');
const safe = t=>String(t).replace(/[_*`[\]<>\r\n]/g,'').slice(0,95);
const fmt = ms=>mxDay(ms)+' '+hourMX(ms);
const terms = 'Experimental · Sin cuota conjunta verificada. Sin recomendación de importe.';

export async function digestLive() {
  const feed=await liveBoard(board);
  return digest(Date.now(),feed);
}

export async function menuLive(input) {
  if (/^(ayuda|help|historial|ia)\b/i.test(input)) return menu(input);
  const feed=await liveBoard(board);
  return menu(input,Date.now(),feed);
}

export async function auditLiveModel(selections) {
  if (!selections.some(s=>s.market==='spread' || !s.sport || s.sport==='nba')) return auditModel(selections);
  const feed=await liveBoard(board);
  return auditModel(selections,Date.now(),feed);
}

function risks(slate) {
  const r=exposure(slate);
  return [r.tickets+' boletos · '+r.games+' partidos · '+r.unique+' selecciones distintas de '+r.total,
    ...r.shared.map(v=>safe(v.home)+' vs '+safe(v.away)+' aparece en '+v.count+' de '+r.tickets),
    r.shared.length?'Los boletos comparten riesgo.':'Sin partidos compartidos entre boletos.'].join('\n');
}

function details(t,price,feed,now) {
  const lines=[t.kind ? '*'+title(t)+'* · '+t.date+' · '+t.id : '*Boleto leído*'];
  t.legs.forEach((l,i)=>{
    lines.push((i+1)+'. '+sports[l.sport]+' · '+safe(l.home)+' vs '+safe(l.away)+' · '+fmt(when(l.start)),
      safe(selection(l))+' · '+pct(l.p)+' · Sin esta selección '+pct(t.without[i]),
      'Datos de '+safe(l.source)+' · '+fmt(when(l.observedAt))+' CDMX',
      quality(l,feed.games.find(g=>g.event===l.event),now));
  });
  lines.push('Acierto estimado '+pct(t.p)+' · Riesgo de perder '+pct(1-t.p),
    'Equilibrio teórico ≈ '+(1/t.p).toFixed(3)+' · '+
    (t.method==='score'?'Marcadores conjuntos':'Independencia supuesta'));
  if (Number.isFinite(t.initial) && t.initial!==t.p) lines.push('Estimación inicial '+pct(t.initial));
  lines.push(...sensitivity(t,feed.games));
  if (price!=null) {
    const comparison=comparePrice(t.p,price);
    lines.push(comparison?'Cuota indicada '+comparison.odds+' sin verificar · Exige '+pct(comparison.required)+' de acierto.':
      'Cuota total inválida. Usa formato decimal.');
  }
  return lines.join('\n');
}

export function auditModel(selections,now=Date.now(),feed=board) {
  if (selections.length<2) return '';
  const t=auditParlayLegs(selections,feed,now);
  return t ? [details(t,selections.combinedOdds,feed,now),'Confirma la transcripción, las fechas en CDMX y el mercado.',terms].join('\n') :
    'Sin estimación conjunta. Revisa fecha CDMX, equipos, mercado o cobertura. No se sustituyen selecciones.';
}

// null delega el texto libre al lector de boletos existente, nunca las consultas del menú.
export function menu(input,now=Date.now(),feed=board,performance=stats) {
  const args=input.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const cmd=norm(args[0]);
  if (['ayuda','help'].includes(cmd)) return help;
  if (cmd==='historial') {
    const t=performance.total;
    return ['*Historial experimental*',t.registered+' registrados · '+t.confirmed+' con publicación acreditada',
      t.settled+' resueltos · '+t.pending+' pendientes',
      ...Object.entries(performance.byKind).map(([k,r])=>labels[k]+' · '+r.wins+' aciertos de '+r.settled+' resueltos · '+r.pending+' pendientes'),
      ...Object.entries(performance.byPair??{}).map(([k,r])=>'  '+pairName(k)+' · '+r.settled+' resueltos de '+r.registered),
      'Retorno sin calcular por falta de cuotas y montos verificados.'].join('\n');
  }
  if (cmd==='ia') return 'Consulta de solo lectura para otro chat · https://stats-ai-pi.vercel.app/api/ia\nInstrucciones · https://stats-ai-pi.vercel.app/llms.txt';
  const active=currentTickets(feed,now);
  if (cmd==='cobertura') {
    if (!fresh(feed.asOf,now)) return 'Corte vencido. Espera la siguiente actualización.';
    return ['*Partidos con modelo vigente* · '+fmt(when(feed.asOf))+' CDMX',
      ...Object.entries(sports).map(([key,name])=>{
        const count=feed.games.filter(g=>g.sport===key && marketState(g,now)==='ok').length;
        return name+' · '+count;
      }), 'Mixtos disponibles · '+active.filter(t=>t.kind==='mixed').length,
      ...(feed.paused??[]).filter(t=>t.legs.every(l=>when(l.start)>now)).map(t=>
        'Suspendido · '+t.date+' · '+t.id+' · '+reasons[blockReason(t,feed.games,now)]),terms].join('\n');
  }
  if (cmd==='validar') {
    if (!args[1]) return 'Usa /parlay validar ID y, opcionalmente, la cuota total decimal del boleto.';
    const match=active.find(t=>t.id===args[1]);
    if (!match && fresh(feed.asOf,now)) {
      const t=[...feed.tickets,...(feed.paused??[])].find(t=>t.id===args[1] && t.legs.every(l=>when(l.start)>now));
      const reason=t?blockReason(t,feed.games,now):feed.withdrawn?.some(r=>r.id===args[1] && when(r.end)>now)?'missing':null;
      if (reason) return 'Boleto suspendido · '+reasons[reason]+'. Se conserva el registro original.';
    }
    if (!match) return 'ID inexistente, desactualizado o con partido iniciado. Consulta /parlay.';
    if (args.length>3) return help;
    return ['*Revisión del último corte* · '+fmt(when(feed.asOf))+' CDMX',details(match,args[2],feed,now),
      'Se comprobó el horario registrado. El precio actual en la casa sigue pendiente.',terms].join('\n');
  }
  const filters={
    riesgo:()=>true,diversos:()=>true,
    '2':t=>t.legs.length===2 && t.kind!=='same','3':t=>t.kind==='triple','4':t=>t.kind==='four',
    doble:t=>t.legs.length===2 && !['mixed','same'].includes(t.kind),triple:t=>t.kind==='triple',
    mixto:t=>t.kind==='mixed',mismo:t=>t.kind==='same',sgp:t=>t.kind==='same',
    juego:t=>t.kind==='same',hoy:t=>t.date===mxDay(now),manana:t=>t.date===mxDay(now+day)
  };
  for (const sport of Object.keys(sports)) {
    filters[sport==='football'?'futbol':sport]=t=>t.legs.some(l=>l.sport===sport);
  }
  for (const w of args) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(w)) {
      const d=new Date(w+'T12:00:00Z');
      if (!Number.isFinite(+d) || mxDay(+d)!==w) return 'Fecha inválida. Usa AAAA-MM-DD en CDMX.';
      filters[norm(w)]=t=>t.date===w;
    }
    else if (!Object.hasOwn(filters,norm(w))) {
      if ((args.length<3 || Object.hasOwn(filters,cmd)) && !input.includes('@')) return help;
      return null;
    }
  }
  if (!fresh(feed.asOf,now)) return 'Corte vencido. No se muestran parlays antiguos. Consulta /parlay historial.';
  const found=active.filter(t=>args.every(w=>filters[norm(w)](t)));
  if (!found.length) {
    const held=args.includes('nba')?feed.games.filter(g=>g.sport==='nba' && when(g.start)>now && marketState(g,now)!=='ok')
      .map(g=>fmt(when(g.start))+' CDMX · '+safe(g.home)+' vs '+safe(g.away)+' · '+reasons[marketState(g,now)]):[];
    return ['Sin combinaciones verificables para este filtro. No se fuerza un boleto.',...held,help].join('\n');
  }
  const group=found.filter(t=>t.date===found[0].date);
  const slate=cmd==='diversos'?diversify(group):group;
  const risk=risks(active.filter(t=>t.date===slate[0].date));
  if (cmd==='diversos') return ['*Sin equipos repetidos* · '+slate.length+' de '+group.length+' opciones del filtro',
    'El resto comparte partidos o equipos. Esto no garantiza aciertos.',terms,...slate.map(t=>details(t,null,feed,now))].join('\n\n');
  if (cmd==='riesgo') return '*Riesgo compartido* · '+slate[0].date+' CDMX\n'+risk;
  return ['*Piloto de parlays* · '+fmt(when(feed.asOf))+' CDMX',terms,risk,
    ...slate.map(t=>details(t,null,feed,now)), '/parlay mismo · /parlay 3 · /parlay mañana · /parlay ayuda'].join('\n\n');
}

// Solo para el turno privado optativo. No genera órdenes ni se mezcla con alertas oficiales.
export function digest(now=Date.now(),feed=board) {
  const today=currentTickets(feed,now).filter(t=>t.date===mxDay(now));
  return today.length ? '*Laboratorio privado* · '+today.length+' combinaciones experimentales hoy.\n'+
    'Consulta /parlay hoy · '+terms : null;
}
