const avg=(rows,fn)=>rows.length?rows.reduce((sum,r)=>sum+fn(r),0)/rows.length:null;
export function summarize(rows) {
  const decided=rows.filter(r=>['WON','LOST'].includes(r.result));
  const wins=decided.filter(r=>r.result==='WON').length;
  const money=rows.filter(r=>Number.isFinite(r.pnl)&&r.stake>0 && r.decision==='official');
  const clv=rows.filter(r=>Number.isFinite(r.clv));
  const paired=decided.filter(r=>Number.isFinite(r.marketProb)&&Number.isFinite(r.raw));
  const brier=(sample,fn)=>avg(sample,r=>(fn(r)-Number(r.result==='WON'))**2);
  const expected=avg(decided,r=>r.prob);
  const rate=decided.length?wins*100/decided.length:null;
  return {total:rows.length,verified:rows.filter(r=>r.priceVerified).length,pending:rows.filter(r=>r.reason==='pending').length,
    n:decided.length,wins,rate,expected,gap:rate===null?null:expected-rate,brier:brier(decided,r=>r.prob/100),
    clv:avg(clv,r=>r.clv),clvN:clv.length,roi:money.length?100*avg(money,r=>r.pnl)/avg(money,r=>r.stake):null,roiN:money.length,
    paired:paired.length,events:new Set(paired.map(r=>r.event)).size,raw:brier(paired,r=>r.raw/100),
    calibrated:brier(paired,r=>r.prob/100),market:brier(paired,r=>r.marketProb)};
}
