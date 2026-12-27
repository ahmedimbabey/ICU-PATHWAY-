// Shift handover: one card per active patient, built from the chart, plus a concerns line per shift.
// Only signed notes are read, never drafts. The concerns text never goes into an audit summary.
import { assertCan } from '../roles.js';
import { shiftWindow, dayKey } from '../time.js';
import { getPatient, guardActive, listUnit, currentStay } from './patients.js';
import { latestNews2 } from './news2.js';
import { vitalsFor, flagVitals } from './vitals.js';
import { bundleStatus } from './bundles.js';
import { abnormalLabs, firstLine, OPEN } from './summary.js';
import { icuSummary } from './icu.js';
import { erStatus, sepsisScreen } from './er.js';
import { obsStatus, wardStayStart } from './obs.js';
import { escalationStatus } from './escalation.js';
import { riskStatus } from './risk.js';
import { dischargePlanStatus } from './discharge-plan.js';
import { proceduresFor, procedureStatus } from './procedures.js';
import { procedureInfo } from '../data/procedures.js';
import { casesFor, caseStatus, operationName, isInTheatre } from './theatre.js';
import { histologyFor, histologyStatus, openProblem } from './histology.js';
import { operationInfo, ADDITIONAL_CHOICES, ABANDONED_BEFORE_START } from '../data/theatre.js';

const ORDER_LABELS = { lab: 'Lab', imaging: 'Imaging', consult: 'Consult', med: 'Medication' };

export const SHIFT_CHANGED = 'The shift has changed — check the concerns before saving.';

const copyNote = n => (n ? { ...n, author: { ...n.author } } : null);

// expectedShiftStart: the shift the writer was looking at; the save is refused if it has since ended.
export function saveHandoverNote(db, actor, patientId, text, expectedShiftStart) {
  assertCan(actor, 'handover');
  guardActive(getPatient(db, patientId));
  if (expectedShiftStart && expectedShiftStart.getTime() !== shiftWindow(db.now()).start.getTime()) throw new Error(SHIFT_CHANGED);
  const id = db.commit(actor, 'handoverNote', patientId, 'Handover concerns updated', st => {
    const note = {
      id: db.id('h'),
      patientId,
      shiftStart: shiftWindow(db.now()).start.toISOString(),
      text: String(text ?? '').trim(),
      author: { name: actor.name, role: actor.role },
      at: db.now().toISOString(),
    };
    st.handoverNotes.push(note);
    return note.id;
  });
  return copyNote(db.state.handoverNotes.find(n => n.id === id));
}

// The ICU block of a card. Like NEWS2 and vitals it shows the latest values, even on an ended shift's page;
// only `balanceShift` belongs to the shift.
function icuBlock(db, patientId, shift) {
  const now = db.now();
  const { balanceBetween, ...summary } = icuSummary(db, patientId, now);
  return { ...summary, balanceShift: balanceBetween(shift.start, new Date(Math.min(shift.end, now))) };
}

// The ER block of a card: the latest state, even on an ended shift's page. status is null when not triaged.
function erBlock(db, patient) {
  const now = db.now();
  return { status: erStatus(patient, now), sepsis: sepsisScreen(db, patient, now) };
}

// The ward block of a card: the latest state, even on an ended shift's page; only `review`, the last
// escalation review of this ward stay timed within the shift, belongs to the shift.
function wardBlock(db, patient, shift) {
  const now = db.now();
  const arrived = Date.parse(wardStayStart(patient));
  const review = db.state.escalations.findLast(e => e.patientId === patient.id && e.reviewed && Date.parse(e.triggerAt) >= arrived
    && Date.parse(e.reviewed.at) >= shift.start.getTime() && Date.parse(e.reviewed.at) < shift.end.getTime())?.reviewed;
  return {
    obs: obsStatus(db, patient, now),
    escalation: escalationStatus(db, patient, now),
    review: review ? structuredClone(review) : null,
    risk: riskStatus(db, patient, now),
    plan: dischargePlanStatus(patient, now),
  };
}

// Procedures done within the shift, and those still planned with their status now; null when there are neither.
function procedureBlock(db, patientId, shift) {
  const now = db.now();
  const all = proceduresFor(db, patientId);
  const named = p => ({ name: procedureInfo(p.procedureId).name, side: p.side });
  const done = all.filter(p => p.status === 'done' && Date.parse(p.done.endAt) >= shift.start.getTime() && Date.parse(p.done.endAt) < shift.end.getTime())
    .sort((a, b) => Date.parse(a.done.endAt) - Date.parse(b.done.endAt))
    .map(p => ({
      ...named(p),
      at: p.done.endAt,
      complications: p.done.complications.map(c => (c === 'Other' ? `Other: ${p.done.complicationOther}` : c)).join(', '),
    }));
  const planned = all.filter(p => p.status === 'planned' || p.status === 'timeout')
    .map(p => ({ ...named(p), label: procedureStatus(db, p, now).label }));
  return done.length || planned.length ? { done, planned } : null;
}

// An operation is done, for handover, once signed out: at the noted time out of theatre, else at sign out.
const finishedAt = c => c.note?.times.outOfTheatre ?? c.who.signOut.completeAt;

function doneOperation(c) {
  const { note } = c;
  const abandoned = note?.operationPerformed === ABANDONED_BEFORE_START;
  const performed = note && !abandoned ? operationInfo(note.operationPerformed).name : operationName(c);
  const { choice, items } = note?.additional ?? {};
  return {
    name: performed,
    side: c.side,
    at: finishedAt(c),
    abandoned,
    // null until the operation note is written.
    complications: note ? note.complications.map(x => (x === 'Other' ? `Other: ${note.complicationOther}` : x)).join(', ') : null,
    additional: !choice || choice === ADDITIONAL_CHOICES[0] ? null : [choice, items.join(', ')].filter(Boolean).join(': '),
  };
}

// Operations done within the shift, and those of today and tomorrow with their status now, along with any the
// patient is still in theatre or recovery for; null when there are neither.
function theatreBlock(db, patientId, shift) {
  const now = db.now();
  const all = casesFor(db, patientId);
  const [today, tomorrow] = [dayKey(now), dayKey(now, 1)];
  const inShift = t => Date.parse(t) >= shift.start.getTime() && Date.parse(t) < shift.end.getTime();
  const done = all.filter(c => !c.cancelled && c.who.signOut.completeAt && inShift(finishedAt(c)))
    .sort((a, b) => Date.parse(finishedAt(a)) - Date.parse(finishedAt(b)))
    .map(doneOperation);
  const listed = all.filter(c => c.date === today || c.date === tomorrow || isInTheatre(db, c))
    .sort((a, b) => a.date.localeCompare(b.date) || a.theatreId.localeCompare(b.theatreId) || a.position - b.position)
    .map(c => ({
      name: operationName(c),
      side: c.side,
      day: c.date === today ? 'Today' : c.date === tomorrow ? 'Tomorrow' : c.date,
      label: caseStatus(db, c, now).label,
    }));
  return done.length || listed.length ? { done, listed } : null;
}

// The patient's histology as it stands now: requests with no report yet, and reports not yet reviewed, the
// urgent findings apart; null when there is none of these.
function histologyBlock(db, patientId) {
  const block = { pending: [], review: [], urgent: [] };
  for (const request of histologyFor(db, patientId)) {
    const name = `${request.number} ${request.specimens.map(s => s.site).join(', ')}`;
    if (!request.report) {
      const problem = request.specimens.some(openProblem) && 'Specimen problem';
      block.pending.push([name, histologyStatus(db, request, db.now()).label, problem].filter(Boolean).join(' · '));
    } else if (!request.reviewed) {
      block[request.report.urgent ? 'urgent' : 'review'].push(`${name} · ${request.report.diagnosis}`);
    }
  }
  return Object.values(block).some(list => list.length) ? block : null;
}

function card(db, patient, shift, now) {
  const pid = patient.id;
  const inShift = t => Date.parse(t) >= shift.start.getTime() && Date.parse(t) < shift.end.getTime();
  const byTime = key => (a, b) => Date.parse(a[key]) - Date.parse(b[key]);

  const vitals = vitalsFor(db, pid).at(-1) ?? null;
  // The shift's latest note, plus the latest addendum signed since it (to any note), kept apart so neither hides the other.
  const lastNote = kind => {
    const signed = db.state.notes.filter(n => n.patientId === pid && n.kind === kind && inShift(n.signedAt)).sort(byTime('signedAt'));
    const note = signed.findLast(n => n.parentId === null);
    const addendum = signed.findLast(n => n.parentId !== null && (!note || Date.parse(n.signedAt) >= Date.parse(note.signedAt)));
    return { note: note ? firstLine(note.text) : null, addendum: addendum ? firstLine(addendum.text) : null };
  };
  const drug = orderId => db.state.orders.find(o => o.id === orderId)?.details.drug ?? 'Unknown drug';
  const procedures = procedureBlock(db, pid, shift);
  const theatre = theatreBlock(db, pid, shift);
  const histology = histologyBlock(db, pid);

  return {
    patient: structuredClone(patient),
    bed: currentStay(patient).bed,
    ...(currentStay(patient).unit === 'icu' ? { icu: icuBlock(db, pid, shift) } : {}),
    ...(currentStay(patient).unit === 'er' ? { er: erBlock(db, patient) } : {}),
    ...(currentStay(patient).unit === 'ward' ? { ward: wardBlock(db, patient, shift) } : {}),
    ...(procedures ? { procedures } : {}),
    ...(theatre ? { theatre } : {}),
    ...(histology ? { histology } : {}),
    news2: latestNews2(db, pid),
    vitalsAt: vitals?.at ?? null,
    abnormalVitals: vitals ? Object.entries(flagVitals(vitals)).map(([field, flag]) => ({ field, value: vitals[field], flag })) : [],
    abnormalLabs: abnormalLabs(db, pid),
    doses: db.state.doses.filter(d => d.patientId === pid && inShift(d.at)).sort(byTime('at'))
      .map(d => ({ drug: drug(d.orderId), outcome: d.outcome, note: d.note, at: d.at })),
    pendingOrders: db.state.orders.filter(o => o.patientId === pid && OPEN.includes(o.status))
      .map(o => `${ORDER_LABELS[o.type]}: ${o.details.panel ?? o.details.study ?? o.details.specialty ?? o.details.drug} (${o.urgency})`),
    bundleItems: bundleStatus(db, pid, now).flatMap(s => s.items
      .filter(i => i.state !== 'done')
      .map(i => ({ bundle: s.bundle.name, item: i.item.text, state: i.state }))),
    lastNotes: { doctor: lastNote('doctor'), nursing: lastNote('nursing') },
    concerns: copyNote(db.state.handoverNotes.findLast(n => n.patientId === pid && n.shiftStart === shift.start.toISOString())),
  };
}

export function handoverFor(db, unit, now) {
  const shift = shiftWindow(now);
  return { shift, patients: listUnit(db, unit).map(p => card(db, p, shift, now)) };
}
