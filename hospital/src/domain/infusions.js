// Continuous infusions: rate changes in mL/h, and the volume they run.
import { assertCan } from '../roles.js';
import { getOrder } from './orders.js';
import { getPatient, guardActive } from './patients.js';
import { assertEntryTime } from './vitals.js';
import { startOfMinute } from '../time.js';

const HOUR = 3_600_000;
const ms = t => new Date(t).getTime();
export const stoppedAt = o => o.discontinuedAt ?? o.cancelledAt ?? null;
// Rate changes take effect at minute precision.
const effective = r => startOfMinute(r.at).getTime();

export function isRunning(order, t) {
  if (!order.details.continuous || !order.verifiedAt) return false;
  const stop = stoppedAt(order);
  return ms(order.verifiedAt) <= ms(t) && (stop === null || ms(t) < ms(stop));
}

// A rate entry; `db.id` must be called inside a commit.
export const rateEntry = (db, order, at, by, rate) => ({
  id: db.id('r'), patientId: order.patientId, orderId: order.id, at, by: { name: by.name, role: by.role }, rate,
});

export function recordRate(db, actor, orderId, rate, at = db.now()) {
  assertCan(actor, 'titrate');
  const o = getOrder(db, orderId);
  const patient = getPatient(db, o.patientId);
  guardActive(patient);
  if (!o.details.continuous) throw new Error('Order is not a continuous infusion');
  if (!Number.isFinite(rate) || rate < 0 || rate > 999) throw new Error('Rate must be a number from 0 to 999 mL/h');
  if (o.verifiedAt && ms(at) < startOfMinute(o.verifiedAt).getTime()) throw new Error('Time is before the infusion was verified');
  assertEntryTime(db, at, patient);
  // The verification minute counts as running, although verification came part-way through it.
  if (!isRunning(o, Math.max(ms(at), ms(o.verifiedAt ?? at)))) throw new Error('The infusion is not running at that time');
  const id = db.commit(actor, 'rate', o.patientId, `Infusion rate changed: ${o.details.drug}`, st => {
    const entry = rateEntry(db, o, new Date(at).toISOString(), actor, rate);
    st.infusionRates.push(entry);
    return entry.id;
  });
  return structuredClone(db.state.infusionRates.find(r => r.id === id));
}

export function voidRate(db, actor, rateId) {
  assertCan(actor, 'titrate');
  const entry = db.state.infusionRates.find(r => r.id === rateId);
  if (!entry) throw new Error('Unknown rate entry');
  guardActive(getPatient(db, entry.patientId));
  if (entry.voidedAt) throw new Error('Entry is already marked entered in error');
  if (entry.initial) throw new Error('The starting rate cannot be voided; record a new rate instead');
  assertEntryTime(db, entry.at); // older days are read-only
  db.commit(actor, 'void', entry.patientId, 'Entry marked entered in error: rate', st => {
    const r = st.infusionRates.find(x => x.id === rateId);
    r.voidedAt = db.now().toISOString();
    r.voidedBy = { name: actor.name, role: actor.role };
  });
  return structuredClone(db.state.infusionRates.find(r => r.id === rateId));
}

// Every entry of one infusion, voided ones included, oldest first (same minute: recording order).
export function rateHistory(db, orderId) {
  return db.state.infusionRates
    .filter(r => r.orderId === orderId)
    .sort((a, b) => effective(a) - effective(b))
    .map(r => structuredClone(r));
}

const liveRates = (db, orderId) => rateHistory(db, orderId).filter(r => !r.voidedAt);
const entryAt = (db, orderId, t) => liveRates(db, orderId).findLast(r => effective(r) <= ms(t)) ?? null;

export function rateAt(db, orderId, t) {
  if (!isRunning(getOrder(db, orderId), t)) return null;
  return entryAt(db, orderId, t)?.rate ?? null;
}

// Unrounded mL run over [from, to), counting only time the infusion was running, up to now.
export function infusionVolume(db, orderId, from, to) {
  const o = getOrder(db, orderId);
  if (!o.details.continuous || !o.verifiedAt) return 0;
  const start = Math.max(ms(from), ms(o.verifiedAt));
  const end = Math.min(ms(to), ms(db.now()), stoppedAt(o) === null ? Infinity : ms(stoppedAt(o)));
  return liveRates(db, orderId).reduce((total, r, i, all) => {
    const segStart = Math.max(effective(r), start);
    const segEnd = i + 1 < all.length ? Math.min(effective(all[i + 1]), end) : end;
    return total + r.rate * Math.max(0, segEnd - segStart) / HOUR;
  }, 0);
}

export function infusionsFor(db, patientId, now) {
  return db.state.orders
    .filter(o => o.patientId === patientId && o.type === 'med' && isRunning(o, now))
    .sort((a, b) => ms(a.verifiedAt) - ms(b.verifiedAt))
    .map(o => {
      const { rate, at } = entryAt(db, o.id, now);
      return { order: structuredClone(o), rate, since: at, paused: rate === 0 };
    });
}
