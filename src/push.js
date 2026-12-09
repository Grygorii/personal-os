import webpush from 'web-push';
import crypto from 'crypto';
import { rawCol } from './db.js';
import { can } from './users.js';
import { config } from './config.js';
import { runAs } from './ctx.js';

let activeKey = null;

/**
 * VAPID is a keypair that proves to a push service the messages really came from this server.
 * Environment first, because that is where a private key belongs. But a key that only exists
 * once somebody remembers to set two Railway variables is a feature that never turns on, so
 * one is generated and kept in the database if none is configured — and logged loudly, so it
 * can be moved into the environment properly.
 */
export async function initPush() {
  let pub = config.vapidPublic;
  let priv = config.vapidPrivate;
  if (!pub || !priv) {
    const keys = webpush.generateVAPIDKeys();
    const saved = await rawCol('meta').findOneAndUpdate(
      { _id: 'vapid' },
      { $setOnInsert: { publicKey: keys.publicKey, privateKey: keys.privateKey, madeAt: new Date() } },
      { upsert: true, returnDocument: 'after' }
    );
    pub = saved.publicKey;
    priv = saved.privateKey;
  }
  // mailto is required by the spec so a push service has somebody to contact about abuse.
  webpush.setVapidDetails(`mailto:${config.ownerEmail || 'hello@readkept.com'}`, pub, priv);
  activeKey = pub;
  return pub;
}

export const publicKey = () => activeKey;

export function deviceId(endpoint) {
  return crypto.createHash('sha256').update(endpoint).digest('hex');
}

function validEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 4096) return false;
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
      ['fcm.googleapis.com', 'push.services.mozilla.com', 'push.apple.com', 'notify.windows.com']
        .some((host) => url.hostname === host || url.hostname.endsWith('.' + host));
  } catch {
    return false;
  }
}

export async function subscribe(userId, sub) {
  const { endpoint, keys } = sub || {};
  if (!validEndpoint(endpoint) || typeof keys?.p256dh !== 'string' || typeof keys?.auth !== 'string' ||
      !/^[\w-]{87}$/.test(keys.p256dh) || !/^[\w-]{22}$/.test(keys.auth)) return 'invalid_device';
  try {
    // An endpoint already assigned to another account cannot be moved by an upsert.
    await rawCol('push_subs').updateOne(
      { _id: deviceId(endpoint), userId },
      { $set: { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, updated: new Date() },
        $setOnInsert: { createdAt: new Date() } },
      { upsert: true }
    );
    return null;
  } catch (err) {
    if (err.code === 11000) return 'device_in_use';
    throw err;
  }
}

function deviceFilter(userId, endpoint) {
  return { _id: deviceId(endpoint), userId };
}

export async function hasDevice(userId, endpoint) {
  return validEndpoint(endpoint) && !!await rawCol('push_subs').findOne(deviceFilter(userId, endpoint));
}

export async function removeDevice(userId, endpoint) {
  if (validEndpoint(endpoint)) await removeDeviceById(userId, deviceId(endpoint));
}

export async function removeDeviceById(userId, id) {
  if (/^[a-f0-9]{64}$/.test(id || '')) await rawCol('push_subs').deleteOne({ _id: id, userId });
}

async function sendTo(userId, payload, endpoint) {
  if (!activeKey || (endpoint !== undefined && !validEndpoint(endpoint))) return 0;
  const filter = endpoint === undefined ? { userId } : deviceFilter(userId, endpoint);
  const subs = await rawCol('push_subs').find(filter).toArray();
  let sent = 0;
  for (const s of subs) {
    if (!validEndpoint(s.endpoint)) continue;
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: s.keys },
        JSON.stringify(payload),
        { TTL: 300, timeout: 8000 }
      );
      sent++;
    } catch (err) {
      if (err?.statusCode === 404 || err?.statusCode === 410) {
        await rawCol('push_subs').deleteOne({ _id: s._id, userId, updated: s.updated });
      } else {
        console.warn('[push] send failed:', err?.statusCode || err?.code || err?.name);
      }
    }
  }
  return sent;
}

/** A thought they kept, chosen at random, with the book it came from. */
async function pickThought(userId) {
  const shelf = await rawCol('books').findOne({ userId });
  const all = [];
  for (const b of shelf?.books || []) {
    for (const n of b.notes || []) {
      const text = String(n.text || '').trim();
      if (text) all.push({ text, page: n.page, title: b.title });
    }
  }
  if (!all.length) return null;
  return all[Math.floor(Math.random() * all.length)];
}

const trim = (s, n) => (s.length > n ? `${s.slice(0, n).replace(/\s+\S*$/, '')}…` : s);

/**
 * Every kind of notification this app can send, in one list. The switches on the settings
 * page are built from this, the scheduler reads the same names, and a kind that is not here
 * cannot be sent — so a switch can never exist for something that never arrives, and a
 * notification can never arrive with no switch to stop it.
 */
export const KINDS = [
  { id: 'mentor', label: 'Mentor check-ins', note: 'Read your scheduled check-ins in readKept.' },
  { id: 'daily', label: 'A thought a day',
    note: 'One line you kept, handed back each morning.', when: '0 9 * * *' },
  { id: 'quiz', label: 'Which book was this?',
    note: 'One of your own thoughts, and you name the book it came from.', when: '0 19 * * 2,4,6' },
  { id: 'idle', label: 'A book gone quiet',
    note: "When a book you started hasn't had a thought in a fortnight.", when: '0 11 * * 0' },
];

/** Default ON. Off only when they have actually said so. */
export const wants = (user, kind) => kind === 'mentor'
  ? can(user, 'mentor') && user.notify?.mentor === true
  : user?.notify?.[kind] !== false;

export async function mentorCheckIn(user,checkId) {
  if (!can(user, 'mentor') || !activeKey) return;
  const fresh = await rawCol('users').findOne({ _id: user._id });
  if (!wants(fresh, 'mentor')) return;
  await sendTo(user._id, {
    title: 'readKept Mentor',
    body: 'A new check-in is ready.',
    url: /^[a-f0-9-]{36}$/.test(checkId||'') ? '/app#mentor/'+checkId : '/app#mentor',
    tag: 'mentor-check-in',
  });
}

/**
 * The daily round. Runs per person in their own timezone via the agent runner, so nobody is
 * woken at four in the morning by somebody else's schedule.
 */
export async function dailyThought(user) {
  if (!user?._id) return;
  // Default ON, and off the moment they say so. The check is here rather than at send time
  // so a person who turned it off costs nothing to skip.
  if (!wants(user, 'daily')) return;
  const t = await runAs(user, () => pickThought(user._id));
  if (!t) return;                       // nothing kept yet: say nothing
  await sendTo(user._id, {
    title: t.title ? `From ${trim(t.title, 40)}` : 'Something you kept',
    body: trim(t.text, 160),
    url: '/app',
    tag: 'daily-thought',              // a new one REPLACES yesterday's, never stacks
  });
}

// A test targets the device that asked for it and contains no reading or Mentor data.
export async function sendTest(user, endpoint) {
  return sendTo(user._id, {
    title: 'readKept test notification',
    body: 'Notifications are working on this device.',
    url: can(user, 'mentor') ? '/app#mentor' : '/app',
    tag: 'readkept-test',
  }, endpoint);
}

/** Their own words, and the book withheld. A game rather than a nag. */
export async function quizNudge(user) {
  if (!user?._id || !wants(user, 'quiz')) return;
  const t = await runAs(user, () => pickThought(user._id));
  if (!t) return;
  await sendTo(user._id, {
    title: 'Which book was this?',
    body: trim(t.text, 150),
    url: '/app',
    tag: 'quiz-nudge',
  });
}

/**
 * A book that was started and then went quiet. Said as a fact and not a scolding — nobody
 * needs an app to tell them off, and the last thought is the part worth being reminded of.
 */
export async function idleNudge(user) {
  if (!user?._id || !wants(user, 'idle')) return;
  const shelf = await rawCol('books').findOne({ userId: user._id });
  const cutoff = Date.now() - 14 * 864e5;
  let quietest = null;
  for (const b of shelf?.books || []) {
    if (b.status !== 'reading') continue;
    const notes = (b.notes || []).filter((n) => n.ts);
    if (!notes.length) continue;
    const last = Math.max(...notes.map((n) => new Date(n.ts).getTime()));
    if (last > cutoff) continue;                    // still warm
    if (!quietest || last < quietest.last) quietest = { book: b, last, note: notes.find((n) => new Date(n.ts).getTime() === last) };
  }
  if (!quietest) return;
  const days = Math.round((Date.now() - quietest.last) / 864e5);
  await sendTo(user._id, {
    title: `${trim(quietest.book.title || 'A book', 40)} — quiet for ${days} days`,
    body: quietest.note?.text ? `Last thing you kept: ${trim(quietest.note.text, 120)}` : 'Still on your shelf, waiting.',
    url: '/app',
    tag: 'idle-nudge',
  });
}
