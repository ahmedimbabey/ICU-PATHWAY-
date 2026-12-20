import { createDb } from '../src/db.js';

export const emptyState = () => ({ version: 1, seq: 0, patients: [], notes: [], vitals: [], orders: [], doses: [], bundleInstances: [], ticks: [], events: [], audit: [] });

export function makeDb(startDate = new Date(2026, 11, 20, 8, 0)) {
  let clock = startDate;
  const db = createDb({ storage: null, now: () => clock, seed: emptyState });
  return { db, setNow(date) { clock = date; } };
}

export const DOC = { id: 'doc-1', name: 'Dr. Aldous Quill', role: 'doctor' };
export const NURSE = { id: 'nur-1', name: 'Nurse Brindle Fenn', role: 'nurse' };
export const ADMIN = { id: 'adm-1', name: 'Admin Fenwick Rook', role: 'admin' };
export const PHARM = { id: 'pha-1', name: 'Pharm. Corva Lund', role: 'pharmacist' };
export const LAB = { id: 'lab-1', name: 'Lab Tech Dorin Vale', role: 'lab' };
export const RAD = { id: 'rad-1', name: 'Dr. Elara Moss (Radiology)', role: 'radiology' };
export const CARDIO = { id: 'con-card', name: 'Dr. Gideon Marsh', role: 'consultant', specialty: 'Cardiology' };
export const NEPHRO = { id: 'con-neph', name: 'Dr. Hester Wynn', role: 'consultant', specialty: 'Nephrology' };
