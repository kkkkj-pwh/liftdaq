/**
 * KV storage wrapper for Liftdaq.
 *
 * Uses Cloudflare KV binding `env.LIFTDQ_KV` in production and transparently
 * falls back to an in-memory Map for local Node/dev debugging when unbound.
 */

const PREFIX = {
  oauthState: "oauth:state:",
  oauthToken: "oauth:token:",
  cache: "cache:",
};

// Module-scoped fallback store so state persists across requests within one
// local process or single isolate when LIFTDQ_KV is not bound.
const memoryStore = new Map();

/**
 * In-memory KV-compatible store with TTL expiration support.
 */
function createMemoryKV() {
  function purgeIfExpired(key) {
    const entry = memoryStore.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== null && Date.now() >= entry.expiresAt) {
      memoryStore.delete(key);
      return null;
    }
    return entry;
  }

  return {
    async get(key, options) {
      const entry = purgeIfExpired(key);
      if (!entry) return null;
      const type = typeof options === "string" ? options : options?.type;
      if (type === "json") {
        try {
          return JSON.parse(entry.value);
        } catch {
          return null;
        }
      }
      return entry.value;
    },

    async put(key, value, options = {}) {
      const serialized = typeof value === "string" ? value : JSON.stringify(value);
      let expiresAt = null;
      if (typeof options.expirationTtl === "number" && Number.isFinite(options.expirationTtl)) {
        expiresAt = Date.now() + options.expirationTtl * 1000;
      } else if (typeof options.expiration === "number" && Number.isFinite(options.expiration)) {
        expiresAt = options.expiration * 1000;
      }
      memoryStore.set(key, { value: serialized, expiresAt });
    },

    async delete(key) {
      memoryStore.delete(key);
    },
  };
}

/**
 * Creates a typed storage facade bound to `env.LIFTDQ_KV` (or memory fallback).
 *
 * @param {Record<string, any>} env
 */
export function createStore(env = {}) {
  const hasKV = Boolean(env && env.LIFTDQ_KV && typeof env.LIFTDQ_KV.get === "function");
  const kv = hasKV ? env.LIFTDQ_KV : createMemoryKV();

  async function getJSON(key) {
    return kv.get(key, { type: "json" });
  }

  async function putJSON(key, value, expirationTtl) {
    const options = expirationTtl ? { expirationTtl } : undefined;
    await kv.put(key, JSON.stringify(value), options);
  }

  return {
    /** True when running on the local in-memory Map fallback. */
    isMemoryFallback: !hasKV,

    get(key, options) {
      return kv.get(key, options);
    },

    put(key, value, options) {
      return kv.put(key, value, options);
    },

    delete(key) {
      return kv.delete(key);
    },

    getJSON,

    putJSON,

    /** Persist a short-lived OAuth CSRF state nonce (default 10 min). */
    saveOAuthState(state, payload = {}, ttlSeconds = 600) {
      return putJSON(`${PREFIX.oauthState}${state}`, payload, ttlSeconds);
    },

    /** Read and delete an OAuth state nonce so it can only be used once. */
    async consumeOAuthState(state) {
      if (!state) return null;
      const key = `${PREFIX.oauthState}${state}`;
      const record = await getJSON(key);
      if (!record) return null;
      await kv.delete(key);
      return record;
    },

    /** Load persisted OAuth token bundle for a user/session id. */
    getToken(userId) {
      if (!userId) return Promise.resolve(null);
      return getJSON(`${PREFIX.oauthToken}${userId}`);
    },

    /** Persist rotated OAuth token bundle for a user/session id. */
    saveToken(userId, tokenRecord, ttlSeconds) {
      return putJSON(`${PREFIX.oauthToken}${userId}`, tokenRecord, ttlSeconds);
    },

    /** Remove persisted OAuth token bundle for a user/session id. */
    deleteToken(userId) {
      if (!userId) return Promise.resolve();
      return kv.delete(`${PREFIX.oauthToken}${userId}`);
    },

    /** Read a cached JSON payload. */
    getCache(key) {
      return getJSON(`${PREFIX.cache}${key}`);
    },

    /** Write a cached JSON payload with TTL (default 5 min). */
    setCache(key, value, ttlSeconds = 300) {
      return putJSON(`${PREFIX.cache}${key}`, value, ttlSeconds);
    },
  };
}
