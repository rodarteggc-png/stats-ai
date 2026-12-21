// Aislamiento por liga, proveedor e identificador. Sin partidos sintéticos.
export const day = 86400000;
export const pair = (a,b) => [a,b].every(x => Number.isFinite(x) && x >= 0);
export const validId = n => Number.isSafeInteger(n) && n > 0;
export const instant = s => typeof s === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(s) ? Date.parse(s) : NaN;
export const key = text => typeof text === 'string' ? text.normalize('NFD').replace(/\p{M}/gu,'')
  .toLowerCase().replace(/\b(fc|cf|afc|sc)\b/g,'').replace(/[^a-z0-9]/g,'') : '';

export function unique(rows, identity) {
  const seen = new Map();
  for (const row of rows) {
    const k = identity(row);
    seen.set(k,seen.has(k) ? null : row);
  }
  return [...seen.values()].filter(Boolean);
}

export function event(row, league, future, now) {
  const time = instant(row?.event_date);
  if (!Number.isFinite(time) || row.league_id !== league || row.replaced_by != null ||
      ![row.id,row.home_team_id,row.away_team_id].every(validId) ||
      row.home_team_id === row.away_team_id || !key(row.home_team) || !key(row.away_team)) return null;
  if (future ? row.status !== 'notstarted' || time <= now || time > now+8*day ||
      row.home_score != null || row.away_score != null :
      row.status !== 'finished' || time >= now || now-time > 120*day ||
      ![row.home_score,row.away_score].every(x => Number.isInteger(x) && x >= 0)) return null;
  return {league,id:row.id,time,home:row.home_team,away:row.away_team,
    h:row.home_team_id,a:row.away_team_id,provider:'bzzoiro',
    final:future ? null : {winner:row.home_score===row.away_score?'draw':row.home_score>row.away_score?'home':'away',
      over15:row.home_score+row.away_score>1.5}};
}

export function observation(game, data) {
  if (game.id !== data?.event_id) return null;
  const sides = [data.stats?.home,data.stats?.away];
  const xg = sides.map(s => s?.xg?.actual);
  const corners = sides.map(s => s?.corner_kicks);
  return {...game, estimated:data.xg_estimated === true || sides.some(s => s?.xg?.estimated === true),
    xg:data.xg_estimated === false && sides.every(s => s?.xg?.estimated === false) && pair(...xg) ? xg : null,
    corners:pair(...corners) && corners.every(Number.isInteger) ? corners : null};
}

export function asaHistory(games, teams, league, now) {
  if (!Array.isArray(games) || !Array.isArray(teams)) return [];
  const names = new Map(unique(teams.filter(t => key(t?.team_name) && t.team_id),t=>t.team_id)
    .map(t => [t.team_id,t.team_name]));
  const rows = [];
  for (const g of games) {
    if (!g?.game_id || typeof g.date_time_utc !== 'string') continue;
    const time = instant(g.date_time_utc.replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) UTC$/, '$1T$2Z'));
    const h = g.home_team_id, a = g.away_team_id;
    const xg = [g.home_team_xgoals,g.away_team_xgoals];
    if (!(time < now && time >= now-120*day) || !names.has(h) || !names.has(a) || h === a ||
        ![g.home_goals,g.away_goals].every(x => Number.isInteger(x) && x >= 0)) continue;
    rows.push({id:g.game_id,time,league,provider:'asa',home:names.get(h),away:names.get(a),h,a,
      xg:pair(...xg) ? xg : null,corners:null});
  }
  return unique(rows,g=>g.id);
}

export function profiles(rows, now) {
  const teams = new Map();
  for (const r of unique(rows,g=>[g.provider,g.league,g.id].join(':')).sort((a,b)=>b.time-a.time)) {
    if (!(r.time < now && r.time >= now-120*day)) continue;
    for (const [index,id] of [r.h,r.a].entries()) {
      const k = [r.provider,r.league,id].join(':');
      if (!teams.has(k)) teams.set(k,{provider:r.provider,league:r.league,id,
        team:index ? r.away : r.home,last:new Date(r.time).toISOString(),matches:[]});
      const team = teams.get(k);
      if (team.matches.length < 5) team.matches.push({r,index});
    }
  }
  // Si no se pudo leer una ficha no se conoce la ventana, aunque ya
  // existan tres valores. Un xG marcado como estimado sí es una ausencia conocida.
  return [...teams.values()].filter(t=>!t.matches.some(m=>m.r.incomplete)).map(({matches,...base}) => {
    const metric = field => {
      const sample = matches.filter(({r})=>r[field]);
      const n = sample.length;
      const mean = reverse => n < 3 ? null : Math.round(1000*sample.reduce((sum,{r,index}) =>
        sum+r[field][reverse ? 1-index : index],0)/n)/1000;
      return {n,for:mean(false),against:mean(true)};
    };
    return {...base,window:matches.length,xg:metric('xg'),corners:metric('corners')};
  });
}

// Seleccionar la pareja completa de la misma fuente. ASA solo para MLS y NWSL.
export function choosePair(game, tables, now, field = 'xg') {
  for (const source of field === 'xg' && [18,72].includes(game.league) ? ['bzzoiro','asa'] : ['bzzoiro']) {
    const candidates = tables.filter(p => p.league === game.league && p.provider === source);
    const sides = ['home','away'].map((name,i) => {
      const found = candidates.filter(p => source === 'asa' ? key(p.team) === key(game[name]) :
        p.id === (i ? game.a : game.h));
      return found.length === 1 ? found[0] : null;
    });
    if (sides.every(p=> p && instant(p.last)<now && now-instant(p.last)<=60*day &&
        pair(p[field].for,p[field].against) && p[field].n >= 3) && sides[0].id !== sides[1].id) return sides;
  }
  return null;
}
