// Lines and tubes: the active device events, with days in place. Pure reads only.
import { DEVICES, EVENT_TYPES } from '../data/bundles.js';
import { dayNumber } from '../time.js';

export const deviceDay = (event, now) => dayNumber(event.insertedAt, now);

// Active devices, earliest inserted first.
export function devicesFor(db, patientId, now) {
  return db.state.events
    .filter(e => e.patientId === patientId && e.endedAt === null && Object.hasOwn(DEVICES, e.type))
    .sort((a, b) => Date.parse(a.insertedAt) - Date.parse(b.insertedAt))
    .map(e => {
      const { short, reviewAfterDays } = DEVICES[e.type];
      const day = deviceDay(e, now);
      const label = EVENT_TYPES.find(t => t.id === e.type).label;
      return { id: e.id, type: e.type, label, short, site: e.site, insertedAt: e.insertedAt, day, review: day >= reviewAfterDays };
    });
}

export function deviceText({ short, site, day, review }) {
  return `${short}${site ? ` ${site}` : ''} d${day}${review ? ' · review' : ''}`;
}
