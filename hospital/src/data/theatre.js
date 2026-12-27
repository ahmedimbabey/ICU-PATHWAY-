// Operating theatre lists. Edit this file to change them; no other code needs to change.
// Risks, benefits, alternatives and anaesthesia risks are placeholders: they can be edited for each consent.

export const THEATRES = [{ id: 'or1', name: 'OR 1' }, { id: 'or2', name: 'OR 2' }];

// Catalogue fields:
//   sides:       true when a side must be chosen
//   bloodLikely: the default for a new case
//   minutes:     estimated length
//   additional:  procedures that may also be needed, offered on the consent form
const operation = (id, name, sides, bloodLikely, minutes, additional) => [id, {
  id, name, sides, bloodLikely, minutes, additional,
  risks: ['Pain', 'Bleeding', 'Infection'],
  benefits: ['Benefit (to be defined)'],
  alternatives: ['Not doing the operation'],
}];

export const OPERATIONS = Object.fromEntries([
  operation('lap_appendix', 'Laparoscopic appendicectomy', false, false, 60, ['Conversion to open operation']),
  operation('lap_chole', 'Laparoscopic cholecystectomy', false, false, 90, ['Conversion to open operation', 'Intra-operative cholangiogram']),
  operation('hernia', 'Inguinal hernia repair', true, false, 60, ['Mesh repair', 'Bowel resection if strangulated']),
  operation('hemiarthroplasty', 'Hip hemiarthroplasty', true, true, 120, ['Cemented stem', 'Wire fixation of fracture']),
  operation('laparotomy', 'Laparotomy', false, true, 150, ['Bowel resection', 'Stoma formation']),
  operation('knee_scope', 'Knee arthroscopy', true, false, 45, ['Meniscal repair or trimming']),
  operation('debridement', 'Wound debridement', true, false, 45, ['Further debridement', 'Vacuum dressing']),
  operation('orif', 'Open reduction and internal fixation', true, true, 120, ['Bone graft']),
  operation('tracheostomy', 'Tracheostomy', false, false, 45, []),
  operation('bka', 'Below-knee amputation', true, true, 120, ['Above-knee amputation']),
]);

export function operationInfo(id) {
  if (!Object.hasOwn(OPERATIONS, id)) throw new Error('Unknown operation');
  return OPERATIONS[id];
}

// Local needs no anaesthesia consent and no anaesthetist.
export const ANAESTHESIA_TYPES = ['General', 'Spinal', 'Epidural', 'Regional block', 'Sedation', 'Local'];
export const ANAESTHESIA_RISKS = {
  General: ['Sore throat', 'Nausea and vomiting', 'Damage to teeth', 'Awareness'],
  Spinal: ['Low blood pressure', 'Headache', 'Nerve damage'],
  Epidural: ['Low blood pressure', 'Headache', 'Incomplete block', 'Nerve damage'],
  'Regional block': ['Incomplete block', 'Nerve damage', 'Local anaesthetic toxicity'],
  Sedation: ['Slowed breathing', 'Low blood pressure', 'Recall of the procedure'],
  Local: ['Pain at the injection site', 'Allergic reaction'],
};
export const CASE_URGENCY = ['Elective', 'Urgent', 'Emergency'];

// Each item is answered Yes or N/A. `mustYes`: never N/A. `mustYesIf`: not N/A when the operation has sides,
// or the case is likely to need blood. `fastingTimes`: also records the last food and clear fluid.
export const PREOP_CHECKLIST = [
  { id: 'identity', label: 'Identity band correct', mustYes: true },
  { id: 'allergies', label: 'Allergies checked and recorded', mustYes: true },
  { id: 'fasting', label: 'Fasting confirmed', mustYes: true, fastingTimes: true },
  { id: 'consent', label: 'Consent forms present', mustYes: true },
  { id: 'site', label: 'Operation site marked', mustYesIf: 'sides' },
  { id: 'jewellery', label: 'Jewellery, make-up and prostheses removed' },
  { id: 'pregnancy', label: 'Pregnancy test done' },
  { id: 'blood', label: 'Group and save / blood available', mustYesIf: 'bloodLikely' },
  { id: 'meds', label: 'Pre-op medicines given or withheld as instructed' },
];

const item = (id, label) => ({ id, label });

// The WHO surgical safety checklist. The phases are done in this order.
export const WHO_CHECKLIST = {
  signIn: [
    item('confirmed_by_patient', 'Patient has confirmed identity, site, procedure and consent'),
    item('site_marked', 'Site marked or not applicable'),
    item('anaesthesia_check', 'Anaesthesia machine and medication check complete'),
    item('pulse_oximeter', 'Pulse oximeter on patient and functioning'),
    item('allergy', 'Known allergy reviewed'),
    item('airway', 'Difficult airway or aspiration risk assessed'),
    item('blood_loss', 'Risk of more than 500 ml blood loss assessed'),
  ],
  timeOut: [
    item('introductions', 'All team members introduced by name and role'),
    item('patient_site_procedure', 'Patient, site and procedure confirmed'),
    item('antibiotics', 'Antibiotic prophylaxis given within the last 60 minutes, or not applicable'),
    item('critical_events', 'Anticipated critical events reviewed'),
    item('imaging', 'Essential imaging displayed, or not applicable'),
  ],
  signOut: [
    item('procedure_recorded', 'Name of procedure recorded'),
    item('counts', 'Instrument, sponge and needle counts correct'),
    item('specimens', 'Specimens labelled'),
    item('equipment', 'Equipment problems addressed'),
    item('recovery_concerns', 'Key concerns for recovery reviewed'),
  ],
};

export const OP_COMPLICATIONS = ['None', 'Bleeding', 'Organ injury', 'Anaesthetic problem', 'Unplanned return to theatre', 'Other'];
export const ADDITIONAL_CHOICES = ['None', 'Covered by consent', 'Life-threatening — done without consent', 'Not done — needs consent after waking'];
export const CANCEL_REASONS = ['Patient unfit', 'No consent', 'Patient declined', 'Theatre time ran out', 'Equipment unavailable', 'Entered in error'];
export const RECOVERY_OVERRIDE_REASONS = ['Transfer to ICU', 'Other'];
export const ABANDONED_BEFORE_START = 'Abandoned before start';

const score = (id, label, two, one, zero) => ({
  id, label, options: [{ points: 2, label: two }, { points: 1, label: one }, { points: 0, label: zero }],
});

export const ALDRETE = [
  score('activity', 'Activity', 'Moves four limbs', 'Moves two limbs', 'Unable to move limbs'),
  score('respiration', 'Respiration', 'Breathes deeply and coughs freely', 'Dyspnoea or limited breathing', 'Apnoeic'),
  score('circulation', 'Circulation', 'BP within 20 mmHg of pre-anaesthetic level', 'BP 20–49 mmHg from pre-anaesthetic level',
    'BP 50 mmHg or more from pre-anaesthetic level'),
  score('consciousness', 'Consciousness', 'Fully awake', 'Rousable on calling', 'Not responding'),
  score('saturation', 'Oxygen saturation', 'SpO₂ above 92% on room air', 'Needs oxygen to keep SpO₂ above 90%',
    'SpO₂ below 90% even with oxygen'),
];
export const ALDRETE_DISCHARGE = 9;

// A case can be booked up to this many days ahead. Estimated start times count from LIST_START.
export const CASE_MAX_DAYS = 60;
export const LIST_START = '08:00';
