import assert from "node:assert/strict";
import {
  SAMPLE_PROFILE, calcProfile, computeTimeline, sanitizeProfile,
} from "../js/finance.js";
import {
  forecastMonthly, forecastNetWorth, linearFit, monteCarloSip, zOutliers, RISK_MODEL,
} from "../js/forecast.js";
import {
  dataQuality, demoData, makeSnapshot, mergeHistoricSpends, monthlySpend,
  parseSpendCsv, upsertSnapshot, dayIndex, dayToISO, categorize,
} from "../js/history.js";
import { buildInsights, insightSummary, structuralMonthlyGain } from "../js/insights.js";

const today = new Date(2026, 11, 18);

// Regression recovers a clean slope.
const fit = linearFit([0, 1, 2, 3, 4], [10, 12, 14, 16, 18]);
assert.ok(Math.abs(fit.slope - 2) < 1e-9);
assert.ok(fit.r2 > 0.999);

// Monthly forecast: rising series forecasts higher, never negative, honest on tiny data.
const rising = forecastMonthly([100, 110, 120, 130, 140, 150], 3);
assert.ok(rising.points[0].y > 140 && rising.points[2].y > rising.points[0].y);
assert.ok(rising.points.every((p) => p.lo >= 0 && p.hi >= p.y && p.lo <= p.y));
assert.equal(forecastMonthly([100, 120], 2).method, "average");
assert.equal(forecastMonthly([], 2), null);

// Net worth forecast falls back to the plan with no history, blends with history.
const planOnly = forecastNetWorth([{ day: 100, y: 1000 }], 3000, 6);
assert.equal(planOnly.method, "plan-based");
assert.ok(Math.abs(planOnly.points[5].y - (1000 + 3000 * 6)) < 5);
const hist = Array.from({ length: 30 }, (_, i) => ({ day: i * 7, y: 1000 + i * 700 }));
const emp = forecastNetWorth(hist, 3000, 3);
assert.ok(emp.weight > 0.5);
assert.ok(emp.points[0].lo < emp.points[0].y && emp.points[0].hi > emp.points[0].y);

// Outliers and Monte Carlo are deterministic and ordered.
assert.deepEqual(zOutliers([10, 11, 9, 10, 12, 10, 9, 11, 10, 100]), [9]);
const mc1 = monteCarloSip({ monthly: 10000, years: 5, ...RISK_MODEL.Balanced });
const mc2 = monteCarloSip({ monthly: 10000, years: 5, ...RISK_MODEL.Balanced });
assert.deepEqual(mc1.p50, mc2.p50);
const lastIdx = mc1.months;
assert.ok(mc1.p10[lastIdx] < mc1.p50[lastIdx] && mc1.p50[lastIdx] < mc1.p90[lastIdx]);
assert.ok(mc1.p50[lastIdx] > mc1.contributed * 0.9);

// Dates and snapshots.
assert.equal(dayToISO(dayIndex("2026-12-18")), "2026-12-18");
const profile = sanitizeProfile({ ...SAMPLE_PROFILE, onboarded: true, isSample: false });
const calc = calcProfile(profile);
const snap = makeSnapshot(profile, calc, today);
assert.equal(snap.d, "2026-12-18");
let history = upsertSnapshot([], snap);
history = upsertSnapshot(history, { ...snap, cash: snap.cash + 5 });
assert.equal(history.length, 1);
assert.equal(history[0].cash, snap.cash + 5);
assert.equal(sanitizeProfile({ history }).history.length, 1);

// CSV import: header, day-first dates, rupee symbols, bad rows skipped.
const csv = 'Date,Amount,Category,Note\n18/11/2026,"Rs. 1,250",Groceries,vegetables\n2026-11-02,300,uber,ride\nnot a date,5,Food,x\n2099-01-01,10,Food,future';
const parsed = parseSpendCsv(csv, today);
assert.equal(parsed.rows.length, 2);
assert.equal(parsed.skipped, 2);
assert.equal(parsed.rows[0].amount, 1250);
assert.equal(parsed.rows[0].category, "Food");
assert.equal(parsed.rows[1].category, "Transport");
assert.equal(categorize("Netflix"), "Fun");
const merged = mergeHistoricSpends([], parsed.rows);
assert.equal(merged.added, 2);
assert.equal(mergeHistoricSpends(merged.spends, parsed.rows).added, 0);
assert.ok(merged.spends.every((s) => s.past));
assert.equal(sanitizeProfile({ spends: merged.spends }).spends[0].past, true);

// Demo data and full insights build, with partial current month excluded from forecasts.
const demo = demoData(profile, today);
assert.ok(demo.history.length > 50 && demo.spends.length > 200);
const months = monthlySpend(demo.spends, today).months;
assert.equal(months[months.length - 1].partial, true);
const timeline = computeTimeline(profile, today);
const ins = buildInsights({ profile, calc, timeline, history: demo.history, spends: demo.spends, today, demo: true });
assert.ok(ins.nwForecast.points.length === 6);
assert.ok(ins.spendForecast.points.length === 3);
assert.ok(ins.observations.length > 0 && ins.observations.length <= 8);
assert.ok(dataQuality(demo.history, demo.spends).score >= 70);
assert.equal(typeof structuralMonthlyGain(profile, calc), "number");

// The AI summary carries no names and no spend notes.
const summary = JSON.stringify(insightSummary(ins));
assert.equal(/Asha|Bikash|Chandra/.test(summary), false);

// Empty profile still builds without throwing.
const blank = sanitizeProfile({});
const blankIns = buildInsights({
  profile: blank, calc: calcProfile(blank), timeline: computeTimeline(blank, today),
  history: [], spends: [], today,
});
assert.ok(blankIns.nwForecast.points.length === 6);
console.log("insights ok");
