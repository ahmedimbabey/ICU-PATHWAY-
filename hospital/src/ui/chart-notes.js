// Doctor and nursing notes tabs: signed notes, nested addenda, new-note form.
import { el, showError, fmtDateTime } from './dom.js';
import { can } from '../roles.js';
import { notesFor, addNote, addAddendum } from '../domain/notes.js';

const KINDS = {
  doctor: { action: 'doctorNote', types: ['admission', 'progress', 'procedure'], title: 'Doctor notes' },
  nursing: { action: 'nursingNote', types: ['shift', 'assessment'], title: 'Nursing notes' },
};
const cap = s => s[0].toUpperCase() + s.slice(1);

export const renderDoctorNotes = (ctx, root, p) => renderNotes(ctx, root, p, 'doctor');
export const renderNursingNotes = (ctx, root, p) => renderNotes(ctx, root, p, 'nursing');

function renderNotes(ctx, root, patient, kind) {
  const { db, actor } = ctx;
  const cfg = KINDS[kind];
  const writable = !patient.dischargedAt && can(actor.role, cfg.action);

  if (writable) {
    const form = el('form', { cls: 'card form', attrs: { 'aria-label': `New ${kind} note` } });
    const select = el('select', { attrs: { id: 'note-type' } }, ...cfg.types.map(t => el('option', { text: cap(t), attrs: { value: t } })));
    const text = el('textarea', { attrs: { id: 'note-text', rows: '5', required: '' } });
    form.append(
      el('label', { attrs: { for: 'note-type' }, text: 'Note type' }), select,
      el('label', { attrs: { for: 'note-text' }, text: 'Note' }), text,
      el('button', { cls: 'btn', text: 'Sign note', attrs: { type: 'submit' } }));
    form.addEventListener('submit', e => {
      e.preventDefault();
      try { addNote(db, actor, patient.id, { kind, type: select.value, text: text.value }); } catch (err) { showError(form, err); return; }
      ctx.rerender();
    });
    root.append(form);
  } else if (!patient.dischargedAt) {
    root.append(el('p', { cls: 'muted', text: `Your role cannot write ${kind} notes.` }));
  }

  const notes = notesFor(db, patient.id, kind);
  if (!notes.length) { root.append(el('p', { cls: 'muted', text: 'No notes yet.' })); return; }
  for (const n of notes) root.append(noteCard(ctx, n, writable));
}

const byline = n => el('p', { cls: 'byline muted', text: `${n.author.name} (${n.author.role}) · ${fmtDateTime(n.signedAt)}` });

function noteCard(ctx, n, writable) {
  const card = el('article', { cls: 'note card' },
    el('h3', { text: cap(n.type) + ' note' }), byline(n), el('div', { cls: 'note-text', text: n.text }));
  for (const a of n.addenda) {
    card.append(el('div', { cls: 'addendum' }, el('strong', { text: 'Addendum' }), byline(a), el('div', { cls: 'note-text', text: a.text })));
  }
  if (writable) {
    const slot = el('div', {});
    const open = el('button', { cls: 'btn small', text: 'Add addendum', attrs: { type: 'button' } });
    open.addEventListener('click', () => {
      open.remove();
      const form = el('form', { cls: 'form' });
      const text = el('textarea', { attrs: { rows: '3', required: '', 'aria-label': 'Addendum text' } });
      form.append(text, el('button', { cls: 'btn small', text: 'Sign addendum', attrs: { type: 'submit' } }));
      form.addEventListener('submit', e => {
        e.preventDefault();
        try { addAddendum(ctx.db, ctx.actor, n.id, text.value); } catch (err) { showError(form, err); return; }
        ctx.rerender();
      });
      slot.append(form);
      text.focus();
    });
    slot.append(open);
    card.append(slot);
  }
  return card;
}
