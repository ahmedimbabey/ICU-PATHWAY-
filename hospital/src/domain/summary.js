import { getPatient, bedText } from './patients.js';
import { bundleStatus } from './bundles.js';
import { latestNews2 } from './news2.js';
import { EVENT_TYPES } from '../data/bundles.js';

export const OPEN = ['ordered', 'requested', 'pending'];
export const UNIT_NAMES = { er: 'ER', ward: 'Medical Ward', icu: 'ICU' };
const pad = n => String(n).padStart(2, '0');
const dateStr = t => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const dateTimeStr = t => `${dateStr(t)} ${pad(new Date(t).getHours())}:${pad(new Date(t).getMinutes())}`;
export const firstLine = text => String(text ?? '').split('\n').find(l => l.trim() !== '')?.trim() ?? '';

// Latest resulted lab order of each panel (later resultedAt wins; later position breaks ties).
function latestLabs(db, patientId) {
  const latest = new Map();
  db.state.orders.forEach((o, i) => {
    if (o.patientId !== patientId || o.type !== 'lab' || o.status !== 'resulted') return;
    const prev = latest.get(o.details.panel);
    if (!prev || Date.parse(o.resultedAt) >= Date.parse(prev.resultedAt)) latest.set(o.details.panel, o);
  });
  return [...latest.values()];
}

const flaggedValues = db => patientId => latestLabs(db, patientId).flatMap(o => o.result.values.filter(v => v.flag));

// Flagged values of the latest result of each panel, as display text.
export const abnormalLabs = (db, patientId) => flaggedValues(db)(patientId)
  .map(v => `${v.name} ${v.value} ${v.unit} (${v.flag === 'H' ? 'high' : 'low'})`.replace('  ', ' '));

export function patientAlerts(db, patient, now) {
  const allergies = patient.allergies.length;
  if (patient.dischargedAt) return { abnormalLabs: 0, overdueBundles: 0, pendingOrders: 0, allergies, news2Band: null };
  const band = latestNews2(db, patient.id)?.score.band;
  return {
    abnormalLabs: flaggedValues(db)(patient.id).length,
    overdueBundles: bundleStatus(db, patient.id, now).flatMap(s => s.items).filter(i => i.state === 'overdue').length,
    pendingOrders: db.state.orders.filter(o => o.patientId === patient.id && OPEN.includes(o.status)).length,
    allergies,
    news2Band: band === 'medium' || band === 'high' ? band : null,
  };
}

export function buildDischargeSummary(db, patientId) {
  const p = getPatient(db, patientId);
  const orders = db.state.orders.filter(o => o.patientId === patientId);
  const end = p.dischargedAt ? Date.parse(p.dischargedAt) : db.now().getTime();
  const days = Math.max(0, Math.floor((end - Date.parse(p.admittedAt)) / 86_400_000));
  const section = (heading, lines) => [heading, ...(lines.length ? lines : ['—']), ''];

  const key = abnormalLabs(db, patientId);
  const imaging = orders.filter(o => o.type === 'imaging' && o.status === 'reported')
    .map(o => `${o.details.study}: ${firstLine(o.result.report)}`);
  const procedures = [
    ...db.state.notes.filter(n => n.patientId === patientId && n.kind === 'doctor' && n.type === 'procedure')
      .map(n => `${dateStr(n.signedAt)} ${firstLine(n.text)}`),
    ...db.state.events.filter(e => e.patientId === patientId).map(e =>
      `${EVENT_TYPES.find(t => t.id === e.type)?.label ?? e.type}: ${dateTimeStr(e.at)} – ${e.endedAt ? dateTimeStr(e.endedAt) : 'ongoing'}`),
  ];
  const consults = orders.filter(o => o.type === 'consult').map(o =>
    `${o.details.specialty}: ${o.status === 'replied' ? firstLine(o.result.reply) : '(no reply)'}`);
  const meds = orders.filter(o => o.type === 'med' && o.status === 'verified')
    .map(o => `${o.details.drug} ${o.details.dose} ${o.details.route} ${o.details.frequency}`);

  return [
    ...section('Diagnosis', [p.diagnosis]),
    ...section('Admission', [`Admitted ${dateStr(p.admittedAt)}, length of stay ${days} ${days === 1 ? 'day' : 'days'}`]),
    ...section('Units', p.stays.map(s => `${UNIT_NAMES[s.unit] ?? s.unit} (${bedText(s.bed)}) from ${dateTimeStr(s.from)}`)),
    ...section('Key results', key),
    ...section('Imaging', imaging),
    ...section('Procedures', procedures),
    ...section('Consultations', consults),
    ...section('Discharge medications', meds),
    'Follow-up',
    '',
  ].join('\n');
}
