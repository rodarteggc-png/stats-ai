import test from 'node:test';
import assert from 'node:assert/strict';
import {parseBoard,selection} from './bookBoard.mjs';
import {forecast,studyReport,qualityAtEntry} from './marketStudy.mjs';
import {partialPairs,completePair} from './updateTeamXg.mjs';
import {readJsonLines,dataDir} from './ledgerReport.mjs';
import {runKey} from './publicationProof.mjs';

const row=readJsonLines(dataDir+'/shadow_picks.jsonl').find(r=>r.evidence.espnEventId==='401874295' && r.line===43.5);
const info=selection(row);
const quotes=[{book:'bet365',american:-110,oppositeAmerican:-115},{book:'fanduel',american:-114,oppositeAmerican:-106}];
test('no se mezclan líneas ni columnas sin precio',()=>{
  const cell=(v,p)=>'<td class="game-odds"><span class="data-value">'+v+'</span><small class="data-odds">'+p+'</small></td>';
  const team=t=>'<td><span class="team-name"><a aria-label="'+t+'"></a></span></td>';
  const html='<h1>Indiana Hoosiers @ BYU Cougars Lines and Odds</h1><table class="odds-table game-table "><thead>'+
    ['bet365','fanduel'].map(k=>'<th class="book-logo"><img alt="'+k+'"/></th>').join('')+
    '</thead><tbody id="odds-table-total--123"><tr><td class="game-time"><a data-role="localtime" data-value="'+row.gameDate+'"></a></td>'+
    team('Indiana')+cell('o43.5',-110)+cell('o44.5',-114)+'</tr><tr>'+team('BYU')+cell('u43.5',-115)+cell('u44.5',-106)+'</tr></tbody></table>';
  const read=s=>parseBoard(s,info,Date.parse(row.gameDate),'123');
  assert.deepEqual(read(html).quotes,[quotes[0]]);
  assert.equal(read(html).moved.length,1);
  assert.equal(read(html.replace('Indiana Hoosiers','Indiana')),null);
  assert.equal(read(html.replace(cell('o43.5',-110),'')),null);
  assert.equal(read(html.replace('u43.5','u44.5')).quotes.length,0);
});
test('comprobante prepartido, predicciones congeladas y exclusión de duplicados',()=>{
  const at=new Date(Date.parse(row.gameDate)-7200000).toISOString();
  const x={version:'books-v1',source:'scoresandodds',pickId:row.id,gameDate:row.gameDate,period:'full_game',...info,
    boardId:'123',capturedAt:at,recordedAt:at,slot:'early',quotes,revision:'a'.repeat(40),attempt:'1',runId:'9',forecast:forecast(row,quotes)};
  assert.ok(x.forecast);
  const run=(records,publishedBy=at)=>studyReport([{row,view:{priceVerified:true,result:'WON'},finalValid:true}],records,
    new Map([[runKey(x),{jobId:'123',publishedBy}]]));
  assert.equal(run([x]).impact[0].n,1);
  assert.equal(run([x],row.gameDate).impact[0].n,0);
  assert.equal(run([x,x]).invalid,1);
  assert.equal(run([{...x,forecast:{...x.forecast,full:1}}]).invalid,1);
  assert.equal(forecast(row,quotes.slice(0,1)),null);
  assert.equal(qualityAtEntry(row).score,100);
  assert.equal(qualityAtEntry({...row,priceObservation:null}).score,20);
});
test('reconsulta de xG conserva los ceros, rechaza contradicciones y no se repite',()=>{
  const teams={};
  for(const id of [1,2]) teams[id]={apiFootballId:id,fixtures:[{teamId:id,opponentId:3-id,fixtureId:9,leagueId:5,
    provider:'api-sports',xgFor:null,xgAgainst:null,cornersFor:0,cornersAgainst:0,date:'2026-01-01T12:00Z',observedAt:'2026-01-01T16:00Z'}]};
  const at='2026-01-02T16:00Z';
  const [pair]=partialPairs(teams,Date.parse(at));
  const result={fixture:9,teams:[{teamId:2,corners:0,xg:1},{teamId:1,corners:0,xg:0}]};
  assert.equal(completePair(pair,{...result,fixture:8},at),null);
  assert.equal(completePair(pair,result,at)[0].xgFor,0);
  teams[1].fixtures[0].xgCheckedAt=at;
  assert.equal(partialPairs(teams,Date.parse(at)).length,0);
});
