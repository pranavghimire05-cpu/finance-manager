# Finance Manager Pro

A private, offline-first finance app that plans cash around the dates that
actually matter: **salary day, rent day, and repayments to people you
borrowed from**.

Most budget apps only think monthly. This one thinks in a timeline:

```text
Cash now Rs. 40,000
  - Rent on 20th            -> Rs. 25,000
  + Salary on 5th           -> Rs. 1,15,000
  - Repay people            -> Rs. 65,000
  - Reserve next rent       -> Rs. 50,000
  - Reserve remaining debt  -> Rs. 40,000 truly usable
  - Living expenses         -> Rs. 10,500 to save / invest
```

## What is new in 2.0

- **Insights tab**: net worth history with a trendline and a 3/6/12 month
  forecast (80% range), spending trend and forecast with category changes,
  60 day cash outlook, debt glidepath, and plain-language observations.
  Forecasts blend your real history with your plan, and say which.
- **History**: a daily snapshot is saved automatically. Import past spending
  with **Settings > Import past spending (CSV)** (`date, amount, category, note`).
  "Preview with demo data" shows a full year of generated history.
- **Claude agent** (Advisor > AI settings > Claude): plans, then calls tools
  that run **inside the app on your data** (forecasts, what-if scenarios,
  purchase test, debt payoff, Monte Carlo investing). It can only *propose*
  changes; nothing updates until you tap **Apply update**. Model picker:
  Auto (Sonnet 5.5, or Fable 5.2 for planning questions), Sonnet 5.5,
  Opus 5.5, Fable 5.2. Setup: `worker/README.md`.
- **Invest**: 600-path Monte Carlo range of outcomes.
- **Live backgrounds** (Aurora, Constellation, Horizon, Off) and four color
  themes. Pauses when hidden; static with reduced motion or data saver.
- **Responsive layout**: floating glass tab bar on phones, sidebar on desktop.

## Features

- **Plan**: cash now, lowest point before salary, balance after salary and
  repayments, truly usable money, health score, emergency fund progress,
  and a direct action plan in the right order.
- **Timeline**: dated events for two salary cycles with running balance.
  Mark rent, salary, or a repayment as done and cash updates. Optional
  weekly living-expense estimate.
- **Advisor**: chat that answers from your live numbers. Ask
  "Can I afford 10k?", "How much will I have next month?",
  "When should I clear [name]?", or "What should I do on salary day?"
  Three modes: **Local** (offline, default), **Free AI** (GPT-OSS 120B
  on Cloudflare Workers AI through your own Worker), and **Mistral key**
  (direct Mistral API, paid). In AI modes the advisor can propose number
  updates; nothing changes until you tap **Apply update**. After-salary
  updates auto-apply when you mark Salary done. If AI fails, the local
  advisor answers automatically.
- **Invest**: save/invest split by risk profile, emergency fund priority,
  SIP projection, and EMI loans in avalanche order (highest interest first).
- **Quick spend**: log daily spending and cash in hand stays real.
- **PWA**: installable on iPhone and Android home screens, works offline
  after first load, dark iOS-style UI, safe-area aware.
- **Private by design**: no account and no tracking. Finance data is stored
  only in your browser (`localStorage`). In AI modes, an anonymized snapshot
  is sent only when you ask: people become `Person 1`, loans become
  `Loan 1`, and spend notes are never sent. API keys/passcodes stay in this
  browser and are excluded from backups.

## Screenshots

| Plan | Timeline | Advisor |
| --- | --- | --- |
| ![Plan](docs/screenshot-plan.jpg) | ![Timeline](docs/screenshot-timeline.jpg) | ![Advisor](docs/screenshot-advisor.jpg) |

Sample data shown. In Local mode your real data never leaves your device.
In AI modes only the anonymized snapshot described above is sent.


## Free AI advisor setup (GPT-OSS 120B)

The free path uses **GPT-OSS 120B** (`@cf/openai/gpt-oss-120b`) on
Cloudflare Workers AI. It is the strongest reasoning model available on
the Workers Free plan; newer frontier models there require Workers Paid
or prepaid credits. No card and no API key are needed.

If your Worker is already deployed from GitHub, just push this code to
`main`, wait for Cloudflare to redeploy, then open
**Advisor > AI settings > Free AI** and tap **Test connection**.

New setup:

1. Edit `worker/wrangler.toml`: set `ALLOWED_ORIGINS` to your GitHub Pages
   origin, for example `https://YOUR_USERNAME.github.io` (no repo path).
2. In Cloudflare go to **Workers & Pages > Create application > GitHub**
   and select this repository.
3. Set Root directory to `worker`, leave Build command blank, and set
   Deploy command to `npx wrangler deploy`. The Workers AI binding named
   `AI` is already in `worker/wrangler.toml`.
4. After deploy, add `ADVISOR_PASSCODE` as a Cloudflare secret. Do not put
   it in GitHub.
5. In the app open **Advisor > AI settings > Free AI**, paste the
   `*.workers.dev` URL and passcode, then **Test connection**.

Cloudflare Workers AI includes 10,000 Neurons/day free, roughly 80-120
advisor answers/day with this model.

### AI proposed updates

Ask `Suggest plan updates`, or tell it `I spent Rs. 2,000 on food`.
The AI shows a **Proposed update** card. Tap **Apply update** to change
the numbers, or **Dismiss** to change nothing. Updates marked
**After salary** auto-apply when you mark Salary done on Timeline.
Full steps and examples are in [`worker/README.md`](worker/README.md).

### Direct Mistral API key mode

Open **Advisor > AI settings > Mistral key** and paste a key from Mistral
Studio. Default model: `mistral-small-latest`. This is convenient but not
free. Never put the key in code, GitHub, or a backup file; the app stores
it only in the current browser. Use an expiring key and clear it from AI
settings when you stop using it.

## Make it live on GitHub Pages

### Option A: upload in the browser (simplest)

1. Create a new repository on GitHub, for example `finance-manager`.
   Public is fine: the code contains only fictional sample data.
2. Unzip the project and upload **the contents** of the folder
   (so `index.html` is at the repository root, not inside a subfolder).
3. In the repository go to **Settings > Pages**.
4. Under **Build and deployment**, choose **Deploy from a branch**,
   branch `main`, folder `/ (root)`, then **Save**.
5. Wait about a minute. Your site is live at
   `https://YOUR_USERNAME.github.io/finance-manager/`

### Option B: git commands

```bash
cd finance-manager
git init
git add .
git commit -m "Finance Manager PWA"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/finance-manager.git
git push -u origin main
```

Then do step 3 to 5 above. A manual GitHub Actions workflow is also
included in `.github/workflows/pages.yml` if you prefer
**Settings > Pages > Source: GitHub Actions**.

## Use it on iPhone

1. Open your GitHub Pages link in **Safari**.
2. Tap **Share > Add to Home Screen**.
3. Open it from the home screen icon. It runs full screen and offline.

Then either enter your numbers in **Edit**, or import your private backup
file with **Edit > Import backup**.

> **Privacy warning:** never commit or upload your personal backup JSON
> (`finance-manager-my-data.json` / `finance-manager-backup.json`) to a
> public repository. The included `.gitignore` blocks those filenames.
> Your imported data stays in your phone/browser only.

## Run locally

No build step and no dependencies. Any static server works:

```bash
python3 -m http.server 8080
# open http://localhost:8080
```

Opening `index.html` as a file will not work because the app uses
JavaScript modules, so use a local server or GitHub Pages.

## Test

```bash
npm test
# finance + AI advisor + Worker tests
```

Tests cover the timeline math (rent before salary, repayments, reserves),
amount parsing (`10k`, `1.5 lakh`), local advisor answers, EMI simulation,
AI snapshot anonymization, proposed-update validation/apply/queue logic,
Worker URL handling, Cloudflare/Mistral request shapes, and Mistral
HTTP 402 handling.

## Project structure

```text
index.html               App shell, meta tags, CSP
css/styles.css           Dark iOS-style UI, safe areas, reduced motion
js/finance.js            Pure finance logic: timeline, score, EMI, parsing
js/advisor.js            Local chat advisor engine using live numbers
js/ai-advisor.js         AI client, anonymization, proposed updates
js/agent.js              Claude agent: local tools + tool-use loop
js/forecast.js           Regression, Holt, net worth forecast, Monte Carlo
js/history.js            Snapshots, monthly spend, anomalies, CSV, demo data
js/insights.js           Insights engine used by UI, briefing and AI
js/charts.js             Dependency-free SVG charts
js/views-insights.js     Insights tab view
js/background.js         Live canvas backgrounds
js/app.js                UI rendering, storage, import/export, actions
worker/src/index.js      Cloudflare Worker running GPT-OSS 120B
worker/README.md         Free AI setup, passcode, troubleshooting
manifest.webmanifest     PWA install metadata
sw.js                    Service worker: offline cache, fast updates
icons/                   App icons (192, 512, maskable, Apple touch)
tests/                   Node tests for finance and AI advisor logic
.github/workflows/       Optional manual GitHub Pages deployment
```

## Customize

- Sample/demo numbers: `SAMPLE_PROFILE` in `js/finance.js`.
- Colors: CSS variables at the top of `css/styles.css`.
- App name and icons: `manifest.webmanifest` and `icons/`.
- After changing cached files, bump `CACHE` version in `sw.js`
  so installed apps refresh cleanly.

## Notes

- Amounts use Nepali/Indian digit grouping (`Rs. 1,15,000`).
- Investing projections are estimates, not guarantees.
- Advisor answers are general education from your numbers,
  not personal financial advice.

## License

MIT. See `LICENSE`.
