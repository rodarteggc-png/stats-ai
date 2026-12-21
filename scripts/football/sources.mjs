import { day, event, unique, observation, asaHistory } from './history.mjs';

const leagues = [1,19,20,118,3,4,5,6,7,8,2,10,32,33,18,72,9,85];
const date = ms => new Date(ms).toISOString().slice(0,10);
export const delay = ms => new Promise(resolve => setTimeout(resolve,ms));

// No devolver excepciones ni URLs al informe. El cliente nunca sigue redirects.
export async function request(url, headers, fetcher) {
  try {
    const res = await fetcher(url,{headers,redirect:'error',signal:AbortSignal.timeout(11000)});
    if (!res.ok) return {error:'http_'+res.status};
    return {data:await res.json(),rate:res.headers.get('ratelimit')};
  } catch { return {error:'network_or_json'}; }
}

export async function american(now, fetcher) {
  const years = [...new Set([date(now),date(now-120*day)].map(s=>s.slice(0,4)))];
  const rows = [], coverage = {};
  for (const [name,id] of [['mls',18],['nwsl',72]]) {
    const root = 'https://app.americansocceranalysis.com/api/v1/'+name+'/';
    const teams = await request(root+'teams',{},fetcher);
    const games = [];
    let error = teams.error;
    for (const year of years) {
      if (error) break;
      const result = await request(root+'games/xgoals?season_name='+year,{},fetcher);
      if (Array.isArray(result.data)) games.push(...result.data);
      else error = result.error ?? 'invalid';
    }
    const valid = error ? [] : asaHistory(games,teams.data,id,now);
    coverage[name] = {status:error ?? (valid.length?'ok':'empty'),received:games.length,
      recent:valid.length,withXg:valid.filter(r=>r.xg).length};
    rows.push(...valid);
    if (['http_429','http_403','http_401'].includes(error)) break;
  }
  return {rows,coverage};
}

export function selectHistory(past, next, limit) {
  // Partidos próximos primero. Cada bloque añade un rival previo por equipo.
  const targets = new Set(next.flatMap(g=>[g.h,g.a].map(id=>g.league+':'+id)));
  const sorted = [...past].sort((a,b)=>b.time-a.time);
  // Recuperar también las ventanas mexicanas entre torneos. Las demás
  // ligas sin calendario no necesitan descargar estadísticas cada vez.
  for (const g of sorted) if ([19,20,118].includes(g.league)) {
    for (const id of [g.h,g.a]) targets.add(g.league+':'+id);
  }
  const history = [...targets].map(k=>sorted.filter(g=>
    g.league+':'+g.h===k || g.league+':'+g.a===k).slice(0,5));
  const chosen = new Set();
  // Completar ventanas antes de dispersar el presupuesto en otras ligas.
  const priority = new Set(next.slice(0,24).flatMap(g=>[g.h,g.a].map(id=>g.league+':'+id)));
  const groups = [[],[],[],[]];
  for (const list of history) {
    if (!list.length) continue;
    const g = list[0];
    const first = [g.h,g.a].some(id=>priority.has(g.league+':'+id));
    groups[first ? 0 : [19,20,118].includes(g.league) ? 1 : next.some(n=>n.league===g.league) ? 2 : 3].push(list);
  }
  for (const group of groups) {
    for (let i=0;i<5;i++) for (const list of group) if (list[i]) chosen.add(list[i]);
  }
  return [...chosen].slice(0,limit);
}

export async function bzzoiro(token, now, fetcher, pause = delay) {
  const coverage = {calls:0,failed:0,estimated:0,withXg:0,withCorners:0,errors:{},truncated:[]};
  let stop = token ? null : 'missing';
  const deadline = Date.now()+130000;
  const get = async (path, retry=true) => {
    if (stop) return null;
    if (coverage.calls >= 320 || Date.now() > deadline) { stop = 'budget'; return null; }
    coverage.calls++;
    const {data,rate,error} = await request('https://sports.bzzoiro.com/api/v2/'+path,
      {Authorization:'Token '+token},fetcher);
    const remaining = rate?.match(/;\s*r=(\d+)/)?.[1];
    if (remaining != null && Number(remaining) <= 500) stop = 'reserve';
    if (error) {
      coverage.failed++;
      coverage.errors[error] = (coverage.errors[error] ?? 0)+1;
      if (['http_401','http_403','http_429'].includes(error) || coverage.failed >= 6) stop = error;
      if (!stop && retry && error === 'network_or_json') {
        await pause(750);
        return get(path,false);
      }
    }
    return data;
  };
  const batch = async (items,fn) => {
    let cursor = 0;
    async function worker() {
      while (cursor < items.length && !stop) {
        const start = Date.now();
        await fn(items[cursor++]);
        await pause(Math.max(0,500-(Date.now()-start)));
      }
    }
    await Promise.all(Array.from({length:4},worker));
  };
  const games = [], upcoming = [];
  await batch(leagues,async league => {
    for (const future of [true,false]) {
      const params = new URLSearchParams({league_id:league,status:future?'notstarted':'finished',
        date_from:date(future?now:now-120*day),date_to:date(future?now+8*day:now),limit:200});
      const page = await get('events/?'+params);
      if (!Array.isArray(page?.results)) { if (page) coverage.failed++; continue; }
      if (page.next || page.count>page.results.length) {
        coverage.truncated.push(league);
        // Solo usar tramos completos. Reducir el intervalo en ligas extensas.
        params.set('date_from',date(future?now:now-40*day));
        const recent = await get('events/?'+params);
        if (!Array.isArray(recent?.results) || recent.next || recent.count>recent.results.length) continue;
        page.results = recent.results;
      }
      for (const data of page.results) {
        const g = event(data,league,future,now);
        if (g) (future?upcoming:games).push(g);
      }
    }
  });
  const dedup = list => unique(unique(list,g=>g.id),g=>[g.league,g.time,g.h,g.a].join(':'));
  const next = dedup(upcoming).sort((a,b)=>a.time-b.time || a.id-b.id);
  const past = dedup(games).sort((a,b)=>a.id-b.id);
  const selected = selectHistory(past,next,275);
  const rows = new Map(past.map(g=>[g.id,{...g,incomplete:true}]));
  await batch(selected,async game=>{
    const data = await get('events/'+game.id+'/stats/');
    const result = observation(game,data);
    if (!result || !data.stats?.home || !data.stats?.away) return;
    rows.set(game.id,result);
    if (result.estimated) coverage.estimated++;
    if (result.xg) coverage.withXg++;
    if (result.corners) coverage.withCorners++;
  });
  coverage.incomplete = selected.filter(g=>rows.get(g.id).incomplete).length;
  return {next,rows:[...rows.values()],coverage:{...coverage,past:past.length,upcoming:next.length,
    status:stop ?? (coverage.incomplete || coverage.failed?'partial':coverage.withCorners||coverage.withXg?'ok':'empty')}};
}
