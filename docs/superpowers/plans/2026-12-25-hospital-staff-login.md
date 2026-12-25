# Hospital Staff Sign-in Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the open "pick a person" screen with a staff ID + password sign-in, add Sign out, and give the admin a Staff page to add staff and reset passwords.

**Architecture:** Accounts move into the app's saved state (`state.staff`), seeded from the 9 sample staff. A new domain module `src/domain/staff.js` does sign-in, sign-out, add and reset through `db.commit` (so each is audited). Passwords are stored as salted SHA-256 hex from a small synchronous SHA-256 in `src/sha256.js` (sync so `buildSeed` and tests stay synchronous). The UI swaps the picker for a sign-in form and adds a `/staff` route.

**Tech Stack:** Plain ES modules in `hospital/`, no build, no dependencies; Node 22 `node:test`; Playwright smoke (`node hospital/tests/e2e/smoke.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-25-hospital-staff-login-design.md` (and the base prototype spec `docs/superpowers/specs/2026-12-20-hospital-system-prototype-design.md`).

## Global Constraints

- Only files under `hospital/` (and this plan/spec) change. The root pathways app is untouched.
- No dependencies, no build step. UI text only via `el({ text })` / `textContent` — never `innerHTML`.
- Every `<form>` has a `submit` listener that calls `preventDefault()`.
- Passwords never appear in plain text in saved state, the audit log, or any summary string.
- Demo IDs (exact): doc-1 `D1001`, nur-1 `N2001`, pha-1 `P3001`, lab-1 `L4001`, rad-1 `R5001`, adm-1 `A9001`, con-card `C6001`, con-neph `C6002`, con-id `C6003`. Demo password for all: `demo1234`.
- Error copy (exact): wrong pair → `Incorrect ID or password`.
- Sign-in page note (exact): `Demo sign-in only: this prototype has no server, so it cannot keep people out.`
- Staff IDs are trimmed and upper-cased before lookup and storage; passwords are compared exactly.
- Every commit ends with the trailer lines:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` and
  `Claude-Session: https://claude.ai/code/session_01CfArBQsdCopEqFFCaspNgU`.

## Review Focus

1. **Saved data from the previous build** (no `staff` array) → the app reseeds on load instead of crashing; the 9 demo accounts work. (Task 1 test `load reseeds state without a staff array`.)
2. **ID typed with spaces or lower case** (`" d1001 "`) → signs in. (Task 1 test.)
3. **Session pointing at an account that no longer exists** (staff added, signed in, then Reset demo data) → back to the sign-in page, no error screen. (Task 2 smoke step.)
4. **Duplicate staff ID on add** (`d1001` when D1001 exists) → error `Staff ID D1001 is already in use`, nothing added, no audit entry. (Task 1 test.)
5. **Password leakage** → no state field, audit summary or `listStaff` result contains the password text. (Task 1 test.)

---

### Task 1: Accounts, password hashing and sign-in in the domain

**Files:**
- Create: `hospital/src/sha256.js`, `hospital/src/domain/staff.js`, `hospital/tests/staff.test.js`
- Modify: `hospital/src/db.js` (add `staff: []` to `emptyState`), `hospital/src/roles.js` (add `loginId` to each STAFF entry; add `manageStaff: ['admin']` to the permission matrix), `hospital/src/seed.js` (fill `state.staff`), `hospital/tests/db.test.js`, `hospital/tests/roles.test.js`, `hospital/tests/seed.test.js`

**Interfaces:**
- Consumes: `createDb`, `db.commit(actor, action, patientId, summary, mutate)`, `db.id(prefix)`, `assertCan(actor, action)`, `ROLES`, `STAFF`, `SPECIALTIES` (from `src/domain/catalog.js`).
- Produces:
  - `sha256(text: string) -> string` (lowercase hex, UTF-8 input) in `src/sha256.js`.
  - `hashPassword(password: string, salt: string) -> string` = `sha256(salt + ':' + password)`.
  - `makeAccount({ id, loginId, name, role, specialty?, password, salt }) -> account` — stored shape `{ id, loginId, name, role, specialty?, salt, hash }`.
  - `publicStaff(account) -> { id, loginId, name, role, specialty? }` (no salt/hash). This is the **actor** object the rest of the app uses.
  - `listStaff(db) -> publicStaff[]` in stored order.
  - `findStaff(db, id: string) -> publicStaff | null` (by internal id, e.g. `doc-1`).
  - `signIn(db, loginId: string, password: string) -> publicStaff | null`. Audits `signIn` (actor = the account, summary `Signed in`) or `signInFailed` (actor `{ name: 'Unknown', role: 'none' }`, summary `Failed sign-in for ID <normalised id>`).
  - `signOut(db, actor) -> void`. Audits `signOut`, summary `Signed out`.
  - `addStaff(db, actor, { name, role, specialty, loginId, password }) -> publicStaff`. `assertCan(actor, 'manageStaff')`. Audits `addStaff`, summary `Added <name> (<role>), ID <loginId>`.
  - `resetPassword(db, actor, id: string, password: string) -> void`. `assertCan(actor, 'manageStaff')`. Audits `resetPassword`, summary `Reset password for <name>`.
  - All audit entries here have `patientId: null`.

- [ ] **Step 1: Write the failing tests** in `hospital/tests/staff.test.js` (use `makeDb`, `ADMIN`, `DOC`, `NURSE` from `tests/helpers.js`; give `makeDb` accounts by pushing `makeAccount(...)` results into `db.state.staff` in a `seedAccounts(db)` helper inside the test file, using STAFF + `demo1234`):

```js
test('sha256 matches known vectors', () => {
  assert.equal(sha256(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(sha256('a'.repeat(1000)).length, 64);
  assert.equal(sha256('é'), sha256('\u00e9')); // UTF-8 encoded
});
test('signIn with correct ID and password returns the public staff record', () => {
  const a = signIn(db, 'D1001', 'demo1234');
  assert.deepEqual(a, { id: 'doc-1', loginId: 'D1001', name: 'Dr. Aldous Quill', role: 'doctor' });
  assert.equal(db.state.audit.at(-1).action, 'signIn');
  assert.equal(db.state.audit.at(-1).actor.name, 'Dr. Aldous Quill');
});
test('signIn trims and ignores case of the ID', () => {
  assert.equal(signIn(db, '  d1001 ', 'demo1234')?.id, 'doc-1');
});
test('signIn with a wrong password or unknown ID returns null and audits the attempt', () => {
  assert.equal(signIn(db, 'D1001', 'Demo1234'), null);
  assert.equal(signIn(db, 'X9999', 'demo1234'), null);
  const last = db.state.audit.at(-1);
  assert.equal(last.action, 'signInFailed');
  assert.equal(last.summary, 'Failed sign-in for ID X9999');
});
test('consultant sign-in carries specialty', () => {
  assert.equal(signIn(db, 'C6002', 'demo1234').specialty, 'Nephrology');
});
test('signOut is audited', () => { /* signOut(db, DOC) → last audit action 'signOut' */ });
test('admin adds staff who can then sign in', () => {
  const s = addStaff(db, ADMIN, { name: 'Nurse Ola Brant', role: 'nurse', loginId: 'n2002', password: 'pw-ola' });
  assert.equal(s.loginId, 'N2002');
  assert.equal(signIn(db, 'N2002', 'pw-ola').id, s.id);
  assert.equal(findStaff(db, s.id).name, 'Nurse Ola Brant');
});
test('addStaff rejects a duplicate ID and adds nothing', () => {
  const before = [db.state.staff.length, db.state.audit.length];
  assert.throws(() => addStaff(db, ADMIN, { name: 'X', role: 'doctor', loginId: 'd1001', password: 'p' }), /Staff ID D1001 is already in use/);
  assert.deepEqual([db.state.staff.length, db.state.audit.length], before);
});
test('addStaff validates fields', () => {
  // each throws, nothing added:
  // name '  '            → /Name is required/
  // role 'janitor'       → /Unknown role/
  // consultant, no specialty or one not in SPECIALTIES → /Specialty is required/
  // loginId 'A 1' or 'AB' or 13 chars → /Staff ID must be 3–12 letters or digits/
  // password ''          → /Password is required/
});
test('only admin may add staff or reset passwords', () => {
  assert.throws(() => addStaff(db, DOC, { name: 'X', role: 'nurse', loginId: 'Z100', password: 'p' }), /Not permitted/);
  assert.throws(() => resetPassword(db, NURSE, 'doc-1', 'x'), /Not permitted/);
});
test('resetPassword changes the password; old one stops working', () => {
  resetPassword(db, ADMIN, 'nur-1', 'newpass');
  assert.equal(signIn(db, 'N2001', 'demo1234'), null);
  assert.equal(signIn(db, 'N2001', 'newpass').id, 'nur-1');
  assert.throws(() => resetPassword(db, ADMIN, 'nope', 'x'), /Staff member not found/);
  assert.throws(() => resetPassword(db, ADMIN, 'nur-1', ''), /Password is required/);
});
test('passwords never appear in state, audit or listStaff', () => {
  addStaff(db, ADMIN, { name: 'Lab Tech Q', role: 'lab', loginId: 'L4002', password: 'Secret-Zebra-77' });
  resetPassword(db, ADMIN, 'lab-1', 'Other-Okapi-55');
  const dump = JSON.stringify(db.state) + JSON.stringify(listStaff(db));
  assert.ok(!dump.includes('Secret-Zebra-77') && !dump.includes('Other-Okapi-55') && !dump.includes('demo1234'));
  assert.ok(listStaff(db).every(s => !('hash' in s) && !('salt' in s)));
});
```

Add to `tests/db.test.js`: `load reseeds state without a staff array` — store `JSON.stringify({ ...emptyState(), staff: undefined })` (i.e. an otherwise valid v1 state missing `staff`), create the db with a seed spy, assert the seed ran.
Add to `tests/seed.test.js`: the seed has 9 accounts whose `loginId`s are exactly the Global Constraints list, and `signIn(db, 'A9001', 'demo1234')` succeeds on a db created from `buildSeed`.
Add to `tests/roles.test.js`: every STAFF entry has a unique `loginId`; `can('admin','manageStaff')` true, `can('doctor','manageStaff')` false.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd hospital && npm test`
Expected: FAIL — `Cannot find module '../src/domain/staff.js'` / `sha256.js`, and the new db/seed/roles assertions fail.

- [ ] **Step 3: Implement `sha256(text)` in `hospital/src/sha256.js`** — standard FIPS 180-4 SHA-256 over `new TextEncoder().encode(text)`, returning lowercase hex. No async, no `crypto.subtle`.

- [ ] **Step 4: Implement `hospital/src/domain/staff.js`** with the signatures above. Salt for `addStaff`/`resetPassword` = `db.id('salt')` inside the commit's mutate (unique per write; hygiene only). Seed salts = `seed-<id>`. Validation order: permission, name, role, specialty (consultant only; must be in `SPECIALTIES`), loginId format `/^[A-Z0-9]{3,12}$/` after normalising, uniqueness, password non-empty. Validation happens before `db.commit` so a rejected add writes no audit entry. Unknown staff → `Staff member not found`. New internal ids: `db.id('staff')`.

- [ ] **Step 5: Wire state and seed** — add `staff: []` to `emptyState()` in `db.js` (the existing `isValid` then reseeds old saved data). Add `loginId` to each STAFF entry in `roles.js` and `manageStaff: ['admin']` to the matrix. In `buildSeed`, before any commit, set `db.state.staff = STAFF.map(s => makeAccount({ ...s, password: 'demo1234', salt: `seed-${s.id}` }))`.

- [ ] **Step 6: Run tests to verify they pass**

Run: `cd hospital && npm test`
Expected: all pass (111 existing + new), 0 fail.

- [ ] **Step 7: Commit**

```bash
git add hospital/src/sha256.js hospital/src/domain/staff.js hospital/src/db.js hospital/src/roles.js hospital/src/seed.js hospital/tests/staff.test.js hospital/tests/db.test.js hospital/tests/roles.test.js hospital/tests/seed.test.js
git commit -m "Add staff accounts with hashed passwords and audited sign-in"
```

---

### Task 2: Sign-in page, Sign out, Staff page

**Files:**
- Create: `hospital/src/ui/staff.js`
- Modify: `hospital/src/ui/app.js`, `hospital/src/ui/admin.js` (attending list), `hospital/styles.css` (only if needed), `hospital/tests/e2e/smoke.mjs`, `hospital/README.md`

**Interfaces:**
- Consumes (Task 1): `signIn`, `signOut`, `findStaff`, `listStaff`, `addStaff`, `resetPassword`, `can(role, 'manageStaff')`, `STAFF[].loginId`, `SPECIALTIES`; UI helpers `el`, `clear`, `runAction`, `showError` from `src/ui/dom.js`.
- Produces: route `/staff` → `staffView(ctx, root)`; sign-in form element ids `#login-id`, `#login-password`, submit button text `Sign in`, error element `#login-error` (`role="alert"`); top-bar button text `Sign out`; nav link text `Staff` (admin only).

- [ ] **Step 1: Update the smoke test first.** Add a helper `signInAs(page, loginId, password = 'demo1234')` (go to `#/` if not there, fill `#login-id`/`#login-password`, click `button:has-text("Sign in")`, wait for `#topbar button:has-text("Sign out")`) and `signOut(page)` (click `Sign out`, wait for `#login-id`). Replace every `button[data-staff=…]` click and every `Switch role` click with these, mapping internal ids to the demo IDs. Replace the step `role picker lists 9 staff` with `sign-in page shows demo accounts and rejects a wrong password`: the demo accounts list has 9 rows; fill `D1001` / `wrong`, submit, `#login-error` text equals `Incorrect ID or password`, URL still `#/`. Add, before the final step, `admin adds a staff member who can sign in; reset returns to sign-in`: sign in `A9001`, open `Staff`, add `Nurse Smoke Tester`, role nurse, ID `N2999`, password `smoke-pw`; sign out; sign in `N2999` / `smoke-pw` lands on `#/unit/icu`; click Reset demo data (accept dialog); expect `#login-id` visible (the account is gone).

- [ ] **Step 2: Run the smoke test to verify it fails**

Run: `node hospital/tests/e2e/smoke.mjs`
Expected: FAIL at the first sign-in step (`#login-id` not found).

- [ ] **Step 3: Sign-in page in `app.js`** — replace `pickerView` with `signInView(ctx, root)`: heading `Sign in`; form with labelled `Staff ID` (`#login-id`, `autocomplete="username"`, `autocapitalize="characters"`) and `Password` (`#login-password`, `type="password"`, `autocomplete="current-password"`); `Sign in` submit button; empty `#login-error` (`role="alert"`). On submit (`preventDefault`): `signIn(ctx.db, …)`; on null show `Incorrect ID or password` and clear the password field; on success store the actor's internal id in sessionStorage (existing `ACTOR_KEY`) and `goHome()`. Below the form: the exact "Demo sign-in only…" note, then a "Demo accounts" table built from `STAFF` (Staff ID, Name, Role — `Consultant — <specialty>` for consultants) and the line `Password for all demo accounts: demo1234`.

- [ ] **Step 4: Session and top bar in `app.js`** — `ctx.actor = findStaff(ctx.db, getActorId())` (an id that no longer exists → null → sign-in page; clear the stale session id). Replace `Switch role` with `Sign out`: `signOut(ctx.db, ctx.actor)`, clear the session id, `goHome()`. Add nav link `/staff` → `Staff` when `can(actor.role, 'manageStaff')`. Register `registerRoute('/staff', staffView)`. Update the file's header comment ("role picker" → "sign-in").

- [ ] **Step 5: Staff page in `src/ui/staff.js`** — non-admins see `Not permitted` (same pattern as the audit page). Admins see: a table of `listStaff` (Staff ID, Name, Role/specialty, and a `Reset password` button that reveals an inline password input + `Save` in that row, using `runAction` so errors show inline and success re-renders with a status line `Password reset for <name>`); then an `Add staff member` form: Name, Role (select from `ROLES`), Specialty (select from `SPECIALTIES`, shown only when role is consultant), Staff ID, Password, `Add staff` button, via `runAction` → `addStaff`, then re-render. Both forms `preventDefault` on submit. Password inputs are `type="password"` with `autocomplete="new-password"`.

- [ ] **Step 6: Attending list in `admin.js`** — the admit form's attending select uses `listStaff(ctx.db).filter(s => s.role === 'doctor')` instead of `STAFF`, so doctors added on the Staff page appear.

- [ ] **Step 7: README** — rewrite the "Roles" intro: sign in with a staff ID and password; table of the 9 demo IDs with the shared password `demo1234`; **Sign out** to change person; admin's Staff page (add staff, reset passwords); add Admin row text "manage staff accounts". Under Known limits: "Sign-in is a demo: there is no server, so the accounts and the password check are in the browser and anyone who reads the site's files can get in. Accounts are per browser; Reset demo data restores the 9 demo accounts and removes added ones."

- [ ] **Step 8: Run everything**

Run: `cd hospital && npm test && node tests/e2e/smoke.mjs`
Expected: unit tests all pass; every smoke step prints `ok`.

- [ ] **Step 9: Commit**

```bash
git add hospital/src/ui/app.js hospital/src/ui/staff.js hospital/src/ui/admin.js hospital/styles.css hospital/tests/e2e/smoke.mjs hospital/README.md
git commit -m "Replace role picker with staff sign-in; add Sign out and admin Staff page"
```
