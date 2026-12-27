// Who pays what of an invoice: the insurer's cover on each line, held to pre-approved amounts and the policy cap
// across all of a record's invoices, and the patient the rest. Pure: it reads only what it is given.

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

// What the insurer may still be given for a scope: an undecided or declined answer gives nothing.
const scopeAllowance = record => (record.status === 'approved' || record.status === 'partial' ? record.approved : 0);

// `lines` have `amount`, `code`, `caseId` and `stayFrom`. `preapprovals` have `scope`, `status`, `approved`, `applies`
// and `label`; only those that apply (the current insurer's) count. `earlier` are the record's earlier invoices that
// stand, with their `insurerShare` and `scopeInsurer` (what each scope gave the insurer).
export function split(lines, insurance, preapprovals, earlier) {
  const insured = insurance.type === 'insured';
  const out = lines.map(l => ({ ...l, insurerPart: insured ? insurerPartOf(l.amount, insurance.coverPct) : 0 }));
  const total = sum(out, l => l.amount);
  const adjustments = [];
  const scopeInsurer = {};
  let insurerShare = sum(out, l => l.insurerPart);
  if (insured) {
    for (const record of preapprovals.filter(p => p.applies)) {
      const own = out.filter(l => inScope(l, record.scope));
      if (!own.length) continue;
      const given = sum(earlier, i => i.scopeInsurer?.[record.scope] ?? 0);
      const limit = Math.max(0, scopeAllowance(record) - given);
      const parts = sum(own, l => l.insurerPart);
      const excess = Math.max(0, parts - limit);
      if (excess) adjustments.push({ label: `Above pre-approved amount — ${record.label}`, amount: excess });
      scopeInsurer[record.scope] = parts - excess;
      insurerShare -= excess;
    }
    if (insurance.cap !== null && insurance.cap !== undefined) {
      const limit = Math.max(0, insurance.cap - sum(earlier, i => i.insurerShare));
      const excess = Math.max(0, insurerShare - limit);
      if (excess) adjustments.push({ label: 'Above policy limit', amount: excess });
      insurerShare -= excess;
    }
  }
  return { lines: out, adjustments, total, insurerShare, patientShare: total - insurerShare, scopeInsurer };
}
