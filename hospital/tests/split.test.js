import { test } from 'node:test';
import assert from 'node:assert/strict';
import { split, insurerPartOf } from '../src/domain/split.js';

const INSURED = { type: 'insured', insurerId: 'ins-nile', insurerName: 'Nile Health Assurance', policyNo: 'NH-12345', coverPct: 80, cap: null };
const insured = patch => ({ ...INSURED, ...patch });
const line = (amount, extra = {}) => ({ key: `k|${amount}`, code: 'lab:CBC', amount, caseId: null, stayFrom: null, ...extra });
const CASE = 'case|c-1';
const ICU = 'icu|2026-12-20T06:00:00.000Z';
const caseLine = amount => line(amount, { key: `case|c-1|${amount}`, code: 'op:x', caseId: 'c-1' });
const icuLine = (amount, stayFrom = '2026-12-20T06:00:00.000Z') =>
  line(amount, { key: `bed:icu|${stayFrom}`, code: 'bed:icu', stayFrom });
const pa = (scope, status, approved, applies = true) =>
  ({ scope, status, approved, applies, label: scope === CASE ? 'Appendicectomy — 2026-12-22' : 'ICU stay from 2026-12-20' });

test('the insurer part is the cover share, whole EGP, halves up, negatives mirrored', () => {
  const out = split([line(1001)], insured(), [], []);
  assert.deepEqual([out.lines[0].insurerPart, out.insurerShare, out.patientShare, out.total], [801, 801, 200, 1001]);
  assert.deepEqual(out.adjustments, []);
  assert.equal(insurerPartOf(1001, 50), 501);
  assert.equal(insurerPartOf(-1001, 50), -501);
  assert.equal(insurerPartOf(0, 80), 0);
  const mixed = split([line(1001), line(-1001)], insured({ coverPct: 50 }), [], []);
  assert.deepEqual(mixed.lines.map(l => l.insurerPart), [501, -501]);
  assert.deepEqual([mixed.total, mixed.insurerShare, mixed.patientShare], [0, 0, 0]);
});

test('the input lines are not changed', () => {
  const lines = [line(1000)];
  split(lines, insured(), [], []);
  assert.equal('insurerPart' in lines[0], false);
});

test('a scope gives the insurer at most its approved amount; the excess is the patient\'s', () => {
  const out = split([caseLine(7000), line(1000)], insured({ coverPct: 100 }), [pa(CASE, 'approved', 5000)], []);
  assert.deepEqual(out.lines.map(l => l.insurerPart), [7000, 1000]);
  assert.deepEqual(out.adjustments, [{ label: 'Above pre-approved amount — Appendicectomy — 2026-12-22', amount: 2000 }]);
  assert.deepEqual([out.total, out.insurerShare, out.patientShare], [8000, 6000, 2000]);
  assert.deepEqual(out.scopeInsurer, { [CASE]: 5000 });
  assert.deepEqual([out.scopeParts, out.insurerBeforeCap], [{ [CASE]: 7000 }, 6000]);
});

test('what earlier invoices gave a scope counts against its approved amount', () => {
  const out = split([caseLine(3000)], insured({ coverPct: 100 }), [pa(CASE, 'approved', 5000)],
    [{ insurerShare: 4000, insurerBeforeCap: 4000, scopeParts: { [CASE]: 4000 }, scopeInsurer: { [CASE]: 4000 } }]);
  assert.deepEqual(out.adjustments, [{ label: 'Above pre-approved amount — Appendicectomy — 2026-12-22', amount: 2000 }]);
  assert.equal(out.insurerShare, 1000);
  assert.deepEqual(out.scopeInsurer, { [CASE]: 1000 });
});

test('a partial approval limits the scope to the approved amount', () => {
  const out = split([caseLine(10000)], insured(), [pa(CASE, 'partial', 3000)], []);
  assert.deepEqual(out.adjustments, [{ label: 'Above pre-approved amount — Appendicectomy — 2026-12-22', amount: 5000 }]);
  assert.deepEqual([out.insurerShare, out.patientShare], [3000, 7000]);
});

test('a declined or undecided pre-approval gives the insurer nothing for its scope', () => {
  for (const [status, approved] of [['declined', 0], ['requested', null]]) {
    const out = split([caseLine(10000), line(1000)], insured(), [pa(CASE, status, approved)], []);
    assert.deepEqual(out.adjustments, [{ label: 'Above pre-approved amount — Appendicectomy — 2026-12-22', amount: 8000 }]);
    assert.deepEqual([out.insurerShare, out.patientShare], [800, 10200]);
    assert.deepEqual(out.scopeInsurer, { [CASE]: 0 });
  }
});

test('a pre-approval of another insurer is ignored; a scope with no record has normal cover', () => {
  const out = split([caseLine(10000), icuLine(6000)], insured(), [pa(CASE, 'declined', 0, false)], []);
  assert.deepEqual(out.adjustments, []);
  assert.deepEqual([out.insurerShare, out.patientShare], [12800, 3200]);
  assert.deepEqual(out.scopeInsurer, {});
});

test('an ICU scope holds only the ICU bed days of that stay', () => {
  const lines = [icuLine(12000), icuLine(6000, '2026-12-25T06:00:00.000Z'), line(500)];
  const out = split(lines, insured({ coverPct: 100 }), [pa(ICU, 'approved', 10000)], []);
  assert.deepEqual(out.adjustments, [{ label: 'Above pre-approved amount — ICU stay from 2026-12-20', amount: 2000 }]);
  assert.deepEqual(out.scopeInsurer, { [ICU]: 10000 });
  assert.equal(out.insurerShare, 16500);
});

test('a scope with no lines on this invoice is left alone', () => {
  const out = split([line(1000)], insured(), [pa(CASE, 'declined', 0)], []);
  assert.deepEqual(out.adjustments, []);
  assert.deepEqual(out.scopeInsurer, {});
});

test('the policy cap counts earlier invoices, after the scope limits', () => {
  const ins = insured({ coverPct: 100, cap: 10000 });
  const first = split([line(8000)], ins, [], []);
  assert.deepEqual([first.insurerShare, first.adjustments], [8000, []]);
  const second = split([line(5000)], ins, [], [first]);
  assert.deepEqual(second.adjustments, [{ label: 'Above policy limit', amount: 3000 }]);
  assert.deepEqual([second.insurerShare, second.patientShare], [2000, 3000]);
  const third = split([line(1000)], ins, [], [first, second]);
  assert.deepEqual([third.insurerShare, third.patientShare], [0, 1000]);
  const both = split([caseLine(9000), line(4000)], ins, [pa(CASE, 'approved', 7000)], []);
  assert.deepEqual(both.adjustments, [
    { label: 'Above pre-approved amount — Appendicectomy — 2026-12-22', amount: 2000 },
    { label: 'Above policy limit', amount: 1000 },
  ]);
  assert.deepEqual([both.insurerShare, both.patientShare], [10000, 3000]);
});

test('self-pay puts everything on the patient', () => {
  const out = split([caseLine(7000), line(1001)], { type: 'self' }, [pa(CASE, 'approved', 100)], []);
  assert.deepEqual(out.lines.map(l => l.insurerPart), [0, 0]);
  assert.deepEqual(out.adjustments, []);
  assert.deepEqual([out.total, out.insurerShare, out.patientShare], [8001, 0, 8001]);
  assert.deepEqual(out.scopeInsurer, {});
});

// Shares summed over invoices: the limits hold over the record as if every line were on one invoice.
const totals = invoices => ({
  insurer: invoices.reduce((t, i) => t + i.insurerShare, 0),
  patient: invoices.reduce((t, i) => t + i.patientShare, 0),
});

test('a fall in a capped scope returns the earlier excess to the patient, not the insurer', () => {
  const pas = [pa(CASE, 'approved', 5000)];
  const first = split([caseLine(8750)], insured(), pas, []);
  assert.deepEqual([first.insurerShare, first.patientShare, first.scopeParts], [5000, 3750, { [CASE]: 7000 }]);
  const second = split([caseLine(-1250)], insured(), pas, [first]);
  assert.equal(second.lines[0].insurerPart, -1000);
  assert.deepEqual(second.adjustments, [{ label: 'Above pre-approved amount — Appendicectomy — 2026-12-22', amount: -1000 }]);
  assert.deepEqual([second.insurerShare, second.patientShare, second.scopeInsurer], [0, -1250, { [CASE]: 0 }]);
  assert.deepEqual(totals([first, second]), { insurer: 5000, patient: 2500 });
  const third = split([caseLine(-2500)], insured(), pas, [first, second]); // parts now 4,000: under the approval
  assert.deepEqual(third.adjustments, [{ label: 'Above pre-approved amount — Appendicectomy — 2026-12-22', amount: -1000 }]);
  assert.deepEqual(totals([first, second, third]), { insurer: 4000, patient: 1000 });
});

test('a fall after the policy cap returns the earlier excess to the patient, not the insurer', () => {
  const ins = insured({ cap: 5000 });
  const first = split([line(8750)], ins, [], []);
  assert.deepEqual([first.insurerShare, first.insurerBeforeCap, first.adjustments],
    [5000, 7000, [{ label: 'Above policy limit', amount: 2000 }]]);
  const second = split([line(-1250)], ins, [], [first]);
  assert.deepEqual(second.adjustments, [{ label: 'Above policy limit', amount: -1000 }]);
  assert.deepEqual([second.insurerShare, second.patientShare], [0, -1250]);
  assert.deepEqual(totals([first, second]), { insurer: 5000, patient: 2500 });
});
