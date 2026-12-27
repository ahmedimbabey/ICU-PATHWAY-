// The chart's Charges tab: insurance, pre-approvals, the bill not yet invoiced, group by group, and the invoices.
// Admin reads; finance also corrects, invoices and takes payment (see finance.js).
import { el, fmtDate, fmtDateTime } from './dom.js';
import { cell, table } from './supplies.js';
import { insuranceCard, preapprovalCard, lineActions, billActions, invoicesCard } from './finance.js';
import { can } from '../roles.js';
import { formatEGP } from '../domain/charges.js';
import { PRICE_GROUPS } from '../data/prices.js';
import { billable } from '../domain/adjustments.js';
import { invoicesFor, draftInvoice } from '../domain/invoices.js';

const HEADS = ['Date', 'Item', 'Qty', 'Unit price', 'Amount'];
const sum = lines => lines.reduce((total, l) => total + (l.voided ? 0 : l.amount), 0);

// What of the running bill is not yet invoiced, voided lines included: a voided line that still has quantity to
// invoice (its void was made over an invoice since cancelled) shows as two rows. Amounts are of each row's quantity.
// `label` names a line apart from the others, for its buttons.
function waiting(db, patientId) {
  const seen = new Map();
  return billable(db, patientId).lines.flatMap(l => {
    const base = `${l.name} ${fmtDateTime(l.date)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const label = n > 1 ? `${base} (${n})` : base;
    const row = (qty, extra) => ({ ...l, qty, amount: (l.unitPrice ?? 0) * qty, label, ...extra });
    return [
      ...(l.pendingQty > 0 ? [row(l.pendingQty, l.voided ? { voided: null, underVoid: true } : {})] : []),
      ...(l.voided ? [row(l.voidedQty, {})] : []),
    ];
  });
}

function emptyText(db, actor, patientId) {
  if (!invoicesFor(db, patientId).some(i => i.status !== 'cancelled')) return 'No charges yet';
  if (!draftInvoice(db, patientId).lines.some(l => l.qty < 0)) return 'Nothing waiting to be invoiced';
  return can(actor.role, 'invoice') ? 'Corrections pending — see Preview split' : 'Corrections pending';
}

function billCard(ctx, patient) {
  const { db, actor } = ctx;
  const may = can(actor.role, 'adjustBill');
  const box = el('section', { cls: 'card', attrs: { 'data-block': 'bill' } }, el('h2', { text: 'Not yet invoiced' }),
    el('p', { cls: 'muted', text: 'Running estimate — not an invoice' }));
  const lines = waiting(db, patient.id);
  if (!lines.length) box.append(el('p', { cls: 'muted', text: emptyText(db, actor, patient.id) }));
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
