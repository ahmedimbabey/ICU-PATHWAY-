// The equipment page: every numbered item, free or with a patient.
import { el, fmtDateTime } from './dom.js';
import { act, cell, table } from './supplies.js';
import { can, isDoctor } from '../roles.js';
import { equipmentList, returnEquipment } from '../domain/equipment.js';
import { getPatient, currentStay, bedText } from '../domain/patients.js';
import { UNIT_NAMES } from '../domain/summary.js';

export const viewsEquipment = actor => actor.role === 'nurse' || actor.role === 'admin' || isDoctor(actor);

function holder(db, patientId) {
  const patient = getPatient(db, patientId);
  const { unit, bed } = currentStay(patient);
  return el('a', { text: `${UNIT_NAMES[unit]} ${bedText(bed)} · ${patient.name}`, attrs: { href: `#/patient/${encodeURIComponent(patientId)}/supplies` } });
}

// Started days, as the bill counts them.
const dayOf = (since, now) => Math.max(1, Math.ceil((now - Date.parse(since)) / 86_400_000));

export function equipmentView(ctx, root) {
  const { db, actor } = ctx;
  root.append(el('h1', { text: 'Equipment' }));
  if (!viewsEquipment(actor)) {
    root.append(el('p', { cls: 'notice', text: 'Your role cannot view equipment' }));
    return;
  }
  const box = el('div', {});
  box.append(table(['Item', 'Type', 'With', 'Since', 'Actions'], equipmentList(db).map(i => el('tr', {},
    cell('Item', i.id), cell('Type', i.label),
    cell('With', i.patientId === null ? 'Free' : holder(db, i.patientId)),
    cell('Since', i.since ? `${fmtDateTime(i.since)} · day ${dayOf(i.since, db.now())}` : '—'),
    cell('Actions', i.patientId !== null && can(actor.role, 'equipment')
      ? act(ctx, box, 'Return', `Return ${i.id}`, () => returnEquipment(db, actor, i.id)) : null)))));
  root.append(box);
}
