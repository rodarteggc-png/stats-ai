import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {performanceData} from './performance.mjs';
import {summarize} from '../src/utils/performance.js';

test('sin evidencia no hay tasas, con reembolso no hay acierto',()=>{
  const s=summarize([{decision:'approved',result:'PUSH',stake:1,pnl:0}]);
  for(const k of ['rate','gap','brier','market','clv','roi']) assert.equal(s[k],null);
});
test('ROI ponderado solo con montos oficiales y Brier pareado',()=>{
  const r={decision:'official',prob:60,raw:55,result:'WON',marketProb:.5,event:'1',stake:2,pnl:2};
  const s=summarize([r,{...r,result:'LOST',marketProb:null,stake:1,pnl:-1},{...r,stake:null,pnl:null}]);
  assert.equal(s.roiN,2);
  assert.ok(Math.abs(s.roi-100/3)<1e-8);
  assert.equal(s.paired,2);
  assert.equal(s.events,1);
  assert.equal(s.market,.25);
  assert.ok(s.calibrated<s.raw);
});
test('revalida precio, evento, resultado y cierre sin confiar en etiquetas',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'panel-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const write=(k,r)=>fs.writeFileSync(path.join(dir,'shadow_'+k+'.jsonl'),JSON.stringify(r)+'\n');
  const gameDate='2026-01-01T18:00:00Z',game='A vs B',pick='OVER 2.5';
  const q={gameDate,game,pick,pickId:'id',observedGame:game,observedKickoff:gameDate,eventId:'1',source:'espn_draftkings',provider:'DraftKings',closingLine:2.5,closingOdds:2,capturedAt:'2026-01-01T17:05:00Z'};
  write('picks',{id:'id',source:'shadow',decision:'approved',gameDate,game,pick,timestamp:'2026-01-01T17:00:00Z',priceCheck:'matched',prob:60,oddsSource:'espn',oddsProvider:q.provider,placedOdds:2,line:2.5,evidence:{espnEventId:'1'}});
  const get=()=>performanceData(dir).shadow[0];
  write('confirmations',{...q,closingOdds:1.8});
  assert.equal(get().reason,'differentQuote');
  write('confirmations',q);
  assert.equal(get().reason,'pending');
  const final={pickId:'id',source:'espn',eventId:'1',observedAt:'2026-01-01T20:00:00Z',score:'3-0',result:'WON'};
  write('results',{...final,eventId:'2'});
  assert.equal(get().result,null);
  write('results',final);
  assert.equal(get().result,'WON');
  write('prices',{...q,closingOdds:1.9,capturedAt:gameDate});
  assert.equal(get().clv,null);
  write('prices',{...q,closingOdds:1.9,capturedAt:'2026-01-01T17:55:00Z'});
  assert.ok(get().clv>0);
});
