import { test } from 'node:test';
import assert from 'node:assert/strict';
import { news2, NEWS2_BANDS, latestNews2 } from '../src/domain/news2.js';
import { recordVitals } from '../src/domain/vitals.js';
import { admitPatient } from '../src/domain/patients.js';
import { makeDb, DOC, NURSE } from './helpers.js';

const BASE = { rr: 16, spo2: 98, sbp: 120, hr: 70, temp: 37.0, gcs: 15 };
const set = over => ({ ...BASE, ...over });

test('news2 scores each parameter at every band boundary', () => {
  const rows = [
    ['rr', 'rr', [[8, 3], [9, 1], [11, 1], [12, 0], [20, 0], [21, 2], [24, 2], [25, 3]]],
    ['spo2', 'spo2', [[91, 3], [92, 2], [93, 2], [94, 1], [95, 1], [96, 0]]],
    ['sbp', 'sbp', [[90, 3], [91, 2], [100, 2], [101, 1], [110, 1], [111, 0], [219, 0], [220, 3]]],
    ['hr', 'hr', [[40, 3], [41, 1], [50, 1], [51, 0], [90, 0], [91, 1], [110, 1], [111, 2], [130, 2], [131, 3]]],
    ['temp', 'temp', [[35.0, 3], [35.1, 1], [36.0, 1], [36.1, 0], [38.0, 0], [38.05, 1], [38.1, 1], [39.0, 1], [39.1, 2]]],
    ['gcs', 'consciousness', [[15, 0], [14, 3]]],
    ['o2', 'o2', [[false, 0], [true, 2]]],
  ];
  for (const [field, part, cases] of rows) {
    for (const [value, points] of cases) {
      const r = news2(set({ [field]: value }));
      assert.equal(r.parts[part], points, `${field} ${value}`);
      assert.equal(r.total, points, `${field} ${value} total`);
    }
  }
  assert.deepEqual(news2(BASE).parts, { rr: 0, spo2: 0, o2: 0, sbp: 0, hr: 0, consciousness: 0, temp: 0 });
});

test('news2 bands', () => {
  const cases = [
    [{}, 0, 'low'],
    [{ o2: true, hr: 100, temp: 38.5 }, 4, 'low'],
    [{ rr: 8 }, 3, 'lowMedium'],
    [{ rr: 22, o2: true, hr: 100 }, 5, 'medium'],
    [{ rr: 22, o2: true, hr: 120 }, 6, 'medium'],
    [{ rr: 22, o2: true, hr: 120, temp: 38.5 }, 7, 'high'],
    [{ rr: 8, o2: true }, 5, 'medium'],
  ];
  for (const [over, total, band] of cases) {
    const r = news2(set(over));
    assert.deepEqual([r.total, r.band], [total, band], JSON.stringify(over));
  }
});

test('news2 returns null for an incomplete set', () => {
  for (const field of Object.keys(BASE)) {
    const s = set({});
    delete s[field];
    assert.equal(news2(s), null, field);
  }
});

test('NEWS2_BANDS labels, colours and response text', () => {
  assert.deepEqual(NEWS2_BANDS, {
    low: { label: 'Low', colour: 'green', response: 'Continue routine monitoring (at least every 4–12 hours).' },
    lowMedium: { label: 'Low–medium', colour: 'amber', response: 'Urgent ward-based review: registered nurse to inform the medical team.' },
    medium: { label: 'Medium', colour: 'amber', response: 'Urgent review by a clinician skilled in acute illness; monitor at least hourly.' },
    high: { label: 'High', colour: 'red', response: 'Emergency assessment by the critical care team; continuous monitoring.' },
  });
});

test('latestNews2 uses complete sets and reports trend', () => {
  const { db, setNow } = makeDb();
  const p = admitPatient(db, DOC, { name: 'A B', sex: 'F', dob: '1970-01-01', diagnosis: 'x', attending: 'Dr Q', unit: 'icu', bed: 'I1' });
  let h = 8;
  const record = v => { setNow(new Date(2026, 11, 20, ++h, 0)); return recordVitals(db, NURSE, p.id, v); };
  assert.equal(latestNews2(db, p.id), null);
  record({ hr: 70 });
  assert.equal(latestNews2(db, p.id), null);

  const first = record(set({ hr: 100 })); // total 1
  assert.deepEqual([latestNews2(db, p.id).score.total, latestNews2(db, p.id).trend], [1, null]);
  assert.equal(latestNews2(db, p.id).at, first.at);
  record({ hr: 140 }); // incomplete, ignored
  assert.equal(latestNews2(db, p.id).at, first.at);

  const six = set({ rr: 22, o2: true, hr: 120 });
  record(six);
  assert.deepEqual([latestNews2(db, p.id).score.total, latestNews2(db, p.id).trend], [6, 'up']);
  record(set({ o2: true })); // total 2
  assert.equal(latestNews2(db, p.id).trend, 'down');
  record(set({ rr: 22 })); // total 2
  assert.equal(latestNews2(db, p.id).trend, 'same');
  const last = record({ temp: 39.5 });
  const r = latestNews2(db, p.id);
  assert.deepEqual([r.score.total, r.trend], [2, 'same']);
  assert.notEqual(r.at, last.at);
});

test('latestNews2 reports a newer incomplete set', () => {
  const { db, setNow } = makeDb();
  const p = admitPatient(db, DOC, { name: 'A B', sex: 'F', dob: '1970-01-01', diagnosis: 'x', attending: 'Dr Q', unit: 'icu', bed: 'I1' });
  let h = 8;
  const record = v => { setNow(new Date(2026, 11, 20, ++h, 0)); return recordVitals(db, NURSE, p.id, v); };
  const newer = () => latestNews2(db, p.id).newerIncompleteAt;

  record(set());
  assert.equal(newer(), null);
  record({ hr: 150 });
  const second = record({ temp: 39 });
  assert.equal(newer(), second.at); // the newest of the later sets
  record(set());
  assert.equal(newer(), null); // an older incomplete set does not count
});
