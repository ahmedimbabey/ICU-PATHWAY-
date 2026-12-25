import { el, fmtDate, ageYears, dayNumber } from './dom.js';
import { can } from '../roles.js';
import { listUnit, currentStay } from '../domain/patients.js';
import { patientAlerts } from '../domain/summary.js';
import { latestNews2, NEWS2_BANDS } from '../domain/news2.js';

export const UNIT_LABELS = { er: 'ER', ward: 'Medical Ward', icu: 'ICU', discharged: 'Discharged' };

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// NEWS2 total in a band-coloured chip, or `—` for a missing or incomplete set. `prefix` is for the header.
export function news2Chip(score, prefix = '') {
  if (!score) return el('span', { text: '—', attrs: { title: 'Incomplete set', 'aria-label': 'Incomplete set' } });
  const { label, colour } = NEWS2_BANDS[score.band];
  return el('span', { cls: `chip news2 news2-${colour}`, text: `${prefix}${score.total}`, attrs: { title: label } });
}

export function alertChips(a, news2Score) {
  const chips = [];
  if (a.news2Band) {
    const { label, colour } = NEWS2_BANDS[a.news2Band];
    chips.push(el('span', { cls: `chip news2 news2-${colour}`, text: `NEWS2 ${news2Score.total} — ${label}` }));
  }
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

  const heads = ['Bed', 'Name', 'Age/Sex', 'MRN', 'Diagnosis', discharged ? 'Discharged' : 'Day', ...(discharged ? [] : ['NEWS2']), 'Attending', 'Alerts'];
  const tbody = el('tbody');
  for (const p of patients) {
    const stay = currentStay(p) ?? p.stays.at(-1);
    const href = `#/patient/${encodeURIComponent(p.id)}/overview`;
    const link = text => el('a', { text, attrs: { href } });
    const cell = (label, content, cls) => el('td', { cls, attrs: { 'data-label': label } }, content);
    const plain = text => el('div', { text });
    const score = discharged ? null : latestNews2(db, p.id)?.score;
    tbody.append(el('tr', {},
      cell('Bed', link(stay?.bed ?? '—')),
      cell('Name', link(p.name), 'name'),
      cell('Age/Sex', plain(`${ageYears(p.dob, now)} ${p.sex}`)),
      cell('MRN', plain(p.mrn)),
      cell('Diagnosis', plain(p.diagnosis)),
      cell(discharged ? 'Discharged' : 'Day', plain(discharged ? fmtDate(p.dischargedAt) : String(dayNumber(p.admittedAt, now)))),
      discharged ? null : cell('NEWS2', el('div', {}, news2Chip(score))),
      cell('Attending', plain(p.attending)),
      cell('Alerts', alertChips(patientAlerts(db, p, now), score)),
    ));
  }
  root.append(el('table', { cls: 'board' },
    el('thead', {}, el('tr', {}, ...heads.map(h => el('th', { text: h, attrs: { scope: 'col' } })))),
    tbody));
}
