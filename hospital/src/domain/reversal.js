// "Logged in error": supply uses and equipment assignments can be reversed by the person who logged them.
export const REVERSE_HOURS = 2;

// Who logged or reversed a record. The id tells apart staff who share a name and role.
export const loggedBy = a => ({ id: a.id, name: a.name, role: a.role });

// `record` has `by` and `reversed`; `since` is the time it was logged.
export function assertReversible(record, since, actor, now) {
  if (record.reversed) throw new Error('Already reversed');
  if (record.by.id !== actor.id) throw new Error('Only the person who logged it can reverse it');
  if (now - Date.parse(since) > REVERSE_HOURS * 3_600_000) throw new Error(`Too late to reverse (${REVERSE_HOURS} hours)`);
}
