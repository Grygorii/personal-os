import assert from 'node:assert/strict';
import test from 'node:test';
import { checkInText, nextReminder } from '../src/mentor-reminders.js';
import { cleanTasks } from '../src/shape.js';
import { localClock } from '../src/users.js';

const at = new Date('2026-12-09T23:30:00Z');
const clock = localClock('Europe/Dublin', at);
const task = (id, fields = {}) => ({ id, title: id, status: 'open', ...fields });

test('check-in date, weekday and clock use the account zone across midnight and DST', () => {
  const cairo = localClock('Africa/Cairo', at);
  assert.equal(clock.date, '2026-12-09');
  assert.equal(clock.dow, 3);
  assert.equal(cairo.date, '2026-12-10');
  assert.equal(cairo.dow, 4);
  assert.equal(cairo.hour, 1);
  assert.match(checkInText(cairo, 'Open Do.'), /^Thursday,? 10 December 2026\n\nOpen Do\.$/);
  const midnight = localClock('Europe/Dublin', new Date('2026-07-02T23:00:00Z'));
  assert.equal(midnight.date, '2026-07-03');
  assert.equal(midnight.hour, 0);
});

test('Do persists snoozed and blocked tasks and accepts legacy open tasks', () => {
  const until = at.getTime() + 86400000;
  const [snoozed, blocked, legacy] = cleanTasks([
    task('snoozed', { snoozedUntil: until, reminderResetAt: at.getTime() }),
    task('blocked', { status: 'blocked', snoozedUntil: until }),
    { title: 'legacy' },
  ]);
  assert.equal(snoozed.snoozedUntil, until);
  assert.equal(snoozed.reminderResetAt, at.getTime());
  assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.snoozedUntil, null);
  assert.equal(legacy.status, 'open');
});

test('reminders link to the right Do card and skip done, blocked and snoozed work', () => {
  const books = [{ id: 'book-a', tasks: [
    task('done', { status: 'done' }),
    task('blocked', { status: 'blocked' }),
    task('snoozed', { snoozedUntil: at.getTime() + 1 }),
    task('later', { due: at.getTime() + 100 }),
    task('due', { due: at.getTime() }),
  ] }];
  assert.deepEqual(nextReminder(books, [], clock).link, { bookId: 'book-a', taskId: 'due' });
  assert.equal(nextReminder([], [], clock), null);
});

test('a task is nudged at most daily and twice in a week until manually resumed', () => {
  const books = [{ id: 'book-a', tasks: [task('a')] }, { id: 'book-b', tasks: [task('a')] }];
  const link = { bookId: 'book-a', taskId: 'a' };
  const reminders = [
    { ts: '2026-12-09T08:00:00Z', checkIn: { date: '2026-12-09', task: link } },
    { ts: '2026-12-08T08:00:00Z', checkIn: { date: '2026-12-08', task: link } },
  ];
  assert.equal(nextReminder(books, reminders, clock).link.bookId, 'book-b');
  const tomorrow = localClock('Europe/Dublin', new Date('2026-12-10T08:00:00Z'));
  assert.equal(nextReminder([books[0]], reminders, tomorrow), null);
  books[0].tasks[0].reminderResetAt = at.getTime();
  assert.equal(nextReminder(books, reminders, tomorrow).link.bookId, 'book-a');
});

test('a passage survives task sync only with an edition and valid source position',()=>{
  const passage={format:'epub',file:'a'.repeat(64),section:2,block:5,offset:8,length:12};
  assert.deepEqual(cleanTasks([{title:'Revisit',passage}])[0].passage,passage);
  assert.equal(cleanTasks([{title:'Old entry',passage:{format:'pdf',section:1}}])[0].passage,undefined);
});
