// The live price list. Prices are whole Egyptian pounds.
import { assertCan } from '../roles.js';
import { PRICE_GROUPS } from '../data/prices.js';

const MAX_PRICE = 10_000_000;
const order = group => PRICE_GROUPS.findIndex(g => g.id === group);
const find = (db, code) => db.state.prices.find(p => p.code === code);

// A copy, sorted by group then name.
export const priceList = db => db.state.prices.map(p => ({ ...p }))
  .sort((a, b) => order(a.group) - order(b.group) || a.name.localeCompare(b.name));

// null when the code has no price.
export const priceOf = (db, code) => find(db, code)?.price ?? null;

export function setPrice(db, actor, code, price) {
  assertCan(actor, 'prices');
  const entry = find(db, code);
  if (!entry) throw new Error(`Unknown price ${code}`);
  if (!Number.isInteger(price) || price < 0 || price > MAX_PRICE) throw new Error('Price must be a whole number from 0 to 10,000,000');
  db.commit(actor, 'price-changed', null, `Price changed: ${entry.name}`, st => {
    st.prices.find(p => p.code === code).price = price;
  });
}
