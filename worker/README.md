# Free AI advisor Worker (GPT-OSS 120B)

This Worker runs **GPT-OSS 120B** on Cloudflare Workers AI:

```text
@cf/openai/gpt-oss-120b
```

Why this model: it is the strongest reasoning model available on the
**Workers Free** plan. Newer frontier models on Workers AI, such as
DeepSeek V4.1 Flash, GLM-5.3, and Inkling 2 Small, require Workers Paid
or prepaid credits, so they are not used here.

Cloudflare Workers AI includes **10,000 Neurons per day free**. A normal
advisor question with this model is roughly 80-120 Neurons, so the free
allowance is roughly **80-120 answers per day**. It resets at 00:00 UTC.
No API key and no card are needed.

The app sends an anonymized snapshot only when you ask a question. People
become `Person 1`, `Person 2`; loans become `Loan 1`. Spend notes are not
sent. This Worker does not store the snapshot.

## How AI auto-update works

The AI never changes your numbers by itself.

1. You ask or tell the AI something, for example:
   - `Suggest plan updates`
   - `I spent Rs. 2,000 on food`
   - `Set eating out budget to Rs. 6,000`
   - `After salary, move Rs. 5,500 to emergency fund`
   - `Set Bikash planned repayment to Rs. 30,000`
2. The AI replies and shows a **Proposed update** card listing exactly
   what will change.
3. Tap **Apply update** if you agree, or **Dismiss** if you do not.
4. Normal updates apply immediately after approval.
5. Updates marked **After salary** are queued. They auto-apply when you
   mark **Salary** as done on the Timeline tab. You can cancel the queue
   from the Advisor tab before salary day.

Pure questions such as `Can I afford 10k?` do not propose changes.

## If your Worker is already deployed from GitHub

You do not need to create a new Worker.

1. Push/merge this updated code to `main`.
2. Cloudflare redeploys the Worker automatically if it is connected to
   the GitHub repository. Check **Workers & Pages > finance-manager >
   Deployments** and wait for the newest deployment to succeed.
3. Open the app: **Advisor > AI settings > Free AI**.
4. Keep your existing `*.workers.dev` URL and passcode.
5. Tap **Test connection**. It should say the Worker is connected.
6. Ask `Suggest plan updates`. You should see a **Proposed update** card
   with **Apply update** and **Dismiss** buttons.

Keep the Worker name as `finance-manager` in `worker/wrangler.toml` so
the existing Worker URL does not change.

## New setup: create Worker from GitHub repo

Use the same repository as the Finance Manager app. The Worker lives in
the `worker/` folder, so Cloudflare must use that folder as root.

1. In GitHub, edit `worker/wrangler.toml` and set:
   `ALLOWED_ORIGINS = "https://YOUR_USERNAME.github.io"`
   Use only the origin. Do not add `/finance-manager/`.
2. Go to Cloudflare **Workers & Pages > Create application > GitHub**.
3. Authorize GitHub and select the Finance Manager repository.
4. Use these settings:
   - Worker/project name: `finance-manager`
   - Production branch: `main`
   - Root directory: `worker`
   - Build command: leave blank
   - Deploy command: `npx wrangler deploy`
5. Select **Save and Deploy**.
6. Open the Worker **Settings > Variables and Secrets** and add
   `ADVISOR_PASSCODE` as a **Secret** with a long random value.
   Do not put the passcode in GitHub.
7. Copy the `*.workers.dev` URL into Finance Manager:
   **Advisor > AI settings > Free AI**, paste URL + passcode, then tap
   **Test connection**.

The Workers AI binding named `AI` is already declared in
`worker/wrangler.toml`, so you do not add it manually when deploying
from GitHub. Future pushes to `main` redeploy automatically.

If your repository contains a nested `finance-manager/` folder instead
of `index.html` at the repository root, set Root directory to
`finance-manager/worker`.

## Manual setup: paste code in Cloudflare dashboard

1. Create a free account at <https://dash.cloudflare.com>.
2. Go to **Workers & Pages > Create > Worker**.
3. Name it `finance-manager` and deploy the starter Worker.
4. Open the Worker, choose **Edit code**, replace everything with
   `worker/src/index.js`, then **Deploy**.
5. Go to Worker **Settings > Bindings > Add binding > Workers AI**.
   Set the variable name exactly to `AI`.
6. Go to **Settings > Variables and Secrets** and add:
   - `ALLOWED_ORIGINS` = `https://YOUR_USERNAME.github.io`
     - Only the origin, no repository path.
     - For local testing, comma-separated values work, for example
       `https://YOUR_USERNAME.github.io,http://localhost:8080`.
   - `ADVISOR_PASSCODE` as a **Secret**, with a long random value.
7. Copy the Worker URL, for example
   `https://finance-manager.YOUR_SUBDOMAIN.workers.dev`.
8. In Finance Manager open **Advisor > AI settings > Free AI**, paste
   the Worker URL and same passcode, then tap **Test connection**.

## CLI setup

```bash
cd worker
# First edit ALLOWED_ORIGINS in wrangler.toml
npx wrangler login
npx wrangler secret put ADVISOR_PASSCODE
npx wrangler deploy
```

## Why the passcode?

Your GitHub Pages site is public, and the Worker URL is visible to anyone
who inspects network traffic. The origin check stops other websites from
calling it in a browser, and the passcode stops direct scripts from using
your free daily allowance. The passcode is entered in the app and stored
only in that browser; it is not committed to GitHub.

## Troubleshooting

- **No Proposed update card**: the old Worker code is probably still
  deployed. Push to `main`, wait for the Cloudflare deployment, then ask
  again with `Suggest plan updates`.
- **Origin not allowed**: `ALLOWED_ORIGINS` must exactly match the site
  origin, for example `https://pranav.github.io`, not the full repo URL.
- **Wrong passcode**: the app passcode and Cloudflare secret must match.
- **AI binding missing**: add Workers AI binding with variable name `AI`.
- **Free allowance reached**: wait for 00:00 UTC reset, or switch Advisor
  back to Local. The app automatically falls back to the local answer.
- **Old app UI**: close and reopen the installed app, or refresh the page.
  The service worker cache version was bumped for this update.


## Claude agent (optional, paid)

The `/agent` route proxies the Anthropic Messages API with tool use. Tools run
in the app on your data, so the Worker never stores finance data.

1. Create an API key in the Anthropic Console and set a monthly spend limit.
2. In Cloudflare: Worker > Settings > Variables and Secrets > add secret
   `ANTHROPIC_API_KEY`. Keep `ADVISOR_PASSCODE` set so strangers cannot spend
   your credit.
3. Redeploy, then in the app: Advisor > AI settings > **Claude** > Test connection.

Allowed models (edit `AGENT_MODELS` in `worker/src/agent.js`):
`claude-sonnet-5-5`, `claude-opus-5-5`, `claude-fable-5-2`. If one is not
enabled for your account, choose another in the app.


## Gemini agent (optional)

Same tools and approval flow as Claude, through `POST /gemini`.

1. Create a key in Google AI Studio.
2. In Cloudflare: Worker > Settings > Variables and Secrets > add secret
   `GEMINI_API_KEY`. Keep `ADVISOR_PASSCODE` set.
3. Redeploy, then in the app: Advisor > AI settings > **Gemini** > type the model
   name > Test connection.

Gemini model names change often. If the app says "model not found", copy the
exact current name from AI Studio into the model box.


### Gemini troubleshooting

- **Test connection** now runs a real generation and checks tool mode.
- **Load my models** lists the chat models your key can use. Tap one to select it.
- If a model rejects tool mode, the Worker retries with a simpler tool format and
  finally with no tools, and the app tells you when it answered without tools.
- Optional **Deep model** is used automatically for planning questions.
