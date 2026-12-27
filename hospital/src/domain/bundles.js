import { assertCan } from '../roles.js';
import { shiftWindow, dayWindow } from '../time.js';
import { BUNDLES, EVENT_TYPES, DEVICES } from '../data/bundles.js';
import { getPatient, guardActive, currentStay } from './patients.js';

const iso = t => new Date(t).toISOString();
const MAX_INSERTION_AGE_MS = 14 * 86_400_000;
const who = actor => ({ name: actor.name, role: actor.role });
const bundleById = id => BUNDLES.find(b => b.id === id);
const eventLabel = type => EVENT_TYPES.find(e => e.id === type)?.label ?? type;
const isActive = i => i.endedAt === null;
const activeFor = (st, patientId) => st.bundleInstances.filter(i => i.patientId === patientId && isActive(i));
// `bundle` may be undefined when stored data names a bundle since removed from data/bundles.js.
const triggeredBy = (bundle, type) => !!bundle && bundle.trigger !== 'admission' && bundle.trigger.event === type;

function getBundle(id) {
  const b = bundleById(id);
  if (!b) throw new Error(`Unknown bundle ${id}`);
  return b;
}

function getInstance(db, id) {
  const i = db.state.bundleInstances.find(x => x.id === id);
  if (!i) throw new Error(`Unknown bundle instance ${id}`);
  return i;
}

function getEvent(db, id) {
  const e = db.state.events.find(x => x.id === id);
  if (!e) throw new Error(`Unknown event ${id}`);
  return e;
}

// Start instances of `bundles` not already active for the patient. Must run inside a commit.
function startInstances(db, st, patientId, bundles, at) {
  const running = new Set(activeFor(st, patientId).map(i => i.bundleId));
  for (const b of bundles) {
    if (running.has(b.id)) continue;
    st.bundleInstances.push({ id: db.id('bi'), patientId, bundleId: b.id, startedAt: at, endedAt: null });
  }
}

function endInstances(instances, at, reason) {
  for (const i of instances) {
    i.endedAt = at;
    i.endedReason = reason;
  }
}

// Called inside the admit/transfer commit, after the new stay is in place.
// `actor` is accepted for interface symmetry; instances do not record who started them.
export function onUnitChange(db, draft, patient, now, actor) {
  const unit = currentStay(patient).unit;
  const at = iso(now);
  endInstances(activeFor(draft, patient.id).filter(i => !bundleById(i.bundleId)?.units.includes(unit)), at, 'transfer');
  const activeEvents = new Set(draft.events.filter(e => e.patientId === patient.id && e.endedAt === null).map(e => e.type));
  const toStart = BUNDLES.filter(b => b.units.includes(unit)
    && (b.trigger === 'admission' || activeEvents.has(b.trigger.event)));
  startInstances(db, draft, patient.id, toStart, at);
}

// Called inside the discharge commit.
export function endAllBundles(draft, patientId, now) {
  endInstances(activeFor(draft, patientId), iso(now), 'discharge');
}

// A device may have been inserted before it is charted (placed in theatre, or charted late).
function checkInsertion(type, site, insertedAt, now) {
  if (site !== null && !DEVICES[type]?.sites.includes(site)) throw new Error('Unknown site');
  if (insertedAt === undefined) return;
  const t = new Date(insertedAt).getTime();
  if (Number.isNaN(t)) throw new Error('Invalid insertion time');
  if (t > now.getTime()) throw new Error('Insertion time cannot be in the future');
  if (t < now.getTime() - MAX_INSERTION_AGE_MS) throw new Error('Insertion time cannot be more than 14 days ago');
}

// "Central line (R IJ)" with a site, otherwise the event label unchanged.
const startSummary = (type, site) => (site === null ? eventLabel(type) : `${eventLabel(type).replace(/ in place$/, '')} (${site})`);

export function startEvent(db, actor, patientId, type, { site = null, insertedAt } = {}) {
  assertCan(actor, 'bundleEvent');
  const patient = getPatient(db, patientId);
  guardActive(patient);
  if (!EVENT_TYPES.some(e => e.id === type)) throw new Error(`Unknown event ${type}`);
  if (eventActive(db, patientId, type)) {
    throw new Error('Event already active');
  }
  checkInsertion(type, site, insertedAt, db.now());
  const id = db.commit(actor, 'event-start', patientId, eventStartSummary(type, site),
    st => startEventIn(st, db, actor, patientId, type, { site, insertedAt }).id);
  return structuredClone(getEvent(db, id));
}

export const eventStartSummary = (type, site) => `Event started: ${startSummary(type, site)}`;

export const eventActive = (db, patientId, type) =>
  db.state.events.some(e => e.patientId === patientId && e.type === type && e.endedAt === null);

// Adds the event and starts the bundles it triggers. Must run inside a commit; the caller checks
// permission, the patient, the site and time, that the event is not already active, and logs the audit.
export function startEventIn(draft, db, actor, patientId, type, { site = null, insertedAt } = {}) {
  const unit = currentStay(draft.patients.find(p => p.id === patientId)).unit;
  const at = db.now().toISOString();
  const event = { id: db.id('ev'), patientId, type, at, by: who(actor), endedAt: null, site, insertedAt: insertedAt === undefined ? at : iso(insertedAt) };
  draft.events.push(event);
  startInstances(db, draft, patientId, BUNDLES.filter(b => b.units.includes(unit) && triggeredBy(b, type)), at);
  return event;
}

export function endEvent(db, actor, eventId) {
  assertCan(actor, 'bundleEvent');
  const event = getEvent(db, eventId);
  guardActive(getPatient(db, event.patientId));
  if (event.endedAt !== null) throw new Error('Event already ended');
  db.commit(actor, 'event-end', event.patientId, `Event ended: ${eventLabel(event.type)}`, st => {
    const at = db.now().toISOString();
    st.events.find(e => e.id === eventId).endedAt = at;
    const matching = activeFor(st, event.patientId).filter(i => triggeredBy(bundleById(i.bundleId), event.type));
    endInstances(matching, at, 'event ended');
  });
  return structuredClone(getEvent(db, eventId));
}

export function startBundle(db, actor, patientId, bundleId) {
  assertCan(actor, 'bundleEvent');
  const patient = getPatient(db, patientId);
  guardActive(patient);
  const bundle = getBundle(bundleId);
  const unit = currentStay(patient).unit;
  if (!bundle.units.includes(unit)) throw new Error(`Bundle ${bundle.name} is not used in ${unit}`);
  if (activeFor(db.state, patientId).some(i => i.bundleId === bundleId)) throw new Error('Bundle already active');
  const id = db.commit(actor, 'bundle-start', patientId, `Bundle started: ${bundle.name}`, st => {
    startInstances(db, st, patientId, [bundle], db.now().toISOString());
    return activeFor(st, patientId).find(i => i.bundleId === bundleId).id;
  });
  return structuredClone(getInstance(db, id));
}

export function endBundle(db, actor, instanceId) {
  assertCan(actor, 'bundleEvent');
  const instance = getInstance(db, instanceId);
  guardActive(getPatient(db, instance.patientId));
  if (!isActive(instance)) throw new Error('Bundle is not active');
  const name = bundleById(instance.bundleId)?.name ?? instance.bundleId;
  db.commit(actor, 'bundle-end', instance.patientId, `Bundle ended: ${name}`, st => {
    endInstances([st.bundleInstances.find(i => i.id === instanceId)], db.now().toISOString(), 'ended manually');
  });
  return structuredClone(getInstance(db, instanceId));
}

export function windowFor(bundle, instance, t) {
  if (bundle.frequency === 'once') {
    const start = new Date(instance.startedAt);
    return { start, end: new Date(start.getTime() + bundle.dueMinutes * 60_000) };
  }
  const { start, end } = (bundle.frequency === 'shift' ? shiftWindow : dayWindow)(t);
  return { start, end };
}

// The shift/daily window immediately before `current`.
const previousWindow = (bundle, instance, current) => windowFor(bundle, instance, new Date(current.start.getTime() - 1));

export function tickItem(db, actor, instanceId, itemId) {
  assertCan(actor, 'tickBundle');
  const instance = getInstance(db, instanceId);
  guardActive(getPatient(db, instance.patientId));
  if (!isActive(instance)) throw new Error('Bundle is not active');
  const bundle = getBundle(instance.bundleId);
  const item = bundle.items.find(i => i.id === itemId);
  if (!item) throw new Error(`Unknown item ${itemId}`);
  const windowStart = windowFor(bundle, instance, db.now()).start.toISOString();
  if (db.state.ticks.some(t => t.instanceId === instanceId && t.itemId === itemId && t.windowStart === windowStart)) {
    throw new Error('Already done this window');
  }
  const id = db.commit(actor, 'tick', instance.patientId, `${bundle.name}: ${item.text}`, st => {
    const tick = { id: db.id('t'), instanceId, itemId, at: db.now().toISOString(), by: who(actor), windowStart };
    st.ticks.push(tick);
    return tick.id;
  });
  return structuredClone(db.state.ticks.find(t => t.id === id));
}

export function bundleStatus(db, patientId, now) {
  const order = id => BUNDLES.findIndex(b => b.id === id);
  const tickIn = (ticks, itemId, window) => ticks.find(t => t.itemId === itemId && Date.parse(t.windowStart) === window.start.getTime()) ?? null;
  return activeFor(db.state, patientId)
    .filter(i => bundleById(i.bundleId))
    .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt) || order(a.bundleId) - order(b.bundleId))
    .map(instance => {
      const bundle = bundleById(instance.bundleId);
      const window = windowFor(bundle, instance, now);
      const ticks = db.state.ticks.filter(t => t.instanceId === instance.id);
      let prev = null;
      if (bundle.frequency !== 'once') {
        const p = previousWindow(bundle, instance, window);
        if (Date.parse(instance.startedAt) <= p.start.getTime()) prev = p;
      }
      const items = bundle.items.map(item => {
        const done = tickIn(ticks, item.id, window);
        let state = 'due';
        if (done) state = 'done';
        else if (bundle.frequency === 'once') state = now > window.end ? 'overdue' : 'due';
        else if (prev && !tickIn(ticks, item.id, prev)) state = 'overdue';
        return { item: structuredClone(item), done: done && structuredClone(done), state };
      });
      return { instance: structuredClone(instance), bundle: structuredClone(bundle), window, items };
    });
}
