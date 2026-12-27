// Ward: the status wording shared with the board and handover, and the chart's Ward panel and forms.
import { el, showError, runAction, inputValue, fmtDate, fmtDateTime, fmtShortTime, hhmm } from './dom.js';
import { field, input, option, select, button, formActions, localDateTime, opener, flagged, duration } from './er.js';
import { can } from '../roles.js';
import {
  ESCALATION, RISK_TOOLS, DISCHARGE_CHECKLIST, EDD_MAX_DAYS, OVERRIDE_INTERVALS, OVERRIDE_DURATIONS, OVERRIDE_REASONS,
  intervalLabel,
} from '../data/ward.js';
import { obsStatus, setObsOverride, cancelObsOverride, news2Interval } from '../domain/obs.js';
import { escalationStatus, recordInformed, recordReviewed } from '../domain/escalation.js';
import { recordRisk, riskHistory, riskStatus } from '../domain/risk.js';
import { setEdd, setMedicallyFit, setChecklistItem, dischargePlanStatus } from '../domain/discharge-plan.js';
import { listStaff, findStaff } from '../domain/staff.js';
import { currentStay } from '../domain/patients.js';

// `Due 14:00` (with the day when not today), `Due in 20 min` or `Overdue 45 min`.
export function obsText(status, now) {
  if (!status) return '—';
  if (status.flag === 'red') return `Overdue ${duration(-status.minutesToDue)}`;
  return status.flag === 'amber' ? `Due in ${status.minutesToDue} min` : `Due ${fmtShortTime(status.dueAt, now)}`;
}

// ` · NEWS2 6 asks Hourly` when a doctor's override is less frequent than the latest set asks, else ''.
export function askedText({ override, score }) {
  if (!override || !score) return '';
  const asked = news2Interval(score);
  return override.intervalMin > asked ? ` · NEWS2 ${score.total} asks ${intervalLabel(asked)}` : '';
}

// 'red' when the step still awaited is late: once the doctor is informed, only the review can be.
export function escalationFlag({ informed, informedLate, reviewLate }) {
  return reviewLate || (!informed && informedLate) ? 'red' : null;
}

const levelLabel = level => ESCALATION.levels[level].label;

export function escalationText(status) {
  if (!status?.open) return '—';
  const step = status.informed ? 'informed, not reviewed' : 'not informed';
  return `${levelLabel(status.level)} · ${step} ${duration(status.minutesOpen)}`;
}

const RISK_CHIP_CLASS = {
  'Very high': 'news2-red', High: 'news2-red', Moderate: 'news2-amber', Mild: 'news2-amber', Low: 'news2-green', 'No risk': 'news2-green',
};

const chip = (cls, text) => el('span', { cls: `chip ${cls}`, text });

// The ward board's chips: raised falls (Morse) and pressure (Braden) risk of this ward stay, and `Risk due`
// for any tool. The lowest levels get no chip; the chart shows every score.
export function riskChips(status) {
  if (!status) return [];
  const { morse, braden } = status.tools;
  const chips = [];
  if (morse.last && morse.last.level !== 'Low') chips.push(chip(RISK_CHIP_CLASS[morse.last.level], `Falls ${morse.last.level}`));
  if (braden.last && braden.last.level !== 'No risk') chips.push(chip(RISK_CHIP_CLASS[braden.last.level], `Braden ${braden.last.total} ${braden.last.level}`));
  if (status.anyDue) {
    const overdue = Object.values(status.tools).some(t => t.state === 'overdue');
    chips.push(chip(overdue ? 'state-overdue' : 'state-due', 'Risk due'));
  }
  return chips;
}

// `Today · Fit · 4/6`; the checklist progress shows once an EDD is set.
export function dischargeText(status) {
  if (!status || (!status.eddLabel && !status.fit)) return '—';
  const parts = [status.eddLabel ?? '—'];
  if (status.fit) parts.push('Fit');
  if (status.eddLabel) parts.push(`${status.done}/${status.total}`);
  return parts.join(' · ');
}

const muted = text => el('p', { cls: 'muted', text });
const toolbar = (...kids) => el('div', { cls: 'toolbar' }, ...kids);
const part = (title, ...kids) => el('section', { attrs: { 'aria-label': title } }, el('h3', { text: title }), ...kids);

// A form that runs `save` on submit, showing any error in itself.
function actionForm(ctx, label, close, save, ...nodes) {
  const form = el('form', { cls: 'form', attrs: { 'aria-label': label, novalidate: '' } }, ...nodes, formActions('Save', close));
  form.addEventListener('submit', e => {
    e.preventDefault();
    runAction(ctx, form, save);
    form.querySelector('[role="alert"]')?.scrollIntoView({ block: 'nearest' });
  });
  return form;
}

// The Ward panel at the top of the Overview; null unless the patient is on the ward.
export function wardPanel(ctx, p) {
  const now = ctx.db.now();
  const obs = obsStatus(ctx.db, p, now);
  if (!obs) return null;
  return el('section', { cls: 'card ward-panel', attrs: { 'aria-label': 'Ward' } }, el('h2', { text: 'Ward' }),
    obsPart(ctx, p, obs, now),
    escalationPart(ctx, p, now),
    part('Risk assessments', ...riskRows(ctx, p, now, riskStatus(ctx.db, p, now))),
    dischargePart(ctx, p, now));
}

// In the ER and ICU only the risk tools apply, with nothing falling due.
export function riskCard(ctx, p) {
  if (!['er', 'icu'].includes(currentStay(p)?.unit)) return null;
  return el('section', { cls: 'card risk-card', attrs: { 'aria-label': 'Risk assessments' } },
    el('h2', { text: 'Risk assessments' }), ...riskRows(ctx, p, ctx.db.now(), null));
}

function obsPart(ctx, p, status, now) {
  const { db, actor } = ctx;
  const { override } = status;
  let head = 'Obs due on arrival';
  if (override) {
    const until = override.until ? `until ${fmtShortTime(override.until, now)}` : 'until cancelled';
    head = `${intervalLabel(override.intervalMin)} (${override.setBy.name}, ${until})${askedText(status)}`;
  } else if (status.score) head = `${intervalLabel(status.intervalMin)} (NEWS2 ${status.score.total})`;
  const last = status.lastAt ? `last ${fmtShortTime(status.lastAt, now)}` : 'no complete set on this ward stay';
  let line = `${head} · ${last} · due ${fmtShortTime(status.dueAt, now)}`;
  if (status.flag !== 'ok') line += ` · ${obsText(status, now)}`;

  const slot = el('div', {});
  const section = part('Obs', el('p', {}, flagged(status.flag, line)));
  if (override?.reason) section.append(muted(`Reason: ${override.reason}`));
  if (can(actor.role, 'obsFrequency')) {
    const buttons = toolbar(opener(slot, 'Change frequency', close => frequencyForm(ctx, p, close)));
    if (override) buttons.append(button('Cancel override', () => runAction(ctx, section, () => cancelObsOverride(db, actor, p.id))));
    section.append(buttons, slot);
  }
  return section;
}

function frequencyForm(ctx, p, close) {
  const interval = select('wd-interval', option('', 'Choose an interval'),
    ...OVERRIDE_INTERVALS.map(m => option(m, intervalLabel(m))));
  // The empty value is the "until cancelled" duration (null).
  const lasting = select('wd-duration', ...OVERRIDE_DURATIONS.map(m => option(m ?? '', m === null ? 'Until cancelled' : `${m / 60} h`)));
  const reason = select('wd-reason', option('', 'No reason given'), ...OVERRIDE_REASONS.map(r => option(r)));
  return actionForm(ctx, 'Change obs frequency', close, () => setObsOverride(ctx.db, ctx.actor, p.id, {
    intervalMin: Number(interval.value),
    durationMin: lasting.value === '' ? null : Number(lasting.value),
    reason: reason.value,
  }), ...field('Interval', interval.id, interval), ...field('For', lasting.id, lasting), ...field('Reason', reason.id, reason));
}

// Shown while an escalation is open, and for as long after a review as a same-level set does not reopen it.
function escalationPart(ctx, p, now) {
  const status = escalationStatus(ctx.db, p, now);
  if (status.open) return openEscalation(ctx, p, status, now);
  const last = status.lastReviewed;
  if (!last || now.getTime() - Date.parse(last.reviewed.at) > ESCALATION.REOPEN_AFTER_MIN * 60_000) return null;
  const { reviewed, informed } = last;
  return part('Escalation',
    el('p', { text: `Reviewed ${fmtShortTime(reviewed.at, now)} — ${reviewed.outcome.toLowerCase()}` }),
    muted(`${levelLabel(last.level)} · triggered ${fmtShortTime(last.triggerAt, now)} · reviewed by ${reviewed.by.name}`),
    muted(informed ? informedText(ctx, informed, now) : 'Informed: not recorded'));
}

const informedText = (ctx, informed, now) =>
  `Informed ${fmtShortTime(informed.at, now)} — ${informed.doctorId ? findStaff(ctx.db, informed.doctorId)?.name ?? 'Doctor' : informed.doctorOther}`;

function openEscalation(ctx, p, status, now) {
  const { actor } = ctx;
  const { level, informed } = status;
  const waited = duration(status.minutesOpen);
  const late = isLate => (isLate ? 'red' : null);
  let informedLine = `Not informed · ${waited}`;
  if (informed) informedLine = `${informedText(ctx, informed, now)}${status.informedLate ? ' (late)' : ''}`;
  const slot = el('div', {});
  const buttons = toolbar();
  if (!informed && can(actor.role, 'escalate')) buttons.append(opener(slot, 'Doctor informed', close => informedForm(ctx, p, close)));
  if (can(actor.role, 'escalationReview')) buttons.append(opener(slot, 'Reviewed', close => reviewedForm(ctx, p, close)));
  return part('Escalation',
    el('p', {}, chip(level === 'emergency' ? 'news2-red' : 'news2-amber', levelLabel(level)),
      ` triggered ${fmtShortTime(status.triggerAt, now)}`),
    el('p', {}, flagged(late(status.informedLate), informedLine)),
    el('p', {}, flagged(late(status.reviewLate), `Not reviewed · ${waited}`)),
    buttons, slot);
}

function timeInput(ctx, id) {
  const time = input(id, 'datetime-local');
  time.value = localDateTime(ctx.db.now());
  return time;
}

function informedForm(ctx, p, close) {
  const doctors = listStaff(ctx.db).filter(s => s.role === 'doctor');
  const doctor = select('wd-doctor', option('', 'Choose a doctor'), ...doctors.map(d => option(d.id, d.name)), option('other', 'Other…'));
  const other = input('wd-doctor-other', 'text');
  const otherRow = el('div', { cls: 'form-row', attrs: { hidden: '' } }, ...field('Name of the doctor', other.id, other));
  doctor.addEventListener('change', () => { otherRow.hidden = doctor.value !== 'other'; });
  const time = timeInput(ctx, 'wd-informed-at');
  return actionForm(ctx, 'Doctor informed', close, () => {
    const isOther = doctor.value === 'other';
    recordInformed(ctx.db, ctx.actor, p.id, {
      doctorId: isOther ? null : doctor.value || null, doctorOther: isOther ? other.value : null, at: inputValue(time),
    });
  }, ...field('Doctor', doctor.id, doctor), otherRow, ...field('Time informed', time.id, time));
}

function reviewedForm(ctx, p, close) {
  const outcome = select('wd-outcome', option('', 'Choose an outcome'), ...ESCALATION.REVIEW_OUTCOMES.map(o => option(o)));
  const time = timeInput(ctx, 'wd-reviewed-at');
  return actionForm(ctx, 'Reviewed', close,
    () => recordReviewed(ctx.db, ctx.actor, p.id, { outcome: outcome.value, at: inputValue(time) }),
    ...field('Outcome', outcome.id, outcome), ...field('Time reviewed', time.id, time));
}

// One row per tool. `ward` is riskStatus(), or null off the ward, where the latest score of any stay shows.
function riskRows(ctx, p, now, ward) {
  return Object.values(RISK_TOOLS).map(tool => {
    const history = riskHistory(ctx.db, p.id, tool.id);
    const status = ward?.tools[tool.id];
    const last = status ? status.last : history.at(-1);
    const row = el('div', { cls: 'risk-tool', attrs: { 'data-tool': tool.id } }, el('h4', { text: tool.name }));
    if (last) {
      row.append(el('p', {}, chip(RISK_CHIP_CLASS[last.level], `${last.total} ${last.level}`), ` ${fmtShortTime(last.at, now)}`));
    } else row.append(muted(status ? 'Not assessed on this ward stay' : 'Not assessed'));
    if (status) row.append(el('p', {}, dueNote(status, now)));

    const slot = el('div', {});
    const list = el('div', {});
    const buttons = toolbar();
    if (can(ctx.actor.role, 'riskAssessment')) {
      buttons.append(opener(slot, 'Assess', close => riskForm(ctx, p, tool, close)));
    }
    if (history.length) {
      const toggle = button('History', () => {
        const open = !list.children.length;
        list.replaceChildren(...(open ? [historyList(history)] : []));
        toggle.setAttribute('aria-expanded', String(open));
      }, { 'aria-expanded': 'false' });
      buttons.append(toggle);
    }
    row.append(buttons, slot, list);
    return row;
  });
}

function dueNote({ last, dueAt, state }, now) {
  const when = fmtShortTime(dueAt, now);
  if (state === 'overdue') return flagged('red', `Overdue · was due ${when}`);
  if (state === 'due') return flagged('amber', `Due now · since ${when}`);
  return flagged(null, last ? `Next due ${when}` : `Due by ${when}`);
}

const historyList = history => el('ul', {}, ...history.toReversed()
  .map(r => el('li', { text: `${fmtDateTime(r.at)} · ${r.total} ${r.level} · ${r.by.name}` })));

function riskForm(ctx, p, tool, close) {
  const groups = tool.items.map(item => {
    const radios = item.options.map((o, i) => input(`risk-${tool.id}-${item.id}-${i}`, 'radio', { name: `risk-${tool.id}-${item.id}`, value: i }));
    const node = el('fieldset', {}, el('legend', { text: item.label }),
      ...radios.map((r, i) => el('label', { cls: 'check', attrs: { for: r.id } }, r, `${item.options[i].label} (${item.options[i].points})`)));
    return { item, radios, node };
  });
  const form = actionForm(ctx, `${tool.name} assessment`, close, () => {
    const answers = {};
    for (const { item, radios } of groups) {
      const chosen = radios.find(r => r.checked);
      if (chosen) answers[item.id] = Number(chosen.value);
    }
    recordRisk(ctx.db, ctx.actor, p.id, tool.id, answers);
  }, ...groups.map(g => g.node));
  form.classList.add('risk-form');
  return form;
}

function dischargePart(ctx, p, now) {
  const { db, actor } = ctx;
  const status = dischargePlanStatus(p, now);
  const plan = p.dischargePlan;
  const section = part('Discharge plan');
  const act = fn => runAction(ctx, section, fn);
  const mayPlan = can(actor.role, 'edd');
  const mayCheck = can(actor.role, 'dischargeChecklist');

  const label = status.eddLabel
    ? el('strong', { text: status.eddLabel, attrs: { 'data-testid': 'edd-label' } })
    : el('span', { cls: 'muted', text: 'not set' });
  section.append(el('p', {}, 'Expected discharge: ', label, status.edd ? ` (${status.edd})` : ''));
  if (mayPlan) {
    const today = db.now();
    const latest = new Date(today.getFullYear(), today.getMonth(), today.getDate() + EDD_MAX_DAYS);
    const edd = input('wd-edd', 'date', { min: fmtDate(today), max: fmtDate(latest) });
    edd.value = status.edd ?? '';
    section.append(el('div', { cls: 'form er-row' }, ...field('Expected discharge date', edd.id, edd),
      button('Set EDD', () => act(() => setEdd(db, actor, p.id, inputValue(edd))))));
    section.append(toolbar(button(`${status.fit ? '✓ ' : ''}Medically fit`,
      () => act(() => setMedicallyFit(db, actor, p.id, !status.fit)), { 'aria-pressed': String(status.fit) })));
  } else section.append(el('p', { text: `Medically fit: ${status.fit ? 'Yes' : 'No'}` }));

  const items = DISCHARGE_CHECKLIST.map(item => {
    const box = input(`wd-check-${item.id}`, 'checkbox', mayCheck ? {} : { disabled: '' });
    box.checked = Object.hasOwn(plan?.checks ?? {}, item.id);
    box.addEventListener('change', () => {
      const done = box.checked;
      runAction(ctx, section, () => {
        try { setChecklistItem(db, actor, p.id, item.id, done); } catch (err) { box.checked = !done; throw err; }
      });
    });
    return el('label', { cls: 'check', attrs: { for: box.id } }, box, item.label);
  });
  section.append(muted(`Checklist ${status.done}/${status.total}`), el('div', { cls: 'form' }, ...items));
  return section;
}
