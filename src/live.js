/**
 * Live Hevy data ingestion + KV caching layer for Liftdaq.
 *
 * Cache keys:
 * - `cache:workouts:<sessionId>` (TTL 6h) — normalized minimal workout list
 * - `cache:templates:v2` (TTL 7d)         — { muscleById, templates: [{ id, title, type, primary_muscle_group, is_custom }] }
 *
 * Subrequest budget (cold cache):
 * - 1 (/workouts/count) + up to 30 (/workouts?pageSize=10) + up to 10 (/exercise_templates?pageSize=100)
 * - Max 41 subrequests, staying inside the 50/invocation Workers free-tier cap.
 */

import { HevyClientError, createHevyClient } from "./hevy.js";
import { buildMarket } from "./market.js";
import { OAuthError } from "./oauth.js";

export const WORKOUT_CACHE_PREFIX = "cache:workouts:";
export const TEMPLATES_CACHE_KEY = "cache:templates:v2";

const WORKOUT_CACHE_TTL_SECONDS = 6 * 60 * 60; // 6 hours
const TEMPLATES_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
const WORKOUT_MAX_PAGES = 30; // 300 workouts max (pageSize=10)
const TEMPLATE_MAX_PAGES = 10; // 1,000 templates max (pageSize=100)

export class LiveDataError extends Error {
  constructor(message, { status = 502, code = "LIVE_DATA_ERROR" } = {}) {
    super(message);
    this.name = "LiveDataError";
    this.status = status;
    this.code = code;
  }
}

export function getWorkoutCacheKey(sessionId) {
  return `${WORKOUT_CACHE_PREFIX}${sessionId}`;
}

export function normalizeWorkout(workout) {
  if (!workout || typeof workout !== "object") return null;
  const exercises = Array.isArray(workout.exercises)
    ? workout.exercises
        .filter((ex) => ex && typeof ex === "object")
        .map((ex) => ({
          exercise_template_id: ex.exercise_template_id ?? null,
          title: typeof ex.title === "string" ? ex.title : "",
          sets: Array.isArray(ex.sets)
            ? ex.sets
                .filter((s) => s && typeof s === "object")
                .map((s) => ({
                  type: typeof s.type === "string" ? s.type : "normal",
                  weight_kg: s.weight_kg ?? null,
                  reps: s.reps ?? null,
                  duration_seconds: s.duration_seconds ?? null,
                  distance_meters: s.distance_meters ?? null,
                }))
            : [],
        }))
    : [];

  return {
    id: workout.id ?? null,
    start_time: workout.start_time ?? null,
    title: typeof workout.title === "string" ? workout.title : "",
    exercises,
  };
}

function wrapUpstreamError(err) {
  if (err instanceof LiveDataError) return err;
  if (err instanceof OAuthError) {
    return new LiveDataError(err.message, { status: err.status || 401, code: err.code });
  }
  if (err instanceof HevyClientError) {
    return new LiveDataError(err.message, { status: err.status || 502, code: err.code });
  }
  return new LiveDataError("Failed to fetch live Hevy training data.", {
    status: 502,
    code: "UPSTREAM_ERROR",
  });
}

async function loadWorkoutsCached({ client, store, sessionId, refresh }) {
  const cacheKey = getWorkoutCacheKey(sessionId);

  if (!refresh) {
    const cached = await store.getJSON(cacheKey);
    if (cached && Array.isArray(cached.workouts)) {
      return {
        workouts: cached.workouts,
        workoutCount:
          typeof cached.workoutCount === "number"
            ? cached.workoutCount
            : cached.workouts.length,
        truncated: Boolean(cached.truncated),
        fetchedAt: cached.fetchedAt || null,
      };
    }
  }

  const countRes = await client.getWorkoutsCount();
  const rawCount = Number(countRes?.workout_count ?? 0);
  const workoutCount = Number.isFinite(rawCount) && rawCount > 0 ? Math.floor(rawCount) : 0;

  let workouts = [];
  let truncated = false;

  if (workoutCount > 0) {
    const fetched = await client.fetchAllWorkouts({
      pageSize: 10,
      maxPages: WORKOUT_MAX_PAGES,
    });
    workouts = fetched.workouts.map(normalizeWorkout).filter(Boolean);
    truncated = Boolean(fetched.truncated);
  }

  const payload = {
    fetchedAt: new Date().toISOString(),
    workouts,
    workoutCount,
    truncated,
  };

  await store.putJSON(cacheKey, payload, WORKOUT_CACHE_TTL_SECONDS);
  return payload;
}

/**
 * Loads shared exercise templates (muscle map + compact metadata) from KV cache
 * (`cache:templates:v2`, 7d TTL), fetching from Hevy on cache miss.
 */
export async function loadTemplates({ client, store }) {
  const cached = await store.getJSON(TEMPLATES_CACHE_KEY);
  if (
    cached &&
    cached.muscleById &&
    typeof cached.muscleById === "object" &&
    Array.isArray(cached.templates)
  ) {
    return {
      muscleById: cached.muscleById,
      templates: cached.templates,
    };
  }

  const fetched = await client.fetchAllExerciseTemplates({
    pageSize: 100,
    maxPages: TEMPLATE_MAX_PAGES,
  });

  const muscleById = {};
  const templates = [];
  for (const tpl of fetched.templates) {
    if (!tpl || typeof tpl !== "object" || !tpl.id) continue;
    const primaryMuscle =
      typeof tpl.primary_muscle_group === "string" ? tpl.primary_muscle_group.trim().toLowerCase() : "";
    if (primaryMuscle) {
      muscleById[tpl.id] = primaryMuscle;
    }
    templates.push({
      id: String(tpl.id),
      title: typeof tpl.title === "string" ? tpl.title.trim() : "",
      type: typeof tpl.type === "string" ? tpl.type.trim().toLowerCase() : "",
      primary_muscle_group: primaryMuscle,
      is_custom: Boolean(tpl.is_custom),
    });
  }

  await store.putJSON(
    TEMPLATES_CACHE_KEY,
    {
      fetchedAt: new Date().toISOString(),
      muscleById,
      templates,
    },
    TEMPLATES_CACHE_TTL_SECONDS,
  );

  return { muscleById, templates };
}

async function loadTemplatesCached({ client, store }) {
  const { muscleById } = await loadTemplates({ client, store });
  return muscleById;
}

/**
 * Loads normalized workouts, workout counts, and template metadata for an
 * authenticated session (used by analysis and other desks needing raw sets).
 */
export async function getLiveWorkoutsAndTemplates({
  env,
  store,
  sessionId,
  refresh = false,
  fetchImpl = fetch,
}) {
  if (!sessionId) {
    throw new LiveDataError("No active session found.", {
      status: 401,
      code: "NOT_CONNECTED",
    });
  }

  const token = await store.getToken(sessionId);
  if (!token || !token.access_token) {
    throw new LiveDataError("No Hevy token found for this session.", {
      status: 401,
      code: "NOT_CONNECTED",
    });
  }

  const client = createHevyClient({ env, store, userId: sessionId, fetchImpl });

  try {
    const workoutData = await loadWorkoutsCached({ client, store, sessionId, refresh });
    if (workoutData.workoutCount === 0) {
      return {
        workouts: workoutData.workouts,
        workoutCount: 0,
        truncated: false,
        templateMuscleById: {},
        templates: [],
      };
    }

    const tpl = await loadTemplates({ client, store });
    return {
      workouts: workoutData.workouts,
      workoutCount: workoutData.workoutCount,
      truncated: workoutData.truncated,
      templateMuscleById: tpl.muscleById,
      templates: tpl.templates,
    };
  } catch (err) {
    throw wrapUpstreamError(err);
  }
}

/**
 * Loads the live Liftdaq market snapshot for an authenticated session.
 *
 * @param {{
 *   env: Record<string, any>,
 *   store: ReturnType<import("./store.js").createStore>,
 *   sessionId: string | null,
 *   refresh?: boolean,
 *   now?: number | string | Date,
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export async function getLiveMarket({
  env,
  store,
  sessionId,
  refresh = false,
  now = Date.now(),
  fetchImpl = fetch,
}) {
  if (!sessionId) {
    throw new LiveDataError("No active session found.", {
      status: 401,
      code: "NOT_CONNECTED",
    });
  }

  const token = await store.getToken(sessionId);
  if (!token || !token.access_token) {
    throw new LiveDataError("No Hevy token found for this session.", {
      status: 401,
      code: "NOT_CONNECTED",
    });
  }

  const client = createHevyClient({ env, store, userId: sessionId, fetchImpl });

  try {
    const workoutData = await loadWorkoutsCached({ client, store, sessionId, refresh });
    // Empty account skips template fetch to stay fast and return IPO immediately.
    const templateMuscleById =
      workoutData.workoutCount === 0
        ? {}
        : await loadTemplatesCached({ client, store });

    return buildMarket({
      workouts: workoutData.workouts,
      templateMuscleById,
      now,
      mode: "live",
      totalWorkoutCount: workoutData.workoutCount,
      truncated: workoutData.truncated,
    });
  } catch (err) {
    throw wrapUpstreamError(err);
  }
}
