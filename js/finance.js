// Pure finance logic. No DOM, no storage: easy to test and reuse.

export const GOALS = [
  "Become debt free",
  "Build emergency fund",
  "Start investing",
  "Save for a big purchase",
];

export const RISKS = ["Safe", "Balanced", "Growth"];

export const EXPENSE_FIELDS = [
  { key: "rent", label: "Rent" },
  { key: "groceries", label: "Groceries / food" },
  { key: "transport", label: "Transport / fuel" },
  { key: "utilities", label: "Utilities / internet / phone" },
  { key: "family", label: "Family / support" },
  { key: "eatingOut", label: "Eating out / entertainment" },
  { key: "shopping", label: "Shopping" },
  { key: "otherExpenses", label: "Other" },
];

const NUMERIC_FIELDS = [
  "salary", "otherIncome", "currentCash", "savings", "emergencyFund",
  "rent", "groceries", "transport", "utilities", "family",
  "eatingOut", "shopping", "otherExpenses",
];

export const EMPTY_PROFILE = {
  salary: 0, otherIncome: 0, payday: 1, currentCash: 0, rentDay: 1,
  rentNextOverride: null, salaryNextOverride: null,
  savings: 0, emergencyFund: 0, rent: 0, groceries: 0, transport: 0,
  utilities: 0, family: 0, eatingOut: 0, shopping: 0, otherExpenses: 0,
  loans: [], peopleDebts: [], spends: [], history: [],
  goal: "Build emergency fund", risk: "Balanced",
  onboarded: false, isSample: false,
};

// Fictional sample data for the public demo. Real data is imported
// privately in the browser and is never part of this repository.
export const SAMPLE_PROFILE = {
  ...EMPTY_PROFILE,
  salary: 90000, payday: 5, currentCash: 40000, rentDay: 20,
  emergencyFund: 10000, rent: 15000, groceries: 20000, transport: 5000,
  utilities: 1500, eatingOut: 3000,
  peopleDebts: [
    { id: "sample-asha", name: "Asha", borrowed: 20000, planned: 20000 },
    { id: "sample-bikash", name: "Bikash", borrowed: 30000, planned: 20000 },
    { id: "sample-chandra", name: "Chandra", borrowed: 10000, planned: 10000 },
  ],
  goal: "Save for a big purchase", risk: "Balanced",
  onboarded: false, isSample: true,
};

export const clone = (value) => JSON.parse(JSON.stringify(value));
export const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

const num = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, n) : 0;
};
const text = (value, max = 60) => String(value ?? "").slice(0, max);

function validISODate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = parseISODate(value);
  return Number.isNaN(d.getTime()) ? null : value;
}

export const HISTORY_LIMIT = 1200;
export const SPEND_LIMIT = 3000;

/** Daily snapshots used for trends and forecasts (kept in the backup too). */
export function sanitizeHistory(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Map();
  const whole = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : 0);
  for (const s of raw.slice(-HISTORY_LIMIT * 2)) {
    if (!s || typeof s.d !== "string" || !validISODate(s.d)) continue;
    seen.set(s.d, {
      d: s.d, cash: whole(s.cash), savings: whole(s.savings), emergency: whole(s.emergency),
      people: whole(s.people), loans: whole(s.loans), nw: whole(s.nw),
      income: whole(s.income), expenses: whole(s.expenses),
    });
  }
  return [...seen.values()].sort((a, b) => a.d.localeCompare(b.d)).slice(-HISTORY_LIMIT);
}

/** Accepts a raw profile or a backup object shaped { profile: {...} }. */
export function sanitizeProfile(input) {
  const raw = (input && typeof input === "object" && input.profile) || input || {};
  const p = clone(EMPTY_PROFILE);
  for (const field of NUMERIC_FIELDS) p[field] = num(raw[field]);
  p.payday = clamp(Math.round(num(raw.payday) || 1), 1, 31);
  p.rentDay = clamp(Math.round(num(raw.rentDay) || 1), 1, 31);
  p.rentNextOverride = validISODate(raw.rentNextOverride);
  p.salaryNextOverride = validISODate(raw.salaryNextOverride);
  p.goal = GOALS.includes(raw.goal) ? raw.goal : p.goal;
  p.risk = RISKS.includes(raw.risk) ? raw.risk : p.risk;
  p.onboarded = Boolean(raw.onboarded);
  p.isSample = Boolean(raw.isSample);
  p.peopleDebts = Array.isArray(raw.peopleDebts)
    ? raw.peopleDebts.slice(0, 50).map((d, i) => {
        const borrowed = num(d?.borrowed);
        return {
          id: text(d?.id || `person-${i}-${Date.now()}`, 80),
          name: text(d?.name, 40),
          borrowed,
          planned: clamp(num(d?.planned), 0, borrowed),
        };
      })
    : [];
  p.loans = Array.isArray(raw.loans)
    ? raw.loans.slice(0, 50).map((l, i) => ({
        id: text(l?.id || `loan-${i}-${Date.now()}`, 80),
        name: text(l?.name, 40),
        balance: num(l?.balance),
        rate: num(l?.rate),
        emi: num(l?.emi),
      }))
    : [];
  p.spends = Array.isArray(raw.spends)
    ? raw.spends.slice(0, SPEND_LIMIT).map((s, i) => ({
        id: text(s?.id || `spend-${i}-${Date.now()}`, 80),
        date: validISODate(s?.date) || isoDate(new Date()),
        amount: num(s?.amount),
        category: text(s?.category || "Other", 30),
        note: text(s?.note, 80),
        ...(s?.past ? { past: true } : {}),
      })).filter((s) => s.amount > 0)
    : [];
  p.history = sanitizeHistory(raw.history);
  return p;
}

/* ---------------- formatting ---------------- */

export const fmt = (n) =>
  `${n < 0 ? "-" : ""}Rs. ${Math.round(Math.abs(n)).toLocaleString("en-IN")}`;
export const fmtSigned = (n) => `${n > 0 ? "+" : ""}${fmt(n)}`;
export const pct = (n) => `${Math.round(n * 100)}%`;
export const fmtDate = (d) =>
  d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

export function ordinal(day) {
  if (day >= 11 && day <= 13) return `${day}th`;
  return `${day}${{ 1: "st", 2: "nd", 3: "rd" }[day % 10] || "th"}`;
}

/* ---------------- dates ---------------- */

export function monthlyDate(year, month, day) {
  const lastDay = new Date(year, month + 1, 0).getDate();
  return new Date(year, month, Math.min(day, lastDay));
}
export function dateOnly(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}
export function isoDate(d) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function parseISODate(value) {
  const [y, m, d] = String(value).split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}
export function nextMonthly(day, from) {
  const start = dateOnly(from);
  const candidate = monthlyDate(start.getFullYear(), start.getMonth(), day);
  return candidate >= start
    ? candidate
    : monthlyDate(start.getFullYear(), start.getMonth() + 1, day);
}
export function monthlyAfter(day, after) {
  const start = dateOnly(after);
  const candidate = monthlyDate(start.getFullYear(), start.getMonth(), day);
  return candidate > start
    ? candidate
    : monthlyDate(start.getFullYear(), start.getMonth() + 1, day);
}
function nextOccurrence(day, from, overrideISO) {
  const candidate = nextMonthly(day, from);
  if (!overrideISO) return candidate;
  const override = parseISODate(overrideISO);
  return override > candidate ? override : candidate;
}

/* ---------------- monthly calculations ---------------- */

export function calcProfile(p) {
  const income = p.salary + p.otherIncome;
  const expenses = EXPENSE_FIELDS.reduce((sum, f) => sum + p[f.key], 0);
  const living = expenses - p.rent;
  const totalEmi = p.loans.reduce((sum, l) => sum + l.emi, 0);
  const totalDebt = p.loans.reduce((sum, l) => sum + l.balance, 0);
  const freeCash = income - expenses - totalEmi;
  const burn = expenses + totalEmi;
  const dti = income > 0 ? totalEmi / income : 0;
  const essential = p.rent + p.groceries + p.transport + p.utilities + p.family;
  const wants = p.eatingOut + p.shopping + p.otherExpenses;
  const emergencyTarget = 3 * burn;
  const emergencyMonths = burn > 0 ? p.emergencyFund / burn : 0;
  const savingsRate = income > 0 ? freeCash / income : 0;
  const wantsShare = income > 0 ? wants / income : 0;
  const score = Math.round(
    (freeCash <= 0 ? 0 : clamp(savingsRate / 0.3, 0, 1) * 25) +
    (income <= 0 ? 0 : dti <= 0.2 ? 25 : clamp((0.6 - dti) / 0.4, 0, 1) * 25) +
    clamp(emergencyMonths / 3, 0, 1) * 25 +
    (income <= 0 ? 0 : wantsShare <= 0.15 ? 25 : clamp((0.4 - wantsShare) / 0.25, 0, 1) * 25),
  );
  const scoreLabel =
    score < 40 ? "Needs attention" : score < 60 ? "Getting stable" : score < 80 ? "Healthy" : "Strong";
  const largestExpense = EXPENSE_FIELDS
    .map((f) => ({ label: f.label, amount: p[f.key] }))
    .sort((a, b) => b.amount - a.amount)[0];
  return {
    income, expenses, living, totalEmi, totalDebt, freeCash, burn, dti,
    essential, wants, emergencyTarget, emergencyMonths, savingsRate,
    wantsShare, score, scoreLabel, largestExpense,
  };
}

/* ---------------- cash timeline ---------------- */

export function computeTimeline(p, todayInput = new Date(), options = {}) {
  const today = dateOnly(todayInput);
  const income = p.salary + p.otherIncome;
  const salary1 = nextOccurrence(p.payday, today, p.salaryNextOverride);
  const salary2 = monthlyAfter(p.payday, salary1);
  const rentDates = [nextOccurrence(p.rentDay, today, p.rentNextOverride)];
  while (rentDates[rentDates.length - 1] <= salary2) {
    rentDates.push(monthlyAfter(p.rentDay, rentDates[rentDates.length - 1]));
  }
  const rent1 = rentDates[0];
  const nextRentAfterSalary =
    rentDates.find((d) => d > salary1) || rentDates[rentDates.length - 1];
  const people = p.peopleDebts.map((d) => {
    const planned = clamp(d.planned, 0, d.borrowed);
    return { ...d, planned, remaining: Math.max(0, d.borrowed - planned) };
  });
  const plannedTotal = people.reduce((s, d) => s + d.planned, 0);
  const remainingTotal = people.reduce((s, d) => s + d.remaining, 0);
  const borrowedTotal = people.reduce((s, d) => s + d.borrowed, 0);
  const repayOrder = [...people].sort(
    (a, b) => Number(a.remaining > 0) - Number(b.remaining > 0),
  );
  const raw = [];
  let seq = 0;
  const push = (event) => raw.push({ seq: seq++, ...event });
  push({ key: "cash", date: today, label: "Cash now", amount: null, kind: "cash", priority: 0 });
  push({ key: "salary1", date: salary1, label: "Salary", amount: income, kind: "salary", priority: 1 });
  push({ key: "salary2", date: salary2, label: "Salary", amount: income, kind: "salary", priority: 1 });
  rentDates.forEach((date, i) =>
    push({ key: `rent${i}`, date, label: "Rent", amount: -p.rent, kind: "rent", priority: 2 }),
  );
  repayOrder.filter((d) => d.planned > 0).forEach((d) =>
    push({
      key: `repay-${d.id}`, date: salary1, label: `Repay ${d.name || "person"}`,
      amount: -d.planned, kind: "repay", priority: 3, personId: d.id,
    }),
  );
  people.filter((d) => d.remaining > 0).forEach((d) =>
    push({
      key: `clear-${d.id}`, date: salary2,
      label: `Clear remaining: ${d.name || "person"} (suggested)`,
      amount: -d.remaining, kind: "clear", priority: 3, personId: d.id,
    }),
  );
  const living =
    p.groceries + p.transport + p.utilities + p.family +
    p.eatingOut + p.shopping + p.otherExpenses;
  if (options.includeLiving && living > 0) {
    for (let week = 1; week <= 10; week += 1) {
      const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() + week * 7);
      if (date > salary2) break;
      push({
        key: `living${week}`, date, label: "Estimated living expenses (weekly)",
        amount: -living / 4, kind: "living", priority: 4,
      });
    }
  }
  raw.sort((a, b) => a.date - b.date || a.priority - b.priority || a.seq - b.seq);
  let balance = p.currentCash;
  const events = raw.map((event) => {
    if (event.amount !== null) balance += event.amount;
    return { ...event, balance };
  });
  const salaryIdx = events.findIndex((e) => e.key === "salary1");
  const beforeSalary = events.slice(0, Math.max(0, salaryIdx));
  const lowestBeforeSalary = beforeSalary.length
    ? Math.min(p.currentCash, ...beforeSalary.map((e) => e.balance))
    : p.currentCash;
  const balanceAfterSalary = events[salaryIdx]?.balance ?? p.currentCash;
  const repayEvents = events.filter((e) => e.kind === "repay");
  const afterRepayIdx = repayEvents.length
    ? events.indexOf(repayEvents[repayEvents.length - 1])
    : salaryIdx;
  const balanceAfterRepay = events[afterRepayIdx]?.balance ?? balanceAfterSalary;
  const trulyUsable = balanceAfterRepay - p.rent - remainingTotal;
  const potential = trulyUsable - living;
  return {
    today, salary1, salary2, rent1, rentDates, nextRentAfterSalary,
    rentBeforeSalary: rent1 < salary1,
    people, repayOrder, plannedTotal, remainingTotal, borrowedTotal,
    events, lowestBeforeSalary, balanceAfterSalary, balanceAfterRepay,
    trulyUsable, living, potential,
  };
}

/* ---------------- saving and investing split ---------------- */

export function allocationForPotential(p, c, t) {
  const amount = Math.max(0, t.potential);
  let emergencyShare = c.emergencyMonths < 1 ? 0.6 : c.emergencyMonths < 3 ? 0.4 : 0;
  if (p.emergencyFund >= c.emergencyTarget && c.emergencyTarget > 0) emergencyShare = 0;
  const emergencyAmount = amount * emergencyShare;
  const investAmount = amount - emergencyAmount;
  const splits = {
    Safe: [
      { label: "Fixed deposit / bonds", share: 0.5 },
      { label: "Balanced mutual fund SIP", share: 0.3 },
      { label: "Liquid savings", share: 0.2 },
    ],
    Balanced: [
      { label: "Equity mutual fund SIP", share: 0.6 },
      { label: "Fixed deposit / bonds", share: 0.25 },
      { label: "Liquid savings / gold", share: 0.15 },
    ],
    Growth: [
      { label: "Equity mutual fund SIP", share: 0.8 },
      { label: "Fixed deposit / bonds", share: 0.1 },
      { label: "Liquid savings / gold", share: 0.1 },
    ],
  };
  return {
    amount, emergencyAmount, investAmount,
    investSplit: splits[p.risk].map((s) => ({ ...s, amount: investAmount * s.share })),
  };
}

export function projection(monthly, years, annualReturn = 0.1) {
  const months = years * 12;
  const r = annualReturn / 12;
  if (monthly <= 0) return 0;
  return monthly * ((Math.pow(1 + r, months) - 1) / r);
}

/* ---------------- EMI loan simulation (avalanche) ---------------- */

export function simulateLoans(loans, extraMonthly = 0, todayInput = new Date()) {
  const active = loans
    .filter((l) => l.balance > 0)
    .map((l) => ({ ...l }))
    .sort((a, b) => b.rate - a.rate);
  if (!active.length) return null;
  const order = active.map((l) => l.name || "Loan");
  let totalInterest = 0;
  let months = 0;
  let clearedEmi = 0;
  while (active.some((l) => l.balance > 0.5) && months < 600) {
    months += 1;
    let extra = Math.max(0, extraMonthly) + clearedEmi;
    for (const loan of active) {
      if (loan.balance <= 0.5) continue;
      const interest = loan.balance * (loan.rate / 1200);
      totalInterest += interest;
      loan.balance += interest;
      let payment = loan.emi;
      if (extra > 0) {
        payment += extra;
        extra = 0;
      }
      payment = Math.min(payment, loan.balance);
      loan.balance -= payment;
      if (loan.balance <= 0.5) {
        loan.balance = 0;
        clearedEmi += loan.emi;
      }
    }
  }
  const cleared = active.every((l) => l.balance <= 0.5);
  const debtFreeDate = new Date(
    todayInput.getFullYear(), todayInput.getMonth() + months, todayInput.getDate(),
  );
  return { order, months, totalInterest, debtFreeDate, cleared };
}

/* ---------------- advisor helpers ---------------- */

export function parseAmount(textInput) {
  const cleaned = String(textInput).toLowerCase().replace(/,/g, "");
  const matches = [...cleaned.matchAll(/(\d+(?:\.\d+)?)\s*(k|thousand|lakh|lac)?/g)];
  if (!matches.length) return null;
  const values = matches.map((m) => {
    let value = Number(m[1]);
    if (m[2] === "k" || m[2] === "thousand") value *= 1000;
    if (m[2] === "lakh" || m[2] === "lac") value *= 100000;
    return value;
  });
  return Math.max(...values);
}
