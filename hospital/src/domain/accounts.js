// Who still owes money, by age: one row per standing invoice and payer with something left to pay. Reads only.
import { getPatient } from './patients.js';
import { owed } from './payments.js';

const DAY = 24 * 3_600_000;
export const BUCKETS = ['0–30 days', '31–60 days', 'Over 60 days'];

// By whole days since the invoice was issued.
function bucketOf(issuedAt, now) {
  const days = Math.floor((now - Date.parse(issuedAt)) / DAY);
  return BUCKETS[days <= 30 ? 0 : days <= 60 ? 1 : 2];
}

// `payer` is 'all', 'patients', 'insurers' or one insurer's id. The totals are of the rows returned.
export function accounts(db, { payer = 'all' } = {}) {
  const wanted = insurerId => payer === 'all'
    || (insurerId === null ? payer === 'patients' : payer === 'insurers' || payer === insurerId);
  const now = db.now();
  const rows = db.state.invoices.filter(i => i.status !== 'cancelled').flatMap(invoice => {
    const left = owed(db, invoice);
    const { id: invoiceId, number, patientId, issuedAt, insurance } = invoice;
    return [
      { insurerId: null, payer: 'Patient', owed: left.patient },
      { insurerId: insurance.insurerId, payer: insurance.insurerName, owed: left.insurer },
    ].filter(share => share.owed > 0 && wanted(share.insurerId)).map(share => ({
      invoiceId, number, patientId, patientName: getPatient(db, patientId).name, payer: share.payer, issuedAt,
      owed: share.owed, bucket: bucketOf(issuedAt, now),
    }));
  });
  const totals = Object.fromEntries(BUCKETS.map(b => [b, 0]));
  for (const row of rows) totals[row.bucket] += row.owed;
  return { rows, totals };
}
