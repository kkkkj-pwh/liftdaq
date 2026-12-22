/**
 * Zero-dependency smoke test suite for Liftdaq MVP.
 *
 * Run with: node scripts/smoke.mjs
 */

import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { computeAnalysis, computeParetoFrontier } from "../src/analysis.js";
import {
  buildBailoutRoutine,
  extractRoutineId,
  handleBailoutRequest,
  pickBailoutExercises,
} from "../src/bailout.js";
import { getDemoMarketData, getDemoWorkouts } from "../src/demo.js";
import { HevyClientError, createHevyClient } from "../src/hevy.js";
import {
  LiveDataError,
  TEMPLATES_CACHE_KEY,
  getLiveMarket,
  getWorkoutCacheKey,
} from "../src/live.js";
import {
  MUSCLE_TO_SYMBOL,
  TICKERS,
  buildMarket,
  findTickerBySymbol,
} from "../src/market.js";
import {
  getHevyUserMapKey,
  normalizeTokenRecord,
} from "../src/oauth.js";
import {
  renderHomePage,
  renderPrivacyPage,
  renderTickerDetailPage,
} from "../src/pages/home.js";
import { createStore } from "../src/store.js";
import { getRecapKey } from "../src/webhook.js";
import worker from "../src/worker.js";

const DAY_MS = 86_400_000;
const FIXED_NOW = Date.parse("2026-12-22T15:00:00Z"); // Tuesday

function pass(name) {
  console.log(`PASS ${name}`);
}

function assertCleanOutput(str, label) {
  assert.ok(!str.includes("NaN"), `${label} contains NaN`);
  assert.ok(!str.includes("undefined"), `${label} contains undefined`);
  assert.ok(!str.includes("Infinity"), `${label} contains Infinity`);
}

function daysAgoIso(days, nowMs = FIXED_NOW) {
  return new Date(nowMs - days * DAY_MS).toISOString();
}

// 1. Ticker & muscle map assertions.
assert.equal(TICKERS.length, 8, "Expected 8 tickers");
for (const muscle of [
  "abdominals",
  "shoulders",
  "biceps",
  "triceps",
  "forearms",
  "quadriceps",
  "hamstrings",
  "calves",
  "glutes",
  "abductors",
  "adductors",
  "lats",
  "upper_back",
  "traps",
  "lower_back",
  "chest",
  "cardio",
  "neck",
  "full_body",
]) {
  assert.ok(MUSCLE_TO_SYMBOL[muscle], `Missing mapping for ${muscle}`);
}
assert.equal(MUSCLE_TO_SYMBOL.other, undefined, "`other` must not map to a ticker");
assert.equal(findTickerBySymbol("chest")?.symbol, "$CHEST");
assert.equal(findTickerBySymbol("$CALVES")?.symbol, "$CALVES");
assert.equal(findTickerBySymbol("%24Cardio")?.symbol, "$CARDIO");
assert.equal(findTickerBySymbol("nonexistent"), null);
pass("ticker config & 19-muscle mapping (+ other unclassified)");

// 2. Empty workouts -> IPO market.
{
  const ipo = buildMarket({ workouts: [], templateMuscleById: {}, now: FIXED_NOW });
  assert.equal(ipo.mode, "live");
  assert.equal(ipo.ipo, true);
  assert.equal(ipo.workoutCount, 0);
  assert.equal(ipo.firstWorkoutDate, null);
  assert.equal(ipo.lastWorkoutDate, null);
  assert.equal(ipo.tickers.length, 8);
  assert.ok(ipo.alerts.length <= 6);
  for (const t of ipo.tickers) {
    assert.equal(t.status, "NEVER LISTED");
    assert.equal(t.lastTradedDaysAgo, null);
    assert.equal(t.price, 100);
    assert.ok(t.series.length >= 4);
    assert.ok(t.series.every((p) => p.listed === false && p.close === 100));
  }
  assertCleanOutput(JSON.stringify(ipo), "ipo JSON");
  pass("empty workouts -> IPO mode with 8 NEVER LISTED tickers");
}

// 3. Synthetic live workouts: calves idle 40d -> DELISTED, chest Monday concentration,
//    delisting warning (18d), volume surge, unclassified sets, bad dates/nulls, cardio/bodyweight.
{
  const templates = {
    t_chest: "chest",
    t_calf: "calves",
    t_legs: "quadriceps",
    t_core: "abdominals",
    t_cardio: "cardio",
    t_other: "other",
  };

  // Fixed Mondays in Dec 2026: 2026-12-21, 2026-12-14, 2026-12-07, 2026-11-30
  const workouts = [
    // Bad / null entries should be skipped gracefully.
    null,
    {},
    { start_time: "not-a-date", exercises: [] },
    // 4 consecutive Mondays of chest -> 100% Monday concentration
    {
      start_time: "2026-12-21T12:00:00Z",
      exercises: [
        {
          exercise_template_id: "t_chest",
          sets: [
            { type: "warmup", weight_kg: 40, reps: 10 },
            ...Array.from({ length: 10 }, () => ({ type: "normal", weight_kg: 80, reps: 8 })),
          ],
        },
        {
          exercise_template_id: "t_other",
          sets: [{ type: "normal", weight_kg: 20, reps: 10 }],
        },
        {
          exercise_template_id: "t_unknown_id",
          sets: [{ type: "normal", weight_kg: 15, reps: 12 }],
        },
      ],
    },
    {
      start_time: "2026-12-14T12:00:00Z",
      exercises: [
        {
          exercise_template_id: "t_chest",
          sets: Array.from({ length: 4 }, () => ({ type: "normal", weight_kg: 80, reps: 8 })),
        },
      ],
    },
    {
      start_time: "2026-12-07T12:00:00Z",
      exercises: [
        {
          exercise_template_id: "t_chest",
          sets: Array.from({ length: 4 }, () => ({ type: "normal", weight_kg: 75, reps: 8 })),
        },
      ],
    },
    {
      start_time: "2026-11-30T12:00:00Z",
      exercises: [
        {
          exercise_template_id: "t_chest",
          sets: Array.from({ length: 4 }, () => ({ type: "normal", weight_kg: 75, reps: 8 })),
        },
      ],
    },
    // Calves trained 40 days ago -> DELISTED
    {
      start_time: daysAgoIso(40),
      exercises: [
        {
          exercise_template_id: "t_calf",
          sets: [
            { type: "normal", weight_kg: 60, reps: 12 },
            { type: "dropset", weight_kg: 45, reps: 10 },
          ],
        },
      ],
    },
    // Legs trained 18 days ago -> DELISTING WARNING
    {
      start_time: daysAgoIso(18),
      exercises: [
        {
          exercise_template_id: "t_legs",
          sets: [{ type: "failure", weight_kg: 100, reps: 8 }],
        },
      ],
    },
    // Cardio / bodyweight only (no weight/reps) -> still listed with score > 0
    {
      start_time: "2026-12-22T08:00:00Z",
      exercises: [
        {
          exercise_template_id: "t_cardio",
          sets: [{ type: "normal", weight_kg: null, reps: null, duration_seconds: 1800, distance_meters: 5000 }],
        },
        {
          exercise_template_id: "t_core",
          sets: [{ type: "normal", weight_kg: null, reps: null, duration_seconds: 120, distance_meters: null }],
        },
      ],
    },
  ];

  const m = buildMarket({ workouts, templateMuscleById: templates, now: FIXED_NOW });
  assert.equal(m.ipo, false);
  assert.equal(m.workoutCount, 7, "Should skip 3 malformed workouts");
  assert.equal(m.unclassifiedSets, 2, "Should count `other` + unknown template sets");
  assert.ok(m.alerts.length <= 6);

  const bySym = Object.fromEntries(m.tickers.map((t) => [t.symbol, t]));
  assert.equal(bySym.$CALVES.status, "DELISTED");
  assert.equal(bySym.$CALVES.lastTradedDaysAgo, 40);
  assert.equal(bySym.$LEGS.status, "DELISTING WARNING");
  assert.equal(bySym.$LEGS.lastTradedDaysAgo, 18);
  assert.equal(bySym.$CHEST.volumeSets, 10, "Warmup set must be excluded");
  assert.equal(bySym.$CHEST.mondaySharePct, 100);
  assert.ok(
    bySym.$CHEST.alerts.some((a) => a.text.includes("Mondays")),
    "Expected $CHEST Monday concentration alert",
  );
  assert.ok(
    bySym.$CHEST.alerts.some((a) => a.text.includes("Volume surge")),
    "Expected $CHEST volume surge alert",
  );
  assert.ok(
    bySym.$CHEST.alerts.some((a) => a.text.includes("Consistency dividend")),
    "Expected $CHEST consistency dividend alert",
  );
  assert.ok(bySym.$CARDIO.series.at(-1).score > 0, "Cardio duration/distance should score");
  assert.ok(bySym.$CORE.series.at(-1).score > 0, "Bodyweight core duration should score");
  assert.ok(
    bySym.$CARDIO.alerts.some((a) => a.text.includes("IPO debut")),
    "Expected $CARDIO IPO debut alert",
  );
  assertCleanOutput(JSON.stringify(m), "synthetic live market JSON");
  pass("buildMarket handles DELISTED, DELISTING WARNING, Monday $CHEST, surge, cardio, unclassified, nulls");
}

// 4. Demo market assertions.
{
  const demo = getDemoMarketData({ includeFullSeries: true });
  assert.equal(demo.mode, "demo");
  assert.equal(demo.ipo, false);
  assert.ok(demo.generatedAt);
  assert.equal(demo.tickers.length, 8);
  assert.ok(demo.workoutCount >= 150 && demo.workoutCount <= 260, `Unexpected demo workoutCount: ${demo.workoutCount}`);
  assert.ok(demo.alerts.length > 0 && demo.alerts.length <= 6);

  const bySym = Object.fromEntries(demo.tickers.map((t) => [t.symbol, t]));
  assert.equal(bySym.$CALVES.status, "DELISTED");
  assert.equal(bySym.$CARDIO.status, "NEVER LISTED");
  assert.ok(bySym.$CHEST.mondaySharePct >= 50, `Expected $CHEST Monday >= 50%, got ${bySym.$CHEST.mondaySharePct}`);
  assert.ok(bySym.$LEGS.change4wPct <= -25, `Expected $LEGS 4W correction <= -25%, got ${bySym.$LEGS.change4wPct}`);
  assert.equal(bySym.$CHEST.series.length, 26);

  // Confirm alert sort order: alert <= warn <= info.
  const rank = { alert: 0, warn: 1, info: 2 };
  for (let i = 1; i < demo.alerts.length; i++) {
    assert.ok(rank[demo.alerts[i - 1].severity] <= rank[demo.alerts[i].severity], "Alerts must be sorted alert > warn > info");
  }
  assertCleanOutput(JSON.stringify(demo), "demo market JSON");
  pass(`demo market (${demo.workoutCount} workouts, $CALVES DELISTED, $CARDIO NEVER LISTED, $LEGS ${demo.tickers.find((t) => t.symbol === "$LEGS").change4wPct}% 4W)`);
}

// 5. SSR render assertions (demo home, IPO home, ticker detail 4 & 26 pts + flat, privacy).
{
  const demo = getDemoMarketData({ includeFullSeries: true });
  const demoHomeHtml = renderHomePage(demo, { connected: false });
  assert.ok(demoHomeHtml.includes("DEMO FEED"));
  assert.ok(demoHomeHtml.includes("Connect Hevy"));
  assert.ok(demoHomeHtml.includes("Earnings Wire"));
  assert.ok(demoHomeHtml.includes("Not financial advice. Your calves are not a security."));
  assert.ok(demoHomeHtml.includes("$CALVES"));
  assert.ok(demoHomeHtml.includes("DELISTED"));
  assert.ok(demoHomeHtml.includes("$CARDIO"));
  assertCleanOutput(demoHomeHtml, "demo home HTML");

  const ipo = buildMarket({ workouts: [], templateMuscleById: {}, now: FIXED_NOW });
  const ipoHtml = renderHomePage(ipo, { connected: true });
  assert.ok(ipoHtml.includes("IPO DAY"));
  assert.ok(ipoHtml.includes("your muscles are going public"));
  assert.ok(ipoHtml.includes("SUBSCRIPTION FAILED"));
  assert.ok(ipoHtml.includes("underwriters are disappointed"));
  assertCleanOutput(ipoHtml, "IPO home HTML");

  for (const sym of ["$CHEST", "$CALVES", "$CARDIO"]) {
    const t = demo.tickers.find((x) => x.symbol === sym);
    const html = renderTickerDetailPage(t, demo, { connected: false });
    assert.ok(html.includes(sym));
    assert.ok(html.includes("<svg"));
    assert.ok(html.includes("Methodology"));
    assertCleanOutput(html, `detail HTML ${sym}`);
  }

  // Flat 4-point IPO series detail chart.
  const flatTicker = ipo.tickers[0];
  const flatHtml = renderTickerDetailPage(flatTicker, ipo, { connected: true });
  assert.ok(flatHtml.includes("candle-svg"));
  assertCleanOutput(flatHtml, "flat 4-point detail HTML");

  const privacyHtml = renderPrivacyPage({ connected: false });
  assert.ok(privacyHtml.includes("Privacy Policy"));
  assert.ok(privacyHtml.includes("Cloudflare KV"));
  assert.ok(privacyHtml.includes("kkkjk31@gmail.com"));
  assert.ok(privacyHtml.includes("modify routines") || privacyHtml.includes("modifying routines"));
  assert.ok(privacyHtml.includes("cross-user"));
  assertCleanOutput(privacyHtml, "privacy HTML");
  pass("SSR HTML renders cleanly with no NaN/undefined/Infinity");
}

// 6. Live loader caching + empty account + 401 typed error.
{
  const store = createStore({});
  const sessionId = "usr_smoke_live";
  await store.saveToken(sessionId, {
    access_token: "tok_test_valid",
    refresh_token: "ref_test_valid",
    expires_at: Date.now() + 3_600_000,
  });

  let callCount = 0;
  const mockFetch = async (url) => {
    callCount += 1;
    const u = String(url);
    if (u.includes("/workouts/count")) {
      return new Response(JSON.stringify({ workout_count: 1 }), { status: 200 });
    }
    if (u.includes("/workouts?")) {
      return new Response(
        JSON.stringify({
          page: 1,
          page_count: 1,
          workouts: [
            {
              id: "w1",
              title: "Morning Bench",
              start_time: daysAgoIso(1),
              exercises: [
                {
                  exercise_template_id: "tpl_1",
                  title: "Bench",
                  sets: [{ type: "normal", weight_kg: 80, reps: 8 }],
                },
              ],
            },
          ],
        }),
        { status: 200 },
      );
    }
    if (u.includes("/exercise_templates?")) {
      return new Response(
        JSON.stringify({
          page: 1,
          page_count: 1,
          exercise_templates: [{ id: "tpl_1", primary_muscle_group: "chest" }],
        }),
        { status: 200 },
      );
    }
    return new Response("not found", { status: 404 });
  };

  const live1 = await getLiveMarket({ env: {}, store, sessionId, now: FIXED_NOW, fetchImpl: mockFetch });
  assert.equal(live1.mode, "live");
  assert.equal(live1.ipo, true, "1 workout should still be IPO mode");
  assert.equal(callCount, 3, "Cold cache should hit count + workouts + templates");

  // Second call should hit KV cache (no extra fetch calls).
  const live2 = await getLiveMarket({ env: {}, store, sessionId, now: FIXED_NOW, fetchImpl: mockFetch });
  assert.equal(callCount, 3, "Warm cache must skip upstream fetches");
  assert.equal(live2.workoutCount, 1);

  // Refresh bypasses workout cache (re-uses templates cache).
  await getLiveMarket({ env: {}, store, sessionId, refresh: true, now: FIXED_NOW, fetchImpl: mockFetch });
  assert.equal(callCount, 5, "Refresh should re-fetch count + workouts only");

  // Empty session -> typed 401 LiveDataError.
  await assert.rejects(
    () => getLiveMarket({ env: {}, store, sessionId: "usr_missing", fetchImpl: mockFetch }),
    (err) => err instanceof LiveDataError && err.status === 401,
  );
  pass("live loader caches workouts (6h), templates (7d), handles refresh & 401");
}

// 7. Worker route integration tests.
{
  const check = async (path, expectedStatus, opts = {}) => {
    const res = await worker.fetch(new Request(`https://liftdaq.example${path}`, opts), {}, {});
    assert.equal(res.status, expectedStatus, `${path} expected ${expectedStatus}, got ${res.status}`);
    return res;
  };

  const homeRes = await check("/", 200);
  assert.equal(homeRes.headers.get("Cache-Control"), "public, max-age=60");
  assert.ok(homeRes.headers.get("Content-Security-Policy")?.includes("default-src 'none'"));
  assertCleanOutput(await homeRes.text(), "GET /");

  await check("/?demo=1", 200);
  await check("/health", 200);
  const apiDemo = await (await check("/api/demo", 200)).json();
  assert.equal(apiDemo.mode, "demo");
  assert.equal(apiDemo.tickers.length, 8);
  assert.ok(apiDemo.generatedAt);

  const apiMarketUnauth = await check("/api/market", 401);
  assert.deepEqual(await apiMarketUnauth.json(), { error: "not_connected" });

  const apiMarketDemo = await (await check("/api/market?demo=1", 200)).json();
  assert.equal(apiMarketDemo.mode, "demo");

  const detailChest = await check("/ticker/chest", 200);
  assertCleanOutput(await detailChest.text(), "GET /ticker/chest");
  await check("/ticker/$calves?demo=1", 200);
  await check("/ticker/unknown", 404);
  await check("/privacy", 200);
  await check("/nope", 404);

  // Logout deletes token & workout cache & clears cookie.
  const store = createStore({});
  await store.saveToken("usr_logout_test", { access_token: "abc", user_id: "hevy_logout_u1" });
  await store.put(getHevyUserMapKey("hevy_logout_u1"), "usr_logout_test");
  await store.putJSON(getWorkoutCacheKey("usr_logout_test"), { workouts: [], workoutCount: 0 });
  await store.putJSON(getRecapKey("usr_logout_test"), { title: "Last" });
  const logoutRes = await worker.fetch(
    new Request("https://liftdaq.example/oauth/logout", {
      headers: { Cookie: "liftdaq_sid=usr_logout_test" },
    }),
    {},
    {},
  );
  assert.equal(logoutRes.status, 302);
  assert.equal(logoutRes.headers.get("Location"), "/");
  assert.ok(logoutRes.headers.get("Set-Cookie")?.includes("Max-Age=0"));
  assert.equal(await store.getToken("usr_logout_test"), null);
  assert.equal(await store.get(getHevyUserMapKey("hevy_logout_u1")), null);
  assert.equal(await store.getJSON(getWorkoutCacheKey("usr_logout_test")), null);
  assert.equal(await store.getJSON(getRecapKey("usr_logout_test")), null);

  pass("worker routes (/, /ticker/:sym, /api/market, /api/demo, /privacy, /health, /oauth/logout, 404)");
}

// 8. Round 2: OAuth token record retains user_id, username, profile_pic across initial & refresh.
{
  const initial = normalizeTokenRecord({
    access_token: "tok_init",
    refresh_token: "ref_init",
    expires_in: 3600,
    user_id: "hevy_u_42",
    username: "iron_analyst",
    profile_pic: "https://cdn.example/avatar.png",
  });
  assert.equal(initial.user_id, "hevy_u_42");
  assert.equal(initial.username, "iron_analyst");
  assert.equal(initial.profile_pic, "https://cdn.example/avatar.png");

  // Refresh payload omitting identity fields must preserve previous values.
  const refreshed = normalizeTokenRecord(
    {
      access_token: "tok_next",
      refresh_token: "ref_next",
      expires_in: 3600,
    },
    initial,
  );
  assert.equal(refreshed.user_id, "hevy_u_42");
  assert.equal(refreshed.username, "iron_analyst");
  assert.equal(refreshed.profile_pic, "https://cdn.example/avatar.png");
  pass("oauth normalizeTokenRecord preserves user_id, username, profile_pic");
}

// 9. Round 2: Bailout (demo simulated zero-fetch + live mocked POST /routines + 403 debt ceiling + GET 405).
{
  // Demo simulated: zero fetch calls.
  let demoFetches = 0;
  const demoStore = createStore({});
  const demoRes = await handleBailoutRequest({
    request: new Request("https://liftdaq.example/bailout/calves?demo=1", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "demo=1",
    }),
    env: {},
    store: demoStore,
    rawSymbol: "calves",
    fetchImpl: async () => {
      demoFetches += 1;
      throw new Error("Demo bailout must not call fetch");
    },
  });
  assert.equal(demoRes.status, 200);
  assert.equal(demoFetches, 0, "Demo bailout must not hit fetch");
  const demoHtml = await demoRes.text();
  assert.ok(demoHtml.includes("Liquidity injected. $CALVES has been bailed out."));
  assert.ok(demoHtml.includes("central bank regrets nothing"));
  assert.ok(demoHtml.includes("Liftdaq Bailout — $CALVES"));
  assertCleanOutput(demoHtml, "demo bailout HTML");

  // Live mocked POST /routines.
  const liveStore = createStore({});
  const sid = "usr_bailout_live";
  await liveStore.saveToken(sid, {
    access_token: "tok_secret_bailout_xyz",
    refresh_token: "ref_secret_bailout_xyz",
    expires_at: Date.now() + 3_600_000,
    user_id: "h_bail",
    username: "calf_savior",
  });
  await liveStore.putJSON(TEMPLATES_CACHE_KEY, {
    fetchedAt: new Date().toISOString(),
    muscleById: {
      c_custom: "calves",
      c_std_1: "calves",
      c_std_2: "calves",
      c_cardio: "cardio",
    },
    templates: [
      { id: "c_custom", title: "Custom Calf Hop", type: "weight_reps", primary_muscle_group: "calves", is_custom: true },
      { id: "c_std_1", title: "Seated Calf Raise", type: "weight_reps", primary_muscle_group: "calves", is_custom: false },
      { id: "c_std_2", title: "Standing Calf Raise", type: "weight_reps", primary_muscle_group: "calves", is_custom: false },
      { id: "c_cardio", title: "Treadmill", type: "distance_duration", primary_muscle_group: "cardio", is_custom: false },
    ],
  });

  let postedUrl = null;
  let postedBody = null;
  const mockLiveFetch = async (url, init) => {
    postedUrl = String(url);
    assert.equal(init.method, "POST");
    postedBody = JSON.parse(init.body);
    return new Response(JSON.stringify({ routine: [{ id: "rtn_987" }] }), { status: 201 });
  };

  const liveRes = await handleBailoutRequest({
    request: new Request("https://liftdaq.example/bailout/$CALVES", {
      method: "POST",
      headers: { Cookie: `liftdaq_sid=${sid}` },
    }),
    env: {},
    store: liveStore,
    rawSymbol: "$CALVES",
    fetchImpl: mockLiveFetch,
  });
  assert.equal(liveRes.status, 200);
  assert.ok(postedUrl?.endsWith("/routines"));
  assert.ok(postedBody?.routine, "POST body must wrap payload in { routine: ... }");
  assert.equal(postedBody.routine.title, "Liftdaq Bailout — $CALVES");
  assert.equal(postedBody.routine.folder_id, null);
  assert.equal(postedBody.routine.exercises.length, 3);
  assert.equal(postedBody.routine.exercises[0].exercise_template_id, "c_std_2", "Canonical compound non-custom template preferred");
  assert.equal(postedBody.routine.exercises[0].rest_seconds, 90);
  assert.equal(postedBody.routine.exercises[0].superset_id, null);
  assert.deepEqual(postedBody.routine.exercises[0].sets[0], {
    type: "normal",
    weight_kg: null,
    reps: null,
    rep_range: { start: 8, end: 12 },
  });
  const liveHtml = await liveRes.text();
  assert.ok(liveHtml.includes("Liquidity injected. $CALVES has been bailed out."));
  assert.ok(liveHtml.includes("rtn_987"));
  assert.ok(!liveHtml.includes("tok_secret_bailout_xyz"), "Must never leak tokens");
  assertCleanOutput(liveHtml, "live bailout HTML");

  // 403 debt ceiling special case + sanitized error summary (no secret leak).
  const errRes = await handleBailoutRequest({
    request: new Request("https://liftdaq.example/bailout/calves", {
      method: "POST",
      headers: { Cookie: `liftdaq_sid=${sid}` },
    }),
    env: {},
    store: liveStore,
    rawSymbol: "calves",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          error: "routine_limit_reached",
          message: "Max routines exceeded tok_secret_bailout_xyz Bearer eyJhbGciOiJIUzI1NiJ9.abcdefghij.sig",
        }),
        { status: 403 },
      ),
  });
  assert.equal(errRes.status, 403);
  const errHtml = await errRes.text();
  assert.ok(errHtml.includes("Debt Ceiling"));
  assert.ok(!errHtml.includes("tok_secret_bailout_xyz"));
  assert.ok(!errHtml.includes("eyJhbGciOiJIUzI1NiJ9"));

  // Card / extractRoutineId / cardio routine shape / GET 405 / unknown 404.
  assert.equal(extractRoutineId({ routine: { id: "r1" } }), "r1");
  assert.equal(extractRoutineId({ routine: [{ id: "r2" }] }), "r2");
  const cardioPicked = pickBailoutExercises(findTickerBySymbol("cardio"), [
    { id: "c_cardio", title: "Treadmill", type: "distance_duration", primary_muscle_group: "cardio", is_custom: false },
  ]);
  const cardioRoutine = buildBailoutRoutine(findTickerBySymbol("cardio"), cardioPicked);
  assert.equal(cardioRoutine.exercises[0].sets[0].reps, null);
  assert.equal(cardioRoutine.exercises[0].sets[0].rep_range, null);
  assert.ok(cardioRoutine.exercises[0].notes.length > 0);

  const getBailoutRes = await worker.fetch(new Request("https://liftdaq.example/bailout/calves"), {}, {});
  assert.equal(getBailoutRes.status, 405);
  assert.equal(getBailoutRes.headers.get("Allow"), "POST");

  const unknownBailoutRes = await worker.fetch(
    new Request("https://liftdaq.example/bailout/nope", { method: "POST" }),
    {},
    {},
  );
  assert.equal(unknownBailoutRes.status, 404);

  // Confirm home board demo HTML has bailout button for DELISTED $CALVES.
  const homeDemoRes = await worker.fetch(new Request("https://liftdaq.example/?demo=1"), {}, {});
  const homeDemoHtml = await homeDemoRes.text();
  assert.ok(homeDemoHtml.includes('/bailout/calves?demo=1'));
  assert.ok(homeDemoHtml.includes("Central Bank Bailout (simulated)"));
  assert.ok(homeDemoHtml.includes("POST-CLOSE RECAP"));

  // Verify HevyClientError attaches sanitized upstreamSummary.
  const testClient = createHevyClient({
    env: {},
    store: liveStore,
    userId: sid,
    fetchImpl: async () =>
      new Response(JSON.stringify({ message: "bad request token=supersecret123456" }), { status: 400 }),
  });
  await assert.rejects(
    () => testClient.getWorkout("w_bad"),
    (err) =>
      err instanceof HevyClientError &&
      err.status === 400 &&
      typeof err.upstreamSummary === "string" &&
      err.upstreamSummary.includes("[REDACTED]") &&
      !err.upstreamSummary.includes("supersecret123456"),
  );

  pass("bailout demo (0 fetch), live POST /routines, 403 debt ceiling, cardio notes, GET 405, sanitized errors");
}

// 10. Round 2: Webhook signature verification (ok / bad / unmapped / missing secret).
{
  const secret = "test_webhook_secret_key";
  const sign = (body, key = secret) =>
    `sha256=${createHmac("sha256", key).update(body).digest("hex")}`;

  // Missing secret -> 503 JSON.
  const noSecretRes = await worker.fetch(
    new Request("https://liftdaq.example/webhook/hevy", {
      method: "POST",
      body: JSON.stringify({ type: "workout.created" }),
    }),
    {},
    {},
  );
  assert.equal(noSecretRes.status, 503);
  assert.equal((await noSecretRes.json()).ok, false);

  // Bad signature -> 401 JSON.
  const rawBad = JSON.stringify({ type: "workout.created", workoutId: "w1", userId: "u1" });
  const badSigRes = await worker.fetch(
    new Request("https://liftdaq.example/webhook/hevy", {
      method: "POST",
      headers: { "Hevy-Signature": sign(rawBad, "wrong_secret") },
      body: rawBad,
    }),
    { HEVY_CLIENT_SECRET: secret },
    {},
  );
  assert.equal(badSigRes.status, 401);
  assert.equal((await badSigRes.json()).error, "invalid_signature");

  // Valid signature, unmapped user -> 200 unmapped.
  const rawUnmapped = JSON.stringify({ type: "workout.created", workoutId: "w1", userId: "unknown_user_99" });
  const unmappedRes = await worker.fetch(
    new Request("https://liftdaq.example/webhook/hevy", {
      method: "POST",
      headers: { "Hevy-Signature": sign(rawUnmapped) },
      body: rawUnmapped,
    }),
    { HEVY_CLIENT_SECRET: secret },
    {},
  );
  assert.equal(unmappedRes.status, 200);
  assert.deepEqual(await unmappedRes.json(), { ok: true, unmapped: true });

  // Valid signature, unknown event type -> 200 ignored.
  const rawIgnored = JSON.stringify({ type: "routine.updated", userId: "u1" });
  const ignoredRes = await worker.fetch(
    new Request("https://liftdaq.example/webhook/hevy", {
      method: "POST",
      headers: { "Hevy-Signature": sign(rawIgnored) },
      body: rawIgnored,
    }),
    { HEVY_CLIENT_SECRET: secret },
    {},
  );
  assert.equal(ignoredRes.status, 200);
  assert.deepEqual(await ignoredRes.json(), { ok: true, ignored: true });

  // Valid signature, mapped user -> invalidates cache, handles recap gracefully (even without network).
  const whStore = createStore({});
  await whStore.saveToken("usr_wh_1", {
    access_token: "tok_wh",
    expires_at: Date.now() + 3_600_000,
    user_id: "hevy_wh_1",
  });
  await whStore.put(getHevyUserMapKey("hevy_wh_1"), "usr_wh_1");
  await whStore.putJSON(getWorkoutCacheKey("usr_wh_1"), { workouts: [], workoutCount: 0 });
  await whStore.putJSON(TEMPLATES_CACHE_KEY, {
    muscleById: { tpl_legs: "quadriceps" },
    templates: [],
  });

  // Exercise full webhook handler with mocked fetch to verify recap storage.
  const { handleHevyWebhook } = await import("../src/webhook.js");
  const rawCreated = JSON.stringify({ type: "workout.created", workoutId: "wk_42", userId: "hevy_wh_1" });
  const okRes = await handleHevyWebhook({
    request: new Request("https://liftdaq.example/webhook/hevy", {
      method: "POST",
      headers: { "Hevy-Signature": sign(rawCreated) },
      body: rawCreated,
    }),
    env: { HEVY_CLIENT_SECRET: secret },
    store: whStore,
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          id: "wk_42",
          title: "Leg Day Redemption",
          start_time: "2026-12-22T18:00:00Z",
          exercises: [
            {
              exercise_template_id: "tpl_legs",
              sets: [
                { type: "warmup", weight_kg: 60, reps: 10 },
                { type: "normal", weight_kg: 100, reps: 8 },
                { type: "normal", weight_kg: 100, reps: 8 },
              ],
            },
          ],
        }),
        { status: 200 },
      ),
  });
  assert.equal(okRes.status, 200);
  assert.deepEqual(await okRes.json(), { ok: true, recap: true });
  assert.equal(await whStore.getJSON(getWorkoutCacheKey("usr_wh_1")), null, "Workout cache must be invalidated");
  const savedRecap = await whStore.getJSON(getRecapKey("usr_wh_1"));
  assert.equal(savedRecap.title, "Leg Day Redemption");
  assert.equal(savedRecap.totalSets, 2);
  assert.equal(savedRecap.tonnageKg, 1600);
  assert.equal(savedRecap.topTicker, "$LEGS");
  assert.ok(savedRecap.headline.includes("$LEGS"));

  pass("webhook HMAC-SHA256 verification (503 missing, 401 bad, 200 unmapped/ignored, 200 recap stored)");
}

// 11. Round 2: Shareholder card (/card & /card.svg).
{
  const cardHtmlRes = await worker.fetch(new Request("https://liftdaq.example/card?demo=1"), {}, {});
  assert.equal(cardHtmlRes.status, 200);
  assert.equal(cardHtmlRes.headers.get("Cache-Control"), "public, max-age=60");
  const cardHtml = await cardHtmlRes.text();
  assert.ok(cardHtml.includes("/card.svg?demo=1"));
  assert.ok(cardHtml.includes("demo_shareholder"));
  assert.ok(cardHtml.includes("readonly"));
  assertCleanOutput(cardHtml, "GET /card?demo=1");

  const cardSvgRes = await worker.fetch(new Request("https://liftdaq.example/card.svg?demo=1"), {}, {});
  assert.equal(cardSvgRes.status, 200);
  assert.ok(cardSvgRes.headers.get("Content-Type")?.includes("image/svg+xml"));
  const svg = await cardSvgRes.text();
  assert.ok(svg.includes('width="1200" height="630"'));
  assert.ok(svg.includes("SHAREHOLDER STATEMENT"));
  assert.ok(svg.includes("demo_shareholder"));
  assert.ok(svg.includes("$CALVES"));
  assert.ok(svg.includes("$CHEST"));
  assert.ok(svg.includes("liftdaq.weihao-dev.workers.dev"));
  assertCleanOutput(svg, "GET /card.svg?demo=1");

  // Live card escapes username & sets no-store.
  const cardStore = createStore({});
  await cardStore.saveToken("usr_card_1", {
    access_token: "tok_card",
    username: 'lift<er>&"pro"',
    expires_at: Date.now() + 3_600_000,
  });
  await cardStore.putJSON(getWorkoutCacheKey("usr_card_1"), { workouts: [], workoutCount: 0 });
  const liveSvgRes = await worker.fetch(
    new Request("https://liftdaq.example/card.svg", {
      headers: { Cookie: "liftdaq_sid=usr_card_1" },
    }),
    {},
    {},
  );
  assert.equal(liveSvgRes.status, 200);
  assert.equal(liveSvgRes.headers.get("Cache-Control"), "no-store");
  const liveSvg = await liveSvgRes.text();
  assert.ok(liveSvg.includes("lift&lt;er&gt;&amp;&quot;pro&quot;"));
  assert.ok(!liveSvg.includes('lift<er>&"pro"'));

  pass("shareholder card (/card HTML, /card.svg XML, escaping, cache headers)");
}

// 12. Round 2: Technical Analysis Desk (Pareto frontier + /analysis route).
{
  const frontier = computeParetoFrontier([
    { weight: 100, reps: 5 }, // on frontier
    { weight: 90, reps: 5 },  // dominated by (100, 5)
    { weight: 100, reps: 3 }, // dominated by (100, 5)
    { weight: 80, reps: 10 }, // on frontier
    { weight: 80, reps: 8 },  // dominated by (80, 10)
    { weight: 120, reps: 1 }, // on frontier
  ]);
  assert.deepEqual(
    frontier.map((p) => [p.weight, p.reps]),
    [
      [120, 1],
      [100, 5],
      [80, 10],
    ],
  );

  const synthAnalysis = computeAnalysis({
    templateMuscleById: { tpl_sq: "quadriceps" },
    workouts: [
      {
        start_time: daysAgoIso(2),
        exercises: [
          {
            exercise_template_id: "tpl_sq",
            sets: [
              { type: "warmup", weight_kg: 60, reps: 10 },
              { type: "normal", weight_kg: 120, reps: 2 },
              { type: "normal", weight_kg: 100, reps: 5 },
              { type: "normal", weight_kg: 90, reps: 5 },
              { type: "normal", weight_kg: 80, reps: 12 },
            ],
          },
        ],
      },
    ],
  });
  assert.equal(synthAnalysis.topTicker.symbol, "$LEGS");
  assert.equal(synthAnalysis.topTicker.setCount, 4, "Warmup must be excluded");
  assert.equal(synthAnalysis.topTicker.frontierCount, 3);
  assert.equal(synthAnalysis.topTicker.maxWeight, 120);
  assert.ok(synthAnalysis.topTicker.liquidityGap.includes("desert"), "Expected rep-range gap label");

  const { workouts, templateMuscleById } = getDemoWorkouts();
  assert.ok(workouts.length >= 150);
  assert.ok(Object.keys(templateMuscleById).length >= 10);

  const analysisRes = await worker.fetch(new Request("https://liftdaq.example/analysis?demo=1&ticker=LEGS"), {}, {});
  assert.equal(analysisRes.status, 200);
  const analysisHtml = await analysisRes.text();
  assert.ok(analysisHtml.includes("TECHNICAL ANALYSIS DESK"));
  assert.ok(analysisHtml.includes("The frontier is where your excuses run out."));
  assert.ok(analysisHtml.includes("analysis-svg"));
  assert.ok(analysisHtml.includes("iso-e1RM") || analysisHtml.includes("e1RM"));
  assertCleanOutput(analysisHtml, "GET /analysis?demo=1&ticker=LEGS");

  // Empty live account -> desk closed notice.
  const emptyStore = createStore({});
  await emptyStore.saveToken("usr_empty_analysis", {
    access_token: "tok_empty",
    expires_at: Date.now() + 3_600_000,
  });
  await emptyStore.putJSON(getWorkoutCacheKey("usr_empty_analysis"), { workouts: [], workoutCount: 0 });
  const emptyAnalysisRes = await worker.fetch(
    new Request("https://liftdaq.example/analysis", {
      headers: { Cookie: "liftdaq_sid=usr_empty_analysis" },
    }),
    {},
    {},
  );
  assert.equal(emptyAnalysisRes.status, 200);
  const emptyHtml = await emptyAnalysisRes.text();
  assert.ok(emptyHtml.includes("Desk Closed"));
  assert.ok(emptyHtml.includes("/analysis?demo=1"));

  pass("technical analysis desk (Pareto frontier, liquidity gaps, /analysis demo & empty live)");
}

console.log("\nALL SMOKE CHECKS PASSED");
