// Finance Manager advisor Worker.
//
// Runs GPT-OSS 120B on Cloudflare Workers AI. The app sends an
// anonymized finance snapshot; this Worker does not store or log it.
//
// Routes:
//   GET  /health   status for both engines
//   POST /advisor  free path: GPT-OSS 120B on Workers AI (single answer)
//   POST /agent    pro path: Claude with tool use (see agent.js)
//   POST /gemini   pro path: Gemini with tool use (see gemini.js)
//
// Required binding:
//   AI -> Workers AI
// Recommended variables/secrets:
//   ALLOWED_ORIGINS = https://YOUR_USERNAME.github.io
//   ADVISOR_PASSCODE = a long random secret (also entered in the app)
//   ANTHROPIC_API_KEY = secret, only needed for the Claude agent
//   GEMINI_API_KEY = secret, only needed for the Gemini agent

import { AGENT_MODELS, handleAgent } from "./agent.js";
import { handleGemini, handleGeminiModels, handleGeminiTest } from "./gemini.js";

const MODEL = "@cf/openai/gpt-oss-120b";
const MODEL_LABEL = "GPT-OSS 120B";

const SYSTEM_PROMPT = [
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

function allowedOrigin(request, env) {
  const origin = request.headers.get("Origin") || "";
  if (!origin) return "";
  const configured = String(env.ALLOWED_ORIGINS || "")
    .split(",").map((value) => value.trim()).filter(Boolean);
  if (configured.includes(origin)) return origin;
  if (configured.length) return "";
  // Safe-ish default for first setup. Set ALLOWED_ORIGINS to your exact
  // GitHub Pages origin so other github.io sites cannot use your quota.
  try {
    const url = new URL(origin);
    if (url.protocol === "https:" && url.hostname.endsWith(".github.io")) return origin;
    if (["localhost", "127.0.0.1"].includes(url.hostname)) return origin;
  } catch { /* invalid origin */ }
  return "";
}

const ACTION_TYPES = new Set([
  "set_field", "add_spend", "add_income", "move_to_emergency",
  "move_to_savings", "set_person_planned", "pay_person",
  "set_loan_emi", "pay_loan", "mark_rent_paid", "mark_salary_received",
]);
const EDITABLE_FIELDS = new Set([
  "salary", "otherIncome", "currentCash", "savings", "emergencyFund",
  "rent", "groceries", "transport", "utilities", "family", "eatingOut",
  "shopping", "otherExpenses", "payday", "rentDay",
]);
const SPEND_CATEGORIES = new Set(["Food", "Transport", "Shopping", "Bills", "Fun", "Other"]);

function cleanAmount(value, allowZero = false) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < 0 || n > 10000000) return null;
  if (!allowZero && n === 0) return null;
  return n;
}

// First-pass validation only. The app re-validates against real IDs,
// balances, and cash before anything can be applied.
function sanitizeActions(rawActions) {
  if (!Array.isArray(rawActions)) return [];
  const out = [];
  for (const raw of rawActions.slice(0, 5)) {
    if (!raw || typeof raw !== "object" || !ACTION_TYPES.has(raw.type)) continue;
    const canQueue = ["move_to_emergency", "move_to_savings", "pay_person", "pay_loan"].includes(raw.type);
    const action = {
      type: raw.type,
      timing: canQueue && raw.timing === "after_salary" ? "after_salary" : "now",
    };
    if (raw.type === "set_field") {
      const value = cleanAmount(raw.value, true);
      if (!EDITABLE_FIELDS.has(raw.field) || value === null) continue;
      action.field = raw.field;
      action.value = raw.field === "payday" || raw.field === "rentDay"
        ? Math.min(31, Math.max(1, value || 1)) : value;
    } else if (raw.type === "add_spend" || raw.type === "add_income") {
      const amount = cleanAmount(raw.amount);
      if (amount === null) continue;
      action.amount = amount;
      if (raw.type === "add_spend") {
        action.category = SPEND_CATEGORIES.has(raw.category) ? raw.category : "Other";
      }
      action.note = String(raw.note || "").slice(0, 80);
    } else if (raw.type === "set_person_planned" || raw.type === "pay_person") {
      const amount = cleanAmount(raw.amount, raw.type === "set_person_planned");
      if (!/^Person \d+$/.test(String(raw.personLabel || "")) || amount === null) continue;
      action.personLabel = raw.personLabel;
      action.amount = amount;
    } else if (raw.type === "set_loan_emi" || raw.type === "pay_loan") {
      const amount = cleanAmount(raw.amount, raw.type === "set_loan_emi");
      if (!/^Loan \d+$/.test(String(raw.loanLabel || "")) || amount === null) continue;
      action.loanLabel = raw.loanLabel;
      action.amount = amount;
    } else if (raw.type === "move_to_emergency" || raw.type === "move_to_savings") {
      const amount = cleanAmount(raw.amount);
      if (amount === null) continue;
      action.amount = amount;
    }
    out.push(action);
  }
  return out;
}

function extractModelText(result) {
  if (!result) return "";
  if (typeof result.response === "string") return result.response;
  if (result.response && typeof result.response === "object") return result.response;
  if (typeof result.output_text === "string") return result.output_text;
  const choice = result.choices?.[0]?.message?.content;
  if (typeof choice === "string") return choice;
  if (Array.isArray(result.output)) {
    const parts = [];
    for (const item of result.output) {
      for (const part of item?.content || []) {
        if (typeof part?.text === "string") parts.push(part.text);
      }
    }
    if (parts.length) return parts.join("\n");
  }
  return "";
}

function parseModelReply(value) {
  if (value && typeof value === "object") {
    return {
      answer: String(value.answer || value.response || ""),
      actions: sanitizeActions(value.actions),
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
          actions: sanitizeActions(parsed.actions),
        };
      }
    } catch { /* plain-text fallback below */ }
  }
  return { answer: text, actions: [] };
}

function corsHeaders(origin) {
  return origin ? {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Advisor-Passcode",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  } : { Vary: "Origin" };
}

function json(data, status, origin) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders(origin),
    },
  });
}

function passcodeOk(request, env) {
  const expected = String(env.ADVISOR_PASSCODE || "");
  if (!expected) return true;
  const given = request.headers.get("X-Advisor-Passcode") || "";
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

function cleanHistory(history) {
  if (!Array.isArray(history)) return [];
  return history.slice(-6)
    .filter((m) => m && typeof m.content === "string" && m.content.trim())
    .map((m) => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: m.content.slice(0, 1000),
    }));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = allowedOrigin(request, env);

    if (request.method === "OPTIONS") {
      return origin
        ? new Response(null, { status: 204, headers: corsHeaders(origin) })
        : json({ error: "Origin not allowed. Set ALLOWED_ORIGINS in Cloudflare." }, 403, "");
    }

    // Browser calls must come from an allowed origin. Direct curl health
    // checks have no Origin and are allowed only when no passcode is set,
    // or when the passcode header is supplied.
    if (request.headers.get("Origin") && !origin) {
      return json({ error: "Origin not allowed. Set ALLOWED_ORIGINS to your GitHub Pages origin." }, 403, "");
    }
    if (!passcodeOk(request, env)) {
      return json({ error: "Wrong or missing advisor passcode." }, 401, origin);
    }

    if (request.method === "GET" && url.pathname === "/health") {
      return json({
        ok: true,
        provider: "cloudflare-workers-ai",
        model: MODEL,
        modelLabel: MODEL_LABEL,
        actions: true,
        aiBindingReady: Boolean(env.AI),
        agent: Boolean(env.ANTHROPIC_API_KEY),
        gemini: Boolean(env.GEMINI_API_KEY),
        agentModels: Object.keys(AGENT_MODELS),
      }, env.AI || env.ANTHROPIC_API_KEY || env.GEMINI_API_KEY ? 200 : 500, origin);
    }

    if (request.method === "GET" && url.pathname === "/gemini-models") {
      return handleGeminiModels(env, (data, status) => json(data, status, origin));
    }

    if (request.method === "POST" && ["/agent", "/gemini", "/gemini-test"].includes(url.pathname)) {
      const length = Number(request.headers.get("Content-Length") || 0);
      if (length > 120000) return json({ error: "Request too large." }, 413, origin);
      let agentBody;
      try { agentBody = await request.json(); } catch {
        return json({ error: "Invalid JSON body." }, 400, origin);
      }
      const reply = (data, status) => json(data, status, origin);
      if (url.pathname === "/gemini-test") return handleGeminiTest(agentBody, env, reply);
      return url.pathname === "/gemini"
        ? handleGemini(agentBody, env, reply) : handleAgent(agentBody, env, reply);
    }

    if (request.method !== "POST" || url.pathname !== "/advisor") {
      return json({ error: "Use GET /health, POST /advisor or POST /agent." }, 404, origin);
    }
    if (!env.AI) {
      return json({ error: "Workers AI binding missing. Add a binding named AI." }, 500, origin);
    }

    const contentLength = Number(request.headers.get("Content-Length") || 0);
    if (contentLength > 30000) return json({ error: "Request too large." }, 413, origin);

    let body;
    try { body = await request.json(); } catch {
      return json({ error: "Invalid JSON body." }, 400, origin);
    }
    const question = String(body?.question || "").trim().slice(0, 500);
    const snapshot = body?.snapshot;
    if (!question || !snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
      return json({ error: "Send question and snapshot." }, 400, origin);
    }
    if (JSON.stringify(snapshot).length > 20000) {
      return json({ error: "Finance snapshot too large." }, 413, origin);
    }

    try {
      const result = await env.AI.run(MODEL, {
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          ...cleanHistory(body.history),
          {
            role: "user",
            content: `Finance snapshot (NPR):\n${JSON.stringify(snapshot)}\n\nQuestion: ${question}`,
          },
        ],
        // GPT-OSS is a reasoning model: leave room for reasoning
        // tokens plus the JSON answer/actions object.
        max_tokens: 1600,
        temperature: 0.2,
      });
      const reply = parseModelReply(extractModelText(result));
      const answer = reply.answer.trim().slice(0, 4000);
      if (!answer) return json({ error: "Model returned an empty answer." }, 502, origin);
      return json({
        answer,
        actions: reply.actions,
        provider: "cloudflare-workers-ai",
        model: MODEL,
        modelLabel: MODEL_LABEL,
      }, 200, origin);
    } catch (error) {
      const message = String(error?.message || error || "Workers AI failed");
      const quota = /neuron|quota|limit|rate|429|exceed/i.test(message);
      return json({
        error: quota
          ? "Cloudflare free AI allowance or rate limit reached. It resets at 00:00 UTC."
          : "Workers AI request failed. Check the AI binding and Worker logs.",
      }, quota ? 429 : 502, origin);
    }
  },
};
