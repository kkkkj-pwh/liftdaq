/**
 * Hevy OAuth 2.0 integration scaffold.
 *
 * Security invariants:
 * - Client credentials are read exclusively from env.HEVY_CLIENT_ID and
 *   env.HEVY_CLIENT_SECRET. Never hardcode credentials in source files.
 * - OAuth `state` nonces are stored in KV with short TTL and deleted on read.
 * - Token refresh uses a per-user single-flight lock so concurrent requests
 *   cannot race on one-time rotating refresh tokens.
 *
 * NOTE: Verify exact OAuth endpoint URLs and parameter requirements against
 * the official Hevy Labs OAuth specification before production rollout.
 */

import { renderNoticePage } from "./pages/home.js";

export const HEVY_OAUTH_AUTHORIZE_URL = "https://hevy.com/oauth/authorize";
export const HEVY_OAUTH_TOKEN_URL = "https://hevy.com/api/token";

const STATE_TTL_SECONDS = 600;
const EXPIRY_SKEW_MS = 60_000;
const SESSION_COOKIE_NAME = "liftdaq_sid";
export const HEVY_USER_MAP_PREFIX = "hevyuser:";

/**
 * Returns the KV key mapping a Hevy user_id to a Liftdaq sessionId.
 */
export function getHevyUserMapKey(hevyUserId) {
  return `${HEVY_USER_MAP_PREFIX}${hevyUserId}`;
}
const DIAGNOSTIC_MAX_LENGTH = 200;
const DIAGNOSTIC_BODY_PARSE_LIMIT = 65_536;
const ALLOWED_ERROR_FIELDS = ["error", "error_description", "message"];
const AUTH_SCHEME_PATTERN = /\b(Bearer|Basic)(\s+)[A-Za-z0-9._~+/=-]+/gi;
const SENSITIVE_KV_PATTERN =
  /\b(access_token|refresh_token|id_token|client_secret|api[_-]?key|auth[_-]?code|secret|token|password|code)\b(\s*[=:]\s*)(?!\[REDACTED\](?:[\s"'&,;)}\]]|$))(?:"[^"]*"|'[^']*'|[^\s"'&,;)}\]]+)/gi;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*\b/g;
const OPAQUE_TOKEN_PATTERN = /\b[A-Za-z0-9+/=_-]{16,}\b/g;

// Per-isolate single-flight registry: Map<userId, Promise<TokenRecord>>.
// Caveat: This guarantees single-flight behavior inside one Worker isolate.
// For cross-isolate serialization at high concurrency, back this lock with a
// Cloudflare Durable Object.
const inFlightRefreshes = new Map();

export class OAuthError extends Error {
  constructor(message, { status = 500, code = "OAUTH_ERROR" } = {}) {
    super(message);
    this.name = "OAuthError";
    this.status = status;
    this.code = code;
  }
}

function getOAuthConfig(env, requestUrl) {
  const clientId = env?.HEVY_CLIENT_ID ? String(env.HEVY_CLIENT_ID).trim() : "";
  const clientSecret = env?.HEVY_CLIENT_SECRET ? String(env.HEVY_CLIENT_SECRET).trim() : "";
  const redirectUri = env?.HEVY_REDIRECT_URI
    ? String(env.HEVY_REDIRECT_URI).trim()
    : `${requestUrl.origin}/oauth/callback`;

  return {
    configured: Boolean(clientId && clientSecret),
    clientId,
    clientSecret,
    redirectUri,
  };
}

function missingConfigResponse() {
  const html = renderNoticePage({
    status: 503,
    code: "503 // OAUTH NOT CONFIGURED",
    title: "Brokerage Link Offline",
    message:
      "HEVY_CLIENT_ID and/or HEVY_CLIENT_SECRET are not configured in this Worker environment.",
    details: [
      "Set HEVY_CLIENT_ID and HEVY_CLIENT_SECRET via wrangler secret put (or Cloudflare dashboard environment variables).",
      "For local testing, place temporary values in .dev.vars (gitignored).",
      "Until credentials are present, Liftdaq serves deterministic synthetic market data on / and /api/demo.",
    ],
    ctaHref: "/",
    ctaLabel: "Return to Terminal",
  });

  return new Response(html, {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function noticeResponse({ status, code, title, message, details = [], headers = {} }) {
  const html = renderNoticePage({
    status,
    code,
    title,
    message,
    details,
    ctaHref: "/",
    ctaLabel: "Return to Terminal",
  });

  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

function randomHex(byteLength = 24) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function normalizeTokenRecord(payload, previous = null) {
  const now = Date.now();
  const expiresInSec = Number(payload.expires_in);
  const expiresAt =
    Number.isFinite(expiresInSec) && expiresInSec > 0 ? now + expiresInSec * 1000 : null;

  return {
    access_token: payload.access_token,
    // Refresh tokens rotate one-time; prefer the newly returned token.
    refresh_token: payload.refresh_token ?? previous?.refresh_token ?? null,
    token_type: payload.token_type || "Bearer",
    scope: payload.scope ?? previous?.scope ?? null,
    user_id: payload.user_id ?? previous?.user_id ?? null,
    username: payload.username ?? previous?.username ?? null,
    profile_pic: payload.profile_pic ?? previous?.profile_pic ?? null,
    expires_at: expiresAt,
    obtained_at: now,
    rotated_from_previous: Boolean(previous),
    refresh_token_rotated: Boolean(
      previous && payload.refresh_token && payload.refresh_token !== previous.refresh_token,
    ),
  };
}

function sanitizeDiagnosticText(value, sensitiveValues = [], maxLength = DIAGNOSTIC_MAX_LENGTH) {
  let text = String(value ?? "");
  if (!text) return "";

  // Redact exact known sensitive values first (longest first) before slicing.
  const needles = new Set();
  for (const raw of sensitiveValues) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (trimmed.length >= 6) {
      needles.add(trimmed);
      try {
        const encoded = encodeURIComponent(trimmed);
        if (encoded !== trimmed) needles.add(encoded);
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
    .replace(AUTH_SCHEME_PATTERN, "$1$2[REDACTED]")
    .replace(SENSITIVE_KV_PATTERN, "$1$2[REDACTED]")
    .replace(JWT_PATTERN, "[REDACTED]")
    .replace(OPAQUE_TOKEN_PATTERN, (match) => {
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

async function summarizeTokenErrorResponse(response, sensitiveValues = []) {
  const details = [`Upstream status: HTTP ${response.status}`];

  let rawBody = "";
  try {
    const bodyText = await response.text();
    rawBody = typeof bodyText === "string" ? bodyText : "";
  } catch {
    details.push("Upstream response: (unable to read body)");
    return details;
  }

  const trimmed = rawBody.trim();
  if (!trimmed) {
    details.push("Upstream response: (empty body)");
    return details;
  }

  if (trimmed.length <= DIAGNOSTIC_BODY_PARSE_LIMIT) {
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      parsed = undefined;
    }

    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      let foundField = false;
      for (const field of ALLOWED_ERROR_FIELDS) {
        if (!Object.prototype.hasOwnProperty.call(parsed, field)) continue;
        const fieldValue = parsed[field];
        if (typeof fieldValue !== "string") continue;
        const sanitized = sanitizeDiagnosticText(fieldValue, sensitiveValues, DIAGNOSTIC_MAX_LENGTH);
        if (sanitized) {
          details.push(`${field}: ${sanitized}`);
          foundField = true;
        }
      }
      if (!foundField) {
        details.push(
          "Upstream response: JSON payload did not include error, error_description, or message fields.",
        );
      }
      return details;
    }
  }

  const snippet = sanitizeDiagnosticText(trimmed, sensitiveValues, DIAGNOSTIC_MAX_LENGTH);
  if (snippet) {
    details.push(`Upstream response snippet: ${snippet}`);
  } else {
    details.push("Upstream response: (empty body)");
  }
  return details;
}

function buildSessionCookie(sessionId, isSecure) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${sessionId}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=2592000",
  ];
  if (isSecure) parts.push("Secure");
  return parts.join("; ");
}

/**
 * Builds a Set-Cookie header value that clears the Liftdaq session cookie.
 */
export function buildClearSessionCookie(isSecure = false) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (isSecure) parts.push("Secure");
  return parts.join("; ");
}

/**
 * Extracts the Liftdaq session id from the request Cookie header.
 *
 * @param {Request} request
 */
export function getSessionId(request) {
  const header = request.headers.get("Cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [rawName, ...rest] = part.trim().split("=");
    if (rawName === SESSION_COOKIE_NAME && rest.length > 0) {
      return rest.join("=").trim() || null;
    }
  }
  return null;
}

/**
 * GET /oauth/authorize
 * Generates a single-use state nonce, stores it in KV, and redirects (302)
 * the user to Hevy's OAuth authorization endpoint.
 */
export async function handleOAuthAuthorize(request, env, store) {
  const url = new URL(request.url);
  const config = getOAuthConfig(env, url);
  if (!config.configured) {
    return missingConfigResponse();
  }

  const state = randomHex(24);
  await store.saveOAuthState(
    state,
    {
      createdAt: Date.now(),
      redirectUri: config.redirectUri,
    },
    STATE_TTL_SECONDS,
  );

  const authUrl = new URL(HEVY_OAUTH_AUTHORIZE_URL);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", config.clientId);
  authUrl.searchParams.set("redirect_uri", config.redirectUri);
  authUrl.searchParams.set("state", state);

  return new Response(null, {
    status: 302,
    headers: {
      Location: authUrl.toString(),
      "Cache-Control": "no-store",
    },
  });
}

/**
 * GET /oauth/callback
 * Validates and consumes `state`, exchanges `code` for tokens using
 * application/x-www-form-urlencoded POST, and persists the token bundle in KV.
 */
export async function handleOAuthCallback(request, env, store, fetchImpl = fetch) {
  const url = new URL(request.url);
  const config = getOAuthConfig(env, url);
  if (!config.configured) {
    return missingConfigResponse();
  }

  const oauthError = url.searchParams.get("error");
  if (oauthError) {
    const description = url.searchParams.get("error_description") || "Authorization was denied.";
    return noticeResponse({
      status: 400,
      code: "400 // AUTHORIZATION DECLINED",
      title: "Hevy Connection Canceled",
      message: `${oauthError}: ${description}`,
      details: ["No credentials or workout data were stored."],
    });
  }

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");

  if (!code || !state) {
    return noticeResponse({
      status: 400,
      code: "400 // INVALID CALLBACK",
      title: "Missing OAuth Parameters",
      message: "Both code and state query parameters are required.",
      details: ["Restart the connection flow from /oauth/authorize."],
    });
  }

  const savedState = await store.consumeOAuthState(state);
  if (!savedState) {
    return noticeResponse({
      status: 400,
      code: "400 // STATE VERIFICATION FAILED",
      title: "Invalid or Expired OAuth State",
      message: "The CSRF state nonce did not match an active authorization session.",
      details: [
        "State nonces expire after 10 minutes and are single-use.",
        "If running locally without LIFTDQ_KV, note that in-memory state resets on reload.",
      ],
    });
  }

  const formBody = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    client_id: config.clientId,
    client_secret: config.clientSecret,
  });

  let tokenResponse;
  try {
    tokenResponse = await fetchImpl(HEVY_OAUTH_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: formBody.toString(),
    });
  } catch {
    return noticeResponse({
      status: 502,
      code: "502 // UPSTREAM UNREACHABLE",
      title: "Token Exchange Failed",
      message: "Unable to reach the Hevy token endpoint.",
      details: ["Verify HEVY_OAUTH_TOKEN_URL and outbound connectivity."],
    });
  }

  if (!tokenResponse.ok) {
    const errorDetails = await summarizeTokenErrorResponse(tokenResponse, [
      config.clientSecret,
      code,
    ]);
    return noticeResponse({
      status: 502,
      code: `502 // TOKEN HTTP ${tokenResponse.status}`,
      title: "Token Exchange Rejected",
      message: `Hevy returned HTTP ${tokenResponse.status} while exchanging the authorization code.`,
      details: [
        ...errorDetails,
        "Verify client credentials and authorization code validity.",
      ],
    });
  }

  let payload;
  try {
    payload = await tokenResponse.json();
  } catch {
    return noticeResponse({
      status: 502,
      code: "502 // INVALID TOKEN PAYLOAD",
      title: "Malformed Token Response",
      message: "Expected a JSON token payload from the Hevy token endpoint.",
    });
  }

  if (!payload || !payload.access_token) {
    return noticeResponse({
      status: 502,
      code: "502 // MISSING ACCESS TOKEN",
      title: "Incomplete Token Response",
      message: "The upstream response did not include an access_token.",
    });
  }

  const userId = getSessionId(request) || `usr_${randomHex(16)}`;
  const record = normalizeTokenRecord(payload, null);
  await store.saveToken(userId, record);
  if (record.user_id) {
    await store.put(getHevyUserMapKey(String(record.user_id)), String(userId));
  }

  const isSecure = url.protocol === "https:";
  return noticeResponse({
    status: 200,
    code: "200 // ACCOUNT LINKED",
    title: "Hevy Feed Connected",
    message: "OAuth token stored. Live market data is now active on the board.",
    details: [
      `Storage backend: ${store.isMemoryFallback ? "In-memory fallback (local debug)" : "Cloudflare KV (LIFTDQ_KV)"}`,
      `Refresh token issued: ${record.refresh_token ? "Yes (one-time rotation enabled)" : "No"}`,
    ],
    headers: {
      "Set-Cookie": buildSessionCookie(userId, isSecure),
    },
  });
}

/**
 * Refreshes a user's access token using a per-user single-flight lock.
 *
 * Concurrent callers for the same `userId` share a single upstream POST to
 * prevent invalidating a one-time rotating refresh token.
 *
 * @param {Record<string, any>} env
 * @param {ReturnType<import("./store.js").createStore>} store
 * @param {string} userId
 * @param {typeof fetch} [fetchImpl]
 */
export function refreshAccessToken(env, store, userId, fetchImpl = fetch) {
  if (!userId) {
    return Promise.reject(
      new OAuthError("Missing userId for token refresh.", { status: 401, code: "NO_USER" }),
    );
  }

  const existingFlight = inFlightRefreshes.get(userId);
  if (existingFlight) {
    return existingFlight;
  }

  const flight = (async () => {
    const clientId = env?.HEVY_CLIENT_ID ? String(env.HEVY_CLIENT_ID).trim() : "";
    const clientSecret = env?.HEVY_CLIENT_SECRET ? String(env.HEVY_CLIENT_SECRET).trim() : "";
    if (!clientId || !clientSecret) {
      throw new OAuthError("OAuth credentials are not configured.", {
        status: 503,
        code: "OAUTH_NOT_CONFIGURED",
      });
    }

    const current = await store.getToken(userId);
    if (!current || !current.refresh_token) {
      throw new OAuthError("No refresh token available for this session.", {
        status: 401,
        code: "NO_REFRESH_TOKEN",
      });
    }

    const formBody = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: current.refresh_token,
      client_id: clientId,
      client_secret: clientSecret,
    });

    const response = await fetchImpl(HEVY_OAUTH_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: formBody.toString(),
    });

    if (response.status === 400 || response.status === 401) {
      // Refresh token is likely expired, revoked, or already rotated elsewhere.
      await store.deleteToken(userId);
      throw new OAuthError("Refresh token rejected; re-authentication required.", {
        status: 401,
        code: "REFRESH_REVOKED",
      });
    }

    if (!response.ok) {
      throw new OAuthError(`Token refresh failed with HTTP ${response.status}.`, {
        status: 502,
        code: "REFRESH_UPSTREAM_ERROR",
      });
    }

    const payload = await response.json();
    if (!payload || !payload.access_token) {
      throw new OAuthError("Token refresh response missing access_token.", {
        status: 502,
        code: "REFRESH_MALFORMED",
      });
    }

    const updated = normalizeTokenRecord(payload, current);
    await store.saveToken(userId, updated);
    return updated;
  })().finally(() => {
    inFlightRefreshes.delete(userId);
  });

  inFlightRefreshes.set(userId, flight);
  return flight;
}

/**
 * Returns a currently valid access token, proactively refreshing when within
 * `EXPIRY_SKEW_MS` of expiration.
 */
export async function getValidAccessToken(env, store, userId, fetchImpl = fetch) {
  const token = await store.getToken(userId);
  if (!token || !token.access_token) {
    throw new OAuthError("No access token found for session.", {
      status: 401,
      code: "UNAUTHENTICATED",
    });
  }

  const isExpiring =
    typeof token.expires_at === "number" && Date.now() >= token.expires_at - EXPIRY_SKEW_MS;

  if (isExpiring && token.refresh_token) {
    const refreshed = await refreshAccessToken(env, store, userId, fetchImpl);
    return refreshed.access_token;
  }

  return token.access_token;
}
