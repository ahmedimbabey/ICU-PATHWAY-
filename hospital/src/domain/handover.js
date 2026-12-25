// Shift handover: one card per active patient, built from the chart, plus a concerns line per shift.
// Only signed notes are read, never drafts. The concerns text never goes into an audit summary.
import { assertCan } from '../roles.js';
import { shiftWindow } from '../time.js';
import { getPatient, guardActive, listUnit, currentStay } from './patients.js';
import { latestNews2 } from './news2.js';
import { vitalsFor, flagVitals } from './vitals.js';
import { bundleStatus } from './bundles.js';
import { abnormalLabs, firstLine, OPEN } from './summary.js';

const ORDER_LABELS = { lab: 'Lab', imaging: 'Imaging', consult: 'Consult', med: 'Medication' };

const copyNote = n => (n ? { ...n, author: { ...n.author } } : null);

export function saveHandoverNote(db, actor, patientId, text) {
  assertCan(actor, 'handover');
  guardActive(getPatient(db, patientId));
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

function card(db, patient, shift, now) {
  const pid = patient.id;
  const inShift = t => Date.parse(t) >= shift.start.getTime() && Date.parse(t) < shift.end.getTime();
  const byTime = key => (a, b) => Date.parse(a[key]) - Date.parse(b[key]);

  const vitals = vitalsFor(db, pid).at(-1) ?? null;
  const lastNote = kind => {
    const note = db.state.notes.filter(n => n.patientId === pid && n.kind === kind && inShift(n.signedAt)).sort(byTime('signedAt')).at(-1);
    return note ? firstLine(note.text) : null;
  };
  const drug = orderId => db.state.orders.find(o => o.id === orderId)?.details.drug ?? 'Unknown drug';

  return {
    patient: structuredClone(patient),
    bed: currentStay(patient).bed,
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
