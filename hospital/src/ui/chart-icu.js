// ICU chart tab: the 24-hour observation sheet (07:00–07:00) and the entry panel for one hour.
import { el, showError, runAction, hhmm, two, fmtDate, fmtDayMonth, signed, inputValue } from './dom.js';
import { VITAL_LABELS, RASS_VALUES, rassText } from './chart-clinical.js';
import { can } from '../roles.js';
import { icuDay } from '../domain/icu.js';
import { FLUID_IN, FLUID_OUT, VENT_MODES, recordFluid, recordHourlyObs, recordVent, voidEntry } from '../domain/icu-entries.js';
import { recordRate } from '../domain/infusions.js';
import { getOrder } from '../domain/orders.js';
import { currentStay } from '../domain/patients.js';
import { vitalsFor, flagVitals } from '../domain/vitals.js';
import { dayWindow, entryWindowStart } from '../time.js';

const FLUIDS = { in: FLUID_IN, out: FLUID_OUT };
const HOUR_VITALS = ['hr', 'sbp', 'dbp', 'rr', 'spo2', 'temp', 'gcs'];
const VENT_INPUTS = [['fio2', 'FiO₂ %'], ['peep', 'PEEP (cmH₂O)'], ['vt', 'Vt (mL)'], ['rate', 'Set rate'], ['ps', 'Pressure support (optional)']];

// The selection to restore after a save in this panel redraws the page; used once.
let kept = null;

const ms = t => new Date(t).getTime();
const ventText = v => `${v.mode} ${v.fio2}% P${v.peep} Vt${v.vt} f${v.rate}${v.ps === null ? '' : ` PS${v.ps}`}`;
const isBlank = box => inputValue(box).trim() === '';
const numberOf = box => (isBlank(box) ? NaN : Number(box.value));
const field = (label, id, control) => el('div', {}, el('label', { text: label, attrs: { for: id } }), control);
const numberInput = id => el('input', { attrs: { id, type: 'number', step: 'any', inputmode: 'decimal' } });
const select = (id, options) => el('select', { attrs: { id } }, ...options.map(([value, text]) => el('option', { text, attrs: { value } })));
const srText = text => el('span', { cls: 'visually-hidden', text });

// The day named in the route, or the current ICU day if it is absent, malformed or in the future.
function viewedDay(param, now) {
  const current = dayWindow(now);
  const [, y, m, d] = String(param).match(/^(\d{4})-(\d{2})-(\d{2})$/) ?? [];
  const named = y ? dayWindow(new Date(Number(y), Number(m) - 1, Number(d), 7)) : null;
  return named && named.start < current.start ? named : current;
}

export function renderIcuChart(ctx, root, patient, dayParam) {
  const { db, actor } = ctx;
  const now = db.now();
  const { start, end } = viewedDay(dayParam, now);
  const data = icuDay(db, patient.id, start, now);
  const isToday = start.getTime() === dayWindow(now).start.getTime();
  const inIcu = !patient.dischargedAt && currentStay(patient)?.unit === 'icu';
  const open = start >= entryWindowStart(now);
  const editable = inIcu && open;
  const key = `${patient.id}|${start.getTime()}`;
  const restore = kept?.key === key ? kept : null;
  kept = null;
  const lastHour = data.hours.findLastIndex(h => h <= now);
  const state = { hour: restore?.hour ?? null, kind: restore?.kind ?? 'obs' };

  root.append(dayBar(patient, start, end, now));
  if (!inIcu) root.append(el('p', { cls: 'notice', text: 'Read-only — patient is not in ICU' }));
  else if (!open) root.append(el('p', { cls: 'notice', text: 'Read-only — older than the previous ICU day' }));

  const table = grid(ctx, patient, data, now);
  const scroller = el('div', { cls: 'icu-scroll', attrs: { tabindex: '0', role: 'region', 'aria-label': '24-hour ICU chart' } }, table);
  const panel = el('section', { cls: 'card icu-panel', attrs: { 'aria-label': 'Hour entries' } });

  const pick = hour => {
    state.hour = hour;
    for (const n of table.querySelectorAll('[data-hour]')) n.classList.toggle('selected', Number(n.dataset.hour) === hour);
    for (const b of table.querySelectorAll('thead button')) b.setAttribute('aria-pressed', String(Number(b.dataset.pick) === hour));
    drawPanel();
  };
  // Run a domain call; on success the page is redrawn with this hour, form and scroll position.
  const act = (box, fn) => runAction({ ...ctx, rerender: () => {
    kept = { key, hour: state.hour, kind: state.kind, scroll: scroller.scrollLeft };
    ctx.rerender();
  } }, box, fn);
  const drawPanel = () => {
    panel.hidden = state.hour === null;
    if (state.hour !== null) panel.replaceChildren(...panelContent({ ctx, patient, data, now, editable, state, act, pick, redraw: drawPanel }));
  };

  table.addEventListener('click', e => {
    const hit = e.target.closest('[data-hour]');
    if (!hit) return;
    const hour = Number(hit.dataset.hour);
    if (hour > lastHour || hour === state.hour) return;
    pick(hour);
    panel.scrollIntoView({ block: 'nearest' });
  });

  if (editable && ['vitals', 'fluids', 'ventilator', 'titrate'].some(p => can(actor.role, p))) {
    const add = el('button', { cls: 'btn small', text: 'Add entry', attrs: { type: 'button' } });
    add.addEventListener('click', () => { pick(lastHour); panel.scrollIntoView({ block: 'nearest' }); });
    root.append(el('p', {}, add));
  }
  root.append(scroller, panel);
  pick(state.hour);

  if (restore) scroller.scrollLeft = restore.scroll;
  else if (isToday) {
    // Bring the current hour to the right-hand edge, keeping the hours before it in view.
    const th = table.querySelectorAll('thead th[data-hour]')[lastHour];
    scroller.scrollLeft = th.offsetLeft + th.offsetWidth - scroller.clientWidth;
  }
}

function dayBar(patient, start, end, now) {
  const current = dayWindow(now).start.getTime();
  const base = `#/patient/${encodeURIComponent(patient.id)}/icu`;
  const dayHref = offset => {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset, 7);
    return `${base}/${fmtDate(d)}`;
  };
  const link = (text, href) => el('a', { cls: 'btn small', text, attrs: { href } });
  return el('div', { cls: 'toolbar icu-days' },
    el('h2', { text: `ICU day ${fmtDayMonth(start)} 07:00 – ${fmtDayMonth(end)} 07:00` }),
    link('‹ Previous day', dayHref(-1)),
    // The link to today carries no date, so that it keeps following the current day.
    start.getTime() === current ? null : link('Next day ›', end.getTime() === current ? base : dayHref(1)));
}

// ---- grid ----

function grid(ctx, patient, data, now) {
  const { hours } = data;
  const started = i => hours[i] <= now;
  const cell = (i, content, cls = '') => el('td', { cls, attrs: { 'data-hour': i } },
    ...(Array.isArray(content) ? content : [content === null || content === undefined ? '' : String(content)]));
  const tbody = el('tbody');
  const group = (title, extra) => tbody.append(el('tr', { cls: 'group' },
    el('th', { attrs: { scope: 'rowgroup' } }, title, extra), el('td', { attrs: { colspan: '25' } })));
  const line = (name, label, cells, total = '') => tbody.append(el('tr', { attrs: { 'data-row': name } },
    el('th', { text: label, attrs: { scope: 'row' } }), ...cells, el('td', { cls: 'totals', text: total })));
  const marked = (i, text, changed) => (changed ? cell(i, [text, srText(' changed')], 'changed') : cell(i, text));
  const missing = i => cell(i, [el('span', { cls: 'icu-missing', text: '!', attrs: { 'aria-hidden': 'true', title: 'missing' } }), srText('missing')]);

  group('Vitals', el('a', { text: 'Record vitals', attrs: { href: `#/patient/${encodeURIComponent(patient.id)}/vitals` } }));
  const flagged = (i, text, flags) => {
    const flag = flags.find(Boolean);
    return cell(i, flag ? `${text} ${flag}` : text, flag ? `flag-${flag}` : '');
  };
  const vital = f => hours.map((_, i) => {
    if (f === 'hr' && data.missing.vitals[i]) return missing(i);
    const v = data.vitals[f][i];
    if (v === null) return cell(i, '');
    return f === 'rass' ? cell(i, rassText(v)) : flagged(i, String(v), [flagVitals({ [f]: v })[f]]);
  });
  const pressure = hours.map((_, i) => {
    const sbp = data.vitals.sbp[i];
    const dbp = data.vitals.dbp[i];
    if (sbp === null && dbp === null) return cell(i, '');
    const flags = flagVitals({ sbp, dbp });
    return flagged(i, `${sbp ?? '–'}/${dbp ?? '–'}`, [flags.sbp, flags.dbp]);
  });
  line('hr', 'HR', vital('hr'));
  line('bp', 'BP', pressure);
  for (const f of ['rr', 'spo2', 'temp', 'gcs']) line(f, VITAL_LABELS[f], vital(f));
  line('rass', 'RASS', vital('rass'));

  if (data.vent) {
    group('Ventilator');
    line('vent', 'Settings', hours.map((_, i) => {
      const v = data.vent.cells[i];
      const td = marked(i, v ? ventText(v) : '', data.vent.changed[i]);
      td.classList.add('vent');
      return td;
    }));
  }
  if (data.infusions.length) {
    group('Infusions (mL/h)');
    for (const inf of data.infusions) {
      line(`infusion-${inf.orderId}`, inf.label, hours.map((_, i) => marked(i, inf.stopped[i] ? 'stopped' : inf.cells[i] ?? '', inf.changed[i])));
    }
  }

  // A blank cell means nothing was charted; a charted 0 (an anuric hour) shows as 0.
  const charted = new Set(data.entries.fluid.filter(f => !f.voidedAt).map(f => `${f.dir}|${f.category}|${new Date(f.hour).getTime()}`));
  const fluidRows = (dir, table, totals) => {
    for (const [category, values] of Object.entries(table)) {
      line(`${dir}-${category}`, category, values.map((ml, i) => {
        if (category === 'Urine' && data.missing.urine[i]) return missing(i);
        const has = category === 'Infusions' ? ml > 0 : charted.has(`${dir}|${category}|${hours[i].getTime()}`);
        return cell(i, has ? ml : '');
      }), String(totals[category]));
    }
  };
  group('Intake (mL)');
  fluidRows('in', data.intake, data.totals.intake);
  group('Output (mL)');
  fluidRows('out', data.output, data.totals.output);
  group('Totals (mL)');
  const computed = (values, show = String) => values.map((v, i) => cell(i, started(i) ? show(v) : ''));
  line('total-in', 'Total in', computed(data.totalIn), String(data.totals.in));
  line('total-out', 'Total out', computed(data.totalOut), String(data.totals.out));
  line('balance', 'Balance', computed(data.balance, signed), `${signed(data.totals.balance)} mL`);

  const head = el('tr', {}, el('td'), ...hours.map((h, i) => {
    const label = two(h.getHours());
    const content = started(i)
      ? el('button', { text: label, attrs: { type: 'button', 'data-pick': i, 'aria-pressed': 'false' } })
      : el('span', { text: label });
    return el('th', { attrs: { scope: 'col', 'data-hour': i } }, content);
  }), el('th', { cls: 'totals', text: 'Totals', attrs: { scope: 'col' } }));
  return el('table', { cls: 'icu' }, el('thead', {}, head), tbody);
}

// ---- panel for one hour ----

// The forms offered for the hour [from, to), by role and by what was running then.
function offeredKinds({ ctx, patient, data, hour, now }) {
  const { db, actor } = ctx;
  const from = data.hours[hour].getTime();
  const to = Math.min(ms(data.hours[hour + 1] ?? data.end), ms(now) + 1);
  const intubated = db.state.events.some(e => e.patientId === patient.id && e.type === 'intubated'
    && ms(e.insertedAt) < to && (e.endedAt === null || ms(e.endedAt) > from));
  const running = data.infusions.filter(inf => {
    const o = getOrder(db, inf.orderId);
    const stop = o.discontinuedAt ?? o.cancelledAt ?? null;
    return ms(o.verifiedAt) < to && (stop === null || ms(stop) > Math.max(from, ms(o.verifiedAt)));
  });
  const kinds = [
    ['obs', 'Hourly obs', can(actor.role, 'vitals') || can(actor.role, 'fluids'), obsForm],
    ['fluid', 'Fluid', can(actor.role, 'fluids'), fluidForm],
    ['vent', 'Ventilator', can(actor.role, 'ventilator') && intubated, ventForm],
    ['rate', 'Rate change', can(actor.role, 'titrate') && running.length > 0, rateForm],
  ].filter(([, , offered]) => offered);
  return { kinds, running };
}

function panelContent({ ctx, patient, data, now, editable, state, act, pick, redraw }) {
  const hourStart = data.hours[state.hour];
  const out = [el('h2', { text: `Hour ${hhmm(hourStart)}` })];
  if (editable) {
    const { kinds, running } = offeredKinds({ ctx, patient, data, hour: state.hour, now });
    if (kinds.length) {
      const hourSelect = select('icu-hour', data.hours.flatMap((h, i) => (h <= now ? [[i, hhmm(h)]] : [])));
      hourSelect.value = String(state.hour);
      hourSelect.addEventListener('change', () => pick(Number(hourSelect.value)));
      const current = kinds.find(k => k[0] === state.kind) ?? kinds[0];
      const tabs = el('div', { cls: 'chips', attrs: { role: 'group', 'aria-label': 'Entry type' } }, ...kinds.map(([kind, label]) => {
        const b = el('button', { cls: 'btn small', text: label, attrs: { type: 'button', 'aria-pressed': String(kind === current[0]) } });
        b.addEventListener('click', () => { state.kind = kind; redraw(); });
        return b;
      }));
      const form = current[3]({ ctx, patient, data, now, hourStart, running, act });
      out.push(el('div', { cls: 'form' }, field('Hour', 'icu-hour', hourSelect)), tabs, form);
    }
  }
  out.push(...entryList({ ctx, data, hourStart, editable, act }));
  return out;
}

// A form that saves through `act`, so errors show in it and typed values are kept.
function entryForm(label, submit, nodes, act, save) {
  const form = el('form', { cls: 'form', attrs: { 'aria-label': label, novalidate: '' } }, ...nodes,
    el('button', { cls: 'btn', text: submit, attrs: { type: 'submit' } }));
  form.addEventListener('submit', e => {
    e.preventDefault();
    act(form, save);
  });
  return form;
}

function obsForm({ ctx, patient, data, hourStart, act }) {
  const { db, actor } = ctx;
  const nodes = [];
  const inputs = {};
  let o2 = null;
  let carried = false;
  const fields = el('div', { cls: 'field-grid' });
  if (can(actor.role, 'vitals')) {
    for (const f of HOUR_VITALS) {
      inputs[f] = numberInput(`icu-${f}`);
      fields.append(field(VITAL_LABELS[f], `icu-${f}`, inputs[f]));
    }
    inputs.rass = select('icu-rass', [['', '—'], ...RASS_VALUES.map(n => [n, rassText(n)])]);
    fields.append(field('RASS', 'icu-rass', inputs.rass));
    o2 = el('input', { attrs: { id: 'icu-o2', type: 'checkbox' } });
    // Oxygen usually continues between sets, as on the Vitals tab.
    const next = ms(data.hours[data.hours.indexOf(hourStart) + 1] ?? data.end);
    carried = !!vitalsFor(db, patient.id).findLast(v => ms(v.at) < next)?.o2;
    o2.checked = carried;
  }
  const urine = can(actor.role, 'fluids') ? numberInput('icu-urine') : null;
  if (urine) fields.append(field('Urine (mL)', 'icu-urine', urine));
  nodes.push(fields);
  if (o2) nodes.push(el('label', { cls: 'check', attrs: { for: 'icu-o2' } }, o2, 'On oxygen'));
  return entryForm('Hourly observations', 'Save observations', nodes, act, () => {
    const vitals = {};
    for (const [f, i] of Object.entries(inputs)) if (!isBlank(i)) vitals[f] = Number(i.value);
    // A carried-over tick on its own is not an observation: it must not block a urine-only entry.
    if (o2 && (Object.keys(vitals).length || o2.checked !== carried)) vitals.o2 = o2.checked;
    const urineMl = urine && !isBlank(urine) ? Number(urine.value) : undefined;
    recordHourlyObs(db, actor, patient.id, { hour: hourStart, vitals, urineMl });
  });
}

function fluidForm({ ctx, patient, hourStart, act }) {
  const dir = select('icu-dir', [['in', 'In'], ['out', 'Out']]);
  const category = select('icu-category', []);
  const fill = () => category.replaceChildren(...FLUIDS[dir.value].map(c => el('option', { text: c, attrs: { value: c } })));
  dir.addEventListener('change', fill);
  fill();
  const ml = numberInput('icu-ml');
  return entryForm('Fluid', 'Add fluid', [field('In or out', 'icu-dir', dir), field('Category', 'icu-category', category), field('Amount (mL)', 'icu-ml', ml)], act,
    () => recordFluid(ctx.db, ctx.actor, patient.id, { dir: dir.value, category: category.value, ml: numberOf(ml), hour: hourStart }));
}

// The time of a ventilator or rate entry. A clock time is read within the viewed ICU day.
// Blank means now in the current hour, and the start of the hour in an earlier one.
function timeField(id, hourStart, data, now) {
  const isNow = now - hourStart < 3_600_000;
  const box = el('input', { attrs: { id, type: 'time' } });
  if (!isNow) box.value = hhmm(hourStart);
  const read = () => {
    if (!inputValue(box)) return isNow ? undefined : hourStart;
    const [h, m] = box.value.split(':').map(Number);
    const { start } = data;
    return new Date(start.getFullYear(), start.getMonth(), start.getDate() + (h < 7 ? 1 : 0), h, m);
  };
  return { node: field(isNow ? 'Time (blank = now)' : 'Time', id, box), read };
}

function ventForm({ ctx, patient, data, now, hourStart, act }) {
  const mode = select('icu-mode', VENT_MODES.map(m => [m, m]));
  const inputs = Object.fromEntries(VENT_INPUTS.map(([f]) => [f, numberInput(`icu-${f}`)]));
  const time = timeField('icu-vent-time', hourStart, data, now);
  const fields = el('div', { cls: 'field-grid' }, field('Mode', 'icu-mode', mode),
    ...VENT_INPUTS.map(([f, label]) => field(label, `icu-${f}`, inputs[f])), time.node);
  return entryForm('Ventilator settings', 'Save settings', [fields], act, () => {
    const { fio2, peep, vt, rate, ps } = inputs;
    recordVent(ctx.db, ctx.actor, patient.id, {
      mode: mode.value, fio2: numberOf(fio2), peep: numberOf(peep), vt: numberOf(vt), rate: numberOf(rate),
      ps: isBlank(ps) ? null : Number(ps.value), at: time.read(),
    });
  });
}

function rateForm({ ctx, data, now, hourStart, running, act }) {
  const order = select('icu-infusion', running.map(i => [i.orderId, i.label]));
  const rate = numberInput('icu-new-rate');
  const time = timeField('icu-rate-time', hourStart, data, now);
  return entryForm('Rate change', 'Change rate', [field('Infusion', 'icu-infusion', order), field('New rate (mL/h, 0 pauses)', 'icu-new-rate', rate), time.node], act,
    () => recordRate(ctx.db, ctx.actor, order.value, numberOf(rate), time.read()));
}

// Fluid, ventilator and rate entries of the hour, voided ones struck through.
function entryList({ ctx, data, hourStart, editable, act }) {
  const { db, actor } = ctx;
  const from = hourStart.getTime();
  const to = ms(data.hours[data.hours.indexOf(hourStart) + 1] ?? data.end);
  const within = t => ms(t) >= from && ms(t) < to;
  const entries = [
    ...data.entries.fluid.filter(f => within(f.hour)).map(f => ({ kind: 'fluid', permission: 'fluids', entry: f,
      text: `${f.dir === 'in' ? 'In' : 'Out'} · ${f.category} ${f.ml} mL` })),
    ...data.entries.vent.filter(v => within(v.at)).map(v => ({ kind: 'ventilator', permission: 'ventilator', entry: v,
      text: `${hhmm(v.at)} · Ventilator ${ventText(v)}` })),
    ...data.entries.rate.filter(r => within(r.at)).map(r => ({ kind: 'rate', permission: 'titrate', entry: r,
      text: `${hhmm(r.at)} · ${getOrder(db, r.orderId).details.drug} ${r.rate} mL/h${r.initial ? ' (starting rate)' : ''}` })),
  ];
  const out = [el('h3', { text: 'Entries this hour' })];
  if (!entries.length) out.push(el('p', { cls: 'muted', text: 'No fluid, ventilator or rate entries.' }));
  for (const { kind, permission, entry, text } of entries) {
    const line = `${text} · ${entry.by.name}`;
    if (entry.voidedAt) {
      out.push(el('div', { cls: 'icu-entry' }, el('s', { text: line }),
        el('span', { cls: 'muted', text: ` Entered in error by ${entry.voidedBy.name} at ${hhmm(entry.voidedAt)}` })));
      continue;
    }
    const row = el('div', { cls: 'icu-entry' }, el('span', { text: line }));
    // The starting rate cannot be voided; a new rate is recorded instead.
    if (editable && !entry.initial && can(actor.role, permission)) {
      const btn = el('button', { cls: 'btn small', text: 'Entered in error', attrs: { type: 'button' } });
      btn.addEventListener('click', () => {
        if (window.confirm(`Mark this entry entered in error?\n${line}`)) act(row, () => voidEntry(db, actor, kind, entry.id));
      });
      row.append(' ', btn);
    }
    out.push(row);
  }
  return out;
}
