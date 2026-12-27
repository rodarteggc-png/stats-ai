import {sensitivityAt} from '../../src/utils/priceSensitivity.js';
import {when,round,probability,fresh,mxDay} from '../../src/utils/parlays.js';
import {sameBook} from '../../src/utils/espnEvidence.js';

const odds=x=>Number.isFinite(x) && x>1;

// Cronología observada. El primer precio disponible no acredita la apertura.
export function movement(initial,current,line,now,start) {
  if (!initial?.verified || !odds(initial.decimal) || !odds(current?.decimal) ||
      !['same','price_changed','line_changed'].includes(current.status) ||
      !sameBook(initial.provider,current.provider) || !(when(initial.at)<when(current.at)) ||
      !fresh(current.at,now) || !(start>now) || now-when(current.at)>=(start-now<=1800000?300000:900000)) return null;
  const moved=line!==current.line;
  if (moved!==(current.status==='line_changed')) return null;
  return {provider:current.provider,from:initial.at,to:current.at,oldLine:line,newLine:current.line,
    oldOdds:initial.decimal,newOdds:current.decimal,lineChanged:moved,
    pricePct:moved?null:round(100*(current.decimal/initial.decimal-1)),
    breakEvenChangePP:moved || !probability(current.fair)?null:round(100*(1/current.decimal-1/initial.decimal)),
    fairChangePP:moved || !probability(initial.fair) || !probability(current.fair)?null:round(100*(current.fair-initial.fair))};
}

export function challenge(r,prices) {
  const now=when(r.checkedAt),start=when(r.game.start);
  return prices.map(v=>{
    const {market,side,line,source,window}=v;
    const same=d=>d.market===market && d.side===side && d.line===line;
    const f=source==='pre-v1'?r.preV1.find(d=>same(d) && d.window===window):null;
    const decision=source==='decision'?r.decisions.find(d=>same(d) && d.modelAt===v.at):null;
    const veto=r.decisions.find(d=>same(d) && (d.decision==='rejected'||d.veto));
    const record=f??decision;
    const path=record && !decision?.conflict?movement(record.original,record.current,line,now,start):null;
    const q=v.comparison;
    const sensitivity=q && !v.reason && record?.current?.status!=='line_changed' && !decision?.conflict && fresh(q.at,now) &&
      now-when(q.at)<(start-now<=1800000?300000:900000) &&
      fresh(v.at,now) && now-when(v.at)<=10800000 && start>now ?
      sensitivityAt(q.model,q.marketFair,q.odds):null;
    const objections=[];
    if (veto) objections.push('El motor vetó esta selección.');
    if (decision?.conflict) objections.push('Hay precios contradictorios en la misma casa.');
    if (path?.lineChanged || record?.current?.status==='line_changed') objections.push('Cambió la línea. Hace falta una nueva estimación.');
    if (v.reason==='old_model') objections.push('El modelo tiene más de tres horas.');
    if (!v.comparison) objections.push('Falta una valoración vigente para este mercado.');
    if (v.comparison?.delta<=0) objections.push('La probabilidad no supera el punto de equilibrio.');
    if (q && !sensitivity) objections.push('No se pudo verificar la sensibilidad al precio actual.');
    if (sensitivity?.category==='fragile')
      objections.push('La ventaja desaparece si la diferencia con el mercado sin margen se reduce a la mitad.');
    if (record?.current?.status==='price_changed') objections.push('La valoración al precio inicial ya venció.');
    if (f?.higherErrorThanMarket || decision?.history?.comparison==='mayor error del modelo')
      objections.push('El mercado tuvo menor error en los pares históricos.');
    const quotes=decision?.otherBooks;
    const sameLine=quotes?.quotes?.filter(q=>odds(q.decimal) && probability(q.fair))??[];
    const books=!decision?.conflict && sameLine.length>=2 && fresh(quotes.at,now) && now-when(quotes.at)<(start-now<=1800000?300000:900000)?
      {at:quotes.at,source:quotes.source,low:Math.min(...sameLine.map(q=>q.decimal)),high:Math.max(...sameLine.map(q=>q.decimal)),count:sameLine.length}:null;
    if (books && v.comparison && probability(decision.probability) && decision.probability*books.low<=1 && decision.probability*books.high>1)
      objections.push('La ventaja cambia de signo según la casa.');
    if (f && probability(f.defensiveModel) && (f.model-f.originalFair)*(f.defensiveModel-f.originalFair)<0)
      objections.push('Los modelos discrepan frente al mercado del corte original.');
    const failure=decision?.failure??(market==='moneyline'?
      (side==='draw'?'Cualquier victoria descarta el empate.':'El equipo no gana en el período evaluado.'):
      market==='spread'?'El margen ajustado por el hándicap no es positivo.':'El total queda por debajo de la línea.');
    const support=!veto && v.comparison?.delta>0?['El modelo supera el equilibrio por '+(100*v.comparison.delta).toFixed(1)+' puntos porcentuales.']:[];
    const recheck=veto?'Mantener el veto.':path?.lineChanged?'Actualizar el modelo para la línea nueva.':
      !v.comparison?'Obtener un corte vigente con cuotas comparables.':'Confirmar cuota, ausencias y alineación antes del inicio.';
    return {source,market,side,line,window,at:v.at,path,books,sensitivity,support,objections,failure,recheck,
      verdict:veto?'vetado':!decision?'solo referencia':objections.length || decision.conclusion==='insuficiente'?
        'abstenerse':'revisar en el experimento',approved:false};
  });
}

export function situation(r) {
  const start=when(r.game.start),now=when(r.checkedAt);
  const e=r.atCapture,w=e?.weather;
  const weather=e?.eventId===r.game.event && e.espnEventId===r.live.eventId &&
    fresh(w?.observedAt,now) && when(w.forecastFor)===Math.floor(start/3600000)*3600000 &&
    Number.isFinite(w.windMph) && w.windMph>=0 && w.source?w:null;
  const teams=r.live.teams?.map(t=>{
    const games=t.form?.filter(g=>when(g.date)<now);
    const previous=games?.[0];
    const within=games?.filter(g=>start-when(g.date)<=7*86400000);
    const backToBack=previous && r.game.sport==='nba'?mxDay(start-86400000)===mxDay(when(previous.date)):null;
    return {team:t.id,previous:previous?.id??null,listedInSevenDays:within?.length??null,
      awayInSevenDays:within?.filter(g=>g.home===false).length??null,backToBack,
      reports:t.injuryReports?.length??null,listedStarters:t.listedStarters?.length??null};
  })??null;
  return {source:'ESPN',at:r.live.contextAt??null,teams,neutral:r.live.neutral??null,weather,
    travelKm:null,warning:'Últimos juegos listados. El calendario parcial no acredita descanso efectivo ni trayectos.'};
}
