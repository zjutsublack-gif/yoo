# LeadHarbor — Standalone Yelp Scraper Web App

A self-contained full-stack **Yelp Scraper Pipeline** built with **Node.js, Express, TypeScript, Cheerio, Undici, and React/Vite**. All fetching, parsing, deduplication, job tracking, and CSV export run **100% server-side** with no Yelp API key required.

## Features

- **HTTP-first scraping engine (`src/scraper/yelpScraper.ts`)**
  - Paginates `https://www.yelp.com/search?find_desc={term}&find_loc={location}&start={offset}`
  - Realistic browser headers, per-job cookie jar, and optional `YELP_PROXY_URL` via Undici `ProxyAgent`
  - Extracts business data from **JSON-LD**, **embedded state JSON** (`data-hypernova-key` / `__NEXT_DATA__`), and **DOM cards**
  - Deduplicates leads by normalized `yelpUrl` or `name + address`
- **Optional Playwright fallback**
  - Controlled via `YELP_USE_PLAYWRIGHT=true|false` (default `false` for fast, low-RAM Railway deployments)
  - Automatically falls back when HTTP hits `403`, `429`, `503`, or a DataDome/Cloudflare/PerimeterX challenge; otherwise fails cleanly with `status: "blocked"` and a clear `blockedReason`
- **Politeness & reliability**
  - Concurrency `1` per job, randomized jittered delays (`2500ms–6000ms`), exponential backoff on `429`/`503` (up to 2 retries), and `AbortController` cancellation
  - Optional detail page enrichment (`enrichDetails`) under a stricter rate limit
- **Backend API (`server.ts`)**
  - `POST /api/scrape` — Validates payload with Zod, creates an async job, returns `202 { jobId, status }`
  - `GET /api/jobs` — Lists recent stored jobs
  - `GET /api/jobs/:jobId` — Returns full job state, progress, metrics, `blockedReason`, and leads
  - `POST /api/jobs/:jobId/cancel` — Cancels a running job cleanly
  - `DELETE /api/jobs/:jobId` — Removes a stored job
  - `GET /api/jobs/:jobId/export.csv` — Streams RFC-4180 CSV with spreadsheet formula neutralization
  - `POST /api/scrape/fixture` — Runs a local offline parse job using `tests/fixtures/`
  - `GET /api/parser/test` & `POST /api/parser/preview` — Verify HTML extraction against fixtures or pasted HTML
  - `GET /health` — Railway healthcheck
- **Dashboard UI (`src/`)**
  - Light/Dark dual theme, 5-KPI summary strip, blocked-IP warning banner, live search, segmented filters (`All`, `Has Phone`, `Has Website`), sort options, Copy for Sheets (TSV), Export CSV, Recent Runs history, and Parser Check tab.

## Project Structure

```
server.ts                            # Express server + Vite dev middleware / static prod server
src/
  scraper/
    types.ts                         # Shared lead, job, and diagnostic types
    yelpScraper.ts                   # HTTP-first + optional Playwright scraper & cheerio parser
    csv.ts                           # RFC-4180 CSV exporter with formula neutralization
  jobs/
    jobStore.ts                      # In-memory + JSON disk-backed job store (data/jobs.json)
  components/
    ResultsTable.tsx                 # Filterable lead results table
    HistoryView.tsx                  # Recent runs view
    ParserCheckView.tsx              # Offline fixture & custom HTML parser verifier
  lib/
    format.ts                        # Safe URL validation, time formatting, TSV copy helper
  App.tsx                            # Main dashboard workspace
scripts/
  test-parser.ts                     # Offline parser & CSV unit tests
tests/fixtures/
  yelp-search-sample.html            # Mixed JSON-LD + embedded state + DOM card fixture
  yelp-detail-sample.html            # Business detail enrichment fixture
  yelp-blocked-sample.html           # WAF / CAPTCHA challenge detection fixture
Dockerfile                           # Railway-ready multi-stage build
railway.json                         # Railway deploy & healthcheck config
```

## Local Development

1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy environment variables:
   ```bash
   cp .env.example .env
   ```
3. Run the offline parser fixture tests (no network requests):
   ```bash
   npm run test:parser
   ```
4. Start the full-stack dev server:
   ```bash
   npm run dev
   ```
   Open `http://localhost:3000`.

## Deploying to Vercel

This project includes a ready-to-deploy `vercel.json` pinned to **US East (`iad1`)** and a serverless Express entrypoint (`api/index.ts`) with **`playwright-core` + `@sparticuz/chromium` enabled automatically**.

1. Push this repository to GitHub (or run `npx vercel` locally).
2. Import the repo in **Vercel**. It will automatically use:
   - **Region**: `iad1` (US East, Washington D.C.)
   - **Build Command**: `vite build`
   - **Output Directory**: `dist`
   - **API / Health routes**: `/api/*` and `/health` routed to `api/index` (`maxDuration: 60`, `memory: 1024`, bundles `tests/fixtures/**` and `node_modules/@sparticuz/chromium/bin/**`).
3. **Playwright on Vercel**:
   - Enabled by default on Vercel via `playwright-core` + `@sparticuz/chromium` (set `YELP_USE_PLAYWRIGHT=false` if you want HTTP-only mode).
   - Add `YELP_PROXY_URL` (residential/ISP proxy URL) in **Project Settings → Environment Variables** if Yelp's DataDome WAF still challenges Vercel's US datacenter IP.
4. **Serverless behavior notes**:
   - On Vercel, `POST /api/scrape` runs inside the request lifecycle (capped at 3 pages per job to fit serverless timeouts) and returns the completed/blocked `job` directly.
   - Temporary job history is saved to `/tmp/leadharbor/jobs.json` (ephemeral across cold starts). CSV export runs directly from the loaded results in the browser so downloads always work reliably.

## Deploying to Railway

1. Push this repository to GitHub and create a new **Railway** project from the repo.
2. Railway will automatically detect `railway.json` and `Dockerfile`, inject `PORT`, and monitor `/health`.
3. Configure environment variables in Railway **Variables** as needed:
   - `YELP_PROXY_URL` — Optional residential/ISP proxy URL (recommended if Yelp blocks Railway's datacenter IP with HTTP `403` or DataDome).
   - `YELP_USE_PLAYWRIGHT` — Set to `true` only if you want headless Chromium fallback.
   - If enabling Playwright, pass Docker build argument `INSTALL_PLAYWRIGHT=true` in Railway service build settings (note: increases image size and RAM usage).
4. (Optional) Mount a persistent volume at `/app/data` if you want saved job history (`jobs.json`) to survive redeploys.

## Notes on Yelp Bot Protection

Datacenter IPs frequently encounter HTTP `403` or CAPTCHA challenges from Yelp's WAF (DataDome). When that occurs, the job stops cleanly with `status: "blocked"` and surfaces the exact detection reason in the UI along with guidance for configuring `YELP_PROXY_URL` or Playwright. You can always verify parser logic locally using `npm run test:parser` or the built-in **Parser Check** tab.
