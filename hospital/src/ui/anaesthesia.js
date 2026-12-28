// The Anaesthesia block of a theatre case: the pre-op assessment, induction, the intra-operative chart, the end of
// anaesthetic and addenda, and the page that prints them. Anaesthetists write it; everyone else reads it. The domain
// enforces every rule.
import { el, runAction, mayRedraw, inputValue, fmtDate, fmtDateTime, fmtShortTime, hhmm } from './dom.js';
import { button, actionForm } from './procedures.js';
import { opener } from './supplies.js';
import { lineChart } from './svgchart.js';
import { can } from '../roles.js';
import { ANAESTHESIA_RISKS, THEATRES } from '../data/theatre.js';
import { operationName } from '../domain/theatre.js';
import {
  ASA_GRADES, MALLAMPATI, MOUTH_OPENING, NECK_MOVEMENT, DENTITION, CONDITIONS, AIRWAY_PLANS, AIRWAY_DEVICES,
  SIZED_DEVICES, TUBE_DEVICES, IN_PLACE_DEVICES, LARYNGOSCOPY_GRADES, REGIONAL_TYPES, REGIONAL_SITES, NEEDLE_TYPES,
  REGIONAL_SIDES, DRUGS, DOSE_UNITS, ROUTES, FLUIDS, VENT_MODES, EVENTS, END_AIRWAY, END_STATE, RECOVERY_INSTRUCTIONS,
} from '../data/anaesthesia.js';
import {
  anaestheticFor, saveAssessment, recordInduction, addEntry, strikeEntry, canStrike, chartOf, endAnaesthetic,
  addAnaestheticAddendum, anaestheticFlags,
} from '../domain/anaesthesia.js';
import { listStaff, findStaff } from '../domain/staff.js';

const KINDS = {
  vitals: 'Vitals', drug: 'Drug', fluid: 'Fluid or blood', losses: 'Losses', vent: 'Ventilator', event: 'Event',
};
const VITAL_BOXES = [
  ['hr', 'Heart rate'], ['sbp', 'Systolic'], ['dbp', 'Diastolic'], ['spo2', 'SpO₂ (%)'],
  ['etco2', 'End-tidal CO₂ (kPa)'], ['temp', 'Temperature (°C)'],
];
const GRAPHS = [
  ['hr', 'Heart rate'], ['sbp', 'Systolic blood pressure'], ['dbp', 'Diastolic blood pressure'], ['spo2', 'SpO₂'],
  ['etco2', 'End-tidal CO₂'],
];
// The block lists this many of the latest entries until Show all is pressed.
const SHOWN_ENTRIES = 10;
const TIME_HINT = 'Leave as is to record the time you save';
const TOTALS = [
  ['crystalloid', 'Crystalloid'], ['colloid', 'Colloid'], ['blood', 'Blood products'], ['bloodLoss', 'Blood loss'],
  ['urine', 'Urine'],
];

const option = ([value, text]) => el('option', { text, attrs: { value } });
const selectOf = (list, value) => {
  const select = el('select', {}, ...list.map(option));
  if (value !== undefined && value !== null) select.value = value;
  return select;
};
const plain = values => values.map(v => [String(v), String(v)]);
const blankThen = values => [['', '—'], ...values];
const input = (type, attrs = {}) => el('input', { attrs: { type, ...attrs } });
const numberBox = value => {
  const box = input('number', { step: 'any', inputmode: 'decimal' });
  if (value !== undefined && value !== null) box.value = value;
  return box;
};
// A blank box is missing, not zero.
const numberOf = box => (inputValue(box) === '' ? null : Number(box.value));
const textarea = (value = '') => {
  const box = el('textarea', { attrs: { rows: '3' } });
  box.value = value;
  return box;
};
const checkbox = checked => {
  const box = input('checkbox');
  box.checked = !!checked;
  return box;
};
const check = (text, box) => el('label', { cls: 'check' }, box, text);
const choices = (legend, names, chosen = []) => {
  const boxes = names.map(name => ({ name, box: checkbox(chosen.includes(name)) }));
  const set = el('fieldset', { cls: 'checklist' }, el('legend', { text: legend }), ...boxes.map(x => check(x.name, x.box)));
  return { set, chosen: () => boxes.filter(x => x.box.checked).map(x => x.name) };
};
// The box for the time something happened, showing now. `value()` is what was typed into it, or undefined if it
// was left alone: the card may have been drawn long before it is saved. `row(row)` is its form row, with a hint
// saying so.
const timeBox = now => {
  const box = input('datetime-local');
  box.value = `${fmtDate(now)}T${hhmm(now)}`;
  let edited = false;
  box.addEventListener('input', () => { edited = true; });
  return {
    box,
    value: () => {
      const typed = inputValue(box); // refuses a half-typed time, edited or not
      return edited ? typed : undefined;
    },
    row: row => {
      const made = row('Time', box);
      const id = `${box.id}-hint`;
      box.setAttribute('aria-describedby', id);
      made.append(el('p', { cls: 'muted hint', text: TIME_HINT, attrs: { id } }));
      return made;
    },
  };
};

const fact = (label, text) => el('p', { cls: 'note-text' }, el('strong', { text: `${label}: ` }), String(text));
const muted = text => el('p', { cls: 'muted', text });
const byline = (what, x) => muted(`${what} by ${x.by.name}, ${fmtDateTime(x.at)}`);
const listed = values => (values.length ? values.join(', ') : 'None');
const given = (value, unit = '') => (value === null ? '—' : `${value}${unit}`);
const section = (key, title, ...kids) => el('div', { attrs: { 'data-section': key } }, el('h5', { text: title }), ...kids);

// A form marked once typed into, so that a redraw asks first; closing it (`options.close`) clears the mark. Its
// title comes under the block's section headings.
function openForm(ctx, options) {
  const close = options.close && (() => {
    delete made.form.dataset.dirty;
    options.close();
  });
  const made = actionForm(ctx, { ...options, close, heading: 'h6' });
  made.form.addEventListener('input', () => { made.form.dataset.dirty = ''; });
  return made;
}

// ---- assessment ----

function assessmentView(patient, c, assessment) {
  const fasting = c.preop.lastFood
    ? `Last food ${fmtDateTime(c.preop.lastFood)} · last clear fluid ${fmtDateTime(c.preop.lastFluid)}` : 'Not recorded';
  const patientFacts = [
    fact('Allergies', patient.allergies.length ? patient.allergies.join(', ') : 'No known allergies'),
    fact('Fasting', fasting),
    fact('Planned anaesthesia', c.anaesthesiaType),
  ];
  if (!assessment) return [muted('Not assessed yet.'), ...patientFacts];
  const a = assessment;
  const complete = a.status === 'complete';
  const bmi = a.weight !== null && a.height !== null ? (a.weight / (a.height / 100) ** 2).toFixed(1) : null;
  return [
    el('p', {}, el('span', { cls: `chip ${complete ? 'state-done' : 'pending'}`, text: complete ? 'Complete' : 'In progress' })),
    fact('ASA grade', `${given(a.asa)}${a.emergency ? ' E (emergency)' : ''}`),
    fact('Mallampati', given(a.mallampati)),
    fact('Mouth opening', given(a.mouthOpening)),
    fact('Neck movement', given(a.neckMovement)),
    fact('Dentition', given(a.dentition)),
    fact('Weight', given(a.weight, ' kg')),
    fact('Height', given(a.height, ' cm')),
    bmi && fact('BMI', bmi),
    ...patientFacts,
    fact('Conditions', listed(a.conditions)),
    fact('Conditions note', a.conditionsNote || '—'),
    fact('Airway plan', listed(a.airwayPlan)),
    fact('Risks discussed', listed(a.risksDiscussed)),
    byline('Saved', a),
  ].filter(Boolean);
}

// Editing a Complete assessment, Enter completes it again; Save would make it In progress.
function assessmentForm(ctx, c, assessment, close) {
  const a = assessment ?? {};
  const asa = selectOf(blankThen(plain(ASA_GRADES)), a.asa);
  const emergency = checkbox(assessment ? a.emergency : c.urgency === 'Emergency');
  const mallampati = selectOf(blankThen(plain(MALLAMPATI)), a.mallampati);
  const mouthOpening = selectOf(blankThen(plain(MOUTH_OPENING)), a.mouthOpening);
  const neckMovement = selectOf(blankThen(plain(NECK_MOVEMENT)), a.neckMovement);
  const dentition = selectOf(blankThen(plain(DENTITION)), a.dentition);
  const weight = numberBox(a.weight);
  const height = numberBox(a.height);
  const conditions = choices('Conditions', CONDITIONS, a.conditions);
  const conditionsNote = textarea(a.conditionsNote);
  const airwayPlan = choices('Airway plan', AIRWAY_PLANS, a.airwayPlan);
  const risks = choices('Risks discussed', ANAESTHESIA_RISKS[c.anaesthesiaType], a.risksDiscussed);
  const save = complete => saveAssessment(ctx.db, ctx.actor, c.id, {
    asa: asa.value,
    emergency: emergency.checked,
    mallampati: mallampati.value,
    mouthOpening: mouthOpening.value,
    neckMovement: neckMovement.value,
    dentition: dentition.value,
    weight: numberOf(weight),
    height: numberOf(height),
    conditions: conditions.chosen(),
    conditionsNote: conditionsNote.value,
    airwayPlan: airwayPlan.chosen(),
    risksDiscussed: risks.chosen(),
  }, { complete });
  const complete = assessment?.status === 'complete';
  const { form, row, actions } = openForm(ctx, {
    title: 'Anaesthetic assessment', submit: complete ? 'Complete' : 'Save', close, save: () => save(complete),
  });
  actions.append(button(complete ? 'Save' : 'Complete', () => {
    if (!mayRedraw(form)) return;
    runAction(ctx, form, () => save(!complete));
    form.querySelector(':scope > p.alert')?.scrollIntoView({ block: 'nearest' });
  }));
  form.append(row('ASA grade', asa), check('Emergency (E)', emergency), row('Mallampati', mallampati),
    row('Mouth opening', mouthOpening), row('Neck movement', neckMovement), row('Dentition', dentition),
    row('Weight (kg)', weight), row('Height (cm)', height), conditions.set, row('Conditions note', conditionsNote),
    airwayPlan.set, risks.set, actions);
  return form;
}

// ---- induction ----

function inductionView(induction) {
  if (!induction) return [muted('Not recorded.')];
  const { at, airway, regional } = induction;
  return [
    fact('Time', fmtDateTime(at)),
    fact('Airway device', airway.device),
    airway.size !== null && fact('Size', airway.size),
    airway.inPlace && el('p', { text: 'Airway already in place' }),
    airway.grade !== null && fact('Laryngoscopy grade', airway.grade),
    airway.attempts !== null && fact('Attempts', airway.attempts),
    regional && fact('Regional',
      `${regional.site} · ${regional.gauge} G ${regional.needleType} needle · side: ${regional.side}`),
    byline('Recorded', induction),
  ].filter(Boolean);
}

function inductionForm(ctx, c) {
  const at = timeBox(ctx.db.now());
  const device = selectOf(blankThen(plain(AIRWAY_DEVICES)));
  const size = numberBox();
  const inPlace = checkbox();
  const grade = selectOf(blankThen(plain(LARYNGOSCOPY_GRADES)));
  const attempts = numberBox();
  const regional = REGIONAL_TYPES.includes(c.anaesthesiaType) && {
    site: selectOf(blankThen(plain(REGIONAL_SITES[c.anaesthesiaType]))),
    gauge: numberBox(),
    needleType: selectOf(blankThen(plain(NEEDLE_TYPES))),
    side: selectOf(plain(REGIONAL_SIDES), c.side === 'Bilateral' ? 'Both' : c.side || 'Not applicable'),
  };
  const { form, row, actions } = openForm(ctx, {
    title: 'Induction', submit: 'Record induction',
    save: () => recordInduction(ctx.db, ctx.actor, c.id, {
      at: at.value() ?? ctx.db.now().toISOString(),
      airway: {
        device: device.value, size: numberOf(size), grade: grade.value, attempts: numberOf(attempts),
        inPlace: inPlace.checked,
      },
      regional: regional ? {
        site: regional.site.value, gauge: numberOf(regional.gauge), needleType: regional.needleType.value,
        side: regional.side.value,
      } : null,
    }),
  });
  const sizeRow = row('Size', size);
  const inPlaceRow = check('Airway already in place', inPlace);
  const gradeRow = row('Laryngoscopy grade', grade);
  const attemptsRow = row('Attempts', attempts);
  const sync = () => {
    sizeRow.hidden = !SIZED_DEVICES.includes(device.value);
    inPlaceRow.hidden = !IN_PLACE_DEVICES.includes(device.value);
    gradeRow.hidden = attemptsRow.hidden = !TUBE_DEVICES.includes(device.value) || inPlace.checked;
  };
  device.addEventListener('change', sync);
  inPlace.addEventListener('change', sync);
  sync();
  form.append(at.row(row), row('Airway device', device), sizeRow, inPlaceRow, gradeRow, attemptsRow);
  if (regional) {
    form.append(row('Site', regional.site), row('Needle gauge', regional.gauge), row('Needle type', regional.needleType),
      row('Side', regional.side));
  }
  form.append(actions);
  return form;
}

// ---- intra-operative chart ----

function details({ kind, values: v }) {
  const parts = list => list.filter(Boolean).join(' · ');
  const part = (value, before, after = '') => value !== null && `${before}${value}${after}`;
  switch (kind) {
    case 'vitals': {
      const bp = v.sbp !== null && v.dbp !== null ? `BP ${v.sbp}/${v.dbp}`
        : part(v.sbp, 'SBP ') || part(v.dbp, 'DBP ');
      return parts([part(v.hr, 'HR '), bp, part(v.spo2, 'SpO₂ ', ' %'), part(v.etco2, 'EtCO₂ ', ' kPa'),
        part(v.temp, 'Temp ', ' °C')]);
    }
    case 'drug': return `${v.drug} ${v.dose} ${v.unit} ${v.route}`;
    case 'fluid': return `${v.fluid} ${v.volume} mL`;
    case 'losses': return parts([part(v.bloodLoss, 'Blood loss ', ' mL'), part(v.urine, 'Urine ', ' mL')]);
    case 'vent': return parts([v.mode, part(v.fio2, 'FiO₂ ', ' %'), part(v.vt, 'VT ', ' mL'), part(v.rate, 'Rate '),
      part(v.peep, 'PEEP ')]);
    default: return v.note ? `${v.event} — ${v.note}` : v.event;
  }
}

// The fields of one kind of entry: the rows to show, and what they hold.
function kindFields(kind, row) {
  if (kind === 'vitals') {
    const boxes = VITAL_BOXES.map(([key, label]) => [key, label, numberBox()]);
    return {
      rows: boxes.map(([, label, box]) => row(label, box)),
      read: () => Object.fromEntries(boxes.map(([key, , box]) => [key, numberOf(box)])),
    };
  }
  if (kind === 'drug') {
    const drug = selectOf(blankThen(plain(DRUGS.map(d => d.name))));
    const dose = numberBox();
    const unit = selectOf(blankThen(plain(DOSE_UNITS)));
    const route = selectOf(blankThen(plain(ROUTES)));
    const override = checkbox();
    drug.addEventListener('change', () => {
      const known = DRUGS.find(d => d.name === drug.value);
      unit.value = known?.unit ?? '';
      route.value = known?.route ?? '';
      override.checked = false;
    });
    return {
      rows: [row('Drug', drug), row('Dose', dose), row('Unit', unit), row('Route', route),
        check('Given despite allergy', override)],
      read: () => ({
        drug: drug.value, dose: numberOf(dose), unit: unit.value, route: route.value, allergyOverride: override.checked,
      }),
    };
  }
  if (kind === 'fluid') {
    const fluid = selectOf(blankThen(plain(FLUIDS.map(f => f.name))));
    const volume = numberBox();
    return {
      rows: [row('Fluid', fluid), row('Volume (mL)', volume)],
      read: () => ({ fluid: fluid.value, volume: numberOf(volume) }),
    };
  }
  if (kind === 'losses') {
    const bloodLoss = numberBox();
    const urine = numberBox();
    return {
      rows: [row('Blood loss (mL)', bloodLoss), row('Urine (mL)', urine)],
      read: () => ({ bloodLoss: numberOf(bloodLoss), urine: numberOf(urine) }),
    };
  }
  if (kind === 'vent') {
    const mode = selectOf(blankThen(plain(VENT_MODES)));
    const boxes = [['fio2', 'FiO₂ (%)'], ['vt', 'Tidal volume (mL)'], ['rate', 'Rate'], ['peep', 'PEEP']]
      .map(([key, label]) => [key, label, numberBox()]);
    return {
      rows: [row('Mode', mode), ...boxes.map(([, label, box]) => row(label, box))],
      read: () => ({ mode: mode.value, ...Object.fromEntries(boxes.map(([key, , box]) => [key, numberOf(box)])) }),
    };
  }
  const event = selectOf(blankThen(plain(EVENTS)));
  const note = textarea();
  return { rows: [row('Event', event), row('Note', note)], read: () => ({ event: event.value, note: note.value }) };
}

function entryForm(ctx, c) {
  const kind = selectOf(Object.entries(KINDS));
  const at = timeBox(ctx.db.now());
  let fields;
  const { form, row, actions } = openForm(ctx, {
    title: 'Add chart entry', submit: 'Add entry',
    save: () => addEntry(ctx.db, ctx.actor, c.id, kind.value, { at: at.value(), ...fields[kind.value].read() }),
  });
  fields = Object.fromEntries(Object.keys(KINDS).map(k => [k, kindFields(k, row)]));
  const groups = Object.entries(fields).map(([k, f]) => [k, el('div', { cls: 'form-row' }, ...f.rows)]);
  const sync = () => { for (const [k, group] of groups) group.hidden = k !== kind.value; };
  kind.addEventListener('change', sync);
  sync();
  form.append(row('Kind', kind), at.row(row), ...groups.map(([, group]) => group), actions);
  return form;
}

// One line per entry: time · kind · details · by. With `all` false only the latest few are shown, with a button to
// show the rest.
function entryList(ctx, block, c, entries, may, all) {
  const { db, actor } = ctx;
  const items = entries.map(e => {
    const strike = may && canStrike(e, actor, db.now()) && button('Strike out', () => {
      if (!mayRedraw()) return;
      runAction(ctx, block, () => strikeEntry(db, actor, c.id, e.id));
      block.querySelector(':scope > p.alert')?.scrollIntoView({ block: 'nearest' });
    }, `Strike out ${KINDS[e.kind].toLowerCase()} ${fmtDateTime(e.at)} ${details(e)}`);
    const line = [fmtShortTime(e.at, entries[0].at), KINDS[e.kind], details(e), e.by.name].join(' · ');
    return el('li', { cls: e.struck ? 'line-through' : '' },
      el('span', { cls: 'entry-text', text: line }),
      e.values.allergy ? el('span', { cls: 'chip allergy', text: `Allergy: ${e.values.allergy} — given despite allergy` }) : null,
      e.struck ? el('span', { cls: 'chip review', text: 'Entered in error' }) : null,
      strike);
  });
  const list = el('ol', { cls: 'entry-list' }, ...items);
  const hidden = all ? 0 : Math.max(0, items.length - SHOWN_ENTRIES);
  if (!hidden) return [list];
  items.slice(0, hidden).forEach(item => { item.hidden = true; });
  const more = button(`Show all ${items.length} entries`, () => {
    items.forEach(item => { item.hidden = false; });
    more.remove();
  });
  return [more, list];
}

// `open` shows the graphs and totals unfolded; `all` lists every entry.
function chartView(ctx, block, c, record, may, { open, all }) {
  const { entries, series, totals } = chartOf(record);
  const graphs = GRAPHS.some(([key]) => series[key].length) && el('div', { cls: 'charts' },
    ...GRAPHS.map(([key, label]) => {
      const points = series[key].map(p => ({ t: new Date(p.at), v: p.value }));
      // With under two points the graph says only "Not enough data", so name it.
      return el('div', {}, points.length < 2 ? muted(label) : null, lineChart(points, { label }));
    }));
  return [
    el('details', { attrs: open ? { open: '' } : {} }, el('summary', { text: 'Chart' }), graphs,
      el('p', { text: TOTALS.map(([key, label]) => `${label} ${totals[key]} mL`).join(' · ') })),
    ...(entries.length ? entryList(ctx, block, c, entries, may, all) : [muted('No entries.')]),
  ];
}

// ---- end of anaesthetic and addenda ----

function endView(db, end) {
  if (!end) return [muted('Not ended.')];
  return [
    fact('Time', fmtDateTime(end.at)),
    fact('Airway at the end', end.airway),
    fact('Patient state', end.state),
    fact('Handed over to', findStaff(db, end.handedTo)?.name ?? '—'),
    fact('Recovery instructions', listed(end.instructions)),
    fact('Instructions note', end.instructionsNote || '—'),
    fact('Handover note', end.handoverNote || '—'),
    byline('Signed', end),
  ];
}

function endForm(ctx, c, close) {
  const at = timeBox(ctx.db.now());
  const airway = selectOf(blankThen(plain(END_AIRWAY)));
  const state = selectOf(blankThen(plain(END_STATE)));
  const nurses = listStaff(ctx.db).filter(s => s.role === 'theatre_nurse').map(s => [s.id, s.name]);
  const handedTo = selectOf(blankThen(nurses));
  const instructions = choices('Recovery instructions', RECOVERY_INSTRUCTIONS);
  const instructionsNote = textarea();
  const handoverNote = textarea();
  const { form, row, actions } = openForm(ctx, {
    title: 'End of anaesthetic', submit: 'Sign end of anaesthetic', close,
    save: () => endAnaesthetic(ctx.db, ctx.actor, c.id, {
      at: at.value() ?? ctx.db.now().toISOString(), airway: airway.value, state: state.value, handedTo: handedTo.value,
      instructions: instructions.chosen(), instructionsNote: instructionsNote.value, handoverNote: handoverNote.value,
    }),
  });
  form.append(at.row(row), row('Airway at the end', airway), row('Patient state', state), row('Handed over to', handedTo),
    instructions.set, row('Instructions note', instructionsNote), row('Handover note', handoverNote), actions);
  return form;
}

function addendumForm(ctx, c, close) {
  const box = textarea();
  const { form, row, actions } = openForm(ctx, {
    title: 'Add anaesthetic addendum', submit: 'Add addendum', close,
    save: () => addAnaestheticAddendum(ctx.db, ctx.actor, c.id, box.value),
  });
  form.append(row('Addendum', box), actions);
  return form;
}

const addendumViews = addenda => addenda.map(a => el('div', { cls: 'addendum' },
  el('p', { cls: 'byline muted', text: `Addendum · ${a.by.name}, ${fmtDateTime(a.at)}` }),
  el('p', { cls: 'note-text', text: a.text })));

// ---- the block ----

function flagChips(flags) {
  const chips = [
    flags.assessmentIncomplete && ['review', 'Anaesthetic assessment not complete'],
    flags.recordOpen && ['overdue', 'Anaesthetic record open'], // as on the Theatres list
    flags.vitalsGap && ['overdue', 'No vitals for over 5 minutes'],
  ].filter(Boolean);
  return chips.length
    ? el('div', { cls: 'chips' }, ...chips.map(([cls, text]) => el('span', { cls: `chip ${cls}`, text }))) : null;
}

// The Anaesthesia block of case `c`; `open` is false once nothing more can be written to the case.
export function anaesthesiaBlock(ctx, patient, c, open) {
  const { db, actor } = ctx;
  const record = anaestheticFor(db, c.id);
  const local = c.anaesthesiaType === 'Local';
  const block = el('div', { cls: 'case-block anaesthesia', attrs: { 'data-block': 'anaesthesia' } },
    el('h4', { text: 'Anaesthesia' }));
  if (local && !record) {
    block.append(muted('No anaesthetic record for local anaesthesia'));
    return block;
  }
  // A cancelled case or a discharged patient: nothing was recorded, and nothing can be.
  if (!record && !open) {
    block.append(muted('No anaesthetic record'));
    return block;
  }
  const may = open && !local && can(actor.role, 'anaesthesiaRecord');
  const { assessment = null, induction = null, entries = [], end = null, addenda = [] } = record ?? {};
  const signedIn = !!c.who.signIn.completeAt;
  const flags = flagChips(anaestheticFlags(db, c, db.now()));
  if (flags) block.append(flags);

  // Once induction is recorded a Complete assessment is locked. The form is open until there is an assessment.
  const assessable = may && !end && !(induction && assessment?.status === 'complete');
  const assessForm = close => assessmentForm(ctx, c, assessment, close);
  block.append(section('assessment', 'Pre-op assessment', ...assessmentView(patient, c, assessment),
    ...(!assessable ? [] : assessment ? opener('Edit assessment', assessForm) : [assessForm()])));

  block.append(section('induction', 'Induction and airway', ...inductionView(induction),
    ...(may && signedIn && !induction && !end ? [inductionForm(ctx, c)] : [])));

  if (signedIn || entries.length) {
    block.append(section('chart', 'Intra-operative chart', ...chartView(ctx, block, c, record, may, { open: !end, all: false }),
      ...(may && signedIn && !end ? [entryForm(ctx, c)] : [])));
  }

  block.append(section('end', 'End of anaesthetic', ...endView(db, end),
    ...(may && induction && !end ? opener('End anaesthetic', close => endForm(ctx, c, close)) : [])));

  if (record) {
    if (addenda.length || may) {
      block.append(section('addenda', 'Addenda',
        ...addendumViews(addenda),
        ...(may ? opener('Add addendum', close => addendumForm(ctx, c, close)) : [])));
    }
    block.append(el('p', {}, el('a', { text: 'Print anaesthetic record', attrs: { href: `#/anaesthetic/${c.id}` } })));
  }
  return block;
}

// ---- the printable record ----

export function anaestheticPrintView(ctx, root, caseId) {
  const { db } = ctx;
  const c = db.state.cases.find(x => x.id === caseId);
  const record = c && anaestheticFor(db, c.id);
  if (!record) {
    root.append(el('h1', { text: 'Record not found' }), el('a', { text: 'Back to start', attrs: { href: '#/' } }));
    return;
  }
  const patient = db.state.patients.find(p => p.id === c.patientId);
  const { assessment, induction, end, addenda } = record;
  const card = (...kids) => el('div', { cls: 'card' }, ...kids);
  root.append(el('article', { cls: 'anaesthetic-print anaesthesia' },
    el('div', { cls: 'toolbar screen-only' },
      el('button', { cls: 'btn small', text: 'Print', attrs: { type: 'button' }, on: { click: () => window.print() } }),
      el('a', { text: 'Back to chart', attrs: { href: `#/patient/${encodeURIComponent(patient.id)}/surgery` } })),
    el('h1', { text: 'Anaesthetic record' }),
    card(fact('Patient', patient.name), fact('MRN', patient.mrn),
      fact('Date of birth', patient.dob || 'Not recorded'), fact('Sex', patient.sex),
      fact('Operation', `${operationName(c)}${c.side ? ` — ${c.side}` : ''}`),
      fact('Theatre', THEATRES.find(t => t.id === c.theatreId)?.name ?? c.theatreId), fact('Date', c.date),
      fact('Booked anaesthetist', findStaff(db, c.anaesthetistId)?.name ?? 'Not assigned')),
    card(section('assessment', 'Pre-op assessment', ...assessmentView(patient, c, assessment))),
    card(section('induction', 'Induction and airway', ...inductionView(induction))),
    card(section('chart', 'Intra-operative chart', ...chartView(ctx, null, c, record, false, { open: true, all: true }))),
    card(section('end', 'End of anaesthetic', ...endView(db, end))),
    card(section('addenda', 'Addenda', ...(addenda.length ? addendumViews(addenda) : [muted('None.')])))));
}
