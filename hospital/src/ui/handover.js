// Shift handover pages (current shift, and the previous one read-only): one card per active patient, printable.
import { el, fmtDateTime, fmtShortTime, fmtDayMonth, ageYears, hhmm, showError, signed } from './dom.js';
import { can } from '../roles.js';
import { handoverFor, saveHandoverNote, SHIFT_CHANGED } from '../domain/handover.js';
import { NEWS2_BANDS } from '../domain/news2.js';
import { shiftWindow, dayWindow } from '../time.js';
import { UNIT_LABELS, news2Chip, dripText, deviceChips, ventUncharted } from './board.js';
import { TRENDS } from './chart.js';
import { VITAL_LABELS, rassText } from './chart-clinical.js';
import { ctasChip, duration, flagged, dispositionText, sepsisText } from './er.js';
import { obsText, escalationText, escalationFlag, askedText } from './ward.js';
import { RISK_TOOLS, intervalLabel } from '../data/ward.js';

const TAB_LABELS = { er: 'ER', ward: 'Ward', icu: 'ICU' };

// For this long after a shift starts, the current page points back to the one that just ended.
const HANDOVER_NOTICE_MS = 60 * 60_000;

const times = shift => `${hhmm(shift.start)}–${hhmm(shift.end)}`;
const shiftBefore = shift => shiftWindow(new Date(shift.start.getTime() - 1));

export const handoverView = (ctx, root, { unit }) => renderHandover(ctx, root, unit, false);
export const handoverPreviousView = (ctx, root, { unit }) => renderHandover(ctx, root, unit, true);

function renderHandover(ctx, root, unit, previous) {
  const { db, actor } = ctx;
  if (!can(actor.role, 'handover')) { root.append(el('p', { text: 'Not permitted' })); return; }
  if (!Object.hasOwn(TAB_LABELS, unit)) {
    root.append(el('h1', { text: 'Unknown unit' }), el('p', { cls: 'muted', text: 'Choose a unit from the top bar.' }));
    return;
  }
  const now = db.now();
  const current = shiftWindow(now);
  const { shift, patients } = handoverFor(db, unit, previous ? new Date(current.start.getTime() - 1) : now);
  const path = u => `#/handover/${u}${previous ? '/previous' : ''}`;
  const ended = shiftBefore(current);

  if (!previous && now - current.start < HANDOVER_NOTICE_MS) {
    root.append(el('p', { cls: 'notice screen-only' }, `The shift changed at ${hhmm(current.start)} — `,
      el('a', { text: `view the ${ended.label} shift handover`, attrs: { href: `${path(unit)}/previous` } }), '.'));
  }
  root.append(
    el('div', { cls: 'toolbar' },
      el('h1', { text: `Handover — ${UNIT_LABELS[unit]}${previous ? ' (previous shift)' : ''}` }),
      el('button', { cls: 'btn', text: 'Print', attrs: { type: 'button' }, on: { click: () => print(root) } })),
    el('p', { text: `${shift.label} shift ${times(shift)}` }),
    el('p', { cls: 'print-only', text: `As of ${fmtDateTime(now)}` }),
    ...(previous ? [el('p', { cls: 'muted', text: 'Doses, notes, concerns, procedures done, escalation reviews and the ICU balance are from that shift. NEWS2, vitals, labs, orders, the ER block and the rest of the ward and ICU blocks show the latest values. Planned procedures, theatre lists and histology show their current status.' })] : []),
    el('p', { cls: 'screen-only' }, previous
      ? el('a', { text: 'Back to current shift', attrs: { href: `#/handover/${unit}` } })
      : el('a', { text: `Show previous shift (${ended.label} ${times(ended)})`, attrs: { href: `${path(unit)}/previous` } })),
    el('nav', { cls: 'tabs', attrs: { 'aria-label': 'Handover units' } }, ...Object.entries(TAB_LABELS).map(([u, label]) =>
      el('a', { cls: 'tab', text: label, attrs: { href: path(u), ...(u === unit ? { 'aria-current': 'page' } : {}) } }))));
  if (!patients.length) { root.append(el('p', { cls: 'muted', text: 'No patients here.' })); return; }
  for (const c of patients) {
    root.append(handoverCard(c, now, previous ? shift : null, previous ? concernsText(c) : concernsForm(ctx, root, c, shift)));
  }
}

// Only saved concerns are printed, so check before leaving typed text off the paper.
function print(root) {
  const unsaved = [...root.querySelectorAll('input[name=concerns]')].some(i => i.value !== i.defaultValue)
    || root.querySelector('[data-not-saved]');
  if (unsaved && !window.confirm('Some concerns are not saved and will not print. Print anyway?')) return;
  window.print();
}

function field(title, ...content) {
  return el('div', { cls: 'handover-field' }, el('h3', { text: title }), ...content);
}

function list(title, items) {
  return field(title, items.length
    ? el('ul', {}, ...items.map(text => el('li', { text })))
    : el('p', { cls: 'muted', text: 'None' }));
}

function news2Field(latest, hasVitals, now) {
  if (!latest) return field('NEWS2', hasVitals ? news2Chip(null) : el('p', { cls: 'muted', text: 'No vitals' }));
  const [arrow, meaning] = TRENDS[latest.trend] ?? [];
  return field('NEWS2', el('div', { cls: 'news2-summary' },
    news2Chip(latest.score, { withBand: false }),
    el('strong', { text: NEWS2_BANDS[latest.score.band].label }),
    arrow ? el('span', { text: arrow, attrs: { role: 'img', title: meaning, 'aria-label': meaning } }) : null,
    el('span', { cls: 'muted', text: `Scored ${fmtShortTime(latest.at, now)}` }),
    latest.newerIncompleteAt ? el('span', { cls: 'muted', text: `Newer incomplete set ${fmtShortTime(latest.newerIncompleteAt, now)}` }) : null));
}

function erField({ status, sepsis }, now) {
  const content = [];
  if (!status) content.push(el('p', { text: 'Not triaged' }));
  else {
    const seen = status.seen
      ? `Seen ${fmtShortTime(status.seenAt, now)} by ${status.seenBy.name}`
      : flagged(status.waitFlag, `Not seen ${status.waitedMin}/${status.info.targetMin} min`);
    content.push(el('p', {}, ctasChip(status.level), ' · ', flagged(status.losFlag, `In ER ${duration(status.losMin)}`)),
      el('p', {}, seen, ` · ${dispositionText(status) ?? 'No decision yet'}`));
  }
  if (sepsis?.result === 'positive') content.push(el('p', { cls: 'alert', text: sepsisText(sepsis) }));
  return el('div', { cls: 'handover-er' }, field('ER', ...content));
}

const labelled = (label, ...content) => el('p', {}, el('strong', { text: `${label}: ` }), ...content);

function wardField({ obs, escalation, review, risk, plan }, now) {
  const at = t => fmtShortTime(t, now);
  let frequency = 'On arrival';
  if (obs.intervalMin !== null) frequency = intervalLabel(obs.intervalMin);
  if (obs.override) frequency += ` (${obs.override.setBy.name})${askedText(obs)}`;
  const due = obs.flag === 'ok' ? '' : ` · ${obsText(obs, now)}`;
  let escalated = 'None';
  if (escalation.open) escalated = escalationText(escalation);
  else if (review) escalated = `Reviewed ${at(review.at)} — ${review.outcome.toLowerCase()}`;
  const levels = Object.values(RISK_TOOLS).map(tool => {
    const { last, state } = risk.tools[tool.id];
    const level = last ? `${last.total} ${last.level}` : 'not assessed';
    return `${tool.short} ${level}${state === 'ok' ? '' : ` (${state})`}`;
  });
  const discharge = [
    plan.eddLabel ? `EDD ${plan.eddLabel}` : 'EDD not set',
    plan.fit ? 'Medically fit' : 'Not marked fit',
    `Checklist ${plan.done}/${plan.total}`,
  ];
  return el('div', { cls: 'handover-ward' }, field('Ward',
    labelled('Obs', flagged(obs.flag, `${frequency} · next due ${at(obs.dueAt)}${due}`)),
    labelled('Escalation', flagged(escalationFlag(escalation), escalated)),
    labelled('Risk', levels.join(' · ')),
    labelled('Discharge', discharge.join(' · '))));
}

// `ended` is the shift of the previous-shift page, else null.
function icuField(icu, now, ended) {
  const at = t => fmtShortTime(t, now);
  return el('div', { cls: 'handover-icu' }, field('ICU',
    labelled('Ventilator', icu.vent ? `${icu.vent.text} · ${at(icu.vent.at)}` : ventUncharted(icu.devices) ?? 'None'),
    labelled('Drips', icu.drips.length ? icu.drips.map(d => `${dripText(d)} · ${at(d.at)}`).join('; ') : 'None'),
    labelled('Lines and tubes', icu.devices.length ? '' : 'None'),
    icu.devices.length ? deviceChips(icu.devices) : null,
    labelled('RASS', icu.rass ? `${rassText(icu.rass.value)} · ${at(icu.rass.at)}` : 'None'),
    ended
      ? labelled(`Balance that shift (${times(ended)})`, `${signed(icu.balanceShift)} mL`)
      : labelled('Balance this ICU day so far', `${signed(icu.balanceToday)} mL since ${at(dayWindow(now).start)}`)));
}

function proceduresField({ done, planned }, which) {
  const title = p => `${p.name}${p.side ? ` — ${p.side}` : ''}`;
  return el('div', { cls: 'handover-procedures' },
    done.length ? list(`Procedures done ${which}`, done.map(p => `${hhmm(p.at)} ${title(p)} · Complications: ${p.complications}`)) : null,
    planned.length ? list('Procedures planned', planned.map(p => `${title(p)} · ${p.label}`)) : null);
}

function theatreField({ done, listed }, which) {
  const title = c => `${c.name}${c.side ? ` — ${c.side}` : ''}`;
  const outcome = c => (c.abandoned ? ['abandoned'] : [
    c.complications === null ? 'Operation note not recorded' : `Complications: ${c.complications}`,
    c.additional && `Additional: ${c.additional}`,
  ]).filter(Boolean).join(' · ');
  const day = c => (c.day === 'Today' || c.day === 'Tomorrow' ? c.day : fmtDayMonth(`${c.day}T00:00`));
  return el('div', { cls: 'handover-theatre' },
    done.length ? list(`Operations done ${which}`, done.map(c => `${hhmm(c.at)} ${title(c)} · ${outcome(c)}`)) : null,
    listed.length ? list('Operations today and tomorrow', listed.map(c => `${day(c)}: ${title(c)} · ${c.label}`)) : null);
}

function histologyField({ pending, review, urgent }) {
  return el('div', { cls: 'handover-histology' },
    urgent.length ? list('Urgent histology findings', urgent) : null,
    review.length ? list('Histology reported, awaiting review', review) : null,
    pending.length ? list('Histology pending', pending) : null);
}

// The shift's note (or None), and on its own line any addendum signed since.
function noteField(title, { note, addendum }) {
  return field(title,
    el('p', { text: note ?? 'None' }),
    addendum === null ? null : el('p', { text: `Addendum: ${addendum}` }));
}

function handoverCard(c, now, ended, concerns) {
  const p = c.patient;
  const which = ended ? 'that shift' : 'this shift';
  return el('article', { cls: 'card handover-card', attrs: { 'data-patient': p.id } },
    el('h2', {}, `${c.bed ?? 'Waiting'} · `, el('a', { text: p.name, attrs: { href: `#/patient/${encodeURIComponent(p.id)}/overview` } })),
    el('p', {}, `${ageYears(p.dob, now)} ${p.sex} · ${p.diagnosis} · `, p.allergies.length
      ? el('span', { cls: 'allergy-text', text: `Allergies: ${p.allergies.join(', ')}` })
      : el('span', { cls: 'muted', text: 'No known allergies' })),
    news2Field(c.news2, c.vitalsAt !== null, now),
    c.er ? erField(c.er, now) : null,
    c.ward ? wardField(c.ward, now) : null,
    c.icu ? icuField(c.icu, now, ended) : null,
    c.vitalsAt
      ? list(`Abnormal vitals (${fmtShortTime(c.vitalsAt, now)})`, c.abnormalVitals.map(v => `${VITAL_LABELS[v.field]} ${v.value} ${v.flag}`))
      : field('Abnormal vitals', el('p', { cls: 'muted', text: 'No vitals recorded' })),
    list('Abnormal labs', c.abnormalLabs),
    list(`Doses ${which}`, c.doses.map(d => `${hhmm(d.at)} ${d.drug} — ${d.outcome}${d.note ? `: ${d.note}` : ''}`)),
    list('Pending orders and consults', c.pendingOrders),
    c.procedures ? proceduresField(c.procedures, which) : null,
    c.theatre ? theatreField(c.theatre, which) : null,
    c.histology ? histologyField(c.histology) : null,
    list('Bundle items due or overdue', c.bundleItems.map(i => `${i.state}: ${i.item} (${i.bundle})`)),
    noteField(`Latest nursing note ${which}`, c.lastNotes.nursing),
    noteField(`Latest doctor note ${which}`, c.lastNotes.doctor),
    concerns);
}

const savedBy = c => (c.concerns ? el('p', { cls: 'byline muted', text: `Saved by ${c.concerns.author.name} at ${hhmm(c.concerns.at)}` }) : null);

// An ended shift's concerns line, read-only.
function concernsText(c) {
  return field('Concerns / plan', el('p', { text: c.concerns?.text || 'None' }), savedBy(c));
}

function concernsForm(ctx, root, c, shift) {
  const id = `concerns-${c.patient.id}`;
  const text = c.concerns?.text ?? '';
  const input = el('input', { attrs: { id, type: 'text', name: 'concerns', autocomplete: 'off' } });
  input.defaultValue = text;
  const form = el('form', { cls: 'form concerns' },
    el('label', { text: 'Concerns / plan', attrs: { for: id } }), input,
    el('p', { cls: 'print-only', text: text || 'None' }),
    savedBy(c),
    el('button', { cls: 'btn small', text: 'Save', attrs: { type: 'submit' } }));
  form.addEventListener('submit', e => {
    e.preventDefault();
    let stale = false;
    try {
      saveHandoverNote(ctx.db, ctx.actor, c.patient.id, input.value, shift.start);
    } catch (err) {
      if (err.message !== SHIFT_CHANGED) { showError(form, err); return; }
      stale = true;
    }
    rerenderKeeping(ctx, root, stale ? null : input);
    if (!stale) return;
    const card = document.getElementById(id)?.form;
    (card ?? root).prepend(el('p', { cls: 'alert', text: SHIFT_CHANGED, attrs: { role: 'status' } }));
  });
  return form;
}

// Re-rendering rebuilds every card, so carry over what has not been saved (except on `savedInput`'s card).
function rerenderKeeping(ctx, root, savedInput) {
  const carried = [...root.querySelectorAll('input[name=concerns]')].filter(i => i !== savedInput).map(i => ({
    id: i.id,
    value: i.value,
    was: i.defaultValue,
    notSaved: [...i.form.querySelectorAll('[data-not-saved]')].map(p => p.dataset.notSaved),
  }));
  ctx.rerender();
  for (const { id, value, was, notSaved } of carried) {
    const node = document.getElementById(id);
    if (!node) continue;
    if (value !== was) {
      // A line someone else has since saved stays in view; the typed text is listed beside it, not over it.
      if (node.defaultValue && node.defaultValue !== was && node.defaultValue !== value) notSaved.push(value);
      else node.value = value;
    }
    node.after(...notSaved.map(text => el('p', { cls: 'muted', text: `Not saved: ${text}`, attrs: { 'data-not-saved': text } })));
  }
}
