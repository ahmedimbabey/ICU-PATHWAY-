// Boot, router, top bar, sign-in, reset.
// Routes: see ./routes.js. To add a screen later: import its view and call
// registerRoute('/some/:param', view) in the "routes" block below (replacing the
// placeholder entry of the same pattern). Views are (ctx, root, params) => void.
import { createDb, STORAGE_KEY } from '../db.js';
import { buildSeed } from '../seed.js';
import { STAFF, can } from '../roles.js';
import { signIn, signOut, findStaff } from '../domain/staff.js';
import { el, clear, showError, hasUnsaved } from './dom.js';
import { registerRoute, resolve, hasRoute } from './routes.js';
import { boardView, UNIT_LABELS } from './board.js';
import { chartView } from './chart.js';
import { handoverView, handoverPreviousView } from './handover.js';
import { queueView } from './queues.js';
import { histologyQueueView, specimenLabelView } from './histology.js';
import { admitView, complianceView, auditView } from './admin.js';
import { staffView, roleLabel } from './staff.js';
import { triageView } from './er.js';
import { consentPageView, consentPrintView } from './consent.js';
import { anaestheticPrintView } from './anaesthesia.js';
import { theatresView } from './theatre.js';
import { stockView, STOCK_ROLES } from './supplies.js';
import { equipmentView, viewsEquipment } from './equipment.js';
import { pricesView } from './prices.js';
import { receiptView } from './receipt.js';
import { accountsView } from './accounts.js';

const ACTOR_KEY = 'hospital-prototype:session';
const QUEUE_BY_ROLE = { pharmacist: 'pharmacy', lab: 'lab', radiology: 'radiology', consultant: 'consult', pathologist: 'histopathology' };
const OTHER_QUEUES = { lab: ['histopathology'] }; // linked beside the role's own queue
const UNIT_SHORT = { er: 'ER', ward: 'Ward', icu: 'ICU', discharged: 'Discharged' };
const QUEUE_LABEL = { pharmacy: 'Pharmacy', lab: 'Lab', radiology: 'Radiology', consult: 'Consults', histopathology: 'Histopathology' };
const THEATRE_ROLES = ['surgeon', 'anaesthetist', 'theatre_nurse']; // start on the theatre lists

const ctx = { db: null, actor: null, rerender: () => render() };

const safe = fn => { try { return fn(); } catch { return null; } };
const getActorId = () => safe(() => sessionStorage.getItem(ACTOR_KEY));
const setActorId = id => safe(() => (id ? sessionStorage.setItem(ACTOR_KEY, id) : sessionStorage.removeItem(ACTOR_KEY)));

// ---- routes ----
registerRoute('/unit/:unit', boardView);
registerRoute('/patient/:id/:tab/:day', chartView); // day: the ICU chart's start date
registerRoute('/patient/:id/:tab', chartView);
registerRoute('/patient/:id', chartView);
registerRoute('/queue/histopathology', histologyQueueView); // before the department queues, which would take it
registerRoute('/queue/:dept', queueView);
registerRoute('/specimen/:id/label', specimenLabelView);
registerRoute('/handover/:unit', handoverView);
registerRoute('/handover/:unit/previous', handoverPreviousView);
registerRoute('/theatres', theatresView);
registerRoute('/theatres/:date', theatresView);
registerRoute('/stock', stockView);
registerRoute('/equipment', equipmentView);
registerRoute('/prices', pricesView);
registerRoute('/admit', admitView);
registerRoute('/triage', triageView);
registerRoute('/compliance', complianceView);
registerRoute('/audit', auditView);
registerRoute('/staff', staffView);
registerRoute('/accounts', accountsView);
registerRoute('/receipt/:id', receiptView);
registerRoute('/consent/:id', consentPageView);
registerRoute('/consent/:id/print', (ctx, root, { id }) => consentPrintView(ctx, root, id));
registerRoute('/anaesthetic/:caseId', (ctx, root, { caseId }) => anaestheticPrintView(ctx, root, caseId));

// Setting the hash fires hashchange (which renders); render directly only if the hash is unchanged.
function goHome() {
  if (location.hash === '#/') render(); else location.hash = '#/';
}

function signInView(ctx, root) {
  const loginId = el('input', { attrs: { id: 'login-id', type: 'text', autocomplete: 'username', autocapitalize: 'characters', autocorrect: 'off', spellcheck: 'false', required: '' } });
  const password = el('input', { attrs: { id: 'login-password', type: 'password', autocomplete: 'current-password', required: '' } });
  const error = el('p', { cls: 'alert', attrs: { id: 'login-error', role: 'alert' } });
  const form = el('form', { cls: 'card form', attrs: { 'aria-label': 'Sign in' } },
    el('label', { text: 'Staff ID', attrs: { for: 'login-id' } }), loginId,
    el('label', { text: 'Password', attrs: { for: 'login-password' } }), password,
    el('button', { cls: 'btn', text: 'Sign in', attrs: { type: 'submit' } }),
    error);
  form.addEventListener('submit', e => {
    e.preventDefault();
    const person = signIn(ctx.db, loginId.value, password.value);
    if (!person) {
      error.textContent = 'Incorrect ID or password';
      password.value = '';
      password.focus();
      banner();
      return;
    }
    setActorId(person.id);
    goHome();
  });
  const cell = (label, text) => el('td', { attrs: { 'data-label': label } }, el('div', { text }));
  const accounts = el('table', { cls: 'board accounts' },
    el('thead', {}, el('tr', {}, ...['Staff ID', 'Name', 'Role'].map(h => el('th', { text: h, attrs: { scope: 'col' } })))),
    el('tbody', {}, ...STAFF.map(s => el('tr', {}, cell('Staff ID', s.loginId), cell('Name', s.name), cell('Role', roleLabel(s))))));
  root.append(el('h1', { text: 'Sign in' }), form,
    el('p', { cls: 'notice', text: 'Demo sign-in only: this prototype has no server, so it cannot keep people out.' }),
    el('h2', { text: 'Demo accounts' }), accounts,
    el('p', { text: 'Demo accounts start with the password demo1234 (Reset demo data restores it).' }));
}

function defaultPath(actor) {
  const queue = QUEUE_BY_ROLE[actor.role];
  if (queue && hasRoute(`/queue/${queue}`)) return `/queue/${queue}`;
  if (THEATRE_ROLES.includes(actor.role)) return '/theatres';
  if (actor.role === 'finance') return '/accounts';
  return ['nurse', 'doctor', 'admin'].includes(actor.role) ? '/unit/icu' : '/unit/er';
}

function topbar(path) {
  const bar = clear(document.getElementById('topbar'));
  const actor = ctx.actor;
  bar.append(el('a', { cls: 'brand', text: 'Hospital record', attrs: { href: '#/' } }));
  if (!actor) return;
  const link = (href, text) => el('a', { cls: 'navlink', text, attrs: { href: `#${href}`, ...(path === href ? { 'aria-current': 'page' } : {}) } });
  const nav = el('nav', { attrs: { 'aria-label': 'Main' } });
  for (const u of Object.keys(UNIT_LABELS)) nav.append(link(`/unit/${u}`, UNIT_SHORT[u]));
  const theatres = link('/theatres', 'Theatres');
  if (path.startsWith('/theatres/')) theatres.setAttribute('aria-current', 'page');
  nav.append(theatres);
  for (const q of [QUEUE_BY_ROLE[actor.role], ...(OTHER_QUEUES[actor.role] ?? [])]) {
    if (q) nav.append(link(`/queue/${q}`, QUEUE_LABEL[q]));
  }
  if (can(actor.role, 'handover')) {
    const viewed = path.match(/^\/(?:unit|handover)\/(er|ward|icu)(?:\/|$)/)?.[1] ?? 'icu';
    const handover = link(`/handover/${viewed}`, 'Handover');
    if (path.startsWith('/handover/')) handover.setAttribute('aria-current', 'page');
    nav.append(handover);
  }
  if (STOCK_ROLES.includes(actor.role)) nav.append(link('/stock', 'Stock'));
  if (viewsEquipment(actor)) nav.append(link('/equipment', 'Equipment'));
  if (can(actor.role, 'prices')) nav.append(link('/prices', 'Prices'));
  if (can(actor.role, 'viewAccounts')) nav.append(link('/accounts', 'Accounts'));
  nav.append(link('/compliance', 'Compliance'));
  if (can(actor.role, 'viewAudit')) nav.append(link('/audit', 'Audit'));
  if (can(actor.role, 'manageStaff')) nav.append(link('/staff', 'Staff'));
  const who = `${actor.name}, ${actor.specialty ?? roleLabel(actor)}`;
  bar.append(nav, el('div', { cls: 'who' },
    el('span', { text: who }),
    el('button', { cls: 'btn small', text: 'Sign out', attrs: { type: 'button' }, on: { click: () => { signOut(ctx.db, ctx.actor); setActorId(null); goHome(); } } }),
    el('button', { cls: 'btn small', text: 'Reset demo data', attrs: { type: 'button' }, on: { click: () => {
      if (!window.confirm('Reset all demo data to the sample patients?')) return;
      clear(document.getElementById('app')).append(el('p', { text: 'Resetting…', attrs: { role: 'status' } }));
      setTimeout(() => { ctx.db.reset(); render(); }, 0); // let the message paint before the ~0.4 s reseed
    } } }),
  ));
}

function banner() {
  const warn = document.getElementById('save-warning');
  const err = ctx.db?.saveError;
  warn.hidden = !err;
  warn.textContent = err ? 'Changes could not be saved on this device and will be lost when the page closes.' : '';
  document.body.style.setProperty('--banner-h', `${document.getElementById('banner').offsetHeight}px`);
}

// What another tab saved is shown at once, unless that would lose an open form: then a notice stands until the
// form is closed, or the next action or navigation redraws the screen.
const formClosed = new MutationObserver(() => { if (!hasUnsaved()) render(); });

function staleNotice(text) {
  const notice = document.getElementById('stale-notice');
  notice.textContent = text;
  notice.hidden = !text;
}

function otherTabSaved() {
  if (!hasUnsaved()) { render(); return; }
  staleNotice('Changed in another tab — save or cancel to see it');
  formClosed.observe(document.getElementById('app'), { childList: true, subtree: true });
  banner();
}

function render() {
  formClosed.disconnect();
  staleNotice('');
  const root = clear(document.getElementById('app'));
  ctx.actor = findStaff(ctx.db, getActorId());
  if (!ctx.actor) setActorId(null); // the stored account may be gone after a reset
  let path = location.hash.replace(/^#/, '') || '/';
  if (path === '/' && ctx.actor) { location.replace(`#${defaultPath(ctx.actor)}`); return; } // triggers hashchange → render
  if (path !== '/' && !ctx.actor) { location.replace('#/'); return; }
  topbar(path);
  banner();
  try {
    if (path === '/') signInView(ctx, root);
    else {
      const r = resolve(path);
      if (r) r.view(ctx, root, r.params);
      else root.append(el('h1', { text: 'Not found' }), el('a', { text: 'Back to start', attrs: { href: '#/' } }));
    }
  } catch (e) {
    showError(clear(root), e);
  }
  banner();
}

async function boot() {
  const storage = safe(() => window.localStorage);
  // Let the "Loading…" text paint before the (synchronous) first seed build.
  await new Promise(r => setTimeout(r, 30));
  ctx.db = createDb({ storage, now: () => new Date(), seed: buildSeed });
  window.__hospital = { db: ctx.db };
  window.addEventListener('hashchange', render);
  // Another tab saved: show what it saved.
  window.addEventListener('storage', e => { if (e.key === STORAGE_KEY && ctx.db.reload()) otherTabSaved(); });
  window.addEventListener('resize', banner);
  render();
}

boot();
