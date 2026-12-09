import { forecast } from './money.js';

// A display preference such as a five-year chart must not truncate the answer to “when?”.
const MIN_OUTLOOK_YEARS = 15;

export function goalSummary({ goal, base, accounts, now, table, missingCurrencies = [], confirmed,
  contracted, forecastInputs, displayed, rentsToReview = [] }) {
  const currency = goal?.currency || base;
  const targetMonthly = Number(goal?.monthly) || null;
  const next = accounts.filter((a) => a.kind === 'deposit' && a.value > 0 && a.endsAt > now
    && (!a.startsAt || a.startsAt <= now)).sort((a, b) => a.endsAt - b.endsAt)[0];
  const status = !targetMonthly ? 'no-goal' : !table ? 'rates-unavailable'
    : missingCurrencies.length ? 'incomplete-rates' : 'ready';
  const result = {
    status, currency, targetMonthly, confirmedMonthly: null, contractedMonthly: null,
    firstYear: null, firstMonthly: null, dropYear: null, dropMonthly: null,
    lostIncomeSources: [], lostDepositIds: [], rentsToReview, throughYear: null, shortfallYears: [], missingCurrencies,
    nextMaturity: next ? { id: next.id, label: next.label || next.kind, at: next.endsAt,
      principal: next.value, currency: next.currency } : null,
    ratesAt: table?.at || null, assumptions: null,
  };
  if (status !== 'ready') return result;

  const firstCalendarYear = new Date(now).getUTCFullYear();
  const yearOf = (row) => firstCalendarYear + row.year - 1;
  const inGoalCurrency = (value) => value * (currency === base ? 1 : table.rates[currency]);
  const run = displayed.rows.length >= MIN_OUTLOOK_YEARS ? displayed
    : forecast({ ...forecastInputs, years: MIN_OUTLOOK_YEARS });
  const hit = run.rows.find((row) => row.goalMet);
  const drop = hit && run.rows.find((row) => row.year > hit.year && !row.goalMet);
  const ending = drop ? endingIncome(run.rows[drop.year - 2], forecastInputs.events, firstCalendarYear, accounts) : [];
  return {
    ...result, confirmedMonthly: inGoalCurrency(confirmed), contractedMonthly: inGoalCurrency(contracted),
    firstYear: hit ? yearOf(hit) : null, firstMonthly: hit ? inGoalCurrency(hit.passiveMonthly) : null,
    dropYear: drop ? yearOf(drop) : null, dropMonthly: drop ? inGoalCurrency(drop.passiveMonthly) : null,
    lostIncomeSources: [...new Set(ending.map((item) => item.label))],
    lostDepositIds: [...new Set(ending.map((item) => item.depositId).filter(Boolean))],
    throughYear: yearOf(run.rows.at(-1)), shortfallYears: run.rows.filter((row) => row.ranShort).map(yearOf),
    assumptions: run.assumes,
  };
}

// Only attribute a loss to an income stream that appears in the preceding year's actual
// breakdown and whose stated end removes it from the next year-end income rate. A lower
// capital yield alone should never be explained as an expiring lease or certificate.
function endingIncome(previous, events, startYear, accounts) {
  const previousYear = startYear + previous.year - 1;
  const earnedBefore = new Set(previous.breakdown.pieces.filter((p) => p.kind === 'income' && p.monthly > 0).map((p) => p.label));
  const ending = [];
  for (const e of events) {
    if (!e.untilYear || !(e.kind === 'income' || (e.kind === 'lump' && e.ratePct > 0))) continue;
    const end = e.untilDate && new Date(e.untilDate);
    // A stream still in force in December appears in that year-end rate. When it ends earlier,
    // the previous December was the last year-end at which its income still counted.
    const lastPayingYear = end ? end.getUTCFullYear() - (end.getUTCMonth() < 11 ? 1 : 0)
      : startYear + e.untilYear - 1;
    const label = e.kind === 'lump' ? `${e.label || 'deposit'} interest` : (e.label || 'income');
    if (lastPayingYear !== previousYear || !earnedBefore.has(label)) continue;
    const depositId = e.kind === 'lump' ? (e.holdingId || `plan:${e.id}`)
      : accounts.find((a) => a.id === e.holdingId && a.kind === 'deposit')?.id;
    ending.push({ label, depositId });
  }
  return ending;
}
