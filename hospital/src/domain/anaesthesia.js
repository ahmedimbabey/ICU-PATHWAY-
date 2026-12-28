// The anaesthesia record, one per theatre case: the pre-op assessment and induction. Drugs and fluids on it are
// not medicine orders or doses. Only anaesthetists write it.
import { assertCan } from '../roles.js';
import { ANAESTHESIA_RISKS } from '../data/theatre.js';
import {
  ASA_GRADES, MALLAMPATI, MOUTH_OPENING, NECK_MOVEMENT, DENTITION, CONDITIONS, AIRWAY_PLANS, NOT_APPLICABLE,
  AIRWAY_DEVICES, SIZED_DEVICES, LARYNGOSCOPY_GRADES, REGIONAL_TYPES, REGIONAL_SITES, NEEDLE_TYPES, REGIONAL_SIDES,
  RANGES, TEXT_LIMITS,
} from '../data/anaesthesia.js';
import { openCase } from './theatre.js';
import { loggedBy } from './reversal.js';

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

// A number within RANGES[key] that is a whole multiple of `step`.
function number(value, key, step, label) {
  const [low, high] = RANGES[key];
  const n = typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN;
  const steps = n / step;
  if (!(n >= low && n <= high) || Math.abs(steps - Math.round(steps)) > 1e-9) {
    const unit = step === 1 ? ', whole numbers' : ` in steps of ${step}`;
    throw new Error(`${label} must be ${low} to ${high}${unit}`);
  }
  return n;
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
  const inPlace = (device === 'Endotracheal tube' || device === 'Tracheostomy') && !!input.inPlace;
  const laryngoscopy = device === 'Endotracheal tube' && !inPlace;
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
