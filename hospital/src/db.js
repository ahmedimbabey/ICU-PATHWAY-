const STORAGE_KEY = 'hospital-prototype:v1';

export const emptyState = () => ({ version: 1, seq: 0, patients: [], notes: [], vitals: [], orders: [], doses: [], bundleInstances: [], ticks: [], events: [], audit: [] });

export function createDb({ storage, now, seed }) {
  let state;
  let saveError = null;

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
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.version === 1) return parsed;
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
    commit(actor, action, patientId, summary, mutate) {
      const live = state;
      const draft = structuredClone(live);
      state = draft; // so db.id() inside mutate advances the draft's counter
      let result;
      try {
        result = mutate(draft);
        draft.audit.push({
          id: db.id('a'),
          at: now().toISOString(),
          actor: { name: actor.name, role: actor.role },
          action,
          patientId: (typeof patientId === 'function' ? patientId(result) : patientId) ?? null,
          summary,
        });
      } catch (e) {
        state = live;
        throw e;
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
