import {norm,when as instant} from './parlays.js';
const validId=n=>Number.isSafeInteger(n)&&n>0;
const leagues=new Map(Object.entries({
  'eng.1':[1],'por.1':[2],'esp.1':[3],'ita.1':[4],'ger.1':[5],'fra.1':[6],
  'uefa.champions':[7],'uefa.europa':[8],'bra.1':[9],'ned.1':[10],'usa.1':[18],'mex.1':[19,20]
}));
// Pares de identificadores cotejados en por.1 en los eventos ESPN 401885363 y 401885358.
const aliases=[
  ['2994',31,'Braga','Sporting Braga'],['21607',3402,'Académico de Viseu','Académico Viseu FC'],
  ['2250',22,'Sporting CP','Sporting CP'],['12216',33,'Estoril','Estoril Praia']
];

function sameTeam(team,g,i) {
  const id=String(team?.espnId), name=norm(team?.name), other=norm(i?g.away:g.home);
  if (!/^[1-9]\d*$/.test(id) || !name || !validId(g.ids[i])) return false;
  const pair=g.league===2 && aliases.find(([a,b])=>a===id || b===g.ids[i]);
  if (pair) return pair[0]===id && pair[1]===g.ids[i] && norm(pair[2])===name && norm(pair[3])===other;
  return name===other;
}

export function matchesSoccer(m,g) {
  return /^soccer-[1-9]\d*$/.test(m.id) && !m.isCompleted && !m.isPostponed &&
    (!m.statusName || m.statusName==='STATUS_SCHEDULED') && leagues.get(m.leagueCode)?.includes(g.league) &&
    instant(m.gameDate)===instant(g.start) && String(m.home?.espnId)!==String(m.away?.espnId) &&
    sameTeam(m.home,g,0) && sameTeam(m.away,g,1);
}

export const soccerCode=id=>[...leagues].find(([,ids])=>ids.includes(id))?.[0]??null;
