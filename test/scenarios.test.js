import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareDeposit, depositOptions } from '../src/pocket/scenarios.js';

const now = Date.UTC(2026, 0, 1);
const holding = { id: 'd', label: 'Certificate', kind: 'deposit', currency: 'EGP', value: 50000, endsAt: now, ratePct: 0 };
const table = { base: 'EUR', rates: { EGP: 50, EUR: 1 } };
const assumptions = { depositId: 'd', renewRatePct: 12, termMonths: 12 };
function setup({ account = holding, events = [], nativeEvents = events, goal = 100, surplus = 0, yieldPct = 0 } = {}) {
  return { now, accounts: account ? [account] : [], events: nativeEvents, table, base: 'EUR',
    forecastInputs: { years: 5, goalMonthly: goal, yieldPct, monthlySurplus: surplus,
      startBuckets: account ? [{ id: account.id, capital: account.value / 50, untilYear: 1, ratePct: 0 }] : [], events } };
}
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.00001, `${actual} should equal ${expected}`);

test('hold and renew release the original principal once, including a zero-rate renewal', () => {
  const ctx = setup(); const before = structuredClone(ctx);
  const [cash, renew] = compareDeposit(ctx, assumptions).rows;
  close(cash.liquidAtEnd, 1000); close(cash.netMonthlyAfterDecision, 0);
  close(renew.liquidAtEnd, 1120); close(renew.netMonthlyAfterDecision, 10);
  close(cash.lowestLiquid, 1000); close(renew.lowestLiquid, 110);
  const zero = compareDeposit(ctx, { ...assumptions, renewRatePct: 0 }).rows[1];
  close(zero.liquidAtEnd, 1000); close(zero.lowestLiquid, 0);
  assert.deepEqual(ctx, before);
});

test('cash remains available to fund deficits and earns zero when the model uses market growth', () => {
  const ctx = setup({ yieldPct: 5, surplus: -10 });
  const [cash, renew] = compareDeposit(ctx, { ...assumptions, termMonths: 120, renewRatePct: 0 }).rows;
  assert.equal(cash.firstShortYear, 2034); assert.equal(renew.firstShortYear, 2026);
  close(cash.liquidAtEnd, 0);
  close(compareDeposit(setup({ yieldPct: 5 }), assumptions).rows[0].liquidAtEnd, 1000);
});

test('cash purchase cannot use the same principal twice, and rent starts after maturity', () => {
  const spec = { ...assumptions, funding: 'cash', price: 45000, monthlyRent: 1000, monthlyCosts: 200 };
  const apt = compareDeposit(setup({ goal: 15 }), spec).rows[2];
  close(apt.netMonthlyAfterDecision, 16); close(apt.liquidAtEnd, 100 + 179 * 16);
  close(apt.lowestLiquid, 100 + 11 * 16); assert.equal(apt.firstGoalYear, 2026);
  const blocked = compareDeposit(setup({ goal: 15 }), { ...spec, price: 52000 }).rows[2];
  close(blocked.unfundedAtPurchase, 40); assert.equal(blocked.firstGoalYear, null); assert.equal(blocked.monthlyAtEnd, null);
});

test('financing counts only the down payment and subtracts each repayment from spendable income', () => {
  const ctx = setup({ goal: 6 });
  const apt = compareDeposit(ctx, { ...assumptions, funding: 'financed', price: 75000, loanAmount: 30000,
    loanMonths: 120, loanRatePct: 0, monthlyRent: 750, monthlyCosts: 250 }).rows[2];
  close(apt.paymentMonthly, 5); close(apt.netMonthlyAfterDecision, 5); close(apt.monthlyAtEnd, 10);
  close(apt.liquidAtEnd, 100 + 179 * 10 - 120 * 5); assert.equal(apt.firstGoalYear, 2036);
});

test('an already-owned property keeps principal liquid, replaces future rent only and preserves earlier rent', () => {
  const old = { id: 'rent', kind: 'income', atDate: now, amount: 10 };
  const deposit = { ...holding, endsAt: Date.UTC(2027, 0, 1) };
  const ctx = setup({ account: deposit, events: [old] });
  const spec = { ...assumptions, funding: 'owned', monthlyRent: 500, monthlyCosts: 0, replaceRentId: 'rent' };
  const [cash,,apt] = compareDeposit(ctx, spec).rows;
  close(cash.liquidAtEnd, 1000 + 13 * 10); close(apt.liquidAtEnd, 1000 + 180 * 10);
  const funded = { ...old, funding: { mode: 'cash', purchaseAt: now, price: 700, costs: 0 } };
  assert.throws(() => compareDeposit(setup({ account: deposit, events: [funded] }), spec), /purchase before/);
});

test('a planned term deposit keeps original coupons until maturity and redeploys the principal once', () => {
  const original = { id: 'term', kind: 'lump', label: 'Planned certificate', atDate: now,
    untilDate: Date.UTC(2026, 11, 31), amount: 50000, currency: 'EGP', ratePct: 12 };
  const ctx = setup({ account: null, nativeEvents: [original], events: [{ ...original, amount: 1000 }] });
  const options = depositOptions(ctx); assert.deepEqual(options.map(x => x.id), ['plan:term']);
  const [cash,renew] = compareDeposit(ctx, { ...assumptions, depositId: 'plan:term' }).rows;
  close(cash.liquidAtEnd, 1120); close(renew.liquidAtEnd, 1240);
  const linked = { ...original, holdingId: 'd' };
  const datedHolding = { ...holding, endsAt: original.untilDate };
  const duplicate = setup({ account: datedHolding, nativeEvents: [linked], events: [{ ...linked, amount: 1000 }] });
  assert.deepEqual(depositOptions(duplicate).map(x => x.id), ['d']);
  close(compareDeposit(duplicate, assumptions).rows[0].liquidAtEnd, 1120);
});

test('incomplete terms, a missing rate, mismatched base, and stale selections produce no plausible result', () => {
  const ctx = setup();
  assert.throws(() => compareDeposit(ctx, { ...assumptions, termMonths: 0 }), /whole months/);
  assert.throws(() => compareDeposit(ctx, { ...assumptions, renewRatePct: '' }), /renewal rate/);
  assert.throws(() => compareDeposit(ctx, { ...assumptions, depositId: 'gone' }), /maturity/);
  assert.throws(() => compareDeposit({ ...ctx, table: { base: 'EUR', rates: {} } }, assumptions), /EGP exchange rate/);
  assert.throws(() => compareDeposit({ ...ctx, base: 'GBP' }, assumptions), /GBP/);
  assert.throws(() => compareDeposit(ctx, { ...assumptions, funding: 'financed', price: 20, loanAmount: 30, monthlyRent: 10 }), /exceed/);
  assert.throws(() => compareDeposit(ctx, { ...assumptions, funding: 'owned', monthlyRent: 10, replaceRentId: 'missing' }), /saved income/);
});

test('the Mini App comparison endpoint model uses the goal currency and the checked rates of the saved plan', async () => {
  const { previewDeposit } = await import('../src/pocket/web.js');
  const ctx = { now, base: 'EUR', table, goal: { monthly: 500, currency: 'EGP' },
    accounts: [holding], events: { years: 5, useMeasured: false, yieldPct: 0, list: [] } };
  const rows = previewDeposit(ctx, assumptions).rows;
  assert.equal(rows[1].firstGoalYear, 2026); assert.equal(rows[1].fallBelowYear, 2027);
  assert.throws(() => previewDeposit({ ...ctx, goal: { monthly: 500, currency: 'GBP' } }, assumptions), /GBP/);
});
