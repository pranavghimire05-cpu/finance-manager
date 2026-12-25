// The Agent. Claude plans, this module acts.
//
// The Worker proxies the model; every tool below runs HERE, on the user's own
// data, and returns anonymized numbers (Person 1 / Loan 1, never names or
// spend notes). Writes are only *proposed* through propose_updates and are
// applied by the user tapping "Apply update", never by the model.

import {
  calcProfile, clamp, clone, computeTimeline, isoDate, simulateLoans,
} from "./finance.js";
import {
  RISK_MODEL, forecastNetWorth, monteCarloSip,
} from "./forecast.js";
import { dayToISO } from "./history.js";
import { insightSummary, structuralMonthlyGain } from "./insights.js";
import {
  anonymizeText, buildFinanceSnapshot, fetchJson, friendlyError, labelReplacements,
  normalizeWorkerUrl, restoreText, sanitizeAiActions, sanitizeAiSettings,
} from "./ai-advisor.js";

export const MAX_AGENT_STEPS = 8;

export const CLAUDE_MODELS = {
  sonnet: { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", blurb: "Fast and sharp. Best everyday value." },
  opus: { id: "claude-opus-5-5", label: "Claude Opus 5.5", blurb: "Deeper reasoning for hard planning." },
  fable: { id: "claude-fable-5-2", label: "Claude Fable 5.2", blurb: "Most capable. Slower, costs more." },
};

const COMPLEX = /\b(plan|forecast|strategy|optimi[sz]e|compare|scenario|should i|why|trade-?off|invest|debt|budget|what if|best way|roadmap|project|retire|goal|improve|faster)\b/i;
export const isComplexQuestion = (q) => COMPLEX.test(String(q || "")) || String(q || "").length > 110;

/** auto = Sonnet for quick questions, the strongest model for planning ones. */
export function pickClaudeModel(choice, question) {
  if (CLAUDE_MODELS[choice]) return CLAUDE_MODELS[choice].id;
  return isComplexQuestion(question) ? CLAUDE_MODELS.fable.id : CLAUDE_MODELS.sonnet.id;
}

export const TOOL_LABELS = {
  get_cash_timeline: "Read your cash timeline",
  forecast_net_worth: "Forecast your net worth",
  analyze_spending: "Analyzed your spending",
  simulate_purchase: "Tested the purchase",
  simulate_debt_payoff: "Simulated debt payoff",
  project_investment: "Ran investment simulations",
  compare_scenarios: "Compared what-if scenarios",
  propose_updates: "Prepared updates for your approval",
};

const FIELD_SET = new Set([
  "salary", "otherIncome", "currentCash", "savings", "emergencyFund", "rent", "groceries",
  "transport", "utilities", "family", "eatingOut", "shopping", "otherExpenses", "payday", "rentDay",
]);
const rnd = (n) => Math.round(Number(n) || 0);
const amountOf = (v, allowZero = false) => {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 0 || n > 1e8 || (!allowZero && n === 0)) {
    throw new Error("amount must be a positive whole number");
  }
  return n;
};

/* ---------------- tools ---------------- */

export function makeToolContext({ profile, calc, timeline, insights, replacements, today = new Date() }) {
  return { profile, calc, timeline, insights, replacements, today, proposed: [] };
}

function outcome(profile, today) {
  const c = calcProfile(profile);
  const t = computeTimeline(profile, today);
  return {
    monthlyFreeCash: rnd(c.freeCash), trulyUsable: rnd(t.trulyUsable),
    saveInvestPotential: rnd(t.potential), lowestCashBeforeSalary: rnd(t.lowestBeforeSalary),
    healthScore: c.score, emergencyMonths: Number(c.emergencyMonths.toFixed(1)),
    monthlyNetWorthGain: rnd(structuralMonthlyGain(profile, c)),
  };
}

const TOOLS = {
  get_cash_timeline(input, ctx) {
    const t = computeTimeline(ctx.profile, ctx.today, { includeLiving: Boolean(input.include_living) });
    return {
      lowestCashBeforeSalary: rnd(t.lowestBeforeSalary),
      balanceAfterSalaryAndRepayments: rnd(t.balanceAfterRepay),
      trulyUsable: rnd(t.trulyUsable),
      saveInvestPotential: rnd(t.potential),
      events: t.events.slice(0, 40).map((e) => ({
        date: isoDate(e.date), label: anonymizeText(e.label, ctx.replacements),
        amount: e.amount === null ? null : rnd(e.amount), balance: rnd(e.balance),
      })),
    };
  },

  forecast_net_worth(input, ctx) {
    const months = clamp(Math.round(Number(input.months) || 6), 1, 24);
    const ins = ctx.insights;
    const f = forecastNetWorth(ins.series, ins.structural, months);
    return {
      netWorthNow: rnd(ins.nowNw), method: f.method, monthlyChange: rnd(f.perMonth),
      historyDays: ins.quality.historyDays, dataQuality: ins.quality.label,
      confidenceNote: f.weight < 0.4 ? "Mostly plan-based because history is short." : "Includes the user's real history.",
      points: f.points.map((p) => ({
        month: p.k, date: dayToISO(Math.round(p.day)),
        likely: rnd(p.y), low: rnd(p.lo), high: rnd(p.hi),
      })),
    };
  },

  analyze_spending(_input, ctx) {
    const ins = ctx.insights;
    return {
      plannedMonthlyLiving: rnd(ins.livingPlan),
      loggedShareOfPlanLastMonth: ins.loggedShare === null ? null : Number(ins.loggedShare.toFixed(2)),
      months: ins.fullMonths.slice(-12).map((m) => ({ month: m.key, total: rnd(m.total) })),
      currentMonthSoFar: rnd(ins.spendMonths.find((m) => m.partial)?.total || 0),
      categories: ins.trends.slice(0, 8).map((t) => ({
        category: t.category, lastMonth: rnd(t.now), prior3MonthAvg: rnd(t.base),
        changePercent: t.delta === null ? null : rnd(t.delta * 100),
      })),
      unusualSpends: ins.anomalies.map((a) => ({
        date: a.date, category: a.category, amount: rnd(a.amount), timesTypical: Number(a.times.toFixed(1)),
      })),
      forecastNext3Months: ins.spendForecast?.points.map((p) => ({
        month: p.k, likely: rnd(p.y), low: rnd(p.lo), high: rnd(p.hi),
      })) || [],
      forecastMethod: ins.spendForecast?.method || "no data",
    };
  },

  simulate_purchase(input, ctx) {
    const amount = amountOf(input.amount);
    const timing = input.timing === "after_salary" ? "after_salary" : "now";
    const before = outcome(ctx.profile, ctx.today);
    let after;
    if (timing === "now") {
      const copy = clone(ctx.profile);
      copy.currentCash -= amount;
      after = outcome(copy, ctx.today);
    } else {
      after = {
        ...before, trulyUsable: before.trulyUsable - amount,
        saveInvestPotential: before.saveInvestPotential - amount,
      };
    }
    const verdict = after.trulyUsable < 0 || after.lowestCashBeforeSalary < 0 ? "not_affordable"
      : after.saveInvestPotential < 0 ? "tight_uses_savings_money" : "affordable";
    return { amount, timing, before, after, verdict, cashAfter: rnd(ctx.profile.currentCash - (timing === "now" ? amount : 0)) };
  },

  simulate_debt_payoff(input, ctx) {
    const extra = amountOf(input.extra_monthly ?? 0, true);
    const people = {
      borrowed: rnd(ctx.timeline.borrowedTotal),
      plannedAfterNextSalary: rnd(ctx.timeline.plannedTotal),
      remainingAfterPlanned: rnd(ctx.timeline.remainingTotal),
      clearedByCycle: ctx.timeline.remainingTotal > 0 ? 2 : ctx.timeline.borrowedTotal > 0 ? 1 : 0,
    };
    if (!ctx.profile.loans.some((l) => l.balance > 0)) return { emiLoans: false, peopleDebt: people };
    const base = simulateLoans(ctx.profile.loans, 0, ctx.today);
    const boosted = simulateLoans(ctx.profile.loans, extra, ctx.today);
    return {
      emiLoans: true, peopleDebt: people, extraMonthly: extra,
      payoffOrder: base.order.map((_, i) => `Loan order ${i + 1}`),
      current: { months: base.months, totalInterest: rnd(base.totalInterest), cleared: base.cleared },
      withExtra: { months: boosted.months, totalInterest: rnd(boosted.totalInterest), cleared: boosted.cleared },
      monthsSaved: base.months - boosted.months,
      interestSaved: rnd(base.totalInterest - boosted.totalInterest),
    };
  },

  project_investment(input, ctx) {
    const monthly = amountOf(input.monthly);
    const years = clamp(Math.round(Number(input.years) || 10), 1, 30);
    const risk = RISK_MODEL[input.risk] ? input.risk : ctx.profile.risk;
    const mc = monteCarloSip({ monthly, years, ...RISK_MODEL[risk] });
    const marks = [...new Set([1, 3, 5, 10, 15, 20, years].filter((y) => y <= years))].sort((a, b) => a - b);
    return {
      monthly, risk, assumedAnnualReturn: RISK_MODEL[risk].annualReturn, assumedVolatility: RISK_MODEL[risk].annualVol,
      note: "Illustrative simulation of 600 market paths. Not a guarantee.",
      horizons: marks.map((y) => ({
        years: y, contributed: monthly * y * 12,
        pessimistic: rnd(mc.p10[y * 12]), median: rnd(mc.p50[y * 12]), optimistic: rnd(mc.p90[y * 12]),
      })),
    };
  },

  compare_scenarios(input, ctx) {
    const list = Array.isArray(input.scenarios) ? input.scenarios.slice(0, 4) : [];
    if (!list.length) throw new Error("scenarios required");
    return {
      baseline: outcome(ctx.profile, ctx.today),
      scenarios: list.map((s) => {
        const copy = clone(ctx.profile);
        const applied = [];
        for (const ch of (Array.isArray(s.changes) ? s.changes.slice(0, 8) : [])) {
          if (!FIELD_SET.has(ch.field)) continue;
          let v = Math.max(0, Number(ch.value) || 0);
          if (ch.field === "payday" || ch.field === "rentDay") {
            v = clamp(Math.round(v || 1), 1, 31);
          }
          copy[ch.field] = v;
          applied.push(`${ch.field}=${rnd(v)}`);
        }
        return { name: String(s.name || "Scenario").slice(0, 40), applied, ...outcome(copy, ctx.today) };
      }),
    };
  },

  propose_updates(input, ctx) {
    const valid = sanitizeAiActions(input.actions, ctx.profile, ctx.timeline, ctx.replacements);
    const rejected = (Array.isArray(input.actions) ? Math.min(5, input.actions.length) : 0) - valid.length;
    if (!valid.length) {
      throw new Error("No valid actions. Check labels (Person n / Loan n), amounts and available cash.");
    }
    ctx.proposed = valid;
    return {
      accepted: valid.map((a) => anonymizeText(a.label, ctx.replacements)), rejectedCount: Math.max(0, rejected),
      status: "Shown to the user for approval. Nothing has been changed.",
    };
  },
};

export function executeTool(name, input, ctx) {
  const fn = Object.hasOwn(TOOLS, name) ? TOOLS[name] : null;
  if (!fn) throw new Error(`Unknown tool ${name}`);
  return fn(input && typeof input === "object" ? input : {}, ctx);
}

/* ---------------- conversation ---------------- */

function pushMessage(list, role, content) {
  const last = list[list.length - 1];
  if (last && last.role === role && typeof last.content === "string" && typeof content === "string") {
    last.content += `\n\n${content}`;
  } else {
    list.push({ role, content });
  }
}

export function toAnthropicHistory(history, replacements) {
  const out = [];
  for (const m of (Array.isArray(history) ? history : []).slice(-6)) {
    if (!m || typeof m.text !== "string" || !m.text.trim()) continue;
    const role = m.role === "user" ? "user" : "assistant";
    if (!out.length && role !== "user") continue; // must start with the user
    pushMessage(out, role, anonymizeText(m.text, replacements).slice(0, 1500));
  }
  return out;
}

export async function runAgent({
  settings: rawSettings, question, profile, calc, timeline, insights, history = [],
  onStep, fetchImpl = globalThis.fetch, today = new Date(),
}) {
  const settings = sanitizeAiSettings(rawSettings);
  const gemini = settings.provider === "gemini";
  if (!gemini && settings.provider !== "claude") throw new Error("Agent mode is not selected.");
  if (typeof fetchImpl !== "function") throw new Error("Fetch is not available in this browser.");

  const replacements = labelReplacements(profile, timeline);
  const snapshot = buildFinanceSnapshot(profile, calc, timeline, { insights: insightSummary(insights) });
  const model = gemini
    ? (settings.geminiDeepModel && isComplexQuestion(question) ? settings.geminiDeepModel : settings.geminiModel)
    : pickClaudeModel(settings.claudeModel, question);
  const messages = toAnthropicHistory(history, replacements);
  pushMessage(messages, "user",
    `Finance snapshot (NPR, names anonymized):\n${JSON.stringify(snapshot)}\n\nQuestion: ${anonymizeText(String(question || "").trim(), replacements).slice(0, 500)}`);

  const ctx = makeToolContext({ profile, calc, timeline, insights, replacements, today });
  const url = normalizeWorkerUrl(settings.workerUrl, gemini ? "/gemini" : "/agent");
  const headers = {
    "Content-Type": "application/json",
    ...(settings.workerPasscode ? { "X-Advisor-Passcode": settings.workerPasscode } : {}),
  };
  const steps = [];
  let usedModel = model;
  let degraded = false;

  for (let turn = 0; turn < MAX_AGENT_STEPS; turn += 1) {
    onStep?.({ phase: "thinking", turn });
    let data;
    try {
      data = await fetchJson(url, { method: "POST", headers, body: JSON.stringify({ model, messages }) }, fetchImpl, 90000);
    } catch (error) {
      throw friendlyError(error, settings.provider);
    }
    const blocks = Array.isArray(data.content) ? data.content : [];
    usedModel = data.modelLabel || data.model || usedModel;
    if (data.degraded) degraded = true;
    messages.push({ role: "assistant", content: blocks });
    const uses = blocks.filter((b) => b.type === "tool_use");

    if (data.stop_reason === "tool_use" && uses.length) {
      const results = [];
      for (const use of uses) {
        onStep?.({ phase: "tool", tool: use.name, label: TOOL_LABELS[use.name] || use.name });
        let out;
        let failed = false;
        try { out = executeTool(use.name, use.input, ctx); } catch (error) {
          out = { error: String(error?.message || error) };
          failed = true;
        }
        steps.push({ tool: use.name, label: TOOL_LABELS[use.name] || use.name, ok: !failed });
        results.push({
          type: "tool_result", tool_use_id: use.id,
          content: JSON.stringify(out).slice(0, 6000), ...(failed ? { is_error: true } : {}),
        });
      }
      messages.push({ role: "user", content: results });
      continue;
    }

    let answer = blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
    answer = restoreText(answer, replacements);
    if (!answer && ctx.proposed.length) answer = "I prepared an update for you.\n\nTap **Apply update** if you agree. Nothing changes until then.";
    if (!answer) throw new Error("The model returned an empty answer.");
    if (ctx.proposed.length && !/apply update/i.test(answer)) {
      answer += "\n\nTap **Apply update** if you agree. Nothing changes until then.";
    }
    if (degraded) answer += "\n\n(Gemini answered without tools because this model rejected tool mode. Pick a different model for the full agent.)";
    return { answer: answer.slice(0, 5000), actions: ctx.proposed, steps, model: usedModel };
  }
  throw new Error("The agent needed too many steps. Try a more specific question.");
}

