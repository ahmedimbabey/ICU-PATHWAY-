# Lung ultrasound simulator

A teaching page with 13 simulated lung, pleural and vein findings, 12 real patient clips covering 7 of them, guided BLUE-protocol cases and a quiz. No build step and no dependencies.

- `src/app.js`: simulated images, library, BLUE protocol cases and quiz.
- `src/clips.js`: the real clips with their captions, credits and licenses. See also `clips/README.md`.
- `src/offline.js`: saves the clips (about 6 MB) on the device the first time the page is opened, so they play offline. Skipped when the browser is in data-saver mode.

The page itself is saved by the app's service worker (`../sw.js`). Bump `CACHE_VERSION` there after changing any file it lists, and give a changed clip a new file name.

## Open it locally

From the repository root, run `python3 -m http.server 8000`, then open <http://localhost:8000/lung-ultrasound/>.

## Tests

```
cd lung-ultrasound && npm test            # clip credits, licenses and offline file list
node lung-ultrasound/tests/e2e/smoke.mjs  # browser check (needs Playwright + Chromium; run from the repo root)
```
