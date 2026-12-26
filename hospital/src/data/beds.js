// Bed lists per unit, defined once.
const range = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);

export const BEDS = { er: range('ER', 6), ward: range('W', 12), icu: range('ICU', 8) };
