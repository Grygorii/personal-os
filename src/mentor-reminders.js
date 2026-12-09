// Pick from the signed-in user's existing Do tasks. A check-in never invents a task.
const WEEK_MS = 7 * 86400000;

export function nextReminder(books, history, { date, at }) {
  const cutoff = at.getTime() - WEEK_MS;
  const recentByTask = new Map();
  for (const row of history) {
    const { task, date: sentDate } = row.checkIn || {};
    const sentAt = new Date(row.ts).getTime();
    if (!task || !Number.isFinite(sentAt) || sentAt < cutoff) continue;
    const key = JSON.stringify([task.bookId, task.taskId]);
    const entries = recentByTask.get(key) || [];
    entries.push({ date: sentDate, sentAt });
    recentByTask.set(key, entries);
  }
  const eligible = [];
  for (const book of books) {
    for (const task of book.tasks || []) {
      if (!book.id || !task.id || !task.title || ['done', 'blocked'].includes(task.status) ||
          Number(task.snoozedUntil) > at.getTime()) continue;
      const link = { bookId: book.id, taskId: task.id };
      const recent = (recentByTask.get(JSON.stringify([link.bookId, link.taskId])) || [])
        .filter((entry) => entry.sentAt >= (Number(task.reminderResetAt) || 0));
      if (recent.length >= 2 || recent.some((entry) => entry.date === date)) continue;
      eligible.push({ link, title: task.title, due: Number(task.due) || Infinity, created: Number(task.ts) || 0 });
    }
  }
  eligible.sort((a, b) => a.due - b.due || a.created - b.created);
  return eligible[0] || null;
}

export function checkInText({ dateLabel }, text) {
  return `${dateLabel}\n\n${text}`;
}
