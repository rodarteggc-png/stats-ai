// La lectura por foto o texto nunca rellena precios, líneas o probabilidades.
import {leg,marketState,study,norm,mxDay,when,fresh,version,sports} from './parlays.js';

export function auditParlayLegs(selections, feed, now=Date.now()) {
  if (!Array.isArray(selections) || selections.length<2 || selections.length>8 ||
      feed?.version!==version || !fresh(feed.asOf,now) || !Array.isArray(feed.games)) return null;
  const legs=[];
  for (const s of selections) {
    if (!s?.date || !s.homeTeam || !s.awayTeam || !Object.hasOwn(sports,s.sport)) return null;
    const found=feed.games.filter(g=>g.sport===s.sport && fresh(g.observedAt,now) &&
      when(g.start)>now && mxDay(when(g.start))===s.date &&
      norm(g.home)===norm(s.homeTeam) && norm(g.away)===norm(s.awayTeam));
    if (found.length!==1 || marketState(found[0],now)!=='ok') return null;
    let l;
    if (s.market==='double_chance' && s.line==null && ['home_draw','draw_away'].includes(s.selection))
      l=leg(found[0],'dc',s.selection==='home_draw'?'home':'away');
    if (s.market==='spread' && Number.isFinite(s.line)) {
      l=leg(found[0],'spread',s.selection);
      if (!l || l.line!==s.line) return null;
    }
    if (s.market==='match_winner' && s.line==null) l=leg(found[0],'winner',s.selection);
    if (s.market==='goals_over_under' && s.line===1.5 && s.selection==='over') l=leg(found[0],'goals','over');
    if (!l) return null;
    legs.push(l);
  }
  const evaluation=study(legs,feed.games);
  return evaluation?{legs,...evaluation}:null;
}
