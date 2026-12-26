// Ward obs: the NEWS2-driven schedule and doctors' frequency overrides. Status is worked out on read.
import { assertCan } from '../roles.js';
import { OBS_INTERVALS, OBS_DUE_SOON_MIN, OVERRIDE_INTERVALS, OVERRIDE_DURATIONS, OVERRIDE_REASONS, intervalLabel } from '../data/ward.js';
import { currentStay, getPatient, guardActive } from './patients.js';
import { vitalsFor } from './vitals.js';
import { news2 } from './news2.js';

const MIN = 60_000;

// When the current, unbroken run of ward stays began (a bed move within the ward does not restart it);
// null when not on the ward.
export function wardStayStart(patient) {
  if (currentStay(patient)?.unit !== 'ward') return null;
  let from = null;
  for (let i = patient.stays.length - 1; i >= 0 && patient.stays[i].unit === 'ward'; i--) from = patient.stays[i].from;
  return from;
}

// Minutes between obs for a news2() result.
export function news2Interval({ total, parts }) {
  const scores = Object.values(parts);
  return OBS_INTERVALS.find(r => (r.singleParam === undefined ? total >= r.minTotal : scores.includes(r.singleParam))).intervalMin;
}

const isLive = (o, now) => o.endedAt === null && (o.until === null || now.getTime() < Date.parse(o.until));

// The override record in the state itself, for changing inside a commit.
const liveOverride = (st, patientId, now) => st.obsOverrides.find(o => o.patientId === patientId && isLive(o, now));

export function activeOverride(db, patient, now) {
  const found = liveOverride(db.state, patient.id, now);
  return found ? structuredClone(found) : null;
}

function end(override, at, reason) {
  override.endedAt = at;
  override.endedReason = reason;
}

export function onWard(db, patientId) {
  const patient = getPatient(db, patientId);
  guardActive(patient);
  if (currentStay(patient).unit !== 'ward') throw new Error('Patient is not on the ward');
  return patient;
}

// Replaces any active override. The reason is optional.
export function setObsOverride(db, actor, patientId, { intervalMin, durationMin, reason }) {
  assertCan(actor, 'obsFrequency');
  onWard(db, patientId);
  if (!OVERRIDE_INTERVALS.includes(intervalMin)) throw new Error('Unknown obs interval');
  if (!OVERRIDE_DURATIONS.includes(durationMin)) throw new Error('Unknown duration');
  const why = reason || null;
  if (why !== null && !OVERRIDE_REASONS.includes(why)) throw new Error('Unknown reason');
  const span = durationMin === null ? 'until cancelled' : `for ${durationMin / 60} h`;
  const id = db.commit(actor, 'obs-frequency', patientId, `Obs frequency: ${intervalLabel(intervalMin)} ${span}`, st => {
    const now = db.now();
    const at = now.toISOString();
    const previous = liveOverride(st, patientId, now);
    if (previous) end(previous, at, 'replaced');
    const record = {
      id: db.id('o'), patientId, intervalMin, durationMin, reason: why,
      setAt: at, setBy: { name: actor.name, role: actor.role },
      until: durationMin === null ? null : new Date(now.getTime() + durationMin * MIN).toISOString(),
      endedAt: null, endedReason: null,
    };
    st.obsOverrides.push(record);
    return record.id;
  });
  return structuredClone(db.state.obsOverrides.find(o => o.id === id));
}

export function cancelObsOverride(db, actor, patientId) {
  assertCan(actor, 'obsFrequency');
  const patient = onWard(db, patientId);
  const now = db.now();
  if (!activeOverride(db, patient, now)) throw new Error('No obs frequency override to cancel');
  db.commit(actor, 'obs-frequency-cancel', patientId, 'Obs frequency override cancelled', st => {
    end(liveOverride(st, patientId, now), now.toISOString(), 'cancelled');
  });
}

// null unless the patient is on the ward. Only complete sets charted since arrival count; with none, obs are
// due at arrival and `score` is null, as is `intervalMin` unless a doctor has set one.
export function obsStatus(db, patient, now) {
  const arrived = wardStayStart(patient);
  if (arrived === null) return null;
  const last = vitalsFor(db, patient.id)
    .filter(v => Date.parse(v.at) >= Date.parse(arrived))
    .map(v => ({ at: v.at, score: news2(v) }))
    .findLast(x => x.score);
  const override = activeOverride(db, patient, now);
  const intervalMin = override?.intervalMin ?? (last ? news2Interval(last.score) : null);
  const due = last ? Date.parse(last.at) + intervalMin * MIN : Date.parse(arrived);
  const left = due - now.getTime();
  return {
    lastAt: last?.at ?? null,
    score: last?.score ?? null,
    intervalMin,
    source: override ? 'override' : 'news2',
    override,
    dueAt: new Date(due).toISOString(),
    flag: left < 0 ? 'red' : left <= OBS_DUE_SOON_MIN * MIN ? 'amber' : 'ok',
    minutesToDue: Math.floor(left / MIN),
  };
}

// Ends an override because the patient got worse. Must run inside a commit.
export function endForDeterioration(st, overrideId, at) {
  end(st.obsOverrides.find(o => o.id === overrideId), at, 'deterioration');
}

// Everything that ends with the ward stay. Must run inside the commit that takes the patient off the ward.
export function leaveWard(st, patient, at) {
  for (const o of st.obsOverrides) {
    if (o.patientId === patient.id && isLive(o, new Date(at))) end(o, at, 'left ward');
  }
  for (const e of st.escalations) {
    if (e.patientId === patient.id && !e.reviewed && e.endedAt === null) end(e, at, 'left ward');
  }
  patient.dischargePlan = null;
}
