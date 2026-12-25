import { assertCan } from '../roles.js';
import { getPatient, guardActive } from './patients.js';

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

export function recordVitals(db, actor, patientId, v) {
  assertCan(actor, 'vitals');
  guardActive(getPatient(db, patientId));
  const clean = {};
  for (const field of Object.keys(VITAL_RANGES)) {
    if (v?.[field] === undefined || v[field] === null) continue;
    if (!isNum(v[field])) throw new Error('Enter at least one valid vital sign');
    clean[field] = v[field];
  }
  const o2 = v?.o2 ?? undefined;
  if (o2 !== undefined && typeof o2 !== 'boolean') throw new Error('On oxygen must be true or false');
  if (Object.keys(clean).length === 0) throw new Error('Enter at least one valid vital sign');
  if (o2 !== undefined) clean.o2 = o2;
  const id = db.commit(actor, 'vitals', patientId, `Vitals recorded: ${Object.keys(clean).filter(k => k !== 'o2' || clean.o2).join(', ')}`, st => {
    const set = { id: db.id('v'), patientId, at: db.now().toISOString(), by: { name: actor.name, role: actor.role }, ...clean };
    st.vitals.push(set);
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
