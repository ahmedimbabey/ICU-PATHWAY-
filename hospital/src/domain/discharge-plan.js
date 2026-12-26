// Ward discharge planning on `p.dischargePlan`: created on first use, cleared on leaving the ward (obs.js).
import { assertCan } from '../roles.js';
import { DISCHARGE_CHECKLIST, EDD_MAX_DAYS } from '../data/ward.js';
import { parseLocalDate, dayNumber } from '../time.js';
import { currentStay } from './patients.js';
import { onWard } from './obs.js';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const emptyPlan = () => ({ edd: null, medicallyFit: false, fitAt: null, fitBy: null, checks: {} });

// Local calendar days from `now` to `date`; negative when it has passed.
const daysUntil = (date, now) => dayNumber(now, date) - 1;

function checkBoolean(value) {
  if (typeof value !== 'boolean') throw new Error('Value must be true or false');
}

// Commits a change to the patient's plan, creating it first if needed.
function commitPlan(db, actor, patientId, action, summary, change) {
  db.commit(actor, action, patientId, summary, st => {
    const p = st.patients.find(x => x.id === patientId);
    change(p.dischargePlan ??= emptyPlan(), { at: db.now().toISOString(), by: { name: actor.name, role: actor.role } });
  });
}

export function setEdd(db, actor, patientId, dateStr) {
  assertCan(actor, 'edd');
  const patient = onWard(db, patientId);
  const date = parseLocalDate(dateStr);
  if (!date) throw new Error('Enter a valid date');
  const days = daysUntil(date, db.now());
  if (days < 0) throw new Error('Expected discharge date is in the past');
  if (days > EDD_MAX_DAYS) throw new Error(`Expected discharge date is more than ${EDD_MAX_DAYS} days ahead`);
  if (patient.dischargePlan?.edd === dateStr) throw new Error('That is already the expected discharge date');
  commitPlan(db, actor, patientId, 'edd', `EDD set: ${dateStr}`, plan => { plan.edd = dateStr; });
}

export function setMedicallyFit(db, actor, patientId, fit) {
  assertCan(actor, 'edd');
  const patient = onWard(db, patientId);
  checkBoolean(fit);
  if ((patient.dischargePlan?.medicallyFit ?? false) === fit) {
    throw new Error(`Patient is already marked ${fit ? '' : 'not '}medically fit`);
  }
  const summary = fit ? 'Medically fit for discharge' : 'Medically fit removed';
  commitPlan(db, actor, patientId, 'medically-fit', summary, (plan, stamp) => {
    plan.medicallyFit = fit;
    plan.fitAt = fit ? stamp.at : null;
    plan.fitBy = fit ? stamp.by : null;
  });
}

export function setChecklistItem(db, actor, patientId, itemId, done) {
  assertCan(actor, 'dischargeChecklist');
  const patient = onWard(db, patientId);
  const item = DISCHARGE_CHECKLIST.find(c => c.id === itemId);
  if (!item) throw new Error('Unknown checklist item');
  checkBoolean(done);
  if (Object.hasOwn(patient.dischargePlan?.checks ?? {}, itemId) === done) {
    throw new Error(`Item is already ${done ? 'ticked' : 'unticked'}`);
  }
  const summary = `Discharge checklist${done ? '' : ' unticked'}: ${item.label}`;
  commitPlan(db, actor, patientId, 'discharge-checklist', summary, (plan, stamp) => {
    if (done) plan.checks[itemId] = stamp;
    else delete plan.checks[itemId];
  });
}

function eddLabel(edd, now) {
  const date = parseLocalDate(edd);
  const days = daysUntil(date, now);
  if (days < 0) return `Overdue ${-days} d`;
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  return `${WEEKDAYS[date.getDay()]} ${date.getDate()} ${MONTHS[date.getMonth()]}`;
}

// null unless the patient is on the ward.
export function dischargePlanStatus(patient, now) {
  if (currentStay(patient)?.unit !== 'ward') return null;
  const plan = patient.dischargePlan ?? emptyPlan();
  const missing = DISCHARGE_CHECKLIST.filter(c => !Object.hasOwn(plan.checks, c.id)).map(c => c.label);
  return {
    edd: plan.edd,
    eddLabel: plan.edd ? eddLabel(plan.edd, now) : null,
    fit: plan.medicallyFit,
    done: DISCHARGE_CHECKLIST.length - missing.length,
    total: DISCHARGE_CHECKLIST.length,
    missing,
  };
}
