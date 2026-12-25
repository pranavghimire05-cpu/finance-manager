import assert from "node:assert/strict";
import { SAMPLE_PROFILE, calcProfile, computeTimeline, sanitizeProfile } from "../js/finance.js";
import { demoData } from "../js/history.js";
import { buildInsights } from "../js/insights.js";
import {
  CLAUDE_MODELS, executeTool, makeToolContext, pickClaudeModel, runAgent, toAnthropicHistory,
} from "../js/agent.js";
import { labelReplacements, sanitizeAiSettings } from "../js/ai-advisor.js";
import { AGENT_TOOLS, handleAgent, sanitizeAgentMessages } from "../worker/src/agent.js";

const today = new Date(2026, 11, 18);
const profile = sanitizeProfile({
  ...SAMPLE_PROFILE, onboarded: true, isSample: false,
  loans: [{ id: "l1", name: "Bike loan", balance: 80000, rate: 14, emi: 6000 }],
});
const calc = calcProfile(profile);
const timeline = computeTimeline(profile, today);
const demo = demoData(profile, today);
const insights = buildInsights({ profile, calc, timeline, history: demo.history, spends: demo.spends, today });
const replacements = labelReplacements(profile, timeline);
const ctx = makeToolContext({ profile, calc, timeline, insights, replacements, today });

// Model routing.
assert.equal(pickClaudeModel("opus", "hi"), CLAUDE_MODELS.opus.id);
assert.equal(pickClaudeModel("auto", "Can I afford 5k?"), CLAUDE_MODELS.sonnet.id);
assert.equal(pickClaudeModel("auto", "Build me a plan to clear debt faster"), CLAUDE_MODELS.fable.id);
assert.equal(sanitizeAiSettings({ claudeModel: "nope" }).claudeModel, "auto");

// Every tool the Worker advertises has an executor, and results hold no names.
for (const tool of AGENT_TOOLS.filter((t) => t.name !== "propose_updates")) {
  const sample = {
    simulate_purchase: { amount: 12000 }, project_investment: { monthly: 5000, years: 10 },
    compare_scenarios: { scenarios: [{ name: "Cut wants", changes: [{ field: "eatingOut", value: 500 }] }] },
    simulate_debt_payoff: { extra_monthly: 2000 },
  }[tool.name] || {};
  const out = JSON.stringify(executeTool(tool.name, sample, ctx));
  assert.equal(/Asha|Bikash|Chandra|Bike loan/.test(out), false, tool.name);
}
const buy = executeTool("simulate_purchase", { amount: 500000 }, ctx);
assert.equal(buy.verdict, "not_affordable");
const debt = executeTool("simulate_debt_payoff", { extra_monthly: 3000 }, ctx);
assert.ok(debt.monthsSaved > 0 && debt.interestSaved > 0);
const cmp = executeTool("compare_scenarios", { scenarios: [{ name: "x", changes: [{ field: "evil", value: 1 }, { field: "rent", value: 1 }] }] }, ctx);
assert.deepEqual(cmp.scenarios[0].applied, ["rent=1"]);
assert.throws(() => executeTool("drop_database", {}, ctx), /Unknown tool/);
assert.throws(() => executeTool("simulate_purchase", { amount: -5 }, ctx));

// Proposals are validated against real balances and never applied.
const cashBefore = profile.currentCash;
assert.throws(() => executeTool("propose_updates", { actions: [{ type: "pay_person", personLabel: "Person 9", amount: 1 }] }, ctx));
const ok = executeTool("propose_updates", { actions: [{ type: "move_to_emergency", amount: 5000, timing: "now" }, { type: "pay_person", personLabel: "Person 2", amount: 5000 }] }, ctx);
assert.equal(ok.accepted.length, 2);
assert.equal(profile.currentCash, cashBefore);
assert.equal(ctx.proposed[1].personName, "Bikash");

// History: starts with user, merges, anonymizes.
const hist = toAnthropicHistory([
  { role: "advisor", text: "Welcome" }, { role: "user", text: "Ask Bikash" },
  { role: "advisor", text: "Bikash owes Rs. 1" }, { role: "user", text: "ok" },
], replacements);
assert.equal(hist[0].role, "user");
assert.equal(JSON.stringify(hist).includes("Bikash"), false);

// Full agent loop against a mocked Worker: tool call, then final answer.
const calls = [];
const fetchImpl = async (url, options) => {
  const body = JSON.parse(options.body);
  calls.push({ url, body, headers: options.headers });
  const respond = (data) => ({ ok: true, status: 200, statusText: "OK", text: async () => JSON.stringify(data) });
  if (calls.length === 1) {
    return respond({ stop_reason: "tool_use", model: "claude-sonnet-5-5", modelLabel: "Claude Sonnet 5.5", content: [
      { type: "text", text: "Checking." },
      { type: "tool_use", id: "tu_1", name: "simulate_purchase", input: { amount: 10000 } },
    ] });
  }
  if (calls.length === 2) {
    return respond({ stop_reason: "tool_use", model: "claude-sonnet-5-5", content: [
      { type: "tool_use", id: "tu_2", name: "propose_updates", input: { actions: [{ type: "pay_person", personLabel: "Person 2", amount: 1000 }] } },
    ] });
  }
  return respond({ stop_reason: "end_turn", model: "claude-sonnet-5-5", modelLabel: "Claude Sonnet 5.5", content: [
    { type: "text", text: "Pay Person 2 a little. Tap **Apply update** if you agree." },
  ] });
};
const events = [];
const result = await runAgent({
  settings: { provider: "claude", workerUrl: "https://x.workers.dev", workerPasscode: "pw", claudeModel: "sonnet" },
  question: "Can I afford 10k and should I pay Bikash?", profile, calc, timeline, insights,
  history: [], onStep: (e) => events.push(e), fetchImpl, today,
});
assert.equal(calls.length, 3);
assert.equal(calls[0].url, "https://x.workers.dev/agent");
assert.equal(calls[0].headers["X-Advisor-Passcode"], "pw");
assert.equal(calls[0].body.model, "claude-sonnet-5-5");
assert.equal(JSON.stringify(calls).includes("Bikash"), false);
assert.equal(calls[2].body.messages.at(-1).content[0].type, "tool_result");
assert.match(result.answer, /Bikash/); // names restored locally
assert.equal(result.actions.length, 1);
assert.deepEqual(result.steps.map((s) => s.tool), ["simulate_purchase", "propose_updates"]);
assert.ok(events.some((e) => e.phase === "tool"));

// Runaway loops stop.
await assert.rejects(runAgent({
  settings: { provider: "claude", workerUrl: "https://x.workers.dev" }, question: "loop", profile, calc, timeline, insights, today,
  fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "a", name: "get_cash_timeline", input: {} }] }) }),
}), /too many steps/);

// Worker side: validation and the Anthropic request shape.
assert.equal(sanitizeAgentMessages([{ role: "assistant", content: "hi" }]).error !== undefined, true);
assert.equal(sanitizeAgentMessages([{ role: "user", content: [{ type: "image" }] }]).error, "Unsupported content block.");
assert.equal(sanitizeAgentMessages([{ role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "x" }] }]).messages.length, 1);
let sent;
const out = [];
const respond = (data, status) => { out.push({ data, status }); return { data, status }; };
await handleAgent({ model: "claude-opus-5-5", messages: [{ role: "user", content: "hi" }] }, { ANTHROPIC_API_KEY: "sk-test" }, respond, async (url, init) => {
  sent = { url, init, body: JSON.parse(init.body) };
  return { ok: true, status: 200, json: async () => ({ content: [{ type: "text", text: "yo" }], stop_reason: "end_turn", model: "claude-opus-5-5" }) };
});
assert.equal(sent.url, "https://api.anthropic.com/v1/messages");
assert.equal(sent.init.headers["x-api-key"], "sk-test");
assert.equal(sent.body.model, "claude-opus-5-5");
assert.equal(sent.body.tools.length, AGENT_TOOLS.length);
assert.equal(out[0].status, 200);
await handleAgent({ model: "gpt-evil", messages: [{ role: "user", content: "hi" }] }, { ANTHROPIC_API_KEY: "k" }, respond, async (url, init) => {
  sent = { body: JSON.parse(init.body) };
  return { ok: false, status: 429, json: async () => ({ error: { message: "slow down" } }) };
});
assert.equal(sent.body.model, "claude-sonnet-5-5"); // unknown model falls back
assert.equal(out[1].status, 429);
await handleAgent({ messages: [{ role: "user", content: "hi" }] }, {}, respond);
assert.equal(out[2].status, 500);
console.log("agent ok");

// ---- Gemini route ----
const { handleGemini, toGeminiContents, fromGeminiParts, GEMINI_TOOLS } = await import("../worker/src/gemini.js");
assert.equal(GEMINI_TOOLS[0].functionDeclarations.length, AGENT_TOOLS.length);
const contents = toGeminiContents([
  { role: "user", content: "hi" },
  { role: "assistant", content: [{ type: "tool_use", id: "g1", name: "simulate_purchase", input: { amount: 5 }, sig: "SIG" }] },
  { role: "user", content: [{ type: "tool_result", tool_use_id: "g1", content: '{"verdict":"affordable"}' }] },
]);
assert.equal(contents[1].role, "model");
assert.equal(contents[1].parts[0].thoughtSignature, "SIG");
assert.equal(contents[2].parts[0].functionResponse.name, "simulate_purchase");
assert.equal(contents[2].parts[0].functionResponse.response.result.verdict, "affordable");
const blocks = fromGeminiParts([{ text: "hidden", thought: true }, { functionCall: { name: "analyze_spending", args: {} }, thoughtSignature: "S2" }]);
assert.equal(blocks.length, 1);
assert.equal(blocks[0].sig, "S2");
const gout = [];
const grespond = (d, s) => { gout.push({ d, s }); };
let gsent;
await handleGemini({ model: "gemini-3.8-flash", messages: [{ role: "user", content: "hi" }] }, { GEMINI_API_KEY: "g-key" }, grespond, async (url, init) => {
  gsent = { url, init, body: JSON.parse(init.body) };
  return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ functionCall: { name: "get_cash_timeline", args: {} } }] } }] }) };
});
assert.equal(gsent.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent");
assert.equal(gsent.init.headers["x-goog-api-key"], "g-key");
assert.equal(gout[0].d.stop_reason, "tool_use");
await handleGemini({ model: "bad model!", messages: [{ role: "user", content: "x" }] }, { GEMINI_API_KEY: "k" }, grespond, async (url) => {
  assert.match(url, /gemini-3\.8-flash:generateContent/);
  return { ok: false, status: 404, json: async () => ({}) };
});
assert.equal(gout[1].s, 400);
await handleGemini({ messages: [{ role: "user", content: "x" }] }, {}, grespond);
assert.equal(gout[2].s, 500);
// Anthropic route must drop the Gemini-only signature field.
const claudeClean = sanitizeAgentMessages([{ role: "user", content: "a" }, { role: "assistant", content: [{ type: "tool_use", id: "x", name: "analyze_spending", input: {}, sig: "S" }] }]);
assert.equal("sig" in claudeClean.messages[1].content[0], false);
assert.equal(sanitizeAiSettings({ provider: "gemini", geminiModel: "bad name" }).geminiModel, "gemini-3.8-flash");
// Client loop picks the /gemini endpoint and the Gemini model.
let gurl; let gmodel;
await runAgent({
  settings: { provider: "gemini", workerUrl: "https://x.workers.dev", geminiModel: "gemini-4-carbon" },
  question: "hi", profile, calc, timeline, insights, today,
  fetchImpl: async (url, o) => { gurl = url; gmodel = JSON.parse(o.body).model; return { ok: true, status: 200, text: async () => JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: "ok" }] }) }; },
});
assert.equal(gurl, "https://x.workers.dev/gemini");
assert.equal(gmodel, "gemini-4-carbon");
console.log("gemini ok");

// ---- Gemini fallback ladder, test route, model discovery ----
const { handleGeminiTest, handleGeminiModels } = await import("../worker/src/gemini.js");
const lad = [];
const lrespond = (d, s) => lad.push({ d, s });
const modes = [];
await handleGemini({ model: "m1", messages: [{ role: "user", content: "hi" }] }, { GEMINI_API_KEY: "k" }, lrespond, async (url, init) => {
  const b = JSON.parse(init.body);
  modes.push(b.tools ? (b.tools[0].functionDeclarations[0].parametersJsonSchema ? "json" : "openapi") : "none");
  if (modes.length < 3) return { ok: false, status: 400, json: async () => ({ error: { message: "Invalid JSON payload received. Unknown name parametersJsonSchema" } }) };
  return { ok: true, status: 200, json: async () => ({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "plain answer" }] } }] }) };
});
assert.deepEqual(modes, ["json", "openapi", "none"]);
assert.equal(lad[0].s, 200);
assert.equal(lad[0].d.degraded, true);
// Empty first answer retries on the next rung and then succeeds.
let calls2 = 0;
await handleGemini({ messages: [{ role: "user", content: "hi" }] }, { GEMINI_API_KEY: "k" }, lrespond, async () => {
  calls2 += 1;
  return { ok: true, status: 200, json: async () => (calls2 === 1
    ? { candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: "", thought: true }] } }] }
    : { candidates: [{ content: { parts: [{ text: "second try" }] } }] }) };
});
assert.equal(lad[1].d.content[0].text, "second try");
// A bad key must not walk the ladder.
let calls3 = 0;
await handleGemini({ messages: [{ role: "user", content: "hi" }] }, { GEMINI_API_KEY: "k" }, lrespond, async () => {
  calls3 += 1; return { ok: false, status: 400, json: async () => ({ error: { message: "API key not valid" } }) };
});
assert.equal(calls3, 1);
assert.equal(lad[2].s, 502);
// Test route reports reply and tool mode.
let tcalls = 0;
await handleGeminiTest({ model: "m1" }, { GEMINI_API_KEY: "k" }, lrespond, async (url, init) => {
  tcalls += 1; const b = JSON.parse(init.body);
  return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: b.tools ? [{ functionCall: { name: "get_cash_timeline", args: {} } }] : [{ text: "ready" }] } }] }) };
});
assert.equal(lad[3].d.ok, true);
assert.equal(lad[3].d.toolsWork, true);
await handleGeminiTest({}, { GEMINI_API_KEY: "k" }, lrespond, async () => ({ ok: false, status: 403, json: async () => ({ error: { message: "denied" } }) }));
assert.equal(lad[4].d.ok, false);
assert.match(lad[4].d.error, /denied/);
// Model list filters non-chat models and ranks flash first.
await handleGeminiModels({ GEMINI_API_KEY: "k" }, lrespond, async () => ({ ok: true, status: 200, json: async () => ({ models: [
  { name: "models/gemini-3.8-flash-tts", supportedGenerationMethods: ["generateContent"] },
  { name: "models/gemini-pro-latest", displayName: "Pro", supportedGenerationMethods: ["generateContent"] },
  { name: "models/gemini-3.8-flash", displayName: "Flash", thinking: true, supportedGenerationMethods: ["generateContent"] },
  { name: "models/text-embedding", supportedGenerationMethods: ["embedContent"] },
] }) }));
assert.deepEqual(lad[5].d.models.map((m) => m.id), ["gemini-3.8-flash", "gemini-pro-latest"]);
console.log("gemini ladder ok");
