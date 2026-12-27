import {performanceData} from './performance.mjs';
import {catalog,reportFor} from '../api/_lib/matchReport.js';
import { precisionReport } from './precisionReport.mjs';
import { boxRows } from '../api/_lib/players.js';
import { getGameWeather } from '../src/services/weatherService.js';
// Comprobaciones reproducibles con fuentes externas. No escribe en el registro.
import { appendFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import {espnBook,decimal} from '../src/utils/espnEvidence.js';
import { readLedgerRows,readJsonLines,dataDir } from './ledgerReport.mjs';
import { espnJson, extractClosing } from './captureClosingOdds.mjs';
import { gradePendingPicks } from './gradeLedger.mjs';
import { runBacktest } from './backtest.js';
import { shadowReport } from './calibrationShadow.mjs';
import { starters } from '../src/services/confirmedLineups.js';
import { rotation } from '../src/services/sportEvidence.js';
import { footballMetrics } from '../src/services/sportsApi.js';
import { fetchLiveMlbTeamStats, fetchPitcherKStats, lastMlbGame } from '../src/services/mlbObserved.js';
import { recentGames, observeContext } from './realContext.mjs';
import { getSleeperInjuries } from '../src/services/sleeperService.js';

const base = 'https://site.api.espn.com/apis/site/v2/sports';
const rows = readLedgerRows();
const historical = rows.filter(r => ['ncaaf-tot-ncaaf-401869963','ncaaf-spread-h-ncaaf-401869963'].includes(r.id));
const checks = {
  async marketCalibration() {
    const load=name=>readJsonLines(dataDir+'/shadow_'+name+'.jsonl');
    const report=precisionReport(load('precision'),load('precision_results'),load('publications'));
    assert.ok(report.groups.length>0,'Sin comparaciones publicadas para verificar');
    let pairs=0;
    for (const g of report.groups) {
      pairs+=g.events;
      for (const [model,bins] of Object.entries(g.bins)) {
        assert.equal(bins.reduce((n,b)=>n+b.events,0),g.events);
        for (const b of bins) {
          assert.ok(b.hits>=0 && b.hits<=b.events);
          assert.ok(b.wilson95[0]<=b.observed && b.wilson95[1]>=b.observed);
        }
        if (model!=='marketProbability') {
          const c=g.comparisons[model];
          assert.ok(c.dates>=1 && c.dates<=g.events);
          assert.ok(Math.abs(c.delta-(g.brier[model]-g.brier.marketProbability))<1e-6);
        }
      }
    }
    assert.equal(pairs+Object.values(report.excluded).reduce((a,b)=>a+b,0),report.rows);
    let measured=0;
    for (const g of report.sensitivity.groups) {
      for (const b of g.buckets) {
        measured+=b.n;
        for (const v of [b.base,b.midpoint,b.market]) {
          if (!b.n) assert.equal(v,null);
          else assert.ok(Number.isFinite(v) && v>=0 && v<=1);
        }
      }
    }
    assert.ok(measured<=pairs);
    return {pairs,groups:report.groups.length,excluded:report.excluded,sensitivityPairs:measured};
  },
  async nbaReview() {
    const data=performanceData();
    const game=catalog(data,{games:[]},Date.now()).find(g=>g.sport==='nba' && g.forecasts.length);
    if (!game) return {status:'no_upcoming_forecast'};
    const result=await reportFor(game,data);
    const context=result.context;
    if (!context) return {event:game.event,status:'no_verified_context'};
    const counts=[];
    for (const team of context.players??[]) {
      const a=team.availability;
      if (!a) continue;
      assert.equal(team.games.length,3);
      const reports=result.live.teams.find(t=>t.id===team.team).injuryReports;
      assert.equal(a.matched.length+a.unmatched,reports.length);
      for (const p of a.matched) {
        assert.ok(reports.some(r=>r.athleteId===p.id && r.reportedAt===p.reportedAt));
        assert.ok(p.minutes>0 && p.shots>=0 && p.assists>=0);
      }
      assert.equal(a.probabilityAdjustment,null);
      counts.push({team:team.team,matched:a.matched.length,unmatched:a.unmatched});
    }
    const scenarios=context.review.filter(r=>r.sensitivity);
    for (const r of scenarios) {
      assert.equal(r.sensitivity.approved,false);
      assert.equal(r.approved,false);
      assert.ok(!r.path?.lineChanged);
    }
    return {event:game.event,at:result.checkedAt,counts,scenarios:scenarios.length};
  },
  async forecast() {
    const start = new Date(Date.now() + 2 * 3600000).toISOString();
    const weather = await getGameWeather('Jacksonville Jaguars','nfl',start);
    assert.equal(weather?.forecastFor, start.slice(0,13) + ':00Z');
    assert.ok(Number.isFinite(weather.windMph));
    return { stadium:weather.stadiumName, forecastFor:weather.forecastFor, windMph:weather.windMph };
  },
  async footballEfficiency() {
    const report = {};
    for (const [league, id] of [['nfl','11'],['college-football','333']]) {
      const data = await espnJson(base + '/football/' + league + '/teams/' + id + '/statistics');
      const metrics = footballMetrics(data, id);
      assert.ok(metrics.ypp > 0 && metrics.yppAllowed > 0 && Number.isFinite(metrics.to));
      assert.equal(footballMetrics(data, 'wrong-team').ypp, null);
      report[league] = { id, season:metrics.season, ypp:metrics.ypp, allowed:metrics.yppAllowed, turnoverDiff:metrics.to };
    }
    return report;
  },
  async seasonSplits() {
    const report = {};
    for (const [path,id] of [['soccer/eng.1','359'],['football/college-football','333']]) {
      const url = base + '/' + path + '/teams/' + id + '/schedule' + (id === '333' ? '?season=2026&seasontype=2' : '');
      const schedule = await espnJson(url);
      const games = recentGames(schedule, id, Date.now());
      assert.ok(games?.length && games.every(g => g.id && g.opponent && g.venue));
      report[path] = { id, completed:games.length, home:games.filter(g => g.venue === 'home').length,
        away:games.filter(g => g.venue === 'away').length, ranked:games.map(g => g.opponentRank).filter(Boolean) };
    }
    return report;
  },
  async mlbPitching() {
    const team = await fetchLiveMlbTeamStats(147, 2025);
    const pitcher = await fetchPitcherKStats(608331, 2025);
    assert.ok(team.bullpenWhip > 0 && team.ops > 0 && pitcher.whip > 0 && pitcher.k9 > 0);
    const workload = await lastMlbGame(147,Date.parse('2025-07-04T08:00:00Z'),espnJson);
    assert.ok(workload?.gamePk === 777260 && workload.reliefPitches > 0 && workload.exitVelocityMph > 0);
    return { historicalOnly:2025, teamId:147, workload, team, pitcherId:608331, pitcher };
  },
  async nbaRotation() {
    const box = await espnJson(base + '/basketball/nba/summary?event=401910091');
    const previous = { id:'401910091', date:box.header.competitions[0].date };
    const teams=box.header.competitions[0].competitors;
    const own=teams.find(t=>t.team.id==='30'),rival=teams.find(t=>t.team.id!=='30');
    const lines=boxRows(box,'30',{...previous,home:own.homeAway==='home',opponentId:rival.team.id,
      scored:Number(own.score),conceded:Number(rival.score)});
    assert.ok(lines?.length>=5);
    assert.equal(lines.reduce((sum,p)=>sum+p.points,0),Number(own.score));
    const players = rotation(box,'30',previous);
    assert.ok(players?.length >= 5);
    assert.equal(rotation(box,'30',{...previous,id:'other'}),null);
    return { historicalOnly:previous.id, team:'30', players:players.length, minutes:players.reduce((n,p)=>n+p.minutes,0) };
  },

  async historicalESPN() {
    assert.equal(historical.length,2);
    const summary = await espnJson(base+'/football/college-football/summary?event=401869963');
    assert.equal(summary.header.id,'401869963');
    let odds = summary.pickcenter?.find(o=>/^draft\s?kings$/i.test(o?.provider?.name));
    let endpoint = 'summary';
    if (!odds) {
      // ESPN puede omitir la casa del resumen según la región. Confirmar el mismo
      // evento y los dos equipos antes de leer exclusivamente el cierre histórico.
      const event = summary.header.id;
      const route = '/events/'+event+'/competitions/'+event+'/odds';
      const feed = await espnJson('https://sports.core.api.espn.com/v2/sports/football/leagues/college-football'+route);
      const providers = feed.items.filter(o=>o.provider?.id === '100' && /^draft\s?kings$/i.test(o.provider.name));
      assert.equal(providers.length,1,'DraftKings sin cierre histórico único');
      const [book] = providers;
      assert.ok(new URL(book.$ref).pathname.endsWith(route+'/100'));
      const spread = {};
      for (const side of ['home','away']) {
        const team = summary.header.competitions[0].competitors.find(t=>t.homeAway===side).team;
        const quote = book[side+'TeamOdds'];
        assert.ok(team.id && new URL(quote.team.$ref).pathname.endsWith('/teams/'+team.id));
        spread[side] = {close:{line:quote.close.pointSpread.american,odds:quote.close.spread.american}};
      }
      const total = {};
      for (const side of ['over','under']) {
        total[side] = {close:{line:book.close.total.american,odds:book.close[side].american}};
      }
      odds = {pointSpread:spread,total};
      endpoint = 'core';
    }
    const {graded} = await gradePendingPicks({strict:true,
      inputRows:historical.map(r=>({...r,status:'PENDING'}))});
    assert.equal(graded.length,2);
    return graded.map(({pick,game,result,score})=>{
      assert.equal(game.eventId,summary.header.id);
      assert.equal(result,pick.result);
      assert.equal(score,pick.score);
      const close = extractClosing(pick,odds,...pick.game.split(' vs '));
      assert.ok(close.ok && !close.lineMoved && close.closingOdds > 1,
        'ESPN histórico '+summary.header.id+' '+pick.pick+' — '+(close.reason ?? 'precio no válido'));
      return {endpoint,eventId:game.eventId, pick:pick.pick,score,result,reported:pick.placedOdds,closing:close.closingOdds};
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
  async shadowFinalESPN() {
    const inputRows=readJsonLines(dataDir+'/shadow_picks.jsonl').filter(r=>r.evidence?.espnEventId==='401910129');
    assert.equal(inputRows.length,2);
    const {graded}=await gradePendingPicks({inputRows,strict:true});
    assert.equal(graded.length,inputRows.length,'Final de Minnesota sin verificar');
    for (const {game,score,result} of graded) {
      assert.deepEqual(game.teamIds,['16','13']);
      assert.equal(score,'118-121');
      assert.equal(result,'LOST');
    }
    return {eventId:graded[0].game.eventId,scheduled:inputRows[0].gameDate,
      observed:graded[0].game.date,score:graded[0].score,decisions:graded.length};
  },
  async nbaESPN() {
    const board = await espnJson(base+'/basketball/nba/scoreboard');
    const event = board.events.find(e=>e.competitions[0].status.type.state==='pre' && Date.parse(e.date)>Date.now());
    if (!event) return {status:'no_upcoming_game'};
    const context = await observeContext(event,{league:'nba',sport:'basketball'});
    assert.ok(context?.home.recent?.length && context.away.recent?.length);
    const odds=event.competitions[0].odds?.find(o=>/^draft\s?kings$/i.test(o?.provider?.name));
    const book=espnBook(odds);
    const total=book?.total.over;
    if (total) {
      const raw=odds.total.over.current?.odds ?? odds.total.over.close?.odds;
      assert.equal(total.american,Number(raw));
      assert.ok(decimal(total.american)>1);
    }
    return {eventId:event.id,observedAt:context.observedAt,total:total ?? null,teams:[context.home,context.away].map(t=>({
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
const diagnostics = [];
for (const [name,check] of Object.entries(checks)) {
  const observedAt = new Date().toISOString();
  try {
    const data = await check();
    console.log(name, JSON.stringify(data));
    diagnostics.push({name,observedAt,status:data.status ?? 'ok'});
  } catch (error) {
    console.error(name,error.message);
    diagnostics.push({name,observedAt,status:'failed',reason:error.message.slice(0,240)});
    process.exitCode = 1;
  }
}
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,
  '## Comprobaciones con datos reales\n\n```json\n'+JSON.stringify(diagnostics,null,2)+'\n```\n');
