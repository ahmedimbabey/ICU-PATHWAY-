import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, emptyState } from '../src/db.js';
import { makeDb } from './helpers.js';

const KEY = 'hospital-prototype:v1';
const seed = () => ({ version: 9, seq: 0, patients: [], notes: [], vitals: [], orders: [], doses: [], bundleInstances: [], ticks: [], events: [], audit: [], staff: [], drafts: [], handoverNotes: [], fluids: [], ventSettings: [], infusionRates: [], obsOverrides: [], escalations: [], riskAssessments: [], consents: [], procedures: [], cases: [], histology: [], specimens: [], histologySeq: {}, prices: [], stock: {}, stockMin: {}, supplyUses: [], equipment: [], preapprovals: [], voids: [], manualLines: [], invoices: [], payments: [], invoiceSeq: {}, receiptSeq: {}, anaesthetics: [] });
const now = () => new Date('2026-12-20T08:00:00Z');
const fakeStorage = (initial = null) => {
  const s = { data: initial, sets: [], getItem: () => s.data, setItem: (k, v) => { s.sets.push(k); s.data = v; } };
  return s;
};
const actor = { id: 'doc-1', name: 'Dr Test', role: 'doctor' };

test('loads seed when storage empty, and saves it', () => {
  const storage = fakeStorage();
  const db = createDb({ storage, now, seed });
  assert.deepEqual(db.state, seed());
  assert.equal(storage.sets[0], KEY);
  assert.equal(db.saveError, null);
});

test('reseeds when stored JSON is corrupt or version differs', () => {
  for (const bad of ['{bad', '{"version":0}', 'null', '[]']) {
    const db = createDb({ storage: fakeStorage(bad), now, seed });
    assert.deepEqual(db.state, seed(), bad);
  }
});

test('loads valid stored state', () => {
  const stored = { ...seed(), seq: 7 };
  const db = createDb({ storage: fakeStorage(JSON.stringify(stored)), now, seed });
  assert.equal(db.state.seq, 7);
});

test('commit appends audit entry with actor, action, patientId and returns mutate result', () => {
  const storage = fakeStorage();
  const db = createDb({ storage, now, seed });
  const out = db.commit(actor, 'note', 'p-1', 'Added note', st => { st.notes.push({ id: 'n-1' }); return 42; });
  assert.equal(out, 42);
  assert.equal(db.state.notes.length, 1);
  assert.equal(db.state.audit.length, 1);
  const a = db.state.audit[0];
  assert.deepEqual(a.actor, { name: 'Dr Test', role: 'doctor' });
  assert.equal(a.action, 'note');
  assert.equal(a.patientId, 'p-1');
  assert.equal(a.summary, 'Added note');
  assert.equal(a.at, now().toISOString());
  assert.ok(a.id);
  assert.equal(JSON.parse(storage.data).audit.length, 1);
});

test('commit leaves state untouched when mutate throws', () => {
  const db = createDb({ storage: fakeStorage(), now, seed });
  const before = JSON.stringify(db.state);
  assert.throws(() => db.commit(actor, 'x', null, 's', st => { st.notes.push({}); st.seq = 99; throw new Error('boom'); }), /boom/);
  assert.equal(JSON.stringify(db.state), before);
  assert.equal(db.state.audit.length, 0);
});

test('save failure keeps state in memory and sets saveError', () => {
  const storage = fakeStorage();
  const db = createDb({ storage, now, seed });
  storage.setItem = () => { const e = new Error('full'); e.name = 'QuotaExceededError'; throw e; };
  db.commit(actor, 'note', null, 's', st => { st.notes.push({ id: 'n-1' }); });
  assert.equal(db.state.notes.length, 1);
  assert.ok(db.saveError);
});

test('saveError clears after a later successful save', () => {
  const storage = fakeStorage();
  const db = createDb({ storage, now, seed });
  const ok = storage.setItem;
  storage.setItem = () => { throw new Error('blocked'); };
  db.commit(actor, 'a', null, 's', () => {});
  assert.ok(db.saveError);
  storage.setItem = ok;
  db.commit(actor, 'a', null, 's', () => {});
  assert.equal(db.saveError, null);
});

test('null storage works in memory', () => {
  const db = createDb({ storage: null, now, seed });
  db.commit(actor, 'a', null, 's', st => { st.notes.push({}); });
  assert.equal(db.state.notes.length, 1);
  assert.equal(db.saveError, null);
});

test('storage whose getItem throws reseeds', () => {
  const storage = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  const db = createDb({ storage, now, seed });
  assert.deepEqual(db.state, seed());
  assert.ok(db.saveError);
});

test('id() yields unique prefixed ids', () => {
  const db = createDb({ storage: null, now, seed });
  assert.equal(db.id('p'), 'p-1');
  assert.equal(db.id('p'), 'p-2');
  assert.equal(db.id('n'), 'n-3');
  assert.equal(db.state.seq, 3);
});

test('reset restores the seed and saves', () => {
  const storage = fakeStorage();
  const db = createDb({ storage, now, seed });
  db.commit(actor, 'a', null, 's', st => { st.notes.push({}); });
  db.reset();
  assert.deepEqual(db.state, seed());
  assert.deepEqual(JSON.parse(storage.data), seed());
});

test('commit accepts a function for patientId, resolved from mutate result', () => {
  const db = createDb({ storage: null, now, seed });
  db.commit(actor, 'admit', r => r, 'x', () => 'p-9');
  assert.equal(db.state.audit.at(-1).patientId, 'p-9');
});

test('reseeds when stored state has the right version but missing/invalid parts', () => {
  for (const bad of ['{"version":1}', JSON.stringify({ ...seed(), patients: {} }), JSON.stringify({ ...seed(), seq: 'x' }),
    JSON.stringify({ ...seed(), audit: undefined }), JSON.stringify({ ...seed(), seq: null })]) {
    const db = createDb({ storage: fakeStorage(bad), now, seed });
    assert.deepEqual(db.state, seed(), bad);
  }
});

test('load reseeds state without a staff array', () => {
  const old = JSON.stringify({ ...emptyState(), staff: undefined, seq: 7 });
  let seeded = 0;
  const db = createDb({ storage: fakeStorage(old), now, seed: () => { seeded += 1; return emptyState(); } });
  assert.equal(seeded, 1);
  assert.equal(db.state.seq, 0);
});

test('load reseeds state without a drafts array', () => {
  const old = JSON.stringify({ ...emptyState(), drafts: undefined, seq: 7 });
  let seeded = 0;
  const db = createDb({ storage: fakeStorage(old), now, seed: () => { seeded += 1; return emptyState(); } });
  assert.equal(seeded, 1);
  assert.equal(db.state.seq, 0);
});

test('load reseeds state without a handoverNotes array', () => {
  const old = JSON.stringify({ ...emptyState(), handoverNotes: undefined, seq: 7 });
  let seeded = 0;
  const db = createDb({ storage: fakeStorage(old), now, seed: () => { seeded += 1; return emptyState(); } });
  assert.equal(seeded, 1);
  assert.equal(db.state.seq, 0);
});

test('state missing fluids/ventSettings/infusionRates reseeds', () => {
  for (const key of ['fluids', 'ventSettings', 'infusionRates']) {
    assert.deepEqual(emptyState()[key], [], key);
    const old = JSON.stringify({ ...emptyState(), [key]: undefined, seq: 7 });
    const db = createDb({ storage: fakeStorage(old), now, seed: emptyState });
    assert.equal(db.state.seq, 0, key);
  }
});

test('rollback: false commits in place, for seed building', () => {
  const db = createDb({ storage: null, now, seed, rollback: false });
  const state = db.state;
  db.commit(actor, 'x', null, 'ok', st => { st.patients.push({ id: db.id('p') }); });
  assert.equal(db.state, state);
  assert.deepEqual(state.patients, [{ id: 'p-1' }]);
  assert.deepEqual(state.audit.map(a => a.id), ['a-2']);
});

test('a stored version-1 state is replaced by the seed', () => {
  const storage = fakeStorage(JSON.stringify({ ...seed(), version: 1, seq: 7 }));
  const db = createDb({ storage, now, seed });
  assert.deepEqual(db.state, seed());
  assert.deepEqual(JSON.parse(storage.data), seed());
  assert.equal(emptyState().version, 9);
});

test('a stored version-2 state is replaced by the seed', () => {
  const storage = fakeStorage(JSON.stringify({ ...seed(), version: 2, seq: 7 }));
  const db = createDb({ storage, now, seed });
  assert.deepEqual(db.state, seed());
});

test('a stored version-3 state is replaced by the seed, once', () => {
  const storage = fakeStorage(JSON.stringify({ ...seed(), version: 3, seq: 7 }));
  assert.deepEqual(createDb({ storage, now, seed }).state, seed());
  let seeded = 0;
  createDb({ storage, now, seed: () => { seeded += 1; return seed(); } });
  assert.equal(seeded, 0);
});

test('a stored version-4 state is replaced by the seed, once', () => {
  const storage = fakeStorage(JSON.stringify({ ...seed(), version: 4, seq: 7 }));
  assert.deepEqual(createDb({ storage, now, seed }).state, seed());
  assert.deepEqual(JSON.parse(storage.data), seed());
});

test('emptyState has the consent and procedure arrays, and a state missing one reseeds', () => {
  for (const key of ['consents', 'procedures', 'cases', 'histology', 'specimens']) {
    assert.deepEqual(emptyState()[key], [], key);
    const old = JSON.stringify({ ...emptyState(), [key]: undefined, seq: 7 });
    const db = createDb({ storage: fakeStorage(old), now, seed: emptyState });
    assert.equal(db.state.seq, 0, key);
  }
});

test('emptyState has the ward arrays, and a state missing one reseeds', () => {
  for (const key of ['obsOverrides', 'escalations', 'riskAssessments']) {
    assert.deepEqual(emptyState()[key], [], key);
    const old = JSON.stringify({ ...emptyState(), [key]: undefined, seq: 7 });
    const db = createDb({ storage: fakeStorage(old), now, seed: emptyState });
    assert.equal(db.state.seq, 0, key);
  }
});

test('log() is refused outside a commit', () => {
  const { db } = makeDb();
  const actor = { name: 'A', role: 'nurse' };
  const refused = () => assert.throws(() => db.log(actor, 'x', null, 'X'), { message: 'log() must be called inside commit' });
  refused();
  db.commit(actor, 'ok', null, 'Ok', () => db.log(actor, 'x', null, 'X'));
  refused();
  assert.throws(() => db.commit(actor, 'bad', null, 'Bad', () => { throw new Error('boom'); }), { message: 'boom' });
  refused();
  assert.deepEqual(db.state.audit.map(a => a.summary), ['X', 'Ok']);
});

const STALE = { message: 'Changed in another tab — reloaded' };

test('a stale db refuses to save, reloads, and keeps what the other one wrote', () => {
  const storage = fakeStorage();
  const a = createDb({ storage, now, seed });
  const b = createDb({ storage, now, seed });
  b.commit(actor, 'consent-withdrawn', 'p-1', 'Withdrawn', st => { st.consents.push({ id: 'c-b' }); });
  const written = storage.data;
  let ran = false;
  assert.throws(() => a.commit(actor, 'note', 'p-1', 'Stale', () => { ran = true; }), STALE);
  assert.equal(ran, false);
  assert.equal(storage.data, written);
  assert.deepEqual(a.state, JSON.parse(written));
  a.commit(actor, 'note', 'p-1', 'Again', st => { st.notes.push({ id: 'n-a' }); });
  const saved = JSON.parse(storage.data);
  assert.deepEqual([saved.consents.length, saved.notes.length, saved.audit.map(x => x.summary)], [1, 1, ['Withdrawn', 'Again']]);
});

test('a reset in another tab is noticed even when the counter is the same', () => {
  const storage = fakeStorage();
  let n = 0;
  const numbered = () => ({ ...seed(), staff: [{ id: `seed-${++n}` }] });
  const a = createDb({ storage, now, seed: numbered });
  const b = createDb({ storage, now, seed: numbered });
  b.reset();
  assert.throws(() => a.commit(actor, 'note', null, 's', () => {}), STALE);
  assert.equal(a.state.staff[0].id, 'seed-2');
});

test('reload picks up another tab’s save, and says whether there was one', () => {
  const storage = fakeStorage();
  const a = createDb({ storage, now, seed });
  const b = createDb({ storage, now, seed });
  assert.equal(a.reload(), false);
  b.commit(actor, 'note', null, 's', st => { st.notes.push({ id: 'n' }); });
  assert.equal(a.reload(), true);
  assert.equal(a.state.notes.length, 1);
  assert.equal(a.reload(), false);
  storage.data = null;
  assert.equal(a.reload(), false);
  storage.data = '{bad';
  assert.equal(a.reload(), false);
  assert.equal(a.state.notes.length, 1);
});

test('after a failed save the next commit still goes through', () => {
  const storage = fakeStorage();
  const db = createDb({ storage, now, seed });
  const set = storage.setItem;
  storage.setItem = () => { throw new Error('quota'); };
  db.commit(actor, 'note', null, 'one', () => {});
  assert.match(db.saveError, /quota/);
  storage.setItem = set;
  db.commit(actor, 'note', null, 'two', () => {});
  assert.equal(JSON.parse(storage.data).audit.length, 2);
});

test('a stored version-5 state is replaced by the seed, once', () => {
  const storage = fakeStorage(JSON.stringify({ ...seed(), version: 5, seq: 7 }));
  assert.deepEqual(createDb({ storage, now, seed }).state, seed());
  assert.deepEqual(JSON.parse(storage.data), seed());
});

test('a state without the specimen number counters reseeds', () => {
  for (const histologySeq of [undefined, null, [], 3]) {
    const storage = fakeStorage(JSON.stringify({ ...seed(), histologySeq, seq: 7 }));
    assert.deepEqual(createDb({ storage, now, seed }).state, seed());
  }
});

test('a stored version-6 state is replaced by the seed, once', () => {
  const storage = fakeStorage(JSON.stringify({ ...seed(), version: 6, seq: 7 }));
  assert.deepEqual(createDb({ storage, now, seed }).state, seed());
  assert.deepEqual(JSON.parse(storage.data), seed());
});

test('emptyState has the price, stock and equipment keys, and a state missing one reseeds', () => {
  assert.equal(emptyState().version, 9);
  for (const [key, empty] of Object.entries({ prices: [], stock: {}, stockMin: {}, supplyUses: [], equipment: [] })) {
    assert.deepEqual(emptyState()[key], empty, key);
    const old = JSON.stringify({ ...emptyState(), [key]: undefined, seq: 7 });
    assert.equal(createDb({ storage: fakeStorage(old), now, seed: emptyState }).state.seq, 0, key);
  }
});

test('a stored version-7 state is replaced by the seed, once', () => {
  const storage = fakeStorage(JSON.stringify({ ...seed(), version: 7, seq: 7 }));
  assert.deepEqual(createDb({ storage, now, seed }).state, seed());
  assert.deepEqual(JSON.parse(storage.data), seed());
});

test('emptyState has the finance keys, and a state missing one reseeds', () => {
  assert.equal(emptyState().version, 9);
  const keys = { preapprovals: [], voids: [], manualLines: [], invoices: [], payments: [], invoiceSeq: {}, receiptSeq: {} };
  for (const [key, empty] of Object.entries(keys)) {
    assert.deepEqual(emptyState()[key], empty, key);
    const old = JSON.stringify({ ...emptyState(), [key]: undefined, seq: 7 });
    assert.equal(createDb({ storage: fakeStorage(old), now, seed: emptyState }).state.seq, 0, key);
  }
});

test('emptyState has the anaesthesia records, and a state missing them reseeds', () => {
  assert.equal(emptyState().version, 9);
  assert.deepEqual(emptyState().anaesthetics, []);
  const old = JSON.stringify({ ...emptyState(), anaesthetics: undefined, seq: 7 });
  assert.equal(createDb({ storage: fakeStorage(old), now, seed: emptyState }).state.seq, 0);
});

test('a stored version-8 state is replaced by the seed, once', () => {
  const storage = fakeStorage(JSON.stringify({ ...seed(), version: 8, seq: 7 }));
  assert.deepEqual(createDb({ storage, now, seed }).state, seed());
  assert.deepEqual(JSON.parse(storage.data), seed());
});
