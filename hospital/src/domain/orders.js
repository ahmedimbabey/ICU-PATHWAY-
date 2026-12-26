import { assertCan } from '../roles.js';
import { LAB_PANELS, IMAGING_STUDIES, SPECIALTIES } from './catalog.js';
import { getPatient, guardActive } from './patients.js';

const URGENCIES = ['routine', 'urgent', 'stat'];
const OPEN = ['ordered', 'requested', 'pending'];
const INITIAL = { lab: 'ordered', imaging: 'ordered', consult: 'requested', med: 'pending' };
const QUEUES = { pharmacy: 'med', lab: 'lab', radiology: 'imaging', consult: 'consult' };

const blank = v => v == null || String(v).trim() === '';
const copy = o => structuredClone(o);

function need(details, fields) {
  for (const f of fields) if (blank(details?.[f])) throw new Error(`${f} is required`);
}

function checkDetails(type, d) {
  if (type === 'lab') {
    need(d, ['panel']);
    if (!Object.hasOwn(LAB_PANELS, d.panel)) throw new Error(`Unknown panel ${d.panel}`);
    return { panel: d.panel };
  }
  if (type === 'imaging') {
    need(d, ['study', 'indication']);
    if (!IMAGING_STUDIES.includes(d.study)) throw new Error(`Unknown study ${d.study}`);
    return { study: d.study, indication: String(d.indication) };
  }
  if (type === 'consult') {
    need(d, ['specialty', 'question']);
    if (!SPECIALTIES.includes(d.specialty)) throw new Error(`Unknown specialty ${d.specialty}`);
    return { specialty: d.specialty, question: String(d.question) };
  }
  const continuous = d?.continuous === true;
  need(d, continuous ? ['drug', 'dose', 'route'] : ['drug', 'dose', 'route', 'frequency']);
  if (continuous && !(Number.isFinite(d.startRate) && d.startRate > 0 && d.startRate <= 999)) {
    throw new Error('Start rate must be more than 0 and at most 999 mL/h');
  }
  return {
    drug: String(d.drug), dose: String(d.dose), route: String(d.route), frequency: continuous ? 'continuous' : String(d.frequency),
    indication: blank(d.indication) ? '' : String(d.indication),
    ...(continuous ? { continuous: true, startRate: d.startRate } : {}),
  };
}

export function createOrder(db, actor, patientId, { type, urgency, details } = {}) {
  assertCan(actor, 'order');
  guardActive(getPatient(db, patientId));
  if (!Object.hasOwn(INITIAL, type)) throw new Error(`Invalid order type ${type}`);
  const urg = urgency ?? 'routine';
  if (!URGENCIES.includes(urg)) throw new Error(`Invalid urgency ${urgency}`);
  const clean = checkDetails(type, details);
  const id = db.commit(actor, 'order', patientId, `Ordered ${type}: ${clean.panel ?? clean.study ?? clean.specialty ?? clean.drug} (${urg})`, st => {
    const order = {
      id: db.id('o'),
      patientId,
      type,
      status: INITIAL[type],
      orderedAt: db.now().toISOString(),
      orderedBy: { name: actor.name, role: actor.role },
      urgency: urg,
      details: clean,
      result: null,
      resultedAt: null,
      resultedBy: null,
    };
    st.orders.push(order);
    return order.id;
  });
  return copy(db.state.orders.find(o => o.id === id));
}

// Returns the live state object: for internal domain use only, never hand it to callers.
export function getOrder(db, orderId) {
  const o = db.state.orders.find(x => x.id === orderId);
  if (!o) throw new Error('Unknown order');
  return o;
}

function findOrder(db, orderId, type) {
  const o = getOrder(db, orderId);
  if (o.type !== type) throw new Error(`Order is not a ${type} order`);
  if (!OPEN.includes(o.status)) throw new Error(`Order is already ${o.status}`);
  return o;
}

function finish(db, actor, order, action, status, result, summary) {
  db.commit(actor, action, order.patientId, summary, st => {
    const o = st.orders.find(x => x.id === order.id);
    o.status = status;
    o.result = result;
    o.resultedAt = db.now().toISOString();
    o.resultedBy = { name: actor.name, role: actor.role };
  });
  return copy(db.state.orders.find(o => o.id === order.id));
}

export function resultLab(db, actor, orderId, values) {
  assertCan(actor, 'resultLab');
  const order = findOrder(db, orderId, 'lab');
  const rows = LAB_PANELS[order.details.panel].map(test => {
    const value = values?.[test.code];
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${test.code} must be a number`);
    const flag = value > test.high ? 'H' : value < test.low ? 'L' : null;
    return { ...test, value, flag };
  });
  return finish(db, actor, order, 'result', 'resulted', { values: rows }, `Resulted ${order.details.panel}`);
}

export function reportImaging(db, actor, orderId, report) {
  assertCan(actor, 'reportImaging');
  const order = findOrder(db, orderId, 'imaging');
  if (blank(report)) throw new Error('Report is required');
  return finish(db, actor, order, 'report', 'reported', { report: String(report) }, `Reported ${order.details.study}`);
}

export function replyConsult(db, actor, orderId, reply) {
  assertCan(actor, 'replyConsult');
  const order = findOrder(db, orderId, 'consult');
  if (actor.specialty !== order.details.specialty) throw new Error(`Consult is for ${order.details.specialty}`);
  if (blank(reply)) throw new Error('Reply is required');
  return finish(db, actor, order, 'consult-reply', 'replied', { reply: String(reply) }, `Replied to ${order.details.specialty} consult`);
}

const RANK = { stat: 0, urgent: 1, routine: 2 };

export function queue(db, dept, actor) {
  if (!Object.hasOwn(QUEUES, dept)) throw new Error(`Unknown queue ${dept}`);
  const type = QUEUES[dept];
  const active = new Set(db.state.patients.filter(p => !p.dischargedAt).map(p => p.id));
  return db.state.orders
    .map((o, i) => ({ o, i }))
    .filter(({ o }) => o.type === type && OPEN.includes(o.status) && active.has(o.patientId))
    .filter(({ o }) => !(dept === 'consult' && actor?.specialty) || o.details.specialty === actor.specialty)
    .sort((a, b) => RANK[a.o.urgency] - RANK[b.o.urgency] || Date.parse(a.o.orderedAt) - Date.parse(b.o.orderedAt) || a.i - b.i)
    .map(({ o }) => copy(o));
}

export function ordersFor(db, patientId, type) {
  return db.state.orders
    .map((o, i) => ({ o, i }))
    .filter(({ o }) => o.patientId === patientId && (!type || o.type === type))
    .sort((a, b) => Date.parse(b.o.orderedAt) - Date.parse(a.o.orderedAt) || b.i - a.i)
    .map(({ o }) => copy(o));
}
