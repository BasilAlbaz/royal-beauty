// Lightweight dependency-free SVG charts (RTL aware)
import { moneyK, esc } from './format.js';

/**
 * Smooth area/line chart. Time flows right → left to match RTL reading.
 * data: [{ label, value, ... }]
 */
export function areaChart(data, opts = {}) {
  const { height = 230, valueKey = 'value', labelKey = 'label', color = '#C6A15B', format = moneyK, tipFormat = null } = opts;
  if (!data || !data.length) return `<div class="empty small">لا توجد بيانات للفترة المختارة</div>`;
  const W = 760, H = height, L = 46, R = 14, T = 18, B = 30;
  const pw = W - L - R, ph = H - T - B;
  const vals = data.map((d) => Number(d[valueKey] || 0));
  const maxRaw = Math.max(...vals, 0);
  const max = niceMax(maxRaw || 1);
  const n = data.length;
  const x = (i) => (n === 1 ? L + pw / 2 : W - R - (i / (n - 1)) * pw);
  const y = (v) => T + ph - (Math.max(0, v) / max) * ph;

  // smooth path using Catmull-Rom → cubic bezier
  const pts = data.map((d, i) => [x(i), y(Number(d[valueKey] || 0))]);
  let line = '';
  if (n === 1) line = `M${pts[0][0]},${pts[0][1]}`;
  else {
    line = `M${pts[0][0]},${pts[0][1]}`;
    for (let i = 0; i < n - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(n - 1, i + 2)];
      const c1x = p1[0] + (p2[0] - p0[0]) / 6, c1y = p1[1] + (p2[1] - p0[1]) / 6;
      const c2x = p2[0] - (p3[0] - p1[0]) / 6, c2y = p2[1] - (p3[1] - p1[1]) / 6;
      line += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
    }
  }
  const area = n === 1
    ? `M${pts[0][0]},${T + ph} L${pts[0][0]},${pts[0][1]} L${pts[0][0]},${T + ph} Z`
    : `${line} L${pts[n - 1][0].toFixed(1)},${T + ph} L${pts[0][0].toFixed(1)},${T + ph} Z`;

  const gridN = 4;
  let grid = '';
  for (let g = 0; g <= gridN; g++) {
    const gy = T + (ph / gridN) * g;
    const gv = max - (max / gridN) * g;
    grid += `<line x1="${L}" y1="${gy.toFixed(1)}" x2="${W - R}" y2="${gy.toFixed(1)}" stroke="#E8E0D3" stroke-width="1" ${g === gridN ? '' : 'stroke-dasharray="3 4"'}/>`;
    grid += `<text x="${L - 8}" y="${(gy + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="#8B8175" font-family="IBM Plex Sans Arabic, sans-serif">${esc(format(gv))}</text>`;
  }
  // X labels: thin out so they don't overlap
  const maxLabels = 8;
  const step = Math.max(1, Math.ceil(n / maxLabels));
  let xlabels = '';
  for (let i = 0; i < n; i++) {
    const show = i % step === 0 || i === n - 1;
    if (!show) continue;
    if (i === n - 1 && i % step !== 0 && (i % step) < step / 2) continue;
    xlabels += `<text x="${x(i).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="10" fill="#8B8175" font-family="IBM Plex Sans Arabic, sans-serif">${esc(data[i][labelKey])}</text>`;
  }
  // points + hit areas
  let dots = '';
  const dense = n > 20;
  data.forEach((d, i) => {
    const v = Number(d[valueKey] || 0);
    if (!dense || i === n - 1 || v > 0 && n <= 31) {
      dots += `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="${i === n - 1 ? 4 : 2.8}" fill="#FFFDF9" stroke="${color}" stroke-width="2"/>`;
    }
  });
  const colW = n > 1 ? pw / (n - 1) : pw;
  let hits = '';
  data.forEach((d, i) => {
    const v = Number(d[valueKey] || 0);
    const tip = tipFormat ? tipFormat(d) : `${d[labelKey]}: ${format(v, true)}`;
    hits += `<g class="chart-hit"><rect x="${(x(i) - colW / 2).toFixed(1)}" y="${T}" width="${colW.toFixed(1)}" height="${ph}" fill="transparent"/><title>${esc(tip)}</title></g>`;
  });

  const gid = 'grad' + Math.random().toString(36).slice(2, 8);
  return `<svg class="area-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" style="width:100%;height:${height}px;overflow:visible">
    <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${color}" stop-opacity="0.30"/><stop offset="100%" stop-color="${color}" stop-opacity="0.02"/></linearGradient></defs>
    ${grid}
    <path d="${area}" fill="url(#${gid})"/>
    <path d="${line}" fill="none" stroke="${color}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
    ${dots}
    ${xlabels}
    ${hits}
  </svg>`;
}

function niceMax(v) {
  if (v <= 0) return 1;
  const exp = Math.floor(Math.log10(v));
  const f = v / Math.pow(10, exp);
  const nf = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nf * Math.pow(10, exp);
}

/** Horizontal bar list: items [{label, value, sub?, color?}] */
export function barList(items, opts = {}) {
  const { format = (v) => String(v), color = '#C6A15B', showPct = true } = opts;
  if (!items || !items.length) return `<div class="empty small">لا توجد بيانات</div>`;
  const max = Math.max(...items.map((i) => Math.abs(Number(i.value || i.count || 0))), 1);
  const total = items.reduce((s, i) => s + Math.abs(Number(i.value || i.count || 0)), 0);
  return `<div class="bar-list">${items.map((it) => {
    const val = Number(it.value ?? it.count ?? 0);
    const w = Math.max(2, Math.round((Math.abs(val) / max) * 100));
    const hasShare = it.sharePct !== undefined && it.sharePct !== null && Number.isFinite(Number(it.sharePct));
    const share = hasShare ? Number(it.sharePct) : 0;
    return `<div class="bar-row">
      <div class="bar-top"><span class="bar-label">${esc(it.label)}</span><span class="bar-val num">${esc(format(val))}${showPct && hasShare ? ` <span class="muted tiny">· ${share.toFixed(1)}%</span>` : ''}</span></div>
      <div class="bar-track"><span class="bar-fill" style="width:${w}%;background:${it.color || color}"></span></div>
    </div>`;
  }).join('')}</div>`;
}
