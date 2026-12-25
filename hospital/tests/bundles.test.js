import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, DOC, NURSE, ADMIN, PHARM } from './helpers.js';
import { admitPatient, transferPatient, dischargePatient } from '../src/domain/patients.js';
import { BUNDLES, EVENT_TYPES } from '../src/data/bundles.js';
import {
  startEvent, endEvent, startBundle, endBundle, tickItem, bundleStatus, windowFor,
} from '../src/domain/bundles.js';

const d = (day, h, m = 0) => new Date(2026, 11, day, h, m);
const input = (over = {}) => ({
  name: 'Test Patient', sex: 'F', dob: '1960-04-02', diagnosis: 'Pneumonia', attending: 'Dr. Aldous Quill',
  unit: 'ward', bed: 'B1', ...over,
});
const active = (db, pid) => db.state.bundleInstances.filter(i => i.patientId === pid && i.endedAt === null).map(i => i.bundleId).sort();
const inst = (db, pid, bundleId) => db.state.bundleInstances.find(i => i.patientId === pid && i.bundleId === bundleId && i.endedAt === null);
const itemState = (db, pid, bundleId, itemId, now) =>
  bundleStatus(db, pid, now).find(s => s.bundle.id === bundleId).items.find(x => x.item.id === itemId).state;

test('every bundle is draft and has ≥1 item; every event trigger is a known EVENT_TYPE', () => {
  const eventIds = EVENT_TYPES.map(e => e.id);
  const units = ['er', 'ward', 'icu'];
  assert.equal(new Set(BUNDLES.map(b => b.id)).size, BUNDLES.length);
  for (const b of BUNDLES) {
    assert.equal(b.status, 'draft', b.id);
    assert.ok(b.items.length >= 1, b.id);
    assert.ok(b.units.length >= 1 && b.units.every(u => units.includes(u)), b.id);
    assert.ok(['shift', 'daily', 'once'].includes(b.frequency), b.id);
    if (b.frequency === 'once') assert.ok(b.dueMinutes > 0, b.id);
    if (b.trigger !== 'admission') assert.ok(eventIds.includes(b.trigger.event), b.id);
  }
  const sepsis = BUNDLES.find(b => b.id === 'sepsis-hour1');
  assert.deepEqual(sepsis.items.map(i => i.id), ['lactate', 'cultures', 'antibiotics', 'fluids', 'vasopressors']);
  assert.equal(sepsis.pathway, 'septic-shock-resuscitation');
});

test('admit to ICU starts dvt-prophylaxis and stress-ulcer only', () => {
  const { db } = makeDb(d(20, 8));
  const p = admitPatient(db, ADMIN, input({ unit: 'icu', bed: 'I1' }));
  assert.deepEqual(active(db, p.id), ['dvt-prophylaxis', 'stress-ulcer']);
  assert.equal(inst(db, p.id, 'dvt-prophylaxis').startedAt, d(20, 8).toISOString());
  assert.equal(db.state.audit.length, 1); // no separate audit entries for auto-started bundles
});

test('admit to ward starts falls, pressure-injury, vte-assessment; ER starts none', () => {
  const { db } = makeDb(d(20, 8));
  const w = admitPatient(db, ADMIN, input());
  assert.deepEqual(active(db, w.id), ['falls', 'pressure-injury', 'vte-assessment']);
  const e = admitPatient(db, ADMIN, input({ unit: 'er', bed: 'E1' }));
  assert.deepEqual(active(db, e.id), []);
});

test('startEvent intubated in ICU starts vap; endEvent ends it', () => {
  const { db, setNow } = makeDb(d(20, 8));
  const p = admitPatient(db, ADMIN, input({ unit: 'icu', bed: 'I1' }));
  setNow(d(20, 9));
  const ev = startEvent(db, NURSE, p.id, 'intubated');
  assert.equal(ev.type, 'intubated');
  assert.equal(ev.endedAt, null);
  assert.deepEqual(ev.by, { name: NURSE.name, role: NURSE.role });
  assert.deepEqual(active(db, p.id), ['dvt-prophylaxis', 'stress-ulcer', 'vap']);
  assert.equal(db.state.audit.at(-1).action, 'event-start');
  assert.throws(() => startEvent(db, NURSE, p.id, 'intubated'), /Event already active/);
  setNow(d(20, 10));
  endEvent(db, DOC, ev.id);
  assert.deepEqual(active(db, p.id), ['dvt-prophylaxis', 'stress-ulcer']);
  const vap = db.state.bundleInstances.find(i => i.bundleId === 'vap');
  assert.equal(vap.endedAt, d(20, 10).toISOString());
  assert.equal(vap.endedReason, 'event ended');
  assert.equal(db.state.events[0].endedAt, d(20, 10).toISOString());
  assert.equal(db.state.audit.at(-1).action, 'event-end');
  assert.throws(() => endEvent(db, DOC, ev.id), /Event already ended/);
});

test('event checks: unknown type, permission, no bundle in current unit', () => {
  const { db } = makeDb(d(20, 8));
  const p = admitPatient(db, ADMIN, input({ unit: 'er', bed: 'E1' }));
  assert.throws(() => startEvent(db, NURSE, p.id, 'gout'), /Unknown event gout/);
  assert.throws(() => startEvent(db, PHARM, p.id, 'sepsis'), /Not permitted: pharmacist cannot bundleEvent/);
  const ev = startEvent(db, NURSE, p.id, 'intubated'); // recorded, but no ER bundle for it
  assert.equal(db.state.events.length, 1);
  assert.deepEqual(active(db, p.id), []);
  assert.ok(ev.id);
});

test('sepsis-hour1 item is overdue 61 minutes after start if not ticked', () => {
  const { db, setNow } = makeDb(d(20, 8));
  const p = admitPatient(db, ADMIN, input({ unit: 'er', bed: 'E1' }));
  startEvent(db, DOC, p.id, 'sepsis');
  const s = bundleStatus(db, p.id, d(20, 9));
  assert.equal(s.length, 1);
  assert.equal(s[0].bundle.id, 'sepsis-hour1');
  assert.deepEqual(s[0].window, { start: d(20, 8), end: d(20, 9) });
  assert.ok(s[0].items.every(x => x.state === 'due'));
  setNow(d(20, 8, 30));
  tickItem(db, NURSE, inst(db, p.id, 'sepsis-hour1').id, 'lactate');
  const later = bundleStatus(db, p.id, d(20, 9, 1));
  assert.equal(later[0].items.find(x => x.item.id === 'lactate').state, 'done');
  assert.equal(later[0].items.find(x => x.item.id === 'cultures').state, 'overdue');
  // ticking late is allowed and shows done
  setNow(d(20, 9, 30));
  tickItem(db, NURSE, inst(db, p.id, 'sepsis-hour1').id, 'cultures');
  assert.equal(itemState(db, p.id, 'sepsis-hour1', 'cultures', d(20, 9, 31)), 'done');
});

test('shift item ticked at 18:00 is due again at 19:30', () => {
  const { db, setNow } = makeDb(d(20, 8));
  const p = admitPatient(db, ADMIN, input());
  setNow(d(20, 18));
  const t = tickItem(db, NURSE, inst(db, p.id, 'falls').id, 'i1');
  assert.equal(t.windowStart, d(20, 7).toISOString());
  assert.equal(t.at, d(20, 18).toISOString());
  assert.deepEqual(t.by, { name: NURSE.name, role: NURSE.role });
  assert.equal(itemState(db, p.id, 'falls', 'i1', d(20, 18, 30)), 'done');
  assert.equal(itemState(db, p.id, 'falls', 'i1', d(20, 19, 30)), 'due');
  assert.equal(db.state.audit.at(-1).action, 'tick');
});

test('shift item not ticked last shift nor this one is overdue', () => {
  const { db, setNow } = makeDb(d(20, 6));
  const p = admitPatient(db, ADMIN, input()); // started during night shift beginning 19:00 on the 19th
  // previous window (19th day shift) began before the instance started: does not count
  assert.equal(itemState(db, p.id, 'falls', 'i1', d(20, 6, 30)), 'due');
  // day shift on the 20th: previous window started before the instance → still due
  assert.equal(itemState(db, p.id, 'falls', 'i1', d(20, 10)), 'due');
  // night shift: previous (day) window started after the instance and had no tick → overdue
  assert.equal(itemState(db, p.id, 'falls', 'i1', d(20, 20)), 'overdue');
  // across midnight, 02:00 belongs to the night shift starting 19:00 on the 20th
  assert.equal(itemState(db, p.id, 'falls', 'i1', d(21, 2)), 'overdue');
  setNow(d(21, 2));
  const t = tickItem(db, NURSE, inst(db, p.id, 'falls').id, 'i1');
  assert.equal(t.windowStart, d(20, 19).toISOString());
  assert.equal(itemState(db, p.id, 'falls', 'i1', d(21, 6)), 'done');
  assert.equal(itemState(db, p.id, 'falls', 'i1', d(21, 8)), 'due'); // previous night window had a tick
});

test('daily window: dvt-prophylaxis tick at 06:00 counts for the day that started 07:00 the day before', () => {
  const { db, setNow } = makeDb(d(20, 8));
  const p = admitPatient(db, ADMIN, input({ unit: 'icu', bed: 'I1' }));
  setNow(d(21, 6));
  const t = tickItem(db, NURSE, inst(db, p.id, 'dvt-prophylaxis').id, 'i1');
  assert.equal(t.windowStart, d(20, 7).toISOString());
  assert.equal(itemState(db, p.id, 'dvt-prophylaxis', 'i2', d(21, 8)), 'due'); // prev day began before start
  assert.equal(itemState(db, p.id, 'dvt-prophylaxis', 'i2', d(22, 8)), 'overdue');
  assert.equal(itemState(db, p.id, 'dvt-prophylaxis', 'i1', d(21, 8)), 'due');
});

test('windowFor follows bundle frequency', () => {
  const byId = id => BUNDLES.find(b => b.id === id);
  const instance = { startedAt: d(20, 8).toISOString() };
  assert.deepEqual(windowFor(byId('falls'), instance, d(21, 2)), { start: d(20, 19), end: d(21, 7) });
  assert.deepEqual(windowFor(byId('cauti'), instance, d(21, 2)), { start: d(20, 7), end: d(21, 7) });
  assert.deepEqual(windowFor(byId('chest-pain'), instance, d(21, 2)), { start: d(20, 8), end: d(20, 8, 10) });
});

test('transfer ICU→ward mid-shift ends vap/dvt/stress-ulcer (reason transfer), keeps ticks, starts falls/pressure-injury/vte; cauti continues if catheter event active', () => {
  const { db, setNow } = makeDb(d(20, 8));
  const p = admitPatient(db, ADMIN, input({ unit: 'icu', bed: 'I1' }));
  startEvent(db, NURSE, p.id, 'intubated');
  startEvent(db, NURSE, p.id, 'urinary_catheter');
  const cauti = inst(db, p.id, 'cauti');
  setNow(d(20, 9));
  tickItem(db, NURSE, inst(db, p.id, 'vap').id, 'i1');
  tickItem(db, NURSE, cauti.id, 'i1');
  setNow(d(20, 12));
  transferPatient(db, DOC, p.id, { unit: 'ward', bed: 'W1' });
  assert.deepEqual(active(db, p.id), ['cauti', 'falls', 'pressure-injury', 'vte-assessment']);
  for (const id of ['vap', 'dvt-prophylaxis', 'stress-ulcer']) {
    const i = db.state.bundleInstances.find(x => x.bundleId === id);
    assert.equal(i.endedAt, d(20, 12).toISOString(), id);
    assert.equal(i.endedReason, 'transfer', id);
  }
  assert.equal(inst(db, p.id, 'cauti').id, cauti.id); // same instance continues
  assert.equal(db.state.ticks.length, 2);
  assert.equal(inst(db, p.id, 'falls').startedAt, d(20, 12).toISOString());
  assert.equal(db.state.audit.at(-1).action, 'transfer');
  // cauti tick from the ICU still counts in the ward in the same window
  assert.equal(itemState(db, p.id, 'cauti', 'i1', d(20, 13)), 'done');
  // intubated event persists: back to ICU restarts vap as a new instance
  setNow(d(20, 14));
  transferPatient(db, DOC, p.id, { unit: 'icu', bed: 'I2' });
  assert.deepEqual(active(db, p.id), ['cauti', 'dvt-prophylaxis', 'stress-ulcer', 'vap']);
  assert.equal(db.state.bundleInstances.filter(x => x.bundleId === 'vap').length, 2);
  assert.equal(db.state.bundleInstances.find(x => x.bundleId === 'falls').endedReason, 'transfer');
});

test('discharge ends all instances', () => {
  const { db, setNow } = makeDb(d(20, 8));
  const p = admitPatient(db, ADMIN, input({ unit: 'icu', bed: 'I1' }));
  startEvent(db, NURSE, p.id, 'central_line');
  const clabsi = inst(db, p.id, 'clabsi');
  setNow(d(21, 10));
  dischargePatient(db, DOC, p.id, 'Home.');
  assert.deepEqual(active(db, p.id), []);
  assert.ok(db.state.bundleInstances.every(i => i.endedAt === d(21, 10).toISOString() && i.endedReason === 'discharge'));
  assert.deepEqual(bundleStatus(db, p.id, d(21, 11)), []);
  const before = db.state.audit.length;
  assert.throws(() => tickItem(db, NURSE, clabsi.id, 'i1'), /Patient is discharged/);
  assert.throws(() => startEvent(db, NURSE, p.id, 'sepsis'), /Patient is discharged/);
  assert.throws(() => endEvent(db, NURSE, db.state.events[0].id), /Patient is discharged/);
  assert.throws(() => startBundle(db, NURSE, p.id, 'falls'), /Patient is discharged/);
  assert.throws(() => endBundle(db, NURSE, clabsi.id), /Patient is discharged/);
  assert.equal(db.state.audit.length, before);
});

test('ticking twice in one window throws', () => {
  const { db, setNow } = makeDb(d(20, 8));
  const p = admitPatient(db, ADMIN, input());
  const id = inst(db, p.id, 'falls').id;
  tickItem(db, NURSE, id, 'i1');
  setNow(d(20, 18, 59));
  assert.throws(() => tickItem(db, DOC, id, 'i1'), /Already done this window/);
  assert.equal(db.state.ticks.length, 1);
  setNow(d(20, 19));
  tickItem(db, NURSE, id, 'i1'); // new window
  assert.equal(db.state.ticks.length, 2);
});

test('tick checks: permission, unknown item, ended instance', () => {
  const { db } = makeDb(d(20, 8));
  const p = admitPatient(db, ADMIN, input());
  const id = inst(db, p.id, 'falls').id;
  assert.throws(() => tickItem(db, PHARM, id, 'i1'), /Not permitted: pharmacist cannot tickBundle/);
  assert.throws(() => tickItem(db, NURSE, id, 'nope'), /Unknown item nope/);
  endBundle(db, NURSE, id);
  assert.throws(() => tickItem(db, NURSE, id, 'i1'), /Bundle is not active/);
  assert.equal(db.state.ticks.length, 0);
});

test('manual startBundle / endBundle', () => {
  const { db, setNow } = makeDb(d(20, 8));
  const p = admitPatient(db, ADMIN, input({ unit: 'er', bed: 'E1' }));
  assert.throws(() => startBundle(db, NURSE, p.id, 'falls'), /Bundle Falls prevention is not used in er/);
  assert.throws(() => startBundle(db, NURSE, p.id, 'nope'), /Unknown bundle nope/);
  const i = startBundle(db, NURSE, p.id, 'chest-pain');
  assert.equal(i.bundleId, 'chest-pain');
  assert.equal(i.endedAt, null);
  assert.equal(db.state.audit.at(-1).action, 'bundle-start');
  assert.throws(() => startBundle(db, NURSE, p.id, 'chest-pain'), /Bundle already active/);
  setNow(d(20, 8, 5));
  endBundle(db, DOC, i.id);
  const ended = db.state.bundleInstances.find(x => x.id === i.id);
  assert.equal(ended.endedReason, 'ended manually');
  assert.equal(ended.endedAt, d(20, 8, 5).toISOString());
  assert.equal(db.state.audit.at(-1).action, 'bundle-end');
  assert.throws(() => endBundle(db, DOC, i.id), /Bundle is not active/);
});

test('instances of a bundle no longer defined are skipped by status and ended on transfer', () => {
  const { db, setNow } = makeDb(d(20, 8));
  const p = admitPatient(db, ADMIN, input({ unit: 'icu', bed: 'I1' }));
  db.state.bundleInstances.push({ id: 'bi-old', patientId: p.id, bundleId: 'retired', startedAt: d(20, 8).toISOString(), endedAt: null });
  assert.deepEqual(bundleStatus(db, p.id, d(20, 9)).map(x => x.bundle.id), ['dvt-prophylaxis', 'stress-ulcer']);
  setNow(d(20, 10));
  transferPatient(db, DOC, p.id, { unit: 'ward', bed: 'W1' });
  assert.equal(db.state.bundleInstances.find(i => i.id === 'bi-old').endedReason, 'transfer');
});

test('bundleStatus returns copies ordered by start time then bundle order', () => {
  const { db, setNow } = makeDb(d(20, 8));
  const p = admitPatient(db, ADMIN, input({ unit: 'icu', bed: 'I1' }));
  setNow(d(20, 9));
  startEvent(db, NURSE, p.id, 'urinary_catheter');
  startEvent(db, NURSE, p.id, 'intubated');
  const s = bundleStatus(db, p.id, d(20, 10));
  assert.deepEqual(s.map(x => x.bundle.id), ['dvt-prophylaxis', 'stress-ulcer', 'vap', 'cauti']); // same start: BUNDLES order
  s[0].instance.endedAt = 'x';
  s[0].bundle.name = 'x';
  assert.equal(inst(db, p.id, 'dvt-prophylaxis').endedAt, null);
  assert.equal(BUNDLES.find(b => b.id === 'dvt-prophylaxis').name, 'DVT prophylaxis');
});
