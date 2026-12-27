// The price list page (admin): every price by group, each editable in place.
import { el, runAction, mayRedraw, inputValue } from './dom.js';
import { cell, table } from './supplies.js';
import { can } from '../roles.js';
import { PRICE_GROUPS } from '../data/prices.js';
import { priceList, setPrice } from '../domain/prices.js';
import { formatEGP } from '../domain/charges.js';

function priceForm(ctx, { code, name, price }) {
  const box = el('input', { attrs: { type: 'number', min: '0', step: '1', inputmode: 'numeric', value: price, 'aria-label': `New price: ${name}` } });
  const form = el('form', { cls: 'price-form', attrs: { 'aria-label': `Price: ${name}`, novalidate: '' } },
    box, el('button', { cls: 'btn small', text: 'Save', attrs: { type: 'submit', 'aria-label': `Save price: ${name}` } }));
  // Typed but not saved: a redraw asks first.
  form.addEventListener('input', () => { form.dataset.dirty = ''; });
  form.addEventListener('submit', e => {
    e.preventDefault();
    if (!mayRedraw(form)) return;
    // A blank box is missing, not zero.
    runAction(ctx, form, () => setPrice(ctx.db, ctx.actor, code, inputValue(box) === '' ? null : Number(box.value)));
  });
  return form;
}

export function pricesView(ctx, root) {
  const { db, actor } = ctx;
  root.append(el('h1', { text: 'Prices' }));
  if (!can(actor.role, 'prices')) {
    root.append(el('p', { cls: 'notice', text: 'Your role cannot view prices' }));
    return;
  }
  const list = priceList(db);
  for (const group of PRICE_GROUPS) {
    const entries = list.filter(p => p.group === group.id);
    if (!entries.length) continue;
    root.append(el('h2', { text: group.label }), table(['Name', 'Unit', 'Price', 'Change'], entries.map(p => el('tr', {},
      cell('Name', el('div', { text: p.name }), el('div', { cls: 'muted', text: p.code })),
      cell('Unit', p.unit),
      cell('Price', formatEGP(p.price)),
      cell('Change', priceForm(ctx, p))))));
  }
}
