import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROLES, STAFF, can, assertCan } from '../src/roles.js';

test('can() follows the matrix', () => {
  assert.equal(can('nurse', 'order'), false);
  assert.equal(can('doctor', 'order'), true);
  assert.equal(can('pharmacist', 'verifyMed'), true);
  assert.equal(can('admin', 'admit'), true);
  assert.equal(can('doctor', 'transfer'), true);
  assert.equal(can('nurse', 'tickBundle'), true);
  assert.equal(can('lab', 'tickBundle'), false);
  assert.equal(can('admin', 'viewAudit'), true);
  assert.equal(can('doctor', 'viewAudit'), false);
  assert.equal(can('nurse', 'unknownAction'), false);
});

test('assertCan throws for a forbidden action', () => {
  assert.throws(() => assertCan({ role: 'nurse' }, 'order'), { message: 'Not permitted: nurse cannot order' });
  assert.doesNotThrow(() => assertCan({ role: 'doctor' }, 'order'));
});

test('ROLES and STAFF cover every role', () => {
  assert.deepEqual(ROLES.map(r => r.id), ['doctor', 'nurse', 'pharmacist', 'lab', 'radiology', 'consultant', 'admin']);
  for (const r of ROLES) assert.ok(STAFF.some(s => s.role === r.id));
  const cons = STAFF.filter(s => s.role === 'consultant').map(s => s.specialty);
  assert.deepEqual(cons, ['Cardiology', 'Nephrology', 'Infectious Diseases']);
  assert.equal(new Set(STAFF.map(s => s.id)).size, STAFF.length);
});

test('every STAFF entry has a unique loginId', () => {
  assert.ok(STAFF.every(s => s.loginId));
  assert.equal(new Set(STAFF.map(s => s.loginId)).size, STAFF.length);
});

test('only admin may manage staff', () => {
  assert.equal(can('admin', 'manageStaff'), true);
  assert.equal(can('doctor', 'manageStaff'), false);
});

test('nurses and doctors may use the handover', () => {
  assert.equal(can('nurse', 'handover'), true);
  assert.equal(can('doctor', 'handover'), true);
  assert.equal(can('pharmacist', 'handover'), false);
  assert.equal(can('admin', 'handover'), false);
});

test('nurses and doctors may record fluids and ventilator settings, and titrate', () => {
  for (const action of ['fluids', 'ventilator', 'titrate']) {
    for (const role of ['nurse', 'doctor']) assert.equal(can(role, action), true, `${role} ${action}`);
    for (const role of ['pharmacist', 'lab', 'admin']) assert.equal(can(role, action), false, `${role} ${action}`);
  }
});

test('ER permissions', () => {
  const table = {
    triage: ['nurse', 'doctor'], seen: ['doctor'], erDecision: ['doctor'],
    erBed: ['nurse', 'doctor', 'admin'], lwbs: ['nurse', 'doctor'], identity: ['doctor', 'admin'],
  };
  for (const [action, allowed] of Object.entries(table)) {
    for (const { id } of ROLES) assert.equal(can(id, action), allowed.includes(id), `${id} ${action}`);
  }
});

test('ward permissions', () => {
  const table = {
    obsFrequency: ['doctor'], escalate: ['nurse', 'doctor'], escalationReview: ['doctor'],
    riskAssessment: ['nurse', 'doctor'], edd: ['doctor'], dischargeChecklist: ['nurse', 'doctor'],
  };
  for (const [action, allowed] of Object.entries(table)) {
    for (const { id } of ROLES) assert.equal(can(id, action), allowed.includes(id), `${id} ${action}`);
  }
});

test('procedure and consent permissions', () => {
  const table = { consent: ['doctor'], procedure: ['doctor'], timeout: ['nurse', 'doctor'] };
  for (const [action, allowed] of Object.entries(table)) {
    for (const { id } of ROLES) assert.equal(can(id, action), allowed.includes(id), `${id} ${action}`);
  }
});
