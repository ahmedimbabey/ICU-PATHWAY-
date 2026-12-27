// Bedside procedures and consent lists. Edit this file to change them; no other code needs to change.
// Risks, benefits and alternatives are placeholders: the doctor can edit them for each consent.
//
// Catalogue fields:
//   consent:      'written' | 'verbal' | 'none'
//   createsEvent: the line or tube event (EVENT_TYPES id) a completed procedure starts; its sites are
//                 DEVICES[createsEvent].sites in bundles.js
//   sides:        true when a side (SIDES) must be chosen

const entry = (id, name, consent, extra = {}) => [id, {
  id, name, consent, ...extra,
  risks: ['Pain', 'Bleeding', 'Infection'],
  benefits: ['Benefit (to be defined)'],
  alternatives: ['Not doing the procedure'],
}];

export const PROCEDURES = Object.fromEntries([
  entry('cvc', 'Central venous catheter', 'written', { createsEvent: 'central_line', sides: true }),
  entry('arterial_line', 'Arterial line', 'written', { createsEvent: 'arterial_line', sides: true }),
  entry('urinary_catheter', 'Urinary catheter', 'verbal', { createsEvent: 'urinary_catheter' }),
  entry('ng_tube', 'Nasogastric / orogastric tube', 'verbal', { createsEvent: 'feeding_tube' }),
  entry('intubation', 'Endotracheal intubation', 'written', { createsEvent: 'intubated' }),
  entry('lumbar_puncture', 'Lumbar puncture', 'written'),
  entry('chest_drain', 'Chest drain', 'written', { sides: true }),
  entry('paracentesis', 'Paracentesis', 'written'),
  entry('thoracentesis', 'Thoracentesis', 'written', { sides: true }),
  entry('bone_marrow', 'Bone marrow biopsy', 'written', { sides: true }),
  entry('transfusion', 'Blood transfusion', 'written'),
  entry('iv_cannula', 'Peripheral IV cannula', 'none'),
]);

export function procedureInfo(id) {
  if (!Object.hasOwn(PROCEDURES, id)) throw new Error('Unknown procedure');
  return PROCEDURES[id];
}

export const CONSENT_TYPES = ['Patient', 'Parent / guardian', 'Substitute decision-maker', 'Emergency — consent not possible'];
export const EMERGENCY_REASONS = ['Life-threatening emergency', 'Patient lacks capacity and no decision-maker available', 'Other'];
export const WITHDRAW_REASONS = ['Patient withdrew', 'Procedure no longer indicated', 'Entered in error'];
export const URGENCY = ['Elective', 'Urgent', 'Emergency'];
export const ABANDON_REASONS = ['Patient declined', 'Unable to complete', 'No longer indicated', 'Patient deteriorated', 'Entered in error'];
export const COMPLICATIONS = ['None', 'Bleeding', 'Pneumothorax', 'Arterial puncture', 'Infection', 'Failed attempt', 'Malposition', 'Vasovagal', 'Other'];
export const SIDES = ['Left', 'Right', 'Bilateral'];

export const TIMEOUT_CHECKLIST = [
  { id: 'patient', label: 'Correct patient (2 identifiers)' },
  { id: 'procedure', label: 'Procedure and side confirmed' },
  { id: 'consent', label: 'Consent confirmed' },
  { id: 'allergies', label: 'Allergies checked' },
  { id: 'bleeding', label: 'Anticoagulation / bleeding risk reviewed' },
  { id: 'equipment', label: 'Equipment and imaging ready' },
  { id: 'team', label: 'Team introduced' },
];

// Placeholders.
export const CONSENT_VALID_DAYS = 30;
// A completed time-out is good for this long; an emergency's does not expire.
export const TIMEOUT_VALID_HOURS = 2;
