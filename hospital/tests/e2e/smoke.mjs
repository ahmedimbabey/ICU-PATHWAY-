// Browser smoke test. Run: node hospital/tests/e2e/smoke.mjs
// Later tasks append entries to STEPS (name + async fn({ page, check })).
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import http from 'node:http';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PORT = 8765;
const URL_ = `http://127.0.0.1:${PORT}/hospital/`;

const sleep = ms => new Promise(r => setTimeout(r, ms));
function ping(anyStatus = false) {
  return new Promise(res => {
    const req = http.get(URL_, r => { r.resume(); res(anyStatus || r.statusCode === 200); });
    req.on('error', () => res(false));
  });
}
function check(cond, msg) { if (!cond) throw new Error(msg); }

async function signInAs(page, loginId, password = 'demo1234') {
  if (!(await page.locator('#login-id').count())) await page.goto(URL_ + '#/');
  await page.fill('#login-id', loginId);
  await page.fill('#login-password', password);
  await page.click('button:has-text("Sign in")');
  await page.waitForSelector('#topbar button:has-text("Sign out")');
}

// Draws a zig-zag on a signature pad with the mouse.
async function draw(page, pad) {
  const canvas = pad.locator('canvas');
  await canvas.evaluate(c => c.scrollIntoView({ block: 'center' }));
  const box = await canvas.boundingBox();
  const at = (x, y) => [box.x + box.width * x, box.y + box.height * y];
  await page.mouse.move(...at(0.1, 0.5));
  await page.mouse.down();
  for (const [x, y] of [[0.25, 0.2], [0.4, 0.8], [0.55, 0.3], [0.7, 0.7], [0.9, 0.4]]) await page.mouse.move(...at(x, y), { steps: 4 });
  await page.mouse.up();
}

const idByName = (page, name) => page.evaluate(n => window.__hospital.db.state.patients.find(p => p.name === n).id, name);

// Plans a procedure through the domain, as the signed-in doctor, and opens the patient's Procedures tab.
async function planOnTab(page, patientId, input) {
  const procId = await page.evaluate(async ({ patientId, input }) => {
    const { db } = window.__hospital;
    const { planProcedure } = await import('/hospital/src/domain/procedures.js');
    const actor = db.state.staff.find(s => s.id === 'doc-1');
    return planProcedure(db, actor, patientId, { urgency: 'Elective', indication: 'Smoke', ...input }).id;
  }, { patientId, input });
  await page.goto(URL_ + '#/');
  await page.goto(URL_ + `#/patient/${patientId}/procedures`);
  return page.locator(`[data-procedure="${procId}"]`);
}

async function signOut(page) {
  await page.click('#topbar button:has-text("Sign out")');
  await page.waitForSelector('#login-id');
}

async function noStrayValues(page, where) {
  const text = await page.locator('#app').innerText();
  check(!/\b(null|undefined|NaN)\b/.test(text), `bad text on the ${where}`);
}

async function noSidewaysScroll(page, where) {
  const size = page.viewportSize();
  await page.setViewportSize({ width: 360, height: 800 });
  check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${where} scrolls sideways`);
  await page.setViewportSize(size);
}

export const STEPS = [
  ['banner is shown', async ({ page }) => {
    const t = await page.locator('#banner').innerText();
    check(t.includes('Prototype — sample data only, not for clinical use'), `banner text missing: ${t}`);
  }],
  ['sign-in page shows demo accounts and rejects a wrong password', async ({ page }) => {
    await page.goto(URL_ + '#/');
    await page.waitForSelector('#login-id');
    check(await page.locator('table.accounts tbody tr').count() === 16, 'expected 16 demo accounts');
    await page.fill('#login-id', 'D1001');
    await page.fill('#login-password', 'wrong');
    await page.click('button:has-text("Sign in")');
    await page.waitForSelector('#login-error:has-text("Incorrect")');
    check(await page.locator('#login-error').innerText() === 'Incorrect ID or password', 'wrong error text');
    check(await page.inputValue('#login-password') === '', 'password field not cleared');
    check(page.url().endsWith('#/'), `expected sign-in route, got ${page.url()}`);
  }],
  ['nurse sees ICU board with 4 rows', async ({ page }) => {
    await signInAs(page, 'N2001');
    await page.waitForSelector('table.board tbody tr');
    check(page.url().endsWith('#/unit/icu'), `expected ICU route, got ${page.url()}`);
    const n = await page.locator('table.board tbody tr').count();
    check(n === 4, `expected 4 ICU rows, got ${n}`);
  }],
  ['admit then reset restores sample data', async ({ page }) => {
    const count = () => page.evaluate(() => window.__hospital.db.state.patients.length);
    const before = await count();
    await page.evaluate(async () => {
      const { admitPatient } = await import('/hospital/src/domain/patients.js');
      const { STAFF } = await import('/hospital/src/roles.js');
      admitPatient(window.__hospital.db, STAFF.find(s => s.id === 'adm-1'), {
        name: 'Smoke Test', sex: 'M', dob: '1980-01-01', diagnosis: 'Test', attending: 'Dr. Aldous Quill', unit: 'er', bed: 'ER6',
      });
    });
    check(await count() === before + 1, 'admit did not add a patient');
    page.once('dialog', d => d.accept());
    await page.click('text=Reset demo data');
    await page.waitForFunction(b => window.__hospital.db.state.patients.length === b, before);
    await page.waitForSelector('table.board tbody tr');
    const rows = await page.locator('table.board tbody tr').count();
    check(rows === 4, `expected 4 ICU rows after reset, got ${rows}`);
    check(await page.evaluate(() => !window.__hospital.db.state.patients.some(p => p.name === 'Smoke Test')), 'extra patient still present');
  }],
  ['doctor adds a progress note and an addendum', async ({ page }) => {
    await signOut(page);
    await signInAs(page, 'D1001');
    await page.waitForSelector('table.board tbody tr');
    await page.locator('table.board tbody tr td.name a').first().click();
    await page.waitForSelector('[data-testid="chart-header"]');
    await page.click('a:has-text("Doctor notes")');
    await page.selectOption('#note-type', 'progress');
    await page.fill('#note-text', 'Smoke progress note\nsecond line');
    await page.click('button:has-text("Sign note")');
    await page.waitForSelector('.note:has-text("Smoke progress note")');
    const note = page.locator('.note:has-text("Smoke progress note")').first();
    check((await note.innerText()).includes('Dr. Aldous Quill'), 'author missing on note');
    await note.locator('button:has-text("Add addendum")').click();
    await note.locator('textarea').fill('Smoke addendum text');
    await note.locator('button:has-text("Sign addendum")').click();
    await page.waitForSelector('.note .addendum:has-text("Smoke addendum text")');
  }],
  ['doctor saves a draft, it is private, then signs it', async ({ page }) => {
    const chartUrl = page.url();
    await page.fill('#note-text', 'Draft smoke text');
    await page.click('button:has-text("Save draft")');
    await page.waitForSelector('.drafts:has-text("Draft smoke text")');
    check(await page.locator('#app [role="status"]').innerText() === 'Draft saved', 'save status missing');
    check(await page.locator('.note:has-text("Draft smoke text")').count() === 0, 'draft shown as a note');
    await signOut(page);
    await signInAs(page, 'N2001');
    await page.waitForSelector('table.board tbody tr');
    await page.goto(chartUrl);
    await page.waitForSelector('.note:has-text("Smoke progress note")');
    check(await page.locator('.drafts').count() === 0, 'nurse can see the doctor draft');
    await signOut(page);
    await signInAs(page, 'D1001');
    await page.waitForSelector('table.board tbody tr');
    await page.goto(chartUrl);
    await page.click('.drafts button:has-text("Continue")');
    await page.waitForSelector('form:has-text("Editing draft saved")');
    check(await page.inputValue('#note-text') === 'Draft smoke text', 'draft not loaded into the form');
    await page.fill('#note-text', 'Signed from draft');
    await page.click('button:has-text("Sign note")');
    await page.waitForSelector('.note:has-text("Signed from draft")');
    check(await page.locator('.drafts').count() === 0, 'draft not removed after signing');
    check(await page.inputValue('#note-text') === '', 'form not cleared after signing');
    // Leaving typed text for a draft, or cancelling an edited draft, needs a yes.
    const answer = async (selector, accept) => {
      let asked = '';
      page.once('dialog', d => { asked = d.message(); accept ? d.accept() : d.dismiss(); });
      await page.click(selector);
      check(asked === 'Discard unsaved changes to the note?', `${selector} asked: ${asked}`);
    };
    await page.fill('#note-text', 'Parked draft');
    await page.click('button:has-text("Save draft")');
    await page.waitForSelector('.drafts:has-text("Parked draft")');
    await page.fill('#note-text', 'Parked draft, edited');
    await answer('.drafts button:has-text("Continue")', false);
    check(await page.inputValue('#note-text') === 'Parked draft, edited', 'refused Continue lost the edit');
    await answer('button:text-is("Cancel")', false);
    check(await page.inputValue('#note-text') === 'Parked draft, edited', 'refused Cancel lost the edit');
    await answer('button:text-is("Cancel")', true);
    check(await page.inputValue('#note-text') === '', 'Cancel did not clear the form');
    await page.fill('#note-text', 'Brand new text');
    for (const b of ['Continue', 'Sign', 'Delete']) {
      // Sign and Delete ask their own question first.
      const asked = [];
      const reply = d => { asked.push(d.message()); d.message().startsWith('Discard') ? d.dismiss() : d.accept(); };
      page.on('dialog', reply);
      await page.click(`.drafts button:text-is("${b}")`);
      page.off('dialog', reply);
      check(asked.at(-1) === 'Discard unsaved changes to the note?', `${b} asked: ${asked}`);
      check(await page.inputValue('#note-text') === 'Brand new text', `refused ${b} lost the text`);
      check(await page.locator('.drafts .draft-row').count() === 1, `refused ${b} changed the drafts`);
    }
    await page.fill('#note-text', '');
    page.once('dialog', d => d.accept());
    await page.click('.drafts button:text-is("Delete")');
    await page.waitForSelector('.drafts', { state: 'detached' });
    // The row's Sign must take what is in the form when that draft is loaded, and must confirm first.
    await page.fill('#note-text', 'Saved before list sign');
    await page.click('button:has-text("Save draft")');
    await page.click('.drafts button:has-text("Continue")');
    await page.fill('#note-text', 'Edited before list sign');
    let asked = '';
    page.once('dialog', d => { asked = d.message(); d.dismiss(); });
    await page.click('.drafts button:text-is("Sign")');
    check(asked === 'Sign this note? A signed note cannot be changed.', `confirm text: ${asked}`);
    check(await page.locator('.drafts').count() === 1, 'cancelled sign removed the draft');
    check(await page.inputValue('#note-text') === 'Edited before list sign', 'cancelled sign lost the edit');
    page.once('dialog', d => d.accept());
    await page.click('.drafts button:text-is("Sign")');
    await page.waitForSelector('.note:has-text("Edited before list sign")');
    check(await page.locator('.note:has-text("Saved before list sign")').count() === 0, 'old draft text was signed');
    check(await page.locator('.drafts').count() === 0, 'draft not removed after list sign');
  }],
  ['nurse records HR 130 and timeline shows entries', async ({ page }) => {
    const chartUrl = page.url().replace('doctor-notes', 'vitals');
    await signOut(page);
    await signInAs(page, 'N2001');
    await page.waitForSelector('table.board tbody tr');
    await page.goto(chartUrl);
    await page.waitForSelector('#v-hr');
    await page.fill('#v-hr', '130');
    await page.click('button:has-text("Record vitals")');
    await page.waitForSelector('table.vitals tbody tr:first-child td.flag-H');
    const cell = await page.locator('table.vitals tbody tr:first-child td.flag-H').first().innerText();
    check(cell.includes('130') && cell.includes('H'), `HR cell not flagged: ${cell}`);
    await page.click('a:has-text("Timeline")');
    await page.waitForSelector('table.timeline tbody tr');
    const t = await page.locator('table.timeline').innerText();
    check(t.includes('Addendum to progress note') && t.includes('Vitals recorded: hr'), `timeline missing entries: ${t}`);
    check(!t.includes('Draft '), `timeline shows draft activity: ${t}`);
  }],
  ['doctor orders BMP and pip-tazo for the penicillin-allergic ICU patient; allergy warning shows', async ({ page }) => {
    await signOut(page);
    await signInAs(page, 'D1001');
    await page.waitForSelector('table.board tbody tr');
    const id = await page.evaluate(() => window.__hospital.db.state.patients.find(p => !p.dischargedAt && p.allergies.some(a => /penicillin/i.test(a))).id);
    await page.goto(URL_ + `#/patient/${id}/orders`);
    await page.waitForSelector('#order-type');
    await page.selectOption('#order-type', 'lab');
    await page.selectOption('#order-panel', 'BMP');
    await page.click('button:has-text("Place order")');
    await page.waitForSelector('.order-row:has-text("BMP")');
    await page.selectOption('#order-type', 'med');
    await page.fill('#order-drug', 'Piperacillin-tazobactam');
    const warn = await page.locator('.warn').innerText();
    check(warn.includes('Allergy warning: patient is allergic to Penicillin'), `warning text: ${warn}`);
    await page.fill('#order-dose', '4.5 g');
    await page.fill('#order-route', 'IV');
    await page.fill('#order-frequency', 'q8h');
    await page.click('button:has-text("Place order")');
    await page.waitForSelector('.order-row:has-text("Piperacillin-tazobactam")');
    await page.evaluate(i => { window.__pid = i; }, id);
  }],
  ['lab enters BMP with K 6.1 and the labs tab shows H', async ({ page }) => {
    await signOut(page);
    await signInAs(page, 'L4001');
    await page.waitForSelector('.queue-row');
    check(page.url().endsWith('#/queue/lab'), `expected lab queue, got ${page.url()}`);
    const id = await page.evaluate(() => window.__pid);
    const row = page.locator(`.queue-row:has(a[href="#/patient/${id}/overview"]):has-text("BMP")`).first();
    const vals = { na: 140, k: 6.1, cr: 80, urea: 5, glu: 5 };
    for (const [c, v] of Object.entries(vals)) await row.locator(`input[name="${c}"]`).fill(String(v));
    await row.locator('button:has-text("Submit")').click();
    await page.waitForFunction(i => window.__hospital.db.state.orders.some(o => o.patientId === i && o.type === 'lab' && o.status === 'resulted' && o.details.panel === 'BMP'), id);
    await page.goto(URL_ + `#/patient/${id}/labs`);
    await page.waitForSelector('table.labs');
    const k = await page.locator('table.labs tr:has-text("Potassium") td.flag-H').first().innerText();
    check(k.includes('6.1') || k.trim() === 'H', `Potassium not flagged H: ${k}`);
    check((await page.locator('table.labs tr:has-text("Potassium")').first().innerText()).includes('6.1'), 'K 6.1 not shown');
  }],
  ['pharmacist sees the allergy warning and verifies the order', async ({ page }) => {
    await signOut(page);
    await signInAs(page, 'P3001');
    await page.waitForSelector('.queue-row');
    check(page.url().endsWith('#/queue/pharmacy'), `expected pharmacy queue, got ${page.url()}`);
    const id = await page.evaluate(() => window.__pid);
    const row = page.locator(`.queue-row:has(a[href="#/patient/${id}/overview"]):has-text("Piperacillin")`).first();
    check((await row.locator('.warn').innerText()).includes('Allergy warning'), 'pharmacy row lacks allergy warning');
    await row.locator('button:has-text("Verify")').click();
    await page.waitForFunction(i => window.__hospital.db.state.orders.some(o => o.patientId === i && o.type === 'med' && o.status === 'verified' && /Piperacillin/.test(o.details.drug) && o.verifiedBy), id);
  }],
  ['nurse marks a dose Given and a bundle item done', async ({ page }) => {
    await signOut(page);
    await signInAs(page, 'N2001');
    await page.waitForSelector('table.board tbody tr');
    const id = await page.evaluate(() => window.__pid);
    await page.goto(URL_ + `#/patient/${id}/meds`);
    const med = page.locator('.med-card:has-text("Piperacillin")').first();
    await med.locator('button:has-text("Given")').click();
    await page.waitForSelector('.med-card:has-text("Piperacillin") .dose-row:has-text("given")');
    check((await page.locator('.med-card:has-text("Piperacillin") .dose-row').first().innerText()).includes('Nurse Brindle Fenn'), 'dose lacks nurse name');
    await page.goto(URL_ + `#/patient/${id}/bundles`);
    await page.waitForSelector('.bundle-card');
    const item = page.locator('.bundle-item:has(button:has-text("Mark done"))').first();
    const text = await item.innerText();
    await item.locator('button:has-text("Mark done")').click();
    await page.waitForSelector('.bundle-item .state-done');
    const done = await page.locator('.bundle-item:has(.state-done)').first().innerText();
    check(done.includes('Nurse Brindle Fenn'), `done item lacks nurse name: ${done} (was ${text})`);
    check((await page.locator('.bundle-card .badge.draft').count()) > 0, 'Draft badge missing');
  }],
  ['Enter in a dose note field does not reload the page', async ({ page }) => {
    const id = await page.evaluate(() => window.__pid);
    await page.goto(URL_ + `#/patient/${id}/meds`);
    await page.waitForSelector('.med-card form input[type=text]');
    await page.evaluate(() => { window.__marker = 'alive'; });
    await page.fill('.med-card:has-text("Piperacillin") form input[type=text]', 'hold reason');
    await page.press('.med-card:has-text("Piperacillin") form input[type=text]', 'Enter');
    await page.waitForTimeout(300);
    check(await page.evaluate(() => window.__marker) === 'alive', 'page reloaded on Enter');
    check(await page.locator('.med-card form [role="alert"]').count() === 0, 'unexpected error after Enter');
    check(await page.inputValue('.med-card:has-text("Piperacillin") form input[type=text]') === 'hold reason', 'typed note lost');
  }],
  ['admin admits a patient to ER6 via the form; appears on the ER board', async ({ page }) => {
    await signOut(page);
    await signInAs(page, 'A9001');
    await page.waitForSelector('table.board tbody tr, p.muted');
    await page.goto(URL_ + '#/admit');
    await page.waitForSelector('#a-name');
    await page.fill('#a-name', 'Wanda Smoke');
    await page.selectOption('#a-sex', 'Female');
    await page.fill('#a-dob', '1975-05-05');
    await page.fill('#a-allergies', ' latex , ,iodine');
    await page.fill('#a-diagnosis', 'Fever');
    await page.selectOption('#a-unit', 'er');
    const beds = await page.locator('#a-bed option').allInnerTexts();
    check(beds.join(',') === 'ER5,ER6', `expected free beds ER5-ER6 only, got ${beds}`);
    await page.selectOption('#a-bed', 'ER6');
    await page.click('button:has-text("Admit")');
    await page.waitForSelector('[data-testid="chart-header"]');
    check((await page.locator('[data-testid="chart-header"]').innerText()).includes('Wanda Smoke'), 'new chart not shown');
    await page.goto(URL_ + '#/unit/er');
    await page.waitForSelector('table.board tbody tr');
    check((await page.locator('table.board tbody tr:has-text("Wanda Smoke") ').innerText()).includes('ER6'), 'not on ER board in ER6');
    const news = await page.locator('table.board tbody tr:has-text("Wanda Smoke") td[data-label="NEWS2"]').innerText();
    check(news.trim() === 'No vitals', `NEWS2 cell without vitals: ${news}`);
    await page.click('#topbar a:text-is("ER")');
    await page.evaluate(() => { window.__wid = window.__hospital.db.state.patients.find(p => p.name === 'Wanda Smoke').id; });
  }],
  ['doctor starts the sepsis event; bundle shows pathway link', async ({ page }) => {
    await signOut(page);
    await signInAs(page, 'D1001');
    await page.waitForSelector('table.board tbody tr');
    const id = await page.evaluate(() => window.__wid);
    await page.goto(URL_ + `#/patient/${id}/bundles`);
    await page.waitForSelector('.tab-body');
    await page.selectOption('#event-select', 'sepsis');
    await page.locator('button:text-is("Start")').click();
    await page.waitForSelector('.bundle-card:has-text("Sepsis hour-1 bundle")');
    const href = await page.locator('.bundle-card:has-text("Sepsis hour-1 bundle") a[href*="septic-shock-resuscitation"]').first().getAttribute('href');
    check(href.endsWith('#/p/septic-shock-resuscitation'), `pathway href: ${href}`);
  }],
  ['doctor transfers to ICU; ICU bundles shown', async ({ page }) => {
    const id = await page.evaluate(() => window.__wid);
    await page.click('button:has-text("Transfer")');
    await page.selectOption('#t-unit', 'icu');
    await page.click('button:has-text("Confirm transfer")');
    await page.waitForFunction(i => window.__hospital.db.state.patients.find(p => p.id === i).stays.at(-1).unit === 'icu', id);
    await page.waitForSelector('.bundle-card:has-text("DVT prophylaxis")');
    check((await page.locator('.bundle-card:has-text("Sepsis hour-1 bundle")').count()) === 0, 'ER bundle still shown after transfer');
  }],
  ['doctor discharges; patient is in the Discharged list', async ({ page }) => {
    await page.click('button:has-text("Discharge")');
    const text = await page.inputValue('#d-summary');
    check(text.includes('Fever'), `discharge summary not prefilled: ${text.slice(0, 80)}`);
    await page.click('button:has-text("Sign and discharge")');
    await page.waitForFunction(() => location.hash === '#/unit/discharged');
    await page.waitForSelector('table.board tbody tr:has-text("Wanda Smoke")');
  }],
  ['compliance page shows three unit rows', async ({ page }) => {
    await page.goto(URL_ + '#/compliance');
    await page.waitForSelector('.unit-row');
    check(await page.locator('.unit-row').count() === 3, 'expected 3 unit rows');
    check((await page.locator('main, #app').first().innerText()).includes('Bundles are drafts; figures use sample data.'), 'note missing');
    // No row may pair a unit with a bundle that is not used in that unit.
    const pairs = await page.evaluate(async () => {
      const { BUNDLES } = await import('./src/data/bundles.js');
      const names = { ER: 'er', 'Medical Ward': 'ward', ICU: 'icu' };
      return [...document.querySelectorAll('table.compliance tbody tr')].map(tr => {
        const [u, b] = [...tr.querySelectorAll('td')].map(td => td.textContent);
        const bundle = BUNDLES.find(x => x.name === b);
        return { u, b, ok: !!bundle && bundle.units.includes(names[u]) };
      });
    });
    check(pairs.length > 0, 'compliance table has no rows');
    const bad = pairs.filter(x => !x.ok);
    check(!bad.length, `unit/bundle mismatch rows: ${JSON.stringify(bad)}`);
  }],
  ['nurse sees Not permitted on the audit page; admin sees and filters it', async ({ page }) => {
    await signOut(page);
    await signInAs(page, 'N2001');
    await page.waitForSelector('table.board tbody tr');
    await page.goto(URL_ + '#/audit');
    await page.waitForFunction(() => document.getElementById('app').innerText.includes('Not permitted'));
    await signOut(page);
    await signInAs(page, 'A9001');
    await page.waitForSelector('table.board tbody tr, p.muted');
    await page.goto(URL_ + '#/audit');
    await page.waitForSelector('table.audit tbody tr');
    const all = await page.locator('table.audit tbody tr').count();
    await page.fill('#f-patient', 'wanda');
    const some = await page.locator('table.audit tbody tr').count();
    check(some > 0 && some < all, `name filter: ${some} of ${all}`);
    await page.selectOption('#f-action', 'discharge');
    check(await page.locator('table.audit tbody tr').count() === 1, 'action filter should leave one discharge row');
  }],
  ['NEWS2 shows on the board, header and vitals tab', async ({ page }) => {
    await signOut(page);
    await signInAs(page, 'N2001');
    await page.goto(URL_ + '#/unit/icu');
    await page.waitForSelector('table.board tbody tr');
    check(await page.locator('table.board th:text-is("NEWS2")').count() === 1, 'board has no NEWS2 column');
    const red = page.locator('table.board tbody tr:has(td[data-label="NEWS2"] .news2-red)');
    check(await red.count() > 0, 'no red NEWS2 cell on the ICU board');
    check((await red.first().locator('td[data-label="Alerts"]').innerText()).includes('— High'), 'no NEWS2 alert chip');
    await red.first().locator('td.name a').click();
    const head = page.locator('[data-testid="news2"]');
    await head.waitFor();
    const text = await head.innerText();
    check(text.includes('High') && text.includes('Emergency assessment by the critical care team; continuous monitoring.'), `header NEWS2: ${text}`);
    await page.click('a.tab:text-is("Vitals")');
    await page.waitForSelector('#v-o2');
    const rows = page.locator('table.vitals tbody tr');
    const before = await rows.count();
    for (const [f, v] of Object.entries({ hr: 135, sbp: 85, rr: 26, spo2: 90, temp: 39.5, gcs: 13 })) await page.fill(`#v-${f}`, String(v));
    await page.getByLabel('On oxygen').check();
    await page.click('button:has-text("Record vitals")');
    await page.waitForFunction(n => document.querySelectorAll('table.vitals tbody tr').length === n + 1, before);
    const cell = rows.first().locator('td[data-label="NEWS2"]');
    check(await cell.innerText() === '19 · High', `NEWS2 cell: ${await cell.innerText()}`);
    check(await rows.first().locator('td[data-label="O₂"]').innerText() === 'Yes', 'O₂ cell is not Yes');
    check(await page.locator('#v-o2').isChecked(), 'On oxygen not carried from the latest set');
    check((await head.innerText()).includes('NEWS2 19'), 'header not updated to 19');
    // A second complete set, one point from RR: Low, and lower than the 19 before it.
    await page.locator('#v-o2').uncheck();
    for (const [f, v] of Object.entries({ hr: 80, sbp: 120, rr: 10, spo2: 98, temp: 37, gcs: 15 })) await page.fill(`#v-${f}`, String(v));
    await page.click('button:has-text("Record vitals")');
    await page.waitForFunction(n => document.querySelectorAll('table.vitals tbody tr').length === n + 2, before);
    check(await cell.innerText() === '1', `low NEWS2 cell: ${await cell.innerText()}`);
    const low = await head.innerText();
    check(low.includes('↓') && low.includes('Low'), `header trend: ${low}`);
    check(!low.includes('Newer incomplete set'), 'incomplete line shown with no newer set');
    await page.fill('#v-hr', '80');
    await page.click('button:has-text("Record vitals")');
    await page.waitForFunction(n => document.querySelectorAll('table.vitals tbody tr').length === n + 3, before);
    check((await cell.textContent()).includes('Incomplete set'), `incomplete NEWS2 cell: ${await cell.textContent()}`);
    check(await cell.locator('[title="Incomplete set"]').count() === 1, 'incomplete title missing');
    const stale = await head.innerText();
    check(/NEWS2 1\b/.test(stale) && /Scored \d\d:\d\d/.test(stale) && /Newer incomplete set \d\d:\d\d/.test(stale), `header staleness: ${stale}`);
    const pid = page.url().match(/patient\/([^/]+)/)[1];
    await page.goto(URL_ + '#/unit/icu');
    const bedCell = page.locator(`table.board tbody tr:has(a[href="#/patient/${pid}/overview"]) td[data-label="NEWS2"]`);
    await bedCell.waitFor();
    const onBoard = await bedCell.innerText();
    check(/^1\s+\d\d:\d\d\s+Newer incomplete set \d\d:\d\d$/.test(onBoard.trim()), `board staleness: ${onBoard}`);
    await page.goto(URL_ + '#/unit/discharged');
    await page.waitForSelector('table.board tbody tr');
    check(await page.locator('table.board th:text-is("NEWS2")').count() === 0, 'discharged list has a NEWS2 column');
    await page.locator('table.board tbody tr td.name a').first().click();
    await page.waitForSelector('[data-testid="chart-header"]');
    check(await page.locator('[data-testid="news2"]').count() === 0, 'NEWS2 shown for a discharged patient');
  }],
  ['admin adds a staff member who can sign in; reset returns to sign-in', async ({ page }) => {
    await signOut(page);
    await signInAs(page, 'A9001');
    await page.click('#topbar a:text-is("Staff")');
    const form = page.locator('form[aria-label="Add staff member"]');
    await form.waitFor();
    await page.fill('#s-name', 'Nurse Smoke Tester');
    await page.selectOption('#s-role', 'nurse');
    await page.fill('#s-login', 'N2999');
    await page.fill('#s-password', 'smoke-pw');
    await page.click('button:has-text("Add staff")');
    await page.waitForSelector('table.staff tbody tr:has-text("Nurse Smoke Tester")');
    check(await page.locator('#app [role="status"]').innerText() === 'Added Nurse Smoke Tester, ID N2999', 'add status missing');
    await signOut(page);
    await signInAs(page, 'N2999', 'smoke-pw');
    await page.waitForFunction(() => location.hash === '#/unit/icu');
    page.once('dialog', d => d.accept());
    await page.click('text=Reset demo data');
    await page.waitForSelector('#login-id');
    check(await page.locator('#app [role="alert"]:not(:empty)').count() === 0, 'error shown after reset');
  }],
  ['nurse writes a handover concern and it shows on the handover page', async ({ page }) => {
    await signInAs(page, 'N2001');
    await page.goto(URL_ + '#/unit/icu');
    await page.waitForSelector('table.board tbody tr');
    const beds = await page.locator('table.board tbody tr').count();
    await page.click('#topbar a:text-is("Handover")');
    await page.waitForSelector('article.handover-card');
    check(page.url().endsWith('#/handover/icu'), `expected ICU handover, got ${page.url()}`);
    check(!/\bnull\b/.test(await page.locator('main').innerText()), 'handover page shows a stray "null"');
    const cards = page.locator('article.handover-card');
    check(await cards.count() === beds, `handover cards ${await cards.count()}, board rows ${beds}`);
    check(/(Day|Night) shift (07:00–19:00|19:00–07:00)/.test(await page.locator('#app').innerText()), 'shift subheading missing');
    await cards.nth(1).locator('input[name=concerns]').fill('not yet saved');
    await cards.first().locator('input[name=concerns]').fill('Watch lactate');
    await cards.first().locator('button:has-text("Save")').click();
    await page.waitForSelector('article.handover-card:has-text("Saved by Nurse Brindle Fenn")');
    check(await cards.first().locator('input[name=concerns]').inputValue() === 'Watch lactate', 'concern not prefilled');
    check(/Saved by Nurse Brindle Fenn at \d\d:\d\d/.test(await cards.first().innerText()), 'saved-by line missing');
    check(await cards.nth(1).locator('input[name=concerns]').inputValue() === 'not yet saved', 'unsaved text on another card was lost');
    // An unsaved edit to an already saved line stays in its input when another card is saved.
    const first = cards.first().locator('input[name=concerns]');
    await first.fill('Watch lactate, repeat at 14:00');
    await cards.nth(2).locator('input[name=concerns]').fill('Third card line');
    await cards.nth(2).locator('button:has-text("Save")').click();
    await page.waitForSelector('article.handover-card:nth-of-type(3):has-text("Saved by")');
    check(await first.inputValue() === 'Watch lactate, repeat at 14:00', `edit to a saved line lost: ${await first.inputValue()}`);
    check(!(await cards.first().innerText()).includes('Not saved'), 'unchanged saved line treated as a conflict');
    const print = async accept => {
      let asked = '';
      page.once('dialog', d => { asked = d.message(); accept ? d.accept() : d.dismiss(); });
      await page.click('button:has-text("Print")');
      check(asked === 'Some concerns are not saved and will not print. Print anyway?', `Print asked: ${asked}`);
    };
    await page.evaluate(() => { window.__prints = 0; window.print = () => { window.__prints += 1; }; });
    await print(false);
    check(await page.evaluate(() => window.__prints) === 0, 'printed after refusing');
    await print(true);
    check(await page.evaluate(() => window.__prints) === 1, 'did not print after accepting');
    await first.fill('Watch lactate');
    // Saving a page rendered in the previous shift: nothing is filed and the typed text is kept.
    const saved = () => page.evaluate(() => window.__hospital.db.state.handoverNotes.length);
    const notes = await saved();
    await page.evaluate(() => {
      const { db } = window.__hospital;
      window.__now = db.now;
      db.now = () => new Date(Date.now() + 12 * 3600_000);
    });
    await cards.first().locator('input[name=concerns]').fill('typed before the change');
    await cards.first().locator('button:has-text("Save")').click();
    await page.waitForSelector('article.handover-card [role="status"]');
    check(await cards.first().locator('[role="status"]').innerText() === 'The shift has changed — check the concerns before saving.', 'shift-change status');
    check(await saved() === notes, 'stale shift save was filed');
    check(await cards.first().locator('input[name=concerns]').inputValue() === 'typed before the change', 'typed text lost on shift change');
    check(await cards.nth(1).locator('input[name=concerns]').inputValue() === 'not yet saved', 'other unsaved text lost on shift change');
    // Back in the first shift, which has a saved line: that line is shown and the typed text is not lost.
    await page.evaluate(() => { window.__hospital.db.now = window.__now; });
    await cards.first().locator('input[name=concerns]').fill('typed after the change');
    await cards.first().locator('button:has-text("Save")').click();
    await page.waitForSelector('article.handover-card:has-text("Not saved: typed after the change")');
    check(await cards.first().locator('input[name=concerns]').inputValue() === 'Watch lactate', 'saved line hidden by typed text');
    check(await saved() === notes, 'stale shift save was filed');
    // The "Not saved" text is its only copy: it outlives other saves and goes when its own card is saved.
    for (let i = 0; i < 2; i++) {
      await cards.nth(2).locator('button:has-text("Save")').click();
      await page.waitForFunction(n => window.__hospital.db.state.handoverNotes.length === n, notes + i + 1);
    }
    check((await cards.first().innerText()).includes('Not saved: typed after the change'), 'Not saved text dropped by another save');
    await page.emulateMedia({ media: 'print' });
    check(!(await cards.first().locator('[data-not-saved]').isVisible()), 'Not saved text printed');
    await page.emulateMedia({ media: 'screen' });
    await cards.first().locator('button:has-text("Save")').click();
    await page.waitForFunction(n => window.__hospital.db.state.handoverNotes.length === n, notes + 3);
    check(!(await cards.first().innerText()).includes('Not saved'), 'Not saved text kept after saving its card');
    // Addenda are labelled, and do not replace this shift's note.
    await page.evaluate(async () => {
      const { addNote, addAddendum } = await import('/hospital/src/domain/notes.js');
      const { STAFF } = await import('/hospital/src/roles.js');
      const { db } = window.__hospital;
      const nurse = STAFF.find(s => s.id === 'nur-1');
      const id = document.querySelector('article.handover-card').dataset.patient;
      const note = addNote(db, nurse, id, { kind: 'nursing', type: 'shift', text: 'Smoke shift note' });
      addAddendum(db, nurse, note.id, 'Smoke late entry');
    });
    await page.click('nav.tabs a:text-is("Ward")');
    await page.click('nav.tabs a:text-is("ICU")');
    await page.waitForSelector('article.handover-card:has-text("Smoke shift note")');
    check((await cards.first().innerText()).includes('Addendum: Smoke late entry'), 'addendum not labelled');
    await page.emulateMedia({ media: 'print', colorScheme: 'dark' });
    check(!(await page.locator('#topbar').isVisible()), 'top bar printed');
    check(await page.locator('#app button:visible, #app input:visible, #app .tabs:visible').count() === 0, 'controls printed');
    check(await cards.first().locator('.print-only:text-is("Watch lactate")').isVisible(), 'concern text not printed');
    check(await cards.first().locator('label:text-is("Concerns / plan")').isVisible(), 'concern label not printed');
    check((await page.locator('#banner').innerText()).includes('not for clinical use'), 'banner text not printed');
    check(await page.evaluate(() => getComputedStyle(document.body).color) === 'rgb(0, 0, 0)', 'print text not black');
    await page.emulateMedia({ media: 'screen', colorScheme: 'light' });
    check(!(await cards.first().locator('.print-only').isVisible()), 'print-only text shown on screen');
    // Just after the shift changes: a notice, and the ended shift's page with its concerns as text.
    const setClock = minutes => page.evaluate(async m => {
      const { shiftWindow } = await import('/hospital/src/time.js');
      const { db } = window.__hospital;
      window.__now ??= db.now;
      const t = new Date(shiftWindow(window.__now()).end.getTime() + m * 60_000);
      db.now = () => t;
    }, minutes);
    const redraw = async () => {
      await page.click('nav.tabs a:text-is("Ward")');
      await page.waitForSelector('h1:text-is("Handover — Medical Ward")');
      await page.click('nav.tabs a:text-is("ICU")');
      await page.waitForSelector('h1:text-is("Handover — ICU")');
    };
    const notice = page.locator('#app .notice:has-text("The shift changed at")');
    await setClock(90);
    await redraw();
    check(await notice.count() === 0, 'shift-change notice shown after the first hour');
    await setClock(10);
    await redraw();
    check(/^The shift changed at (07|19):00 — view the (Day|Night) shift handover\.$/.test(await notice.innerText()), `notice: ${await notice.innerText()}`);
    check(await page.locator('#app a', { hasText: /^Show previous shift \((Day|Night) \d\d:00–\d\d:00\)$/ }).count() === 1, 'previous shift link missing');
    await notice.locator('a').click();
    await page.waitForSelector('h1:text-is("Handover — ICU (previous shift)")');
    check(page.url().endsWith('#/handover/icu/previous'), `previous route: ${page.url()}`);
    check(await cards.count() === beds, 'previous view card count');
    check((await cards.first().innerText()).includes('Watch lactate'), 'ended shift concern missing');
    check((await cards.first().innerText()).includes('Saved by Nurse Brindle Fenn'), 'ended shift author missing');
    check(await page.locator('#app input, #app form').count() === 0, 'previous view has a form');
    check(await page.locator('#app button:has-text("Print")').count() === 1, 'previous view cannot print');
    await page.click('nav.tabs a:text-is("Ward")');
    await page.waitForSelector('h1:text-is("Handover — Medical Ward (previous shift)")');
    await page.click('a:text-is("Back to current shift")');
    await page.waitForSelector('h1:text-is("Handover — Medical Ward")');
    await page.evaluate(() => { window.__hospital.db.now = window.__now; });
    // The top-bar link follows the unit being viewed.
    const target = () => page.locator('#topbar a:text-is("Handover")').getAttribute('href');
    check(await target() === '#/handover/ward', `link on the ward handover: ${await target()}`);
    for (const [from, to] of [['#/unit/er', '#/handover/er'], ['#/unit/discharged', '#/handover/icu'], ['#/compliance', '#/handover/icu'], ['#/unit/ward', '#/handover/ward']]) {
      await page.goto(URL_ + from);
      await page.waitForSelector(`#topbar a:text-is("Handover")[href="${to}"]`);
    }
    await page.click('#topbar a:text-is("Handover")');
    await page.waitForSelector('h1:text-is("Handover — Medical Ward")');
    await signOut(page);
    await signInAs(page, 'P3001');
    check(await page.locator('#topbar a:text-is("Handover")').count() === 0, 'pharmacist has a Handover link');
    await page.goto(URL_ + '#/handover/icu');
    await page.waitForFunction(() => document.getElementById('app').innerText.includes('Not permitted'));
    check(await page.locator('article.handover-card').count() === 0, 'pharmacist sees handover cards');
  }],
  ['nurse records hourly obs from the grid', async ({ page }) => {
    await signOut(page);
    await signInAs(page, 'N2001');
    await page.goto(URL_ + '#/unit/icu');
    await page.waitForSelector('table.board tbody tr');
    // A stopped clock, so infusion volume and the current hour hold still until the next step ends.
    await page.evaluate(() => {
      const { db } = window.__hospital;
      const t = new Date();
      window.__now = db.now;
      db.now = () => new Date(t);
    });
    await page.locator('table.board tbody tr td.name a').first().click();
    await page.click('a.tab:text-is("ICU chart")');
    await page.waitForSelector('table.icu');
    const hour = await page.evaluate(() => (window.__hospital.db.now().getHours() + 17) % 24); // column of the current hour
    await page.locator('table.icu thead button').nth(hour).click();
    const totalOut = async () => Number(await page.locator('table.icu tr[data-row="total-out"] td.totals').innerText());
    const before = await totalOut();
    await page.fill('#icu-hr', '88');
    await page.fill('#icu-urine', '60');
    await page.click('button:has-text("Save observations")');
    const hr = page.locator(`table.icu tr[data-row="hr"] td[data-hour="${hour}"]`);
    await page.waitForFunction(i => document.querySelector(`table.icu tr[data-row="hr"] td[data-hour="${i}"]`)?.textContent === '88', hour);
    check((await hr.innerText()) === '88', `HR cell: ${await hr.innerText()}`);
    check(await totalOut() === before + 60, `total out ${await totalOut()}, was ${before}`);
  }],
  ['nurse records fluid and sees totals change', async ({ page }) => {
    const balance = async () => {
      const text = await page.locator('table.icu tr[data-row="balance"] td.totals').innerText();
      check(/^([+−]\d+|0) mL$/.test(text), `balance format: ${text}`);
      return Number(text.replace('−', '-').replace(' mL', ''));
    };
    const before = await balance();
    await page.click('.icu-panel button:text-is("Fluid")');
    await page.selectOption('#icu-dir', 'in');
    await page.selectOption('#icu-category', 'IV fluids');
    await page.fill('#icu-ml', '250');
    await page.click('button:has-text("Add fluid")');
    const row = page.locator('.icu-entry:has-text("IV fluids 250 mL")').first();
    await row.waitFor();
    check(await balance() === before + 250, `balance ${await balance()}, was ${before}`);
    page.once('dialog', d => d.accept());
    await row.locator('button:text-is("Entered in error")').click();
    await page.waitForSelector('.icu-entry s:has-text("IV fluids 250 mL")');
    check(await balance() === before, `balance after void ${await balance()}, was ${before}`);
    check(/Entered in error by Nurse Brindle Fenn at \d\d:\d\d/.test(await page.locator('.icu-entry:has(s:has-text("IV fluids 250 mL"))').innerText()), 'void line missing');
    await page.evaluate(() => { window.__hospital.db.now = window.__now; });
  }],
  ['ICU board shows ICU columns; ward board does not', async ({ page }) => {
    const ICU_COLUMNS = ['Vent', 'Drips', 'Lines', 'RASS', 'Balance'];
    const heads = async () => (await page.locator('table.board thead th').allTextContents()).join(',');
    await page.goto(URL_ + '#/unit/icu');
    await page.waitForSelector('table.board tbody tr');
    check((await heads()).includes(`NEWS2,${ICU_COLUMNS.join(',')},Attending`), `ICU columns: ${await heads()}`);
    const row = page.locator('table.board tbody tr:has-text("ICU1")');
    const cell = name => row.locator(`td[data-label="${name}"]`);
    check(/(AC\/VC|SIMV|PSV) \d+% P\d+\s*(\d\d \w{3} )?\d\d:\d\d/.test(await cell('Vent').innerText()), `Vent: ${await cell('Vent').innerText()}`);
    check((await cell('Lines').innerText()).includes('CVC R IJ d'), `Lines: ${await cell('Lines').innerText()}`);
    check(await page.locator('table.board .chip.review').count() > 0, 'no review chip');
    check(/[+−]?\d+ mL\s+since .*07:00/.test(await cell('Balance').innerText()), `Balance: ${await cell('Balance').innerText()}`);
    check(/^[+−-]?\d\s/.test(await cell('RASS').innerText()), `RASS: ${await cell('RASS').innerText()}`);
    check((await cell('Drips').innerText()).includes('Noradrenaline'), `Drips: ${await cell('Drips').innerText()}`);
    // A rate change made in the Medications tab reaches the board.
    await cell('Name').locator('a').click();
    await page.click('a.tab:text-is("Medications")');
    const card = page.locator('.infusion-card:has-text("Noradrenaline")');
    await card.locator('input[type=number]').fill('17');
    await card.locator('button:text-is("Change rate")').click();
    await page.waitForSelector('[data-testid="infusion-rate"]:has-text("17 mL/h")');
    await page.click('#topbar a:text-is("ICU")');
    await page.waitForSelector('table.board tbody tr');
    check((await cell('Drips').innerText()).includes('Noradrenaline 17 mL/h'), `Drips after change: ${await cell('Drips').innerText()}`);

    await page.goto(URL_ + '#/handover/icu');
    const block = page.locator('article.handover-card:has-text("ICU1") .handover-icu');
    const text = await block.innerText();
    for (const part of ['Noradrenaline 17 mL/h', 'CVC R IJ d', 'RASS', 'Balance this ICU day so far']) check(text.includes(part), `handover lacks ${part}: ${text}`);
    await page.goto(URL_ + '#/handover/icu/previous');
    await page.waitForSelector('h1:text-is("Handover — ICU (previous shift)")');

    check((await page.locator('article.handover-card .handover-icu').first().innerText()).match(/Balance that shift \((07:00–19:00|19:00–07:00)\)/), 'previous shift times missing');

    for (const unit of ['ward', 'er']) {
      await page.goto(URL_ + `#/unit/${unit}`);
      await page.waitForSelector(`h1:text-is("${unit === 'er' ? 'ER' : 'Medical Ward'}")`);
      const found = (await heads()).split(',').filter(h => ICU_COLUMNS.includes(h));
      check(!found.length, `${unit} board has ICU columns: ${found}`);
    }
  }],
  ['half-typed inputs are refused, never read as blank', async ({ page }) => {
    await page.goto(URL_ + '#/unit/icu');
    await page.waitForSelector('table.board tbody tr');
    await page.locator('table.board tbody tr:has-text("ICU4") td.name a').click();
    const header = page.locator('[data-testid="chart-header"]');
    await header.waitFor();
    const state = () => page.evaluate(() => { const s = window.__hospital.db.state; return [s.events.length, s.vitals.length, s.fluids.length].join(); });
    const before = await state();
    const refused = async (scope, label) => {
      const alert = scope.locator('[role="alert"]');
      await alert.waitFor();
      check((await alert.innerText()).startsWith(`Invalid value: ${label}`), `alert: ${await alert.innerText()}`);
      check(await state() === before, `${label}: something was saved`);
    };

    await page.click('a.tab:text-is("Bundles")');
    await page.selectOption('#event-select', 'central_line');
    await page.locator('#event-inserted').pressSequentially('12'); // only part of the date
    await page.click('button:text-is("Start")');
    await refused(page.locator('section[aria-label="Events"]'), 'Inserted at');

    await page.click('a.tab:text-is("ICU chart")');
    await page.waitForSelector('table.icu');
    await page.click('button:text-is("Add entry")');
    await page.fill('#icu-hr', '80');
    await page.locator('#icu-urine').pressSequentially('1e');
    await page.click('button:has-text("Save observations")');
    await refused(page.locator('.icu-panel'), 'Urine (mL)');

    // A device event is listed with its site and day in the header and the Events panel.
    await page.click('a.tab:text-is("Bundles")');
    await page.selectOption('#event-select', 'central_line');
    await page.selectOption('#event-site', 'L IJ');
    await page.click('button:text-is("Start")');
    const events = page.locator('section[aria-label="Events"]');
    await events.locator('p:has-text("CVC L IJ d1")').waitFor();
    check(/CVC L IJ d1 · inserted \d{4}-\d\d-\d\d \d\d:\d\d/.test(await events.innerText()), `events: ${await events.innerText()}`);
    check((await header.innerText()).includes('CVC L IJ d1'), `header: ${await header.innerText()}`);

    // Voiding a rate from the Medications tab asks first, as the grid does.
    await page.click('a.tab:text-is("Medications")');
    const card = page.locator('.infusion-card:has-text("Insulin")');
    await card.locator('input[type=number]').fill('2');
    await card.locator('button:text-is("Change rate")').click();
    const row = card.locator('.rate-row:has-text("2 mL/h")').first();
    await row.waitFor();
    const voided = () => card.locator('.rate-row s').count();
    for (const accept of [false, true]) {
      let asked = '';
      page.once('dialog', d => { asked = d.message(); accept ? d.accept() : d.dismiss(); });
      await row.locator('button:text-is("Entered in error")').click();
      check(asked.startsWith('Mark this entry entered in error?'), `asked: ${asked}`);
      if (!accept) check(await voided() === 0, 'voided without a yes');
    }
    await card.locator('.rate-row s').waitFor();
  }],
  ['nurse triages a waiting patient; doctor marks seen and admits to ICU', async ({ page }) => {
    await signOut(page);
    await signInAs(page, 'N2001');
    await page.goto(URL_ + '#/unit/er');
    await page.click('a.btn:text-is("Triage")');
    await page.waitForSelector('#tr-name');
    await page.fill('#tr-name', 'Test Arrival');
    check(await page.inputValue('#tr-sex') === '', 'sex not starting on Choose…');
    await page.selectOption('#tr-sex', 'Female');
    await page.fill('#tr-dob', '1980-01-01');
    check(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(await page.inputValue('#tr-arrived')), 'arrival time not prefilled');
    await page.selectOption('#tr-complaint', 'Fever');
    await page.check('#tr-ctas-2');
    check(await page.inputValue('#tr-bed') === '', 'bed does not default to Waiting');
    await page.check('#tr-infection');
    await page.fill('#tr-v-rr', '24');
    await page.fill('#tr-v-sbp', '95');
    await page.click('button:text-is("Save triage")');
    const header = page.locator('[data-testid="chart-header"]');
    await header.waitFor();
    const text = await header.innerText();
    check(text.includes('CTAS 2 · Emergent') && text.includes('Waiting') && /Not seen \d+\/15 min/.test(text), `header: ${text}`);
    check(text.includes('Sepsis screen positive (qSOFA 2)'), `banner: ${text}`);
    const chartUrl = page.url();
    check(await page.locator('button:text-is("Seen by doctor")').count() === 0, 'nurse offered Seen by doctor');
    // Admin has no bundleEvent permission: the banner without the button.
    await signOut(page);
    await signInAs(page, 'A9001');
    await page.goto(chartUrl);
    await header.locator('.sepsis-banner').waitFor();
    check(await page.locator('button:text-is("Start sepsis pathway")').count() === 0, 'admin offered the sepsis pathway');

    await signOut(page);
    await signInAs(page, 'D1001');
    await page.goto(chartUrl);
    const lwbs = page.locator('button:text-is("Left without being seen")');
    check(await lwbs.count() === 1, 'no Left without being seen before Seen');
    await page.click('button:text-is("Seen by doctor")');
    await header.locator('text=/Seen \\d\\d:\\d\\d by Dr\\. Aldous Quill/').waitFor();
    check(await lwbs.count() === 0, 'Left without being seen still offered after Seen');
    await page.click('button:text-is("Admit to ICU")');
    await header.locator('text=Awaiting ICU bed').waitFor();
    check(await page.locator('button[aria-pressed="true"]:has-text("Admit to ICU")').count() === 1, 'current decision not marked');
    check(await page.locator('button:has-text("Admit to ICU")').isDisabled(), 'current decision still enabled');
    check(await page.locator('button:text-is("Admit to Ward")').isEnabled(), 'other decision disabled');
    await page.click('button:text-is("Start sepsis pathway")');
    await page.waitForSelector('button:text-is("Start sepsis pathway")', { state: 'detached' });
    check((await header.innerText()).includes('Sepsis screen positive'), 'banner gone after starting the pathway');
    // Discharge home offers the existing discharge form.
    await page.click('button:text-is("Discharge home")');
    await page.click('section[aria-label="ER"] button:text-is("Discharge…")');
    await page.waitForSelector('form[aria-label="Discharge patient"] #d-summary');
  }],
  ['triage from the chart, an unidentified arrival, bed, identity and left without being seen', async ({ page }) => {
    const id = await page.evaluate(async () => {
      const { admitPatient } = await import('/hospital/src/domain/patients.js');
      const { STAFF } = await import('/hospital/src/roles.js');
      return admitPatient(window.__hospital.db, STAFF.find(s => s.id === 'adm-1'), {
        name: 'Untriaged Smoke', sex: 'Male', dob: '1970-01-01', diagnosis: 'Test', attending: 'Dr. Aldous Quill', unit: 'er', bed: 'ER6',
      }).id;
    });
    await signOut(page);
    await signInAs(page, 'N2001');
    await page.goto(URL_ + `#/patient/${id}/overview`);
    const header = page.locator('[data-testid="chart-header"]');
    const panel = page.locator('section[aria-label="ER"]');
    await panel.waitFor();
    check((await header.innerText()).includes('Not triaged'), 'untriaged patient not labelled');
    await panel.locator('button:text-is("Triage")').click();
    check(await page.inputValue('#tr-arrived') === '', 'arrival time prefilled for an admitted patient');
    await panel.locator('button:text-is("Cancel")').click();
    check(await page.locator('#tr-arrived').count() === 0, 'Cancel left the triage form open');
    await panel.locator('button:text-is("Triage")').click();
    // Back-dated 90 minutes: past the CTAS 4 target of 60.
    const earlier = await page.evaluate(() => {
      const d = new Date(Date.now() - 90 * 60_000);
      return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    });
    await page.fill('#tr-arrived', earlier);
    await page.selectOption('#tr-complaint', 'Fever');
    await page.check('#tr-ctas-4');
    await panel.locator('button:text-is("Save triage")').click();
    await panel.locator('.alert:has-text("Arrival cannot be before the patient came to the ER")').waitFor();
    // As if admitted two hours ago, so that the back-dated arrival is allowed.
    await page.evaluate(i => {
      const p = window.__hospital.db.state.patients.find(x => x.id === i);
      p.admittedAt = p.stays[0].from = new Date(Date.now() - 120 * 60_000).toISOString();
    }, id);
    await page.selectOption('#tr-complaint', 'Other');
    await page.fill('#tr-complaint-other', 'Odd rash');
    await page.check('#tr-ctas-4');
    await panel.locator('button:text-is("Save triage")').click();
    await header.locator('text=CTAS 4 · Less urgent').waitFor();
    check(/Not seen 9\d\/60 min/.test(await header.locator('.er-red').innerText()), 'overdue wait not red');
    await page.selectOption('#er-level', '3');
    await panel.locator('button:text-is("Re-triage")').click();
    await header.locator('text=CTAS 3 · Urgent').waitFor();
    await panel.locator('button:has-text("Suspected infection")').click();
    await header.locator('text=Sepsis screen incomplete — record RR, SBP, GCS').waitFor();

    await page.goto(URL_ + '#/triage');
    await page.check('#tr-unidentified');
    check(await page.locator('#tr-name').isHidden(), 'name not hidden for an unidentified patient');
    check(await page.inputValue('#tr-sex') === '', 'ticking Unidentified picked a sex');
    await page.selectOption('#tr-sex', 'Unknown');
    await page.uncheck('#tr-unidentified');
    check(await page.inputValue('#tr-sex') === '', 'Unknown not cleared to Choose… when unticked');
    await page.check('#tr-unidentified');
    check(await page.inputValue('#tr-sex') === '', 'ticking again picked a sex');
    await page.selectOption('#tr-sex', 'Male');
    await page.uncheck('#tr-unidentified');
    check(await page.inputValue('#tr-sex') === 'Male', 'unticking lost the chosen sex');
    await page.check('#tr-unidentified');
    await page.selectOption('#tr-sex', 'Unknown');
    await page.selectOption('#tr-complaint', 'Syncope');
    await page.check('#tr-ctas-5');
    await page.locator('#tr-v-hr').pressSequentially('1e');
    await page.click('button:text-is("Save triage")');
    check((await page.locator('form .alert').innerText()).includes('Invalid value: HR'), 'half-typed HR not refused');
    await page.fill('#tr-v-hr', '');
    await page.click('button:text-is("Save triage")');
    await header.locator('text=CTAS 5 · Non-urgent').waitFor();
    check((await header.innerText()).includes('? y'), 'unknown age not shown as ?');
    await page.selectOption('#er-bed', { index: 0 });
    await panel.locator('button:text-is("Assign bed")').click();
    await page.waitForSelector('#er-bed', { state: 'detached' });
    page.once('dialog', d => d.dismiss());
    await panel.locator('button:text-is("Left without being seen")').click();
    check(await panel.count() === 1, 'left without a yes');

    const chartUrl = page.url();
    await signOut(page);
    await signInAs(page, 'D1001');
    await page.goto(chartUrl);
    await panel.locator('button:text-is("Update identity")').click();
    check(await page.inputValue('#er-sex') === '', 'unknown sex not on Choose…');
    await panel.locator('button:text-is("Cancel")').click();
    check(await page.locator('#er-name').count() === 0, 'Cancel left the identity form open');
    await panel.locator('button:text-is("Update identity")').click();
    await page.fill('#er-name', 'Found Person');
    await page.selectOption('#er-sex', 'Male');
    await page.fill('#er-dob', '1960-02-03');
    await panel.locator('button:text-is("Save identity")').click();
    await header.locator('h1:text-is("Found Person")').waitFor();
    let asked = '';
    page.once('dialog', d => { asked = d.message(); d.accept(); });
    await panel.locator('button:text-is("Left without being seen")').click();
    await panel.waitFor({ state: 'detached' });
    check(asked === 'Record that this patient left without being seen?', `asked: ${asked}`);
    check(!(await header.innerText()).includes('CTAS'), 'ER line shown after leaving');

    // Outside the ER an unidentified patient can still be identified.
    const wardId = await page.evaluate(async () => {
      const { triagePatient } = await import('/hospital/src/domain/er.js');
      const { transferPatient } = await import('/hospital/src/domain/patients.js');
      const { STAFF } = await import('/hospital/src/roles.js');
      const { db } = window.__hospital;
      const doctor = STAFF.find(s => s.id === 'doc-1');
      const p = triagePatient(db, doctor, {
        unidentified: true, sex: 'Female', arrivalMode: 'Ambulance', complaint: 'Syncope', level: 2, arrivedAt: db.now().toISOString(),
      });
      transferPatient(db, doctor, p.id, { unit: 'ward', bed: 'W12' });
      return p.id;
    });
    await page.goto(URL_ + `#/patient/${wardId}/overview`);
    const identity = page.locator('section[aria-label="Identity"]');
    await identity.locator('button:text-is("Update identity")').click();
    check(await page.inputValue('#er-sex') === 'Female', 'recorded sex not preselected');
    await page.fill('#er-name', 'Ward Found');
    await page.fill('#er-dob', '1950-01-01');
    await identity.locator('button:text-is("Save identity")').click();
    await header.locator('h1:text-is("Ward Found")').waitFor();
    check(await identity.count() === 0, 'Update identity still offered once identified');
  }],
  ['ER board sorts by urgency and shows summary', async ({ page }) => {
    await signOut(page);
    await signInAs(page, 'N2001');
    page.once('dialog', d => d.accept());
    await page.click('text=Reset demo data');
    await page.waitForFunction(() => !window.__hospital.db.state.patients.some(p => p.name === 'Test Arrival'));
    await page.goto(URL_ + '#/unit/er');
    await page.waitForSelector('table.er-board tbody tr');
    const heads = (await page.locator('table.board thead th').allTextContents()).join(',');
    check(heads === 'CTAS,Bed,Name,Complaint,Arrived,Seen,In ER,NEWS2,Disposition,Alerts', `ER heads: ${heads}`);
    const summary = await page.locator('[data-testid="er-summary"]').innerText();
    check(/^Waiting 4 · Not seen 3 · Boarding 1 · Longest stay 5 h \d\d$/.test(summary), `summary: ${summary}`);
    const names = () => page.locator('table.board tbody td.name').allInnerTexts();
    // Not seen by CTAS level, then the rest by arrival.
    const seeded = await names();
    check(seeded.join() === 'Corin Ashgrove,Mirela Stroud,Jasper Quillon,Rosalind Heskett,Dmitri Valcourt,Elowen Priddy,Ines Marlowe,Unknown patient 1',
      `order: ${seeded}`);
    const cell = (name, label) => page.locator(`table.board tbody tr:has-text("${name}") td[data-label="${label}"]`);
    check(await cell('Corin Ashgrove', 'Bed').innerText() === 'Waiting', 'waiting bed');
    check((await cell('Corin Ashgrove', 'Alerts').innerText()).includes('Sepsis screen +'), 'no sepsis chip');
    check(/^Not seen 5\d\/30 min$/.test(await cell('Mirela Stroud', 'Seen').locator('.er-red').innerText()), 'overdue wait not red');
    check(/^Awaiting ICU bed · 1 h 3\d$/.test(await cell('Rosalind Heskett', 'Disposition').innerText()), 'boarding text');
    check(/^5 h 0\d$/.test(await cell('Rosalind Heskett', 'In ER').locator('.er-amber').innerText()), 'long stay not amber');
    check(await cell('Elowen Priddy', 'Disposition').innerText() === 'Discharge home', 'home decision');
    check(/^✓ /.test(await cell('Elowen Priddy', 'Seen').innerText()), 'seen mark');
    check(/ · 2\d min$/.test(await cell('Unknown patient 1', 'Arrived').innerText()), 'arrived text');

    // Fresh arrivals take their places; an untriaged admission goes last.
    await page.goto(URL_ + '#/unit/ward');
    await page.evaluate(async () => {
      const { triagePatient } = await import('/hospital/src/domain/er.js');
      const { admitPatient } = await import('/hospital/src/domain/patients.js');
      const { STAFF } = await import('/hospital/src/roles.js');
      const { db } = window.__hospital;
      const nurse = STAFF.find(s => s.id === 'nur-1');
      for (const [name, level] of [['Fresh Three', 3], ['Fresh One', 1]]) {
        triagePatient(db, nurse, {
          name, level, sex: 'Female', dob: '1980-01-01', arrivalMode: 'Walk-in', complaint: 'Syncope', arrivedAt: db.now().toISOString(),
        });
      }
      admitPatient(db, STAFF.find(s => s.id === 'adm-1'), {
        name: 'Untriaged Board', sex: 'Male', dob: '1970-01-01', diagnosis: 'Test', attending: 'Dr. Aldous Quill', unit: 'er', bed: 'ER5',
      });
    });
    await page.goto(URL_ + '#/unit/er');
    await page.waitForSelector('table.er-board tbody tr');
    const after = await names();
    check(after.slice(0, 5).join() === 'Fresh One,Corin Ashgrove,Mirela Stroud,Fresh Three,Jasper Quillon', `order after arrivals: ${after}`);
    check(after.at(-1) === 'Untriaged Board', `untriaged not last: ${after}`);
    check(await cell('Untriaged Board', 'CTAS').innerText() === 'Not triaged', 'untriaged label');

    // A doctor deciding without pressing Seen counts as having seen the patient.
    await page.goto(URL_ + '#/unit/ward');
    await signOut(page);
    await signInAs(page, 'D1001');
    const freshId = await page.evaluate(() => window.__hospital.db.state.patients.find(p => p.name === 'Fresh One').id);
    await page.goto(URL_ + `#/patient/${freshId}/overview`);
    await page.click('button:text-is("Admit to ICU")');
    const header = page.locator('[data-testid="chart-header"]');
    await header.locator('text=Awaiting ICU bed').waitFor();
    check(/Arrived \d\d:\d\d · Seen \d\d:\d\d by/.test(await header.locator('.er-line').innerText()), 'ER line');
    await page.goto(URL_ + '#/unit/er');
    await page.waitForSelector('table.er-board tbody tr');
    check(/^✓ /.test(await cell('Fresh One', 'Seen').innerText()), 'decision did not mark seen');

    // Left without being seen is labelled on the Discharged list.
    await page.evaluate(async () => {
      const { leaveWithoutBeingSeen } = await import('/hospital/src/domain/er.js');
      const { STAFF } = await import('/hospital/src/roles.js');
      const { db } = window.__hospital;
      leaveWithoutBeingSeen(db, STAFF.find(s => s.id === 'nur-1'), db.state.patients.find(p => p.name === 'Fresh Three').id);
    });
    await page.goto(URL_ + '#/unit/discharged');
    await page.waitForSelector('table.board tbody tr:has-text("Fresh Three")');
    check((await cell('Fresh Three', 'Discharged').innerText()).includes('Left without being seen'), 'lwbs not labelled');
    check(await cell('Fresh Three', 'Bed').innerText() === '—', 'discharged bed of a waiting patient');
    check(!(await cell('Wendell Fairbank', 'Discharged').innerText()).includes('Left without'), 'discharge labelled lwbs');

    await page.goto(URL_ + '#/handover/er');
    await page.waitForSelector('.handover-card');
    const block = name => page.locator(`.handover-card:has(h2:has-text("${name}")) .handover-er`);
    const boarding = await block('Rosalind Heskett').innerText();
    check(['CTAS 2 · Emergent', 'In ER 5 h', 'Seen ', 'Awaiting ICU bed', 'Sepsis screen positive'].every(t => boarding.includes(t)), `ER block: ${boarding}`);
    check(/Not seen \d+\/15 min/.test(await block('Corin Ashgrove').innerText()), 'not seen missing');
    check((await block('Untriaged Board').innerText()).includes('Not triaged'), 'untriaged block');
    await page.goto(URL_ + '#/handover/ward');
    await page.waitForSelector('.handover-card');
    check(await page.locator('.handover-er').count() === 0, 'ward card has an ER block');
  }],
  ['ward escalation and risk on the chart', async ({ page }) => {
    await signOut(page);
    await signInAs(page, 'N2001');
    page.once('dialog', d => d.accept());
    await page.click('text=Reset demo data');
    await page.waitForFunction(() => !window.__hospital.db.state.patients.some(p => p.name === 'Fresh One'));
    const idOf = name => page.evaluate(n => window.__hospital.db.state.patients.find(p => p.name === n).id, name);
    const id = await idOf('Juniper Cask');
    await page.goto(URL_ + `#/patient/${id}/vitals`);
    const set = { hr: '115', sbp: '120', dbp: '75', rr: '22', spo2: '95', temp: '37', gcs: '15' }; // NEWS2 5
    for (const [f, value] of Object.entries(set)) await page.fill(`#v-${f}`, value);
    await page.click('button:text-is("Record vitals")');
    await page.click('a.tab:text-is("Overview")');

    const ward = page.locator('section[aria-label="Ward"]');
    const part = label => ward.locator(`section[aria-label="${label}"]`);
    const clean = async () => {
      const text = await ward.innerText();
      check(!/null|undefined|NaN/.test(text), `bad text in the Ward panel: ${text}`);
    };
    const button = (scope, text) => scope.locator(`button:text-is("${text}")`);
    await ward.waitFor();
    check((await part('Obs').innerText()).includes('Hourly (NEWS2 5) · last '), `obs: ${await part('Obs').innerText()}`);
    const escalation = part('Escalation');
    check((await escalation.innerText()).includes('Urgent'), 'no urgent escalation');
    check((await escalation.innerText()).includes('Not informed · '), 'informed step not shown as open');
    check(await button(escalation, 'Reviewed').count() === 0, 'a nurse may not record Reviewed');
    check(await button(part('Obs'), 'Change frequency').count() === 0, 'a nurse may not change the obs frequency');
    await clean();

    await button(escalation, 'Doctor informed').click();
    await button(escalation, 'Cancel').click();
    check(await page.locator('#wd-doctor').count() === 0, 'Cancel left the informed form open');
    await button(escalation, 'Doctor informed').click();
    check(await page.inputValue('#wd-informed-at') !== '', 'informed time not prefilled');
    await button(escalation, 'Save').click();
    await escalation.locator('[role="alert"]:text-is("Name the doctor informed")').waitFor();
    check(!(await page.locator('#wd-doctor-other').isVisible()), 'Other field shown before Other is chosen');
    await page.selectOption('#wd-doctor', 'other');
    check(await page.locator('#wd-doctor-other').isVisible(), 'no text field for Other');
    await page.selectOption('#wd-doctor', 'doc-1');
    await clean();
    await button(escalation, 'Save').click();
    await escalation.locator('text=Dr. Aldous Quill').waitFor();
    check(await button(escalation, 'Doctor informed').count() === 0, 'Doctor informed still offered');

    const morse = part('Risk assessments').locator('[data-tool="morse"]');
    await button(morse, 'Assess').click();
    await button(morse, 'Save').click();
    await morse.locator('[role="alert"]:text-is("Answer required: History of falling")').waitFor();
    for (const group of await morse.locator('fieldset').all()) await group.locator('input[type=radio]').first().check();
    for (const answer of ['Yes (25)', 'Furniture (30)']) await morse.locator(`label:has-text("${answer}") input`).check();
    await clean();
    await button(morse, 'Save').click();
    await morse.locator('text=55 High').waitFor();
    await button(morse, 'History').click();
    check((await morse.locator('li').allInnerTexts()).some(t => t.includes('55 High') && t.includes('Nurse Brindle Fenn')), 'history');
    await button(morse, 'History').click();
    check(await morse.locator('li').count() === 0, 'History did not close');
    await clean();

    await signOut(page);
    await signInAs(page, 'D1001');
    await page.goto(URL_ + `#/patient/${id}/overview`);
    await button(escalation, 'Reviewed').click();
    await page.selectOption('#wd-outcome', 'Continue current plan');
    await clean();
    await button(escalation, 'Save').click();
    await escalation.locator('text=— continue current plan').waitFor();
    check(/Reviewed \d\d:\d\d — continue current plan/.test(await escalation.innerText()), `reviewed: ${await escalation.innerText()}`);

    const obs = part('Obs');
    await button(obs, 'Change frequency').click();
    await button(obs, 'Save').click();
    await obs.locator('[role="alert"]').waitFor();
    await page.selectOption('#wd-interval', '240');
    await page.selectOption('#wd-duration', '480');
    await page.selectOption('#wd-reason', 'Clinical concern');
    await button(obs, 'Save').click();
    await obs.locator('text=4-hourly (Dr. Aldous Quill, until ').waitFor();
    await clean();
    await button(obs, 'Cancel override').click();
    await obs.locator('text=Hourly (NEWS2 5)').waitFor();

    const plan = part('Discharge plan');
    const today = await page.evaluate(async () => (await import('/hospital/src/ui/dom.js')).fmtDate(new Date()));
    await page.fill('#wd-edd', today);
    await button(plan, 'Set EDD').click();
    await plan.locator('[data-testid="edd-label"]:text-is("Today")').waitFor();
    await button(plan, 'Medically fit').click();
    await plan.locator('button[aria-pressed="true"]:has-text("Medically fit")').waitFor();
    await plan.locator('label:has-text("Transport arranged") input').check();
    await page.waitForFunction(i => window.__hospital.db.state.patients.find(p => p.id === i).dischargePlan.checks.transport, id);
    await clean();
    await page.click('.header-actions button:text-is("Discharge")');
    const warning = await page.locator('form[aria-label="Discharge patient"] .warn').innerText();
    check(warning === '5 checklist items not done: Medicines reconciled, Discharge prescription ready, Follow-up arranged, '
      + 'Patient and family education, Equipment / home support arranged', `warning: ${warning}`);

    // Outside the ward there is no Ward panel, only the risk assessments.
    await page.goto(URL_ + `#/patient/${await idOf('Tobias Ancrum')}/overview`);
    const card = page.locator('section[aria-label="Risk assessments"]');
    await card.waitFor();
    check(await ward.count() === 0, 'Ward panel on an ICU patient');
    check(await card.locator('button:text-is("Assess")').count() === 4, 'ICU risk tools');
    check(!/due|overdue/i.test(await card.innerText()), `due state outside the ward: ${await card.innerText()}`);
    const must = card.locator('[data-tool="must"]');
    await button(must, 'Assess').click();
    for (const group of await must.locator('fieldset').all()) await group.locator('input[type=radio]').first().check();
    await button(must, 'Save').click();
    await must.locator('text=0 Low').waitFor();
  }],
  ['ward board flags and sorts', async ({ page }) => {
    page.once('dialog', d => d.accept());
    await page.click('text=Reset demo data');
    await page.waitForFunction(() => !window.__hospital.db.state.riskAssessments.some(r => r.tool === 'must' && r.total === 0
      && window.__hospital.db.state.patients.find(p => p.id === r.patientId).name === 'Tobias Ancrum'));
    await page.goto(URL_ + '#/unit/ward');
    const summary = page.locator('[data-testid="ward-summary"]');
    await summary.waitFor();
    check(await summary.innerText() === 'Obs overdue 2 · Escalations open 1 · Risk due 1 · Home today 2', `summary: ${await summary.innerText()}`);
    const rows = page.locator('table.ward-board tbody tr');
    check(await rows.count() === 8, `ward rows ${await rows.count()}`);
    const cell = (row, label) => row.locator(`td[data-label="${label}"]`);
    check((await cell(rows.first(), 'Escalation').innerText()).includes('Urgent · informed, not reviewed'), `first row: ${await rows.first().innerText()}`);
    const overdue = rows.filter({ has: page.locator('td[data-label="Obs due"] .er-red') });
    check(await overdue.count() === 2, `red obs rows ${await overdue.count()}`);
    check((await cell(overdue.first(), 'Obs due').innerText()).includes('Overdue'), 'red obs not labelled Overdue');
    check((await cell(rows.nth(1), 'Obs due').innerText()).includes('Overdue'), 'overdue obs not sorted after the escalation');
    check(await rows.filter({ has: page.locator('td[data-label="Discharge"]', { hasText: 'Today' }) }).count() === 2, 'Home today rows');
    check(await rows.locator('.chip:text-is("Risk due")').count() === 1, 'Risk due chip');
    check(!/null|undefined|NaN/.test(await page.locator('#app').innerText()), 'bad text on the ward board');
    await page.goto(URL_ + '#/handover/ward');
    await page.waitForSelector('.handover-ward');
    check(await page.locator('.handover-ward').count() === 8, 'ward blocks on the handover');
    const text = await page.locator('main').innerText();
    for (const part of ['Obs:', 'Escalation:', 'Risk:', 'Discharge:', 'Morse 45 High', 'EDD Today']) check(text.includes(part), `handover lacks ${part}`);
    check(!/\b(null|undefined|NaN)\b/.test(text), 'bad text on the ward handover');
  }],
  ['doctor takes written consent with on-screen signatures', async ({ page }) => {
    if (await page.locator('#topbar button:has-text("Sign out")').count()) await signOut(page);
    await signInAs(page, 'D1001');
    const id = await idByName(page, 'Juniper Cask');
    const form = page.locator('form[aria-label="Take consent"]');
    const cvc = await planOnTab(page, id, { procedureId: 'cvc', side: 'Right' });
    await cvc.locator('button:text-is("Take consent")').click();
    check(!(await form.getByLabel('Side').locator('option').allInnerTexts()).includes('Bilateral'), 'Bilateral offered for a central line');
    const card = await planOnTab(page, id, { procedureId: 'chest_drain', side: 'Right' });
    await card.locator('button:text-is("Take consent")').click();
    check(await form.getByLabel('Procedure', { exact: true }).inputValue() === 'chest_drain'
      && await form.getByLabel('Procedure', { exact: true }).isDisabled(), 'procedure not fixed to the card');
    check(await form.getByLabel('Side').inputValue() === 'Right' && await form.getByLabel('Side').isDisabled(), 'side not fixed to the card');
    await form.getByLabel('Consent type').selectOption('Patient');
    await form.getByLabel('Patient has capacity to consent').selectOption('yes');
    const pad = name => form.locator(`[data-pad="${name}"]`);
    check(!(await pad('interpreter').isVisible()) && !(await form.getByLabel('Interpreter name').isVisible()), 'unused interpreter fields shown');
    await form.getByLabel('Consent type').selectOption('Substitute decision-maker');
    check(!(await form.getByLabel('Patient unable to sign (has capacity)').isVisible()), 'unable to sign offered to a decision-maker');
    await form.getByLabel('Consent type').selectOption('Patient');
    check(await pad('doctor').innerText().then(t => t.includes('Dr. Aldous Quill')), 'doctor pad not labelled with the doctor');
    check(await pad('consenter').locator('canvas').evaluate(c => getComputedStyle(c).touchAction) === 'none', 'touch-action is not none');
    const box = await pad('consenter').locator('canvas').boundingBox();
    check(box.width >= 300 && box.height >= 120, `pad too small: ${box.width} x ${box.height}`);
    await form.locator('button:text-is("Save consent")').click();
    check((await form.locator('p[role="alert"]').innerText()).startsWith('Signature needed'), 'unsigned save not refused');
    await form.getByLabel('Witness name').fill('Robin Cask');
    for (const name of ['consenter', 'witness', 'doctor']) await draw(page, pad(name));
    await pad('doctor').locator('button:text-is("Done")').click();
    await pad('doctor').locator('text=Signature captured').waitFor();
    await draw(page, pad('doctor')); // locked: nothing changes
    await form.locator('button:text-is("Save consent")').click();

    // Saving links the consent to the procedure it was taken from.
    await card.locator('text=Ready for time-out').waitFor();
    check(await page.evaluate(() => window.__hospital.db.state.procedures.at(-1).consentId === window.__hospital.db.state.consents.at(-1).id), 'consent not linked');
    await page.locator(`a[aria-label^="View consent: Chest drain"]`).click();
    const view = page.locator('[data-testid="consent"]');
    await view.locator('svg.signature').first().waitFor();
    check(await view.locator('svg.signature').count() === 3, `view signatures: ${await view.locator('svg.signature').count()}`);
    const saved = await page.evaluate(() => window.__hospital.db.state.consents.at(-1));
    check(saved.side === 'Right' && saved.witness.name === 'Robin Cask' && saved.interpreter === null, 'saved consent');
    await view.locator('a:text-is("Print")').click();
    await page.waitForSelector('.consent-print');
    const print = page.locator('.consent-print');
    check((await print.innerText()).includes('Chest drain'), 'print page lacks the procedure');
    check(await print.locator('svg.signature path').first().getAttribute('d').then(d => d.startsWith('M')), 'no path data');
    check(await print.locator('svg.signature').count() === 3, 'print signatures');
    await page.emulateMedia({ media: 'print' });
    check(!(await page.locator('#topbar').isVisible()), 'top bar shown in print');
    check(!(await print.locator('button, a').filter({ visible: true }).count()), 'controls shown in print');
    await page.emulateMedia({ media: null });

    // An unidentified arrival has no date of birth.
    await page.evaluate(i => { window.__hospital.db.state.patients.find(p => p.id === i).dob = null; }, id);
    await page.goto(URL_ + `#/consent/${saved.id}`);
    await page.goto(URL_ + `#/consent/${saved.id}/print`);
    const noDob = await print.innerText();
    check(noDob.includes('Date of birth: Not recorded') && !noDob.includes('1970'), `missing date of birth: ${noDob}`);
    await page.reload(); // drops the unsaved edit
    await page.waitForSelector('.consent-print');

    await page.goto(URL_ + '#/consent/nope/print');
    await page.waitForSelector('text=Consent not found');
    await signOut(page);
    await page.goto(URL_ + `#/consent/${saved.id}/print`);
    await page.waitForSelector('#login-id');
    check(await page.locator('.consent-print').count() === 0, 'consent shown signed out');
  }],
  ['a signature is cleared when what was signed or who signs changes, and only then', async ({ page }) => {
    await signInAs(page, 'D1001');
    const id = await idByName(page, 'Juniper Cask');
    const card = await planOnTab(page, id, { procedureId: 'lumbar_puncture' });
    await card.locator('button:text-is("Take consent")').click();
    const form = page.locator('form[aria-label="Take consent"]');
    const pad = name => form.locator(`[data-pad="${name}"]`);
    const ink = name => pad(name).locator('canvas').evaluate(c => c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(v => v));
    const notices = () => form.locator('[data-pad] .notice').filter({ visible: true }).allInnerTexts();
    await form.getByLabel('Interpreter used').check();

    // Edit a box, then sign and press Done without clicking anywhere else first.
    await form.getByLabel('Risks (one per line)').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' and headache');
    await draw(page, pad('consenter'));
    await pad('consenter').locator('button:text-is("Done")').click();
    check(await ink('consenter'), 'signature wiped after editing a box');
    await pad('consenter').locator('text=Signature captured').waitFor();

    for (const [label, signer] of [['Consenter name', 'consenter'], ['Witness name', 'witness'], ['Interpreter name', 'interpreter']]) {
      for (const name of ['consenter', 'witness', 'interpreter', 'doctor']) {
        await pad(name).locator('button:text-is("Clear")').click();
        await draw(page, pad(name));
      }
      await form.getByLabel(label).fill('Someone Else');
      check(!(await ink(signer)), `${label} change kept the signature`);
      for (const name of ['consenter', 'witness', 'interpreter', 'doctor']) {
        if (name !== signer) check(await ink(name), `${label} change cleared the ${name} pad`);
      }
    }
    await draw(page, pad('witness'));
    await form.getByLabel('Witness is a staff member').selectOption('nur-1');
    check(!(await ink('witness')), 'witness staff change kept the signature');

    // Naming a decision-maker clears the consenter pad only, and says so next to that pad.
    await form.getByLabel('Consent type').selectOption('Substitute decision-maker');
    for (const label of ['Decision-maker name', 'Relationship to patient']) {
      for (const name of ['consenter', 'witness', 'interpreter', 'doctor']) {
        await pad(name).locator('button:text-is("Clear")').click();
        await draw(page, pad(name));
      }
      check((await notices()).length === 0, `notice left after signing again: ${await notices()}`);
      await form.getByLabel(label).fill('Someone');
      check(!(await ink('consenter')) && await ink('doctor'), `${label} change did not clear just the consenter pad`);
      const shown = await notices();
      check(shown.length === 1 && shown[0].includes('Consenter’s signature') && await pad('consenter').locator('.notice').isVisible(),
        `${label} notice: ${shown}`);
    }
  }],
  ['verbal consent and unable-to-sign consent are saved; a nurse cannot take consent', async ({ page }) => {
    const id = await idByName(page, 'Juniper Cask');
    const form = page.locator('form[aria-label="Take consent"]');
    const pad = name => form.locator(`[data-pad="${name}"]`);
    const open = async procedureId => {
      const card = await planOnTab(page, id, { procedureId });
      await card.locator('button:text-is("Take consent")').click();
      await form.getByLabel('Patient has capacity to consent').selectOption('yes');
    };
    const save = async () => {
      const before = await page.evaluate(() => window.__hospital.db.state.consents.length);
      await form.locator('button:text-is("Save consent")').click();
      await page.waitForFunction(n => window.__hospital.db.state.consents.length > n, before);
      return page.evaluate(() => window.__hospital.db.state.consents.at(-1));
    };

    // A tick left over from a written procedure does not apply to a verbal one. Only a form that is not
    // tied to a procedure can change procedure, so it is mounted directly.
    await page.evaluate(async patientId => {
      const { db } = window.__hospital;
      const { consentForm } = await import('/hospital/src/ui/consent.js');
      const actor = db.state.staff.find(s => s.id === 'doc-1');
      const patient = db.state.patients.find(p => p.id === patientId);
      document.getElementById('app').replaceChildren(consentForm({ db, actor, rerender() {} }, patient, {}));
    }, id);
    await form.getByLabel('Procedure', { exact: true }).selectOption('lumbar_puncture');
    await form.getByLabel('Consent type').selectOption('Patient');
    await form.getByLabel('Patient unable to sign (has capacity)').check();
    await form.getByLabel('Procedure', { exact: true }).selectOption('urinary_catheter');
    check((await form.locator('h3').innerText()).toLowerCase() === 'witness (optional)', 'stale unable-to-sign tick');

    await open('urinary_catheter');
    check(!(await pad('consenter').isVisible()), 'consenter pad for verbal consent');
    await draw(page, pad('doctor'));
    const verbal = await save();
    check(verbal.procedureId === 'urinary_catheter' && !verbal.consenter && !verbal.witness && !verbal.unableToSign, 'verbal consent');

    await open('lumbar_puncture');
    await form.getByLabel('Patient unable to sign (has capacity)').check();
    check((await form.locator('h3').innerText()).toLowerCase() === 'witness (required)', 'witness not required');
    check(!(await pad('consenter').isVisible()), 'consenter pad when unable to sign');
    await draw(page, pad('doctor'));
    await form.locator('button:text-is("Save consent")').click();
    await form.locator('p[role="alert"]').waitFor();
    await form.getByLabel('Witness name').fill('Robin Cask');
    await draw(page, pad('witness'));
    const unable = await save();
    check(unable.unableToSign && !unable.consenter && unable.witness.name === 'Robin Cask', 'unable-to-sign consent');

    await signOut(page);
    await signInAs(page, 'N2001');
    await page.goto(URL_ + `#/patient/${id}/procedures`);
    await page.locator('[data-procedure]').first().waitFor();
    for (const name of ['Take consent', 'Link consent', 'Emergency consent', 'Plan procedure', 'Record done', 'Abandon', 'Withdraw']) {
      check(await page.locator(`main button:text-is("${name}")`).count() === 0, `nurse sees ${name}`);
    }
    await signOut(page);
  }],
  ['pad clears and unlocks; emergency consent is co-signed by a second doctor', async ({ page }) => {
    await signInAs(page, 'D1001');
    const card = await planOnTab(page, await idByName(page, 'Juniper Cask'), { procedureId: 'intubation', urgency: 'Emergency' });
    const procId = await card.getAttribute('data-procedure');
    await card.locator('button:text-is("Emergency consent")').click();
    const form = page.locator('form[aria-label="Emergency consent"]');
    await form.getByLabel('Reason', { exact: true }).selectOption('Life-threatening emergency');
    const second = await form.getByLabel('Second doctor', { exact: true }).locator('option').allInnerTexts();
    check(second.join('|') === '—|Dr. Juno Harrow|Dr. Orrin Vance|Dr. Petra Sollis|Dr. Linus Carrow', `second doctors: ${second}`);
    await form.getByLabel('Second doctor', { exact: true }).selectOption('doc-2');
    const pad = name => form.locator(`[data-pad="${name}"]`);
    const ink = () => pad('doctor').locator('canvas').evaluate(c => c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(v => v));
    await draw(page, pad('doctor'));
    check(await ink(), 'nothing drawn');
    await pad('doctor').locator('button:text-is("Done")').click();
    await pad('doctor').locator('button:text-is("Clear")').click();
    check(!(await ink()), 'Clear left ink');
    await draw(page, pad('doctor'));
    check(await ink(), 'pad still locked after Clear');
    await draw(page, pad('second'));
    await form.locator('button:text-is("Save emergency consent")').click();
    await page.waitForFunction(i => window.__hospital.db.state.procedures.find(p => p.id === i).consentId, procId);
    const saved = await page.evaluate(() => window.__hospital.db.state.consents.at(-1));
    check(saved.secondDoctor.id === 'doc-2' && saved.secondDoctor.signature.paths.length === 1, 'second doctor signature');
    await card.locator('text=Ready for time-out').waitFor();
  }],
  ['procedure gate end to end', async ({ page }) => {
    await page.locator('#topbar button:has-text("Sign out")').waitFor();
    page.once('dialog', d => d.accept());
    await page.click('text=Reset demo data');
    await page.waitForFunction(() => !window.__hospital.db.state.procedures.some(p => p.indication === 'Smoke'));
    if (await page.locator('#topbar button:has-text("Sign out")').count()) await signOut(page);
    await signInAs(page, 'D1001');
    const id = await page.evaluate(() => {
      const { state } = window.__hospital.db;
      return state.patients.find(p => !p.dischargedAt && p.stays.at(-1).unit === 'icu'
        && !state.procedures.some(x => x.patientId === p.id)
        && !state.events.some(e => e.patientId === p.id && e.type === 'central_line' && !e.endedAt)).id;
    });
    const tab = URL_ + `#/patient/${id}/procedures`;
    const card = page.locator('article[data-procedure]').filter({ hasText: 'Central venous catheter' }).first();
    const boxes = card.locator('fieldset input[type=checkbox]');
    const header = page.locator('[data-testid="chart-header"]');
    const locked = async () => {
      await card.locator('text=Consent pending — time-out locked').waitFor();
      check(await boxes.count() === 7, `time-out items: ${await boxes.count()}`);
      for (const box of await boxes.all()) check(await box.isDisabled(), 'time-out item enabled without consent');
    };
    const planCvc = async () => {
      await page.goto(tab);
      await page.click('main button:text-is("Plan procedure")');
      const plan = page.locator('form[aria-label="Plan procedure"]');
      await plan.getByLabel('Procedure', { exact: true }).selectOption('cvc');
      await plan.getByLabel('Side').selectOption('Right');
      check(!(await plan.getByLabel('Site').locator('option').allInnerTexts()).includes('L IJ'), 'left site offered for the right side');
      await plan.getByLabel('Site').selectOption('R IJ');
      await plan.getByLabel('Indication').fill('Vasopressors');
      await plan.locator('button:text-is("Save plan")').click();
      await card.waitFor();
    };
    const takeConsent = async () => {
      await card.locator('button:text-is("Take consent")').click();
      const form = card.locator('form[aria-label="Take consent"]');
      await form.getByLabel('Patient has capacity to consent').selectOption('yes');
      await form.getByLabel('Witness name').fill('Robin Cask');
      for (const name of ['consenter', 'witness', 'doctor']) await draw(page, form.locator(`[data-pad="${name}"]`));
      await form.locator('button:text-is("Save consent")').click();
      await card.locator('text=Ready for time-out').waitFor();
    };

    await planCvc();
    await locked();
    await header.locator('text=Procedure planned: Central venous catheter · consent pending').waitFor();
    await takeConsent();
    await header.locator('text=Consent valid: Central venous catheter').waitFor();
    for (const box of await boxes.all()) check(!(await box.isDisabled()), 'time-out item disabled with consent');

    await signOut(page);
    await signInAs(page, 'N2001');
    await page.goto(tab);
    await card.waitFor();
    for (let i = 0; i < 7; i++) {
      await boxes.nth(i).click();
      await page.waitForFunction(n => {
        const p = window.__hospital.db.state.procedures.at(-1);
        return Object.keys(p.timeout?.ticks ?? {}).length === n;
      }, i + 1);
    }
    await card.locator('text=Time-out done').waitFor();
    for (const box of await boxes.all()) check(await box.isDisabled() && await box.isChecked(), 'completed time-out not locked');
    check(await card.locator('button:text-is("Record done")').count() === 0, 'nurse sees Record done');

    await signOut(page);
    await signInAs(page, 'D1001');
    await page.goto(tab);
    await card.locator('button:text-is("Record done")').click();
    const done = card.locator('form[aria-label="Record done"]');
    check(await done.getByLabel('Operator').inputValue() === 'doc-1', 'operator does not default to the signed-in doctor');
    check(await done.getByLabel('Site').inputValue() === 'R IJ', 'site not prefilled');
    for (const label of ['Start', 'End']) {
      check(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(await done.getByLabel(label, { exact: true }).inputValue()), `${label} not prefilled`);
    }
    const inPlace = done.getByLabel('Device in place');
    check(await inPlace.inputValue() === 'yes', 'device in place does not default to yes');
    await done.getByLabel('Failed attempt').check();
    check(await inPlace.inputValue() === 'no', 'failed attempt left the device in place');
    await done.getByLabel('Failed attempt').uncheck();
    check(await inPlace.inputValue() === 'yes', 'device in place not restored');
    await done.locator('button:text-is("Save record")').click();
    check((await done.locator('p[role="alert"]').innerText()).includes('complications'), 'no complications accepted');
    await done.getByLabel('None', { exact: true }).check();
    await done.getByLabel('Specimens sent').selectOption('no');
    await done.getByLabel('Technique').fill('Seldinger');
    await done.locator('button:text-is("Save record")').click();
    await page.waitForFunction(() => window.__hospital.db.state.procedures.at(-1).status === 'done');
    const closed = page.locator('article[data-procedure]').filter({ hasText: 'Central venous catheter' });
    check(await closed.locator('.chip:text-is("Done")').count() === 1, 'card does not show Done');
    // Specimens can still be logged for 2 hours after it; nothing else is left to do.
    check((await closed.locator('button').allInnerTexts()).join() === 'Log specimen', 'closed procedure has other buttons');
    await page.goto(URL_ + `#/patient/${id}/bundles`);
    await page.waitForSelector('text=/CVC R IJ d\\d+/');
    // Recording a line or tube directly is labelled as such; other events are not.
    const events = page.locator('#event-select');
    const label = page.locator('label[for="event-select"]');
    const free = await events.locator('option').evaluateAll(o => o.map(x => x.value));
    for (const [type, text] of [['arterial_line', 'Record device already in place'], ['feeding_tube', 'Record device already in place'], ['sepsis', 'Start event']]) {
      if (!free.includes(type)) continue;
      await events.selectOption(type);
      check(await label.innerText() === text, `${type} label: ${await label.innerText()}`);
    }
    check(free.includes('arterial_line') || free.includes('feeding_tube'), 'no free device event to check');

    // A consent withdrawn before the time-out locks it again.
    await planCvc();
    await takeConsent();
    const consents = page.locator('[data-consent]').last();
    await consents.locator('button:text-is("Withdraw")').click();
    const withdraw = consents.locator('form[aria-label="Withdraw consent"]');
    await withdraw.getByLabel('Reason').selectOption('Patient withdrew');
    page.once('dialog', d => d.dismiss());
    await withdraw.locator('button:text-is("Withdraw consent")').click();
    check(await withdraw.count() === 1 && await withdraw.getByLabel('Reason').inputValue() === 'Patient withdrew', 'refused Withdraw lost the form');
    check(await page.evaluate(() => !window.__hospital.db.state.consents.at(-1).withdrawn), 'withdrawn without a yes');
    page.once('dialog', d => d.accept());
    await withdraw.locator('button:text-is("Withdraw consent")').click();
    await consents.locator('text=Withdrawn').first().waitFor();
    await locked();
  }],
  ['link an existing consent, abandon, narrow screen, and a read-only discharged chart', async ({ page }) => {
    const id = await idByName(page, 'Juniper Cask');
    const card = await planOnTab(page, id, { procedureId: 'lumbar_puncture' });
    check(await card.locator('button:text-is("Link consent")').count() === 0, 'Link consent offered with nothing to link');
    check(await card.locator('button:text-is("Emergency consent")').count() === 0, 'Emergency consent on an elective procedure');
    await page.evaluate(async patientId => {
      const { db } = window.__hospital;
      const { signConsent, squiggle } = await import('/hospital/src/domain/consent.js');
      const actor = db.state.staff.find(s => s.id === 'doc-1');
      signConsent(db, actor, patientId, {
        procedureId: 'lumbar_puncture', type: 'Patient', capacity: true, risks: [], benefits: [], alternatives: [],
        consenter: { name: 'A', signature: squiggle(1) }, witness: { name: 'B', signature: squiggle(2) }, doctorSignature: squiggle(3),
      });
    }, id);
    await page.reload();
    await page.goto(URL_ + `#/patient/${id}/procedures`);
    await card.waitFor();
    await card.locator('button:text-is("Link consent")').click();
    const link = card.locator('form[aria-label="Link consent"]');
    check(await link.locator('option').count() === 1, 'wrong consents offered');
    await link.locator('button:text-is("Link")').click();
    await card.locator('text=Ready for time-out').waitFor();

    // A phone-width screen: the pad shrinks to fit, and strokes still land where they are drawn.
    const other = await planOnTab(page, id, { procedureId: 'paracentesis' });
    await page.setViewportSize({ width: 320, height: 700 });
    await other.locator('button:text-is("Take consent")').click();
    const pad = other.locator('[data-pad="doctor"]');
    await draw(page, pad);
    const size = await pad.locator('canvas').evaluate(c => {
      const data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let right = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i]) right = Math.max(right, ((i - 3) / 4) % c.width);
      const r = c.getBoundingClientRect();
      return { right: right / c.width, edge: r.right, width: r.width, page: document.documentElement.scrollWidth };
    });
    check(size.page <= 320 && size.edge <= 320, `overflow at 320 px: ${JSON.stringify(size)}`);
    check(size.right > 0.87 && size.right < 0.93, `stroke mapped wrongly: ${size.right}`);
    await page.setViewportSize({ width: 1280, height: 720 });
    check((await pad.locator('canvas').boundingBox()).width >= 300, 'pad narrower than 300 px on a wide screen');

    await other.locator('button:text-is("Abandon")').click();
    const abandon = other.locator('form[aria-label="Abandon procedure"]');
    await abandon.getByLabel('Reason').selectOption('No longer indicated');
    // Refusing the confirmation keeps the form and the chosen reason.
    let asked = '';
    page.once('dialog', d => { asked = d.message(); d.dismiss(); });
    await abandon.locator('button:text-is("Abandon procedure")').click();
    check(asked.startsWith('Abandon Paracentesis'), `confirm text: ${asked}`);
    check(await abandon.count() === 1 && await abandon.getByLabel('Reason').inputValue() === 'No longer indicated', 'refused Abandon lost the form');
    check(await page.evaluate(() => window.__hospital.db.state.procedures.at(-1).status) === 'planned', 'abandoned without a yes');
    page.once('dialog', d => d.accept());
    await abandon.locator('button:text-is("Abandon procedure")').click();
    await page.locator('article[data-procedure] >> text=No longer indicated').waitFor();

    await page.evaluate(async patientId => {
      const { db } = window.__hospital;
      const { dischargePatient } = await import('/hospital/src/domain/patients.js');
      dischargePatient(db, db.state.staff.find(s => s.id === 'doc-1'), patientId, 'Home');
    }, id);
    await page.reload();
    await card.locator('.chip:text-is("Not done — discharged")').waitFor();
    check(await page.locator('.tab-body button, .tab-body input, .tab-body select').count() === 0, 'controls on a discharged chart');
    check(await page.locator('[data-testid="chart-header"] .chip.procedure').count() === 0, 'procedure chips after discharge');
  }],
  ['boards show consent pending and emergency procedure chips', async ({ page }) => {
    page.once('dialog', d => d.accept());
    await page.click('text=Reset demo data');
    await page.waitForFunction(() => !window.__hospital.db.state.procedures.some(p => p.indication === 'Smoke'));
    if (await page.locator('#topbar button:has-text("Sign out")').count()) await signOut(page);
    await signInAs(page, 'N2001');
    const alerts = async (unit, name) => {
      await page.goto(URL_ + `#/unit/${unit}`);
      return page.locator(`table.board tbody tr:has-text("${name}") td[data-label="Alerts"]`);
    };
    const has = async (cell, text) => cell.locator(`.chip:text-is("${text}")`).count();
    const er = await alerts('er', 'Rosalind Heskett');
    check(await has(er, 'Consent pending') === 1 && await has(er, 'Emergency procedure') === 0, `ER pending: ${await er.innerText()}`);
    const tubed = await alerts('er', 'Unknown patient 1');
    check(await has(tubed, 'Emergency procedure') === 1 && await has(tubed, 'Consent pending') === 0, `ER emergency: ${await tubed.innerText()}`);
    check(await has(await alerts('icu', 'Lysandra Pell'), 'Consent pending') === 0, 'ICU chip before anything is planned');
    check(await has(await alerts('ward', 'Juniper Cask'), 'Consent pending') === 0, 'ward chip before anything is planned');
    await page.evaluate(async () => {
      const { db } = window.__hospital;
      const { planProcedure } = await import('/hospital/src/domain/procedures.js');
      const actor = db.state.staff.find(s => s.id === 'doc-1');
      for (const name of ['Lysandra Pell', 'Juniper Cask']) {
        const { id } = db.state.patients.find(p => p.name === name);
        planProcedure(db, actor, id, { procedureId: 'lumbar_puncture', urgency: 'Elective', indication: 'Smoke' });
      }
    });
    await page.goto(URL_ + '#/compliance');
    for (const [unit, name] of [['icu', 'Lysandra Pell'], ['ward', 'Juniper Cask']]) {
      check(await has(await alerts(unit, name), 'Consent pending') === 1, `${unit} board lacks Consent pending`);
    }
    await page.goto(URL_ + '#/handover/ward');
    const block = page.locator('article.handover-card:has-text("Juniper Cask") .handover-procedures');
    check((await block.innerText()).includes('Lumbar puncture') && (await block.innerText()).includes('Consent pending'), `handover: ${await block.innerText()}`);
    // The seeded chest drain ended 75 minutes ago, which early in a shift is in the previous one.
    const earlier = await page.evaluate(async () => {
      const { db } = window.__hospital;
      const { shiftWindow } = await import('/hospital/src/time.js');
      const drain = db.state.procedures.find(p => p.procedureId === 'chest_drain' && p.status === 'done');
      return Date.parse(drain.done.endAt) < shiftWindow(db.now()).start.getTime();
    });
    if (earlier) await page.goto(URL_ + '#/handover/ward/previous');
    const drained = page.locator('article.handover-card:has-text("Perdita Wexcombe") .handover-procedures:has-text("Pneumothorax")');
    await drained.waitFor({ timeout: 5000 }).catch(() => {});
    check(await drained.count() === 1, `done procedure not in ${earlier ? 'previous' : 'current'} shift handover`);
    await signOut(page);
  }],
  ['take consent closes after signing; changed details clear pads; an expired time-out is repeated; another tab is picked up', async ({ page }) => {
    await signInAs(page, 'D1001');
    const id = await idByName(page, 'Lysandra Pell');
    const card = await planOnTab(page, id, { procedureId: 'paracentesis' });
    const procId = await card.getAttribute('data-procedure');
    const domain = (fn, arg) => page.evaluate(fn, arg);
    await card.locator('button:text-is("Take consent")').click();
    const form = card.locator('form[aria-label="Take consent"]');
    const pad = name => form.locator(`[data-pad="${name}"]`);
    const ink = name => pad(name).locator('canvas').evaluate(c => c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(v => v));
    const fill = async () => {
      await form.getByLabel('Patient has capacity to consent').selectOption('yes');
      await form.getByLabel('Witness name').fill('Robin Cask');
      for (const name of ['consenter', 'witness', 'doctor']) await draw(page, pad(name));
    };
    await fill();
    await form.getByLabel('Patient has capacity to consent').selectOption('');
    for (const name of ['consenter', 'witness', 'doctor']) check(!(await ink(name)), `capacity change left the ${name} pad`);
    await form.getByLabel('Interpreter used').check();
    await fill();
    await form.getByLabel('Language').fill('Arabic');
    for (const name of ['consenter', 'witness', 'doctor']) check(!(await ink(name)), `language change left the ${name} pad`);
    await form.getByLabel('Interpreter used').uncheck();
    await fill();
    // The procedure closes under the open form, so the consent saves but cannot be linked.
    await domain(async procId => {
      const { db } = window.__hospital;
      const { abandonProcedure } = await import('/hospital/src/domain/procedures.js');
      abandonProcedure(db, db.state.staff.find(s => s.id === 'doc-1'), procId, 'No longer indicated');
    }, procId);
    const before = await page.evaluate(() => window.__hospital.db.state.consents.length);
    await form.locator('button:text-is("Save consent")').click();
    await card.locator('p.alert:has-text("Procedure is closed")').waitFor();
    check(await page.locator('form[aria-label="Take consent"]').count() === 0, 'consent form still open');
    check(await page.evaluate(() => window.__hospital.db.state.consents.length) === before + 1, 'consent not saved once');

    const emergencyCard = await planOnTab(page, id, { procedureId: 'intubation', urgency: 'Emergency' });
    await emergencyCard.locator('button:text-is("Emergency consent")').click();
    const emergency = emergencyCard.locator('form[aria-label="Emergency consent"]');
    const inked = () => emergency.locator('[data-pad] canvas').evaluateAll(list => list.filter(c => c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(v => v)).length);
    const sign = async () => { for (const name of ['doctor', 'second']) await draw(page, emergency.locator(`[data-pad="${name}"]`)); };
    await emergency.getByLabel('Reason', { exact: true }).selectOption('Other');
    await sign();
    await emergency.getByLabel('Describe the reason').fill('Airway');
    check(await inked() === 0, 'other text change left a pad');
    await sign();
    await emergency.getByLabel('Reason', { exact: true }).selectOption('Life-threatening emergency');
    check(await inked() === 0, 'reason change left a pad');

    const line = await planOnTab(page, id, { procedureId: 'iv_cannula' });
    await line.waitFor();
    for (const box of await line.locator('fieldset input[type=checkbox]').all()) await box.check();
    await line.locator('text=Time-out done').waitFor();
    check(await line.locator('button:text-is("Repeat time-out")').count() === 0, 'repeat offered before expiry');
    await domain(() => {
      window.__hospital.db.state.procedures.at(-1).timeout.at = new Date(Date.now() - 3 * 3_600_000).toISOString();
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await line.locator('.chip:text-is("Time-out expired — repeat it")').waitFor();
    await page.locator('[data-testid="chart-header"] >> text=Peripheral IV cannula · time-out expired — repeat it').waitFor();
    await line.locator('button:text-is("Repeat time-out")').click();
    await line.locator('.chip:text-is("Ready for time-out")').waitFor();
    check(await line.locator('fieldset input:checked').count() === 0, 'ticks not cleared');

    const other = await page.context().newPage();
    await other.goto(URL_);
    await other.waitForFunction(() => window.__hospital);
    const planElsewhere = indication => other.evaluate(async ({ id, indication }) => {
      const { db } = window.__hospital;
      const { planProcedure } = await import('/hospital/src/domain/procedures.js');
      planProcedure(db, db.state.staff.find(s => s.id === 'doc-1'), id, { procedureId: 'lumbar_puncture', urgency: 'Elective', indication });
    }, { id, indication });
    const planned = text => page.locator(`article[data-procedure]:has-text("${text}")`);
    await planElsewhere('Other tab');
    await planned('Other tab').waitFor();

    // With a form open the screen is left alone, and says so, until the form is closed.
    await planned('Other tab').locator('button:text-is("Take consent")').click();
    const open = planned('Other tab').locator('form[aria-label="Take consent"]');
    await open.getByLabel('Witness name').fill('Half typed');
    await planElsewhere('Third tab');
    const stale = page.getByRole('status').filter({ hasText: 'Changed in another tab — save or cancel to see it' });
    await stale.waitFor();
    check(await open.getByLabel('Witness name').inputValue() === 'Half typed', 'open form lost to another tab');
    check(await planned('Third tab').count() === 0, 'redrawn over an open form');
    await open.locator('button:text-is("Cancel")').click();
    await planned('Third tab').waitFor();
    check(await stale.count() === 0, 'notice left after the redraw');
    await other.close();
    await signOut(page);
  }],
  ['theatre case end to end', async ({ page }) => {
    if (await page.locator('#topbar button:has-text("Sign out")').count()) await signOut(page);
    const as = async loginId => {
      if (await page.locator('#topbar button:has-text("Sign out")').count()) await signOut(page);
      await signInAs(page, loginId);
    };
    await as('S7001');
    check((await page.locator('#topbar .who').innerText()).includes('Dr. Orrin Vance, Surgeon'), 'role label missing on the top bar');
    const id = await idByName(page, 'Juniper Cask');
    const chart = URL_ + `#/patient/${id}/surgery`;
    const open = async loginId => {
      await as(loginId);
      await page.goto(chart);
      await page.locator('[data-case]').first().waitFor();
    };
    const card = page.locator('[data-case]').first();
    const header = page.locator('[data-testid="chart-header"]');
    const button = name => card.locator(`button:text-is("${name}")`);
    const status = label => card.locator(`h3 .chip:text-is("${label}")`).waitFor();
    const last = () => page.evaluate(() => window.__hospital.db.state.cases.at(-1));
    const sign = async (form, pads) => {
      for (const name of pads) await draw(page, form.locator(`[data-pad="${name}"]`));
    };

    await page.goto(chart);
    await page.click('button:text-is("Book operation")');
    const booking = page.locator('form[aria-label="Book operation"]');
    await booking.getByLabel('Operation', { exact: true }).selectOption({ label: 'Inguinal hernia repair' });
    await booking.getByLabel('Side').selectOption('Right');
    await booking.getByLabel('Anaesthesia', { exact: true }).selectOption('General');
    await booking.getByLabel('Indication').fill('Smoke hernia');
    await booking.getByLabel('Anaesthetist (optional for Local)').selectOption('ana-1');
    check(await booking.getByLabel('Estimated minutes').inputValue() === '60', 'minutes not from the catalogue');
    check(!(await booking.getByLabel('Blood likely').isChecked()), 'blood likely not from the catalogue');
    await booking.locator('button:text-is("Save booking")').click();
    await status('Consent pending');
    await header.getByText('Theatre today: Inguinal hernia repair · consent pending').waitFor();

    await button('Take surgical consent').click();
    let form = page.locator('form[aria-label="Take consent"]');
    check(await form.getByLabel('Operation').isDisabled() && await form.getByLabel('Side').inputValue() === 'Right', 'operation not fixed');
    const additional = form.getByLabel('Additional procedures that may be needed (one per line)');
    check(await additional.inputValue() === 'Mesh repair\nBowel resection if strangulated', 'additional list not from the catalogue');
    await form.getByLabel('Patient has capacity to consent').selectOption('yes');
    await form.getByLabel('Witness name').fill('Robin Cask');
    await sign(form, ['consenter', 'witness', 'doctor']);
    await additional.fill('Mesh repair\nBowel resection if strangulated\nDrain');
    check(await form.locator('[data-pad="consenter"] .notice').isVisible(), 'changing the additional list did not clear the signatures');
    await sign(form, ['consenter', 'witness', 'doctor']);
    await form.locator('button:text-is("Save consent")').click();
    await card.locator('[data-testid="readiness"] >> text=Surgical ✓').waitFor();

    await open('T8101');
    check(await card.locator('[data-phase="signIn"] input').count() === 7, 'sign in items');
    check(await card.locator('[data-phase="signIn"] input:not(:disabled)').count() === 0, 'sign in open before consent');
    await card.getByText('Consent or pre-op incomplete — sign in locked').waitFor();

    await open('A8001');
    await button('Take anaesthesia consent').click();
    form = page.locator('form[aria-label="Take consent"]');
    check(await form.getByLabel('Anaesthesia type').inputValue() === 'General', 'anaesthesia type not fixed');
    check((await form.getByLabel('Risks (one per line)').inputValue()).includes('Sore throat'), 'anaesthesia risks not prefilled');
    await form.getByLabel('Patient has capacity to consent').selectOption('yes');
    await form.getByLabel('Witness name').fill('Robin Cask');
    await sign(form, ['consenter', 'witness', 'doctor']);
    await form.locator('button:text-is("Save consent")').click();
    await status('Pre-op pending');

    await open('N2001');
    const preop = card.locator('[data-block="preop"]');
    const past = await page.evaluate(() => {
      const d = new Date(Date.now() - 8 * 3_600_000);
      return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    });
    await preop.getByLabel('Last food').fill(past);
    await preop.getByLabel('Last clear fluid').fill(past);
    await preop.locator('button:text-is("Save fasting times")').click();
    await preop.getByText(/Last food \d/).waitFor();
    const item = label => preop.getByRole('group', { name: label });
    check(await item('Identity band correct').getByLabel('N/A').isDisabled(), 'N/A offered for identity');
    check(await item('Operation site marked').getByLabel('N/A').isDisabled(), 'N/A offered for a sided operation');
    for (const label of ['Identity band correct', 'Allergies checked and recorded', 'Fasting confirmed', 'Consent forms present',
      'Operation site marked', 'Jewellery, make-up and prostheses removed', 'Pregnancy test done',
      'Group and save / blood available']) {
      await item(label).getByLabel(label === 'Pregnancy test done' ? 'N/A' : 'Yes').click();
    }
    // The last answer locks the list: declining the confirmation saves nothing and leaves it editable.
    const lastItem = item('Pre-op medicines given or withheld as instructed').getByLabel('Yes');
    let asked = '';
    page.once('dialog', d => { asked = d.message(); d.dismiss(); });
    await lastItem.click();
    check(asked.includes('locks it'), `no confirmation before the last answer: ${asked}`);
    const { preop: unsaved } = await last();
    check(!unsaved.completeAt && !unsaved.answers.meds, 'dismissed answer was saved');
    check(!(await lastItem.isChecked()) && await lastItem.isEnabled(), 'list not editable after dismissing');
    page.once('dialog', d => d.accept());
    await lastItem.click();
    await status('Ready for theatre');

    await open('T8101');
    for (const phase of ['signIn', 'timeOut', 'signOut']) {
      const boxes = card.locator(`[data-phase="${phase}"] input`);
      for (let i = 0; i < await boxes.count(); i++) await boxes.nth(i).check();
      await card.locator(`[data-phase="${phase}"] p:has-text("Complete ")`).waitFor();
      if (phase === 'signIn') await header.getByText('In theatre', { exact: true }).waitFor();
    }
    await status('Sign out done');

    await open('S7001');
    await button('Operation note').click();
    form = page.locator('form[aria-label="Operation note"]');
    const times = await page.evaluate(() => {
      const d = new Date(Date.now() - 60_000);
      return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    });
    for (const label of ['Into theatre', 'Anaesthesia start', 'Knife to skin', 'Closure', 'Out of theatre']) {
      await form.getByLabel(label, { exact: true }).fill(times);
    }
    await form.getByLabel('Specimens taken').selectOption('no');
    await form.getByLabel('None', { exact: true }).check();
    await form.locator('button:text-is("Sign operation note")').click();
    await form.locator('p[role="alert"]').waitFor(); // blood loss is not assumed to be nothing
    await form.getByLabel('Estimated blood loss (ml)').fill('20');
    await form.getByLabel('Additional procedure during the operation').selectOption('Covered by consent');
    await form.getByLabel('Mesh repair').check();
    await form.locator('button:text-is("Sign operation note")').click();
    await card.locator('[data-block="note"] >> text=Mesh repair').waitFor();
    check((await last()).note.additional.items.join() === 'Mesh repair', 'covered item not saved');
    await button('Add addendum').click();
    await card.locator('form[aria-label="Add addendum"] textarea').fill('Smoke addendum');
    await card.locator('form[aria-label="Add addendum"] button:text-is("Save addendum")').click();
    await card.locator('[data-block="note"] .addendum:has-text("Smoke addendum")').waitFor();

    await open('T8101');
    await button('Arrived in recovery').click();
    await card.locator('form[aria-label="Arrived in recovery"] button:text-is("Save arrival")').click();
    await status('In recovery');
    await button('Aldrete score').click();
    form = card.locator('form[aria-label="Aldrete score"]');
    for (const group of await form.locator('fieldset').all()) await group.locator('input[value="2"]').check();
    await form.locator('button:text-is("Save score")').click();
    await card.locator('[data-block="recovery"] >> text=10 ·').waitFor();
    await button('Discharge from recovery').click();
    form = card.locator('form[aria-label="Discharge from recovery"]');
    await form.getByLabel('Destination').selectOption({ label: 'Back to Medical Ward' });
    await form.locator('button:text-is("Discharge")').click();
    await status('Done');
    check(await page.locator('[data-testid="surgery-chips"]').count() === 0, 'theatre chip left after discharge from recovery');
  }],
  ['abandoned operation: noted after sign in, signed out without time out; an open form is not lost', async ({ page }) => {
    const id = await idByName(page, 'Cedric Holloway');
    // Booking, consent, pre-op and sign in through the domain: the step above covers their screens.
    await page.evaluate(async patientId => {
      const { db } = window.__hospital;
      const { bookCase, linkCaseConsent, skipPreop, tickWho } = await import('/hospital/src/domain/theatre.js');
      const { signConsent } = await import('/hospital/src/domain/consent.js');
      const { WHO_CHECKLIST } = await import('/hospital/src/data/theatre.js');
      const [surgeon, anaesthetist, nurse] = ['sur-1', 'ana-1', 'thn-1'].map(i => db.state.staff.find(s => s.id === i));
      const signature = { w: 300, h: 120, paths: ['M10 10 L20 20'] };
      const d = new Date();
      const two = n => String(n).padStart(2, '0');
      const c = bookCase(db, surgeon, patientId, {
        operationId: 'lap_appendix', urgency: 'Emergency', theatreId: 'or2', date: `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`,
        anaesthesiaType: 'General', indication: 'Smoke abandoned', surgeonId: surgeon.id, anaesthetistId: anaesthetist.id,
      });
      for (const [actor, slot, extra] of [[surgeon, 'surgical', { procedureId: 'lap_appendix', additional: [] }],
        [anaesthetist, 'anaesthesia', { anaesthesiaType: 'General' }]]) {
        const consent = signConsent(db, actor, patientId, {
          kind: slot, ...extra, type: 'Patient', capacity: true, risks: [], benefits: [], alternatives: [],
          consenter: { name: 'Cedric Holloway', signature }, witness: { name: 'Robin Cask', signature }, doctorSignature: signature,
        });
        linkCaseConsent(db, actor, c.id, slot, consent.id);
      }
      skipPreop(db, surgeon, c.id);
      for (const item of WHO_CHECKLIST.signIn) tickWho(db, nurse, c.id, 'signIn', item.id);
    }, id);

    const chart = URL_ + `#/patient/${id}/surgery`;
    const card = page.locator('[data-case]').first();
    const button = name => card.locator(`button:text-is("${name}")`);
    const open = async loginId => {
      if (await page.locator('#topbar button:has-text("Sign out")').count()) await signOut(page);
      await signInAs(page, loginId);
      await page.goto(chart);
      await card.waitFor();
    };

    await open('S7001');
    await button('Operation note').click();
    const form = page.locator('form[aria-label="Operation note"]');
    check(await form.getByLabel('Operation performed').inputValue() === '', 'an operation preselected before time out');
    await form.getByLabel('Operation performed').selectOption('Abandoned before start');
    // Ticking redraws the screen, so it asks before throwing the note away.
    const box = card.locator('[data-phase="timeOut"] input').first();
    let asked = '';
    page.once('dialog', d => { asked = d.message(); d.dismiss(); });
    await box.click();
    check(asked === 'Discard the open form?', `dialog: ${asked}`);
    check(!(await box.isChecked()) && await form.getByLabel('Operation performed').inputValue() === 'Abandoned before start', 'form or tick');
    check(await page.evaluate(() => !Object.keys(window.__hospital.db.state.cases.at(-1).who.timeOut.ticks).length), 'tick saved');

    const times = await page.evaluate(() => {
      const d = new Date(Date.now() - 60_000);
      return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    });
    for (const label of ['Into theatre', 'Anaesthesia start', 'Out of theatre']) await form.getByLabel(label, { exact: true }).fill(times);
    await form.getByLabel('Specimens taken').selectOption('no');
    await form.getByLabel('Estimated blood loss (ml)').fill('0');
    await form.getByLabel('None', { exact: true }).check();
    await form.getByLabel('Additional procedure during the operation').selectOption('None');
    await form.locator('button:text-is("Sign operation note")').click();
    await card.locator('[data-block="note"] >> text=Abandoned before start').waitFor();

    await open('T8101');
    const signOutBoxes = card.locator('[data-phase="signOut"] input');
    for (let i = 0; i < await signOutBoxes.count(); i++) await signOutBoxes.nth(i).click();
    await card.locator('[data-phase="signOut"] p:has-text("Complete ")').waitFor();
    await button('Arrived in recovery').click();
    await card.locator('button:text-is("Save arrival")').click();
    await button('Aldrete score').click();
    const aldrete = card.locator('form[aria-label="Aldrete score"]');
    for (const group of await aldrete.locator('fieldset').all()) await group.locator('input[value="2"]').check();
    await aldrete.locator('button:text-is("Save score")').click();
    await button('Discharge from recovery').click();
    await card.locator('button:text-is("Discharge")').click();
    await card.locator('h3 .chip:text-is("Done — abandoned")').waitFor();
    check(await page.evaluate(() => !window.__hospital.db.state.cases.at(-1).who.timeOut.completeAt), 'time out completed');
  }],
  ['surgical and anaesthesia consents show in the chart; theatre emergency, move, cancel, read-only', async ({ page }) => {
    const id = await idByName(page, 'Juniper Cask');
    await signOut(page);
    await signInAs(page, 'S7001');
    await page.goto(URL_ + `#/patient/${id}/procedures`);
    for (const title of ['Inguinal hernia repair — Right', 'Anaesthesia — General']) {
      await page.locator(`article[aria-label="Consent: ${title}"]`).waitFor();
    }
    const consents = await page.evaluate(i => window.__hospital.db.state.consents.filter(c => c.patientId === i && c.kind !== 'procedure'), id);
    for (const c of consents) {
      await page.goto(URL_ + `#/consent/${c.id}`);
      await page.locator('[data-testid="consent"]').waitFor();
      await page.goto(URL_ + `#/consent/${c.id}/print`);
      const title = c.kind === 'surgical' ? 'Inguinal hernia repair' : 'Anaesthesia — General';
      await page.locator(`.consent-print h1:text-is("Consent form — ${title}")`).waitFor();
    }

    // An emergency case: two doctors sign, pre-op is skipped, and the case is then moved and cancelled.
    await page.goto(URL_ + `#/patient/${id}/surgery`);
    await page.click('button:text-is("Book operation")');
    const booking = page.locator('form[aria-label="Book operation"]');
    await booking.getByLabel('Operation', { exact: true }).selectOption({ label: 'Laparotomy' });
    await booking.getByLabel('Urgency').selectOption('Emergency');
    await booking.getByLabel('Indication').fill('Smoke perforation');
    await booking.getByLabel('Anaesthetist (optional for Local)').selectOption('ana-1');
    await booking.getByLabel('Estimated minutes').fill('');
    await booking.locator('button:text-is("Save booking")').click();
    await booking.locator('p[role="alert"]:has-text("Minutes must be a whole number")').waitFor();
    await booking.getByLabel('Estimated minutes').fill('150');
    await booking.locator('button:text-is("Save booking")').click();
    const card = page.locator('[data-case]').first();
    await card.locator('h3:has-text("Laparotomy")').waitFor();
    await card.locator('button:text-is("Take blood consent")').waitFor();
    await card.locator('button:text-is("Emergency consent")').click();
    const form = page.locator('form[aria-label="Emergency consent"]');
    await form.getByLabel('Reason', { exact: true }).selectOption('Life-threatening emergency');
    check((await form.getByLabel('Additional procedures that may be needed (one per line)').inputValue()).includes('Stoma formation'), 'additional');
    await draw(page, form.locator('[data-pad="doctor"]'));
    await form.getByLabel('Second doctor', { exact: true }).selectOption('ana-1');
    await draw(page, form.locator('[data-pad="second"]'));
    await form.locator('button:text-is("Save emergency consent")').click();
    await card.locator('h3 .chip:text-is("Pre-op pending")').waitFor();
    page.once('dialog', d => d.accept());
    await card.locator('button:text-is("Skip pre-op — emergency")').click();
    await card.locator('h3 .chip:text-is("Ready for theatre")').waitFor();
    await card.locator('button:text-is("Move")').click();
    await card.locator('form[aria-label="Move case"]').getByLabel('Theatre').selectOption('or2');
    await card.locator('form[aria-label="Move case"] button:text-is("Move")').click();
    await page.waitForFunction(() => window.__hospital.db.state.cases.at(-1).theatreId === 'or2');
    await card.locator('button:text-is("Cancel operation")').click();
    await card.locator('form[aria-label="Cancel operation"]').getByLabel('Reason').selectOption('Theatre time ran out');
    page.once('dialog', d => d.accept());
    await card.locator('form[aria-label="Cancel operation"] button:text-is("Cancel operation")').click();
    await card.locator('h3 .chip:text-is("Cancelled")').waitFor();
    check(await card.locator('button, input').count() === 0, 'a cancelled case still has controls');

    // Phone width: the tab does not scroll sideways.
    const size = page.viewportSize();
    await page.setViewportSize({ width: 360, height: 800 });
    check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'surgery tab scrolls sideways');
    await page.setViewportSize(size);

    await page.evaluate(async i => {
      const { db } = window.__hospital;
      const { dischargePatient } = await import('/hospital/src/domain/patients.js');
      dischargePatient(db, db.state.staff.find(s => s.id === 'doc-1'), i, 'Smoke');
    }, id);
    await page.goto(URL_ + `#/patient/${id}/procedures`);
    await page.locator('article[aria-label="Consent: Anaesthesia — General"]').waitFor();
    await page.goto(URL_ + `#/patient/${id}/surgery`);
    await page.locator('[data-case]').first().waitFor();
    check(await page.locator('.tab-body button, .tab-body input:not(:disabled)').count() === 0, 'discharged surgery tab has controls');
    await signOut(page);
  }],
  ['theatres page lists cases in order with summary and readiness', async ({ page }) => {
    if (await page.locator('#topbar button:has-text("Sign out")').count()) await signOut(page);
    await page.evaluate(() => window.__hospital.db.reset()); // the seeded lists, whatever earlier steps booked
    await signInAs(page, 'S7001');
    await page.waitForFunction(() => location.hash === '#/theatres');
    const summary = page.locator('[data-testid="theatre-summary"]');
    const column = name => page.locator(`section[aria-label="${name}"]`);
    const field = (name, label) => column(name).locator(`.theatre-row [data-label="${label}"]`).allInnerTexts();
    check(await summary.innerText() === '8 cases · 1 consent pending · 2 in theatre · 1 cancelled', `summary: ${await summary.innerText()}`);
    const names = async name => (await field(name, 'Patient')).join();
    check(await names('OR 1') === 'Rosalind Heskett,Nadia Fenton,Tobias Ancrum,Tobias Ancrum', `OR 1: ${await names('OR 1')}`);
    check(await names('OR 2') === 'Bertram Oakes,Maribel Tashe,Alaric Dunmore,Hollis Brandt', `OR 2: ${await names('OR 2')}`);
    check((await field('OR 1', 'Start')).join() === '08:00,10:30,11:30,12:15', `OR 1 starts: ${await field('OR 1', 'Start')}`);
    check((await field('OR 2', 'Start')).join() === '08:00,09:00,11:30,—', `OR 2 starts: ${await field('OR 2', 'Start')}`);
    const row = name => page.locator(`.theatre-row:has-text("${name}")`);
    check((await row('Alaric Dunmore').locator('[data-testid="readiness"]').innerText()).replace(/\s+/g, ' ')
      === 'Surgical ✓ Anaesthesia ✗ Blood — Pre-op ✗', 'readiness chips');
    check(await row('Rosalind Heskett').locator('.chip.overdue:text-is("Emergency")').count() === 1, 'emergency not red');
    check(await row('Hollis Brandt').evaluate(n => n.classList.contains('cancelled')), 'cancelled row not struck through');

    // The date box navigates on Go or Enter only, and not to a half-typed year.
    const picker = page.getByLabel('Go to date');
    const today = await picker.inputValue();
    await picker.fill('0002-12-01');
    await picker.press('Enter');
    await picker.fill('2031-01-05');
    check(await page.evaluate(() => location.hash) === '#/theatres', 'typing a date navigated');
    await page.click('button:text-is("Go")');
    await page.waitForFunction(() => location.hash === '#/theatres/2031-01-05');
    await page.locator('#app strong:has-text("2031")').waitFor(); // redrawn, or the next fill lands on the old box
    await picker.fill(today);
    await picker.press('Enter');
    await page.waitForFunction(d => location.hash === `#/theatres/${d}`, today);

    await page.click('a:text-is("Next day")');
    await summary.getByText('2 cases ·').waitFor();
    check(await names('OR 1') === 'Hollis Brandt,Orin Vexley', `tomorrow: ${await names('OR 1')}`);
    await row('Orin Vexley').locator('button[data-dir="up"]').click();
    await page.waitForFunction(() => document.querySelector('.theatre-row [data-label="Patient"]').innerText === 'Orin Vexley');
    check((await field('OR 1', 'Start')).join() === '08:00,08:30', `starts after reorder: ${await field('OR 1', 'Start')}`);
    check(await page.evaluate(() => document.activeElement?.dataset.dir !== undefined), 'focus lost after reorder');

    const size = page.viewportSize();
    await page.setViewportSize({ width: 360, height: 800 });
    check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'theatres page scrolls sideways');
    await page.setViewportSize(size);
    await page.click('a:text-is("Today")');
    await page.waitForFunction(() => location.hash === '#/theatres');
    await page.click('a:text-is("Previous day")');
    await summary.getByText('1 case ·').waitFor();

    await signOut(page);
    await signInAs(page, 'N2001');
    await page.click('#topbar a:text-is("Theatres")');
    await summary.waitFor();
    check(await page.locator('button[data-dir]').count() === 0, 'a nurse can reorder');
    const alerts = async (unit, name) => {
      await page.goto(URL_ + `#/unit/${unit}`);
      return page.locator(`table.board tbody tr:has-text("${name}") td[data-label="Alerts"]`).innerText();
    };
    const has = async (unit, name, chip) => check((await alerts(unit, name)).includes(chip), `${name}: no ${chip} in ${await alerts(unit, name)}`);
    await has('icu', 'Maribel Tashe', 'In theatre');
    await has('icu', 'Maribel Tashe', 'Theatre today');
    await has('ward', 'Alaric Dunmore', 'Consent pending');
    await has('ward', 'Perdita Wexcombe', 'Consent needed after surgery');
    await has('er', 'Rosalind Heskett', 'ICU transfer needed');
    await page.evaluate(() => window.__hospital.db.reset());
    await signOut(page);
  }],
  ['frozen section during an operation', async ({ page }) => {
    if (await page.locator('#topbar button:has-text("Sign out")').count()) await signOut(page);
    await page.evaluate(() => window.__hospital.db.reset());
    const chart = URL_ + `#/patient/${await idByName(page, 'Maribel Tashe')}/surgery`;
    await signInAs(page, 'T8101');
    await page.goto(chart);
    const card = page.locator('[data-case]:has(h3:has-text("Laparotomy"))');
    const block = card.locator('[data-block="specimens"]');
    await block.locator('button:text-is("Log specimen")').click();
    const form = block.locator('form[aria-label="Log specimen"]');
    await form.getByLabel('Site').selectOption('Lymph node');
    await form.getByLabel('Description').fill('Smoke node');
    await form.getByLabel('Container').selectOption('Fresh');
    await form.getByLabel('Frozen section — patient in theatre').check();
    // Ticking redraws the screen, so it asks before throwing the half-filled form away.
    let asked = '';
    page.once('dialog', d => { asked = d.message(); d.dismiss(); });
    await card.locator('[data-phase="signOut"] input').first().click();
    check(asked === 'Discard the open form?', `dialog: ${asked}`);
    await form.locator('button:text-is("Save specimen")').click();
    await block.locator('tbody tr:has-text("Smoke node")').waitFor();
    await page.locator('[data-testid="histology-chips"] >> text=Frozen section pending').waitFor();
    await page.goto(URL_ + '#/theatres');
    await page.locator('.theatre-row:has-text("Maribel Tashe") .chip:text-is("Frozen section pending")').waitFor();
    await signOut(page);

    await signInAs(page, 'H4101');
    await page.waitForFunction(() => location.hash === '#/queue/histopathology');
    await page.locator('#topbar a:text-is("Histopathology")[aria-current="page"]').waitFor();
    check(await page.locator('#app h2').first().innerText().then(t => /frozen sections waiting/i.test(t)), 'frozen sections not first');
    const waiting = page.locator('section[aria-label="Frozen sections waiting"] article:has-text("Smoke node")');
    check(await waiting.evaluate(n => n.classList.contains('frozen-card')), 'frozen section not red');
    check((await waiting.innerText()).match(/sent \d+ min ago/), 'no minutes since sent');
    await waiting.getByLabel('Result', { exact: true }).selectOption('Margins clear');
    await waiting.getByLabel('Surgeon told').selectOption('sur-1');
    await waiting.locator('button:text-is("Record result")').click();
    await waiting.waitFor({ state: 'detached' });
    await signOut(page);

    await signInAs(page, 'T8101');
    await page.goto(chart);
    const result = block.locator('.frozen-result:has-text("Margins clear")');
    await result.waitFor();
    check((await result.innerText()).includes('Told Dr. Orrin Vance'), 'surgeon told missing');
    await signOut(page);
  }],
  ['routine specimen to report and review', async ({ page }) => {
    const id = await idByName(page, 'Maribel Tashe');
    const chart = URL_ + `#/patient/${id}/surgery`;
    const card = page.locator('[data-case]:has(h3:has-text("Laparotomy"))');
    const block = card.locator('[data-block="specimens"]');
    const open = async loginId => {
      if (await page.locator('#topbar button:has-text("Sign out")').count()) await signOut(page);
      await signInAs(page, loginId);
      await page.goto(chart);
      await block.waitFor();
    };
    await open('T8101');
    await block.locator('button:text-is("Log specimen")').click();
    await block.getByLabel('Site').selectOption('Appendix');
    await block.getByLabel('Description').fill('Smoke appendix');
    await block.locator('button:text-is("Save specimen")').click();
    const row = block.locator('tbody tr:has-text("Smoke appendix")');
    await row.waitFor();
    const specimen = await page.evaluate(() => window.__hospital.db.state.specimens.at(-1));
    const tick = card.locator('[data-phase="signOut"]').getByLabel('Specimens labelled');
    await tick.click();
    await card.locator('[data-phase="signOut"] p[role="alert"]').waitFor();
    check(!(await tick.isChecked()), 'ticked with a specimen unlabelled');
    for (const s of await block.locator('tbody tr').all()) {
      const confirm = s.locator('button:text-is("Confirm labelled")');
      if (await confirm.count()) await confirm.click();
    }
    await row.locator('.chip:text-is("Labelled ✓")').waitFor();

    await row.locator('a:text-is("Print label")').click();
    const label = page.locator('[data-testid="specimen-label"]');
    await label.waitFor();
    const text = await label.innerText();
    for (const part of [specimen.label, 'Maribel Tashe', 'Appendix', 'Date of birth']) check(text.includes(part), `label lacks ${part}: ${text}`);
    await page.goto(chart);
    const boxes = card.locator('[data-phase="signOut"] input');
    for (let i = 0; i < await boxes.count(); i++) await boxes.nth(i).check();
    await card.locator('[data-phase="signOut"] p:has-text("Complete ")').waitFor();
    check(await block.locator('button:text-is("Log specimen")').count() === 0, 'logging open after sign out');

    // The note lists what was logged instead of asking for it.
    await open('S7001');
    await card.locator('button:text-is("Operation note")').click();
    const note = page.locator('form[aria-label="Operation note"]');
    await note.getByText(`Specimens (from the log):`).waitFor();
    check((await note.innerText()).includes(specimen.label) && await note.getByLabel('Specimens taken').count() === 0, 'manual specimen fields shown');

    await signOut(page);
    await signInAs(page, 'L4001');
    await page.click('#topbar a:text-is("Histopathology")');
    const receive = page.locator(`section[aria-label="To receive"] article[data-specimen="${specimen.id}"]`);
    await receive.locator('button:text-is("Receive")').click();
    await receive.waitFor({ state: 'detached' });

    await signOut(page);
    await signInAs(page, 'H4101');
    const request = page.locator(`section[aria-label="To report"] article[data-request="${specimen.requestId}"]`);
    await request.locator('button:text-is("Report")').click();
    const form = request.locator('form[aria-label="Histology report"]');
    // With parts missing there is nothing to confirm: the message shows.
    let asked = 0;
    const count = d => { asked++; d.dismiss(); };
    page.on('dialog', count);
    await form.locator('button:text-is("Save report")').click();
    await form.locator('p.alert:has-text("are required")').waitFor();
    page.off('dialog', count);
    check(asked === 0, 'asked to confirm an incomplete report');
    await form.getByLabel('Macroscopic description').fill('Smoke macro');
    await form.getByLabel('Microscopic description').fill('Smoke micro');
    await form.getByLabel('Diagnosis').fill('Smoke carcinoid');
    await form.getByLabel('Urgent / unexpected finding').check();
    page.once('dialog', d => d.accept());
    await form.locator('button:text-is("Save report")').click();
    await request.waitFor({ state: 'detached' });

    await open('S7001');
    const chips = page.locator('[data-testid="histology-chips"]');
    await chips.locator('text=Urgent histology').waitFor();
    await page.goto(URL_ + `#/patient/${id}/labs`);
    await page.locator('.histology-card:has-text("Smoke carcinoid")').waitFor();
    await open('N2001');
    await page.goto(URL_ + '#/handover/icu');
    await page.locator('article.handover-card:has-text("Maribel Tashe") .handover-histology:has-text("Smoke carcinoid")').waitFor();
    await open('S7001');
    const size = page.viewportSize();
    await page.setViewportSize({ width: 360, height: 800 });
    check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'surgery tab with specimens scrolls sideways');
    await page.setViewportSize(size);
    await block.locator('button:text-is("Reviewed")').click();
    await block.getByText('Reviewed:').waitFor();
    check(await chips.locator('text=Urgent histology').count() === 0, 'urgent chip left after review');
    await signOut(page);
  }],
  ['specimen from a bedside procedure', async ({ page }) => {
    const id = await idByName(page, 'Lysandra Pell');
    await page.evaluate(async patientId => {
      const { db } = window.__hospital;
      const { planProcedure, tickTimeout } = await import('/hospital/src/domain/procedures.js');
      const { TIMEOUT_CHECKLIST } = await import('/hospital/src/data/procedures.js');
      const doctor = db.state.staff.find(s => s.id === 'doc-1');
      const p = planProcedure(db, doctor, patientId, { procedureId: 'iv_cannula', urgency: 'Elective', indication: 'Smoke urine' });
      for (const item of TIMEOUT_CHECKLIST) tickTimeout(db, doctor, p.id, item.id, true);
    }, id);
    await signInAs(page, 'D1001');
    await page.goto(URL_ + `#/patient/${id}/procedures`);
    const card = page.locator('article[data-procedure]:has-text("Smoke urine")');
    await card.locator('button:text-is("Log specimen")').click();
    const log = card.locator('form[aria-label="Log specimen"]');
    check(await log.getByLabel('Frozen section — patient in theatre').count() === 0, 'frozen section offered at the bedside');
    await log.getByLabel('Site').selectOption('Other');
    await log.getByLabel('Description').fill('Smoke urine sample');
    await log.locator('button:text-is("Save specimen")').click();
    await card.locator('[data-block="specimens"] tbody tr:has-text("Not sent")').waitFor();
    await card.locator('button:text-is("Record done")').click();
    const done = card.locator('form[aria-label="Record done"]');
    await done.getByText('Specimens (from the log):').waitFor();
    check(await done.getByLabel('Specimens sent').count() === 0, 'manual specimen fields shown');
    await done.getByLabel('None', { exact: true }).check();
    await done.locator('button:text-is("Save record")').click();
    await card.locator('[data-block="specimens"] tbody tr:has-text("Sent")').waitFor();
    await page.evaluate(() => window.__hospital.db.reset());
    await signOut(page);
  }],
  ['nurse logs supplies and reverses it, and assigns and returns a pump', async ({ page }) => {
    if (await page.locator('#topbar button:has-text("Sign out")').count()) await signOut(page);
    await page.evaluate(() => window.__hospital.db.reset());
    const id = await idByName(page, 'Maribel Tashe'); // on the ICU
    const stock = () => page.evaluate(() => window.__hospital.db.state.stock.icu.dressing_pack);
    const before = await stock();
    await signInAs(page, 'N2001');
    await page.goto(URL_ + `#/patient/${id}/supplies`);
    const supplies = page.locator('section[data-block="supplies"]');
    await supplies.locator('button:text-is("Log item")').click();
    const form = supplies.locator('form[aria-label="Log item"]');
    await form.getByLabel('Item').selectOption('dressing_pack');
    await form.getByLabel('Quantity').fill('2');
    await form.locator('button:text-is("Save item")').click();
    await supplies.locator('button[aria-label="Reverse Dressing pack ×2"]').waitFor();
    check(await stock() === before - 2, `stock after use: ${await stock()}, was ${before}`);
    await supplies.locator('button[aria-label="Reverse Dressing pack ×2"]').click();
    await supplies.locator('.chip:text-is("Reversed")').waitFor();
    check(await stock() === before, `stock after reversal: ${await stock()}, was ${before}`);

    const equipment = page.locator('section[data-block="equipment"]');
    await equipment.locator('button:text-is("Assign equipment")').click();
    const assign = equipment.locator('form[aria-label="Assign equipment"]');
    await assign.getByLabel('Type').selectOption('pump');
    const pump = await assign.getByLabel('Free item').locator('option').first().getAttribute('value');
    await assign.locator('button:text-is("Assign")').click();
    await equipment.locator(`button[aria-label="Return ${pump}"]`).waitFor();
    await page.click('#topbar a:text-is("Equipment")');
    await page.locator('#app h1:text-is("Equipment")').waitFor();
    const row = page.locator(`table.board tbody tr:has(td[data-label="Item"] > div:text-is("${pump}"))`);
    check((await row.innerText()).includes('Maribel Tashe'), `equipment row: ${await row.innerText()}`);
    await row.locator(`button[aria-label="Return ${pump}"]`).click();
    await row.getByText('Free', { exact: true }).waitFor();
    await noStrayValues(page, 'equipment page');
    await page.goto(URL_ + `#/patient/${id}/supplies`);
    await equipment.locator('td[data-label="Returned"]').first().waitFor();
    await noStrayValues(page, 'supplies tab');
    await signOut(page);
  }],
  ['theatre nurse logs a suture on a signed-in case', async ({ page }) => {
    const id = await idByName(page, 'Maribel Tashe');
    const stock = () => page.evaluate(() => window.__hospital.db.state.stock.theatre.suture_absorbable);
    const before = await stock();
    await signInAs(page, 'T8101');
    await page.goto(URL_ + `#/patient/${id}/surgery`);
    const block = page.locator('[data-case]:has(h3:has-text("Laparotomy")) [data-block="items"]');
    await block.locator('button:text-is("Log item")').click();
    await block.getByLabel('Item', { exact: true }).selectOption('suture_absorbable');
    await block.locator('button:text-is("Save item")').click();
    await block.locator('tbody tr:has-text("Suture (absorbable)")').waitFor();
    check(await stock() === before - 1, `theatre stock: ${await stock()}, was ${before}`);
    await noStrayValues(page, 'items used block');
    await noSidewaysScroll(page, 'surgery tab with items');
    await signOut(page);
  }],
  ['admin restocks and edits a price', async ({ page }) => {
    const count = () => page.evaluate(() => window.__hospital.db.state.stock.ward.dressing_pack);
    const before = await count();
    await signInAs(page, 'A9001');
    await page.click('#topbar a:text-is("Stock")');
    await page.locator('.chip:text-is("Low")').first().waitFor();
    await page.locator('button:text-is("Restock")').click();
    const form = page.locator('form[aria-label="Restock"]');
    await form.getByLabel('Store').selectOption('ward');
    await form.getByLabel('Item').selectOption('dressing_pack');
    await form.getByLabel('Quantity').fill('25');
    await form.locator('button:text-is("Add to stock")').click();
    await form.waitFor({ state: 'detached' });
    check(await count() === before + 25, `ward stock: ${await count()}, was ${before}`);
    await noStrayValues(page, 'stock page');
    await noSidewaysScroll(page, 'stock page');

    await page.click('#topbar a:text-is("Prices")');
    const price = page.locator('form[aria-label="Price: ICU bed"]');
    await price.locator('input').fill('1.5');
    await price.locator('button').click();
    await price.locator('p.alert:has-text("whole number")').waitFor();
    await price.locator('input').fill('6500');
    await price.locator('button').click();
    await page.locator('td[data-label="Price"]:has-text("EGP 6,500")').waitFor();
    await noStrayValues(page, 'prices page');
    await noSidewaysScroll(page, 'prices page');
    await page.click('#topbar a:text-is("Equipment")');
    await page.locator('#app h1:text-is("Equipment")').waitFor();
    await page.locator('table.board tbody tr').first().waitFor();
    check(await page.locator('#app button').count() === 0, 'admin can change equipment');
    await noSidewaysScroll(page, 'equipment page');
    await page.evaluate(() => window.__hospital.db.reset());
    await signOut(page);
  }],
  ['admin sees a seeded patient’s charges; a nurse has no Charges tab', async ({ page }) => {
    const id = await idByName(page, 'Orin Vexley');
    await signInAs(page, 'A9001');
    await page.goto(URL_ + `#/patient/${id}/overview`);
    await page.click('nav.tabs a:text-is("Charges")');
    for (const group of ['Bed', 'Lab', 'Equipment', 'Supplies']) await page.locator(`.tab-body h3:text-is("${group}")`).waitFor();
    const total = await page.locator('[data-testid="grand-total"]').innerText();
    check(/^Total: EGP [1-9][\d,]*$/.test(total), `grand total: ${total}`);
    check((await page.locator('.tab-body').innerText()).includes('Running estimate — not an invoice'), 'no estimate note');
    await noStrayValues(page, 'charges tab');
    await noSidewaysScroll(page, 'charges tab');
    await signOut(page);
    await signInAs(page, 'N2001');
    await page.goto(URL_ + `#/patient/${id}/overview`);
    await page.locator('nav.tabs').waitFor();
    check(await page.locator('nav.tabs a:text-is("Charges")').count() === 0, 'nurse is offered Charges');
    await signOut(page);
  }],
  ['finance lands on Accounts, filters by payer and opens a chart from a row; a nurse is refused', async ({ page }) => {
    await signInAs(page, 'F7001');
    await page.locator('#app h1:text-is("Accounts")').waitFor();
    check(await page.evaluate(() => location.hash) === '#/accounts', 'finance does not start on Accounts');
    await page.locator('#topbar a[aria-current="page"]:text-is("Accounts")').waitFor();
    const rows = page.locator('#app table.board tbody tr');
    check(await rows.filter({ hasText: '31–60 days' }).count() > 0, 'no old unpaid invoice');
    check(await rows.filter({ hasText: 'Wendell Fairbank' }).count() > 0, 'no discharged patient owing');
    await noStrayValues(page, 'accounts page');
    await noSidewaysScroll(page, 'accounts page');
    await page.getByLabel('Payer').selectOption('patients');
    check(await rows.count() > 0 && await rows.filter({ hasNotText: 'Patient' }).count() === 0, 'filter keeps other payers');
    await rows.filter({ hasText: 'Agnes Thornbury' }).locator('a').click();
    await page.locator('[data-block="invoices"] [data-invoice] .chip:text-is("Issued")').waitFor();
    await noStrayValues(page, 'a seeded invoice');
    await signOut(page);
    await signInAs(page, 'N2001');
    check(await page.locator('#topbar a:text-is("Accounts")').count() === 0, 'nurse is offered Accounts');
    await page.goto(URL_ + '#/accounts');
    await page.locator('#app p:text-is("Your role cannot view accounts")').waitFor();
    check(await page.locator('#app table').count() === 0, 'nurse sees accounts');
    await signOut(page);
  }],
  ['finance insures a patient, issues an invoice, takes a payment and prints the receipt', async ({ page }) => {
    await page.evaluate(() => window.__hospital.db.reset());
    const id = await idByName(page, 'Orin Vexley');
    await signInAs(page, 'F7001');
    await page.goto(URL_ + `#/patient/${id}/charges`);
    const insurance = page.locator('[data-block="insurance"]');
    await insurance.locator('button:text-is("Edit insurance")').click();
    await insurance.getByLabel('Type').selectOption('insured');
    await insurance.getByLabel('Policy number').fill('NH-12345');
    await insurance.getByLabel('Cover (%)').fill('80');
    await insurance.locator('button:text-is("Save insurance")').click();
    await insurance.getByText('Cover 80%').waitFor();
    const bill = page.locator('[data-block="bill"]');
    await bill.locator('button:text-is("Preview split")').click();
    await bill.locator('[data-block="preview"]:has-text("Insurer share: EGP")').waitFor();
    await noSidewaysScroll(page, 'charges tab for finance');
    page.on('dialog', d => d.accept());
    await bill.locator('button:text-is("Issue invoice")').click();
    const invoice = page.locator('[data-invoice]');
    await invoice.locator('.chip:text-is("Issued")').waitFor();
    await invoice.locator('button:text-is("Record payment")').click();
    const form = invoice.locator('form[aria-label="Record payment"]');
    await form.getByLabel('Amount (EGP)').fill('100');
    await form.locator('button:text-is("Save payment")').click();
    await invoice.locator('a:text-is("Print receipt")').waitFor();
    await noStrayValues(page, 'charges tab with an invoice');
    await noSidewaysScroll(page, 'charges tab with an invoice');
    await invoice.locator('a:text-is("Print receipt")').click();
    const receipt = page.locator('[data-testid="receipt"]');
    await receipt.locator('text=EGP 100').waitFor();
    check((await receipt.innerText()).includes('RCT-'), 'no receipt number');
    await noStrayValues(page, 'receipt');
    await noSidewaysScroll(page, 'receipt');
    page.removeAllListeners('dialog');
    await page.evaluate(() => window.__hospital.db.reset());
    await signOut(page);
  }],
  ['anaesthetist adds vitals to an open anaesthetic record and prints it', async ({ page }) => {
    await page.evaluate(() => window.__hospital.db.reset());
    const c = await page.evaluate(() => {
      const { cases, anaesthetics } = window.__hospital.db.state;
      const open = x => !x.cancelled && x.anaesthesiaType !== 'Local' && x.who.signIn.completeAt
        && !anaesthetics.find(r => r.caseId === x.id)?.end;
      // The sample record still open, where there is one.
      return cases.find(x => open(x) && anaesthetics.some(r => r.caseId === x.id)) ?? cases.find(open);
    });
    await signInAs(page, 'A8001');
    await page.goto(URL_ + `#/patient/${c.patientId}/surgery`);
    const block = page.locator(`[data-case="${c.id}"] [data-block="anaesthesia"]`);
    const form = block.locator('form[aria-label="Add chart entry"]');
    await form.getByLabel('Heart rate').fill('77');
    await form.getByLabel('Systolic').fill('117');
    await form.getByLabel('Diastolic').fill('71');
    await form.locator('button:text-is("Add entry")').click();
    await block.locator('.entry-list > li:has-text("HR 77 · BP 117/71")').waitFor();
    const shown = await block.locator('.entry-list > li').filter({ visible: true }).count();
    check(shown >= 1 && shown <= 10, `the block lists ${shown} entries by default`);
    await noStrayValues(page, 'anaesthesia block');
    await noSidewaysScroll(page, 'surgery tab with an anaesthetic record');

    await block.locator('a:text-is("Print anaesthetic record")').click();
    const print = page.locator('.anaesthetic-print');
    await print.locator('h1:text-is("Anaesthetic record")').waitFor();
    check((await print.innerText()).includes('HR 77'), 'print page lacks the entry');
    await noStrayValues(page, 'anaesthetic print page');
    await noSidewaysScroll(page, 'anaesthetic print page');
    await page.emulateMedia({ media: 'print' });
    check(!(await print.locator('button, a').filter({ visible: true }).count()), 'controls shown in print');
    await page.emulateMedia({ media: null });
    await page.goto(URL_ + '#/anaesthetic/nope');
    await page.waitForSelector('h1:text-is("Record not found")');
    await page.evaluate(() => window.__hospital.db.reset());
    await signOut(page);
  }],
];

async function main() {
  check(!(await ping(true)), `port ${PORT} already answers — a stale server is running; stop it and retry`);
  const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
  let spawnError = null;
  server.on('error', e => { spawnError = e; });
  const killServer = () => { try { server.kill(); } catch {} };
  process.on('exit', killServer);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { killServer(); process.exit(130); });
  let browser;
  let failed = false;
  try {
    for (let i = 0; i < 50 && !spawnError && !(await ping()); i++) await sleep(100);
    check(!spawnError, `could not start python3: ${spawnError?.message}`);
    check(await ping(), 'http server did not start');
    browser = await chromium.launch();
    const page = await (await browser.newContext()).newPage(); // a context, so that a step can open a second tab
    const pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message));
    await page.goto(URL_);
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
    await page.reload();
    for (const [name, fn] of STEPS) {
      try {
        await fn({ page, check });
        check(!pageErrors.length, `page error: ${pageErrors.join('; ')}`);
        console.log(`ok   ${name}`);
      } catch (e) { failed = true; console.error(`FAIL ${name}: ${e.message}`); break; }
    }
  } catch (e) {
    failed = true;
    console.error(`FAIL setup: ${e.message}`);
  } finally {
    await browser?.close();
    killServer();
  }
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
