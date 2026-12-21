import board from '../../public/parlays.json' with {type:'json'};
import stats from '../../public/parlay-performance.json' with {type:'json'};
import {labels,selection,pct,hourMX,mxDay,day,norm,currentTickets,comparePrice,when,fresh} from '../../src/utils/parlays.js';
import {auditParlayLegs} from '../../src/utils/parlayAuditor.js';

const help = [
  '*/parlay* · Laboratorio privado',
  'Usa 2, 3, 4, futbol, nba, mixto o mismo. Añade hoy, mañana o una fecha AAAA-MM-DD para filtrar en CDMX.',
  'Para revisar un boleto usa /parlay validar ID seguido de la cuota decimal total si la tienes.',
  'También puedes enviar foto o texto con equipos, fecha CDMX, mercado y selección. No incluyas datos personales.',
  '/parlay historial · Seguimiento separado del récord oficial.'
].join('\n');
const safe = t=>String(t).replace(/[_*`[\]<>\r\n]/g,'').slice(0,95);
const fmt = ms=>mxDay(ms)+' '+hourMX(ms);
const terms = 'Experimental · Sin cuota conjunta verificada. Sin recomendación de importe.';

function details(t,price) {
  const lines=[t.kind ? '*'+labels[t.kind]+'* · '+t.date+' · '+t.id : '*Boleto leído*'];
  t.legs.forEach((l,i)=>{
    lines.push((i+1)+'. '+safe(l.home)+' vs '+safe(l.away)+' · '+fmt(when(l.start)),
      safe(selection(l))+' · '+pct(l.p)+' · Sin esta selección '+pct(t.without[i]));
  });
  lines.push('Acierto estimado '+pct(t.p)+' · Riesgo de perder '+pct(1-t.p),
    'Equilibrio teórico ≈ '+(1/t.p).toFixed(3)+' · '+
    (t.method==='score'?'Marcadores conjuntos':'Independencia supuesta'));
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
  return t ? [details(t,selections.combinedOdds),'Confirma la transcripción, las fechas en CDMX y el mercado.',terms].join('\n') :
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
      'Retorno sin calcular por falta de cuotas y montos verificados.'].join('\n');
  }
  const active=currentTickets(feed,now);
  if (cmd==='validar') {
    if (!args[1]) return 'Usa /parlay validar ID y, opcionalmente, la cuota total decimal del boleto.';
    const match=active.find(t=>t.id===args[1]);
    if (!match) return 'ID inexistente, desactualizado o con partido iniciado. Consulta /parlay.';
    if (args.length>3) return help;
    return ['*Revisión del último corte* · '+fmt(when(feed.asOf))+' CDMX',details(match,args[2]),
      'Se comprobó el horario registrado. El precio actual en la casa sigue pendiente.',terms].join('\n');
  }
  const filters={
    '2':t=>t.legs.length===2 && t.kind!=='same','3':t=>t.kind==='triple','4':t=>t.kind==='four',
    doble:t=>['double','nba'].includes(t.kind),triple:t=>t.kind==='triple',
    futbol:t=>t.legs.every(l=>l.sport==='football'),nba:t=>t.kind==='nba',
    mixto:t=>t.kind==='mixed',mismo:t=>t.kind==='same',sgp:t=>t.kind==='same',
    juego:t=>t.kind==='same',hoy:t=>t.date===mxDay(now),manana:t=>t.date===mxDay(now+day)
  };
  for (const w of args) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(w)) filters[norm(w)]=t=>t.date===w;
    else if (!Object.hasOwn(filters,norm(w))) {
      if (args.length<3 && !input.includes('@')) return help;
      return null;
    }
  }
  if (!fresh(feed.asOf,now)) return 'Corte vencido. No se muestran parlays antiguos. Consulta /parlay historial.';
  const found=active.filter(t=>args.every(w=>filters[norm(w)](t)));
  if (!found.length) return 'Sin combinaciones verificables para este filtro. No se fuerza un boleto.\n'+help;
  const slate=found.filter(t=>t.date===found[0].date);
  return ['*Piloto de parlays* · '+fmt(when(feed.asOf))+' CDMX',terms,
    ...slate.map(t=>details(t)), '/parlay mismo · /parlay 3 · /parlay mañana · /parlay ayuda'].join('\n\n');
}

// Solo para el turno privado optativo. No genera órdenes ni se mezcla con alertas oficiales.
export function digest(now=Date.now(),feed=board) {
  const today=currentTickets(feed,now).filter(t=>t.date===mxDay(now));
  return today.length ? '*Laboratorio privado* · '+today.length+' combinaciones experimentales hoy.\n'+
    'Consulta /parlay hoy · '+terms : null;
}
