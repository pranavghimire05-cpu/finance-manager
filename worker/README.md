# Free Mistral advisor Worker

This Worker runs **Mistral Small 3.1 24B** on Cloudflare Workers AI:

```text
@cf/mistralai/mistral-small-3.1-24b-instruct
```

Cloudflare Workers AI includes **10,000 Neurons per day free**. At this
model's rates, a normal advisor question is roughly 50-75 Neurons, so the
free allowance is roughly **130-200 short answers per day**. It resets at
00:00 UTC. No Mistral API key and no card are needed for this mode.

The app sends an anonymized snapshot only when you ask a question. People
become `Person 1`, `Person 2`; loans become `Loan 1`. Spend notes are not
sent. This Worker does not store the snapshot.

## Easiest setup: Cloudflare dashboard

1. Create a free account at <https://dash.cloudflare.com>.
2. Go to **Workers & Pages > Create > Worker**.
3. Name it `finance-advisor` and deploy the starter Worker.
4. Open the Worker, choose **Edit code**, replace everything with
   `worker/src/index.js`, then **Deploy**.
5. Go to Worker **Settings > Bindings > Add binding > Workers AI**.
   Set the variable name exactly to `AI`.
6. Go to **Settings > Variables and Secrets** and add:
   - `ALLOWED_ORIGINS` = `https://YOUR_USERNAME.github.io`
     - Use only the origin. Do not add `/finance-manager/`.
     - For local testing you can use comma-separated values, for example
       `https://YOUR_USERNAME.github.io,http://localhost:8080`.
   - `ADVISOR_PASSCODE` as a **Secret**, with a long random value.
7. Copy the Worker URL, for example
   `https://finance-advisor.YOUR_SUBDOMAIN.workers.dev`.
8. In Finance Manager open **Advisor > AI settings**, choose
   **Free Mistral**, paste the Worker URL and the same passcode, then tap
   **Test connection**.

## CLI setup

```bash
cd worker
# First edit ALLOWED_ORIGINS in wrangler.toml
npx wrangler login
npx wrangler secret put ADVISOR_PASSCODE
npx wrangler deploy
```

## Why the passcode?

Your GitHub Pages site is public, and the Worker URL will be visible to
anyone who inspects network traffic. The origin check stops other websites
from calling it in a browser, and the passcode stops direct scripts from
using your free daily allowance. The passcode is entered in the app and
stored only in that browser; it is not committed to GitHub.

## Troubleshooting

- **Origin not allowed**: `ALLOWED_ORIGINS` must exactly match the site
  origin, for example `https://pranav.github.io`, not the full repo URL.
- **Wrong passcode**: the app passcode and Cloudflare secret must match.
- **AI binding missing**: add Workers AI binding with variable name `AI`.
- **Free allowance reached**: wait for 00:00 UTC reset, or switch Advisor
  back to Local. The app automatically falls back to the local answer.
