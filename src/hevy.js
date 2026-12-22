/**
 * Hevy API v1 client.
 *
 * Verified endpoints:
 * - GET /workouts?page&pageSize (pageSize max 10)
 * - GET /workouts/count -> { workout_count }
 * - GET /workouts/:workoutId
 * - GET /exercise_templates?page&pageSize (pageSize max 100)
 * - POST /routines -> { routine: { ... } }
 */

import { getValidAccessToken, refreshAccessToken } from "./oauth.js";

export const HEVY_API_BASE = "https://api.hevyapp.com/v1";

const UPSTREAM_SUMMARY_MAX_LEN = 200;
const AUTH_SCHEME_RE = /\b(Bearer|Basic)(\s+)[A-Za-z0-9._~+/=-]+/gi;
const SENSITIVE_KV_RE =
  /\b(access_token|refresh_token|id_token|client_secret|api[_-]?key|authorization|auth[_-]?code|secret|token|password|code)\b(\s*[=:]\s*)(?!\[REDACTED\](?:[\s"'&,;)}\]]|$))(?:"[^"]*"|'[^']*'|[^\s"'&,;)}\]]+)/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*\b/g;
const OPAQUE_TOKEN_RE = /\b[A-Za-z0-9+/=_-]{16,}\b/g;

export class HevyClientError extends Error {
  constructor(message, { status = 500, code = "HEVY_API_ERROR", upstreamSummary = null } = {}) {
    super(message);
    this.name = "HevyClientError";
    this.status = status;
    this.code = code;
    this.upstreamSummary = upstreamSummary;
  }
}

export function sanitizeUpstreamSummary(rawText, sensitiveValues = [], maxLength = UPSTREAM_SUMMARY_MAX_LEN) {
  let text = String(rawText ?? "");
  if (!text) return "";

  const needles = new Set();
  for (const val of sensitiveValues) {
    if (typeof val !== "string") continue;
    const trimmed = val.trim();
    if (trimmed.length >= 6) {
      needles.add(trimmed);
      try {
        const enc = encodeURIComponent(trimmed);
        if (enc !== trimmed) needles.add(enc);
      } catch {
        // Ignore malformed URI sequences.
      }
    }
  }
  for (const needle of [...needles].sort((a, b) => b.length - a.length)) {
    text = text.replaceAll(needle, "[REDACTED]");
  }

  text = text
    .slice(0, maxLength * 5)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!text) return "";

  text = text
    .replace(AUTH_SCHEME_RE, "$1$2[REDACTED]")
    .replace(SENSITIVE_KV_RE, "$1$2[REDACTED]")
    .replace(JWT_RE, "[REDACTED]")
    .replace(OPAQUE_TOKEN_RE, (match) => {
      const isHexOnly = /^[a-f0-9]{16,}$/i.test(match);
      const isLongOpaque =
        match.length >= 20 &&
        (/\d/.test(match) || (/[a-z]/.test(match) && /[A-Z]/.test(match)) || /[+/=]/.test(match));
      return isHexOnly || isLongOpaque ? "[REDACTED]" : match;
    });

  if (text.length > maxLength) {
    return `${text.slice(0, maxLength - 1)}…`;
  }
  return text;
}

async function extractUpstreamSummary(response, sensitiveValues = []) {
  let rawBody = "";
  try {
    rawBody = await response.text();
  } catch {
    return null;
  }
  const trimmed = typeof rawBody === "string" ? rawBody.trim() : "";
  if (!trimmed) return null;

  let candidate = trimmed;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const parts = [];
      for (const field of ["error", "message", "error_description", "detail"]) {
        const val = parsed[field];
        if (typeof val === "string" && val.trim()) {
          parts.push(val.trim());
        } else if (val && typeof val === "object" && typeof val.message === "string" && val.message.trim()) {
          parts.push(val.message.trim());
        }
      }
      candidate = parts.length > 0 ? parts.join(" — ") : JSON.stringify(parsed);
    }
  } catch {
    // Plain text / HTML error body; sanitize raw snippet.
  }

  return sanitizeUpstreamSummary(candidate, sensitiveValues, UPSTREAM_SUMMARY_MAX_LEN) || null;
}

/**
 * Creates a Hevy API client bound to a specific user session.
 *
 * @param {{
 *   env: Record<string, any>,
 *   store: ReturnType<import("./store.js").createStore>,
 *   userId: string,
 *   baseUrl?: string,
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export function createHevyClient({
  env,
  store,
  userId,
  baseUrl = HEVY_API_BASE,
  fetchImpl = fetch,
}) {
  const normalizedBase = baseUrl.replace(/\/+$/, "");

  /**
   * Executes an authenticated request against the Hevy API.
   * Automatically triggers a single-flight token refresh on HTTP 401 and
   * retries the request once with the rotated access token.
   */
  async function request(path, options = {}) {
    const { _retried = false, headers: customHeaders = {}, ...rest } = options;

    const accessToken = _retried
      ? (await refreshAccessToken(env, store, userId, fetchImpl)).access_token
      : await getValidAccessToken(env, store, userId, fetchImpl);

    const targetUrl = `${normalizedBase}${path.startsWith("/") ? path : `/${path}`}`;
    const response = await fetchImpl(targetUrl, {
      ...rest,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${accessToken}`,
        ...customHeaders,
      },
    });

    if (response.status === 401 && !_retried) {
      return request(path, { ...options, _retried: true });
    }

    if (!response.ok) {
      const upstreamSummary = await extractUpstreamSummary(response, [
        accessToken,
        env?.HEVY_CLIENT_SECRET,
      ]);
      throw new HevyClientError(`Hevy API ${response.status} for ${path}`, {
        status: response.status,
        code: response.status === 401 ? "UNAUTHORIZED" : "UPSTREAM_HTTP_ERROR",
        upstreamSummary,
      });
    }

    if (response.status === 204) {
      return null;
    }

    const rawText = await response.text();
    if (!rawText || !rawText.trim()) {
      return null;
    }
    try {
      return JSON.parse(rawText);
    } catch {
      return { raw: rawText.slice(0, 500) };
    }
  }

  /**
   * Fetches a single page of workouts (pageSize max 10 per Hevy API).
   */
  async function listWorkoutsPage({ page = 1, pageSize = 10 } = {}) {
    const safePageSize = Math.min(10, Math.max(1, Math.floor(Number(pageSize) || 10)));
    const query = new URLSearchParams({
      page: String(page),
      pageSize: String(safePageSize),
    });

    const data = await request(`/workouts?${query.toString()}`, { method: "GET" });
    const workouts = Array.isArray(data?.workouts) ? data.workouts : [];
    const currentPage = Number(data?.page ?? page);
    const pageCount = Number(data?.page_count ?? data?.pageCount ?? currentPage);

    return {
      workouts,
      page: currentPage,
      pageCount,
      hasMore: currentPage < pageCount && workouts.length > 0,
    };
  }

  /**
   * Paginates through workouts up to `maxPages` (guarded for Cloudflare
   * Workers free-tier subrequest limits of 50 subrequests per invocation).
   */
  async function fetchAllWorkouts({ pageSize = 10, maxPages = 30, startPage = 1 } = {}) {
    const workouts = [];
    let page = startPage;
    let pagesFetched = 0;
    let hasMore = true;

    while (hasMore && pagesFetched < maxPages) {
      const result = await listWorkoutsPage({ page, pageSize });
      workouts.push(...result.workouts);
      pagesFetched += 1;
      hasMore = result.hasMore;
      page += 1;
    }

    return {
      workouts,
      pagesFetched,
      truncated: hasMore,
    };
  }

  /**
   * Fetches a single page of exercise templates (pageSize max 100 per Hevy API).
   */
  async function listExerciseTemplatesPage({ page = 1, pageSize = 100 } = {}) {
    const safePageSize = Math.min(100, Math.max(1, Math.floor(Number(pageSize) || 100)));
    const query = new URLSearchParams({
      page: String(page),
      pageSize: String(safePageSize),
    });

    const data = await request(`/exercise_templates?${query.toString()}`, { method: "GET" });
    const templates = Array.isArray(data?.exercise_templates)
      ? data.exercise_templates
      : [];
    const currentPage = Number(data?.page ?? page);
    const pageCount = Number(data?.page_count ?? data?.pageCount ?? currentPage);

    return {
      templates,
      page: currentPage,
      pageCount,
      hasMore: currentPage < pageCount && templates.length > 0,
    };
  }

  /**
   * Paginates through exercise templates up to `maxPages` (default 10 pages = 1,000 templates).
   */
  async function fetchAllExerciseTemplates({ pageSize = 100, maxPages = 10, startPage = 1 } = {}) {
    const templates = [];
    let page = startPage;
    let pagesFetched = 0;
    let hasMore = true;

    while (hasMore && pagesFetched < maxPages) {
      const result = await listExerciseTemplatesPage({ page, pageSize });
      templates.push(...result.templates);
      pagesFetched += 1;
      hasMore = result.hasMore;
      page += 1;
    }

    return {
      templates,
      pagesFetched,
      truncated: hasMore,
    };
  }

  /** Fetches total workout count (`{ workout_count }`). */
  function getWorkoutsCount() {
    return request("/workouts/count", { method: "GET" });
  }

  /** Fetches a single workout by id. */
  function getWorkout(workoutId) {
    return request(`/workouts/${encodeURIComponent(workoutId)}`, { method: "GET" });
  }

  /**
   * Creates a new Hevy routine via POST /routines with JSON body `{ routine: { ... } }`.
   */
  function createRoutine(routineBody) {
    const payload =
      routineBody &&
      typeof routineBody === "object" &&
      Object.prototype.hasOwnProperty.call(routineBody, "routine")
        ? routineBody
        : { routine: routineBody };
    return request("/routines", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
  }

  return {
    request,
    listWorkoutsPage,
    fetchAllWorkouts,
    listExerciseTemplatesPage,
    fetchAllExerciseTemplates,
    getWorkoutsCount,
    getWorkout,
    createRoutine,
  };
}
