import { assertCan } from '../roles.js';
import { getOrder } from './orders.js';
import { getPatient, guardActive } from './patients.js';

export const DRUG_CLASSES = {
  penicillin: ['penicillin', 'amoxicillin', 'ampicillin', 'co-amoxiclav', 'piperacillin', 'flucloxacillin'],
  cephalosporin: ['ceftriaxone', 'cefazolin', 'cefuroxime', 'cefepime'],
  sulfonamide: ['sulfamethoxazole', 'co-trimoxazole'],
  nsaid: ['ibuprofen', 'diclofenac', 'naproxen', 'ketorolac', 'aspirin'],
  opioid: ['morphine', 'codeine', 'fentanyl', 'oxycodone'],
};

const OUTCOMES = ['given', 'held', 'refused'];
const blank = v => v == null || String(v).trim() === '';
const copy = o => structuredClone(o);
const actorRef = a => ({ name: a.name, role: a.role });

const norm = s => String(s ?? '').toLowerCase().replace(/[-_/]+/g, ' ').replace(/\s+/g, ' ').trim();
// Allergy text additionally drops a trailing plural 's' per word ("NSAIDs" → "nsaid").
const normAllergy = s => norm(s).split(' ').map(w => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w)).join(' ');

const CLASSES = Object.entries(DRUG_CLASSES).map(([key, members]) => ({ key: norm(key), members: members.map(norm) }));

/** Returns the original allergy string that matches the drug (directly or via drug class), else null. */
export function allergyMatch(drug, allergies) {
  const d = norm(drug);
  if (!d) return null;
  for (const allergy of allergies ?? []) {
    const a = normAllergy(allergy);
    if (a.length < 3) continue;
    if (d.includes(a)) return allergy;
    const cls = CLASSES.find(c => a.includes(c.key) || c.members.some(m => a.includes(m)));
    if (cls && cls.members.some(m => d.includes(m))) return allergy;
  }
  return null;
}

function medOrder(db, orderId) {
  const o = getOrder(db, orderId);
  if (o.type !== 'med') throw new Error('Order is not a med order');
  guardActive(getPatient(db, o.patientId));
  return o;
}

function pendingMed(db, orderId) {
  const o = medOrder(db, orderId);
  if (o.status !== 'pending') throw new Error(`Order is already ${o.status}`);
  return o;
}

const fresh = (db, id) => copy(db.state.orders.find(o => o.id === id));

export function verifyMed(db, actor, orderId) {
  assertCan(actor, 'verifyMed');
  const o = pendingMed(db, orderId);
  db.commit(actor, 'verify', o.patientId, `Verified ${o.details.drug}`, st => {
    const x = st.orders.find(r => r.id === orderId);
    x.status = 'verified';
    x.verifiedAt = db.now().toISOString();
    x.verifiedBy = actorRef(actor);
  });
  return fresh(db, orderId);
}

export function rejectMed(db, actor, orderId, reason) {
  assertCan(actor, 'verifyMed');
  const o = pendingMed(db, orderId);
  if (blank(reason)) throw new Error('A reason is required to reject a medication');
  db.commit(actor, 'reject', o.patientId, `Rejected ${o.details.drug}: ${String(reason).trim()}`, st => {
    const x = st.orders.find(r => r.id === orderId);
    x.status = 'rejected';
    x.rejectedAt = db.now().toISOString();
    x.rejectedBy = actorRef(actor);
    x.rejectReason = String(reason).trim();
  });
  return fresh(db, orderId);
}

export function discontinueMed(db, actor, orderId) {
  assertCan(actor, 'order');
  const o = medOrder(db, orderId);
  if (o.status !== 'verified') throw new Error('Only verified medications can be discontinued');
  db.commit(actor, 'discontinue', o.patientId, `Discontinued ${o.details.drug}`, st => {
    const x = st.orders.find(r => r.id === orderId);
    x.status = 'discontinued';
    x.discontinuedAt = db.now().toISOString();
    x.discontinuedBy = actorRef(actor);
  });
  return fresh(db, orderId);
}

export function recordDose(db, actor, orderId, { outcome, note } = {}) {
  assertCan(actor, 'giveDose');
  const o = medOrder(db, orderId);
  if (o.status !== 'verified') throw new Error('Medication is not verified');
  if (!OUTCOMES.includes(outcome)) throw new Error(`Invalid outcome ${outcome}`);
  if (outcome !== 'given' && blank(note)) throw new Error('A note is required when a dose is held or refused');
  const id = db.commit(actor, 'dose', o.patientId, `${o.details.drug} ${outcome}`, st => {
    const dose = {
      id: db.id('d'),
      orderId,
      patientId: o.patientId,
      at: db.now().toISOString(),
      by: actorRef(actor),
      outcome,
      note: blank(note) ? '' : String(note).trim(),
    };
    st.doses.push(dose);
    return dose.id;
  });
  return copy(db.state.doses.find(d => d.id === id));
}

export function marFor(db, patientId) {
  const byTime = (a, b) => Date.parse(a.at ?? a.orderedAt) - Date.parse(b.at ?? b.orderedAt);
  return db.state.orders
    .filter(o => o.patientId === patientId && o.type === 'med' && (o.status === 'verified' || o.status === 'discontinued'))
    .map((o, i) => ({ o, i }))
    .sort((a, b) => byTime(a.o, b.o) || a.i - b.i)
    .map(({ o }) => ({
      order: copy(o),
      doses: db.state.doses.filter(d => d.orderId === o.id).map((d, i) => ({ d, i })).sort((a, b) => byTime(a.d, b.d) || a.i - b.i).map(({ d }) => copy(d)),
    }));
}
