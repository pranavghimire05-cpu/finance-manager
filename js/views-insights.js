// Insights tab: trendlines, forecasts and plain-language observations.
// Returns an HTML string; app.js owns state and events.

import { barChart, compact, donut, lineChart, sparkline } from "./charts.js";
import { fmt, fmtDate, fmtSigned, pct } from "./finance.js";
import { DAYS_PER_MONTH, linearFit } from "./forecast.js";
import { dayIndex, dayToISO } from "./history.js";

const esc = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#039;");

const MON = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-GB", { month: "short" });
const DAYLABEL = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "2-digit" });
const CAT_CLASS = { Food: "a", Transport: "b", Shopping: "d", Bills: "c", Fun: "e", Other: "f" };
const catCls = (c) => CAT_CLASS[c] || "f";

function dayTicks(minDay, maxDay, n = 4) {
  const span = maxDay - minDay;
  const long = span > 400;
  const short = span <= 120;
  return Array.from({ length: n + 1 }, (_, i) => {
    const x = Math.round(minDay + (span * i) / n);
    const iso = dayToISO(x);
    return { x, label: long ? `${MON(iso)} '${iso.slice(2, 4)}` : short ? `${Number(iso.slice(8))} ${MON(iso)}` : MON(iso) };
  });
}
function thin(list, max = 90) {
  if (list.length <= max) return list;
  const step = Math.ceil(list.length / max);
  return list.filter((_, i) => i % step === 0 || i === list.length - 1);
}
const chip = (value, goodWhenUp = true) => {
  if (value === null || value === undefined) return "";
  const good = goodWhenUp ? value >= 0 : value <= 0;
  return `<span class="chip-delta ${good ? "up" : "down"}">${value >= 0 ? "▲" : "▼"} ${esc(fmt(Math.abs(value)))}</span>`;
};
const TONE_ICON = { good: "✓", info: "i", warn: "!", bad: "!!" };

function netWorthPanel(ins, range, W) {
  const lastDay = ins.series[ins.series.length - 1].day;
  const from = lastDay - Math.round(range * DAYS_PER_MONTH);
  const hist = thin(ins.series.filter((p) => p.day >= from));
  const fc = ins.nwForecast.points;
  const endPt = fc[fc.length - 1];
  const histPts = hist.map((p) => [p.day, p.y]);
  const fcPts = [[lastDay, ins.nowNw], ...fc.map((p) => [p.day, p.y])];
  const band = [[lastDay, ins.nowNw, ins.nowNw], ...fc.map((p) => [p.day, p.lo, p.hi])];
  const trendPts = ins.nwTrend && hist.length > 2
    ? [[hist[0].day, ins.nwTrend.fit.intercept + ins.nwTrend.fit.slope * hist[0].day],
      [lastDay, ins.nwTrend.fit.intercept + ins.nwTrend.fit.slope * lastDay]] : null;
  const byDay = new Map(hist.map((p) => [p.day, p.y]));
  const fcByDay = new Map(fc.map((p) => [p.day, p]));
  const xs = [...hist.map((p) => p.day), ...fc.map((p) => p.day)];
  const chart = lineChart({
    W, H: 230, label: "Net worth history and forecast", nowX: lastDay,
    series: [
      { pts: histPts, cls: "a", area: true },
      ...(trendPts ? [{ pts: trendPts, cls: "trend", dashed: true }] : []),
      { pts: fcPts, cls: "fc", dashed: true },
    ],
    bands: [{ pts: band, cls: "band-fc" }],
    xTicks: dayTicks(hist[0].day, endPt.day, 4),
    hover: {
      xs,
      title: (x) => `${DAYLABEL(dayToISO(Math.round(x)))}${fcByDay.has(x) ? " (forecast)" : ""}`,
      lines: (x) => {
        if (byDay.has(x)) return [["Net worth", fmt(byDay.get(x)), "a"]];
        const p = fcByDay.get(x);
        return [["Likely", fmt(p.y), "fc"], ["Range", `${compact(p.lo)} to ${compact(p.hi)}`, "f"]];
      },
    },
  });
  const m = ins.nwForecast;
  return `<section class="panel panel-hero">
    <div class="panel-head">
      <div><span class="eyebrow">Net worth</span>
        <div class="big-number num">${esc(fmt(ins.nowNw))}</div>
        <div class="chips-row">${ins.change30 !== null ? `${chip(ins.change30)}<span class="muted-xs">30 days</span>` : ""}${ins.change90 !== null ? `${chip(ins.change90)}<span class="muted-xs">90 days</span>` : ""}</div>
      </div>
      <div class="forecast-pill"><span class="eyebrow">In ${ins.horizon} months</span>
        <strong class="num">${esc(fmt(endPt.y))}</strong>
        <span class="muted-xs">${esc(compact(endPt.lo))} to ${esc(compact(endPt.hi))}</span></div>
    </div>
    ${chart}
    <div class="legend"><span><i class="lg a"></i>History</span><span><i class="lg trend"></i>Trendline</span><span><i class="lg fc"></i>Forecast and 80% range</span></div>
    <p class="small">Forecast method: <strong>${esc(m.method)}</strong>, about ${esc(fmtSigned(m.perMonth))} a month. It blends ${pct(m.weight)} your ${ins.quality.historyDays} days of history with ${pct(1 - m.weight)} your plan (income minus expenses minus interest).</p>
  </section>`;
}

function kpis(ins, calc) {
  const next = ins.spendForecast?.points[0];
  const spendDelta = next && ins.avg3 > 0 ? (next.y - ins.avg3) / ins.avg3 : null;
  const debtLabel = ins.debtFreeMonths === 0 ? "Debt free" : ins.loansUncleared ? "Not at current EMI" : fmtDate(ins.debtFreeDate);
  return `<div class="kpis">
    <div class="kpi"><span class="eyebrow">Savings rate</span><strong class="num ${calc.savingsRate < 0.1 ? "amber" : "accent"}">${esc(pct(calc.savingsRate))}</strong><span class="muted-xs">of income, planned</span></div>
    <div class="kpi"><span class="eyebrow">Avg logged spend</span><strong class="num">${ins.avg3 > 0 ? esc(fmt(ins.avg3)) : "None yet"}</strong><span class="muted-xs">last 3 full months</span></div>
    <div class="kpi"><span class="eyebrow">Next month spend</span><strong class="num">${next ? esc(fmt(next.y)) : "None yet"}</strong><span class="muted-xs">${spendDelta === null ? "needs logged spending" : `${spendDelta >= 0 ? "+" : ""}${esc(pct(spendDelta))} vs average`}</span></div>
    <div class="kpi"><span class="eyebrow">Debt free</span><strong class="num">${esc(debtLabel)}</strong><span class="muted-xs">${ins.debtFreeMonths ? `${ins.debtFreeMonths} months` : "nothing owed"}</span></div>
  </div>`;
}

function spendingPanel(ins, range, W) {
  const full = ins.fullMonths.slice(-range);
  const partial = ins.spendMonths.find((m) => m.partial);
  if (!full.length && !partial) {
    return `<section class="panel"><h2 class="panel-title">Spending trend</h2>
      <div class="empty-state"><p>Log spends in Quick spend, or import past spending, and trends and forecasts appear here.</p>
      <button type="button" class="btn btn-soft" data-action="import-csv">Import past spending (CSV)</button></div></section>`;
  }
  const bars = full.map((m) => ({ label: m.label, value: m.total, cls: "a" }));
  if (partial) bars.push({ label: `${partial.label}*`, value: partial.total, cls: "a", partial: true });
  const fc = ins.spendForecast;
  const startIdx = bars.length;
  const monthName = (k) => {
    const base = new Date(ins.todayISO.slice(0, 4), Number(ins.todayISO.slice(5, 7)) - 1 + k, 1);
    return base.toLocaleDateString("en-GB", { month: "short" });
  };
  if (fc) fc.points.forEach((p) => bars.push({ label: monthName(p.k), value: p.y, cls: "fc", lo: p.lo, hi: p.hi }));
  let trend = null;
  if (full.length >= 3) {
    const fit = linearFit(full.map((_, i) => i), full.map((m) => m.total));
    trend = [[0, fit.intercept], [startIdx - 1 + (fc ? fc.points.length : 0), fit.intercept + fit.slope * (startIdx - 1 + (fc ? fc.points.length : 0))]];
  }
  const chart = barChart({
    W, H: 220, bars, trend, label: "Monthly spending with forecast",
    ref: ins.livingPlan > 0 ? { y: ins.livingPlan, label: "Plan" } : null,
  });
  return `<section class="panel"><div class="panel-head"><h2 class="panel-title">Spending trend</h2>
    ${fc && fc.method !== "average" ? `<span class="tag">${fc.slope >= 0 ? "Rising" : "Falling"} ${esc(fmt(Math.abs(fc.slope)))} a month</span>` : ""}</div>
    ${chart}
    <div class="legend"><span><i class="lg a"></i>Logged</span><span><i class="lg fc"></i>Forecast and range</span><span><i class="lg trend"></i>Trendline</span><span><i class="lg ref"></i>Planned living budget</span></div>
    <p class="small">* current month so far. ${ins.loggedShare !== null ? `Last month you logged ${esc(pct(ins.loggedShare))} of your planned living costs.` : ""}</p></section>`;
}

function categoryPanel(ins) {
  const source = ins.fullMonths.length ? ins.fullMonths[ins.fullMonths.length - 1] : ins.spendMonths[ins.spendMonths.length - 1];
  if (!source || !source.total) return "";
  const entries = Object.entries(source.byCategory).sort((a, b) => b[1] - a[1]);
  const trends = new Map(ins.trends.map((t) => [t.category, t]));
  const rows = entries.slice(0, 6).map(([cat, val]) => {
    const t = trends.get(cat);
    const d = t?.delta;
    return `<div class="cat-row"><i class="lg ${catCls(cat)}"></i><span class="cat-name">${esc(cat)}</span>
      ${t ? sparkline(t.series, { cls: catCls(cat) }) : ""}
      <span class="cat-val num">${esc(fmt(val))}</span>
      ${d === null || d === undefined ? '<span class="chip-delta flat">new</span>' : `<span class="chip-delta ${d > 0.05 ? "down" : d < -0.05 ? "up" : "flat"}">${d >= 0 ? "▲" : "▼"} ${esc(pct(Math.abs(d)))}</span>`}</div>`;
  }).join("");
  return `<section class="panel"><h2 class="panel-title">Where it went: ${esc(source.label)}${source.partial ? " so far" : ""}</h2>
    <div class="cat-layout"><div class="donut-wrap">${donut({
      slices: entries.map(([cat, val]) => ({ label: cat, value: val, cls: catCls(cat) })),
      center: { top: compact(source.total), bottom: "total" }, label: "Spending by category",
    })}</div><div class="cat-list">${rows}</div></div>
    <p class="small">Arrows compare with your average of the 3 months before. Red means up.</p></section>`;
}

function cashPanel(ins, W) {
  const events = ins.outlook.events;
  const pts = events.map((e) => [dayIndex(`${e.date.getFullYear()}-${String(e.date.getMonth() + 1).padStart(2, "0")}-${String(e.date.getDate()).padStart(2, "0")}`), e.balance]);
  const minDay = pts[0][0];
  const maxDay = pts[pts.length - 1][0];
  const lowest = Math.min(...pts.map((p) => p[1]));
  const labelsByDay = new Map();
  events.forEach((e, i) => labelsByDay.set(pts[i][0], e));
  const chart = lineChart({
    W, H: 200, label: "Projected cash balance", zero: true,
    series: [{ pts, cls: "b", step: true, area: true, dots: true }],
    xTicks: dayTicks(minDay, maxDay, 4),
    markers: [],
    hover: {
      xs: [...new Set(pts.map((p) => p[0]))],
      title: (x) => DAYLABEL(dayToISO(x)),
      lines: (x) => {
        const e = labelsByDay.get(x);
        return [[e.label.slice(0, 26), e.amount === null ? fmt(e.balance) : fmtSigned(e.amount), e.amount < 0 ? "red" : "a"], ["Balance", fmt(e.balance), "b"]];
      },
    },
  });
  return `<section class="panel"><div class="panel-head"><h2 class="panel-title">Cash outlook</h2>
    <span class="tag ${lowest < 0 ? "bad" : ""}">Lowest ${esc(fmt(lowest))}</span></div>${chart}
    <p class="small">Salary, rent, repayments and estimated living costs across your next two salary cycles.</p></section>`;
}

function debtPanel(ins, W) {
  const g = ins.glide;
  if (g[0].total <= 0) {
    return `<section class="panel"><h2 class="panel-title">Debt glidepath</h2>
      <div class="empty-state"><p><strong class="accent">Nothing owed.</strong> No people debt or EMI loans are tracked right now.</p></div></section>`;
  }
  const upto = g.slice(0, Math.max(4, Math.min(g.length, ins.debtFreeMonths + 2)));
  const step = Math.max(1, Math.ceil(upto.length / 5));
  const chart = lineChart({
    W, H: 200, label: "Debt glidepath", zero: true,
    series: [
      { pts: upto.map((p) => [p.m, p.total]), cls: "red", area: true },
      { pts: upto.map((p) => [p.m, p.loans]), cls: "c", dashed: true },
    ],
    xTicks: upto.filter((p) => p.m % step === 0).map((p) => ({ x: p.m, label: p.m === 0 ? "Now" : `+${p.m}m` })),
    hover: {
      xs: upto.map((p) => p.m),
      title: (x) => (x === 0 ? "Today" : `In ${x} months`),
      lines: (x) => {
        const p = upto[x];
        return [["Total debt", fmt(p.total), "red"], ["EMI loans", fmt(p.loans), "c"], ["People", fmt(p.people), "b"]];
      },
    },
  });
  return `<section class="panel"><div class="panel-head"><h2 class="panel-title">Debt glidepath</h2>
    <span class="tag ${ins.loansUncleared ? "bad" : "good"}">${ins.loansUncleared ? "EMI too low to clear" : `Debt free ${esc(fmtDate(ins.debtFreeDate))}`}</span></div>${chart}
    <div class="legend"><span><i class="lg red"></i>Total owed</span><span><i class="lg c"></i>EMI loans only</span></div>
    <p class="small">People you borrowed from follow your planned repayments; EMI loans follow the avalanche method (highest interest first).</p></section>`;
}

function observations(ins) {
  return `<section class="panel"><h2 class="panel-title">What stands out</h2>
    <div class="obs-list">${ins.observations.map((o) => `<div class="obs ${o.tone}">
      <span class="obs-icon" aria-hidden="true">${TONE_ICON[o.tone]}</span>
      <div class="obs-body"><strong>${esc(o.title)}</strong><span>${esc(o.body)}</span></div>
      ${o.ask ? `<button type="button" class="ask-btn" data-action="ask-ai" data-question="${esc(o.ask)}">Ask AI</button>` : ""}</div>`).join("")}</div></section>`;
}

function dataPanel(ins, demo) {
  const q = ins.quality;
  return `<section class="panel panel-quiet"><div class="panel-head"><h2 class="panel-title">Data quality: ${esc(q.label)}</h2>
    <span class="muted-xs">${q.snapshots} snapshots, ${q.spendMonths} months of spending</span></div>
    <div class="bar"><div data-width="${q.score}"></div></div>
    <p class="small">Forecasts rely more on your real history as it grows. A snapshot is saved automatically each day you open the app and change something.</p>
    <div class="btn-row wrap">
      <button type="button" class="btn btn-soft" data-action="import-csv">Import past spending (CSV)</button>
      ${demo ? '<button type="button" class="btn btn-ghost" data-action="insight-demo-off">Back to my data</button>'
        : '<button type="button" class="btn btn-ghost" data-action="insight-demo-on">Preview with demo data</button>'}
    </div></section>`;
}

export function renderInsights({ ins, calc, range, demo, W, Wh, notice }) {
  const sparse = !demo && ins.quality.score < 35;
  return `<main class="page-insights">
    <header class="page-head"><div><h1>Insights</h1>
      <p class="subtitle">Trends, forecasts and what they mean for your plan.</p></div>
      <div class="segmented compact" role="group" aria-label="Time range">
        ${[3, 6, 12].map((r) => `<button type="button" data-action="insight-range" data-value="${r}" aria-pressed="${range === r}">${r}M</button>`).join("")}
      </div></header>
    ${demo ? `<div class="banner"><strong>Demo preview.</strong> This is generated sample history, not your data.
      <button type="button" data-action="insight-demo-off">Back to my data</button></div>` : ""}
    ${notice ? `<div class="banner ok">${esc(notice)}</div>` : ""}
    ${sparse ? `<div class="banner">Your history is just starting, so forecasts lean on your plan for now. They sharpen every week you use the app.
      <button type="button" data-action="insight-demo-on">Preview with demo data</button></div>` : ""}
    ${netWorthPanel(ins, range, W)}
    ${kpis(ins, calc)}
    <div class="grid-panels">
      ${spendingPanel(ins, range, Wh)}
      ${categoryPanel(ins)}
      ${cashPanel(ins, Wh)}
      ${debtPanel(ins, Wh)}
    </div>
    ${observations(ins)}
    ${dataPanel(ins, demo)}
  </main>`;
}
