import { BUNDLES } from '../data/bundles.js';
import { windowsBetween } from '../time.js';
import { windowFor } from './bundles.js';
import { unitAt } from './patients.js';

const UNITS = ['er', 'ward', 'icu'];
const DAY_MS = 86_400_000;
const pct = (done, total) => (total === 0 ? null : Math.round((100 * done) / total));

// Fully elapsed windows of one instance that overlap [now − days, now] while it was active.
function elapsedWindows(bundle, instance, now, days) {
  const started = new Date(instance.startedAt);
  const ended = instance.endedAt === null ? null : new Date(instance.endedAt);
  const since = new Date(now.getTime() - days * DAY_MS);
  if (bundle.frequency === 'once') {
    const w = windowFor(bundle, instance, started);
    return w.end <= now && w.end > since && (ended === null || ended >= w.end) ? [w] : [];
  }
  const from = started > since ? started : since;
  const to = ended !== null && ended < now ? ended : now;
  // Lenient rule: a window the instance started part-way through is not counted.
  return windowsBetween(bundle.frequency === 'shift' ? 'shift' : 'daily', from, to).filter(w => w.start >= started);
}

export function compliance(db, now, days = 7) {
  const patients = new Map(db.state.patients.map(p => [p.id, p]));
  const cells = new Map(); // `${unit}|${bundleId}` → { unit, bundleId, bundleName, done, total }
  for (const instance of db.state.bundleInstances) {
    const bundle = BUNDLES.find(b => b.id === instance.bundleId);
    const patient = patients.get(instance.patientId);
    if (!bundle || !patient) continue;
    const ticks = db.state.ticks.filter(t => t.instanceId === instance.id);
    for (const w of elapsedWindows(bundle, instance, now, days)) {
      const at = w.start > new Date(instance.startedAt) ? w.start : new Date(instance.startedAt);
      const unit = unitAt(patient, at);
      if (!unit) continue;
      const key = `${unit}|${bundle.id}`;
      if (!cells.has(key)) cells.set(key, { unit, bundleId: bundle.id, bundleName: bundle.name, done: 0, total: 0 });
      const cell = cells.get(key);
      cell.total += bundle.items.length;
      cell.done += bundle.items.filter(item => ticks.some(t =>
        t.itemId === item.id && Date.parse(t.windowStart) === w.start.getTime() && Date.parse(t.at) <= w.end.getTime())).length;
    }
  }
  const order = id => BUNDLES.findIndex(b => b.id === id);
  const rows = [...cells.values()]
    .sort((a, b) => UNITS.indexOf(a.unit) - UNITS.indexOf(b.unit) || order(a.bundleId) - order(b.bundleId))
    .map(c => ({ ...c, pct: pct(c.done, c.total) }));
  const byUnit = UNITS.map(unit => {
    const mine = rows.filter(r => r.unit === unit);
    const done = mine.reduce((n, r) => n + r.done, 0);
    const total = mine.reduce((n, r) => n + r.total, 0);
    return { unit, done, total, pct: pct(done, total) };
  });
  return { rows, byUnit };
}
