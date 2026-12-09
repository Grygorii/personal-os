import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forecast, cleanEvent } from '../src/pocket/money.js';
import { cleanFunding, convertFunding, loanMonthly } from '../src/pocket/funding.js';

const utc = day => Date.parse(day + 'T00:00:00Z');
const now = utc('2026-01-01');
const rental = (mode, extra={}) => ({ id:'rent', kind:'income', amount:100, label:'Apartment', atDate:utc('2026-01-01'), funding:{ mode, costs:10, ...(mode === 'owned' ? {} : {price:1000, purchaseAt:utc('2026-01-01')}),...extra } });
const run = (events, startCapital=1000, extra={}) => forecast({now, events, startCapital, years:3, yieldPct:0, goalMonthly:70, ...extra});

test('legacy rent retains its old result and owned rent counts after costs',()=>{
  const e = rental('owned'); assert.equal(run([{...e,funding:undefined}]).rows[0].passiveMonthly,100);
  assert.equal(run([e]).rows[0].passiveMonthly,90);
});
test('cash purchase converts spendable money to equity once, after checking funds',()=>{
  const model=run([rental('cash')]); assert.equal(model.fundingChecks[0].status,'funded');
  assert.equal(model.rows[0].liquidCapital,1080); assert.equal(model.rows[0].capital,2080);
  const no=run([rental('cash')],500); assert.equal(no.fundingChecks[0].gap,500); assert.equal(no.rows[0].passiveMonthly,0); assert.ok(no.rows[0].ranShort);
});
test('a later inflow cannot fund an earlier purchase, and two purchases cannot use the same savings',()=>{
  const simultaneous=run([rental('cash'),{...rental('cash'),id:'second'}]); assert.deepEqual(simultaneous.fundingChecks.map(c=>c.status),['funded','shortfall']);
  const cash = {kind:'lump',amount:1000,atDate:utc('2026-10-01')}; assert.equal(run([rental('cash'),cash],0).fundingChecks[0].status,'shortfall');
  const late = rental('cash',{purchaseAt:utc('2026-10-01')}); assert.equal(run([late,{kind:'contribution',amount:120,atYear:1}],0).fundingChecks[0].status,'funded');
});
test('financed purchase uses down payment and debt service, and equity increases as principal clears',()=>{
  const f=rental('financed',{down:400,termMonths:12,apr:0}); const m=run([f],400);
  assert.equal(loanMonthly(600,0,12),50); assert.equal(m.rows[0].passiveMonthly,40);
  assert.equal(m.rows[0].capital-m.rows[0].liquidCapital,950); assert.equal(m.rows[1].capital-m.rows[1].liquidCapital,1000);
  assert.equal(m.rows[1].passiveMonthly,90);
});
test('monetary inputs convert while dates, rates and terms keep their units',()=>{
  const f=cleanEvent(rental('financed',{down:100,termMonths:12,payment:100}),now).funding;
  assert.deepEqual(convertFunding(f,n=>n/10),{mode:'financed',price:100,down:10,costs:1,termMonths:12,payment:10,purchaseAt:now});
  assert.throws(()=>cleanFunding({...f,payment:1}),/must cover/);
  assert.throws(()=>cleanFunding({...f,down:-1}),/down payment/);
});

test('money used to buy property stops earning the liquid portfolio rate',()=>{
  const cash=run([rental('cash')],1000,{yieldPct:12});
  assert.equal(cash.rows[0].liquidCapital,1080);
  assert.equal(cash.rows[0].passiveMonthly,100.8);
});
test('only a dated deposit that has matured can fund the purchase',()=>{
  const opts={startBuckets:[{id:'term',capital:1000,ratePct:0,untilYear:1,unlockAt:utc('2026-07-14')}]};
  const early=run([rental('cash',{purchaseAt:utc('2026-07-13')})],0,opts);
  const late=run([rental('cash',{purchaseAt:utc('2026-07-14')})],0,opts);
  assert.equal(early.fundingChecks[0].status,'shortfall');
  assert.equal(late.fundingChecks[0].status,'funded');
});
