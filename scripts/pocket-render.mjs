// Does the Pocket Mini App actually DRAW?
//
// `npm test` proves the arithmetic. It cannot prove the page survives contact with it, and this
// project has already lost a whole app to that gap: a ReferenceError in one line of an inline
// script does not fail softly — it kills the entire script and serves a blank page, with every
// unit test still green. `scripts/smoke.mjs` exists for the same reason on the Kept side.
//
// So this builds the real /api/state payload from fixtures, runs app.html's script against a
// small DOM shim, and asserts that all four panels drew and that the things that should be on
// them are on them. No database, no network, no Telegram.
//
//   node scripts/pocket-render.mjs
//
// The fixtures are deliberately his own shape: euro salary, Egyptian rent, an EGP certificate
// paying quarterly, one that matured years ago, one maturing soon, a credit card, and a month
// with a recurring entry still missing.

import { readFileSync } from 'fs';
import vm from 'vm';
import { buildState } from '../src/pocket/web.js';
import { balanceNow, planTemplate, capitalReachedYear } from '../src/pocket/money.js';
import { cleanAccount, cleanFlow, cleanSub, cleanEvent } from '../src/pocket/money.js';

const utc = (y, m, d) => Date.UTC(y, m - 1, d);
const NOW = utc(2026, 9, 15);
const T = { base: 'EUR', rates: { EUR: 1, USD: 1.08, EGP: 54 }, at: NOW };
const fail = (msg) => { console.error('FAIL  ' + msg); process.exitCode = 1; };

const accounts = [
  cleanAccount({ id: 'a1', label: 'Bank', kind: 'cash', currency: 'EUR', value: 5000 }),
  cleanAccount({ id: 'a2', label: 'Cairo CD', kind: 'deposit', currency: 'EGP', value: 495000, ratePct: 20, payout: 'quarterly', startsAt: utc(2024, 5, 28), endsAt: utc(2027, 5, 28), rateThen: 48 }),
  cleanAccount({ id: 'a3', label: 'Old CD', kind: 'deposit', currency: 'EGP', value: 100000, ratePct: 15, payout: 'maturity', startsAt: utc(2020, 1, 1), endsAt: utc(2021, 1, 1) }),
  cleanAccount({ id: 'a4', label: 'Soon CD', kind: 'deposit', currency: 'EGP', value: 50000, ratePct: 18, payout: 'monthly', startsAt: utc(2025, 1, 1), endsAt: utc(2026, 11, 1) }),
  // A flat has no rate — it has rent. This is the case he could not enter at all.
  cleanAccount({ id: 'a5', label: 'Cairo flat', kind: 'property', currency: 'EGP', value: 2700000, payout: 'monthly', payment: 27000, startsAt: utc(2025, 4, 1), endsAt: utc(2027, 4, 1), rateThen: 33 }),
  cleanAccount({ id: 'a6', label: 'Visa', kind: 'card', currency: 'EUR', value: 1200, ratePct: 19 }),
  // His real car loan, with the instalment off his own statement. The app used to show 26,700 a
  // quarter here — interest only, about half the real bill — and count all 445,000 as still owed
  // while he was seven payments of ten through it.
  cleanAccount({ id: 'a8', label: 'Loan 1', kind: 'loan', currency: 'EGP', value: 445000, ratePct: 24, payout: 'quarterly', payment: 58063.45, startsAt: utc(2024, 11, 28), endsAt: utc(2027, 5, 28) }),
  cleanAccount({ id: 'a9', label: 'Loan 2', kind: 'loan', currency: 'EGP', value: 513000, ratePct: 28, payout: 'monthly', startsAt: utc(2024, 10, 26), endsAt: utc(2027, 5, 26) }),
  // A euro loan he has been overpaying. The balance has to reflect what he actually paid, not
  // what a borrower who paid exactly the schedule would owe.
  cleanAccount({
    id: 'a10', label: 'loan eur 1', kind: 'loan', currency: 'EUR', value: 9500, ratePct: 7.43,
    payout: 'monthly', payment: 192, startsAt: utc(2025, 10, 11), endsAt: utc(2030, 2, 28),
    payments: [
      { id: 'x1', at: utc(2026, 3, 15), amount: 500, note: 'bonus' },
      { id: 'x2', at: utc(2026, 7, 2), amount: 1000, note: 'extra' },
    ],
  }),
  cleanAccount({ id: 'a7', label: 'eToro', kind: 'portfolio', currency: 'USD', value: 1080 }),
];
const spanFlows = [
  cleanFlow({ id: 'f1', dir: 'in', category: 'salary', amount: 3200, currency: 'EUR', ts: utc(2026, 8, 1), recurring: true }),
  cleanFlow({ id: 'f2', dir: 'in', category: 'rent', amount: 27000, currency: 'EGP', ts: utc(2026, 8, 3), recurring: true }),
  cleanFlow({ id: 'f3', dir: 'out', category: 'food', amount: 410, currency: 'EUR', ts: utc(2026, 8, 9) }),
  cleanFlow({ id: 'f4', dir: 'out', category: 'food', amount: 52, currency: 'EUR', ts: utc(2026, 9, 4) }),
  cleanFlow({ id: 'f5', dir: 'in', category: 'salary', amount: 3200, currency: 'EUR', ts: utc(2026, 9, 1), recurring: true }),
  cleanFlow({ id: 'f6', dir: 'out', category: 'flights', amount: 640, currency: 'EUR', ts: utc(2026, 7, 12) }),
  // The rent, typed by hand under his own name for it. The app has to work out this is the flat.
  cleanFlow({ id: 'f7', dir: 'in', category: 'apt 1', amount: 27000, currency: 'EGP', ts: utc(2026, 9, 2), passive: true }),
];
const subs = [
  cleanSub({ id: 's1', label: 'Netflix', amount: 12.99, currency: 'EUR', every: 'monthly', startsAt: utc(2024, 3, 5) }),
  cleanSub({ id: 's2', label: 'iCloud', amount: 90, currency: 'EUR', every: 'yearly', startsAt: utc(2025, 9, 20) }),
  cleanSub({ id: 's3', label: 'Gym', amount: 4500, currency: 'EGP', every: 'quarterly', startsAt: utc(2025, 1, 10) }),
  cleanSub({ id: 's4', label: 'Some AI thing', amount: 20, currency: 'USD', every: 'monthly', startsAt: utc(2026, 9, 1), trialEndsAt: utc(2026, 9, 20) }),
  cleanSub({ id: 's5', label: 'Old magazine', amount: 8, currency: 'EUR', every: 'monthly', startsAt: utc(2023, 1, 1), endsAt: utc(2026, 4, 1) }),
  // Cancelled, but not gone yet — he set the stop date and nothing on the page acknowledged it.
  cleanSub({ id: 's6', label: 'Antropic', amount: 22.17, currency: 'EUR', every: 'monthly', startsAt: utc(2025, 1, 1), endsAt: utc(2026, 10, 4) }),
];
// Everything he holds in EGP was bought with euro at one rate, on one day.
const basis = { EGP: { rateThen: 48, at: utc(2024, 5, 26) } };
const goal = { monthly: 2000, currency: 'EUR' };
// "I want to be able to see when a substantial amount saved so I could buy something else."
const milestone = { amount: 60000, currency: 'EUR', label: 'Next apartment' };
// The plan in his own words: "500 from salary, rent from apartment 1, deposit 10000 under 2%,
// and in year 3 I will add another apartment".
const events = {
  years: 10,
  useMeasured: true,
  list: [
    { id: 'e1', atYear: 1, kind: 'contribution', amount: 500, label: 'from salary' },
    // His Cairo rent, in the currency it is actually paid in. Read as EUR it put 2.77 MILLION on
    // the ten-year line.
    { id: 'e2', atYear: 1, kind: 'income', amount: 18000, currency: 'EGP', label: 'rent from apartment 1' },
    { id: 'e3', atYear: 1, kind: 'lump', amount: 10000, ratePct: 2, label: 'deposit at 2%' },
    { id: 'e4', atYear: 3, kind: 'income', amount: 600, label: 'second rental' },
    { id: 'e5', atYear: 1, kind: 'spending', amount: 120, untilYear: 4, label: 'car insurance' },
    // "Let's make data should be complete day month year." A piece dated to the day, which is
    // what the form sends now — it must survive the round trip and print as a day, not a year.
    { id: 'e6', atDate: utc(2027, 5, 28), kind: 'contribution', amount: 200, label: 'school fund' },
  ],
};

const html = readFileSync(new URL('../src/pocket/app.html', import.meta.url), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/g).pop().replace(/^<script>|<\/script>$/g, '');

// Check what a returning owner actually sees before tapping anything. Rendering each panel
// in the DOM shim alone also passes when Goal has accidentally been hidden behind Month.
const selectedTabs = [...html.matchAll(/<button\b[^>]*\brole="tab"[^>]*>/g)]
  .map(([tag]) => tag).filter((tag) => tag.includes('aria-selected="true"'));
const visiblePanels = [...html.matchAll(/<div\b[^>]*\bid="p-([^"]+)"[^>]*>/g)]
  .filter(([tag]) => !/\bhidden\b/.test(tag)).map(([, panel]) => panel);
if (selectedTabs.length !== 1 || !selectedTabs[0].includes('data-tab="goal"')
  || visiblePanels.length !== 1 || visiblePanels[0] !== 'goal') {
  fail('Goal must be the one selected tab and the one visible panel on first open');
}

// ---- `hidden` LOSES TO ANY AUTHOR `display` RULE ----
//
// A class that sets `display:` beats the browser's own `[hidden]` styling, so an element the code
// hides stays on screen — the invariant in CLAUDE.md, and one Kept's smoke test guards while
// Pocket's had nothing. Every element this app hides in JS is checked against its own class here,
// so adding `display:flex` to, say, `.err` can never quietly put an error message back on screen.
{
  const displayClasses = new Set(
    [...html.matchAll(/^\s*\.([a-z-]+)\{[^}]*display:/gm)].map((m) => m[1]),
  );
  const guarded = new Set(
    [...html.matchAll(/\.([a-z-]+)\[hidden\]\s*\{\s*display:\s*none/g)].map((m) => m[1]),
  );
  // Everything the script toggles: $('x').hidden = …
  for (const [, id] of script.matchAll(/\$\('([a-z-]+)'\)\.hidden\s*=/g)) {
    const tag = html.match(new RegExp(`<[^>]*id="${id}"[^>]*>`));
    const cls = tag && tag[0].match(/class="([^"]*)"/);
    for (const name of (cls ? cls[1].split(/\s+/) : [])) {
      if (displayClasses.has(name) && !guarded.has(name)) {
        fail(`#${id} is hidden in JS but .${name} sets display: — it needs .${name}[hidden]{display:none} or it stays on screen`);
      }
    }
  }
  // The panels are hidden by class rather than by id, and are the original case this bit us on.
  for (const name of ['panel', 'sheet']) {
    if (!guarded.has(name)) fail(`.${name}[hidden]{display:none} has gone missing — tabs and sheets stop hiding`);
  }
}

/** Just enough DOM for the drawing code. Anything it reaches for that is not here shows up as a
 *  crash, which is the point — this is a tripwire, not a browser. */
function shim() {
  const made = new Map();
  const el = (id) => {
    if (!made.has(id)) {
      made.set(id, {
        id, _html: '', hidden: false, textContent: '', value: '', disabled: false,
        scrollLeft: 0, clientWidth: 360, offsetLeft: 0, offsetWidth: 76, dataset: {}, style: {},
        classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
        set innerHTML(v) { this._html = String(v); }, get innerHTML() { return this._html; },
        querySelector() { return null; }, querySelectorAll() { return []; },
        addEventListener() {}, closest() { return null; }, focus() {},
      });
    }
    return made.get(id);
  };
  const document = {
    getElementById: el,
    querySelector: () => el('wrap'),
    querySelectorAll: () => [],
    body: { addEventListener() {}, classList: { add() {}, remove() {} } },
  };
  return { el, document };
}

function render(S, label) {
  const { el, document } = shim();
  const ctx = vm.createContext({
    document, window: { Telegram: undefined, confirm: () => true, alert: () => {} },
    console, fetch: async () => ({ ok: true, json: async () => S }),
    setTimeout, Date, Math, JSON, Intl, Number, String, Object, Array, encodeURIComponent, Set,
  });
  try {
    vm.runInContext(script, ctx);
    // The script's own `let S` shadows a context property, so it is assigned by its lexical name.
    ctx.__S = S;
    vm.runInContext('S = globalThis.__S; draw();', ctx);
  } catch (err) {
    fail(`${label}: the app script threw — this is the blank-page failure. ${err.message}`);
    return null;
  }
  return el;
}

/** Like render(), but also triggers the tap-a-year drill-down so its content can be inspected —
 *  the milestone and the allocation chart both open it, and "what counts as liquid" only exists
 *  inside that sheet. */
function renderYearInfo(S, year, label) {
  const { el, document } = shim();
  const ctx = vm.createContext({
    document, window: { Telegram: undefined, confirm: () => true, alert: () => {} },
    console, fetch: async () => ({ ok: true, json: async () => S }),
    setTimeout, Date, Math, JSON, Intl, Number, String, Object, Array, encodeURIComponent, Set,
  });
  try {
    vm.runInContext(script, ctx);
    ctx.__S = S;
    vm.runInContext(`S = globalThis.__S; draw(); openYearInfo(${year});`, ctx);
  } catch (err) {
    fail(`${label}: the year-info drill-down threw. ${err.message}`);
    return null;
  }
  return el;
}

function must(el, panel, needles, label) {
  const h = el(panel).innerHTML;
  if (!h) return fail(`${label}: ${panel} drew nothing`);
  for (const n of needles) if (!h.includes(n)) fail(`${label}: ${panel} is missing "${n}"`);
}

// ---- This month, everything present ----
{
  const S = buildState({ base: 'EUR', table: T, accounts, spanFlows, subs, goal, milestone, events, basis, now: NOW });
  const el = render(S, 'this month');
  if (el) {
    // Mid-September: the Soon CD coupon has landed (1st), Loan 2's instalment has not (26th).
    // One of each, which is exactly the pair this feature has to keep apart.
    must(el, 'p-month', ['Repeats — not recorded yet', 'Yes, add it', 'Left over', 'September',
      // The projected end-of-month figure moved into the "still due" table's own total row —
      // same fact, now the bottom line of the column it belongs to.
      'scheduled', 'Still due this month', 'The month ends at',
      // The month is a ledger: dated rows in columns, ending in the three figures the card above
      // states, so what he can read adds up to what he is told.
      'class="tbl"', 'Came in', 'Went out'], 'this month');
    // Owned and owed are separate sections with their own totals, not one long mixed list.
    must(el, 'p-worth', ['What you own', 'What you owe',
      'Cairo CD', 'earned so far', 'quarterly', 'matured on', 'matures in', 'Not counted:',
      'and you spend EUR', 'of everything you own',
      // The flat and its rent, and the yield it works out to.
      'Cairo flat', '27,000 EGP', '12.0% a year'], 'this month');
    // A loan must never be described in the language of a deposit.
    const worth = el('p-worth').innerHTML;
    // lastIndexOf, not indexOf: the pay-this-first warnings name the same loans further up the
    // page, and slicing from the first mention picks up the banner instead of the row.
    const loanBlock = worth.slice(worth.lastIndexOf('Loan 1'), worth.lastIndexOf('Loan 2'));
    if (!loanBlock.includes('paid so far')) fail('a loan says "paid so far", never "earned"');
    if (loanBlock.includes('earned so far')) fail('a loan is showing money it "earned" — it is money he pays');
    if (!loanBlock.includes('still owed of the')) fail('a part-repaid loan must show what is left, not what was borrowed');
    if (!loanBlock.includes('% a year')) fail('a stated payment should reveal what the loan really costs');
    // A FLAT IS NOT A CERTIFICATE. Its end date ends a tenancy; the building is still his the
    // morning after, and nobody hands him the principal back.
    const flatRow = worth.slice(worth.lastIndexOf('Cairo flat'), worth.lastIndexOf('Visa'));
    if (flatRow.includes('at maturity')) fail('a flat is not redeemed — "pays back X at maturity" describes a certificate');
    if (!flatRow.includes('is when the tenancy ends')) fail('the end date is the tenancy ending, and it has to say so');
    if (!flatRow.includes('12.0% a year')) fail('a flat with a tenancy still has a yield worth knowing');
    // Every loan sits under "what you owe" and no asset does.
    const owedSection = worth.slice(worth.indexOf('What you owe'));
    if (!owedSection.includes('Loan 1') || !owedSection.includes('Visa')) fail('debts belong in the debts section');
    if (owedSection.includes('Cairo flat')) fail('and nothing he owns does');
    if (!el('p-worth').innerHTML.includes('Estimated —')) fail('a loan with no stated payment must say its figure is an estimate');
    if (!worth.includes('+ I paid extra')) fail('every loan needs a way to record an overpayment');
    if (!worth.includes('months early')) fail('overpaying has to say what it bought');
    if (!worth.includes('bonus')) fail('an extra payment is listed, with what it was');
  }
  {
    // The numbers behind that block.
    const l1 = S.accounts.find((a) => a.label === 'Loan 1');
    if (Math.round(l1.term.schedule.perPayment) !== 58063) fail(`the stated payment must win: got ${l1.term.schedule.perPayment}`);
    if (l1.term.schedule.made !== 7 || l1.term.schedule.total !== 10) fail('seven of ten payments made');
    if (Math.round(l1.term.implied.nominalPct * 10) / 10 !== 20.6) fail(`the real rate is 20.6%, got ${l1.term.implied.nominalPct}`);
    if (Math.round(l1.owedNow) !== 157664) fail(`157,664 EGP still owed, got ${Math.round(l1.owedNow)}`);
    if (l1.owedNow >= l1.value) fail('a loan seven payments through must owe less than it borrowed');
    // The card and the warning must agree about the same loan.
    const warned = S.payFirst.find((d) => d.label === 'Loan 1');
    if (Math.abs(warned.effectiveCostPct - l1.term.implied.nominalPct) > 0.01) {
      fail('the pay-this-first warning and the loan disagree about its rate');
    }
    // The overpaid euro loan: less owed than the schedule alone would say, and the consequence.
    const eur = S.accounts.find((a) => a.label === 'loan eur 1');
    const asScheduled = balanceNow({ ...eur, payments: [] }, NOW).amount;
    if (!(eur.owedNow < asScheduled)) fail('1,500 paid on top has to reduce what is owed');
    if (Math.round(asScheduled - eur.owedNow) < 1400) fail('and by roughly what he paid, plus the interest it saved');
    if (eur.extraCount !== 2) fail('both extra payments should be counted');
    if (!(eur.monthsEarly > 0)) fail('overpaying clears a loan earlier, and that is the point of doing it');
    if (eur.paymentsLeft >= 52) fail('fewer instalments remain than the schedule alone would leave');

    const egp = S.interest.foreign.find((f) => f.currency === 'EGP');
    if (!egp || !(egp.breakEvenFallPct > 0)) fail('foreign interest must say how far the currency can fall');

    // The flat: rent in, a yield worked out, and none of it treated as interest.
    const flat = S.accounts.find((a) => a.label === 'Cairo flat');
    if (!flat.term) fail('a flat that pays rent must produce something — this is what he could not add');
    if (Math.round(flat.term.perYear) !== 324000) fail(`27,000 a month is 324,000 a year, got ${flat.term.perYear}`);
    if (Math.abs(flat.term.yieldPct - 12) > 0.01) fail(`324,000 on 2,700,000 is a 12% yield, got ${flat.term.yieldPct}`);
    // Rent is not interest. The two live certificates pay 99,000 + 9,000 EGP = 2,000 EUR a year;
    // if the flat's 324,000 EGP of rent leaked in, this would read 8,000.
    if (Math.round(S.interest.earned) !== 2000) fail(`interest is the deposits alone (2,000), got ${Math.round(S.interest.earned)}`);
    if (!S.contracted.streams.some((r) => r.label === 'Cairo flat')) fail('rent is contracted income');
    if (flat.term.valueAtMaturity != null) fail('nothing is handed back for a flat');
    if (flat.term.matured) fail('a flat never matures');
    if (flat.term.endsWhat !== 'tenancy') fail('what ends is the tenancy');
    // Rent is cash, not accrual: 17 payments of 27,000, not a fraction of a year.
    if (Math.round(flat.term.earned) % 27000 !== 0) fail(`rent so far should be whole payments, got ${flat.term.earned}`);
    if (Math.round(flat.term.earned) !== flat.term.schedule.made * 27000) fail('and exactly the ones that have been made');
    // A certificate still behaves like a certificate.
    const cd = S.accounts.find((a) => a.label === 'Cairo CD');
    if (cd.term.valueAtMaturity == null) fail('a deposit IS redeemed — the principal comes back');
    if (cd.term.endsWhat !== 'term') fail('what ends for a certificate is its term');
    if (Math.round(cd.term.earned) % 24750 === 0) fail('interest accrues between coupons and is not a whole number of them');
    // And the flat must never turn up in the list of things that matured with money sitting idle.
    if ((S.terms.matured || []).some((t) => t.label === 'Cairo flat')) fail('a flat cannot mature');
    // He typed September's rent himself, under his own name for it, so the flat's own projection
    // steps aside — one rent, not two. August is the month where nobody typed it and the flat
    // produced it on its own.
    if (S.flows.filter((f) => f.dir === 'in' && Math.round(f.amount) === 27000).length !== 1) {
      fail('the rent is in this month exactly once');
    }
    // July: he typed a spend and nothing else, so the flat is on its own there.
    const jul = buildState({ base: 'EUR', table: T, monthKey: '2026-07', accounts, spanFlows, subs, goal, events, basis, now: NOW });
    const autoRent = jul.flows.find((f) => f.scheduled && f.label === 'Cairo flat');
    if (!autoRent) fail('in a month he typed nothing, the flat should produce its own rent');
    if (autoRent.category !== 'rent' || !autoRent.passive) fail('rent is rent, and it is passive — that is what the goal counts');
    const l2 = S.accounts.find((a) => a.label === 'Loan 2');
    if (!l2.term.schedule.estimated) fail('with no stated payment the figure is an estimate and must say so');
    if (Math.round(l2.term.schedule.perPayment) <= Math.round(513000 * 0.28 / 12)) {
      fail('an estimated loan payment must include principal, not interest only');
    }
    must(el, 'p-goal', ['Already contracted', 'a month is scheduled',
      // The bar is split by source, every segment is named with its amount, and the honest
      // line about income that expires is present.
      'class="meter"', 'class="legend"', 'var(--src-1)', 'comes from holdings that end'], 'this month');
    const goalHtml = el('p-goal').innerHTML;
    const segs = (goalHtml.match(/--src-\d\)/g) || []).length;
    if (segs < 2) fail('with rent arrived and interest still coming the bar needs two segments');
    if (!goalHtml.includes('class="coming"')) fail('what is contracted but has not arrived needs its own hatched band');
    if (!goalHtml.includes('to come')) fail('and the legend has to say so in words, not only in texture');
    // Colour never carries identity alone: every segment is also named in the legend.
    for (const name of S.goal.sources.map((x) => x.category)) {
      if (!goalHtml.includes(`>${name}<`)) fail(`the legend must name "${name}", not just colour it`);
    }
    // "Check the goal tab too, might have the same problem" — it did: "What it would take" ran its
    // own projection, hard-coded at 3.5/5/7% and compounding his real certificates as one lump,
    // while the Plan tab had already been rebuilt to stop doing exactly that. Now there is one
    // forecast and both tabs read it — so the year named here has to be the SAME year the Plan
    // tab's own forecast reaches the goal, not a second, disagreeing answer.
    if (goalHtml.includes('yield →') || goalHtml.includes('needs') && goalHtml.includes('invested')) {
      fail('the old, separate 3.5/5/7% projection must be gone from the Goal tab');
    }
    if (S.forecast.mid.goalReachedInYear) {
      const goalYear = new Date().getUTCFullYear() + S.forecast.mid.goalReachedInYear - 1;
      if (!goalHtml.includes(String(goalYear))) {
        fail(`the Goal tab must name the same year the Plan tab's forecast reaches the goal (${goalYear})`);
      }
    }
    if (!goalHtml.includes("your Plan tab's own projection")) fail('the Goal tab must say plainly that this is the Plan tab\'s own number, not a second one');

    // "See when a substantial amount saved so I could buy something else" — a milestone, read off
    // the same forecast, never a separate estimate.
    if (!goalHtml.includes('Next apartment')) fail('the milestone must be named on the Goal tab');
    if (!S.milestone) fail('a milestone was set on this fixture and must come back in the state');
    if (S.milestone.reachedYear) {
      const milestoneYear = new Date().getUTCFullYear() + S.milestone.reachedYear - 1;
      if (!goalHtml.includes(String(milestoneYear))) fail(`the milestone's reached-year must be shown (${milestoneYear})`);
      // Cross-checked directly against the pure function, not just against what the page prints.
      if (capitalReachedYear(S.forecast.mid.rows, S.milestone.amountInBase) !== S.milestone.reachedYear) {
        fail('the milestone year must come from capitalReachedYear on the same rows the Plan tab draws');
      }
    }

    // "An advisor with 3-5 advise about interesting ways to allocate money" — every tip a real
    // number, never a generic line, and never padded to look complete.
    if (!goalHtml.includes('Where the next euro could go')) fail('the advisor card must be present when there is real advice to give');
    if (!S.advice || !S.advice.length) fail('this fixture has costly debt, idle cash and a maturing deposit — advice must not come back empty');
    if (S.advice.length > 5) fail('never more than five tips');
    for (const tip of S.advice) {
      if (!goalHtml.includes(tip.headline)) fail(`every tip's headline must actually be printed: "${tip.headline}"`);
    }
    if (!S.advice.every((t, i, arr) => i === 0 || arr[i - 1].impactInBase >= t.impactInBase)) {
      fail('advice must be ranked by size, biggest first');
    }

    // "It should not be only about my numbers — good ideas outside of my numbers." A separate,
    // clearly-labelled card, never mixed into the personalised list above it.
    if (!goalHtml.includes('General ideas, not about your numbers')) fail('the general-ideas card must be present, separate from the personalised advice');
    if (goalHtml.indexOf('Where the next euro could go') > goalHtml.indexOf('General ideas, not about your numbers')) {
      fail('the personalised advice must come before the general ideas, not after');
    }
    // "Are you kidding me — ideas on the level of a PWM firm's advisor." The first draft read as
    // an emergency-fund-101 list; locking in a couple of headlines from the rewrite so a future
    // edit cannot quietly slide back to the textbook version without a test noticing.
    for (const headline of ['Match a goal', 'Diversification is about what moves together', 'Decide the rule for selling before you are holding the asset']) {
      if (!goalHtml.includes(headline)) fail(`the general-ideas card must still carry the upgraded content: "${headline}"`);
    }
    if (goalHtml.includes('An emergency fund, in the currency you actually spend')) {
      fail('the old, textbook-level general ideas must be gone');
    }

    // "Goal it is real what I have now at this moment but plan it is sandbox where I am looking
    // for my north." No years on this card at all — a snapshot of what he holds today, split the
    // same way a milestone target is checked against it.
    if (!goalHtml.includes('What you hold right now')) fail('the current-holdings snapshot must be present on the Goal tab');
    if (!S.snapshot || !(S.snapshot.total > 0)) fail('this fixture has real holdings and the snapshot must not come back empty');
    for (const key of ['liquid', 'locked', 'owned']) {
      if (S.snapshot[key] > 0) {
        for (const h of S.snapshot.holdings[key]) {
          if (!goalHtml.includes(h.label)) fail(`the snapshot must name its own holding "${h.label}" (${key}), not just a total`);
        }
      }
    }
    if (goalHtml.includes('How it is allocated')) fail('the year-by-year allocation chart must not live on the Goal tab any more — it moved to Plan');
    // "In goal tab also good to have diagram." An actual ring, in colours the passive-income bar
    // right above it does not already use — reusing green/blue/orange for liquid/locked/owned
    // would have the same three colours mean two different things one card apart.
    if (!goalHtml.includes('class="ring"')) fail('the Goal tab needs its own diagram, a ring, not just a list of numbers');
    if (!goalHtml.includes('conic-gradient(')) fail('the ring must actually be drawn, not just a container');
    for (const w of ['var(--worth-1)', 'var(--worth-2)', 'var(--worth-3)'].slice(0, Object.keys(S.snapshot.holdings).filter((k) => S.snapshot[k] > 0).length)) {
      if (!goalHtml.includes(w)) fail(`the ring must use its own colour slot ${w}, distinct from the Goal bar's --src colours`);
    }
    const ringCardHtml = goalHtml.slice(goalHtml.indexOf('What you hold right now'), goalHtml.indexOf('Where the next euro could go'));
    if (ringCardHtml.includes('var(--src-')) {
      fail('the "right now" ring must not reuse --src colours — they already mean rent/interest/dividend on this same tab');
    }
    // The pieces he builds come FIRST and the projection is one card under them; the year-by-year
    // is a plain table behind a fold, not ten bar blocks.
    must(el, 'p-plan', ['Your plan', 'What it comes to', 'Year by year',
      'from salary', 'rent from apartment 1', 'pays 2% out, as its own coupon', 'What you actually saved this month',
      'second rental', 'data-plan-years',
      // Where every rate came from, and the one that is a guess — now a result in "What it comes
      // to", not a row he has to scroll past to reach his own pieces.
      'of this you already have', 'Money with no rate of its own assumes 0%', 'every rate here is one you stated',
      // What he typed, beside what it comes to. The converted figure alone hides the currency.
      '18,000 EGP',
      // A year is a total nobody has to take on trust — tapping it says what made it up.
      'data-plan-year="1"', 'Tap a year to see what it is made of.',
      // "Complete day month year": a dated piece prints its day, never flattened back to a year.
      'school fund'], 'this month');
    // The piece dated 28.05.2027 must show that day, and must land in the row headed 2027 — a
    // rolling "twelve months from today" would have filed it under 2026.
    const dated = S.events.find((e) => e.id === 'e6');
    if (dated.atYear !== 2) fail(`a piece dated May 2027 belongs in plan year 2, got ${dated.atYear}`);
    // Printed with the app's own date format (`dd`), the one every other date on the page wears —
    // the day has to be in there, not flattened to "from 2027".
    const schoolLine = el('p-plan').innerHTML.slice(el('p-plan').innerHTML.indexOf('school fund'));
    if (!/28/.test(schoolLine.slice(0, 300)) || !/2027/.test(schoolLine.slice(0, 300))) {
      fail('a piece he dated to the day must print that day on the Plan tab, not just its year');
    }
    const plan = el('p-plan').innerHTML;
    if (plan.indexOf('Your plan') > plan.indexOf('What it comes to')) {
      fail('what he builds belongs above what it comes to');
    }
    // "Maybe some graph in years to see how money allocated" — one tappable column per year, the
    // same drill-down this tab's own table already opens. It lives here, not on Goal, because
    // "plan it is sandbox where I am looking for my north" — this is the multi-year forecast.
    if (!plan.includes('How it is allocated')) fail('the allocation chart must be present on the Plan tab');
    if (!plan.includes('class="alloc-col"')) fail('the chart needs at least one column');
    if ((plan.match(/class="alloc-col" data-plan-year="1"/g) || []).length !== 1) {
      fail('the first column must be tappable into the same year-info drill-down as the year-by-year table');
    }
    for (const catLabel of ['Deposits and certificates', 'What you own', 'Growing at your own rate', 'Everything else']) {
      if (!plan.includes(catLabel)) fail(`the allocation legend must name "${catLabel}", not just colour it`);
    }
    if (plan.indexOf('How it is allocated') > plan.indexOf('Year by year')) {
      fail('the chart is a summary of the table below it, and belongs above the fold, not after it');
    }
    // ONLY WHAT HE ADDS. Holdings used to sit in "Your plan" as read-only rows he never asked for
    // and could not touch — exactly the clutter he pointed at, twice.
    const yourPlanCard = plan.slice(plan.indexOf('Your plan'), plan.indexOf('What it comes to'));
    if (yourPlanCard.includes('you already have this')) fail('a holding must not appear as a row in the list he builds');
    // The regression this exact change nearly reintroduced: "what you already have" has to be
    // read from CURRENT holdings, not from the end of a ten-year run. Every certificate here
    // matures within year 1 — by year 10 the end-of-horizon view (mid.ownRate) has nothing left
    // to show, and a summary built from it would go silent about capital he plainly still holds.
    if (!plan.includes('Cairo CD, held flat')) {
      fail('"what you already have" must name a holding even once it has matured inside the forecast horizon');
    }
    // "Put correct years like 2026, 2027" — reading "year 1, year 2" off the table meant doing the
    // arithmetic himself every time. Computed from the render's own wall clock (same as the app,
    // which has no server "now" to draw from either) rather than hard-coded, so this keeps holding
    // whenever the suite actually runs.
    const thisYear = new Date().getUTCFullYear();
    const row1 = plan.match(/data-plan-year="1">\s*<td>([^<]*)/);
    if (!row1 || !row1[1].startsWith(String(thisYear))) {
      fail(`the year-by-year table's first row must read "${thisYear}", got "${row1?.[1]}"`);
    }
    if (!plan.includes('<details')) fail('the year-by-year is behind a fold, not the page');
    if ((plan.match(/class="bar"/g) || []).length) fail('ten bars over numbers that are already labelled is decoration');
    // The years wear the app's shared table styling now (`tbl`), plus `yrs` for the bits that are
    // its own — a forecast is the same kind of object as the ledger and should read like one.
    if (!plan.includes('class="tbl yrs"')) fail('and the years read as a table');
    for (const col of ['Added', 'Spendable', 'Everything', 'Passive a month']) {
      if (!plan.includes(`>${col}<`)) fail(`the forecast needs its "${col}" column — a year with only a total cannot be read`);
    }
    // "You left deposits there and it did not make sense": a live certificate now credits its own
    // coupon to the plan without him having to add a piece for it — the fix for exactly that.
    const y1 = S.forecast.mid.rows[0].breakdown;
    const autoCoupon = y1.pieces.find((p) => p.auto && /interest/.test(p.label));
    if (!autoCoupon) fail('a live deposit with no matching piece must credit its coupon automatically');
    if (!(autoCoupon.monthly > 0)) fail('the automatic coupon has to be worth something, not a placeholder zero');
    if (!y1.buckets.some((b) => b.label === 'Cairo CD')) fail('the breakdown must also show the capital it sits in, flat');
    // A LOAN GETS THE SAME TREATMENT. None of these three loans has a piece — a plan that credits
    // every coupon and debits none of the instalments would read as far healthier than he is.
    const autoInstalments = y1.pieces.filter((p) => p.auto && p.kind === 'spending' && /payment/.test(p.label));
    if (autoInstalments.length < 3) fail(`all three live loans must debit their instalment automatically, got ${autoInstalments.length}`);
    if (!autoInstalments.every((p) => p.monthly < 0)) fail('an instalment is money leaving — it must never appear as a positive amount');
    // His stated 58,063.45 EGP is a QUARTERLY payment; the breakdown is in base currency (EUR) and
    // monthly, same as every other line — 58,063.45 ÷ 3 ÷ 54, not the interest-only estimate.
    const loan1Auto = autoInstalments.find((p) => p.label === 'Loan 1 payment');
    if (!loan1Auto || Math.round(-loan1Auto.monthly) !== 358) {
      fail(`Loan 1's automatic instalment should be ~358 EUR/mo (58,063.45 EGP quarterly ÷ 3 ÷ 54), got ${loan1Auto?.monthly}`);
    }

    must(el, 'p-subs', ['Every subscription, per year', 'What that costs in capital', 'Netflix',
      'free trial', 'Old magazine',
      // "I changed that Antropic will be cancelled from the 4th of October but the advice still
      // didn't change." It was live all along — but nothing anywhere said the date had landed, so
      // a cancelled subscription looked exactly like one running for ever.
      'ending', 'stops'], 'this month');
    const subsHtml = el('p-subs').innerHTML;
    const antropic = subsHtml.slice(subsHtml.indexOf('Antropic'), subsHtml.indexOf('Antropic') + 400);
    if (!antropic.includes('stops')) fail('a subscription he has cancelled must say when it stops, from the day he says so');
    if (antropic.includes('· next ')) fail('and must not still read like one running for ever');
    // The advisor must not tell him to cancel it a second time.
    if (S.advice.some((t) => t.headline.includes('Antropic'))) {
      fail('never advise cancelling a subscription he has already cancelled — that is what made him ask if the tips were hard coded');
    }
    must(el, 'p-fx', ['EGP', 'to 1 EUR', 'You put in', 'It is worth', 'The rate has',
      'weakens 10%', 'Holding by holding', 'what you exchanged at'], 'this month');
    const fx = el('p-fx').innerHTML;
    if (fx.includes('when this app started keeping a record')) {
      fail('with a rate he actually exchanged at, the comparison is to that — not to the diary');
    }
  }
  if (S.months.length !== 12) fail('the strip should hold twelve months');
  if (S.monthKey !== '2026-09') fail('it should open on the month he is in');
  if (!S.missing.some((r) => r.category === 'rent')) fail('the Cairo rent repeats and was not recorded — it should be listed');
  if (S.missing.some((r) => r.category === 'salary')) fail('the salary WAS recorded this month and must not be listed again');
  if (!S.terms.matured.some((t) => t.label === 'Old CD')) fail('a matured certificate should be surfaced');
  if (!S.interest.ended.includes('Old CD')) fail('a term that ended must not still count as earning');
  // 167 from the two live certificates, plus 500 of rent from the flat.
  if (Math.round(S.contracted.perMonth) !== 667) fail(`contracted income should be 667/month, got ${Math.round(S.contracted.perMonth)}`);

  // Passive income split by where it comes from.
  const src = S.goal.sources;
  if (!src.length) fail('the goal has to say what its passive income is made of');
  if (src.some((x) => !(x.amount > 0) && !(x.coming > 0))) fail('a source with nothing in it is not a source');
  if (Math.abs(src.reduce((t, x) => t + x.amount, 0) - S.goal.now) > 0.01) {
    fail('the solid segments have to add up to the figure above them');
  }
  // His own word for the rent, understood. "apt 1" is the flat, so it is rent, so it is green.
  const rentSlice = src.find((x) => x.category === 'rent');
  if (!rentSlice) fail('a flow he called "apt 1" that matches the flat IS rent — it must not fall into "other"');
  if (src.some((x) => x.category === 'apt 1')) fail('and it must not appear twice under his own name as well');
  // The deposits: nothing paid yet this month, but contracted, so they belong on the bar.
  const interest = src.find((x) => x.category === 'interest');
  if (!interest || !(interest.coming > 0)) fail('the certificates are contracted and should show as still to come');
  if (interest.coming + interest.amount <= 0) fail('a source that pays nothing at all is not on the bar');
  // And the part that expires. Soon CD ends Nov 2026; the flat does not end at all.
  // Income that stops — and WHICH KIND of stopping, because they are different events.
  const cdEnd = S.passiveEnds.rows.find((r) => r.label === 'Soon CD');
  const flatEnd = S.passiveEnds.rows.find((r) => r.label === 'Cairo flat');
  if (!cdEnd || cdEnd.what !== 'term') fail('a certificate ends its term and hands the money back');
  if (!flatEnd || flatEnd.what !== 'tenancy') fail('a let flat stops paying when the tenancy ends — but it is still his');

  // The currency itself. Nine tenths of what he owns is in a currency he does not spend.
  const egpFx = S.currencies.find((c) => c.currency === 'EGP');
  if (!egpFx) fail('the currency he mostly holds has to appear');
  if (!(egpFx.exposureInBase > 0)) fail('assets minus debts in EGP is what he is exposed to');
  if (egpFx.sensitivity[0].deltaInBase >= 0) fail('a weakening EGP makes a euro household poorer, not richer');
  // One rate he exchanged at covers every EGP holding without one of its own.
  if (egpFx.untold !== 0) fail('the shared basis should cover everything that has no rate of its own');
  if (!egpFx.sinceIsBasis) fail('the comparison runs from the day he bought in, not from a diary');
  if (egpFx.since !== utc(2024, 5, 26)) fail('and from the date he gave');
  if (!(egpFx.investedInBase > 0)) fail('he paid euro for these pounds and the app should say how many');
  if (!(egpFx.movedInBase < 0)) fail('the pound fell against the euro — that has cost him');
  if (!(egpFx.exposureInBase < egpFx.investedInBase)) fail('worth less now than he put in');
  // A holding with its OWN rate still wins over the shared one.
  const cdRate = egpFx.holdings.find((h) => h.label === 'Cairo CD');
  if (cdRate.rateThen !== 48 || cdRate.rateSource !== 'holding') fail('a holding that states its own rate keeps it');
  const flatRate = egpFx.holdings.find((h) => h.label === 'Cairo flat');
  if (flatRate.rateSource !== 'holding') fail('the flat also has one of its own in this fixture');
  const loanRate = egpFx.holdings.find((h) => h.owed);
  if (loanRate.rateSource !== 'basis') fail('everything else falls back to what he exchanged at');

  // A plan piece in a currency with no rate is left out and named — never counted as EUR.
  const odd = buildState({ base: 'EUR', table: T, accounts, spanFlows, subs, goal, basis,
    events: { ...events, list: [...events.list, { id: 'x', atYear: 1, kind: 'income', amount: 999, currency: 'XYZ', label: 'mystery' }] }, now: NOW });
  if (!odd.planUnconverted.some((x) => x.includes('mystery'))) fail('an unconvertible plan piece has to be named');
  if (Math.round(odd.forecast.mid.endCapital) !== Math.round(S.forecast.mid.endCapital)) {
    fail('and left out of the projection entirely, not added at 1:1');
  }

  // With no basis and no diary, nothing is invented.
  const bare = buildState({ base: 'EUR', table: T, accounts, spanFlows, subs, goal, events, basis: {}, now: NOW });
  const bareEgp = bare.currencies.find((c) => c.currency === 'EGP');
  if (bareEgp.changePct != null) fail('no basis and no history means no change to report');
  if (!(bareEgp.untold > 0)) fail('and the holdings without a rate are named, not guessed');
  // The function this app was built around, finally running: a 20% deposit in a currency that
  // fell is not a 20% return.
  const cd = egpFx.holdings.find((h) => h.label === 'Cairo CD');
  if (!cd.real) fail('a rate-bearing holding with a starting rate must get a real return');
  if (!(cd.real.realPct < 20)) fail('20% in a currency that fell is not 20% to someone who spends euro');
  // A debt in a falling currency moves the OTHER way.
  const loan = egpFx.holdings.find((h) => h.owed);
  if (loan && loan.rateThen && !(loan.moveInBase > 0)) fail('a falling currency makes a foreign debt cheaper');
  if (S.currencies.some((c) => c.currency === 'EUR')) fail('his own currency cannot move against itself');

  // Subscriptions are spending. A household paying for Netflix and a gym showed OUT of nothing.
  if (!S.flows.some((f) => f.scheduled && f.subId)) fail('a subscription that has charged is in the month');
  if (!(S.month.spending > 0)) fail('subscriptions have to reach the OUT figure');
  const netflix = S.flows.find((f) => f.subId === 's1');
  if (netflix && netflix.dir !== 'out') fail('a subscription charge is money leaving');

  // Subscriptions, normalised. 12.99 monthly = 155.88; 90 yearly = 90; 4,500 EGP quarterly =
  // 18,000 EGP = 333.33; 20 USD monthly = 240 USD = 222.22; 22.17 monthly = 266.04. The one that
  // has ALREADY ended counts nothing; the one ending in October still does, because he is still
  // paying it until then — "ending" is not "ended", and the difference is four weeks of money.
  const sub = S.subs;
  if (sub.count !== 5) fail(`five live subscriptions, got ${sub.count}`);
  if (Math.round(sub.perYear) !== 1067) fail(`1,067 a year across the five, got ${Math.round(sub.perYear)}`);
  if (!sub.ended.some((r) => r.label === 'Old magazine')) fail('a cancelled subscription is kept, not deleted');
  if (!sub.trials.some((r) => r.label === 'Some AI thing')) fail('a free trial should be flagged before it starts charging');
  if (sub.capitalNeeded.length !== 2) fail('the capital cost is a range, never one number');
  if (Math.round(sub.capitalNeeded[0].capital) !== Math.round(sub.perYear / 0.035)) fail('capital at the low yield');
  // The biggest one first, so the thing worth cancelling is the thing he sees.
  const live = sub.rows.filter((r) => !r.ended);
  if (live[0].label !== 'Gym') fail(`the most expensive should lead, got ${live[0].label}`);
  if (sub.rows[sub.rows.length - 1].label !== 'Old magazine') fail('a cancelled one sinks to the bottom');
}

// ---- A month he scrolled back to ----
{
  const S = buildState({ base: 'EUR', table: T, monthKey: '2026-08', accounts, spanFlows, subs, goal, events, basis, now: NOW });
  const el = render(S, 'a past month');
  if (el) must(el, 'p-month', ['August', 'salary'], 'a past month');
  if (S.monthKey !== '2026-08') fail('the month asked for is the month shown');
  // 3,200 EUR salary + 27,000 EGP rent = 3,700, PLUS the two deposit coupons that actually paid
  // in August: 24,750 EGP from the Cairo certificate on the 28th and 750 EGP from Soon CD on the
  // 1st — 472.22 EUR. A month that leaves those out is not a picture of the month.
  // 3,700 typed plus 472 of coupons. NOT 5,172: he types the Cairo rent by hand every month, and
  // the flat now produces its own — the near-match guard is the only thing keeping that at one.
  if (Math.round(S.month.income) !== 4172) fail(`August: 3,700 typed plus 472 of coupons = 4,172, got ${S.month.income}`);
  if (S.flows.filter((f) => f.dir === 'in' && Math.round(f.amount) === 27000).length !== 1) {
    fail('the Cairo rent appears twice — once typed, once projected');
  }
  if (!S.flows.some((f) => f.scheduled && f.label === 'Cairo CD')) fail('the coupon should appear in the list, marked scheduled');
  if (S.month.passive < 400) fail('a deposit coupon is passive income and must count towards the goal');
}
{
  // The two halves of the rule, on one month: what has passed is counted, what is ahead is not.
  const S = buildState({ base: 'EUR', table: T, accounts, spanFlows, subs, goal, events, basis, now: NOW });
  const landed = S.flows.filter((f) => f.scheduled);
  if (!landed.length) fail('the coupon that paid on 1 September should be in the month');
  if (landed.some((f) => f.ts > NOW)) fail('nothing dated after today may be counted as having happened');
  if (!S.upcoming.rows.length) fail("Loan 2's instalment on the 26th is still ahead and should be listed");
  if (S.upcoming.rows.some((f) => f.ts <= NOW)) fail('something already paid is not "still due"');
  if (Math.round(S.upcoming.surplusAfter) >= Math.round(S.month.surplus)) {
    fail('an instalment still to come has to leave the month ending lower');
  }
  // The plan must not be rebuilt from whichever month he happens to be reading.
  const now = buildState({ base: 'EUR', table: T, accounts, spanFlows, subs, goal, events, basis, now: NOW });
  if (S.forecast.mid.endCapital !== now.forecast.mid.endCapital) fail('reading August rewrote the ten-year plan');
}
{
  // The plan is built from named pieces, each at its own rate.
  const S = buildState({ base: 'EUR', table: T, accounts, spanFlows, subs, goal, events, basis, now: NOW });
  const mid = S.forecast.mid;
  // AN AMOUNT WITHOUT A CURRENCY IS NOT AN AMOUNT — the rule this file was built on, and the one
  // place that broke it. 18,000 EGP is about 333 EUR, not 18,000.
  const rentPiece = S.events.find((e) => e.label === 'rent from apartment 1');
  if (rentPiece.currency !== 'EGP') fail('a plan piece carries the currency it is in');
  if (Math.round(rentPiece.amountInBase) !== 333) fail(`18,000 EGP is 333 EUR, got ${rentPiece.amountInBase}`);
  // The exact check, not a threshold: the same plan with that rent typed in euro at the converted
  // amount has to come out the same. If EGP were being read as EUR it would be 54 times larger.
  const inEur = buildState({ base: 'EUR', table: T, accounts, spanFlows, subs, goal, basis, now: NOW,
    events: { ...events, list: events.list.map((e) => (e.id === 'e2' ? { ...e, amount: 18000 / 54, currency: 'EUR' } : e)) } });
  if (Math.round(mid.endCapital) !== Math.round(inEur.forecast.mid.endCapital)) {
    fail(`18,000 EGP must project as 333 EUR: ${Math.round(mid.endCapital)} vs ${Math.round(inEur.forecast.mid.endCapital)}`);
  }

  // The 2% lump PAYS 2% — it does not compound, the same correction he made about "Deposit": "if
  // I didn't put it on deposit it will be sitting on my account." Its own bucket sits flat at what
  // he put in, reported as its own thing rather than pooled with the market, and its coupon is a
  // separate line (checked below, in the drill-down).
  const twoPct = mid.ownRate.find((b) => b.label === 'deposit at 2%');
  if (!twoPct) fail('the 2% deposit must be reported as its own holding, not pooled with the market');
  if (twoPct.capital !== 10000) fail(`a deposit's principal does not compound — expected 10,000 flat, got ${twoPct.capital}`);
  if (twoPct.ratePct !== 2) fail(`the rate he stated must still be shown, even though the bucket itself sits at 0%, got ${twoPct.ratePct}`);

  // EVERY rate in the plan is one he stated. The old version hard-coded 3.5/5/7 and applied them
  // to certificates paying 20% and to cash paying nothing.
  if (S.planYieldPct !== 0) fail('money with no rate of its own does not grow unless he says so');
  if (S.forecast.runs.length !== 1) fail('and at nought there is no range, because nought is a decision');
  const held = S.planBuckets.find((b) => b.label === 'Cairo CD');
  if (!held) fail('the plan starts from what he actually holds, holding by holding');
  // A CERTIFICATE DOES NOT COMPOUND — it pays its coupon OUT, which is why the coupon shows up as
  // its own income piece once he builds from the template. Growing the principal here too would
  // count it twice.
  if (held.ratePct !== 0) fail(`a certificate's principal sits flat in the plan — its coupon is a separate piece, got ${held.ratePct}%`);
  if (!held.untilYear) fail('and it still stops being separate once its term runs out — a matured certificate rejoins ordinary cash');
  const cash = S.planBuckets.find((b) => b.label === 'Bank');
  if (cash && cash.ratePct !== 0) fail('cash earns nothing');

  // A cost that ends stops costing. Without untilYear every line runs for ever.
  const ends = mid.rows.find((r) => r.ends.includes('car insurance'));
  if (!ends || ends.year !== 4) fail('the car insurance ends in year 4 and the plan should say so');
  if (mid.rows[4].monthlyContribution <= mid.rows[3].monthlyContribution) {
    fail('once a cost ends, more is going in');
  }

  // Switching the measured surplus off leaves only what he listed.
  const listed = buildState({ base: 'EUR', table: T, accounts, spanFlows, subs, goal,
    events: { ...events, useMeasured: false }, now: NOW });
  if (listed.planBase !== 0) fail('with measured off, the plan starts from what he listed and nothing else');
  if (listed.forecast.mid.endCapital >= S.forecast.mid.endCapital) fail('and it must come out lower');
}

// ---- A month he typed nothing into still knows what his holdings did ----
{
  const S = buildState({ base: 'EUR', table: T, monthKey: '2026-02', accounts, spanFlows, subs, goal, events, basis, now: NOW });
  const el = render(S, 'a month he typed nothing into');
  if (el) must(el, 'p-month', ['scheduled', 'Loan 1'], 'a month he typed nothing into');
  if (!S.flows.length) fail('February had a coupon and two instalments — it is not empty');
  if (S.flows.some((f) => !f.scheduled)) fail('nothing was typed into February');
  if (!(S.principalRepaid > 0)) fail('part of a loan instalment buys back debt and must be named');
}

// ---- Nothing scheduled at all: no projections, no upcoming block ----
{
  const plain = [cleanAccount({ id: 'c1', label: 'Bank', kind: 'cash', currency: 'EUR', value: 5000 })];
  const S = buildState({ base: 'EUR', table: T, accounts: plain, spanFlows, subs: [], goal, events, now: NOW });
  const el = render(S, 'nothing scheduled');
  if (el) must(el, 'p-month', ['Left over'], 'nothing scheduled');
  if (S.flows.some((f) => f.scheduled)) fail('a cash account has no schedule to project');
  if (S.upcoming.rows.length) fail('and nothing is due');
  if (S.principalRepaid !== 0) fail('no debt, nothing repaid');
}

// ---- A payment recorded by hand REPLACES its projection ----
{
  // Same certificate, same day, entered manually with its schedule id: the month must count it
  // once. Double-counting a coupon is worse than never showing it.
  const w = { from: utc(2026, 8, 1), to: utc(2026, 9, 1) - 1 };
  const before = buildState({ base: 'EUR', table: T, monthKey: '2026-08', accounts, spanFlows, subs, goal, events, basis, now: NOW });
  const byHand = cleanFlow({
    id: 'fx1', dir: 'in', category: 'interest', amount: 24750, currency: 'EGP',
    ts: utc(2026, 8, 28), passive: true, schedId: 'a2:2026-08-28',
  });
  const after = buildState({ base: 'EUR', table: T, monthKey: '2026-08', accounts, spanFlows: [...spanFlows, byHand], subs, goal, events, now: NOW });
  if (Math.round(after.month.income) !== Math.round(before.month.income)) {
    fail(`recording a scheduled coupon must replace the projection, not add to it: ${before.month.income} -> ${after.month.income}`);
  }
  if (after.flows.filter((f) => f.ts === utc(2026, 8, 28) && f.dir === 'in').length !== 1) {
    fail('the coupon appears twice in the month list');
  }
  if (after.flows.find((f) => f.id === 'fx1')?.scheduled) fail('once recorded it is a real flow, not a projection');
  if (w.from > w.to) fail('unreachable');
}

// ---- "Something wrong with deposit calculation": a lump at a stated rate WITH an until year is
//      a term deposit, and has to mature like one — not keep compounding for ever past the exact
//      year the table tells him it "ends" ----
{
  const termDeposit = cleanEvent({
    id: 'td1', atYear: 2, untilYear: 5, kind: 'lump', amount: 2000000, currency: 'EGP', ratePct: 17, label: 'Deposit',
  });
  const S = buildState({ base: 'EUR', table: T, accounts, spanFlows, subs, goal, basis, now: NOW,
    events: { years: 10, useMeasured: false, list: [termDeposit] } });
  const el = render(S, 'a term deposit typed by hand');
  if (el) {
    const plan = el('p-plan').innerHTML;
    // The pieces list has to say the term is there — the form took "until year", so the line he
    // reads has to use it, not just the year-by-year table three sections down.
    if (!plan.includes('term to')) fail('a lump with a stated term must say so in its own line, not only in the "ends" label');
  }
  // While its term runs: the principal sits flat at what he typed (2,000,000 EGP), the rate he
  // stated still shows (17%, so it did not silently vanish), and the coupon it pays is its own
  // line — "if I didn't put it on deposit it will be sitting on my account" is this piece, priced.
  const dep1 = S.forecast.mid.rows[1].breakdown.buckets.find((b) => b.label === 'Deposit');
  if (!dep1) fail('the deposit should be its own bucket while its term runs');
  if (Math.round(dep1.capital) !== Math.round(2000000 / 54)) fail(`the principal must sit flat at what he typed, got ${dep1.capital}`);
  if (dep1.ratePct !== 17) fail(`the stated rate must still be shown even though the bucket itself does not compound, got ${dep1.ratePct}`);
  if (!S.forecast.mid.rows[1].breakdown.pieces.some((p) => p.label === 'Deposit interest' && p.monthly > 0)) {
    fail('the coupon must be its own line, arriving as cash — not folded back into the principal');
  }
  const afterTerm = S.forecast.mid.rows[7].breakdown.buckets;
  if (afterTerm.some((b) => b.label === 'Deposit')) fail('past its own "ends" label, the deposit must stop paying 17% — this is the bug he found');
  if (S.forecast.mid.rows[9].capital !== S.forecast.mid.rows[6].capital) {
    fail('capital must sit flat once a term deposit matures, not keep growing at a rate the table says has ended');
  }
}

// ---- "I said I will need 28k for next apartment, it says you will have it in 2026 — from where
//      data?" A flat he already owns must never count as money available for a second one ----
{
  const ownsAFlat = cleanEvent({
    id: 'flat1', atYear: 1, kind: 'asset', amount: 30000, label: 'Cairo flat',
  });
  const nextFlat = { amount: 28000, currency: 'EUR', label: 'Next apartment' };
  const S = buildState({ base: 'EUR', table: T, accounts: [cleanAccount({ id: 'c1', label: 'Bank', kind: 'cash', currency: 'EUR', value: 2000 })],
    spanFlows: [], subs: [], goal, milestone: nextFlat, basis: {}, now: NOW,
    events: { years: 10, useMeasured: false, list: [ownsAFlat] } });
  if (S.forecast.mid.rows[0].capital <= 28000) fail('fixture sanity: the flat alone should already put total capital past 28,000');
  if (S.milestone.reachedYear) {
    fail(`owning a 30,000 EUR flat must not read as "you have 28,000 EUR for the next one" — got year ${S.milestone.reachedYear}`);
  }
  const el = render(S, 'a milestone next to a flat he already owns');
  if (el) {
    const goalHtml = el('p-goal').innerHTML;
    if (!goalHtml.includes('Not reached inside')) fail('the milestone card must say honestly that it is not reached, not silently show a year');
  }

  // The other half of the fix: tapping the year a milestone (or the allocation chart) points at
  // has to explain itself — "why does this say I have enough" cannot be a black box a second time.
  //
  // Asked directly which of his own money should count, he was precise: "money I could take and
  // buy apartment — saved money, or % from deposits, or deposits money but after the deposit
  // finish." So a term deposit still mid-term is exactly as unavailable as the flat, and the
  // drill-down has to name them as two DIFFERENT reasons — one that clears on its own the day the
  // term ends, one that only clears if he sells.
  const cash = cleanAccount({ id: 'c2', label: 'Bank', kind: 'cash', currency: 'EUR', value: 20000 });
  const lockedCD = cleanAccount({ id: 'd2', label: 'Cairo CD', kind: 'deposit', currency: 'EGP', value: 1080000, ratePct: 20, payout: 'yearly', startsAt: utc(2025, 1, 1), endsAt: utc(2030, 1, 1) });
  const reached = buildState({ base: 'EUR', table: T, accounts: [cash, lockedCD], spanFlows: [], subs: [], goal,
    milestone: nextFlat, basis: {}, now: NOW, events: { years: 10, useMeasured: false, list: [ownsAFlat] } });
  if (!reached.milestone.reachedYear) fail('fixture sanity: 20,000 EUR cash plus the flat and the CD should still clear a 28,000 EUR target eventually');
  if (reached.forecast.mid.rows[0].liquidCapital >= 28000) {
    fail('fixture sanity: with the CD still years from maturing, year one alone should not already clear the target from cash');
  }
  const info = renderYearInfo(reached, reached.milestone.reachedYear, 'the milestone drill-down');
  if (info) {
    const infoHtml = info('efields').innerHTML;
    if (!infoHtml.includes('What the capital is made of')) fail('tapping the milestone year must explain what the capital figure is made of');
    if (!infoHtml.includes('Liquid')) fail('the drill-down must name the liquid portion');
    if (!infoHtml.includes('Something you own')) fail('the flat needs its own line, distinct from a locked deposit');
    if (!infoHtml.includes('Cairo flat')) fail('naming the actual holding, not a generic label');
    if (!infoHtml.includes('30,000')) fail('with its real value, not a rounded-away number');
    // "Show me actually funds I could use, what this funds are." Locked and owned already named
    // their holdings — the liquid line was the one that did not, and that was the real complaint.
    if (!infoHtml.includes('Bank')) fail('the liquid line must name the actual holdings it is made of, same as the other two');
  }
  // While the CD is still mid-term, it must count as locked, not liquid — and cash sitting in the
  // very same fixture must NOT be swept up by the same rule just because both are "held" buckets.
  const midTerm = renderYearInfo(reached, 2, 'a year while the CD is still locked');
  if (midTerm) {
    const midHtml = midTerm('efields').innerHTML;
    if (!midHtml.includes('Locked until it matures')) fail('a certificate mid-term needs its own line, distinct from money he owns outright');
    if (!midHtml.includes('Cairo CD')) fail('naming the deposit that is actually locked');
  }
}

// ---- No exchange rates: nothing is totalled, and the page says so ----
{
  const S = buildState({ base: 'EUR', table: null, accounts, spanFlows, subs, goal, events, basis, now: NOW });
  const el = render(S, 'no rates');
  if (el) must(el, 'p-month', ['Exchange rates are unreachable'], 'no rates');
  if (S.ratesAvailable !== false) fail('with no rate table nothing may claim to be converted');
}

// ---- "Maybe I was using it for something else — like I am doing right now, paying a loan out
//      of it — so the % needs a checkbox: is it there, or is it spent." ----
{
  const couponSpentAccounts = accounts.map((a) => (a.id === 'a2' ? cleanAccount({ ...a, couponSpent: true }) : a));
  const S = buildState({ base: 'EUR', table: T, accounts: couponSpentAccounts, spanFlows, subs, goal, events, basis, now: NOW });
  const el = render(S, 'a deposit\'s coupon marked already spent');
  if (el) {
    const goalHtml = el('p-goal').innerHTML;
    // Isolate the "Already contracted" card specifically — "Cairo CD" legitimately still shows
    // lower down, in the "What you hold right now" snapshot, since the principal is untouched.
    const contractedCardHtml = goalHtml.slice(goalHtml.indexOf('Already contracted'), goalHtml.indexOf('What it would take'));
    if (contractedCardHtml.includes('Cairo CD')) {
      fail('a coupon marked spent must not still show as "already contracted" income toward the goal');
    }
    const worthHtml = el('p-worth').innerHTML;
    if (!worthHtml.includes('Marked as already spent')) fail('the Worth tab must say out loud that this coupon is excluded — a silent flag is not allowed');
    if (!worthHtml.includes('Cairo CD')) fail('fixture sanity: the deposit itself must still be on the Worth tab');
    const planHtml = el('p-plan').innerHTML;
    if (planHtml.includes('Cairo CD interest')) fail('a spent coupon must not be auto-added to the plan as a piece');
  }
  // The principal is untouched: still real net worth, still counted as locked while its term
  // has not run out. Only the projected coupon income drops out.
  if (S.snapshot.holdings.locked.every((h) => h.label !== 'Cairo CD')) {
    fail('marking a coupon spent must not remove the deposit itself from what he owns');
  }
}

// ---- "All pocket looks now just like data in line" ----
//
// Every list was a label with a number stuck on the end, so nothing lined up and nothing added up.
// The tables are the fix, and a TOTAL is the half that matters: a column of figures with no
// bottom line is still just figures. Checked per tab, because the one that quietly goes back to
// sentences is the one he will be looking at.
{
  const S = buildState({ base: 'EUR', table: T, accounts, spanFlows, subs, goal, milestone, events, basis, now: NOW });
  const el = render(S, 'every tab reads as a table');
  if (el) {
    for (const [panel, totals] of [
      ['p-month', ['Came in', 'Went out', 'Left over']],
      ['p-worth', ['What you own', 'What you owe']],
      ['p-subs', ['A year']],
      ['p-goal', ['Scheduled to arrive']],
      ['p-plan', ['Going in every month']],
    ]) {
      const html = el(panel).innerHTML;
      if (!html.includes('class="tbl"') && !html.includes('class="tbl yrs"')) {
        fail(`${panel} still reads as a list of sentences — it needs a table`);
      }
      if (!html.includes('<tfoot')) fail(`${panel} has a table with no total; a column that does not add up is just figures`);
      for (const t of totals) if (!html.includes(t)) fail(`${panel} is missing its "${t}" line`);
    }
    // Worth groups by kind, with a subtotal each — "how much do I hold in cash" was a question he
    // could only answer by adding rows up in his head.
    const worth = el('p-worth').innerHTML;
    for (const kind of ['Cash', 'Deposits', 'Property']) {
      if (!worth.includes(`>${kind}<`)) fail(`the Worth table must group by kind and subtotal each — "${kind}" is missing`);
    }
    // The drill-down he screenshotted: four numbers floating in prose, and no total anywhere.
    const info = renderYearInfo(S, 2, 'the year drill-down as a table');
    if (info) {
      const fields = info('efields').innerHTML;
      if (!fields.includes('class="tbl"')) fail('the year drill-down must read as a table');
      if (!fields.includes('Adds up to')) fail('and say what its lines add up to — the whole point of opening it');
    }
  }
  // A column that is dropped on a phone has to be MARKED, not crushed: three action buttons
  // stacking three rows high is what happens when every column insists on staying.
  if (!readFileSync(new URL('../src/pocket/app.html', import.meta.url), 'utf8').includes('table.tbl .opt{display:none}')) {
    fail('the narrow-screen rule that drops an optional column has gone missing');
  }
}

// ---- Nought and nearly-nought are different facts ----
//
// "Some lines with 0 in the end, data provided in a weird way." A certificate genuinely paying two
// cents a month rounded to "0 EUR", which reads as an app that has lost the number rather than as
// a very small one.
{
  const tiny = cleanAccount({ id: 't1', label: 'Tiny CD', kind: 'deposit', currency: 'EGP', value: 60, ratePct: 20, payout: 'monthly', startsAt: utc(2025, 1, 1), endsAt: utc(2029, 1, 1) });
  const S = buildState({ base: 'EUR', table: T, accounts: [tiny], spanFlows: [], subs: [], goal,
    events: { years: 5, useMeasured: false, list: [] }, basis: {}, now: NOW });
  if (!(S.contracted.perMonth > 0 && S.contracted.perMonth < 0.5)) fail('fixture sanity: this should be real money that rounds to nothing');
  const el = render(S, 'money too small to round to a whole unit');
  if (el) {
    const goalHtml = el('p-goal').innerHTML;
    // Nothing was recorded in the fixture, but the small contracted coupon is real.
    // Each number needs its own assertion now that both appear on the home screen.
    if (!/<dt>Contracted monthly average<\/dt><dd>under 1 EUR<\/dd>/.test(goalHtml)) {
      fail('contracted income that rounds below one must remain visible as under 1 EUR');
    }
    if (!/<dt>Recorded this month<\/dt><dd>0 EUR<\/dd>/.test(goalHtml)) {
      fail('a projected coupon must never appear in the confirmed receipts figure');
    }
    if (goalHtml.includes('About under 1 EUR a month is scheduled')) fail('the headline must read as a sentence');
  }
}

// ---- The flat is on Goal and not in the Plan, and the gap between them has to be named ----
//
// "What you hold right now" counts a 50,000 flat; the plan opens without it, because a flat only
// joins a plan once he has said what he would sell it for. Right model, wrong silence: the two
// tabs differed by tens of thousands with nothing anywhere to account for it.
{
  const flat = cleanAccount({ id: 'p9', label: 'Cairo flat', kind: 'property', currency: 'EGP', value: 2700000 });
  const S = buildState({ base: 'EUR', table: T, accounts: [flat], spanFlows: [], subs: [], goal,
    events: { years: 10, useMeasured: false, list: [] }, basis: {}, now: NOW });
  if (!S.planMissing.length) fail('a flat he owns and has not put in the plan must be named as not counted');
  if (!(S.snapshot.owned > 0)) fail('fixture sanity: the Goal tab does count it');
  const el = render(S, 'a flat the plan is not counting');
  if (el) {
    const plan = el('p-plan').innerHTML;
    if (!plan.includes('Not counted here')) fail('the Plan tab must account for what it is leaving out, not just omit it');
    if (!plan.includes('Cairo flat')) fail('and name it');
  }
}

// ---- A plan that spends more than it saves has to SAY so, not draw a flat line ----
//
// The forecast used to floor a negative month at zero, so a household 700 a month short saw its
// capital sit perfectly still — and the milestone, the goal year and "what it comes to" were all
// computed off that impossible line.
{
  const broke = {
    years: 5,
    useMeasured: false,
    list: [
      { id: 'b1', atYear: 1, kind: 'contribution', amount: 200, label: 'savings' },
      { id: 'b2', atYear: 1, kind: 'spending', amount: 900, label: 'the new car' },
    ],
  };
  const S = buildState({ base: 'EUR', table: T, accounts: [cleanAccount({ id: 'c9', label: 'Bank', kind: 'cash', currency: 'EUR', value: 30000 })],
    spanFlows: [], subs: [], goal, events: broke, basis: {}, now: NOW });
  if (!(S.forecast.mid.rows[0].drawnDown > 0)) fail('a plan 700 a month short must show money leaving the pot, not a flat line');
  if (S.forecast.mid.rows[4].capital >= 30000) fail('five years of spending more than you save cannot leave the pot untouched');
  const el = render(S, 'a plan that spends more than it saves');
  if (el) {
    const plan = el('p-plan').innerHTML;
    if (!plan.includes('rather than adding to it')) fail('the Plan tab must say out loud that the plan is draining his money');
  }
}

// ---- "Start from what I hold": the template he asked for, so he can see how it looks before he
//      builds anything by hand ----
{
  const tmpl = planTemplate(accounts, subs, NOW);
  // One piece per live coupon, one per live liability's instalment, the flat itself plus its rent,
  // and subscriptions collapsed to one line per currency — nothing invented, nothing repeated.
  const byLabel = (l) => tmpl.find((e) => e.label === l);
  if (!byLabel('Cairo CD interest')) fail('template: a live certificate should hand back its coupon');
  if (!byLabel('Soon CD interest')) fail('template: every live certificate, not just one');
  if (byLabel('Old CD interest')) fail('template: a matured certificate pays nothing and must not appear');
  if (!byLabel('Loan 1 payment') || !byLabel('Loan 2 payment') || !byLabel('loan eur 1 payment')) {
    fail('template: every live loan needs its instalment as an outgoing piece');
  }
  if (byLabel('Loan 1 payment').kind !== 'spending') fail('template: a loan instalment is money leaving, never income');
  if (byLabel('Cairo CD interest').kind !== 'income') fail('template: a coupon is money arriving');
  if (!byLabel('Cairo flat rent')) fail('template: the flat\'s rent is its own piece, named as rent, not interest');
  if (!byLabel('Cairo flat')) fail('template: the flat itself belongs in the plan as what it is worth');
  if (byLabel('Cairo flat').kind !== 'asset') fail('template: the flat is an asset piece, not income or spending');
  const subLines = tmpl.filter((e) => e.label === 'subscriptions');
  if (subLines.length !== 3) fail(`template: subscriptions collapse to one line per currency (EUR, EGP, USD), got ${subLines.length}`);
  if (new Set(subLines.map((e) => e.currency)).size !== 3) fail('template: each subscription line keeps its own currency');
  // Every piece carries the currency it is actually in — the rule the whole plan tab exists to
  // protect. loan eur 1 pays in euro, Loan 1 in pounds; mixing them up is the 18,000-EGP bug again.
  if (byLabel('loan eur 1 payment').currency !== 'EUR') fail('template: a euro loan\'s instalment stays in euro');
  if (byLabel('Loan 1 payment').currency !== 'EGP') fail('template: an Egyptian loan\'s instalment stays in EGP');
  // No two pieces share an id, and every piece the fixtures produce is one he could recognise.
  if (new Set(tmpl.map((e) => e.id)).size !== tmpl.length) fail('template: two pieces ended up with the same id');
  // 2 live coupons (Old CD is matured and excluded) + the flat's rent + the flat itself as an
  // asset + 3 loan instalments + 3 subscription lines, one per currency.
  if (tmpl.length !== 10) fail(`template: expected 10 pieces from these fixtures, got ${tmpl.length}`);

  // Plugged into the plan, it draws like any other set of pieces — this is the point of it.
  const S = buildState({ base: 'EUR', table: T, accounts, spanFlows, subs, goal, basis, now: NOW,
    events: { years: 10, useMeasured: false, list: tmpl } });
  const el = render(S, 'the template, plugged in');
  if (el) {
    must(el, 'p-plan', ['Your plan', 'Cairo CD interest', 'Loan 1 payment', 'Cairo flat rent', 'subscriptions'], 'the template, plugged in');
  }
  // A loan instalment outweighs its own certificate's coupon — cash flow that is honestly negative
  // must read as negative, not be quietly netted away by rounding.
  if (S.forecast.mid.rows[0].monthlyContribution >= 0) {
    fail('template: with real instalments outweighing real coupons, year one has to show money going out');
  }
  // Once he has a piece for a holding — from the template, same as if he typed it — the automatic
  // coupon stands down. Counting Cairo CD's interest twice would be the exact bug that started this.
  const tmplY1 = S.forecast.mid.rows[0].breakdown;
  const cairoLines = tmplY1.pieces.filter((p) => p.label === 'Cairo CD interest');
  if (cairoLines.length !== 1) fail(`template: Cairo CD interest must appear exactly once in a year's breakdown, got ${cairoLines.length}`);
  if (cairoLines[0].auto) fail('template: a piece he has (even one generated for him) is not the automatic one');
}

// ---- Nothing entered at all: the first thing he ever sees ----
{
  const S = buildState({ base: 'EUR', table: T, accounts: [], spanFlows: [], subs: [], basis: {}, goal: null, events: { years: 10, list: [] }, now: NOW });
  const el = render(S, 'a brand new Pocket');
  if (el) {
    must(el, 'p-month', ['Nothing recorded in'], 'a brand new Pocket');
    must(el, 'p-worth', ['Nothing yet. Tap Add.'], 'a brand new Pocket');
    must(el, 'p-goal', ['No goal set'], 'a brand new Pocket');
    must(el, 'p-fx', ['nothing here'], 'a brand new Pocket');
    must(el, 'p-subs', ['Nothing yet'], 'a brand new Pocket');
  }
}

if (!process.exitCode) console.log('pocket-render: all five states drew, every expected element present');
