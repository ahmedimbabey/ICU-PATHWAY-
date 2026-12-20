const t = (code, name, unit, low, high) => ({ code, name, unit, low, high });

// Sample ranges for the prototype only.
export const LAB_PANELS = {
  CBC: [
    t('hb', 'Haemoglobin', 'g/dL', 12, 17),
    t('wbc', 'WBC', '×10⁹/L', 4, 11),
    t('plt', 'Platelets', '×10⁹/L', 150, 400),
  ],
  BMP: [
    t('na', 'Sodium', 'mmol/L', 135, 145),
    t('k', 'Potassium', 'mmol/L', 3.5, 5.0),
    t('cr', 'Creatinine', 'µmol/L', 60, 110),
    t('urea', 'Urea', 'mmol/L', 2.5, 7.8),
    t('glu', 'Glucose', 'mmol/L', 4.0, 7.8),
  ],
  LACTATE: [t('lac', 'Lactate', 'mmol/L', 0.5, 2.0)],
  TROPONIN: [t('trop', 'Troponin', 'ng/L', 0, 14)],
  CRP: [t('crp', 'CRP', 'mg/L', 0, 5)],
  COAG: [t('inr', 'INR', '', 0.8, 1.2), t('aptt', 'aPTT', 's', 25, 35)],
  ABG: [
    t('ph', 'pH', '', 7.35, 7.45),
    t('pco2', 'pCO₂', 'kPa', 4.7, 6.0),
    t('po2', 'pO₂', 'kPa', 10, 13),
    t('hco3', 'HCO₃⁻', 'mmol/L', 22, 26),
  ],
};

export const IMAGING_STUDIES = ['Chest X-ray', 'CT head', 'CT chest', 'CT abdomen/pelvis', 'Ultrasound abdomen', 'Echocardiogram', 'Doppler lower limbs'];
export const SPECIALTIES = ['Cardiology', 'Nephrology', 'Infectious Diseases'];
