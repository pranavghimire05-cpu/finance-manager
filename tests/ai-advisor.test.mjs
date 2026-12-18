import assert from "node:assert/strict";
import {
  SAMPLE_PROFILE, calcProfile, computeTimeline, sanitizeProfile,
} from "../js/finance.js";
import {
  askAiAdvisor, buildAdvisorPayload, normalizeWorkerUrl,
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
const cloudflareAnswer = await askAiAdvisor({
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
    return jsonResponse({ answer: "Clear Person 2 after the following salary." });
  },
});
assert.equal(JSON.stringify(cloudflareBody).includes("Bikash"), false);
assert.match(cloudflareAnswer, /Clear Bikash/);

// Direct Mistral mode uses Bearer key and restores names.
const mistralAnswer = await askAiAdvisor({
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
      choices: [{ message: { content: "Person 2 has Rs. 10,000 remaining." } }],
    });
  },
});
assert.match(mistralAnswer, /Bikash has/);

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
  ok: true, model: "@cf/mistralai/mistral-small-3.1-24b-instruct",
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

console.log("All AI advisor tests passed.");
