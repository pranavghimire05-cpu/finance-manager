// Gemini agent routes. Secret: GEMINI_API_KEY.
//   POST /gemini          agent turn (same tools and approval flow as Claude)
//   POST /gemini-test     real generation + tool-mode check, with diagnosis
//   GET  /gemini-models   chat-capable models your key can use
//
// Gemini is picky across model generations, so /gemini walks a fallback
// ladder instead of failing: JSON-schema tools -> OpenAPI-schema tools ->
// no tools (plain answer). The response says if it had to degrade.

import { AGENT_SYSTEM, AGENT_TOOLS, sanitizeAgentMessages } from "./agent.js";

export const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";
export const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";
const MODEL_RX = /^[a-z0-9][a-z0-9._-]{1,60}$/i;
const NOT_CHAT = /tts|image|banana|lyria|transcribe|robotics|computer-use|embedding|aqa|veo|imagen|antigravity|omni/i;

/* ---------- tools in both schema dialects ---------- */

export const GEMINI_TOOLS = [{
  functionDeclarations: AGENT_TOOLS.map((t) => ({
    name: t.name, description: t.description, parametersJsonSchema: t.input_schema,
  })),
}];

function toOpenApi(schema) {
  if (!schema || typeof schema !== "object") return schema;
  const out = {};
  if (schema.type) out.type = String(schema.type).toUpperCase();
  for (const key of ["description", "enum", "required", "minimum", "maximum", "maxItems"]) {
    if (schema[key] !== undefined) out[key] = schema[key];
  }
  if (schema.properties) {
    out.properties = Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, toOpenApi(v)]));
  }
  if (schema.items) out.items = toOpenApi(schema.items);
  return out;
}
export const GEMINI_TOOLS_OPENAPI = [{
  functionDeclarations: AGENT_TOOLS.map((t) => {
    const params = toOpenApi(t.input_schema);
    const decl = { name: t.name, description: t.description };
    if (params.properties && Object.keys(params.properties).length) decl.parameters = params;
    return decl;
  }),
}];

/* ---------- message translation ---------- */

/** Internal (Anthropic-style) messages -> Gemini contents. flatten=true turns tool traffic into plain text. */
export function toGeminiContents(messages, { flatten = false } = {}) {
  const names = new Map();
  const out = [];
  for (const m of messages) {
    const blocks = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content;
    const parts = [];
    for (const b of blocks) {
      if (b.type === "text") parts.push({ text: b.text });
      else if (b.type === "tool_use") {
        names.set(b.id, b.name);
        if (flatten) parts.push({ text: `[tool call: ${b.name} ${JSON.stringify(b.input || {}).slice(0, 400)}]` });
        else parts.push({ functionCall: { name: b.name, args: b.input || {} }, ...(b.sig ? { thoughtSignature: b.sig } : {}) });
      } else if (b.type === "tool_result") {
        if (flatten) {
          parts.push({ text: `[tool result: ${names.get(b.tool_use_id) || "tool"}] ${String(b.content).slice(0, 3000)}` });
        } else {
          let result;
          try { result = JSON.parse(b.content); } catch { result = { text: b.content }; }
          parts.push({ functionResponse: { name: names.get(b.tool_use_id) || "tool", response: b.is_error ? { error: result } : { result } } });
        }
      }
    }
    if (!parts.length) continue;
    const role = m.role === "assistant" ? "model" : "user";
    const last = out[out.length - 1];
    if (flatten && last && last.role === role) last.parts.push(...parts); else out.push({ role, parts });
  }
  return out;
}

/** Gemini response parts -> internal blocks. Thought parts are dropped. */
export function fromGeminiParts(parts) {
  const blocks = [];
  let n = 0;
  for (const p of parts || []) {
    if (p.thought) continue;
    if (typeof p.text === "string" && p.text.trim()) blocks.push({ type: "text", text: p.text });
    else if (p.functionCall) {
      n += 1;
      blocks.push({
        type: "tool_use", id: `g${n}-${Math.random().toString(36).slice(2, 8)}`,
        name: p.functionCall.name, input: p.functionCall.args || {},
        ...(p.thoughtSignature ? { sig: String(p.thoughtSignature).slice(0, 8000) } : {}),
      });
    }
  }
  return blocks;
}

/* ---------- plumbing ---------- */

function friendly(status, data) {
  const detail = String(data?.error?.message || "").slice(0, 220);
  if (status === 400 && /api key/i.test(detail)) return { code: 502, error: `Gemini rejected the API key. Check the GEMINI_API_KEY secret and redeploy. Google says: ${detail}` };
  if (status === 401 || status === 403) return { code: 502, error: `Gemini rejected the API key or this model is not allowed for it. Google says: ${detail || "no detail"}` };
  if (status === 404) return { code: 400, error: `Gemini model not found for your key. Use "Load my models" in the app to pick a valid one. ${detail}`.trim() };
  if (status === 429) return { code: 429, error: `Gemini rate limit or free quota reached. Wait a minute and try again. ${detail}`.trim() };
  if (status >= 500) return { code: 503, error: "Gemini is overloaded right now. Try again shortly." };
  return { code: 502, error: `Gemini request failed (${status}). ${detail}`.trim() };
}

async function generate(model, body, env, fetchImpl) {
  let res;
  try {
    res = await fetchImpl(`${GEMINI_BASE}/models/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify(body),
    });
  } catch {
    return { network: true };
  }
  let data = {};
  try { data = await res.json(); } catch { /* non-JSON body */ }
  return { res, data };
}

function readCandidate(data) {
  const cand = data?.candidates?.[0];
  return {
    blocks: fromGeminiParts(cand?.content?.parts),
    finish: cand?.finishReason || "",
    blocked: data?.promptFeedback?.blockReason || "",
  };
}
const modelOf = (raw) => (MODEL_RX.test(String(raw || "")) ? String(raw) : DEFAULT_GEMINI_MODEL);
const maxTokens = (env) => Math.min(16000, Math.max(2000, Number(env.AGENT_MAX_TOKENS) || 8192));

/* ---------- routes ---------- */

export async function handleGemini(body, env, respond, fetchImpl = globalThis.fetch) {
  if (!env.GEMINI_API_KEY) return respond({ error: "Gemini is not set up. Add the GEMINI_API_KEY secret in Cloudflare." }, 500);
  const parsed = sanitizeAgentMessages(body?.messages, { allowSig: true });
  if (parsed.error) return respond({ error: parsed.error }, 400);
  const model = modelOf(body?.model);

  const ladder = [
    { mode: "tools-json", tools: GEMINI_TOOLS, flatten: false },
    { mode: "tools-openapi", tools: GEMINI_TOOLS_OPENAPI, flatten: false },
    { mode: "no-tools", tools: null, flatten: true },
  ];
  let lastFailure = null;
  for (let i = 0; i < ladder.length; i += 1) {
    const step = ladder[i];
    const system = step.tools ? AGENT_SYSTEM
      : `${AGENT_SYSTEM}\n\nTools are unavailable for this reply. Answer directly from the snapshot and any tool results already in the conversation. Do not claim to have run tools you did not run, and do not propose updates.`;
    const result = await generate(model, {
      systemInstruction: { parts: [{ text: system }] },
      contents: toGeminiContents(parsed.messages, { flatten: step.flatten }),
      ...(step.tools ? { tools: step.tools } : {}),
      generationConfig: { maxOutputTokens: maxTokens(env) },
    }, env, fetchImpl);

    if (result.network) { lastFailure = { code: 502, error: "Could not reach Gemini from the Worker. Try again." }; break; }
    const { res, data } = result;
    if (!res.ok) {
      lastFailure = friendly(res.status, data);
      // 400 usually means this model dislikes our tool schema: try the next rung.
      if (res.status === 400 && i < ladder.length - 1 && !/api key/i.test(String(data?.error?.message))) continue;
      break;
    }
    const { blocks, finish, blocked } = readCandidate(data);
    if (!blocks.length) {
      lastFailure = { code: 502, error: `Gemini returned no answer (${blocked || finish || "empty"}). ${blocked ? "The request was blocked by Gemini safety filters." : "Try rephrasing."}` };
      if (i < ladder.length - 1 && !blocked) continue;
      break;
    }
    const hasCalls = blocks.some((b) => b.type === "tool_use");
    return respond({
      content: blocks, stop_reason: hasCalls ? "tool_use" : "end_turn",
      model, modelLabel: model, mode: step.mode, degraded: step.mode === "no-tools",
      truncated: finish === "MAX_TOKENS", usage: data.usageMetadata || null,
    }, 200);
  }
  return respond({ error: lastFailure?.error || "Gemini request failed." }, lastFailure?.code || 502);
}

/** Real end-to-end check: can we generate, and does tool mode work? */
export async function handleGeminiTest(body, env, respond, fetchImpl = globalThis.fetch) {
  if (!env.GEMINI_API_KEY) return respond({ ok: false, error: "No GEMINI_API_KEY secret on this Worker." }, 200);
  const model = modelOf(body?.model);
  const base = { generationConfig: { maxOutputTokens: 512 } };
  const plain = await generate(model, { ...base, contents: [{ role: "user", parts: [{ text: "Reply with exactly one word: ready" }] }] }, env, fetchImpl);
  if (plain.network) return respond({ ok: false, model, error: "Worker could not reach Gemini." }, 200);
  if (!plain.res.ok) return respond({ ok: false, model, error: friendly(plain.res.status, plain.data).error, status: plain.res.status }, 200);
  const { blocks } = readCandidate(plain.data);
  const reply = blocks.filter((b) => b.type === "text").map((b) => b.text).join(" ").trim().slice(0, 80);
  if (!reply) return respond({ ok: false, model, error: "Gemini answered but returned no text for this model. Try a different model (a flash model is a good choice)." }, 200);
  let toolMode = "none";
  for (const [mode, tools] of [["tools-json", GEMINI_TOOLS], ["tools-openapi", GEMINI_TOOLS_OPENAPI]]) {
    const t = await generate(model, {
      ...base, tools,
      contents: [{ role: "user", parts: [{ text: "Call the get_cash_timeline tool." }] }],
    }, env, fetchImpl);
    if (t.res?.ok && readCandidate(t.data).blocks.some((b) => b.type === "tool_use")) { toolMode = mode; break; }
  }
  return respond({ ok: true, model, reply, toolMode, toolsWork: toolMode !== "none" }, 200);
}

/** Chat-capable models for this key, flash/pro first. */
export async function handleGeminiModels(env, respond, fetchImpl = globalThis.fetch) {
  if (!env.GEMINI_API_KEY) return respond({ error: "No GEMINI_API_KEY secret on this Worker." }, 500);
  const models = [];
  let token = "";
  for (let page = 0; page < 4; page += 1) {
    let res;
    try {
      res = await fetchImpl(`${GEMINI_BASE}/models?pageSize=200${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`, {
        headers: { "x-goog-api-key": env.GEMINI_API_KEY },
      });
    } catch { return respond({ error: "Could not reach Gemini from the Worker." }, 502); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const f = friendly(res.status, data); return respond({ error: f.error }, f.code); }
    for (const m of data.models || []) {
      const id = String(m.name || "").replace(/^models\//, "");
      if (!id || NOT_CHAT.test(id) || !(m.supportedGenerationMethods || []).includes("generateContent")) continue;
      models.push({ id, name: m.displayName || id, thinking: Boolean(m.thinking) });
    }
    token = data.nextPageToken || "";
    if (!token) break;
  }
  const rank = (id) => (/flash/.test(id) && !/lite/.test(id) ? 0 : /pro/.test(id) ? 1 : /lite/.test(id) ? 2 : 3)
    + (/latest|preview/.test(id) ? 0.5 : 0);
  models.sort((a, b) => rank(a.id) - rank(b.id) || b.id.localeCompare(a.id));
  return respond({ models: models.slice(0, 40) }, 200);
}
