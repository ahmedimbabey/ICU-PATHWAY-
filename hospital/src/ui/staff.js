// Admin Staff page: list accounts, reset passwords, add staff.
import { el, runAction } from './dom.js';
import { can, ROLES } from '../roles.js';
import { SPECIALTIES } from '../domain/catalog.js';
import { listStaff, addStaff, resetPassword } from '../domain/staff.js';

export const roleLabel = s => (s.specialty ? `Consultant — ${s.specialty}` : ROLES.find(r => r.id === s.role)?.label ?? s.role);

// Status line to show on the next render (a successful add or reset re-renders the page).
let flash = null;

const field = (label, id, control) => [el('label', { attrs: { for: id }, text: label }), control];
const passwordInput = id => el('input', { attrs: { id, type: 'password', autocomplete: 'new-password' } });

function resetForm(ctx, person) {
  const id = `rp-${person.id}`;
  const input = passwordInput(id);
  const form = el('form', { cls: 'form', attrs: { 'aria-label': `Reset password for ${person.name}` } },
    ...field('New password', id, input),
    el('button', { cls: 'btn small', text: 'Save', attrs: { type: 'submit' } }));
  form.addEventListener('submit', e => {
    e.preventDefault();
    runAction(ctx, form, () => {
      resetPassword(ctx.db, ctx.actor, person.id, input.value);
      flash = `Password reset for ${person.name}`;
    });
  });
  return form;
}

function staffTable(ctx) {
  const cell = (label, content) => el('td', { attrs: { 'data-label': label } }, el('div', {}, content));
  const rows = listStaff(ctx.db).map(person => {
    const slot = el('div');
    const button = el('button', { cls: 'btn small', text: 'Reset password', attrs: { type: 'button' }, on: { click: () => {
      const form = resetForm(ctx, person);
      slot.replaceChildren(form);
      form.querySelector('input').focus();
    } } });
    slot.append(button);
    return el('tr', {}, cell('Staff ID', person.loginId), cell('Name', person.name), cell('Role', roleLabel(person)), cell('Password', slot));
  });
  return el('table', { cls: 'board staff' },
    el('thead', {}, el('tr', {}, ...['Staff ID', 'Name', 'Role', 'Password'].map(h => el('th', { text: h, attrs: { scope: 'col' } })))),
    el('tbody', {}, ...rows));
}

function addForm(ctx) {
  const select = (id, options) => el('select', { attrs: { id } }, ...options.map(([value, text]) => el('option', { text, attrs: { value } })));
  const name = el('input', { attrs: { id: 's-name', type: 'text', autocomplete: 'off' } });
  const role = select('s-role', ROLES.map(r => [r.id, r.label]));
  const [specialtyLabel, specialty] = field('Specialty', 's-specialty', select('s-specialty', SPECIALTIES.map(s => [s, s])));
  const loginId = el('input', { attrs: { id: 's-login', type: 'text', autocomplete: 'off', autocapitalize: 'characters' } });
  const password = passwordInput('s-password');
  const showSpecialty = () => { specialtyLabel.hidden = specialty.hidden = role.value !== 'consultant'; };
  role.addEventListener('change', showSpecialty);
  showSpecialty();
  const form = el('form', { cls: 'card form', attrs: { 'aria-label': 'Add staff member' } },
    ...field('Name', 's-name', name), ...field('Role', 's-role', role), specialtyLabel, specialty,
    ...field('Staff ID', 's-login', loginId), ...field('Password', 's-password', password),
    el('button', { cls: 'btn', text: 'Add staff', attrs: { type: 'submit' } }));
  form.addEventListener('submit', e => {
    e.preventDefault();
    runAction(ctx, form, () => {
      const added = addStaff(ctx.db, ctx.actor, {
        name: name.value, role: role.value, specialty: specialty.value, loginId: loginId.value, password: password.value,
      });
      flash = `Added ${added.name}, ID ${added.loginId}`;
    });
  });
  return form;
}

export function staffView(ctx, root) {
  root.append(el('h1', { text: 'Staff' }));
  if (!can(ctx.actor.role, 'manageStaff')) { root.append(el('p', { text: 'Not permitted' })); return; }
  if (flash) root.append(el('p', { cls: 'notice', text: flash, attrs: { role: 'status' } }));
  flash = null;
  root.append(staffTable(ctx), el('h2', { text: 'Add staff member' }), addForm(ctx));
}
