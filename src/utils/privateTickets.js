import {customStudy,comparePrice,iso,when} from './parlays.js';

export const journalKey='stats-ai.personal.v1';
export const outcomeKey=l=>JSON.stringify([l.sport,l.event,l.start,l.period,l.market,l.side,l.line,
  l.ids?.map(String),l.starters??null]);

export function saveQuote(previous,ticket,games,book,price,now) {
  const current=customStudy(ticket.legs,games,now);
  const quote=comparePrice(current?.p,price);
  if (!current || current.p!==ticket.p || !quote || !book.trim() || book.length>60)
    throw Error('Revisa la casa, la cuota decimal y la vigencia del boleto.');
  const key=JSON.stringify(ticket.legs.map(outcomeKey).sort());
  const same=previous.some(r=>r.key===key && r.book.toLowerCase()===book.trim().toLowerCase() && r.price===quote.odds);
  if (same) throw Error('Ya guardaste esta combinación con la misma casa y cuota.');
  return [{version:1,key,at:iso(now),book:book.trim(),price:quote.odds,priceVerified:false,
    p:current.p,method:current.method,legs:ticket.legs,approved:false,roi:null},...previous];
}

// Un cotejo local informa solo del resultado deportivo, nunca prueba la apuesta o el precio.
export function gradePrivate(row,grades,now) {
  const outcomes=row.legs.map(l=>{
    const final=grades?.[outcomeKey(l)];
    return when(row.at)<when(l.start) && when(l.start)<when(final?.at) && when(final?.at)<=now &&
      typeof final?.won==='boolean'?final.won:null;
  });
  return {outcomes,result:outcomes.includes(null)?'pending':outcomes.every(Boolean)?'won':'lost'};
}
