import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chargesFor, formatEGP } from '../src/domain/charges.js';
import { setPrice } from '../src/domain/prices.js';
import { admitPatient, transferPatient, dischargePatient } from '../src/domain/patients.js';
import { createOrder, resultLab, reportImaging, replyConsult } from '../src/domain/orders.js';
import { verifyMed, rejectMed, discontinueMed, recordDose } from '../src/domain/pharmacy.js';
import { bookCase, linkCaseConsent, answerPreop, setFastingTimes, tickWho, cancelCase } from '../src/domain/theatre.js';
import { triageExisting } from '../src/domain/er.js';
import { signConsent } from '../src/domain/consent.js';
import { logSupply, reverseSupplyUse } from '../src/domain/supplies.js';
import { assignEquipment, returnEquipment, reverseAssignment, assignmentsFor } from '../src/domain/equipment.js';
import { makeAccount } from '../src/domain/staff.js';
import { STAFF } from '../src/roles.js';
import { LAB_PANELS, IMAGING_STUDIES } from '../src/domain/catalog.js';
import { STARTING_PRICES, PRICE_GROUPS } from '../src/data/prices.js';
import { equipmentItems } from '../src/data/equipment.js';
import { PREOP_CHECKLIST, WHO_CHECKLIST, ABANDONED_BEFORE_START } from '../src/data/theatre.js';
import {
  makeDb, DOC, NURSE, SURGEON, ANAES, THEATRE_NURSE, ADMIN, PHARM, LAB, RAD, CARDIO,
} from './helpers.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const SIG = { w: 300, h: 120, paths: ['M10 10 L20 20'] };
const local = (day, hour, min = 0) => new Date(2026, 11, day, hour, min);
const iso = (day, hour, min = 0) => local(day, hour, min).toISOString();

function setup({ start = local(20, 8), unit = 'icu' } = {}) {
  const { db, setNow } = makeDb(start);
  db.state.staff.push(...STAFF.map(s => makeAccount({ ...s, password: 'x', salt: 's' })));
  db.state.prices = structuredClone(STARTING_PRICES);
  db.state.stock.icu = { gown: 20 };
  db.state.stock.ward = { gown: 20 };
  db.state.equipment = equipmentItems().map(i => ({ ...i, assignments: [] }));
  const pid = admitPatient(db, DOC, {
    name: 'Test Person', sex: 'F', dob: '1960-01-01', diagnosis: 'Gallstones', attending: DOC.name, unit, bed: '1',
  }).id;
  const patient = () => db.state.patients.find(p => p.id === pid);
  return { db, setNow, pid, patient };
}

const bill = s => chargesFor(s.db, s.pid);
const of = (s, code) => bill(s).lines.filter(l => l.code === code);
const qtys = (s, code) => of(s, code).map(l => l.qty);
const codes = s => bill(s).lines.map(l => l.code);

test('formatEGP groups thousands with no decimals', () => {
  assert.equal(formatEGP(1234567), 'EGP 1,234,567');
  assert.equal(formatEGP(1234), 'EGP 1,234');
  assert.equal(formatEGP(0), 'EGP 0');
});

test('bed days count local midnights, at least one', () => {
  for (const [from, to, days] of [
    [local(20, 23), local(21, 1), 1],
    [local(20, 10), local(20, 14), 1],
    [local(20, 10), local(23, 9), 3],
  ]) {
    const s = setup({ start: from });
    s.setNow(to);
    assert.deepEqual(qtys(s, 'bed:icu'), [days]);
    // The same once the stay is closed, however much later it is read.
    dischargePatient(s.db, DOC, s.pid, 'Home');
    s.setNow(local(29, 9));
    assert.deepEqual(qtys(s, 'bed:icu'), [days]);
  }
});

test('a transfer bills each unit separately, and a bed move within a unit does not add a day', () => {
  const s = setup();
  s.setNow(local(20, 10));
  transferPatient(s.db, DOC, s.pid, { unit: 'icu', bed: '2' });
  assert.deepEqual(qtys(s, 'bed:icu'), [1]);
  s.setNow(local(22, 11));
  transferPatient(s.db, DOC, s.pid, { unit: 'ward', bed: '9' });
  s.setNow(local(23, 9));
  assert.deepEqual(qtys(s, 'bed:icu'), [2]);
  assert.deepEqual(qtys(s, 'bed:ward'), [1]);
  assert.equal(of(s, 'bed:icu')[0].date, iso(20, 8));
  assert.equal(of(s, 'bed:ward')[0].date, iso(22, 11));
  assert.equal(of(s, 'bed:icu')[0].amount, 2 * of(s, 'bed:icu')[0].unitPrice);
});

test('ICU, ward and ICU again are three stays, each counted', () => {
  const s = setup();
  s.setNow(local(21, 9));
  transferPatient(s.db, DOC, s.pid, { unit: 'ward', bed: '9' });
  s.setNow(local(23, 9));
  transferPatient(s.db, DOC, s.pid, { unit: 'icu', bed: '2' });
  s.setNow(local(24, 9));
  assert.deepEqual(of(s, 'bed:icu').map(l => [l.date, l.qty]), [[iso(20, 8), 1], [iso(23, 9), 1]]);
  assert.deepEqual(of(s, 'bed:ward').map(l => [l.date, l.qty]), [[iso(21, 9), 2]]);
});

test('each ER episode is one visit, and ER time is not a bed day', () => {
  const s = setup({ unit: 'er' });
  const visit = arrivedAt => ({ arrivedAt });
  Object.assign(s.patient(), { erVisits: [visit(iso(18, 9))], er: visit(iso(20, 8)) });
  assert.deepEqual(of(s, 'visit:er').map(l => [l.date, l.qty]), [[iso(18, 9), 1], [iso(20, 8), 1]]);
  assert.deepEqual(codes(s), ['visit:er', 'visit:er']);
});

test('an ER stay that was never triaged is still a visit', () => {
  const s = setup({ unit: 'er' });
  s.setNow(local(20, 9));
  // A bed move within the ER is the same stay.
  transferPatient(s.db, DOC, s.pid, { unit: 'er', bed: '2' });
  s.setNow(local(20, 10));
  transferPatient(s.db, DOC, s.pid, { unit: 'ward', bed: '9' });
  s.setNow(local(21, 11));
  transferPatient(s.db, DOC, s.pid, { unit: 'er', bed: '1' });
  assert.deepEqual(of(s, 'visit:er').map(l => [l.date, l.qty]), [[iso(20, 8), 1], [iso(21, 11), 1]]);
  assert.deepEqual(qtys(s, 'bed:ward'), [1]);
});

test('a triaged ER visit is billed once, and an untriaged return to the ER again', () => {
  const s = setup({ unit: 'er' });
  triageExisting(s.db, NURSE, s.pid, { arrivalMode: 'Walk-in', complaint: 'Fever', level: 3 });
  assert.equal(of(s, 'visit:er').length, 1);
  s.setNow(local(20, 10));
  transferPatient(s.db, DOC, s.pid, { unit: 'ward', bed: '9' });
  assert.equal(of(s, 'visit:er').length, 1);
  s.setNow(local(21, 11));
  transferPatient(s.db, DOC, s.pid, { unit: 'er', bed: '1' });
  assert.deepEqual(of(s, 'visit:er').map(l => l.date), [iso(20, 8), iso(21, 11)]);
});

test('labs, imaging and consults are billed once finished, never when cancelled', () => {
  const s = setup();
  const panel = 'CBC';
  const study = IMAGING_STUDIES[0];
  const lab = createOrder(s.db, DOC, s.pid, { type: 'lab', details: { panel } });
  const img = createOrder(s.db, DOC, s.pid, { type: 'imaging', details: { study, indication: 'x' } });
  const con = createOrder(s.db, DOC, s.pid, { type: 'consult', details: { specialty: 'Cardiology', question: 'x' } });
  createOrder(s.db, DOC, s.pid, { type: 'lab', details: { panel: 'BMP' } });
  assert.deepEqual(codes(s), ['bed:icu']);
  s.setNow(local(20, 9));
  resultLab(s.db, LAB, lab.id, Object.fromEntries(LAB_PANELS[panel].map(t => [t.code, 1])));
  assert.deepEqual(of(s, `lab:${panel}`).map(l => [l.date, l.qty, l.sourceId, l.group]), [[iso(20, 9), 1, lab.id, 'lab']]);
  reportImaging(s.db, RAD, img.id, 'Normal');
  replyConsult(s.db, CARDIO, con.id, 'Seen');
  assert.equal(of(s, `img:${study}`).length, 1);
  assert.equal(of(s, 'consult').length, 1);
  // Discharge cancels the open order and keeps the finished ones once each.
  dischargePatient(s.db, DOC, s.pid, 'Home');
  assert.deepEqual(codes(s).sort(), ['bed:icu', 'consult', `img:${study}`, `lab:${panel}`].sort());
});

const medOrder = (s, extra = {}) => createOrder(s.db, DOC, s.pid, {
  type: 'med', details: { drug: 'Paracetamol', dose: '1 g', route: 'IV', frequency: '6-hourly', ...extra },
});

test('only given doses are billed, and stay billed once the order stops', () => {
  const s = setup();
  const order = medOrder(s);
  verifyMed(s.db, PHARM, order.id);
  recordDose(s.db, NURSE, order.id, { outcome: 'given' });
  recordDose(s.db, NURSE, order.id, { outcome: 'held', note: 'x' });
  recordDose(s.db, NURSE, order.id, { outcome: 'refused', note: 'x' });
  discontinueMed(s.db, DOC, order.id);
  rejectMed(s.db, PHARM, medOrder(s).id, 'No');
  assert.deepEqual(qtys(s, 'med:dose'), [1]);
  assert.deepEqual(of(s, 'med:infusion'), []);
});

const infusion = s => medOrder(s, { drug: 'Noradrenaline', continuous: true, startRate: 5 });

test('an infusion is billed for every local day it ran', () => {
  const s = setup({ start: local(20, 22) });
  const order = infusion(s);
  assert.deepEqual(of(s, 'med:infusion'), []);
  verifyMed(s.db, PHARM, order.id);
  assert.deepEqual(qtys(s, 'med:infusion'), [1]);
  s.setNow(local(21, 2));
  assert.deepEqual(qtys(s, 'med:infusion'), [2]);
  discontinueMed(s.db, DOC, order.id);
  s.setNow(local(25, 9));
  assert.deepEqual(of(s, 'med:infusion').map(l => [l.qty, l.date]), [[2, iso(20, 22)]]);
});

test('an infusion stopped at midnight does not count the new day; one never running is not billed', () => {
  const s = setup({ start: local(20, 22) });
  const order = infusion(s);
  verifyMed(s.db, PHARM, order.id);
  const other = infusion(s);
  verifyMed(s.db, PHARM, other.id);
  discontinueMed(s.db, DOC, other.id);
  s.setNow(local(21, 0));
  discontinueMed(s.db, DOC, order.id);
  assert.deepEqual(of(s, 'med:infusion').map(l => [l.sourceId, l.qty]), [[order.id, 1]]);
});

test('a procedure is billed once done, not while planned or when abandoned', () => {
  const s = setup();
  const proc = (id, status, extra) => ({ id, patientId: s.pid, procedureId: 'cvc', status, ...extra });
  s.db.state.procedures.push(
    proc('pr-1', 'done', { done: { endAt: iso(20, 9), recordedAt: iso(20, 10) } }),
    proc('pr-2', 'abandoned'), proc('pr-3', 'planned'), proc('pr-4', 'timeout'),
  );
  assert.deepEqual(of(s, 'proc:cvc').map(l => [l.sourceId, l.date, l.qty]), [['pr-1', iso(20, 9), 1]]);
});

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
  setFastingTimes(s.db, NURSE, c.id, { lastFood: iso(20, 0), lastFluid: iso(20, 5) });
  for (const item of PREOP_CHECKLIST) answerPreop(s.db, NURSE, c.id, item.id, 'Yes');
  return c;
}
const tickPhase = (s, c, phase) => {
  for (const item of WHO_CHECKLIST[phase]) tickWho(s.db, THEATRE_NURSE, c.id, phase, item.id);
};
const caseCodes = s => bill(s).lines.filter(l => ['operation', 'theatre', 'anaesthesia', 'recovery'].includes(l.group)).map(l => l.code);
const record = (s, c) => s.db.state.cases.find(x => x.id === c.id);

test('a case is billed once signed out: operation, theatre time, anaesthesia, then recovery', () => {
  const s = setup();
  const c = theatreCase(s);
  tickPhase(s, c, 'signIn');
  tickPhase(s, c, 'timeOut');
  assert.deepEqual(caseCodes(s), []);
  s.setNow(local(20, 9, 1));
  tickPhase(s, c, 'signOut');
  assert.deepEqual(caseCodes(s), ['op:lap_chole', 'theatre:time', 'anaes:General']);
  assert.deepEqual(qtys(s, 'theatre:time'), [3]);
  assert.equal(of(s, 'theatre:time')[0].date, iso(20, 9, 1));
  record(s, c).recovery = { arrivedAt: iso(20, 9, 10) };
  assert.deepEqual(of(s, 'recovery').map(l => [l.date, l.qty]), [[iso(20, 9, 10), 1]]);
  // The operation noted as performed is the one billed.
  record(s, c).note = { operationPerformed: 'laparotomy' };
  assert.deepEqual(caseCodes(s), ['op:laparotomy', 'theatre:time', 'anaes:General', 'recovery']);
});

test('theatre time is at least one half hour, and an abandoned operation has no operation line', () => {
  const s = setup();
  const c = theatreCase(s);
  tickPhase(s, c, 'signIn');
  record(s, c).note = { operationPerformed: ABANDONED_BEFORE_START };
  tickPhase(s, c, 'signOut');
  assert.deepEqual(caseCodes(s), ['theatre:time', 'anaes:General']);
  assert.deepEqual(qtys(s, 'theatre:time'), [1]);
});

test('a case cut off by discharge bills theatre time to the discharge and the anaesthetic only', () => {
  const s = setup();
  const c = theatreCase(s);
  tickPhase(s, c, 'signIn');
  record(s, c).note = { operationPerformed: 'lap_chole' };
  s.setNow(local(20, 9, 1));
  assert.deepEqual(caseCodes(s), []);
  dischargePatient(s.db, DOC, s.pid, 'Home');
  s.setNow(local(25, 9));
  assert.deepEqual(caseCodes(s), ['theatre:time', 'anaes:General']);
  assert.deepEqual(of(s, 'theatre:time').map(l => [l.qty, l.date, l.sourceId]), [[3, iso(20, 9, 1), c.id]]);
});

test('a case cut off by discharge is at least one half hour, and one never signed in is not billed', () => {
  const s = setup();
  const c = theatreCase(s);
  tickPhase(s, c, 'signIn');
  theatreCase(s);
  dischargePatient(s.db, DOC, s.pid, 'Home');
  assert.deepEqual(caseCodes(s), ['theatre:time', 'anaes:General']);
  assert.deepEqual(qtys(s, 'theatre:time'), [1]);
});

test('a cancelled case is not billed', () => {
  const s = setup();
  const c = theatreCase(s);
  cancelCase(s.db, SURGEON, c.id, 'Patient unfit');
  assert.deepEqual(caseCodes(s), []);
});

test('specimens are billed once received, frozen sections once they have a result', () => {
  const s = setup();
  s.db.state.histology.push({ id: 'hr-1', patientId: s.pid }, { id: 'hr-2', patientId: 'someone-else' });
  const specimen = (id, requestId, extra) => ({ id, requestId, frozen: false, received: null, frozenResult: null, ...extra });
  s.db.state.specimens.push(
    specimen('sp-1', 'hr-1'),
    specimen('sp-2', 'hr-1', { received: { at: iso(20, 10) } }),
    specimen('sp-3', 'hr-1', { frozen: true, received: { at: iso(20, 11) } }),
    specimen('sp-4', 'hr-1', { frozen: true, frozenResult: { at: iso(20, 12) } }),
    specimen('sp-5', 'hr-2', { received: { at: iso(20, 10) } }),
  );
  assert.deepEqual(of(s, 'histo:specimen').map(l => [l.sourceId, l.date]), [['sp-2', iso(20, 10)], ['sp-3', iso(20, 11)]]);
  assert.deepEqual(of(s, 'histo:frozen').map(l => [l.sourceId, l.date]), [['sp-4', iso(20, 12)]]);
});

test('supplies are billed by quantity unless reversed', () => {
  const s = setup();
  const kept = logSupply(s.db, NURSE, s.pid, { itemId: 'gown', qty: 3 });
  reverseSupplyUse(s.db, NURSE, logSupply(s.db, NURSE, s.pid, { itemId: 'gown', qty: 2 }));
  assert.deepEqual(of(s, 'sup:gown').map(l => [l.sourceId, l.qty, l.amount, l.date]), [[kept, 3, 135, iso(20, 8)]]);
});

test('equipment is billed per started 24 hours, open or returned, unless reversed', () => {
  const s = setup();
  assignEquipment(s.db, NURSE, s.pid, 'VENT-02');
  reverseAssignment(s.db, NURSE, assignmentsFor(s.db, s.pid)[0].id);
  assignEquipment(s.db, NURSE, s.pid, 'VENT-01');
  assert.deepEqual(qtys(s, 'eq:vent'), [1]);
  s.setNow(local(21, 8));
  assert.deepEqual(qtys(s, 'eq:vent'), [1]);
  s.setNow(local(21, 9));
  assert.deepEqual(qtys(s, 'eq:vent'), [2]);
  returnEquipment(s.db, NURSE, 'VENT-01');
  s.setNow(local(28, 9));
  assert.deepEqual(of(s, 'eq:vent').map(l => [l.qty, l.date]), [[2, iso(20, 8)]]);
});

test('reversing an earlier assignment leaves the next patient with the item billed', () => {
  const s = setup();
  assignEquipment(s.db, NURSE, s.pid, 'VENT-01');
  const [wrong] = assignmentsFor(s.db, s.pid);
  returnEquipment(s.db, NURSE, 'VENT-01');
  const b = admitPatient(s.db, DOC, {
    name: 'Second Person', sex: 'M', dob: '1970-01-01', diagnosis: 'x', attending: DOC.name, unit: 'icu', bed: '2',
  }).id;
  assignEquipment(s.db, NURSE, b, 'VENT-01');
  const [right] = assignmentsFor(s.db, b);
  assert.deepEqual(chargesFor(s.db, b).lines.filter(l => l.code === 'eq:vent').map(l => l.sourceId), [right.id]);
  reverseAssignment(s.db, NURSE, wrong.id);
  assert.deepEqual(of(s, 'eq:vent'), []);
  assert.equal(chargesFor(s.db, b).lines.filter(l => l.code === 'eq:vent').length, 1);
  assert.equal(assignmentsFor(s.db, b)[0].to, null);
  assert.equal(assignmentsFor(s.db, b)[0].reversed, null);
});

test('a code with no price is shown unpriced at zero, and prices are read live', () => {
  const s = setup();
  logSupply(s.db, NURSE, s.pid, { itemId: 'gown', qty: 2 });
  setPrice(s.db, ADMIN, 'bed:icu', 100);
  s.db.state.prices = s.db.state.prices.filter(p => p.code !== 'sup:gown');
  const [line] = of(s, 'sup:gown');
  assert.deepEqual([line.name, line.group, line.priced, line.unitPrice, line.amount], ['Gown', 'supplies', false, null, 0]);
  assert.equal(of(s, 'bed:icu')[0].amount, 100);
  assert.equal(bill(s).total, 100);
  setPrice(s.db, ADMIN, 'bed:icu', 0);
  assert.deepEqual([of(s, 'bed:icu')[0].priced, of(s, 'bed:icu')[0].unitPrice], [true, 0]);
});

test('totals by group in display order, lines by date then group, and nothing is written', () => {
  const s = setup();
  logSupply(s.db, NURSE, s.pid, { itemId: 'gown', qty: 2 });
  assignEquipment(s.db, NURSE, s.pid, 'PUMP-01');
  const before = JSON.stringify(s.db.state);
  const { lines, groups, total } = bill(s);
  assert.equal(JSON.stringify(s.db.state), before);
  assert.deepEqual(lines.map(l => l.group), ['bed', 'supplies', 'equipment']);
  assert.deepEqual(groups, [
    { id: 'bed', label: 'Bed', total: 6000 },
    { id: 'supplies', label: 'Supplies', total: 90 },
    { id: 'equipment', label: 'Equipment', total: 200 },
  ]);
  assert.equal(total, 6290);
  assert.ok(groups.every(g => PRICE_GROUPS.some(p => p.id === g.id)));
});

test('every line has a unique key, with its case and its unit stay', () => {
  const s = setup();
  s.db.state.stock.theatre = { gown: 20 };
  const order = medOrder(s);
  verifyMed(s.db, PHARM, order.id);
  recordDose(s.db, NURSE, order.id, { outcome: 'given' });
  recordDose(s.db, NURSE, order.id, { outcome: 'given' });
  const drip = infusion(s);
  verifyMed(s.db, PHARM, drip.id);
  const lab = createOrder(s.db, DOC, s.pid, { type: 'lab', details: { panel: 'CBC' } });
  resultLab(s.db, LAB, lab.id, Object.fromEntries(LAB_PANELS.CBC.map(t => [t.code, 1])));
  const c = theatreCase(s);
  tickPhase(s, c, 'signIn');
  const caseUse = logSupply(s.db, THEATRE_NURSE, s.pid, { itemId: 'gown', qty: 1, caseId: c.id });
  tickPhase(s, c, 'timeOut');
  tickPhase(s, c, 'signOut');
  record(s, c).recovery = { arrivedAt: iso(20, 8) };
  const bedUse = logSupply(s.db, NURSE, s.pid, { itemId: 'gown', qty: 1 });
  assignEquipment(s.db, NURSE, s.pid, 'PUMP-01');
  const [assignment] = assignmentsFor(s.db, s.pid);
  s.db.state.procedures.push({ id: 'pr-1', patientId: s.pid, procedureId: 'cvc', status: 'done', done: { endAt: iso(20, 9) } });
  s.db.state.histology.push({ id: 'hr-1', patientId: s.pid });
  s.db.state.specimens.push(
    { id: 'sp-1', requestId: 'hr-1', frozen: true, received: { at: iso(20, 10) }, frozenResult: { at: iso(20, 11) } });
  s.setNow(local(21, 9));
  transferPatient(s.db, DOC, s.pid, { unit: 'ward', bed: '9' });
  s.setNow(local(23, 9));
  transferPatient(s.db, DOC, s.pid, { unit: 'icu', bed: '2' });
  s.setNow(local(24, 9));

  const { lines } = bill(s);
  const keys = lines.map(l => l.key);
  assert.equal(new Set(keys).size, keys.length);
  const doses = s.db.state.doses.map(d => `dose|${d.id}`);
  assert.deepEqual([...keys].sort(), [
    `bed:icu|${iso(20, 8)}`, `bed:ward|${iso(21, 9)}`, `bed:icu|${iso(23, 9)}`,
    `order|${lab.id}`, ...doses, `inf|${drip.id}`, 'proc|pr-1',
    ...['op:lap_chole', 'theatre:time', 'anaes:General', 'recovery'].map(code => `case|${c.id}|${code}`),
    'specimen|sp-1|histo:specimen', 'specimen|sp-1|histo:frozen',
    `sup|${caseUse}`, `sup|${bedUse}`, `eq|${assignment.id}`,
  ].sort());
  const caseKeys = keys.filter(k => k.startsWith('case|') || k === `sup|${caseUse}`);
  for (const line of lines) {
    assert.equal(line.caseId, caseKeys.includes(line.key) ? c.id : null, line.key);
    assert.equal(line.stayFrom, line.key.startsWith('bed:') ? line.key.split('|')[1] : null, line.key);
  }
});

test('an ER visit is keyed on its arrival, or on the stay if never triaged', () => {
  const s = setup({ unit: 'er' });
  s.setNow(local(20, 9));
  transferPatient(s.db, DOC, s.pid, { unit: 'er', bed: '2' });
  transferPatient(s.db, DOC, s.pid, { unit: 'ward', bed: '9' });
  s.setNow(local(21, 11));
  transferPatient(s.db, DOC, s.pid, { unit: 'er', bed: '1' });
  s.patient().erVisits = [{ arrivedAt: iso(18, 9), leftAt: iso(18, 12) }];
  assert.deepEqual(of(s, 'visit:er').map(l => l.key),
    [`visit:er|${iso(18, 9)}`, `visit:er|${iso(20, 8)}`, `visit:er|${iso(21, 11)}`]);
});

test('an open stay keeps its key as it grows', () => {
  const s = setup();
  assignEquipment(s.db, NURSE, s.pid, 'VENT-01');
  const drip = infusion(s);
  verifyMed(s.db, PHARM, drip.id);
  const before = bill(s).lines;
  const [assignment] = assignmentsFor(s.db, s.pid);
  assert.deepEqual(before.map(l => l.key).sort(), [`bed:icu|${iso(20, 8)}`, `eq|${assignment.id}`, `inf|${drip.id}`].sort());
  s.setNow(local(23, 9));
  const after = bill(s).lines;
  assert.deepEqual(after.map(l => l.key), before.map(l => l.key));
  assert.deepEqual(before.map(l => l.qty), [1, 1, 1]);
  assert.ok(after.every(l => l.qty > 1), JSON.stringify(after.map(l => l.qty)));
});
