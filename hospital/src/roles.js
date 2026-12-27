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
];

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
];

const PERMISSIONS = {
  admit: ['admin', 'doctor'],
  transfer: ['admin', 'doctor'],
  discharge: ['doctor'],
  doctorNote: ['doctor'],
  order: ['doctor'],
  nursingNote: ['nurse'],
  giveDose: ['nurse'],
  vitals: ['nurse', 'doctor'],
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
  consent: ['doctor'],
  procedure: ['doctor'],
  timeout: ['nurse', 'doctor'],
  verifyMed: ['pharmacist'],
  resultLab: ['lab'],
  reportImaging: ['radiology'],
  replyConsult: ['consultant'],
  handover: ['nurse', 'doctor'],
  viewAudit: ['admin'],
  manageStaff: ['admin'],
};

export function can(role, action) {
  return Object.hasOwn(PERMISSIONS, action) && PERMISSIONS[action].includes(role);
}

export function assertCan(actor, action) {
  if (!can(actor?.role, action)) {
    throw new Error(`Not permitted: ${actor?.role} cannot ${action}`);
  }
}
