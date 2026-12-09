import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { formatGoal, handle, KEYBOARD } from '../src/pocket/bot.js';
import { alertPreference, checkAlerts, decisionEvents } from '../src/pocket/alerts.js';
import { cleanAccount } from '../src/pocket/money.js';

const outlook = {
  status: 'ready', targetMonthly: 2000, currency: 'EUR', confirmedMonthly: 80, contractedMonthly: 310,
  firstYear: 2035, firstMonthly: 2009, dropYear: 2037, dropMonthly: 1580,
  shortfallYears: [2027], throughYear: 2040, lostIncomeSources: ['Certificate'], assumptions: 'no inflation',
};
const day = d => Date.UTC(2026, 11, d);
const flat = cleanAccount({ kind: 'property', id: 'flat', label: 'Rental', value: 100000, currency: 'EUR',
  payment: 300, payout: 'monthly', startsAt: Date.UTC(2025, 0, 7), endsAt: Date.UTC(2027, 0, 7) });
const deposit = cleanAccount({ kind: 'deposit', id: 'term', label: 'Certificate', value: 5000, endsAt: day(14) });

test('goal reply separates recorded receipts, contracted monthly income and a temporary crossing', () => {
  const reply = formatGoal(outlook);
  for (const phrase of ['80 EUR', '310 EUR', '2035', '2037', 'Certificate', '2027', 'no inflation']) assert.ok(reply.includes(phrase), phrase);
  assert.match(formatGoal({ ...outlook, firstYear: null }), /below the target through 2040/);
  assert.match(formatGoal({ ...outlook, dropYear: null }), /through the last projected year, 2040/);
  assert.match(formatGoal({ status: 'no-goal' }), /goal 2000 EUR/);
  assert.match(formatGoal({ status: 'rates-unavailable' }), /rates are unavailable/);
  assert.match(formatGoal({ status: 'incomplete-rates', missingCurrencies: ['EGP'] }), /EGP/);
});

test('the actual Add key, compare and month shortcut request the correct signed Mini App buttons', async t => {
  const original = config.pocketUrl;
  config.pocketUrl = 'https://pocket.example/';
  t.after(() => { config.pocketUrl = original; });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    calls.push(JSON.parse(init.body));
    return new Response('{"ok":true}', { status: 200 });
  });
  const add = KEYBOARD.flat().find(key => key.includes('Add'));
  for (const [command, view] of [[add, 'add'], ['/compare', 'compare'], ['/open month', 'month'], ['📊 Open Pocket', 'goal']]) {
    assert.equal(await handle(command, '123'), null);
    const payload = calls.at(-1);
    assert.equal(payload.chat_id, '123');
    assert.equal(new URL(payload.reply_markup.inline_keyboard[0][0].web_app.url).searchParams.get('view'), view);
  }
  config.pocketUrl = '';
  assert.match(await handle(add, '123'), /out 18.50 groceries/);
});

test('nearby maturities and outstanding rents have stable IDs even across retries', () => {
  const snapshot = { accounts: [flat, deposit], outlook, flows: [] };
  const events = decisionEvents(snapshot, null, day(9));
  assert.deepEqual(events.map(e => e.id), ['maturity:term:2026-12-14', 'rent:flat:2026-12-07']);
  assert.deepEqual(decisionEvents(snapshot, null, day(10)).map(e => e.id), events.map(e => e.id));
  const settled = decisionEvents({ ...snapshot, flows: [{ schedId: 'flat:2026-12-07' }] }, null, day(9));
  assert.deepEqual(settled.map(e => e.id), [events[0].id]);
  const recordedByHand = [{ dir: 'in', currency: 'EUR', ts: day(6), amount: 300 }];
  assert.deepEqual(decisionEvents({ ...snapshot, flows: recordedByHand }, null, day(9)), settled);
});

test('goal alerts wait for a comparable baseline and ignore small changes in the euro amount', () => {
  const previous = { ...outlook, checkedOn: '2026-12-08' };
  const events = value => decisionEvents({ accounts: [], flows: [], outlook: value }, previous, day(9));
  assert.deepEqual(events({ ...outlook, firstMonthly: 2011 }), []);
  assert.deepEqual(events({ ...outlook, status: 'rates-unavailable' }), []);
  assert.deepEqual(events({ ...outlook, targetMonthly: 2200, firstYear: 2036 }), []);
  assert.match(events({ ...outlook, dropYear: 2036 })[0].text, /drops below again in 2036/);
  assert.match(events({ ...outlook, firstYear: null, dropYear: null })[0].text, /below target through 2040/);
});

test('reminders perform no financial reads or sends when disabled or already checked', async () => {
  const meta = { findOneAndUpdate: async () => null, findOne: async () => null };
  await checkAlerts({ meta, load: assert.fail, deliver: assert.fail });
  assert.match(await alertPreference('', meta), /alerts are off/);
});
