# Liftdaq

Liftdaq prices your Hevy training history as a deadpan Wall Street equity terminal. Eight muscle groups trade as listed indices (`$CHEST`, `$BACK`, `$LEGS`, `$CALVES`, `$ARMS`, `$SHOULDERS`, `$CORE`, `$CARDIO`) on weekly Mon–Sun UTC buckets with OHLC candlesticks, trailing 4-week moving-average decay when you skip sessions, automatic delisting notices after 28 idle days, and deterministic Earnings Wire filings. The entire application runs as a single zero-dependency Cloudflare Worker serving dark-terminal HTML and inline SVGs with zero client-side JavaScript.

**Live demo:** [https://liftdaq.weihao-dev.workers.dev](https://liftdaq.weihao-dev.workers.dev) — demo mode runs immediately on a deterministic 26-week synthetic training log (205 workouts) with no account connection required.

## Screenshots

![Liftdaq demo market board showing eight muscle-group indices, status badges, and Earnings Wire filings](screenshots/submit-1-board.png)
*Market Watch board in demo mode (`GET /?demo=1`): `$CHEST` at an all-time high, `$CALVES` delisted after 59 idle days, `$CARDIO` never listed, and six deterministic Earnings Wire filings.*

![Ticker detail page for $LEGS showing weekly OHLC candlesticks and volume bars](screenshots/submit-2-ticker-legs.png)
*Ticker detail view (`GET /ticker/legs?demo=1`): weekly OHLC candlestick SVG, set volume bars, summary statistics, methodology footnote, and symbol-level alerts.*

![Shareholder Statement card page embedding the 1200x630 SVG](screenshots/submit-3-shareholder-card.png)
*Shareholder Statement (`GET /card?demo=1`): 1200×630 OG-ratio SVG summary with download link, raw `/card.svg` endpoint, and a no-JS read-only URL box.*

![Technical Analysis Desk showing the $BACK weight by reps Pareto frontier](screenshots/analysis-desk-v2.png)
*Technical Analysis Desk (`GET /analysis?demo=1`): weight × reps Pareto frontier SVG for `$BACK` with Epley iso-e1RM contours, peak e1RM annotation, and rep-range liquidity gap table.*

## Features

- **Market Watch Board (`/`)**: Eight muscle-group indices with scrolling ticker tape, price, 1W/4W returns, weekly set volume, tonnage, last-traded age, status badges, and inline SVG sparklines.
- **Ticker Detail (`/ticker/:symbol`)**: Weekly OHLC candlestick SVG with volume bars, stats grid, methodology note, and ticker-specific alerts.
- **Earnings Wire**: Up to six deterministic alerts sorted `alert > warn > info` (delisting, delisting warning, 4W crash, never listed, all-time high, volume surge, record weekly tonnage, Monday `$CHEST` concentration, 4-week consistency dividend, IPO debut).
- **Central Bank Bailout (`POST /bailout/:symbol`)**: Plain HTML `POST` form for `DELISTED` and `DELISTING WARNING` tickers. Simulated with zero upstream calls in demo mode; writes a new non-destructive recovery routine via `POST /routines` in live mode.
- **Post-Close Recap Webhook (`POST /webhook/hevy`)**: HMAC-SHA256 verified `workout.created` handler that invalidates the workout cache, fetches the new workout, and pins a post-close recap to the Earnings Wire.
- **Shareholder Statement (`/card` & `/card.svg`)**: Standalone 1200×630 `image/svg+xml` summary card showing all eight holdings, XML-escaped account name, and worst-ticker delisting callout.
- **Technical Analysis Desk (`/analysis`)**: Weight × reps Pareto frontier scatter plot with Epley iso-e1RM contours (`w = e1RM / (1 + r / 30)`) and rep-range liquidity gap detection.
- **Demo & IPO Modes**: Deterministic synthetic feed when disconnected or via `?demo=1`; live accounts with fewer than 3 workouts render an IPO allocation board marking untrained holdings `SUBSCRIPTION FAILED`.

## How It Works (Index Methodology)

1. **Tickers (8)** mapped from Hevy `primary_muscle_group` (20-value vocabulary):
   - `$CHEST`: `chest`
   - `$BACK`: `lats`, `upper_back`, `traps`, `lower_back`, `full_body`
   - `$LEGS`: `quadriceps`, `hamstrings`, `glutes`, `abductors`, `adductors`
   - `$CALVES`: `calves`
   - `$ARMS`: `biceps`, `triceps`, `forearms`
   - `$SHOULDERS`: `shoulders`, `neck`
   - `$CORE`: `abdominals`
   - `$CARDIO`: `cardio`
   - `other` or unknown template ID: skipped and counted in `unclassifiedSets`.
2. **Buckets**: Weekly Mon–Sun UTC, up to 26 weeks ending the current week (minimum 4 buckets; pre-activity weeks padded flat at `100` with `listed: false`).
3. **Weekly score** (non-warmup sets only):
   - `sets` = non-warmup set count
   - `tonnage` = sum of `weight_kg * reps` where both are positive
   - `score = tonnage + 100 * sets + duration_seconds / 6 + distance_meters / 10`
4. **Pricing**:
   - `baseline` = mean score of first 4 active weeks (or fewer if less than 4 exist)
   - `close = max(1, 100 * (0.65 * trailing4wkAvgScore + 0.35 * score_week) / baseline)`
   - `open` = previous week close (first `100`), `high = max(open, close) * 1.004`, `low = min(open, close) * 0.996` (flat `100` for pre-listing weeks).
5. **Statuses**:
   - `NEVER LISTED`: zero recorded non-warmup sets
   - `DELISTED`: trained previously, `>= 28` days with no sets
   - `DELISTING WARNING`: trained previously, `>= 14` days with no sets
   - `ALL-TIME HIGH`: active (`< 14` days), trained this week, close `>=` all prior closes
   - `LISTED`: active normal trading
6. **Earnings Wire**: up to 6 deterministic alerts sorted `alert > warn > info` (delisted, delisting warning, 4W crash `<= -25%`, never listed, ATH, volume surge `>= 150%` of 4W avg & `>= 6` sets, record tonnage week, `$CHEST` Monday concentration `>= 50%`, 4-week consistency dividend, IPO debut).

## Architecture

- **Runtime**: Cloudflare Workers (free-tier friendly; cold live cache uses at most 41 subrequests: 1 `/workouts/count` + up to 30 `/workouts?pageSize=10` + up to 10 `/exercise_templates?pageSize=100`).
- **Format**: Native ES modules, no TypeScript, no bundler, no CDN fonts or assets, strict CSP (`default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`).
- **Storage**: Cloudflare KV (`env.LIFTDQ_KV`) with automatic in-memory `Map` fallback for local Node testing.

```text
.
├── src/
│   ├── worker.js       # Worker entry point & route dispatcher
│   ├── market.js       # Pure market engine (8 tickers, weekly OHLC, alerts)
│   ├── demo.js         # Deterministic 26-week synthetic workout generator (205 workouts)
│   ├── live.js         # Live Hevy loader + KV cache (workouts 6h, templates v2 7d)
│   ├── bailout.js      # Central Bank Bailout handler (POST /bailout/:symbol)
│   ├── webhook.js      # Signed Hevy webhook receiver (POST /webhook/hevy)
│   ├── analysis.js     # Pure Technical Analysis Desk engine (Pareto frontier, e1RM)
│   ├── oauth.js        # Hevy OAuth 2.0 flow, user mapping & single-flight refresh lock
│   ├── hevy.js         # Hevy API v1 client (401 retry, sanitized errors, POST /routines)
│   ├── store.js        # KV wrapper (LIFTDQ_KV) with getJSON/putJSON & memory fallback
│   └── pages/
│       └── home.js     # SSR terminal UI (board, detail, card SVG, analysis, bailout, privacy)
├── scripts/
│   ├── smoke.mjs       # Zero-dependency Node smoke tests
│   └── deploy-args.mjs # Module manifest builder for Cloudflare API deploy
├── screenshots/        # README screenshots
├── wrangler.toml       # Cloudflare Worker configuration
└── README.md
```

## Tech Stack

- **Compute**: Cloudflare Workers (ES modules, WebCrypto HMAC-SHA256 for webhooks)
- **Persistence**: Cloudflare Workers KV (`LIFTDQ_KV`)
- **UI & Charts**: Server-rendered HTML with inline CSS and inline SVG (no frontend framework, no client-side JavaScript)
- **External API**: Hevy API v1 over OAuth 2.0 (`Authorization: Bearer`)
- **Dependencies**: Zero runtime or build dependencies (`node` built-ins only for `scripts/smoke.mjs`)

## Routes

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/` | Demo preview (with sample `DEMO` post-close recap) + Connect Hevy CTA when disconnected; live board (with KV `POST-CLOSE RECAP` if present) or IPO board when connected. Supports `?demo=1` and `?refresh=1`. |
| `GET` | `/ticker/:symbol` | Single-ticker detail page with weekly OHLC candlestick SVG, volume bars, stats grid, symbol alerts, and Central Bank Bailout button for `DELISTED` / `DELISTING WARNING`. |
| `POST` | `/bailout/:symbol` | Central Bank Bailout. Demo mode (`?demo=1`, `demo=1`, or disconnected) renders a simulated confirmation with zero API calls. Live mode writes a new non-destructive routine via `POST /routines`. `GET` returns `405`; unknown symbol returns `404`. |
| `POST` | `/webhook/hevy` | Signed Hevy webhook receiver (`Hevy-Signature: sha256=<hex HMAC-SHA256>` keyed with `HEVY_CLIENT_SECRET`). Always returns JSON. Invalidates workout cache, fetches the new workout, and stores `recap:<sessionId>` (30d TTL). |
| `GET` | `/card` | Shareholder Statement page embedding the 1200×630 SVG, download link to `/card.svg`, and no-JS read-only URL copy box. |
| `GET` | `/card.svg` | Standalone `image/svg+xml` 1200×630 OG-ratio Shareholder Statement (dark terminal style, 8 tickers, worst-ticker delisting callout, XML-escaped username). |
| `GET` | `/analysis` | Technical Analysis Desk: weight × reps Pareto frontier scatter SVG with Epley iso-e1RM contours, ticker switcher (`?ticker=LEGS`), and liquidity gap summary table. |
| `GET` | `/privacy` | Privacy disclosure covering OAuth scopes, KV storage, no selling/ads/AI/cross-user stats, disconnect steps, and contact (`kkkjk31@gmail.com`). |
| `GET` | `/api/market` | JSON market payload. `?demo=1` returns demo JSON; authenticated session returns live JSON (supports `?refresh=1`); otherwise `401 { "error": "not_connected" }`. |
| `GET` | `/api/demo` | Deterministic synthetic market JSON (`mode: "demo"`, `generatedAt`, `tickers[]`). Pass `?full=1` to include weekly `series` arrays. |
| `GET` | `/health` | JSON liveness check: `{ "ok": true, "service": "liftdaq", "ts": "..." }` |
| `GET` | `/oauth/authorize` | Generates single-use CSRF `state` in KV and redirects (`302`) to Hevy OAuth. |
| `GET` | `/oauth/callback` | Validates & consumes `state`, exchanges `code` via form-encoded `POST` (`grant_type`, `code`, `client_id`, `client_secret`), stores token bundle (retaining `user_id`, `username`, `profile_pic`) and `hevyuser:<user_id>` mapping in KV, sets `HttpOnly` session cookie. |
| `GET` | `/oauth/logout` | Clears session cookie, deletes stored OAuth token, `hevyuser:<user_id>` mapping, `cache:workouts:<sessionId>`, and `recap:<sessionId>`, redirects (`302`) to `/`. |
| `*` | `/*` | Terminal-styled `404` page. |

Cache policy: live pages/API responses use `Cache-Control: no-store`; demo HTML/JSON use `public, max-age=60`.

## OAuth Scopes

Liftdaq uses the OAuth scopes configured on the Hevy Labs integration:

| Scope | Why It Is Needed | Used By Liftdaq |
| :--- | :--- | :--- |
| `read-workout` | Read workout dates, exercise template IDs, set types, weight, reps, duration, and distance to price the 8 indices, compute the Pareto frontier, and build webhook post-close recaps. | Yes |
| `read-exercise` | Read exercise template metadata (`id`, `title`, `type`, `primary_muscle_group`, `is_custom`) to map exercises to tickers and select recovery exercises for bailouts. | Yes |
| `modify-routine` | Create a new non-destructive recovery routine via `POST /routines` when the user submits a Central Bank Bailout form. Existing routines are never edited or deleted. | Yes (on explicit user action) |
| `read-body-measurement` | Included in the Hevy Labs OAuth app registration scope bundle. | No — not fetched by Liftdaq |

## Demo & IPO Modes

- **Demo mode** (`src/demo.js`): deterministic seeded PRNG anchored to the last completed UTC week, generating 205 workouts through the exact same `buildMarket` engine. Features `$CHEST` Monday climb, `$BACK` compounder, `$LEGS` moonshot & crash, `$ARMS` Friday pump, `$SHOULDERS` range-bound, `$CORE` consistency dividend, `$CALVES` delisted after 6+ idle weeks, and `$CARDIO` never listed.
- **IPO mode** (`workoutCount < 3`): live accounts with 0–2 workouts render the full 8-ticker IPO board. Trained tickers show `IPO DAY` pricing; untrained tickers show `SUBSCRIPTION FAILED — zero allocation. The underwriters are disappointed.`

## Central Bank Bailout (`POST /bailout/:symbol`)

- Available on the main board and ticker detail page for tickers with status `DELISTED` or `DELISTING WARNING` (including demo `$CALVES`).
- Uses a plain HTML `POST` form (`form-action 'self'`, zero client-side JavaScript).
- **Demo mode** (`?demo=1`, form `demo=1`, or disconnected): renders a simulated success page showing the routine that would be created — zero upstream calls.
- **Live mode**: loads cached templates (`cache:templates:v2`), deterministically selects up to 4 matching exercises (preferring non-custom, `weight_reps`/`reps_only`, canonical compound keywords, then alphabetical title), and calls `POST /routines` with:
  ```json
  {
    "routine": {
      "title": "Liftdaq Bailout — $CALVES",
      "folder_id": null,
      "notes": "Emergency liquidity facility. Non-destructive: existing routines were not modified. — Liftdaq Central Bank",
      "exercises": [
        {
          "exercise_template_id": "...",
          "superset_id": null,
          "rest_seconds": 90,
          "notes": null,
          "sets": [
            { "type": "normal", "weight_kg": null, "reps": null, "rep_range": { "start": 8, "end": 12 } }
          ]
        }
      ]
    }
  }
  ```
  - For `$CARDIO`, duration is not part of the routine set schema, so Liftdaq sends 1 set with `reps: null, rep_range: null` and an exercise note recommending 15–20 minutes Zone 2.
  - Response ID extraction accepts both `{ routine: { id } }` and `{ routine: [{ id }] }`.
  - HTTP `403` (Hevy free-tier routine limit) renders a dedicated "Treasury Hit Its Debt Ceiling" notice page. Other upstream errors display a sanitized `upstreamSummary` (truncated to 200 chars, tokens stripped).

## Webhook Setup (`POST /webhook/hevy`)

- Configure the Hevy Labs webhook URL to: `https://liftdaq.weihao-dev.workers.dev/webhook/hevy`
- Signature verification reads the **raw body text** and checks `Hevy-Signature: sha256=<hex>` using WebCrypto HMAC-SHA256 keyed with `env.HEVY_CLIENT_SECRET` and constant-time comparison.
- Missing `HEVY_CLIENT_SECRET` returns `503 JSON`; bad/missing signature returns `401 JSON`; unknown event types return `200 { "ok": true, "ignored": true }`; unmapped users return `200 { "ok": true, "unmapped": true }` (preventing retry storms).
- On `workout.created` for a mapped user (`hevyuser:<user_id>` -> `<sessionId>`), Liftdaq invalidates `cache:workouts:<sessionId>`, fetches the workout once via `GET /workouts/:id`, computes a post-close recap (title, date, non-warmup sets, tonnage, top ticker from cached templates if available), and stores it in `recap:<sessionId>` (30d TTL).

## Shareholder Card & Technical Analysis Desk

- **`/card` & `/card.svg`**: renders a 1200×630 dark-terminal OG-ratio SVG containing branding, `SHAREHOLDER STATEMENT`, username (live: stored `username` or `Hevy Shareholder`; demo: `demo_shareholder`), date, 8-ticker table with colored 1W%, and worst-ticker delisting callout. Demo responses cache `public, max-age=60`; live uses `no-store`.
- **`/analysis`**: pure Pareto frontier calculator (`src/analysis.js`) over non-warmup sets with `weight_kg > 0` and `reps > 0`, Epley e1RM contours (`w = e1RM / (1 + r / 30)`), `?ticker=` switcher, and rep-range liquidity gap detection. Empty live accounts display a desk-closed notice linking to `/analysis?demo=1`.

## Privacy

- Authorized data is shown strictly to the authorizing user (bound to an `HttpOnly`, `SameSite=Lax`, `Secure` session cookie).
- No cross-user statistics, no public profiles, no leaderboards, no ads, no third-party analytics.
- No AI/LLM model training on user workouts.
- No selling, renting, or brokering of user data.
- Tokens and caches are stored in Cloudflare KV:
  - `oauth:token:<sessionId>` — OAuth token bundle (including `user_id`, `username`, `profile_pic` when provided)
  - `oauth:state:<state>` — single-use CSRF state nonce (10m TTL)
  - `hevyuser:<user_id>` — reverse lookup mapping Hevy `user_id` -> `<sessionId>` for webhooks (deleted on logout)
  - `recap:<sessionId>` — latest post-close webhook recap (30d TTL; deleted on logout)
  - `cache:workouts:<sessionId>` — minimal normalized workout cache (6h TTL, max 300 workouts)
  - `cache:templates:v2` — shared exercise template muscle map + compact metadata `{ id, title, type, primary_muscle_group, is_custom }` (7d TTL).
- Disconnect anytime via `/oauth/logout`, which clears the session cookie and deletes the stored OAuth token, `hevyuser:<user_id>` mapping, workout cache, and post-close recap from KV. Revoke access in Hevy account settings to invalidate upstream refresh tokens. Contact: `kkkjk31@gmail.com`.

## Verified Hevy API Notes

- Base URL: `https://api.hevyapp.com/v1` (OAuth Bearer token).
- `GET /workouts?page&pageSize` (`pageSize` max `10`; exceeding returns `400`). Response `{ page, page_count, workouts[] }`, newest first.
- `GET /workouts/count` -> `{ workout_count }`.
- `GET /workouts/:workoutId` -> single workout object.
- `GET /exercise_templates?page&pageSize` (`pageSize` max `100`). Response `{ page, page_count, exercise_templates: [{ id, title, type, primary_muscle_group, secondary_muscle_groups, is_custom }] }`.
- `POST /routines` -> body `{ routine: { title, folder_id, notes, exercises: [{ exercise_template_id, superset_id, rest_seconds, notes, sets: [{ type, weight_kg, reps, rep_range }] }] } }`. Response may be `{ routine: { id, ... } }` or `{ routine: [{ id, ... }] }`.
- Workout shape: `{ id, title, routine_id, description, start_time, end_time, updated_at, created_at, exercises: [{ index, title, notes, exercise_template_id, supersets_id, sets: [{ index, type, weight_kg, reps, distance_meters, duration_seconds, rpe, custom_metric }] }] }`. Set `type`: `warmup | normal | failure | dropset`. Fields may be nullable.
- Verified `primary_muscle_group` vocabulary (20): `abdominals`, `shoulders`, `biceps`, `triceps`, `forearms`, `quadriceps`, `hamstrings`, `calves`, `glutes`, `abductors`, `adductors`, `lats`, `upper_back`, `traps`, `lower_back`, `chest`, `cardio`, `neck`, `full_body`, `other`.
- OAuth token exchange in `src/oauth.js` must keep exact form fields: `grant_type`, `code`, `client_id`, `client_secret`.

## Local Development

Run syntax checks and the zero-dependency smoke test suite (uses the automatic in-memory KV fallback, no secrets required):

```bash
for f in src/*.js src/pages/*.js scripts/smoke.mjs; do
  node --check "$f" && echo "OK $f"
done
node scripts/smoke.mjs
```

Run locally with Wrangler (demo mode works without credentials):

```bash
npx wrangler dev
```

To test OAuth and live Hevy ingestion locally, create a gitignored `.dev.vars` file with `HEVY_CLIENT_ID` and `HEVY_CLIENT_SECRET` (never commit values). In production, configure them as Cloudflare Worker secrets:

```bash
npx wrangler secret put HEVY_CLIENT_ID
npx wrangler secret put HEVY_CLIENT_SECRET
```

### Environment Variables & Deploy Notes

| Name | Type | Purpose |
| :--- | :--- | :--- |
| `LIFTDQ_KV` | KV Binding | Persists OAuth state, tokens, webhook mappings, recaps, workout cache, and template map. |
| `HEVY_CLIENT_ID` | Secret (`secret_text`) | Hevy OAuth client ID. Never hardcoded. |
| `HEVY_CLIENT_SECRET` | Secret (`secret_text`) | Hevy OAuth client secret (also used for webhook HMAC verification). Never hardcoded. |
| `HEVY_REDIRECT_URI` | Env Var (optional) | Callback override (defaults to `<origin>/oauth/callback`). |

> **Deploy warning (`scripts/deploy-args.mjs`)**: When deploying via the Cloudflare API script, ALWAYS keep `keep_bindings: ["secret_text"]` and the exact `LIFTDQ_KV` namespace binding in `metadata`. Dropping `keep_bindings` will wipe `HEVY_CLIENT_ID` / `HEVY_CLIENT_SECRET` secrets. Include every file under `src/` in `files`.

## Built for Hevy Labs

Liftdaq was built as an entry for Hevy Labs (Funniest Idea category). It is an independent project using the Hevy API and is not financial advice. Your calves are not a security.
