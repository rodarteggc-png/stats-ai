import test from 'node:test';
import assert from 'node:assert/strict';
import { missingEvidence, prepareSlate, rotation, summarizeSchedule } from '../src/services/sportEvidence.js';
import { footballMetrics } from '../src/services/sportsApi.js';
import { gameWorkload, pitchingMetrics } from '../src/services/mlbObserved.js';
import { calculatePitcherKProjection } from '../src/utils/mlbProps.js';
import { getGameWeather } from '../src/services/weatherService.js';
import { evaluateEnsembleConsensus } from '../src/utils/ensemble.js';
import { classifyOpportunity } from './alertEngine.js';

const now = Date.parse('2026-12-14T23:00:00Z');
const iso = delta => new Date(now + delta).toISOString();
const match = () => ({
  id:'nba-401910104', home:{name:'Charlotte Hornets',espnId:'30'},
  away:{name:'Toronto Raptors',espnId:'28'}, gameDate:iso(3600000), oddsFetchedAt:iso(0)
});

test('Se excluyen cuotas de otra hora, eventos duplicados, identidades incompatibles y precios contradictorios', async () => {
  for (const delta of [1,-900001]) {
    assert.ok(missingEvidence({...match(),oddsFetchedAt:iso(delta)}, 'nba',now).includes('prices'));
  }
  const m = match();
  m.away.espnId = m.home.espnId;
  m.conflictingPrice = true;
  const {excluded,eligible} = await prepareSlate({nba:[m,match()]},async()=>({ok:false}),()=>now);
  assert.equal(eligible.nba.length,0);
  assert.ok(excluded.every(e=>e.reasons.includes('duplicate_event')));
  assert.ok(excluded[0].reasons.includes('team_ids') && excluded[0].reasons.includes('conflicting_price'));
  assert.ok(excluded[0].reasons.includes('injuries') && excluded[0].reasons.includes('rotation'));
});

test('Una tabla estática, vencida o unilateral no habilita fútbol', async () => {
  const m = {...match(), leagueCode:'eng.1', id:'soccer-1'};
  m.home.xG = 1.35;
  assert.ok(!missingEvidence(m,'soccer',now).includes('rest'));
  assert.ok(missingEvidence(m,'soccer',now).includes('xg'));
  m.teamXg = { generatedAt:iso(0), home:{n:3,xgFor:1.1} };
  assert.ok(missingEvidence(m,'soccer',now).includes('xg'));
  m.teamXg.away = {n:3,xgFor:1.2};
  m.teamXg.generatedAt = iso(-49*3600000);
  assert.ok(missingEvidence(m,'soccer',now).includes('xg'));
  m.teamXg.generatedAt = iso(0);
  assert.ok(!missingEvidence(m,'soccer',now).includes('xg'));
  assert.ok(missingEvidence(m,'soccer',now).includes('rest'));
});

test('NCAAF usa solo juegos completos anteriores y detecta marcadores contradictorios', () => {
  const game = {id:'401856757', date:iso(-86400000), competitions:[{status:{type:{completed:true,state:'post'}},
    competitors:[{team:{id:'333'},homeAway:'home',score:{value:23}}, {team:{id:'2'},score:{value:30},curatedRank:{current:99}}]}]};
  const schedule = {team:{id:'333'},events:[game,{...game,id:'future',date:iso(60)}]};
  const form = summarizeSchedule(schedule,'333',now+86400000,now,'home');
  assert.equal(form.games,1);
  assert.equal(form.hoursBetweenStarts,48);
  assert.equal(form.margin,-7);
  assert.equal(form.venueGames,1);
  assert.equal(form.rankedOpponents,null);
  const conflict = structuredClone(game);
  conflict.competitions[0].competitors[0].score.value = 0;
  schedule.events.push(conflict);
  assert.equal(summarizeSchedule(schedule,'333',now+86400000,now,'home'),null);
});

test('NFL conserva el diferencial cero y no deriva yardas de Elo o de otro equipo', () => {
  const categories = [{stats:[{name:'totalYards',value:4015},{name:'totalOffensivePlays',value:820},
    {name:'turnOverDifferential',value:0}]}];
  const data = {team:{id:'11'},results:{stats:{categories}}};
  const team = footballMetrics(data,'11');
  assert.equal(team.ypp,4.90);
  assert.equal(team.to,0);
  assert.equal(team.yppAllowed,null);
  assert.equal(footballMetrics(data,'12').ypp,null);
  assert.equal(footballMetrics(null,'11').to,null);
});

test('MLB usa outs para K/9 y rechaza estadísticas o juegos incompletos', () => {
  assert.equal(pitchingMetrics({inningsPitched:'5.1',strikeOuts:8}).k9,13.5);
  assert.equal(pitchingMetrics({inningsPitched:'0.0',strikeOuts:0}).k9,null);
  assert.equal(pitchingMetrics({}).whip,null);
  assert.equal(calculatePitcherKProjection({k9:8.71,whip:1.1,era:2.86},{}),null);
  assert.equal(gameWorkload({allPlays:[{about:{isComplete:false}}]},true,now),null);
  const reasons = missingEvidence(match(),'mlb',now);
  assert.ok(reasons.includes('starters') && reasons.includes('ops_bullpen'));
});

test('NBA rechaza una rotación de otro partido y la baja de un titular previo', () => {
  assert.equal(rotation({header:{id:'1'}},'30',{id:'2'}),null);
  const m = match();
  m.home.formEvidence = {missingStarters:['4433249']};
  assert.ok(missingEvidence(m,'nba',now).includes('starter_out'));
});

test('El clima desconocido y la simulación incompleta no se sustituyen con valores favorables', async () => {
  assert.equal(await getGameWeather('Sin sede','ncaaf'),null);
  const vote = evaluateEnsembleConsensus({sport:'nba',mcStats:{},match:{},probs:{},pick:'OVER 222',pickType:'Totales',prob:60,odds:1.9,edgeVal:5});
  assert.equal(vote.breakdown[1].passed,null);
  assert.equal(classifyOpportunity({ oddsSource:'espn', odds:1.91, match:{oddsFetchedAt:new Date(Date.now()+60000).toISOString()} }).vetoReason,'odds_stale');
});

test('El radar usa la cuota del lado solicitado y nunca traspasa el precio a otra línea', async () => {
  const {priceRadarPick} = await import('../src/utils/radarPrice.js');
  const m = {...match(), evidence:{}, market:{provider:'DraftKings',overOdds:2.04,underOdds:1.85},vegas:{overUnder:222}};
  const pick = {match:m, pick:'UNDER 222 Pts', prob:57, odds:1.91};
  assert.equal(priceRadarPick(pick, now).odds,'1.85');
  assert.equal(priceRadarPick({...pick,pick:'UNDER 223 Pts'}, now),null);
  assert.equal(priceRadarPick(pick, now+901000),null);
});

test('La estimación de ponches no crea una línea ni un precio de mercado', () => {
  const pitcher = {name:'Max Fried',k9:8.71,whip:1.1,era:2.86};
  assert.equal(calculatePitcherKProjection(pitcher,{kRate:21}),null);
  const quote = {market:'player_strikeouts',player:pitcher.name,line:6.5,underDecimal:1.82,overDecimal:2.01};
  const result = calculatePitcherKProjection(pitcher,{kRate:21},'', [quote]);
  assert.equal(result.marketOdds,1.82);
  assert.equal(result.line,6.5);
  assert.equal(calculatePitcherKProjection(pitcher,{kRate:21},'', [quote,quote]),null);
});

test('La importación del espejo conserva las observaciones sin alterar su procedencia', async () => {
  const {normalizeRealEntry} = await import('./realImport.mjs');
  const entry = {oddsProvider:'DraftKings', oddsFetchedAt:iso(0), line:0, evidence:{eventId:'nba-401910104'}};
  const row = normalizeRealEntry(entry);
  assert.equal(row.source,'telegram_mirror');
  for (const key of Object.keys(entry)) assert.deepEqual(row[key],entry[key]);
});
