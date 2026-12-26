// The 24-hour ICU grid and the ICU summary shown on the board and handover. Reads only.
import { unitAt, getPatient } from './patients.js';
import { vitalsFor } from './vitals.js';
import { ordersFor } from './orders.js';
import { infusionsFor, infusionVolume, rateAt, rateHistory } from './infusions.js';
import { FLUID_IN, FLUID_OUT, ventAt } from './icu-entries.js';
import { devicesFor } from './devices.js';
import { dayWindow, startOfHour, startOfMinute } from '../time.js';

const HOUR = 3_600_000;
const VITAL_FIELDS = ['hr', 'sbp', 'dbp', 'rr', 'spo2', 'temp', 'gcs', 'rass'];
const VENT_FIELDS = ['mode', 'fio2', 'peep', 'vt', 'rate', 'ps'];

const ms = t => new Date(t).getTime();
const row = fill => Array(24).fill(fill);
const sum = xs => xs.reduce((a, b) => a + b, 0);
const byTime = field => (a, b) => ms(a[field]) - ms(b[field]);
// The order rate and ventilator entries take effect in: to the minute, ties in recording order.
const byMinute = (a, b) => startOfMinute(a.at) - startOfMinute(b.at);
const rows = names => Object.fromEntries(names.map(n => [n, row(0)]));
const rowSums = table => Object.fromEntries(Object.entries(table).map(([name, values]) => [name, sum(values)]));
const columnSums = table => row(0).map((_, i) => sum(Object.values(table).map(values => values[i])));

const fluidsOf = (db, patientId) => db.state.fluids.filter(f => f.patientId === patientId);

const continuousOrders = (db, patientId) => ordersFor(db, patientId, 'med')
  .filter(o => o.details.continuous && o.verifiedAt)
  .sort(byTime('verifiedAt'));

// Whole mL run by all the infusions in [from, to), rounded once, half up. The first rounding
// removes floating-point noise, so that a true half is not rounded down.
function infusedMl(db, orders, from, to) {
  const ml = sum(orders.map(o => infusionVolume(db, o.id, from, to)));
  return Math.round(Math.round(ml * 1e6) / 1e6);
}

const drugLabel = ({ drug, dose }) => dose.toLowerCase().startsWith(drug.toLowerCase()) ? dose : `${drug} ${dose}`;

const sameSettings = (a, b) => a !== null && VENT_FIELDS.every(f => a[f] === b[f]);

export function icuDay(db, patientId, dayStart, now) {
  const { start, end } = dayWindow(dayStart);
  const hours = row(0).map((_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate(), start.getHours() + i));
  const endOf = i => hours[i + 1] ?? end;
  const started = i => hours[i] <= now;
  // The moment whose settings a cell shows: the end of its hour, or now in the current hour.
  const cellTime = i => new Date(Math.min(endOf(i) - 1, now));
  const inDay = t => ms(t) >= start && ms(t) < end && ms(t) <= now;
  const hourOf = t => hours.findLastIndex(h => h <= ms(t));
  const patient = getPatient(db, patientId);

  const vitals = Object.fromEntries(VITAL_FIELDS.map(f => [f, row(null)]));
  const hasVitals = row(false);
  for (const set of vitalsFor(db, patientId).filter(v => inDay(v.at))) {
    const i = hourOf(set.at);
    hasVitals[i] = true;
    for (const f of VITAL_FIELDS) if (set[f] !== undefined) vitals[f][i] = set[f];
  }

  const fluidEntries = fluidsOf(db, patientId).filter(f => inDay(f.hour)).sort(byTime('hour'));
  const intake = rows([...FLUID_IN, 'Infusions']);
  const output = rows(FLUID_OUT);
  const hasUrine = row(false);
  for (const f of fluidEntries.filter(f => !f.voidedAt)) {
    const i = hourOf(f.hour);
    (f.dir === 'in' ? intake : output)[f.category][i] += f.ml;
    if (f.dir === 'out' && f.category === 'Urine') hasUrine[i] = true;
  }

  const orders = continuousOrders(db, patientId);
  intake.Infusions = hours.map((h, i) => infusedMl(db, orders, h, new Date(Math.min(endOf(i), now))));

  const history = orders.flatMap(o => rateHistory(db, o.id));
  const stopOf = o => o.discontinuedAt ?? o.cancelledAt ?? null;
  const ran = o => {
    const stop = stopOf(o);
    const from = ms(o.verifiedAt);
    return from < end && from <= now && (stop === null || ms(stop) > Math.max(start, from));
  };
  const infusions = orders.filter(ran).map(o => {
    const changed = row(false);
    let previous = null;
    for (const r of history.filter(r => r.orderId === o.id && !r.voidedAt)) {
      if (r.rate !== previous && inDay(r.at)) changed[hourOf(r.at)] = true;
      previous = r.rate;
    }
    const cells = hours.map((_, i) => started(i) ? rateAt(db, o.id, cellTime(i)) : null);
    // The hour it stopped in has no rate at its end, but did run.
    const stop = stopOf(o);
    const stopped = hours.map((h, i) => stop !== null && ms(stop) > h && ms(stop) < endOf(i) && ms(stop) <= now);
    return { orderId: o.id, label: drugLabel(o.details), cells, changed, stopped };
  });

  const ventEntries = db.state.ventSettings.filter(v => v.patientId === patientId && inDay(v.at)).sort(byMinute);
  const ventilated = db.state.events.some(e => e.patientId === patientId && e.type === 'intubated'
    && ms(e.insertedAt) < end && ms(e.insertedAt) <= now && (e.endedAt === null || ms(e.endedAt) > start));
  let vent = null;
  if (ventilated) {
    const changed = row(false);
    for (const v of ventEntries.filter(v => !v.voidedAt)) {
      const before = ventAt(db, patientId, new Date(startOfMinute(v.at) - 1));
      if (!sameSettings(before, v)) changed[hourOf(v.at)] = true;
    }
    vent = { cells: hours.map((_, i) => started(i) ? ventAt(db, patientId, cellTime(i)) : null), changed };
  }

  const totalIn = columnSums(intake);
  const totalOut = columnSums(output);
  let running = 0;
  const balance = hours.map((_, i) => started(i) ? (running += totalIn[i] - totalOut[i]) : 0);

  // Finished hours that began with the patient in the ICU.
  const due = i => endOf(i) <= now && unitAt(patient, hours[i]) === 'icu';

  return {
    start, end, hours, vitals, vent, infusions, intake, output, totalIn, totalOut, balance,
    totals: { intake: rowSums(intake), output: rowSums(output), in: sum(totalIn), out: sum(totalOut), balance: running },
    missing: { vitals: hours.map((_, i) => due(i) && !hasVitals[i]), urine: hours.map((_, i) => due(i) && !hasUrine[i]) },
    entries: {
      fluid: structuredClone(fluidEntries),
      vent: structuredClone(ventEntries),
      rate: history.filter(r => inDay(r.at)).sort(byMinute),
    },
  };
}

// Balance over the whole hours from `from` to `to`, counted as the grid counts them.
function balanceOver(db, patientId, from, to, now) {
  const first = startOfHour(from).getTime();
  const last = Math.min(ms(to), ms(now));
  const orders = continuousOrders(db, patientId);
  let balance = 0;
  for (let h = first; h < last; h += HOUR) balance += infusedMl(db, orders, h, Math.min(h + HOUR, last));
  for (const f of fluidsOf(db, patientId)) {
    if (f.voidedAt || ms(f.hour) < first || ms(f.hour) >= ms(to) || ms(f.hour) > ms(now)) continue;
    balance += f.dir === 'in' ? f.ml : -f.ml;
  }
  return balance;
}

export function icuSummary(db, patientId, now) {
  const settings = ventAt(db, patientId, now);
  const latestRass = vitalsFor(db, patientId).findLast(v => v.rass !== undefined && ms(v.at) <= ms(now));
  return {
    vent: settings && { text: `${settings.mode} ${settings.fio2}% P${settings.peep}`, at: settings.at },
    drips: infusionsFor(db, patientId, now).map(({ order, rate, since, paused }) => ({ label: order.details.drug, rate, paused, at: since })),
    devices: devicesFor(db, patientId, now),
    rass: latestRass ? { value: latestRass.rass, at: latestRass.at } : null,
    balanceToday: balanceOver(db, patientId, dayWindow(now).start, now, now),
    balanceBetween: (from, to) => balanceOver(db, patientId, from, to, now),
  };
}
