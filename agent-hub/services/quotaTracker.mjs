/**
 * quotaTracker.mjs
 * Registro de consumo por proveedor de IA y por key: requests, tokens, 429/401/5xx,
 * headers x-ratelimit-* y cooldowns. Calcula restante, consumo por minuto (15 min)
 * y ETA de agotamiento.
 *
 * Nunca guarda una key: cada key se identifica por su huella SHA-256 (10 caracteres)
 * y su índice dentro del pool.
 *
 * Persistencia: agent-hub/data/ai_quota.json (ignorado por git). No escribe en Atlas.
 * AI_QUOTA_FILE cambia la ruta; AI_QUOTA_PERSIST=false la desactiva (tests).
 */
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const WINDOW_MS = 24 * 60 * 60 * 1000;
const BURN_WINDOW_MS = 15 * 60 * 1000;

export const QUOTA_ALERT_THRESHOLDS = Object.freeze({
  lowRemainingPct: 15,
  etaMinutes: 30
});

let now = () => Date.now();
let entries = new Map(); // `${provider}:${fingerprint}` -> entry
let persistTimer = null;
let loaded = false;

function quotaFile() {
  return process.env.AI_QUOTA_FILE
    ? path.resolve(process.env.AI_QUOTA_FILE)
    : path.resolve(__dirname, "../data/ai_quota.json");
}

function persistEnabled() {
  return String(process.env.AI_QUOTA_PERSIST || "true").toLowerCase() !== "false";
}

export function keyFingerprint(key) {
  if (!key) return "none";
  return crypto.createHash("sha256").update(String(key)).digest("hex").slice(0, 10);
}

function load() {
  if (loaded) return;
  loaded = true;
  if (!persistEnabled()) return;
  try {
    const file = quotaFile();
    if (!fs.existsSync(file)) return;
    const data = JSON.parse(fs.readFileSync(file, "utf-8"));
    for (const e of data.entries || []) {
      entries.set(`${e.provider}:${e.fingerprint}`, e);
    }
    prune();
  } catch (err) {
    console.error("[QuotaTracker] No se pudo leer el estado de cuota:", err.message);
  }
}

function schedulePersist() {
  if (!persistEnabled()) return;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      const file = quotaFile();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ savedAt: new Date(now()).toISOString(), entries: [...entries.values()] }, null, 2), "utf-8");
    } catch (err) {
      console.error("[QuotaTracker] No se pudo guardar el estado de cuota:", err.message);
    }
  }, 500);
  persistTimer.unref?.();
}

function prune() {
  const cutoff = now() - WINDOW_MS;
  for (const e of entries.values()) {
    e.events = (e.events || []).filter(ev => ev.t >= cutoff);
  }
}

function getEntry(provider, key, keyIndex) {
  load();
  const fingerprint = keyFingerprint(key);
  const id = `${provider}:${fingerprint}`;
  if (!entries.has(id)) {
    entries.set(id, {
      provider,
      fingerprint,
      keyIndex: keyIndex ?? null,
      events: [],
      counters: { requests: 0, tokens: 0, s429: 0, s401: 0, s5xx: 0, errors: 0 },
      lastStatus: null,
      lastError: null,
      lastAt: null,
      rateLimit: null,
      cooldownUntil: 0,
      state: "ok"
    });
  }
  const e = entries.get(id);
  if (keyIndex !== undefined && keyIndex !== null) e.keyIndex = keyIndex;
  return e;
}

/** Duraciones de rate limit: "6s", "2m59.56s", "1h2m", "120ms" o segundos sueltos. */
export function parseDurationMs(value) {
  if (value === undefined || value === null || value === "") return null;
  const s = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(parseFloat(s) * 1000);
  const re = /(\d+(?:\.\d+)?)(ms|h|m|s)/g;
  let total = 0;
  let matched = false;
  let m;
  while ((m = re.exec(s))) {
    matched = true;
    const n = parseFloat(m[1]);
    total += m[2] === "h" ? n * 3600000 : m[2] === "m" ? n * 60000 : m[2] === "s" ? n * 1000 : n;
  }
  return matched ? Math.round(total) : null;
}

/** Retry-After: segundos o fecha HTTP. */
export function parseRetryAfterMs(value) {
  if (!value) return null;
  const s = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(parseFloat(s) * 1000);
  const date = Date.parse(s);
  return Number.isNaN(date) ? null : Math.max(date - now(), 0);
}

function readHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  return headers[name] ?? headers[name.toLowerCase()] ?? null;
}

function toNumber(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function parseRateLimitHeaders(headers) {
  const rl = {
    limitRequests: toNumber(readHeader(headers, "x-ratelimit-limit-requests")),
    remainingRequests: toNumber(readHeader(headers, "x-ratelimit-remaining-requests")),
    resetRequestsMs: parseDurationMs(readHeader(headers, "x-ratelimit-reset-requests")),
    limitTokens: toNumber(readHeader(headers, "x-ratelimit-limit-tokens")),
    remainingTokens: toNumber(readHeader(headers, "x-ratelimit-remaining-tokens")),
    resetTokensMs: parseDurationMs(readHeader(headers, "x-ratelimit-reset-tokens"))
  };
  const hasAny = Object.values(rl).some(v => v !== null);
  return hasAny ? { ...rl, observedAt: now() } : null;
}

/**
 * Registra una llamada a un proveedor.
 * result: { status, usage: { totalTokens }, headers, error, model, latencyMs, keyIndex }
 */
export function recordProviderCall(provider, key, result = {}) {
  const e = getEntry(provider, key, result.keyIndex);
  const status = Number(result.status) || 0;
  const tokens = Number(result.usage?.totalTokens) || 0;
  e.seq = (e.seq || 0) + 1;
  e.events.push({ t: now(), seq: e.seq, status, tokens });
  e.counters.requests += 1;
  e.counters.tokens += tokens;
  if (status === 429) e.counters.s429 += 1;
  else if (status === 401 || status === 403) e.counters.s401 += 1;
  else if (status >= 500) e.counters.s5xx += 1;
  if (result.error || status === 0 || status >= 400) e.counters.errors += 1;
  e.lastStatus = status;
  e.lastError = result.error ? String(result.error).slice(0, 160) : null;
  e.lastAt = now();
  if (result.model) e.lastModel = result.model;
  const rl = parseRateLimitHeaders(result.headers);
  // observedSeq: las llamadas posteriores (sin headers) se descuentan por secuencia, no por reloj.
  if (rl) e.rateLimit = { ...rl, observedSeq: e.seq };
  if (status >= 200 && status < 300 && e.state === "invalid") e.state = "ok";
  prune();
  schedulePersist();
  return e;
}

export function markKeyCooldown(provider, key, untilMs, state = "cooldown", keyIndex) {
  const e = getEntry(provider, key, keyIndex);
  e.cooldownUntil = untilMs;
  e.state = state;
  schedulePersist();
}

/** Estado guardado de una key (cooldown, inválida o agotada), para sobrevivir a reinicios. */
export function getKeyState(provider, key) {
  load();
  const e = entries.get(`${provider}:${keyFingerprint(key)}`);
  if (!e) return null;
  return { cooldownUntil: e.cooldownUntil || 0, state: e.state, lastStatus: e.lastStatus };
}

function configuredLimits(provider) {
  const p = provider.toUpperCase().replace(/[^A-Z0-9]/g, "_");
  const num = (name) => toNumber(process.env[`${p}_${name}`]);
  return { rpm: num("RPM_LIMIT"), rpd: num("RPD_LIMIT"), tpm: num("TPM_LIMIT") };
}

function keySnapshot(e, t) {
  const sinceDay = t - WINDOW_MS;
  const sinceBurn = t - BURN_WINDOW_MS;
  const sinceMinute = t - 60000;
  const dayEvents = e.events.filter(ev => ev.t >= sinceDay);
  const burnEvents = e.events.filter(ev => ev.t >= sinceBurn);
  const requests15m = burnEvents.length;
  const tokens15m = burnEvents.reduce((a, ev) => a + (ev.tokens || 0), 0);
  const requestsPerMin = requests15m / 15;
  const tokensPerMin = tokens15m / 15;
  const limits = configuredLimits(e.provider);

  let remaining = null;
  let limit = null;
  let source = "unknown";
  const rl = e.rateLimit;
  const rlFresh = rl && rl.remainingRequests !== null &&
    (rl.resetRequestsMs === null || t < rl.observedAt + rl.resetRequestsMs);
  if (rlFresh) {
    // Las llamadas posteriores al header también consumen.
    const usedSince = rl.observedSeq !== undefined
      ? e.events.filter(ev => (ev.seq || 0) > rl.observedSeq).length
      : e.events.filter(ev => ev.t > rl.observedAt).length;
    remaining = Math.max(rl.remainingRequests - usedSince, 0);
    limit = rl.limitRequests;
    source = "header";
  } else if (limits.rpd) {
    remaining = Math.max(limits.rpd - dayEvents.length, 0);
    limit = limits.rpd;
    source = "configured";
  }

  const remainingPct = remaining !== null && limit ? Math.round((remaining / limit) * 1000) / 10 : null;
  const etaMinutes = remaining !== null && requestsPerMin > 0 ? Math.round((remaining / requestsPerMin) * 10) / 10 : null;
  const minuteCount = e.events.filter(ev => ev.t >= sinceMinute).length;
  const inCooldown = e.cooldownUntil && t < e.cooldownUntil;

  return {
    keyIndex: e.keyIndex,
    fingerprint: e.fingerprint,
    state: inCooldown ? e.state : (e.state === "invalid" ? "invalid" : "ok"),
    cooldownUntil: inCooldown ? new Date(e.cooldownUntil).toISOString() : null,
    counters: { ...e.counters },
    requests24h: dayEvents.length,
    requests15m,
    tokens15m,
    requestsPerMin: Math.round(requestsPerMin * 100) / 100,
    tokensPerMin: Math.round(tokensPerMin * 10) / 10,
    rpmUsed: minuteCount,
    rpmLimit: limits.rpm,
    remaining,
    limit,
    remainingSource: source,
    remainingPct,
    etaMinutes,
    rateLimitHeaders: rl ? {
      remainingRequests: rl.remainingRequests,
      limitRequests: rl.limitRequests,
      remainingTokens: rl.remainingTokens,
      limitTokens: rl.limitTokens,
      resetRequestsMs: rl.resetRequestsMs,
      resetTokensMs: rl.resetTokensMs,
      observedAt: new Date(rl.observedAt).toISOString()
    } : null,
    lastStatus: e.lastStatus,
    lastError: e.lastError,
    lastModel: e.lastModel || null,
    lastAt: e.lastAt ? new Date(e.lastAt).toISOString() : null
  };
}

/**
 * Foto de la cuota. `pools` (opcional): { provider: [{ index, fingerprint }] } para
 * incluir keys configuradas que aún no se han usado y saber si todas están en cooldown.
 */
export function getQuotaSnapshot(pools = {}) {
  load();
  prune();
  const t = now();
  const providers = new Set([...Object.keys(pools), ...[...entries.values()].map(e => e.provider)]);
  const result = [];

  for (const provider of providers) {
    const configured = pools[provider] || [];
    const keyEntries = [...entries.values()].filter(e => e.provider === provider);
    const keys = keyEntries.map(e => keySnapshot(e, t));
    for (const k of configured) {
      if (!keys.find(x => x.fingerprint === k.fingerprint)) {
        keys.push(keySnapshot({ provider, fingerprint: k.fingerprint, keyIndex: k.index, events: [], counters: { requests: 0, tokens: 0, s429: 0, s401: 0, s5xx: 0, errors: 0 }, state: "ok", cooldownUntil: 0 }, t));
      }
    }
    // Solo cuentan las keys que siguen configuradas (si se pasó la lista).
    const active = configured.length ? keys.filter(k => configured.some(c => c.fingerprint === k.fingerprint)) : keys;
    active.sort((a, b) => (a.keyIndex ?? 99) - (b.keyIndex ?? 99));

    const known = active.filter(k => k.remaining !== null);
    const remaining = known.length && known.length === active.length ? known.reduce((a, k) => a + k.remaining, 0) : null;
    const limit = known.length && known.length === active.length && known.every(k => k.limit) ? known.reduce((a, k) => a + k.limit, 0) : null;
    const requestsPerMin = active.reduce((a, k) => a + k.requestsPerMin, 0);
    const remainingPct = remaining !== null && limit ? Math.round((remaining / limit) * 1000) / 10 : null;
    const etaMinutes = remaining !== null && requestsPerMin > 0 ? Math.round((remaining / requestsPerMin) * 10) / 10 : null;
    const allCooldown = active.length > 0 && active.every(k => k.cooldownUntil || k.state === "invalid");

    const alerts = [];
    if (remainingPct !== null && remainingPct < QUOTA_ALERT_THRESHOLDS.lowRemainingPct) {
      alerts.push({ code: "LOW_REMAINING", message: `Queda ${remainingPct}% de la cuota` });
    }
    if (etaMinutes !== null && etaMinutes < QUOTA_ALERT_THRESHOLDS.etaMinutes) {
      alerts.push({ code: "ETA_SHORT", message: `Al ritmo actual se agota en ${etaMinutes} min` });
    }
    if (allCooldown) {
      alerts.push({ code: "ALL_KEYS_COOLDOWN", message: "Todas las keys están en cooldown o son inválidas" });
    }

    result.push({
      provider,
      keyCount: active.length,
      remaining,
      limit,
      remainingPct,
      remainingSource: remaining === null ? "unknown" : (active.every(k => k.remainingSource === "header") ? "header" : "mixed/configured"),
      requests15m: active.reduce((a, k) => a + k.requests15m, 0),
      tokens15m: active.reduce((a, k) => a + k.tokens15m, 0),
      requestsPerMin: Math.round(requestsPerMin * 100) / 100,
      etaMinutes,
      allKeysInCooldown: allCooldown,
      alerts,
      keys: active
    });
  }

  result.sort((a, b) => a.provider.localeCompare(b.provider));
  return {
    generatedAt: new Date(t).toISOString(),
    windowMinutes: 15,
    thresholds: { ...QUOTA_ALERT_THRESHOLDS },
    providers: result,
    alerts: result.flatMap(p => p.alerts.map(a => ({ provider: p.provider, ...a })))
  };
}

/** Solo para tests. */
export function __resetQuotaForTests({ clock } = {}) {
  entries = new Map();
  loaded = true;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = null;
  now = clock || (() => Date.now());
}
