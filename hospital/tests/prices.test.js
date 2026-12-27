import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, ADMIN, NURSE } from './helpers.js';
import { LAB_PANELS, IMAGING_STUDIES } from '../src/domain/catalog.js';
import { PROCEDURES } from '../src/data/procedures.js';
import { OPERATIONS, ANAESTHESIA_TYPES } from '../src/data/theatre.js';
import { PRICE_GROUPS, STARTING_PRICES } from '../src/data/prices.js';
import { SUPPLIES, STORES } from '../src/data/supplies.js';
import { EQUIPMENT_TYPES, equipmentItems } from '../src/data/equipment.js';
import { priceList, priceOf, setPrice } from '../src/domain/prices.js';
import { buildSeed } from '../src/seed.js';

const codes = () => [
  'bed:icu', 'bed:ward', 'visit:er', 'consult', 'med:dose', 'med:infusion', 'theatre:time', 'recovery', 'histo:specimen', 'histo:frozen',
  ...Object.keys(LAB_PANELS).map(k => `lab:${k}`),
  ...IMAGING_STUDIES.map(k => `img:${k}`),
  ...Object.keys(PROCEDURES).map(k => `proc:${k}`),
  ...Object.keys(OPERATIONS).map(k => `op:${k}`),
  ...ANAESTHESIA_TYPES.map(k => `anaes:${k}`),
  ...SUPPLIES.map(s => `sup:${s.id}`),
  ...Object.keys(EQUIPMENT_TYPES).map(k => `eq:${k}`),
];
const priced = () => {
  const made = makeDb();
  made.db.state.prices = structuredClone(STARTING_PRICES);
  return made;
};

test('every chargeable thing has exactly one starting price', () => {
  assert.deepEqual(STARTING_PRICES.map(p => p.code).sort(), codes().sort());
  assert.equal(new Set(STARTING_PRICES.map(p => p.code)).size, STARTING_PRICES.length);
  assert.equal(new Set(STARTING_PRICES.map(p => p.name)).size, STARTING_PRICES.length);
});

test('starting prices are whole EGP from 0 to 10,000,000, with a name, unit and known group', () => {
  const groups = PRICE_GROUPS.map(g => g.id);
  for (const p of STARTING_PRICES) {
    assert.ok(Number.isInteger(p.price) && p.price >= 0 && p.price <= 10_000_000, p.code);
    assert.ok(p.name && p.unit && groups.includes(p.group), p.code);
  }
});

test('price groups are in display order', () => {
  assert.deepEqual(PRICE_GROUPS.map(g => g.label), ['Bed', 'Lab', 'Imaging', 'Consult', 'Medicine', 'Procedure', 'Operation',
    'Theatre', 'Anaesthesia', 'Recovery', 'Histology', 'Supplies', 'Equipment']);
});

test('supplies, stores and equipment data', () => {
  assert.equal(SUPPLIES.length, 15);
  assert.equal(new Set(SUPPLIES.map(s => s.id)).size, SUPPLIES.length);
  assert.deepEqual(STORES, { icu: 'ICU store', ward: 'Ward store', er: 'ER store', theatre: 'Theatre store' });
  assert.deepEqual(Object.entries(EQUIPMENT_TYPES).map(([id, t]) => [id, t.label, t.count]), [['vent', 'Ventilator', 6],
    ['pump', 'Infusion pump', 12], ['monitor', 'Patient monitor', 10], ['bipap', 'BiPAP machine', 3], ['scd', 'Compression device', 6]]);
  const items = equipmentItems();
  assert.equal(items.length, 37);
  assert.equal(new Set(items.map(i => i.id)).size, 37);
  for (let n = 1; n <= 6; n++) assert.deepEqual(items.find(i => i.id === `VENT-0${n}`), { id: `VENT-0${n}`, type: 'vent' });
  assert.ok(items.some(i => i.id === 'PUMP-12') && items.some(i => i.id === 'MONITOR-10'));
});

test('priceList is a copy sorted by group order, then name; priceOf gives the price or null', () => {
  const { db } = priced();
  db.state.prices.reverse();
  const list = priceList(db);
  const order = PRICE_GROUPS.map(g => g.id);
  const keys = list.map(p => [order.indexOf(p.group), p.name]);
  assert.deepEqual(keys, [...keys].sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1])));
  assert.equal(list.length, STARTING_PRICES.length);
  list[0].price = -5;
  assert.notEqual(priceOf(db, list[0].code), -5);
  assert.equal(priceOf(db, 'bed:icu'), STARTING_PRICES.find(p => p.code === 'bed:icu').price);
  assert.equal(priceOf(db, 'lab:NOPE'), null);
});

test('admin changes a price; the audit names the item and no amount', () => {
  const { db } = priced();
  setPrice(db, ADMIN, 'bed:icu', 4321);
  assert.equal(priceOf(db, 'bed:icu'), 4321);
  const entry = db.state.audit.at(-1);
  assert.equal(entry.summary, `Price changed: ${db.state.prices.find(p => p.code === 'bed:icu').name}`);
  assert.doesNotMatch(entry.summary, /\d/);
  assert.equal(entry.patientId, null);
  setPrice(db, ADMIN, 'bed:icu', 0);
  assert.equal(priceOf(db, 'bed:icu'), 0);
  setPrice(db, ADMIN, 'bed:icu', 10_000_000);
  assert.equal(priceOf(db, 'bed:icu'), 10_000_000);
});

test('setPrice is audited as price-changed', () => {
  const { db } = makeDb();
  db.state.prices = structuredClone(STARTING_PRICES);
  setPrice(db, ADMIN, 'bed:icu', 4321);
  assert.equal(db.state.audit.at(-1).action, 'price-changed');
});

test('setPrice refusals leave the state unchanged', () => {
  const { db } = priced();
  const before = JSON.stringify(db.state);
  assert.throws(() => setPrice(db, NURSE, 'bed:icu', 100), { message: 'Not permitted: nurse cannot prices' });
  for (const bad of [1.5, -1, 10_000_001, NaN, '100', null, undefined]) {
    assert.throws(() => setPrice(db, ADMIN, 'bed:icu', bad), { message: 'Price must be a whole number from 0 to 10,000,000' }, String(bad));
  }
  assert.throws(() => setPrice(db, ADMIN, 'lab:NOPE', 100), { message: 'Unknown price lab:NOPE' });
  assert.equal(JSON.stringify(db.state), before);
});

test('seed: price list, stock in every store with some low, and every equipment item', () => {
  const state = buildSeed(new Date(2026, 11, 20, 9));
  assert.deepEqual(state.prices, STARTING_PRICES);
  assert.deepEqual(Object.keys(state.stock), Object.keys(STORES));
  assert.deepEqual(state.stockMin, Object.fromEntries(SUPPLIES.map(s => [s.id, 10])));
  let low = 0;
  for (const store of Object.values(state.stock)) {
    assert.deepEqual(Object.keys(store), SUPPLIES.map(s => s.id));
    for (const count of Object.values(store)) {
      assert.ok(Number.isInteger(count) && count >= 0);
      if (count < 10) low += 1;
    }
  }
  assert.ok(low >= 2 && low <= 10, `${low} low`);
  assert.deepEqual(state.equipment.map(({ id, type }) => ({ id, type })), equipmentItems());
});
