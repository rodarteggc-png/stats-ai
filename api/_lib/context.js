import {challenge,situation} from './review.js';
import {ticketAudit,currentTickets,fresh,matches,probability,round,when} from '../../src/utils/parlays.js';
import {contrast} from './matchLive.js';

const rules={
  nba:{id:'pace_efficiency',unit:'puntos por 100 posesiones',focus:'Ritmo y eficiencia',
    risk:'Un cambio de rotación o ritmo puede alterar el volumen de tiros y las posesiones.'},
  football:{id:'xg_90',unit:'xG por partido',focus:'Creación y concesión de ocasiones a 90 minutos',
    risk:'Una expulsión o un cambio de delanteros puede romper el patrón de ocasiones.'},
  nfl:{id:'yards_play',unit:'yardas por jugada',focus:'Eficiencia por jugada',
    risk:'Pérdidas, viento y cambios de quarterback pueden alterar el marcador con pocas jugadas.'},
  ncaaf:{id:'college_yards_play',unit:'yardas por jugada',focus:'Eficiencia y nivel de rivales',
    risk:'Diferencias de calendario y bajas universitarias pueden distorsionar las medias.'},
  mlb:{id:'starters',unit:'OPS y WHIP',focus:'Bateo frente al pitcheo rival',
    risk:'Reconfirmar abridores y disponibilidad del bullpen antes de interpretar las cifras.'}
};
const pair=(a,ok)=>Array.isArray(a) && a.length===2 && a.every(ok);
const positive=x=>Number.isFinite(x) && x>0;
const observed=x=>Number.isFinite(x) && x>=0;
const count=x=>Number.isInteger(x) && x>0;

function matchup(r,now) {
  const {game:g,pilot:p,ratings,atCapture:e,live}=r;
  const rule=rules[g.sport], pending={...rule,status:'pending',sides:null};
  let rows,attack,allowed,at,source;
  switch (g.sport) {
    case 'nba':
      if (!fresh(ratings?.at,now) || !pair(ratings.teams,t=>t?.source && count(t.games) &&
          [t.pace,t.ortg,t.drtg].every(positive))) return pending;
      rows=ratings.teams;
      attack='ortg';allowed='drtg';at=ratings.at;source='ratings';
      break;
    case 'football':
      if (p?.period!=='90min' || !fresh(p.at,now) || !pair(p.xg,t=>count(t?.n) &&
          when(t.last)<when(p.at) && observed(t.for) && observed(t.against))) return pending;
      rows=p.xg;
      attack='for';allowed='against';at=p.at;source='pilot.xg';
      break;
    case 'nfl':
    case 'ncaaf':
      if (!fresh(e?.observedAt,now) || e.eventId!==g.event || e.espnEventId!==live.eventId ||
          !pair(e.teams,(t,i)=>t?.id===live.ids[i] && fresh(t.statsAt,now) && when(t.statsAt)<=when(e.observedAt) &&
            observed(t.ypp) && observed(t.yppAllowed))) return pending;
      rows=e.teams;
      attack='ypp';allowed='yppAllowed';at=e.observedAt;source='atCapture.teams';
      break;
    case 'mlb':
      if (!fresh(p?.at,now) || !pair(p.startersAtCapture,Boolean) ||
          !pair(p.inputs?.stats,t=>[t?.ops,t?.whip,t?.bullpenWhip].every(observed))) return pending;
      return {...rule,status:'historical_only',source:'pilot.inputs.stats',at:p.at,
        sides:p.inputs.stats.map((t,i)=>({team:live.ids[i],ops:t.ops,opposingWhip:p.inputs.stats[1-i].whip,
          opposingBullpenWhip:p.inputs.stats[1-i].bullpenWhip}))};
    default:return pending;
  }
  const sides=rows.map((t,i)=>({team:live.ids[i],attack:t[attack],opponentAllowed:rows[1-i][allowed],
    gap:round(t[attack]-rows[1-i][allowed]),n:t.games??t.n??null,pace:t.pace??null,
    turnoverDiff:t.turnoverDiff??null,rankedOpponents:t.rankedOpponents??null}));
  return {...rule,status:'observed',source,at,sides,
    interpretation:'La diferencia compara ataque propio y promedio permitido por el rival. No estima margen de victoria.'};
}

function prices(r,now) {
  const refs=r.decisions.map(d=>({source:'decision',market:d.market,side:d.side,line:d.line,at:d.modelAt,
    p:d.probability,current:d.current,blocked:!d.original.verified || d.conflict,verdict:d.conclusion}));
  for (const f of r.preV1) refs.push({source:'pre-v1',market:f.market,side:f.side,line:f.line,at:f.observedAt,
    p:f.model,current:f.current,window:f.window});
  if (r.game.sport==='football' && r.pilot?.period==='90min') {
    for (const [i,side] of ['home','draw','away'].entries()) {
      const ref={market:'moneyline',side,line:null,provider:'DraftKings'};
      refs.push({...ref,source:'pilot',at:r.pilot.at,p:r.pilot.probabilities[i],current:contrast(r.live,ref,'football')});
    }
  }
  return refs.map(({current,blocked,p,...row})=>{
    const reason=blocked?'price_evidence':!probability(p) || !fresh(row.at,now)?'missing_model':
      now-when(row.at)>10800000?'old_model':!['reference','same','price_changed'].includes(current.status)?current.status:
      current.line!==row.line || !probability(current.fair) || !(Number.isFinite(current.decimal) && current.decimal>1)?
        'incomparable':null;
    return {...row,reason,comparison:reason?null:{model:p,breakEvenOdds:round(1/p),
      provider:current.provider,at:current.at,odds:current.decimal,required:round(1/current.decimal),
      marketFair:current.fair,delta:round(p-1/current.decimal),priceStatus:current.status}};
  });
}

// Comparar las tres lecturas del mismo registro, nunca una cuota posterior.
function modelChecks(rows,now) {
  return rows.flatMap(f=>{
    const {market,side,line,window,observedAt:at,model:base,defensiveModel:defense,originalFair:marketFair}=f;
    if (!fresh(at,now) || ![base,defense,marketFair].every(probability)) return [];
    return [{market,side,line,window,at,base,defense,marketFair,
      difference:round(defense-base),opposite:(base-marketFair)*(defense-marketFair)<0}];
  });
}

function dependencies(g,board,now) {
  return currentTickets(board,now).flatMap(t=>{
    const legs=t.legs.flatMap((l,i)=>matches(l,g)?[{market:l.market,side:l.side,line:l.line,
      observedAt:l.observedAt,without:t.without[i]}]:[]);
    return legs.length?[{id:t.id,kind:t.kind,method:t.method,joint:t.p,legs,audit:ticketAudit(t,board.games,now)}]:[];
  });
}

export function contextFor(r,board,players=null) {
  const now=when(r.checkedAt),start=when(r.game.start);
  if (r.status!=='verified_event' || r.live.status!=='verified' || !(start>now) ||
      !fresh(r.live.at,now) || now-when(r.live.at)>=(start-now<=1800000?300000:900000)) return null;
  const comparison=matchup(r,now);
  const schedule=pair(r.recent,(v,i)=>v?.id===r.live.ids[i] && positive(v.hoursSinceLastListedStart))?
    {source:'live.teams.form',at:r.live.contextAt,hoursBetweenStarts:r.recent.map(v=>v.hoursSinceLastListedStart),
      difference:round(r.recent[0].hoursSinceLastListedStart-r.recent[1].hoursSinceLastListedStart)}:null;
  const comparisons=prices(r,now);
  return {version:'context-v1',mode:'experimental',approved:false,matchup:comparison,schedule,
    players,modelChecks:modelChecks(r.preV1,now),prices:comparisons,review:challenge(r,comparisons),situation:situation(r),tickets:dependencies(r.game,board,now),
    objections:[comparison.risk,...r.missing,...r.preV1.filter(f=>f.higherErrorThanMarket)
      .map(f=>f.market+' · '+f.window+' · Mayor error base que el mercado en '+f.history.events+' eventos.')],
    playerMethod:players?r.game.sport!=='nba'?'Medias observadas en tres actas coincidentes. Muestra restringida a jugadores con datos en los tres partidos. Sin proyección de titularidad, línea ni precio individual.':'Tres partidos listados. Tasa por minuto por minutos mínimos, medianos y máximos observados. Condicional a jugar. Sin línea individual ni intervalo de confianza.':null};
}
