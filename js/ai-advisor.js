// Optional AI advisor client.
//
// Modes:
// - claude: the Agent. Claude (Sonnet / Opus / Fable) through your own Worker
//   with tool use; the tools run in this app on your data (see agent.js).
// - cloudflare: GPT-OSS 120B on Cloudflare Workers AI (free daily
//   allowance, called through the user's own Worker in /worker).
// - mistral: direct Mistral API with a key pasted by the user. The key is
//   stored only in this browser and is never included in backups or code.
// - local: handled by advisor.js, no network call.
//
// Privacy: people and loan names are replaced with Person 1 / Loan 1 before
// anything is sent. Spend notes are never sent. Labels are restored locally
// in the answer.

import {
  EXPENSE_FIELDS, allocationForPotential, clamp, computeTimeline, fmt,
  isoDate, monthlyAfter, parseISODate,
} from "./finance.js";

export const AI_SETTINGS_KEY = "finance-manager-ai-settings-v1";
export const CLOUDFLARE_AI_MODEL = "@cf/openai/gpt-oss-120b";
export const CLOUDFLARE_AI_MODEL_LABEL = "GPT-OSS 120B";
// Backwards-compatible alias for older imports/tests.
export const CLOUDFLARE_MISTRAL_MODEL = CLOUDFLARE_AI_MODEL;

export const DEFAULT_AI_SETTINGS = {
  provider: "local", // local | cloudflare | claude | mistral
  claudeModel: "auto", // auto | sonnet | opus | fable
  geminiModel: "gemini-3.8-flash",
  geminiDeepModel: "", // optional stronger model for planning questions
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
  "Use plain lines, simple hyphen bullets, or numbered steps inside answer. Do not use markdown headings or tables.",
  "If the snapshot does not contain enough information, say what is missing instead of guessing.",
  "This is general education from the user's numbers, not regulated personal financial advice. Mention that only for investing or borrowing decisions.",
  "",
  "OUTPUT FORMAT - follow exactly:",
  "Return ONLY one valid JSON object. No markdown, no code fence, no text before or after it.",
  "{\"answer\":\"your reply text\",\"actions\":[]}",
  "actions is a list of proposed app updates. The app shows them to the user and changes nothing until the user taps Apply update. Never claim numbers are already updated.",
  "Use actions=[] for pure questions such as can I afford, how much, or when, unless the user asks you to prepare or apply an update.",
  "Propose actions when the user tells you something happened (spent, paid, received), asks to record/update/change a number, or asks for a plan suggestion that changes numbers.",
  "If actions is not empty, end answer with: Tap **Apply update** if you agree. Nothing changes until then.",
  "Maximum 5 actions. Amounts are whole NPR numbers with no commas. Do not duplicate or conflict actions. If amount or target is unclear, use actions=[] and ask one clarification question.",
  "Use Person 1 / Loan 1 labels exactly as in the snapshot. Never invent a person or loan.",
  "timing is \"now\" or \"after_salary\". Use after_salary only for a future cash move or actual payment that should auto-apply when the user marks Salary done. Budget and planned-repayment changes use timing \"now\" because they update the plan immediately after approval.",
  "Prefer set_person_planned for changing a future repayment plan. Use pay_person only for an actual payment already made, being made now, or explicitly queued after salary.",
  "Allowed action shapes:",
  "{\"type\":\"set_field\",\"field\":\"salary|otherIncome|currentCash|savings|emergencyFund|rent|groceries|transport|utilities|family|eatingOut|shopping|otherExpenses|payday|rentDay\",\"value\":12345,\"timing\":\"now\"}",
  "{\"type\":\"add_spend\",\"amount\":2000,\"category\":\"Food|Transport|Shopping|Bills|Fun|Other\",\"note\":\"short note\",\"timing\":\"now\"}",
  "{\"type\":\"add_income\",\"amount\":5000,\"note\":\"short note\",\"timing\":\"now\"}",
  "{\"type\":\"move_to_emergency\",\"amount\":5500,\"timing\":\"now|after_salary\"}",
  "{\"type\":\"move_to_savings\",\"amount\":5500,\"timing\":\"now|after_salary\"}",
  "{\"type\":\"set_person_planned\",\"personLabel\":\"Person 1\",\"amount\":30000,\"timing\":\"now\"}",
  "{\"type\":\"pay_person\",\"personLabel\":\"Person 1\",\"amount\":10000,\"timing\":\"now|after_salary\"}",
  "{\"type\":\"set_loan_emi\",\"loanLabel\":\"Loan 1\",\"amount\":12000,\"timing\":\"now\"}",
  "{\"type\":\"pay_loan\",\"loanLabel\":\"Loan 1\",\"amount\":10000,\"timing\":\"now|after_salary\"}",
  "{\"type\":\"mark_rent_paid\",\"timing\":\"now\"}",
  "{\"type\":\"mark_salary_received\",\"timing\":\"now\"}",
].join("\n");

const round = (n) => Math.round(Number(n) || 0);
const escapeRegExp = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function sanitizeAiSettings(input) {
  const raw = input && typeof input === "object" ? input : {};
  const provider = ["local", "cloudflare", "claude", "gemini", "mistral"].includes(raw.provider)
    ? raw.provider : "local";
  const model = String(raw.mistralModel || "").trim();
  return {
    provider,
    workerUrl: String(raw.workerUrl || "").trim().slice(0, 300),
    workerPasscode: String(raw.workerPasscode || "").slice(0, 200),
    mistralApiKey: String(raw.mistralApiKey || "").trim().slice(0, 300),
    mistralModel: /^[a-z0-9][a-z0-9._-]*$/i.test(model)
      ? model : DEFAULT_AI_SETTINGS.mistralModel,
    claudeModel: ["auto", "sonnet", "opus", "fable"].includes(raw.claudeModel)
      ? raw.claudeModel : "auto",
    geminiDeepModel: /^[a-z0-9][a-z0-9._-]{1,60}$/i.test(String(raw.geminiDeepModel || "").trim())
      ? String(raw.geminiDeepModel).trim() : "",
    geminiModel: /^[a-z0-9][a-z0-9._-]{1,60}$/i.test(String(raw.geminiModel || "").trim())
      ? String(raw.geminiModel).trim() : DEFAULT_AI_SETTINGS.geminiModel,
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

export function labelReplacements(profile, timeline) {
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

export function buildFinanceSnapshot(profile, calc, timeline, extra = {}) {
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
    salary: round(profile.salary),
    otherIncome: round(profile.otherIncome),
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
    ...(extra.insights ? { trendsAndForecasts: extra.insights } : {}),
  };
}

export function buildAdvisorPayload(question, profile, calc, timeline, history = [], extra = {}) {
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
    snapshot: buildFinanceSnapshot(profile, calc, timeline, extra),
    history: cleanHistory,
    replacements,
  };
}

/* ---------------- AI proposed actions ----------------
   The model only proposes actions. The app validates them here and
   applies them only after the user taps Apply update. */

const AI_ACTION_TYPES = new Set([
  "set_field", "add_spend", "add_income", "move_to_emergency",
  "move_to_savings", "set_person_planned", "pay_person",
  "set_loan_emi", "pay_loan", "mark_rent_paid", "mark_salary_received",
]);
const EDITABLE_FIELDS = {
  salary: "Salary", otherIncome: "Other income", currentCash: "Cash now",
  savings: "Other savings", emergencyFund: "Emergency fund", rent: "Rent",
  groceries: "Groceries / food", transport: "Transport / fuel",
  utilities: "Utilities / internet / phone", family: "Family / support",
  eatingOut: "Eating out / entertainment", shopping: "Shopping",
  otherExpenses: "Other expenses", payday: "Payday", rentDay: "Rent day",
};
const SPEND_CATEGORIES = new Set(["Food", "Transport", "Shopping", "Bills", "Fun", "Other"]);
const MAX_AI_AMOUNT = 10000000;

function cleanActionAmount(value, allowZero = false) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < 0 || n > MAX_AI_AMOUNT) return null;
  if (!allowZero && n === 0) return null;
  return n;
}
function labelIndex(label, prefix) {
  const match = new RegExp(`^${prefix}\\s+(\\d+)$`, "i").exec(String(label || "").trim());
  return match ? Number(match[1]) - 1 : -1;
}
function makeActionLabel(action, profile) {
  const after = action.timing === "after_salary" ? "After salary: " : "";
  switch (action.type) {
    case "set_field":
      return action.field === "payday" || action.field === "rentDay"
        ? `Set ${EDITABLE_FIELDS[action.field].toLowerCase()} to ${action.value}`
        : `Set ${EDITABLE_FIELDS[action.field]} to ${fmt(action.value)}`;
    case "add_spend":
      return `Log spend ${fmt(action.amount)} (${action.category})${action.note ? `: ${action.note}` : ""} and reduce cash`;
    case "add_income":
      return `Add income ${fmt(action.amount)}${action.note ? `: ${action.note}` : ""} to cash`;
    case "move_to_emergency":
      return `${after}move ${fmt(action.amount)} from cash to emergency fund`;
    case "move_to_savings":
      return `${after}move ${fmt(action.amount)} from cash to other savings`;
    case "set_person_planned":
      return `Set ${action.personName || action.personLabel} planned repayment after salary to ${fmt(action.amount)}`;
    case "pay_person":
      return `${after}pay ${action.personName || action.personLabel} ${fmt(action.amount)}${action.timing === "now" ? " and reduce cash/debt" : ""}`;
    case "set_loan_emi":
      return `Set ${action.loanName || action.loanLabel} EMI to ${fmt(action.amount)}`;
    case "pay_loan":
      return `${after}pay ${fmt(action.amount)} to ${action.loanName || action.loanLabel}${action.timing === "now" ? " and reduce cash/balance" : ""}`;
    case "mark_rent_paid":
      return `Mark rent ${fmt(profile?.rent || 0)} paid and reduce cash`;
    case "mark_salary_received":
      return `Mark salary ${fmt((profile?.salary || 0) + (profile?.otherIncome || 0))} received and add to cash`;
    default:
      return action.type;
  }
}

export function sanitizeAiActions(rawActions, profile, timeline, replacements = []) {
  if (!Array.isArray(rawActions)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of rawActions.slice(0, 5)) {
    if (!raw || typeof raw !== "object") continue;
    const type = String(raw.type || "");
    if (!AI_ACTION_TYPES.has(type)) continue;
    const canQueue = ["move_to_emergency", "move_to_savings", "pay_person", "pay_loan"].includes(type);
    const action = {
      id: `ai-action-${out.length + 1}-${type}`,
      type,
      timing: canQueue && raw.timing === "after_salary" ? "after_salary" : "now",
    };

    if (type === "set_field") {
      if (!Object.hasOwn(EDITABLE_FIELDS, raw.field)) continue;
      let value = cleanActionAmount(raw.value, true);
      if (value === null) continue;
      if (raw.field === "payday" || raw.field === "rentDay") value = clamp(value || 1, 1, 31);
      action.field = raw.field;
      action.value = value;
    } else if (type === "add_spend" || type === "add_income") {
      const amount = cleanActionAmount(raw.amount);
      if (amount === null) continue;
      action.amount = amount;
      if (type === "add_spend") {
        action.category = SPEND_CATEGORIES.has(raw.category) ? raw.category : "Other";
      }
      action.note = restoreText(String(raw.note || "").slice(0, 80), replacements);
    } else if (type === "move_to_emergency" || type === "move_to_savings") {
      const amount = cleanActionAmount(raw.amount);
      if (amount === null) continue;
      const available = action.timing === "after_salary"
        ? Math.max(profile.currentCash, timeline.balanceAfterSalary || 0)
        : profile.currentCash;
      if (amount > available) continue;
      action.amount = amount;
    } else if (type === "set_person_planned" || type === "pay_person") {
      const index = labelIndex(raw.personLabel, "Person");
      const person = profile.peopleDebts[index];
      const amount = cleanActionAmount(raw.amount, type === "set_person_planned");
      if (!person || amount === null || amount > person.borrowed) continue;
      action.personLabel = `Person ${index + 1}`;
      action.personId = person.id;
      action.personName = person.name || action.personLabel;
      action.amount = amount;
    } else if (type === "set_loan_emi" || type === "pay_loan") {
      const index = labelIndex(raw.loanLabel, "Loan");
      const loan = profile.loans[index];
      const amount = cleanActionAmount(raw.amount, type === "set_loan_emi");
      if (!loan || amount === null) continue;
      if (type === "pay_loan" && amount > loan.balance) continue;
      action.loanLabel = `Loan ${index + 1}`;
      action.loanId = loan.id;
      action.loanName = loan.name || action.loanLabel;
      action.amount = amount;
    }

    action.label = makeActionLabel(action, profile);
    const key = JSON.stringify({ ...action, id: undefined, label: undefined });
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(action);
  }
  return out;
}

export function sanitizeStoredAiActions(rawActions) {
  if (!Array.isArray(rawActions)) return [];
  return rawActions.slice(0, 5).filter((a) => a && AI_ACTION_TYPES.has(a.type)).map((a, i) => ({
    id: String(a.id || `ai-action-${i + 1}-${a.type}`).slice(0, 80),
    type: a.type,
    timing: a.timing === "after_salary" ? "after_salary" : "now",
    ...(a.field && Object.hasOwn(EDITABLE_FIELDS, a.field) ? { field: a.field } : {}),
    ...(Number.isFinite(Number(a.value)) ? { value: Math.round(Number(a.value)) } : {}),
    ...(Number.isFinite(Number(a.amount)) ? { amount: Math.round(Number(a.amount)) } : {}),
    ...(a.category ? { category: SPEND_CATEGORIES.has(a.category) ? a.category : "Other" } : {}),
    ...(a.note ? { note: String(a.note).slice(0, 80) } : {}),
    ...(a.personLabel ? { personLabel: String(a.personLabel).slice(0, 30) } : {}),
    ...(a.personId ? { personId: String(a.personId).slice(0, 80) } : {}),
    ...(a.personName ? { personName: String(a.personName).slice(0, 40) } : {}),
    ...(a.loanLabel ? { loanLabel: String(a.loanLabel).slice(0, 30) } : {}),
    ...(a.loanId ? { loanId: String(a.loanId).slice(0, 80) } : {}),
    ...(a.loanName ? { loanName: String(a.loanName).slice(0, 40) } : {}),
    label: String(a.label || a.type).slice(0, 220),
  }));
}

export function parseAiAdvisorResponse(value) {
  if (value && typeof value === "object") {
    return {
      answer: String(value.answer || value.response || ""),
      actions: Array.isArray(value.actions) ? value.actions : [],
    };
  }
  const text = String(value || "").trim()
    .replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const candidates = [text];
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) candidates.push(text.slice(start, end + 1));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && ("answer" in parsed || "actions" in parsed)) {
        return {
          answer: String(parsed.answer || ""),
          actions: Array.isArray(parsed.actions) ? parsed.actions : [],
        };
      }
    } catch { /* fall through to plain text */ }
  }
  return { answer: text, actions: [] };
}

export function applyAiActions(profile, rawActions, timeline, options = {}) {
  const actions = sanitizeStoredAiActions(rawActions);
  const t = timeline || computeTimeline(profile);
  const appliedLabels = [];
  const queuedLabels = [];
  const queuedActions = [];
  const skippedLabels = [];
  const skippedActions = [];
  const skip = (action, reason) => {
    skippedLabels.push(`${action.label} (skipped: ${reason})`);
    skippedActions.push(action);
  };

  for (const action of actions) {
    if (action.timing === "after_salary" && options.queueAfterSalary) {
      queuedActions.push(action);
      queuedLabels.push(action.label);
      continue;
    }
    if (action.type === "set_field") {
      if (!action.field || !Number.isFinite(action.value)) { skip(action, "invalid field"); continue; }
      profile[action.field] = action.field === "payday" || action.field === "rentDay"
        ? clamp(action.value || 1, 1, 31) : Math.max(0, action.value);
      if (action.field === "payday") profile.salaryNextOverride = null;
      if (action.field === "rentDay") profile.rentNextOverride = null;
    } else if (action.type === "add_spend") {
      if (!action.amount) { skip(action, "invalid amount"); continue; }
      profile.currentCash -= action.amount;
      profile.spends.unshift({
        id: `spend-ai-${Date.now()}-${appliedLabels.length}`,
        date: isoDate(new Date()),
        amount: action.amount,
        category: action.category || "Other",
        note: action.note || "",
      });
    } else if (action.type === "add_income") {
      if (!action.amount) { skip(action, "invalid amount"); continue; }
      profile.currentCash += action.amount;
    } else if (action.type === "move_to_emergency" || action.type === "move_to_savings") {
      if (!action.amount) { skip(action, "invalid amount"); continue; }
      if (action.amount > profile.currentCash) { skip(action, "not enough cash"); continue; }
      profile.currentCash -= action.amount;
      if (action.type === "move_to_emergency") profile.emergencyFund += action.amount;
      else profile.savings += action.amount;
    } else if (action.type === "set_person_planned" || action.type === "pay_person") {
      const person = profile.peopleDebts.find((d) => d.id === action.personId);
      if (!person || !Number.isFinite(action.amount)) { skip(action, "person not found"); continue; }
      if (action.type === "set_person_planned") {
        person.planned = clamp(action.amount, 0, person.borrowed);
      } else {
        const amount = Math.min(action.amount, person.borrowed);
        if (amount <= 0) { skip(action, "nothing owed"); continue; }
        profile.currentCash -= amount;
        const remaining = Math.max(0, Math.round(person.borrowed) - amount);
        if (remaining === 0) {
          profile.peopleDebts = profile.peopleDebts.filter((d) => d.id !== person.id);
        } else {
          person.borrowed = remaining;
          person.planned = options.fromQueue
            ? remaining : clamp(person.planned, 0, remaining);
        }
      }
    } else if (action.type === "set_loan_emi" || action.type === "pay_loan") {
      const loan = profile.loans.find((l) => l.id === action.loanId);
      if (!loan || !Number.isFinite(action.amount)) { skip(action, "loan not found"); continue; }
      if (action.type === "set_loan_emi") {
        loan.emi = Math.max(0, action.amount);
      } else {
        const amount = Math.min(action.amount, loan.balance);
        if (amount <= 0) { skip(action, "nothing owed"); continue; }
        profile.currentCash -= amount;
        loan.balance = Math.max(0, Math.round(loan.balance) - amount);
        if (loan.balance === 0) loan.emi = 0;
      }
    } else if (action.type === "mark_rent_paid") {
      profile.currentCash -= profile.rent;
      profile.rentNextOverride = isoDate(monthlyAfter(profile.rentDay, t.rent1));
    } else if (action.type === "mark_salary_received") {
      profile.currentCash += profile.salary + profile.otherIncome;
      profile.salaryNextOverride = isoDate(monthlyAfter(profile.payday, t.salary1));
    } else {
      skip(action, "unknown action");
      continue;
    }
    appliedLabels.push(action.label);
  }
  if (appliedLabels.length || queuedLabels.length) profile.isSample = false;
  return { appliedLabels, queuedLabels, queuedActions, skippedLabels, skippedActions };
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
  else url.pathname = url.pathname.replace(/\/(advisor|health|agent|gemini|gemini-test|gemini-models)\/?$/, endpoint);
  return url.toString().replace(/\/$/, "");
}

export async function loadGeminiModels(rawSettings, fetchImpl = globalThis.fetch) {
  const settings = sanitizeAiSettings(rawSettings);
  const data = await fetchJson(normalizeWorkerUrl(settings.workerUrl, "/gemini-models"), {
    method: "GET",
    headers: settings.workerPasscode ? { "X-Advisor-Passcode": settings.workerPasscode } : {},
  }, fetchImpl, 30000);
  return Array.isArray(data.models) ? data.models : [];
}

export async function fetchJson(url, options, fetchImpl, timeoutMs = 30000) {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  let response;
  try {
    response = await fetchImpl(url, {
      ...options,
      ...(controller ? { signal: controller.signal } : {}),
    });
  } catch (error) {
    if (error?.name === "AbortError") throw new Error(`AI request timed out after ${Math.round(timeoutMs / 1000)} seconds.`);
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

export function friendlyError(error, provider) {
  // The Worker already words Claude errors clearly (credit, rate limit, key).
  if ((provider === "claude" || provider === "gemini") && error.status !== 401 && error.status !== 403) return error;
  if (provider === "mistral" && error.status === 402) {
    return new Error("Mistral Free mode has no API usage (HTTP 402). Add prepaid credits and enable pay-as-you-go, or use Free AI via Cloudflare.");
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
  fetchImpl = globalThis.fetch, extra = {},
}) {
  const settings = sanitizeAiSettings(rawSettings);
  if (settings.provider === "local") throw new Error("AI mode is set to Local.");
  if (settings.provider === "claude" || settings.provider === "gemini") throw new Error("This engine runs through the agent. Use runAgent().");
  if (typeof fetchImpl !== "function") throw new Error("Fetch is not available in this browser.");

  const payload = buildAdvisorPayload(question, profile, calc, timeline, history, extra);
  let parsed = { answer: "", actions: [] };
  let model = settings.provider === "cloudflare" ? CLOUDFLARE_AI_MODEL : settings.mistralModel;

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
      parsed = parseAiAdvisorResponse(data);
      if (!parsed.answer) {
        parsed = parseAiAdvisorResponse(
          data.choices?.[0]?.message?.content || data.output_text || "",
        );
      }
      model = data.model || model;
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
          max_tokens: 900,
          messages: [
            { role: "system", content: ADVISOR_SYSTEM_PROMPT },
            ...payload.history,
            {
              role: "user",
              content: `Finance snapshot (NPR):
${JSON.stringify(payload.snapshot)}

Question: ${payload.question}`,
            },
          ],
        }),
      }, fetchImpl);
      parsed = parseAiAdvisorResponse(data.choices?.[0]?.message?.content || "");
    }
  } catch (error) {
    throw friendlyError(error, settings.provider);
  }

  let answer = restoreText(String(parsed.answer || "").trim(), payload.replacements);
  if (!answer) throw new Error("AI returned an empty answer.");
  const actions = sanitizeAiActions(parsed.actions, profile, timeline, payload.replacements);
  if (actions.length && !/apply update/i.test(answer)) {
    answer += "\n\nTap **Apply update** if you agree. Nothing changes until then.";
  }
  return { answer: answer.slice(0, 4000), actions, model };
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
      return `Worker connected. Model: ${data.model || CLOUDFLARE_AI_MODEL}`;
    }
    if (settings.provider === "gemini") {
      const headers = { "Content-Type": "application/json", ...(settings.workerPasscode ? { "X-Advisor-Passcode": settings.workerPasscode } : {}) };
      const data = await fetchJson(normalizeWorkerUrl(settings.workerUrl, "/gemini-test"), {
        method: "POST", headers, body: JSON.stringify({ model: settings.geminiModel }),
      }, fetchImpl, 45000);
      if (!data.ok) throw new Error(data.error || "Gemini test failed.");
      return `Gemini replied "${data.reply}" using ${data.model}. ${data.toolsWork ? "Tool mode works, so the full agent is available." : "Tool mode is not supported by this model, so answers will come without tools. Try another model for the full agent."}`;
    }
    if (settings.provider === "claude") {
      const data = await fetchJson(normalizeWorkerUrl(settings.workerUrl, "/health"), {
        method: "GET",
        headers: settings.workerPasscode
          ? { "X-Advisor-Passcode": settings.workerPasscode } : {},
      }, fetchImpl);
      const gem = settings.provider === "gemini";
      if (!(gem ? data.gemini : data.agent)) {
        throw new Error(`Worker is reachable but has no ${gem ? "Gemini" : "Claude"} key. Add the ${gem ? "GEMINI_API_KEY" : "ANTHROPIC_API_KEY"} secret in Cloudflare.`);
      }
      return gem ? `Gemini agent ready (model ${settings.geminiModel}).` : "Claude agent ready through your Worker.";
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
