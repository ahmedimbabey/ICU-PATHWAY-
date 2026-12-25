// Draft notes: private to their author and not part of the record until signed.
// Draft text never goes into an audit summary.
import { checkNote, buildNote } from './notes.js';

const copy = d => ({ ...d, author: { ...d.author } });
const summary = (d, verb) => `Draft ${d.kind} ${d.type} note ${verb}`;

// Someone else's draft is reported exactly like a missing one.
function ownDraft(db, actor, draftId) {
  const d = db.state.drafts.find(x => x.id === draftId && x.author.id === actor.id);
  if (!d) throw new Error('Draft not found');
  return d;
}

export function saveDraft(db, actor, patientId, { id, kind, type, text }) {
  if (id) {
    const old = ownDraft(db, actor, id);
    if (old.patientId !== patientId || old.kind !== kind) throw new Error('Draft not found');
  }
  checkNote(db, actor, patientId, { kind, type, text });
  const savedId = db.commit(actor, 'draftSave', patientId, summary({ kind, type }, 'saved'), st => {
    const at = db.now().toISOString();
    let draft = id && st.drafts.find(d => d.id === id);
    if (!draft) {
      draft = { id: db.id('d'), patientId, kind, author: { id: actor.id, name: actor.name, role: actor.role }, createdAt: at };
      st.drafts.push(draft);
    }
    Object.assign(draft, { type, text: String(text), updatedAt: at });
    return draft.id;
  });
  return copy(db.state.drafts.find(d => d.id === savedId));
}

export function draftsFor(db, actor, patientId, kind) {
  return db.state.drafts
    .filter(d => d.patientId === patientId && d.kind === kind && d.author.id === actor.id)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .map(copy);
}

export function deleteDraft(db, actor, draftId) {
  const draft = ownDraft(db, actor, draftId);
  db.commit(actor, 'draftDelete', draft.patientId, summary(draft, 'deleted'), st => {
    st.drafts = st.drafts.filter(d => d.id !== draftId);
  });
}

// Signs the draft (with the form's current type/text, if given) and removes it in one commit.
export function signDraft(db, actor, draftId, { type, text } = {}) {
  const draft = ownDraft(db, actor, draftId);
  const { patientId, kind } = draft;
  const fields = { kind, type: type ?? draft.type, text: text ?? draft.text };
  const noteId = db.commit(actor, 'note', patientId, `${kind} ${fields.type} note signed`, st => {
    const note = buildNote(db, actor, patientId, fields);
    st.notes.push(note);
    st.drafts = st.drafts.filter(d => d.id !== draftId);
    return note.id;
  });
  const note = db.state.notes.find(n => n.id === noteId);
  return { ...note, author: { ...note.author } };
}
