import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb, DOC, NURSE } from './helpers.js';
import { admitPatient } from '../src/domain/patients.js';
import { startEvent, endEvent } from '../src/domain/bundles.js';
import { deviceDay, devicesFor, deviceText } from '../src/domain/devices.js';
import { DEVICES, EVENT_TYPES } from '../src/data/bundles.js';

const d = (day, h, m = 0) => new Date(2026, 11, day, h, m);
const input = { name: 'A B', sex: 'F', dob: '1970-01-01', diagnosis: 'x', attending: 'Dr Q', unit: 'icu', bed: 'I1' };
const setup = () => {
  const ctx = makeDb(d(20, 8));
  return { ...ctx, p: admitPatient(ctx.db, DOC, input) };
};

test('device definitions', () => {
  assert.deepEqual(Object.fromEntries(Object.entries(DEVICES).map(([k, v]) => [k, [v.short, v.reviewAfterDays]])), {
    intubated: ['ETT', 7], central_line: ['CVC', 7], urinary_catheter: ['IDC', 3], arterial_line: ['Art', 7], feeding_tube: ['NGT', 14],
  });
  assert.equal(EVENT_TYPES.find(e => e.id === 'arterial_line').label, 'Arterial line');
  assert.equal(EVENT_TYPES.find(e => e.id === 'feeding_tube').label, 'Feeding tube (NG/OG)');
  assert.deepEqual(DEVICES.feeding_tube.sites, ['NG', 'OG', 'NJ']);
});

test('startEvent stores site and insertedAt, bundles start at record time', () => {
  const { db, p } = setup();
  const insertedAt = d(17, 8);
  const event = startEvent(db, NURSE, p.id, 'central_line', { site: 'R IJ', insertedAt });
  assert.equal(event.site, 'R IJ');
  assert.equal(event.insertedAt, insertedAt.toISOString());
  assert.equal(event.at, d(20, 8).toISOString());
  assert.equal(db.state.bundleInstances.find(i => i.bundleId === 'clabsi').startedAt, d(20, 8).toISOString());
});

test('startEvent defaults: null site, insertedAt = record time', () => {
  const { db, p } = setup();
  const event = startEvent(db, NURSE, p.id, 'arterial_line');
  assert.equal(event.site, null);
  assert.equal(event.insertedAt, event.at);
  assert.equal(db.state.audit.at(-1).summary, 'Event started: Arterial line');
});

test('startEvent refuses unknown site, future insertedAt, insertedAt older than 14 days', () => {
  const { db, p } = setup();
  const before = db.state.audit.length;
  const start = (type, opts) => () => startEvent(db, NURSE, p.id, type, opts);
  assert.throws(start('central_line', { site: 'left ear' }), /Unknown site/);
  assert.throws(start('sepsis', { site: 'R IJ' }), /Unknown site/);
  assert.throws(start('central_line', { insertedAt: d(20, 8, 1) }), /Insertion time cannot be in the future/);
  assert.throws(start('central_line', { insertedAt: d(6, 7, 59) }), /Insertion time cannot be more than 14 days ago/);
  assert.throws(start('central_line', { insertedAt: 'nonsense' }), /Invalid insertion time/);
  assert.equal(db.state.audit.length, before);
  assert.equal(db.state.events.length, 0);
  assert.doesNotThrow(start('central_line', { insertedAt: d(6, 8) }));
});

test('deviceDay counts calendar days from 1', () => {
  const event = { insertedAt: d(19, 16).toISOString() };
  assert.equal(deviceDay(event, d(20, 8)), 2);
  assert.equal(deviceDay(event, d(19, 16)), 1);
});

test('devicesFor flags review at reviewAfterDays, lists active devices only in insertion order', () => {
  const { db, p } = setup();
  startEvent(db, NURSE, p.id, 'urinary_catheter', { insertedAt: d(18, 9) });
  startEvent(db, NURSE, p.id, 'central_line', { site: 'R IJ', insertedAt: d(17, 9) });
  startEvent(db, NURSE, p.id, 'sepsis');
  const art = startEvent(db, NURSE, p.id, 'arterial_line');
  endEvent(db, NURSE, art.id);
  const list = devicesFor(db, p.id, d(20, 8));
  assert.deepEqual(list.map(x => x.type), ['central_line', 'urinary_catheter']);
  assert.deepEqual(list[1], {
    id: list[1].id, type: 'urinary_catheter', label: 'Urinary catheter in place', short: 'IDC', site: null,
    insertedAt: d(18, 9).toISOString(), day: 3, review: true,
  });
  assert.equal(devicesFor(db, p.id, d(19, 8)).find(x => x.type === 'urinary_catheter').review, false);
});

test('deviceText formats', () => {
  assert.equal(deviceText({ short: 'CVC', site: 'R IJ', day: 3, review: false }), 'CVC R IJ d3');
  assert.equal(deviceText({ short: 'IDC', site: null, day: 3, review: true }), 'IDC d3 · review');
  assert.equal(deviceText({ short: 'CVC', site: 'R IJ', day: 8, review: true }), 'CVC R IJ d8 · review');
});

test('audit summary includes site', () => {
  const { db, p } = setup();
  startEvent(db, NURSE, p.id, 'central_line', { site: 'R IJ' });
  assert.equal(db.state.audit.at(-1).summary, 'Event started: Central line (R IJ)');
});
