import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from '../src/db.js';
import { buildSeed } from '../src/seed.js';
import { listUnit } from '../src/domain/patients.js';
import { queue } from '../src/domain/orders.js';
import { bundleStatus } from '../src/domain/bundles.js';
import { compliance } from '../src/domain/compliance.js';
import { allergyMatch } from '../src/domain/pharmacy.js';

const NOWS = [new Date(2026, 11, 20, 14, 30), new Date(2026, 11, 21, 3, 10)];
const dbAt = now => createDb({ storage: null, now: () => now, seed: buildSeed });

test('seed: 11 active patients (er 3, ward 4, icu 4) and 1 discharged', () => {
  for (const now of NOWS) {
    const db = dbAt(now);
    assert.deepEqual(['er', 'ward', 'icu'].map(u => listUnit(db, u).length), [3, 4, 4]);
    assert.equal(listUnit(db, 'discharged').length, 1);
    const d = listUnit(db, 'discharged')[0];
    assert.deepEqual(d.stays.map(s => s.unit), ['er', 'icu', 'ward']);
    const beds = listUnit(db, 'er').map(p => p.stays.at(-1).bed);
    assert.deepEqual(beds, ['ER1', 'ER2', 'ER3']);
  }
});

test('seed: every queue (pharmacy, lab, radiology, consult) is non-empty', () => {
  const db = dbAt(NOWS[0]);
  for (const q of ['pharmacy', 'lab', 'radiology', 'consult']) assert.ok(queue(db, q).length > 0, q);
  const pen = db.state.patients.find(p => allergyMatch('Piperacillin-tazobactam', p.allergies) && !p.dischargedAt);
  assert.ok(queue(db, 'pharmacy').some(o => o.patientId === pen.id && o.details.drug === 'Piperacillin-tazobactam'));
  const st = db.state.orders.map(o => o.status);
  for (const s of ['replied', 'reported', 'rejected', 'verified', 'resulted']) assert.ok(st.includes(s), s);
  assert.ok(db.state.orders.some(o => o.status === 'rejected' && o.rejectReason));
  const outcomes = db.state.doses.map(d => d.outcome);
  assert.ok(outcomes.includes('given') && outcomes.includes('held'));
});

test('seed: some bundle item is overdue at now, and compliance pct is between 50 and 99 for each unit', () => {
  for (const now of NOWS) {
    const db = dbAt(now);
    const overdue = db.state.patients.filter(p => !p.dischargedAt)
      .flatMap(p => bundleStatus(db, p.id, now)).flatMap(s => s.items).filter(i => i.state === 'overdue');
    assert.ok(overdue.length > 0);
    for (const u of compliance(db, now).byUnit) assert.ok(u.pct >= 50 && u.pct <= 99, `${u.unit} ${u.pct}`);
  }
});

test('seed: is deterministic for a fixed now (JSON equal across two calls)', () => {
  assert.equal(JSON.stringify(buildSeed(NOWS[0])), JSON.stringify(buildSeed(NOWS[0])));
});

test('seed: audit has an entry for every patient admission, nothing is dated after now', () => {
  const now = NOWS[0];
  const s = buildSeed(now);
  const admits = s.audit.filter(a => a.action === 'admit').map(a => a.patientId);
  assert.deepEqual(admits.sort(), s.patients.map(p => p.id).sort());
  assert.ok(s.audit.every(a => Date.parse(a.at) <= now.getTime()));
});

test('seed: each active patient has notes, vitals and a resulted lab; seeding is fast', () => {
  const t = performance.now();
  const s = buildSeed(NOWS[0]);
  assert.ok(performance.now() - t < 1000);
  for (const p of s.patients.filter(x => !x.dischargedAt)) {
    const kinds = new Set(s.notes.filter(n => n.patientId === p.id).map(n => `${n.kind}/${n.type}`));
    for (const k of ['doctor/admission', 'doctor/progress', 'nursing/shift']) assert.ok(kinds.has(k), `${p.name} ${k}`);
    assert.ok(s.vitals.some(v => v.patientId === p.id));
    assert.ok(s.orders.some(o => o.patientId === p.id && o.type === 'lab' && o.status === 'resulted'), p.name);
  }
});
