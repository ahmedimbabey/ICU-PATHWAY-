// Anaesthesia record lists and ranges. Edit this file to change them; no other code needs to change.
// The lists, ranges and default units and routes are placeholders: they can be edited.

export const ASA_GRADES = [1, 2, 3, 4, 5, 6];
export const MALLAMPATI = [1, 2, 3, 4];
export const MOUTH_OPENING = ['3 fingers or more', 'Less than 3 fingers'];
export const NECK_MOVEMENT = ['Full', 'Reduced', 'Fixed'];
export const DENTITION = ['Normal', 'Loose teeth', 'Dentures', 'Crowns or caps', 'No teeth'];
export const CONDITIONS = [
  'Hypertension', 'Ischaemic heart disease', 'Heart failure', 'Asthma or COPD', 'Obstructive sleep apnoea', 'Diabetes',
  'Renal impairment', 'Liver disease', 'Reflux', 'Anticoagulated', 'Pregnancy', 'Previous anaesthetic problem',
  'Family history of anaesthetic problem',
];

// `Not applicable` is chosen alone; the other plans may be combined.
export const NOT_APPLICABLE = 'Not applicable';
export const AIRWAY_PLANS = [
  'Face mask', 'Laryngeal mask', 'Endotracheal tube', 'Rapid sequence induction', 'Awake fibreoptic intubation',
  NOT_APPLICABLE,
];

export const AIRWAY_DEVICES = ['None', 'Face mask', 'Laryngeal mask', 'Endotracheal tube', 'Tracheostomy'];
export const SIZED_DEVICES = ['Laryngeal mask', 'Endotracheal tube', 'Tracheostomy'];
// A tube is put in at laryngoscopy, with its grade and attempts, unless it was already in place; these devices
// can be already in place (the patient arrives intubated or with a tracheostomy).
export const TUBE_DEVICES = ['Endotracheal tube'];
export const IN_PLACE_DEVICES = ['Endotracheal tube', 'Tracheostomy'];
export const LARYNGOSCOPY_GRADES = [1, 2, 3, 4, NOT_APPLICABLE];

export const REGIONAL_TYPES = ['Spinal', 'Epidural', 'Regional block'];
const SPINE_LEVELS = ['L1–2', 'L2–3', 'L3–4', 'L4–5', 'T-level (thoracic)'];
export const REGIONAL_SITES = {
  Spinal: SPINE_LEVELS,
  Epidural: SPINE_LEVELS,
  'Regional block': ['Interscalene', 'Supraclavicular', 'Axillary', 'Femoral', 'Sciatic', 'Popliteal', 'TAP', 'Other'],
};
export const NEEDLE_TYPES = ['Pencil-point', 'Cutting', 'Tuohy', 'Short-bevel'];
export const REGIONAL_SIDES = ['Left', 'Right', 'Both', NOT_APPLICABLE];

// Each drug has a default unit and route; both can be changed on an entry.
const drug = (name, unit, route = 'IV') => ({ name, unit, route });
export const DRUGS = [
  drug('Propofol', 'mg'), drug('Thiopental', 'mg'), drug('Ketamine', 'mg'), drug('Etomidate', 'mg'),
  drug('Midazolam', 'mg'), drug('Fentanyl', 'mcg'), drug('Remifentanil', 'mcg'), drug('Morphine', 'mg'),
  drug('Rocuronium', 'mg'), drug('Atracurium', 'mg'), drug('Suxamethonium', 'mg'), drug('Sugammadex', 'mg'),
  drug('Neostigmine', 'mg'), drug('Glycopyrronium', 'mcg'), drug('Ephedrine', 'mg'), drug('Phenylephrine', 'mcg'),
  drug('Metaraminol', 'mg'), drug('Atropine', 'mcg'), drug('Adrenaline', 'mcg'), drug('Ondansetron', 'mg'),
  drug('Dexamethasone', 'mg'), drug('Paracetamol', 'g'), drug('Cefazolin', 'g'), drug('Tranexamic acid', 'g'),
  drug('Bupivacaine 0.5%', 'mL', 'Spinal'), drug('Levobupivacaine 0.25%', 'mL', 'Infiltration'),
  drug('Sevoflurane', '%', 'Inhaled'), drug('Desflurane', '%', 'Inhaled'),
];
export const DOSE_UNITS = ['mg', 'mcg', 'g', 'mL', 'units', '%'];
export const ROUTES = ['IV', 'IM', 'Inhaled', 'Spinal', 'Epidural', 'Infiltration', 'Perineural'];

// `group` is the total a fluid counts towards.
const fluids = (group, names) => names.map(name => ({ name, group }));
export const FLUIDS = [
  ...fluids('crystalloid', ['Hartmann\'s', 'Sodium chloride 0.9%', 'Glucose 5%']),
  ...fluids('colloid', ['Gelatin', 'Albumin 4.5%']),
  ...fluids('blood', ['Packed red cells', 'Fresh frozen plasma', 'Platelets', 'Cryoprecipitate']),
];

export const VENT_MODES = ['Spontaneous', 'Volume control', 'Pressure control', 'Pressure support'];
// `Other` needs a note.
export const EVENTS = [
  'Position change', 'Tourniquet on', 'Tourniquet off', 'Hypotension treated', 'Bradycardia treated', 'Desaturation',
  'Bronchospasm', 'Anaphylaxis suspected', 'Cardiac arrest', 'Other',
];

export const END_AIRWAY = ['Extubated awake', 'Extubated deep', 'Laryngeal mask removed', 'Remains intubated', NOT_APPLICABLE];
export const END_STATE = ['Awake', 'Drowsy but rousable', 'Sedated', 'Intubated and ventilated'];
export const RECOVERY_INSTRUCTIONS = [
  'Oxygen', 'Analgesia as charted', 'PCA', 'Antiemetic as needed', 'Blood glucose checks', 'Observe regional block',
  'Call anaesthetist if Aldrete below 9',
];

// [lowest, highest] accepted. Units: kg, cm, bpm, mmHg, %, kPa, °C, mL, breaths per minute, cmH₂O, gauge.
// A dose must also be above 0.
export const RANGES = {
  weight: [1, 400], height: [30, 250], hr: [20, 250], sbp: [40, 300], dbp: [20, 200], spo2: [50, 100],
  etco2: [0, 15], temp: [30, 43], dose: [0, 10000], volume: [1, 5000], loss: [0, 20000], fio2: [21, 100],
  vt: [50, 1500], rate: [4, 40], peep: [0, 20], size: [1, 10], gauge: [16, 27], attempts: [1, 5],
};
export const TEXT_LIMITS = { conditionsNote: 500, eventNote: 200, handover: 1000, instructionsNote: 1000, addendum: 1000 };
// With no vitals for longer than this, the open chart shows a reminder.
export const VITALS_GAP_MINUTES = 5;
