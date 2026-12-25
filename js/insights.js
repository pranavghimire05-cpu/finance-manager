// Insights engine. Pure: takes profile + history + spends, returns every
// number the Insights tab, the Plan briefing and the AI agent need.

import { computeTimeline, fmt, isoDate, pct, simulateLoans } from "./finance.js";
import {
  DAYS_PER_MONTH, forecastMonthly, forecastNetWorth, mean, trendline,
} from "./forecast.js";
import {
  categoryTrends, dataQuality, dayIndex, dayToISO, findAnomalies, monthlySpend,
  netWorthOf, snapshotsToSeries,
} from "./history.js";

/** Monthly change in net worth implied by the plan: income - expenses - interest. */
export function structuralMonthlyGain(profile, calc) {
  const interest = profile.loans.reduce((s, l) => s + (l.balance * l.rate) / 1200, 0);
  return calc.income - calc.expenses - interest;
}

/** Month-by-month balances for EMI loans (avalanche), plus people debt. */
export function debtGlidepath(profile, timeline, months = 24, extraMonthly = 0) {
  const loans = profile.loans.filter((l) => l.balance > 0).map((l) => ({ ...l }))
    .sort((a, b) => b.rate - a.rate);
  const peopleBorrowed = timeline.borrowedTotal;
  const peopleAfterFirst = timeline.remainingTotal;
  const points = [];
  let cleared = 0;
  for (let m = 0; m <= months; m += 1) {
    if (m > 0) {
      let extra = Math.max(0, extraMonthly) + cleared;
      for (const loan of loans) {
        if (loan.balance <= 0.5) continue;
        loan.balance += loan.balance * (loan.rate / 1200);
        let pay = loan.emi;
        if (extra > 0) { pay += extra; extra = 0; }
        pay = Math.min(pay, loan.balance);
        loan.balance -= pay;
        if (loan.balance <= 0.5) { loan.balance = 0; cleared += loan.emi; }
      }
    }
    const people = m === 0 ? peopleBorrowed : m === 1 ? peopleAfterFirst : 0;
    const loanTotal = loans.reduce((s, l) => s + l.balance, 0);
    points.push({ m, people, loans: loanTotal, total: people + loanTotal });
    if (m > 2 && points[m].total < 1) break;
  }
  return points;
}

const TONE_ORDER = { bad: 0, warn: 1, info: 2, good: 3 };

export function buildInsights({
  profile, calc, timeline, history, spends, today = new Date(), horizon = 6, demo = false,
}) {
  const todayISO = isoDate(today);
  const series = snapshotsToSeries(history, "nw").filter((p) => p.d !== todayISO);
  const nowNw = netWorthOf(profile);
  series.push({ day: dayIndex(todayISO), y: nowNw, d: todayISO });
  const last = series[series.length - 1];

  const structural = structuralMonthlyGain(profile, calc);
  const nwForecast = forecastNetWorth(series, structural, horizon);
  const nwTrend = trendline(series);
  const change = (days) => {
    const target = last.day - days;
    const base = [...series].reverse().find((p) => p.day <= target);
    return base ? last.y - base.y : null;
  };

  const spendM = monthlySpend(spends, today);
  const fullMonths = spendM.months.filter((m) => !m.partial);
  const spendForecast = forecastMonthly(fullMonths.map((m) => m.total), 3);
  const trends = categoryTrends(spendM.months);
  const anomalies = findAnomalies(spends, today);
  const quality = dataQuality(history, spends);

  const outlook = computeTimeline(profile, today, { includeLiving: true });
  const glide = debtGlidepath(profile, timeline, 36);
  const loanSim = simulateLoans(profile.loans, 0, today);
  const debtFreeMonths = Math.max(
    timeline.remainingTotal > 0 ? 2 : timeline.borrowedTotal > 0 ? 1 : 0,
    loanSim?.cleared ? loanSim.months : 0,
  );
  const loansUncleared = Boolean(loanSim && !loanSim.cleared);

  const lastFull = fullMonths[fullMonths.length - 1];
  const livingPlan = timeline.living;
  const avg3 = mean(fullMonths.slice(-3).map((m) => m.total));
  const loggedShare = lastFull && livingPlan > 0 ? lastFull.total / livingPlan : null;

  const obs = [];
  const add = (tone, title, body, ask) => obs.push({ tone, title, body, ask });

  const c90 = change(90);
  if (c90 !== null && series.length > 3) {
    add(c90 >= 0 ? "good" : "warn",
      `Net worth ${c90 >= 0 ? "up" : "down"} ${fmt(Math.abs(c90))} in 90 days`,
      `You are at ${fmt(nowNw)} today.`, "Why did my net worth change over the last 90 days?");
  }
  const end = nwForecast.points[nwForecast.points.length - 1];
  add(nwForecast.perMonth >= 0 ? "info" : "bad",
    `Heading to ${fmt(end.y)} in ${horizon} months`,
    `Likely range ${fmt(end.lo)} to ${fmt(end.hi)} (${nwForecast.method}, about ${fmt(nwForecast.perMonth)} per month).`,
    "How can I grow my net worth faster than this forecast?");
  if (calc.income > 0) {
    if (calc.savingsRate < 0) {
      add("bad", "Spending exceeds income", `Monthly shortfall ${fmt(Math.abs(calc.freeCash))}.`, "How do I fix my monthly shortfall?");
    } else if (calc.savingsRate < 0.1) {
      add("warn", `Savings rate only ${pct(calc.savingsRate)}`, "A common target is 20% of income.", "How do I raise my savings rate to 20%?");
    } else if (calc.savingsRate >= 0.2) {
      add("good", `Strong savings rate: ${pct(calc.savingsRate)}`, "You are above the common 20% guide.", "Where should my extra savings go?");
    }
  }
  if (spendForecast && spendForecast.method !== "average" && avg3 > 0) {
    const rel = spendForecast.slope / avg3;
    if (rel > 0.03) {
      add("warn", `Spending rising about ${pct(rel)} a month`, `Forecast for next month: ${fmt(spendForecast.points[0].y)}.`, "Why is my spending rising and what should I cut?");
    } else if (rel < -0.03) {
      add("good", `Spending falling about ${pct(Math.abs(rel))} a month`, `Forecast for next month: ${fmt(spendForecast.points[0].y)}.`);
    }
  }
  const spike = trends.find((t) => t.delta !== null && t.delta > 0.25 && t.now - t.base > calc.income * 0.01);
  if (spike) {
    add("warn", `${spike.category} up ${pct(spike.delta)} vs your recent average`,
      `${fmt(spike.now)} last month against about ${fmt(spike.base)} before.`, `Why is my ${spike.category} spending up?`);
  }
  if (anomalies[0]) {
    const a = anomalies[0];
    add("info", `Unusual ${a.category} spend: ${fmt(a.amount)}`,
      `On ${a.date}, about ${a.times.toFixed(1)}x your typical ${a.category} spend.`);
  }
  if (calc.emergencyMonths < 3 && calc.burn > 0) {
    add(calc.emergencyMonths < 1 ? "bad" : "warn",
      `Emergency fund covers ${calc.emergencyMonths.toFixed(1)} months`,
      `Target is 3 months (${fmt(calc.emergencyTarget)}).`, "What is the fastest way to build my emergency fund?");
  } else if (calc.burn > 0) {
    add("good", `Emergency fund covers ${calc.emergencyMonths.toFixed(1)} months`, "You have met the 3 month guide.");
  }
  if (timeline.lowestBeforeSalary < Math.max(5000, profile.rent * 0.1)) {
    add("warn", "Cash gets tight before salary", `Lowest point is ${fmt(timeline.lowestBeforeSalary)}.`, "How do I avoid running low before salary?");
  }
  if (calc.dti > 0.35) {
    add("bad", `EMI takes ${pct(calc.dti)} of income`, "Above 35% leaves little room for shocks.", "Which debt should I attack first?");
  }
  const hot = profile.loans.filter((l) => l.rate >= 13 && l.balance > 0)[0];
  if (hot) {
    add("warn", `${hot.name || "A loan"} costs ${hot.rate}% a year`, "Pay highest interest first (avalanche).", "Should I pay extra on my highest interest loan?");
  }
  if (loggedShare !== null && loggedShare < 0.6) {
    add("info", "Logged spending covers only part of your budget",
      `You logged ${pct(loggedShare)} of planned living costs last month, so forecasts may undercount.`);
  }
  obs.sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone]);

  return {
    todayISO, demo, series, nowNw, structural, nwForecast, nwTrend,
    change30: change(30), change90: c90,
    spendMonths: spendM.months, fullMonths, spendForecast, trends, anomalies,
    quality, outlook, glide, loanSim, loansUncleared, debtFreeMonths,
    avg3, livingPlan, loggedShare,
    debtFreeDate: new Date(today.getFullYear(), today.getMonth() + debtFreeMonths, today.getDate()),
    observations: obs.slice(0, 8),
    horizon,
  };
}

/** Compact, anonymous summary that is safe to hand to an AI model. */
export function insightSummary(ins) {
  const r = (n) => Math.round(Number(n) || 0);
  const end = ins.nwForecast.points[ins.nwForecast.points.length - 1];
  return {
    netWorthNow: r(ins.nowNw),
    netWorthChange30d: ins.change30 === null ? null : r(ins.change30),
    netWorthChange90d: ins.change90 === null ? null : r(ins.change90),
    forecastMethod: ins.nwForecast.method,
    forecastMonthlyChange: r(ins.nwForecast.perMonth),
    netWorthIn6Months: { likely: r(end.y), low: r(end.lo), high: r(end.hi) },
    historyDays: ins.quality.historyDays,
    avgLoggedSpendLast3Months: r(ins.avg3),
    nextMonthSpendForecast: ins.spendForecast ? r(ins.spendForecast.points[0].y) : null,
    categoryChanges: ins.trends.slice(0, 5).map((t) => ({
      category: t.category, lastMonth: t.now, prior3MonthAvg: t.base,
      changePercent: t.delta === null ? null : r(t.delta * 100),
    })),
    unusualSpends: ins.anomalies.slice(0, 3).map((a) => ({
      date: a.date, category: a.category, amount: r(a.amount),
    })),
    monthsToDebtFree: ins.debtFreeMonths,
    emiLoansNeverCleared: ins.loansUncleared,
  };
}

export { DAYS_PER_MONTH, dayToISO };
