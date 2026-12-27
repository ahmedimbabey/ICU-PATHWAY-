import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  storeFor, logSupply, reverseSupplyUse, restock, stockLevels, suppliesFor, suppliesForCase,
} from '../src/domain/supplies.js';
import { bookCase, linkCaseConsent, answerPreop, setFastingTimes, tickWho, cancelCase } from '../src/domain/theatre.js';
import { signConsent } from '../src/domain/consent.js';
import { admitPatient, transferPatient, dischargePatient } from '../src/domain/patients.js';
import { makeAccount } from '../src/domain/staff.js';
import { STAFF } from '../src/roles.js';
import { SUPPLIES, STORES } from '../src/data/supplies.js';
import { PREOP_CHECKLIST, WHO_CHECKLIST } from '../src/data/theatre.js';
import { makeDb, DOC, NURSE, SURGEON, ANAES, THEATRE_NURSE, ADMIN, PHARM } from './helpers.js';

const START = new Date(2026, 11, 20, 8, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const SIG = { w: 300, h: 120, paths: ['M10 10 L20 20'] };
const at = ms => new Date(START.getTime() + ms).toISOString();

function setup(unit = 'icu') {
  const { db, setNow } = makeDb(START);
  db.state.staff.push(...STAFF.map(s => makeAccount({ ...s, password: 'x', salt: 's' })));
  for (const store of Object.keys(STORES)) db.state.stock[store] = Object.fromEntries(SUPPLIES.map(s => [s.id, 20]));
  let bed = 0;
  const admit = (u = unit) => admitPatient(db, DOC, {
    name: `Test Person ${++bed}`, sex: 'F', dob: '1960-01-01', diagnosis: 'Gallstones', attending: DOC.name, unit: u, bed: String(bed),
  }).id;
  return { db, setNow, admit, pid: admit(), clock: ms => setNow(new Date(START.getTime() + ms)) };
}

function refused(s, fn, message) {
  const before = JSON.stringify(s.db.state);
  assert.throws(fn, message ? { message } : Error);
  assert.equal(JSON.stringify(s.db.state), before);
}
const lastAudit = s => s.db.state.audit.at(-1);
const use = (s, extra = {}, actor = NURSE, pid = s.pid) =>
  logSupply(s.db, actor, pid, { itemId: 'dressing_pack', qty: 2, ...extra });
const count = (s, store, itemId = 'dressing_pack') => s.db.state.stock[store][itemId];

const form = extra => ({
  risks: [], benefits: [], alternatives: [], type: 'Patient', capacity: true, consenter: { name: 'Test Person', signature: SIG },
  witness: { name: 'Wit Ness', signature: SIG }, doctorSignature: SIG, ...extra,
});

function theatreCase(s) {
  const c = bookCase(s.db, SURGEON, s.pid, {
    operationId: 'lap_chole', urgency: 'Elective', theatreId: 'or1', date: '2026-12-20', anaesthesiaType: 'General',
    indication: 'Gallstones', surgeonId: 'sur-1', anaesthetistId: 'ana-1',
  });
  linkCaseConsent(s.db, SURGEON, c.id, 'surgical',
    signConsent(s.db, SURGEON, s.pid, form({ kind: 'surgical', procedureId: c.operationId, side: c.side, additional: [] })).id);
  linkCaseConsent(s.db, ANAES, c.id, 'anaesthesia',
    signConsent(s.db, ANAES, s.pid, form({ kind: 'anaesthesia', anaesthesiaType: 'General' })).id);
  setFastingTimes(s.db, NURSE, c.id, { lastFood: at(-8 * HOUR), lastFluid: at(-3 * HOUR) });
  for (const item of PREOP_CHECKLIST) answerPreop(s.db, NURSE, c.id, item.id, 'Yes');
  return c;
}
const tickPhase = (s, c, phase) => {
  for (const item of WHO_CHECKLIST[phase]) tickWho(s.db, THEATRE_NURSE, c.id, phase, item.id);
};

test('storeFor follows the current unit', () => {
  const s = setup();
  const patient = () => s.db.state.patients.find(p => p.id === s.pid);
  assert.equal(storeFor(patient()), 'icu');
  transferPatient(s.db, DOC, s.pid, { unit: 'ward', bed: '9' });
  assert.equal(storeFor(patient()), 'ward');
  transferPatient(s.db, DOC, s.pid, { unit: 'er', bed: '2' });
  assert.equal(storeFor(patient()), 'er');
});

test('logging takes from the store of the current unit and records the use', () => {
  const s = setup();
  const id = use(s);
  assert.equal(count(s, 'icu'), 18);
  assert.equal(count(s, 'ward'), 20);
  assert.deepEqual(s.db.state.supplyUses, [{
    id, patientId: s.pid, caseId: null, itemId: 'dressing_pack', qty: 2, store: 'icu', at: at(0),
    by: { name: NURSE.name, role: 'nurse' }, reversed: null,
  }]);
  assert.equal(lastAudit(s).summary, 'Supply used: Dressing pack ×2');
  assert.equal(lastAudit(s).patientId, s.pid);
});

test('quantities, items, roles and stock are checked before anything changes', () => {
  const s = setup();
  for (const qty of [0, 51, 1.5, -1, NaN, null, '2']) {
    refused(s, () => use(s, { qty }), 'Quantity must be a whole number from 1 to 50');
  }
  refused(s, () => use(s, { itemId: 'nothing' }), 'Unknown item');
  refused(s, () => use(s, {}, PHARM), 'Not permitted: pharmacist cannot logSupply');
  s.db.state.stock.icu.dressing_pack = 1;
  refused(s, () => use(s), 'Not enough Dressing pack in ICU store');
  delete s.db.state.stock.icu.dressing_pack;
  refused(s, () => use(s, { qty: 1 }), 'Not enough Dressing pack in ICU store');
  s.db.state.stock.icu.dressing_pack = 50;
  use(s, { qty: 50 });
  assert.equal(count(s, 'icu'), 0);
  dischargePatient(s.db, DOC, s.pid, 'Home');
  refused(s, () => use(s, { qty: 1 }), 'Patient is discharged');
});

test('a case use is allowed only between sign in and sign out, by theatre nurse or surgeon', () => {
  const s = setup('ward');
  const c = theatreCase(s);
  const window = 'Items are logged between sign in and sign out';
  refused(s, () => use(s, { caseId: c.id }, THEATRE_NURSE), window);
  tickPhase(s, c, 'signIn');
  for (const actor of [NURSE, ANAES, DOC]) {
    refused(s, () => use(s, { caseId: c.id }, actor), `Not permitted: ${actor.role} cannot log supplies on a case`);
  }
  const id = use(s, { caseId: c.id }, THEATRE_NURSE);
  use(s, { caseId: c.id, qty: 1 }, SURGEON);
  assert.equal(count(s, 'theatre'), 17);
  assert.equal(count(s, 'ward'), 20);
  const record = s.db.state.supplyUses.find(u => u.id === id);
  assert.equal(record.store, 'theatre');
  assert.equal(record.caseId, c.id);
  const other = s.admit('ward');
  refused(s, () => use(s, { caseId: c.id }, THEATRE_NURSE, other), 'Unknown case');
  refused(s, () => use(s, { caseId: 'cs-none' }, THEATRE_NURSE), 'Unknown case');
  s.db.state.stock.theatre.dressing_pack = 1;
  refused(s, () => use(s, { caseId: c.id }, THEATRE_NURSE), 'Not enough Dressing pack in Theatre store');
  tickPhase(s, c, 'timeOut');
  s.db.state.cases[0].who.signOut.completeAt = at(0);
  refused(s, () => use(s, { caseId: c.id, qty: 1 }, THEATRE_NURSE), window);
});

test('a cancelled case takes no items', () => {
  const s = setup('ward');
  const c = theatreCase(s);
  cancelCase(s.db, SURGEON, c.id, 'Patient declined');
  refused(s, () => use(s, { caseId: c.id }, THEATRE_NURSE), 'Case is cancelled');
});

test('reversal puts stock back, keeps the record flagged and happens once', () => {
  const s = setup();
  const id = use(s);
  s.clock(2 * HOUR);
  reverseSupplyUse(s.db, NURSE, id);
  assert.equal(count(s, 'icu'), 20);
  assert.equal(s.db.state.supplyUses.length, 1);
  assert.deepEqual(s.db.state.supplyUses[0].reversed, { at: at(2 * HOUR), by: { name: NURSE.name, role: 'nurse' } });
  assert.equal(lastAudit(s).summary, 'Supply use reversed: Dressing pack');
  assert.equal(lastAudit(s).patientId, s.pid);
  refused(s, () => reverseSupplyUse(s.db, NURSE, id), 'Already reversed');
});

test('reversal is refused for another user, after 2 hours, or once discharged', () => {
  const s = setup();
  const id = use(s);
  refused(s, () => reverseSupplyUse(s.db, DOC, id), 'Only the person who logged it can reverse it');
  refused(s, () => reverseSupplyUse(s.db, { ...NURSE, name: 'Nurse Other' }, id), 'Only the person who logged it can reverse it');
  refused(s, () => reverseSupplyUse(s.db, PHARM, id), 'Not permitted: pharmacist cannot logSupply');
  refused(s, () => reverseSupplyUse(s.db, NURSE, 'su-none'), 'Unknown supply use');
  s.clock(2 * HOUR + MIN);
  refused(s, () => reverseSupplyUse(s.db, NURSE, id), 'Too late to reverse (2 hours)');
  s.clock(HOUR);
  dischargePatient(s.db, DOC, s.pid, 'Home');
  refused(s, () => reverseSupplyUse(s.db, NURSE, id), 'Patient is discharged');
});

test('restock is for admin, whole 1 to 10,000', () => {
  const s = setup();
  restock(s.db, ADMIN, 'icu', 'dressing_pack', 20);
  assert.equal(count(s, 'icu'), 40);
  assert.equal(lastAudit(s).summary, 'Restocked: Dressing pack ×20 (ICU store)');
  assert.equal(lastAudit(s).patientId, null);
  delete s.db.state.stock.er.gown;
  restock(s.db, ADMIN, 'er', 'gown', 10000);
  assert.equal(count(s, 'er', 'gown'), 10000);
  for (const qty of [0, 10001, 2.5, null]) {
    refused(s, () => restock(s.db, ADMIN, 'icu', 'gown', qty), 'Quantity must be a whole number from 1 to 10,000');
  }
  refused(s, () => restock(s.db, ADMIN, 'attic', 'gown', 1), 'Unknown store');
  refused(s, () => restock(s.db, ADMIN, 'constructor', 'gown', 1), 'Unknown store');
  refused(s, () => restock(s.db, ADMIN, 'icu', 'nothing', 1), 'Unknown item');
  refused(s, () => restock(s.db, NURSE, 'icu', 'gown', 1), 'Not permitted: nurse cannot restock');
});

test('stockLevels lists every item in every store and marks those below the minimum', () => {
  const s = setup();
  s.db.state.stockMin = { gown: 25 };
  s.db.state.stock.icu.dressing_pack = 9;
  s.db.state.stock.icu.gloves = 10;
  delete s.db.state.stock.icu.swabs_pack;
  const levels = stockLevels(s.db);
  assert.equal(levels.length, Object.keys(STORES).length * SUPPLIES.length);
  const row = id => levels.find(r => r.store === 'icu' && r.itemId === id);
  assert.deepEqual(row('dressing_pack'), {
    store: 'icu', storeLabel: 'ICU store', itemId: 'dressing_pack', name: 'Dressing pack', count: 9, min: 10, low: true,
  });
  assert.equal(row('gloves').low, false);
  assert.deepEqual([row('gown').min, row('gown').low], [25, true]);
  assert.deepEqual([row('swabs_pack').count, row('swabs_pack').low], [0, true]);
});

test('suppliesFor and suppliesForCase give copies, newest first', () => {
  const s = setup('ward');
  const c = theatreCase(s);
  tickPhase(s, c, 'signIn');
  const first = use(s);
  const second = use(s, { caseId: c.id }, THEATRE_NURSE);
  s.clock(MIN);
  const third = use(s, { caseId: c.id }, THEATRE_NURSE);
  use(s, {}, NURSE, s.admit('ward'));
  assert.deepEqual(suppliesFor(s.db, s.pid).map(u => u.id), [third, second, first]);
  assert.deepEqual(suppliesForCase(s.db, c.id).map(u => u.id), [third, second]);
  const before = JSON.stringify(s.db.state);
  suppliesFor(s.db, s.pid)[0].by.name = 'x';
  suppliesForCase(s.db, c.id)[0].qty = 99;
  assert.equal(JSON.stringify(s.db.state), before);
});
