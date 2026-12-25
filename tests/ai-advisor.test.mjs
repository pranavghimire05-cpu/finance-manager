import assert from "node:assert/strict";
import {
  SAMPLE_PROFILE, calcProfile, computeTimeline, sanitizeProfile,
} from "../js/finance.js";
import {
  CLOUDFLARE_AI_MODEL, applyAiActions, askAiAdvisor, buildAdvisorPayload,
  normalizeWorkerUrl, parseAiAdvisorResponse, sanitizeAiActions,
  sanitizeAiSettings, testAiConnection,
} from "../js/ai-advisor.js";

const jsonResponse = (data, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  statusText: status === 200 ? "OK" : "Error",
  text: async () => JSON.stringify(data),
});

const today = new Date(2026, 11, 18);
const profile = sanitizeProfile(SAMPLE_PROFILE);
const calc = calcProfile(profile);
const timeline = computeTimeline(profile, today);

// Snapshot must not leak names.
const payload = buildAdvisorPayload(
  "When should I clear Bikash?", profile, calc, timeline,
  [{ role: "advisor", text: "Bikash remains Rs. 10,000." }],
);
const sent = JSON.stringify(payload.snapshot) + payload.question + JSON.stringify(payload.history);
assert.equal(sent.includes("Bikash"), false);
assert.match(payload.question, /Person 2/);
assert.equal(payload.snapshot.timeline.trulyUsableAfterReservingNextRentAndRemainingPeopleDebt, 40000);

// Worker URL normalization.
assert.equal(
  normalizeWorkerUrl("finance-advisor.example.workers.dev"),
  "https://finance-advisor.example.workers.dev/advisor",
);
assert.equal(
  normalizeWorkerUrl("https://finance-advisor.example.workers.dev/advisor", "/health"),
  "https://finance-advisor.example.workers.dev/health",
);
assert.throws(() => normalizeWorkerUrl("https://example.com"), /workers\.dev/);

// Settings sanitize.
assert.equal(sanitizeAiSettings({ provider: "bad" }).provider, "local");
assert.equal(sanitizeAiSettings({ mistralModel: "bad model!" }).mistralModel, "mistral-small-latest");

// Cloudflare mode sends anonymized payload and restores names locally.
let cloudflareBody;
const cloudflareResult = await askAiAdvisor({
  settings: {
    provider: "cloudflare",
    workerUrl: "https://finance-advisor.example.workers.dev",
    workerPasscode: "secret",
  },
  question: "When should I clear Bikash?",
  profile, calc, timeline,
  fetchImpl: async (url, options) => {
    assert.equal(url, "https://finance-advisor.example.workers.dev/advisor");
    assert.equal(options.headers["X-Advisor-Passcode"], "secret");
    cloudflareBody = JSON.parse(options.body);
    return jsonResponse({
      answer: "Clear Person 2 after the following salary.",
      model: CLOUDFLARE_AI_MODEL,
      actions: [
        { type: "set_person_planned", personLabel: "Person 2", amount: 30000, timing: "now" },
        { type: "move_to_emergency", amount: 5000, timing: "after_salary" },
        { type: "pay_person", personLabel: "Person 99", amount: 1000, timing: "now" },
      ],
    });
  },
});
assert.equal(JSON.stringify(cloudflareBody).includes("Bikash"), false);
assert.match(cloudflareResult.answer, /Clear Bikash/);
assert.match(cloudflareResult.answer, /Apply update/);
assert.equal(cloudflareResult.model, "@cf/openai/gpt-oss-120b");
assert.equal(cloudflareResult.actions.length, 2);
assert.match(cloudflareResult.actions[0].label, /Bikash/);
// Nothing changes before approval.
assert.equal(profile.peopleDebts[1].planned, 20000);
assert.equal(profile.emergencyFund, 10000);
// After approval: plan change applies now, cash move queues for salary.
const appliedProfile = sanitizeProfile(profile);
const applyResult = applyAiActions(
  appliedProfile, cloudflareResult.actions, timeline, { queueAfterSalary: true },
);
assert.equal(appliedProfile.peopleDebts[1].planned, 30000);
assert.equal(appliedProfile.emergencyFund, 10000);
assert.equal(applyResult.appliedLabels.length, 1);
assert.equal(applyResult.queuedActions.length, 1);
// When salary is marked done, queued action auto-applies.
appliedProfile.currentCash += appliedProfile.salary;
const queuedResult = applyAiActions(
  appliedProfile,
  applyResult.queuedActions.map((a) => ({ ...a, timing: "now" })),
  timeline,
  { fromQueue: true },
);
assert.equal(queuedResult.appliedLabels.length, 1);
assert.equal(appliedProfile.emergencyFund, 15000);

// Direct Mistral mode uses Bearer key and restores names.
const mistralResult = await askAiAdvisor({
  settings: { provider: "mistral", mistralApiKey: "test-key" },
  question: "When should I clear Bikash?",
  profile, calc, timeline,
  fetchImpl: async (url, options) => {
    assert.equal(url, "https://api.mistral.ai/v1/chat/completions");
    assert.equal(options.headers.Authorization, "Bearer test-key");
    const body = JSON.parse(options.body);
    assert.equal(body.model, "mistral-small-latest");
    assert.equal(JSON.stringify(body).includes("Bikash"), false);
    return jsonResponse({
      choices: [{ message: { content: JSON.stringify({
        answer: "Person 2 has Rs. 10,000 remaining after planned payment.",
        actions: [{ type: "add_spend", amount: 2000, category: "Food", note: "lunch", timing: "now" }],
      }) } }],
    });
  },
});
assert.match(mistralResult.answer, /Bikash has/);
assert.equal(mistralResult.actions[0].type, "add_spend");

// Mistral Free mode 402 becomes a clear message.
await assert.rejects(
  askAiAdvisor({
    settings: { provider: "mistral", mistralApiKey: "test-key" },
    question: "Hello", profile, calc, timeline,
    fetchImpl: async () => jsonResponse({ detail: "no API usage" }, 402),
  }),
  /Free mode has no API usage/,
);

// Health test.
const health = await testAiConnection({
  provider: "cloudflare",
  workerUrl: "https://finance-advisor.example.workers.dev",
}, async () => jsonResponse({
  ok: true, model: "@cf/openai/gpt-oss-120b",
}));
assert.match(health, /Worker connected/);

// Worker string errors are shown clearly.
await assert.rejects(
  testAiConnection({
    provider: "cloudflare",
    workerUrl: "https://finance-advisor.example.workers.dev",
  }, async () => jsonResponse({ error: "Workers AI binding missing. Add a binding named AI." }, 500)),
  /binding named AI/,
);

// JSON parsing and invalid action filtering.
assert.deepEqual(
  parseAiAdvisorResponse('```json\n{"answer":"Hi","actions":[]}\n```'),
  { answer: "Hi", actions: [] },
);
assert.equal(sanitizeAiActions([
  { type: "set_field", field: "password", value: 1 },
  { type: "move_to_emergency", amount: 999999, timing: "now" },
  { type: "set_field", field: "eatingOut", value: 1500, timing: "now" },
], profile, timeline).length, 1);

console.log("All AI advisor tests passed.");
