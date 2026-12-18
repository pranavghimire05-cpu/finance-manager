import assert from "node:assert/strict";
import worker from "../worker/src/index.js";

// Minimal fetch globals for older Node versions used in CI/sandboxes.
class TestHeaders {
  constructor(init = {}) {
    this.map = new Map(Object.entries(init).map(([k, v]) => [k.toLowerCase(), v]));
  }
  get(name) { return this.map.get(String(name).toLowerCase()) || null; }
}
class TestRequest {
  constructor(url, init = {}) {
    this.url = url;
    this.method = init.method || "GET";
    this.headers = new TestHeaders(init.headers);
    this.body = init.body;
  }
  async json() { return JSON.parse(this.body); }
}
class TestResponse {
  constructor(body, init = {}) {
    this.body = body;
    this.status = init.status || 200;
    this.headers = init.headers;
  }
  async json() { return JSON.parse(this.body); }
}
globalThis.Request = TestRequest;
globalThis.Response = TestResponse;


const env = {
  ALLOWED_ORIGINS: "https://pranavghimire05-cpu.github.io",
  ADVISOR_PASSCODE: "secret",
  AI: {
    run: async (model, input) => {
      assert.equal(model, "@cf/openai/gpt-oss-120b");
      assert.match(input.messages[0].content, /OUTPUT FORMAT/);
      assert.match(input.messages[0].content, /Apply update/);
      return {
        response: JSON.stringify({
          answer: "Move Rs. 5,000 after salary. Tap **Apply update** if you agree.",
          actions: [
            { type: "move_to_emergency", amount: 5000, timing: "after_salary" },
            { type: "delete_everything", amount: 1 },
            { type: "pay_person", personLabel: "Bikash", amount: 1000 },
          ],
        }),
      };
    },
  },
};
const origin = "https://pranavghimire05-cpu.github.io";

// Health reports the best free model and action support.
let response = await worker.fetch(
  new Request("https://finance-manager.example.workers.dev/health", {
    headers: { Origin: origin, "X-Advisor-Passcode": "secret" },
  }),
  env,
);
let data = await response.json();
assert.equal(response.status, 200);
assert.equal(data.model, "@cf/openai/gpt-oss-120b");
assert.equal(data.actions, true);

// Advisor returns validated proposed actions only.
response = await worker.fetch(
  new Request("https://finance-manager.example.workers.dev/advisor", {
    method: "POST",
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      "X-Advisor-Passcode": "secret",
    },
    body: JSON.stringify({
      question: "Suggest plan updates",
      snapshot: { cashNow: 40000 },
      history: [],
    }),
  }),
  env,
);
data = await response.json();
assert.equal(response.status, 200);
assert.equal(data.actions.length, 1);
assert.equal(data.actions[0].type, "move_to_emergency");
assert.equal(data.actions[0].timing, "after_salary");

// Wrong passcode is rejected before calling the model.
response = await worker.fetch(
  new Request("https://finance-manager.example.workers.dev/advisor", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ question: "Hi", snapshot: {} }),
  }),
  env,
);
assert.equal(response.status, 401);

console.log("All Worker tests passed.");
