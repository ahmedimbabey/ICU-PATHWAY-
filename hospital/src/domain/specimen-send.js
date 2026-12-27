// Marking specimens sent. Imports nothing, so that discharge (patients.js) can use it as well as histology.js,
// which imports patients.js.

// Sends the unsent specimens of the requests `wanted` picks. Must run inside a commit, through its `afterLog`.
export function sendUnsent(db, st, actor, patientId, wanted, at, afterLog) {
  const ids = new Set(st.histology.filter(wanted).map(r => r.id));
  const unsent = st.specimens.filter(s => ids.has(s.requestId) && !s.sentAt);
  if (!unsent.length) return;
  unsent.forEach(s => { s.sentAt = at; });
  afterLog(() => db.log(actor, 'specimens-sent', patientId, 'Specimens sent'));
}
