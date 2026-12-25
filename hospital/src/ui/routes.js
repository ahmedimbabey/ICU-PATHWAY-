// Route table. Later tasks add a view with one call: registerRoute('/queue/:dept', view)
// Patterns are hash paths without '#', e.g. '/unit/:unit'; ':name' segments become params.
// A view is (ctx, root, params) => void, with ctx = { db, actor }.
// Views flagged `placeholder = true` render "Coming next" and do not count as existing
// (hasRoute) when choosing a role's default page.
const table = [];

export function registerRoute(pattern, view) {
  const parts = pattern.split('/').filter(Boolean);
  const i = table.findIndex(r => r.pattern === pattern);
  const entry = { pattern, parts, view };
  if (i >= 0) table[i] = entry; else table.push(entry);
}

function match(entry, path) {
  const segs = path.split('/').filter(Boolean).map(s => { try { return decodeURIComponent(s); } catch { return s; } });
  if (segs.length !== entry.parts.length) return null;
  const params = {};
  for (let i = 0; i < segs.length; i++) {
    const p = entry.parts[i];
    if (p.startsWith(':')) params[p.slice(1)] = segs[i];
    else if (p !== segs[i]) return null;
  }
  return params;
}

export function resolve(path) {
  for (const entry of table) {
    const params = match(entry, path);
    if (params) return { view: entry.view, params };
  }
  return null;
}

export const hasRoute = path => { const r = resolve(path); return !!r && !r.view.placeholder; };
