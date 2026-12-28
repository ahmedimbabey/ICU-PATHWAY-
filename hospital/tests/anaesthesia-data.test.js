import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as data from '../src/data/anaesthesia.js';

const {
  ASA_GRADES, MALLAMPATI, MOUTH_OPENING, NECK_MOVEMENT, DENTITION, CONDITIONS, AIRWAY_PLANS, NOT_APPLICABLE,
  AIRWAY_DEVICES, SIZED_DEVICES, LARYNGOSCOPY_GRADES, REGIONAL_TYPES, REGIONAL_SITES, NEEDLE_TYPES, REGIONAL_SIDES,
  DRUGS, DOSE_UNITS, ROUTES, FLUIDS, VENT_MODES, EVENTS, END_AIRWAY, END_STATE, RECOVERY_INSTRUCTIONS, RANGES,
  TEXT_LIMITS, VITALS_GAP_MINUTES,
} = data;

test('every list is non-empty with unique entries', () => {
  const lists = {
    ASA_GRADES, MALLAMPATI, MOUTH_OPENING, NECK_MOVEMENT, DENTITION, CONDITIONS, AIRWAY_PLANS, AIRWAY_DEVICES,
    SIZED_DEVICES, LARYNGOSCOPY_GRADES, REGIONAL_TYPES, NEEDLE_TYPES, REGIONAL_SIDES, DRUGS: DRUGS.map(d => d.name),
    DOSE_UNITS, ROUTES, FLUIDS: FLUIDS.map(f => f.name), VENT_MODES, EVENTS, END_AIRWAY, END_STATE,
    RECOVERY_INSTRUCTIONS, ...REGIONAL_SITES,
  };
  for (const [name, list] of Object.entries(lists)) {
    assert.ok(Array.isArray(list) && list.length > 0, name);
    assert.equal(new Set(list).size, list.length, name);
  }
});

test('assessment and induction lists', () => {
  assert.deepEqual(ASA_GRADES, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(MALLAMPATI, [1, 2, 3, 4]);
  assert.deepEqual(MOUTH_OPENING, ['3 fingers or more', 'Less than 3 fingers']);
  assert.deepEqual(NECK_MOVEMENT, ['Full', 'Reduced', 'Fixed']);
  assert.deepEqual(DENTITION, ['Normal', 'Loose teeth', 'Dentures', 'Crowns or caps', 'No teeth']);
  assert.deepEqual(CONDITIONS, ['Hypertension', 'Ischaemic heart disease', 'Heart failure', 'Asthma or COPD',
    'Obstructive sleep apnoea', 'Diabetes', 'Renal impairment', 'Liver disease', 'Reflux', 'Anticoagulated',
    'Pregnancy', 'Previous anaesthetic problem', 'Family history of anaesthetic problem']);
  assert.equal(NOT_APPLICABLE, 'Not applicable');
  assert.deepEqual(AIRWAY_PLANS, ['Face mask', 'Laryngeal mask', 'Endotracheal tube', 'Rapid sequence induction',
    'Awake fibreoptic intubation', NOT_APPLICABLE]);
  assert.deepEqual(AIRWAY_DEVICES, ['None', 'Face mask', 'Laryngeal mask', 'Endotracheal tube', 'Tracheostomy']);
  assert.deepEqual(SIZED_DEVICES, ['Laryngeal mask', 'Endotracheal tube', 'Tracheostomy']);
  // Laryngoscopy grade and attempts are asked for these; Airway already in place is offered for these.
  assert.deepEqual(data.TUBE_DEVICES, ['Endotracheal tube']);
  assert.deepEqual(data.IN_PLACE_DEVICES, ['Endotracheal tube', 'Tracheostomy']);
  assert.deepEqual(LARYNGOSCOPY_GRADES, [1, 2, 3, 4, 'Not applicable']);
});

test('regional lists', () => {
  assert.deepEqual(REGIONAL_TYPES, ['Spinal', 'Epidural', 'Regional block']);
  const spine = ['L1–2', 'L2–3', 'L3–4', 'L4–5', 'T-level (thoracic)'];
  assert.deepEqual(REGIONAL_SITES, {
    Spinal: spine,
    Epidural: spine,
    'Regional block': ['Interscalene', 'Supraclavicular', 'Axillary', 'Femoral', 'Sciatic', 'Popliteal', 'TAP', 'Other'],
  });
  for (const type of REGIONAL_TYPES) assert.ok(REGIONAL_SITES[type].length > 0, type);
  assert.deepEqual(NEEDLE_TYPES, ['Pencil-point', 'Cutting', 'Tuohy', 'Short-bevel']);
  assert.deepEqual(REGIONAL_SIDES, ['Left', 'Right', 'Both', 'Not applicable']);
});

test('drugs, units and routes', () => {
  assert.deepEqual(DRUGS.map(d => `${d.name} ${d.unit} ${d.route}`), [
    'Propofol mg IV', 'Thiopental mg IV', 'Ketamine mg IV', 'Etomidate mg IV', 'Midazolam mg IV', 'Fentanyl mcg IV',
    'Remifentanil mcg IV', 'Morphine mg IV', 'Rocuronium mg IV', 'Atracurium mg IV', 'Suxamethonium mg IV',
    'Sugammadex mg IV', 'Neostigmine mg IV', 'Glycopyrronium mcg IV', 'Ephedrine mg IV', 'Phenylephrine mcg IV',
    'Metaraminol mg IV', 'Atropine mcg IV', 'Adrenaline mcg IV', 'Ondansetron mg IV', 'Dexamethasone mg IV',
    'Paracetamol g IV', 'Cefazolin g IV', 'Tranexamic acid g IV', 'Bupivacaine 0.5% mL Spinal',
    'Levobupivacaine 0.25% mL Infiltration', 'Sevoflurane % Inhaled', 'Desflurane % Inhaled',
  ]);
  assert.equal(DRUGS.length, 28);
  assert.deepEqual(DOSE_UNITS, ['mg', 'mcg', 'g', 'mL', 'units', '%']);
  assert.deepEqual(ROUTES, ['IV', 'IM', 'Inhaled', 'Spinal', 'Epidural', 'Infiltration', 'Perineural']);
  for (const d of DRUGS) {
    assert.ok(DOSE_UNITS.includes(d.unit), d.name);
    assert.ok(ROUTES.includes(d.route), d.name);
  }
});

test('fluids and their groups', () => {
  assert.deepEqual(FLUIDS.map(f => [f.name, f.group]), [
    ['Hartmann\'s', 'crystalloid'], ['Sodium chloride 0.9%', 'crystalloid'], ['Glucose 5%', 'crystalloid'],
    ['Gelatin', 'colloid'], ['Albumin 4.5%', 'colloid'],
    ['Packed red cells', 'blood'], ['Fresh frozen plasma', 'blood'], ['Platelets', 'blood'], ['Cryoprecipitate', 'blood'],
  ]);
});

test('chart and end lists', () => {
  assert.deepEqual(VENT_MODES, ['Spontaneous', 'Volume control', 'Pressure control', 'Pressure support']);
  assert.deepEqual(EVENTS, ['Position change', 'Tourniquet on', 'Tourniquet off', 'Hypotension treated',
    'Bradycardia treated', 'Desaturation', 'Bronchospasm', 'Anaphylaxis suspected', 'Cardiac arrest', 'Other']);
  assert.equal(EVENTS.at(-1), 'Other');
  assert.deepEqual(END_AIRWAY, ['Extubated awake', 'Extubated deep', 'Laryngeal mask removed', 'Remains intubated',
    'Not applicable']);
  assert.deepEqual(END_STATE, ['Awake', 'Drowsy but rousable', 'Sedated', 'Intubated and ventilated']);
  assert.deepEqual(RECOVERY_INSTRUCTIONS, ['Oxygen', 'Analgesia as charted', 'PCA', 'Antiemetic as needed',
    'Blood glucose checks', 'Observe regional block', 'Call anaesthetist if Aldrete below 9']);
});

test('ranges, text limits and the vitals gap', () => {
  assert.deepEqual(RANGES, {
    weight: [1, 400], height: [30, 250], hr: [20, 250], sbp: [40, 300], dbp: [20, 200], spo2: [50, 100],
    etco2: [0, 15], temp: [30, 43], dose: [0, 10000], volume: [1, 5000], loss: [0, 20000], fio2: [21, 100],
    vt: [50, 1500], rate: [4, 40], peep: [0, 20], size: [1, 10], gauge: [16, 27], attempts: [1, 5],
  });
  assert.deepEqual(TEXT_LIMITS, { conditionsNote: 500, eventNote: 200, handover: 1000, instructionsNote: 1000, addendum: 1000 });
  assert.equal(VITALS_GAP_MINUTES, 5);
});
