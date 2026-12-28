// Deterministic sample data. Everything is built by running domain functions against an
// in-memory db whose clock is moved forward from 4 days before `now`, so audit, timeline
// and bundle ticks are consistent. All names are invented. No randomness, no real clock.
import { createDb, emptyState } from './db.js';
import { STAFF } from './roles.js';
import { BUNDLES, EVENT_TYPES, DEVICES } from './data/bundles.js';
import { admitPatient, transferPatient, dischargePatient, currentStay } from './domain/patients.js';
import { addNote } from './domain/notes.js';
import { recordVitals } from './domain/vitals.js';
import { createOrder, resultLab, reportImaging, replyConsult } from './domain/orders.js';
import { verifyMed, rejectMed, recordDose } from './domain/pharmacy.js';
import { startEvent, endEvent, tickItem, windowFor } from './domain/bundles.js';
import { recordFluid, recordHourlyObs, recordVent } from './domain/icu-entries.js';
import { recordRate } from './domain/infusions.js';
import { entryWindowStart, dayKey } from './time.js';
import {
  THEATRES, OPERATIONS, ANAESTHESIA_RISKS, PREOP_CHECKLIST, WHO_CHECKLIST, ALDRETE, CANCEL_REASONS, ADDITIONAL_CHOICES,
} from './data/theatre.js';
import { SPECIMEN_SITES } from './data/histology.js';
import { logSpecimen, confirmLabelled, receiveSpecimen, reportHistology, reviewHistology } from './domain/histology.js';
import { bookCase, linkCaseConsent, recordCaseEmergencyConsent, setFastingTimes, answerPreop, skipPreop, tickWho, cancelCase } from './domain/theatre.js';
import { recordOperationNote, arriveRecovery, scoreAldrete, dischargeRecovery } from './domain/surgery-note.js';
import { buildDischargeSummary } from './domain/summary.js';
import { triagePatient, triageExisting, markSeen, setDecision } from './domain/er.js';
import { makeAccount } from './domain/staff.js';
import { setObsOverride } from './domain/obs.js';
import { recordInformed, recordReviewed } from './domain/escalation.js';
import { recordRisk } from './domain/risk.js';
import { setEdd, setMedicallyFit, setChecklistItem } from './domain/discharge-plan.js';
import { RISK_TOOLS, DISCHARGE_CHECKLIST } from './data/ward.js';
import { saveAssessment, recordInduction, addEntry, endAnaesthetic, addAnaestheticAddendum } from './domain/anaesthesia.js';
import {
  ASA_GRADES, MALLAMPATI, MOUTH_OPENING, NECK_MOVEMENT, DENTITION, AIRWAY_PLANS, AIRWAY_DEVICES, LARYNGOSCOPY_GRADES,
  REGIONAL_TYPES, REGIONAL_SITES, NEEDLE_TYPES, REGIONAL_SIDES, DRUGS, FLUIDS, VENT_MODES, END_AIRWAY, END_STATE, RECOVERY_INSTRUCTIONS,
} from './data/anaesthesia.js';
import {
  PROCEDURES, CONSENT_TYPES, EMERGENCY_REASONS, WITHDRAW_REASONS, ABANDON_REASONS, TIMEOUT_CHECKLIST,
} from './data/procedures.js';
import { signConsent, withdrawConsent, squiggle } from './domain/consent.js';
import {
  planProcedure, linkConsent, tickTimeout, recordDone, abandonProcedure, recordEmergencyConsent,
} from './domain/procedures.js';
import { STARTING_PRICES } from './data/prices.js';
import { SUPPLIES, STORES } from './data/supplies.js';
import { equipmentItems } from './data/equipment.js';
import { logSupply, reverseSupplyUse } from './domain/supplies.js';
import { assignEquipment } from './domain/equipment.js';
import { INSURERS } from './data/insurers.js';
import { setInsurance, requestPreapproval, answerPreapproval } from './domain/insurance.js';
import { addManualLine, voidLine } from './domain/adjustments.js';
import { issueInvoice } from './domain/invoices.js';
import { owed, recordPayment } from './domain/payments.js';

const H = 3_600_000;
const MIN = 60_000;
const DAY = 24 * H;
const staff = id => STAFF.find(s => s.id === id);
const [DOC, NURSE, PHARM, LAB, RAD, ADMIN] = ['doc-1', 'nur-1', 'pha-1', 'lab-1', 'rad-1', 'adm-1'].map(staff);
const CONSULTANT = Object.fromEntries(STAFF.filter(s => s.specialty).map(s => [s.specialty, s]));
const [SURGEON, SURGEON_2, ANAES, THEATRE_NURSE, PATHOLOGIST] = ['sur-1', 'sur-2', 'ana-1', 'thn-1', 'pat-1'].map(staff);
const FINANCE = staff('fin-1');
const ENDS_ON_MOVE = ['sepsis', 'chest_pain', 'stroke', 'intubated'];
const FOLLOW_UP = 'Medical clinic review in 2 weeks; repeat chemistry and chest X-ray in 6 weeks.';

// Order specs. m = minutes after admission (or ago = minutes before now); o = extra fields.
const lab = (m, panel, v, o) => ({ t: 'lab', m, panel, v, ...o });
const img = (m, study, ind, rep, o) => ({ t: 'img', m, study, ind, rep, ...o });
const con = (m, sp, q, rep, o) => ({ t: 'con', m, sp, q, rep, ...o });
// o: f 'verify' | 'reject' | 'pending'; rates [[hours before now, mL/h]] for a continuous infusion (`inf`); n doses; ev hours between doses; held (note for the 2nd dose); why (reject reason)
const med = (m, drug, dose, route, freq, ind, o) => ({ t: 'med', m, drug, dose, route, freq, ind, ...o });
const inf = (m, drug, dose, ind, start, rates) => med(m, drug, dose, 'IV', 'continuous', ind, { continuous: true, start, rates });

// stays: 'unit bed' then 'unit bed hoursAfterPreviousMove'. h = hours after the timeline start, ago = minutes before now.
// v = [hr, sbp, dbp, rr, spo2, temp, gcs, pain, uo]; o2 = vitals are taken on oxygen.
// ev = [eventType, minutes after admission, ER tick plan [[item position in the bundle, minutes after event]], device site].
// later = [[minutes before now, text]]: further doctor's progress notes.
// er = the visit of a patient admitted through the ER: arrival mode, complaint, CTAS level, suspected infection,
// seen (minutes after arrival) and decision [kind, minutes after arrival].
// longStay: days before now that the patient was admitted; the rest of their charting is as for anyone else.
// Current ICU patients also have: icu = { rass, urine (mL/h), intake [[category, mL/h]], drain (mL every 4 h),
// vent [[hours before now (null = start of the chart), mode, fio2, peep, vt, rate, ps]] }.
const ROWS = [
  { name: 'Rosalind Heskett', sex: 'F', age: 71, ago: 300, stays: ['er ER1'], dx: 'Sepsis, ischaemic small bowel, after emergency laparotomy', pr: ['Type 2 diabetes', 'Recurrent UTI'], al: [],
    er: { mode: 'Ambulance', complaint: 'Fever', level: 2, infection: true, seen: 12, decision: ['icu', 210] },
    v: [118, 86, 50, 24, 93, 38.9, 14, 3, null], o2: true,
    adm: 'Fever, rigors and confusion for 2 days. Hypotensive on arrival. Sepsis suspected, urinary source likely. Cultures, fluids and antibiotics started.',
    prog: 'Abdomen now rigid and lactate rising. CT shows ischaemic small bowel. For emergency laparotomy; too confused to consent.',
    later: [[80, 'Back from theatre after small bowel resection. Remains confused, awaiting ICU bed.']], nn: 'Cannulated x2, cultures sent. Catheter specimen of urine obtained. Family informed.',
    ev: [['sepsis', 10, [[0, 15], [1, 30], [2, 50], [3, 75]]]],
    ord: [lab(8, 'LACTATE', { lac: 4.1 }, { u: 'stat' }), lab(8, 'CBC', { hb: 11.2, wbc: 18.2, plt: 210 }), lab(8, 'BMP', { na: 133, k: 4.6, cr: 148, urea: 11.2, glu: 12.4 }),
      med(30, 'Ceftriaxone', '2 g', 'IV', 'daily', 'Sepsis', { n: 1, ev: 24 }),
      con(0, 'Infectious Diseases', 'Antibiotic choice in sepsis with diabetes?', null, { ago: 60, u: 'urgent' })] },
  { name: 'Dmitri Valcourt', sex: 'M', age: 59, ago: 150, stays: ['er ER2'], dx: 'Chest pain, rule out acute coronary syndrome', pr: ['Hypertension', 'Smoker'], al: [],
    er: { mode: 'Ambulance', complaint: 'Chest pain', level: 2, seen: 8 },
    v: [96, 150, 92, 18, 96, 36.8, 15, 7, null],
    adm: 'Central chest pressure radiating to the left arm for 1 hour. ECG shows lateral ST depression. Chest pain pathway started.',
    prog: 'Pain eased after aspirin. Troponin elevated, cardiology advice requested.', nn: 'ECG done within 10 minutes. Pain score 7 reducing to 3. Remains on monitor.',
    ev: [['chest_pain', 5, [[0, 3], [1, 8]]]],
    ord: [lab(6, 'TROPONIN', { trop: 48 }, { u: 'stat' }), img(10, 'Chest X-ray', 'Chest pain', 'No consolidation. Heart size at the upper limit of normal.', { u: 'urgent' }),
      med(8, 'Aspirin', '300 mg', 'PO', 'once', 'ACS', { n: 1 }), med(0, 'Atorvastatin', '80 mg', 'PO', 'nightly', 'ACS', { f: 'pending', ago: 20 }),
      con(0, 'Cardiology', 'Troponin rise with ST depression: timing of angiography?', null, { ago: 40, u: 'urgent' })] },
  { name: 'Ines Marlowe', sex: 'F', age: 25, ago: 70, stays: ['er ER3'], dx: 'Acute severe asthma', pr: ['Asthma'], al: ['Latex'],
    er: { mode: 'Walk-in', complaint: 'Shortness of breath', level: 2, seen: 6 },
    v: [112, 128, 78, 26, 92, 37.2, 15, 2, null], o2: true,
    adm: 'Wheeze and breathlessness for 6 hours, unable to finish sentences. Known asthma. Nebulisers started.',
    prog: 'Peak flow improving after nebulisers. Gas results reviewed.', nn: 'Nebulised salbutamol given. Speaking in short sentences. Peak flow recorded.',
    ord: [lab(10, 'ABG', { ph: 7.36, pco2: 5.5, po2: 9.5, hco3: 24 }, { u: 'urgent' }), med(10, 'Salbutamol', '5 mg', 'neb', 'q1h', 'Asthma', { n: 1 }),
      img(0, 'Chest X-ray', 'Severe asthma, exclude pneumothorax', null, { ago: 20, u: 'urgent' })] },
  { name: 'Hollis Brandt', sex: 'M', age: 72, h: 26, stays: ['er ER5', 'ward W1 2'], dx: 'Acute decompensated heart failure', pr: ['Heart failure', 'Hypertension', 'Type 2 diabetes'], al: [],
    er: { mode: 'Referral', complaint: 'Shortness of breath', level: 3, seen: 25, decision: ['ward', 70] },
    v: [88, 128, 76, 20, 95, 36.9, 15, 2, 45],
    adm: 'Three days of worsening breathlessness and leg swelling. Crackles to the mid zones. Admitted via ER for diuresis.',
    prog: 'Net negative 1.5 L overnight. Weight down 2 kg. Continue IV furosemide.', nn: 'Urinary catheter in situ for strict fluid balance. Sat out of bed with help.',
    ev: [['urinary_catheter', 300]],
    ord: [lab(30, 'BMP', { na: 136, k: 4.1, cr: 118, urea: 9.4, glu: 8.2 }), lab(30, 'CBC', { hb: 12.5, wbc: 8.8, plt: 240 }),
      img(60, 'Chest X-ray', 'Heart failure', 'Cardiomegaly with upper lobe diversion and small bilateral effusions.'),
      con(90, 'Cardiology', 'Optimisation of heart failure therapy?', 'Agree with IV diuresis. Start low-dose ACE inhibitor once creatinine is stable. Echocardiogram before discharge.'),
      med(120, 'Furosemide', '40 mg', 'IV', 'q12h', 'Heart failure', { n: 6, ev: 12, held: 'Systolic BP 88, discussed with doctor' }),
      med(120, 'Enoxaparin', '40 mg', 'SC', 'daily', 'VTE prophylaxis', { f: 'reject', why: 'Duplicate: prophylactic anticoagulant already on the chart' })] },
  { name: 'Perdita Wexcombe', sex: 'F', age: 85, h: 50, stays: ['ward W2'], dx: 'Community-acquired pneumonia', pr: ['COPD', 'Atrial fibrillation'], al: [],
    v: [92, 118, 70, 18, 96, 37.8, 15, 2, null],
    adm: 'Productive cough, fever and breathlessness for 4 days. Right basal crackles. Started on IV antibiotics.',
    prog: 'Still febrile but oxygen requirement stable. Continue antibiotics, review CRP tomorrow.', nn: 'Chest physiotherapy done. Poor oral intake, encouraged fluids.',
    ord: [lab(20, 'CBC', { hb: 11.8, wbc: 15.4, plt: 280 }), lab(20, 'CRP', { crp: 142 }), img(30, 'Chest X-ray', 'Pneumonia', 'Right lower zone consolidation.'),
      med(40, 'Co-amoxiclav', '1.2 g', 'IV', 'q8h', 'Pneumonia', { n: 8, ev: 8 })] },
  { name: 'Juniper Cask', sex: 'F', age: 45, h: 60, stays: ['ward W3'], dx: 'Cellulitis of the left leg', pr: ['Obesity'], al: ['Latex'],
    v: [88, 122, 74, 16, 98, 37.8, 15, 4, null],
    adm: 'Painful red swelling of the left calf for 3 days with fever. Doppler requested to exclude DVT.',
    prog: 'Erythema margin marked and not advancing. Doppler negative. Continue flucloxacillin.', nn: 'Leg elevated, marking redrawn. Pain controlled with paracetamol.',
    ord: [lab(20, 'CBC', { hb: 13.1, wbc: 12.6, plt: 320 }), lab(20, 'CRP', { crp: 64 }), img(30, 'Doppler lower limbs', 'Exclude DVT', 'No deep vein thrombosis in the left leg. Subcutaneous oedema in the calf.'),
      med(40, 'Flucloxacillin', '1 g', 'IV', 'q6h', 'Cellulitis', { n: 8, ev: 6 }), med(40, 'Paracetamol', '1 g', 'PO', 'q6h', 'Pain', { n: 6, ev: 6, held: 'Patient asleep, deferred' }),
      lab(0, 'BMP', null, { ago: 25 })] },
  { name: 'Alaric Dunmore', sex: 'M', age: 63, h: 72, stays: ['ward W4'], dx: 'Acute kidney injury on chronic kidney disease', pr: ['Chronic kidney disease', 'Hypertension'], al: [],
    v: [82, 150, 92, 18, 96, 36.7, 15, 1, 25],
    adm: 'Reduced urine output and vomiting for 3 days. Creatinine 310. Fluids started, nephrotoxic drugs held.',
    prog: 'Urine output improving. Creatinine trending down. Nephrology advice followed.', nn: 'Strict input/output chart started. Oral fluids tolerated.',
    ord: [lab(20, 'BMP', { na: 138, k: 5.4, cr: 310, urea: 22.1, glu: 6.2 }, { u: 'urgent' }), img(40, 'Ultrasound abdomen', 'AKI', 'Normal sized kidneys, no hydronephrosis.'),
      con(60, 'Nephrology', 'AKI on CKD, cause and fluid plan?', 'Likely prerenal. Gentle IV fluids, stop ACE inhibitor, repeat chemistry in 12 hours.'),
      med(60, 'Sodium chloride 0.9%', '1 L', 'IV', 'q12h', 'AKI', { n: 3, ev: 12 })] },
  { name: 'Agnes Thornbury', sex: 'F', age: 88, h: 40, longStay: 52, stays: ['ward W5'], dx: 'Fall with fractured neck of femur, repaired', pr: ['Osteoporosis', 'Mild dementia'], al: [],
    v: [92, 118, 70, 18, 96, 36.8, 15, 3, null],
    adm: 'Fall at home with a fractured neck of femur. Surgically repaired, admitted to the ward for recovery.',
    prog: 'Wound clean. Slow to mobilise, physiotherapy continuing.', nn: 'Needs two staff to transfer. Pressure areas checked and repositioned.',
    ord: [lab(20, 'CBC', { hb: 10.4, wbc: 9.6, plt: 260 }), med(40, 'Paracetamol', '1 g', 'PO', 'q6h', 'Pain', { n: 6, ev: 6 })] },
  { name: 'Cedric Holloway', sex: 'M', age: 66, h: 66, stays: ['ward W6'], dx: 'Infective exacerbation of COPD', pr: ['COPD', 'Ex-smoker'], al: [],
    v: [88, 126, 78, 18, 96, 36.9, 15, 0, null],
    adm: 'Increased breathlessness and purulent sputum for 3 days. Nebulisers, steroids and antibiotics started.',
    prog: 'Wheeze settling after an episode of tachycardia. Continue treatment.', nn: 'Using inhalers with a spacer. Sputum sample sent.',
    ord: [lab(20, 'CBC', { hb: 14.2, wbc: 11.9, plt: 250 }), med(40, 'Prednisolone', '30 mg', 'PO', 'daily', 'COPD', { n: 2, ev: 24 })] },
  { name: 'Nadia Fenton', sex: 'F', age: 37, h: 84, stays: ['ward W7'], dx: 'Acute appendicitis', pr: [], al: [],
    v: [82, 118, 74, 16, 98, 36.7, 15, 6, null],
    adm: 'Right iliac fossa pain for 1 day. Acute appendicitis, listed for laparoscopic appendicectomy.',
    prog: 'Nil by mouth, fluids running. Awaiting theatre.', nn: 'Kept nil by mouth. Theatre preparation explained.',
    later: [[200, 'After appendicectomy: eating and drinking, wounds clean. Home today.']],
    ord: [lab(20, 'CBC', { hb: 13.0, wbc: 10.2, plt: 300 })] },
  { name: 'Bertram Oakes', sex: 'M', age: 74, h: 50, stays: ['ward W8'], dx: 'Urinary tract infection with confusion, resolved', pr: ['Benign prostatic hyperplasia'], al: [],
    v: [92, 124, 72, 18, 96, 36.8, 15, 0, null],
    adm: 'New confusion and urinary symptoms. Treated for urinary tract infection.',
    prog: 'Back to baseline, completing oral antibiotics. Aiming for home today.', nn: 'Oriented and mobile with a stick. Family to confirm transport.',
    ord: [lab(20, 'BMP', { na: 134, k: 4.3, cr: 104, urea: 7.8, glu: 6.0 }), med(40, 'Nitrofurantoin', '100 mg', 'PO', 'q12h', 'UTI', { n: 4, ev: 12 })] },
  { name: 'Orin Vexley', sex: 'M', age: 67, h: 30, stays: ['er ER4', 'icu ICU1 3'], dx: 'Septic shock, pneumonia', pr: ['COPD', 'Ex-smoker'], al: [],
    er: { mode: 'Ambulance', complaint: 'Shortness of breath', level: 1, infection: true, seen: 1, decision: ['icu', 150] },
    v: [126, 82, 48, 28, 90, 39.1, 8, 0, 18], o2: true,
    adm: 'Severe pneumonia with septic shock. Intubated for respiratory failure, central line and noradrenaline started. Transferred from ER.',
    prog: 'Remains on noradrenaline, lactate improving. Lung protective ventilation. Meropenem continued.', nn: 'Sedation score checked. Oral care and eye care done. Pressure areas intact.',
    ev: [['intubated', 200, [], 'Oral'], ['central_line', 210, [], 'R IJ'], ['arterial_line', 215, [], 'R radial'], ['urinary_catheter', 190, [], 'Urethral'], ['feeding_tube', 220, [], 'NG']],
    icu: { rass: -3, urine: 30, intake: [['IV fluids', 100], ['Enteral feed', 20]],
      vent: [[null, 'AC/VC', 70, 12, 420, 24, null], [11, 'AC/VC', 55, 10, 420, 22, null], [3, 'SIMV', 45, 8, 450, 18, 10]] },
    ord: [lab(10, 'LACTATE', { lac: 5.8 }, { u: 'stat' }), lab(40, 'ABG', { ph: 7.28, pco2: 7.1, po2: 8.4, hco3: 21 }), lab(40, 'CRP', { crp: 260 }), lab(40, 'CBC', { hb: 10.9, wbc: 21.4, plt: 120 }),
      img(240, 'CT chest', 'Pneumonia, ARDS', 'Dense bilateral consolidation with air bronchograms. No pneumothorax.'),
      inf(200, 'Noradrenaline', '8 mg in 50 mL', 'Septic shock', 5, [[18, 8], [12, 12], [7, 9], [2, 8]]), med(200, 'Meropenem', '1 g', 'IV', 'q8h', 'Septic shock', { n: 8, ev: 8 })] },
  { name: 'Maribel Tashe', sex: 'F', age: 58, h: 44, stays: ['icu ICU2'], dx: 'Severe sepsis, intra-abdominal source', pr: ['Diverticular disease'], al: ['Penicillin'],
    v: [110, 96, 58, 22, 95, 38.3, 14, 4, 28], o2: true,
    adm: 'Perforated sigmoid diverticulitis with severe sepsis, penicillin allergy documented. Central line planned. Surgical plan agreed.',
    prog: 'Lactate falling. Infectious Diseases reviewed antibiotic choice given allergy. Hydrocortisone continued.', nn: 'Abdomen soft, drain output recorded. Prepared for central line insertion.',
    // The central line is started by the seeded procedure record.
    ev: [['urinary_catheter', 35, [], 'Urethral']],
    icu: { rass: 0, urine: 90, intake: [['IV fluids', 60]], drain: 40 },
    ord: [lab(10, 'LACTATE', { lac: 3.2 }, { u: 'stat' }), lab(10, 'BMP', { na: 137, k: 3.9, cr: 132, urea: 10.1, glu: 9.1 }), lab(10, 'CBC', { hb: 10.5, wbc: 19.8, plt: 190 }),
      img(40, 'CT abdomen/pelvis', 'Peritonitis', 'Sigmoid diverticulitis with a contained perforation and localised collection.', { u: 'stat' }),
      con(60, 'Infectious Diseases', 'Penicillin allergy: antibiotic options for intra-abdominal sepsis?', 'Avoid penicillins. Use meropenem with metronidazole and review cultures at 48 hours.'),
      med(60, 'Hydrocortisone', '50 mg', 'IV', 'q6h', 'Vasopressor-dependent shock', { n: 8, ev: 6 }),
      med(0, 'Piperacillin-tazobactam', '4.5 g', 'IV', 'q8h', 'Intra-abdominal sepsis', { f: 'pending', ago: 40, u: 'urgent' })] },
  { name: 'Tobias Ancrum', sex: 'M', age: 79, h: 60, stays: ['icu ICU3'], dx: 'Acute respiratory distress syndrome after surgery', pr: ['Hypertension', 'Hip replacement'], al: [],
    v: [98, 104, 62, 22, 91, 37.9, 9, 0, 35], o2: true,
    adm: 'Post-operative ARDS after bowel resection. Intubated and ventilated, central line in place.',
    prog: 'Prone positioning tolerated. Oxygenation improved. Plan to reduce sedation tomorrow.', nn: 'Turned two-hourly, cuff pressure checked. Sedation holiday not yet possible.',
    ev: [['intubated', 20, [], 'Oral'], ['central_line', 40, [], 'L subclavian'], ['arterial_line', 45, [], 'L radial'], ['feeding_tube', 120, [], 'NG']],
    icu: { rass: -4, urine: 140, intake: [['Enteral feed', 40], ['IV fluids', 20]],
      vent: [[null, 'AC/PC', 80, 14, 380, 26, null], [14, 'AC/PC', 60, 12, 400, 24, null], [5, 'AC/VC', 45, 10, 400, 20, null]] },
    ord: [lab(10, 'ABG', { ph: 7.31, pco2: 6.8, po2: 7.9, hco3: 24 }, { u: 'urgent' }), lab(10, 'CBC', { hb: 9.8, wbc: 13.5, plt: 180 }), img(30, 'Chest X-ray', 'ARDS', 'Bilateral diffuse infiltrates. Endotracheal tube and central line in good position.'),
      inf(40, 'Fentanyl', '500 mcg in 50 mL', 'Sedation', 5, [[9, 4]]), med(40, 'Pantoprazole', '40 mg', 'IV', 'daily', 'Stress ulcer prophylaxis', { n: 3, ev: 24 }),
      img(0, 'Echocardiogram', 'ARDS, assess right heart', null, { ago: 90 })] },
  { name: 'Lysandra Pell', sex: 'F', age: 34, h: 70, stays: ['icu ICU4'], dx: 'Diabetic ketoacidosis', pr: ['Type 1 diabetes'], al: [],
    v: [112, 100, 62, 26, 98, 37.0, 15, 3, 40],
    icu: { rass: 0, urine: 130, intake: [['IV fluids', 220]] },
    adm: 'Vomiting and abdominal pain for 2 days, missed insulin. Glucose 28, pH 7.12. Insulin infusion started.',
    prog: 'Ketones falling, pH 7.28. Continue insulin infusion and potassium replacement.', nn: 'Hourly glucose and ketones. Fluid balance chart running.',
    ord: [lab(10, 'BMP', { na: 131, k: 5.6, cr: 98, urea: 8.9, glu: 28.4 }, { u: 'stat' }), lab(10, 'ABG', { ph: 7.12, pco2: 3.1, po2: 12.5, hco3: 9 }, { u: 'stat' }),
      inf(20, 'Insulin', '50 units in 50 mL', 'DKA', 6, [[15, 5], [6, 3]]), med(20, 'Potassium chloride', '20 mmol', 'IV', 'q6h', 'DKA', { n: 3, ev: 6 })] },
  { name: 'Wendell Fairbank', sex: 'M', age: 56, h: 0, out: 68, stays: ['er ER4', 'icu ICU2 4', 'ward W4 32'], dx: 'Community-acquired pneumonia with sepsis', pr: ['Hypertension'], al: [],
    er: { mode: 'Ambulance', complaint: 'Fever', level: 2, infection: true, seen: 10, decision: ['icu', 200] },
    v: [96, 118, 70, 18, 96, 37.2, 15, 1, 55],
    adm: 'Fever, productive cough and hypotension. Sepsis pathway started in ER, transferred to ICU for vasopressor support.',
    prog: 'Off vasopressors, afebrile. Moved to the ward. Completing oral antibiotics before discharge.', nn: 'Mobilising independently. Observations stable. Discharge teaching completed.',
    ev: [['sepsis', 10, [[0, 15], [1, 25], [2, 40], [3, 50], [4, 58]]], ['central_line', 260]],
    ord: [lab(8, 'LACTATE', { lac: 3.6 }, { u: 'stat' }), lab(8, 'CBC', { hb: 13.4, wbc: 17.9, plt: 230 }), lab(60, 'CRP', { crp: 188 }), img(30, 'Chest X-ray', 'Pneumonia', 'Left lower lobe consolidation.'),
      con(120, 'Infectious Diseases', 'Duration of antibiotics?', 'Seven days total. Switch to oral amoxicillin once afebrile for 48 hours.'),
      med(30, 'Ceftriaxone', '2 g', 'IV', 'daily', 'Pneumonia', { n: 4, ev: 24 })] },
];

// Ward care of the current ward patients; every time is in minutes before now.
// obs [[ago, vitals]]: the latest sets, in place of the regular ones from the first of them on.
// risk: the chosen option of each item, in the order of data/ward.js, fitting the patient; assessed 5 h ago
// unless riskAgo says otherwise. In that order:
//   morse: history, secondary diagnosis, aid, IV, gait, mental status
//   braden: sensory, moisture, activity, mobility, nutrition, friction
//   padua: cancer, previous VTE, reduced mobility, thrombophilia, trauma or surgery, age ≥70,
//          heart or respiratory failure, MI or stroke, infection, obesity, hormones
//   must: BMI, weight loss, acutely ill
// escalation: { informed, reviewed: [ago, outcome] }. override: [ago, interval, duration, reason].
// plan: edd [set, days from today], fit, ticked (how much of the checklist: 'all' or 'half').
const WARD = {
  'Hollis Brandt': {
    risk: { morse: [0, 1, 0, 1, 1, 0], braden: [3, 2, 1, 2, 2, 1], padua: [0, 0, 1, 0, 0, 1, 1], must: [0, 0, 0] },
    riskAgo: { braden: 30 * 60 }, plan: { edd: [48 * 60, -1] } },
  'Perdita Wexcombe': { obs: [[40, [104, 112, 68, 22, 94, 38.4, 15, 2, null]]], escalation: { informed: 25 },
    risk: { morse: [0, 1, 0, 1, 1, 0], braden: [3, 2, 1, 2, 1, 1], padua: [0, 0, 1, 0, 0, 1, 1, 0, 1], must: [0, 1, 0] } },
  'Juniper Cask': {
    risk: { morse: [0, 1, 0, 1, 0, 0], braden: [3, 3, 2, 3, 2, 2], padua: [0, 0, 0, 0, 0, 0, 0, 0, 1, 1], must: [0, 0, 0] } },
  'Alaric Dunmore': { obs: [[50, [82, 150, 92, 18, 96, 36.7, 15, 1, 40]]], override: [170, 120, 1440, 'Clinical concern'],
    risk: { morse: [0, 1, 0, 1, 0, 0], braden: [3, 3, 2, 3, 1, 2], padua: [], must: [0, 0, 0] } },
  'Agnes Thornbury': { obs: [[330, [92, 118, 70, 18, 96, 36.8, 15, 3, null]]],
    risk: { morse: [1, 1, 0, 0, 2, 1], braden: [2, 1, 1, 1, 1, 0], padua: [0, 0, 1, 0, 1, 1], must: [0, 1, 0] },
    plan: { edd: [200, 5] } },
  'Cedric Holloway': { obs: [[300, [115, 122, 76, 22, 95, 37.0, 15, 0, null]], [180, [94, 124, 76, 21, 96, 36.9, 15, 0, null]]],
    escalation: { informed: 285, reviewed: [250, 'Continue current plan'] },
    risk: { morse: [0, 1, 0, 0, 0, 0], braden: [3, 3, 2, 3, 2, 2], padua: [0, 0, 0, 0, 0, 0, 0, 0, 1], must: [0, 0, 0] },
    plan: { edd: [200, 1] } },
  'Nadia Fenton': {
    // In pain until the appendix is out.
    obs: [[540, [88, 116, 72, 16, 98, 37.4, 15, 6, null]], [380, [86, 116, 72, 16, 98, 36.9, 15, 3, null]],
      [200, [80, 118, 74, 16, 98, 36.7, 15, 1, null]]],
    risk: { morse: [0, 0, 0, 0, 0, 0], braden: [3, 3, 3, 3, 2, 2], padua: [0, 0, 0, 0, 1, 0, 0, 0, 1], must: [0, 0, 0] },
    plan: { edd: [200, 0], fit: true, ticked: 'all' } },
  'Bertram Oakes': { obs: [[300, [92, 124, 72, 18, 96, 36.8, 15, 0, null]]],
    risk: { morse: [0, 1, 1, 0, 1, 0], braden: [3, 2, 2, 2, 2, 1], padua: [0, 0, 0, 0, 0, 1, 0, 0, 1], must: [0, 0, 0] },
    plan: { edd: [200, 0], ticked: 'half' } },
};

// Sample procedures and consents, by patient name (the unidentified arrival under 'unidentified'). Times are
// minutes after admission (`m: true`), else minutes before now. Signatures are generated squiggles.
// consent: who signs ({ type } and, for a decision-maker, their name and relationship); at = when.
// plan: the record; timeout = all items ticked; done = [start, end, recorded]; abandon: [when, reason].
const SEED_PROCEDURES = {
  'Maribel Tashe': [{ id: 'cvc', m: true, plan: [20, 'Urgent', 'Right', 'R IJ', 'Vasopressor support and antibiotics'],
    consent: { at: 24 }, timeout: 28, done: [32, 42, 45] }],
  'Perdita Wexcombe': [{ id: 'chest_drain', plan: [170, 'Urgent', 'Right', null, 'Parapneumonic effusion'],
    consent: { at: 160 }, timeout: 100, done: [95, 75, 70], complications: ['Pneumothorax'], specimens: 'Pleural fluid: culture and cytology' }],
  'Rosalind Heskett': [{ id: 'lumbar_puncture', plan: [55, 'Urgent', null, null, 'Confusion persisting after laparotomy: exclude meningitis'] }],
  'Hollis Brandt': [{ id: 'thoracentesis', plan: [200, 'Elective', 'Right', null, 'Persistent pleural effusion'], consent: { at: 190 } }],
  'Alaric Dunmore': [{ id: 'urinary_catheter', plan: [400, 'Elective', null, null, 'Strict urine output'],
    abandon: [380, ABANDON_REASONS[0]] }],
  'Cedric Holloway': [{ id: 'thoracentesis', consent: { at: 500, side: 'Left', withdraw: [450, WITHDRAW_REASONS[0]] } }],
  'Agnes Thornbury': [{ id: 'transfusion', m: true,
    consent: { at: 120, type: CONSENT_TYPES[2], decisionMaker: { name: 'Rowan Thornbury', relationship: 'Daughter' } } }],
  unidentified: [{ id: 'intubation', plan: [21, 'Emergency', null, 'Oral', 'Unable to protect airway'],
    emergency: { at: 13, reason: EMERGENCY_REASONS[1], secondDoctorId: 'doc-2' }, timeout: 12, done: [19, 16, 10] }],
};

// Theatre cases, by patient name, booked in this order (which is the list order, an Emergency going to the top).
// Today's times are minutes before now, so at night some of today's steps fall on the evening before; with
// `yesterday` they are minutes after 09:00 yesterday. day: the list's date in days from today. list: index of
// the theatre. consents: [slot, at]. preop = when the checklist is done. signIn, timeOut, signOut = WHO phases.
// items: supplies logged on the case, [minutes before now, item, quantity].
// note.times = into theatre, anaesthesia start, knife to skin, closure, out of theatre. recovery: aldrete =
// [when, points of each item], discharge = [when, destination].
// anaesthetic: the anaesthesia record. assessed, induced, ended, addendum = when; vitals are charted every 5 minutes
// from induction until `ended`, or until now while it is open, or only at `vitalsAt` where given. vitals: hr, sbp,
// dbp at induction; asa; weight; height. plan, device, inPlace, endAirway, endState: where not the usual tube.
// specimens: each logged and confirmed as labelled at `at` (frozen = a frozen section), received = [when, problem].
// histology: the report on them, with `at` when it is written and `reviewed` when the surgeon reviews it.
const SEED_CASES = [
  { name: 'Nadia Fenton', op: 'lap_appendix', book: 600, list: 0, urgency: 'Urgent', indication: 'Acute appendicitis',
    consents: [['surgical', 590], ['anaesthesia', 580]], preop: 550, signIn: 520, timeOut: 505, signOut: 445,
    items: [[500, 'drape_pack', 1], [498, 'gown', 3], [450, 'suture_absorbable', 2]],
    specimens: [{ at: 470, site: 'Appendix', description: 'Appendix', received: [430] }],
    histology: { at: 250, reviewed: 230, macro: 'Appendix 7 cm with a dull, congested serosa.', micro: 'Transmural acute inflammation. No tumour.',
      diagnosis: 'Acute appendicitis' },
    note: { at: 435, times: [525, 515, 500, 455, 440], findings: 'Inflamed appendix, not perforated', bloodLoss: 20 },
    recovery: { arrive: 438, aldrete: [400, [2, 2, 2, 2, 2]], discharge: [390, 'unit'] },
    anaesthetic: {
      assessed: 560, induced: 515, ended: 445, addendum: 400, asa: 2, weight: 64, height: 166, vitals: [88, 122, 76],
      entries: [
        [515, 'drug', { drug: 'Fentanyl', dose: 100 }], [515, 'drug', { drug: 'Propofol', dose: 180 }],
        [515, 'drug', { drug: 'Rocuronium', dose: 50 }],
        [514, 'vent', { mode: 'Volume control', fio2: 40, vt: 450, rate: 12, peep: 5 }],
        [512, 'drug', { drug: 'Cefazolin', dose: 2 }], [510, 'fluid', { fluid: 'Hartmann\'s', volume: 1000 }],
        [455, 'drug', { drug: 'Ondansetron', dose: 4 }], [452, 'losses', { bloodLoss: 20, urine: 150 }],
        [449, 'drug', { drug: 'Sugammadex', dose: 200 }],
      ],
    } },
  { name: 'Tobias Ancrum', op: 'tracheostomy', book: 540, list: 0, urgency: 'Elective', indication: 'Prolonged ventilation',
    decisionMaker: { name: 'Marta Ancrum', relationship: 'Wife' },
    consents: [['surgical', 530], ['anaesthesia', 525]], preop: 100 },
  { name: 'Bertram Oakes', op: 'hernia', side: 'Right', book: 500, list: 1, urgency: 'Elective', indication: 'Symptomatic right inguinal hernia',
    anaesthesia: 'Spinal', consents: [['surgical', 490], ['anaesthesia', 485]], preop: 300, signIn: 200, timeOut: 190, signOut: 65,
    specimens: [{ at: 80, site: 'Hernia sac', description: 'Hernia sac', received: [40, 'Leaking'] }],
    note: { at: 50, times: [205, 198, 185, 70, 62], findings: 'Indirect hernia, mesh repair', implants: 'Polypropylene mesh', bloodLoss: 30 },
    recovery: { arrive: 45, aldrete: [30, [2, 2, 2, 1, 1]] },
    anaesthetic: {
      assessed: 250, induced: 198, ended: 62, vitalsAt: [198, 150, 100, 65], asa: 2, weight: 82, height: 178,
      vitals: [72, 134, 80], plan: 'Not applicable', device: 'None', endAirway: 'Not applicable',
      entries: [[198, 'drug', { drug: 'Bupivacaine 0.5%', dose: 2.6 }]],
    } },
  { name: 'Maribel Tashe', op: 'laparotomy', book: 480, list: 1, urgency: 'Urgent', indication: 'Perforated sigmoid diverticulitis',
    consents: [['surgical', 470], ['anaesthesia', 465], ['blood', 460]], preop: 150, signIn: 80, timeOut: 70,
    specimens: [{ at: 12, site: 'Lymph node', description: 'Mesenteric lymph node', container: 'Fresh', frozen: true }],
    anaesthetic: {
      assessed: 100, induced: 75, asa: 3, weight: 70, height: 162, vitals: [112, 104, 62],
      entries: [
        [75, 'drug', { drug: 'Fentanyl', dose: 100 }], [75, 'drug', { drug: 'Propofol', dose: 120 }],
        [75, 'drug', { drug: 'Rocuronium', dose: 70 }],
        [74, 'vent', { mode: 'Volume control', fio2: 50, vt: 430, rate: 16, peep: 8 }],
        [72, 'fluid', { fluid: 'Hartmann\'s', volume: 1000 }],
      ],
    } },
  { name: 'Alaric Dunmore', op: 'debridement', side: 'Left', book: 460, list: 1, urgency: 'Elective', indication: 'Necrotic heel ulcer',
    consents: [['surgical', 450]] },
  { name: 'Hollis Brandt', op: 'knee_scope', side: 'Left', book: 440, list: 1, urgency: 'Elective', indication: 'Locked left knee',
    anaesthesia: 'Regional block', cancel: [120, CANCEL_REASONS.indexOf('Theatre time ran out')] },
  { name: 'Rosalind Heskett', op: 'laparotomy', book: 270, list: 0, urgency: 'Emergency', indication: 'Peritonitis with septic shock',
    emergency: 265, skip: 260, signIn: 250, timeOut: 235, signOut: 145,
    items: [[240, 'drape_pack', 1], [230, 'urinary_catheter', 1], [155, 'suture_non_absorbable', 3]],
    specimens: [{ at: 180, site: 'Bowel', description: 'Segment of small bowel', received: [120] }],
    histology: { at: 40, urgent: true, macro: 'Dusky small bowel, 40 cm, with a 2 cm nodule in the wall.',
      micro: 'Transmural ischaemic necrosis. The nodule is a neuroendocrine tumour reaching one margin.',
      diagnosis: 'Ischaemic small bowel with an unexpected neuroendocrine tumour' },
    note: { at: 135, times: [255, 248, 232, 150, 142], findings: 'Ischaemic small bowel, resected', bloodLoss: 400,
      covered: 'Bowel resection' },
    recovery: { arrive: 140, aldrete: [100, [2, 2, 1, 2, 2]], discharge: [90, 'icu'] },
    anaesthetic: {
      assessed: 252, induced: 248, ended: 142, vitalsAt: [248, 215, 180, 145], asa: 4, weight: 68, height: 160,
      vitals: [124, 88, 50], endAirway: 'Remains intubated', endState: 'Intubated and ventilated', entries: [],
    } },
  { name: 'Perdita Wexcombe', op: 'lap_chole', yesterday: true, book: 0, list: 0, day: -1, urgency: 'Urgent', indication: 'Acute cholecystitis',
    surgeon: SURGEON_2.id, consents: [['surgical', 10], ['anaesthesia', 20]], preop: 60, signIn: 90, timeOut: 105, signOut: 192,
    specimens: [{ at: 180, site: 'Gallbladder', description: 'Gallbladder with stones', received: [260] }],
    note: { at: 210, times: [80, 85, 110, 185, 195], findings: 'Inflamed gallbladder. Incidental right ovarian cyst.',
      bloodLoss: 50, notDone: 'Right ovarian cyst, about 6 cm' },
    recovery: { arrive: 205, aldrete: [235, [2, 2, 2, 2, 2]], discharge: [245, 'unit'] },
    anaesthetic: {
      assessed: 70, induced: 92, ended: 195, vitalsAt: [92, 125, 160, 192], asa: 1, weight: 58, height: 165,
      vitals: [76, 118, 72], entries: [],
    } },
  { name: 'Hollis Brandt', op: 'knee_scope', side: 'Left', book: 28, list: 0, day: 1, urgency: 'Elective', indication: 'Locked left knee, rebooked',
    anaesthesia: 'Regional block', consents: [['surgical', 26], ['anaesthesia', 24]] },
  { name: 'Orin Vexley', op: 'debridement', side: 'Right', book: 20, list: 0, day: 1, minutes: 30, urgency: 'Elective',
    indication: 'Pressure injury of the right heel', surgeon: SURGEON_2.id },
  { name: 'Tobias Ancrum', op: 'debridement', side: 'Right', book: 150, list: 0, minutes: 30, urgency: 'Urgent',
    indication: 'Broken-down skin lesion of the right buttock', decisionMaker: { name: 'Marta Ancrum', relationship: 'Wife' },
    consents: [['surgical', 145], ['anaesthesia', 140]], preop: 90, signIn: 65, timeOut: 55, signOut: 20,
    specimens: [{ at: 35, site: 'Skin lesion', description: 'Ulcer edge from the right buttock' }],
    note: { at: 12, times: [62, 58, 48, 24, 18], findings: 'Sloughy ulcer, debrided to bleeding tissue', bloodLoss: 10 },
    recovery: { arrive: 10, aldrete: [7, [2, 2, 2, 1, 2]], discharge: [4, 'unit'] },
    // On the ICU ventilator: the tube was already in place, and he goes back on it.
    anaesthetic: {
      assessed: 85, induced: 58, ended: 18, vitalsAt: [58, 45, 32, 20], asa: 3, weight: 75, height: 180,
      vitals: [84, 128, 74], inPlace: true, endAirway: 'Remains intubated', endState: 'Intubated and ventilated', entries: [],
    } },
];

// Out-of-range picks are clamped, as the tools in data/ward.js are user-editable.
const riskAnswers = (tool, picks) => Object.fromEntries(tool.items.map((item, i) => [item.id, Math.min(picks[i] ?? 0, item.options.length - 1)]));

// Arrivals still going through the ER, registered by triage. ago, seen and decision are minutes before now.
const ARRIVALS = [
  { sex: 'Male', unidentified: true, mode: 'Ambulance', complaint: 'Altered consciousness', level: 1, bed: 'ER4', ago: 25, seen: 23,
    vitals: { hr: 118, sbp: 92, dbp: 54, rr: 10, spo2: 90, temp: 35.6, gcs: 7 } },
  { name: 'Mirela Stroud', sex: 'Female', age: 41, mode: 'Walk-in', complaint: 'Abdominal pain', level: 3, ago: 52,
    vitals: { hr: 98, sbp: 124, dbp: 78, rr: 18, spo2: 98, temp: 37.4, gcs: 15, pain: 6 } },
  { name: 'Corin Ashgrove', sex: 'Male', age: 68, mode: 'Ambulance', complaint: 'Fever', level: 2, infection: true, ago: 12,
    vitals: { hr: 114, sbp: 98, dbp: 60, rr: 24, spo2: 94, temp: 38.8, gcs: 15 } },
  { name: 'Jasper Quillon', sex: 'Male', age: 29, mode: 'Walk-in', complaint: 'Trauma / injury', level: 4, ago: 20,
    vitals: { hr: 84, sbp: 128, dbp: 80, rr: 16, spo2: 99, temp: 36.7, gcs: 15, pain: 4 } },
  { name: 'Elowen Priddy', sex: 'Female', age: 52, mode: 'Walk-in', complaint: 'Back pain', level: 5, ago: 130, seen: 65, decision: ['home', 20],
    vitals: { hr: 76, sbp: 132, dbp: 82, rr: 14, spo2: 98, temp: 36.6, gcs: 15, pain: 3 } },
];

// Items short of the minimum in the sample stores, so that there are low-stock warnings to see.
const SEED_LOW = { icu: { central_line_kit: 3, et_tube: 6 }, ward: { dressing_pack: 8 }, er: { iv_cannula: 7 }, theatre: { drape_pack: 4 } };
const SEED_STOCK_MIN = 10;

// Sample supply use on the units, [item, quantity, minutes before now, minutes before now it was reversed], and
// equipment in use, [item, minutes before now it was assigned]. All times fall within the patient's stay there.
const SEED_SUPPLIES = {
  'Orin Vexley': [['iv_cannula', 2, 900], ['syringe_10ml', 6, 320], ['gloves', 4, 140], ['central_line_kit', 1, 75, 65]],
  'Tobias Ancrum': [['gloves', 6, 400], ['swabs_pack', 2, 200]],
  'Hollis Brandt': [['iv_cannula', 1, 700], ['syringe_10ml', 3, 260]],
  'Juniper Cask': [['dressing_pack', 1, 180], ['giving_set', 1, 90]],
};
const SEED_EQUIPMENT = {
  'Orin Vexley': [['VENT-01', 3700], ['MONITOR-01', 3700], ['PUMP-01', 3650], ['SCD-01', 3600]],
  'Tobias Ancrum': [['VENT-02', 2100], ['MONITOR-02', 2100], ['PUMP-02', 2050]],
  'Maribel Tashe': [['MONITOR-03', 3000]],
  'Lysandra Pell': [['MONITOR-04', 1500], ['PUMP-03', 1450]],
};

// Who is insured, by patient name: [index of the insurer, cover %, cap]. Everyone else pays for themselves.
const SEED_INSURANCE = {
  'Rosalind Heskett': [0, 80, 150000], 'Dmitri Valcourt': [1, 90, null], 'Hollis Brandt': [2, 80, 50000],
  'Perdita Wexcombe': [3, 70, null], 'Alaric Dunmore': [0, 80, null], 'Agnes Thornbury': [1, 75, 100000],
  'Nadia Fenton': [2, 90, null], 'Bertram Oakes': [3, 85, 60000], 'Orin Vexley': [0, 80, 200000],
  'Maribel Tashe': [1, 80, null], 'Tobias Ancrum': [2, 70, 120000], 'Wendell Fairbank': [3, 80, null],
  'Juniper Cask': [0, 100, null],
};
// Pre-approvals on sample cases: asked for and answered in minutes before now, after the case is booked.
const SEED_PREAPPROVALS = [
  { name: 'Bertram Oakes', op: 'hernia', asked: [480, 15000], answered: [420, 'approved', null, 'AUTH-2041'] },
  { name: 'Tobias Ancrum', op: 'tracheostomy', asked: [520, 12000], answered: [430, 'partial', 8000, 'AUTH-2057'] },
];
// The old invoice still unpaid: issued this many days ago on a patient who has been in since before then.
const OLD_INVOICE = { name: 'Agnes Thornbury', daysAgo: 47 };
// Finance's corrections on a current patient's bill, in minutes before now: a supply use voided, a consult added.
const SEED_CORRECTIONS = { name: 'Hollis Brandt', voided: ['syringe_10ml', 100], added: ['consult', 90] };

// What each store holds before the sample uses are logged.
export const startingStock = () => Object.fromEntries(Object.keys(STORES).map(store => [store,
  Object.fromEntries(SUPPLIES.map((item, i) => [item.id, SEED_LOW[store]?.[item.id] ?? 20 + (i * 7) % 30]))]));

const hash = s => { let h = 7; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
const round1 = x => Math.round(x * 10) / 10;
// Small deterministic wobble so successive readings differ.
const vitalsAt = (v, n) => {
  const d = [0, 2, -1, 3, -2, 1][n % 6];
  const [hr, sbp, dbp, rr, spo2, temp, gcs, pain, uo] = v;
  return { hr: hr + d, sbp: sbp + 2 * d, dbp: dbp + d, rr: rr + (d > 1 ? 1 : 0), spo2: Math.min(100, spo2 + (d < 0 ? -1 : 0)), temp: round1(temp + d / 10), gcs, pain, uo: uo === null ? null : uo + d };
};

export function buildSeed(now) {
  const nowMs = now.getTime();
  const hourStart = new Date(now);
  hourStart.setMinutes(0, 0, 0);
  const startMs = hourStart.getTime() - 96 * H;
  let clock = new Date(startMs);
  // Hundreds of commits on a state nothing else sees: no need to clone it for each.
  const db = createDb({ storage: null, now: () => clock, seed: emptyState, rollback: false });
  // Before the first commit, so every cloned draft carries the accounts.
  db.state.staff = STAFF.map(s => makeAccount({ ...s, password: 'demo1234', salt: `seed-${s.id}` }));
  db.state.prices = structuredClone(STARTING_PRICES);
  db.state.stock = startingStock();
  db.state.stockMin = Object.fromEntries(SUPPLIES.map(item => [item.id, SEED_STOCK_MIN]));
  db.state.equipment = equipmentItems().map(item => ({ ...item, assignments: [] }));

  const plan = [];
  const at = (t, fn) => plan.push({ t, seq: plan.length, fn });

  // The hourly chart of one ICU patient. Each hour is charted 55 minutes in, so the current hour may still be open.
  const scheduleIcuChart = (s, id, from, sched) => {
    const { rass, urine, intake, drain, vent = [] } = s.icu;
    const first = new Date(from);
    first.setMinutes(55, 0, 0);
    let skipped = false;
    for (let n = 0, t = first.getTime(); t <= nowMs; n++, t += H) {
      // About one hour in nine has no vitals, never two running: urine is still charted.
      skipped = !skipped && hash(`${s.name}|${n}`) % 9 === 0;
      const { uo, ...set } = vitalsAt(s.v, n);
      const obs = skipped ? undefined : { ...set, rass: Math.min(4, rass + (hash(`${s.name}|rass|${n}`) % 5 === 0 ? 1 : 0)), ...(s.o2 && { o2: true }) };
      const urineMl = urine + 3 * [0, 2, -1, 3, -2, 1][n % 6];
      sched(t, () => {
        recordHourlyObs(db, NURSE, id.value, { hour: clock, vitals: obs, urineMl });
        for (const [category, ml] of intake) recordFluid(db, NURSE, id.value, { dir: 'in', category, ml, hour: clock });
        if (drain && n % 4 === 3) recordFluid(db, NURSE, id.value, { dir: 'out', category: 'Drain', ml: drain, hour: clock });
      });
    }
    for (const [hoursAgo, mode, fio2, peep, vt, rate, ps] of vent) {
      sched(hoursAgo === null ? from : nowMs - hoursAgo * H, () => {
        // Skipped if the intubation event has been removed from data/bundles.js.
        if (!db.state.events.some(e => e.patientId === id.value && e.type === 'intubated' && e.endedAt === null)) return;
        recordVent(db, NURSE, id.value, { mode, fio2, peep, vt, rate, ps });
      });
    }
  };

  const dayFromNow = days => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
    const two = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  };

  const scheduleWard = (w, id) => {
    const ago = m => nowMs - m * MIN;
    for (const [m, [hr, sbp, dbp, rr, spo2, temp, gcs, pain, uo]] of w.obs ?? []) {
      at(ago(m), () => recordVitals(db, NURSE, id.value, { hr, sbp, dbp, rr, spo2, temp, gcs, pain, uo }));
    }
    const { informed, reviewed } = w.escalation ?? {};
    if (informed) at(ago(informed), () => recordInformed(db, NURSE, id.value, { doctorId: DOC.id }));
    if (reviewed) at(ago(reviewed[0]), () => recordReviewed(db, DOC, id.value, { outcome: reviewed[1] }));
    if (w.override) {
      const [m, intervalMin, durationMin, reason] = w.override;
      at(ago(m), () => setObsOverride(db, DOC, id.value, { intervalMin, durationMin, reason }));
    }
    for (const [toolId, picks] of Object.entries(w.risk ?? {})) {
      const tool = RISK_TOOLS[toolId];
      if (tool) at(ago(w.riskAgo?.[toolId] ?? 300), () => recordRisk(db, NURSE, id.value, toolId, riskAnswers(tool, picks)));
    }
    const { edd, fit, ticked } = w.plan ?? {};
    if (edd) at(ago(edd[0]), () => setEdd(db, DOC, id.value, dayFromNow(edd[1])));
    if (fit) at(ago(150), () => setMedicallyFit(db, DOC, id.value, true));
    if (ticked) {
      const items = DISCHARGE_CHECKLIST.slice(0, ticked === 'all' ? DISCHARGE_CHECKLIST.length : Math.floor(DISCHARGE_CHECKLIST.length / 2));
      for (const item of items) at(ago(120), () => setChecklistItem(db, NURSE, id.value, item.id, true));
    }
  };

  // One patient's sample procedures; `when` turns a spec's time into milliseconds. The catalogue is
  // user-editable, so anything it no longer allows is left out.
  const scheduleProcedures = (name, id, admittedMs) => {
    for (const s of SEED_PROCEDURES[name] ?? []) {
      if (!Object.hasOwn(PROCEDURES, s.id)) continue;
      const info = PROCEDURES[s.id];
      const when = m => (s.m ? admittedMs + m * MIN : nowMs - m * MIN);
      const sign = who => squiggle(`${name} ${s.id} ${who}`);
      const proc = { id: null };
      const patient = () => db.state.patients.find(p => p.id === id.value);
      const sideOf = side => (info.sides ? side : null);
      if (s.plan) {
        const [m, urgency, side, site, indication] = s.plan;
        at(when(m), () => {
          proc.id = planProcedure(db, DOC, id.value, { procedureId: s.id, urgency, indication, side: sideOf(side),
            site: DEVICES[info.createsEvent]?.sites.includes(site) ? site : null }).id;
        });
      }
      if (s.consent && info.consent !== 'none') {
        const { at: m, type = CONSENT_TYPES[0], side = s.plan?.[2], decisionMaker, withdraw } = s.consent;
        const signed = { id: null };
        at(when(m), () => {
          const capacity = type === CONSENT_TYPES[0];
          signed.id = signConsent(db, DOC, id.value, {
            procedureId: s.id, side: sideOf(side), type, capacity, decisionMaker,
            risks: info.risks, benefits: info.benefits, alternatives: info.alternatives,
            consenter: { name: decisionMaker?.name ?? patient().name, signature: sign('consenter') },
            witness: { staffId: NURSE.id, signature: sign('witness') },
            doctorSignature: sign('doctor'),
          }).id;
          if (proc.id) linkConsent(db, DOC, proc.id, signed.id);
        });
        if (withdraw) at(when(withdraw[0]), () => withdrawConsent(db, DOC, signed.id, withdraw[1]));
      }
      if (s.emergency && info.consent !== 'none') {
        const { at: m, reason, secondDoctorId } = s.emergency;
        at(when(m), () => recordEmergencyConsent(db, DOC, proc.id, {
          reason, secondDoctorId, doctorSignature: sign('doctor'), secondDoctorSignature: sign('second doctor'),
        }));
      }
      if (s.timeout != null) at(when(s.timeout), () => TIMEOUT_CHECKLIST.forEach(item => tickTimeout(db, NURSE, proc.id, item.id, true)));
      if (s.done) {
        const [start, end, recorded] = s.done;
        at(when(recorded), () => recordDone(db, DOC, proc.id, {
          operatorId: DOC.id, startAt: new Date(when(start)).toISOString(), endAt: new Date(when(end)).toISOString(), attempts: 1,
          complications: s.complications ?? ['None'], specimens: !!s.specimens, specimenText: s.specimens, deviceInPlace: true,
        }));
      }
      if (s.abandon) at(when(s.abandon[0]), () => abandonProcedure(db, DOC, proc.id, s.abandon[1]));
    }
  };

  // One sample theatre case. The catalogue and the theatres are user-editable, so a case whose operation has gone
  // is left out.
  const scheduleCase = (spec, index) => {
    if (!Object.hasOwn(OPERATIONS, spec.op)) return;
    const operation = OPERATIONS[spec.op];
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 9).getTime();
    const when = m => (spec.yesterday ? yesterday + m * MIN : nowMs - m * MIN);
    const iso = m => new Date(when(m)).toISOString();
    const sign = who => squiggle(`${spec.name} theatre ${index} ${who}`);
    const side = operation.sides ? spec.side : null;
    const anaesthesiaType = spec.anaesthesia ?? 'General';
    const surgeon = staff(spec.surgeon ?? SURGEON.id);
    const patient = () => db.state.patients.find(p => p.name === spec.name);
    const booked = { id: null };
    const step = (m, fn) => { if (m != null) at(when(m), fn); };
    const record = () => db.state.cases.find(c => c.id === booked.id);

    step(spec.book, () => {
      booked.id = bookCase(db, surgeon, patient().id, {
        operationId: spec.op, side, urgency: spec.urgency, indication: spec.indication, anaesthesiaType,
        theatreId: (THEATRES[spec.list] ?? THEATRES[0]).id, date: dayKey(now, spec.day ?? 0),
        surgeonId: surgeon.id, anaesthetistId: ANAES.id, ...(spec.minutes && { minutes: spec.minutes }),
      }).id;
    });
    for (const [slot, m] of spec.consents ?? []) {
      step(m, () => {
        // Blood is the transfusion consent, taken by any doctor; it is skipped if the case needs none.
        if (slot === 'blood' && !record().bloodLikely) return;
        const actor = { surgical: surgeon, anaesthesia: ANAES, blood: DOC }[slot];
        const subject = {
          surgical: { kind: 'surgical', procedureId: spec.op, side, additional: operation.additional },
          anaesthesia: { kind: 'anaesthesia', anaesthesiaType },
          blood: { procedureId: 'transfusion' },
        }[slot];
        const info = { surgical: operation, anaesthesia: { risks: ANAESTHESIA_RISKS[anaesthesiaType] }, blood: PROCEDURES.transfusion }[slot];
        const { decisionMaker } = spec;
        const consent = signConsent(db, actor, patient().id, {
          ...subject, type: decisionMaker ? CONSENT_TYPES[2] : CONSENT_TYPES[0], capacity: !decisionMaker, decisionMaker,
          risks: info?.risks ?? [], benefits: info?.benefits ?? [], alternatives: info?.alternatives ?? [],
          consenter: { name: decisionMaker?.name ?? spec.name, signature: sign(`${slot} consenter`) },
          witness: { staffId: NURSE.id, signature: sign(`${slot} witness`) },
          doctorSignature: sign(`${slot} doctor`),
        });
        linkCaseConsent(db, actor, booked.id, slot, consent.id);
      });
    }
    step(spec.emergency, () => recordCaseEmergencyConsent(db, surgeon, booked.id, {
      reason: EMERGENCY_REASONS[0], secondDoctorId: ANAES.id, additional: operation.additional,
      doctorSignature: sign('doctor'), secondDoctorSignature: sign('second doctor'),
    }));
    step(spec.skip, () => skipPreop(db, surgeon, booked.id));
    step(spec.preop, () => {
      setFastingTimes(db, NURSE, booked.id, { lastFood: iso(spec.preop + (spec.yesterday ? -480 : 480)), lastFluid: iso(spec.preop + (spec.yesterday ? -180 : 180)) });
      for (const item of PREOP_CHECKLIST) answerPreop(db, NURSE, booked.id, item.id, item.id === 'pregnancy' ? 'N/A' : 'Yes');
    });
    // Just after midnight, today's list was signed in yesterday evening, which the domain refuses: the case is
    // dated that day while the ticks are made.
    const signIn = () => {
      const c = record();
      const { date } = c;
      if (date > dayKey(clock)) c.date = dayKey(clock);
      WHO_CHECKLIST.signIn.forEach(item => tickWho(db, THEATRE_NURSE, booked.id, 'signIn', item.id));
      record().date = date;
    };
    step(spec.signIn, signIn);
    for (const phase of ['timeOut', 'signOut']) {
      step(spec[phase], () => WHO_CHECKLIST[phase].forEach(item => tickWho(db, THEATRE_NURSE, booked.id, phase, item.id)));
    }
    for (const [m, itemId, qty] of spec.items ?? []) {
      step(m, () => logSupply(db, THEATRE_NURSE, patient().id, { itemId, qty, caseId: booked.id }));
    }
    const source = () => ({ kind: 'case', id: booked.id });
    const logged = () => db.state.specimens.filter(s => db.state.histology.some(r => r.source.id === booked.id && r.id === s.requestId));
    for (const sample of spec.specimens ?? []) {
      // The sites are user-editable: a sample whose site has gone is left out.
      if (!SPECIMEN_SITES.includes(sample.site)) continue;
      const { site, description, container = 'Formalin', frozen = false, received } = sample;
      const made = { id: null };
      step(sample.at, () => {
        made.id = logSpecimen(db, THEATRE_NURSE, source(), {
          site, description, container, pots: 1, frozen, takenAt: clock.toISOString(),
        }).id;
        confirmLabelled(db, THEATRE_NURSE, made.id);
      });
      if (received) {
        step(received[0], () => receiveSpecimen(db, LAB, made.id, { at: clock.toISOString(), problem: received[1] ?? 'None' }));
      }
    }
    const { histology } = spec;
    if (histology) {
      const request = () => db.state.histology.find(r => r.source.id === booked.id);
      const { at: written, reviewed, macro, micro, diagnosis, urgent = false } = histology;
      step(written, () => { if (request()) reportHistology(db, PATHOLOGIST, request().id, { macro, micro, diagnosis, urgent }); });
      step(reviewed, () => { if (request()) reviewHistology(db, surgeon, request().id); });
    }
    const { note, recovery, cancel } = spec;
    if (note) {
      step(note.at, () => {
        const [intoTheatre, anaesthesiaStart, knifeToSkin, closure, outOfTheatre] = note.times.map(iso);
        let additional = { choice: ADDITIONAL_CHOICES[0] };
        if (operation.additional.includes(note.covered)) additional = { choice: ADDITIONAL_CHOICES[1], items: [note.covered] };
        if (note.notDone) additional = { choice: ADDITIONAL_CHOICES[3], findingText: note.notDone };
        recordOperationNote(db, surgeon, booked.id, {
          operationPerformed: spec.op, anaesthetistId: ANAES.id,
          times: { intoTheatre, anaesthesiaStart, knifeToSkin, closure, outOfTheatre },
          // The specimens come from the log, where there is one.
          findings: note.findings, implants: note.implants, specimens: logged().length > 0,
          bloodLoss: note.bloodLoss, complications: ['None'], additional,
        });
      });
    }
    if (recovery) {
      step(recovery.arrive, () => arriveRecovery(db, THEATRE_NURSE, booked.id, clock.toISOString()));
      const [m, points] = recovery.aldrete;
      step(m, () => scoreAldrete(db, THEATRE_NURSE, booked.id, Object.fromEntries(ALDRETE.map((item, i) => [item.id, points[i] ?? 2]))));
      const [left, destination] = recovery.discharge ?? [];
      step(left, () => dischargeRecovery(db, THEATRE_NURSE, booked.id, destination));
    }
    if (cancel) step(cancel[0], () => cancelCase(db, surgeon, booked.id, CANCEL_REASONS[cancel[1]] ?? CANCEL_REASONS[0]));
    if (spec.anaesthetic) scheduleAnaesthetic(spec, booked, step, anaesthesiaType);
  };

  // The anaesthesia record of a case, after the case's own steps so that sign in comes first at the same minute.
  // Its lists are user-editable: a value that has gone is replaced by the first of its list, and a drug, a fluid or a
  // step with nothing left to choose from is left out.
  const scheduleAnaesthetic = (spec, booked, step, type) => {
    const {
      assessed, induced, ended, addendum, asa, weight, height, entries, vitals: [hr, sbp, dbp], vitalsAt,
      plan: wantedPlan = 'Endotracheal tube', device: wantedDevice = 'Endotracheal tube', inPlace = false,
      endAirway = 'Extubated awake', endState = 'Awake',
    } = spec.anaesthetic;
    const pick = (list, wanted) => (list.includes(wanted) ? wanted : list[0]);
    step(assessed, () => {
      const plan = pick(AIRWAY_PLANS, wantedPlan);
      const fields = {
        asa: pick(ASA_GRADES, asa), mallampati: pick(MALLAMPATI, 2), mouthOpening: MOUTH_OPENING[0],
        neckMovement: NECK_MOVEMENT[0], dentition: DENTITION[0], weight, height, airwayPlan: plan ? [plan] : [],
        risksDiscussed: ANAESTHESIA_RISKS[type].slice(0, 3),
      };
      const complete = [fields.asa, fields.mallampati, fields.mouthOpening, fields.neckMovement, fields.dentition, plan]
        .every(v => v !== undefined);
      saveAssessment(db, ANAES, booked.id, fields, { complete });
    });
    step(induced, () => {
      const device = pick(AIRWAY_DEVICES, wantedDevice);
      const grade = pick(LARYNGOSCOPY_GRADES, 1);
      if (!device || (device === 'Endotracheal tube' && grade === undefined)) return;
      // A spinal at L3–4 with a fine pencil-point needle, in the midline.
      const regional = REGIONAL_TYPES.includes(type) ? {
        site: pick(REGIONAL_SITES[type] ?? [], 'L3–4'), gauge: 25, needleType: pick(NEEDLE_TYPES, 'Pencil-point'),
        side: pick(REGIONAL_SIDES, 'Not applicable'),
      } : null;
      if (regional && [regional.site, regional.needleType, regional.side].includes(undefined)) return;
      recordInduction(db, ANAES, booked.id, {
        at: clock.toISOString(), airway: { device, size: 7.5, grade, attempts: 1, inPlace }, regional,
      });
    });
    const add = (m, kind, values) => step(m, () => addEntry(db, ANAES, booked.id, kind, values));
    for (const [m, kind, values] of entries) {
      if (kind === 'drug' && !DRUGS.some(d => d.name === values.drug)) continue;
      if (kind === 'fluid' && !FLUIDS.some(f => f.name === values.fluid)) continue;
      if (kind !== 'vent') add(m, kind, values);
      else if (VENT_MODES.length) add(m, kind, { ...values, mode: pick(VENT_MODES, values.mode) });
    }
    // Every 5 minutes, up to the end; an open record is charted up to now.
    const every5 = [];
    for (let m = induced; m >= (ended ?? 0); m -= 5) every5.push(m);
    (vitalsAt ?? every5).forEach((m, n) => {
      const wave = [0, -3, -6, -4, -2, 1][n % 6];
      add(m, 'vitals', { hr: hr + wave, sbp: sbp + 2 * wave, dbp: dbp + wave, spo2: 99 - (n % 3 ? 0 : 1), etco2: n % 2 ? 4.8 : 5 });
    });
    if (ended == null) return;
    const record = () => db.state.anaesthetics.find(r => r.caseId === booked.id);
    step(ended, () => {
      const airway = pick(END_AIRWAY, endAirway);
      const state = pick(END_STATE, endState);
      if (!record()?.induction || !airway || !state) return;
      endAnaesthetic(db, ANAES, booked.id, {
        at: clock.toISOString(), airway, state, handedTo: THEATRE_NURSE.id,
        instructions: ['Oxygen', 'Analgesia as charted', 'Antiemetic as needed'].filter(i => RECOVERY_INSTRUCTIONS.includes(i)),
        instructionsNote: '', handoverNote: 'Uneventful anaesthetic.',
      });
    });
    step(addendum, () => {
      if (record()?.end) addAnaestheticAddendum(db, ANAES, booked.id, 'Seen in recovery: comfortable, no nausea or sore throat.');
    });
  };

  // The insurance is recorded soon after admission, before anything is invoiced.
  const scheduleInsurance = (name, id, admittedMs) => {
    if (!Object.hasOwn(SEED_INSURANCE, name)) return;
    const [which, coverPct, cap] = SEED_INSURANCE[name];
    const insurerId = INSURERS[which % INSURERS.length].id;
    at(Math.min(admittedMs + 20 * MIN, nowMs), () => setInsurance(db, FINANCE, id.value, {
      type: 'insured', insurerId, policyNo: `POL-${10000 + hash(name) % 90000}`, coverPct, cap,
    }));
  };

  const patientNamed = name => db.state.patients.find(p => p.name === name);

  const schedulePreapproval = ({ name, op, asked, answered }) => {
    const made = { id: null };
    at(nowMs - asked[0] * MIN, () => {
      const patientId = patientNamed(name).id;
      // The catalogue is user-editable: a case that was left out has nothing to approve.
      const c = db.state.cases.find(x => x.patientId === patientId && x.operationId === op && !x.cancelled);
      if (c) made.id = requestPreapproval(db, FINANCE, patientId, { scope: `case|${c.id}`, requested: asked[1] }).id;
    });
    const [m, status, approved, ref] = answered;
    at(nowMs - m * MIN, () => { if (made.id) answerPreapproval(db, FINANCE, made.id, { status, approved, ref }); });
  };

  const scheduleCorrections = ({ name, voided: [itemId, voidAgo], added: [code, addAgo] }) => {
    at(nowMs - voidAgo * MIN, () => {
      const { id } = patientNamed(name);
      const use = db.state.supplyUses.find(u => u.patientId === id && u.itemId === itemId && !u.reversed);
      if (use) voidLine(db, FINANCE, id, `sup|${use.id}`, 'Included in another charge');
    });
    at(nowMs - addAgo * MIN, () => addManualLine(db, FINANCE, patientNamed(name).id,
      { code, qty: 1, date: clock.toISOString(), reason: 'Late charge' }));
  };

  for (const s of ROWS) {
    const t0 = s.h != null ? startMs + s.h * H : nowMs - s.ago * MIN;
    const end = s.out != null ? startMs + s.out * H : Infinity;
    const id = { value: null };
    const when = m => t0 + m * MIN;
    const sched = (t, fn) => { if (t < end && t <= nowMs) at(t, fn); };
    const [first, ...moves] = s.stays.map(x => x.split(' '));

    const admitted = s.longStay ? nowMs - s.longStay * 24 * H : t0;
    at(admitted, () => {
      id.value = admitPatient(db, ADMIN, {
        name: s.name, sex: s.sex, dob: `${now.getFullYear() - s.age}-01-15`, diagnosis: s.dx, attending: DOC.name,
        unit: first[0], bed: first[1], allergies: s.al, problems: s.pr,
      }).id;
    });
    scheduleInsurance(s.name, id, admitted);
    if (s.er) {
      const { mode: arrivalMode, complaint, level, infection, seen, decision } = s.er;
      // No arrival time: it is when the ER stay began.
      sched(t0, () => triageExisting(db, NURSE, id.value, { arrivalMode, complaint, level, suspectedInfection: infection }));
      sched(when(seen), () => markSeen(db, DOC, id.value));
      if (decision) sched(when(decision[1]), () => setDecision(db, DOC, id.value, decision[0]));
    }
    let tm = t0;
    for (const [unit, bed, hours] of moves) {
      tm += Number(hours) * H;
      sched(tm, () => {
        for (const e of db.state.events.filter(x => x.patientId === id.value && x.endedAt === null && ENDS_ON_MOVE.includes(x.type))) endEvent(db, NURSE, e.id);
        transferPatient(db, DOC, id.value, { unit, bed });
      });
    }

    sched(admitted + 15 * MIN, () => addNote(db, DOC, id.value, { kind: 'doctor', type: 'admission', text: s.adm }));
    sched(when(30), () => addNote(db, NURSE, id.value, { kind: 'nursing', type: 'shift', text: s.nn }));
    sched(when(40), () => addNote(db, DOC, id.value, { kind: 'doctor', type: 'progress', text: s.prog }));
    // later: doctor's progress notes, in minutes before now.
    for (const [ago, text] of s.later ?? []) sched(nowMs - ago * MIN, () => addNote(db, DOC, id.value, { kind: 'doctor', type: 'progress', text }));
    const ward = WARD[s.name];
    // ICU charting is hourly, from the start of the previous ICU day (or an hour after arrival, if later);
    // before that, and on other units, vitals are four-hourly.
    const chartFrom = s.icu ? Math.max(entryWindowStart(now).getTime(), t0 + (Number(moves.at(-1)?.[2] ?? 0) + 1) * H) : Infinity;
    const regularUntil = Math.min(chartFrom, ward?.obs ? nowMs - ward.obs[0][0] * MIN : Infinity);
    for (let n = 0, t = t0 + 5 * MIN; t <= nowMs && t < regularUntil; n++, t += 4 * H) sched(t, () => recordVitals(db, NURSE, id.value, { ...vitalsAt(s.v, n), ...(s.o2 && { o2: true }) }));

    // Bundle content is user-editable: skip events/ticks that no longer exist instead of failing.
    const eventInstance = type => db.state.bundleInstances.find(i => i.patientId === id.value && i.endedAt === null
      && BUNDLES.find(b => b.id === i.bundleId)?.trigger?.event === type);
    for (const [type, m, ticks = [], site = null] of s.ev ?? []) {
      if (!EVENT_TYPES.some(e => e.id === type)) continue;
      sched(when(m), () => startEvent(db, NURSE, id.value, type, { site }));
      for (const [pos, dm] of ticks) {
        sched(when(m + dm), () => {
          const inst = eventInstance(type);
          const item = inst && BUNDLES.find(b => b.id === inst.bundleId).items[pos];
          if (item) tickItem(db, NURSE, inst.id, item.id);
        });
      }
    }

    for (const o of s.ord) {
      const t = o.ago != null ? nowMs - o.ago * MIN : when(o.m);
      const ref = { id: null };
      const details = { lab: { panel: o.panel }, img: { study: o.study, indication: o.ind }, con: { specialty: o.sp, question: o.q },
        med: { drug: o.drug, dose: o.dose, route: o.route, frequency: o.freq, indication: o.ind, ...(o.continuous && { continuous: true, startRate: o.start }) } }[o.t];
      sched(t, () => { ref.id = createOrder(db, DOC, id.value, { type: { img: 'imaging', con: 'consult' }[o.t] ?? o.t, urgency: o.u ?? 'routine', details }).id; });
      if (o.t === 'lab' && o.v) sched(t + 40 * MIN, () => resultLab(db, LAB, ref.id, o.v));
      if (o.t === 'img' && o.rep) sched(t + 50 * MIN, () => reportImaging(db, RAD, ref.id, o.rep));
      if (o.t === 'con' && o.rep) sched(t + 90 * MIN, () => replyConsult(db, CONSULTANT[o.sp], ref.id, o.rep));
      if (o.t === 'med' && o.f === 'reject') sched(t + 25 * MIN, () => rejectMed(db, PHARM, ref.id, o.why));
      if (o.t === 'med' && o.f !== 'pending' && o.f !== 'reject') {
        sched(t + 20 * MIN, () => verifyMed(db, PHARM, ref.id));
        for (const [hoursAgo, rate] of o.rates ?? []) sched(nowMs - hoursAgo * H, () => recordRate(db, NURSE, ref.id, rate));
        for (let j = 0; !o.continuous && j < (o.n ?? 6); j++) {
          sched(t + 45 * MIN + j * (o.ev ?? 8) * H, () => recordDose(db, NURSE, ref.id, j === 1 && o.held ? { outcome: 'held', note: o.held } : { outcome: 'given' }));
        }
      }
    }

    if (s.icu) scheduleIcuChart(s, id, chartFrom, sched);
    if (ward) scheduleWard(ward, id);
    scheduleProcedures(s.name, id, admitted);
    for (const [itemId, qty, ago, reversed] of SEED_SUPPLIES[s.name] ?? []) {
      const use = { id: null };
      at(nowMs - ago * MIN, () => { use.id = logSupply(db, NURSE, id.value, { itemId, qty }); });
      if (reversed != null) at(nowMs - reversed * MIN, () => reverseSupplyUse(db, NURSE, use.id));
    }
    for (const [itemId, ago] of SEED_EQUIPMENT[s.name] ?? []) {
      at(nowMs - ago * MIN, () => assignEquipment(db, NURSE, id.value, itemId));
    }
    // A long stay: the admission one-off bundles were done on arrival.
    if (s.longStay) {
      at(admitted + 2 * H, () => {
        for (const inst of db.state.bundleInstances.filter(i => i.patientId === id.value)) {
          const bundle = BUNDLES.find(b => b.id === inst.bundleId);
          if (bundle?.frequency === 'once') for (const item of bundle.items) tickItem(db, NURSE, inst.id, item.id);
        }
      });
    }

    if (s.out != null) {
      at(end, () => dischargePatient(db, DOC, id.value, `${buildDischargeSummary(db, id.value)}${FOLLOW_UP}\n`));
      // Invoiced on the way out; the patient has paid half of their share so far.
      const invoice = { id: null };
      at(end + 30 * MIN, () => { invoice.id = issueInvoice(db, FINANCE, id.value); });
      at(end + 40 * MIN, () => {
        const amount = Math.floor(owed(db, db.state.invoices.find(i => i.id === invoice.id)).patient / 2);
        if (amount) recordPayment(db, FINANCE, invoice.id, { payer: 'patient', method: 'Card', amount });
      });
    }
  }

  for (const a of ARRIVALS) {
    const id = { value: null };
    const ago = m => nowMs - m * MIN;
    at(ago(a.ago), () => {
      id.value = triagePatient(db, NURSE, {
        unidentified: a.unidentified, name: a.name, sex: a.sex, dob: a.age && `${now.getFullYear() - a.age}-01-15`,
        arrivalMode: a.mode, complaint: a.complaint, level: a.level, arrivedAt: clock.toISOString(),
        bed: a.bed, suspectedInfection: a.infection, vitals: a.vitals,
      }).id;
    });
    if (a.seen) at(ago(a.seen), () => markSeen(db, DOC, id.value));
    if (a.decision) at(ago(a.decision[1]), () => setDecision(db, DOC, id.value, a.decision[0]));
    if (a.unidentified) scheduleProcedures('unidentified', id);
  }

  SEED_CASES.forEach(scheduleCase);
  SEED_PREAPPROVALS.forEach(schedulePreapproval);
  scheduleCorrections(SEED_CORRECTIONS);
  at(nowMs - OLD_INVOICE.daysAgo * DAY, () => issueInvoice(db, FINANCE, patientNamed(OLD_INVOICE.name).id));

  // Per unit, the first shift bundle (else daily) gets its last item missed in the previous and current
  // window of `now`, so overdue items exist whatever the clock. Derived from the live bundle list.
  const forcedBundle = unit => (BUNDLES.find(b => b.units.includes(unit) && b.frequency === 'shift')
    ?? BUNDLES.find(b => b.units.includes(unit) && b.frequency === 'daily'))?.id;
  const unitOf = patientId => currentStay(db.state.patients.find(p => p.id === patientId))?.unit;

  // Hourly nursing round: tick bundle items a little into each window. A hashed few are never done.
  const nursingRound = () => {
    const t = clock.getTime();
    for (const inst of db.state.bundleInstances.filter(i => i.endedAt === null)) {
      const bundle = BUNDLES.find(b => b.id === inst.bundleId);
      if (!bundle || bundle.units.includes('er')) continue;
      const w = windowFor(bundle, inst, clock);
      const open = Math.max(w.start.getTime(), Date.parse(inst.startedAt));
      const cur = windowFor(bundle, inst, now);
      const prev = bundle.frequency === 'once' ? cur : windowFor(bundle, inst, new Date(cur.start.getTime() - 1));
      bundle.items.forEach((item, k) => {
        if (t < open + (1 + k) * H || (bundle.frequency === 'once' && t > w.end.getTime())) return;
        if (bundle.id === forcedBundle(unitOf(inst.patientId)) && k === bundle.items.length - 1 && w.start.getTime() >= prev.start.getTime()) return;
        if (hash(`${inst.id}|${item.id}|${w.start.getTime()}`) % 12 === 0) return;
        if (db.state.ticks.some(x => x.instanceId === inst.id && x.itemId === item.id && x.windowStart === w.start.toISOString())) return;
        tickItem(db, NURSE, inst.id, item.id);
      });
    }
  };
  // Compliance looks back a week, so a long stay needs rounds from before the timeline starts.
  for (let t = startMs - 96 * H; t <= nowMs; t += H) at(t, nursingRound);
  at(nowMs, nursingRound);

  plan.sort((a, b) => a.t - b.t || a.seq - b.seq);
  for (const step of plan) {
    clock = new Date(step.t);
    step.fn();
  }
  // One clone at the end, so that the result shares no objects with the constants above.
  return structuredClone(db.state);
}
