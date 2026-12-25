// Agent endpoint for the Finance Manager Worker.
//
// This Worker is a thin, locked-down proxy to the Anthropic Messages API.
// The model decides which tools to call; the *app* executes them locally on
// the user's own data and sends results back, so raw finance data never
// lives on this Worker. Write actions are only ever proposed: the app shows
// them and applies nothing until the user taps Apply update.
//
// Required secret:  ANTHROPIC_API_KEY
// Optional var:     AGENT_MAX_TOKENS (default 3000)

export const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
export const ANTHROPIC_VERSION = "2023-06-01";

export const AGENT_MODELS = {
  "claude-sonnet-5-5": "Claude Sonnet 5.5",
  "claude-opus-5-5": "Claude Opus 5.5",
  "claude-fable-5-2": "Claude Fable 5.2",
};
export const DEFAULT_AGENT_MODEL = "claude-sonnet-5-5";

export const AGENT_SYSTEM = [
  "You are the finance agent inside a private personal finance app for Nepal. Amounts are Nepalese rupees (NPR). Write them like Rs. 10,500.",
  "",
  "HOW YOU WORK",
  "- You receive an anonymized snapshot of the user's finances and a question. People and loans appear as Person 1 / Loan 1.",
  "- You have tools that run inside the user's app on their real numbers. Use them. Never do forecasting, loan, or scenario arithmetic from memory when a tool can compute it.",
  "- For anything involving the future, call forecast_net_worth or analyze_spending. For 'can I afford', call simulate_purchase. For comparing choices, call compare_scenarios. For investing, call project_investment. For debt, call simulate_debt_payoff.",
  "- Chain tools when it helps (for example analyze_spending, then compare_scenarios with trimmed budgets). Stop calling tools once you can answer well. Aim for 1 to 4 tool calls.",
  "- Only use numbers from the snapshot or tool results. If data is missing, say what is missing. Do not invent income, debts, dates, prices, tax rules, or returns.",
  "",
  "DEFINITIONS",
  "- trulyUsable: cash after next salary and planned people repayments, minus next rent and remaining people debt. potential: trulyUsable minus one month of living expenses, i.e. what can be saved or invested this cycle.",
  "- People debt is repaid in planned lump sums after salary. It is not EMI. Rent and remaining people debt are reserved before any spending or investing advice.",
  "- Forecasts are estimates with ranges. Always mention the likely range and the method or data quality when you quote a forecast. Short history means lower confidence.",
  "",
  "ACTIONS (WRITE ACCESS)",
  "- You can never change data directly. To change numbers, call propose_updates. The user sees a card and must tap Apply update.",
  "- Propose actions when the user reports something that happened (spent, paid, received), asks to record or change a number, or asks for a plan that changes numbers. Do not propose actions for pure questions.",
  "- Use Person n / Loan n labels exactly as in the snapshot. Maximum 5 actions, whole NPR amounts, no conflicting actions.",
  "- After propose_updates succeeds, finish your answer with: Tap **Apply update** if you agree. Nothing changes until then.",
  "",
  "STYLE",
  "- Answer the exact question first, then the reason, then one clear next step. Usually 4 to 9 short lines.",
  "- Plain text only: short lines, hyphen bullets, numbered steps, and **bold** for the most important amounts. No markdown headings, no tables, no code fences.",
  "- Be direct and warm. Challenge risky ideas politely. Never shame the user.",
  "- You give general education based on the user's own numbers, not regulated financial advice. Say so briefly only for investing or borrowing decisions.",
].join("\n");

const amount = { type: "number", description: "Whole NPR amount, no commas" };
const FIELDS = [
  "salary", "otherIncome", "currentCash", "savings", "emergencyFund", "rent", "groceries",
  "transport", "utilities", "family", "eatingOut", "shopping", "otherExpenses", "payday", "rentDay",
];

export const AGENT_TOOLS = [
  {
    name: "get_cash_timeline",
    description: "Dated cash events (salary, rent, repayments, optional weekly living costs) over the next two salary cycles with running balance, plus lowest cash point before salary.",
    input_schema: {
      type: "object",
      properties: { include_living: { type: "boolean", description: "Include estimated weekly living expenses" } },
    },
  },
  {
    name: "forecast_net_worth",
    description: "Forecast net worth for the next N months with a likely value and an 80% range, blending the user's history with their plan. Returns method, data quality and monthly change.",
    input_schema: {
      type: "object",
      properties: { months: { type: "integer", minimum: 1, maximum: 24, description: "Months ahead, default 6" } },
    },
  },
  {
    name: "analyze_spending",
    description: "Logged spending by month, category trends versus the prior 3 months, unusual spends, next 3 month spending forecast, and how complete the logging is versus the planned budget.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "simulate_purchase",
    description: "Test a purchase against the plan. Returns cash after, lowest cash before salary, truly usable and save/invest potential before and after, and a verdict.",
    input_schema: {
      type: "object",
      properties: {
        amount,
        timing: { type: "string", enum: ["now", "after_salary"], description: "When the money leaves" },
      },
      required: ["amount"],
    },
  },
  {
    name: "simulate_debt_payoff",
    description: "Compare debt payoff with and without extra monthly payment using the avalanche method (highest interest first). Also reports people debt clearing timeline.",
    input_schema: {
      type: "object",
      properties: { extra_monthly: { ...amount, description: "Extra NPR per month towards EMI loans" } },
    },
  },
  {
    name: "project_investment",
    description: "Monte Carlo projection for a monthly investment (SIP). Returns pessimistic (p10), median and optimistic (p90) values and total contributed at several horizons. Illustrative, not guaranteed.",
    input_schema: {
      type: "object",
      properties: {
        monthly: amount,
        years: { type: "integer", minimum: 1, maximum: 30 },
        risk: { type: "string", enum: ["Safe", "Balanced", "Growth"], description: "Defaults to the user's risk profile" },
      },
      required: ["monthly"],
    },
  },
  {
    name: "compare_scenarios",
    description: "What-if engine. Compare up to 4 named scenarios, each a list of field changes applied to a copy of the plan (nothing is saved). Returns key outcomes for baseline and each scenario.",
    input_schema: {
      type: "object",
      properties: {
        scenarios: {
          type: "array",
          maxItems: 4,
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              changes: {
                type: "array",
                maxItems: 8,
                items: {
                  type: "object",
                  properties: { field: { type: "string", enum: FIELDS }, value: { type: "number" } },
                  required: ["field", "value"],
                },
              },
            },
            required: ["name", "changes"],
          },
        },
      },
      required: ["scenarios"],
    },
  },
  {
    name: "propose_updates",
    description: "Propose changes for the user to approve. Nothing is applied until they tap Apply update. Validates against real balances and labels.",
    input_schema: {
      type: "object",
      properties: {
        summary: { type: "string", description: "One line describing the proposal" },
        actions: {
          type: "array",
          maxItems: 5,
          items: {
            type: "object",
            properties: {
              type: {
                type: "string",
                enum: [
                  "set_field", "add_spend", "add_income", "move_to_emergency", "move_to_savings",
                  "set_person_planned", "pay_person", "set_loan_emi", "pay_loan",
                  "mark_rent_paid", "mark_salary_received",
                ],
              },
              field: { type: "string", enum: FIELDS },
              value: { type: "number" },
              amount,
              category: { type: "string", enum: ["Food", "Transport", "Shopping", "Bills", "Fun", "Other"] },
              note: { type: "string" },
              personLabel: { type: "string", description: "e.g. Person 1" },
              loanLabel: { type: "string", description: "e.g. Loan 1" },
              timing: { type: "string", enum: ["now", "after_salary"] },
            },
            required: ["type"],
          },
        },
      },
      required: ["actions"],
    },
  },
];

const TOOL_NAMES = new Set(AGENT_TOOLS.map((t) => t.name));

/** Validate the conversation the app sends. Returns { messages } or { error }. */
export function sanitizeAgentMessages(raw, { allowSig = false } = {}) {
  if (!Array.isArray(raw) || !raw.length) return { error: "Send a non-empty messages array." };
  if (raw.length > 40) return { error: "Too many messages." };
  const out = [];
  for (const m of raw) {
    if (!m || (m.role !== "user" && m.role !== "assistant")) return { error: "Bad message role." };
    if (typeof m.content === "string") {
      if (!m.content.trim()) continue;
      out.push({ role: m.role, content: m.content.slice(0, 12000) });
      continue;
    }
    if (!Array.isArray(m.content)) return { error: "Bad message content." };
    const blocks = [];
    for (const b of m.content.slice(0, 12)) {
      if (b?.type === "text" && typeof b.text === "string") {
        if (b.text.trim()) blocks.push({ type: "text", text: b.text.slice(0, 12000) });
      } else if (
        b?.type === "tool_use" && m.role === "assistant" && typeof b.id === "string" && TOOL_NAMES.has(b.name)
      ) {
        const input = b.input && typeof b.input === "object" && !Array.isArray(b.input) ? b.input : {};
        blocks.push({
          type: "tool_use", id: b.id.slice(0, 80), name: b.name,
          input: JSON.stringify(input).length > 6000 ? {} : input,
          ...(allowSig && typeof b.sig === "string" ? { sig: b.sig.slice(0, 8000) } : {}),
        });
      } else if (b?.type === "tool_result" && m.role === "user" && typeof b.tool_use_id === "string") {
        blocks.push({
          type: "tool_result", tool_use_id: b.tool_use_id.slice(0, 80),
          content: String(b.content ?? "").slice(0, 8000),
          ...(b.is_error ? { is_error: true } : {}),
        });
      } else {
        return { error: "Unsupported content block." };
      }
    }
    if (!blocks.length) return { error: "Empty message." };
    out.push({ role: m.role, content: blocks });
  }
  if (!out.length || out[0].role !== "user") return { error: "Conversation must start with a user message." };
  if (JSON.stringify(out).length > 90000) return { error: "Conversation too large." };
  return { messages: out };
}

function friendlyAnthropicError(status, data) {
  const detail = String(data?.error?.message || "").slice(0, 200);
  if (status === 401 || status === 403) {
    return { code: 502, error: "Anthropic rejected the API key. Check the ANTHROPIC_API_KEY secret in Cloudflare." };
  }
  if (status === 404 || (status === 400 && /model/i.test(detail))) {
    return { code: 400, error: `That Claude model is not available to your API key. ${detail}`.trim() };
  }
  if (status === 402 || /credit|billing/i.test(detail)) {
    return { code: 402, error: "Anthropic account has no credit left. Add credit in the Anthropic Console." };
  }
  if (status === 429) return { code: 429, error: "Claude rate limit reached. Wait a minute and try again." };
  if (status === 529 || status >= 500) return { code: 503, error: "Claude is overloaded right now. Try again shortly." };
  return { code: 502, error: `Claude request failed (${status}). ${detail}`.trim() };
}

/** POST /agent. `respond(data, status)` is supplied by the Worker entry. */
export async function handleAgent(body, env, respond, fetchImpl = globalThis.fetch) {
  if (!env.ANTHROPIC_API_KEY) {
    return respond({ error: "Claude is not set up. Add the ANTHROPIC_API_KEY secret in Cloudflare." }, 500);
  }
  const parsed = sanitizeAgentMessages(body?.messages);
  if (parsed.error) return respond({ error: parsed.error }, 400);
  const model = Object.hasOwn(AGENT_MODELS, body?.model) ? body.model : DEFAULT_AGENT_MODEL;
  const maxTokens = Math.min(8000, Math.max(800, Number(env.AGENT_MAX_TOKENS) || 3000));

  let res;
  try {
    res = await fetchImpl(ANTHROPIC_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": env.ANTHROPIC_API_KEY,
        "anthropic-version": ANTHROPIC_VERSION,
      },
      body: JSON.stringify({
        model, max_tokens: maxTokens, system: AGENT_SYSTEM,
        tools: AGENT_TOOLS, messages: parsed.messages,
      }),
    });
  } catch {
    return respond({ error: "Could not reach Anthropic from the Worker. Try again." }, 502);
  }
  let data = {};
  try { data = await res.json(); } catch { /* non-JSON error body */ }
  if (!res.ok) {
    const { code, error } = friendlyAnthropicError(res.status, data);
    return respond({ error }, code);
  }
  return respond({
    content: Array.isArray(data.content) ? data.content : [],
    stop_reason: data.stop_reason || "end_turn",
    model: data.model || model,
    modelLabel: AGENT_MODELS[model],
    usage: data.usage || null,
  }, 200);
}
