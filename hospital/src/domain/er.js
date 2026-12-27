// Emergency department: triage, ER actions, the live ER status and the sepsis screen.
import { assertCan } from '../roles.js';
import { ageAt, parseDob, startOfMinute } from '../time.js';
import { ARRIVAL_MODES, COMPLAINTS, LOS_AMBER_MIN, LOS_RED_MIN, ctasInfo } from '../data/er.js';
import { BEDS } from '../data/beds.js';
import { addPatient, checkBedFree, currentStay, endVisit, getPatient, guardActive } from './patients.js';
import { onUnitChange } from './bundles.js';
import { addVitalsSet, cleanVitals, vitalsFor } from './vitals.js';
import { latestNews2 } from './news2.js';

const MAX_ARRIVAL_AGE_MS = 12 * 3_600_000;
const SEXES = ['Female', 'Male', 'Other'];
const BOARDING = ['ward', 'icu'];
const DECISIONS = { home: 'Discharge home', ward: 'Admit to Ward', icu: 'Admit to ICU' };
const ADULT_AGE = 16;

const trimmed = v => String(v ?? '').trim();

function checkArrival(arrivedAt, now) {
  const ms = Date.parse(arrivedAt);
  if (Number.isNaN(ms)) throw new Error('Invalid arrival time');
  if (ms > now.getTime()) throw new Error('Arrival time cannot be in the future');
  if (ms < now.getTime() - MAX_ARRIVAL_AGE_MS) throw new Error('Arrival time cannot be more than 12 hours ago');
  return new Date(ms).toISOString();
}

function checkErBed(bed) {
  if (!BEDS.er.includes(bed)) throw new Error('Unknown ER bed');
}

function checkLevel(level) {
  if (!ctasInfo(level)) throw new Error('CTAS level must be 1 to 5');
}

// The arrival details and first CTAS level, validated.
function cleanTriage({ arrivalMode, complaint, complaintOther, level }) {
  if (!ARRIVAL_MODES.includes(arrivalMode)) throw new Error('Unknown arrival mode');
  if (!COMPLAINTS.includes(complaint)) throw new Error('Unknown complaint');
  const other = complaint === 'Other' ? trimmed(complaintOther) : null;
  if (other === '') throw new Error('Describe the complaint');
  checkLevel(level);
  return { arrivalMode, complaint, complaintOther: other, level };
}

const who = actor => ({ name: actor.name, role: actor.role });

function erRecord(actor, triage, { arrivedAt, at, unidentified, suspectedInfection }) {
  const { arrivalMode, complaint, complaintOther, level } = triage;
  return {
    arrivedAt, arrivalMode, complaint, complaintOther, unidentified, identifiedAt: null,
    triages: [{ at, by: who(actor), level }],
    suspectedInfection: suspectedInfection === true,
    seenAt: null, seenBy: null, decision: null, leftAt: null, outcome: null,
  };
}

const triageSummary = ({ level, complaint }) => `Triaged: CTAS ${level}, ${complaint}`;

// The name, sex and date of birth, validated. `partial` allows the sex and date of birth to be unknown.
function cleanPerson(db, input, name, partial) {
  if (!name) throw new Error('name is required');
  if (!SEXES.includes(input.sex) && !(partial && input.sex === 'Unknown')) throw new Error('sex is required');
  const dob = trimmed(input.dob) || null;
  const born = parseDob(dob);
  if (dob === null ? !partial : !born) throw new Error('A valid date of birth is required');
  if (born > db.now()) throw new Error('Date of birth cannot be in the future');
  return { name, sex: input.sex, dob };
}

// Every ER visit on the patient, oldest first; the current one, if triaged, is last.
const erRecords = p => [...(p.erVisits ?? []), p.er].filter(Boolean);

// An unidentified arrival is numbered and may have an unknown sex and no date of birth.
function identity(db, input) {
  const unidentified = input.unidentified === true;
  // Identified patients still count, so a number is never used twice.
  const name = unidentified
    ? `Unknown patient ${db.state.patients.filter(p => erRecords(p).some(er => er.unidentified || er.identifiedAt)).length + 1}`
    : trimmed(input.name);
  return { unidentified, ...cleanPerson(db, input, name, unidentified) };
}

// Vitals are optional at triage: with no reading entered (the oxygen box alone is not one) no set is recorded.
const hasVitals = v => Object.entries(v ?? {}).some(([k, x]) => k !== 'o2' && x !== undefined && x !== null);

export function triagePatient(db, actor, input) {
  assertCan(actor, 'triage');
  const { unidentified, name, sex, dob } = identity(db, input);
  const triage = cleanTriage(input);
  const { complaint, complaintOther } = triage;
  const arrivedAt = checkArrival(input.arrivedAt, db.now());
  const bed = trimmed(input.bed) || null;
  if (bed !== null) checkErBed(bed);
  checkBedFree(db, 'er', bed);
  const vitals = hasVitals(input.vitals) ? cleanVitals(input.vitals) : null;

  const id = db.commit(actor, 'triage', pid => pid, triageSummary(triage), st => {
    const at = db.now().toISOString();
    const patient = addPatient(db, st, {
      name, sex, dob,
      allergies: input.allergies,
      diagnosis: complaintOther === null ? complaint : `Other: ${complaintOther}`,
      attending: null,
      unit: 'er', bed,
    }, arrivedAt); // the stay starts when the patient arrived, not when they were registered
    patient.er = erRecord(actor, triage, { arrivedAt, at, unidentified, suspectedInfection: input.suspectedInfection });
    if (vitals) addVitalsSet(db, st, actor, patient.id, vitals, at);
    onUnitChange(db, st, patient, at, actor);
    return patient.id;
  });
  return getPatient(db, id);
}

// When the patient's current, unbroken run of ER stays began.
function erStayStart(patient) {
  let from = null;
  for (let i = patient.stays.length - 1; i >= 0 && patient.stays[i].unit === 'er'; i--) from = patient.stays[i].from;
  return from;
}

const inEr = patient => currentStay(patient)?.unit === 'er';

// Triage for an ER patient admitted without it. Arrival defaults to when the ER stay began, however long ago.
export function triageExisting(db, actor, patientId, input) {
  assertCan(actor, 'triage');
  const patient = getPatient(db, patientId);
  guardActive(patient);
  if (!inEr(patient)) throw new Error('Patient is not in the ER');
  if (patient.er) throw new Error('Patient is already triaged');
  const triage = cleanTriage(input);
  const stayStart = erStayStart(patient);
  const arrivedAt = trimmed(input.arrivedAt) ? checkArrival(input.arrivedAt, db.now()) : stayStart;
  // To the minute, as the form's times are.
  if (Date.parse(arrivedAt) < startOfMinute(stayStart).getTime()) throw new Error('Arrival cannot be before the patient came to the ER');
  const unidentified = erRecords(patient).at(-1)?.unidentified === true; // carried over from an earlier visit
  db.commit(actor, 'triage', patientId, triageSummary(triage), st => {
    st.patients.find(p => p.id === patientId).er = erRecord(actor, triage, {
      arrivedAt, at: db.now().toISOString(), unidentified, suspectedInfection: input.suspectedInfection,
    });
  });
  return getPatient(db, patientId);
}

// A triaged patient whose ER visit is still open.
function openVisit(db, patientId) {
  const patient = getPatient(db, patientId);
  guardActive(patient);
  if (!patient.er) throw new Error('Patient has not been triaged');
  if (patient.er.leftAt) throw new Error('Patient has left the ER');
  return patient;
}

// One commit that changes the patient; `change` gets the draft patient, the time and the draft state.
function commitPatient(db, actor, action, patientId, summary, change) {
  db.commit(actor, action, patientId, summary, (st, afterLog) => {
    change(st.patients.find(p => p.id === patientId), db.now().toISOString(), st, afterLog);
  });
  return getPatient(db, patientId);
}

export function retriage(db, actor, patientId, level) {
  assertCan(actor, 'triage');
  const current = openVisit(db, patientId).er.triages.at(-1).level;
  checkLevel(level);
  if (level === current) throw new Error(`Patient is already CTAS ${level}`);
  return commitPatient(db, actor, 'retriage', patientId, `Re-triaged: CTAS ${current} → ${level}`, (p, at) => {
    p.er.triages.push({ at, by: who(actor), level });
  });
}

export function setSuspectedInfection(db, actor, patientId, value) {
  assertCan(actor, 'triage');
  const { er } = openVisit(db, patientId);
  if (typeof value !== 'boolean') throw new Error('Suspected infection must be true or false');
  if (er.suspectedInfection === value) throw new Error('Suspected infection is unchanged');
  return commitPatient(db, actor, 'suspected-infection', patientId, `Suspected infection: ${value ? 'yes' : 'no'}`, p => {
    p.er.suspectedInfection = value;
  });
}

function recordSeen(patient, actor, at) {
  patient.er.seenAt = at;
  patient.er.seenBy = who(actor);
  patient.attending ||= actor.name;
}

export function markSeen(db, actor, patientId) {
  assertCan(actor, 'seen');
  if (openVisit(db, patientId).er.seenAt) throw new Error('Patient has already been seen');
  return commitPatient(db, actor, 'seen', patientId, 'Seen by doctor', (p, at) => recordSeen(p, actor, at));
}

// A decision by a doctor who has not marked the patient seen marks them seen too, with its own audit entry.
// Repeating the same decision is refused: it would restart the boarding clock.
export function setDecision(db, actor, patientId, kind) {
  assertCan(actor, 'erDecision');
  const { er } = openVisit(db, patientId);
  if (!Object.hasOwn(DECISIONS, kind)) throw new Error('Unknown decision');
  if (er.decision?.kind === kind) throw new Error('Decision is unchanged');
  return commitPatient(db, actor, 'er-decision', patientId, `ER decision: ${DECISIONS[kind]}`, (p, at, st) => {
    if (!p.er.seenAt) {
      recordSeen(p, actor, at);
      st.audit.push({ id: db.id('a'), at, actor: who(actor), action: 'seen', patientId, summary: 'Seen by doctor' });
    }
    p.er.decision = { kind, at, by: who(actor) };
  });
}

// Moves a waiting patient to a bed: a same-unit transfer that nurses may make.
export function assignErBed(db, actor, patientId, bed) {
  assertCan(actor, 'erBed');
  const patient = getPatient(db, patientId);
  guardActive(patient);
  if (!inEr(patient) || currentStay(patient).bed !== null) throw new Error('Patient is not waiting in the ER');
  checkErBed(bed);
  checkBedFree(db, 'er', bed);
  return commitPatient(db, actor, 'er-bed', patientId, `Bed assigned: ${bed}`, (p, at, st) => {
    currentStay(p).to = at;
    p.stays.push({ unit: 'er', bed, from: at, to: null });
    onUnitChange(db, st, p, at, actor);
  });
}

// Ends the visit as discharge does, but with no discharge summary.
export function leaveWithoutBeingSeen(db, actor, patientId) {
  assertCan(actor, 'lwbs');
  const { er } = openVisit(db, patientId);
  if (er.seenAt) throw new Error('Patient has already been seen');
  return commitPatient(db, actor, 'lwbs', patientId, 'Left without being seen', (p, at, st, afterLog) => {
    endVisit(db, st, actor, p, at, afterLog);
    p.er.outcome = 'lwbs';
  });
}

// The real details of an unidentified patient, at any time before discharge.
export function updateIdentity(db, actor, patientId, input) {
  assertCan(actor, 'identity');
  const patient = getPatient(db, patientId);
  guardActive(patient);
  if (!erRecords(patient).at(-1)?.unidentified) throw new Error('Patient is not unidentified');
  const person = cleanPerson(db, input, trimmed(input.name), false);
  return commitPatient(db, actor, 'identity', patientId, 'Identity updated', (p, at) => {
    Object.assign(p, person);
    const er = erRecords(p).at(-1);
    er.unidentified = false;
    er.identifiedAt = at;
  });
}

const minutesBetween = (from, to) => Math.floor((new Date(to) - new Date(from)) / 60_000);

// CTAS 1 (target 0) is red until seen; otherwise amber from 75 % of the target, red once past it.
function waitFlag(info, waitedMin) {
  if (info.targetMin === 0 || waitedMin > info.targetMin) return 'red';
  return waitedMin >= info.targetMin * 0.75 ? 'amber' : 'ok';
}

const losFlag = min => (min >= LOS_RED_MIN ? 'red' : min >= LOS_AMBER_MIN ? 'amber' : 'ok');

// Time in the ER so far, for anyone there: from arrival if triaged, else from when the ER stay began.
export function timeInEr(patient, now) {
  const losMin = minutesBetween(patient.er?.arrivedAt ?? erStayStart(patient), now);
  return { losMin, losFlag: losFlag(losMin) };
}

// null unless the patient is in the ER with a triage record. waitedMin stops at the time seen.
export function erStatus(patient, now) {
  const er = patient.er;
  if (!er || er.leftAt) return null;
  const { level } = er.triages.at(-1);
  const info = ctasInfo(level);
  const seen = er.seenAt !== null;
  const waitedMin = minutesBetween(er.arrivedAt, seen ? er.seenAt : now);
  const { losMin, losFlag } = timeInEr(patient, now);
  const boarding = BOARDING.includes(er.decision?.kind) ? er.decision.kind : null;
  return {
    level, info: { ...info }, arrivedAt: er.arrivedAt, waitedMin,
    seen, seenAt: er.seenAt, seenBy: er.seenBy && { ...er.seenBy },
    waitFlag: seen ? null : waitFlag(info, waitedMin),
    losMin, losFlag,
    decision: er.decision && structuredClone(er.decision),
    boarding, boardingMin: boarding ? minutesBetween(er.decision.at, now) : null,
  };
}

// The ER board's summary counts over the patients now in the ER; longestMin is null when there are none.
export function erCounts(patients, now) {
  const statuses = patients.map(p => erStatus(p, now));
  return {
    waiting: patients.filter(p => currentStay(p).bed === null).length,
    notSeen: statuses.filter(s => s && !s.seen).length,
    boarding: statuses.filter(s => s?.boarding).length,
    longestMin: patients.length ? Math.max(...patients.map(p => timeInEr(p, now).losMin)) : null,
  };
}

// 1 point each for RR >= 22, SBP <= 100 and GCS < 15; a missing value scores nothing.
const qsofaPoints = ({ rr, sbp, gcs }) => Number(rr >= 22) + Number(sbp <= 100) + Number(gcs < 15);

// null unless the patient is in the ER. qSOFA uses the latest reading of each value; NEWS2 the latest complete set.
export function sepsisScreen(db, patient, now) {
  if (!inEr(patient) || patient.er?.leftAt) return null;
  const sets = vitalsFor(db, patient.id);
  const latest = Object.fromEntries(['rr', 'sbp', 'gcs'].map(f => [f, sets.findLast(v => v[f] !== undefined)?.[f]]));
  const known = Object.values(latest).filter(v => v !== undefined).length;
  const qsofa = known ? qsofaPoints(latest) : null;
  const news2 = latestNews2(db, patient.id)?.score.total ?? null;
  const age = ageAt(patient.dob, now);
  let result = 'negative';
  // An unknown age (an unidentified adult, as a rule) is screened as an adult and marked.
  if (age !== null && age < ADULT_AGE) result = 'not valid for age';
  else if (patient.er?.suspectedInfection) {
    if (qsofa >= 2 || news2 >= 5) result = 'positive';
    else if (known < 3) result = 'incomplete';
  }
  return { result, qsofa, news2, ...(age === null ? { ageUnknown: true } : {}) };
}
