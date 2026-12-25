// lineChart(points, { label, low, high, width, height }) → SVGSVGElement. Pure: builds SVG with createElementNS.
const NS = 'http://www.w3.org/2000/svg';
const s = (tag, attrs = {}, text) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  if (text != null) n.textContent = text;
  return n;
};

export function lineChart(points, { label, low = null, high = null, width = 320, height = 120 } = {}) {
  const svg = s('svg', { viewBox: `0 0 ${width} ${height}`, width, height, class: 'linechart', role: 'img', 'aria-label': label });
  svg.append(s('title', {}, label));
  if (points.length < 2) {
    svg.append(s('text', { x: width / 2, y: height / 2, 'text-anchor': 'middle', class: 'chart-empty' }, 'Not enough data'));
    return svg;
  }
  const pad = { l: 34, r: 8, t: 18, b: 8 };
  const ts = points.map(p => p.t.getTime());
  const vs = points.map(p => p.v);
  let lo = Math.min(...vs, ...(low != null ? [low] : []));
  let hi = Math.max(...vs, ...(high != null ? [high] : []));
  if (lo === hi) { lo -= 1; hi += 1; }
  const margin = (hi - lo) * 0.1;
  lo -= margin; hi += margin;
  const t0 = Math.min(...ts), t1 = Math.max(...ts);
  const x = t => pad.l + (t1 === t0 ? 0 : (t - t0) / (t1 - t0)) * (width - pad.l - pad.r);
  const y = v => pad.t + (1 - (v - lo) / (hi - lo)) * (height - pad.t - pad.b);
  const num = n => (Math.round(n * 100) / 100).toString();

  const bandTop = high == null ? pad.t : y(high);
  const bandBottom = low == null ? height - pad.b : y(low);
  svg.append(s('rect', { class: 'band', x: pad.l, y: bandTop, width: width - pad.l - pad.r, height: Math.max(0, bandBottom - bandTop) }));
  svg.append(s('text', { x: 2, y: 12, class: 'chart-label' }, label));
  svg.append(s('text', { x: pad.l - 3, y: pad.t + 4, 'text-anchor': 'end', class: 'chart-axis' }, num(hi)));
  svg.append(s('text', { x: pad.l - 3, y: height - pad.b, 'text-anchor': 'end', class: 'chart-axis' }, num(lo)));
  svg.append(s('polyline', { class: 'line', fill: 'none', points: points.map(p => `${num(x(p.t.getTime()))},${num(y(p.v))}`).join(' ') }));
  for (const p of points) {
    const out = (low != null && p.v < low) || (high != null && p.v > high);
    const c = s('circle', { class: out ? 'pt out' : 'pt', cx: num(x(p.t.getTime())), cy: num(y(p.v)), r: out ? 4.5 : 3 });
    c.append(s('title', {}, `${p.v}${out ? ' (out of range)' : ''}`));
    svg.append(c);
  }
  return svg;
}
