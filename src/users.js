import { col, rawCol, USER_COLLECTIONS } from './db.js';
import { config } from './config.js';
import { encrypt, decrypt, isEncryptionReady, maskKey } from './crypto.js';

// The tenant model. Today the bot serves one person; this makes "who is this?" an explicit,
// answerable question everywhere, which is the whole foundation of multi-tenant. Nothing
// here changes single-user behaviour: the owner is always allowed, and while MULTI_TENANT
// is off, everyone else is simply recorded as pending and ignored.

// Price tiers (€/month). 'trial' = the free first stretch, no key needed.
export const TIERS = {
  trial: { label: 'Trial', price: 0, byok: false, deep: false },
  supporter: { label: 'Supporter', price: 3, byok: true, deep: false }, // brings their own key
  standard: { label: 'Standard', price: 6, byok: false, deep: false }, // we cover a fast model
  deep: { label: 'Deep', price: 9, byok: false, deep: true }, // we cover the strongest model
};

const TRIAL_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;

function isOwner(chatId) {
  return !!config.telegramChatId && String(chatId) === String(config.telegramChatId);
}

// ---------- who may sign in (the email allowlist) ----------
// Two sources so the owner is never locked out and never has to redeploy: addresses baked
// into the environment, plus ones added from /admin at runtime.
// Who may SIGN IN. By default: anyone — the app is public, and being able to use it has
// nothing to do with being able to administer it (that's `role: owner`, checked separately).
// INVITE_ONLY=true turns this into a closed beta, and only then does the list apply.
export async function isEmailAllowed(email) {
  const e = String(email || '').toLowerCase().trim();
  if (!e) return false;
  if (!config.inviteOnly) return true; // open to everyone
  if (e === config.ownerEmail) return true;
  if (config.allowedEmails.includes(e)) return true;
  return !!(await col('invites').findOne({ _id: e }));
}

export async function inviteEmail(email, by = 'owner') {
  const e = String(email || '').toLowerCase().trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new Error('not an email address');
  await col('invites').updateOne({ _id: e }, { $setOnInsert: { _id: e, addedAt: new Date(), addedBy: by } }, { upsert: true });
  return e;
}

export async function revokeEmail(email) {
  const e = String(email || '').toLowerCase().trim();
  await col('invites').deleteOne({ _id: e });
  // Also lock out any account already created with that address.
  await col('users').updateMany({ 'google.email': e, role: { $ne: 'owner' } }, { $set: { status: 'blocked' } });
}

export async function listInvites() {
  return col('invites').find().sort({ addedAt: -1 }).toArray();
}

// Find the account for a Google identity: an existing link, then the owner (by their
// address), then a fresh reader.
export async function resolveGoogleUser({ sub, name, email }) {
  const e = String(email || '').toLowerCase();
  const linked = await col('users').findOne({ 'google.sub': String(sub) });
  if (linked) return linked;

  if (e && e === config.ownerEmail) {
    // The owner signing in with Google — attach the identity to their real account so all
    // their history stays in one place instead of starting a second, empty one.
    const owner =
      (await col('users').findOne({ role: 'owner' })) ||
      (config.telegramChatId ? await col('users').findOne({ _id: String(config.telegramChatId) }) : null);
    if (owner) {
      await col('users').updateOne({ _id: owner._id }, { $set: { google: { sub: String(sub), email: e }, googleLinkedAt: new Date() } });
      return { ...owner, google: { sub: String(sub), email: e } };
    }
  }
  return ensureGoogleUser({ sub, name, email: e });
}

// A reader who signed in with Google. They have no Telegram chat, so the bot cannot
// message them — the library, exams and sharing all work, but the mentor conversation and
// reminders need Telegram linked later. The id is namespaced so it can never collide with
// a Telegram chat id.
export async function ensureGoogleUser({ sub, name = '', email = '' }) {
  const id = `g:${sub}`;
  const existing = await col('users').findOne({ _id: id });
  if (existing) {
    await col('users').updateOne({ _id: id }, { $set: { lastSeen: new Date() } });
    return existing;
  }
  const doc = {
    _id: id,
    chatId: null, // no Telegram yet — nothing may try to message them
    google: { sub: String(sub), email },
    name,
    displayName: name,
    role: 'member',
    product: 'books',
    // Signing in on a public website IS the acceptance. Anyone who shouldn't be here was
    // already turned away by the allowlist above (closed beta), and the moderator can still
    // block them afterwards.
    status: 'active',
    tier: 'trial',
    trialEndsAt: new Date(Date.now() + TRIAL_DAYS * DAY),
    tz: config.timezone,
    llm: null,
    onboardingStep: 'done', // the web app teaches itself; no chat interview to run
    onboardedAt: new Date(),
    createdAt: new Date(),
    lastSeen: new Date(),
  };
  await col('users').insertOne(doc);
  console.log(`[users] new Google user ${id} (${name || email || 'unknown'})`);
  return doc;
}

// Connect a Telegram chat to an existing account (or the reverse), so a Google reader can
// unlock the mentor without losing their library.
export async function linkTelegram(userId, chatId, name = '') {
  await col('users').updateOne({ _id: String(userId) }, { $set: { chatId: String(chatId), telegramLinkedAt: new Date(), ...(name ? { name } : {}) } });
}

// Get the user, creating the record on first contact. The owner is always active; anyone
// else starts 'pending' and must be approved (allowlist), so the door is shut by default.
export async function ensureUser({ chatId, name = '', username = '' }) {
  const id = String(chatId);
  const existing = await col('users').findOne({ _id: id });
  if (existing) {
    await col('users').updateOne({ _id: id }, { $set: { lastSeen: new Date() } });
    return existing;
  }
  const owner = isOwner(id);
  const doc = {
    _id: id,
    chatId: id,
    name,
    username,
    role: owner ? 'owner' : 'member',
    // What this person's bot IS. New people get the focused book product; the full life OS
    // stays in the code, just hidden. The owner keeps everything.
    product: owner ? 'full' : 'books',
    // Auto-accept when the doors are open: nobody waits, but a newcomer starts at trust
    // level 0 with a small daily allowance (see the trust ladder below).
    status: owner || (config.multiTenant && config.autoAccept) ? 'active' : 'pending',
    tier: owner ? 'owner' : 'trial',
    trialEndsAt: owner ? null : new Date(Date.now() + TRIAL_DAYS * DAY),
    tz: config.timezone,
    llm: null, // { provider, keyEnc } once they bring their own
    createdAt: new Date(),
    lastSeen: new Date(),
  };
  await col('users').insertOne(doc);
  if (!owner) console.log(`[users] new pending user ${id} (${name || username || 'unknown'})`);
  return doc;
}

// ---- What is this person entitled to? ----
//
// Everything beyond the book product — the dashboard, the study deck, the body map, the
// routine, the whole System of XP and ranks and quests — is the owner's for now, and may one
// day be something people pay for.
//
// The lazy way to write that is `user.role === 'owner'` at each of the twenty places it
// matters. Do that and the day it becomes a subscription is the day twenty separate checks
// have to be found and changed, and the one that gets missed is a paying customer staring at
// a locked door, or a stranger reading somebody else's body map.
//
// So the question every caller asks is "is this person entitled to X", never "is this
// person Гриша". Today the answer happens to be the owner. When it becomes a subscription
// the answer changes HERE, in one function, and every gate in the app follows.
//
// This is the same lesson as the book recommendations, which asked the model about "his
// mission (Collections × AI)" for every tenant because owner-ness had been baked into a
// place nobody thought of as a gate.
// MODULES. Kept is the books module and nothing else. Add hydration one day and the mentor
// gains hydration — and only then, and only for whoever has it.
//
// This is not just which menu items appear. It decides WHAT THE MENTOR IS TOLD. A reader
// installed an app to keep book thoughts; a mentor that mentions their water, their sleep or
// their rank is a different product talking, and it reads as a bug even when it is accurate.
//
// Each module owns the kinds of log it may see. The mentor's context is filtered through
// this before it is built, so a module that is off is not merely unmentioned — its data
// never reaches the prompt. "Stay in your lane" is a request; leaving it out is a guarantee,
// which is the same lesson as safeName.
export const MODULES = ['books', 'system', 'english', 'body', 'routine'];

export const MODULE_LOGS = {
  books: ['book', 'exam', 'essay', 'note', 'study', 'reflect'],
  system: ['water', 'sleep', 'move', 'meal', 'mood', 'social', 'restraint', 'work', 'skill'],
  english: ['english'],
  body: ['move'],
  routine: [],
};

/** Which kinds of log this person's mentor is allowed to see. */
export function visibleLogTypes(user) {
  const on = MODULES.filter((m) => can(user, m));
  return [...new Set(on.flatMap((m) => MODULE_LOGS[m] || []))];
}

export function can(user, capability) {
  if (capability === 'mentor') return user?.role === 'owner' && isAllowed(user);
  // Books is the product itself: anyone allowed in has it, and it is never sold separately.
  if (capability === 'books') return !!user && isAllowed(user);
  if (!user || !MODULES.includes(capability)) return false;
  if (!isAllowed(user)) return false;
  // The owner has everything, always — including whatever gets added tomorrow.
  if (user.role === 'owner') return true;
  // The shape a subscription will arrive in. Nothing sets this yet, and that is deliberate:
  // the plumbing is here so switching it on is a decision, not a rewrite.
  const granted = Array.isArray(user.capabilities) ? user.capabilities : [];
  if (granted.includes(capability)) return true;
  const sub = user.subscription;
  const live = sub?.status === 'active' && (!sub.until || new Date(sub.until) > new Date());
  return live && Array.isArray(sub.capabilities) && sub.capabilities.includes(capability);
}

// May this user use the product right now?
// MULTI_TENANT is a leftover from when this was one person's Telegram bot: it decides
// whether the BOT answers anyone but the owner. The website is public by definition, so a
// reader who just signed in with Google must not be refused by a switch about Telegram —
// that's an invisible second door, and the first one already turned someone away once.
// INVITE_ONLY is the single switch that closes the website.
export function isAllowed(user) {
  if (!user) return false;
  if (user.role === 'owner') return true;
  if (user.status !== 'active') return false; // blocked or awaiting approval
  return String(user._id).startsWith('g:') || config.multiTenant;
}

// ---------- making a fix reach the people already here ----------
// A user document freezes whatever the rules were on the day it was created. Change a
// default in code and everyone who signed up before it keeps the old one — the fix ships,
// and the people it was written for never receive it. This runs on every boot, is
// idempotent, and only ever moves an account toward what the CURRENT rules say.
// It must never override a deliberate decision: 'blocked' is the moderator's, not ours.
export async function reconcileAccounts() {
  const changed = {};

  // Signed up on the website back when it was gated. Signing in on a public site IS the
  // acceptance now, so nobody should still be sitting in a waiting room that's been
  // demolished.
  const opened = await col('users').updateMany(
    { _id: { $regex: '^g:' }, status: 'pending' },
    { $set: { status: 'active', openedAt: new Date() } }
  );
  if (opened.modifiedCount) changed.webAccountsOpened = opened.modifiedCount;

  // `product` decides which mentor they meet. A member without it falls through to the
  // OWNER's prompt — his mission, his shop, his life — which is the worst version of the
  // multi-tenant bug we keep having to kill. Default anyone who predates the field.
  const scoped = await col('users').updateMany(
    { role: { $ne: 'owner' }, product: { $exists: false } },
    { $set: { product: 'books' } }
  );
  if (scoped.modifiedCount) changed.productDefaulted = scoped.modifiedCount;

  return changed;
}

export async function approve(chatId, tier = 'trial') {
  await col('users').updateOne({ _id: String(chatId) }, { $set: { status: 'active', tier, approvedAt: new Date() } });
}

export async function block(chatId) {
  await col('users').updateOne({ _id: String(chatId) }, { $set: { status: 'blocked' } });
}

export async function setTier(chatId, tier) {
  if (!TIERS[tier] && tier !== 'owner') throw new Error(`unknown tier: ${tier}`);
  await col('users').updateOne({ _id: String(chatId) }, { $set: { tier, tierSince: new Date() } });
}

export async function listUsers() {
  return col('users').find().sort({ createdAt: 1 }).toArray();
}

// Paginated queries — the admin surface has to stay usable whether there are 3 people
// waiting or 3,000, so we never load the whole table to show one screen.
export async function countByStatus() {
  // Counted in the database, not by loading every user into memory.
  const [active, pending, blocked] = await Promise.all([
    col('users').countDocuments({ status: 'active' }),
    col('users').countDocuments({ status: 'pending' }),
    col('users').countDocuments({ status: 'blocked' }),
  ]);
  return { active, pending, blocked };
}

export async function listByStatus(status, { skip = 0, limit = 5 } = {}) {
  const [rows, total] = await Promise.all([
    col('users').find({ status }).sort({ createdAt: 1 }).skip(skip).limit(limit).toArray(),
    col('users').countDocuments({ status }),
  ]);
  return { rows, total };
}

// ---------- their own AI key (BYOK) ----------

// Stored encrypted; the plaintext exists only in memory for the duration of a call.
export async function setUserKey(chatId, provider, plainKey) {
  if (!isEncryptionReady()) throw new Error('ENCRYPTION_KEY not set on the server');
  if (!['anthropic', 'gemini'].includes(provider)) throw new Error('unknown provider');
  await col('users').updateOne(
    { _id: String(chatId) },
    { $set: { llm: { provider, keyEnc: encrypt(plainKey), hint: maskKey(plainKey), setAt: new Date() } } }
  );
}

export async function clearUserKey(chatId) {
  await col('users').updateOne({ _id: String(chatId) }, { $set: { llm: null } });
}

// Which provider/key should serve this user's calls? Returns null to mean "use the
// server's own configured provider" (owner, trial, and the paid done-for-you tiers).
export function llmFor(user) {
  if (!user?.llm?.keyEnc) return null;
  try {
    return { provider: user.llm.provider, apiKey: decrypt(user.llm.keyEnc) };
  } catch (e) {
    console.error(`[users] could not decrypt key for ${user._id}: ${e.message}`);
    return null;
  }
}

export function trialExpired(user) {
  return !!(user?.tier === 'trial' && user.trialEndsAt && Date.now() > new Date(user.trialEndsAt).getTime());
}

// ---------- timezone & scheduling ----------

export function validTimezone(tz) {
  if (typeof tz !== 'string' || !tz) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export async function setTimezone(chatId, tz) {
  if (!validTimezone(tz)) throw new Error('unknown timezone');
  await col('users').updateOne({ _id: String(chatId) }, { $set: { tz } });
}

// Their local calendar date and time — the basis for firing check-ins in their own morning.
export function localNow(tz, at = new Date()) {
  const zone = validTimezone(tz) ? tz : config.timezone;
  const date = at.toLocaleDateString('en-CA', { timeZone: zone });
  const [hour, minute] = at
    .toLocaleTimeString('en-GB', { timeZone: zone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' })
    .split(':')
    .map(Number);
  const day = at.toLocaleDateString('en-US', { timeZone: zone, weekday: 'short' });
  return { date, hour, minute, dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(day) };
}

export function localClock(tz, at = new Date()) {
  const zone = validTimezone(tz) ? tz : config.timezone;
  return {
    ...localNow(zone, at),
    at,
    dateLabel: at.toLocaleDateString('en-IE', { timeZone: zone, dateStyle: 'full' }),
    localTimestamp: at.toLocaleString('en-IE', { timeZone: zone }),
  };
}

// Has this agent already run for this user on their local day? (Prevents the minute-tick
// scheduler from firing the same check-in repeatedly.)
export function alreadyRan(user, agentId, localDate) {
  return user?.lastRuns?.[agentId] === localDate;
}

export async function recordRun(chatId, agentId, localDate) {
  const marker = `lastRuns.${agentId}`;
  const result = await col('users').updateOne(
    { _id: String(chatId), [marker]: { $ne: localDate } },
    { $set: { [marker]: localDate } }
  );
  return result.matchedCount === 1;
}

// ---------- onboarding ----------

export async function setProduct(chatId, product) {
  if (!['books', 'full'].includes(product)) throw new Error('unknown product');
  await col('users').updateOne({ _id: String(chatId) }, { $set: { product } });
}

// Onboarding walks a tiny state machine — ask their name, ask their language, then show
// them exactly what to do. A stranger should never be left wondering.
export async function setOnboardingStep(chatId, step) {
  await col('users').updateOne({ _id: String(chatId) }, { $set: { onboardingStep: step } });
}

export async function setDisplayName(chatId, displayName) {
  await col('users').updateOne({ _id: String(chatId) }, { $set: { displayName: String(displayName).slice(0, 40) } });
}

export async function setLanguage(chatId, language) {
  await col('users').updateOne({ _id: String(chatId) }, { $set: { language } });
}

export async function markOnboarded(chatId) {
  await col('users').updateOne({ _id: String(chatId) }, { $set: { onboardedAt: new Date() } });
}

// Tell a pending person once that they're on the list — then stay quiet (no spam surface).
export async function markNotified(chatId) {
  await col('users').updateOne({ _id: String(chatId) }, { $set: { notifiedPending: true } });
}

// ---------- their data: take it or delete it ----------

export async function exportUserData(userId) {
  const out = { exportedAt: new Date().toISOString(), userId, collections: {} };
  const account = await rawCol('users').findOne({ _id: String(userId) });
  if (account) {
    const { llm, ...safe } = account; // never export the stored key, even encrypted
    out.account = { ...safe, llmConfigured: !!llm };
  }
  for (const name of USER_COLLECTIONS) {
    const rows = await rawCol(name).find({ userId: String(userId) }).toArray();
    if (rows.length) out.collections[name] = rows;
  }
  return out;
}

export async function deleteUserData(userId, { keepAccount = false } = {}) {
  const removed = {};
  for (const name of USER_COLLECTIONS) {
    const r = await rawCol(name).deleteMany({ userId: String(userId) });
    if (r.deletedCount) removed[name] = r.deletedCount;
  }
  await rawCol('meta').deleteOne({ _id: `book_recs:${userId}` });
  if (!keepAccount) await rawCol('users').deleteOne({ _id: String(userId) });
  return removed;
}

// ---------- the trust ladder ----------
// A door you either pass or don't is the wrong shape: it makes everyone wait, and still
// hands a stranger full power the moment they're let in. A ladder lets everyone in
// instantly on a small allowance, and lifts it as they prove they're a real reader.
//
//   0  brand new        — works immediately, small daily allowance, no photos
//   1  came back / did an exam — normal allowance, photos on
//   2  paying or brought their own key — generous (their key = their cost)
const DAILY_CAP = { 0: 20, 1: 60, 2: 400 };

export function trustLevel(user) {
  if (!user) return 0;
  if (user.role === 'owner') return 2;
  if (user.llm?.keyEnc) return 2; // their own key — abuse costs them, not us
  if (['supporter', 'standard', 'deep'].includes(user.tier)) return 2;
  if (user.examsTaken > 0 || (user.activeDays || 0) >= 2) return 1;
  return 0;
}

export function dailyCap(user) {
  return DAILY_CAP[trustLevel(user)] ?? DAILY_CAP[0];
}

// Exams get their own daily allowance, deliberately separate from messages.
// They are by far the most expensive thing here — generating AND grading both run on the
// deep model — and until now they were the ONE endpoint with no metering at all: any
// signed-in stranger could loop them and spend the owner's API budget without limit. A
// separate counter means a real reader (who takes one exam per finished book) never feels
// it, while a script is capped within a minute.
const EXAM_CAP = { 0: 3, 1: 10, 2: 40 };

// One definition of "a counter that resets at their local midnight", used by both
// allowances. Written twice, it's two places for the reset rule to drift apart — and a
// day-boundary rule that quietly drifted is exactly what once left a streak frozen at 14
// through a dead week.
function readDailyCounter(user, field) {
  const today = localNow(user.tz).date;
  return { today, used: user[field]?.date === today ? user[field].count || 0 : 0 };
}

export async function consumeExam(user) {
  const { today, used } = readDailyCounter(user, 'examUsage');
  const cap = EXAM_CAP[trustLevel(user)] ?? EXAM_CAP[0];
  if (used >= cap) return { ok: false, used, cap };
  await col('users').updateOne({ _id: user._id }, { $set: { 'examUsage.date': today, 'examUsage.count': used + 1 } });
  return { ok: true, used: used + 1, cap };
}

// Count a message against today's allowance. Also tracks distinct active days, which is
// what promotes someone from "stranger" to "real reader".
export async function consumeQuota(user) {
  const { today, used } = readDailyCounter(user, 'usage');
  const cap = dailyCap(user);
  if (used >= cap) return { ok: false, used, cap, level: trustLevel(user) };

  const patch = { 'usage.date': today, 'usage.count': used + 1 };
  if (user.lastActiveDate !== today) {
    patch.lastActiveDate = today;
    patch.activeDays = (user.activeDays || 0) + 1;
  }
  await col('users').updateOne({ _id: user._id }, { $set: patch });
  return { ok: true, used: used + 1, cap, level: trustLevel(user) };
}

// Who brought them in — so we can see which shared results actually convert.
export async function setReferrer(chatId, shareCode, referrerId) {
  // Only the FIRST link that brought them counts — the filter, not $setOnInsert, is what
  // makes this stick, because the account already exists by the time /start is handled.
  await col('users').updateOne(
    { _id: String(chatId), referredBy: { $exists: false } },
    { $set: { referredBy: { shareCode, referrerId, at: new Date() } } }
  );
}

export async function recordExam(chatId) {
  await col('users').updateOne({ _id: String(chatId) }, { $inc: { examsTaken: 1 } });
}

// ---------- rate limiting ----------
// In-memory sliding window: cheap, per-process, and resets on deploy — which is fine, since
// its job is stopping a runaway loop or a spammer, not long-term accounting.
const hits = new Map();
const WINDOW_MS = 60 * 1000;
const MAX_PER_WINDOW = 20;

export function rateLimit(userId, max = MAX_PER_WINDOW) {
  const now = Date.now();
  const recent = (hits.get(userId) || []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= max) {
    hits.set(userId, recent);
    return false; // over the limit
  }
  recent.push(now);
  hits.set(userId, recent);
  return true;
}
