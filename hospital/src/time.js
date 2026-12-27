// Shifts: Day 07:00–19:00, Night 19:00–07:00, in local time.
const at = (t, dayOffset, hour) => new Date(t.getFullYear(), t.getMonth(), t.getDate() + dayOffset, hour);

export function shiftWindow(t) {
  const h = t.getHours();
  if (h >= 19) return { start: at(t, 0, 19), end: at(t, 1, 7), label: 'Night' };
  if (h < 7) return { start: at(t, -1, 19), end: at(t, 0, 7), label: 'Night' };
  return { start: at(t, 0, 7), end: at(t, 0, 19), label: 'Day' };
}

export function dayWindow(t) {
  const first = t.getHours() < 7 ? -1 : 0;
  return { start: at(t, first, 7), end: at(t, first + 1, 7) };
}

export const startOfMinute = t => { const d = new Date(t); d.setSeconds(0, 0); return d; };
export const startOfHour = t => { const d = new Date(t); d.setMinutes(0, 0, 0); return d; };

// First instant of the previous ICU day: nothing earlier can be entered or marked entered in error.
export function entryWindowStart(now) {
  return dayWindow(new Date(dayWindow(now).start.getTime() - 1)).start;
}

// Windows starting at the one containing `from` and ending no later than `to`.
export function windowsBetween(kind, from, to) {
  const windowOf = kind === 'shift' ? shiftWindow : dayWindow;
  const out = [];
  let w = windowOf(from);
  while (w.end <= to) {
    out.push({ start: w.start, end: w.end });
    w = windowOf(w.end);
  }
  return out;
}

// Local midnight of a `yyyy-mm-dd` date; null when missing or not a real date.
export function parseLocalDate(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text ?? '');
  if (!match) return null;
  const [y, m, d] = match.slice(1).map(Number);
  const date = new Date(y, m - 1, d);
  return date.getMonth() === m - 1 && date.getDate() === d ? date : null;
}

// The `yyyy-mm-dd` local date of `t`, `offset` days later.
export function dayKey(t, offset = 0) {
  const d = new Date(t.getFullYear(), t.getMonth(), t.getDate() + offset);
  const two = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

export const parseDob = parseLocalDate;

// Whole years at `now`; null without a real date of birth, or with one after `now`.
export function ageAt(dob, now) {
  const born = parseDob(dob);
  if (!born || born > now) return null;
  const before = now.getMonth() < born.getMonth() || (now.getMonth() === born.getMonth() && now.getDate() < born.getDate());
  return now.getFullYear() - born.getFullYear() - (before ? 1 : 0);
}

// Day 1 = the calendar date of `from` (local time).
export function dayNumber(from, now) {
  const midnight = t => new Date(t.getFullYear(), t.getMonth(), t.getDate());
  return Math.round((midnight(now) - midnight(new Date(from))) / 86_400_000) + 1;
}
