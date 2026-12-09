import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import vm from 'node:vm';
import { MongoClient } from 'mongodb';
import webpush from 'web-push';

process.env.TELEGRAM_BOT_TOKEN = 'local-test-token-for-session-signing-only';
process.env.MONGO_URI = 'mongodb://127.0.0.1:27017';
const { createSession } = await import('../src/auth.js');
const { checkIn } = await import('../src/coach.js');
const { runAs } = await import('../src/ctx.js');
const { localClock } = await import('../src/users.js');
const { connect } = await import('../src/db.js');
const { initPush, mentorCheckIn } = await import('../src/push.js');
const { startServer } = await import('../src/webserver.js');

test('Mentor is owner-only and test pushes go to the requested account device', async (t) => {
  const owner = { _id: 'owner-test', role: 'owner', status: 'active', chatId: 'owner-chat', notify: { mentor: true } };
  const reader = { _id: 'g:reader-test', role: 'member', status: 'active', product: 'books',
    google: { sub: 'reader' }, notify: { mentor: true } };
  const accounts = new Map([[owner._id, owner], [reader._id, reader]]);
  const devices = new Map();
  const conversations = [];
  const telegram = [];
  const localFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (String(url).startsWith('https://api.telegram.org/')) {
      telegram.push(JSON.parse(opts.body));
      return Response.json({ ok: true });
    }
    return localFetch(url, opts);
  });
  const matches = (row, filter) => !!row &&
    Object.entries(filter).every(([key, value]) => row[key] === value);
  const stores = {
    users: {
      findOne: async ({ _id }) => accounts.get(_id),
      updateOne: async () => {},
    },
    books: {
      findOne: async ({ userId, _id }) => {
        assert.equal(userId, owner._id);
        assert.equal(_id, 'library:owner-test');
        return { books: [{ id: 'my-book', tasks: [{ id: 'my-task', title: 'Private task', status: 'open' }] }] };
      },
    },
    conversation: {
      findOne: async q=>conversations.find(row=>row.userId===q.userId&&row.checkIn?.id===q['checkIn.id'])||null,
      insertOne: async (row) => conversations.push(row),
      find: ({ userId }) => ({
        toArray: async () => conversations.filter((row) => row.userId === userId),
        sort: () => ({ limit: () => ({
          toArray: async () => conversations.filter((row) => row.userId === userId),
        }) }),
      }),
    },
    meta: { findOneAndUpdate: async (_query, update) => update.$setOnInsert },
    push_subs: {
      findOne: async (filter) => [...devices.values()].find((row) => matches(row, filter)),
      find: (filter) => ({ toArray: async () => [...devices.values()].filter((row) => matches(row, filter)) }),
      updateOne: async ({ _id, userId }, update) => {
        if (devices.has(_id) && devices.get(_id).userId !== userId) {
          throw Object.assign(new Error('duplicate key'), { code: 11000 });
        }
        devices.set(_id, { _id, userId, ...update.$set });
      },
      deleteOne: async (filter) => {
        if (matches(devices.get(filter._id), filter)) devices.delete(filter._id);
      },
    },
  };
  t.mock.method(MongoClient.prototype, 'connect', async () => {});
  t.mock.method(MongoClient.prototype, 'db', () => ({ collection: (name) => stores[name] }));
  const sends = [];
  t.mock.method(webpush, 'sendNotification', async (device, payload) => {
    sends.push({ endpoint: device.endpoint, ...JSON.parse(payload) });
  });
  await connect();
  await initPush();
  const server = startServer(0);
  t.after(() => server.close());
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  function request(path, account, body, extraCookie = '') {
    return fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'manual',
      headers: account ? {
        cookie: `kept_session=${createSession(account._id)}${extraCookie}`,
        'x-kept-user': account._id,
        'Content-Type': 'application/json',
      } : {},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  const phone = 'https://fcm.googleapis.com/fcm/send/owner-phone';
  const readerPhone = 'https://fcm.googleapis.com/fcm/send/reader-phone';
  const sub = (endpoint) => ({ endpoint, keys: { p256dh: 'A'.repeat(87), auth: 'B'.repeat(22) } });
  assert.equal((await request('/api/chat')).status, 401);
  assert.equal((await request('/api/chat', reader)).status, 403);
  assert.equal((await request('/api/chat', reader, { text: 'Hello' })).status, 403);
  const prefs = await (await request('/api/push', reader)).json();
  assert.equal(prefs.kinds.some((k) => k.id === 'mentor'), false);
  assert.equal((await request('/api/push', reader, { kind: 'mentor', on: true })).status, 400);

  const registration = await request('/api/push', owner, { action: 'register', sub: sub(phone) });
  assert.equal(registration.status, 200);
  const deviceCookie = registration.headers.get('set-cookie').split(';')[0];
  assert.equal((await request('/api/push', reader, { action: 'register', sub: sub(phone) })).status, 409);
  assert.equal((await request('/api/push', reader, { action: 'register', sub: sub(readerPhone) })).status, 200);
  assert.equal((await request('/api/push', reader, { action: 'test', endpoint: phone })).status, 409);

  await mentorCheckIn(reader);
  assert.equal(sends.length, 0);
  await mentorCheckIn(owner);
  assert.deepEqual(sends, [{
    endpoint: phone, title: 'readKept Mentor', body: 'A new check-in is ready.',
    url: '/app#mentor', tag: 'mentor-check-in',
  }]);
  const checkInClock = localClock('Africa/Cairo', new Date('2026-12-09T23:30:00Z'));
  await runAs(reader, () => checkIn('morning', checkInClock));
  assert.equal(conversations.length, 0);
  await runAs(owner, () => checkIn('morning', checkInClock));
  const ownerHistory = await (await request('/api/chat', owner)).json();
  const checkId=ownerHistory.messages[0].checkIn.id;
  assert.match(checkId,/^[a-f0-9-]{36}$/);
  assert.deepEqual(ownerHistory.messages[0].checkIn, {
    id:checkId,
    kind: 'morning', date: '2026-12-10', task: { bookId: 'my-book', taskId: 'my-task' },
  });
  assert.match(ownerHistory.messages[0].text, /^Thursday,? 10 December 2026/);
  assert.equal(telegram[0].chat_id, 'owner-chat');
  assert.ok(telegram[0].reply_markup.inline_keyboard[0][0].url.endsWith("/app#mentor/"+checkId));
  assert.equal(sends.at(-1).url,"/app#mentor/"+checkId);
  assert.equal((await request('/api/chat?check='+checkId,reader)).status,403);
  const ownLink=await (await request('/api/chat?check='+checkId,owner)).json();
  assert.equal(ownLink.messages[0].checkIn.id,checkId);
  assert.equal(sends.at(-1).endpoint, phone);
  assert.doesNotMatch(JSON.stringify(sends.at(-1)), /Private task/);
  assert.equal((await request('/api/push', owner, { action: 'test', endpoint: phone })).status, 200);
  assert.equal(sends.at(-1).endpoint, phone);
  assert.equal(sends.at(-1).tag, 'readkept-test');
  assert.equal((await request('/auth/logout', owner, undefined, '; ' + deviceCookie)).status, 302);
  assert.equal((await request('/api/push', owner, { action: 'test', endpoint: phone })).status, 409);
  assert.equal(sends.length, 3);

  const handlers = {};
  const notifications = [];
  const windows = [];
  const worker = await (await fetch(base + '/sw.js')).text();
  vm.runInNewContext(worker, {
    URL,
    self: {
      location: { origin: base },
      addEventListener: (event, handler) => { handlers[event] = handler; },
      registration: { showNotification: async (title, options) => notifications.push({ title, ...options }) },
    },
    clients: { matchAll: async () => [], openWindow: async (url) => windows.push(url) },
  });
  let completed;
  const waitUntil = (work) => { completed = work; };
  handlers.push({ data: { json: () => sends.at(-1) }, waitUntil });
  await completed;
  assert.equal(notifications[0].title, 'readKept test notification');
  handlers.notificationclick({
    notification: { ...notifications[0], close() {} },
    waitUntil,
  });
  await completed;
  assert.deepEqual(windows, ['/app#mentor']);
});
