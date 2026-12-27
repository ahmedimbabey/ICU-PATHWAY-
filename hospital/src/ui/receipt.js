// The printable receipt of one payment.
import { el, fmtDateTime } from './dom.js';
import { can } from '../roles.js';
import { formatEGP } from '../domain/charges.js';
import { receiptBalance } from '../domain/payments.js';
import { payerName } from './finance.js';

const fact = (label, text) => el('p', {}, el('strong', { text: `${label}: ` }), text);

// Route #/receipt/:id, the id being the payment's.
export function receiptView(ctx, root, { id }) {
  const { db, actor } = ctx;
  if (!can(actor.role, 'viewCharges')) {
    root.append(el('h1', { text: 'Receipt' }), el('p', { cls: 'notice', text: 'Your role cannot view receipts' }));
    return;
  }
  const payment = db.state.payments.find(p => p.id === id);
  if (!payment) {
    root.append(el('h1', { text: 'Receipt not found' }), el('a', { text: 'Back to start', attrs: { href: '#/' } }));
    return;
  }
  const invoice = db.state.invoices.find(i => i.id === payment.invoiceId);
  const patient = db.state.patients.find(p => p.id === payment.patientId);
  const { reversed } = payment;
  root.append(el('article', { cls: 'consent-print consent-view', attrs: { 'data-testid': 'receipt' } },
    el('div', { cls: 'toolbar screen-only' },
      el('button', { cls: 'btn small', text: 'Print', attrs: { type: 'button' }, on: { click: () => window.print() } }),
      el('a', { text: 'Back to charges', attrs: { href: `#/patient/${encodeURIComponent(patient.id)}/charges` } })),
    el('h1', { text: 'Hospital record — Payment receipt' }),
    reversed ? el('p', { cls: 'warn', text: `Reversed ${fmtDateTime(reversed.at)} by ${reversed.by.name}: ${reversed.reason}` }) : null,
    el('div', { cls: 'card' },
      fact('Receipt number', payment.receiptNo), fact('Date', fmtDateTime(payment.at)),
      fact('Patient', patient.name), fact('MRN', patient.mrn), fact('Invoice', invoice.number)),
    el('div', { cls: 'card' },
      fact('Payer', payerName(payment.payer, invoice)), fact('Method', payment.method),
      fact('Amount', formatEGP(payment.amount)), fact('Received by', payment.by.name),
      fact('Balance remaining on this share', formatEGP(receiptBalance(db, payment))),
      invoice.status === 'cancelled' ? fact('Invoice status', 'Cancelled') : null)));
}
