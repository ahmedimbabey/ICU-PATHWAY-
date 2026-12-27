import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sha256 } from '../src/sha256.js';
import { makeAccount, hashPassword, listStaff, findStaff, signIn, signOut, addStaff, resetPassword } from '../src/domain/staff.js';
import { STAFF } from '../src/roles.js';
import { makeDb, ADMIN, DOC, NURSE } from './helpers.js';

function seedAccounts() {
  const { db } = makeDb();
  db.state.staff.push(...STAFF.map(s => makeAccount({ ...s, password: 'demo1234', salt: `seed-${s.id}` })));
  return db;
}
const snapshot = db => [db.state.staff.length, db.state.audit.length];

test('sha256 matches known vectors', () => {
  assert.equal(sha256(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(sha256('a'.repeat(1000)), '41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3');
  assert.equal(sha256('é'), '4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c'); // UTF-8 encoded
});

test('sha256 agrees with node:crypto across block boundaries', async () => {
  const { createHash } = await import('node:crypto');
  for (let n = 0; n <= 130; n++) {
    const text = 'x'.repeat(n);
    assert.equal(sha256(text), createHash('sha256').update(text).digest('hex'), `length ${n}`);
  }
  for (const n of [1, 7, 8, 13, 50, 200]) {
    const text = 'é😀中'.repeat(n); // 9 UTF-8 bytes per repeat
    assert.equal(sha256(text), createHash('sha256').update(text).digest('hex'), `multi-byte x${n}`);
  }
});

test('hashPassword is the salted sha256', () => {
  assert.equal(hashPassword('pw', 's1'), sha256('s1:pw'));
});

test('signIn with correct ID and password returns the public staff record', () => {
  const db = seedAccounts();
  const a = signIn(db, 'D1001', 'demo1234');
  assert.deepEqual(a, { id: 'doc-1', loginId: 'D1001', name: 'Dr. Aldous Quill', role: 'doctor' });
  assert.equal(db.state.audit.at(-1).action, 'signIn');
  assert.equal(db.state.audit.at(-1).summary, 'Signed in');
  assert.equal(db.state.audit.at(-1).actor.name, 'Dr. Aldous Quill');
  assert.equal(db.state.audit.at(-1).patientId, null);
});

test('the theatre accounts sign in', () => {
  const db = seedAccounts();
  for (const [loginId, id, name, role] of [
    ['S7001', 'sur-1', 'Dr. Orrin Vance', 'surgeon'],
    ['S7002', 'sur-2', 'Dr. Petra Sollis', 'surgeon'],
    ['A8001', 'ana-1', 'Dr. Linus Carrow', 'anaesthetist'],
    ['T8101', 'thn-1', 'Nurse Wren Hollow', 'theatre_nurse'],
  ]) assert.deepEqual(signIn(db, loginId, 'demo1234'), { id, loginId, name, role });
});

test('the second demo doctor signs in', () => {
  assert.deepEqual(signIn(seedAccounts(), 'D1002', 'demo1234'), { id: 'doc-2', loginId: 'D1002', name: 'Dr. Juno Harrow', role: 'doctor' });
});

test('signIn trims and ignores case of the ID', () => {
  const db = seedAccounts();
  assert.equal(signIn(db, '  d1001 ', 'demo1234')?.id, 'doc-1');
});

test('signIn with a wrong password or unknown ID returns null and audits the attempt', () => {
  const db = seedAccounts();
  assert.equal(signIn(db, 'D1001', 'Demo1234'), null);
  assert.equal(signIn(db, 'X9999', 'demo1234'), null);
  const last = db.state.audit.at(-1);
  assert.equal(last.action, 'signInFailed');
  assert.deepEqual(last.actor, { name: 'Unknown', role: 'none' });
  assert.equal(last.summary, 'Failed sign-in for an unknown ID');
});

test('a wrong password for a known ID logs that ID', () => {
  const db = seedAccounts();
  assert.equal(signIn(db, ' d1001 ', 'wrong'), null);
  assert.equal(db.state.audit.at(-1).summary, 'Failed sign-in for ID D1001');
});

test('text typed as an unknown ID is not stored anywhere', () => {
  const db = seedAccounts();
  assert.equal(signIn(db, 'Secret-Zebra-77', ''), null);
  assert.equal(db.state.audit.at(-1).action, 'signInFailed');
  assert.ok(!JSON.stringify(db.state).toUpperCase().includes('SECRET-ZEBRA-77'));
});

test('consultant sign-in carries specialty', () => {
  assert.equal(signIn(seedAccounts(), 'C6002', 'demo1234').specialty, 'Nephrology');
});

test('signOut is audited', () => {
  const db = seedAccounts();
  signOut(db, DOC);
  const last = db.state.audit.at(-1);
  assert.equal(last.action, 'signOut');
  assert.equal(last.summary, 'Signed out');
});

test('admin adds staff who can then sign in', () => {
  const db = seedAccounts();
  const s = addStaff(db, ADMIN, { name: 'Nurse Ola Brant', role: 'nurse', loginId: 'n2002', password: 'pw-ola' });
  assert.equal(s.loginId, 'N2002');
  assert.equal(db.state.audit.at(-1).action, 'addStaff');
  assert.equal(db.state.audit.at(-1).summary, 'Added Nurse Ola Brant (nurse), ID N2002');
  assert.equal(signIn(db, 'N2002', 'pw-ola').id, s.id);
  assert.equal(findStaff(db, s.id).name, 'Nurse Ola Brant');
  assert.equal(listStaff(db).at(-1).id, s.id);
});

test('added consultant keeps specialty; other roles drop it', () => {
  const db = seedAccounts();
  const c = addStaff(db, ADMIN, { name: 'Dr. C', role: 'consultant', specialty: 'Cardiology', loginId: 'C7001', password: 'p' });
  const n = addStaff(db, ADMIN, { name: 'N', role: 'nurse', specialty: 'Cardiology', loginId: 'N7001', password: 'p' });
  assert.equal(c.specialty, 'Cardiology');
  assert.ok(!('specialty' in n));
});

test('addStaff rejects a duplicate ID and adds nothing', () => {
  const db = seedAccounts();
  const before = snapshot(db);
  assert.throws(() => addStaff(db, ADMIN, { name: 'X', role: 'doctor', loginId: 'd1001', password: 'p' }), /Staff ID D1001 is already in use/);
  assert.deepEqual(snapshot(db), before);
});

test('addStaff validates fields', () => {
  const db = seedAccounts();
  const before = snapshot(db);
  const good = { name: 'X', role: 'doctor', loginId: 'Z100', password: 'p' };
  const bad = [
    [{ name: '  ' }, /Name is required/],
    [{ role: 'janitor' }, /Unknown role/],
    [{ role: 'consultant' }, /Specialty is required/],
    [{ role: 'consultant', specialty: 'Astrology' }, /Specialty is required/],
    [{ loginId: 'A 1' }, /Staff ID must be 3–12 letters or digits/],
    [{ loginId: 'AB' }, /Staff ID must be 3–12 letters or digits/],
    [{ loginId: 'A'.repeat(13) }, /Staff ID must be 3–12 letters or digits/],
    [{ password: '' }, /Password is required/],
  ];
  for (const [change, error] of bad) assert.throws(() => addStaff(db, ADMIN, { ...good, ...change }), error);
  assert.deepEqual(snapshot(db), before);
});

test('only admin may add staff or reset passwords', () => {
  const db = seedAccounts();
  const before = [snapshot(db), JSON.stringify(db.state.staff)];
  assert.throws(() => addStaff(db, DOC, { name: 'X', role: 'nurse', loginId: 'Z100', password: 'p' }), /Not permitted/);
  assert.throws(() => resetPassword(db, NURSE, 'doc-1', 'x'), /Not permitted/);
  assert.deepEqual([snapshot(db), JSON.stringify(db.state.staff)], before);
});

test('resetPassword changes the password; old one stops working', () => {
  const db = seedAccounts();
  resetPassword(db, ADMIN, 'nur-1', 'newpass');
  assert.equal(db.state.audit.at(-1).action, 'resetPassword');
  assert.equal(db.state.audit.at(-1).summary, 'Reset password for Nurse Brindle Fenn');
  assert.equal(signIn(db, 'N2001', 'demo1234'), null);
  assert.equal(signIn(db, 'N2001', 'newpass').id, 'nur-1');
  const before = [snapshot(db), JSON.stringify(db.state.staff)];
  assert.throws(() => resetPassword(db, ADMIN, 'nope', 'x'), /Staff member not found/);
  assert.throws(() => resetPassword(db, ADMIN, 'nur-1', ''), /Password is required/);
  assert.deepEqual([snapshot(db), JSON.stringify(db.state.staff)], before);
});

test('passwords never appear in state, audit or listStaff', () => {
  const db = seedAccounts();
  addStaff(db, ADMIN, { name: 'Lab Tech Q', role: 'lab', loginId: 'L4002', password: 'Secret-Zebra-77' });
  resetPassword(db, ADMIN, 'lab-1', 'Other-Okapi-55');
  const dump = JSON.stringify(db.state) + JSON.stringify(listStaff(db));
  assert.ok(!dump.includes('Secret-Zebra-77') && !dump.includes('Other-Okapi-55') && !dump.includes('demo1234'));
  assert.ok(listStaff(db).every(s => !('hash' in s) && !('salt' in s)));
});
