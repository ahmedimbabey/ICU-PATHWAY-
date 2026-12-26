import { el, fmtDate, fmtShortTime, ageYears, dayNumber, signed } from './dom.js';
import { can } from '../roles.js';
import { listUnit, currentStay } from '../domain/patients.js';
import { patientAlerts } from '../domain/summary.js';
import { latestNews2, NEWS2_BANDS } from '../domain/news2.js';
import { vitalsFor } from '../domain/vitals.js';
import { icuSummary } from '../domain/icu.js';
import { deviceText } from '../domain/devices.js';
import { dayWindow } from '../time.js';
import { rassText } from './chart-clinical.js';

export const UNIT_LABELS = { er: 'ER', ward: 'Medical Ward', icu: 'ICU', discharged: 'Discharged' };

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// NEWS2 total in a band-coloured chip, or `—` for a missing or incomplete set. Non-low bands are named in
// the text, so bands never differ by colour alone. The header names the band beside the chip instead.
export function news2Chip(score, { prefix = '', withBand = true } = {}) {
  if (!score) {
    return el('span', { attrs: { title: 'Incomplete set' } },
      el('span', { text: '—', attrs: { 'aria-hidden': 'true' } }),
      el('span', { cls: 'visually-hidden', text: 'Incomplete set' }));
  }
  const { label, colour } = NEWS2_BANDS[score.band];
  const band = withBand && score.band !== 'low' ? ` · ${label}` : '';
  return el('span', { cls: `chip news2 news2-${colour}`, text: `${prefix}${score.total}${band}`, attrs: { title: label } });
}

// Board cell: score, when it was taken, and a warning if a newer partial set was recorded since.
function news2Cell(latest, hasVitals, now) {
  if (!latest) return el('div', {}, hasVitals ? news2Chip(null) : el('span', { cls: 'muted', text: 'No vitals' }));
  const line = text => el('span', { cls: 'news2-when muted', text });
  return el('div', {}, news2Chip(latest.score),
    line(fmtShortTime(latest.at, now)),
    latest.newerIncompleteAt ? line(`Newer incomplete set ${fmtShortTime(latest.newerIncompleteAt, now)}`) : null);
}

export const dripText = d => `${d.label} ${d.paused ? 'paused' : `${d.rate} mL/h`}`;

// Lines and tubes with their days in place; those due for review are amber.
export const deviceChips = devices => el('div', { cls: 'chips' },
  ...devices.map(d => el('span', { cls: d.review ? 'chip review' : 'chip', text: deviceText(d) })));

// What to show for the ventilator when intubated with nothing charted; null if not intubated.
export const ventUncharted = devices => (devices.some(d => d.type === 'intubated') ? 'ETT · no settings' : null);

const ICU_HEADS = ['Vent', 'Drips', 'Lines', 'RASS', 'Balance'];

// Board cells under ICU_HEADS, in order. Every value carries the time it was recorded or counted from.
function icuCells(db, patientId, now) {
  const icu = icuSummary(db, patientId, now);
  const when = at => el('span', { cls: 'news2-when muted', text: fmtShortTime(at, now) });
  const timed = (value, at) => el('div', {}, el('span', { text: value }), when(at));
  const none = () => el('div', { text: '—' });
  return [
    icu.vent ? timed(icu.vent.text, icu.vent.at) : el('div', { text: ventUncharted(icu.devices) ?? '—' }),
    icu.drips.length ? el('div', {}, ...icu.drips.flatMap(d => [el('span', { cls: 'drip', text: dripText(d) }), when(d.at)])) : none(),
    icu.devices.length ? deviceChips(icu.devices) : none(),
    icu.rass ? timed(rassText(icu.rass.value), icu.rass.at) : none(),
    el('div', {}, el('span', { text: `${signed(icu.balanceToday)} mL ` }),
      el('span', { cls: 'news2-when muted', text: `since ${fmtShortTime(dayWindow(now).start, now)}` })),
  ];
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
  const icu = unit === 'icu';
  const toolbar = el('div', { cls: 'toolbar' }, el('h1', { text: UNIT_LABELS[unit] }));
  if (unit === 'er' && can(actor.role, 'triage')) toolbar.append(el('a', { cls: 'btn', text: 'Triage', attrs: { href: '#/triage' } }));
  if (can(actor.role, 'admit')) toolbar.append(el('a', { cls: 'btn', text: '+ Admit patient', attrs: { href: '#/admit' } }));
  root.append(toolbar);

  const patients = listUnit(db, unit);
  if (!patients.length) { root.append(el('p', { cls: 'muted', text: 'No patients here.' })); return; }

  const heads = ['Bed', 'Name', 'Age/Sex', 'MRN', 'Diagnosis', discharged ? 'Discharged' : 'Day', ...(discharged ? [] : ['NEWS2']), ...(icu ? ICU_HEADS : []), 'Attending', 'Alerts'];
  const tbody = el('tbody');
  for (const p of patients) {
    const stay = currentStay(p) ?? p.stays.at(-1);
    const href = `#/patient/${encodeURIComponent(p.id)}/overview`;
    const link = text => el('a', { text, attrs: { href } });
    const cell = (label, content, cls) => el('td', { cls, attrs: { 'data-label': label } }, content);
    const plain = text => el('div', { text });
    const latest = discharged ? null : latestNews2(db, p.id);
    tbody.append(el('tr', {},
      cell('Bed', link(stay.bed ?? 'Waiting')),
      cell('Name', link(p.name), 'name'),
      cell('Age/Sex', plain(`${ageYears(p.dob, now)} ${p.sex}`)),
      cell('MRN', plain(p.mrn)),
      cell('Diagnosis', plain(p.diagnosis)),
      cell(discharged ? 'Discharged' : 'Day', plain(discharged ? fmtDate(p.dischargedAt) : String(dayNumber(p.admittedAt, now)))),
      discharged ? null : cell('NEWS2', news2Cell(latest, vitalsFor(db, p.id).length > 0, now)),
      ...(icu ? icuCells(db, p.id, now).map((content, i) => cell(ICU_HEADS[i], content)) : []),
      cell('Attending', plain(p.attending ?? '—')),
      cell('Alerts', alertChips(patientAlerts(db, p, now), latest?.score)),
    ));
  }
  root.append(el('table', { cls: icu ? 'board icu-board' : 'board' },
    el('thead', {}, el('tr', {}, ...heads.map(h => el('th', { text: h, attrs: { scope: 'col' } })))),
    tbody));
}
