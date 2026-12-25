import { assertCan } from '../roles.js';
import { getPatient, guardActive } from './patients.js';

const KIND_ACTION = { doctor: 'doctorNote', nursing: 'nursingNote' };
// 'discharge' is written only by dischargePatient; 'addendum' only by addAddendum.
const TYPES = {
  doctor: ['admission', 'progress', 'procedure'],
  nursing: ['shift', 'assessment'],
};

const copy = n => ({ ...n, author: { ...n.author } });

// Throws unless `actor` may write this note (or a draft of it) for this patient now.
export function checkNote(db, actor, patientId, { kind, type, text }) {
  if (!Object.hasOwn(KIND_ACTION, kind)) throw new Error(`Invalid note kind ${kind}`);
  assertCan(actor, KIND_ACTION[kind]);
  guardActive(getPatient(db, patientId));
  if (!TYPES[kind].includes(type)) throw new Error(`Invalid note type ${type}`);
  if (text == null || String(text).trim() === '') throw new Error('Note text is required');
}

// A validated, signed-now note. Call inside a db.commit mutate; the caller pushes it.
export function buildNote(db, actor, patientId, { kind, type, text }) {
  checkNote(db, actor, patientId, { kind, type, text });
  return {
    id: db.id('n'),
    patientId,
    kind,
    type,
    text: String(text),
    author: { name: actor.name, role: actor.role },
    signedAt: db.now().toISOString(),
    parentId: null,
  };
}

export function addNote(db, actor, patientId, { kind, type, text }) {
  const id = db.commit(actor, 'note', patientId, `${kind} ${type} note signed`, st => {
    const note = buildNote(db, actor, patientId, { kind, type, text });
    st.notes.push(note);
    return note.id;
  });
  return copy(db.state.notes.find(n => n.id === id));
}

export function addAddendum(db, actor, noteId, text) {
  const given = db.state.notes.find(n => n.id === noteId);
  if (!given) throw new Error('Unknown note');
  const parent = given.parentId ? db.state.notes.find(n => n.id === given.parentId) : given;
  assertCan(actor, KIND_ACTION[parent.kind]);
  guardActive(getPatient(db, parent.patientId));
  if (text == null || String(text).trim() === '') throw new Error('Note text is required');
  const id = db.commit(actor, 'addendum', parent.patientId, `Addendum to ${parent.type} note`, st => {
    const note = {
      id: db.id('n'),
      patientId: parent.patientId,
      kind: parent.kind,
      type: 'addendum',
      text: String(text),
      author: { name: actor.name, role: actor.role },
      signedAt: db.now().toISOString(),
      parentId: parent.id,
    };
    st.notes.push(note);
    return note.id;
  });
  return copy(db.state.notes.find(n => n.id === id));
}

export function notesFor(db, patientId, kind) {
  const mine = db.state.notes.filter(n => n.patientId === patientId && n.kind === kind);
  const bySigned = (a, b) => Date.parse(a.signedAt) - Date.parse(b.signedAt);
  return mine
    .filter(n => n.parentId === null)
    .map(n => ({ ...copy(n), addenda: mine.filter(a => a.parentId === n.id).sort(bySigned).map(copy) }))
    .sort((a, b) => bySigned(b, a));
}
