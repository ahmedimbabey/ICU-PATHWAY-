// Who pays what of an invoice: the insurer's cover on each line, held to pre-approved amounts and the policy cap
// across all of a record's invoices, and the patient the rest. Pure: it reads only what it is given.
//
// The limits are cumulative over the record's standing invoices, so a later correction is shared out as if every
// line had been on one invoice. For that each invoice keeps, besides its two shares:
// - `scopeParts[scope]`: the sum of the insurer parts of its lines in that scope (step 1, before any limit);
// - `scopeInsurer[scope]`: what the insurer was given for that scope after the scope limit;
// - `insurerBeforeCap`: the insurer's total after the scope limits, before the policy cap.
// `insurerShare` is the insurer's total after both limits. Keys are present only for scopes with an applying
// pre-approval and lines on that invoice.

const sum = (list, of) => list.reduce((total, x) => total + of(x), 0);

// The cover share in whole EGP, halves up; a negative amount mirrors its positive.
export const insurerPartOf = (amount, coverPct) =>
  Math.sign(amount) * Math.round(Math.abs(amount) * coverPct / 100);

// The lines a pre-approval scope covers: an operation's case lines and case supplies, or one ICU stay's bed days.
export function inScope(line, scope) {
  const [kind, id] = scope.split('|');
  if (kind === 'case') return line.caseId === id;
  if (kind === 'icu') return line.code === 'bed:icu' && line.stayFrom === id;
  return false;
}

// What the insurer may be given for a scope in all: an undecided or declined answer gives nothing.
const scopeAllowance = record => (record.status === 'approved' || record.status === 'partial' ? record.approved : 0);

// What this invoice moves to the patient so that the insurer's running total is the lesser of `limit` and what it
// would be given unlimited. Negative when an earlier excess comes back to the patient.
const excessOver = (limit, earlierUnlimited, earlierGiven, now) =>
  now - (Math.min(limit, earlierUnlimited + now) - earlierGiven);

// `lines` have `amount`, `code`, `caseId` and `stayFrom`. `preapprovals` have `scope`, `status`, `approved`, `applies`
// and `label`; only those that apply (the current insurer's) count. `earlier` are the record's earlier invoices that
// stand, with the fields described above (missing ones count as 0).
export function split(lines, insurance, preapprovals, earlier) {
  const insured = insurance.type === 'insured';
  const out = lines.map(l => ({ ...l, insurerPart: insured ? insurerPartOf(l.amount, insurance.coverPct) : 0 }));
  const total = sum(out, l => l.amount);
  const adjustments = [];
  const scopeParts = {};
  const scopeInsurer = {};
  let insurerShare = sum(out, l => l.insurerPart);
  if (insured) {
    for (const record of preapprovals.filter(p => p.applies)) {
      const own = out.filter(l => inScope(l, record.scope));
      if (!own.length) continue;
      const { scope } = record;
      const parts = sum(own, l => l.insurerPart);
      const excess = excessOver(scopeAllowance(record), sum(earlier, i => i.scopeParts?.[scope] ?? 0),
        sum(earlier, i => i.scopeInsurer?.[scope] ?? 0), parts);
      if (excess) adjustments.push({ label: `Above pre-approved amount — ${record.label}`, amount: excess });
      scopeParts[scope] = parts;
      scopeInsurer[scope] = parts - excess;
      insurerShare -= excess;
    }
  }
  const insurerBeforeCap = insurerShare;
  if (insured && insurance.cap !== null && insurance.cap !== undefined) {
    const excess = excessOver(insurance.cap, sum(earlier, i => i.insurerBeforeCap ?? 0),
      sum(earlier, i => i.insurerShare), insurerBeforeCap);
    if (excess) adjustments.push({ label: 'Above policy limit', amount: excess });
    insurerShare -= excess;
  }
  return {
    lines: out, adjustments, total, insurerShare, patientShare: total - insurerShare, scopeParts, scopeInsurer,
    insurerBeforeCap,
  };
}
