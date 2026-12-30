import {modelRules,segmentReview} from './aiGuide.js';
import {verifyNba} from './nbaAvailability.js';
import {nbaState,nbaReasons} from '../../src/utils/nbaStatus.js';
import {when,iso,mxDay,fresh,round,probability,norm,pct} from '../../src/utils/parlays.js';
import {decimal,teamLabel} from '../../src/utils/espnEvidence.js';
import {summarize} from '../../src/utils/performance.js';
import {boardReader,quoteProbability} from '../../scripts/bookBoard.mjs';
import {liveEvidence,contrast} from './matchLive.js';
import {contextFor} from './context.js';
import {playerEvidence} from './players.js';

export const instructions=[
  ...modelRules,
  'En NBA empieza por availability.status, sus fuentes y horarios. Si falta, venció o difiere de ok, abstente también en combinadas. Lo anterior queda solo como registro. Sin cinco titulares listados por lado, la lectura es provisional. No interpretes una omisión como alta.',
  'En context.review comunica primero el veto o la objeción principal y el fallo posible. Contrasta casa, lado y línea. No atribuyas movimientos a dinero profesional. La primera lectura no acredita la apertura ni la consulta actual acredita el cierre.',
  'En context.situation reporta solo el calendario listado. En context.players indica el número de actas y las ausencias de datos. En preV1.specialist informa el segmento, la muestra y la probabilidad experimental al corte original. Si p es nula, falta historial. Nunca sustituyas la decisión oficial. En preV1.lab conserva las abstenciones. Las variantes son experimentales y no autorizan selecciones.',
  'Usa context solo como contraste experimental. Describe el cruce, la objeción más fuerte y qué obligaría a revisar. Los minutos son escenarios condicionales. Sin cuota conjunta, no valores el parlay.',
  'En preV1.history consulta bins por modelo y comparisons por ventana. Una diferencia Brier negativa favorece al modelo en esa muestra. Muestra n, incertidumbre y sensibilidad por fecha. No ajustes probabilidades por esos antecedentes.',
  'Informe experimental. Conserva los vetos aunque el precio parezca favorable. No hay autorización de apuesta.',
  'Identifica equipos, inicio CDMX, sede y horas de observación. Distingue corte del modelo de consulta en vivo.',
  'Describe forma, ataque, defensa, descanso, ausencias y alineaciones con sus muestras. Un reporte no confirma una baja.',
  'Separa probabilidad, calidad de captura y resultados históricos. Las probabilidades se expresan de 0 a 1.',
  'Compara solo el mismo mercado, período, línea y lado. Señala precios cambiados y datos pendientes.',
  'Explica argumentos a favor y en contra, riesgo de fallo y conclusión. Sin evidencia suficiente, abstente.'
];

const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const keyNames=g=>[g.home,g.away].map(n=>norm(teamLabel(n,g.sport)));
export function catalog(data,board,now,extra=[]) {
  const map=new Map(),blocked=new Set();
  function add(g,kind,row) {
    if (!(when(g.start)>now) || !g.event || !g.home || !g.away || !Array.isArray(g.ids) ||
      g.ids.length!==2 || !g.ids.every(x=>/^[1-9]\d*$/.test(x)) || String(g.ids[0])===String(g.ids[1])) return;
    const existing=map.get(g.event);
    if (existing && (when(existing.start)!==when(g.start) || existing.sport!==g.sport ||
        !equal(existing.ids.map(String),g.ids.map(String)) || !equal(keyNames(existing),keyNames(g)))) {
      blocked.add(g.event);
      return;
    }
    const game=existing??{...g,decisions:[],forecasts:[]};
    if (kind) game[kind].push(row);
    map.set(g.event,game);
  }
  if (fresh(board.asOf,now)) for (const g of board.games) if (fresh(g.observedAt,now)) add(g);
  for (const r of data.analysis?.decisions??[]) {
    const {sport,event,ids,teams}=r.info;
    if (when(r.timestamp)<=now && r.view.start===r.gameDate && r.view.event===event && r.view.pick===r.pick)
      add({event:sport+'-'+event,sport,league:sport,ids,home:teams[0],away:teams[1],start:r.gameDate},'decisions',r);
  }
  for (const r of data.analysis?.forecasts??[]) {
    if (fresh(r.observedAt,now)) add({event:r.event,sport:r.sport,league:r.sport,ids:r.evidence.teams?.map(t=>t.id),
      home:r.teamNames[0],away:r.teamNames[1],start:r.start},'forecasts',r);
  }
  for(const g of extra) add(g);
  return [...map.values()].filter(g=>!blocked.has(g.event)).sort((a,b)=>when(a.start)-when(b.start));
}

export const describe=({event,sport,league,start,home,away})=>({event,sport,league,start,date:mxDay(when(start)),home,away});

const reasons={
  consensus_votes:'No alcanzó dos de los tres votos requeridos.',
  ev_below_min:'El valor esperado quedó por debajo del umbral del motor.',
  ev_unavailable:'El motor no pudo verificar el valor esperado.',
  weather_missing:'Falta evidencia meteorológica para ese mercado.',
  market_outlier:'La estimación se aleja demasiado del mercado de referencia.'
};
function trackRecord(rows,d) {
  const group=rows.filter(r=>r.market===d.market && r.sport===d.sport && r.decision===d.decision &&
    r.priceVerified && ['WON','LOST'].includes(r.result) && r.event!==d.event);
  const {n,wins,rate,expected,paired,calibrated,market}=summarize(group);
  return {decision:d.decision,n,wins,events:new Set(group.map(r=>r.event)).size,
    observed:n?round(rate/100):null,estimated:n?round(expected/100):null,
    paired,brierModel:calibrated,brierMarket:market,
    comparison:!paired?'sin pares':calibrated>market?'mayor error del modelo':calibrated<market?'menor error del modelo':'igual error'};
}

function compareBooks(initial,latest,r) {
  if (!latest?.quotes) return {reason:latest?.reason??'unavailable'};
  const quotes=latest.quotes.map(q=>{
    const before=initial?.quotes.find(b=>b.book===q.book);
    return {book:q.book,decimal:decimal(q.american),previous:decimal(before?.american),fair:Number.isInteger(r.line)?null:quoteProbability(q)};
  });
  return {source:'ScoresAndOdds',at:latest.capturedAt,quotes,otherLines:latest.moved,missing:latest.missing};
}

function scenario(market,side,line) {
  if (market==='total') return 'El total final queda '+(side==='over'?'por debajo de ':'por encima de ')+line+'.';
  if (market==='spread') return 'El margen del '+(side==='home'?'local':'visitante')+' más ('+line+') queda por debajo de cero.';
  return 'El equipo seleccionado pierde el partido.';
}

function decision(r,live,books,rows,now) {
  const v=r.view,{market,side,line}=r.info;
  const reference=contrast(live,{market,side,line,american:r.espnPrice.american,provider:r.oddsProvider},v.sport);
  const p=Number.isFinite(v.prob) && probability(v.prob/100)?v.prob/100:null;
  const history=trackRecord(rows,v);
  const support=[],against=[];
  if (v.decision==='rejected') against.push(reasons[v.veto]??('Veto del motor · '+(v.veto??'sin detalle')));
  if (!v.priceVerified) against.push('Precio inicial sin confirmar.');
  if (!fresh(r.timestamp,now)) against.push('Modelo vencido.');
  if (reference.status==='line_changed') against.push('La línea cambió. Se necesita una nueva estimación.');
  if (reference.status==='price_changed') against.push('Cambió el precio. La valoración inicial ya no aplica.');
  if (reference.status==='unverified') against.push('Falta comprobar el mismo mercado en la casa original.');
  if (history.paired && history.brierModel>history.brierMarket) against.push('Mayor error histórico que el mercado en los pares disponibles.');
  if (!history.paired) against.push('Faltan antecedentes emparejados de esta categoría.');
  const comparable=fresh(r.timestamp,now) && v.priceVerified && p!==null && reference.fair!=null;
  if (comparable) {
    const delta=round(p-reference.fair);
    (delta>0?support:against).push('Diferencia frente al mercado actual sin margen · '+(delta*100).toFixed(1)+' puntos porcentuales.');
    if (p*reference.decimal<=1) against.push('La estimación no supera el punto de equilibrio actual.');
  }
  const byBook=compareBooks(v.board,books,r);
  const fair=byBook.quotes?.map(q=>q.fair).filter(probability)??[];
  const conflict=byBook.quotes?.some(q=>q.book==='draftkings' && reference.decimal && q.decimal!==reference.decimal) ||
    byBook.otherLines?.some(b=>b.book==='draftkings' && reference.line===line);
  if (conflict) against.push('Las fuentes discrepan para la misma casa.');
  if (byBook.quotes?.length && fair.length>=2 && comparable)
    (p>Math.max(...fair)?support:against).push('Rango sin margen en '+fair.length+' casas · '+pct(Math.min(...fair))+' a '+pct(Math.max(...fair))+'.');
  const old=now-when(r.timestamp)>10800000;
  if (old) against.push('Decisión de hace más de tres horas. Volver a evaluar el contexto.');
  const eligible=!old && v.sport!=='mlb' && v.decision==='approved' && !v.veto && comparable && reference.status==='same' && !conflict;
  return {pick:r.pick,market,side,line,period:'full_game',modelAt:r.timestamp,probability:p==null?null:round(p),
    decision:v.decision,veto:v.veto??null,votes:r.consensus??null,
    original:{at:r.oddsFetchedAt,provider:r.oddsProvider,decimal:v.odds,verified:v.priceVerified,
      qualityAtCapture:v.quality??null,board:v.board??null},
    current:reference,conflict:Boolean(conflict),otherBooks:byBook,history,support,against,failure:scenario(market,side,line),
    conclusion:v.decision==='rejected'?'vetado':eligible?'respaldado solo en el experimento':'insuficiente'};
}

function precision(r,live,analysis) {
  const key=[r.sport,r.market,r.window].join('/');
  const history=analysis.history.groups.find(g=>g.key===key);
  const comparison=segmentReview(analysis,key);
  const current=contrast(live,{...r,american:r.prices[0]},r.sport);
  return {market:r.market,side:r.side,line:r.line,observedAt:r.observedAt,window:r.window,
    original:{at:r.evidence.oddsFetchedAt,provider:r.provider,decimal:decimal(r.prices[0]),fair:r.marketProbability,verified:true},
    comparison,specialist:r.specialist??null,lab:r.lab??null,model:r.base,defensiveModel:r.defense,originalFair:r.marketProbability,current,history:history??null,
    higherErrorThanMarket:history?history.brier.base>history.brier.marketProbability:null,
    warning:'Referencia pre-v1. No equivale a una decisión del motor.'};
}

function model(g,live) {
  if (!g.model) return null;
  const football=g.sport==='football';
  const out={source:g.source,at:g.observedAt,order:['home','draw','away'],probabilities:g.model,
    market:g.line!=null?'spread':'moneyline',homeLine:g.line??null,
    inputs:g.inputs??null,startersAtCapture:g.starters??null};
  if (football) {
    const prices=['home','draw','away'].map(side=>contrast(live,
      {market:'moneyline',side,provider:'DraftKings',line:null},g.sport));
    const fair=prices.every(p=>probability(p.fair))?prices.map(p=>p.fair):null;
    const delta=fair?g.model.map((p,i)=>round(p-fair[i])):null;
    const i=g.model.indexOf(Math.max(...g.model));
    const lead=['local','empate','visitante'][i];
    const support=['Goles esperados del modelo · '+g.rates.map(v=>v.toFixed(2)).join(' / ')+
      ' con '+g.n.join('/')+' partidos (local/visita).'];
    const against=['Muestra limitada. Las alineaciones y noticias posteriores no están incorporadas.'];
    if (!fair) against.push('Sin referencia 1X2 vigente y completa.');
    else (delta[i]>0?support:against).push('Para '+lead+', diferencia de '+(100*delta[i]).toFixed(1)+' puntos frente al mercado sin margen.');

    return {...out,period:'90min',xg:g.xg??null,n:g.n,rates:g.rates,method:'Poisson con xG observado',
      currentFair:fair,difference:delta,
      mostLikely:lead,support,against,
      failure:i===1?'El empate falla con cualquier victoria.':'Un empate o victoria rival invalida ese resultado.'};
  }
  return {...out,current:contrast(live,{market:out.market,side:'home',provider:g.book,line:out.homeLine,
    american:g.inputs?.prices?.[0]},g.sport),alternative:g.alternative??null};
}

function trends(teams,start) {
  return teams?.map(t=>{
    const games=t.form;
    if (!games?.length) return null;
    const avg=key=>round(games.reduce((sum,g)=>sum+g[key],0)/games.length);
    return {id:t.id,n:games.length,wins:games.filter(g=>g.result==='W').length,
      averageScored:avg('scored'),averageConceded:avg('conceded'),
      hoursSinceLastListedStart:round((when(start)-when(games[0].date))/3600000)};
  })??null;
}

export async function reportFor(g,data,read=fetch,clock=Date.now,board) {
  const reader=boardReader(read,clock);
  const [live,boards]=await Promise.all([liveEvidence(g,read,clock),
    Promise.all(g.decisions.map(r=>reader(r)))]);
  const [reviewed,players]=await Promise.all([
    g.sport==='nba'?verifyNba([g],read,clock,live):null,
    live.status==='verified' && live.teams?
      playerEvidence(live,read,clock,g):null
  ]);
  const now=clock();
  if (!(when(g.start)>now)) return {status:'started'};
  const ttl=when(g.start)-now<=1800000?300000:900000;
  const verified=live.status==='verified' && [live.at,...(live.teams?[live.contextAt]:[])]
    .every(at=>fresh(at,now) && now-when(at)<ttl);
  const check=verified?live:{status:live.status==='verified'?'expired':live.status};
  const decisions=g.decisions.map((r,i)=>decision(r,check,verified?boards[i]:null,data.shadow,now));
  const forecasts=g.forecasts.filter(r=>fresh(r.observedAt,now)).sort((a,b)=>when(b.observedAt)-when(a.observedAt));
  const latest=[...forecasts,...g.decisions].filter(r=>r.evidence && fresh(r.evidence.observedAt,now))
    .sort((a,b)=>when(b.evidence.observedAt)-when(a.evidence.observedAt))[0];
  const references=forecasts.map(r=>precision(r,check,data.analysis));
  const missing=[];
  const availability=reviewed?.[0]?.availability;
  if (g.sport==='nba') {
    const status=nbaState({...g,availability},now);
    if (availability) availability.status=status;
    if (status!=='ok') {
      missing.push('NBA en pausa · '+nbaReasons[status]+'.');
      for (const d of decisions) if (d.decision!=='rejected') d.conclusion='insuficiente';
    }
  }
  if (!verified) missing.push('Evento sin verificación actual de identidad, estado y horario.');
  if (!check.teams?.every(t=>t.form)) missing.push('Forma reciente incompleta.');
  if (!check.teams?.every(t=>t.injuryReports)) missing.push('Cobertura incompleta de lesiones.');
  if (!check.teams?.every(t=>t.listedStarters)) missing.push('Alineaciones pendientes.');
  if (!decisions.length) missing.push('Sin decisión del motor para este encuentro.');
  if (g.sport==='mlb') missing.push('Abridores sin reconfirmación en vivo.');
  const scan=data.health?.observedAt;
  if (!fresh(scan,now) || now-when(scan)>10800000) missing.push('Escaneo general de más de tres horas o sin hora verificable.');
  const report={status:verified?'verified_event':'insufficient',game:describe(g),checkedAt:iso(now),scanAt:scan,
    availability,live:check,missing,recent:trends(check.teams,g.start),atCapture:latest?.evidence??null,ratings:forecasts.find(r=>r.ratings)?.ratings??null,
    pilot:fresh(g.observedAt,now)?model(g,check):null,preV1:references,decisions,
    conclusion:decisions.some(d=>d.conclusion.startsWith('respaldado'))?'revisar mercados respaldados por separado':
      decisions.length && decisions.every(d=>d.decision==='rejected')?'solo vetos':'insuficiente',
    historicalConfidence:null,warning:'Sin confianza calibrada por partido. Brier menor indica menor error. Los antecedentes son descriptivos.'};
  const current=board && g.sport==='nba'?{...board,games:board.games.map(v=>v.event===g.event?{...v,availability}:v)}:board;
  return {...report,context:contextFor(report,current,players)};
}
