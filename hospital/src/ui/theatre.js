// Theatres page: each theatre's list for one day, in order, with every case's status and readiness. Surgeons
// reorder a list here; everything else is done on the patient's Surgery tab.
import { el, showError, fmtDayMonth } from './dom.js';
import { statusChip, readinessChips } from './surgery.js';
import { frozenPending } from './histology.js';
import { can } from '../roles.js';
import { THEATRES } from '../data/theatre.js';
import { casesOn, caseStatus, listStartTimes, reorderCase, operationName, isInTheatre } from '../domain/theatre.js';
import { findStaff } from '../domain/staff.js';
import { anaestheticFlags } from '../domain/anaesthesia.js';
import { getPatient } from '../domain/patients.js';
import { dayKey, parseLocalDate } from '../time.js';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const FIRST_YEAR = 2000; // the date box ignores anything earlier
const DIRECTIONS = { up: '▲', down: '▼' };
const URGENCY_CLASS = { Emergency: 'chip overdue' };

const hrefFor = day => `#/theatres/${day}`;
const signedIn = c => !!c.who.signIn.completeAt;

function dayNav(day, now) {
  const link = (text, href) => el('a', { cls: 'btn small', text, attrs: { href } });
  const date = parseLocalDate(day);
  const picker = el('input', { attrs: { type: 'date', 'aria-label': 'Go to date', value: day } });
  // Only on Go or Enter: the box reports a change at every key of a year being typed.
  const go = el('form', { cls: 'go-date' }, picker, el('button', { cls: 'btn small', text: 'Go', attrs: { type: 'submit' } }));
  go.addEventListener('submit', e => {
    e.preventDefault();
    if (parseLocalDate(picker.value)?.getFullYear() >= FIRST_YEAR) location.hash = hrefFor(picker.value);
  });
  return el('div', { cls: 'toolbar' },
    el('strong', { text: `${WEEKDAYS[date.getDay()]} ${fmtDayMonth(date)} ${date.getFullYear()}${day === dayKey(now) ? ' · today' : ''}` }),
    link('Previous day', hrefFor(dayKey(date, -1))), link('Today', '#/theatres'), link('Next day', hrefFor(dayKey(date, 1))), go);
}

// The ▲▼ of a case that can still be moved; one is disabled where there is nothing to swap with.
function moveButtons(ctx, root, open, c, patientName) {
  const at = open.indexOf(c);
  return el('div', { cls: 'toolbar' }, ...Object.entries(DIRECTIONS).map(([direction, arrow]) => {
    const other = open[at + (direction === 'up' ? -1 : 1)];
    const button = el('button', {
      cls: 'btn small', text: arrow,
      attrs: { type: 'button', 'data-dir': direction, 'aria-label': `Move ${patientName} ${direction}` },
    });
    button.disabled = !other || signedIn(other);
    button.addEventListener('click', () => {
      try { reorderCase(ctx.db, ctx.actor, c.id, direction); } catch (err) { showError(root, err); return; }
      ctx.rerender();
      // The page was redrawn: put the keyboard back on this case.
      const buttons = [...document.querySelectorAll(`[data-row="${c.id}"] button[data-dir]:not(:disabled)`)];
      (buttons.find(b => b.dataset.dir === direction) ?? buttons[0])?.focus();
    });
    return button;
  }));
}

const field = (label, ...content) => el('div', { attrs: { 'data-label': label } }, ...content);

function caseRow(ctx, root, open, c, start) {
  const { db, actor } = ctx;
  const patient = getPatient(db, c.patientId);
  const { label, readiness } = caseStatus(db, c, db.now());
  const position = c.cancelled ? '—' : String(open.indexOf(c) + 1);
  const row = el('li', { cls: `card theatre-row${c.cancelled ? ' cancelled' : ''}`, attrs: { 'data-row': c.id } },
    field('Position', position),
    field('Start', c.cancelled ? '—' : start),
    field('Patient', el('a', { text: patient.name, attrs: { href: `#/patient/${encodeURIComponent(patient.id)}/surgery` } })),
    field('Operation', `${operationName(c)}${c.side ? ` — ${c.side}` : ''}`),
    field('Urgency', el('span', { cls: URGENCY_CLASS[c.urgency] ?? 'chip', text: c.urgency })),
    field('Surgeon', findStaff(db, c.surgeonId)?.name ?? '—'),
    field('Status', statusChip(label)),
    frozenPending(db, c, db.now()) ? field('Histology', el('span', { cls: 'chip overdue', text: 'Frozen section pending' })) : null,
    anaestheticFlags(db, c, db.now()).recordOpen
      ? field('Anaesthesia', el('span', { cls: 'chip overdue', text: 'Anaesthetic record open' })) : null,
    c.cancelled ? null : field('Readiness', readinessChips(readiness)));
  // A past list keeps its order.
  if (can(actor.role, 'bookCase') && !c.cancelled && !signedIn(c) && !patient.dischargedAt && c.date >= dayKey(db.now())) {
    row.append(moveButtons(ctx, root, open, c, patient.name));
  }
  return row;
}

// Cancelled cases go to the end and take no time.
function theatreColumn(ctx, root, theatre, cases) {
  const open = cases.filter(c => !c.cancelled);
  const ordered = [...open, ...cases.filter(c => c.cancelled)];
  const starts = listStartTimes(ordered);
  return el('section', { attrs: { 'aria-label': theatre.name } },
    el('h2', { text: theatre.name }),
    ordered.length
      ? el('ol', {}, ...ordered.map((c, i) => caseRow(ctx, root, open, c, starts[i])))
      : el('p', { cls: 'muted', text: 'No operations booked.' }));
}

function summaryText(db, cases, now) {
  const labels = cases.map(c => caseStatus(db, c, now).label);
  const count = test => cases.filter(test).length;
  const inTheatre = count(c => isInTheatre(db, c));
  return `${cases.length} case${cases.length === 1 ? '' : 's'} · ${labels.filter(l => l === 'Consent pending').length} consent pending`
    + ` · ${inTheatre} in theatre · ${count(c => c.cancelled)} cancelled`;
}

export function theatresView(ctx, root, { date }) {
  const { db } = ctx;
  const now = db.now();
  root.append(el('h1', { text: 'Theatres' }));
  const day = date ?? dayKey(now);
  if (!parseLocalDate(day)) {
    root.append(el('p', { cls: 'muted', text: 'Unknown date.' }), el('a', { text: 'Today’s lists', attrs: { href: '#/theatres' } }));
    return;
  }
  const lists = THEATRES.map(theatre => ({ theatre, cases: casesOn(db, theatre.id, day) }));
  root.append(dayNav(day, now),
    el('p', { text: summaryText(db, lists.flatMap(l => l.cases), now), attrs: { 'data-testid': 'theatre-summary' } }),
    el('div', { cls: 'theatre-lists' }, ...lists.map(l => theatreColumn(ctx, root, l.theatre, l.cases))));
}
