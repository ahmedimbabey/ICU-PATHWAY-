// Bed lists (from data/beds.js) and free-bed lookup.
import { currentStay, listUnit } from '../domain/patients.js';
import { BEDS } from '../data/beds.js';

export { BEDS };

export function freeBeds(db, unit) {
  const taken = new Set(listUnit(db, unit).map(p => currentStay(p).bed));
  return (BEDS[unit] ?? []).filter(b => !taken.has(b));
}
