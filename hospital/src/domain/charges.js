// The running bill: a pure read that works each line out from the chart and prices it from the live list. Nothing is
// written, so a bill follows the current prices (freezing it is the invoice's job).
import { PRICE_GROUPS, STARTING_PRICES } from '../data/prices.js';
import { ABANDONED_BEFORE_START } from '../data/theatre.js';
import { dayNumber } from '../time.js';
import { getPatient } from './patients.js';
import { stoppedAt } from './infusions.js';

const HOUR = 3_600_000;
const HALF_HOUR = HOUR / 2;
const DAY = 24 * HOUR;
const BED_CODES = { icu: 'bed:icu', ward: 'bed:ward' }; // ER time is charged as a visit
const DONE_ORDER = { lab: ['resulted', 'lab', 'panel'], imaging: ['reported', 'img', 'study'], consult: ['replied', 'consult'] };
// The part of a code before the colon, where it is not the group's own id.
const PREFIX_GROUP = {
  visit: 'bed', img: 'imaging', med: 'medicine', proc: 'procedure', op: 'operation', anaes: 'anaesthesia',
  histo: 'histology', sup: 'supplies', eq: 'equipment',
};

export const formatEGP = n => `EGP ${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;

const groupOf = code => {
  const prefix = code.split(':')[0];
  return PREFIX_GROUP[prefix] ?? prefix;
};
const groupIndex = id => PRICE_GROUPS.findIndex(g => g.id === id);
const started = (from, to, unit) => Math.max(1, Math.ceil((Date.parse(to) - Date.parse(from)) / unit));
// Started 24-hour days from one time to another, at least one: how equipment is charged.
export const startedDays = (from, to) => started(from, to, DAY);
// `key` names a line for as long as its source exists, however much its quantity grows. `extra` holds the case a line
// belongs to and the start of a bed line's unit stay.
const charge = (key, code, date, sourceId, qty = 1, { caseId = null, stayFrom = null } = {}) =>
  ({ key, code, date, sourceId, qty, caseId, stayFrom });

// One entry per unbroken time in a unit: a change of bed within it is not a new stay.
function unitStays(stays) {
  const out = [];
  for (const { unit, from, to } of stays) {
    const last = out.at(-1);
    if (last?.unit === unit && last.to === from) last.to = to;
    else out.push({ unit, from, to });
  }
  return out;
}

// A day for each local midnight in the unit, at least one.
const bedDays = (patient, now) => unitStays(patient.stays)
  .filter(s => Object.hasOwn(BED_CODES, s.unit))
  .map(s => charge(`${BED_CODES[s.unit]}|${s.from}`, BED_CODES[s.unit], s.from, patient.id,
    Math.max(1, dayNumber(s.from, new Date(s.to ?? now)) - 1), { stayFrom: s.from }));

// One for each ER record, and one for each ER stay that was never triaged. A record belongs to the stay it left:
// its leftAt is that stay's end, and neither is set while the patient is still there.
function erVisits(patient) {
  const records = [...(patient.erVisits ?? []), patient.er].filter(Boolean);
  const untriaged = unitStays(patient.stays)
    .filter(s => s.unit === 'er' && !records.some(er => (er.leftAt ?? null) === s.to));
  return [...records.map(er => er.arrivedAt), ...untriaged.map(s => s.from)]
    .map(at => charge(`visit:er|${at}`, 'visit:er', at, patient.id));
}

const orders = list => list.filter(o => o.status === DONE_ORDER[o.type]?.[0]).map(o => {
  const [, prefix, key] = DONE_ORDER[o.type];
  return charge(`order|${o.id}`, key ? `${prefix}:${o.details[key]}` : prefix, o.resultedAt, o.id);
});

// Local days on which a continuous infusion ran at any moment: from verification until it stopped.
function infusionDays(order, now) {
  if (!order.details.continuous || !order.verifiedAt) return 0;
  const from = Date.parse(order.verifiedAt);
  const stop = stoppedAt(order);
  // The stopping instant is not running time; a running infusion is running now.
  const last = stop ? Date.parse(stop) - 1 : now.getTime();
  if (stop && last < from) return 0;
  return dayNumber(order.verifiedAt, new Date(last));
}

const infusions = (list, now) => list.filter(o => o.type === 'med')
  .map(o => charge(`inf|${o.id}`, 'med:infusion', o.verifiedAt, o.id, infusionDays(o, now)))
  .filter(c => c.qty > 0);

const doses = list => list.filter(d => d.outcome === 'given')
  .map(d => charge(`dose|${d.id}`, 'med:dose', d.at, d.id));

const procedures = list => list.filter(p => p.status === 'done')
  .map(p => charge(`proc|${p.id}`, `proc:${p.procedureId}`, p.done.endAt, p.id));

const caseCharge = (c, code, date, qty) => charge(`case|${c.id}|${code}`, code, date, c.id, qty, { caseId: c.id });

// Theatre time from sign in to `end`, and the anaesthetic.
const inTheatre = (c, end) => [
  caseCharge(c, 'theatre:time', end, started(c.who.signIn.completeAt, end, HALF_HOUR)),
  caseCharge(c, `anaes:${c.anaesthesiaType}`, end),
];

// Billed once signed out. The operation is the one the note says was performed, where there is a note. A case still
// open when the patient was discharged bills its time in theatre up to then, with no operation or recovery.
function caseCharges(c, dischargedAt) {
  const signedOut = c.who.signOut.completeAt;
  if (c.cancelled) return [];
  if (!signedOut) return c.who.signIn.completeAt && dischargedAt ? inTheatre(c, dischargedAt) : [];
  const performed = c.note?.operationPerformed ?? c.operationId;
  return [
    ...(performed === ABANDONED_BEFORE_START ? [] : [caseCharge(c, `op:${performed}`, signedOut)]),
    ...inTheatre(c, signedOut),
    ...(c.recovery?.arrivedAt ? [caseCharge(c, 'recovery', c.recovery.arrivedAt)] : []),
  ];
}

const specimenCharge = (s, code, date) => charge(`specimen|${s.id}|${code}`, code, date, s.id);

const specimens = list => list.flatMap(s => [
  ...(s.received ? [specimenCharge(s, 'histo:specimen', s.received.at)] : []),
  ...(s.frozen && s.frozenResult ? [specimenCharge(s, 'histo:frozen', s.frozenResult.at)] : []),
]);

const supplies = list => list.filter(u => !u.reversed)
  .map(u => charge(`sup|${u.id}`, `sup:${u.itemId}`, u.at, u.id, u.qty, { caseId: u.caseId }));

// Lines finance added by hand.
const manual = list => list.map(m => charge(`manual|${m.id}`, m.code, m.date, m.id, m.qty));

// Each started 24 hours of an assignment; an open one counts to now.
const equipment = (items, patientId, now) => items.flatMap(item => item.assignments
  .filter(a => a.patientId === patientId && !a.reversed)
  .map(a => charge(`eq|${a.id}`, `eq:${item.type}`, a.from, a.id, startedDays(a.from, a.to ?? now.toISOString()))));

function priced(db, { key, code, date, sourceId, qty, caseId, stayFrom }) {
  const entry = db.state.prices.find(p => p.code === code);
  const name = (entry ?? STARTING_PRICES.find(p => p.code === code))?.name ?? code;
  const unitPrice = entry?.price ?? null;
  return {
    key, date, group: groupOf(code), code, name, qty, unitPrice, amount: (unitPrice ?? 0) * qty, priced: !!entry, sourceId,
    caseId, stayFrom,
  };
}

const sum = lines => lines.reduce((total, line) => total + line.amount, 0);

export function chargesFor(db, patientId) {
  const patient = getPatient(db, patientId);
  const st = db.state;
  const now = db.now();
  const mine = list => list.filter(x => x.patientId === patientId);
  const requests = new Set(mine(st.histology).map(r => r.id));
  const patientOrders = mine(st.orders);
  const lines = [
    ...bedDays(patient, now),
    ...erVisits(patient),
    ...orders(patientOrders),
    ...doses(mine(st.doses)),
    ...infusions(patientOrders, now),
    ...procedures(mine(st.procedures)),
    ...mine(st.cases).flatMap(c => caseCharges(c, patient.dischargedAt)),
    ...specimens(st.specimens.filter(s => requests.has(s.requestId))),
    ...supplies(mine(st.supplyUses)),
    ...equipment(st.equipment, patientId, now),
    ...manual(mine(st.manualLines)),
  ].map(c => priced(db, c))
    .sort((a, b) => Date.parse(a.date) - Date.parse(b.date) || groupIndex(a.group) - groupIndex(b.group));
  const groups = PRICE_GROUPS.flatMap(({ id, label }) => {
    const own = lines.filter(l => l.group === id);
    return own.length ? [{ id, label, total: sum(own) }] : [];
  });
  return { lines, groups, total: sum(lines) };
}
