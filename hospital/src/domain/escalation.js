// Ward escalation of a deteriorating patient. What is open is worked out on read from the vitals sets since
// the patient arrived on the ward and the `escalations` records; a record is created by the first write.
import { assertCan, isDoctor } from '../roles.js';
import { ESCALATION } from '../data/ward.js';
import { startOfMinute } from '../time.js';
import { onWard, wardStayStart } from './obs.js';
import { vitalsFor } from './vitals.js';
import { findStaff } from './staff.js';
import { news2 } from './news2.js';

const MIN = 60_000;
const RANK = { urgent: 1, emergency: 2 };
const rank = level => RANK[level] ?? 0;

export function escalationTriggerLevel(score) {
  if (!score) return null;
  const { urgent, emergency } = ESCALATION.levels;
  if (score.total >= emergency.minTotal) return 'emergency';
  return score.total >= urgent.minTotal || Object.values(score.parts).includes(urgent.singleParam) ? 'urgent' : null;
}

// True when the open level `after` is a new escalation or a higher one than `before`.
export const raisesEscalation = (before, after) => rank(after) > rank(before);

// After a review, a set opens a new escalation only at a higher level, or long enough afterwards. A higher
// level counts when it was typed in after the review was saved, however early it was charted: the reviewer
// cannot have seen it.
function reopens({ at, recordedAt, level }, last) {
  if (!last) return true;
  if (rank(level) > rank(last.level)) return Date.parse(recordedAt) >= Date.parse(last.reviewed.recordedAt);
  return Date.parse(at) - Date.parse(last.reviewed.at) > ESCALATION.REOPEN_AFTER_MIN * MIN;
}

// { open: { level, triggerAt, record|null } | null, lastReviewed: record|null }, or null off the ward.
function readWardStay(db, patient) {
  const arrived = wardStayStart(patient);
  if (arrived === null) return null;
  const since = t => Date.parse(t) >= Date.parse(arrived);
  const records = db.state.escalations.filter(e => e.patientId === patient.id && since(e.triggerAt));
  // Records are reviewed in the order they are written: only one is ever open.
  const lastReviewed = records.findLast(e => e.reviewed) ?? null;

  const triggers = vitalsFor(db, patient.id)
    .filter(v => since(v.at))
    .map(v => ({ at: v.at, recordedAt: v.recordedAt ?? v.at, level: escalationTriggerLevel(news2(v)) }))
    .filter(x => x.level);
  const first = triggers.findIndex(x => reopens(x, lastReviewed));
  if (first === -1) return { open: null, lastReviewed };

  const own = triggers.slice(first);
  const emergency = own.find(x => x.level === 'emergency');
  const record = records.find(e => !e.reviewed && e.endedAt === null) ?? null;
  return {
    open: { level: emergency ? 'emergency' : 'urgent', triggerAt: (emergency ?? own[0]).at, record },
    lastReviewed,
  };
}

export const openEscalationLevel = (db, patient) => readWardStay(db, patient)?.open?.level ?? null;

// A rise in level voids the earlier informed step.
const informedFor = ({ record, level }) => (record?.level === level ? record.informed : null);

export function escalationStatus(db, patient, now) {
  const stay = readWardStay(db, patient);
  if (!stay) return null;
  if (!stay.open) return { open: false, lastReviewed: structuredClone(stay.lastReviewed) };
  const { level, triggerAt } = stay.open;
  const informed = structuredClone(informedFor(stay.open));
  const target = ESCALATION.levels[level];
  const elapsed = t => Date.parse(t) - Date.parse(triggerAt);
  return {
    open: true,
    level,
    triggerAt,
    informed,
    reviewed: null,
    informedLate: elapsed(informed?.at ?? now.toISOString()) > target.informedMin * MIN,
    reviewLate: elapsed(now.toISOString()) > target.reviewedMin * MIN,
    minutesOpen: Math.floor(elapsed(now.toISOString()) / MIN),
  };
}

function openFor(db, patientId) {
  const open = readWardStay(db, onWard(db, patientId)).open;
  if (!open) throw new Error('No open escalation');
  return open;
}

// The ISO time of a step: not in the future, nor before the set that triggered it (to the minute).
function stepTime(db, at, { triggerAt }) {
  const ms = new Date(at).getTime();
  if (Number.isNaN(ms)) throw new Error('Invalid time');
  if (ms > db.now().getTime()) throw new Error('Time cannot be in the future');
  if (ms < startOfMinute(triggerAt).getTime()) throw new Error('Time cannot be before the triggering obs');
  return new Date(ms).toISOString();
}

// Creates or updates the record of the open escalation. Must run inside a commit.
function writeRecord(db, st, patientId, { record, level, triggerAt }, step) {
  let target = record && st.escalations.find(e => e.id === record.id);
  if (!target) {
    target = { id: db.id('e'), patientId, informed: null, reviewed: null, voidedInformed: [], endedAt: null, endedReason: null };
    st.escalations.push(target);
  }
  if (target.informed && target.level !== level) target.voidedInformed.push({ ...target.informed, level: target.level });
  Object.assign(target, { level, triggerAt, informed: informedFor({ record: target, level }) }, step);
  return target.id;
}

const recordById = (db, id) => structuredClone(db.state.escalations.find(e => e.id === id));

export function recordInformed(db, actor, patientId, { doctorId = null, doctorOther = null, at = db.now() }) {
  assertCan(actor, 'escalate');
  const open = openFor(db, patientId);
  if (informedFor(open)) throw new Error('Doctor already informed');
  if (doctorId && !isDoctor(findStaff(db, doctorId))) throw new Error('Choose a doctor');
  const other = doctorId ? null : String(doctorOther ?? '').trim() || null;
  if (!doctorId && !other) throw new Error('Name the doctor informed');
  const time = stepTime(db, at, open);
  if (Date.parse(time) < startOfMinute(db.now().getTime() - ESCALATION.INFORMED_BACK_MIN * MIN).getTime()) {
    throw new Error(`Time cannot be more than ${ESCALATION.INFORMED_BACK_MIN / 60} h ago`);
  }
  const informed = { at: time, by: { name: actor.name, role: actor.role }, doctorId: doctorId || null, doctorOther: other };
  const id = db.commit(actor, 'escalation-informed', patientId, 'Escalation: doctor informed',
    st => writeRecord(db, st, patientId, open, { informed }));
  return recordById(db, id);
}

// Closes the open escalation, with or without an informed step.
export function recordReviewed(db, actor, patientId, { outcome, at = db.now() }) {
  assertCan(actor, 'escalationReview');
  const open = openFor(db, patientId);
  if (!ESCALATION.REVIEW_OUTCOMES.includes(outcome)) throw new Error('Unknown outcome');
  const time = stepTime(db, at, open);
  const informed = informedFor(open);
  if (informed && Date.parse(time) < startOfMinute(informed.at).getTime()) throw new Error('Review cannot be before the doctor was informed');
  const reviewed = { at: time, recordedAt: db.now().toISOString(), by: { name: actor.name, role: actor.role }, outcome };
  const id = db.commit(actor, 'escalation-reviewed', patientId, `Escalation reviewed: ${outcome}`,
    st => writeRecord(db, st, patientId, open, { reviewed }));
  return recordById(db, id);
}
