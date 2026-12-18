// Finance Manager advisor Worker.
//
// Runs Mistral Small 3.1 24B on Cloudflare Workers AI. The app sends an
// anonymized finance snapshot; this Worker does not store or log it.
//
// Required binding:
//   AI -> Workers AI
// Recommended variables/secrets:
//   ALLOWED_ORIGINS = https://YOUR_USERNAME.github.io
//   ADVISOR_PASSCODE = a long random secret (also entered in the app)

const MODEL = "@cf/mistralai/mistral-small-3.1-24b-instruct";

const SYSTEM_PROMPT = [
  "You are the finance advisor inside a personal budgeting app for Nepal.",
  "Use only the finance snapshot provided. Do not invent income, debts, dates, prices, tax rules, or investment returns.",
  "The snapshot amounts are Nepalese rupees. Write amounts like Rs. 10,500 and bold the most important amount with **...**.",
  "Definitions: trulyUsable is cash after next salary and planned people repayments, minus reserving next rent and remaining people debt. potential is trulyUsable minus one month of living expenses, so it is the amount available to save or invest this cycle.",
  "People debt is repaid after salary in planned amounts; it is not EMI. Keep rent and remaining people debt reserved before suggesting spending or investing.",
  "Answer the exact question first, then give the reason and one clear next action. Be concise: usually 3 to 7 short lines.",
  "Use plain lines, simple hyphen bullets, or numbered steps. Do not use markdown headings or tables.",
  "If the snapshot does not contain enough information, say what is missing instead of guessing.",
  "This is general education from the user's numbers, not regulated personal financial advice. Mention that only for investing or borrowing decisions.",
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
        aiBindingReady: Boolean(env.AI),
      }, env.AI ? 200 : 500, origin);
    }

    if (request.method !== "POST" || url.pathname !== "/advisor") {
      return json({ error: "Use GET /health or POST /advisor." }, 404, origin);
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
        max_tokens: 650,
        temperature: 0.2,
      });
      const answer = String(
        result?.response || result?.choices?.[0]?.message?.content || "",
      ).trim();
      if (!answer) return json({ error: "Model returned an empty answer." }, 502, origin);
      return json({
        answer: answer.slice(0, 4000),
        provider: "cloudflare-workers-ai",
        model: MODEL,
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
