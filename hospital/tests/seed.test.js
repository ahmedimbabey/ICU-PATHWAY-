import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDb } from '../src/db.js';
import { buildSeed, startingStock } from '../src/seed.js';
import { listStaff, signIn } from '../src/domain/staff.js';
import { listUnit, currentStay } from '../src/domain/patients.js';
import { erStatus, sepsisScreen } from '../src/domain/er.js';
import { queue } from '../src/domain/orders.js';
import { bundleStatus } from '../src/domain/bundles.js';
import { compliance } from '../src/domain/compliance.js';
import { BUNDLES, EVENT_TYPES } from '../src/data/bundles.js';
import { allergyMatch } from '../src/domain/pharmacy.js';
import { latestNews2 } from '../src/domain/news2.js';
import { icuSummary } from '../src/domain/icu.js';
import { rateHistory, infusionsFor } from '../src/domain/infusions.js';
import { obsStatus } from '../src/domain/obs.js';
import { escalationStatus } from '../src/domain/escalation.js';
import { riskStatus } from '../src/domain/risk.js';
import { dischargePlanStatus } from '../src/domain/discharge-plan.js';
import { handoverFor } from '../src/domain/handover.js';
import { shiftWindow } from '../src/time.js';
import { procedureStatus, procedureAlerts, proceduresFor } from '../src/domain/procedures.js';
import { consentState, cleanSignature } from '../src/domain/consent.js';
import { casesOn, casesFor, caseStatus, caseConsentPending } from '../src/domain/theatre.js';
import { anaestheticFor, anaestheticFlags } from '../src/domain/anaesthesia.js';
import {
  AIRWAY_PLANS, AIRWAY_DEVICES, END_AIRWAY, END_STATE, VENT_MODES, DRUGS, FLUIDS,
} from '../src/data/anaesthesia.js';
import { caseFlags } from '../src/domain/surgery-note.js';
import { chargesFor } from '../src/domain/charges.js';
import { owed } from '../src/domain/payments.js';
import { billable } from '../src/domain/adjustments.js';
import { preapprovalsFor } from '../src/domain/insurance.js';
import { accounts } from '../src/domain/accounts.js';
import { INSURERS } from '../src/data/insurers.js';
import { STARTING_PRICES } from '../src/data/prices.js';
import { SUPPLIES, STORES } from '../src/data/supplies.js';

const NOWS = [new Date(2026, 11, 20, 14, 30), new Date(2026, 11, 21, 3, 10)];
const dbAt = now => createDb({ storage: null, now: () => now, seed: buildSeed });

test('seed: 20 active patients (er 8, ward 8, icu 4) and 1 discharged', () => {
  for (const now of NOWS) {
    const db = dbAt(now);
    assert.deepEqual(['er', 'ward', 'icu'].map(u => listUnit(db, u).length), [8, 8, 4]);
    assert.equal(listUnit(db, 'discharged').length, 1);
    const d = listUnit(db, 'discharged')[0];
    assert.deepEqual(d.stays.map(s => s.unit), ['er', 'icu', 'ward']);
    const beds = listUnit(db, 'er').map(p => p.stays.at(-1).bed);
    // ER5 and ER6 stay free.
    assert.deepEqual(beds, ['ER1', 'ER2', 'ER3', 'ER4', null, null, null, null]);
  }
});

test('seed: every queue (pharmacy, lab, radiology, consult) is non-empty', () => {
  const db = dbAt(NOWS[0]);
  for (const q of ['pharmacy', 'lab', 'radiology', 'consult']) assert.ok(queue(db, q).length > 0, q);
  const pen = db.state.patients.find(p => allergyMatch('Piperacillin-tazobactam', p.allergies) && !p.dischargedAt);
  assert.ok(queue(db, 'pharmacy').some(o => o.patientId === pen.id && o.details.drug === 'Piperacillin-tazobactam'));
  const st = db.state.orders.map(o => o.status);
  for (const s of ['replied', 'reported', 'rejected', 'verified', 'resulted']) assert.ok(st.includes(s), s);
  assert.ok(db.state.orders.some(o => o.status === 'rejected' && o.rejectReason));
  const outcomes = db.state.doses.map(d => d.outcome);
  assert.ok(outcomes.includes('given') && outcomes.includes('held'));
});

test('seed: some bundle item is overdue at now, and compliance pct is between 50 and 99 for each unit', () => {
  for (const now of NOWS) {
    const db = dbAt(now);
    const overdue = db.state.patients.filter(p => !p.dischargedAt)
      .flatMap(p => bundleStatus(db, p.id, now)).flatMap(s => s.items).filter(i => i.state === 'overdue');
    assert.ok(overdue.length > 0);
    for (const u of compliance(db, now).byUnit) assert.ok(u.pct >= 50 && u.pct <= 99, `${u.unit} ${u.pct}`);
  }
});

test('seed: is deterministic for a fixed now (JSON equal across two calls)', () => {
  assert.equal(JSON.stringify(buildSeed(NOWS[0])), JSON.stringify(buildSeed(NOWS[0])));
});

test('seed: audit has an entry for every patient admission, nothing is dated after now', () => {
  const now = NOWS[0];
  const s = buildSeed(now);
  // ER arrivals are registered by triage rather than admitted.
  const registered = new Set(s.audit.filter(a => a.action === 'admit' || a.action === 'triage').map(a => a.patientId));
  assert.deepEqual([...registered].sort(), s.patients.map(p => p.id).sort());
  assert.ok(s.audit.every(a => Date.parse(a.at) <= now.getTime()));
});

test('seed: each active patient has notes, vitals and a resulted lab; seeding is fast', () => {
  const t = performance.now();
  const s = buildSeed(NOWS[0]);
  assert.ok(performance.now() - t < 3000);
  // Fresh ER arrivals (registered by triage, never admitted) have no notes or results yet.
  const admitted = new Set(s.audit.filter(a => a.action === 'admit').map(a => a.patientId));
  for (const p of s.patients.filter(x => !x.dischargedAt && admitted.has(x.id))) {
    const kinds = new Set(s.notes.filter(n => n.patientId === p.id).map(n => `${n.kind}/${n.type}`));
    for (const k of ['doctor/admission', 'doctor/progress', 'nursing/shift']) assert.ok(kinds.has(k), `${p.name} ${k}`);
    assert.ok(s.vitals.some(v => v.patientId === p.id));
    assert.ok(s.orders.some(o => o.patientId === p.id && o.type === 'lab' && o.status === 'resulted'), p.name);
  }
});

test('seed: ER sepsis bundle has items ticked on time and at least one missed (default bundles)', () => {
  const now = NOWS[0];
  const db = dbAt(now);
  const inst = db.state.bundleInstances.find(i => i.bundleId === 'sepsis-hour1' && i.endedAt === null);
  const due = Date.parse(inst.startedAt) + 60 * 60_000;
  const mine = db.state.ticks.filter(t => t.instanceId === inst.id);
  assert.ok(mine.some(t => Date.parse(t.at) <= due));
  assert.ok(mine.length < BUNDLES.find(b => b.id === 'sepsis-hour1').items.length);
});

test('seed: does not throw when bundle definitions are edited or removed', () => {
  const bundles = BUNDLES.map(b => ({ ...b }));
  const events = EVENT_TYPES.map(e => ({ ...e }));
  try {
    BUNDLES.splice(BUNDLES.findIndex(b => b.id === 'vap'), 1);
    BUNDLES.find(b => b.id === 'falls').items = [{ id: 'x1', text: 'New one' }, { id: 'x2', text: 'New two' }];
    BUNDLES.find(b => b.id === 'sepsis-hour1').items[0].id = 'renamed';
    EVENT_TYPES.splice(EVENT_TYPES.findIndex(e => e.id === 'chest_pain'), 1);
    const s = buildSeed(NOWS[0]);
    assert.equal(s.patients.filter(p => !p.dischargedAt).length, 20);
    assert.equal(s.patients.filter(p => p.dischargedAt).length, 1);
    BUNDLES.length = 0; EVENT_TYPES.length = 0;
    assert.equal(buildSeed(NOWS[0]).patients.length, 21);
  } finally {
    BUNDLES.splice(0, BUNDLES.length, ...bundles);
    EVENT_TYPES.splice(0, EVENT_TYPES.length, ...events);
  }
});

test('seed: 16 demo accounts that can sign in', () => {
  const db = dbAt(NOWS[0]);
  assert.deepEqual(listStaff(db).map(s => [s.id, s.loginId]), [
    ['doc-1', 'D1001'], ['doc-2', 'D1002'], ['nur-1', 'N2001'], ['pha-1', 'P3001'], ['lab-1', 'L4001'], ['rad-1', 'R5001'],
    ['adm-1', 'A9001'], ['con-card', 'C6001'], ['con-neph', 'C6002'], ['con-id', 'C6003'],
    ['sur-1', 'S7001'], ['sur-2', 'S7002'], ['ana-1', 'A8001'], ['thn-1', 'T8101'], ['pat-1', 'H4101'], ['fin-1', 'F7001'],
  ]);
  assert.equal(signIn(db, 'A9001', 'demo1234')?.id, 'adm-1');
});

test('seed: NEWS2 shows a high and an amber patient, and some patients are on oxygen', () => {
  for (const now of NOWS) {
    const db = dbAt(now);
    const bands = db.state.patients.filter(p => !p.dischargedAt).map(p => latestNews2(db, p.id)?.score.band);
    assert.ok(bands.includes('high'), bands.join());
    assert.ok(bands.includes('medium') || bands.includes('lowMedium'), bands.join());
    assert.ok(db.state.vitals.some(v => v.o2 === true));
  }
});

test('seed has ICU data', () => {
  // The last two are just after the 07:00 day boundary and late in an hour.
  for (const now of [...NOWS, new Date(2026, 11, 21, 7, 0), new Date(2026, 11, 21, 6, 59)]) {
    const db = dbAt(now);
    const icu = listUnit(db, 'icu');
    const summaries = icu.map(p => icuSummary(db, p.id, now));

    for (const p of icu) {
      const sets = db.state.vitals.filter(v => v.patientId === p.id && v.rass !== undefined && now - Date.parse(v.at) <= 24 * 3_600_000)
        .map(v => Date.parse(v.at)).sort((a, b) => a - b);
      assert.ok(sets.length >= 12, `${p.name} vitals ${sets.length}`);
      assert.ok(sets.every((t, i) => i === 0 || t - sets[i - 1] <= 2 * 3_600_000), `${p.name} vitals gap`);
      assert.ok(db.state.fluids.some(f => f.patientId === p.id && f.category === 'Urine'), `${p.name} urine`);
    }

    // Over the last full ICU day, so that it holds just after 07:00 too.
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getHours() < 7 ? 1 : 0), 7);
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1, 7);
    const balances = summaries.map(s => s.balanceBetween(yesterday, today));
    assert.ok(balances.some(b => b > 0) && balances.some(b => b < 0), balances.join());

    const ventilated = icu.filter((p, i) => summaries[i].devices.some(d => d.type === 'intubated' && d.site)
      && db.state.ventSettings.filter(v => v.patientId === p.id).length >= 2);
    assert.ok(ventilated.length >= 2, `ventilated ${ventilated.length}`);
    for (const p of ventilated) assert.ok(icuSummary(db, p.id, now).vent, p.name);

    const running = icu.flatMap(p => infusionsFor(db, p.id, now));
    assert.ok(running.length >= 2);
    assert.ok(running.some(r => rateHistory(db, r.order.id).filter(e => !e.initial && !e.voidedAt).length >= 3));
    assert.ok(!db.state.orders.some(o => o.details.frequency === 'infusion'));

    const orin = icu.findIndex(p => p.name === 'Orin Vexley');
    assert.ok(summaries[orin].devices.some(d => d.type === 'feeding_tube' && d.site === 'NG'), 'enteral feed without a tube');

    const devices = summaries.flatMap(s => s.devices);
    assert.ok(devices.every(d => d.site), 'site missing');
    assert.ok(devices.some(d => d.review), 'nothing due for review');
    assert.ok(devices.some(d => d.type === 'urinary_catheter' && d.review));
  }
});

test('seed has ER data', () => {
  // The last is soon after midnight, when arrivals fall on the previous day.
  for (const now of [...NOWS, new Date(2026, 11, 21, 0, 10)]) {
    const db = dbAt(now);
    const er = listUnit(db, 'er').map(p => ({ p, s: erStatus(p, now) }));
    assert.ok(er.length >= 6);
    assert.ok(er.every(x => x.s), 'every seeded ER patient is triaged');
    assert.deepEqual([...new Set(er.map(x => x.s.level))].sort(), [1, 2, 3, 4, 5]);
    assert.ok(er.filter(x => currentStay(x.p).bed === null).length >= 2, 'waiting');
    assert.ok(er.some(x => !x.s.seen && x.s.waitedMin > x.s.info.targetMin), 'overdue to be seen');
    assert.ok(er.some(x => x.s.seen && x.s.decision?.kind === 'home'), 'going home');
    assert.ok(er.some(x => x.s.boarding === 'icu' && x.s.boardingMin > 60), 'boarding for ICU');
    assert.ok(er.some(x => x.p.er.suspectedInfection && sepsisScreen(db, x.p, now).result === 'positive'), 'positive screen');
    assert.ok(er.some(x => x.p.er.unidentified && x.p.dob === null), 'unidentified');

    // Patients who came through the ER keep the finished visit.
    const moved = db.state.patients.filter(p => currentStay(p)?.unit !== 'er' && p.stays.some(s => s.unit === 'er'));
    assert.equal(moved.length, 3);
    for (const p of moved) {
      assert.equal(p.er.leftAt, p.stays.find(s => s.unit === 'er').to, p.name);
      assert.ok(p.er.seenAt && p.er.decision, p.name);
    }
  }
});

test('seed has ward data', () => {
  // Around the clock: midnight and both shift changes included.
  for (const now of [...NOWS, new Date(2026, 11, 21, 0, 10), new Date(2026, 11, 21, 7, 0), new Date(2026, 11, 21, 19, 0), new Date(2026, 11, 21, 23, 59)]) {
    const db = dbAt(now);
    const ward = listUnit(db, 'ward').map(p => ({
      p, obs: obsStatus(db, p, now), esc: escalationStatus(db, p, now), risk: riskStatus(db, p, now), plan: dischargePlanStatus(p, now),
    }));
    const names = rows => rows.map(r => r.p.name).join();
    const some = (test, n, label) => { const found = ward.filter(test); assert.equal(found.length, n, `${label}: ${names(found)} at ${now}`); };
    assert.ok(ward.length >= 8);
    some(r => r.obs.flag === 'red', 2, 'obs overdue');
    some(r => r.esc.open, 1, 'open escalations');
    some(r => r.esc.open && r.esc.level === 'urgent' && r.esc.informed && !r.esc.informedLate && !r.esc.reviewLate, 1, 'urgent, informed, not reviewed');
    some(r => !r.esc.open && r.esc.lastReviewed, 1, 'reviewed escalation');
    some(r => r.obs.source === 'override', 1, "doctor's override");
    assert.ok(ward.some(r => r.risk.tools.morse.last?.level === 'High'), 'high falls risk');
    assert.ok(ward.some(r => r.risk.tools.braden.last?.level === 'High'), 'high Braden risk');
    some(r => Object.values(r.risk.tools).some(t => t.state === 'overdue'), 1, 'risk assessment overdue');
    some(r => r.risk.anyDue, 1, 'risk due');
    some(r => r.plan.eddLabel === 'Today', 2, 'home today');
    some(r => r.plan.eddLabel === 'Today' && r.plan.fit && r.plan.done === r.plan.total, 1, 'fit, checklist complete');
    some(r => r.plan.eddLabel === 'Today' && r.plan.done < r.plan.total, 1, 'checklist incomplete');
    some(r => r.plan.eddLabel?.startsWith('Overdue'), 1, 'overdue EDD');
    const exEr = ward.find(r => r.p.name === 'Hollis Brandt');
    assert.ok(exEr.p.er.decision.kind === 'ward' && exEr.p.stays.some(s => s.unit === 'er'));
    // The smoke test builds on this patient having no discharge plan or escalation.
    assert.equal(ward.find(r => r.p.name === 'Juniper Cask').p.dischargePlan ?? null, null);

    // The review is on the handover of the shift it falls in: the previous one, early in a shift.
    const { shift } = handoverFor(db, 'ward', now);
    const reviews = when => handoverFor(db, 'ward', when).patients.filter(c => c.ward.review).map(c => c.patient.name);
    const reviewedAt = Date.parse(ward.find(r => !r.esc.open && r.esc.lastReviewed).esc.lastReviewed.reviewed.at);
    const current = reviewedAt >= shift.start.getTime();
    assert.deepEqual(reviews(now), current ? ['Cedric Holloway'] : [], `current at ${now}`);
    assert.deepEqual(reviews(new Date(shift.start.getTime() - 1)), current ? [] : ['Cedric Holloway'], `previous at ${now}`);
    if (now.getTime() === shiftWindow(now).start.getTime()) assert.equal(current, false);

    // The risk answers fit each patient.
    const answer = (name, tool, item) => ward.find(r => r.p.name === name).risk.tools[tool].last.answers[item];
    for (const r of ward) {
      const age = now.getFullYear() - Number(r.p.dob.slice(0, 4));
      assert.equal(r.risk.tools.padua.last.answers.age70, age >= 70 ? 1 : 0, `${r.p.name} age ${age}`);
    }
    assert.equal(answer('Juniper Cask', 'padua', 'obesity'), 1);
    assert.equal(answer('Hollis Brandt', 'padua', 'heartRespFailure'), 1);
    assert.equal(answer('Perdita Wexcombe', 'padua', 'infectionRheum'), 1);
    assert.equal(answer('Agnes Thornbury', 'padua', 'traumaSurgery'), 1);
    assert.equal(answer('Agnes Thornbury', 'morse', 'mental'), 1);
    assert.equal(answer('Bertram Oakes', 'morse', 'aid'), 1);
  }
});

test('seed has procedure data', () => {
  // Just after midnight and both shift changes included.
  for (const now of [...NOWS, new Date(2026, 11, 21, 0, 10), new Date(2026, 11, 21, 7, 0), new Date(2026, 11, 21, 19, 0)]) {
    const db = dbAt(now);
    const patient = id => db.state.patients.find(p => p.id === id);
    const named = name => db.state.patients.find(p => p.name === name);
    const all = db.state.procedures.map(p => ({ ...p, who: patient(p.patientId), view: procedureStatus(db, p, now) }));
    const one = (test, label) => {
      const found = all.filter(test);
      assert.equal(found.length, 1, `${label}: ${found.length} at ${now}`);
      return found[0];
    };
    const consentOf = proc => db.state.consents.find(c => c.id === proc.consentId);

    const cvc = one(p => p.procedureId === 'cvc' && p.status === 'done', 'completed CVC');
    assert.equal(consentState(db, consentOf(cvc), now), 'used');
    const lines = db.state.events.filter(e => e.patientId === cvc.patientId && e.type === 'central_line');
    assert.deepEqual(lines.map(e => [e.id, e.site, e.endedAt]), [[cvc.done.eventId, 'R IJ', null]]);
    assert.ok(bundleStatus(db, cvc.patientId, now).some(s => s.bundle.id === 'clabsi'));

    const drain = one(p => p.procedureId === 'chest_drain', 'chest drain');
    assert.deepEqual([drain.status, drain.done.complications], ['done', ['Pneumothorax']]);

    const lp = one(p => p.procedureId === 'lumbar_puncture', 'lumbar puncture');
    assert.deepEqual([lp.status, lp.view.label], ['planned', 'Consent pending']);

    const ready = one(p => p.status === 'planned' && p.view.label === 'Ready for time-out', 'consented, no time-out');
    assert.equal(ready.timeout, null);
    assert.equal(consentState(db, consentOf(ready), now), 'valid');

    one(p => p.status === 'abandoned', 'abandoned');

    const tube = one(p => p.procedureId === 'intubation', 'intubation');
    assert.deepEqual([tube.status, tube.urgency], ['done', 'Emergency']);
    assert.deepEqual([consentOf(tube).type, consentOf(tube).secondDoctor.id], ['Emergency — consent not possible', 'doc-2']);
    assert.equal(db.state.events.filter(e => e.patientId === tube.patientId && e.type === 'intubated').length, 1);
    assert.equal(procedureAlerts(db, tube.who, now).emergencyProcedure, true);
    assert.equal(procedureAlerts(db, lp.who, now).consentPending, true);

    const states = db.state.consents.map(c => consentState(db, c, now));
    assert.equal(states.filter(s => s === 'withdrawn').length, 1);
    const expired = db.state.consents.filter(c => consentState(db, c, now) === 'expired');
    assert.equal(expired.length, 1);
    assert.ok(now - Date.parse(expired[0].signedAt) > 30 * 86_400_000);
    assert.ok(Date.parse(patient(expired[0].patientId).admittedAt) <= Date.parse(expired[0].signedAt));

    // Each signature is one the domain accepts.
    const signatures = db.state.consents.flatMap(c => [c.consenter, c.witness, c.doctor, c.secondDoctor]).filter(Boolean);
    assert.ok(signatures.length >= 10);
    for (const s of signatures) cleanSignature(s.signature);

    // The long stay does not leave old bundle items overdue, and no patient has two lines of one kind.
    const stay = patient(expired[0].patientId);
    assert.ok(bundleStatus(db, stay.id, now).every(s => s.bundle.frequency !== 'once' || s.items.every(i => i.state === 'done')));
    const active = db.state.events.filter(e => e.endedAt === null).map(e => `${e.patientId} ${e.type}`);
    assert.equal(new Set(active).size, active.length);

    // The smoke test builds on these.
    assert.equal(proceduresFor(db, named('Juniper Cask').id).length, 0);
    assert.ok(listUnit(db, 'icu').some(p => !proceduresFor(db, p.id).length && !db.state.consents.some(c => c.patientId === p.id)
      && !db.state.events.some(e => e.patientId === p.id && e.type === 'central_line' && !e.endedAt)));
    assert.ok(handoverFor(db, 'ward', now).patients.some(c => c.procedures?.planned.length));
  }
});

test('no nursing note speaks of a central line site before the line is in', () => {
  const { patients, notes, events } = buildSeed(NOWS[0]);
  const { id } = patients.find(p => p.name === 'Maribel Tashe');
  const inserted = Date.parse(events.find(e => e.patientId === id && e.type === 'central_line').insertedAt);
  const early = notes.filter(n => n.patientId === id && Date.parse(n.signedAt) < inserted && /line site/i.test(n.text));
  assert.deepEqual(early, []);
});

test('seed has theatre data', () => {
  // Both shift changes and just after midnight.
  for (const now of [new Date(2026, 11, 21, 7, 0), new Date(2026, 11, 21, 19, 0), new Date(2026, 11, 21, 0, 5)]) {
    const db = dbAt(now);
    const patient = id => db.state.patients.find(p => p.id === id);
    const named = name => db.state.patients.find(p => p.name === name);
    const day = n => {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + n);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    const rows = (theatre, n) => casesOn(db, theatre, day(n))
      .map(c => [patient(c.patientId).name, caseStatus(db, c, now).label]);

    assert.deepEqual(rows('or1', 0), [['Rosalind Heskett', 'Done'], ['Nadia Fenton', 'Done'], ['Tobias Ancrum', 'Ready for theatre'],
      ['Tobias Ancrum', 'Done']]);
    assert.deepEqual(rows('or2', 0), [['Bertram Oakes', 'In recovery'], ['Maribel Tashe', 'Operation in progress'],
      ['Alaric Dunmore', 'Consent pending'], ['Hollis Brandt', 'Cancelled']]);
    const pending = casesFor(db, named('Alaric Dunmore').id)[0];
    const { readiness } = caseStatus(db, pending, now);
    assert.deepEqual([readiness.surgical, readiness.anaesthesia], ['ok', 'missing']);
    assert.equal(caseConsentPending(db, named('Alaric Dunmore'), now), true);
    assert.equal(casesFor(db, named('Hollis Brandt').id)[0].cancelled.reason, 'Theatre time ran out');

    const [emergency] = casesFor(db, named('Rosalind Heskett').id);
    const consent = db.state.consents.find(c => c.id === emergency.emergencyConsentId);
    assert.deepEqual([emergency.operationId, emergency.urgency, consent.secondDoctor.id], ['laparotomy', 'Emergency', 'ana-1']);
    assert.deepEqual([emergency.note.additional.choice, emergency.note.additional.items], ['Covered by consent', ['Bowel resection']]);
    assert.ok(named('Rosalind Heskett').er, 'came through the ER');

    // Each chart fits its operation: written up before it, and after it.
    for (const [name, before, after] of [['Nadia Fenton', /listed for laparoscopic appendicectomy/, /wounds clean/],
      ['Rosalind Heskett', /ischaemic small bowel/, /after small bowel resection/]]) {
      const [c] = casesFor(db, named(name).id);
      const notes = db.state.notes.filter(n => n.patientId === named(name).id);
      assert.ok(notes.some(n => before.test(n.text) && n.signedAt <= c.who.signIn.completeAt), `${name}: nothing before theatre`);
      assert.ok(notes.some(n => after.test(n.text) && n.signedAt >= c.note.times.outOfTheatre), `${name}: nothing after theatre`);
      assert.ok(Date.parse(named(name).admittedAt) <= Date.parse(c.bookedAt), `${name}: booked before admission`);
    }

    const after = db.state.cases.filter(c => caseFlags(db, c, now).consentAfterSurgery);
    assert.deepEqual(after.map(c => [patient(c.patientId).name, c.date, c.note.additional.choice]),
      [['Perdita Wexcombe', day(-1), 'Not done — needs consent after waking']]);
    assert.equal(caseStatus(db, after[0], now).label, 'Done');
    assert.equal(['or1', 'or2'].flatMap(t => casesOn(db, t, day(1))).length, 2);

    // The smoke test builds on these.
    for (const name of ['Juniper Cask', 'Cedric Holloway', 'Agnes Thornbury', 'Lysandra Pell']) {
      assert.equal(casesFor(db, named(name).id).length, 0, name);
    }
    assert.ok(db.state.audit.every(a => Date.parse(a.at) <= now.getTime()));
    assert.ok(handoverFor(db, 'icu', now).patients.some(c => c.theatre?.listed.length));
  }
});

test('seed theatre data is clinically consistent', () => {
  for (const now of [new Date(2026, 11, 21, 7, 0), new Date(2026, 11, 21, 19, 0), new Date(2026, 11, 21, 0, 5)]) {
    const db = dbAt(now);
    for (const c of db.state.cases) {
      if (!c.note || !c.who.signOut.completeAt) continue;
      assert.ok(c.who.signOut.completeAt <= c.note.times.outOfTheatre, `${c.operationId}: left theatre before sign out`);
    }
    const vitals = name => {
      const { id } = db.state.patients.find(p => p.name === name);
      return { id, sets: db.state.vitals.filter(v => v.patientId === id) };
    };
    // Too confused to consent.
    assert.ok(vitals('Rosalind Heskett').sets.every(v => v.gcs === 14));
    const nadia = vitals('Nadia Fenton');
    const [c] = casesFor(db, nadia.id);
    const before = nadia.sets.filter(v => (v.at ?? v.recordedAt) < c.note.times.intoTheatre);
    assert.ok(before.length && before.every(v => v.pain >= 5), 'pain before appendicectomy');
  }
});

test('seed: supply use, equipment in use and bills, whatever the clock', () => {
  for (const now of [new Date(2026, 11, 21, 7, 0), new Date(2026, 11, 21, 19, 0), new Date(2026, 11, 21, 0, 5)]) {
    const db = dbAt(now);
    const { supplyUses, equipment, cases, patients } = db.state;
    const unitOf = id => currentStay(patients.find(p => p.id === id)).unit;
    const live = supplyUses.filter(u => !u.reversed);
    for (const unit of ['icu', 'ward']) assert.ok(live.some(u => u.caseId === null && u.store === unit), unit);
    assert.ok(live.every(u => u.caseId !== null || u.store === unitOf(u.patientId)));
    const onCases = new Set(live.filter(u => u.caseId !== null).map(u => u.caseId));
    assert.equal(onCases.size, 2);
    for (const id of onCases) {
      const c = cases.find(x => x.id === id);
      for (const u of live.filter(x => x.caseId === id)) {
        assert.equal(u.store, 'theatre');
        assert.ok(u.at >= c.who.signIn.completeAt && u.at <= c.who.signOut.completeAt);
      }
    }
    assert.equal(supplyUses.filter(u => u.reversed).length, 1);

    const holders = type => equipment.filter(e => e.type === type)
      .flatMap(e => e.assignments.filter(a => a.to === null).map(a => a.patientId));
    const icu = listUnit(db, 'icu');
    const ventilated = icu.filter(p => icuSummary(db, p.id, now).devices.some(d => d.type === 'intubated'));
    assert.deepEqual(holders('vent').sort(), ventilated.map(p => p.id).sort());
    assert.deepEqual(holders('pump').sort(), icu.filter(p => infusionsFor(db, p.id, now).length).map(p => p.id).sort());

    for (const p of ventilated) {
      const bill = chargesFor(db, p.id);
      for (const id of ['bed', 'lab', 'equipment']) assert.ok(bill.groups.find(g => g.id === id)?.total > 0, `${p.name} ${id}`);
      assert.ok(Number.isFinite(bill.total));
    }
    for (const p of patients) assert.ok(chargesFor(db, p.id).lines.every(l => l.priced), p.name);
  }
});

test('seed: the price list is a copy, so editing a price leaves the starting list alone', () => {
  const { prices } = dbAt(NOWS[0]).state;
  assert.deepEqual(prices, STARTING_PRICES);
  assert.notEqual(prices, STARTING_PRICES);
  assert.ok(prices.every((p, i) => p !== STARTING_PRICES[i]));
});

test('seed: each store holds its starting count less the uses not reversed, whatever the clock', () => {
  for (const now of [new Date(2026, 11, 21, 7, 0), new Date(2026, 11, 21, 19, 0), new Date(2026, 11, 21, 0, 5)]) {
    const { stock, supplyUses } = dbAt(now).state;
    const start = startingStock();
    for (const store of Object.keys(STORES)) {
      for (const { id } of SUPPLIES) {
        const used = supplyUses.filter(u => !u.reversed && u.store === store && u.itemId === id).reduce((n, u) => n + u.qty, 0);
        assert.equal(stock[store][id], start[store][id] - used, `${store} ${id}`);
      }
    }
  }
});

test('seed: every equipment assignment has its own id', () => {
  const ids = dbAt(NOWS[0]).state.equipment.flatMap(e => e.assignments.map(a => a.id));
  assert.ok(ids.length > 1 && ids.every(Boolean));
  assert.equal(new Set(ids).size, ids.length);
});

test('seed: insurance, pre-approvals, invoices, payments and corrections, whatever the clock', () => {
  const DAY = 24 * 3_600_000;
  for (const now of [new Date(2026, 11, 21, 7, 0), new Date(2026, 11, 21, 19, 0), new Date(2026, 11, 21, 0, 5)]) {
    const db = dbAt(now);
    const { patients, cases, invoices, payments, voids, manualLines } = db.state;
    const patient = id => patients.find(p => p.id === id);

    const insured = patients.filter(p => p.insurance?.type === 'insured');
    assert.ok(insured.length > patients.length / 2, `${insured.length} insured`);
    assert.ok(insured.length < patients.length, 'someone pays for themselves');
    assert.deepEqual([...new Set(insured.map(p => p.insurance.insurerId))].sort(), INSURERS.map(i => i.id).sort());

    const approvals = patients.flatMap(p => preapprovalsFor(db, p.id));
    assert.deepEqual(approvals.map(a => a.status).sort(), ['approved', 'partial']);
    for (const a of approvals) {
      assert.ok(a.applies && cases.some(c => `case|${c.id}` === a.scope && !c.cancelled), a.scope);
    }

    assert.equal(new Set(invoices.map(i => i.number)).size, invoices.length);
    assert.equal(new Set(payments.map(p => p.receiptNo)).size, payments.length);
    for (const invoice of invoices) {
      const left = owed(db, invoice);
      assert.ok(left.patient >= 0 && left.insurer >= 0, `${invoice.number} overpaid`);
    }
    const partPaid = invoices.filter(i => patient(i.patientId).dischargedAt && i.status === 'issued'
      && payments.some(p => p.invoiceId === i.id && !p.reversed));
    assert.equal(partPaid.length, 1, 'a discharged patient with a part-paid invoice');
    const aged = invoices.filter(i => now - Date.parse(i.issuedAt) >= 45 * DAY && !payments.some(p => p.invoiceId === i.id));
    assert.equal(aged.length, 1, 'an old unpaid invoice');
    assert.ok(accounts(db).rows.some(r => r.invoiceId === aged[0].id && r.bucket === '31–60 days'));
    assert.ok(accounts(db).rows.some(r => r.bucket === '0–30 days'));

    assert.equal(voids.length, 1);
    assert.equal(manualLines.length, 1);
    for (const { patientId } of [...voids, ...manualLines]) assert.equal(patient(patientId).dischargedAt, null);
    assert.ok(billable(db, voids[0].patientId).lines.some(l => l.key === voids[0].key && l.voided));
    // The smoke test invoices this patient from scratch.
    const orin = patients.find(p => p.name === 'Orin Vexley');
    assert.ok(!invoices.some(i => i.patientId === orin.id));
    assert.ok(db.state.audit.every(a => Date.parse(a.at) <= now.getTime()));
  }
});

const ANAESTHETIC_AUDIT = [
  'Anaesthetic assessment saved', 'Anaesthetic assessment completed', 'Induction recorded', 'Anaesthetic chart: vitals',
  'Anaesthetic chart: drug given', 'Anaesthetic chart: fluid given', 'Anaesthetic chart: losses',
  'Anaesthetic chart: ventilator settings', 'Anaesthetic chart: event', 'Anaesthetic entry struck out',
  'Anaesthetic ended', 'Anaesthetic addendum',
];

test('seed: a full anaesthetic record and an open one, whatever the clock', () => {
  for (const now of [new Date(2026, 11, 21, 7, 0), new Date(2026, 11, 21, 19, 0), new Date(2026, 11, 21, 0, 5)]) {
    const db = dbAt(now);
    const named = name => {
      const [c] = casesFor(db, db.state.patients.find(p => p.name === name).id);
      return { c, record: anaestheticFor(db, c.id) };
    };
    assert.equal(db.state.anaesthetics.length, 6);
    // Every entry from the minute of sign in up to the ISO time `until`, none struck.
    const within = ({ c, record }, until) => {
      const from = Math.floor(Date.parse(c.who.signIn.completeAt) / 60_000) * 60_000;
      for (const { at, struck } of [record.induction, ...record.entries, ...(record.end ? [record.end] : [])]) {
        assert.ok(Date.parse(at) >= from && at <= until, `${at} outside the case`);
        assert.ok(!struck);
      }
    };

    const done = named('Nadia Fenton');
    const { assessment, induction, entries, end, addenda } = done.record;
    assert.equal(assessment.status, 'complete');
    assert.deepEqual([induction.airway.device, induction.airway.size, induction.airway.grade, induction.airway.attempts],
      ['Endotracheal tube', 7.5, 1, 1]);
    within(done, done.c.who.signOut.completeAt);
    const of = kind => entries.filter(e => e.kind === kind);
    const times = of('vitals').map(e => Date.parse(e.at));
    assert.equal(times[0], Date.parse(induction.at));
    assert.ok(times.every((t, i) => !i || t - times[i - 1] === 5 * 60_000));
    assert.ok(Date.parse(end.at) - times.at(-1) <= 5 * 60_000);
    assert.deepEqual(of('drug').map(e => e.values.drug).sort(),
      ['Cefazolin', 'Fentanyl', 'Ondansetron', 'Propofol', 'Rocuronium', 'Sugammadex']);
    assert.deepEqual(of('fluid').map(e => [e.values.fluid, e.values.volume]), [['Hartmann\'s', 1000]]);
    assert.equal(of('losses')[0].values.bloodLoss, done.c.note.bloodLoss);
    assert.equal(of('vent')[0].values.mode, 'Volume control');
    assert.equal(end.handedTo, 'thn-1');
    assert.equal(addenda.length, 1);
    assert.deepEqual(anaestheticFlags(db, done.c, now), { assessmentIncomplete: false, recordOpen: false, vitalsGap: false });

    const live = named('Maribel Tashe');
    assert.equal(live.c.who.signOut.completeAt, null);
    assert.equal(live.record.assessment.status, 'complete');
    assert.equal(live.record.end, null);
    assert.ok(live.record.entries.some(e => e.kind === 'vitals') && live.record.entries.some(e => e.kind === 'drug'));
    within(live, now.toISOString());
    // Charted up to now, so no reminder the moment the sample data is made.
    const lastVitals = live.record.entries.filter(e => e.kind === 'vitals').at(-1);
    assert.equal(Date.parse(lastVitals.at), now.getTime());
    assert.equal(anaestheticFlags(db, live.c, now).vitalsGap, false);

    // Every other case signed out under a general or regional anaesthetic has a short finished record, so the
    // Theatres list does not show it as open for good.
    const signedOut = db.state.cases.filter(c => c.who.signOut.completeAt && c.anaesthesiaType !== 'Local' && !c.cancelled);
    assert.equal(signedOut.length, 5);
    for (const c of signedOut) {
      const record = anaestheticFor(db, c.id);
      assert.equal(record.assessment.status, 'complete');
      assert.ok(record.induction && record.end);
      assert.equal(anaestheticFlags(db, c, now).recordOpen, false);
      if (c.id === done.c.id) continue;
      const vitals = record.entries.filter(e => e.kind === 'vitals');
      assert.ok(vitals.length >= 3 && vitals.length <= 4);
      within({ c, record }, record.end.at);
    }
    const spinal = signedOut.find(c => c.anaesthesiaType === 'Spinal');
    assert.equal(anaestheticFor(db, spinal.id).induction.airway.device, 'None');
    assert.ok(anaestheticFor(db, spinal.id).induction.regional);

    assert.ok(db.state.audit.every(a => Date.parse(a.at) <= now.getTime()));
    const audit = db.state.audit.filter(a => a.action.startsWith('anaesthetic'));
    assert.ok(audit.length && audit.every(a => ANAESTHETIC_AUDIT.includes(a.summary)));
  }
});

// `run` with `gone` taken out of `list`, which is then put back.
function without(list, gone, run) {
  const kept = [...list];
  list.splice(0, list.length, ...kept.filter(x => !gone(x)));
  try { run(); } finally { list.splice(0, list.length, ...kept); }
}

test('seed: does not throw when an anaesthesia list value it uses is removed', () => {
  const removals = [
    ['AIRWAY_PLANS', AIRWAY_PLANS, 'Endotracheal tube', r => r.assessment.airwayPlan],
    ['AIRWAY_DEVICES', AIRWAY_DEVICES, 'Endotracheal tube', r => [r.induction.airway.device]],
    ['END_AIRWAY', END_AIRWAY, 'Extubated awake', r => [r.end?.airway]],
    ['END_STATE', END_STATE, 'Awake', r => [r.end?.state]],
    ['VENT_MODES', VENT_MODES, 'Volume control', r => r.entries.map(e => e.values.mode)],
    ['DRUGS', DRUGS, 'Propofol', r => r.entries.map(e => e.values.drug)],
    ['FLUIDS', FLUIDS, 'Hartmann\'s', r => r.entries.map(e => e.values.fluid)],
  ];
  for (const [label, list, value, used] of removals) {
    without(list, x => (x.name ?? x) === value, () => {
      const records = dbAt(NOWS[0]).state.anaesthetics;
      assert.equal(records.length, 6, label);
      assert.ok(records.every(r => r.assessment.status === 'complete' && r.induction), label);
      assert.equal(records.filter(r => r.end).length, 5, label);
      assert.ok(records.every(r => !used(r).includes(value)), label);
    });
  }
});

test('seed: skips the step when an anaesthesia list is emptied', () => {
  const lists = { AIRWAY_PLANS, AIRWAY_DEVICES, END_AIRWAY, END_STATE, VENT_MODES, DRUGS, FLUIDS };
  for (const [label, list] of Object.entries(lists)) {
    without(list, () => true, () => {
      const records = dbAt(NOWS[0]).state.anaesthetics;
      assert.equal(records.length, 6, label);
      const ended = ['AIRWAY_DEVICES', 'END_AIRWAY', 'END_STATE'].includes(label) ? 0 : 5;
      assert.equal(records.filter(r => r.end).length, ended, label);
    });
  }
});
