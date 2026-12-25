# Hospital record prototype

A browser-only, clickable prototype that follows sample patients from admission to discharge across the ER, Medical Ward and ICU: doctor and nursing notes, vitals, labs, radiology, consultations, pharmacy (with verification before the MAR), department order queues, and per-unit care bundles with compliance reporting.

> **Prototype — sample data only, not for clinical use.** This text is shown on every screen. All patients and staff are fictional.

There is no build step and no dependencies. Data lives in your browser (`localStorage`); there is no server-side storage.

## Open it locally

From the repository root:

```
python3 -m http.server 8000
```

Then open <http://localhost:8000/hospital/>. (ES modules need http, not `file://`.)

## Roles

Sign in with a staff ID and password; what you can do depends on the account's role. Use **Sign out** in the top bar to change person. Demo accounts (also listed on the sign-in page) start with the password `demo1234` (Reset demo data restores it):

| Staff ID | Name | Role |
|---|---|---|
| D1001 | Dr. Aldous Quill | Doctor |
| N2001 | Nurse Brindle Fenn | Nurse |
| P3001 | Pharm. Corva Lund | Pharmacist |
| L4001 | Lab Tech Dorin Vale | Laboratory |
| R5001 | Dr. Elara Moss (Radiology) | Radiology |
| A9001 | Admin Fenwick Rook | Admin |
| C6001 | Dr. Gideon Marsh | Consultant — Cardiology |
| C6002 | Dr. Hester Wynn | Consultant — Nephrology |
| C6003 | Dr. Ignatius Thorn | Consultant — Infectious Diseases |

The admin has a **Staff** page to add staff and reset passwords.

| Role | What they do |
|---|---|
| Doctor | Admit, transfer and discharge; doctor notes; place orders; record vitals; tick bundle items and start/end events |
| Nurse | Nursing notes; record vitals; give doses on the MAR; tick bundle items and start/end events |
| Pharmacist | Pharmacy queue: verify or reject medication orders (allergy warnings shown) |
| Lab | Lab queue: enter results |
| Radiology | Radiology queue: write reports |
| Consultant | Consult queue: reply to consultation requests (per specialty) |
| Admin | Admit and transfer patients; view the audit log; manage staff accounts |

Everyone can read charts and the compliance page. The audit page is admin-only.

## Reset demo data

Click **Reset demo data** in the top bar (confirm) to discard all changes and reload the sample patients.

## Editing the care bundles

Bundles are defined in `src/data/bundles.js`; no other code needs to change. Each entry in `BUNDLES`:

- `id` — unique short id (used in stored data and compliance).
- `name` — shown in the UI.
- `units` — where it applies: any of `'er'`, `'ward'`, `'icu'`.
- `trigger` — `'admission'` (starts when the patient arrives in one of its units) or `{ event: '<id>' }` (starts when a doctor or nurse starts that event; ids come from `EVENT_TYPES`).
- `frequency` — `'shift'` (07:00–19:00 and 19:00–07:00, local time), `'daily'` (07:00–07:00) or `'once'`.
- `dueMinutes` — for `'once'` bundles: minutes after start by which the items are due.
- `pathway` — optional pathway id; the bundle then links to `../#/p/<pathway>` in the main app.
- `status` — must stay `'draft'` until the bundle is clinically signed off. The UI shows a "Draft" tag.
- `items` — checklist `[{ id, text }]`; item ids are unique within the bundle.

Removing or renaming bundles is safe for the sample data: stored entries for bundles that no longer exist are ignored. If you change a bundle's `id`, old ticks for it no longer count.

**Adding an event type:** add `{ id, label }` to `EVENT_TYPES` in the same file, then use that `id` as `trigger: { event: id }` on one or more bundles.

## Tests

```
cd hospital && npm test            # domain tests (node --test)
node hospital/tests/e2e/smoke.mjs  # browser smoke test (needs Playwright + Chromium; run from the repo root)
```

## Known limits

- Data is stored per device and browser (`localStorage`); clearing site data erases it. If storage is blocked or full, a warning is shown and changes are lost when the page closes.
- Sign-in is a demo: there is no server, so the accounts and the password check are in the browser and anyone who reads the site's files can get in. Accounts are per browser; Reset demo data restores the 9 demo accounts and removes added ones.
- Bundle contents are drafts and placeholders. Not for clinical use.
- The pathways app's service worker (site root) may serve the pathways page instead of the hospital app on a very slow or offline connection for returning pathways users; reload when online.
