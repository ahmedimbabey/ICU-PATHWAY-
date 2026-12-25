// Staff accounts and sign-in. Demo only: everything runs in the browser.
import { sha256 } from '../sha256.js';
import { ROLES, assertCan } from '../roles.js';
import { SPECIALTIES } from './catalog.js';

const normalizeId = loginId => String(loginId ?? '').trim().toUpperCase();

export const hashPassword = (password, salt) => sha256(`${salt}:${password}`);

export const publicStaff = ({ id, loginId, name, role, specialty }) =>
  ({ id, loginId, name, role, ...(specialty && { specialty }) });

export const makeAccount = ({ password, salt, ...person }) =>
  ({ ...publicStaff(person), salt, hash: hashPassword(password, salt) });

export const listStaff = db => db.state.staff.map(publicStaff);

export const findStaff = (db, id) => listStaff(db).find(s => s.id === id) ?? null;

export function signIn(db, loginId, password) {
  const wanted = normalizeId(loginId);
  const account = db.state.staff.find(s => s.loginId === wanted);
  if (account && hashPassword(password, account.salt) === account.hash) {
    db.commit(account, 'signIn', null, 'Signed in', () => {});
    return publicStaff(account);
  }
  // Only a known ID is logged: the ID box may hold a mistyped or pasted password.
  const who = account ? `ID ${account.loginId}` : 'an unknown ID';
  db.commit({ name: 'Unknown', role: 'none' }, 'signInFailed', null, `Failed sign-in for ${who}`, () => {});
  return null;
}

export function signOut(db, actor) {
  db.commit(actor, 'signOut', null, 'Signed out', () => {});
}

export function addStaff(db, actor, { name, role, specialty, loginId, password }) {
  assertCan(actor, 'manageStaff');
  const person = { name: String(name ?? '').trim(), role, loginId: normalizeId(loginId) };
  if (!person.name) throw new Error('Name is required');
  if (!ROLES.some(r => r.id === role)) throw new Error('Unknown role');
  if (role === 'consultant') {
    if (!SPECIALTIES.includes(specialty)) throw new Error('Specialty is required');
    person.specialty = specialty;
  }
  if (!/^[A-Z0-9]{3,12}$/.test(person.loginId)) throw new Error('Staff ID must be 3–12 letters or digits');
  if (db.state.staff.some(s => s.loginId === person.loginId)) throw new Error(`Staff ID ${person.loginId} is already in use`);
  if (!password) throw new Error('Password is required');
  return db.commit(actor, 'addStaff', null, `Added ${person.name} (${role}), ID ${person.loginId}`, st => {
    const account = makeAccount({ ...person, id: db.id('staff'), password, salt: db.id('salt') });
    st.staff.push(account);
    return publicStaff(account);
  });
}

export function resetPassword(db, actor, id, password) {
  assertCan(actor, 'manageStaff');
  const person = findStaff(db, id);
  if (!person) throw new Error('Staff member not found');
  if (!password) throw new Error('Password is required');
  db.commit(actor, 'resetPassword', null, `Reset password for ${person.name}`, st => {
    const account = st.staff.find(s => s.id === id);
    account.salt = db.id('salt');
    account.hash = hashPassword(password, account.salt);
  });
}
