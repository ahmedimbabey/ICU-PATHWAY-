// Finance's corrections to the bill before it is invoiced: voided lines and manual lines. It works on discharged
// records too.
import { assertCan } from '../roles.js';
import { VOID_REASONS, MANUAL_REASONS } from '../data/finance.js';
import { getPatient } from './patients.js';
import { chargesFor } from './charges.js';
import { loggedBy } from './reversal.js';

const MAX_QTY = 50;

const liveInvoices = (db, patientId) =>
  db.state.invoices.filter(i => i.patientId === patientId && i.status !== 'cancelled');
const invoiceLines = (db, patientId, key) =>
  liveInvoices(db, patientId).flatMap(i => i.lines).filter(l => l.key === key);
const voidOf = (voids, patientId, key) => voids.find(v => v.patientId === patientId && v.key === key);

// The running bill with what of each line is already invoiced, what is left to invoice, and what is voided and why.
// A void covers only the quantity above what was invoiced when it was made (`fromQty`): if invoices are cancelled
// later, the quantity below that is to be invoiced again. Reads only.
export function billable(db, patientId) {
  const lines = chargesFor(db, patientId).lines.map(line => {
    const invoicedQty = invoiceLines(db, patientId, line.key).reduce((total, l) => total + l.qty, 0);
    const found = voidOf(db.state.voids, patientId, line.key);
    const billedQty = found ? Math.min(line.qty, found.fromQty ?? 0) : line.qty;
    return {
      ...line, invoicedQty, pendingQty: billedQty - invoicedQty, voidedQty: line.qty - billedQty,
      voided: found?.reason ?? null,
    };
  });
  return { lines };
}

// The date falls within the record: from admission until now, or until discharge.
function assertInRecord(db, patient, date) {
  const at = Date.parse(date);
  const end = patient.dischargedAt ? Date.parse(patient.dischargedAt) : db.now().getTime();
  if (!(at >= Date.parse(patient.stays[0].from) && at <= end)) {
    throw new Error('Date must be within the record, not in the future');
  }
}

export function addManualLine(db, actor, patientId, { code, qty, date, reason }) {
  assertCan(actor, 'adjustBill');
  const patient = getPatient(db, patientId);
  const item = db.state.prices.find(p => p.code === code);
  if (!item) throw new Error('Unknown price item');
  if (!(Number.isInteger(qty) && qty >= 1 && qty <= MAX_QTY)) {
    throw new Error(`Quantity must be a whole number from 1 to ${MAX_QTY}`);
  }
  if (!MANUAL_REASONS.includes(reason)) throw new Error('Unknown reason');
  assertInRecord(db, patient, date);
  return db.commit(actor, 'manual-charge-added', patientId, `Manual charge added: ${item.name}`, st => {
    const record = {
      id: db.id('ml'), patientId, code, qty, date: new Date(date).toISOString(), reason, at: db.now().toISOString(),
      by: loggedBy(actor),
    };
    st.manualLines.push(record);
    return structuredClone(record);
  });
}

// A void of the line goes with it.
export function removeManualLine(db, actor, id) {
  assertCan(actor, 'adjustBill');
  const found = db.state.manualLines.find(m => m.id === id);
  if (!found) throw new Error('Unknown manual line');
  const { patientId } = found;
  const key = `manual|${id}`;
  if (invoiceLines(db, patientId, key).length) throw new Error('Already invoiced');
  db.commit(actor, 'manual-charge-removed', patientId, 'Manual charge removed', st => {
    st.manualLines = st.manualLines.filter(m => m.id !== id);
    st.voids = st.voids.filter(v => !(v.patientId === patientId && v.key === key));
  });
}

// A void covers what is not yet invoiced, now and as the line grows (see billable).
export function voidLine(db, actor, patientId, key, reason) {
  assertCan(actor, 'adjustBill');
  if (!VOID_REASONS.includes(reason)) throw new Error('Unknown reason');
  const line = billable(db, patientId).lines.find(l => l.key === key);
  if (!line) throw new Error('Unknown charge');
  if (line.voided) throw new Error('Already voided');
  if (line.invoicedQty > 0 && line.pendingQty <= 0) throw new Error('Already invoiced');
  db.commit(actor, 'charge-voided', patientId, `Charge voided: ${reason}`, st => {
    st.voids.push({
      patientId, key, reason, fromQty: line.invoicedQty, at: db.now().toISOString(), by: loggedBy(actor),
    });
  });
}

export function undoVoid(db, actor, patientId, key) {
  assertCan(actor, 'adjustBill');
  if (!voidOf(db.state.voids, patientId, key)) throw new Error('Charge is not voided');
  db.commit(actor, 'void-undone', patientId, 'Void undone', st => {
    st.voids.splice(st.voids.indexOf(voidOf(st.voids, patientId, key)), 1);
  });
}
