/**
 * Central Bank Bailout handler (POST /bailout/:symbol).
 *
 * Writes a non-destructive recovery routine to Hevy in live mode, or renders
 * a simulated bailout confirmation with zero network calls in demo mode.
 */

import { HevyClientError, createHevyClient } from "./hevy.js";
import { loadTemplates } from "./live.js";
import { MUSCLE_TO_SYMBOL, findTickerBySymbol } from "./market.js";
import { OAuthError, getSessionId } from "./oauth.js";
import { renderBailoutResultPage, renderNotFoundPage, renderNoticePage } from "./pages/home.js";

const BAILOUT_NOTES =
  "Emergency liquidity facility. Non-destructive: existing routines were not modified. — Liftdaq Central Bank";

const CARDIO_EXERCISE_NOTE =
  "Zone 2 bailout session: 15–20 minutes continuous. Duration is not represented in the routine set schema; log time directly in Hevy.";

const DEMO_TEMPLATES_BY_SYMBOL = Object.freeze({
  $CHEST: [
    { id: "demo_bench", title: "Bench Press (Barbell)", type: "weight_reps", primary_muscle_group: "chest", is_custom: false },
    { id: "demo_incline_db", title: "Incline Bench Press (Dumbbell)", type: "weight_reps", primary_muscle_group: "chest", is_custom: false },
    { id: "demo_cable_fly", title: "Cable Fly Crossovers", type: "weight_reps", primary_muscle_group: "chest", is_custom: false },
  ],
  $BACK: [
    { id: "demo_row", title: "Bent Over Row (Barbell)", type: "weight_reps", primary_muscle_group: "upper_back", is_custom: false },
    { id: "demo_pulldown", title: "Lat Pulldown (Cable)", type: "weight_reps", primary_muscle_group: "lats", is_custom: false },
    { id: "demo_seated_row", title: "Seated Cable Row", type: "weight_reps", primary_muscle_group: "upper_back", is_custom: false },
    { id: "demo_face_pull", title: "Face Pull", type: "weight_reps", primary_muscle_group: "upper_back", is_custom: false },
  ],
  $LEGS: [
    { id: "demo_squat", title: "Squat (Barbell)", type: "weight_reps", primary_muscle_group: "quadriceps", is_custom: false },
    { id: "demo_rdl", title: "Romanian Deadlift (Barbell)", type: "weight_reps", primary_muscle_group: "hamstrings", is_custom: false },
    { id: "demo_leg_press", title: "Leg Press (Machine)", type: "weight_reps", primary_muscle_group: "quadriceps", is_custom: false },
    { id: "demo_lunge", title: "Walking Lunge (Dumbbell)", type: "weight_reps", primary_muscle_group: "glutes", is_custom: false },
  ],
  $CALVES: [
    { id: "demo_calf_stand", title: "Standing Calf Raise (Machine)", type: "weight_reps", primary_muscle_group: "calves", is_custom: false },
    { id: "demo_calf_seat", title: "Seated Calf Raise", type: "weight_reps", primary_muscle_group: "calves", is_custom: false },
    { id: "demo_calf_single", title: "Single Leg Standing Calf Raise", type: "reps_only", primary_muscle_group: "calves", is_custom: false },
  ],
  $ARMS: [
    { id: "demo_curl", title: "Bicep Curl (Barbell)", type: "weight_reps", primary_muscle_group: "biceps", is_custom: false },
    { id: "demo_pushdown", title: "Triceps Pushdown", type: "weight_reps", primary_muscle_group: "triceps", is_custom: false },
    { id: "demo_hammer", title: "Hammer Curl (Dumbbell)", type: "weight_reps", primary_muscle_group: "biceps", is_custom: false },
    { id: "demo_oh_ext", title: "Overhead Triceps Extension (Cable)", type: "weight_reps", primary_muscle_group: "triceps", is_custom: false },
  ],
  $SHOULDERS: [
    { id: "demo_ohp", title: "Overhead Press (Barbell)", type: "weight_reps", primary_muscle_group: "shoulders", is_custom: false },
    { id: "demo_lat_raise", title: "Lateral Raise (Dumbbell)", type: "weight_reps", primary_muscle_group: "shoulders", is_custom: false },
    { id: "demo_rear_delt", title: "Reverse Fly (Machine)", type: "weight_reps", primary_muscle_group: "shoulders", is_custom: false },
  ],
  $CORE: [
    { id: "demo_cable_crunch", title: "Cable Crunch", type: "weight_reps", primary_muscle_group: "abdominals", is_custom: false },
    { id: "demo_leg_raise", title: "Hanging Leg Raise", type: "reps_only", primary_muscle_group: "abdominals", is_custom: false },
    { id: "demo_ab_wheel", title: "Ab Wheel", type: "reps_only", primary_muscle_group: "abdominals", is_custom: false },
  ],
  $CARDIO: [
    { id: "demo_treadmill", title: "Treadmill", type: "distance_duration", primary_muscle_group: "cardio", is_custom: false },
    { id: "demo_bike", title: "Stationary Bike", type: "distance_duration", primary_muscle_group: "cardio", is_custom: false },
    { id: "demo_rowing", title: "Rowing Machine", type: "distance_duration", primary_muscle_group: "cardio", is_custom: false },
  ],
});

const PREFERRED_KEYWORDS = [
  "squat",
  "bench press",
  "deadlift",
  "overhead press",
  "bent over row",
  "lat pulldown",
  "pull up",
  "standing calf raise",
  "seated calf raise",
  "calf raise",
  "romanian deadlift",
  "leg press",
  "bicep curl",
  "barbell curl",
  "triceps pushdown",
  "lateral raise",
  "cable crunch",
  "hanging leg raise",
  "treadmill",
  "rowing machine",
  "stationary bike",
  "cycling",
  "running",
];

function keywordScore(title) {
  const lower = String(title || "").toLowerCase();
  for (let i = 0; i < PREFERRED_KEYWORDS.length; i++) {
    if (lower.includes(PREFERRED_KEYWORDS[i])) {
      return PREFERRED_KEYWORDS.length - i;
    }
  }
  return 0;
}

/**
 * Deterministically picks 3–4 exercise templates mapped to `ticker.symbol`.
 * Prefers non-custom templates, weight_reps/reps_only (for non-cardio),
 * well-known compound names, then alphabetical title order.
 */
export function pickBailoutExercises(ticker, templates, maxCount = 4) {
  if (!ticker || !Array.isArray(templates)) return [];
  const isCardio = ticker.symbol === "$CARDIO";

  const matched = templates.filter((tpl) => {
    if (!tpl || typeof tpl !== "object" || !tpl.id) return false;
    const muscle = typeof tpl.primary_muscle_group === "string"
      ? tpl.primary_muscle_group.trim().toLowerCase()
      : "";
    return MUSCLE_TO_SYMBOL[muscle] === ticker.symbol;
  });

  matched.sort((a, b) => {
    // 1. Prefer non-custom templates.
    const customDiff = (a.is_custom ? 1 : 0) - (b.is_custom ? 1 : 0);
    if (customDiff !== 0) return customDiff;

    // 2. Prefer weight_reps / reps_only types for resistance tickers.
    if (!isCardio) {
      const aOk = a.type === "weight_reps" || a.type === "reps_only" ? 0 : 1;
      const bOk = b.type === "weight_reps" || b.type === "reps_only" ? 0 : 1;
      if (aOk !== bOk) return aOk - bOk;
    }

    // 3. Prefer well-known canonical/compound names.
    const kwDiff = keywordScore(b.title) - keywordScore(a.title);
    if (kwDiff !== 0) return kwDiff;

    // 4. Deterministic alphabetical tie-breaker.
    const titleDiff = String(a.title || "").localeCompare(String(b.title || ""), "en", {
      sensitivity: "base",
    });
    if (titleDiff !== 0) return titleDiff;
    return String(a.id).localeCompare(String(b.id), "en");
  });

  return matched.slice(0, maxCount);
}

/**
 * Builds the Hevy POST /routines inner payload (`{ title, folder_id, notes, exercises }`).
 */
export function buildBailoutRoutine(ticker, exercises) {
  const isCardio = ticker.symbol === "$CARDIO";
  const mappedExercises = exercises.map((tpl) => {
    if (isCardio) {
      return {
        exercise_template_id: tpl.id,
        superset_id: null,
        rest_seconds: 90,
        notes: CARDIO_EXERCISE_NOTE,
        sets: [
          {
            type: "normal",
            weight_kg: null,
            reps: null,
            rep_range: null,
          },
        ],
      };
    }

    return {
      exercise_template_id: tpl.id,
      superset_id: null,
      rest_seconds: 90,
      notes: null,
      sets: [
        { type: "normal", weight_kg: null, reps: null, rep_range: { start: 8, end: 12 } },
        { type: "normal", weight_kg: null, reps: null, rep_range: { start: 8, end: 12 } },
        { type: "normal", weight_kg: null, reps: null, rep_range: { start: 8, end: 12 } },
      ],
    };
  });

  return {
    title: `Liftdaq Bailout — ${ticker.symbol}`,
    folder_id: null,
    notes: BAILOUT_NOTES,
    exercises: mappedExercises,
  };
}

/**
 * Tolerantly extracts the created routine id from Hevy POST /routines responses.
 */
export function extractRoutineId(response) {
  if (!response || typeof response !== "object") return null;
  if (response.routine) {
    if (Array.isArray(response.routine)) {
      const first = response.routine[0];
      return first && typeof first === "object" && first.id ? String(first.id) : null;
    }
    if (typeof response.routine === "object" && response.routine.id) {
      return String(response.routine.id);
    }
  }
  return response.id ? String(response.id) : null;
}

function summarizeExercisesForView(ticker, exercises) {
  const isCardio = ticker.symbol === "$CARDIO";
  return exercises.map((tpl) => ({
    title: tpl.title || tpl.id,
    prescription: isCardio ? "1 session (log duration in Hevy)" : "3 sets × 8–12 reps · 90s rest",
    note: isCardio ? CARDIO_EXERCISE_NOTE : "",
  }));
}

function htmlNoticeResponse(html, status, extraHeaders = {}) {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

/**
 * Handles POST /bailout/:symbol.
 */
export async function handleBailoutRequest({
  request,
  env,
  store,
  rawSymbol,
  fetchImpl = fetch,
}) {
  const url = new URL(request.url);
  const ticker = findTickerBySymbol(rawSymbol);
  if (!ticker || rawSymbol.includes("/")) {
    return htmlNoticeResponse(renderNotFoundPage(url.pathname), 404);
  }

  let formParams = new URLSearchParams();
  try {
    const bodyText = await request.text();
    if (bodyText) {
      formParams = new URLSearchParams(bodyText);
    }
  } catch {
    // Empty/unreadable form body falls back to query params.
  }

  const wantDemo = url.searchParams.get("demo") === "1" || formParams.get("demo") === "1";
  const sessionId = getSessionId(request);
  const token = sessionId ? await store.getToken(sessionId) : null;
  const connected = Boolean(token && token.access_token);

  if (wantDemo || !connected) {
    const demoTemplates = DEMO_TEMPLATES_BY_SYMBOL[ticker.symbol] || DEMO_TEMPLATES_BY_SYMBOL.$CALVES;
    const picked = pickBailoutExercises(ticker, demoTemplates, 4);
    const routine = buildBailoutRoutine(ticker, picked);
    const slug = encodeURIComponent(ticker.slug.toLowerCase());

    return htmlNoticeResponse(
      renderBailoutResultPage({
        simulated: true,
        ticker,
        connected,
        routineTitle: routine.title,
        routineNotes: routine.notes,
        routineId: null,
        exercises: summarizeExercisesForView(ticker, picked),
        message: `Liquidity injected. ${ticker.symbol} has been bailed out. (Demo feed — no routine was written. The central bank regrets nothing.)`,
        boardHref: "/?demo=1",
        tickerHref: `/ticker/${slug}?demo=1`,
      }),
      200,
    );
  }

  const slug = encodeURIComponent(ticker.slug.toLowerCase());
  const client = createHevyClient({ env, store, userId: sessionId, fetchImpl });

  try {
    const { templates } = await loadTemplates({ client, store });
    const picked = pickBailoutExercises(ticker, templates, 4);
    if (picked.length === 0) {
      return htmlNoticeResponse(
        renderNoticePage({
          status: 422,
          code: "422 // NO ELIGIBLE ASSETS",
          title: `Cannot Bail Out ${ticker.symbol}`,
          message: `No exercise templates in your Hevy catalog map to ${ticker.symbol}.`,
          details: [
            "No routine was written to your account.",
            "Try refreshing your feed or inspect the simulated bailout in demo mode.",
          ],
          ctaHref: `/ticker/${slug}`,
          ctaLabel: `Back to ${ticker.symbol}`,
        }),
        422,
      );
    }

    const routine = buildBailoutRoutine(ticker, picked);
    const response = await client.createRoutine(routine);
    const routineId = extractRoutineId(response);

    return htmlNoticeResponse(
      renderBailoutResultPage({
        simulated: false,
        ticker,
        connected: true,
        routineTitle: routine.title,
        routineNotes: routine.notes,
        routineId,
        exercises: summarizeExercisesForView(ticker, picked),
        message: `Liquidity injected. ${ticker.symbol} has been bailed out.`,
        boardHref: "/",
        tickerHref: `/ticker/${slug}`,
      }),
      200,
    );
  } catch (err) {
    if (err instanceof OAuthError && err.status === 401) {
      return htmlNoticeResponse(
        renderNoticePage({
          status: 401,
          code: "401 // SESSION EXPIRED",
          title: "Reconnect Your Hevy Feed",
          message: "Your Hevy access token could not be refreshed for this bailout.",
          details: ["Reconnect via /oauth/authorize and retry."],
          ctaHref: "/oauth/authorize",
          ctaLabel: "Reconnect Hevy",
        }),
        401,
      );
    }

    if (err instanceof HevyClientError) {
      const status = err.status >= 400 && err.status < 600 ? err.status : 502;
      if (status === 401) {
        return htmlNoticeResponse(
          renderNoticePage({
            status: 401,
            code: "401 // SESSION EXPIRED",
            title: "Reconnect Your Hevy Feed",
            message: "Hevy rejected your session token while issuing the bailout routine.",
            details: err.upstreamSummary ? [`Upstream summary: ${err.upstreamSummary}`] : [],
            ctaHref: "/oauth/authorize",
            ctaLabel: "Reconnect Hevy",
          }),
          401,
        );
      }

      if (status === 403) {
        const details = [
          `Upstream status: HTTP 403`,
          "Hevy free accounts cap total saved routines. Delete an unused routine in Hevy or upgrade to expand the ceiling, then retry.",
        ];
        if (err.upstreamSummary) {
          details.push(`Upstream summary: ${err.upstreamSummary}`);
        }
        return htmlNoticeResponse(
          renderNoticePage({
            status: 403,
            code: "403 // DEBT CEILING REACHED",
            title: "Treasury Hit Its Debt Ceiling",
            message: `The central bank tried to inject liquidity into ${ticker.symbol}, but Hevy blocked the routine write (HTTP 403 — routine limit reached).`,
            details,
            ctaHref: `/ticker/${slug}`,
            ctaLabel: `Back to ${ticker.symbol}`,
          }),
          403,
        );
      }

      const details = [`Upstream status: HTTP ${status}`];
      if (err.upstreamSummary) {
        details.push(`Upstream summary: ${err.upstreamSummary}`);
      }
      return htmlNoticeResponse(
        renderNoticePage({
          status,
          code: `${status} // BAILOUT FAILED`,
          title: "Bailout Facility Rejected",
          message: `Hevy returned HTTP ${status} while creating the routine for ${ticker.symbol}.`,
          details,
          ctaHref: `/ticker/${slug}`,
          ctaLabel: `Back to ${ticker.symbol}`,
        }),
        status,
      );
    }

    return htmlNoticeResponse(
      renderNoticePage({
        status: 502,
        code: "502 // BAILOUT ERROR",
        title: "Bailout Desk Unavailable",
        message: "An unexpected error occurred while contacting Hevy.",
        details: ["No confirmation was received. Check your Hevy app before retrying."],
        ctaHref: `/ticker/${slug}`,
        ctaLabel: `Back to ${ticker.symbol}`,
      }),
      502,
    );
  }
}

/**
 * Handles GET/HEAD on /bailout/*.
 */
export function handleBailoutMethodNotAllowed(rawSymbol = "") {
  const ticker = findTickerBySymbol(rawSymbol);
  const label = ticker ? ticker.symbol : "this ticker";
  return htmlNoticeResponse(
    renderNoticePage({
      status: 405,
      code: "405 // METHOD NOT ALLOWED",
      title: "POST Required for Bailout",
      message: `Triggering a Central Bank Bailout for ${label} requires a POST form submission from the market board or ticker page.`,
      details: ["GET requests never trigger bailouts or write routines."],
      ctaHref: ticker ? `/ticker/${encodeURIComponent(ticker.slug.toLowerCase())}` : "/",
      ctaLabel: ticker ? `Open ${ticker.symbol}` : "Back to Market Watch",
    }),
    405,
    { Allow: "POST" },
  );
}
