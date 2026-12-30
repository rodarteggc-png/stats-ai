// Parte médico de la liga. La fecha y las horas de los cruces están en hora del Este.
import {normalizeTeamToAbbr as abbr} from '../../src/services/sleeperService.js';
const minute=60000;
const eastern=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:true});
function et(ms) {
  const {year,month,day,hour,minute,dayPeriod}=Object.fromEntries(eastern.formatToParts(ms).map(p=>[p.type,p.value]));
  return {year,month,day,hour,minute,dayPeriod,date:month+'/'+day+'/'+year,time:hour+':'+minute};
}
export function reportSlot(ms) {
  const at=Math.floor(ms/(15*minute))*15*minute;
  const {year,month,day,hour,minute:mm,dayPeriod}=et(at);
  return {at,header:`Injury Report: ${month}/${day}/${year.slice(2)} ${hour}:${mm} ${dayPeriod}`,
    url:`https://ak-static.cms.nba.com/referee/injury/Injury-Report_${year}-${month}-${day}_${hour}_${mm}${dayPeriod}.pdf`};
}

export const keyName=s=>String(s??'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]/g,'');
const statuses=new Set(['Probable','Doubtful','Questionable','Available','Out']);
function check(ok) { if (!ok) throw Error('Formato o identidad del parte NBA no verificable'); }

export async function parseReport(bytes,slot) {
  const {getDocumentProxy}=await import('unpdf');
  const doc=await getDocumentProxy(new Uint8Array(bytes),{isEvalSupported:false});
  const games=[];
  let date,time,game,team;
  try {
    check(doc.numPages>0 && doc.numPages<=40);
    for (let n=1;n<=doc.numPages;n++) {
      const page=await doc.getPage(n);
      const items=(await page.getTextContent()).items.filter(i=>i.str?.trim());
      const groups=new Map();
      for (const item of items) {
        const [,,,,x,y]=item.transform;
        const k=Math.round(y);
        if (!groups.has(k)) groups.set(k,[]);
        groups.get(k).push({x,s:item.str.trim()});
      }
      let heading=false,footer=false;
      for (const [y,words] of [...groups].sort((a,b)=>b[0]-a[0])) {
        words.sort((a,b)=>a.x-b.x);
        const col=(min,max)=>words.filter(w=>w.x>=min && w.x<max).map(w=>w.s).join(' ');
        const line=col(0,1000);
        if (y>520) { if(line===slot.header) heading=true; continue; }
        if (y<65) { if (line==='Page '+n+' of '+doc.numPages) footer=true; continue; }
        if (line.startsWith('Game Date Game Time Matchup')) continue;
        const d=col(0,115), t=col(115,195),pair=col(195,260),title=col(260,420);
        const name=col(420,581), state=col(581,663);
        if (d) { check(/^\d\d\/\d\d\/\d{4}$/.test(d) && pair); date=d;time=null; }
        if (t) { check(/^\d\d:\d\d \(ET\)$/.test(t) && pair); time=t.slice(0,5); }
        if (pair) {
          check(date && time && /^[A-Z]{3}@[A-Z]{3}$/.test(pair) && title);
          game={date,time,pair,teams:{}};
          games.push(game);
        }
        if (title) {
          const code=abbr(title);
          check(game && code && game.pair.split('@').includes(code) && !game.teams[code]);
          team=game.teams[code]={submitted:!line.includes('NOT YET SUBMITTED'),players:[]};
        }
        if (!name && !state) continue;
        check(team?.submitted && statuses.has(state) && /^[^,]+, .+$/.test(name));
        const display=name.split(', ').reverse().join(' ');
        check(!team.players.some(p=>keyName(p.name)===keyName(display)));
        team.players.push({name:display,status:state});
      }
      check(heading && footer);
    }
    check(games.length && games.every(g=>Object.keys(g.teams).length===2));
    // Evitar dar por recibido un parte vacío tras un cambio de formato.
    for (const game of games) for (const team of Object.values(game.teams))
      if (team.submitted && !team.players.length) team.submitted=null;
    return {...slot,games};
  } finally {await doc.loadingTask.destroy();}
}

export function matchReport(report,g) {
  const {date,time}=et(Date.parse(g.start));
  const ids=[abbr(g.home),abbr(g.away)];
  const candidates=report?.games?.filter(r=>r.date===date && r.time===time && r.pair===ids[1]+'@'+ids[0]);
  if (candidates?.length!==1) return null;
  return ids.map(code=>candidates[0].teams[code]??null);
}

let cached;
export async function officialReport(read=fetch,clock=Date.now) {
  const now=clock(), slot=reportSlot(now);
  if (read===fetch && cached?.at===slot.at && now>=cached.time && now-cached.time<60000) return cached.promise;
  const promise=(async()=>{
    for(const s of [slot,reportSlot(slot.at-15*minute)]) {
      try {
        const res=await read(s.url,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(4500)});
        if (!res.ok) {
          if ([403,404].includes(res.status)) continue;
          return null;
        }
        const modified=Date.parse(res.headers.get('last-modified'));
        if (modified>clock() || Number(res.headers.get('content-length'))>3000000) return null;
        const bytes=new Uint8Array(await res.arrayBuffer());
        if (bytes.length>3000000 || String.fromCharCode(...bytes.slice(0,5))!=='%PDF-') return null;
        const parsed=await parseReport(bytes,s);
        return {...parsed,receivedAt:clock()};
      } catch { return null; }
    }
    return null;
  })();
  if (read===fetch) cached={time:now,at:slot.at,promise};
  return promise;
}
