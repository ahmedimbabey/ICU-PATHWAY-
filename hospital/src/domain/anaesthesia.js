// The anaesthesia record, one per theatre case: the pre-op assessment, induction, the intra-operative chart, the end
// of anaesthetic and addenda. Drugs and fluids on it are not medicine orders or doses. Only anaesthetists write it.
import { assertCan } from '../roles.js';
import { ANAESTHESIA_RISKS } from '../data/theatre.js';
import {
  ASA_GRADES, MALLAMPATI, MOUTH_OPENING, NECK_MOVEMENT, DENTITION, CONDITIONS, AIRWAY_PLANS, NOT_APPLICABLE,
  AIRWAY_DEVICES, SIZED_DEVICES, TUBE_DEVICES, IN_PLACE_DEVICES, LARYNGOSCOPY_GRADES, REGIONAL_TYPES, REGIONAL_SITES,
  NEEDLE_TYPES, REGIONAL_SIDES, RANGES, TEXT_LIMITS, DRUGS, DOSE_UNITS, ROUTES, FLUIDS, VENT_MODES, EVENTS, END_AIRWAY,
  END_STATE, RECOVERY_INSTRUCTIONS, VITALS_GAP_MINUTES,
} from '../data/anaesthesia.js';
import { openCase } from './theatre.js';
import { getPatient } from './patients.js';
import { findStaff } from './staff.js';
import { allergyMatch } from './pharmacy.js';
import { loggedBy, assertReversible, canReverse } from './reversal.js';

const LOCKED = 'Assessment is locked — add an addendum';
const INCOMPLETE = 'Complete needs ASA, Mallampati, mouth opening, neck movement, dentition, weight and airway plan';

const recordOf = (st, caseId) => st.anaesthetics.find(r => r.caseId === caseId);
const blank = value => value === undefined || value === null || (typeof value === 'string' && !value.trim());

// The case whose anaesthetic `actor` may write now.
export function writableRecord(db, actor, caseId) {
  assertCan(actor, 'anaesthesiaRecord');
  const c = openCase(db, caseId);
  if (c.anaesthesiaType === 'Local') throw new Error('No anaesthetic record for local anaesthesia');
  return c;
}

// `value` as an ISO time to the minute: from the minute WHO sign in was completed up to now.
export function minuteTime(db, c, value) {
  const { completeAt } = c.who.signIn;
  if (!completeAt) throw new Error('Complete WHO sign in first');
  const toMinute = t => Math.floor(t / 60_000) * 60_000;
  const time = toMinute(Date.parse(value));
  if (Number.isNaN(time)) throw new Error('Enter the time');
  if (time > db.now().getTime()) throw new Error('Times cannot be in the future');
  if (time < toMinute(Date.parse(completeAt))) throw new Error('Time cannot be before WHO sign in');
  return new Date(time).toISOString();
}

// The case's record in the commit's draft, created by the first write.
function draftRecord(db, st, c) {
  let record = recordOf(st, c.id);
  if (!record) {
    record = {
      id: db.id('an'), caseId: c.id, patientId: c.patientId, assessment: null, induction: null, entries: [], end: null,
      addenda: [],
    };
    st.anaesthetics.push(record);
  }
  return record;
}

export function anaestheticFor(db, caseId) {
  return structuredClone(recordOf(db.state, caseId) ?? null);
}

// ---- checks ----

// The entry of `list` that `value` names; a form gives numbers as text.
function oneOf(value, list, message) {
  const found = list.find(item => item === value || (typeof value === 'string' && String(item) === value));
  if (found === undefined) throw new Error(message);
  return found;
}

const optionalOneOf = (value, list, message) => blank(value) ? null : oneOf(value, list, message);

function someOf(value, list, message) {
  if (blank(value)) return [];
  if (!Array.isArray(value)) throw new Error(message);
  return [...new Set(value.map(v => oneOf(v, list, message)))];
}

// A number within RANGES[key] that is a whole multiple of `step`, stored rounded to the step (0.1 + 0.2 is 0.3).
function number(value, key, step, label) {
  const [low, high] = RANGES[key];
  const n = typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN;
  const steps = n / step;
  if (!(n >= low && n <= high) || Math.abs(steps - Math.round(steps)) > 1e-9) {
    const unit = step === 1 ? ', whole numbers' : ` in steps of ${step}`;
    throw new Error(`${label} must be ${low} to ${high}${unit}`);
  }
  const decimals = String(step).split('.')[1]?.length ?? 0;
  return Number((Math.round(steps) * step).toFixed(decimals));
}

const optionalNumber = (value, key, step, label) => blank(value) ? null : number(value, key, step, label);

function limitedText(value, key, label) {
  const trimmed = String(value ?? '').trim();
  if (trimmed.length > TEXT_LIMITS[key]) throw new Error(`${label} must be at most ${TEXT_LIMITS[key]} characters`);
  return trimmed;
}

// ---- assessment ----

function assessmentFields(c, input) {
  const emergency = input.emergency === undefined ? c.urgency === 'Emergency' : input.emergency;
  if (typeof emergency !== 'boolean') throw new Error('Say whether this is an emergency');
  const airwayPlan = someOf(input.airwayPlan, AIRWAY_PLANS, 'Unknown airway plan');
  if (airwayPlan.length > 1 && airwayPlan.includes(NOT_APPLICABLE)) {
    throw new Error('Not applicable cannot go with another airway plan');
  }
  return {
    asa: optionalOneOf(input.asa, ASA_GRADES, 'Unknown ASA grade'),
    emergency,
    mallampati: optionalOneOf(input.mallampati, MALLAMPATI, 'Unknown Mallampati class'),
    mouthOpening: optionalOneOf(input.mouthOpening, MOUTH_OPENING, 'Unknown mouth opening'),
    neckMovement: optionalOneOf(input.neckMovement, NECK_MOVEMENT, 'Unknown neck movement'),
    dentition: optionalOneOf(input.dentition, DENTITION, 'Unknown dentition'),
    weight: optionalNumber(input.weight, 'weight', 0.1, 'Weight'),
    height: optionalNumber(input.height, 'height', 0.1, 'Height'),
    conditions: someOf(input.conditions, CONDITIONS, 'Unknown condition'),
    conditionsNote: limitedText(input.conditionsNote, 'conditionsNote', 'Conditions note'),
    airwayPlan,
    risksDiscussed: someOf(input.risksDiscussed, ANAESTHESIA_RISKS[c.anaesthesiaType], 'Unknown risk for this anaesthesia type'),
  };
}

const isComplete = f => [f.asa, f.mallampati, f.mouthOpening, f.neckMovement, f.dentition, f.weight].every(v => v !== null)
  && f.airwayPlan.length > 0;

export function saveAssessment(db, actor, caseId, input, { complete = false } = {}) {
  const c = writableRecord(db, actor, caseId);
  const record = recordOf(db.state, caseId);
  if (record?.end || (record?.induction && record.assessment?.status === 'complete')) throw new Error(LOCKED);
  const fields = assessmentFields(c, input);
  if (complete && !isComplete(fields)) throw new Error(INCOMPLETE);
  const summary = `Anaesthetic assessment ${complete ? 'completed' : 'saved'}`;
  const action = complete ? 'anaesthetic-assessment-complete' : 'anaesthetic-assessment';
  db.commit(actor, action, c.patientId, summary, st => {
    draftRecord(db, st, c).assessment = {
      ...fields, status: complete ? 'complete' : 'in progress', at: db.now().toISOString(), by: loggedBy(actor),
    };
  });
  return anaestheticFor(db, caseId);
}

// ---- induction ----

function airwayFields(input) {
  const device = oneOf(input?.device, AIRWAY_DEVICES, 'Choose an airway device');
  const size = SIZED_DEVICES.includes(device) ? number(input.size, 'size', 0.5, 'Airway size') : null;
  const given = input.inPlace === undefined ? false : input.inPlace;
  if (typeof given !== 'boolean') throw new Error('Say whether the airway was already in place');
  const inPlace = IN_PLACE_DEVICES.includes(device) && given;
  const laryngoscopy = TUBE_DEVICES.includes(device) && !inPlace;
  return {
    device,
    size,
    grade: laryngoscopy ? oneOf(input.grade, LARYNGOSCOPY_GRADES, 'Choose the laryngoscopy grade') : null,
    attempts: laryngoscopy ? number(input.attempts, 'attempts', 1, 'Attempts') : null,
    inPlace,
  };
}

function regionalFields(type, input) {
  if (!REGIONAL_TYPES.includes(type)) return null;
  if (!input) throw new Error('Record the regional technique');
  return {
    site: oneOf(input.site, REGIONAL_SITES[type], 'Choose the site'),
    gauge: number(input.gauge, 'gauge', 1, 'Needle gauge'),
    needleType: oneOf(input.needleType, NEEDLE_TYPES, 'Choose the needle type'),
    side: oneOf(input.side, REGIONAL_SIDES, 'Choose the side'),
  };
}

// `at` is when the patient was induced, to the minute.
export function recordInduction(db, actor, caseId, input) {
  const c = writableRecord(db, actor, caseId);
  if (recordOf(db.state, caseId)?.induction) throw new Error('Induction is already recorded');
  const at = minuteTime(db, c, input.at);
  const airway = airwayFields(input.airway);
  const regional = regionalFields(c.anaesthesiaType, input.regional);
  db.commit(actor, 'anaesthetic-induction', c.patientId, 'Induction recorded', st => {
    draftRecord(db, st, c).induction = { at, airway, regional, by: loggedBy(actor) };
  });
  return anaestheticFor(db, caseId);
}

// ---- intra-operative chart ----

const VITALS = [
  ['hr', 1, 'Heart rate'], ['sbp', 1, 'Systolic'], ['dbp', 1, 'Diastolic'], ['spo2', 1, 'SpO₂'],
  ['etco2', 0.1, 'End-tidal CO₂'], ['temp', 0.1, 'Temperature'],
];

function vitalsValues(input) {
  const values = Object.fromEntries(VITALS.map(([key, step, label]) => [key, optionalNumber(input[key], key, step, label)]));
  if (Object.values(values).every(v => v === null)) throw new Error('Enter at least one value');
  if (values.sbp !== null && values.dbp !== null && values.dbp >= values.sbp) {
    throw new Error('Diastolic must be below systolic');
  }
  return values;
}

function drugValues(input, patient) {
  const known = DRUGS.find(d => d.name === input.drug);
  if (!known) throw new Error('Choose the drug');
  const dose = number(input.dose, 'dose', 0.01, 'Dose');
  if (dose === 0) throw new Error('Dose must be above 0');
  const unit = blank(input.unit) ? known.unit : oneOf(input.unit, DOSE_UNITS, 'Unknown unit');
  const route = blank(input.route) ? known.route : oneOf(input.route, ROUTES, 'Unknown route');
  const allergy = allergyMatch(known.name, patient.allergies);
  if (allergy && input.allergyOverride !== true) {
    throw new Error(`Allergy: ${allergy} — tick "Given despite allergy" to record it`);
  }
  return { drug: known.name, dose, unit, route, allergy };
}

const fluidValues = input => ({
  fluid: oneOf(input.fluid, FLUIDS.map(f => f.name), 'Choose the fluid'),
  volume: number(input.volume, 'volume', 1, 'Volume'),
});

function lossValues(input) {
  const bloodLoss = optionalNumber(input.bloodLoss, 'loss', 1, 'Blood loss');
  const urine = optionalNumber(input.urine, 'loss', 1, 'Urine');
  if (!bloodLoss && !urine) throw new Error('Enter blood loss or urine');
  return { bloodLoss, urine };
}

function ventValues(input) {
  const values = {
    mode: oneOf(input.mode, VENT_MODES, 'Choose the ventilator mode'),
    fio2: optionalNumber(input.fio2, 'fio2', 1, 'FiO₂'),
    vt: optionalNumber(input.vt, 'vt', 1, 'Tidal volume'),
    rate: optionalNumber(input.rate, 'rate', 1, 'Rate'),
    peep: optionalNumber(input.peep, 'peep', 1, 'PEEP'),
  };
  if (values.mode === 'Volume control' && (values.vt === null || values.rate === null)) {
    throw new Error('Volume control needs tidal volume and rate');
  }
  return values;
}

function eventValues(input) {
  const event = oneOf(input.event, EVENTS, 'Choose the event');
  const note = limitedText(input.note, 'eventNote', 'Note');
  if (event === 'Other' && !note) throw new Error('Describe the event');
  return { event, note };
}

const ENTRY_KINDS = {
  vitals: { check: vitalsValues, summary: 'vitals' },
  drug: { check: drugValues, summary: 'drug given' },
  fluid: { check: fluidValues, summary: 'fluid given' },
  losses: { check: lossValues, summary: 'losses' },
  vent: { check: ventValues, summary: 'ventilator settings' },
  event: { check: eventValues, summary: 'event' },
};

// `input.at` is the clinical time, now when left out; `addedAt` is when the entry was made.
export function addEntry(db, actor, caseId, kind, input) {
  const c = writableRecord(db, actor, caseId);
  if (!Object.hasOwn(ENTRY_KINDS, kind)) throw new Error('Unknown entry kind');
  if (recordOf(db.state, caseId)?.end) throw new Error('Anaesthetic has ended — add an addendum');
  const at = minuteTime(db, c, input.at === undefined ? db.now().toISOString() : input.at);
  const { check, summary } = ENTRY_KINDS[kind];
  const values = check(input, getPatient(db, c.patientId));
  let id;
  db.commit(actor, `anaesthetic-${kind}`, c.patientId, `Anaesthetic chart: ${summary}`, st => {
    id = db.id('ae');
    draftRecord(db, st, c).entries.push({
      id, kind, at, addedAt: db.now().toISOString(), by: loggedBy(actor), values, struck: null,
    });
  });
  return anaestheticFor(db, caseId).entries.find(e => e.id === id);
}

// An entry as reversal.js sees it.
const reversible = entry => ({ by: entry.by, reversed: entry.struck });

export const canStrike = (entry, actor, now) => canReverse(reversible(entry), entry.addedAt, actor, now);

// The entry stays on the chart, struck through.
export function strikeEntry(db, actor, caseId, entryId) {
  const c = writableRecord(db, actor, caseId);
  const entry = recordOf(db.state, caseId)?.entries.find(e => e.id === entryId);
  if (!entry) throw new Error('Unknown entry');
  assertReversible(reversible(entry), entry.addedAt, actor, db.now());
  db.commit(actor, 'anaesthetic-strike', c.patientId, 'Anaesthetic entry struck out', st => {
    recordOf(st, caseId).entries.find(e => e.id === entryId).struck = {
      at: db.now().toISOString(), by: loggedBy(actor), reason: 'Entered in error',
    };
  });
  return anaestheticFor(db, caseId);
}

// ISO times in one zone order as text.
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const liveEntries = (record, kind) => (record?.entries ?? []).filter(e => !e.struck && (!kind || e.kind === kind));
const latestAt = entries => entries.map(e => e.at).sort(byText).at(-1);

// The record as charted: every entry in time order, and the graph and totals without the struck ones.
export function chartOf(record) {
  const entries = structuredClone(record?.entries ?? [])
    .sort((a, b) => byText(a.at, b.at) || byText(a.addedAt, b.addedAt));
  const live = entries.filter(e => !e.struck);
  const series = Object.fromEntries(['hr', 'sbp', 'dbp', 'spo2', 'etco2'].map(key => [key,
    live.filter(e => e.kind === 'vitals' && e.values[key] !== null).map(e => ({ at: e.at, value: e.values[key] }))]));
  const totals = { crystalloid: 0, colloid: 0, blood: 0, bloodLoss: 0, urine: 0 };
  for (const { kind, values } of live) {
    const group = kind === 'fluid' && FLUIDS.find(f => f.name === values.fluid)?.group;
    if (group) totals[group] += values.volume;
    if (kind === 'losses') {
      totals.bloodLoss += values.bloodLoss ?? 0;
      totals.urine += values.urine ?? 0;
    }
  }
  return { entries, series, totals };
}

// ---- end of anaesthetic and addenda ----

export function endAnaesthetic(db, actor, caseId, input) {
  const c = writableRecord(db, actor, caseId);
  const record = recordOf(db.state, caseId);
  if (!record?.induction) throw new Error('Record induction first');
  if (record.end) throw new Error('Anaesthetic is already ended');
  const at = minuteTime(db, c, input.at);
  const last = [record.induction.at, latestAt(liveEntries(record))].filter(Boolean).sort(byText).at(-1);
  if (at < last) throw new Error('End cannot be before the last entry');
  const airway = oneOf(input.airway, END_AIRWAY, 'Choose the airway at the end');
  const state = oneOf(input.state, END_STATE, 'Choose the patient state');
  if (findStaff(db, input.handedTo)?.role !== 'theatre_nurse') throw new Error('Choose the theatre nurse taking over');
  const end = {
    at, airway, state, handedTo: input.handedTo,
    instructions: someOf(input.instructions, RECOVERY_INSTRUCTIONS, 'Unknown recovery instruction'),
    instructionsNote: limitedText(input.instructionsNote, 'instructionsNote', 'Instructions note'),
    handoverNote: limitedText(input.handoverNote, 'handover', 'Handover note'),
    by: loggedBy(actor),
  };
  db.commit(actor, 'anaesthetic-end', c.patientId, 'Anaesthetic ended', st => {
    recordOf(st, caseId).end = end;
  });
  return anaestheticFor(db, caseId);
}

export function addAnaestheticAddendum(db, actor, caseId, text) {
  const c = writableRecord(db, actor, caseId);
  if (!recordOf(db.state, caseId)) throw new Error('Nothing recorded yet');
  const note = limitedText(text, 'addendum', 'Addendum');
  if (!note) throw new Error('Enter the addendum');
  db.commit(actor, 'anaesthetic-addendum', c.patientId, 'Anaesthetic addendum', st => {
    recordOf(st, caseId).addenda.push({ at: db.now().toISOString(), by: loggedBy(actor), text: note });
  });
  return anaestheticFor(db, caseId);
}

// ---- flags ----

// What is missing from case `c`'s record. None where nothing can be written.
export function anaestheticFlags(db, c, now) {
  if (c.anaesthesiaType === 'Local' || c.cancelled || getPatient(db, c.patientId).dischargedAt) {
    return { assessmentIncomplete: false, recordOpen: false, vitalsGap: false };
  }
  const record = recordOf(db.state, c.id);
  const open = !record?.end;
  // From the later of induction and the latest vitals.
  const since = record?.induction && [record.induction.at, latestAt(liveEntries(record, 'vitals'))]
    .filter(Boolean).sort(byText).at(-1);
  return {
    assessmentIncomplete: open && record?.assessment?.status !== 'complete',
    recordOpen: open && !!c.who.signOut.completeAt,
    vitalsGap: open && !!since && now - Date.parse(since) > VITALS_GAP_MINUTES * 60_000,
  };
}
