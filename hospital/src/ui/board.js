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
import { erStatus, erCounts, sepsisScreen, timeInEr } from '../domain/er.js';
import { ctasChip, duration, flagged, dispositionText } from './er.js';
import { obsStatus } from '../domain/obs.js';
import { escalationStatus } from '../domain/escalation.js';
import { riskStatus } from '../domain/risk.js';
import { dischargePlanStatus } from '../domain/discharge-plan.js';
import { procedureAlerts } from '../domain/procedures.js';
import { caseConsentPending } from '../domain/theatre.js';
import { surgeryChipList } from './surgery.js';
import { histologyChipList } from './histology.js';
import { obsText, escalationText, escalationFlag, riskChips, dischargeText } from './ward.js';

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

const WARD_HEADS = ['Obs due', 'Escalation', 'Risk', 'Discharge'];

// Open emergency escalations first, then open urgent ones, then overdue obs.
function wardTier({ obs, escalation }) {
  if (escalation.open) return escalation.level === 'emergency' ? 0 : 1;
  return obs.flag === 'red' ? 2 : 3;
}

// Each ward patient with their statuses, most urgent first; `patients` come in bed order, kept within a tier.
export function wardRows(db, patients, now) {
  return patients.map(p => ({
    p,
    obs: obsStatus(db, p, now),
    escalation: escalationStatus(db, p, now),
    risk: riskStatus(db, p, now),
    plan: dischargePlanStatus(p, now),
  })).sort((a, b) => wardTier(a) - wardTier(b));
}

export function wardCounts(rows) {
  const count = test => rows.filter(test).length;
  return {
    obsOverdue: count(r => r.obs.flag === 'red'),
    escalationsOpen: count(r => r.escalation.open),
    riskDue: count(r => r.risk.anyDue),
    homeToday: count(r => r.plan.eddLabel === 'Today'),
  };
}

function wardSummary(rows) {
  const { obsOverdue, escalationsOpen, riskDue, homeToday } = wardCounts(rows);
  const text = `Obs overdue ${obsOverdue} · Escalations open ${escalationsOpen} · Risk due ${riskDue} · Home today ${homeToday}`;
  return el('p', { text, attrs: { 'data-testid': 'ward-summary' } });
}

// Board cells under WARD_HEADS, in order.
function wardCells({ obs, escalation, risk, plan }, now) {
  const chips = riskChips(risk);
  return [
    el('div', {}, flagged(obs.flag, obsText(obs, now))),
    el('div', {}, flagged(escalationFlag(escalation), escalationText(escalation))),
    el('div', {}, chips.length ? el('div', { cls: 'chips' }, ...chips) : el('span', { text: '—' })),
    el('div', { text: dischargeText(plan) }),
  ];
}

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

const theatreAlerts = (db, p, now) => ({
  chips: [...surgeryChipList(db, p, now).filter(c => c.board),
    ...histologyChipList(db, p, now).map(c => ({ ...c, board: c.text }))],
  consentPending: caseConsentPending(db, p, now),
});

export function alertChips(a, news2Score, procedures, theatre) {
  const chips = [];
  if (a.news2Band) {
    const { label, colour } = NEWS2_BANDS[a.news2Band];
    chips.push(el('span', { cls: `chip news2 news2-${colour}`, text: `NEWS2 ${news2Score.total} — ${label}` }));
  }
  if (a.allergies) chips.push(el('span', { cls: 'chip allergy', text: 'Allergy' }));
  if (a.abnormalLabs) chips.push(el('span', { cls: 'chip lab', text: plural(a.abnormalLabs, 'abnormal lab') }));
  if (a.overdueBundles) chips.push(el('span', { cls: 'chip overdue', text: `${a.overdueBundles} overdue` }));
  if (a.pendingOrders) chips.push(el('span', { cls: 'chip pending', text: `${a.pendingOrders} pending` }));
  if (procedures.consentPending || theatre.consentPending) chips.push(el('span', { cls: 'chip review', text: 'Consent pending' }));
  if (procedures.emergencyProcedure) chips.push(el('span', { cls: 'chip overdue', text: 'Emergency procedure' }));
  for (const c of theatre.chips) chips.push(el('span', { cls: `chip ${c.cls}`, text: c.board }));
  return el('div', { cls: 'chips' }, ...chips);
}

const ER_HEADS = ['CTAS', 'Bed', 'Name', 'Complaint', 'Arrived', 'Seen', 'In ER', 'NEWS2', 'Disposition', 'Alerts'];

const patientHref = p => `#/patient/${encodeURIComponent(p.id)}/overview`;

// One table cell; `label` shows beside the content in the phone layout.
const cell = (label, content, cls) => el('td', { cls, attrs: { 'data-label': label } }, content);

const boardTable = (cls, heads, rows) => el('table', { cls },
  el('thead', {}, el('tr', {}, ...heads.map(h => el('th', { text: h, attrs: { scope: 'col' } })))),
  el('tbody', {}, ...rows));

// Not yet seen first, by CTAS level then arrival; then the seen, by arrival; untriaged last.
function erOrder(a, b) {
  const group = ({ status }) => (!status ? 2 : status.seen ? 1 : 0);
  if (group(a) !== group(b)) return group(a) - group(b);
  if (!a.status) return 0;
  return (a.status.seen ? 0 : a.status.level - b.status.level) || Date.parse(a.status.arrivedAt) - Date.parse(b.status.arrivedAt);
}

function erSummary(patients, now) {
  const { waiting, notSeen, boarding, longestMin } = erCounts(patients, now);
  const parts = [
    `Waiting ${waiting}`, `Not seen ${notSeen}`, `Boarding ${boarding}`,
    longestMin === null ? null : `Longest stay ${duration(longestMin)}`,
  ];
  return el('p', { text: parts.filter(Boolean).join(' · '), attrs: { 'data-testid': 'er-summary' } });
}

function seenText(status, now) {
  if (status.seen) return `✓ ${fmtShortTime(status.seenAt, now)}`;
  return flagged(status.waitFlag, `Not seen ${status.waitedMin}/${status.info.targetMin} min`);
}

function erRow(db, { p, status, time }, now) {
  const link = text => el('a', { text, attrs: { href: patientHref(p) } });
  const plain = content => el('div', {}, content);
  const latest = latestNews2(db, p.id);
  const alerts = alertChips(patientAlerts(db, p, now), latest?.score, procedureAlerts(db, p, now), theatreAlerts(db, p, now));
  if (sepsisScreen(db, p, now)?.result === 'positive') alerts.append(el('span', { cls: 'chip overdue', text: 'Sepsis screen +' }));
  const complaint = p.er?.complaintOther ? `Other: ${p.er.complaintOther}` : p.er?.complaint;
  return el('tr', {},
    cell('CTAS', plain(status ? ctasChip(status.level) : 'Not triaged')),
    cell('Bed', link(currentStay(p).bed ?? 'Waiting')),
    cell('Name', link(p.name), 'name'),
    cell('Complaint', plain(complaint ?? '—')),
    cell('Arrived', plain(status ? `${fmtShortTime(status.arrivedAt, now)} · ${duration(status.losMin)}` : '—')),
    cell('Seen', plain(status ? seenText(status, now) : '—')),
    cell('In ER', plain(flagged(time.losFlag, duration(time.losMin)))),
    cell('NEWS2', news2Cell(latest, vitalsFor(db, p.id).length > 0, now)),
    cell('Disposition', plain((status && dispositionText(status, ' · ')) ?? '—')),
    cell('Alerts', alerts));
}

// The ER tracking board: waiting and bedded patients together, most urgent first.
function erBoard(ctx, root, patients, now) {
  const rows = patients.map(p => ({ p, status: erStatus(p, now), time: timeInEr(p, now) })).sort(erOrder);
  root.append(erSummary(patients, now));
  if (!rows.length) { root.append(el('p', { cls: 'muted', text: 'No patients here.' })); return; }
  root.append(boardTable('board er-board', ER_HEADS, rows.map(r => erRow(ctx.db, r, now))));
}

// The discharge date, with a note when the patient left the ER without being seen.
const dischargedCell = p => el('div', {}, el('span', { text: fmtDate(p.dischargedAt) }),
  p.er?.outcome === 'lwbs' ? el('span', { cls: 'news2-when muted', text: 'Left without being seen' }) : null);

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
  if (unit === 'er') { erBoard(ctx, root, patients, now); return; }
  const ward = unit === 'ward';
  const wardList = ward ? wardRows(db, patients, now) : null;
  if (ward) root.append(wardSummary(wardList));
  if (!patients.length) { root.append(el('p', { cls: 'muted', text: 'No patients here.' })); return; }

  const heads = ['Bed', 'Name', 'Age/Sex', 'MRN', 'Diagnosis', discharged ? 'Discharged' : 'Day', ...(discharged ? [] : ['NEWS2']),
    ...(ward ? WARD_HEADS : []), ...(icu ? ICU_HEADS : []), 'Attending', 'Alerts'];
  const rows = (wardList ?? patients.map(p => ({ p }))).map(row => {
    const { p } = row;
    const stay = currentStay(p) ?? p.stays.at(-1);
    const link = text => el('a', { text, attrs: { href: patientHref(p) } });
    const plain = text => el('div', { text });
    const latest = discharged ? null : latestNews2(db, p.id);
    return el('tr', {},
      cell('Bed', link(stay.bed ?? (discharged ? '—' : 'Waiting'))),
      cell('Name', link(p.name), 'name'),
      cell('Age/Sex', plain(`${ageYears(p.dob, now)} ${p.sex}`)),
      cell('MRN', plain(p.mrn)),
      cell('Diagnosis', plain(p.diagnosis)),
      cell(discharged ? 'Discharged' : 'Day', discharged ? dischargedCell(p) : plain(String(dayNumber(p.admittedAt, now)))),
      discharged ? null : cell('NEWS2', news2Cell(latest, vitalsFor(db, p.id).length > 0, now)),
      ...(ward ? wardCells(row, now).map((content, i) => cell(WARD_HEADS[i], content)) : []),
      ...(icu ? icuCells(db, p.id, now).map((content, i) => cell(ICU_HEADS[i], content)) : []),
      cell('Attending', plain(p.attending ?? '—')),
      cell('Alerts', alertChips(patientAlerts(db, p, now), latest?.score, procedureAlerts(db, p, now), theatreAlerts(db, p, now))),
    );
  });
  root.append(boardTable(icu ? 'board icu-board' : ward ? 'board ward-board' : 'board', heads, rows));
}
