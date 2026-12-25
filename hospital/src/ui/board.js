import { el, fmtDate } from './dom.js';
import { can } from '../roles.js';
import { listUnit, currentStay } from '../domain/patients.js';
import { patientAlerts } from '../domain/summary.js';

export const UNIT_LABELS = { er: 'ER', ward: 'Medical Ward', icu: 'ICU', discharged: 'Discharged' };

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function ageYears(dob, now) {
  const [y, m, d] = String(dob).slice(0, 10).split('-').map(Number);
  let age = now.getFullYear() - y;
  if (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d)) age -= 1;
  return age;
}

// Day 1 = admission calendar date (local time).
export function dayNumber(admittedAt, now) {
  const a = new Date(admittedAt);
  const start = new Date(a.getFullYear(), a.getMonth(), a.getDate());
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((today - start) / 86_400_000) + 1;
}

export function alertChips(a) {
  const chips = [];
  if (a.allergies) chips.push(el('span', { cls: 'chip allergy', text: 'Allergy' }));
  if (a.abnormalLabs) chips.push(el('span', { cls: 'chip lab', text: plural(a.abnormalLabs, 'abnormal lab') }));
  if (a.overdueBundles) chips.push(el('span', { cls: 'chip overdue', text: `${a.overdueBundles} overdue` }));
  if (a.pendingOrders) chips.push(el('span', { cls: 'chip pending', text: `${a.pendingOrders} pending` }));
  return el('div', { cls: 'chips' }, ...chips);
}

export function boardView(ctx, root, { unit }) {
  const { db, actor } = ctx;
  if (!Object.hasOwn(UNIT_LABELS, unit)) {
    root.append(el('h1', { text: 'Unknown unit' }), el('p', { cls: 'muted', text: 'Choose a unit from the top bar.' }));
    return;
  }
  const now = db.now();
  const discharged = unit === 'discharged';
  const toolbar = el('div', { cls: 'toolbar' }, el('h1', { text: UNIT_LABELS[unit] }));
  if (can(actor.role, 'admit')) toolbar.append(el('a', { cls: 'btn', text: '+ Admit patient', attrs: { href: '#/admit' } }));
  root.append(toolbar);

  const patients = listUnit(db, unit);
  if (!patients.length) { root.append(el('p', { cls: 'muted', text: 'No patients here.' })); return; }

  const heads = ['Bed', 'Name', 'Age/Sex', 'MRN', 'Diagnosis', discharged ? 'Discharged' : 'Day', 'Attending', 'Alerts'];
  const tbody = el('tbody');
  for (const p of patients) {
    const stay = currentStay(p) ?? p.stays.at(-1);
    const href = `#/patient/${encodeURIComponent(p.id)}/overview`;
    const link = text => el('a', { text, attrs: { href } });
    const cell = (label, content, cls) => el('td', { cls, attrs: { 'data-label': label } }, content);
    const plain = text => el('div', { text });
    tbody.append(el('tr', {},
      cell('Bed', link(stay?.bed ?? '—')),
      cell('Name', link(p.name), 'name'),
      cell('Age/Sex', plain(`${ageYears(p.dob, now)} ${p.sex}`)),
      cell('MRN', plain(p.mrn)),
      cell('Diagnosis', plain(p.diagnosis)),
      cell(discharged ? 'Discharged' : 'Day', plain(discharged ? fmtDate(p.dischargedAt) : String(dayNumber(p.admittedAt, now)))),
      cell('Attending', plain(p.attending)),
      cell('Alerts', alertChips(patientAlerts(db, p, now))),
    ));
  }
  root.append(el('table', { cls: 'board' },
    el('thead', {}, el('tr', {}, ...heads.map(h => el('th', { text: h, attrs: { scope: 'col' } })))),
    tbody));
}
