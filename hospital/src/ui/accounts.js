// The unpaid accounts page (finance, admin): what each payer still owes, by the age of the invoice.
import { el, fmtDate } from './dom.js';
import { cell, table } from './supplies.js';
import { can } from '../roles.js';
import { INSURERS } from '../data/insurers.js';
import { formatEGP } from '../domain/charges.js';
import { accounts, BUCKETS } from '../domain/accounts.js';

const FILTERS = [['all', 'All'], ['patients', 'Patients'], ['insurers', 'Insurers'], ...INSURERS.map(i => [i.id, i.name])];

function results(db, payer) {
  const { rows, totals } = accounts(db, { payer });
  return [
    el('div', { cls: 'card', attrs: { 'data-testid': 'bucket-totals' } },
      ...BUCKETS.map(b => el('p', {}, el('strong', { text: `${b}: ` }), formatEGP(totals[b])))),
    rows.length ? table(['Invoice', 'Patient', 'Payer', 'Issued', 'Owed', 'Invoice age'], rows.map(r => el('tr', {},
      cell('Invoice', r.number),
      cell('Patient', el('a', { text: r.patientName, attrs: { href: `#/patient/${encodeURIComponent(r.patientId)}/charges` } })),
      cell('Payer', r.payer), cell('Issued', fmtDate(r.issuedAt)), cell('Owed', formatEGP(r.owed)), cell('Invoice age', r.bucket))))
      : el('p', { cls: 'muted', text: 'No unpaid accounts' }),
  ];
}

export function accountsView({ db, actor }, root) {
  root.append(el('h1', { text: 'Accounts' }));
  // The link is hidden from other roles, but the address can still be typed.
  if (!can(actor.role, 'viewAccounts')) {
    root.append(el('p', { cls: 'notice', text: 'Your role cannot view accounts' }));
    return;
  }
  const filter = el('select', { attrs: { id: 'accounts-payer' } },
    ...FILTERS.map(([value, text]) => el('option', { text, attrs: { value } })));
  const list = el('div', {});
  const draw = () => list.replaceChildren(...results(db, filter.value));
  filter.addEventListener('change', draw);
  draw();
  root.append(el('div', { cls: 'form' }, el('label', { text: 'Payer', attrs: { for: 'accounts-payer' } }), filter), list);
}
