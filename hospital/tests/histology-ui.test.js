import { test } from 'node:test';
import assert from 'node:assert/strict';
import { histologyChipList } from '../src/ui/histology.js';
import { handoverFor } from '../src/domain/handover.js';
import { createDb } from '../src/db.js';
import { buildSeed } from '../src/seed.js';
import { histologyFor, histologyStatus, histologyQueue, reportHistology } from '../src/domain/histology.js';

const PATH = { id: 'pat-1', name: 'Dr. Mira Osk', role: 'pathologist' };
// Both shift changes and just after midnight.
const NOWS = [new Date(2026, 11, 21, 7, 0), new Date(2026, 11, 21, 19, 0), new Date(2026, 11, 21, 0, 5)];
const seeded = now => createDb({ storage: null, now: () => now, seed: buildSeed });
const named = (db, name) => db.state.patients.find(p => p.name === name);

test('seed: each histopathology sample, whatever the time of day', () => {
  for (const now of NOWS) {
    const db = seeded(now);
    const one = name => {
      const [request, ...rest] = histologyFor(db, named(db, name).id);
      assert.equal(rest.length, 0, name);
      return [request.specimens.map(s => s.site), histologyStatus(db, request, now).label, histologyStatus(db, request, now).chips];
    };
    assert.deepEqual(one('Nadia Fenton'), [['Appendix'], 'Reviewed', []]);
    assert.deepEqual(one('Perdita Wexcombe'), [['Gallbladder'], 'Received', ['Histology pending']]);
    assert.deepEqual(one('Tobias Ancrum'), [['Skin lesion'], 'Sent', ['Histology pending']]);
    assert.deepEqual(one('Maribel Tashe'), [['Lymph node'], 'Sent', ['Histology pending', 'Frozen section pending']]);
    assert.deepEqual(one('Rosalind Heskett'), [['Bowel'], 'Reported', ['Histology reported — review', 'Urgent histology']]);
    assert.deepEqual(one('Bertram Oakes'), [['Hernia sac'], 'Received', ['Histology pending', 'Specimen problem']]);

    const q = histologyQueue(db);
    assert.deepEqual(q.frozen.map(x => x.specimen.site), ['Lymph node']);
    assert.deepEqual(q.toReceive.map(x => x.specimen.site), ['Skin lesion']);
    assert.deepEqual(q.toReport.map(r => r.specimens[0].site), ['Gallbladder', 'Hernia sac']);
    assert.deepEqual(q.problems.map(x => x.specimen.received.problem), ['Leaking']);
    // The operation notes list what was logged.
    for (const s of db.state.specimens) {
      const note = db.state.cases.find(c => c.id === db.state.histology.find(r => r.id === s.requestId).source.id).note;
      if (note) assert.ok(note.specimenText.includes(s.label), s.label);
      assert.ok(s.labelledAt, s.label);
    }
    // The smoke test builds on these.
    for (const name of ['Juniper Cask', 'Cedric Holloway', 'Agnes Thornbury', 'Lysandra Pell']) {
      assert.equal(histologyFor(db, named(db, name).id).length, 0, name);
    }
    assert.ok(db.state.audit.every(a => Date.parse(a.at) <= now.getTime()));
  }
});

test('chips are the patient\'s, without overdue, and red where urgent', () => {
  const now = NOWS[1];
  const db = seeded(now);
  const chips = name => histologyChipList(db, named(db, name), now).map(c => [c.text, c.cls]);
  assert.deepEqual(chips('Juniper Cask'), []);
  assert.deepEqual(chips('Rosalind Heskett'), [['Histology reported — review', 'review'], ['Urgent histology', 'overdue']]);
  assert.deepEqual(chips('Maribel Tashe'), [['Histology pending', 'pending'], ['Frozen section pending', 'overdue']]);
  assert.deepEqual(chips('Bertram Oakes'), [['Histology pending', 'pending'], ['Specimen problem', 'review']]);
  // Later the frozen section is overdue, which the header and boards do not add.
  const later = new Date(now.getTime() + 3_600_000);
  assert.equal(histologyChipList(db, named(db, 'Maribel Tashe'), later).length, 2);
});

test('handover lists histology pending, reports awaiting review and urgent findings', () => {
  const now = NOWS[0];
  const db = seeded(now);
  const cards = ['er', 'ward', 'icu'].flatMap(u => handoverFor(db, u, now).patients);
  const block = name => cards.find(c => c.patient.name === name).histology;
  assert.equal(block('Juniper Cask'), undefined);
  assert.equal(block('Nadia Fenton'), undefined, 'reviewed');
  const [bertram] = histologyFor(db, named(db, 'Bertram Oakes').id);
  assert.deepEqual(block('Bertram Oakes'),
    { pending: [`${bertram.number} Hernia sac · Received · Specimen problem`], review: [], urgent: [] });
  const [rosalind] = histologyFor(db, named(db, 'Rosalind Heskett').id);
  assert.deepEqual(block('Rosalind Heskett'), { pending: [], review: [], urgent: [`${rosalind.number} Bowel · ${rosalind.report.diagnosis}`] });

  // A report that is not urgent waits for review.
  const [perdita] = histologyFor(db, named(db, 'Perdita Wexcombe').id);
  reportHistology(db, PATH, perdita.id, { macro: 'a', micro: 'b', diagnosis: 'Chronic cholecystitis', urgent: false });
  const after = handoverFor(db, 'ward', now).patients.find(c => c.patient.name === 'Perdita Wexcombe').histology;
  assert.deepEqual(after, { pending: [], review: [`${perdita.number} Gallbladder · Chronic cholecystitis`], urgent: [] });
});

test('a discharged patient has no histology chips', () => {
  const now = NOWS[1];
  const db = seeded(now);
  const patient = named(db, 'Maribel Tashe');
  assert.ok(histologyChipList(db, patient, now).length);
  patient.dischargedAt = now.toISOString();
  assert.deepEqual(histologyChipList(db, patient, now), []);
});
