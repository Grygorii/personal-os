import test from 'node:test';
import assert from 'node:assert/strict';
import { buildState, previewDeposit } from '../src/pocket/web.js';
import { cleanAccount, cleanFlow } from '../src/pocket/money.js';

const day = (s) => Date.parse(s + 'T00:00:00Z');
const now = day('2026-12-09');
const table = { base: 'EUR', rates: { EUR: 1, USD: 2, EGP: 50 }, at: now };
const goal = { monthly: 100, currency: 'EUR' };
const state = (changes = {}) => buildState({ base: 'EUR', table, now, goal,
  events: { years: 5, useMeasured: false, list: [] }, ...changes });

test('an income milestone past the chosen chart horizon includes the later loss and its deposit', () => {
  const events = { years: 5, useMeasured: false, list: [
    { id: 'later', label: 'New certificate', kind: 'lump', currency: 'EUR', amount: 12000,
      ratePct: 12, atDate: day('2032-01-01'), untilDate: day('2035-02-01') },
  ] };
  const s = state({ events });
  assert.equal(s.forecast.mid.rows.length, 5);
  assert.equal(s.forecast.mid.goalReachedInYear, null);
  const o = s.goalOutlook;
  assert.equal(o.status, 'ready');
  assert.equal(o.firstYear, 2032);
  assert.equal(o.firstMonthly, 120);
  assert.equal(o.dropYear, 2035);
  assert.equal(o.dropMonthly, 0);
  assert.deepEqual(o.lostIncomeSources, ['New certificate interest']);
  assert.deepEqual(o.lostDepositIds, ['plan:later']);
  assert.equal(o.throughYear, 2040);
  assert.equal(s.depositOptions.find(d => d.id === o.lostDepositIds[0]).source, 'plan');
});

test('target, recorded receipts and milestones share the chosen currency and distinguish scheduled cash', () => {
  const account = cleanAccount({ id: 'flat', kind: 'property', value: 10000, label: 'My rental',
    currency: 'EGP', payment: 5000, payout: 'monthly', startsAt: day('2024-01-01'), endsAt: day('2030-07-01') });
  const flow = (ts, amount) => cleanFlow({ id: 'entry' + ts, ts: day(ts), currency: 'EUR',
    category: 'dividend', amount, passive: true, dir: 'in' });
  const s = state({ goal: { monthly: 190, currency: 'USD' }, accounts: [account],
    spanFlows: [flow('2026-11-03', 800), flow('2026-12-02', 20), flow('2026-12-18', 999)] });
  assert.ok(s.month.passive > 20); // The month has a scheduled rent payment too.
  assert.equal(s.goalOutlook.currency, 'USD');
  assert.equal(s.goalOutlook.contractedMonthly, 200);
  assert.equal(s.goalOutlook.confirmedMonthly, 40);
  assert.equal(s.goal.now, 40);
  assert.equal(s.goal.targetInBase, 95);
  assert.equal(s.goal.sources.find(x => x.category === 'dividend').amount, 40);
  assert.equal(s.goalOutlook.firstYear, 2026);
  assert.equal(s.goalOutlook.dropYear, 2030);
  assert.deepEqual(s.goalOutlook.lostIncomeSources, ['My rental rent']);
  assert.deepEqual(s.goalOutlook.lostDepositIds, []);
  assert.equal(s.forecast.mid.goalReachedInYear, 1);
});

test('an existing manual rent keeps its single contribution even when it is entered in another currency', () => {
  const flat = cleanAccount({ id: 'flat', label: 'Cairo flat', kind: 'property', value: 10000,
    currency: 'EGP', payment: 5000, payout: 'monthly', startsAt: day('2024-01-01'), endsAt: day('2030-07-01') });
  const events = { years: 2, useMeasured: false, list: [
    { id: 'already-set', kind: 'income', amount: 100, currency: 'EUR', label: 'My rent' },
  ] };
  const s = state({ accounts: [flat], events });
  assert.deepEqual(s.goalOutlook.rentsToReview, ['Cairo flat']);
  assert.equal(s.goalOutlook.firstMonthly, 100);
  assert.equal(s.forecast.mid.rows[0].passiveMonthly, 100);
});

test('no target, no exchange rates and incomplete conversion have distinct outcomes', () => {
  const missingGoal = state({ goal: null, table: null }).goalOutlook;
  assert.equal(missingGoal.status, 'no-goal');
  assert.equal(missingGoal.firstYear, null);
  assert.equal(state({ table: null }).goalOutlook.status, 'rates-unavailable');
  const absentTargetRate = state({ goal: { monthly: 100, currency: 'GBP' } }).goalOutlook;
  assert.equal(absentTargetRate.status, 'incomplete-rates');
  assert.deepEqual(absentTargetRate.missingCurrencies, ['GBP']);
  assert.equal(absentTargetRate.targetMonthly, 100);
  assert.equal(absentTargetRate.firstYear, null);
  const events = { years: 5, list: [
    { kind: 'income', amount: 150, currency: 'EUR' }, { kind: 'spending', amount: 300, currency: 'GBP' },
  ] };
  const partial = state({ events }).goalOutlook;
  assert.equal(partial.status, 'incomplete-rates');
  assert.equal(partial.contractedMonthly, null);
  assert.equal(partial.firstMonthly, null);
  assert.throws(() => previewDeposit({ base:'EUR', now, table, events, goal }, {}), /GBP/);
});

test('scheduled receipts, later entries and browsing another month never become recorded cash today', () => {
  const cd = cleanAccount({ id: 'cd', label: 'CD', kind: 'deposit', currency: 'EUR', value: 12000,
    ratePct: 12, payout: 'monthly', startsAt: day('2024-01-01'), endsAt: day('2030-12-01') });
  const s = state({ accounts: [cd], monthKey: '2026-09' });
  assert.equal(s.goalOutlook.contractedMonthly, 120);
  assert.equal(s.goalOutlook.confirmedMonthly, 0);
  assert.deepEqual(s.goalOutlook.nextMaturity, { id:'cd', label:'CD', currency:'EUR', principal:12000, at:cd.endsAt });
});

test('a longer chosen horizon remains authoritative and reports cash shortfalls by calendar year', () => {
  const s = state({ events: { years: 22, list: [
    { kind: 'spending', amount: 20, atYear: 1, untilYear: 1 },
    { kind: 'income', amount: 150, atYear: 20 },
  ] } });
  assert.deepEqual(s.goalOutlook.shortfallYears, [2026]);
  assert.equal(s.goalOutlook.throughYear, 2047);
  assert.equal(s.goalOutlook.firstYear, 2045);
  assert.equal(s.goalOutlook.dropYear, null);
});

test('linking only the capital value of a held flat does not suppress its rent', () => {
  const account = cleanAccount({ id: 'flat', kind: 'property', value: 10000, label: 'Rental',
    currency: 'EUR', payment: 110, payout: 'monthly', startsAt: day('2024-01-01'), endsAt: day('2032-01-01') });
  const piece = { id: 'value', kind: 'asset', label: 'Flat', amount: 10000, currency: 'EUR', holdingId: 'flat' };
  const s = state({ accounts: [account], events: { years: 5, useMeasured: false, list: [piece] } });
  assert.equal(s.goalOutlook.firstMonthly, 110);
  assert.deepEqual(s.planMissing, []);
  assert.deepEqual(s.goalOutlook.rentsToReview, []);
});
