/**
 * Pure Technical Analysis Desk engine for Liftdaq.
 *
 * Computes weight x reps scatter distributions, Pareto-maximal frontiers,
 * Epley estimated 1RM curves, and rep-range liquidity gaps per ticker.
 * Zero network I/O, zero dependencies.
 */

import { MUSCLE_TO_SYMBOL, TICKERS } from "./market.js";

const CANONICAL_REP_BANDS = [
  [1, 3],
  [4, 6],
  [7, 9],
  [10, 12],
  [13, 15],
];

function round1(n) {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 10) / 10;
}

/**
 * Epley estimated 1RM formula: w * (1 + reps / 30).
 */
export function epley1RM(weightKg, reps) {
  const w = Number(weightKg);
  const r = Number(reps);
  if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(r) || r <= 0) return 0;
  if (r === 1) return w;
  return w * (1 + r / 30);
}

/**
 * Computes the Pareto-maximal frontier from a list of `{ weight, reps }` points.
 * A point `p` is on the frontier iff no other point `q` satisfies:
 *   q.weight >= p.weight && q.reps >= p.reps && (q.weight > p.weight || q.reps > p.reps).
 * Returned points are deduplicated and sorted by `reps` ascending (`weight` descending).
 */
export function computeParetoFrontier(points) {
  if (!Array.isArray(points) || points.length === 0) return [];

  const uniqueMap = new Map();
  for (const p of points) {
    const w = Number(p?.weight);
    const r = Number(p?.reps);
    if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(r) || r <= 0) continue;
    const key = `${w}|${r}`;
    if (!uniqueMap.has(key)) {
      uniqueMap.set(key, { weight: w, reps: r, e1rm: round1(epley1RM(w, r)) });
    }
  }

  const unique = [...uniqueMap.values()];
  const frontier = unique.filter((p) => {
    for (const q of unique) {
      if (q.weight >= p.weight && q.reps >= p.reps && (q.weight > p.weight || q.reps > p.reps)) {
        return false;
      }
    }
    return true;
  });

  frontier.sort((a, b) => a.reps - b.reps || b.weight - a.weight);
  return frontier;
}

/**
 * Identifies a deadpan "liquidity gap" label for missing rep ranges.
 */
function findLiquidityGap(repsSet) {
  if (!repsSet || repsSet.size === 0) {
    return "No weight×reps sets";
  }

  const sortedReps = [...repsSet].sort((a, b) => a - b);
  const minRep = sortedReps[0];
  const maxRep = sortedReps[sortedReps.length - 1];

  // 1. Prefer an interior gap of >= 2 consecutive reps between observed min and max.
  let bestStart = null;
  let bestEnd = null;
  let curStart = null;
  for (let r = minRep + 1; r < maxRep; r++) {
    if (!repsSet.has(r)) {
      if (curStart === null) curStart = r;
    } else if (curStart !== null) {
      if (bestStart === null || r - 1 - curStart > bestEnd - bestStart) {
        bestStart = curStart;
        bestEnd = r - 1;
      }
      curStart = null;
    }
  }
  if (curStart !== null) {
    if (bestStart === null || maxRep - 1 - curStart > bestEnd - bestStart) {
      bestStart = curStart;
      bestEnd = maxRep - 1;
    }
  }
  if (bestStart !== null && bestEnd !== null) {
    return bestStart === bestEnd
      ? `${bestStart}RM gap`
      : `${bestStart}–${bestEnd}RM desert`;
  }

  // 2. Otherwise flag the lowest completely empty canonical band in 1..15RM.
  for (const [lo, hi] of CANONICAL_REP_BANDS) {
    let anyHit = false;
    for (let r = lo; r <= hi; r++) {
      if (repsSet.has(r)) {
        anyHit = true;
        break;
      }
    }
    if (!anyHit) {
      return `${lo}–${hi}RM desert`;
    }
  }

  return "Full-range liquidity";
}

function lookupMuscle(templateMuscleById, templateId) {
  if (!templateId || !templateMuscleById) return null;
  if (templateMuscleById instanceof Map) {
    return templateMuscleById.get(templateId) ?? null;
  }
  if (typeof templateMuscleById === "object") {
    return templateMuscleById[templateId] ?? null;
  }
  return null;
}

/**
 * Computes technical analysis across all 8 Liftdaq tickers.
 *
 * @param {{
 *   workouts?: Array<any>,
 *   templateMuscleById?: Record<string, string> | Map<string, string>,
 * }} [options]
 */
export function computeAnalysis({ workouts = [], templateMuscleById = {} } = {}) {
  const safeWorkouts = Array.isArray(workouts) ? workouts : [];
  const buckets = new Map();
  for (const t of TICKERS) {
    buckets.set(t.symbol, {
      spec: t,
      setCount: 0,
      pointCounts: new Map(), // "weight|reps" -> { weight, reps, count, e1rm }
      repsSet: new Set(),
      maxWeight: 0,
      bestE1rm: 0,
      bestE1rmSet: null,
    });
  }

  let totalQualifiedSets = 0;

  for (const workout of safeWorkouts) {
    if (!workout || typeof workout !== "object") continue;
    const exercises = Array.isArray(workout.exercises) ? workout.exercises : [];

    for (const ex of exercises) {
      if (!ex || typeof ex !== "object") continue;
      const tplId = ex.exercise_template_id ?? ex.exerciseTemplateId ?? null;
      const rawMuscle = lookupMuscle(templateMuscleById, tplId);
      const muscle = typeof rawMuscle === "string" ? rawMuscle.trim().toLowerCase() : "";
      const symbol = muscle && muscle !== "other" ? MUSCLE_TO_SYMBOL[muscle] || null : null;
      if (!symbol) continue;

      const bucket = buckets.get(symbol);
      const sets = Array.isArray(ex.sets) ? ex.sets : [];

      for (const set of sets) {
        if (!set || typeof set !== "object") continue;
        const setType = typeof set.type === "string" ? set.type.trim().toLowerCase() : "normal";
        if (setType === "warmup") continue;

        const w = Number(set.weight_kg ?? set.weightKg);
        const r = Number(set.reps);
        if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(r) || r <= 0) continue;

        const roundedW = round1(w);
        const roundedR = Math.round(r);
        const est = round1(epley1RM(roundedW, roundedR));

        bucket.setCount += 1;
        totalQualifiedSets += 1;
        bucket.repsSet.add(roundedR);

        if (roundedW > bucket.maxWeight) bucket.maxWeight = roundedW;
        if (est > bucket.bestE1rm) {
          bucket.bestE1rm = est;
          bucket.bestE1rmSet = { weight: roundedW, reps: roundedR, e1rm: est };
        }

        const key = `${roundedW}|${roundedR}`;
        const existing = bucket.pointCounts.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          bucket.pointCounts.set(key, {
            weight: roundedW,
            reps: roundedR,
            count: 1,
            e1rm: est,
          });
        }
      }
    }
  }

  let topTicker = null;
  const tickers = TICKERS.map((spec) => {
    const b = buckets.get(spec.symbol);
    const rawPoints = [...b.pointCounts.values()];
    const frontier = computeParetoFrontier(rawPoints);
    const frontierKeys = new Set(frontier.map((p) => `${p.weight}|${p.reps}`));

    const points = rawPoints
      .map((p) => ({ ...p, isFrontier: frontierKeys.has(`${p.weight}|${p.reps}`) }))
      .sort((a, b2) => a.reps - b2.reps || a.weight - b2.weight);

    const summary = {
      symbol: spec.symbol,
      slug: spec.slug,
      name: spec.name,
      setCount: b.setCount,
      maxWeight: b.maxWeight,
      bestE1rm: b.bestE1rm,
      bestE1rmSet: b.bestE1rmSet,
      frontierCount: frontier.length,
      liquidityGap: findLiquidityGap(b.repsSet),
      points,
      frontier,
    };

    if (summary.setCount > 0 && (!topTicker || summary.setCount > topTicker.setCount)) {
      topTicker = summary;
    }

    return summary;
  });

  return {
    tickers,
    topTicker,
    totalQualifiedSets,
  };
}
