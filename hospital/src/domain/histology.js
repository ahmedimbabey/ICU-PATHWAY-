// Histopathology: specimens logged from an operation or a bedside procedure, one request (and one report) for
// each, the lab's receipt, the pathologist's frozen results and report, and the team's review. A frozen section
// is sent when logged; routine specimens at sign out, or when the procedure ends.
//
// The team cannot write for a discharged patient; the lab and the pathologist still can.
import { assertCan, isDoctor } from '../roles.js';
import { operationInfo } from '../data/theatre.js';
import { procedureInfo } from '../data/procedures.js';
import { SPECIMEN_SITES, CONTAINERS, FROZEN_RESULTS, RECEIPT_PROBLEMS, FROZEN_TARGET_MIN } from '../data/histology.js';
import { getPatient, guardActive } from './patients.js';
import { listStaff } from './staff.js';
import { sendUnsent } from './specimen-send.js';

const MINUTE = 60_000;
const LATE_HOURS = 2;
const NO_PROBLEM = RECEIPT_PROBLEMS[0];

const text = value => String(value ?? '').trim();
const who = actor => ({ name: actor.name, role: actor.role });
// Times are entered to the minute, so a later step counts from the start of the earlier one's minute.
const minuteOf = iso => Math.floor(Date.parse(iso) / MINUTE) * MINUTE;
const findSpecimen = (st, id) => st.specimens.find(s => s.id === id);
const findRequest = (st, id) => st.histology.find(r => r.id === id);
const sameSource = (a, b) => a.kind === b.kind && a.id === b.id;
const requestFor = (st, source) => st.histology.find(r => sameSource(r.source, source));
const specimensOf = (st, requestId) => st.specimens.filter(s => s.requestId === requestId);
const logged = (st, source) => {
  const request = requestFor(st, source);
  return request ? specimensOf(st, request.id) : [];
};
const sourceRecord = (st, { kind, id }) => (kind === 'case' ? st.cases : st.procedures).find(x => x.id === id);

// The case or procedure record a source names.
function recordOf(db, source) {
  if (source?.kind !== 'case' && source?.kind !== 'procedure') throw new Error('Unknown specimen source');
  const record = sourceRecord(db.state, source);
  if (!record) throw new Error(source.kind === 'case' ? 'Unknown case' : 'Unknown procedure record');
  return record;
}

// A case's specimens are the theatre team's (theatre nurse or surgeon), a procedure's any doctor's too.
function assertTeam(actor, kind) {
  assertCan(actor, 'logSpecimen');
  if (kind === 'case' && isDoctor(actor) && actor.role !== 'surgeon') {
    throw new Error(`Not permitted: ${actor.role} cannot logSpecimen for an operation`);
  }
}

function specimenById(db, id) {
  const specimen = findSpecimen(db.state, id);
  if (!specimen) throw new Error('Unknown specimen');
  return specimen;
}

function requestById(db, id) {
  const request = findRequest(db.state, id);
  if (!request) throw new Error('Unknown histology request');
  return request;
}

const patientOf = (db, specimen) => findRequest(db.state, specimen.requestId).patientId;
const specimenRecord = (db, id) => structuredClone(findSpecimen(db.state, id));
const withSpecimens = (st, request) => structuredClone({ ...request, specimens: specimensOf(st, request.id) });
const requestRecord = (db, id) => withSpecimens(db.state, findRequest(db.state, id));

export function onTeam(actor, kind) {
  try { assertTeam(actor, kind); return true; } catch { return false; }
}

// ---- what the log gives other records ----

export function specimensFor(db, source) {
  return structuredClone(logged(db.state, source));
}

export const allLabelled = (st, source) => logged(st, source).every(s => s.labelledAt);

// The specimen fields an operation note or procedure record takes from the log; null when nothing was logged.
export function specimenFields(st, source) {
  const list = logged(st, source);
  if (!list.length) return null;
  return { specimens: true, specimenText: list.map(s => `${s.label} ${s.site}`).join('; ') };
}

// Sends the source's unsent specimens. Must run inside a commit, through its `afterLog`.
export function sendSpecimens(db, st, actor, source, at, afterLog) {
  const request = requestFor(st, source);
  if (request) sendUnsent(db, st, actor, request.patientId, r => r.id === request.id, at, afterLog);
}

// The surgeons who can be told a case's frozen result: its surgeon, and any surgeon who has taken part in it.
export function caseSurgeons(db, c) {
  const took = [c.bookedBy, c.note?.recordedBy, ...logged(db.state, { kind: 'case', id: c.id }).map(s => s.loggedBy),
    ...Object.values(c.who).flatMap(phase => Object.values(phase.ticks).map(t => t.by))];
  const names = new Set(took.filter(by => by?.role === 'surgeon').map(by => by.name));
  return listStaff(db).filter(s => s.role === 'surgeon' && (s.id === c.surgeonId || names.has(s.name)));
}

// For a procedure the operator, or until it is recorded as done the doctors who planned it or logged from it.
function proceduralists(db, p) {
  if (p.done) return listStaff(db).filter(s => s.id === p.done.operatorId);
  const names = new Set([p.plannedBy, ...logged(db.state, { kind: 'procedure', id: p.id }).map(s => s.loggedBy)].map(by => by.name));
  return listStaff(db).filter(s => isDoctor(s) && names.has(s.name));
}

// The surgeons a request's frozen result can be told to.
export function frozenSurgeons(db, requestId) {
  const { source } = requestById(db, requestId);
  const record = sourceRecord(db.state, source);
  return source.kind === 'case' ? caseSurgeons(db, record) : proceduralists(db, record);
}

// ---- logging ----

// The earliest time a specimen can have been taken. Refuses outside the logging window.
function takenFrom(db, kind, record) {
  if (kind === 'case') {
    if (record.cancelled) throw new Error('Case is cancelled');
    if (!record.who.timeOut.completeAt) throw new Error('Complete time out first');
    if (record.who.signOut.completeAt) throw new Error('Sign out is already complete');
    return { from: minuteOf(record.who.timeOut.completeAt), tooEarly: 'The time taken cannot be before the time out' };
  }
  if (record.status === 'abandoned') throw new Error('Procedure was abandoned');
  if (record.status === 'planned') throw new Error('Complete the time-out first');
  if (record.done && db.now().getTime() - Date.parse(record.done.recordedAt) > LATE_HOURS * 60 * MINUTE) {
    throw new Error('Too long after the procedure to log a specimen');
  }
  // An emergency may have started before its time-out.
  const from = record.urgency === 'Emergency' ? db.now().getTime() - 24 * 60 * MINUTE : minuteOf(record.timeout.at);
  return { from, tooEarly: 'The time taken cannot be before the time-out' };
}

// Whether `actor` may log a specimen from this source now.
export function loggingOpen(db, actor, source) {
  try {
    assertTeam(actor, source.kind);
    const record = recordOf(db, source);
    guardActive(getPatient(db, record.patientId));
    takenFrom(db, source.kind, record);
    return !requestFor(db.state, source)?.report && logged(db.state, source).length < 26;
  } catch {
    return false;
  }
}

const clinicalDetails = (kind, record) =>
  `${record.indication} — ${kind === 'case' ? operationInfo(record.operationId).name : procedureInfo(record.procedureId).name}`;

// The next number of the year. Must run inside a commit.
function nextNumber(st, date) {
  const year = String(date).slice(2, 4);
  st.histologySeq[year] = (st.histologySeq[year] ?? 0) + 1;
  return `H-${year}-${String(st.histologySeq[year]).padStart(4, '0')}`;
}

export function logSpecimen(db, actor, source, input) {
  if (source?.kind !== 'case' && source?.kind !== 'procedure') throw new Error('Unknown specimen source');
  const { kind } = source;
  assertTeam(actor, kind);
  const record = recordOf(db, source);
  const { patientId } = record;
  guardActive(getPatient(db, patientId));
  const { from, tooEarly } = takenFrom(db, kind, record);
  const existing = requestFor(db.state, source);
  if (existing?.report) throw new Error('The report is already written');
  const count = logged(db.state, source).length;
  if (count >= 26) throw new Error('No more specimen letters for this request');

  const { site, container, pots, frozen } = input;
  if (!SPECIMEN_SITES.includes(site)) throw new Error('Unknown site');
  const description = text(input.description);
  if (!description) throw new Error('Description is required');
  if (!CONTAINERS.includes(container)) throw new Error('Unknown container');
  if (!Number.isInteger(pots) || pots < 1) throw new Error('Pots must be a whole number, 1 or more');
  if (typeof frozen !== 'boolean') throw new Error('Say whether this is a frozen section');
  if (frozen && kind !== 'case') throw new Error('Frozen sections are for operations');
  const taken = Date.parse(input.takenAt);
  if (Number.isNaN(taken)) throw new Error('Enter the time taken');
  if (taken > db.now().getTime()) throw new Error('The time taken cannot be in the future');
  if (taken < from) throw new Error(tooEarly);

  const id = db.commit(actor, 'specimen-logged', patientId, `Specimen logged: ${site}`, (st, afterLog) => {
    const at = db.now().toISOString();
    let request = requestFor(st, source);
    if (!request) {
      request = {
        id: db.id('hr'), number: nextNumber(st, kind === 'case' ? record.date : at), patientId, source: { kind, id: source.id },
        clinicalDetails: clinicalDetails(kind, record), createdAt: at, report: null, addenda: [], reviewed: null,
      };
      st.histology.push(request);
    }
    const letter = String.fromCharCode(65 + count);
    const specimen = {
      id: db.id('sp'), requestId: request.id, label: `${request.number}-${letter}`, letter, site, description, container, pots,
      frozen, takenAt: new Date(taken).toISOString(), loggedBy: who(actor), labelledAt: null, sentAt: frozen ? at : null,
      received: null, frozenResult: null,
    };
    st.specimens.push(specimen);
    if (frozen) afterLog(() => db.log(actor, 'frozen-sent', patientId, `Frozen section sent: ${site}`));

    const owner = sourceRecord(st, source);
    // "Specimens labelled" has to be ticked again once the new one is labelled.
    if (kind === 'case') delete owner.who.signOut.ticks.specimens;
    else if (owner.done) sendSpecimens(db, st, actor, source, at, afterLog);
    const written = kind === 'case' ? owner.note : owner.done;
    if (written) Object.assign(written, specimenFields(st, source));
    return specimen.id;
  });
  return specimenRecord(db, id);
}

// A change the team makes to a specimen or its request.
function teamRequest(db, actor, requestId) {
  const request = requestById(db, requestId);
  assertTeam(actor, request.source.kind);
  guardActive(getPatient(db, request.patientId));
  return request;
}

export function confirmLabelled(db, actor, specimenId) {
  assertCan(actor, 'logSpecimen');
  const specimen = specimenById(db, specimenId);
  const { patientId } = teamRequest(db, actor, specimen.requestId);
  if (specimen.labelledAt) throw new Error('Already confirmed as labelled');
  db.commit(actor, 'specimen-labelled', patientId, 'Specimen labelled', st => {
    findSpecimen(st, specimenId).labelledAt = db.now().toISOString();
  });
  return specimenRecord(db, specimenId);
}

export function setClinicalDetails(db, actor, requestId, value) {
  assertCan(actor, 'logSpecimen');
  const { patientId } = teamRequest(db, actor, requestId);
  if (specimensOf(db.state, requestId).some(s => s.sentAt)) throw new Error('Specimens have already been sent');
  const details = text(value);
  if (!details) throw new Error('Clinical details are required');
  db.commit(actor, 'histology-details', patientId, 'Histology clinical details updated', st => {
    findRequest(st, requestId).clinicalDetails = details;
  });
  return requestRecord(db, requestId);
}

// ---- lab and pathologist ----

export function receiveSpecimen(db, actor, specimenId, { at, problem }) {
  assertCan(actor, 'receiveSpecimen');
  const specimen = specimenById(db, specimenId);
  if (!specimen.sentAt) throw new Error('Specimen has not been sent');
  if (specimen.received) throw new Error('Specimen already received');
  if (!RECEIPT_PROBLEMS.includes(problem)) throw new Error('Unknown problem');
  const t = Date.parse(at);
  if (Number.isNaN(t)) throw new Error('Enter the time received');
  if (t > db.now().getTime()) throw new Error('The time received cannot be in the future');
  if (t < minuteOf(specimen.sentAt)) throw new Error('Received cannot be before sent');
  const patientId = patientOf(db, specimen);
  db.commit(actor, 'specimen-received', patientId, 'Specimen received', (st, afterLog) => {
    findSpecimen(st, specimenId).received = { at: new Date(t).toISOString(), by: who(actor), problem, resolved: null };
    if (problem !== NO_PROBLEM) {
      afterLog(() => db.log(actor, 'specimen-problem', patientId, `Specimen problem: ${problem}`));
    }
  });
  return specimenRecord(db, specimenId);
}

export const openProblem = s => !!s.received && s.received.problem !== NO_PROBLEM && !s.received.resolved;

export function resolveSpecimenProblem(db, actor, specimenId) {
  assertCan(actor, 'reviewHistology');
  const specimen = specimenById(db, specimenId);
  const patientId = patientOf(db, specimen);
  guardActive(getPatient(db, patientId));
  if (!openProblem(specimen)) throw new Error('No open problem');
  db.commit(actor, 'specimen-problem-resolved', patientId, 'Specimen problem resolved', st => {
    findSpecimen(st, specimenId).received.resolved = { at: db.now().toISOString(), by: who(actor) };
  });
  return specimenRecord(db, specimenId);
}

export function recordFrozenResult(db, actor, specimenId, input) {
  assertCan(actor, 'reportHistology');
  const specimen = specimenById(db, specimenId);
  if (!specimen.frozen) throw new Error('Not a frozen section');
  if (specimen.frozenResult) throw new Error('Result already recorded');
  const request = findRequest(db.state, specimen.requestId);
  if (request.report) throw new Error('The report is already written');
  const { category, surgeonTold } = input;
  if (!FROZEN_RESULTS.includes(category)) throw new Error('Unknown result');
  if (!frozenSurgeons(db, request.id).some(s => s.id === surgeonTold)) throw new Error('Name the surgeon who was told');
  db.commit(actor, 'frozen-result', request.patientId, `Frozen section result: ${category}`, st => {
    findSpecimen(st, specimenId).frozenResult = {
      category, text: text(input.text) || null, at: db.now().toISOString(), by: who(actor), surgeonTold,
    };
  });
  return specimenRecord(db, specimenId);
}

// No more specimens are expected: sign out is complete or the procedure has ended. A patient who has left
// hospital will have no more either.
function sourceClosed(db, request) {
  const record = sourceRecord(db.state, request.source);
  if (getPatient(db, request.patientId).dischargedAt) return true;
  return request.source.kind === 'case' ? !!record.who.signOut.completeAt : !!(record.done || record.abandoned);
}

const allReceived = (st, request) => specimensOf(st, request.id).every(s => s.frozen || s.received);

export function reportHistology(db, actor, requestId, input) {
  assertCan(actor, 'reportHistology');
  const request = requestById(db, requestId);
  if (request.report) throw new Error('Report already written — add an addendum');
  if (!sourceClosed(db, request)) {
    throw new Error(`The ${request.source.kind === 'case' ? 'operation' : 'procedure'} is still in progress`);
  }
  if (!allReceived(db.state, request)) throw new Error('Every specimen must be received first');
  const [macro, micro, diagnosis] = [input.macro, input.micro, input.diagnosis].map(text);
  if (!macro || !micro || !diagnosis) throw new Error('Macroscopic description, microscopic description and diagnosis are required');
  const { urgent } = input;
  if (typeof urgent !== 'boolean') throw new Error('Say whether the finding is urgent');
  const summary = `Histology reported${urgent ? ' (urgent)' : ''}`;
  db.commit(actor, 'histology-reported', request.patientId, summary, st => {
    findRequest(st, requestId).report = {
      macro, micro, diagnosis, comment: text(input.comment) || null, urgent, at: db.now().toISOString(), by: who(actor),
    };
  });
  return requestRecord(db, requestId);
}

// An addendum may change what the team has read, so the report is to be reviewed again.
export function addHistologyAddendum(db, actor, requestId, value) {
  assertCan(actor, 'reportHistology');
  const request = requestById(db, requestId);
  if (!request.report) throw new Error('No report yet');
  const body = text(value);
  if (!body) throw new Error('Addendum text is required');
  db.commit(actor, 'histology-addendum', request.patientId, 'Histology addendum', st => {
    const record = findRequest(st, requestId);
    record.addenda.push({ at: db.now().toISOString(), by: who(actor), text: body });
    record.reviewed = null;
  });
  return requestRecord(db, requestId);
}

// ---- team ----

export function reviewHistology(db, actor, requestId) {
  assertCan(actor, 'reviewHistology');
  const request = requestById(db, requestId);
  guardActive(getPatient(db, request.patientId));
  if (!request.report) throw new Error('No report yet');
  if (request.reviewed) throw new Error('Already reviewed');
  db.commit(actor, 'histology-reviewed', request.patientId, 'Histology reviewed', st => {
    findRequest(st, requestId).reviewed = { at: db.now().toISOString(), by: who(actor) };
  });
  return requestRecord(db, requestId);
}

// ---- status and lists ----

// A rapid result is still wanted. The full report closes the question.
const awaitingFrozen = (request, s) => s.frozen && !s.frozenResult && !request.report;

function statusLabel(request, list) {
  if (request.reviewed) return 'Reviewed';
  if (request.report) return 'Reported';
  if (!list.some(s => s.sentAt)) return 'Not sent';
  // A frozen section need not be received, unless it is all there is.
  const routine = list.filter(s => !s.frozen);
  return (routine.length ? routine : list).every(s => s.received) ? 'Received' : 'Sent';
}

export function histologyStatus(db, request, now) {
  const list = specimensOf(db.state, request.id);
  const waiting = list.filter(s => awaitingFrozen(request, s));
  // The team can no longer write once the patient has left hospital, so it is asked neither to review nor to
  // resolve a problem. The queue keeps showing the problem.
  const gone = !!getPatient(db, request.patientId).dischargedAt;
  const unreviewed = !!request.report && !request.reviewed && !gone;
  const chips = [
    !request.report && 'Histology pending',
    waiting.length && 'Frozen section pending',
    waiting.some(s => now.getTime() - Date.parse(s.sentAt) > FROZEN_TARGET_MIN * MINUTE) && 'Frozen section overdue',
    unreviewed && 'Histology reported — review',
    unreviewed && request.report.urgent && 'Urgent histology',
    !gone && list.some(openProblem) && 'Specimen problem',
  ].filter(Boolean);
  return { label: statusLabel(request, list), chips };
}

// The lab and pathologist queue. `frozen` and `toReceive` are { specimen, request }, longest sent first;
// `toReport` is requests with their specimens, oldest first; `problems` the specimens received with a problem
// that is not resolved.
export function histologyQueue(db) {
  const st = db.state;
  const sent = st.specimens.filter(s => s.sentAt)
    .map(specimen => ({ specimen, request: findRequest(st, specimen.requestId) }))
    .sort((a, b) => a.specimen.sentAt.localeCompare(b.specimen.sentAt));
  const toReport = st.histology
    .filter(r => !r.report && sourceClosed(db, r) && allReceived(st, r))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return {
    frozen: structuredClone(sent.filter(x => awaitingFrozen(x.request, x.specimen))),
    // A frozen section joins these once its rapid result is out, or the report has closed the question.
    toReceive: structuredClone(sent.filter(({ specimen: s, request }) => !s.received && (!s.frozen || s.frozenResult || request.report))),
    toReport: toReport.map(r => withSpecimens(st, r)),
    problems: structuredClone(sent.filter(x => openProblem(x.specimen))),
  };
}

// The patient's requests with their specimens, oldest first.
export function histologyFor(db, patientId) {
  return db.state.histology.filter(r => r.patientId === patientId).map(r => withSpecimens(db.state, r));
}
