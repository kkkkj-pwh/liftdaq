/**
 * Hevy webhook receiver (POST /webhook/hevy).
 *
 * Verifies `Hevy-Signature: sha256=<hex HMAC-SHA256>` against the raw body
 * using env.HEVY_CLIENT_SECRET and WebCrypto with constant-time compare.
 * On `workout.created`, invalidates the mapped session's workout cache,
 * fetches the workout once, builds a post-close recap, and stores it in KV.
 */

import { createHevyClient } from "./hevy.js";
import { TEMPLATES_CACHE_KEY, getWorkoutCacheKey } from "./live.js";
import { MUSCLE_TO_SYMBOL } from "./market.js";
import { getHevyUserMapKey } from "./oauth.js";

export const RECAP_KEY_PREFIX = "recap:";
const RECAP_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
const SIGNATURE_HEADER = "Hevy-Signature";
const HEX64_RE = /^[0-9a-f]{64}$/i;

export function getRecapKey(sessionId) {
  return `${RECAP_KEY_PREFIX}${sessionId}`;
}

function jsonRes(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function toHex(buffer) {
  const bytes = new Uint8Array(buffer);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function computeHmacSha256Hex(rawBody, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(rawBody));
  return toHex(sig);
}

/**
 * Verifies the `Hevy-Signature` header (`sha256=<64 hex chars>`).
 */
export async function verifyHevySignature(rawBody, headerValue, secret) {
  if (!secret || typeof headerValue !== "string") return false;
  const trimmed = headerValue.trim();
  if (!trimmed.startsWith("sha256=")) return false;
  const providedHex = trimmed.slice("sha256=".length).trim().toLowerCase();
  if (!HEX64_RE.test(providedHex)) return false;

  const expectedHex = await computeHmacSha256Hex(rawBody, secret);
  return timingSafeEqualStr(providedHex, expectedHex);
}

/**
 * Builds a post-close recap summary from a single Hevy workout payload.
 */
export function buildWorkoutRecap(workout, templateMuscleById = {}, { now = new Date() } = {}) {
  const safeWorkout = workout && typeof workout === "object" ? workout : {};
  const title =
    typeof safeWorkout.title === "string" && safeWorkout.title.trim()
      ? safeWorkout.title.trim()
      : "Untitled Session";

  const startRaw = safeWorkout.start_time ?? safeWorkout.startTime ?? null;
  let date = now.toISOString().slice(0, 10);
  if (typeof startRaw === "string" && startRaw.length >= 10) {
    const parsed = Date.parse(startRaw);
    if (Number.isFinite(parsed)) {
      date = new Date(parsed).toISOString().slice(0, 10);
    }
  }

  let totalSets = 0;
  let tonnageKg = 0;
  const bySymbol = new Map();

  const exercises = Array.isArray(safeWorkout.exercises) ? safeWorkout.exercises : [];
  for (const ex of exercises) {
    if (!ex || typeof ex !== "object") continue;
    const sets = Array.isArray(ex.sets) ? ex.sets : [];
    const tplId = ex.exercise_template_id ?? ex.exerciseTemplateId ?? null;
    const rawMuscle =
      tplId && templateMuscleById && typeof templateMuscleById === "object"
        ? templateMuscleById[tplId]
        : null;
    const muscle = typeof rawMuscle === "string" ? rawMuscle.trim().toLowerCase() : "";
    const symbol = muscle && muscle !== "other" ? MUSCLE_TO_SYMBOL[muscle] || null : null;

    for (const set of sets) {
      if (!set || typeof set !== "object") continue;
      const setType = typeof set.type === "string" ? set.type.trim().toLowerCase() : "normal";
      if (setType === "warmup") continue;

      totalSets += 1;
      const w = Number(set.weight_kg ?? set.weightKg);
      const r = Number(set.reps);
      const setTonnage = Number.isFinite(w) && w > 0 && Number.isFinite(r) && r > 0 ? w * r : 0;
      tonnageKg += setTonnage;

      if (symbol) {
        const entry = bySymbol.get(symbol) || { symbol, sets: 0, tonnageKg: 0 };
        entry.sets += 1;
        entry.tonnageKg += setTonnage;
        bySymbol.set(symbol, entry);
      }
    }
  }

  const breakdown = [...bySymbol.values()]
    .map((e) => ({ symbol: e.symbol, sets: e.sets, tonnageKg: Math.round(e.tonnageKg) }))
    .sort((a, b) => b.sets - a.sets || b.tonnageKg - a.tonnageKg || a.symbol.localeCompare(b.symbol));

  const top = breakdown[0] || null;
  const roundedTonnage = Math.round(tonnageKg);

  let headline;
  if (top) {
    const suffix =
      top.symbol === "$CALVES"
        ? "Volume has returned to a previously delisted name."
        : "After-hours tape updated.";
    headline = `Closing bell: ${top.symbol} +${top.sets} sets. ${suffix}`;
  } else {
    headline = `Closing bell: ${totalSets} sets cleared (${roundedTonnage.toLocaleString("en-US")} kg tonnage).`;
  }

  return {
    workoutId: safeWorkout.id ? String(safeWorkout.id) : null,
    title,
    date,
    totalSets,
    tonnageKg: roundedTonnage,
    topTicker: top ? top.symbol : null,
    topTickerSets: top ? top.sets : 0,
    headline,
    createdAt: now.toISOString(),
  };
}

/**
 * Handles POST /webhook/hevy. Always returns JSON responses.
 */
export async function handleHevyWebhook({ request, env, store, fetchImpl = fetch }) {
  const rawBody = await request.text();
  const secret = env?.HEVY_CLIENT_SECRET ? String(env.HEVY_CLIENT_SECRET).trim() : "";

  if (!secret) {
    return jsonRes({ ok: false, error: "webhook_not_configured" }, 503);
  }

  const signature = request.headers.get(SIGNATURE_HEADER);
  const valid = await verifyHevySignature(rawBody, signature, secret);
  if (!valid) {
    return jsonRes({ ok: false, error: "invalid_signature" }, 401);
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return jsonRes({ ok: false, error: "invalid_json" }, 400);
  }

  if (!payload || typeof payload !== "object") {
    return jsonRes({ ok: false, error: "invalid_payload" }, 400);
  }

  const eventType = typeof payload.type === "string" ? payload.type.trim() : "";
  if (eventType !== "workout.created") {
    return jsonRes({ ok: true, ignored: true }, 200);
  }

  const workoutId = payload.workoutId ?? payload.workout_id ?? null;
  const hevyUserId = payload.userId ?? payload.user_id ?? null;
  if (!workoutId || !hevyUserId) {
    return jsonRes({ ok: true, unmapped: true }, 200);
  }

  const sessionId = await store.get(getHevyUserMapKey(String(hevyUserId)));
  if (!sessionId) {
    return jsonRes({ ok: true, unmapped: true }, 200);
  }

  try {
    await store.delete(getWorkoutCacheKey(sessionId));

    const client = createHevyClient({ env, store, userId: sessionId, fetchImpl });
    const rawWorkoutRes = await client.getWorkout(String(workoutId));
    const workout =
      rawWorkoutRes && typeof rawWorkoutRes === "object" && rawWorkoutRes.workout && typeof rawWorkoutRes.workout === "object"
        ? rawWorkoutRes.workout
        : rawWorkoutRes;

    const cachedTemplates = await store.getJSON(TEMPLATES_CACHE_KEY);
    const muscleById =
      cachedTemplates && cachedTemplates.muscleById && typeof cachedTemplates.muscleById === "object"
        ? cachedTemplates.muscleById
        : {};

    const recap = buildWorkoutRecap(workout, muscleById);
    await store.putJSON(getRecapKey(sessionId), recap, RECAP_TTL_SECONDS);

    return jsonRes({ ok: true, recap: true }, 200);
  } catch {
    // Do not cause Hevy retry storms after signature verification succeeds.
    // Never log sensitive tokens or raw upstream payloads.
    return jsonRes({ ok: true, recap: false }, 200);
  }
}
