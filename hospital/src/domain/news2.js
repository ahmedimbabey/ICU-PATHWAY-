// NEWS2 early warning score (Royal College of Physicians), SpO₂ Scale 1. Pure reads only.
import { vitalsFor } from './vitals.js';

export const NEWS2_BANDS = {
  low: { label: 'Low', colour: 'green', response: 'Continue routine monitoring (at least every 4–12 hours).' },
  lowMedium: { label: 'Low–medium', colour: 'amber', response: 'Urgent ward-based review: registered nurse to inform the medical team.' },
  medium: { label: 'Medium', colour: 'amber', response: 'Urgent review by a clinician skilled in acute illness; monitor at least hourly.' },
  high: { label: 'High', colour: 'red', response: 'Emergency assessment by the critical care team; continuous monitoring.' },
};

// [inclusive upper bound, points], checked in order, so a decimal between two printed ranges falls in the upper one.
const SCALES = {
  rr: [[8, 3], [11, 1], [20, 0], [24, 2], [Infinity, 3]],
  spo2: [[91, 3], [93, 2], [95, 1], [Infinity, 0]],
  sbp: [[90, 3], [100, 2], [110, 1], [219, 0], [Infinity, 3]],
  hr: [[40, 3], [50, 1], [90, 0], [110, 1], [130, 2], [Infinity, 3]],
  temp: [[35.0, 3], [36.0, 1], [38.0, 0], [39.0, 1], [Infinity, 2]],
};
const REQUIRED = [...Object.keys(SCALES), 'gcs'];
const points = (field, value) => SCALES[field].find(([upper]) => value <= upper)[1];

// null unless the set is complete: NEWS2 is not valid on a partial set.
export function news2(set) {
  if (!REQUIRED.every(f => Number.isFinite(set?.[f]))) return null;
  const parts = {
    rr: points('rr', set.rr),
    spo2: points('spo2', set.spo2),
    o2: set.o2 ? 2 : 0,
    sbp: points('sbp', set.sbp),
    hr: points('hr', set.hr),
    consciousness: set.gcs < 15 ? 3 : 0,
    temp: points('temp', set.temp),
  };
  const total = Object.values(parts).reduce((a, b) => a + b, 0);
  const band = total >= 7 ? 'high' : total >= 5 ? 'medium' : Object.values(parts).includes(3) ? 'lowMedium' : 'low';
  return { total, band, parts };
}

// Score of the most recent complete set; trend is against the complete set before it.
// newerIncompleteAt: time of the newest set when it is incomplete, so the score shown is not the latest reading.
export function latestNews2(db, patientId) {
  const sets = vitalsFor(db, patientId).map(v => ({ at: v.at, score: news2(v) }));
  const scored = sets.filter(x => x.score);
  const last = scored.at(-1);
  if (!last) return null;
  const prev = scored.at(-2);
  const diff = prev ? last.score.total - prev.score.total : null;
  const trend = diff === null ? null : diff > 0 ? 'up' : diff < 0 ? 'down' : 'same';
  const newest = sets.at(-1);
  return { score: last.score, at: last.at, trend, newerIncompleteAt: newest.score ? null : newest.at };
}
