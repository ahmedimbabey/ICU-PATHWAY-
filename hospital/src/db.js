export const STORAGE_KEY = 'hospital-prototype:v1';

export const emptyState = () => ({ version: 9, seq: 0, patients: [], notes: [], vitals: [], orders: [], doses: [], bundleInstances: [], ticks: [], events: [], audit: [], staff: [], drafts: [], handoverNotes: [], fluids: [], ventSettings: [], infusionRates: [], obsOverrides: [], escalations: [], riskAssessments: [], consents: [], procedures: [], cases: [], histology: [], specimens: [], histologySeq: {}, prices: [], stock: {}, stockMin: {}, supplyUses: [], equipment: [], preapprovals: [], voids: [], manualLines: [], invoices: [], payments: [], invoiceSeq: {}, receiptSeq: {}, anaesthetics: [] });

const isPlainObject = v => !!v && typeof v === 'object' && !Array.isArray(v);
const isValid = s => Object.entries(emptyState()).every(([k, v]) => {
  if (Array.isArray(v)) return Array.isArray(s[k]);
  if (isPlainObject(v)) return isPlainObject(s[k]);
  return k !== 'seq' || (typeof s.seq === 'number' && Number.isFinite(s.seq));
});

// `rollback: false` is for building sample data only: commits change the state in place instead of on a
// clone, so a throwing `mutate` leaves its partial changes behind. It is much faster.
export function createDb({ storage, now, seed, rollback = true }) {
  let state;
  let saveError = null;
  let committing = false;
  // The stored text this db last read or wrote: its revision. Anything else there was saved elsewhere, such
  // as by another tab. (The text itself, as `seq` can come round again after a reset.)
  let revision = null;

  const save = () => {
    if (!storage) { saveError = null; return; }
    try {
      const raw = JSON.stringify(state);
      storage.setItem(STORAGE_KEY, raw);
      revision = raw;
      saveError = null;
    } catch (e) {
      saveError = `Could not save: ${e?.message || e?.name || 'storage unavailable'}`;
    }
  };

  const read = () => {
    if (!storage) return null;
    try {
      return storage.getItem(STORAGE_KEY);
    } catch (e) {
      saveError = `Could not read storage: ${e?.message}`;
      return null;
    }
  };

  // The stored text as a state, or null if it is missing, damaged or from another version.
  const parse = raw => {
    if (raw == null) return null;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.version === emptyState().version && isValid(parsed)) return parsed;
    } catch (e) {
      if (!(e instanceof SyntaxError)) throw e;
    }
    return null;
  };

  revision = read();
  state = parse(revision);
  const loadError = saveError;
  if (!state) {
    state = seed(now());
    save();
    if (loadError && !saveError) saveError = loadError;
  }

  const db = {
    get state() { return state; },
    get saveError() { return saveError; },
    now,
    // Takes up what was saved elsewhere since this db last read or wrote. True when the state changed; what
    // cannot be read as a state is left to be overwritten by the next save.
    reload() {
      const raw = read();
      if (raw === revision) return false;
      const stored = parse(raw);
      if (!stored) return false;
      state = stored;
      revision = raw;
      return true;
    },
    id(prefix) {
      state.seq += 1;
      return `${prefix}-${state.seq}`;
    },
    // Adds one audit entry. Must run inside a commit; commit() already logs its own action.
    log(actor, action, patientId, summary) {
      if (!committing) throw new Error('log() must be called inside commit');
      state.audit.push({
        id: db.id('a'),
        at: now().toISOString(),
        actor: { name: actor.name, role: actor.role },
        action,
        patientId,
        summary,
      });
    },
    // `mutate(draft, afterLog)`: what is passed to afterLog() runs once this action has been logged, still
    // inside the commit, so that its audit entries follow this one.
    commit(actor, action, patientId, summary, mutate) {
      // The caller's checks ran against a state that is out of date: save nothing.
      if (db.reload()) throw new Error('Changed in another tab — reloaded');
      const live = state;
      const draft = rollback ? structuredClone(live) : live;
      state = draft; // so db.id() inside mutate advances the draft's counter
      let result;
      const followUps = [];
      committing = true;
      try {
        result = mutate(draft, fn => followUps.push(fn));
        db.log(actor, action, (typeof patientId === 'function' ? patientId(result) : patientId) ?? null, summary);
        followUps.forEach(fn => fn());
      } catch (e) {
        state = live;
        throw e;
      } finally {
        committing = false;
      }
      save();
      return result;
    },
    reset() {
      state = seed(now());
      save();
    },
  };
  return db;
}
