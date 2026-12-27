// Supplies used on patients and the stock of each area's store. Stock never goes below zero.
import { assertCan } from '../roles.js';
import { SUPPLIES, STORES } from '../data/supplies.js';
import { currentStay, getPatient, guardActive } from './patients.js';
import { openCase } from './theatre.js';
import { assertReversible, loggedBy } from './reversal.js';

const MAX_USE = 50;
const MAX_RESTOCK = 10_000;
const DEFAULT_MIN = 10;
const CASE_ROLES = ['theatre_nurse', 'surgeon'];

const supply = itemId => {
  const found = SUPPLIES.find(s => s.id === itemId);
  if (!found) throw new Error('Unknown item');
  return found;
};
const countIn = (st, store, itemId) => st.stock[store]?.[itemId] ?? 0;
const addStock = (st, store, itemId, qty) => { (st.stock[store] ??= {})[itemId] = countIn(st, store, itemId) + qty; };

function checkQty(qty, max) {
  if (!Number.isInteger(qty) || qty < 1 || qty > max) {
    throw new Error(`Quantity must be a whole number from 1 to ${max.toLocaleString('en-GB')}`);
  }
}

// The store of the area the patient is in. The unit ids are the store ids.
export const storeFor = patient => currentStay(patient).unit;

// The store of a use on a theatre case, after checking that this case and this person can take one.
function caseStore(db, actor, patientId, caseId) {
  const c = openCase(db, caseId);
  if (c.patientId !== patientId) throw new Error('Unknown case');
  if (!CASE_ROLES.includes(actor.role)) throw new Error(`Not permitted: ${actor.role} cannot log supplies on a case`);
  if (!c.who.signIn.completeAt || c.who.signOut.completeAt) throw new Error('Items are logged between sign in and sign out');
  return 'theatre';
}

export function logSupply(db, actor, patientId, { itemId, qty, caseId = null }) {
  assertCan(actor, 'logSupply');
  const patient = getPatient(db, patientId);
  guardActive(patient);
  const item = supply(itemId);
  checkQty(qty, MAX_USE);
  const store = caseId === null ? storeFor(patient) : caseStore(db, actor, patientId, caseId);
  if (countIn(db.state, store, itemId) < qty) throw new Error(`Not enough ${item.name} in ${STORES[store]}`);
  return db.commit(actor, 'supply-used', patientId, `Supply used: ${item.name} ×${qty}`, st => {
    const record = {
      id: db.id('su'), patientId, caseId, itemId, qty, store, at: db.now().toISOString(), by: loggedBy(actor), reversed: null,
    };
    addStock(st, store, itemId, -qty);
    st.supplyUses.push(record);
    return record.id;
  });
}

export function reverseSupplyUse(db, actor, useId) {
  assertCan(actor, 'logSupply');
  const use = db.state.supplyUses.find(u => u.id === useId);
  if (!use) throw new Error('Unknown supply use');
  guardActive(getPatient(db, use.patientId));
  assertReversible(use, use.at, actor, db.now());
  db.commit(actor, 'supply-reversed', use.patientId, `Supply use reversed: ${supply(use.itemId).name}`, st => {
    const record = st.supplyUses.find(u => u.id === useId);
    record.reversed = { at: db.now().toISOString(), by: loggedBy(actor) };
    addStock(st, record.store, record.itemId, record.qty);
  });
}

export function restock(db, actor, store, itemId, qty) {
  assertCan(actor, 'restock');
  if (!Object.hasOwn(STORES, store)) throw new Error('Unknown store');
  const item = supply(itemId);
  checkQty(qty, MAX_RESTOCK);
  db.commit(actor, 'restocked', null, `Restocked: ${item.name} ×${qty} (${STORES[store]})`, st => {
    addStock(st, store, itemId, qty);
  });
}

// Every item in every store.
export const stockLevels = db => Object.entries(STORES).flatMap(([store, storeLabel]) =>
  SUPPLIES.map(({ id, name }) => {
    const count = countIn(db.state, store, id);
    const min = db.state.stockMin[id] ?? DEFAULT_MIN;
    return { store, storeLabel, itemId: id, name, count, min, low: count < min };
  }));

// Copies, newest first; of two logged at the same time, the later one first.
const usesWhere = (db, wanted) => structuredClone(db.state.supplyUses.filter(wanted))
  .reverse().sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

export const suppliesFor = (db, patientId) => usesWhere(db, u => u.patientId === patientId);
export const suppliesForCase = (db, caseId) => usesWhere(db, u => u.caseId === caseId);
