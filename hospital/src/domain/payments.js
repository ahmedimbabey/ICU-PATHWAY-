// Payments against one invoice and one payer, each with a receipt number. A reversed payment stays on record and no
// longer counts. Finance works on discharged records too.
import { assertCan } from '../roles.js';
import { PAYMENT_METHODS, PAYMENT_REVERSE_REASON } from '../data/finance.js';
import { formatEGP } from './charges.js';
import { loggedBy, assertReversible } from './reversal.js';

const PAYERS = ['patient', 'insurer'];

const findInvoice = (db, id) => {
  const invoice = db.state.invoices.find(i => i.id === id);
  if (!invoice) throw new Error('Unknown invoice');
  return invoice;
};

// What each payer still owes on the invoice: its share less the payments that stand.
export function owed(db, invoice) {
  const left = { patient: invoice.patientShare, insurer: invoice.insurerShare };
  for (const p of db.state.payments) {
    if (p.invoiceId === invoice.id && !p.reversed) left[p.payer] -= p.amount;
  }
  return left;
}

// What the payment's share still owed just after it was taken, as its receipt shows: later payments and reversals
// do not change it, and a payment reversed afterwards still counts its own amount.
export function receiptBalance(db, payment) {
  const invoice = findInvoice(db, payment.invoiceId);
  const own = db.state.payments.filter(p => p.invoiceId === invoice.id && p.payer === payment.payer);
  const taken = own.slice(0, own.findIndex(p => p.id === payment.id) + 1)
    .filter(p => p.id === payment.id || !p.reversed || Date.parse(p.reversed.at) > Date.parse(payment.at));
  const share = payment.payer === 'patient' ? invoice.patientShare : invoice.insurerShare;
  return taken.reduce((left, p) => left - p.amount, share);
}

export function recordPayment(db, actor, invoiceId, { payer, method, amount }) {
  assertCan(actor, 'payment');
  const invoice = findInvoice(db, invoiceId);
  if (invoice.status === 'cancelled') throw new Error('Invoice is cancelled');
  if (!PAYERS.includes(payer)) throw new Error('Unknown payer');
  if (payer === 'insurer' && invoice.insurance.type !== 'insured') throw new Error('No insurer on this invoice');
  if (!PAYMENT_METHODS.includes(method)) throw new Error('Unknown payment method');
  if (!Number.isInteger(amount) || amount < 1) throw new Error('Amount must be a whole amount of at least 1');
  const left = owed(db, invoice);
  if (amount > left[payer]) throw new Error(`More than is owed (${formatEGP(left[payer])})`);
  left[payer] -= amount;
  const now = db.now();
  const year = String(now.getFullYear());
  const seq = (db.state.receiptSeq[year] ?? 0) + 1;
  const receiptNo = `RCT-${year}-${String(seq).padStart(4, '0')}`;
  return db.commit(actor, 'payment-recorded', invoice.patientId, `Payment recorded: ${receiptNo}`, st => {
    st.receiptSeq[year] = seq;
    const id = db.id('pay');
    st.payments.push({
      id, receiptNo, invoiceId, patientId: invoice.patientId, payer, method, amount, at: now.toISOString(),
      by: loggedBy(actor), reversed: null,
    });
    if (!left.patient && !left.insurer) st.invoices.find(i => i.id === invoiceId).status = 'paid';
    return id;
  });
}

// By the person who recorded it, within 2 hours.
export function reversePayment(db, actor, paymentId) {
  assertCan(actor, 'payment');
  const payment = db.state.payments.find(p => p.id === paymentId);
  if (!payment) throw new Error('Unknown payment');
  const now = db.now();
  assertReversible(payment, payment.at, actor, now);
  db.commit(actor, 'payment-reversed', payment.patientId, `Payment reversed: ${payment.receiptNo}`, st => {
    st.payments.find(p => p.id === paymentId).reversed = {
      at: now.toISOString(), by: loggedBy(actor), reason: PAYMENT_REVERSE_REASON,
    };
    const invoice = st.invoices.find(i => i.id === payment.invoiceId);
    if (invoice.status === 'paid') invoice.status = 'issued';
  });
}

// All of the invoice's payments, reversed ones too, in the order recorded.
export const paymentsFor = (db, invoiceId) =>
  structuredClone(db.state.payments.filter(p => p.invoiceId === invoiceId));
