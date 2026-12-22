/**
 * Liftdaq — Cloudflare Worker entry point (ES module, zero dependencies).
 *
 * Routes:
 *   GET  /                -> Demo landing (unauth) / Live or IPO board (auth) / ?demo=1 / ?refresh=1
 *   GET  /ticker/:symbol  -> Ticker detail page with weekly OHLC candlestick chart
 *   GET  /card            -> Shareholder Statement card page (inline SVG + download + copy link)
 *   GET  /card.svg        -> Standalone 1200x630 Shareholder Statement SVG
 *   GET  /analysis        -> Technical Analysis Desk (weight x reps Pareto frontier)
 *   POST /bailout/:symbol -> Central Bank Bailout (simulated in demo, POST /routines in live)
 *   POST /webhook/hevy    -> Signed Hevy webhook receiver (HMAC-SHA256, JSON responses)
 *   GET  /privacy         -> Privacy policy page
 *   GET  /api/market      -> JSON market data (?demo=1 for demo, session for live, else 401)
 *   GET  /api/demo        -> JSON synthetic market data (?full=1 includes weekly series)
 *   GET  /health          -> JSON liveness check
 *   GET  /oauth/authorize -> Hevy OAuth 2.0 redirect (stores CSRF state in KV)
 *   GET  /oauth/callback  -> Hevy OAuth 2.0 callback (verifies state, exchanges code)
 *   GET  /oauth/logout    -> Clear cookie + delete token, mapping, workout cache & recap, redirect /
 *   *                     -> Terminal-styled 404 page
 */

import { computeAnalysis } from "./analysis.js";
import { handleBailoutMethodNotAllowed, handleBailoutRequest } from "./bailout.js";
import { getDemoMarketData, getDemoRecap, getDemoWorkouts } from "./demo.js";
import {
  LiveDataError,
  getLiveMarket,
  getLiveWorkoutsAndTemplates,
  getWorkoutCacheKey,
} from "./live.js";
import { findTickerBySymbol } from "./market.js";
import {
  buildClearSessionCookie,
  getHevyUserMapKey,
  getSessionId,
  handleOAuthAuthorize,
  handleOAuthCallback,
} from "./oauth.js";
import {
  renderAnalysisPage,
  renderCardPage,
  renderHomePage,
  renderNotFoundPage,
  renderNoticePage,
  renderPrivacyPage,
  renderShareholderCardSvg,
  renderTickerDetailPage,
} from "./pages/home.js";
import { createStore } from "./store.js";
import { getRecapKey, handleHevyWebhook } from "./webhook.js";

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
};

function htmlResponse(html, status = 200, extraHeaders = {}, isHead = false) {
  return new Response(isHead ? null : html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

function jsonResponse(data, status = 200, extraHeaders = {}, isHead = false) {
  return new Response(isHead ? null : JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

function withSecurityHeaders(response) {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function svgResponse(svg, status = 200, extraHeaders = {}, isHead = false) {
  return new Response(isHead ? null : svg, {
    status,
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

async function resolveSessionConnection(request, store) {
  const sessionId = getSessionId(request);
  if (!sessionId) return { sessionId: null, connected: false, token: null };
  const token = await store.getToken(sessionId);
  const connected = Boolean(token && token.access_token);
  return { sessionId, connected, token: connected ? token : null };
}

function renderLiveErrorNotice(err, isHead) {
  const status = err instanceof LiveDataError && err.status >= 400 && err.status < 600 ? err.status : 502;
  const isAuthErr = status === 401;
  return htmlResponse(
    renderNoticePage({
      status,
      code: isAuthErr ? "401 // SESSION EXPIRED" : `${status} // FEED DISRUPTED`,
      title: isAuthErr ? "Reconnect Your Hevy Feed" : "Live Feed Temporarily Unavailable",
      message: isAuthErr
        ? "Your Hevy access token could not be refreshed or is no longer valid."
        : "Liftdaq could not load your training history from Hevy right now.",
      details: isAuthErr
        ? [
            "Reconnect your account via /oauth/authorize to resume live pricing.",
            "In the meantime, you can inspect the synthetic demo board.",
          ]
        : [
            `Upstream status: HTTP ${status}`,
            "Retry shortly or switch to the demo board.",
          ],
      ctaHref: isAuthErr ? "/oauth/authorize" : "/?refresh=1",
      ctaLabel: isAuthErr ? "Reconnect Hevy" : "Retry Live Feed",
    }),
    status,
    { "Cache-Control": "no-store" },
    isHead,
  );
}

export default {
  async fetch(request, env, _ctx) {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();
    const isHead = method === "HEAD";
    const isRead = method === "GET" || isHead;

    try {
      if (pathname === "/webhook/hevy" && method === "POST") {
        const store = createStore(env);
        const res = await handleHevyWebhook({ request, env, store });
        return withSecurityHeaders(res);
      }

      if (pathname.startsWith("/bailout/")) {
        const rawSymbol = pathname.slice("/bailout/".length);
        if (method === "POST") {
          const store = createStore(env);
          const res = await handleBailoutRequest({ request, env, store, rawSymbol });
          return withSecurityHeaders(res);
        }
        if (isRead) {
          return withSecurityHeaders(handleBailoutMethodNotAllowed(rawSymbol));
        }
      }

      if (pathname === "/health" && isRead) {
        return jsonResponse(
          {
            ok: true,
            service: "liftdaq",
            ts: new Date().toISOString(),
          },
          200,
          { "Cache-Control": "no-store" },
          isHead,
        );
      }

      if (pathname === "/api/demo" && isRead) {
        const includeFullSeries = url.searchParams.get("full") === "1";
        const market = getDemoMarketData({ includeFullSeries });
        return jsonResponse(
          market,
          200,
          { "Cache-Control": "public, max-age=60" },
          isHead,
        );
      }

      if (pathname === "/api/market" && isRead) {
        const wantDemo = url.searchParams.get("demo") === "1";
        if (wantDemo) {
          const market = getDemoMarketData({ includeFullSeries: true });
          return jsonResponse(
            market,
            200,
            { "Cache-Control": "public, max-age=60" },
            isHead,
          );
        }

        const store = createStore(env);
        const { sessionId, connected } = await resolveSessionConnection(request, store);
        if (!connected) {
          return jsonResponse(
            { error: "not_connected" },
            401,
            { "Cache-Control": "no-store" },
            isHead,
          );
        }

        const refresh = url.searchParams.get("refresh") === "1";
        try {
          const market = await getLiveMarket({ env, store, sessionId, refresh });
          return jsonResponse(
            market,
            200,
            { "Cache-Control": "no-store" },
            isHead,
          );
        } catch (err) {
          const status = err instanceof LiveDataError ? err.status : 502;
          const code = err instanceof LiveDataError ? err.code : "upstream_error";
          return jsonResponse(
            { error: status === 401 ? "not_connected" : code, message: err.message },
            status,
            { "Cache-Control": "no-store" },
            isHead,
          );
        }
      }

      if (pathname === "/privacy" && isRead) {
        const store = createStore(env);
        const { connected } = await resolveSessionConnection(request, store);
        return htmlResponse(
          renderPrivacyPage({ connected }),
          200,
          { "Cache-Control": connected ? "no-store" : "public, max-age=300" },
          isHead,
        );
      }

      if (pathname === "/" && isRead) {
        const wantDemo = url.searchParams.get("demo") === "1";
        const refresh = url.searchParams.get("refresh") === "1";
        const store = createStore(env);
        const { sessionId, connected } = await resolveSessionConnection(request, store);

        if (wantDemo || !connected) {
          const market = getDemoMarketData({ includeFullSeries: false });
          return htmlResponse(
            renderHomePage(market, { connected, recap: getDemoRecap() }),
            200,
            { "Cache-Control": "public, max-age=60" },
            isHead,
          );
        }

        try {
          const [market, recap] = await Promise.all([
            getLiveMarket({ env, store, sessionId, refresh }),
            store.getJSON(getRecapKey(sessionId)),
          ]);
          return htmlResponse(
            renderHomePage(market, { connected: true, recap }),
            200,
            { "Cache-Control": "no-store" },
            isHead,
          );
        } catch (err) {
          return renderLiveErrorNotice(err, isHead);
        }
      }

      if ((pathname === "/card" || pathname === "/card.svg") && isRead) {
        const wantDemo = url.searchParams.get("demo") === "1";
        const refresh = url.searchParams.get("refresh") === "1";
        const store = createStore(env);
        const { sessionId, connected, token } = await resolveSessionConnection(request, store);

        let market;
        let username;
        if (wantDemo || !connected) {
          market = getDemoMarketData({ includeFullSeries: false });
          username = "demo_shareholder";
        } else {
          try {
            market = await getLiveMarket({ env, store, sessionId, refresh });
            username =
              token && typeof token.username === "string" && token.username.trim()
                ? token.username.trim()
                : undefined;
          } catch (err) {
            if (pathname === "/card.svg") {
              const status = err instanceof LiveDataError ? err.status : 502;
              return jsonResponse(
                { error: status === 401 ? "not_connected" : "upstream_error" },
                status,
                { "Cache-Control": "no-store" },
                isHead,
              );
            }
            return renderLiveErrorNotice(err, isHead);
          }
        }

        const isDemo = market.mode === "demo";
        const cacheHeader = { "Cache-Control": isDemo ? "public, max-age=60" : "no-store" };

        if (pathname === "/card.svg") {
          return svgResponse(
            renderShareholderCardSvg(market, { username }),
            200,
            cacheHeader,
            isHead,
          );
        }

        const cardSvgUrl = `${url.origin}/card.svg${isDemo ? "?demo=1" : ""}`;
        return htmlResponse(
          renderCardPage(market, { connected, username, cardSvgUrl }),
          200,
          cacheHeader,
          isHead,
        );
      }

      if (pathname === "/analysis" && isRead) {
        const wantDemo = url.searchParams.get("demo") === "1";
        const refresh = url.searchParams.get("refresh") === "1";
        const requestedTickerRaw = url.searchParams.get("ticker");
        const requestedConfig = requestedTickerRaw ? findTickerBySymbol(requestedTickerRaw) : null;
        const store = createStore(env);
        const { sessionId, connected } = await resolveSessionConnection(request, store);

        let data;
        let isDemo;
        let generatedAt;
        if (wantDemo || !connected) {
          const demoWorkouts = getDemoWorkouts();
          const demoMeta = getDemoMarketData({ includeFullSeries: false });
          data = {
            workouts: demoWorkouts.workouts,
            templateMuscleById: demoWorkouts.templateMuscleById,
            workoutCount: demoMeta.workoutCount,
            truncated: false,
          };
          generatedAt = demoMeta.generatedAt;
          isDemo = true;
        } else {
          try {
            data = await getLiveWorkoutsAndTemplates({ env, store, sessionId, refresh });
            generatedAt = new Date().toISOString();
            isDemo = false;
          } catch (err) {
            return renderLiveErrorNotice(err, isHead);
          }
        }

        const analysis = computeAnalysis({
          workouts: data.workouts,
          templateMuscleById: data.templateMuscleById,
        });
        const selectedTicker = requestedConfig
          ? analysis.tickers.find((t) => t.symbol === requestedConfig.symbol) || analysis.topTicker
          : analysis.topTicker;

        return htmlResponse(
          renderAnalysisPage(analysis, {
            connected,
            isDemo,
            ipo: !isDemo && data.workoutCount < 3,
            selectedTicker,
            workoutCount: data.workoutCount,
            truncated: data.truncated,
            generatedAt,
          }),
          200,
          { "Cache-Control": isDemo ? "public, max-age=60" : "no-store" },
          isHead,
        );
      }

      if (pathname.startsWith("/ticker/") && isRead) {
        const rawSymbol = pathname.slice("/ticker/".length);
        const tickerConfig = findTickerBySymbol(rawSymbol);
        if (!tickerConfig || rawSymbol.includes("/")) {
          return htmlResponse(
            renderNotFoundPage(pathname),
            404,
            { "Cache-Control": "no-store" },
            isHead,
          );
        }

        const wantDemo = url.searchParams.get("demo") === "1";
        const refresh = url.searchParams.get("refresh") === "1";
        const store = createStore(env);
        const { sessionId, connected } = await resolveSessionConnection(request, store);

        let market;
        if (wantDemo || !connected) {
          market = getDemoMarketData({ includeFullSeries: true });
        } else {
          try {
            market = await getLiveMarket({ env, store, sessionId, refresh });
          } catch (err) {
            return renderLiveErrorNotice(err, isHead);
          }
        }

        const ticker = market.tickers.find((t) => t.symbol === tickerConfig.symbol);
        if (!ticker) {
          return htmlResponse(
            renderNotFoundPage(pathname),
            404,
            { "Cache-Control": "no-store" },
            isHead,
          );
        }

        const isDemo = market.mode === "demo";
        return htmlResponse(
          renderTickerDetailPage(ticker, market, { connected }),
          200,
          { "Cache-Control": isDemo ? "public, max-age=60" : "no-store" },
          isHead,
        );
      }

      if (pathname === "/oauth/authorize" && method === "GET") {
        const store = createStore(env);
        const res = await handleOAuthAuthorize(request, env, store);
        return withSecurityHeaders(res);
      }

      if (pathname === "/oauth/callback" && method === "GET") {
        const store = createStore(env);
        const res = await handleOAuthCallback(request, env, store);
        return withSecurityHeaders(res);
      }

      if (pathname === "/oauth/logout" && method === "GET") {
        const store = createStore(env);
        const sessionId = getSessionId(request);
        if (sessionId) {
          const token = await store.getToken(sessionId);
          if (token && token.user_id) {
            await store.delete(getHevyUserMapKey(String(token.user_id)));
          }
          await store.deleteToken(sessionId);
          await store.delete(getWorkoutCacheKey(sessionId));
          await store.delete(getRecapKey(sessionId));
        }
        const isSecure = url.protocol === "https:";
        return new Response(null, {
          status: 302,
          headers: {
            Location: "/",
            "Set-Cookie": buildClearSessionCookie(isSecure),
            "Cache-Control": "no-store",
            ...SECURITY_HEADERS,
          },
        });
      }

      return htmlResponse(
        renderNotFoundPage(pathname),
        404,
        { "Cache-Control": "no-store" },
        isHead,
      );
    } catch {
      if (pathname === "/health" || pathname === "/webhook/hevy" || pathname.startsWith("/api/")) {
        return jsonResponse(
          { ok: false, error: "internal_error" },
          500,
          { "Cache-Control": "no-store" },
          isHead,
        );
      }

      return htmlResponse(
        renderNoticePage({
          status: 500,
          code: "500 // CIRCUIT BREAKER",
          title: "Trading Halted",
          message: "An unexpected Worker error occurred while serving this request.",
          ctaHref: "/",
          ctaLabel: "Return to Terminal",
        }),
        500,
        { "Cache-Control": "no-store" },
        isHead,
      );
    }
  },
};
