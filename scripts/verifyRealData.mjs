// Comprobaciones reproducibles con fuentes externas. No escribe en el registro.
import assert from 'node:assert/strict';
import { readLedgerRows } from './ledgerReport.mjs';
import { espnJson, extractClosing } from './captureClosingOdds.mjs';
import { gradePendingPicks } from './gradeLedger.mjs';
import { runBacktest } from './backtest.js';
import { shadowReport } from './calibrationShadow.mjs';
import { starters } from '../src/services/confirmedLineups.js';
import { observeContext } from './realContext.mjs';
import { getSleeperInjuries } from '../src/services/sleeperService.js';

const base = 'https://site.api.espn.com/apis/site/v2/sports';
const rows = readLedgerRows();
const historical = rows.filter(r => r.id.endsWith('-401869963'));
const checks = {
  async historicalESPN() {
    assert.equal(historical.length,2);
    const summary = await espnJson(base+'/football/college-football/summary?event=401869963');
    assert.equal(summary.header.id,'401869963');
    const odds = summary.pickcenter.find(o=>o.provider.name === 'DraftKings');
    const {graded} = await gradePendingPicks({strict:true,
      inputRows:historical.map(r=>({...r,status:'PENDING'}))});
    assert.equal(graded.length,2);
    return graded.map(({pick,game,result,score})=>{
      assert.equal(game.eventId,summary.header.id);
      assert.equal(result,pick.result);
      assert.equal(score,pick.score);
      const close = extractClosing(pick,odds,...pick.game.split(' vs '));
      assert.ok(close.ok && !close.lineMoved && close.closingOdds > 1);
      return {eventId:game.eventId, pick:pick.pick,score,result,reported:pick.placedOdds,closing:close.closingOdds};
    });
  },
  async replayAndCalibration() {
    const backtest = runBacktest(rows);
    const shadow = shadowReport(rows);
    assert.equal(runBacktest(historical).included,0);
    assert.equal(shadowReport(historical).eligible,0);
    return {rows:rows.length,verified:backtest.included,excluded:backtest.excluded,paired:shadow.overall.paired};
  },
  async soccerESPN() {
    const data = await espnJson(base+'/soccer/eng.1/summary?event=401879205');
    assert.equal(data.header.id,'401879205');
    const counts = data.header.competitions[0].competitors.map(t=>starters(data,t.team.id)?.length);
    assert.deepEqual(counts,[11,11]);
    assert.equal(await observeContext(data.header,{sport:'soccer',league:'eng.1'}),null);
    return {historicalOnly:data.header.id,counts};
  },
  async nbaESPN() {
    const board = await espnJson(base+'/basketball/nba/scoreboard');
    const event = board.events.find(e=>e.competitions[0].status.type.state==='pre' && Date.parse(e.date)>Date.now());
    if (!event) return {status:'no_upcoming_game'};
    const context = await observeContext(event,{league:'nba',sport:'basketball'});
    assert.ok(context?.home.recent?.length && context.away.recent?.length);
    return {eventId:event.id,observedAt:context.observedAt,teams:[context.home,context.away].map(t=>({
      name:t.name,form:t.recent.map(r=>r.result),hoursBetweenStarts:t.hoursBetweenStarts,
      injuryReports:t.injuries?.reports.length ?? null}))};
  },
  async mlb() {
    const data = await espnJson('https://statsapi.mlb.com/api/v1/schedule?sportId=1&date=2025-07-04');
    assert.ok(data.dates[0].games.every(g=>g.gamePk && g.teams.home.team.id && g.teams.away.team.id));
    assert.ok(data.totalGames>0);
    return {historicalOnly:data.dates[0].date,games:data.totalGames};
  },
  async sleeper() {
    const counts = {};
    for (const league of ['nba','nfl']) {
      const teams = await getSleeperInjuries(league);
      assert.ok(teams?.size);
      counts[league] = teams.size;
    }
    return counts;
  }
};
for (const [name,check] of Object.entries(checks)) {
  try { console.log(name, JSON.stringify(await check())); }
  catch (error) { console.error(name,error.message); process.exitCode = 1; }
}
