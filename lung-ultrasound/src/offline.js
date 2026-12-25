import { CLIP_FILES } from './clips.js';

// Same name as CLIP_CACHE in ../../sw.js, which plays the saved clips.
const CLIP_CACHE = 'icu-pathways-clips';

// Saves the patient clips on this device the first time the simulator is opened.
// They are not part of the app's own precache, so people who only use the pathways never download them.
export async function saveClips(note) {
  if (!('caches' in window) || !('serviceWorker' in navigator)) return;
  if (navigator.connection && navigator.connection.saveData) return;
  try {
    const cache = await caches.open(CLIP_CACHE);
    for (const file of CLIP_FILES) {
      if (await cache.match(file)) continue;
      note.textContent = 'Saving the real clips for offline use…';
      await cache.add(file);
    }
    note.textContent = 'The real clips are saved on this device for offline use.';
  } catch {
    note.textContent = 'Some real clips are not saved for offline use yet. Open this page online to try again.';
  }
}
