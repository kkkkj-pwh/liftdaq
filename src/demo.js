/**
 * Deterministic demo market data generator for Liftdaq.
 *
 * Synthesizes 26 weeks (~200 workouts) of training history anchored to the
 * current UTC week start and feeds it through the exact same `buildMarket`
 * engine used for live Hevy accounts.
 *
 * Stories:
 *   $CHEST     — steady climb, concentrated on Mondays
 *   $BACK      — quiet compounder
 *   $LEGS      — volatile moonshot followed by a ~30% correction
 *   $ARMS      — Friday pump, modest upward drift
 *   $SHOULDERS — range-bound flat
 *   $CORE      — boring flat consistency dividend
 *   $CALVES    — trained early then zero volume last 6+ weeks -> DELISTED
 *   $CARDIO    — zero workouts -> NEVER LISTED
 */

import { buildMarket, startOfWeekUtc } from "./market.js";

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const TOTAL_WEEKS = 26;
const BASE_SEED = 0x4c494654; // "LIFT"

const DEMO_TEMPLATE_MUSCLE_BY_ID = Object.freeze({
  tpl_bench: "chest",
  tpl_incline: "chest",
  tpl_row: "upper_back",
  tpl_pulldown: "lats",
  tpl_deadlift: "lower_back",
  tpl_squat: "quadriceps",
  tpl_rdl: "hamstrings",
  tpl_calf_raise: "calves",
  tpl_curl: "biceps",
  tpl_tricep: "triceps",
  tpl_ohp: "shoulders",
  tpl_lateral: "shoulders",
  tpl_plank: "abdominals",
  tpl_treadmill: "cardio",
});

function createRng(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeSets(count, weightKg, reps, rng, jitter = 0.04) {
  const sets = [];
  if (count >= 2) {
    sets.push({
      type: "warmup",
      weight_kg: Math.round(weightKg * 0.5),
      reps: Math.max(5, reps),
    });
  }
  for (let i = 0; i < count; i++) {
    const w = Math.max(5, Math.round(weightKg * (1 + (rng() - 0.5) * jitter)));
    const r = Math.max(1, Math.round(reps + (rng() - 0.5) * 1.2));
    sets.push({
      type: i === count - 1 && rng() < 0.2 ? "failure" : "normal",
      weight_kg: w,
      reps: r,
    });
  }
  return sets;
}

function makeBodyweightCoreSets(count, durationSec) {
  const sets = [];
  for (let i = 0; i < count; i++) {
    sets.push({
      type: "normal",
      weight_kg: null,
      reps: null,
      duration_seconds: durationSec,
      distance_meters: null,
    });
  }
  return sets;
}

/**
 * Generates deterministic demo workouts ending in the week containing `nowMs`.
 *
 * Offset map from Monday (0=Mon .. 6=Sun). Note: we keep current-week workouts
 * on Monday..current UTC weekday so timestamps never land in the future.
 */
function generateDemoWorkouts(weekStartMs, nowMs) {
  const rng = createRng(BASE_SEED);
  const firstWeekStart = weekStartMs - (TOTAL_WEEKS - 1) * WEEK_MS;
  const workouts = [];
  let seq = 1;

  const pushWorkout = (weekIdx, dayOffset, hourUtc, title, exercises) => {
    const rawTs = firstWeekStart + weekIdx * WEEK_MS + dayOffset * DAY_MS + hourUtc * 3_600_000;
    // Clamp current-week sessions so none appear in the future.
    const ts = rawTs > nowMs ? nowMs - Math.floor((seq % 6 + 1) * 3_600_000) : rawTs;
    workouts.push({
      id: `demo_wk_${seq++}`,
      title,
      start_time: new Date(ts).toISOString(),
      exercises,
    });
  };

  for (let w = 0; w < TOTAL_WEEKS; w++) {
    const progress = w / (TOTAL_WEEKS - 1); // 0 -> 1

    // 1. $CHEST — steady climb, strongly concentrated on Mondays (dayOffset 0).
    const chestWeight = 78 + progress * 18;
    const chestSetsMain = 4 + (w >= 14 ? 1 : 0);
    pushWorkout(w, 0, 12, "International Chest Day", [
      {
        exercise_template_id: "tpl_bench",
        title: "Bench Press (Barbell)",
        sets: makeSets(chestSetsMain, chestWeight, 8, rng, 0.025),
      },
      {
        exercise_template_id: "tpl_incline",
        title: "Incline Dumbbell Press",
        sets: makeSets(3, chestWeight * 0.72, 10, rng, 0.025),
      },
    ]);
    // Secondary chest session ~every third week to keep Monday share >= 65% and final week steady.
    if (w % 3 === 0 || w === TOTAL_WEEKS - 1) {
      pushWorkout(w, 3, 17, "Upper Maintenance", [
        {
          exercise_template_id: "tpl_bench",
          title: "Bench Press (Barbell)",
          sets: makeSets(2, chestWeight * 0.92, 8, rng, 0.02),
        },
        {
          exercise_template_id: "tpl_ohp",
          title: "Overhead Press (Barbell)",
          sets: makeSets(2, 50 + (rng() - 0.5) * 2, 8, rng, 0.03),
        },
      ]);
    }

    // 2. $BACK — quiet compounder, steady progression every week (Tue + Sat).
    const backWeight = 72 + progress * 20;
    pushWorkout(w, 1, 13, "Pull — Primary", [
      {
        exercise_template_id: "tpl_row",
        title: "Bent Over Row (Barbell)",
        sets: makeSets(4, backWeight, 9, rng, 0.02),
      },
      {
        exercise_template_id: "tpl_pulldown",
        title: "Lat Pulldown",
        sets: makeSets(3, backWeight * 0.8, 10, rng, 0.02),
      },
    ]);
    pushWorkout(w, 5, 10, "Posterior Chain", [
      {
        exercise_template_id: "tpl_deadlift",
        title: "Deadlift (Barbell)",
        sets: makeSets(3, 115 + progress * 22, 5, rng, 0.02),
      },
    ]);

    // 3. $LEGS — volatile moonshot weeks 0..20, then ~30-35% correction weeks 21..25.
    let legMultiplier;
    if (w <= 20) {
      const surge = 1 + (w / 20) * 0.42;
      const swing = (w % 2 === 0 ? 0.14 : -0.1) * (rng() * 0.6 + 0.7);
      legMultiplier = Math.max(0.82, surge + swing);
    } else if (w === 21) {
      legMultiplier = 1.32;
    } else if (w === 22) {
      legMultiplier = 1.18;
    } else if (w === 23) {
      legMultiplier = 1.06;
    } else if (w === 24) {
      legMultiplier = 0.98;
    } else {
      legMultiplier = 0.92;
    }

    const legWeight = 95 * legMultiplier;
    const legSets = w >= 24 ? 3 : 4;
    const legExercises = [
      {
        exercise_template_id: "tpl_squat",
        title: "Squat (Barbell)",
        sets: makeSets(legSets, legWeight, w >= 24 ? 7 : 8, rng, 0.04),
      },
      {
        exercise_template_id: "tpl_rdl",
        title: "Romanian Deadlift",
        sets: makeSets(3, legWeight * 0.78, 8, rng, 0.04),
      },
    ];

    // $CALVES trained in weeks 0..17 only -> zero volume last 8 weeks (DELISTED).
    if (w <= 17) {
      legExercises.push({
        exercise_template_id: "tpl_calf_raise",
        title: "Standing Calf Raise",
        sets: makeSets(3, 62 + rng() * 8, 12, rng, 0.04),
      });
    }

    pushWorkout(w, 2, 18, "Legs & Volatility", legExercises);

    // 4. $ARMS — Friday pump, modest upward trend.
    const armsWeight = 30 + progress * 5.5;
    pushWorkout(w, 4, 16, "Friday Arm Pump", [
      {
        exercise_template_id: "tpl_curl",
        title: "Barbell Curl",
        sets: makeSets(4, armsWeight, 10, rng, 0.05),
      },
      {
        exercise_template_id: "tpl_tricep",
        title: "Triceps Pushdown",
        sets: makeSets(4, armsWeight * 0.9, 12, rng, 0.05),
      },
    ]);

    // 5. $SHOULDERS — range-bound flat.
    const shldWeight = 48 + Math.sin(w * 0.85) * 2.0;
    pushWorkout(w, 3, 12, "Deltoid Consolidation", [
      {
        exercise_template_id: "tpl_lateral",
        title: "Lateral Raise (Dumbbell)",
        sets: makeSets(4, 12 + Math.cos(w * 0.7) * 0.8, 12, rng, 0.03),
      },
      {
        exercise_template_id: "tpl_ohp",
        title: "Overhead Press (Barbell)",
        sets: makeSets(3, shldWeight, 8, rng, 0.025),
      },
    ]);

    // 6. $CORE — boring flat consistency dividend every single week.
    const plankSec = w === 10 ? 75 : w === 25 ? 58 : 60;
    pushWorkout(w, 0, 13, "Core Stability", [
      {
        exercise_template_id: "tpl_plank",
        title: "Plank",
        sets: makeBodyweightCoreSets(4, plankSec),
      },
    ]);

    // Extra active recovery / accessory sessions on some Sundays to reach ~200 workouts.
    if (w % 3 === 0 || w % 5 === 0) {
      pushWorkout(w, 6, 11, "Sunday Accessory Desk", [
        {
          exercise_template_id: "tpl_pulldown",
          title: "Lat Pulldown",
          sets: makeSets(2, backWeight * 0.72, 12, rng, 0.04),
        },
        {
          exercise_template_id: "tpl_curl",
          title: "Cable Curl",
          sets: makeSets(2, armsWeight * 0.78, 12, rng, 0.04),
        },
      ]);
    }

    // $CARDIO intentionally has zero workouts -> NEVER LISTED.
  }

  return workouts;
}

let cachedWeekStart = null;
let cachedDataset = null;

function getOrBuildDemoMarket(nowInput) {
  const nowMs =
    typeof nowInput === "number"
      ? nowInput
      : nowInput
        ? Date.parse(String(nowInput))
        : Date.now();
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  // Anchor to the last completed week so demo workouts are never in the future.
  const weekStartMs = startOfWeekUtc(safeNowMs) - WEEK_MS;

  // Only memoize for the default "current time" call.
  if (!nowInput && cachedDataset && cachedWeekStart === weekStartMs) {
    return cachedDataset;
  }

  // Anchor synthetic timestamps inside the current week cleanly so demo is
  // deterministic across requests during the same UTC week.
  const deterministicNowMs = weekStartMs + 5 * DAY_MS + 18 * 3_600_000; // Sat 18:00 UTC
  const effectiveNowMs = nowInput ? safeNowMs : deterministicNowMs;

  const workouts = generateDemoWorkouts(weekStartMs, effectiveNowMs);
  const market = buildMarket({
    workouts,
    templateMuscleById: DEMO_TEMPLATE_MUSCLE_BY_ID,
    now: effectiveNowMs,
    mode: "demo",
  });

  if (!nowInput) {
    cachedWeekStart = weekStartMs;
    cachedDataset = market;
  }
  return market;
}

/**
 * Returns deterministic demo workouts and template muscle mapping from the
 * same generator used by `getDemoMarketData`.
 */
export function getDemoWorkouts({ now } = {}) {
  const nowMs =
    typeof now === "number"
      ? now
      : now
        ? Date.parse(String(now))
        : Date.now();
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const weekStartMs = startOfWeekUtc(safeNowMs) - WEEK_MS;
  const deterministicNowMs = weekStartMs + 5 * DAY_MS + 18 * 3_600_000;
  const effectiveNowMs = now ? safeNowMs : deterministicNowMs;

  return {
    workouts: generateDemoWorkouts(weekStartMs, effectiveNowMs),
    templateMuscleById: { ...DEMO_TEMPLATE_MUSCLE_BY_ID },
  };
}

/**
 * Deterministic sample post-close recap for the demo board.
 */
export function getDemoRecap({ now } = {}) {
  const nowMs =
    typeof now === "number"
      ? now
      : now
        ? Date.parse(String(now))
        : Date.now();
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const weekStartMs = startOfWeekUtc(safeNowMs) - WEEK_MS;
  const dateStr = new Date(weekStartMs + 2 * DAY_MS).toISOString().slice(0, 10);

  return {
    demo: true,
    workoutId: "demo_recap_1",
    title: "Legs & Liquidity Check",
    date: dateStr,
    totalSets: 14,
    tonnageKg: 9480,
    topTicker: "$LEGS",
    topTickerSets: 14,
    headline: "Closing bell: $LEGS +14 sets. Volume has returned to a volatile name.",
    createdAt: new Date(weekStartMs + 2 * DAY_MS + 19 * 3_600_000).toISOString(),
  };
}

/**
 * Returns deterministic demo market data anchored to the current UTC week.
 *
 * @param {{ includeFullSeries?: boolean, now?: number | string | Date }} [options]
 */
export function getDemoMarketData({ includeFullSeries = false, now } = {}) {
  const data = getOrBuildDemoMarket(now);
  if (includeFullSeries) return data;

  return {
    ...data,
    tickers: data.tickers.map(({ series, ...rest }) => rest),
  };
}
