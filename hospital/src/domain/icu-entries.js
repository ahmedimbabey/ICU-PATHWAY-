// ICU chart entries: fluid balance, ventilator settings, hourly observations, and "entered in error".
import { assertCan } from '../roles.js';
import { currentStay, getPatient, guardActive } from './patients.js';
import { assertEntryTime, cleanVitals } from './vitals.js';
import { voidRate } from './infusions.js';
import { startOfHour, startOfMinute } from '../time.js';

export { assertEntryTime };

export const FLUID_IN = ['IV fluids', 'Enteral feed', 'Oral', 'Blood products', 'Other in'];
export const FLUID_OUT = ['Urine', 'Drain', 'NG / gastric', 'Stool', 'Other out'];
export const VENT_MODES = ['AC/VC', 'AC/PC', 'SIMV', 'PSV', 'CPAP', 'Other'];

const FLUIDS = { in: FLUID_IN, out: FLUID_OUT };
const VENT_RANGES = {
  fio2: ['FiO₂', 21, 100], peep: ['PEEP', 0, 30], vt: ['Vt', 100, 1500], rate: ['Set rate', 0, 60], ps: ['Pressure support', 0, 40],
};
// Kinds that voidEntry handles here; rates have their own rules in voidRate.
const VOIDABLE = {
  fluid: { permission: 'fluids', list: 'fluids', time: 'hour' },
  ventilator: { permission: 'ventilator', list: 'ventSettings', time: 'at' },
};

const ms = t => new Date(t).getTime();
const actorRef = a => ({ name: a.name, role: a.role });
const given = x => x !== undefined && x !== null;

function activePatient(db, patientId) {
  const patient = getPatient(db, patientId);
  guardActive(patient);
  return patient;
}

// Urine alone may be 0: an anuric hour has to be charted.
function assertAmount(dir, category, ml) {
  const min = dir === 'out' && category === 'Urine' ? 0 : 1;
  if (!Number.isInteger(ml) || ml < min || ml > 5000) throw new Error(`Amount must be a whole number from ${min} to 5000 mL`);
}

// `db.id` must be called inside a commit.
const fluidEntry = (db, actor, patientId, hour, dir, category, ml) => ({
  id: db.id('f'), patientId, hour: hour.toISOString(), dir, category, ml, at: db.now().toISOString(), by: actorRef(actor),
});

export function recordFluid(db, actor, patientId, { dir, category, ml, hour }) {
  assertCan(actor, 'fluids');
  const patient = activePatient(db, patientId);
  if (!Object.hasOwn(FLUIDS, dir) || !FLUIDS[dir].includes(category)) throw new Error('Unknown fluid category');
  assertAmount(dir, category, ml);
  const start = startOfHour(hour);
  assertEntryTime(db, start, patient, startOfHour);
  const id = db.commit(actor, 'fluid', patientId, `Fluid recorded: ${dir}, ${category}, ${ml} mL`, st => {
    const entry = fluidEntry(db, actor, patientId, start, dir, category, ml);
    st.fluids.push(entry);
    return entry.id;
  });
  return structuredClone(db.state.fluids.find(f => f.id === id));
}

// One hour's vitals and urine output, saved together.
export function recordHourlyObs(db, actor, patientId, { hour, vitals, urineMl }) {
  // An unticked "On oxygen" box is not an observation.
  const hasVitals = Object.entries(vitals ?? {}).some(([k, v]) => given(v) && !(k === 'o2' && v === false));
  const hasUrine = given(urineMl);
  if (!hasVitals && !hasUrine) throw new Error('Enter at least one observation');
  if (hasVitals) assertCan(actor, 'vitals');
  if (hasUrine) assertCan(actor, 'fluids');
  const patient = activePatient(db, patientId);
  if (currentStay(patient).unit !== 'icu') throw new Error('Patient is not in the ICU');
  const clean = hasVitals ? cleanVitals(vitals) : null;
  if (hasUrine) assertAmount('out', 'Urine', urineMl);
  const start = startOfHour(hour);
  assertEntryTime(db, start, patient, startOfHour);

  const now = db.now();
  const vitalsAt = start.getTime() === startOfHour(now).getTime() ? now : start;
  const names = clean ? Object.keys(clean).filter(k => k !== 'o2' || clean.o2) : [];
  if (hasUrine) names.push('urine');
  db.commit(actor, 'observations', patientId, `Hourly observations recorded: ${names.join(', ')}`, st => {
    if (clean) st.vitals.push({ id: db.id('v'), patientId, at: vitalsAt.toISOString(), recordedAt: now.toISOString(), by: actorRef(actor), ...clean });
    if (hasUrine) st.fluids.push(fluidEntry(db, actor, patientId, start, 'out', 'Urine', urineMl));
  });
}

// The intubation events in force at `t`. Insertion counts from the start of its minute.
const intubationsAt = (db, patientId, t) => db.state.events.filter(e => e.patientId === patientId && e.type === 'intubated'
  && startOfMinute(e.insertedAt).getTime() <= ms(t) && (e.endedAt === null || ms(t) < ms(e.endedAt)));

export function recordVent(db, actor, patientId, { mode, fio2, peep, vt, rate, ps = null, at = db.now() }) {
  assertCan(actor, 'ventilator');
  const patient = activePatient(db, patientId);
  if (!VENT_MODES.includes(mode)) throw new Error('Unknown ventilator mode');
  const settings = { fio2, peep, vt, rate, ps };
  for (const [field, [label, low, high]] of Object.entries(VENT_RANGES)) {
    const value = settings[field];
    if (field === 'ps' && value === null) continue;
    if (!Number.isFinite(value) || value < low || value > high) throw new Error(`${label} must be from ${low} to ${high}`);
  }
  assertEntryTime(db, at, patient);
  if (!intubationsAt(db, patientId, at).length) throw new Error('The patient is not intubated at that time');
  const id = db.commit(actor, 'ventilator', patientId, 'Ventilator settings recorded', st => {
    const entry = { id: db.id('vs'), patientId, at: new Date(at).toISOString(), by: actorRef(actor), mode, ...settings };
    st.ventSettings.push(entry);
    return entry.id;
  });
  return structuredClone(db.state.ventSettings.find(v => v.id === id));
}

// Settings in force at `t`, to the minute like rate changes: the latest entry of an intubation still active then (same minute: recorded later wins).
export function ventAt(db, patientId, t) {
  const active = intubationsAt(db, patientId, t);
  const entry = db.state.ventSettings
    .filter(v => v.patientId === patientId && !v.voidedAt && startOfMinute(v.at) <= ms(t)
      && intubationsAt(db, patientId, v.at).some(e => active.includes(e)))
    .sort((a, b) => startOfMinute(a.at) - startOfMinute(b.at))
    .at(-1);
  return entry ? structuredClone(entry) : null;
}

export function voidEntry(db, actor, kind, id) {
  if (kind === 'rate') return voidRate(db, actor, id);
  if (!Object.hasOwn(VOIDABLE, kind)) throw new Error('Unknown entry kind');
  const { permission, list, time } = VOIDABLE[kind];
  assertCan(actor, permission);
  const entry = db.state[list].find(x => x.id === id);
  if (!entry) throw new Error('Unknown entry');
  guardActive(getPatient(db, entry.patientId));
  if (entry.voidedAt) throw new Error('Entry is already marked entered in error');
  assertEntryTime(db, entry[time]); // older days are read-only
  db.commit(actor, 'void', entry.patientId, `Entry marked entered in error: ${kind}`, st => {
    const x = st[list].find(r => r.id === id);
    x.voidedAt = db.now().toISOString();
    x.voidedBy = actorRef(actor);
  });
  return structuredClone(db.state[list].find(x => x.id === id));
}
