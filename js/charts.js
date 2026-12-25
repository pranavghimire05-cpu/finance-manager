// Dependency-free SVG charts. Output is an HTML string.
// Colors come from CSS classes (the page CSP blocks inline styles), and
// hover data is stored in a data attribute for one shared pointer handler.

const esc = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#039;");
const f1 = (n) => (Math.round(n * 10) / 10).toString();

/** Rs. 1.2L / 45k style labels used on axes. */
export function compact(n) {
  const a = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (a >= 1e7) return `${sign}${(a / 1e7).toFixed(a >= 1e8 ? 0 : 1).replace(/\.0$/, "")}Cr`;
  if (a >= 1e5) return `${sign}${(a / 1e5).toFixed(a >= 1e6 ? 0 : 1).replace(/\.0$/, "")}L`;
  if (a >= 1e3) return `${sign}${(a / 1e3).toFixed(a >= 1e4 ? 0 : 1).replace(/\.0$/, "")}k`;
  return `${sign}${Math.round(a)}`;
}

function niceScale(min, max, ticks = 4) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 1, step: 0.25 };
  if (min === max) { max = min + 1; min -= 1; }
  const span = max - min;
  const raw = span / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
  return { min: Math.floor(min / step) * step, max: Math.ceil(max / step) * step, step };
}

function frame(W, H, pad) {
  return { W, H, l: pad.l, r: W - pad.r, t: pad.t, b: H - pad.b, w: W - pad.l - pad.r, h: H - pad.t - pad.b };
}

/**
 * series: [{ pts: [[x, y], ...], cls, dashed, area, step, dots, name }]
 * bands:  [{ pts: [[x, lo, hi], ...], cls }]
 * xTicks: [{ x, label }]     markers: [{ x, label, cls }]
 * hover:  { xs: [x...], title: (x) => string, lines: (x) => [[name, text, cls], ...] }
 */
export function lineChart({
  W = 340, H = 210, series, bands = [], xTicks = [], markers = [],
  yFmt = compact, zero = false, label = "Chart", hover = null, nowX = null,
}) {
  const pad = { l: 38, r: 10, t: 12, b: 24 };
  const g = frame(W, H, pad);
  const allX = [];
  const allY = [];
  for (const s of series) for (const [x, y] of s.pts) { allX.push(x); allY.push(y); }
  for (const b of bands) for (const [x, lo, hi] of b.pts) { allX.push(x); allY.push(lo, hi); }
  if (!allX.length) return `<div class="chart-empty">Not enough data yet</div>`;
  let xmin = Math.min(...allX);
  let xmax = Math.max(...allX);
  if (xmin === xmax) xmax = xmin + 1;
  let ymin = Math.min(...allY, zero ? 0 : Infinity);
  let ymax = Math.max(...allY, zero ? 0 : -Infinity);
  const pad10 = (ymax - ymin) * 0.06 || 1;
  const sc = niceScale(zero && ymin >= 0 ? 0 : ymin - pad10, ymax + pad10, 4);
  ymin = sc.min; ymax = sc.max;
  const X = (x) => g.l + ((x - xmin) / (xmax - xmin)) * g.w;
  const Y = (y) => g.b - ((y - ymin) / (ymax - ymin)) * g.h;

  let svg = `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}" preserveAspectRatio="xMidYMid meet">`;
  svg += `<defs>`;
  series.forEach((s, i) => {
    if (s.area) {
      svg += `<linearGradient id="ga${label.length}${i}${W}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="stop-${s.cls}" stop-opacity="0.38"/><stop offset="1" class="stop-${s.cls}" stop-opacity="0"/></linearGradient>`;
    }
  });
  svg += `</defs>`;
  for (let v = ymin; v <= ymax + sc.step / 2; v += sc.step) {
    const y = Y(v);
    svg += `<line class="ch-grid" x1="${g.l}" x2="${g.r}" y1="${f1(y)}" y2="${f1(y)}"/>`;
    svg += `<text class="ch-ytick" x="${g.l - 6}" y="${f1(y + 3.5)}" text-anchor="end">${esc(yFmt(v))}</text>`;
  }
  if (ymin < 0 && ymax > 0) svg += `<line class="ch-zero" x1="${g.l}" x2="${g.r}" y1="${f1(Y(0))}" y2="${f1(Y(0))}"/>`;
  for (const t of xTicks) {
    if (t.x < xmin || t.x > xmax) continue;
    svg += `<text class="ch-xtick" x="${f1(X(t.x))}" y="${H - 6}" text-anchor="middle">${esc(t.label)}</text>`;
  }
  if (nowX !== null && nowX >= xmin && nowX <= xmax) {
    svg += `<line class="ch-now" x1="${f1(X(nowX))}" x2="${f1(X(nowX))}" y1="${g.t}" y2="${g.b}"/>`;
    svg += `<text class="ch-nowlabel" x="${f1(X(nowX) + 4)}" y="${g.t + 9}">Today</text>`;
  }
  for (const b of bands) {
    const up = b.pts.map(([x, , hi]) => `${f1(X(x))},${f1(Y(hi))}`);
    const dn = [...b.pts].reverse().map(([x, lo]) => `${f1(X(x))},${f1(Y(lo))}`);
    svg += `<polygon class="ch-band ${b.cls || "band-a"}" points="${up.concat(dn).join(" ")}"/>`;
  }
  series.forEach((s, i) => {
    if (!s.pts.length) return;
    let d = "";
    s.pts.forEach(([x, y], k) => {
      if (s.step && k > 0) d += ` L${f1(X(x))},${f1(Y(s.pts[k - 1][1]))}`;
      d += `${k === 0 ? "M" : " L"}${f1(X(x))},${f1(Y(y))}`;
    });
    if (s.area) {
      const first = s.pts[0];
      const lastPt = s.pts[s.pts.length - 1];
      svg += `<path class="ch-area" fill="url(#ga${label.length}${i}${W})" d="${d} L${f1(X(lastPt[0]))},${g.b} L${f1(X(first[0]))},${g.b} Z"/>`;
    }
    svg += `<path class="ch-line line-${s.cls}${s.dashed ? " dashed" : ""}" d="${d}"/>`;
    if (s.dots) {
      for (const [x, y] of s.pts) svg += `<circle class="ch-dot dot-${s.cls}" cx="${f1(X(x))}" cy="${f1(Y(y))}" r="3"/>`;
    }
  });
  for (const m of markers) {
    if (m.x < xmin || m.x > xmax) continue;
    svg += `<line class="ch-marker ${m.cls || ""}" x1="${f1(X(m.x))}" x2="${f1(X(m.x))}" y1="${g.t}" y2="${g.b}"/>`;
  }
  svg += `<line class="ch-cursor" x1="0" x2="0" y1="${g.t}" y2="${g.b}" visibility="hidden"/>`;
  svg += `</svg>`;

  let data = "";
  if (hover) {
    const entries = hover.xs.map((x) => ({
      px: Number(f1(X(x))), t: hover.title(x), l: hover.lines(x),
    }));
    data = ` data-hover="${esc(JSON.stringify({ W, entries }))}"`;
  }
  return `<div class="chart"${data}>${svg}<div class="chart-tip" hidden></div></div>`;
}

/** bars: [{ label, value, cls, partial }], forecast bars use cls "fc". */
export function barChart({
  W = 340, H = 200, bars, trend = null, ref = null, yFmt = compact, label = "Bar chart", hoverTitle = null,
}) {
  if (!bars.length) return `<div class="chart-empty">Not enough data yet</div>`;
  const pad = { l: 38, r: 8, t: 12, b: 24 };
  const g = frame(W, H, pad);
  const maxV = Math.max(...bars.map((b) => b.hi ?? b.value), ref?.y || 0, ...(trend || []).map((p) => p[1]), 1);
  const sc = niceScale(0, maxV * 1.08, 4);
  const Y = (v) => g.b - (v / sc.max) * g.h;
  const slot = g.w / bars.length;
  const bw = Math.min(30, slot * 0.64);
  let svg = `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">`;
  for (let v = 0; v <= sc.max + 1e-9; v += sc.step) {
    svg += `<line class="ch-grid" x1="${g.l}" x2="${g.r}" y1="${f1(Y(v))}" y2="${f1(Y(v))}"/>`;
    svg += `<text class="ch-ytick" x="${g.l - 6}" y="${f1(Y(v) + 3.5)}" text-anchor="end">${esc(yFmt(v))}</text>`;
  }
  const skip = Math.ceil(bars.length / Math.max(4, Math.floor(g.w / 38)));
  const entries = [];
  bars.forEach((b, i) => {
    const cx = g.l + slot * i + slot / 2;
    const y = Y(b.value);
    svg += `<rect class="ch-bar bar-${b.cls || "a"}${b.partial ? " partial" : ""}" x="${f1(cx - bw / 2)}" y="${f1(y)}" width="${f1(bw)}" height="${f1(Math.max(0, g.b - y))}" rx="5"/>`;
    if (b.hi !== undefined && b.lo !== undefined) {
      svg += `<line class="ch-whisker" x1="${f1(cx)}" x2="${f1(cx)}" y1="${f1(Y(b.hi))}" y2="${f1(Y(b.lo))}"/>`;
    }
    if (i % skip === 0 || i === bars.length - 1) {
      svg += `<text class="ch-xtick" x="${f1(cx)}" y="${H - 6}" text-anchor="middle">${esc(b.label)}</text>`;
    }
    entries.push({
      px: Number(f1(cx)),
      t: hoverTitle ? hoverTitle(b) : b.label,
      l: [[b.cls === "fc" ? "Forecast" : b.partial ? "So far" : "Total", yFmt === compact ? `Rs. ${Math.round(b.value).toLocaleString("en-IN")}` : String(b.value), b.cls || "a"]],
    });
  });
  if (ref) {
    svg += `<line class="ch-ref" x1="${g.l}" x2="${g.r}" y1="${f1(Y(ref.y))}" y2="${f1(Y(ref.y))}"/>`;
    svg += `<text class="ch-reflabel" x="${g.r}" y="${f1(Y(ref.y) - 4)}" text-anchor="end">${esc(ref.label)}</text>`;
  }
  if (trend && trend.length > 1) {
    const d = trend.map(([i, v], k) => `${k ? "L" : "M"}${f1(g.l + slot * i + slot / 2)},${f1(Y(v))}`).join(" ");
    svg += `<path class="ch-line line-trend dashed" d="${d}"/>`;
  }
  svg += `<line class="ch-cursor" x1="0" x2="0" y1="${g.t}" y2="${g.b}" visibility="hidden"/>`;
  svg += `</svg>`;
  return `<div class="chart" data-hover="${esc(JSON.stringify({ W, entries }))}">${svg}<div class="chart-tip" hidden></div></div>`;
}

/** slices: [{ label, value, cls }] */
export function donut({ size = 150, slices, center = null, label = "Breakdown" }) {
  const total = slices.reduce((s, x) => s + x.value, 0);
  if (!total) return `<div class="chart-empty">No data yet</div>`;
  const R = size / 2 - 10;
  const cx = size / 2;
  const C = 2 * Math.PI * R;
  let offset = 0;
  let svg = `<svg class="donut-svg" viewBox="0 0 ${size} ${size}" role="img" aria-label="${esc(label)}">`;
  svg += `<circle class="donut-track" cx="${cx}" cy="${cx}" r="${R}" fill="none" stroke-width="14"/>`;
  for (const s of slices) {
    const len = (s.value / total) * C;
    svg += `<circle class="donut-seg seg-${s.cls}" cx="${cx}" cy="${cx}" r="${R}" fill="none" stroke-width="14" stroke-dasharray="${f1(Math.max(0, len - 2))} ${f1(C)}" stroke-dashoffset="${f1(-offset)}" transform="rotate(-90 ${cx} ${cx})"/>`;
    offset += len;
  }
  if (center) {
    svg += `<text class="donut-top" x="${cx}" y="${cx - 2}" text-anchor="middle">${esc(center.top)}</text>`;
    svg += `<text class="donut-sub" x="${cx}" y="${cx + 15}" text-anchor="middle">${esc(center.bottom)}</text>`;
  }
  return `${svg}</svg>`;
}

export function sparkline(values, { W = 84, H = 26, cls = "a" } = {}) {
  if (values.length < 2) return `<svg class="spark" viewBox="0 0 ${W} ${H}" aria-hidden="true"></svg>`;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const d = values.map((v, i) => `${i ? "L" : "M"}${f1((i / (values.length - 1)) * (W - 4) + 2)},${f1(H - 3 - ((v - min) / span) * (H - 6))}`).join(" ");
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" aria-hidden="true"><path class="ch-line line-${cls}" d="${d}"/></svg>`;
}

/** Shared pointer handler for every .chart[data-hover]. Call once. */
export function installChartHover(root = document) {
  let active = null;
  const parse = (chart) => {
    if (chart._hover) return chart._hover;
    try { chart._hover = JSON.parse(chart.dataset.hover); } catch { chart._hover = null; }
    return chart._hover;
  };
  const hide = () => {
    if (!active) return;
    active.querySelector(".chart-tip")?.setAttribute("hidden", "");
    active.querySelector(".ch-cursor")?.setAttribute("visibility", "hidden");
    active = null;
  };
  const move = (event) => {
    const chart = event.target.closest?.(".chart[data-hover]");
    if (!chart) { hide(); return; }
    const data = parse(chart);
    if (!data?.entries?.length) return;
    if (active && active !== chart) hide();
    active = chart;
    const rect = chart.getBoundingClientRect();
    const px = ((event.clientX - rect.left) / rect.width) * data.W;
    let best = data.entries[0];
    for (const e of data.entries) if (Math.abs(e.px - px) < Math.abs(best.px - px)) best = e;
    const cursor = chart.querySelector(".ch-cursor");
    cursor.setAttribute("x1", best.px);
    cursor.setAttribute("x2", best.px);
    cursor.setAttribute("visibility", "visible");
    const tip = chart.querySelector(".chart-tip");
    tip.innerHTML = `<strong>${esc(best.t)}</strong>${best.l.map(([n, v, c]) => `<span><i class="tip-dot dot-${esc(c)}"></i>${esc(n)} <b>${esc(v)}</b></span>`).join("")}`;
    tip.removeAttribute("hidden");
    const x = (best.px / data.W) * rect.width;
    const tw = tip.offsetWidth || 120;
    tip.style.left = `${Math.min(Math.max(4, x - tw / 2), rect.width - tw - 4)}px`;
  };
  root.addEventListener("pointermove", move, { passive: true });
  root.addEventListener("pointerdown", move, { passive: true });
  root.addEventListener("pointerleave", hide);
  root.addEventListener("pointerup", (e) => { if (e.pointerType !== "mouse") setTimeout(hide, 1800); }, { passive: true });
}
