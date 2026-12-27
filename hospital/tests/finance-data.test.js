import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INSURERS } from '../src/data/insurers.js';
import * as finance from '../src/data/finance.js';

test('four fictional insurers with fixed ids', () => {
  assert.deepEqual(INSURERS.map(i => i.id), ['ins-nile', 'ins-delta', 'ins-sinai', 'ins-pharos']);
  assert.ok(INSURERS.every(i => i.name));
  assert.equal(new Set(INSURERS.map(i => i.name)).size, INSURERS.length);
});

test('the fixed finance lists', () => {
  assert.deepEqual({ ...finance }, {
    VOID_REASONS: ['Logged in error', 'Duplicate', 'Included in another charge', 'Waived by management'],
    MANUAL_REASONS: ['Additional procedure', 'Late charge', 'Correction'],
    CANCEL_REASONS: ['Issued in error', 'Insurance changed', 'Charges corrected'],
    PAYMENT_METHODS: ['Cash', 'Card', 'Bank transfer'],
    PAYMENT_REVERSE_REASON: 'Recorded in error',
    FINANCE_ACTIONS: [
      'insurance-recorded', 'preapproval-requested', 'preapproval-answered', 'charge-voided', 'void-undone',
      'manual-charge-added', 'manual-charge-removed', 'invoice-issued', 'invoice-cancelled', 'payment-recorded',
      'payment-reversed',
    ],
  });
});
