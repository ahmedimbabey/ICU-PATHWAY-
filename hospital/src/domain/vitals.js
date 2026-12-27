import { assertCan, SYSTEM } from '../roles.js';
import { getPatient, guardActive } from './patients.js';
import { entryWindowStart, startOfMinute } from '../time.js';
import { activeOverride, endForDeterioration, news2Interval } from './obs.js';
import { openEscalationLevel, raisesEscalation } from './escalation.js';
import { news2 } from './news2.js';

// [low, high]; null = no bound. uo = urine output, mL/h.
export const VITAL_RANGES = {
  hr: [60, 100], sbp: [90, 140], dbp: [60, 90], rr: [12, 20], spo2: [94, 100],
  temp: [36.0, 38.0], gcs: [15, 15], pain: [0, 3], uo: [30, null],
};

const isNum = x => typeof x === 'number' && Number.isFinite(x);

export function flagVitals(v) {
  const flags = {};
  for (const [field, [low, high]] of Object.entries(VITAL_RANGES)) {
    const value = v[field];
    if (!isNum(value)) continue;
    if (value < low) flags[field] = 'L';
    else if (high !== null && value > high) flags[field] = 'H';
  }
  return flags;
}

// The validated fields of one vitals set. RASS is recorded but never range-flagged.
export function cleanVitals(v) {
  const clean = {};
  for (const field of Object.keys(VITAL_RANGES)) {
    if (v?.[field] === undefined || v[field] === null) continue;
    if (!isNum(v[field])) throw new Error('Enter at least one valid vital sign');
    clean[field] = v[field];
  }
  const rass = v?.rass ?? undefined;
  if (rass !== undefined) {
    if (!Number.isInteger(rass) || rass < -5 || rass > 4) throw new Error('RASS must be a whole number from -5 to +4');
    clean.rass = rass;
  }
  const o2 = v?.o2 ?? undefined;
  if (o2 !== undefined && typeof o2 !== 'boolean') throw new Error('On oxygen must be true or false');
  if (Object.keys(clean).length === 0) throw new Error('Enter at least one valid vital sign');
  if (o2 !== undefined) clean.o2 = o2;
  return clean;
}

// ICU entries may be timed in the current or previous ICU day, never in the future.
// Given a patient, nor before they arrived; `precision` rounds the arrival time down to match `t`.
export function assertEntryTime(db, t, patient, precision = startOfMinute) {
  const ms = new Date(t).getTime();
  if (Number.isNaN(ms)) throw new Error('Invalid time');
  const now = db.now();
  if (ms > now.getTime()) throw new Error('Time cannot be in the future');
  if (ms < entryWindowStart(now).getTime()) throw new Error('Entries are limited to the current and previous ICU day');
  if (patient && ms < precision(patient.stays[0].from).getTime()) throw new Error('Time cannot be before the patient arrived');
}

// Appends one already-cleaned set. Must run inside a commit.
export function addVitalsSet(db, st, actor, patientId, clean, at) {
  // `at` is when the set was charted, `recordedAt` when it was typed in.
  const set = { id: db.id('v'), patientId, at: new Date(at).toISOString(), recordedAt: db.now().toISOString(), by: { name: actor.name, role: actor.role }, ...clean };
  st.vitals.push(set);
  return set;
}

export function recordVitals(db, actor, patientId, v, at = db.now()) {
  assertCan(actor, 'vitals');
  const patient = getPatient(db, patientId);
  guardActive(patient);
  const clean = cleanVitals(v);
  assertEntryTime(db, at, patient);
  // A doctor's less frequent obs override does not outlast a deterioration.
  const override = activeOverride(db, patient, db.now());
  const score = news2(clean);
  const relaxed = score && override?.intervalMin > news2Interval(score);
  const id = db.commit(actor, 'vitals', patientId, `Vitals recorded: ${Object.keys(clean).filter(k => k !== 'o2' || clean.o2).join(', ')}`, (st, afterLog) => {
    const before = relaxed ? openEscalationLevel(db, patient) : null;
    const set = addVitalsSet(db, st, actor, patientId, clean, at);
    if (relaxed && raisesEscalation(before, openEscalationLevel(db, patient))) {
      endForDeterioration(st, override.id, db.now().toISOString());
      afterLog(() => db.log(SYSTEM, 'obs-frequency-ended', patientId, 'Obs frequency override ended: deterioration'));
    }
    return set.id;
  });
  return structuredClone(db.state.vitals.find(x => x.id === id));
}

export function vitalsFor(db, patientId) {
  return db.state.vitals
    .filter(x => x.patientId === patientId)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map(x => structuredClone(x));
}
