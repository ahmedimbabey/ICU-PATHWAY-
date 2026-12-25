// Doctor and nursing notes tabs: private drafts, signed notes, nested addenda, new-note form.
import { el, showError, runAction, fmtDateTime } from './dom.js';
import { can } from '../roles.js';
import { notesFor, addNote, addAddendum } from '../domain/notes.js';
import { saveDraft, draftsFor, deleteDraft, signDraft } from '../domain/drafts.js';

const KINDS = {
  doctor: { action: 'doctorNote', types: ['admission', 'progress', 'procedure'], title: 'Doctor notes' },
  nursing: { action: 'nursingNote', types: ['shift', 'assessment'], title: 'Nursing notes' },
};
const cap = s => s[0].toUpperCase() + s.slice(1);

// The draft loaded into each form, by `patientId|kind`; kept here so it survives ctx.rerender().
const editing = new Map();
let flash = null; // status line for the next render

export const renderDoctorNotes = (ctx, root, p) => renderNotes(ctx, root, p, 'doctor');
export const renderNursingNotes = (ctx, root, p) => renderNotes(ctx, root, p, 'nursing');

function renderNotes(ctx, root, patient, kind) {
  const { db, actor } = ctx;
  const cfg = KINDS[kind];
  const writable = !patient.dischargedAt && can(actor.role, cfg.action);

  if (writable) {
    renderWriter(ctx, root, patient, kind);
  } else if (!patient.dischargedAt) {
    root.append(el('p', { cls: 'muted', text: `Your role cannot write ${kind} notes.` }));
  }

  const notes = notesFor(db, patient.id, kind);
  if (!notes.length) { root.append(el('p', { cls: 'muted', text: 'No notes yet.' })); return; }
  for (const n of notes) root.append(noteCard(ctx, n, writable));
}

// "My drafts" card (own drafts only) and the new-note form.
function renderWriter(ctx, root, patient, kind) {
  const { db, actor } = ctx;
  const key = `${patient.id}|${kind}`;
  const drafts = draftsFor(db, actor, patient.id, kind);
  const current = drafts.find(d => d.id === editing.get(key));

  const form = el('form', { cls: 'card form', attrs: { 'aria-label': `New ${kind} note` } });
  const select = el('select', { attrs: { id: 'note-type' } }, ...KINDS[kind].types.map(t => el('option', { text: cap(t), attrs: { value: t } })));
  const text = el('textarea', { attrs: { id: 'note-text', rows: '5', required: '' } });
  // Asked before anything re-renders the form over typed text; `loaded` is what the form was filled with.
  let loaded = null;
  const keepEdits = () => {
    const dirty = loaded ? select.value !== loaded.type || text.value !== loaded.text : text.value.trim() !== '';
    return dirty && !window.confirm('Discard unsaved changes to the note?');
  };
  if (current) {
    select.value = current.type;
    text.value = current.text;
    loaded = { type: select.value, text: text.value };
    form.append(el('p', { cls: 'muted' }, `Editing draft saved ${fmtDateTime(current.updatedAt)} `,
      el('button', { cls: 'linklike', text: 'Cancel', attrs: { type: 'button' }, on: { click: () => { if (keepEdits()) return; editing.delete(key); ctx.rerender(); } } })));
  }
  const save = el('button', { cls: 'btn', text: 'Save draft', attrs: { type: 'button' } });
  save.addEventListener('click', () => {
    let draft;
    try { draft = saveDraft(db, actor, patient.id, { id: current?.id, kind, type: select.value, text: text.value }); } catch (err) { showError(form, err); return; }
    editing.set(key, draft.id);
    flash = 'Draft saved';
    ctx.rerender();
  });
  form.append(
    el('label', { attrs: { for: 'note-type' }, text: 'Note type' }), select,
    el('label', { attrs: { for: 'note-text' }, text: 'Note' }), text,
    el('button', { cls: 'btn', text: 'Sign note', attrs: { type: 'submit' } }),
    save);
  form.addEventListener('submit', e => {
    e.preventDefault();
    const values = { type: select.value, text: text.value };
    try {
      if (current) signDraft(db, actor, current.id, values);
      else addNote(db, actor, patient.id, { kind, ...values });
    } catch (err) { showError(form, err); return; }
    editing.delete(key);
    ctx.rerender();
  });

  if (flash) root.append(el('p', { cls: 'notice', text: flash, attrs: { role: 'status' } }));
  flash = null;
  const open = current && { id: current.id, values: () => ({ type: select.value, text: text.value }) };
  if (drafts.length) root.append(draftsCard(ctx, key, drafts, open, keepEdits));
  root.append(form);
}

// `open` is the draft in the form, whose current values are what its Sign button signs.
// `keepEdits` is true when the user chooses not to lose what is typed in the form.
function draftsCard(ctx, key, drafts, open, keepEdits) {
  const { db, actor } = ctx;
  const card = el('section', { cls: 'card drafts' }, el('h2', { text: 'My drafts' }));
  const forget = id => { if (editing.get(key) === id) editing.delete(key); };
  const button = (label, click) => el('button', { cls: 'btn small', text: label, attrs: { type: 'button' }, on: { click } });
  for (const d of drafts) {
    card.append(el('div', { cls: 'draft-row' },
      el('strong', { text: cap(d.type) }),
      el('div', { cls: 'note-text', text: d.text.trim().split('\n')[0] }),
      el('p', { cls: 'byline muted', text: `Saved ${fmtDateTime(d.updatedAt)}` }),
      el('div', { cls: 'toolbar' },
        button('Continue', () => { if (keepEdits()) return; editing.set(key, d.id); ctx.rerender(); }),
        button('Sign', () => {
          if (!window.confirm('Sign this note? A signed note cannot be changed.')) return;
          if (open?.id !== d.id && keepEdits()) return; // signing the open draft signs the edits, so nothing is lost
          runAction(ctx, card, () => { signDraft(db, actor, d.id, open?.id === d.id ? open.values() : undefined); forget(d.id); });
        }),
        button('Delete', () => {
          if (!window.confirm('Delete this draft?')) return;
          if (open?.id !== d.id && keepEdits()) return; // deleting the open draft was already confirmed
          runAction(ctx, card, () => { deleteDraft(db, actor, d.id); forget(d.id); });
        }))));
  }
  return card;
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
