// Emergency department constants: CTAS levels, delay thresholds and the arrival lists.

// targetMin is the time to be seen by a doctor, counted from arrival.
export const CTAS = [
  { level: 1, name: 'Resuscitation', colour: 'blue', targetMin: 0 },
  { level: 2, name: 'Emergent', colour: 'red', targetMin: 15 },
  { level: 3, name: 'Urgent', colour: 'yellow', targetMin: 30 },
  { level: 4, name: 'Less urgent', colour: 'green', targetMin: 60 },
  { level: 5, name: 'Non-urgent', colour: 'white', targetMin: 120 },
];

// Total time in the ER (placeholder thresholds).
export const LOS_AMBER_MIN = 240;
export const LOS_RED_MIN = 360;

export const ARRIVAL_MODES = ['Walk-in', 'Ambulance', 'Referral', 'Other'];

export const COMPLAINTS = [
  'Chest pain', 'Shortness of breath', 'Abdominal pain', 'Fever', 'Headache', 'Weakness / stroke symptoms',
  'Trauma / injury', 'Altered consciousness', 'Syncope', 'Back pain', 'Vomiting / diarrhoea', 'Allergic reaction',
  'Bleeding', 'Psychiatric / behavioural', 'Other',
];

export const ctasInfo = level => CTAS.find(c => c.level === level) ?? null;
