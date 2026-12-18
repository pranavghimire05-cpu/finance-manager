import {
  EMPTY_PROFILE, EXPENSE_FIELDS, GOALS, RISKS, SAMPLE_PROFILE,
  allocationForPotential, calcProfile, clamp, clone, computeTimeline,
  fmt, fmtDate, fmtSigned, isoDate, monthlyAfter, ordinal, parseISODate,
  pct, projection, sanitizeProfile, simulateLoans,
} from "./finance.js";
import { QUICK_QUESTIONS, advisorOpening, advisorReply } from "./advisor.js";
import {
  applyAiActions, askAiAdvisor, loadAiSettings, sanitizeStoredAiActions,
  saveAiSettings, testAiConnection,
} from "./ai-advisor.js";

const STORAGE_KEY = "finance-manager-profile-v1";
const CHAT_KEY = "finance-manager-chat-v1";
const PENDING_AI_KEY = "finance-manager-pending-ai-actions-v1";
const app = document.getElementById("app");
const toastEl = document.getElementById("toast");
const importInput = document.getElementById("import-file");

let profile = loadProfile();
let tab = "plan";
let setupStep = 0;
let includeLiving = false;
let messages = loadMessages();
let advisorTyping = false;
let aiSettings = loadAiSettings();
let aiSettingsOpen = aiSettings.provider !== "local";
let aiTesting = false;
let advisorNotice = "";
let advisorScrollPending = false;
let deferredInstall = null;
let toastTimer = null;

function loadProfile() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return sanitizeProfile(JSON.parse(saved));
  } catch { /* corrupted storage falls back to sample */ }
  return clone(SAMPLE_PROFILE);
}
function loadMessages() {
  try {
    const saved = JSON.parse(localStorage.getItem(CHAT_KEY) || "[]");
    if (Array.isArray(saved)) {
      return saved.slice(-50).filter((m) => m && typeof m.text === "string")
        .map((m) => {
          const actions = sanitizeStoredAiActions(m.actions);
          return {
            role: m.role === "user" ? "user" : "advisor",
            text: m.text.slice(0, 4000),
            ...(actions.length ? {
              actions,
              actionStatus: ["pending", "applied", "dismissed"].includes(m.actionStatus)
                ? m.actionStatus : "pending",
            } : {}),
          };
        });
    }
  } catch { /* ignore */ }
  return [];
}
function save() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(profile)); } catch { /* storage full/blocked */ }
  const note = document.getElementById("save-note");
  if (note) note.textContent = "Saved on this device.";
}
function saveMessages() {
  try { localStorage.setItem(CHAT_KEY, JSON.stringify(messages.slice(-50))); } catch { /* ignore */ }
}
function loadPendingAiActions() {
  try {
    return sanitizeStoredAiActions(JSON.parse(localStorage.getItem(PENDING_AI_KEY) || "[]"));
  } catch { return []; }
}
function savePendingAiActions(actions) {
  try {
    const clean = sanitizeStoredAiActions(actions);
    if (clean.length) localStorage.setItem(PENDING_AI_KEY, JSON.stringify(clean));
    else localStorage.removeItem(PENDING_AI_KEY);
  } catch { /* ignore */ }
}
function toast(message) {
  toastEl.textContent = message;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2600);
}

const esc = (value) => String(value ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#039;");

const ICONS = {
  plan: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  timeline: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  advisor: '<path d="M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5Z"/><path d="M8.5 11h.01M12 11h.01M15.5 11h.01"/>',
  invest: '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
  send: '<path d="M12 19V5M5 12l7-7 7 7"/>',
  check: '<path d="M4 12.5 9.5 18 20 6.5"/>',
};
const icon = (name) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`;

function calcAll() {
  const c = calcProfile(profile);
  const t = computeTimeline(profile, new Date(), { includeLiving });
  return { c, t };
}

/* ---------------- form pieces ---------------- */

function moneyField(label, field, hint = "") {
  const value = profile[field];
  return `
    <label class="field-row">
      <span class="label">${esc(label)}${hint ? `<span class="hint">${esc(hint)}</span>` : ""}</span>
      <span class="input-wrap"><span class="prefix">Rs.</span>
        <input type="number" inputmode="numeric" min="0" data-field="${field}" data-rerender
          value="${value === 0 ? "" : value}" placeholder="0" aria-label="${esc(label)}">
      </span>
    </label>`;
}
function dayField(label, field, hint = "") {
  return `
    <label class="field-row">
      <span class="label">${esc(label)}${hint ? `<span class="hint">${esc(hint)}</span>` : ""}</span>
      <span class="input-wrap">
        <input class="day" type="number" inputmode="numeric" min="1" max="31" data-field="${field}" data-rerender
          value="${profile[field]}" aria-label="${esc(label)}">
        <span class="prefix">of month</span>
      </span>
    </label>`;
}
function group(title, inner, footer = "") {
  return `<section class="section">
    ${title ? `<h2 class="section-title">${esc(title)}</h2>` : ""}
    <div class="card divide">${inner}</div>${footer}
  </section>`;
}
function incomeFields() {
  return group("Income", `
    ${moneyField("Monthly salary", "salary")}
    ${moneyField("Other monthly income", "otherIncome")}
    ${dayField("Salary day", "payday", "Day salary arrives")}
  `);
}
function cashFields(t) {
  return group("Cash and rent timing", `
    ${moneyField("Cash you have now", "currentCash")}
    ${moneyField("Rent", "rent")}
    ${dayField("Rent day", "rentDay", "Day rent is due")}
    ${moneyField("Other savings", "savings", "Not counted as cash in hand")}
    ${moneyField("Emergency fund", "emergencyFund")}
  `, `<p class="small">Next rent ${fmtDate(t.rent1)}. Next salary ${fmtDate(t.salary1)}.</p>`);
}
function expenseFields(c) {
  const fields = EXPENSE_FIELDS.filter((f) => f.key !== "rent")
    .map((f) => moneyField(f.label, f.key)).join("");
  return group("Monthly expenses", fields, `
    <div class="row"><span class="muted">Total expenses including rent</span>
    <span class="value num">${fmt(c.expenses)}</span></div>
    <div class="row"><span class="muted">Living expenses excluding rent</span>
    <span class="value num">${fmt(c.living)}</span></div>`);
}
function peopleEditor() {
  const cards = profile.peopleDebts.map((d) => {
    const remaining = Math.max(0, d.borrowed - clamp(d.planned, 0, d.borrowed));
    return `<div class="editor-card">
      <div class="editor-head">
        <input class="name-input" type="text" maxlength="40" placeholder="Name"
          value="${esc(d.name)}" data-person-id="${esc(d.id)}" data-person-field="name"
          aria-label="Person name">
        <button type="button" class="icon-btn" data-action="remove-person" data-id="${esc(d.id)}"
          aria-label="Remove ${esc(d.name || "person")}">${icon("trash")}</button>
      </div>
      <div class="divide">
        <label class="field-row"><span class="label">Total borrowed</span>
          <span class="input-wrap"><span class="prefix">Rs.</span>
          <input type="number" inputmode="numeric" min="0" data-rerender
            data-person-id="${esc(d.id)}" data-person-field="borrowed"
            value="${d.borrowed === 0 ? "" : d.borrowed}" placeholder="0" aria-label="Total borrowed"></span>
        </label>
        <label class="field-row"><span class="label">Pay after next salary
          <span class="hint">One-time repayment, not EMI</span></span>
          <span class="input-wrap"><span class="prefix">Rs.</span>
          <input type="number" inputmode="numeric" min="0" data-rerender
            data-person-id="${esc(d.id)}" data-person-field="planned"
            value="${d.planned === 0 ? "" : d.planned}" placeholder="0" aria-label="Pay after next salary"></span>
        </label>
      </div>
      <p class="small pad-x">${remaining > 0
        ? `Remaining after that payment: <strong class="amber">${fmt(remaining)}</strong>`
        : '<strong class="accent">Fully cleared after next salary.</strong>'}</p>
    </div>`;
  }).join("");
  return `<section class="section">
    <h2 class="section-title">Borrowed from people</h2>
    ${cards || '<div class="card empty">No people debt added.</div>'}
    <button type="button" class="btn btn-soft btn-block" data-action="add-person">${icon("plus")} Add a person</button>
  </section>`;
}
function loanEditor() {
  const cards = profile.loans.map((l) => `<div class="editor-card">
      <div class="editor-head">
        <input class="name-input" type="text" maxlength="40" placeholder="Loan name, e.g. Bike loan"
          value="${esc(l.name)}" data-loan-id="${esc(l.id)}" data-loan-field="name" aria-label="Loan name">
        <button type="button" class="icon-btn" data-action="remove-loan" data-id="${esc(l.id)}"
          aria-label="Remove ${esc(l.name || "loan")}">${icon("trash")}</button>
      </div>
      <div class="divide">
        <label class="field-row"><span class="label">Remaining balance</span>
          <span class="input-wrap"><span class="prefix">Rs.</span>
          <input type="number" inputmode="numeric" min="0" data-rerender
            data-loan-id="${esc(l.id)}" data-loan-field="balance"
            value="${l.balance === 0 ? "" : l.balance}" placeholder="0" aria-label="Remaining balance"></span>
        </label>
        <label class="field-row"><span class="label">Annual interest</span>
          <span class="input-wrap">
          <input class="rate" type="number" inputmode="decimal" min="0" data-rerender
            data-loan-id="${esc(l.id)}" data-loan-field="rate"
            value="${l.rate === 0 ? "" : l.rate}" placeholder="0" aria-label="Annual interest percent">
          <span class="prefix">% / year</span></span>
        </label>
        <label class="field-row"><span class="label">Monthly EMI</span>
          <span class="input-wrap"><span class="prefix">Rs.</span>
          <input type="number" inputmode="numeric" min="0" data-rerender
            data-loan-id="${esc(l.id)}" data-loan-field="emi"
            value="${l.emi === 0 ? "" : l.emi}" placeholder="0" aria-label="Monthly EMI"></span>
        </label>
      </div>
      ${l.rate >= 13 ? '<p class="small red pad-x">High interest. Pay this one first.</p>' : ""}
    </div>`).join("");
  return `<section class="section">
    <h2 class="section-title">EMI loans (optional)</h2>
    ${cards || '<div class="card empty">No EMI loans added.</div>'}
    <button type="button" class="btn btn-soft btn-block" data-action="add-loan">${icon("plus")} Add a loan</button>
  </section>`;
}
function goalRisk() {
  return `
    ${group("Main goal", GOALS.map((g) => `
      <button type="button" class="choice-row" data-action="goal" data-value="${esc(g)}">
        <span>${esc(g)}</span>${profile.goal === g ? '<span class="check">✓</span>' : ""}
      </button>`).join(""))}
    <section class="section">
      <h2 class="section-title">Investing risk</h2>
      <div class="segmented" role="group" aria-label="Investing risk">
        ${RISKS.map((r) => `<button type="button" data-action="risk" data-value="${r}"
          aria-pressed="${profile.risk === r}">${r}</button>`).join("")}
      </div>
    </section>`;
}
function allocRow(label, amount, share, barClass = "") {
  return `<div class="row block-row">
    <div class="event-top">
      <span class="title">${esc(label)}</span>
      <span class="value num">${fmt(amount)} <span class="muted normal-weight">${pct(share)}</span></span>
    </div>
    <div class="bar ${barClass}"><div data-width="${clamp(share, 0, 1) * 100}"></div></div>
  </div>`;
}

/* ---------------- setup ---------------- */

function renderSetup(c, t) {
  const titles = ["Income and cash", "Monthly expenses", "Loans and people", "Goal and risk"];
  const subtitles = [
    "Salary, cash in hand, and rent timing drive the whole timeline.",
    "Use honest monthly amounts. You can edit them anytime.",
    "People you borrowed from are repaid after salary, not as EMI.",
    "This decides how spare money is split.",
  ];
  let body = "";
  if (setupStep === 0) body = incomeFields() + cashFields(t);
  if (setupStep === 1) body = expenseFields(c);
  if (setupStep === 2) body = peopleEditor() + loanEditor();
  if (setupStep === 3) body = goalRisk() + `
    <section class="section"><div class="card card-pad">
      <div class="row summary-row"><span class="muted">After salary and repayments</span>
        <span class="value num">${fmt(t.balanceAfterRepay)}</span></div>
      <div class="row summary-row-spaced"><span class="muted">Truly usable after reserves</span>
        <span class="value num accent">${fmt(t.trulyUsable)}</span></div>
    </div></section>`;

  return `<main class="setup-main">
    <h1>Finance Manager</h1>
    <p class="subtitle">${titles[setupStep]}. ${subtitles[setupStep]}</p>
    <div class="progress" aria-label="Setup step ${setupStep + 1} of 4">
      ${[0, 1, 2, 3].map((i) => `<div class="${i <= setupStep ? "done" : ""}"></div>`).join("")}
    </div>
    ${profile.isSample ? `<div class="banner">Sample data is loaded so you can see how it works.
      <button type="button" data-action="clear-sample">Start blank</button> or
      <button type="button" data-action="import">import your backup</button>.</div>` : ""}
    ${body}
  </main>
  <div class="setup-footer"><div class="btn-row">
    ${setupStep > 0 ? '<button type="button" class="btn btn-ghost" data-action="setup-back">Back</button>' : ""}
    ${setupStep < 3
      ? '<button type="button" class="btn btn-primary" data-action="setup-next">Continue</button>'
      : '<button type="button" class="btn btn-primary" data-action="setup-finish">See my plan</button>'}
  </div></div>`;
}

/* ---------------- plan ---------------- */

function actionSteps(c, t) {
  const steps = [];
  if (t.rentBeforeSalary) {
    steps.push(`Keep <strong>${fmt(profile.rent)}</strong> aside for rent on ${fmtDate(t.rent1)}. You will have <strong>${fmt(t.lowestBeforeSalary)}</strong> left until salary.`);
  }
  steps.push(`Salary <strong>${fmt(c.income)}</strong> arrives ${fmtDate(t.salary1)}.`);
  for (const d of t.repayOrder.filter((x) => x.planned > 0)) {
    steps.push(`Repay <strong>${esc(d.name || "person")} ${fmt(d.planned)}</strong>${d.remaining > 0 ? `, ${fmt(d.remaining)} remains` : ", fully cleared"}.`);
  }
  steps.push(`Immediately reserve next rent <strong>${fmt(profile.rent)}</strong> for ${fmtDate(t.nextRentAfterSalary)}${t.remainingTotal > 0 ? ` and remaining people debt <strong>${fmt(t.remainingTotal)}</strong>` : ""}.`);
  steps.push(`Living budget <strong>${fmt(t.living)}</strong>, about <strong>${fmt(t.living / 4)}</strong> per week.`);
  steps.push(t.potential > 0
    ? `Move <strong>${fmt(t.potential)}</strong> to emergency fund and investing on salary day, before spending starts.`
    : "No investing this cycle. Trim wants until monthly cash flow is positive.");
  return steps;
}

function renderPlan(c, t) {
  const todayLabel = new Date().toLocaleDateString("en-GB", {
    weekday: "long", day: "numeric", month: "long",
  });
  const emergencyShare = c.emergencyTarget > 0
    ? clamp(profile.emergencyFund / c.emergencyTarget, 0, 1) : 0;
  const recentSpends = profile.spends.slice(0, 5);

  return `<main>
    <p class="small no-margin">${esc(todayLabel)}</p>
    <h1>Plan</h1>
    <p class="subtitle">Goal: ${esc(profile.goal)}. Salary on the ${ordinal(profile.payday)}, rent on the ${ordinal(profile.rentDay)}.</p>
    ${profile.isSample ? `<div class="banner">This is sample data.
      <button type="button" data-action="go-edit">Enter your numbers</button> or
      <button type="button" data-action="import">import your backup</button>.</div>` : ""}

    <section class="hero">
      <div class="label">Truly usable</div>
      <div class="amount">${fmt(t.trulyUsable)}</div>
      <div class="note">After salary, repayments, next rent reserve${t.remainingTotal > 0 ? " and remaining people debt" : ""}. Before living expenses of about ${fmt(t.living)}.</div>
    </section>

    <div class="grid-2">
      <div class="stat"><span class="label">Cash now</span>
        <span class="value">${fmt(profile.currentCash)}</span>
        <span class="hint">In hand today</span></div>
      <div class="stat"><span class="label">Lowest before salary</span>
        <span class="value ${t.lowestBeforeSalary < 0 ? "red" : t.lowestBeforeSalary < 5000 ? "amber" : ""}">${fmt(t.lowestBeforeSalary)}</span>
        <span class="hint">${t.rentBeforeSalary ? `After rent, until ${fmtDate(t.salary1)}` : `Until salary ${fmtDate(t.salary1)}`}</span></div>
      <div class="stat"><span class="label">After salary + repayments</span>
        <span class="value">${fmt(t.balanceAfterRepay)}</span>
        <span class="hint">${fmtDate(t.salary1)}, before other spending</span></div>
      <div class="stat"><span class="label">Save / invest potential</span>
        <span class="value ${t.potential > 0 ? "accent" : "red"}">${fmt(t.potential)}</span>
        <span class="hint">After living expenses</span></div>
    </div>

    <section class="section">
      <h2 class="section-title">Direct action plan</h2>
      <div class="card"><ol class="steps">
        ${actionSteps(c, t).map((s) => `<li>${s}</li>`).join("")}
      </ol></div>
    </section>

    <section class="section">
      <h2 class="section-title">Health check</h2>
      <div class="card card-pad">
        <div class="score-wrap">
          <div class="score-ring" data-score="${c.score}"><div><strong>${c.score}</strong><span>/ 100</span></div></div>
          <div>
            <h2>${esc(c.scoreLabel)}</h2>
            <p class="subtitle">Free cash ${fmt(c.freeCash)} per month. EMI is ${pct(c.dti)} of income.</p>
          </div>
        </div>
        <div class="mt-16">
          <div class="event-top"><span>Emergency fund</span>
            <span class="value num">${fmt(profile.emergencyFund)} <span class="muted">/ ${fmt(c.emergencyTarget)}</span></span></div>
          <div class="bar"><div data-width="${emergencyShare * 100}"></div></div>
          <p class="small">${c.emergencyMonths.toFixed(1)} months covered. Target is 3 months.</p>
        </div>
      </div>
    </section>

    <section class="section">
      <h2 class="section-title">Where salary goes</h2>
      <div class="card divide">
        ${allocRow("Needs", c.essential, c.income ? c.essential / c.income : 0)}
        ${allocRow("Wants", c.wants, c.income ? c.wants / c.income : 0, "amber-bar")}
        ${allocRow("EMI", c.totalEmi, c.income ? c.totalEmi / c.income : 0, "blue-bar")}
        ${allocRow("Free cash", Math.max(0, c.freeCash), c.income ? Math.max(0, c.freeCash) / c.income : 0)}
      </div>
      ${c.freeCash < 0 ? `<p class="small red">Monthly shortfall ${fmt(Math.abs(c.freeCash))}. Expenses and EMI are above income.</p>` : ""}
    </section>

    <section class="section">
      <h2 class="section-title">Quick spend</h2>
      <div class="card card-pad">
        <form id="spend-form" class="spend-form">
          <div><label for="spend-amount">Amount (Rs.)</label>
            <input class="text-input" id="spend-amount" name="amount" type="number" inputmode="numeric" min="1" required placeholder="500"></div>
          <div><label for="spend-category">Category</label>
            <select class="select-input" id="spend-category" name="category">
              ${["Food", "Transport", "Shopping", "Bills", "Fun", "Other"].map((x) => `<option>${x}</option>`).join("")}
            </select></div>
          <div class="full"><label for="spend-note">Note (optional)</label>
            <input class="text-input" id="spend-note" name="note" type="text" maxlength="80" placeholder="What was it for?"></div>
          <button type="submit" class="btn btn-primary full">Add spend, reduce cash</button>
        </form>
        ${recentSpends.length ? `<div class="divide mt-14">
          ${recentSpends.map((s) => `<div class="row flush-row">
            <span class="main"><span class="title">${esc(s.category)}${s.note ? `: ${esc(s.note)}` : ""}</span>
            <span class="hint">${esc(s.date)}</span></span>
            <span class="value num">-${fmt(s.amount)}</span>
            <button type="button" class="icon-btn" data-action="delete-spend" data-id="${esc(s.id)}"
              aria-label="Delete spend and restore cash">${icon("trash")}</button>
          </div>`).join("")}
        </div>` : '<p class="small">Daily spending reduces cash now, so the timeline stays real.</p>'}
      </div>
    </section>

    ${t.people.length ? `<section class="section">
      <h2 class="section-title">People you owe</h2>
      <div class="card divide">
        ${t.people.map((d) => `<div class="row">
          <span class="main"><span class="title">${esc(d.name || "Person")}</span>
          <span class="hint">Pay ${fmt(d.planned)} after salary${d.remaining > 0 ? `, ${fmt(d.remaining)} remains` : ", fully cleared"}</span></span>
          <span class="value num">${fmt(d.borrowed)}</span>
        </div>`).join("")}
      </div>
    </section>` : ""}
  </main>`;
}

/* ---------------- timeline ---------------- */

function renderTimeline(c, t) {
  const markable = (event) =>
    event.key === "rent0" || event.key === "salary1" ||
    event.kind === "repay" || event.kind === "clear";
  return `<main>
    <h1>Timeline</h1>
    <p class="subtitle">Dated cash events with running balance. Mark an event done and cash updates.</p>
    <section class="section"><div class="card">
      <div class="toggle-row">
        <span><strong>Include living expenses</strong>
        <span class="hint">
          Estimated ${fmt(t.living / 4)} per week</span></span>
        <label class="switch">
          <input type="checkbox" id="include-living" ${includeLiving ? "checked" : ""}
            aria-label="Include estimated living expenses">
          <span></span>
        </label>
      </div>
    </div></section>
    <section class="section">
      <h2 class="section-title">Next two salary cycles</h2>
      <div class="card">
        ${t.events.map((event) => `<div class="event ${event.kind}">
          <span class="event-dot"></span>
          <div class="event-body">
            <div class="event-top">
              <span class="event-label">${esc(event.label)}</span>
              <span class="event-amount ${event.amount > 0 ? "accent" : event.amount < 0 ? "red" : ""}">
                ${event.amount === null ? fmt(profile.currentCash) : fmtSigned(event.amount)}</span>
            </div>
            <div class="event-meta">
              <span>${fmtDate(event.date)}</span>
              <span class="balance">Balance ${fmt(event.balance)}</span>
            </div>
            ${markable(event) ? `<button type="button" class="done-btn" data-action="mark-event"
              data-kind="${event.kind}" data-key="${esc(event.key)}"
              data-person-id="${esc(event.personId || "")}"
              data-date="${isoDate(event.date)}" data-amount="${Math.abs(event.amount || 0)}">
              Mark done</button>` : ""}
          </div>
        </div>`).join("")}
      </div>
      <p class="small">Daily spending between events reduces the balance rupee for rupee. Use Quick spend on the Plan tab to keep cash current.</p>
    </section>
  </main>`;
}

/* ---------------- advisor ---------------- */

function bubbleText(textValue) {
  return esc(textValue).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
}
function aiProviderLabel() {
  if (aiSettings.provider === "cloudflare") return "Free AI via Cloudflare (GPT-OSS 120B)";
  if (aiSettings.provider === "mistral") return "Mistral API key";
  return "Local advisor";
}

function renderAiSettings() {
  const provider = aiSettings.provider;
  const modeButton = (value, label) => `
    <button type="button" data-action="ai-provider" data-value="${value}"
      aria-pressed="${provider === value}">${label}</button>`;
  let fields = "";
  if (provider === "local") {
    fields = `<p class="small ai-note">No network call. Answers are calculated in this browser and work offline.</p>`;
  } else if (provider === "cloudflare") {
    fields = `
      <label class="ai-field"><span>Cloudflare Worker URL</span>
        <input class="text-input" type="url" inputmode="url" autocomplete="off" spellcheck="false"
          data-ai-field="workerUrl" value="${esc(aiSettings.workerUrl)}"
          placeholder="https://finance-manager.your-name.workers.dev">
      </label>
      <label class="ai-field"><span>Advisor passcode</span>
        <input class="text-input" type="password" autocomplete="off"
          data-ai-field="workerPasscode" value="${esc(aiSettings.workerPasscode)}"
          placeholder="Same secret set in Cloudflare">
      </label>
      <p class="small ai-note">Runs GPT-OSS 120B, the strongest reasoning model on the Workers AI free plan, using the free daily allowance. Proposed updates change numbers only after you tap Apply update. Setup is in <strong>worker/README.md</strong>.</p>`;
  } else {
    const models = ["mistral-small-latest", "mistral-medium-latest", "mistral-large-latest"];
    if (!models.includes(aiSettings.mistralModel)) models.push(aiSettings.mistralModel);
    fields = `
      <label class="ai-field"><span>Mistral API key</span>
        <input class="text-input" type="password" autocomplete="off" spellcheck="false"
          data-ai-field="mistralApiKey" value="${esc(aiSettings.mistralApiKey)}"
          placeholder="Paste key from Mistral Studio">
      </label>
      <label class="ai-field"><span>Model</span>
        <select class="select-input" data-ai-field="mistralModel">
          ${models.map((model) => `<option value="${esc(model)}" ${aiSettings.mistralModel === model ? "selected" : ""}>${esc(model)}</option>`).join("")}
        </select>
      </label>
      <p class="small ai-note"><strong>Not free:</strong> Mistral Free mode has no API usage. This mode needs prepaid credits with pay-as-you-go enabled, or a paid plan. The key is stored only in this browser, never in GitHub or backups.</p>`;
  }

  return `<section class="card ai-settings" aria-label="AI settings">
    <div class="ai-settings-head">
      <div><strong>AI settings</strong><span>${esc(aiProviderLabel())}</span></div>
      <button type="button" class="text-btn" data-action="toggle-ai-settings">${aiSettingsOpen ? "Hide" : "Show"}</button>
    </div>
    ${aiSettingsOpen ? `<div class="ai-settings-body">
      <div class="segmented" role="group" aria-label="Advisor AI mode">
        ${modeButton("local", "Local")}
        ${modeButton("cloudflare", "Free AI")}
        ${modeButton("mistral", "Mistral key")}
      </div>
      ${fields}
      ${provider !== "local" ? `<p class="small ai-note">Privacy: names are replaced with Person 1 / Loan 1 before sending. Spend notes are not sent.</p>
      <div class="btn-row ai-actions">
        <button type="button" class="btn btn-soft" data-action="test-ai" ${aiTesting ? "disabled" : ""}>${aiTesting ? "Testing…" : "Test connection"}</button>
        ${(aiSettings.workerPasscode || aiSettings.mistralApiKey)
          ? '<button type="button" class="btn btn-ghost" data-action="clear-ai-secrets">Clear saved secrets</button>' : ""}
      </div>` : ""}
      ${advisorNotice ? `<p class="small ai-notice" role="status">${esc(advisorNotice)}</p>` : ""}
    </div>` : ""}
  </section>`;
}

function renderAdvisor(c, t) {
  if (!messages.length) {
    messages = [{ role: "advisor", text: advisorOpening(profile, c, t) }];
    saveMessages();
  }
  const subtitle = aiSettings.provider === "cloudflare"
    ? "GPT-OSS 120B via your free Cloudflare Worker. Names are anonymized before sending."
    : aiSettings.provider === "mistral"
      ? "Mistral API using your saved key. Names are anonymized before sending."
      : "Local advisor. Answers use your live numbers and work offline.";
  const pendingAiCount = loadPendingAiActions().length;
  const chatHtml = messages.map((m, index) => {
    if (m.role === "user" || !m.actions?.length) {
      return `<div class="bubble ${m.role}">${bubbleText(m.text)}</div>`;
    }
    const status = m.actionStatus || "pending";
    return `<div class="message-wrap advisor">
      <div class="bubble advisor">${bubbleText(m.text)}</div>
      <div class="ai-action-card">
        <strong>Proposed update</strong>
        <ul>${m.actions.map((a) => `<li>${esc(a.label)}</li>`).join("")}</ul>
        ${status === "pending" ? `<p class="small">Check these numbers. Nothing changes until you tap Apply update.</p>
        <div class="btn-row ai-apply-row">
          <button type="button" class="btn btn-primary" data-action="apply-ai-actions"
            data-message-index="${index}">Apply update</button>
          <button type="button" class="btn btn-soft" data-action="dismiss-ai-actions"
            data-message-index="${index}">Dismiss</button>
        </div>` : `<p class="ai-action-status">${status === "applied"
          ? "Approved. Numbers updated or queued for after salary."
          : "Dismissed. No numbers changed."}</p>`}
      </div>
    </div>`;
  }).join("");
  return `<main class="advisor-main">
    <h1>Advisor</h1>
    <p class="subtitle">${subtitle}</p>
    ${renderAiSettings()}
    ${pendingAiCount ? `<div class="ai-pending-note">
      <span><strong>${pendingAiCount} approved AI update${pendingAiCount === 1 ? "" : "s"}</strong>
      will auto-apply when you mark Salary done.</span>
      <button type="button" class="text-btn" data-action="cancel-pending-ai">Cancel</button>
    </div>` : ""}
    <div class="chips" aria-label="Quick questions">
      ${aiSettings.provider !== "local" ? `<button type="button" class="chip" data-action="chip"
        data-question="Suggest updates to my plan and prepare them for my approval">Suggest plan updates</button>` : ""}
      ${QUICK_QUESTIONS.map((q) => `<button type="button" class="chip" data-action="chip" data-question="${esc(q)}">${esc(q)}</button>`).join("")}
      ${t.people.filter((d) => d.name).map((d) =>
        `<button type="button" class="chip" data-action="chip" data-question="When should I clear ${esc(d.name)}?">Clear ${esc(d.name)}?</button>`).join("")}
    </div>
    <div class="chat" id="chat" aria-live="polite">
      ${chatHtml}
      ${advisorTyping ? `<div class="bubble advisor typing">${aiSettings.provider === "local" ? "Thinking…" : "Asking AI…"}</div>` : ""}
    </div>
    <p class="small mt-16">General education from your numbers, not personal financial advice.
      <button type="button" data-action="clear-chat" class="text-btn">Clear chat</button></p>
  </main>
  <div class="chat-bar">
    <form class="chat-form" id="chat-form">
      <input type="text" name="question" maxlength="500" autocomplete="off"
        placeholder="Ask, or say: I spent Rs. 2,000 on food" aria-label="Ask the finance advisor">
      <button type="submit" class="send-btn" aria-label="Send question">${icon("send")}</button>
    </form>
  </div>`;
}

/* ---------------- invest ---------------- */

function renderInvest(c, t) {
  const a = allocationForPotential(profile, c, t);
  const sim = simulateLoans(profile.loans, 0);
  const sortedLoans = [...profile.loans].sort((x, y) => y.rate - x.rate);
  return `<main>
    <h1>Invest</h1>
    <p class="subtitle">Only money left after rent reserve, people debt, and living expenses gets invested.</p>

    <section class="hero">
      <div class="label">Save / invest this cycle</div>
      <div class="amount">${fmt(Math.max(0, t.potential))}</div>
      <div class="note">${t.potential > 0
        ? `Emergency fund ${fmt(a.emergencyAmount)}. Investing ${fmt(a.investAmount)} (${esc(profile.risk)}).`
        : `Shortfall ${fmt(Math.abs(t.potential))}. Clear people debt and trim wants before investing.`}</div>
    </section>

    <section class="section">
      <h2 class="section-title">${esc(profile.risk)} split</h2>
      <div class="card divide">
        ${a.investSplit.map((s) => allocRow(s.label, s.amount, s.share)).join("")}
      </div>
      <p class="small">Change risk in Edit. SIP means a fixed monthly mutual fund investment.</p>
    </section>

    <section class="section">
      <h2 class="section-title">If you invest ${fmt(a.investAmount)} monthly</h2>
      <div class="card divide">
        ${[1, 3, 5, 10].map((years) => `<div class="row">
          <span>${years} year${years > 1 ? "s" : ""}</span>
          <span class="value num">${fmt(projection(a.investAmount, years))}</span>
        </div>`).join("")}
      </div>
      <p class="small">Estimate at 10% annual return. Not a guarantee.</p>
    </section>

    <section class="section">
      <h2 class="section-title">EMI loans, avalanche order</h2>
      ${sortedLoans.length ? `<div class="card divide">
        ${sortedLoans.map((l, i) => `<div class="row">
          <span class="main"><span class="title">${i + 1}. ${esc(l.name || "Loan")}</span>
          <span class="hint">${l.rate}% per year, EMI ${fmt(l.emi)}${l.rate >= 13 ? ', <span class="red">high interest</span>' : ""}</span></span>
          <span class="value num">${fmt(l.balance)}</span>
        </div>`).join("")}
      </div>
      ${sim ? `<p class="small">${sim.cleared
        ? `At current EMIs, debt free around ${fmtDate(sim.debtFreeDate)} (${sim.months} months), total interest about ${fmt(sim.totalInterest)}.`
        : "Current EMIs do not clear these loans. Increase EMI or pay extra on the highest interest loan."}</p>` : ""}`
      : '<div class="card empty">No EMI loans. People debt and emergency fund come first.</div>'}
    </section>
  </main>`;
}

/* ---------------- edit ---------------- */

function renderEdit(c, t) {
  return `<main>
    <h1>Edit</h1>
    <p class="subtitle">Changes recalculate the plan live. <span id="save-note">Saved on this device.</span></p>
    ${incomeFields()}
    ${cashFields(t)}
    ${expenseFields(c)}
    ${peopleEditor()}
    <div class="row"><span class="muted">Total borrowed from people</span><span class="value num">${fmt(t.borrowedTotal)}</span></div>
    <div class="row"><span class="muted">Pay after next salary</span><span class="value num">${fmt(t.plannedTotal)}</span></div>
    <div class="row"><span class="muted">Remaining after that</span>
      <span class="value num ${t.remainingTotal > 0 ? "amber" : "accent"}">${fmt(t.remainingTotal)}</span></div>
    ${loanEditor()}
    ${goalRisk()}

    <section class="section">
      <h2 class="section-title">Your data</h2>
      <div class="card card-pad">
        <p class="subtitle no-margin">Data is stored only in this browser on this device.
        Export a backup before clearing browser data or changing phones. Never upload your personal backup file to a public GitHub repo.</p>
        <div class="btn-row">
          <button type="button" class="btn btn-soft" data-action="export">Export backup</button>
          <button type="button" class="btn btn-soft" data-action="import">Import backup</button>
        </div>
        ${deferredInstall ? '<button type="button" class="btn btn-primary btn-block" data-action="install">Install app</button>' : ""}
        <p class="small">On iPhone: open this site in Safari, tap Share, then Add to Home Screen.</p>
        <button type="button" class="btn btn-ghost btn-block" data-action="redo-setup">Redo setup steps</button>
        <button type="button" class="btn btn-ghost btn-block" data-action="load-sample">Load sample data</button>
        <button type="button" class="btn btn-danger btn-block" data-action="clear-all">Clear all my data</button>
      </div>
    </section>
  </main>`;
}

/* ---------------- shell ---------------- */

const TABS = [
  { id: "plan", label: "Plan", icon: "plan" },
  { id: "timeline", label: "Timeline", icon: "timeline" },
  { id: "advisor", label: "Advisor", icon: "advisor" },
  { id: "invest", label: "Invest", icon: "invest" },
  { id: "edit", label: "Edit", icon: "edit" },
];

function render() {
  const { c, t } = calcAll();
  if (!profile.onboarded) {
    app.innerHTML = renderSetup(c, t);
  } else {
    const body =
      tab === "plan" ? renderPlan(c, t) :
      tab === "timeline" ? renderTimeline(c, t) :
      tab === "advisor" ? renderAdvisor(c, t) :
      tab === "invest" ? renderInvest(c, t) :
      renderEdit(c, t);
    app.innerHTML = `${body}
      <nav class="tabbar" aria-label="Main">
        ${TABS.map((item) => `<button type="button" class="tab" data-action="tab" data-tab="${item.id}"
          ${tab === item.id ? 'aria-current="page"' : ""}>${icon(item.icon)}<span>${item.label}</span></button>`).join("")}
      </nav>`;
  }
  document.querySelectorAll("[data-width]").forEach((el) => {
    el.style.width = `${el.dataset.width}%`;
  });
  document.querySelectorAll("[data-score]").forEach((el) => {
    const degrees = clamp(Number(el.dataset.score) || 0, 0, 100) * 3.6;
    el.style.background = `conic-gradient(var(--accent) ${degrees}deg, var(--surface-3) ${degrees}deg)`;
  });
  if (tab === "advisor" && profile.onboarded && advisorScrollPending) {
    advisorScrollPending = false;
    window.scrollTo({ top: document.body.scrollHeight });
  }
}

/* ---------------- actions ---------------- */

function markEventDone(button) {
  const kind = button.dataset.kind;
  const key = button.dataset.key;
  const amount = Number(button.dataset.amount) || 0;
  const eventDate = parseISODate(button.dataset.date);
  const person = profile.peopleDebts.find((d) => d.id === button.dataset.personId);
  let label = kind === "rent" ? `Rent ${fmt(amount)} paid`
    : kind === "salary" ? `Salary ${fmt(amount)} received`
    : `${fmt(amount)} paid to ${person?.name || "person"}`;
  if (!window.confirm(`Mark done: ${label}? Cash will update.`)) return;

  if (kind === "rent") {
    profile.currentCash -= profile.rent;
    profile.rentNextOverride = isoDate(monthlyAfter(profile.rentDay, eventDate));
  } else if (kind === "salary") {
    const timelineBeforeSalary = computeTimeline(profile);
    profile.currentCash += profile.salary + profile.otherIncome;
    profile.salaryNextOverride = isoDate(monthlyAfter(profile.payday, eventDate));
    const pending = loadPendingAiActions();
    if (pending.length) {
      const result = applyAiActions(
        profile,
        pending.map((a) => ({ ...a, timing: "now" })),
        timelineBeforeSalary,
        { fromQueue: true },
      );
      savePendingAiActions(result.skippedActions);
      if (result.appliedLabels.length) {
        label += `. ${result.appliedLabels.length} approved AI update${result.appliedLabels.length === 1 ? "" : "s"} auto-applied`;
      }
      if (result.skippedLabels.length) {
        advisorNotice = `Some queued AI updates could not apply: ${result.skippedLabels.join("; ")}`;
      }
    }
  } else if (person && kind === "repay") {
    profile.currentCash -= clamp(person.planned, 0, person.borrowed);
    const remaining = Math.max(0, person.borrowed - clamp(person.planned, 0, person.borrowed));
    if (remaining === 0) {
      profile.peopleDebts = profile.peopleDebts.filter((d) => d.id !== person.id);
    } else {
      person.borrowed = remaining;
      person.planned = remaining;
    }
  } else if (person && kind === "clear") {
    profile.currentCash -= amount;
    profile.peopleDebts = profile.peopleDebts.filter((d) => d.id !== person.id);
  } else {
    return;
  }
  profile.isSample = false;
  save();
  render();
  toast(`${label}. Cash is now ${fmt(profile.currentCash)}.`);
}

function applyAiMessage(index) {
  const message = messages[index];
  if (!message?.actions?.length || message.actionStatus !== "pending") return;
  const { t } = calcAll();
  const result = applyAiActions(profile, message.actions, t, { queueAfterSalary: true });
  if (!result.appliedLabels.length && !result.queuedLabels.length) {
    advisorNotice = result.skippedLabels.length
      ? `Could not apply: ${result.skippedLabels.join("; ")}`
      : "Could not apply that update. Check the numbers in Edit.";
    render();
    return;
  }
  if (result.queuedActions.length) {
    savePendingAiActions([...loadPendingAiActions(), ...result.queuedActions]);
  }
  message.actionStatus = "applied";
  advisorNotice = result.skippedLabels.length
    ? `Some items were skipped: ${result.skippedLabels.join("; ")}` : "";
  save();
  saveMessages();
  render();
  const parts = [];
  if (result.appliedLabels.length) {
    parts.push(`${result.appliedLabels.length} number${result.appliedLabels.length === 1 ? "" : "s"} updated`);
  }
  if (result.queuedLabels.length) {
    parts.push(`${result.queuedLabels.length} will auto-apply after salary`);
  }
  toast(parts.join(". "));
}

function exportBackup() {
  const backup = {
    app: "finance-manager",
    version: 1,
    exportedAt: new Date().toISOString(),
    profile,
    pendingAiActions: loadPendingAiActions(),
  };
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "finance-manager-backup.json";
  link.click();
  URL.revokeObjectURL(url);
  toast("Backup exported. Keep it private.");
}

async function importBackup(file) {
  try {
    const parsed = JSON.parse(await file.text());
    if (parsed?.app && parsed.app !== "finance-manager") {
      throw new Error("Wrong app backup");
    }
    if (!window.confirm("Replace current data with this backup?")) return;
    profile = sanitizeProfile(parsed);
    savePendingAiActions(parsed.pendingAiActions || []);
    profile.onboarded = true;
    save();
    messages = [];
    saveMessages();
    tab = "plan";
    render();
    toast("Backup imported.");
  } catch {
    toast("Could not import that file.");
  } finally {
    importInput.value = "";
  }
}

async function sendToAdvisor(question) {
  const clean = String(question || "").trim().slice(0, 500);
  if (!clean || advisorTyping) return;
  const history = messages.slice(-6);
  messages.push({ role: "user", text: clean });
  advisorTyping = true;
  advisorNotice = "";
  advisorScrollPending = true;
  saveMessages();
  render();

  const { c, t } = calcAll();
  try {
    let answer;
    let actions = [];
    if (aiSettings.provider === "local") {
      await new Promise((resolve) => window.setTimeout(resolve, 350));
      answer = advisorReply(clean, profile, c, t);
    } else {
      const result = await askAiAdvisor({
        settings: aiSettings,
        question: clean,
        profile,
        calc: c,
        timeline: t,
        history,
      });
      answer = result.answer;
      actions = result.actions || [];
    }
    messages.push({
      role: "advisor",
      text: answer,
      ...(actions.length ? { actions, actionStatus: "pending" } : {}),
    });
  } catch (error) {
    advisorNotice = "AI failed, so the local advisor answered instead.";
    messages.push({
      role: "advisor",
      text: `AI unavailable: ${error?.message || "request failed"}\n\nLocal answer:\n${advisorReply(clean, profile, c, t)}`,
    });
  } finally {
    advisorTyping = false;
    advisorScrollPending = true;
    saveMessages();
    render();
  }
}

async function testAi() {
  if (aiTesting) return;
  aiTesting = true;
  advisorNotice = "Testing connection…";
  render();
  try {
    advisorNotice = await testAiConnection(aiSettings);
    toast("AI connection OK.");
  } catch (error) {
    advisorNotice = error?.message || "Connection test failed.";
    toast("AI connection failed.");
  } finally {
    aiTesting = false;
    render();
  }
}

document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const action = button.dataset.action;

  if (action === "tab") {
    tab = button.dataset.tab;
    if (tab === "advisor") advisorScrollPending = true;
    render();
    if (tab !== "advisor") window.scrollTo({ top: 0 });
  } else if (action === "go-edit") {
    profile.onboarded = true;
    tab = "edit";
    save(); render(); window.scrollTo({ top: 0 });
  } else if (action === "setup-next") {
    setupStep = Math.min(3, setupStep + 1); render(); window.scrollTo({ top: 0 });
  } else if (action === "setup-back") {
    setupStep = Math.max(0, setupStep - 1); render(); window.scrollTo({ top: 0 });
  } else if (action === "setup-finish") {
    profile.onboarded = true; tab = "plan"; save(); render(); window.scrollTo({ top: 0 });
  } else if (action === "clear-sample") {
    profile = clone(EMPTY_PROFILE); savePendingAiActions([]); setupStep = 0; save(); render(); window.scrollTo({ top: 0 });
  } else if (action === "load-sample") {
    if (window.confirm("Replace current data with sample data?")) {
      profile = clone(SAMPLE_PROFILE); profile.onboarded = true;
      savePendingAiActions([]);
      messages = []; saveMessages(); save(); tab = "plan"; render();
    }
  } else if (action === "clear-all") {
    if (window.confirm("Clear all data on this device? Export a backup first if you need it.")) {
      profile = clone(EMPTY_PROFILE); savePendingAiActions([]);
      messages = []; saveMessages();
      aiSettings = saveAiSettings({ provider: "local" });
      advisorNotice = "";
      setupStep = 0; save(); render(); window.scrollTo({ top: 0 });
    }
  } else if (action === "redo-setup") {
    profile.onboarded = false; setupStep = 0; save(); render(); window.scrollTo({ top: 0 });
  } else if (action === "add-person") {
    profile.peopleDebts.push({ id: `person-${Date.now()}`, name: "", borrowed: 0, planned: 0 });
    profile.isSample = false; save(); render();
  } else if (action === "remove-person") {
    profile.peopleDebts = profile.peopleDebts.filter((d) => d.id !== button.dataset.id);
    profile.isSample = false; save(); render();
  } else if (action === "add-loan") {
    profile.loans.push({ id: `loan-${Date.now()}`, name: "", balance: 0, rate: 0, emi: 0 });
    profile.isSample = false; save(); render();
  } else if (action === "remove-loan") {
    profile.loans = profile.loans.filter((l) => l.id !== button.dataset.id);
    profile.isSample = false; save(); render();
  } else if (action === "goal") {
    profile.goal = button.dataset.value; profile.isSample = false; save(); render();
  } else if (action === "risk") {
    profile.risk = button.dataset.value; profile.isSample = false; save(); render();
  } else if (action === "mark-event") {
    markEventDone(button);
  } else if (action === "delete-spend") {
    const spend = profile.spends.find((s) => s.id === button.dataset.id);
    if (spend) {
      profile.currentCash += spend.amount;
      profile.spends = profile.spends.filter((s) => s.id !== spend.id);
      save(); render(); toast("Spend deleted, cash restored.");
    }
  } else if (action === "export") {
    exportBackup();
  } else if (action === "import") {
    importInput.click();
  } else if (action === "toggle-ai-settings") {
    aiSettingsOpen = !aiSettingsOpen;
    render();
  } else if (action === "ai-provider") {
    aiSettings = saveAiSettings({ ...aiSettings, provider: button.dataset.value });
    aiSettingsOpen = true;
    advisorNotice = "";
    render();
  } else if (action === "test-ai") {
    testAi();
  } else if (action === "clear-ai-secrets") {
    aiSettings = saveAiSettings({ ...aiSettings, workerPasscode: "", mistralApiKey: "" });
    advisorNotice = "Saved passcode and API key cleared from this browser.";
    render();
    toast("AI secrets cleared.");
  } else if (action === "chip") {
    sendToAdvisor(button.dataset.question || "");
  } else if (action === "apply-ai-actions") {
    applyAiMessage(Number(button.dataset.messageIndex));
  } else if (action === "dismiss-ai-actions") {
    const message = messages[Number(button.dataset.messageIndex)];
    if (message) message.actionStatus = "dismissed";
    saveMessages(); render();
  } else if (action === "cancel-pending-ai") {
    savePendingAiActions([]); render(); toast("Queued AI updates cancelled.");
  } else if (action === "clear-chat") {
    messages = []; saveMessages(); render();
  } else if (action === "install" && deferredInstall) {
    deferredInstall.prompt();
    deferredInstall = null;
  }
});

document.addEventListener("input", (event) => {
  const el = event.target;
  if (el.matches("[data-ai-field]")) {
    const field = el.dataset.aiField;
    aiSettings = saveAiSettings({ ...aiSettings, [field]: el.value });
    advisorNotice = "";
  } else if (el.matches("[data-field]")) {
    const field = el.dataset.field;
    let value = Math.max(0, Number(el.value) || 0);
    if (field === "payday" || field === "rentDay") {
      value = clamp(Math.round(value || 1), 1, 31);
      if (field === "payday") profile.salaryNextOverride = null;
      if (field === "rentDay") profile.rentNextOverride = null;
    }
    profile[field] = value;
    profile.isSample = false;
    save();
  } else if (el.matches("[data-person-field]")) {
    const person = profile.peopleDebts.find((d) => d.id === el.dataset.personId);
    if (!person) return;
    const field = el.dataset.personField;
    person[field] = field === "name" ? el.value.slice(0, 40) : Math.max(0, Number(el.value) || 0);
    person.planned = clamp(person.planned, 0, person.borrowed);
    profile.isSample = false;
    save();
  } else if (el.matches("[data-loan-field]")) {
    const loan = profile.loans.find((l) => l.id === el.dataset.loanId);
    if (!loan) return;
    const field = el.dataset.loanField;
    loan[field] = field === "name" ? el.value.slice(0, 40) : Math.max(0, Number(el.value) || 0);
    profile.isSample = false;
    save();
  }
});

document.addEventListener("change", (event) => {
  const el = event.target;
  if (el.id === "include-living") {
    includeLiving = el.checked;
    render();
  } else if (el.matches("[data-rerender]")) {
    render();
  }
});

document.addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.target;
  if (form.id === "spend-form") {
    const data = new FormData(form);
    const amount = Math.max(0, Number(data.get("amount")) || 0);
    if (!amount) return;
    profile.currentCash -= amount;
    profile.spends.unshift({
      id: `spend-${Date.now()}`,
      date: isoDate(new Date()),
      amount,
      category: String(data.get("category") || "Other"),
      note: String(data.get("note") || "").slice(0, 80),
    });
    profile.isSample = false;
    save(); render();
    toast(`Spend added. Cash is now ${fmt(profile.currentCash)}.`);
  } else if (form.id === "chat-form") {
    const input = form.elements.question;
    sendToAdvisor(input.value);
  }
});

importInput.addEventListener("change", () => {
  const [file] = importInput.files;
  if (file) importBackup(file);
});

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredInstall = event;
  if (tab === "edit") render();
});

if ("serviceWorker" in navigator &&
    (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
  navigator.serviceWorker.register("./sw.js").catch(() => { /* offline support is optional */ });
}

save();
render();
