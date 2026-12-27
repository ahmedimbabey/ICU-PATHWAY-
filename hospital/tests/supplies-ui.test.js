import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom, root, byTag, buttons, press, formNamed } from './fake-dom.js';
import { renderSupplies, caseItemsBlock, stockView } from '../src/ui/supplies.js';
import { equipmentView } from '../src/ui/equipment.js';
import { pricesView } from '../src/ui/prices.js';
import { TABS } from '../src/ui/chart.js';
import { logSupply, reverseSupplyUse } from '../src/domain/supplies.js';
import { assignEquipment, returnEquipment, assignmentsFor } from '../src/domain/equipment.js';
import { priceOf } from '../src/domain/prices.js';
import { admitPatient, dischargePatient, transferPatient } from '../src/domain/patients.js';
import { bookCase, tickWho } from '../src/domain/theatre.js';
import { WHO_CHECKLIST } from '../src/data/theatre.js';
import { equipmentItems } from '../src/data/equipment.js';
import { STARTING_PRICES } from '../src/data/prices.js';
import { makeAccount } from '../src/domain/staff.js';
import { STAFF } from '../src/roles.js';
import { makeDb, DOC, NURSE, PHARM, ADMIN, SURGEON, THEATRE_NURSE, ANAES } from './helpers.js';

installDom();

const NOW = new Date(2026, 11, 20, 8, 0);
const OTHER_NURSE = { id: 'nur-9', name: NURSE.name, role: 'nurse' };
const HOUR = 3_600_000;

function setup() {
  const made = makeDb(NOW);
  const { db, setNow } = made;
  const advance = ms => setNow(new Date(db.now().getTime() + ms));
  db.state.staff.push(...STAFF.map(a => makeAccount({ ...a, password: 'x', salt: 's' })));
  db.state.prices = structuredClone(STARTING_PRICES);
  db.state.stock = { icu: { dressing_pack: 12, gloves: 3 }, theatre: { suture_absorbable: 20 } };
  db.state.equipment = equipmentItems().map(item => ({ ...item, assignments: [] }));
  const patient = admitPatient(db, DOC, {
    name: 'Test Person', sex: 'F', dob: '1960-01-01', diagnosis: 'Sepsis', attending: DOC.name, unit: 'icu', bed: '3',
  });
  let renders = 0;
  const ctx = actor => ({ db, actor, rerender: () => { renders++; } });
  const tab = actor => { const r = root(); renderSupplies(ctx(actor), r, db.state.patients.find(p => p.id === patient.id)); return r; };
  const view = (fn, actor) => { const r = root(); fn(ctx(actor), r, {}); return r; };
  return { db, advance, patient, ctx, tab, view, renders: () => renders };
}

const clean = node => assert.doesNotMatch(node.textContent, /null|undefined|NaN/);
const reverses = node => buttons(node).filter(b => b.startsWith('Reverse'));

test('the chart has a Supplies & equipment tab', () => {
  assert.equal(TABS.supplies.label, 'Supplies & equipment');
});

test('tab: a pharmacist reads the lists and has no write controls', () => {
  const { db, patient, tab } = setup();
  logSupply(db, NURSE, patient.id, { itemId: 'dressing_pack', qty: 2 });
  assignEquipment(db, NURSE, patient.id, 'PUMP-01');
  const page = tab(PHARM);
  assert.deepEqual(buttons(page), []);
  assert.match(page.textContent, /Dressing pack/);
  assert.match(page.textContent, /PUMP-01/);
  clean(page);
  assert.deepEqual(buttons(tab(NURSE)), ['Log item', 'Reverse Dressing pack ×2', 'Assign equipment', 'Return PUMP-01', 'Reverse PUMP-01']);
});

test('tab: empty lists say so', () => {
  const { tab } = setup();
  const page = tab(PHARM);
  assert.match(page.textContent, /No supplies used\./);
  assert.match(page.textContent, /No equipment assigned\./);
});

test('tab: Reverse shows only for the person who logged, within 2 hours, on an admitted patient', () => {
  const { db, patient, tab, advance } = setup();
  logSupply(db, NURSE, patient.id, { itemId: 'dressing_pack', qty: 1 });
  assignEquipment(db, NURSE, patient.id, 'PUMP-01');
  assert.equal(reverses(tab(NURSE)).length, 2);
  assert.deepEqual(reverses(tab(OTHER_NURSE)), []);
  advance(2 * HOUR);
  assert.equal(reverses(tab(NURSE)).length, 2);
  advance(1000);
  assert.deepEqual(reverses(tab(NURSE)), []);
  advance(-HOUR);
  dischargePatient(db, DOC, patient.id, 'Home');
  assert.deepEqual(buttons(tab(NURSE)), []);
});

test('tab: a reversed use and assignment stay, flagged', () => {
  const { db, patient, tab } = setup();
  const use = logSupply(db, NURSE, patient.id, { itemId: 'dressing_pack', qty: 1 });
  reverseSupplyUse(db, NURSE, use);
  assignEquipment(db, NURSE, patient.id, 'PUMP-01');
  press(tab(NURSE), 'Reverse PUMP-01');
  const page = tab(NURSE);
  assert.equal(page.find(n => n.textContent === 'Reversed' && n.className.includes('chip')).length, 2);
  assert.deepEqual(buttons(page), ['Log item', 'Assign equipment']);
});

test('tab: every eligible assignment has Reverse, and it reverses that one only', () => {
  const { db, patient, tab, advance } = setup();
  assignEquipment(db, NURSE, patient.id, 'PUMP-01');
  returnEquipment(db, NURSE, 'PUMP-01');
  advance(60_000);
  const other = admitPatient(db, DOC, {
    name: 'Second Person', sex: 'M', dob: '1970-01-01', diagnosis: 'x', attending: DOC.name, unit: 'icu', bed: '4',
  });
  assignEquipment(db, NURSE, other.id, 'PUMP-01');
  assert.deepEqual(reverses(tab(NURSE)), ['Reverse PUMP-01']);
  press(tab(NURSE), 'Reverse PUMP-01');
  assert.ok(assignmentsFor(db, patient.id)[0].reversed);
  assert.equal(assignmentsFor(db, other.id)[0].reversed, null);
  assert.equal(assignmentsFor(db, other.id)[0].to, null);
});

test('tab: two assignments of one item to the patient each have their own Reverse', () => {
  const { db, patient, tab, advance } = setup();
  assignEquipment(db, NURSE, patient.id, 'PUMP-01');
  returnEquipment(db, NURSE, 'PUMP-01');
  advance(60_000);
  assignEquipment(db, NURSE, patient.id, 'PUMP-01');
  assert.deepEqual(reverses(tab(NURSE)), ['Reverse PUMP-01', 'Reverse PUMP-01']);
});

test('tab: a transfer while the log form is open changes the store it names', () => {
  const { db, patient, tab } = setup();
  const page = tab(NURSE);
  press(page, 'Log item');
  const form = formNamed(page, 'Log item');
  assert.match(form.textContent, /Taken from the ICU store/);
  transferPatient(db, DOC, patient.id, { unit: 'ward', bed: '9' });
  byTag(form, 'select')[0].value = 'gloves';
  form.emit('submit');
  assert.match(form.textContent, /Taken from the Ward store/);
  assert.doesNotMatch(form.textContent, /ICU store/);
});

test('tab: logging takes from the area store and a refusal shows inline', () => {
  const { db, tab, renders } = setup();
  const page = tab(NURSE);
  press(page, 'Log item');
  const form = formNamed(page, 'Log item');
  assert.match(form.textContent, /ICU store/);
  const [item] = byTag(form, 'select');
  const [qty] = byTag(form, 'input');
  item.value = 'gloves';
  qty.value = '4';
  form.emit('submit');
  assert.match(form.textContent, /Not enough Surgical gloves \(pair\) in ICU store/);
  qty.value = '3';
  form.emit('submit');
  assert.equal(db.state.stock.icu.gloves, 0);
  assert.equal(renders(), 1);
});

test('tab: assigning offers only free items of the chosen type', () => {
  const { db, patient, tab } = setup();
  assignEquipment(db, NURSE, patient.id, 'PUMP-01');
  const page = tab(NURSE);
  press(page, 'Assign equipment');
  const form = formNamed(page, 'Assign equipment');
  const [type, item] = byTag(form, 'select');
  type.value = 'pump';
  type.emit('change');
  assert.deepEqual(byTag(item, 'option').map(o => o.value).slice(0, 2), ['PUMP-02', 'PUMP-03']);
  form.emit('submit');
  assert.equal(assignmentsFor(db, patient.id).length, 2);
});

test('stock page: Low chip below the minimum, restock for admin only, refused for others', () => {
  const { db, view } = setup();
  const page = view(stockView, NURSE);
  assert.deepEqual(byTag(page, 'h2').map(h => h.textContent), ['ICU store', 'Ward store', 'ER store', 'Theatre store']);
  const [icu] = byTag(page, 'table');
  const rows = byTag(byTag(icu, 'tbody')[0], 'tr');
  const row = name => rows.find(r => byTag(r, 'td')[0].textContent === name);
  assert.match(row('Surgical gloves (pair)').textContent, /3Low/);
  assert.doesNotMatch(row('Dressing pack').textContent, /Low/);
  assert.deepEqual(buttons(page), []);
  clean(page);

  const admin = view(stockView, ADMIN);
  press(admin, 'Restock');
  const form = formNamed(admin, 'Restock');
  const [, item] = byTag(form, 'select');
  item.value = 'gloves';
  byTag(form, 'input')[0].value = '10';
  form.emit('submit');
  assert.equal(db.state.stock.icu.gloves, 13);

  for (const actor of [DOC, PHARM]) assert.match(view(stockView, actor).textContent, /Your role cannot view stock/);
});

test('equipment page: free or with whom; nurses and doctors return, admin only looks', () => {
  const { db, patient, view } = setup();
  assignEquipment(db, NURSE, patient.id, 'VENT-01');
  const page = view(equipmentView, DOC);
  const row = byTag(page, 'tr').find(r => r.textContent.startsWith('VENT-01'));
  assert.match(row.textContent, /Ventilator/);
  assert.match(row.textContent, /ICU bed 3 · Test Person/);
  assert.match(row.textContent, /2026-12-20 08:00/);
  assert.match(byTag(page, 'tr').find(r => r.textContent.startsWith('VENT-02')).textContent, /Free/);
  clean(page);
  assert.deepEqual(buttons(view(equipmentView, ADMIN)), []);
  press(page, 'Return VENT-01');
  assert.deepEqual(buttons(view(equipmentView, DOC)), []);
  assert.match(view(equipmentView, PHARM).textContent, /Your role cannot view equipment/);
});

test('prices page: grouped; admin only; a price with decimals or left blank is refused inline', () => {
  const { db, view } = setup();
  const page = view(pricesView, ADMIN);
  assert.equal(byTag(page, 'h2')[0].textContent, 'Bed');
  assert.match(page.textContent, /EGP 6,000/);
  clean(page);
  const form = formNamed(page, 'Price: ICU bed');
  const [box] = byTag(form, 'input');
  for (const bad of ['1.5', '']) {
    box.value = bad;
    form.emit('submit');
    assert.match(form.textContent, /Price must be a whole number from 0 to 10,000,000/);
    assert.equal(priceOf(db, 'bed:icu'), 6000);
  }
  box.value = '6500';
  form.emit('submit');
  assert.equal(priceOf(db, 'bed:icu'), 6500);
  assert.match(view(pricesView, NURSE).textContent, /Your role cannot view prices/);
});

test('case items block: from sign in, logged by theatre nurse or surgeon until sign out', () => {
  const { db, patient, ctx } = setup();
  const booked = bookCase(db, SURGEON, patient.id, {
    operationId: 'hernia', side: 'Right', urgency: 'Elective', theatreId: 'or1', date: '2026-12-20', anaesthesiaType: 'General',
    indication: 'Painful hernia', surgeonId: SURGEON.id, anaesthetistId: ANAES.id,
  });
  const theCase = () => db.state.cases.find(c => c.id === (booked.id ?? booked));
  const block = actor => caseItemsBlock(ctx(actor), theCase());
  assert.equal(block(THEATRE_NURSE), null);
  theCase().who.signIn.completeAt = NOW.toISOString();
  assert.match(block(THEATRE_NURSE).textContent, /Items used/);
  assert.deepEqual(buttons(block(SURGEON)), ['Log item']);
  assert.deepEqual(buttons(block(NURSE)), []);
  const open = block(THEATRE_NURSE);
  press(open, 'Log item');
  const form = formNamed(open, 'Log item');
  assert.match(form.textContent, /Theatre store/);
  byTag(form, 'select')[0].value = 'suture_absorbable';
  form.emit('submit');
  assert.equal(db.state.stock.theatre.suture_absorbable, 19);
  assert.deepEqual(buttons(block(THEATRE_NURSE)), ['Log item', 'Reverse Suture (absorbable) ×1']);
  theCase().who.timeOut.completeAt = NOW.toISOString();
  for (const item of WHO_CHECKLIST.signOut) tickWho(db, THEATRE_NURSE, theCase().id, 'signOut', item.id);
  assert.ok(theCase().who.signOut.completeAt);
  assert.deepEqual(buttons(block(THEATRE_NURSE)), ['Reverse Suture (absorbable) ×1']);
  clean(block(PHARM));
  // Once discharged the block is read-only, even before sign out.
  theCase().who.signOut.completeAt = null;
  dischargePatient(db, DOC, patient.id, 'Home');
  assert.deepEqual(buttons(block(THEATRE_NURSE)), []);
  assert.match(block(THEATRE_NURSE).textContent, /Suture \(absorbable\)/);
});

test('tab: with no free item of a type, the list says so and nothing is assigned', () => {
  const { db, patient, tab } = setup();
  for (const item of equipmentItems().filter(i => i.type === 'bipap')) assignEquipment(db, NURSE, patient.id, item.id);
  const page = tab(NURSE);
  press(page, 'Assign equipment');
  const form = formNamed(page, 'Assign equipment');
  const [type, item] = byTag(form, 'select');
  type.value = 'bipap';
  type.emit('change');
  assert.deepEqual(byTag(item, 'option').map(o => [o.value, o.textContent]), [['', 'None free']]);
  item.value = '';
  form.emit('submit');
  assert.match(form.textContent, /Choose an item/);
});

test('a refused Return or Reverse is scrolled into view', () => {
  const { db, patient, tab } = setup();
  assignEquipment(db, NURSE, patient.id, 'PUMP-01');
  const page = tab(NURSE);
  const proto = Object.getPrototypeOf(page);
  const original = proto.scrollIntoView;
  const scrolled = [];
  proto.scrollIntoView = function () { scrolled.push(this.textContent); };
  try {
    returnEquipment(db, NURSE, 'PUMP-01'); // returned elsewhere, so the button on screen is stale
    press(page, 'Return PUMP-01');
  } finally {
    proto.scrollIntoView = original;
  }
  assert.deepEqual(scrolled, ['PUMP-01 is not in use']);
});
