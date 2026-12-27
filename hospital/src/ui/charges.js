// The chart's Charges tab: the running bill, group by group. Reads only.
import { el, fmtDate } from './dom.js';
import { cell, table } from './supplies.js';
import { can } from '../roles.js';
import { chargesFor, formatEGP } from '../domain/charges.js';

const lineRow = l => el('tr', {},
  cell('Date', fmtDate(l.date)),
  cell('Item', l.name),
  cell('Qty', String(l.qty)),
  cell('Unit price', l.priced ? formatEGP(l.unitPrice) : 'Not priced'),
  cell('Amount', formatEGP(l.amount)));

export function renderCharges(ctx, root, patient) {
  // The tab is hidden from other roles, but its address can still be typed.
  if (!can(ctx.actor.role, 'viewCharges')) {
    root.append(el('p', { cls: 'notice', text: 'Your role cannot view charges' }));
    return;
  }
  const { lines, groups, total } = chargesFor(ctx.db, patient.id);
  root.append(el('p', { cls: 'muted', text: 'Running estimate — not an invoice' }));
  if (!lines.length) {
    root.append(el('p', { cls: 'muted', text: 'No charges yet' }));
    return;
  }
  for (const group of groups) {
    root.append(el('section', { cls: 'card', attrs: { 'data-group': group.id } },
      el('h2', { text: group.label }),
      table(['Date', 'Item', 'Qty', 'Unit price', 'Amount'], lines.filter(l => l.group === group.id).map(lineRow)),
      el('p', {}, el('strong', { text: `${group.label} total: ${formatEGP(group.total)}` }))));
  }
  root.append(el('p', { attrs: { 'data-testid': 'grand-total' } }, el('strong', { text: `Total: ${formatEGP(total)}` })));
}
