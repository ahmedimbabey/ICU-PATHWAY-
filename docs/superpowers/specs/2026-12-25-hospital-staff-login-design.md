# Hospital prototype: staff ID and password sign-in — short design

**Status:** approved by the user (2026-12-25). A small change to the existing
hospital prototype (`hospital/`), see
`2026-12-20-hospital-system-prototype-design.md`.

## Intent

Every staff member has their own ID and password. Only a correct pair gets
into the app, and the person is then in their own role (doctor, nurse,
pharmacist, lab, radiology, consultant, admin). This replaces the open
"pick a person" screen and the "Switch role" button, so every note, order
and dose is signed by whoever actually signed in.

## Goals

- Sign-in page as the first screen: **Staff ID**, **Password**, **Sign in**.
  A wrong pair shows "Incorrect ID or password" and lets them try again.
- Each of the 9 sample staff has an ID (e.g. `D1001`) and a demo password.
  A "Demo accounts" note under the form lists them so testers can try
  every role.
- After sign-in the person lands on their usual screen. The top bar shows
  name and role; **Sign out** replaces "Switch role". Closing the tab
  signs them out (session only).
- Admin gets a **Staff** page: add a staff member (name, role, specialty
  for consultants, ID, password) and reset anyone's password.
- The audit log records every sign-in, sign-out and failed sign-in (with
  the ID that was tried).

## Non-goals and anti-goals

- **Not real security.** The app has no server; accounts and the password
  check live in the browser. Anyone who reads the site's files can get
  in. The sign-in page and README say so. A real system needs a server
  that holds the accounts — out of scope.
- No password rules, lockout, "forgot password" or emails.
- Accounts stay per browser, like all other prototype data.

## Approaches

1. **Fixed accounts in code** — IDs and passwords next to the staff list.
   Simplest, but the admin can't add staff or reset a password.
2. **Accounts in the saved data (picked)** — the staff list moves into the
   app's saved data, seeded with the 9 sample staff, so the admin Staff
   page can add people and reset passwords. "Reset demo data" brings back
   the 9 sample accounts.
3. **A real login server** — the only way to truly keep outsiders out, but
   it is a different, much larger build.

The user approved approach 2 as part of the design above.

## Decisions (builder's calls, stated to the user)

- Passwords are stored as a salted SHA-256 hash (Web Crypto), never as
  plain text in saved data, so they don't show up in the audit or a
  storage dump. This is hygiene, not security.
- IDs are case-insensitive and trimmed; passwords are exact.
- A new staff ID must not already be in use.
- Saved data from the previous build (no staff list) is replaced with
  fresh demo data on first load — the existing "invalid stored data →
  reseed" rule.
- Demo IDs: doctor D1001, nurse N2001, pharmacist P3001, lab L4001,
  radiology R5001, admin A9001, consultants C6001 (Cardiology), C6002
  (Nephrology), C6003 (Infectious Diseases). Demo password for all:
  `demo1234`.

## Left to the builder

Module layout, exact page styling (match the existing pages), test split.
