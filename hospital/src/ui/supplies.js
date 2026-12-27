// Supplies on screen: the stock page, the chart's Supplies & equipment tab and the Items used block of a theatre
// case. The domain enforces every rule.
import { el, runAction, mayRedraw, inputValue, fmtDateTime } from './dom.js';
import { button, actionForm } from './procedures.js';
import { can } from '../roles.js';
import { SUPPLIES, STORES } from '../data/supplies.js';
import { EQUIPMENT_TYPES } from '../data/equipment.js';
import { logSupply, reverseSupplyUse, restock, stockLevels, storeFor, suppliesFor, suppliesForCase } from '../domain/supplies.js';
import { assignEquipment, returnEquipment, reverseAssignment, assignmentsFor, freeItems } from '../domain/equipment.js';
import { canReverse } from '../domain/reversal.js';
import { getPatient, currentStay } from '../domain/patients.js';

export const STOCK_ROLES = ['nurse', 'theatre_nurse', 'admin'];
const CASE_ROLES = ['theatre_nurse', 'surgeon'];
const NONE = [['', '—']];

const supplyName = id => SUPPLIES.find(s => s.id === id)?.name ?? id;
const option = ([value, text]) => el('option', { text, attrs: { value } });
const selectOf = list => el('select', {}, ...list.map(option));
const numberBox = value => el('input', { attrs: { type: 'number', min: '1', step: '1', inputmode: 'numeric', value } });
// A blank box is missing, not zero.
const numberOf = box => (inputValue(box) === '' ? null : Number(box.value));
const itemSelect = () => selectOf([...NONE, ...SUPPLIES.map(s => [s.id, s.name])]);
const chosen = select => {
  if (!select.value) throw new Error('Choose an item');
  return select.value;
};

export const cell = (label, ...kids) => el('td', { attrs: { 'data-label': label } }, el('div', {}, ...kids));
export const table = (heads, rows) => el('table', { cls: 'board items' },
  el('thead', {}, el('tr', {}, ...heads.map(h => el('th', { text: h, attrs: { scope: 'col' } })))),
  el('tbody', {}, ...rows));

// A button that opens a form in place.
export function opener(text, form, label) {
  const slot = el('div', {});
  const close = () => slot.replaceChildren();
  return [el('div', { cls: 'toolbar' }, button(text, () => slot.replaceChildren(form(close)), label)), slot];
}

// A button that acts at once; a refusal shows in `box`, scrolled into view.
export const act = (ctx, box, text, label, run) => button(text, () => {
  if (!mayRedraw()) return;
  runAction(ctx, box, run);
  box.querySelector(':scope > p.alert')?.scrollIntoView({ block: 'nearest' });
}, label);

// ---- logging and lists, shared by the chart tab and the case block ----

function logForm(ctx, patient, caseId, close) {
  // Read afresh each time: the patient may have been transferred since the form was opened.
  const source = () => {
    const fresh = getPatient(ctx.db, patient.id);
    if (caseId === null && (fresh.dischargedAt || !currentStay(fresh))) return ''; // logSupply gives the refusal
    const store = caseId === null ? storeFor(fresh) : 'theatre';
    return `Taken from the ${STORES[store]}.`;
  };
  const from = el('p', { cls: 'muted', text: source() });
  const item = itemSelect();
  const qty = numberBox('1');
  const { form, row, actions } = actionForm(ctx, {
    title: 'Log item', submit: 'Save item', close,
    save: () => {
      from.textContent = source();
      return logSupply(ctx.db, ctx.actor, patient.id, { itemId: chosen(item), qty: numberOf(qty), caseId });
    },
  });
  form.append(from, row('Item', item), row('Quantity', qty), actions);
  return form;
}

function useTable(ctx, box, patient, uses) {
  const { db, actor } = ctx;
  const may = !patient.dischargedAt && can(actor.role, 'logSupply');
  return table(['Time', 'Item', 'Quantity', 'Store', 'By', 'Actions'], uses.map(u => {
    const name = supplyName(u.itemId);
    return el('tr', {},
      cell('Time', fmtDateTime(u.at)), cell('Item', name), cell('Quantity', String(u.qty)), cell('Store', STORES[u.store]),
      cell('By', u.by.name),
      cell('Actions',
        u.reversed ? el('span', { cls: 'chip review', text: 'Reversed' }) : null,
        may && canReverse(u, u.at, actor, db.now())
          ? act(ctx, box, 'Reverse', `Reverse ${name} ×${u.qty}`, () => reverseSupplyUse(db, actor, u.id)) : null));
  }));
}

// ---- chart tab ----

function suppliesSection(ctx, patient) {
  const { db, actor } = ctx;
  const box = el('section', { cls: 'card', attrs: { 'data-block': 'supplies' } }, el('h2', { text: 'Supplies' }));
  if (!patient.dischargedAt && can(actor.role, 'logSupply')) {
    box.append(...opener('Log item', close => logForm(ctx, patient, null, close)));
  }
  const uses = suppliesFor(db, patient.id);
  box.append(uses.length ? useTable(ctx, box, patient, uses) : el('p', { cls: 'muted', text: 'No supplies used.' }));
  return box;
}

function assignForm(ctx, patient, close) {
  const { db, actor } = ctx;
  const type = selectOf([...NONE, ...Object.entries(EQUIPMENT_TYPES).map(([id, t]) => [id, t.label])]);
  const item = selectOf(NONE);
  type.addEventListener('change', () => {
    const free = type.value ? freeItems(db, type.value).map(i => [i.id, i.id]) : NONE;
    item.replaceChildren(...(free.length ? free : [['', 'None free']]).map(option));
  });
  const { form, row, actions } = actionForm(ctx, {
    title: 'Assign equipment', submit: 'Assign', close,
    save: () => assignEquipment(db, actor, patient.id, chosen(item)),
  });
  form.append(row('Type', type), row('Free item', item), actions);
  return form;
}

function equipmentSection(ctx, patient) {
  const { db, actor } = ctx;
  const box = el('section', { cls: 'card', attrs: { 'data-block': 'equipment' } }, el('h2', { text: 'Equipment' }));
  const may = !patient.dischargedAt && can(actor.role, 'equipment');
  if (may) box.append(...opener('Assign equipment', close => assignForm(ctx, patient, close)));
  const list = assignmentsFor(db, patient.id);
  if (!list.length) {
    box.append(el('p', { cls: 'muted', text: 'No equipment assigned.' }));
    return box;
  }
  box.append(table(['Item', 'Type', 'Since', 'Returned', 'By', 'Actions'], list.map(a => el('tr', {},
    cell('Item', a.itemId), cell('Type', a.label), cell('Since', fmtDateTime(a.from)),
    cell('Returned', a.to ? fmtDateTime(a.to) : 'In use'), cell('By', a.by.name),
    cell('Actions',
      a.reversed ? el('span', { cls: 'chip review', text: 'Reversed' }) : null,
      may && a.to === null ? act(ctx, box, 'Return', `Return ${a.itemId}`, () => returnEquipment(db, actor, a.itemId)) : null,
      may && canReverse(a, a.from, actor, db.now())
        ? act(ctx, box, 'Reverse', `Reverse ${a.itemId}`, () => reverseAssignment(db, actor, a.id)) : null)))));
  return box;
}

export function renderSupplies(ctx, root, patient) {
  root.append(suppliesSection(ctx, patient), equipmentSection(ctx, patient));
}

// ---- theatre case ----

// The Items used block of a case card; null before sign in.
export function caseItemsBlock(ctx, c) {
  const { db, actor } = ctx;
  if (!c.who.signIn.completeAt) return null;
  const patient = getPatient(db, c.patientId);
  const block = el('div', { cls: 'case-block', attrs: { 'data-block': 'items' } }, el('h4', { text: 'Items used' }));
  if (!patient.dischargedAt && !c.cancelled && !c.who.signOut.completeAt && CASE_ROLES.includes(actor.role)) {
    block.append(...opener('Log item', close => logForm(ctx, patient, c.id, close)));
  }
  const uses = suppliesForCase(db, c.id);
  block.append(uses.length ? useTable(ctx, block, patient, uses) : el('p', { cls: 'muted', text: 'None logged.' }));
  return block;
}

// ---- stock page ----

function restockForm(ctx, close) {
  const store = selectOf(Object.entries(STORES));
  const item = itemSelect();
  const qty = numberBox('');
  const { form, row, actions } = actionForm(ctx, {
    title: 'Restock', submit: 'Add to stock', close,
    save: () => restock(ctx.db, ctx.actor, store.value, chosen(item), numberOf(qty)),
  });
  form.append(row('Store', store), row('Item', item), row('Quantity', qty), actions);
  return form;
}

export function stockView(ctx, root) {
  const { db, actor } = ctx;
  root.append(el('h1', { text: 'Stock' }));
  if (!STOCK_ROLES.includes(actor.role)) {
    root.append(el('p', { cls: 'notice', text: 'Your role cannot view stock' }));
    return;
  }
  if (can(actor.role, 'restock')) root.append(...opener('Restock', close => restockForm(ctx, close)));
  const levels = stockLevels(db);
  for (const [store, label] of Object.entries(STORES)) {
    root.append(el('h2', { text: label }), table(['Item', 'Count'], levels.filter(l => l.store === store).map(l => el('tr', {},
      cell('Item', l.name),
      cell('Count', `${l.count}`, l.low ? el('span', { cls: 'chip review', text: 'Low' }) : null)))));
  }
}
