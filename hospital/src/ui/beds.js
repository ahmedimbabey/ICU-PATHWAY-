// Bed lists per unit (defined once) and free-bed lookup.
import { currentStay, listUnit } from '../domain/patients.js';

const range = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);

export const BEDS = { er: range('ER', 6), ward: range('W', 12), icu: range('ICU', 8) };

export function freeBeds(db, unit) {
  const taken = new Set(listUnit(db, unit).map(p => currentStay(p).bed));
  return (BEDS[unit] ?? []).filter(b => !taken.has(b));
}
