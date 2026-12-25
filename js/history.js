// History layer: daily snapshots, monthly spend aggregation, anomaly
// detection, CSV import and deterministic demo data. Pure functions.

import {
  HISTORY_LIMIT, clamp, dateOnly, isoDate, parseISODate, sanitizeHistory,
} from "./finance.js";
import { mean, mulberry32, stdev, zOutliers } from "./forecast.js";

export { HISTORY_LIMIT, sanitizeHistory };
export const SPEND_CATEGORIES = ["Food", "Transport", "Shopping", "Bills", "Fun", "Other"];
const EPOCH = Date.UTC(2020, 0, 1);

const r0 = (n) => Math.round(Number(n) || 0);

/** Whole days since 2020-01-01 for an ISO date. Used as a regression x value. */
export function dayIndex(iso) {
  const d = parseISODate(iso);
  return Math.round((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - EPOCH) / 86400000);
}
export function dayToISO(day) {
  const d = new Date(EPOCH + day * 86400000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

export function netWorthOf(profile) {
  const people = profile.peopleDebts.reduce((s, d) => s + d.borrowed, 0);
  const loans = profile.loans.reduce((s, l) => s + l.balance, 0);
  return profile.currentCash + profile.savings + profile.emergencyFund - people - loans;
}

export function makeSnapshot(profile, calc, today = new Date()) {
  const people = profile.peopleDebts.reduce((s, d) => s + d.borrowed, 0);
  const loans = profile.loans.reduce((s, l) => s + l.balance, 0);
  return {
    d: isoDate(today),
    cash: r0(profile.currentCash),
    savings: r0(profile.savings),
    emergency: r0(profile.emergencyFund),
    people: r0(people),
    loans: r0(loans),
    nw: r0(netWorthOf(profile)),
    income: r0(calc.income),
    expenses: r0(calc.expenses),
  };
}

/** Insert or replace the snapshot for its day. Returns a new array. */
export function upsertSnapshot(history, snap) {
  const list = history.filter((s) => s.d !== snap.d);
  list.push(snap);
  list.sort((a, b) => a.d.localeCompare(b.d));
  return list.slice(-HISTORY_LIMIT);
}

export const snapshotsToSeries = (history, key = "nw") =>
  history.map((s) => ({ day: dayIndex(s.d), y: s[key], d: s.d }));

/* ---------------- spending aggregation ---------------- */

export const monthKey = (iso) => String(iso).slice(0, 7);
const monthLabel = (key) =>
  new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, 1)
    .toLocaleDateString("en-GB", { month: "short" });

/**
 * Month buckets from the first month that has any logged spend until the
 * current month. The current month is flagged partial so forecasts skip it.
 */
export function monthlySpend(spends, today = new Date()) {
  if (!spends.length) return { months: [], categories: [] };
  const byMonth = new Map();
  const cats = new Set();
  for (const s of spends) {
    const key = monthKey(s.date);
    if (!byMonth.has(key)) byMonth.set(key, { total: 0, byCategory: {} });
    const bucket = byMonth.get(key);
    bucket.total += s.amount;
    bucket.byCategory[s.category] = (bucket.byCategory[s.category] || 0) + s.amount;
    cats.add(s.category);
  }
  const keys = [...byMonth.keys()].sort();
  const nowKey = isoDate(today).slice(0, 7);
  const months = [];
  let cursor = new Date(Number(keys[0].slice(0, 4)), Number(keys[0].slice(5, 7)) - 1, 1);
  while (isoDate(cursor).slice(0, 7) <= nowKey && months.length < 60) {
    const key = isoDate(cursor).slice(0, 7);
    const b = byMonth.get(key) || { total: 0, byCategory: {} };
    months.push({
      key, label: monthLabel(key), total: Math.round(b.total),
      byCategory: b.byCategory, partial: key === nowKey,
    });
    cursor = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1);
  }
  return { months, categories: [...cats] };
}

/** Per-category change: last full month vs the average of the 3 before it. */
export function categoryTrends(months) {
  const full = months.filter((m) => !m.partial);
  if (full.length < 2) return [];
  const last = full[full.length - 1];
  const prior = full.slice(Math.max(0, full.length - 4), full.length - 1);
  const cats = new Set(full.flatMap((m) => Object.keys(m.byCategory)));
  return [...cats].map((category) => {
    const now = last.byCategory[category] || 0;
    const base = mean(prior.map((m) => m.byCategory[category] || 0));
    const series = full.slice(-6).map((m) => m.byCategory[category] || 0);
    return {
      category, now: Math.round(now), base: Math.round(base),
      delta: base > 0 ? (now - base) / base : null, series,
    };
  }).sort((a, b) => b.now - a.now);
}

/** Unusually large single spends in the last N days (per-category z-score). */
export function findAnomalies(spends, today = new Date(), days = 45) {
  const out = [];
  const t0 = dateOnly(today);
  const byCat = new Map();
  for (const s of spends) {
    if (!byCat.has(s.category)) byCat.set(s.category, []);
    byCat.get(s.category).push(s);
  }
  for (const [category, list] of byCat) {
    const idx = new Set(zOutliers(list.map((s) => s.amount), 2.5, 10));
    list.forEach((s, i) => {
      if (!idx.has(i)) return;
      const age = (t0 - parseISODate(s.date)) / 86400000;
      if (age >= 0 && age <= days) {
        const m = mean(list.map((x) => x.amount));
        out.push({ ...s, category, times: m > 0 ? s.amount / m : 0 });
      }
    });
  }
  return out.sort((a, b) => b.amount - a.amount).slice(0, 5);
}

/* ---------------- CSV import ---------------- */

const CATEGORY_HINTS = [
  ["Food", /food|grocer|restaurant|cafe|coffee|lunch|dinner|breakfast|momo|tea|snack|eat|vegetable|meat|fruit/i],
  ["Transport", /transport|fuel|petrol|diesel|taxi|uber|pathao|bus|bike|ride|parking|toll|vehicle/i],
  ["Shopping", /shop|cloth|shoe|amazon|daraz|mall|gift|electronics|gadget|furniture/i],
  ["Bills", /bill|rent|electric|water|internet|wifi|phone|recharge|insurance|tax|tuition|emi|utility|subscription/i],
  ["Fun", /fun|movie|game|entertain|travel|trip|party|netflix|music|hobby|concert|bar\b/i],
];
export function categorize(label) {
  const raw = String(label || "").trim();
  const exact = SPEND_CATEGORIES.find((c) => c.toLowerCase() === raw.toLowerCase());
  if (exact) return exact;
  for (const [cat, rx] of CATEGORY_HINTS) if (rx.test(raw)) return cat;
  return "Other";
}

function parseFlexibleDate(value) {
  const s = String(value || "").trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
  let y; let mo; let d;
  if (m) { [, y, mo, d] = m; } else {
    m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/.exec(s); // day first
    if (!m) return null;
    [, d, mo, y] = m;
  }
  y = Number(y); mo = Number(mo); d = Number(d);
  const date = new Date(y, mo - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  return isoDate(date);
}

function splitCsvLine(line, delim) {
  const out = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i += 1; } else if (ch === '"') quoted = false; else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) { out.push(cur); cur = ""; } else cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim());
}

/** Parse "date, amount, category, note" rows. Header optional, day-first dates ok. */
export function parseSpendCsv(textInput, today = new Date()) {
  const lines = String(textInput || "").split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return { rows: [], skipped: 0 };
  const delim = [",", ";", "\t"].sort(
    (a, b) => lines[0].split(b).length - lines[0].split(a).length,
  )[0];
  let col = { date: 0, amount: 1, category: 2, note: 3 };
  let start = 0;
  const head = splitCsvLine(lines[0], delim).map((h) => h.toLowerCase());
  if (head.some((h) => /date|amount|category|note|description/.test(h))) {
    start = 1;
    const find = (rx, fallback) => {
      const i = head.findIndex((h) => rx.test(h));
      return i >= 0 ? i : fallback;
    };
    col = {
      date: find(/date|day|when/, 0), amount: find(/amount|debit|value|cost|price/, 1),
      category: find(/category|type|tag/, 2), note: find(/note|desc|memo|detail|merchant/, 3),
    };
  }
  const rows = [];
  let skipped = 0;
  const limit = isoDate(today);
  for (const line of lines.slice(start, start + 4000)) {
    const cells = splitCsvLine(line, delim);
    const date = parseFlexibleDate(cells[col.date]);
    const amount = Math.abs(Number(
      String(cells[col.amount] ?? "").replace(/rs\.?|npr|inr|₹/gi, "").replace(/,/g, "").replace(/[^\d.-]/g, ""),
    ));
    if (!date || !Number.isFinite(amount) || amount <= 0 || date > limit) { skipped += 1; continue; }
    rows.push({
      date, amount: Math.round(amount),
      category: categorize(cells[col.category] || cells[col.note]),
      note: String(cells[col.note] || "").slice(0, 80),
    });
  }
  return { rows, skipped };
}

/** Merge imported rows as historic spends (they do not touch cash in hand). */
export function mergeHistoricSpends(existing, rows, max = 3000) {
  const seen = new Set(existing.map((s) => `${s.date}|${s.amount}|${s.category}|${s.note}`));
  const added = [];
  rows.forEach((row, i) => {
    const key = `${row.date}|${row.amount}|${row.category}|${row.note}`;
    if (seen.has(key)) return;
    seen.add(key);
    added.push({ id: `past-${row.date}-${i}-${added.length}`, ...row, past: true });
  });
  const merged = [...existing, ...added].sort((a, b) => b.date.localeCompare(a.date)).slice(0, max);
  return { spends: merged, added: added.length };
}

/* ---------------- demo data (in memory only, never saved) ---------------- */

/**
 * A believable, deterministic year of history shaped around the current
 * profile, so Insights can be explored before real history exists.
 */
export function demoData(profile, today = new Date()) {
  const rnd = mulberry32(20261218);
  const end = dateOnly(today);
  const days = 400;
  const living = Math.max(
    12000,
    profile.groceries + profile.transport + profile.utilities + profile.family +
      profile.eatingOut + profile.shopping + profile.otherExpenses,
  );
  const weights = [["Food", 0.36], ["Transport", 0.14], ["Shopping", 0.16], ["Bills", 0.14], ["Fun", 0.14], ["Other", 0.06]];
  const pick = () => {
    let r = rnd();
    for (const [c, w] of weights) { if ((r -= w) <= 0) return c; }
    return "Other";
  };
  const spends = [];
  const avgPerTx = (living * 0.72) / 30 / 0.78;
  for (let i = days; i >= 1; i -= 1) {
    const date = new Date(end.getFullYear(), end.getMonth(), end.getDate() - i);
    const monthsAgo = i / 30.4;
    const trend = 1 + 0.009 * (13 - monthsAgo);
    const festival = [9, 10].includes(date.getMonth()) ? 1.25 : 1;
    const n = rnd() < 0.62 ? (rnd() < 0.25 ? 2 : 1) : 0;
    for (let k = 0; k < n; k += 1) {
      const category = pick();
      let amount = avgPerTx * (0.35 + rnd() * 1.3) * trend * festival;
      if (rnd() < 0.012) amount *= 3;
      spends.push({
        id: `demo-${i}-${k}`, date: isoDate(date), amount: Math.round(amount / 10) * 10 || 10,
        category, note: "", past: true,
      });
    }
  }
  spends.sort((a, b) => b.date.localeCompare(a.date));

  const savingsNow = profile.savings;
  const emergencyNow = profile.emergencyFund;
  const peopleNow = profile.peopleDebts.reduce((s, d) => s + d.borrowed, 0);
  const loansNow = profile.loans.reduce((s, l) => s + l.balance, 0);
  const cashNow = profile.currentCash || 30000;
  const history = [];
  for (let i = days - (days % 7); i >= 0; i -= 7) {
    const date = new Date(end.getFullYear(), end.getMonth(), end.getDate() - i);
    const progress = 1 - i / days; // 0 -> 1
    const phase = ((date.getDate() - profile.payday + 31) % 31) / 31;
    const cash = i === 0 ? cashNow : cashNow * (0.88 + 0.2 * (1 - phase)) + (rnd() - 0.5) * cashNow * 0.08;
    const savings = savingsNow * (0.55 + 0.45 * progress) + (rnd() - 0.5) * savingsNow * 0.02;
    const emergency = emergencyNow * (0.35 + 0.65 * progress);
    const people = peopleNow * (1.5 - 0.5 * progress);
    const loans = loansNow * (1.2 - 0.2 * progress);
    history.push({
      d: isoDate(date), cash: r0(cash), savings: r0(savings), emergency: r0(emergency),
      people: r0(people), loans: r0(loans),
      nw: r0(cash + savings + emergency - people - loans),
      income: r0(profile.salary + profile.otherIncome), expenses: r0(living + profile.rent),
    });
  }
  return { history, spends };
}

/** Data-quality hint for the UI: how trustworthy are forecasts right now. */
export function dataQuality(history, spends) {
  const span = history.length > 1
    ? dayIndex(history[history.length - 1].d) - dayIndex(history[0].d) : 0;
  const months = monthlySpend(spends).months.filter((m) => !m.partial).length;
  const score = clamp(Math.round((Math.min(span, 180) / 180) * 55 + (Math.min(months, 6) / 6) * 45), 0, 100);
  return {
    score, historyDays: span, snapshots: history.length, spendMonths: months,
    label: score >= 70 ? "Strong" : score >= 35 ? "Building" : "Early",
  };
}

export { mean, stdev };
