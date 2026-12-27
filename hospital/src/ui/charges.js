// The chart's Charges tab: insurance, pre-approvals, the bill not yet invoiced, group by group, and the invoices.
// Admin reads; finance also corrects, invoices and takes payment (see finance.js).
import { el, fmtDate } from './dom.js';
import { cell, table } from './supplies.js';
import { insuranceCard, preapprovalCard, lineActions, billActions, invoicesCard } from './finance.js';
import { can } from '../roles.js';
import { formatEGP } from '../domain/charges.js';
import { PRICE_GROUPS } from '../data/prices.js';
import { billable } from '../domain/adjustments.js';
import { invoicesFor, draftInvoice } from '../domain/invoices.js';

const HEADS = ['Date', 'Item', 'Qty', 'Unit price', 'Amount'];
const sum = lines => lines.reduce((total, l) => total + (l.voided ? 0 : l.amount), 0);

// What of the running bill is not yet invoiced, voided lines included. Amounts are of what is left.
const waiting = (db, patientId) => billable(db, patientId).lines
  .filter(l => l.voided || l.pendingQty > 0)
  .map(l => {
    const qty = Math.max(0, l.pendingQty);
    return { ...l, qty, amount: (l.unitPrice ?? 0) * qty };
  });

function emptyText(db, patientId) {
  if (!invoicesFor(db, patientId).some(i => i.status !== 'cancelled')) return 'No charges yet';
  return draftInvoice(db, patientId).lines.some(l => l.qty < 0)
    ? 'Corrections pending — see Preview split' : 'Nothing waiting to be invoiced';
}

function billCard(ctx, patient) {
  const { db, actor } = ctx;
  const may = can(actor.role, 'adjustBill');
  const box = el('section', { cls: 'card', attrs: { 'data-block': 'bill' } }, el('h2', { text: 'Not yet invoiced' }),
    el('p', { cls: 'muted', text: 'Running estimate — not an invoice' }));
  const lines = waiting(db, patient.id);
  if (!lines.length) box.append(el('p', { cls: 'muted', text: emptyText(db, patient.id) }));
  const lineRow = l => el('tr', { cls: l.voided ? 'voided' : '' },
    cell('Date', fmtDate(l.date)),
    cell('Item', l.name, l.voided ? el('span', { cls: 'chip review', text: `Voided: ${l.voided}` }) : null),
    cell('Qty', String(l.qty)),
    cell('Unit price', l.priced ? formatEGP(l.unitPrice) : 'Not priced'),
    cell('Amount', formatEGP(l.amount)),
    may ? cell('Actions', ...lineActions(ctx, box, patient, l)) : null);
  const groups = new Map();
  for (const l of lines) groups.set(l.group, [...(groups.get(l.group) ?? []), l]);
  for (const { id, label } of PRICE_GROUPS) {
    const own = groups.get(id);
    if (!own) continue;
    box.append(el('section', { attrs: { 'data-group': id } },
      el('h3', { text: label }),
      table(may ? [...HEADS, 'Actions'] : HEADS, own.map(lineRow)),
      el('p', {}, el('strong', { text: `${label} total: ${formatEGP(sum(own))}` }))));
  }
  if (lines.length) {
    box.append(el('p', { attrs: { 'data-testid': 'grand-total' } }, el('strong', { text: `Total: ${formatEGP(sum(lines))}` })));
  }
  billActions(ctx, box, patient);
  return box;
}

export function renderCharges(ctx, root, patient) {
  // The tab is hidden from other roles, but its address can still be typed.
  if (!can(ctx.actor.role, 'viewCharges')) {
    root.append(el('p', { cls: 'notice', text: 'Your role cannot view charges' }));
    return;
  }
  root.append(insuranceCard(ctx, patient), preapprovalCard(ctx, patient), billCard(ctx, patient), invoicesCard(ctx, patient));
}
