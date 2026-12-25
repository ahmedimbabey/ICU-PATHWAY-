// Boot, router, top bar, role picker, reset.
// Routes: see ./routes.js. To add a screen later: import its view and call
// registerRoute('/some/:param', view) in the "routes" block below (replacing the
// placeholder entry of the same pattern). Views are (ctx, root, params) => void.
import { createDb } from '../db.js';
import { buildSeed } from '../seed.js';
import { STAFF, can } from '../roles.js';
import { el, clear, showError } from './dom.js';
import { registerRoute, resolve, hasRoute } from './routes.js';
import { boardView, UNIT_LABELS } from './board.js';
import { chartView } from './chart.js';
import { queueView } from './queues.js';
import { admitView, complianceView, auditView } from './admin.js';

const ACTOR_KEY = 'hospital-prototype:actor';
const QUEUE_BY_ROLE = { pharmacist: 'pharmacy', lab: 'lab', radiology: 'radiology', consultant: 'consult' };
const UNIT_SHORT = { er: 'ER', ward: 'Ward', icu: 'ICU', discharged: 'Discharged' };
const QUEUE_LABEL = { pharmacy: 'Pharmacy', lab: 'Lab', radiology: 'Radiology', consult: 'Consults' };

const ctx = { db: null, actor: null, rerender: () => render() };

const safe = fn => { try { return fn(); } catch { return null; } };
const getActorId = () => safe(() => sessionStorage.getItem(ACTOR_KEY));
const setActorId = id => safe(() => (id ? sessionStorage.setItem(ACTOR_KEY, id) : sessionStorage.removeItem(ACTOR_KEY)));

// ---- routes ----
registerRoute('/unit/:unit', boardView);
registerRoute('/patient/:id/:tab', chartView);
registerRoute('/patient/:id', chartView);
registerRoute('/queue/:dept', queueView);
registerRoute('/admit', admitView);
registerRoute('/compliance', complianceView);
registerRoute('/audit', auditView);

// Setting the hash fires hashchange (which renders); render directly only if the hash is unchanged.
function goHome() {
  if (location.hash === '#/') render(); else location.hash = '#/';
}

function pickerView(ctx, root) {
  root.append(el('h1', { text: 'Who are you?' }), el('p', { cls: 'muted', text: 'Choose a staff member to work as (sample staff).' }));
  const list = el('ul', { cls: 'picker' });
  for (const s of STAFF) {
    const roleLabel = s.specialty ? `Consultant — ${s.specialty}` : s.role[0].toUpperCase() + s.role.slice(1);
    list.append(el('li', {}, el('button', {
      cls: 'btn', attrs: { type: 'button', 'data-staff': s.id },
      on: { click: () => { setActorId(s.id); goHome(); } },
    }, el('span', { text: s.name }), el('span', { cls: 'role', text: roleLabel }))));
  }
  root.append(list);
}

function defaultPath(actor) {
  const queue = QUEUE_BY_ROLE[actor.role];
  if (queue && hasRoute(`/queue/${queue}`)) return `/queue/${queue}`;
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
  const q = QUEUE_BY_ROLE[actor.role];
  if (q) nav.append(link(`/queue/${q}`, QUEUE_LABEL[q]));
  nav.append(link('/compliance', 'Compliance'));
  if (can(actor.role, 'viewAudit')) nav.append(link('/audit', 'Audit'));
  const who = actor.specialty ? `${actor.name}, ${actor.specialty}` : `${actor.name}, ${actor.role}`;
  bar.append(nav, el('div', { cls: 'who' },
    el('span', { text: who }),
    el('button', { cls: 'btn small', text: 'Switch role', attrs: { type: 'button' }, on: { click: () => { setActorId(null); goHome(); } } }),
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

function render() {
  const root = clear(document.getElementById('app'));
  ctx.actor = STAFF.find(s => s.id === getActorId()) ?? null;
  let path = location.hash.replace(/^#/, '') || '/';
  if (path === '/' && ctx.actor) { location.replace(`#${defaultPath(ctx.actor)}`); return; } // triggers hashchange → render
  if (path !== '/' && !ctx.actor) { location.replace('#/'); return; }
  topbar(path);
  banner();
  try {
    if (path === '/') pickerView(ctx, root);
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
  window.addEventListener('resize', banner);
  render();
}

boot();
