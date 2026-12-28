// The author of audit entries the app writes by itself. Not a staff account, and granted nothing.
export const SYSTEM = { id: 'system', name: 'System', role: 'system' };

export const ROLES = [
  { id: 'doctor', label: 'Doctor' },
  { id: 'nurse', label: 'Nurse' },
  { id: 'pharmacist', label: 'Pharmacist' },
  { id: 'lab', label: 'Laboratory' },
  { id: 'radiology', label: 'Radiology' },
  { id: 'consultant', label: 'Consultant' },
  { id: 'admin', label: 'Admin' },
  { id: 'surgeon', label: 'Surgeon' },
  { id: 'anaesthetist', label: 'Anaesthetist' },
  { id: 'theatre_nurse', label: 'Theatre nurse' },
  { id: 'pathologist', label: 'Pathologist' },
  { id: 'finance', label: 'Finance' },
];

// The roles held by doctors. `isDoctor` takes a staff record or a role id.
export const DOCTOR_ROLES = ['doctor', 'surgeon', 'anaesthetist'];
export const isDoctor = staffOrRole => DOCTOR_ROLES.includes(staffOrRole?.role ?? staffOrRole);

// Fictional staff for the prototype.
export const STAFF = [
  { id: 'doc-1', loginId: 'D1001', name: 'Dr. Aldous Quill', role: 'doctor' },
  { id: 'doc-2', loginId: 'D1002', name: 'Dr. Juno Harrow', role: 'doctor' },
  { id: 'nur-1', loginId: 'N2001', name: 'Nurse Brindle Fenn', role: 'nurse' },
  { id: 'pha-1', loginId: 'P3001', name: 'Pharm. Corva Lund', role: 'pharmacist' },
  { id: 'lab-1', loginId: 'L4001', name: 'Lab Tech Dorin Vale', role: 'lab' },
  { id: 'rad-1', loginId: 'R5001', name: 'Dr. Elara Moss (Radiology)', role: 'radiology' },
  { id: 'adm-1', loginId: 'A9001', name: 'Admin Fenwick Rook', role: 'admin' },
  { id: 'con-card', loginId: 'C6001', name: 'Dr. Gideon Marsh', role: 'consultant', specialty: 'Cardiology' },
  { id: 'con-neph', loginId: 'C6002', name: 'Dr. Hester Wynn', role: 'consultant', specialty: 'Nephrology' },
  { id: 'con-id', loginId: 'C6003', name: 'Dr. Ignatius Thorn', role: 'consultant', specialty: 'Infectious Diseases' },
  { id: 'sur-1', loginId: 'S7001', name: 'Dr. Orrin Vance', role: 'surgeon' },
  { id: 'sur-2', loginId: 'S7002', name: 'Dr. Petra Sollis', role: 'surgeon' },
  { id: 'ana-1', loginId: 'A8001', name: 'Dr. Linus Carrow', role: 'anaesthetist' },
  { id: 'thn-1', loginId: 'T8101', name: 'Nurse Wren Hollow', role: 'theatre_nurse' },
  { id: 'pat-1', loginId: 'H4101', name: 'Dr. Mira Osk', role: 'pathologist' },
  { id: 'fin-1', loginId: 'F7001', name: 'Finance Nadia Crane', role: 'finance' },
];

const PERMISSIONS = {
  admit: ['admin', 'doctor'],
  transfer: ['admin', 'doctor'],
  discharge: ['doctor'],
  doctorNote: DOCTOR_ROLES,
  order: DOCTOR_ROLES,
  nursingNote: ['nurse'],
  giveDose: ['nurse'],
  vitals: ['nurse', ...DOCTOR_ROLES],
  tickBundle: ['nurse', 'doctor'],
  bundleEvent: ['nurse', 'doctor'],
  fluids: ['nurse', 'doctor'],
  ventilator: ['nurse', 'doctor'],
  titrate: ['nurse', 'doctor'],
  triage: ['nurse', 'doctor'],
  seen: ['doctor'],
  erDecision: ['doctor'],
  erBed: ['nurse', 'doctor', 'admin'],
  lwbs: ['nurse', 'doctor'],
  identity: ['doctor', 'admin'],
  obsFrequency: ['doctor'],
  escalate: ['nurse', 'doctor'],
  escalationReview: ['doctor'],
  riskAssessment: ['nurse', 'doctor'],
  edd: ['doctor'],
  dischargeChecklist: ['nurse', 'doctor'],
  consent: DOCTOR_ROLES,
  procedure: DOCTOR_ROLES,
  timeout: ['nurse', 'doctor'],
  verifyMed: ['pharmacist'],
  resultLab: ['lab'],
  reportImaging: ['radiology'],
  replyConsult: ['consultant'],
  handover: ['nurse', 'doctor'],
  viewAudit: ['admin'],
  manageStaff: ['admin'],
  bookCase: ['surgeon'],
  surgicalConsent: ['surgeon'],
  anaesthesiaConsent: ['anaesthetist'],
  anaesthesiaRecord: ['anaesthetist'],
  preop: ['nurse', 'theatre_nurse'],
  whoChecklist: ['theatre_nurse', 'surgeon', 'anaesthetist'],
  operationNote: ['surgeon'],
  recovery: ['theatre_nurse'],
  recoveryOverride: ['anaesthetist'],
  // On an operation, domain/histology.js narrows this to the theatre nurse and surgeons.
  logSpecimen: ['theatre_nurse', ...DOCTOR_ROLES],
  receiveSpecimen: ['lab'],
  reportHistology: ['pathologist'],
  reviewHistology: DOCTOR_ROLES,
  logSupply: ['nurse', 'theatre_nurse', ...DOCTOR_ROLES],
  restock: ['admin'],
  equipment: ['nurse', ...DOCTOR_ROLES],
  prices: ['admin'],
  viewCharges: ['admin', 'finance'],
  insurance: ['finance'],
  preapproval: ['finance'],
  invoice: ['finance'],
  payment: ['finance'],
  adjustBill: ['finance'],
  viewAccounts: ['finance', 'admin'],
};

export function can(role, action) {
  return Object.hasOwn(PERMISSIONS, action) && PERMISSIONS[action].includes(role);
}

export function assertCan(actor, action) {
  if (!can(actor?.role, action)) {
    throw new Error(`Not permitted: ${actor?.role} cannot ${action}`);
  }
}
