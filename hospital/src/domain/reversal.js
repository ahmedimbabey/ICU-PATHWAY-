// "Logged in error": supply uses and equipment assignments can be reversed by the person who logged them.
export const REVERSE_HOURS = 2;

// `record` has `by` and `reversed`; `since` is the time it was logged.
export function assertReversible(record, since, actor, now) {
  if (record.reversed) throw new Error('Already reversed');
  if (record.by.name !== actor.name || record.by.role !== actor.role) throw new Error('Only the person who logged it can reverse it');
  if (now - Date.parse(since) > REVERSE_HOURS * 3_600_000) throw new Error(`Too late to reverse (${REVERSE_HOURS} hours)`);
}
