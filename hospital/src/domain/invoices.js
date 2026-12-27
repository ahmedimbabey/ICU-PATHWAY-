// Invoices: what of the running bill is billed, frozen at issue with its insurer/patient split (split.js says what
// `scopeParts`, `scopeInsurer` and `insurerBeforeCap` hold). Later prices, documentation and insurance edits never
// change an issued invoice. Finance works on discharged records too.
import { assertCan } from '../roles.js';
import { INSURERS } from '../data/insurers.js';
import { CANCEL_REASONS } from '../data/finance.js';
import { getPatient } from './patients.js';
import { billable } from './adjustments.js';
import { insuranceOf, preapprovalsFor, scopesFor } from './insurance.js';
import { split, inScope } from './split.js';
import { loggedBy } from './reversal.js';

const standing = (db, patientId) =>
  db.state.invoices.filter(i => i.patientId === patientId && i.status !== 'cancelled');
const plural = (n, one, many) => (n === 1 ? one : many);

// The insurance as it stands, with the insurer's name, to keep on the invoice.
function insuranceSnapshot(patient) {
  const insurance = insuranceOf(patient);
  if (insurance.type !== 'insured') return insurance;
  return { ...insurance, insurerName: INSURERS.find(i => i.id === insurance.insurerId).name };
}

const billLine = (l, qty, unitPrice, name = l.name) => ({
  key: l.key, date: l.date, code: l.code, name, qty, unitPrice, amount: qty * unitPrice, caseId: l.caseId,
  stayFrom: l.stayFrom,
});

// A key billed for more than it now holds gives back `qty` (negative) newest first: from the latest invoiced
// quantity at its frozen price, then older ones, after what earlier corrections already gave back.
function corrections(invoices, key, qty) {
  const layers = [];
  const takeBack = n => {
    const taken = [];
    while (n > 0) {
      const top = layers.at(-1);
      const take = Math.min(n, top.qty);
      taken.push({ line: top.line, qty: take });
      top.qty -= take;
      n -= take;
      if (!top.qty) layers.pop();
    }
    return taken;
  };
  for (const l of invoices.flatMap(i => i.lines).filter(x => x.key === key)) {
    if (l.qty > 0) layers.push({ line: l, qty: l.qty });
    else takeBack(-l.qty);
  }
  return takeBack(-qty).map(({ line, qty: n }) => billLine(line, -n, line.unitPrice, `Correction — ${line.name}`));
}

// What the next invoice would be. Reads only.
export function draftInvoice(db, patientId) {
  const patient = getPatient(db, patientId);
  const invoices = standing(db, patientId);
  const running = billable(db, patientId).lines;
  const pending = running.filter(l => l.pendingQty > 0);
  const unpriced = pending.filter(l => !l.priced).length;
  const runningKeys = new Set(running.map(l => l.key));
  const invoicedQty = new Map();
  for (const l of invoices.flatMap(i => i.lines)) invoicedQty.set(l.key, (invoicedQty.get(l.key) ?? 0) + l.qty);
  const lines = [
    ...pending.filter(l => l.priced).map(l => billLine(l, l.pendingQty, l.unitPrice)),
    ...running.filter(l => l.pendingQty < 0).flatMap(l => corrections(invoices, l.key, l.pendingQty)),
    ...[...invoicedQty].filter(([key, qty]) => qty > 0 && !runningKeys.has(key))
      .flatMap(([key, qty]) => corrections(invoices, key, -qty)),
  ];
  const insurance = insuranceSnapshot(patient);
  const labels = new Map(scopesFor(db, patientId).map(s => [s.scope, s.label]));
  const preapprovals = preapprovalsFor(db, patientId).map(p => ({ ...p, label: labels.get(p.scope) ?? p.scope }));
  const result = split(lines, insurance, preapprovals, invoices);
  // An undecided answer would settle as nothing, and once invoiced a pre-approval's answer is locked.
  const awaiting = insurance.type === 'insured'
    && preapprovals.some(p => p.applies && p.status === 'requested' && lines.some(l => inScope(l, p.scope)));
  // Without refunds a share once paid cannot be given back, so a fall is undone by cancelling, after the payments.
  const latest = invoices.at(-1);
  const paid = latest && db.state.payments.some(p => p.invoiceId === latest.id && !p.reversed);
  const blockers = [
    ...(awaiting ? ['Pre-approval awaiting the insurer — record the answer first'] : []),
    ...(unpriced ? [plural(unpriced, '1 line is not priced — price it or void it',
      `${unpriced} lines are not priced — price them or void them`)] : []),
    ...(lines.length ? [] : ['Nothing to invoice']),
    ...(result.total < 0 ? [paid ? `Charges fell after ${latest.number}, which has payments — reverse them first`
      : `Charges fell after ${latest.number} — cancel it and re-issue`]
      : Math.min(result.insurerShare, result.patientShare) < 0
        ? [paid ? `A share would be negative — ${latest.number} has payments; reverse them first`
          : `A share would be negative — cancel ${latest.number} and re-issue`] : []),
  ];
  return { ...result, insurance, blockers };
}

const yearOf = date => String(date.getFullYear());

export function issueInvoice(db, actor, patientId) {
  assertCan(actor, 'invoice');
  const draft = draftInvoice(db, patientId);
  if (draft.blockers.length) throw new Error(draft.blockers[0]);
  const now = db.now();
  const year = yearOf(now);
  const seq = (db.state.invoiceSeq[year] ?? 0) + 1;
  const number = `INV-${year}-${String(seq).padStart(4, '0')}`;
  return db.commit(actor, 'invoice-issued', patientId, `Invoice issued: ${number}`, st => {
    st.invoiceSeq[year] = seq;
    const {
      lines, adjustments, insurance, total, insurerShare, patientShare, scopeParts, scopeInsurer, insurerBeforeCap,
    } = draft;
    const id = db.id('inv');
    st.invoices.push({
      id, number, patientId, issuedAt: now.toISOString(), issuedBy: loggedBy(actor), lines, adjustments, insurance,
      total, insurerShare, patientShare, scopeParts, scopeInsurer, insurerBeforeCap,
      // An invoice of 0 (corrections that net out) has nothing to pay.
      status: insurerShare === 0 && patientShare === 0 ? 'paid' : 'issued', cancelled: null,
    });
    return id;
  });
}

// Only the record's latest standing invoice, and only while no payment on it stands. Its lines are billable again.
export function cancelInvoice(db, actor, invoiceId, reason) {
  assertCan(actor, 'invoice');
  const invoice = db.state.invoices.find(i => i.id === invoiceId);
  if (!invoice) throw new Error('Unknown invoice');
  if (!CANCEL_REASONS.includes(reason)) throw new Error('Unknown reason');
  if (standing(db, invoice.patientId).at(-1)?.id !== invoiceId) throw new Error('Only the latest invoice can be cancelled');
  if (db.state.payments.some(p => p.invoiceId === invoiceId && !p.reversed)) throw new Error('Invoice has payments');
  db.commit(actor, 'invoice-cancelled', invoice.patientId, `Invoice cancelled: ${invoice.number}`, st => {
    const record = st.invoices.find(i => i.id === invoiceId);
    record.status = 'cancelled';
    record.cancelled = { at: db.now().toISOString(), by: loggedBy(actor), reason };
  });
}

// All of the record's invoices, cancelled ones too, in issue order.
export function invoicesFor(db, patientId) {
  getPatient(db, patientId);
  return structuredClone(db.state.invoices.filter(i => i.patientId === patientId));
}
