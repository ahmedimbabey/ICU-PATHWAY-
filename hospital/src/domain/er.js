// Emergency department: triage registration and the live ER status.
import { assertCan } from '../roles.js';
import { parseDob } from '../time.js';
import { ARRIVAL_MODES, COMPLAINTS, LOS_AMBER_MIN, LOS_RED_MIN, ctasInfo } from '../data/er.js';
import { addPatient, checkBedFree, getPatient } from './patients.js';
import { onUnitChange } from './bundles.js';
import { addVitalsSet, cleanVitals } from './vitals.js';

const MAX_ARRIVAL_AGE_MS = 12 * 3_600_000;
const SEXES = ['Female', 'Male', 'Other'];
const BOARDING = ['ward', 'icu'];

const trimmed = v => String(v ?? '').trim();

function checkArrival(arrivedAt, now) {
  const ms = Date.parse(arrivedAt);
  if (Number.isNaN(ms)) throw new Error('Invalid arrival time');
  if (ms > now.getTime()) throw new Error('Arrival time cannot be in the future');
  if (ms < now.getTime() - MAX_ARRIVAL_AGE_MS) throw new Error('Arrival time cannot be more than 12 hours ago');
  return new Date(ms).toISOString();
}

// An unidentified arrival is numbered and may have an unknown sex and no date of birth.
function identity(db, input) {
  const unidentified = input.unidentified === true;
  const name = unidentified
    ? `Unknown patient ${db.state.patients.filter(p => p.er?.unidentified).length + 1}`
    : trimmed(input.name);
  if (!name) throw new Error('name is required');
  if (!SEXES.includes(input.sex) && !(unidentified && input.sex === 'Unknown')) throw new Error('sex is required');
  const dob = trimmed(input.dob) || null;
  const born = parseDob(dob);
  if (dob === null ? !unidentified : !born) throw new Error('A valid date of birth is required');
  if (born > db.now()) throw new Error('Date of birth cannot be in the future');
  return { unidentified, name, sex: input.sex, dob };
}

// Vitals are optional at triage: nothing entered (an unticked oxygen box included) records no set.
const hasVitals = v => Object.entries(v ?? {}).some(([k, x]) => x !== undefined && x !== null && !(k === 'o2' && x === false));

export function triagePatient(db, actor, input) {
  assertCan(actor, 'triage');
  const { unidentified, name, sex, dob } = identity(db, input);
  const { arrivalMode, complaint, level } = input;
  if (!ARRIVAL_MODES.includes(arrivalMode)) throw new Error('Unknown arrival mode');
  if (!COMPLAINTS.includes(complaint)) throw new Error('Unknown complaint');
  const complaintOther = complaint === 'Other' ? trimmed(input.complaintOther) : null;
  if (complaintOther === '') throw new Error('Describe the complaint');
  if (!ctasInfo(level)) throw new Error('CTAS level must be 1 to 5');
  const arrivedAt = checkArrival(input.arrivedAt, db.now());
  const bed = trimmed(input.bed) || null;
  checkBedFree(db, 'er', bed);
  const vitals = hasVitals(input.vitals) ? cleanVitals(input.vitals) : null;

  const id = db.commit(actor, 'triage', pid => pid, `Triaged: CTAS ${level}, ${complaint}`, st => {
    const at = db.now().toISOString();
    const patient = addPatient(db, st, {
      name, sex, dob,
      allergies: input.allergies,
      diagnosis: complaintOther === null ? complaint : `Other: ${complaintOther}`,
      attending: null,
      unit: 'er', bed,
    }, arrivedAt); // the stay starts when the patient arrived, not when they were registered
    patient.er = {
      arrivedAt, arrivalMode, complaint, complaintOther, unidentified,
      triages: [{ at, by: { name: actor.name, role: actor.role }, level }],
      suspectedInfection: input.suspectedInfection === true,
      seenAt: null, seenBy: null, decision: null, leftAt: null, outcome: null,
    };
    if (vitals) addVitalsSet(db, st, actor, patient.id, vitals, at);
    onUnitChange(db, st, patient, at, actor);
    return patient.id;
  });
  return getPatient(db, id);
}

const minutesBetween = (from, to) => Math.floor((new Date(to) - new Date(from)) / 60_000);

// CTAS 1 (target 0) is red until seen; otherwise amber from 75 % of the target, red once past it.
function waitFlag(info, waitedMin) {
  if (info.targetMin === 0 || waitedMin > info.targetMin) return 'red';
  return waitedMin >= info.targetMin * 0.75 ? 'amber' : 'ok';
}

const losFlag = min => (min >= LOS_RED_MIN ? 'red' : min >= LOS_AMBER_MIN ? 'amber' : 'ok');

// null unless the patient is in the ER with a triage record. waitedMin stops at the time seen.
export function erStatus(patient, now) {
  const er = patient.er;
  if (!er || er.leftAt) return null;
  const { level } = er.triages.at(-1);
  const info = ctasInfo(level);
  const seen = er.seenAt !== null;
  const waitedMin = minutesBetween(er.arrivedAt, seen ? er.seenAt : now);
  const losMin = minutesBetween(er.arrivedAt, now);
  const boarding = BOARDING.includes(er.decision?.kind) ? er.decision.kind : null;
  return {
    level, info: { ...info }, arrivedAt: er.arrivedAt, waitedMin,
    seen, seenAt: er.seenAt, seenBy: er.seenBy && { ...er.seenBy },
    waitFlag: seen ? null : waitFlag(info, waitedMin),
    losMin, losFlag: losFlag(losMin),
    decision: er.decision && structuredClone(er.decision),
    boarding, boardingMin: boarding ? minutesBetween(er.decision.at, now) : null,
  };
}
