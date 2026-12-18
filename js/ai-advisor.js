// Optional AI advisor client.
//
// Modes:
// - cloudflare: Mistral Small 3.1 24B on Cloudflare Workers AI (free daily
//   allowance, called through the user's own Worker in /worker).
// - mistral: direct Mistral API with a key pasted by the user. The key is
//   stored only in this browser and is never included in backups or code.
// - local: handled by advisor.js, no network call.
//
// Privacy: people and loan names are replaced with Person 1 / Loan 1 before
// anything is sent. Spend notes are never sent. Labels are restored locally
// in the answer.

import {
  EXPENSE_FIELDS, allocationForPotential, isoDate, parseISODate,
} from "./finance.js";

export const AI_SETTINGS_KEY = "finance-manager-ai-settings-v1";
export const CLOUDFLARE_MISTRAL_MODEL = "@cf/mistralai/mistral-small-3.1-24b-instruct";

export const DEFAULT_AI_SETTINGS = {
  provider: "local", // local | cloudflare | mistral
  workerUrl: "",
  workerPasscode: "",
  mistralApiKey: "",
  mistralModel: "mistral-small-latest",
};

export const ADVISOR_SYSTEM_PROMPT = [
  "You are the finance advisor inside a personal budgeting app for Nepal.",
  "Use only the finance snapshot provided. Do not invent income, debts, dates, prices, tax rules, or investment returns.",
  "The snapshot amounts are Nepalese rupees. Write amounts like Rs. 10,500 and bold the most important amount with **...**.",
  "Definitions: trulyUsable is cash after next salary and planned people repayments, minus reserving next rent and remaining people debt. potential is trulyUsable minus one month of living expenses, so it is the amount available to save or invest this cycle.",
  "People debt is repaid after salary in planned amounts; it is not EMI. Keep rent and remaining people debt reserved before suggesting spending or investing.",
  "Answer the exact question first, then give the reason and one clear next action. Be concise: usually 3 to 7 short lines.",
  "Use plain lines, simple hyphen bullets, or numbered steps. Do not use markdown headings or tables.",
  "If the snapshot does not contain enough information, say what is missing instead of guessing.",
  "This is general education from the user's numbers, not regulated personal financial advice. Mention that only for investing or borrowing decisions.",
].join("\n");

const round = (n) => Math.round(Number(n) || 0);
const escapeRegExp = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function sanitizeAiSettings(input) {
  const raw = input && typeof input === "object" ? input : {};
  const provider = ["local", "cloudflare", "mistral"].includes(raw.provider)
    ? raw.provider : "local";
  const model = String(raw.mistralModel || "").trim();
  return {
    provider,
    workerUrl: String(raw.workerUrl || "").trim().slice(0, 300),
    workerPasscode: String(raw.workerPasscode || "").slice(0, 200),
    mistralApiKey: String(raw.mistralApiKey || "").trim().slice(0, 300),
    mistralModel: /^[a-z0-9][a-z0-9._-]*$/i.test(model)
      ? model : DEFAULT_AI_SETTINGS.mistralModel,
  };
}

export function loadAiSettings(storage = globalThis.localStorage) {
  try {
    return sanitizeAiSettings(JSON.parse(storage?.getItem(AI_SETTINGS_KEY) || "{}"));
  } catch {
    return { ...DEFAULT_AI_SETTINGS };
  }
}

export function saveAiSettings(settings, storage = globalThis.localStorage) {
  const clean = sanitizeAiSettings(settings);
  try { storage?.setItem(AI_SETTINGS_KEY, JSON.stringify(clean)); } catch { /* blocked/full */ }
  return clean;
}

function labelReplacements(profile, timeline) {
  const replacements = [];
  timeline.people.forEach((person, i) => {
    if (person.name?.trim()) {
      replacements.push({ label: `Person ${i + 1}`, name: person.name.trim() });
    }
  });
  profile.loans.forEach((loan, i) => {
    if (loan.name?.trim()) {
      replacements.push({ label: `Loan ${i + 1}`, name: loan.name.trim() });
    }
  });
  return replacements.sort((a, b) => b.name.length - a.name.length);
}

export function anonymizeText(textValue, replacements) {
  let out = String(textValue ?? "");
  for (const { label, name } of replacements) {
    out = out.replace(new RegExp(escapeRegExp(name), "gi"), label);
  }
  return out;
}

export function restoreText(textValue, replacements) {
  let out = String(textValue ?? "");
  for (const { label, name } of replacements) {
    out = out.replace(new RegExp(`\\b${escapeRegExp(label)}\\b`, "g"), name);
  }
  return out;
}

export function buildFinanceSnapshot(profile, calc, timeline) {
  const allocation = allocationForPotential(profile, calc, timeline);
  const expenses = {};
  for (const field of EXPENSE_FIELDS) expenses[field.key] = round(profile[field.key]);

  const recentSpendByCategory = {};
  let recentSpendTotal = 0;
  for (const spend of profile.spends || []) {
    const date = parseISODate(spend.date);
    const ageDays = (timeline.today - date) / 86400000;
    if (ageDays >= 0 && ageDays <= 30) {
      const category = String(spend.category || "Other").slice(0, 30);
      recentSpendByCategory[category] = round((recentSpendByCategory[category] || 0) + spend.amount);
      recentSpendTotal += spend.amount;
    }
  }

  return {
    currency: "NPR",
    today: isoDate(timeline.today),
    goal: profile.goal,
    riskProfile: profile.risk,
    cashNow: round(profile.currentCash),
    otherSavingsNotCash: round(profile.savings),
    emergencyFund: round(profile.emergencyFund),
    emergencyTarget3Months: round(calc.emergencyTarget),
    emergencyMonthsCovered: Number(calc.emergencyMonths.toFixed(1)),
    monthlyIncome: round(calc.income),
    salaryDayOfMonth: profile.payday,
    nextSalaryDate: isoDate(timeline.salary1),
    followingSalaryDate: isoDate(timeline.salary2),
    rent: round(profile.rent),
    rentDayOfMonth: profile.rentDay,
    nextRentDate: isoDate(timeline.rent1),
    rentBeforeSalary: timeline.rentBeforeSalary,
    nextRentAfterSalaryDate: isoDate(timeline.nextRentAfterSalary),
    monthlyExpenses: expenses,
    totalMonthlyExpensesIncludingRent: round(calc.expenses),
    monthlyLivingExpensesExcludingRent: round(timeline.living),
    essentialMonthly: round(calc.essential),
    wantsMonthly: round(calc.wants),
    largestExpense: {
      label: calc.largestExpense.label,
      amount: round(calc.largestExpense.amount),
    },
    freeCashBeforePeopleDebt: round(calc.freeCash),
    healthScore: calc.score,
    healthLabel: calc.scoreLabel,
    timeline: {
      lowestCashBeforeSalary: round(timeline.lowestBeforeSalary),
      balanceAfterNextSalary: round(timeline.balanceAfterSalary),
      balanceAfterSalaryAndPlannedRepayments: round(timeline.balanceAfterRepay),
      trulyUsableAfterReservingNextRentAndRemainingPeopleDebt: round(timeline.trulyUsable),
      saveOrInvestPotentialAfterLivingExpenses: round(timeline.potential),
    },
    peopleDebt: timeline.people.map((person, i) => ({
      label: `Person ${i + 1}`,
      borrowed: round(person.borrowed),
      plannedAfterNextSalary: round(person.planned),
      remainingAfterPlannedPayment: round(person.remaining),
    })),
    peopleDebtTotals: {
      borrowed: round(timeline.borrowedTotal),
      plannedAfterNextSalary: round(timeline.plannedTotal),
      remainingAfterPlannedPayments: round(timeline.remainingTotal),
    },
    emiLoans: profile.loans.map((loan, i) => ({
      label: `Loan ${i + 1}`,
      balance: round(loan.balance),
      annualInterestPercent: Number(loan.rate) || 0,
      monthlyEmi: round(loan.emi),
    })),
    emiTotals: {
      balance: round(calc.totalDebt),
      monthlyEmi: round(calc.totalEmi),
      emiShareOfIncomePercent: round(calc.dti * 100),
    },
    suggestedAllocationOfPotential: {
      emergencyFund: round(allocation.emergencyAmount),
      invest: round(allocation.investAmount),
      investSplit: allocation.investSplit.map((item) => ({
        label: item.label,
        amount: round(item.amount),
        sharePercent: round(item.share * 100),
      })),
    },
    loggedSpendLast30Days: {
      total: round(recentSpendTotal),
      byCategory: recentSpendByCategory,
    },
  };
}

export function buildAdvisorPayload(question, profile, calc, timeline, history = []) {
  const replacements = labelReplacements(profile, timeline);
  const cleanHistory = (Array.isArray(history) ? history : [])
    .filter((m) => m && typeof m.text === "string" && m.text.trim())
    .slice(-6)
    .map((m) => ({
      role: m.role === "user" ? "user" : "assistant",
      content: anonymizeText(m.text, replacements).slice(0, 1000),
    }));
  return {
    question: anonymizeText(String(question || "").trim(), replacements).slice(0, 500),
    snapshot: buildFinanceSnapshot(profile, calc, timeline),
    history: cleanHistory,
    replacements,
  };
}

export function normalizeWorkerUrl(value, endpoint = "/advisor") {
  let raw = String(value || "").trim();
  if (!raw) throw new Error("Paste your Cloudflare Worker URL first.");
  if (!/^https?:\/\//i.test(raw)) {
    raw = `${/^(localhost|127\.0\.0\.1)(:|\/|$)/i.test(raw) ? "http" : "https"}://${raw}`;
  }
  let url;
  try { url = new URL(raw); } catch { throw new Error("That Worker URL does not look valid."); }
  const local = ["localhost", "127.0.0.1"].includes(url.hostname);
  if (!local && url.protocol !== "https:") throw new Error("Worker URL must start with https://");
  if (!local && !url.hostname.endsWith(".workers.dev")) {
    throw new Error("Use your *.workers.dev URL. Custom domains are blocked by this app's security policy.");
  }
  url.search = "";
  url.hash = "";
  if (url.pathname === "/" || url.pathname === "") url.pathname = endpoint;
  else if (endpoint === "/health" && /\/advisor\/?$/.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\/advisor\/?$/, "/health");
  } else if (endpoint === "/advisor" && /\/health\/?$/.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\/health\/?$/, "/advisor");
  }
  return url.toString().replace(/\/$/, "");
}

async function fetchJson(url, options, fetchImpl) {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 30000) : null;
  let response;
  try {
    response = await fetchImpl(url, {
      ...options,
      ...(controller ? { signal: controller.signal } : {}),
    });
  } catch (error) {
    if (error?.name === "AbortError") throw new Error("AI request timed out after 30 seconds.");
    throw new Error("Could not reach the AI service. Check internet and the saved URL/key.");
  } finally {
    if (timer) clearTimeout(timer);
  }

  const textValue = await response.text();
  let data = {};
  try { data = textValue ? JSON.parse(textValue) : {}; } catch { data = { message: textValue }; }
  if (!response.ok) {
    const detail = (typeof data?.error === "string" ? data.error : data?.error?.message)
      || data?.detail || data?.message || response.statusText;
    const error = new Error(String(detail || `Request failed (${response.status})`).slice(0, 300));
    error.status = response.status;
    throw error;
  }
  return data;
}

function friendlyError(error, provider) {
  if (provider === "mistral" && error.status === 402) {
    return new Error("Mistral Free mode has no API usage (HTTP 402). Add prepaid credits and enable pay-as-you-go, or use Free Mistral via Cloudflare.");
  }
  if (error.status === 401 || error.status === 403) {
    return new Error(provider === "mistral"
      ? "Mistral rejected the API key. Check the full key and its expiry."
      : "Worker rejected the request. Check the passcode and ALLOWED_ORIGINS in Cloudflare.");
  }
  if (error.status === 429) {
    return new Error(provider === "cloudflare"
      ? "Cloudflare free AI allowance or rate limit reached. It resets at 00:00 UTC."
      : "Mistral rate limit reached. Wait a little and try again.");
  }
  return error;
}

export async function askAiAdvisor({
  settings: rawSettings, question, profile, calc, timeline, history = [],
  fetchImpl = globalThis.fetch,
}) {
  const settings = sanitizeAiSettings(rawSettings);
  if (settings.provider === "local") throw new Error("AI mode is set to Local.");
  if (typeof fetchImpl !== "function") throw new Error("Fetch is not available in this browser.");

  const payload = buildAdvisorPayload(question, profile, calc, timeline, history);
  let answer = "";

  try {
    if (settings.provider === "cloudflare") {
      const data = await fetchJson(normalizeWorkerUrl(settings.workerUrl), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(settings.workerPasscode
            ? { "X-Advisor-Passcode": settings.workerPasscode } : {}),
        },
        body: JSON.stringify({
          question: payload.question,
          snapshot: payload.snapshot,
          history: payload.history,
        }),
      }, fetchImpl);
      answer = data.answer || data.response || data.choices?.[0]?.message?.content || "";
    } else {
      if (!settings.mistralApiKey) throw new Error("Paste your Mistral API key first.");
      const data = await fetchJson("https://api.mistral.ai/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${settings.mistralApiKey}`,
        },
        body: JSON.stringify({
          model: settings.mistralModel,
          temperature: 0.2,
          max_tokens: 650,
          messages: [
            { role: "system", content: ADVISOR_SYSTEM_PROMPT },
            ...payload.history,
            {
              role: "user",
              content: `Finance snapshot (NPR):\n${JSON.stringify(payload.snapshot)}\n\nQuestion: ${payload.question}`,
            },
          ],
        }),
      }, fetchImpl);
      answer = data.choices?.[0]?.message?.content || "";
    }
  } catch (error) {
    throw friendlyError(error, settings.provider);
  }

  answer = restoreText(String(answer || "").trim(), payload.replacements);
  if (!answer) throw new Error("AI returned an empty answer.");
  return answer.slice(0, 4000);
}

export async function testAiConnection(rawSettings, fetchImpl = globalThis.fetch) {
  const settings = sanitizeAiSettings(rawSettings);
  if (settings.provider === "local") return "Local advisor is ready. No network needed.";
  try {
    if (settings.provider === "cloudflare") {
      const data = await fetchJson(normalizeWorkerUrl(settings.workerUrl, "/health"), {
        method: "GET",
        headers: settings.workerPasscode
          ? { "X-Advisor-Passcode": settings.workerPasscode } : {},
      }, fetchImpl);
      return `Worker connected. Model: ${data.model || CLOUDFLARE_MISTRAL_MODEL}`;
    }
    if (!settings.mistralApiKey) throw new Error("Paste your Mistral API key first.");
    await fetchJson("https://api.mistral.ai/v1/models", {
      method: "GET",
      headers: { Authorization: `Bearer ${settings.mistralApiKey}` },
    }, fetchImpl);
    return "Mistral key accepted. Note: this does not prove billing/API usage is enabled.";
  } catch (error) {
    throw friendlyError(error, settings.provider);
  }
}
