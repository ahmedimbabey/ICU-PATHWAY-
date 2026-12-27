const STORAGE_KEY = 'hospital-prototype:v1';

export const emptyState = () => ({ version: 4, seq: 0, patients: [], notes: [], vitals: [], orders: [], doses: [], bundleInstances: [], ticks: [], events: [], audit: [], staff: [], drafts: [], handoverNotes: [], fluids: [], ventSettings: [], infusionRates: [], obsOverrides: [], escalations: [], riskAssessments: [], consents: [], procedures: [] });

const isValid = s => Object.entries(emptyState()).every(([k, v]) =>
  Array.isArray(v) ? Array.isArray(s[k]) : k !== 'seq' || (typeof s.seq === 'number' && Number.isFinite(s.seq)));

// `rollback: false` is for building sample data only: commits change the state in place instead of on a
// clone, so a throwing `mutate` leaves its partial changes behind. It is much faster.
export function createDb({ storage, now, seed, rollback = true }) {
  let state;
  let saveError = null;
  let committing = false;

  const save = () => {
    if (!storage) { saveError = null; return; }
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(state));
      saveError = null;
    } catch (e) {
      saveError = `Could not save: ${e?.message || e?.name || 'storage unavailable'}`;
    }
  };

  const load = () => {
    if (!storage) return null;
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (raw == null) return null;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.version === emptyState().version && isValid(parsed)) return parsed;
    } catch (e) {
      if (!(e instanceof SyntaxError)) saveError = `Could not read storage: ${e?.message}`;
    }
    return null;
  };

  state = load();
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
