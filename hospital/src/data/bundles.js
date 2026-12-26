// Care bundle definitions. All are drafts: item lists are placeholders to be
// defined later. Edit this file to change bundles; no other code needs to change.
//
// Bundle fields:
//   id, name
//   units:      units the bundle is used in ('er' | 'ward' | 'icu')
//   trigger:    'admission' (starts on arrival in a unit) or { event: <EVENT_TYPES id> }
//   frequency:  'shift' (07–19, 19–07) | 'daily' (07–07) | 'once'
//   dueMinutes: for 'once' bundles, minutes from start until the items are due
//   pathway:    optional pathway id, linked as ../#/p/<pathway>
//   status:     always 'draft'
//   items:      [{ id, text }]

export const EVENT_TYPES = [
  { id: 'sepsis', label: 'Sepsis suspected' },
  { id: 'stroke', label: 'Stroke alert' },
  { id: 'chest_pain', label: 'Chest pain pathway' },
  { id: 'intubated', label: 'Intubated / ventilated' },
  { id: 'central_line', label: 'Central line in place' },
  { id: 'urinary_catheter', label: 'Urinary catheter in place' },
  { id: 'arterial_line', label: 'Arterial line' },
  { id: 'feeding_tube', label: 'Feeding tube (NG/OG)' },
];

// Events that are lines or tubes. `short` is the board label; a "review" reminder shows from
// day `reviewAfterDays` in place (placeholder defaults). Sites are fixed, so they can go in the audit log.
export const DEVICES = {
  intubated: { short: 'ETT', reviewAfterDays: 7, sites: ['Oral ETT', 'Nasal ETT', 'Tracheostomy'] },
  central_line: { short: 'CVC', reviewAfterDays: 7, sites: ['R IJ', 'L IJ', 'R subclavian', 'L subclavian', 'R femoral', 'L femoral'] },
  urinary_catheter: { short: 'IDC', reviewAfterDays: 3, sites: ['Urethral', 'Suprapubic'] },
  arterial_line: { short: 'Art', reviewAfterDays: 7, sites: ['R radial', 'L radial', 'R femoral', 'L femoral', 'R brachial', 'L brachial'] },
  feeding_tube: { short: 'NGT', reviewAfterDays: 14, sites: ['NG', 'OG', 'NJ'] },
};

const placeholders = () => [
  { id: 'i1', text: 'Item 1 (to be defined)' },
  { id: 'i2', text: 'Item 2 (to be defined)' },
  { id: 'i3', text: 'Item 3 (to be defined)' },
];

export const BUNDLES = [
  // ER
  {
    id: 'sepsis-hour1', name: 'Sepsis hour-1 bundle', units: ['er'], trigger: { event: 'sepsis' },
    frequency: 'once', dueMinutes: 60, pathway: 'septic-shock-resuscitation', status: 'draft',
    items: [
      { id: 'lactate', text: 'Lactate' },
      { id: 'cultures', text: 'Blood cultures before antibiotics' },
      { id: 'antibiotics', text: 'Broad-spectrum antibiotics' },
      { id: 'fluids', text: '30 mL/kg crystalloid if hypotensive or lactate ≥4' },
      { id: 'vasopressors', text: 'Vasopressors if hypotensive after fluids' },
    ],
  },
  { id: 'stroke', name: 'Stroke bundle', units: ['er'], trigger: { event: 'stroke' }, frequency: 'once', dueMinutes: 60, status: 'draft', items: placeholders() },
  { id: 'chest-pain', name: 'Chest pain bundle', units: ['er'], trigger: { event: 'chest_pain' }, frequency: 'once', dueMinutes: 10, status: 'draft', items: placeholders() },
  // ICU
  { id: 'vap', name: 'VAP prevention bundle', units: ['icu'], trigger: { event: 'intubated' }, frequency: 'shift', status: 'draft', items: placeholders() },
  { id: 'clabsi', name: 'CLABSI prevention bundle', units: ['icu'], trigger: { event: 'central_line' }, frequency: 'shift', status: 'draft', items: placeholders() },
  { id: 'dvt-prophylaxis', name: 'DVT prophylaxis', units: ['icu'], trigger: 'admission', frequency: 'daily', status: 'draft', items: placeholders() },
  { id: 'stress-ulcer', name: 'Stress ulcer prophylaxis', units: ['icu'], trigger: 'admission', frequency: 'daily', status: 'draft', items: placeholders() },
  // Ward
  { id: 'falls', name: 'Falls prevention', units: ['ward'], trigger: 'admission', frequency: 'shift', status: 'draft', items: placeholders() },
  { id: 'pressure-injury', name: 'Pressure injury prevention', units: ['ward'], trigger: 'admission', frequency: 'shift', status: 'draft', items: placeholders() },
  { id: 'cauti', name: 'CAUTI prevention bundle', units: ['ward', 'icu'], trigger: { event: 'urinary_catheter' }, frequency: 'daily', status: 'draft', items: placeholders() },
  { id: 'vte-assessment', name: 'VTE risk assessment', units: ['ward'], trigger: 'admission', frequency: 'once', dueMinutes: 1440, status: 'draft', items: placeholders() },
];
