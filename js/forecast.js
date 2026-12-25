// Pure statistics and forecasting. No DOM, no storage: easy to test.
// Everything here is deterministic (seeded PRNG) so charts do not jitter.

export const DAYS_PER_MONTH = 30.4375;
const Z80 = 1.2816; // 80% interval (p10..p90)

export const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
export function stdev(a) {
  if (a.length < 2) return 0;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
}
export function quantile(sortedAsc, q) {
  if (!sortedAsc.length) return 0;
  const pos = (sortedAsc.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (pos - lo);
}
export function movingAverage(values, window = 3) {
  return values.map((_, i) => mean(values.slice(Math.max(0, i - window + 1), i + 1)));
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gaussian(rnd) {
  const u = Math.max(rnd(), 1e-12);
  const v = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Ordinary least squares with residual sigma, for prediction intervals. */
export function linearFit(xs, ys) {
  const n = xs.length;
  if (n < 2) return { slope: 0, intercept: ys[0] || 0, r2: 0, sigma: 0, n, xbar: xs[0] || 0, sxx: 0 };
  const xbar = mean(xs);
  const ybar = mean(ys);
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i += 1) {
    sxx += (xs[i] - xbar) ** 2;
    sxy += (xs[i] - xbar) * (ys[i] - ybar);
    syy += (ys[i] - ybar) ** 2;
  }
  const slope = sxx === 0 ? 0 : sxy / sxx;
  const intercept = ybar - slope * xbar;
  let sse = 0;
  for (let i = 0; i < n; i += 1) sse += (ys[i] - (intercept + slope * xs[i])) ** 2;
  const r2 = syy === 0 ? 0 : Math.max(0, 1 - sse / syy);
  const sigma = n > 2 ? Math.sqrt(sse / (n - 2)) : 0;
  return { slope, intercept, r2, sigma, n, xbar, sxx };
}

/** Prediction interval half-width at x (80% by default). */
export function predictionBand(fit, x, z = Z80) {
  if (!fit.sxx) return z * fit.sigma;
  return z * fit.sigma * Math.sqrt(1 + 1 / fit.n + (x - fit.xbar) ** 2 / fit.sxx);
}

/** Damped Holt trend smoothing. Good for short, noisy monthly series. */
export function holtForecast(values, horizon = 3, { alpha = 0.5, beta = 0.3, phi = 0.9 } = {}) {
  if (!values.length) return { level: 0, trend: 0, points: [], sigma: 0 };
  let level = values[0];
  let trend = values.length > 1 ? values[1] - values[0] : 0;
  const errors = [];
  for (let i = 1; i < values.length; i += 1) {
    const predicted = level + phi * trend;
    errors.push(values[i] - predicted);
    const prevLevel = level;
    level = alpha * values[i] + (1 - alpha) * (prevLevel + phi * trend);
    trend = beta * (level - prevLevel) + (1 - beta) * phi * trend;
  }
  const points = [];
  let damp = 0;
  for (let h = 1; h <= horizon; h += 1) {
    damp += phi ** h;
    points.push(level + damp * trend);
  }
  return { level, trend, points, sigma: stdev(errors) };
}

/**
 * Monthly series forecast (spending, income...). Blends a linear trend with
 * damped Holt. With very little data it falls back to an honest flat average
 * with a wide band instead of pretending to know a trend.
 */
export function forecastMonthly(values, horizon = 3) {
  const n = values.length;
  if (n === 0) return null;
  const avg = mean(values);
  if (n < 3) {
    const s = Math.max(stdev(values), avg * 0.15);
    return {
      method: "average", slope: 0, r2: 0, n,
      points: Array.from({ length: horizon }, (_, i) => ({
        k: i + 1, y: avg, lo: Math.max(0, avg - Z80 * s), hi: avg + Z80 * s,
      })),
    };
  }
  const fit = linearFit(values.map((_, i) => i), values);
  const holt = holtForecast(values, horizon);
  const sigma = Math.max(fit.sigma, holt.sigma, avg * 0.05);
  const points = [];
  for (let k = 1; k <= horizon; k += 1) {
    const linear = fit.intercept + fit.slope * (n - 1 + k);
    const y = Math.max(0, 0.5 * linear + 0.5 * holt.points[k - 1]);
    const half = Z80 * sigma * Math.sqrt(1 + k / n);
    points.push({ k, y, lo: Math.max(0, y - half), hi: y + half });
  }
  return { method: "trend + damped Holt", slope: fit.slope, r2: fit.r2, n, points };
}

/**
 * Net worth forecast. Blends what your history says (regression on dated
 * snapshots) with what your plan says (income minus expenses minus interest).
 * The more history there is, the more weight the empirical trend gets.
 *
 * history: [{ day: number (days since epoch day 0), y: number }]
 */
export function forecastNetWorth(history, structuralMonthly, months = 6) {
  const pts = history.filter((p) => Number.isFinite(p.day) && Number.isFinite(p.y));
  const last = pts.length ? pts[pts.length - 1] : { day: 0, y: 0 };
  const spanDays = pts.length > 1 ? pts[pts.length - 1].day - pts[0].day : 0;
  const structuralPerDay = structuralMonthly / DAYS_PER_MONTH;

  let fit = null;
  let weight = 0;
  if (pts.length >= 4 && spanDays >= 21) {
    fit = linearFit(pts.map((p) => p.day), pts.map((p) => p.y));
    weight = Math.min(1, spanDays / 180) * Math.min(1, 0.4 + fit.r2);
  }
  const perDay = fit ? weight * fit.slope + (1 - weight) * structuralPerDay : structuralPerDay;
  const floor = 0.15 * Math.abs(structuralMonthly) + 0.004 * Math.abs(last.y);
  const sigma0 = Math.max(fit ? fit.sigma : 0, floor, 1);

  const points = [];
  for (let k = 1; k <= months; k += 1) {
    const dx = k * DAYS_PER_MONTH;
    const y = last.y + perDay * dx;
    const half = Z80 * sigma0 * Math.sqrt(1 + k * 0.7);
    points.push({ k, day: last.day + dx, y, lo: y - half, hi: y + half });
  }
  const method = !fit ? "plan-based" : weight >= 0.75 ? "history-based" : "blended";
  return {
    points, perMonth: perDay * DAYS_PER_MONTH, weight, method,
    r2: fit ? fit.r2 : 0, spanDays, fit,
  };
}

/** Regression line across a historical series, for drawing a trendline. */
export function trendline(history) {
  const pts = history.filter((p) => Number.isFinite(p.day) && Number.isFinite(p.y));
  if (pts.length < 3) return null;
  const fit = linearFit(pts.map((p) => p.day), pts.map((p) => p.y));
  return {
    fit,
    from: { day: pts[0].day, y: fit.intercept + fit.slope * pts[0].day },
    to: { day: pts[pts.length - 1].day, y: fit.intercept + fit.slope * pts[pts.length - 1].day },
  };
}

/** Indexes of values far from the mean (z-score). Needs enough samples. */
export function zOutliers(values, z = 2.5, minSamples = 8) {
  if (values.length < minSamples) return [];
  const m = mean(values);
  const s = stdev(values);
  if (s === 0) return [];
  return values.map((v, i) => ({ v, i, score: (v - m) / s }))
    .filter((x) => x.score >= z).map((x) => x.i);
}

/**
 * Monte Carlo projection for a monthly investment (SIP). Lognormal monthly
 * returns, seeded so the chart is stable between renders.
 */
export function monteCarloSip({
  monthly, years, annualReturn = 0.1, annualVol = 0.15,
  runs = 600, seed = 1337, start = 0,
}) {
  const months = Math.max(1, Math.round(years * 12));
  const mu = annualReturn / 12;
  const sd = annualVol / Math.sqrt(12);
  const drift = Math.log(1 + mu) - 0.5 * sd * sd;
  const rnd = mulberry32(seed);
  const byMonth = Array.from({ length: months + 1 }, () => new Float64Array(runs));
  for (let r = 0; r < runs; r += 1) {
    let value = start;
    byMonth[0][r] = value;
    for (let m = 1; m <= months; m += 1) {
      value = (value + monthly) * Math.exp(drift + sd * gaussian(rnd));
      byMonth[m][r] = value;
    }
  }
  const p10 = [];
  const p50 = [];
  const p90 = [];
  for (let m = 0; m <= months; m += 1) {
    const sorted = Array.from(byMonth[m]).sort((a, b) => a - b);
    p10.push(quantile(sorted, 0.1));
    p50.push(quantile(sorted, 0.5));
    p90.push(quantile(sorted, 0.9));
  }
  const contributed = monthly * months + start;
  return { months, p10, p50, p90, contributed };
}

export const RISK_MODEL = {
  Safe: { annualReturn: 0.07, annualVol: 0.05 },
  Balanced: { annualReturn: 0.1, annualVol: 0.13 },
  Growth: { annualReturn: 0.12, annualVol: 0.19 },
};
