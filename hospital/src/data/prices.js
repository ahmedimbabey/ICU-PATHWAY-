// The starting price list, in whole Egyptian pounds. The prices are invented sample values; the live list is kept
// in the saved data and edited by admin. The codes come from the catalogues, so anything added there is priced
// too (at its group's default until it is given a price here).
import { LAB_PANELS, IMAGING_STUDIES } from '../domain/catalog.js';
import { PROCEDURES } from './procedures.js';
import { OPERATIONS, ANAESTHESIA_TYPES } from './theatre.js';
import { SUPPLIES } from './supplies.js';
import { EQUIPMENT_TYPES } from './equipment.js';

// In display order.
export const PRICE_GROUPS = [
  ['bed', 'Bed'], ['lab', 'Lab'], ['imaging', 'Imaging'], ['consult', 'Consult'], ['medicine', 'Medicine'],
  ['procedure', 'Procedure'], ['operation', 'Operation'], ['theatre', 'Theatre'], ['anaesthesia', 'Anaesthesia'],
  ['recovery', 'Recovery'], ['histology', 'Histology'], ['supplies', 'Supplies'], ['equipment', 'Equipment'],
].map(([id, label]) => ({ id, label }));

const LAB = { CBC: 150, BMP: 250, LACTATE: 180, TROPONIN: 400, CRP: 200, COAG: 220, ABG: 350 };
const IMAGING = {
  'Chest X-ray': 300, 'CT head': 1500, 'CT chest': 2200, 'CT abdomen/pelvis': 3000,
  'Ultrasound abdomen': 600, 'Echocardiogram': 1200, 'Doppler lower limbs': 900,
};
const PROCEDURE = {
  cvc: 2500, arterial_line: 1200, urinary_catheter: 250, ng_tube: 200, intubation: 1500, lumbar_puncture: 1000,
  chest_drain: 2000, paracentesis: 900, thoracentesis: 1100, bone_marrow: 1800, transfusion: 800, iv_cannula: 100,
};
const OPERATION = {
  lap_appendix: 12000, lap_chole: 15000, hernia: 9000, hemiarthroplasty: 28000, laparotomy: 20000,
  knee_scope: 10000, debridement: 4000, orif: 22000, tracheostomy: 6000, bka: 18000,
};
const ANAESTHESIA = { General: 4000, Spinal: 2500, Epidural: 2800, 'Regional block': 2000, Sedation: 1500, Local: 500 };
const SUPPLY = {
  dressing_pack: 60, suture_absorbable: 120, suture_non_absorbable: 90, iv_cannula: 25, giving_set: 35, syringe_10ml: 5,
  urinary_catheter: 90, central_line_kit: 900, arterial_line_kit: 600, chest_drain_kit: 750, et_tube: 110, gloves: 15,
  gown: 45, swabs_pack: 20, drape_pack: 180,
};
const EQUIPMENT = { vent: 2000, pump: 200, monitor: 300, bipap: 900, scd: 250 };

const price = (code, group, name, unit, amount) => ({ code, group, name, unit, price: amount });

const prices = [
  price('bed:icu', 'bed', 'ICU bed', 'per day', 6000),
  price('bed:ward', 'bed', 'Ward bed', 'per day', 1500),
  price('visit:er', 'bed', 'ER visit', 'per ER visit', 500),
  ...Object.keys(LAB_PANELS).map(k => price(`lab:${k}`, 'lab', k, 'per test', LAB[k] ?? 200)),
  ...IMAGING_STUDIES.map(k => price(`img:${k}`, 'imaging', k, 'per study', IMAGING[k] ?? 800)),
  price('consult', 'consult', 'Specialist consult', 'per consult answered', 700),
  price('med:dose', 'medicine', 'Medicine dose', 'per dose', 40),
  price('med:infusion', 'medicine', 'Continuous infusion', 'per started day', 350),
  ...Object.values(PROCEDURES).map(p => price(`proc:${p.id}`, 'procedure', p.name, 'per procedure', PROCEDURE[p.id] ?? 500)),
  ...Object.values(OPERATIONS).map(o => price(`op:${o.id}`, 'operation', o.name, 'per operation', OPERATION[o.id] ?? 10000)),
  price('theatre:time', 'theatre', 'Theatre time', 'per started 30 minutes', 1000),
  ...ANAESTHESIA_TYPES.map(a => price(`anaes:${a}`, 'anaesthesia', `${a} anaesthesia`, 'per case', ANAESTHESIA[a] ?? 2000)),
  price('recovery', 'recovery', 'Recovery room', 'per case', 800),
  price('histo:specimen', 'histology', 'Histology specimen', 'per specimen', 600),
  price('histo:frozen', 'histology', 'Frozen section', 'per frozen section', 1200),
  ...SUPPLIES.map(s => price(`sup:${s.id}`, 'supplies', s.name, 'per item', SUPPLY[s.id] ?? 50)),
  ...Object.entries(EQUIPMENT_TYPES).map(([id, t]) => price(`eq:${id}`, 'equipment', t.label, 'per started day', EQUIPMENT[id] ?? 300)),
];

// Names are unique, as the audit names a changed price: a supply that shares its name with something in another
// group is marked as the item.
const clashes = p => prices.some(other => other.group !== p.group && other.name === p.name);
export const STARTING_PRICES = prices.map(p => (p.group === 'supplies' && clashes(p) ? { ...p, name: `${p.name} (item)` } : p));
