import { toBase } from '../fx.js';
import { addMonths, forecast } from './money.js';
import { loanMonthly } from './funding.js';

// A comparison is a projection from the same saved inputs as Goal. It never writes a
// holding, creates a plan event, or books a payment in the household's ledger.
export function depositOptions({ accounts = [], events = [], now = Date.now() }) {
  const date = new Date(now);
  const today = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const withinModel = Date.UTC(date.getUTCFullYear() + 60, 0, 1);
  const holdings = accounts.filter(a => a.kind === 'deposit').map(a => ({
    id: a.id, label: a.label || 'Deposit', currency: a.currency, principal: a.value,
    maturityAt: a.endsAt, ratePct: a.ratePct, source: 'holding',
  }));
  const planned = events.filter(e => e.kind === 'lump' && e.ratePct != null && !e.holdingId).map(e => ({
    id: `plan:${e.id}`, label: e.label || 'Planned deposit', currency: e.currency, principal: e.amount,
    maturityAt: e.untilDate, ratePct: e.ratePct, source: 'plan',
  }));
  return [...holdings, ...planned].filter(d => d.principal > 0 && d.maturityAt >= today && d.maturityAt < withinModel)
    .sort((a, b) => a.maturityAt - b.maturityAt || a.label.localeCompare(b.label));
}

function numberInput(value, label, { positive = false, months = false } = {}) {
  if ((typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '') {
    throw new Error(`Enter ${label}.`);
  }
  const result = Number(value);
  if (!Number.isFinite(result) || result < 0 || (positive && result === 0)) {
    throw new Error(`Enter ${positive ? 'a positive' : 'a non-negative'} number for ${label}.`);
  }
  if (months && (!Number.isInteger(result) || result < 1 || result > 600)) {
    throw new Error(`Use 1 to 600 whole months for ${label}.`);
  }
  return result;
}

function apartmentInputs(body, convert, principal) {
  if (!['owned', 'cash', 'financed'].includes(body.funding)) throw new Error('Choose how the apartment is funded.');
  const rent = convert(numberInput(body.monthlyRent, 'monthly rent'));
  const costs = convert(numberInput(body.monthlyCosts ?? 0, 'monthly running costs'));
  const price = body.funding === 'owned' ? 0 : convert(numberInput(body.price, 'the purchase price', { positive: true }));
  let loan = 0, payment = 0, term = 0;
  if (body.funding === 'financed') {
    loan = convert(numberInput(body.loanAmount, 'the loan principal', { positive: true }));
    if (loan > price) throw new Error('The loan principal cannot exceed the purchase price.');
    term = numberInput(body.loanMonths, 'the loan term', { months: true });
    payment = loanMonthly(loan, numberInput(body.loanRatePct, 'the annual loan rate'), term);
    if (!Number.isFinite(payment)) throw new Error('These loan terms do not produce a finite payment.');
  }
  const cashNeeded = price - loan;
  return { rent, costs, cashNeeded, gap: Math.max(0, cashNeeded - principal), payment, term };
}

function cashRelease(id, atDate, amount) {
  // A rate of zero keeps money available in cash even when unallocated investments in the
  // household's existing plan have a non-zero expected market return.
  return { id, label: 'Cash from deposit', kind: 'lump', ratePct: 0, atDate, amount };
}

function income(id, label, atDate, amount, untilDate = null) {
  return { id, label, kind: 'income', atDate, untilDate, amount };
}

function comparisonEvents(inputs, deposit, excludingRent) {
  const common = [];
  const year = new Date(inputs.now).getUTCFullYear();
  const holdingHasCoupon = inputs.events?.some(e => e.kind === 'income' && e.holdingId === deposit.id);
  for (const e of inputs.events || []) {
    if (excludingRent && e.id === excludingRent) {
      // A purchase already committed before maturity cannot simply be erased to fund a new
      // alternative. An existing unfunded/owned rent keeps all income up to the decision.
      if (e.funding && e.funding.mode !== 'owned') {
        if (e.funding.purchaseAt < deposit.maturityAt) {
          throw new Error('This rental has a purchase before the deposit matures. Choose a later purchase or leave the saved rental in your plan.');
        }
      } else {
        const start = e.atDate ?? Date.UTC(year + (e.atYear || 1) - 1, 0, 1);
        if (start <= deposit.maturityAt) {
          const end = e.untilDate ?? (e.untilYear == null ? Infinity : Date.UTC(year + e.untilYear, 0, 0));
          common.push({ ...e, untilDate: Math.min(end, deposit.maturityAt) });
        }
      }
      continue;
    }
    const linkedLump = deposit.source === 'holding' && e.kind === 'lump' && e.holdingId === deposit.id;
    if (linkedLump || (deposit.source === 'plan' && `plan:${e.id}` === deposit.id)) {
      // A rated lump generates its original coupons inside forecast(). Keep those coupons,
      // move its principal only at maturity, and never inject it again at inception.
      if (e.ratePct > 0 && !(linkedLump && holdingHasCoupon)) common.push({ ...e, id: 'scenario-original-coupon',
        kind: 'income', ratePct: null, untilDate: Math.min(e.untilDate ?? Infinity, deposit.maturityAt),
        amount: e.amount * e.ratePct / 1200 });
      continue;
    }
    if (deposit.source === 'holding' && e.kind === 'income' && e.holdingId === deposit.id) {
      // Some old plan templates only specified an end year for a deposit's coupon. Once the
      // maturity day is known the old and renewed coupons must not overlap in that year.
      const yearEnd = e.untilYear == null ? Infinity : Date.UTC(new Date(inputs.now).getUTCFullYear() + e.untilYear, 0, 0);
      common.push({ ...e, untilDate: Math.min(e.untilDate ?? yearEnd, deposit.maturityAt) });
    } else common.push(e);
  }
  return common;
}

function summarize(key, inputs, extraEvents, netMonthlyAfterDecision, paymentMonthly = 0) {
  const firstYear = new Date(inputs.now).getUTCFullYear();
  const end = Date.UTC(firstYear + inputs.years, 0, 1);
  const withinHorizon = extraEvents.filter(e => e.atDate < end);
  const result = forecast({ ...inputs, events: [...inputs.events, ...withinHorizon] });
  const calendar = row => row ? firstYear + row.year - 1 : null;
  const firstHit = result.rows.find(r => r.goalMet);
  return {
    key, firstGoalYear: calendar(firstHit),
    fallBelowYear: calendar(firstHit && result.rows.find(r => r.year > firstHit.year && !r.goalMet)),
    monthlyAtEnd: result.endPassive, liquidAtEnd: result.rows.at(-1).liquidCapital, lowestLiquid: Math.min(...result.rows.map(r => r.liquidCapital)),
    firstShortYear: calendar(result.rows.find(r => r.ranShort)), netMonthlyAfterDecision,
    paymentMonthly, unfundedAtPurchase: 0,
  };
}

/** Compare allocating a single deposit's principal at its stated maturity. Every amount in
 * the form is in that deposit's native currency; every amount in the result is in base.
 * Initial funding is explicit: the selected deposit plus any loan entered for this purchase.
 * Other household balances can still fund recurring shortfalls in the normal forecast. */
export function compareDeposit({ forecastInputs, accounts = [], events = [], table, base = 'EUR', now = Date.now() }, body) {
  if (!body || typeof body !== 'object') throw new Error('Choose a deposit and enter renewal terms.');
  const deposit = depositOptions({ accounts, events, now }).find(d => d.id === body.depositId);
  if (!deposit) throw new Error('Choose a deposit with a current or future maturity date.');
  const convert = value => {
    const converted = toBase(value, deposit.currency, table);
    if (converted == null || !Number.isFinite(converted)) throw new Error(`A valid ${deposit.currency} exchange rate is needed to compare these choices.`);
    return converted;
  };
  if (table?.base !== base) throw new Error(`Exchange rates based in ${base} are needed for this comparison.`);
  const principal = convert(deposit.principal);
  const renewalRate = numberInput(body.renewRatePct, 'the annual renewal rate');
  const months = numberInput(body.termMonths, 'the renewal term', { months: true });
  const coupon = principal * renewalRate / 1200;
  if (!Number.isFinite(coupon)) throw new Error('These renewal terms do not produce a finite coupon.');
  const hasApartment = body.funding != null || body.price != null || body.monthlyRent != null;
  const apartment = hasApartment ? apartmentInputs(body, convert, principal) : null;
  if (body.replaceRentId && (!apartment || !events.some(e => e.id === body.replaceRentId && e.kind === 'income'))) {
    throw new Error('Choose a saved income item to replace in this comparison.');
  }
  const startYear = new Date(now).getUTCFullYear();
  const maturity = deposit.maturityAt;
  const years = Math.min(60, Math.max(15, forecastInputs.years || 0, new Date(maturity).getUTCFullYear() - startYear + 2));
  const inputs = { ...forecastInputs, years, now,
    startBuckets: (forecastInputs.startBuckets || []).filter(b => deposit.source !== 'holding' || b.id !== deposit.id),
    events: comparisonEvents({ ...forecastInputs, now }, deposit, body.replaceRentId),
  };
  // Rental income, renewal income and the first loan instalment start in the following
  // month. The old deposit earns its original coupon through the maturity month.
  const firstPayment = addMonths(maturity, 1);
  const renewalEnds = addMonths(maturity, months);
  const cash = summarize('cash', inputs, [cashRelease('scenario-cash', maturity, principal)], 0);
  const renew = summarize('renew', inputs, [
    income('scenario-interest', 'Renewal interest', firstPayment, coupon, renewalEnds),
    cashRelease('scenario-matured', renewalEnds, principal),
  ], coupon);
  const rows = [cash, renew];
  if (apartment) {
    if (apartment.gap > 0.000001) {
      rows.push({ key: 'apartment', firstGoalYear: null, fallBelowYear: null, monthlyAtEnd: null,
        lowestLiquid: null, liquidAtEnd: null, firstShortYear: null, netMonthlyAfterDecision: null,
        paymentMonthly: apartment.payment, unfundedAtPurchase: apartment.gap });
    } else {
      const rentAfterCosts = apartment.rent - apartment.costs;
      const flows = [cashRelease('scenario-remainder', maturity, Math.max(0, principal - apartment.cashNeeded)),
        income('scenario-rent', 'Rent after running costs', firstPayment, rentAfterCosts)];
      // Subtract repayments from both cash and the spendable rental income shown against the
      // goal, for exactly the financed term. No loan principal is also credited as savings.
      if (apartment.payment > 0) flows.push(income('scenario-instalment', 'Rental loan instalment',
        firstPayment, -apartment.payment, addMonths(maturity, apartment.term)));
      rows.push(summarize('apartment', inputs, flows, rentAfterCosts - apartment.payment, apartment.payment));
    }
  }
  return { currency: base, startYear, endYear: startYear + years - 1, rows };
}
