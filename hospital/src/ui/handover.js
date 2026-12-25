// Shift handover page: one card per active patient in the unit, printable.
import { el, fmtDateTime, fmtShortTime, ageYears, hhmm, showError } from './dom.js';
import { can } from '../roles.js';
import { handoverFor, saveHandoverNote } from '../domain/handover.js';
import { NEWS2_BANDS } from '../domain/news2.js';
import { UNIT_LABELS, news2Chip } from './board.js';
import { TRENDS } from './chart.js';
import { VITAL_LABELS } from './chart-clinical.js';

const TAB_LABELS = { er: 'ER', ward: 'Ward', icu: 'ICU' };

export function handoverView(ctx, root, { unit }) {
  const { db, actor } = ctx;
  if (!can(actor.role, 'handover')) { root.append(el('p', { text: 'Not permitted' })); return; }
  if (!Object.hasOwn(TAB_LABELS, unit)) {
    root.append(el('h1', { text: 'Unknown unit' }), el('p', { cls: 'muted', text: 'Choose a unit from the top bar.' }));
    return;
  }
  const now = db.now();
  const { shift, patients } = handoverFor(db, unit, now);
  root.append(
    el('div', { cls: 'toolbar' },
      el('h1', { text: `Handover — ${UNIT_LABELS[unit]}` }),
      el('button', { cls: 'btn', text: 'Print', attrs: { type: 'button' }, on: { click: () => window.print() } })),
    el('p', { text: `${shift.label} shift ${hhmm(shift.start)}–${hhmm(shift.end)}` }),
    el('p', { cls: 'print-only', text: `As of ${fmtDateTime(now)}` }),
    el('nav', { cls: 'tabs', attrs: { 'aria-label': 'Handover units' } }, ...Object.entries(TAB_LABELS).map(([u, label]) =>
      el('a', { cls: 'tab', text: label, attrs: { href: `#/handover/${u}`, ...(u === unit ? { 'aria-current': 'page' } : {}) } }))));
  if (!patients.length) { root.append(el('p', { cls: 'muted', text: 'No patients here.' })); return; }
  for (const c of patients) root.append(handoverCard(ctx, root, c, now));
}

function field(title, ...content) {
  return el('div', { cls: 'handover-field' }, el('h3', { text: title }), ...content);
}

function list(title, items) {
  return field(title, items.length
    ? el('ul', {}, ...items.map(text => el('li', { text })))
    : el('p', { cls: 'muted', text: 'None' }));
}

function news2Field(latest, now) {
  if (!latest) return field('NEWS2', news2Chip(null));
  const [arrow, meaning] = TRENDS[latest.trend] ?? [];
  return field('NEWS2', el('div', { cls: 'news2-summary' },
    news2Chip(latest.score, { withBand: false }),
    el('strong', { text: NEWS2_BANDS[latest.score.band].label }),
    arrow ? el('span', { text: arrow, attrs: { role: 'img', title: meaning, 'aria-label': meaning } }) : null,
    el('span', { cls: 'muted', text: `Scored ${fmtShortTime(latest.at, now)}` }),
    latest.newerIncompleteAt ? el('span', { cls: 'muted', text: `Newer incomplete set ${fmtShortTime(latest.newerIncompleteAt, now)}` }) : null));
}

function handoverCard(ctx, root, c, now) {
  const p = c.patient;
  return el('article', { cls: 'card handover-card', attrs: { 'data-patient': p.id } },
    el('h2', {}, `${c.bed} · `, el('a', { text: p.name, attrs: { href: `#/patient/${encodeURIComponent(p.id)}/overview` } })),
    el('p', {}, `${ageYears(p.dob, now)} ${p.sex} · ${p.diagnosis} · `, p.allergies.length
      ? el('span', { cls: 'allergy-text', text: `Allergies: ${p.allergies.join(', ')}` })
      : el('span', { cls: 'muted', text: 'No known allergies' })),
    news2Field(c.news2, now),
    c.vitalsAt
      ? list(`Abnormal vitals (${fmtShortTime(c.vitalsAt, now)})`, c.abnormalVitals.map(v => `${VITAL_LABELS[v.field]} ${v.value} ${v.flag}`))
      : field('Abnormal vitals', el('p', { cls: 'muted', text: 'No vitals recorded' })),
    list('Abnormal labs', c.abnormalLabs),
    list('Doses this shift', c.doses.map(d => `${hhmm(d.at)} ${d.drug} — ${d.outcome}${d.note ? `: ${d.note}` : ''}`)),
    list('Pending orders and consults', c.pendingOrders),
    list('Bundle items due or overdue', c.bundleItems.map(i => `${i.state}: ${i.item} (${i.bundle})`)),
    field('Latest nursing note this shift', el('p', { text: c.lastNotes.nursing ?? 'None' })),
    field('Latest doctor note this shift', el('p', { text: c.lastNotes.doctor ?? 'None' })),
    concernsForm(ctx, root, c, now));
}

function concernsForm(ctx, root, c, now) {
  const id = `concerns-${c.patient.id}`;
  const text = c.concerns?.text ?? '';
  const input = el('input', { attrs: { id, type: 'text', name: 'concerns', autocomplete: 'off' } });
  input.defaultValue = text;
  const form = el('form', { cls: 'form concerns' },
    el('label', { text: 'Concerns / plan', attrs: { for: id } }), input,
    el('p', { cls: 'print-only', text: text || 'None' }),
    c.concerns ? el('p', { cls: 'byline muted', text: `Saved by ${c.concerns.author.name} at ${hhmm(c.concerns.at)}` }) : null,
    el('button', { cls: 'btn small', text: 'Save', attrs: { type: 'submit' } }));
  form.addEventListener('submit', e => {
    e.preventDefault();
    try { saveHandoverNote(ctx.db, ctx.actor, c.patient.id, input.value); } catch (err) { showError(form, err); return; }
    // Re-rendering rebuilds every card, so carry over what is typed but not yet saved on the others.
    const unsaved = [...root.querySelectorAll('input[name=concerns]')]
      .filter(i => i !== input && i.value !== i.defaultValue).map(i => [i.id, i.value]);
    ctx.rerender();
    for (const [other, value] of unsaved) {
      const node = document.getElementById(other);
      if (node) node.value = value;
    }
  });
  return form;
}
