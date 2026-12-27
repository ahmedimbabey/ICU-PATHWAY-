// The fixed lists finance picks from. Audit entries carry these values, so nothing here is free text.
export const VOID_REASONS = ['Logged in error', 'Duplicate', 'Included in another charge', 'Waived by management'];
export const MANUAL_REASONS = ['Additional procedure', 'Late charge', 'Correction'];
export const CANCEL_REASONS = ['Issued in error', 'Insurance changed', 'Charges corrected'];
export const PAYMENT_METHODS = ['Cash', 'Card', 'Bank transfer'];
export const PAYMENT_REVERSE_REASON = 'Recorded in error';

// The audit actions finance writes on a record. The chart's Timeline hides them from roles that cannot view charges.
export const FINANCE_ACTIONS = [
  'insurance-recorded', 'preapproval-requested', 'preapproval-answered', 'charge-voided', 'void-undone',
  'manual-charge-added', 'manual-charge-removed', 'invoice-issued', 'invoice-cancelled', 'payment-recorded',
  'payment-reversed',
];
