// Ward constants: obs frequencies, escalation targets, risk tools and the discharge checklist.
// Placeholder thresholds and lists, to be edited for the hospital's own policy.

// Minimum obs frequency from the latest complete set's NEWS2; the first matching rule applies.
// A rule matches on the total, or on `singleParam` points in any one parameter.
export const OBS_INTERVALS = [
  { minTotal: 7, intervalMin: 15 },
  { minTotal: 5, intervalMin: 60 },
  { singleParam: 3, intervalMin: 60 },
  { minTotal: 1, intervalMin: 240 },
  { minTotal: 0, intervalMin: 720 },
];

export const OBS_DUE_SOON_MIN = 30;

// A doctor's override. A null duration lasts until cancelled.
export const OVERRIDE_INTERVALS = [15, 30, 60, 120, 240, 360, 480, 720];
export const OVERRIDE_DURATIONS = [240, 480, 720, 1440, null];
export const OVERRIDE_REASONS = ['Post-procedure', 'Clinical concern', 'End of life care', 'Stable — reduce frequency', 'Other'];

// Response targets count from the triggering set's charted time.
export const ESCALATION = {
  levels: {
    urgent: { label: 'Urgent', minTotal: 5, singleParam: 3, informedMin: 30, reviewedMin: 60 },
    emergency: { label: 'Emergency', minTotal: 7, informedMin: 15, reviewedMin: 30 },
  },
  REVIEW_OUTCOMES: ['Plan changed', 'Continue current plan', 'Refer to critical care', 'Treatment escalation plan / limits agreed'],
  REOPEN_AFTER_MIN: 720,
  INFORMED_BACK_MIN: 120,
};

const option = (label, points) => ({ label, points });
const item = (id, label, ...options) => ({ id, label, options });
const scale = (id, label, ...names) => item(id, label, ...names.map((name, i) => option(name, i + 1)));
const yesNo = (id, label, points) => item(id, label, option('No', 0), option('Yes', points));
const level = (min, max, label) => ({ min, max, label });

export const RISK_TOOLS = {
  morse: {
    id: 'morse',
    name: 'Morse Fall Scale',
    short: 'Morse',
    items: [
      yesNo('history', 'History of falling', 25),
      yesNo('secondaryDiagnosis', 'Secondary diagnosis', 15),
      item('aid', 'Ambulatory aid',
        option('None, bed rest or nurse assist', 0), option('Crutches, cane or walker', 15), option('Furniture', 30)),
      yesNo('iv', 'IV or heparin lock', 20),
      item('gait', 'Gait', option('Normal, bed rest or immobile', 0), option('Weak', 10), option('Impaired', 20)),
      item('mental', 'Mental status',
        option('Oriented to own ability', 0), option('Overestimates or forgets limitations', 15)),
    ],
    levels: [level(0, 24, 'Low'), level(25, 44, 'Moderate'), level(45, Infinity, 'High')],
    redoMin: 1440,
  },
  braden: {
    id: 'braden',
    name: 'Braden',
    short: 'Braden',
    items: [
      scale('sensory', 'Sensory perception', 'Completely limited', 'Very limited', 'Slightly limited', 'No impairment'),
      scale('moisture', 'Moisture', 'Constantly moist', 'Very moist', 'Occasionally moist', 'Rarely moist'),
      scale('activity', 'Activity', 'Bedfast', 'Chairfast', 'Walks occasionally', 'Walks frequently'),
      scale('mobility', 'Mobility', 'Completely immobile', 'Very limited', 'Slightly limited', 'No limitation'),
      scale('nutrition', 'Nutrition', 'Very poor', 'Probably inadequate', 'Adequate', 'Excellent'),
      scale('friction', 'Friction & shear', 'Problem', 'Potential problem', 'No apparent problem'),
    ],
    levels: [level(0, 9, 'Very high'), level(10, 12, 'High'), level(13, 14, 'Moderate'), level(15, 18, 'Mild'), level(19, Infinity, 'No risk')],
    redoMin: 1440,
  },
  padua: {
    id: 'padua',
    name: 'Padua',
    short: 'Padua',
    items: [
      yesNo('cancer', 'Active cancer', 3),
      yesNo('previousVte', 'Previous VTE', 3),
      yesNo('reducedMobility', 'Reduced mobility', 3),
      yesNo('thrombophilia', 'Known thrombophilia', 3),
      yesNo('traumaSurgery', 'Recent trauma or surgery (≤1 month)', 2),
      yesNo('age70', 'Age ≥70', 1),
      yesNo('heartRespFailure', 'Heart or respiratory failure', 1),
      yesNo('miStroke', 'Acute MI or ischaemic stroke', 1),
      yesNo('infectionRheum', 'Acute infection or rheumatological disorder', 1),
      yesNo('obesity', 'Obesity (BMI ≥30)', 1),
      yesNo('hormonal', 'Ongoing hormonal treatment', 1),
    ],
    levels: [level(0, 3, 'Low'), level(4, Infinity, 'High')],
    redoMin: 4320,
  },
  must: {
    id: 'must',
    name: 'MUST',
    short: 'MUST',
    items: [
      item('bmi', 'BMI', option('>20', 0), option('18.5–20', 1), option('<18.5', 2)),
      item('weightLoss', 'Unplanned weight loss in 3–6 months', option('<5 %', 0), option('5–10 %', 1), option('>10 %', 2)),
      yesNo('acutelyIll', 'Acutely ill with no intake >5 days', 2),
    ],
    levels: [level(0, 0, 'Low'), level(1, 1, 'Medium'), level(2, Infinity, 'High')],
    redoMin: 10080,
  },
};

export const RISK_FIRST_DUE_MIN = 1440; // after arriving on the ward
export const RISK_OVERDUE_MIN = 120; // after falling due

export const DISCHARGE_CHECKLIST = [
  { id: 'medicines', label: 'Medicines reconciled' },
  { id: 'prescription', label: 'Discharge prescription ready' },
  { id: 'followUp', label: 'Follow-up arranged' },
  { id: 'transport', label: 'Transport arranged' },
  { id: 'education', label: 'Patient and family education' },
  { id: 'equipment', label: 'Equipment / home support arranged' },
];

export const EDD_MAX_DAYS = 60;

export function intervalLabel(min) {
  if (min === 15) return 'Continuous';
  if (min === 60) return 'Hourly';
  return min % 60 === 0 ? `${min / 60}-hourly` : `Every ${min} min`;
}
