// Stored amounts are in the rent entry's currency. The forecast passes a converted copy.
const amountFields = ['costs', 'price', 'down', 'payment'];
const modes = ['owned', 'cash', 'financed'];
const number = v => typeof v === 'number' || typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
const validMoney = v => Number.isFinite(v) && v >= 0;

export function cleanFunding(raw) {
  if (raw == null) return null;
  if (!modes.includes(raw.mode)) throw new Error('Choose how the apartment is funded.');
  const costs = number(raw.costs ?? 0);
  if (!validMoney(costs)) throw new Error('Enter non-negative monthly operating costs.');
  const f = { mode: raw.mode, costs };
  if (f.mode === 'owned') return f;
  const price = number(raw.price);
  const purchaseAt = typeof raw.purchaseAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.purchaseAt)
    ? Date.parse(raw.purchaseAt + 'T00:00:00Z') : number(raw.purchaseAt);
  if (!validMoney(price) || price === 0 || !Number.isFinite(purchaseAt) || !Number.isFinite(new Date(purchaseAt).getTime())) throw new Error('A planned purchase needs a positive price and a purchase date.');
  Object.assign(f, { price, purchaseAt });
  if (f.mode === 'cash') return f;
  const down = number(raw.down), termMonths = number(raw.termMonths);
  if (!validMoney(down) || down >= price) throw new Error('Enter a down payment from zero up to the purchase price.');
  if (!Number.isInteger(termMonths) || termMonths < 1 || termMonths > 600) throw new Error('Enter a loan term from 1 to 600 months.');
  Object.assign(f, { down, termMonths });
  if (raw.payment != null && raw.payment !== '') {
    const payment = number(raw.payment);
    if (!validMoney(payment) || payment * termMonths + 0.000001 < price - down) throw new Error('The monthly payments over the term must cover the amount borrowed.');
    f.payment = payment;
  } else {
    const apr = number(raw.apr);
    if (!Number.isFinite(apr) || apr < 0 || apr > 100) throw new Error('Enter the annual loan rate (0–100%) or a contractual monthly payment.');
    f.apr = apr;
  }
  return f;
}

export function convertFunding(funding, convert) {
  if (!funding) return null;
  const f = { ...funding };
  for (const k of amountFields) if (f[k] != null) f[k] = convert(f[k]);
  return f;
}

export function loanMonthly(principal, annualRatePct, termMonths) {
  const r = annualRatePct / 1200;
  return r === 0 ? principal / termMonths : principal * r / -Math.expm1(-termMonths * Math.log1p(r));
}

const monthStart = (at, offset = 0) => { const d = new Date(at); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1); };
const monthNumber = at => { const d = new Date(at); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };
const yearOf = (at, now) => new Date(at).getUTCFullYear() - new Date(now).getUTCFullYear() + 1;

// Purchases are settled in date order against the same forecast's liquid funds. Income from
// the purchase month cannot finance the purchase, and a second purchase cannot spend the first one's cash.
export function forecastRentals(opts, run, impliedRate) {
  const now = opts.now ?? Date.now();
  const today = new Date(now);
  const year = today.getUTCFullYear();
  const startOfToday = Date.UTC(year, today.getUTCMonth(), today.getUTCDate());
  const planned = [], events = [], purchases = [], checks = [];
  for (const e of opts.events || []) {
    if (e.kind !== 'income' || !e.funding) { events.push(e); continue; }
    if (e.funding.mode === 'owned') { events.push({ ...e, amount: e.amount - e.funding.costs, funding: null }); continue; }
    planned.push(e);
  }
  planned.sort((a, b) => a.funding.purchaseAt - b.funding.purchaseAt);
  const horizon = Math.min(60, Math.max(1, Number(opts.years) || 10));
  for (const e of planned) {
    const f = e.funding, buy = f.purchaseAt, purchaseYear = Math.max(1, yearOf(buy, now));
    if (purchaseYear > horizon) continue;
    if (buy < startOfToday) {
      checks.push({ id: e.id, label: e.label, year: 1, status: 'confirm-purchase' });
      continue;
    }
    const outlay = f.mode === 'cash' ? f.price : f.down;
    const before = run({ ...opts, now, events, purchases, years: purchaseYear, cutoff: buy });
    const available = Math.max(0, before.rows.at(-1).liquidCapital);
    if (available + 0.000001 < outlay) {
      checks.push({ id: e.id, label: e.label, year: purchaseYear, status: 'shortfall', gap: outlay - available });
      continue;
    }
    checks.push({ id: e.id, label: e.label, year: purchaseYear, status: 'funded' });
    const principal = f.mode === 'financed' ? f.price - f.down : 0;
    const payment = principal ? f.payment ?? loanMonthly(principal, f.apr, f.termMonths) : 0;
    const rate = principal && f.payment != null ? (impliedRate({ principal, payment, payments: f.termMonths, periodsPerYear: 12 })?.perPeriodPct ?? 0) / 100 : (f.apr ?? 0) / 1200;
    purchases.push({ at: buy, year: purchaseYear, outlay, label: e.label, price: f.price, principal, payment, rate, term: f.termMonths ?? 0 });
    // Operating costs and financing continue through a vacancy. The first instalment is next month.
    const from = e.atDate ?? Date.UTC(year + Number(e.atYear || 1) - 1, 0, 1);
    const rentStart = Math.max(buy, from);
    if (e.untilDate == null || e.untilDate >= rentStart) events.push({ ...e, atDate: rentStart, funding: null });
    if (f.costs > 0) events.push({ kind: 'income', amount: -f.costs, atDate: buy, label: `${e.label} · operating costs`, auto: true });
    if (payment > 0) events.push({ kind: 'income', amount: -payment, atDate: monthStart(buy, 1), untilDate: monthStart(buy, f.termMonths + 1) - 1, label: `${e.label} · loan repayments`, auto: true });
  }
  const model = run({ ...opts, now, events, purchases });
  model.fundingChecks = checks;
  for (const row of model.rows) {
    const date = Date.UTC(year + row.year - 1, 11, 31);
    const missing = checks.filter(c => c.year === row.year && c.status === 'shortfall');
    if (missing.length) row.ranShort = true;
    for (const p of purchases.filter(p => p.year <= row.year)) {
      const paid = Math.min(p.term, Math.max(0, monthNumber(date) - monthNumber(p.at)));
      const remaining = p.term - paid;
      const mortgage = remaining === 0 ? 0 : p.rate ? p.payment * -Math.expm1(-remaining * Math.log1p(p.rate)) / p.rate : p.payment * remaining;
      const equity = p.price - mortgage;
      row.capital += equity;
      row.breakdown.buckets.push({ label: `${p.label} · equity`, capital: equity, ratePct: 0, monthly: 0, held: false, asset: true, untilYear: null });
      if (p.year === row.year) row.breakdown.pieces.push({ label: `${p.label} · purchase cash`, kind: 'lump', once: -p.outlay, auto: false });
    }
  }
  model.endCapital = model.rows.at(-1).capital;
  return model;
}
