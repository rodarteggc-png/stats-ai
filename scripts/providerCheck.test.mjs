import test from 'node:test';
import assert from 'node:assert/strict';
import { checkProviders, statsEvidence, hasPregameMarket } from './providerCheck.mjs';

test('sin claves o con bloqueo no insiste ni publica datos privados', async () => {
  let calls = 0;
  const blocked = async () => { calls++; return new Response('private', {status: 429}); };
  await checkProviders({}, blocked);
  assert.equal(calls, 0);
  const result = await checkProviders({BZZOIRO_API_KEY:'private', ODDSPAPI_API_KEY:'private'}, blocked);
  assert.equal(calls, 2);
  assert.equal(result.bzzoiro.ligaMX.status, 'http_429');
  assert.equal(result.oddsPapi.status, 'http_429');
  assert.ok(!JSON.stringify(result).includes('private'));
});

test('no mezcla xG estimado, cero y ausencia', () => {
  const side = {corner_kicks:0, xg:{actual:0, estimated:false}};
  const data = {event_id:1, stats:{home:side, away:side}, xg_estimated:false};
  assert.equal(statsEvidence(data, 1).xg, true);
  assert.equal(statsEvidence(data, 2).status, 'invalid');
  for (const flag of [true, null, undefined]) {
    const result = statsEvidence({...data, xg_estimated:flag}, 1);
    assert.equal(result.xg, false);
    assert.equal(result.corners, true);
  }
});

test('protege reserva y no expone cuenta ni excepciones', async () => {
  let calls = 0;
  const sub = {is_active:true,subscription_id:'private', sport_ids:[10],bookmakers:{bet365:{}},
    request_limit:250,request_count:240};
  const run = () => checkProviders({ODDSPAPI_API_KEY:'private'}, async url => {
    calls++;
    if (!url.includes('/account?')) throw Error(url);
    return Response.json({api_key:'private',current_subscription_id:'private',subscriptions:[sub]});
  });
  assert.equal((await run()).oddsPapi.sample, 'skipped');
  assert.equal(calls, 1);
  sub.request_count--;
  const report = await run();
  assert.equal(calls, 3);
  assert.equal(report.oddsPapi.sample, 'network_or_json_error');
  assert.ok(!JSON.stringify(report).includes('private'));
});

test('solo cuenta mercados completos, activos y previos', () => {
  const now = Date.now();
  const o = {players:{0:{price:2, active:true, changedAt:new Date(now).toISOString()}}};
  const b = {bookmakerIsActive:true, suspended:false, markets:{101:{marketActive:true,outcomes:{1:o,2:o,3:o}}}};
  const e = {fixtureId:'test',sportId:10,tournamentId:17,statusId:0,startTime:new Date(now+1000).toISOString(),bookmakerOdds:{bet365:b}};
  assert.ok(hasPregameMarket(e,'bet365',now));
  assert.ok(!hasPregameMarket(e,'bet365',now+1000));
  b.suspended = true;
  assert.ok(!hasPregameMarket(e,'bet365',now));
});
