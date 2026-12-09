import { randomUUID } from 'node:crypto';
import cron from 'node-cron';
import { config } from '../config.js';
import { rawCol } from '../db.js';
import { send } from '../telegram.js';
import * as store from './store.js';
import { scheduledFlows } from './money.js';
import { readGoalOutlook } from './web.js';

const SETTINGS = 'pocket:decision-alerts';
const DAY = 86_400_000;
const dayLabel = ts => new Date(ts).toISOString().slice(0, 10);

export async function alertPreference(action, meta = rawCol('meta')) {
  if (action === 'on') {
    await meta.updateOne({ _id: SETTINGS }, { $set: { enabled: true } }, { upsert: true });
    return 'Decision alerts are on. Pocket checks during the day for maturing deposits, rent awaiting confirmation and changes to your projected goal year. Send /alerts off to stop.';
  }
  if (action === 'off') {
    await meta.updateOne({ _id: SETTINGS }, {
      $set: { enabled: false }, $unset: { lease: '', leaseUntil: '', lastGoal: '', checkedDay: '' },
    });
    return 'Decision alerts are off.';
  }
  if (action) return 'Send /alerts on to receive decision reminders, or /alerts off to stop them.';
  const row = await meta.findOne({ _id: SETTINGS }, { projection: { enabled: 1 } });
  return row?.enabled
    ? 'Decision alerts are on. Send /alerts off to stop them.'
    : 'Decision alerts are off. Send /alerts on for deposit maturities, rent awaiting confirmation and changes to your goal forecast.';
}

function goalStamp(outlook) {
  if (outlook.status !== 'ready') return null;
  const { currency, targetMonthly, firstYear, dropYear } = outlook;
  return { currency, targetMonthly, firstYear, dropYear };
}

export function decisionEvents({ accounts, flows, outlook }, previous, now) {
  const events = [];
  const today = Date.parse(dayLabel(now));
  for (const a of accounts) {
    if (a.kind !== 'deposit' || !(a.value > 0) || a.endsAt == null || a.endsAt < today || a.endsAt >= today + 8 * DAY) continue;
    const date = dayLabel(a.endsAt);
    events.push({ id: `maturity:${a.id}:${date}`, text: `${a.label || 'Deposit'} matures on ${date}. Use /compare to explore the proceeds.` });
  }

  const recorded = new Set(flows.map(f => f.schedId).filter(Boolean));
  const rents = scheduledFlows(accounts.filter(a => a.kind === 'property'), { from: today - 3 * DAY, to: now }, { now, flows, recorded });
  for (const rent of rents) {
    const date = dayLabel(rent.ts);
    events.push({ id: `rent:${rent.schedId}`, text: `${rent.label} rent was due ${date}. If it arrived, confirm it in /open month.` });
  }

  const next = goalStamp(outlook);
  if (next && previous && next.currency === previous.currency && next.targetMonthly === previous.targetMonthly
      && (next.firstYear !== previous.firstYear || next.dropYear !== previous.dropYear)) {
    const message = next.firstYear == null ? `The plan stays below target through ${outlook.throughYear}.`
      : `The plan first reaches the target in ${next.firstYear}${next.dropYear ? ` and drops below again in ${next.dropYear}` : ` and holds it through ${outlook.throughYear}`}.`;
    events.push({
      id: `goal:${previous.checkedOn}:${next.firstYear}:${next.dropYear}`,
      text: `Your projected goal timing changed. ${message} See /goal.`,
    });
  }
  return events;
}

async function loadSnapshot(now) {
  // A manually recorded rent can match a due date within five days either side.
  const [accounts, flows, outlook] = await Promise.all([
    store.accounts(), store.flows({ from: Date.parse(dayLabel(now)) - 8 * DAY, to: now }), readGoalOutlook(),
  ]);
  return { accounts, flows, outlook };
}

/** A lease stops overlapping deployments from sending together. Reserve the event IDs before
 * sending: a lost network reply can mean Telegram already delivered it. Only a definite API
 * rejection releases those IDs for retry. A restart can then safely resume the next check. */
export async function checkAlerts({
  now = Date.now(), meta = rawCol('meta'), load = loadSnapshot,
  deliver = text => send(text, config.telegramChatId),
} = {}) {
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: config.timezone }).format(now);
  const lease = randomUUID();
  const preference = await meta.findOneAndUpdate({
    _id: SETTINGS, enabled: true, checkedDay: { $ne: day },
    $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lte: now } }],
  }, { $set: { lease, leaseUntil: now + 15 * 60_000 } }, { returnDocument: 'after' });
  if (!preference) return;
  const guard = { _id: SETTINGS, enabled: true, lease };
  try {
    const snapshot = await load(now);
    const events = decisionEvents(snapshot, preference.lastGoal, now)
      .filter(event => !preference.sentKeys?.includes(event.id));
    const batch = events.slice(0, 8);
    if (batch.length) {
      const ids = batch.map(event => event.id);
      const reserved = await meta.updateOne(guard, { $push: { sentKeys: { $each: ids, $slice: -512 } } });
      if (!reserved.matchedCount) return;
      const result = await deliver(batch.map(event => event.text).join('\n\n'));
      if (!result?.ok) {
        // send() returns undefined only on a definite non-OK response (or an unconfigured
        // chat, which Pocket rejects at boot). A thrown transport failure stays reserved.
        await meta.updateOne(guard, { $pull: { sentKeys: { $in: ids } } });
        throw new Error('Telegram did not accept the decision reminder');
      }
    }
    // Keep the old comparison until the whole batch is sent, including its goal change.
    // Missing rates get a later check without repeating maturity or rent reminders.
    const goal = goalStamp(snapshot.outlook);
    if (batch.length === events.length && (goal || snapshot.outlook.status === 'no-goal')) {
      await meta.updateOne(guard, { $set: { checkedDay: day, lastGoal: goal && { ...goal, checkedOn: day } } });
    }
  } finally {
    await meta.updateOne(guard, { $unset: { lease: '', leaseUntil: '' } });
  }
}

export function scheduleAlerts() {
  return cron.schedule('0 10-18 * * *', async () => {
    try { await checkAlerts(); } catch (err) { console.error('[pocket] reminders:', err.message); }
  }, { timezone: config.timezone, noOverlap: true });
}
