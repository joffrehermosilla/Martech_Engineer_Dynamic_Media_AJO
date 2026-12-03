import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
import {
  externalCallsAllowed, isProviderAllowed, isStrictMode, isBankMode, getExecutionMode,
  INTEGRATION_MODES, maskSecret, redactKnownSecrets
} from "./executionPolicy.mjs";
import {
  recordProviderCall as recordQuotaCall, markKeyCooldown, keyFingerprint, parseRetryAfterMs, getKeyState
} from "./quotaTracker.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../.env.local") });
dotenv.config({ path: path.resolve(__dirname, "../../.env") });

const COOLDOWN_429_MS = 60 * 1000;
const COOLDOWN_INVALID_MS = 60 * 60 * 1000;

/**
 * Lee las keys de un proveedor desde el entorno.
 * Admite X, X2..N, X_2..N y listas separadas por coma. Quita duplicados y placeholders.
 */
export function collectKeys(baseNames, env = process.env) {
  const ordered = [];
  for (const base of baseNames) {
    const re = new RegExp(`^${base}_?(\\d+)$`);
    const numbered = Object.keys(env)
      .map(name => ({ name, m: name.match(re) }))
      .filter(x => x.m)
      .sort((a, b) => Number(a.m[1]) - Number(b.m[1]))
      .map(x => x.name);
    for (const name of [base, ...numbered]) {
      if (env[name] !== undefined) ordered.push(env[name]);
    }
  }
  const keys = [];
  for (const raw of ordered) {
    for (const k of String(raw).split(",").map(v => v.trim())) {
      if (!k || isPlaceholderKey(k) || keys.includes(k)) continue;
      keys.push(k);
    }
  }
  return keys;
}

function isPlaceholderKey(k) {
  return /^your[_-]/i.test(k) || k.includes("<") || /^x+$/i.test(k) || /^(changeme|placeholder)$/i.test(k);
}

/**
 * Pool de keys por proveedor: rotación, cooldowns y estado por key.
 */
class KeyPool {
  constructor(providerId, baseNames) {
    this.providerId = providerId;
    this.baseNames = baseNames;
    this.reload();
  }

  reload() {
    this.keys = collectKeys(this.baseNames);
    this.currentIndex = 0;
    this.keyState = new Map(); // key -> { cooldownUntil, state, lastStatus }
  }

  indexOf(key) {
    return this.keys.indexOf(key);
  }

  /** Estado de la key: el de esta sesión o, si no hay, el guardado en el registro de cuota. */
  stateOf(key) {
    return this.keyState.get(key) || getKeyState(this.providerId, key) || {};
  }

  isAvailable(key, now = Date.now()) {
    return now >= (this.stateOf(key).cooldownUntil || 0);
  }

  /** Key activa que no esté en cooldown, o null si todas lo están. */
  getActiveKey() {
    if (this.keys.length === 0) return null;
    const now = Date.now();
    for (let i = 0; i < this.keys.length; i++) {
      const idx = (this.currentIndex + i) % this.keys.length;
      if (this.isAvailable(this.keys[idx], now)) {
        this.currentIndex = idx;
        return this.keys[idx];
      }
    }
    return null;
  }

  /** Keys disponibles en orden de rotación, empezando por la activa. */
  availableKeys() {
    const now = Date.now();
    const out = [];
    for (let i = 0; i < this.keys.length; i++) {
      const key = this.keys[(this.currentIndex + i) % this.keys.length];
      if (this.isAvailable(key, now)) out.push(key);
    }
    return out;
  }

  /**
   * Aplica la política de cooldown según el resultado:
   * - 429: cooldown (Retry-After si viene, si no 60 s) y rota.
   * - 401/403: key inválida, 1 h y rota.
   * - 5xx / timeout / red: no castiga la key; el router pasa al siguiente proveedor.
   * - 400/404 y demás 4xx: error del request; no castiga la key.
   */
  markResult(key, status, retryAfterMs = null, { quotaExhausted = false } = {}) {
    const prev = this.keyState.get(key) || {};
    const idx = this.indexOf(key);
    if (status === 429 && quotaExhausted) {
      // Sin saldo o cuota agotada: no se arregla en 60 s.
      const until = Date.now() + COOLDOWN_INVALID_MS;
      this.keyState.set(key, { ...prev, cooldownUntil: until, state: "exhausted", lastStatus: status });
      markKeyCooldown(this.providerId, key, until, "exhausted", idx);
      this.currentIndex = (idx + 1) % this.keys.length;
      console.error(`[KeyPool ${this.providerId}] key #${idx + 1} sin cuota/saldo (429)`);
    } else if (status === 429) {
      const until = Date.now() + (retryAfterMs ?? COOLDOWN_429_MS);
      this.keyState.set(key, { ...prev, cooldownUntil: until, state: "cooldown", lastStatus: status });
      markKeyCooldown(this.providerId, key, until, "cooldown", idx);
      this.currentIndex = (idx + 1) % this.keys.length;
      console.error(`[KeyPool ${this.providerId}] key #${idx + 1} en cooldown (429)`);
    } else if (status === 401 || status === 403) {
      const until = Date.now() + COOLDOWN_INVALID_MS;
      this.keyState.set(key, { ...prev, cooldownUntil: until, state: "invalid", lastStatus: status });
      markKeyCooldown(this.providerId, key, until, "invalid", idx);
      this.currentIndex = (idx + 1) % this.keys.length;
      console.error(`[KeyPool ${this.providerId}] key #${idx + 1} marcada como inválida (${status})`);
    } else {
      this.keyState.set(key, { ...prev, lastStatus: status, state: status >= 200 && status < 300 ? "ok" : (prev.state || "ok") });
    }
  }

  hasAvailableKey() {
    return this.keys.length > 0;
  }

  status() {
    const now = Date.now();
    return this.keys.map((key, index) => {
      const st = this.stateOf(key);
      const inCooldown = (st.cooldownUntil || 0) > now;
      return {
        index,
        masked: maskSecret(key),
        fingerprint: keyFingerprint(key),
        state: inCooldown ? st.state : "ok",
        cooldownUntil: inCooldown ? new Date(st.cooldownUntil).toISOString() : null,
        lastStatus: st.lastStatus ?? null
      };
    });
  }
}

// Pools de keys por proveedor
const pools = {
  gemini: new KeyPool("gemini", ["GEMINI_API_KEY", "GOOGLE_AI_API_KEY"]),
  groq: new KeyPool("groq", ["GROQ_API_KEY"]),
  openai: new KeyPool("openai", ["OPENAI_API_KEY"]),
  deepseek: new KeyPool("deepseek", ["DEEPSEEK_API_KEY"])
};

/** Relee las keys del entorno (tests o cambio de .env sin reiniciar). */
export function reloadKeyPools() {
  for (const pool of Object.values(pools)) pool.reload();
}

/** Lista { index, fingerprint } por proveedor, para el snapshot de cuota. */
export function getKeyPoolFingerprints() {
  const out = {};
  for (const [id, pool] of Object.entries(pools)) {
    out[id] = pool.keys.map((k, index) => ({ index, fingerprint: keyFingerprint(k) }));
  }
  const ffId = process.env.FIREFLY_CLIENT_ID || process.env.ADOBE_CLIENT_ID;
  if (ffId) out["adobe-firefly"] = [{ index: 0, fingerprint: keyFingerprint(ffId) }];
  return out;
}

/** Registro de cuota con índice de key. */
function recordProviderCall(providerId, key, result) {
  const pool = pools[providerId];
  const keyIndex = pool ? pool.indexOf(key) : 0;
  return recordQuotaCall(providerId, key, { ...result, keyIndex });
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Provider Capability Registry
 */
export const CAPABILITIES = {
  TEXT_REASONING: "text_reasoning",
  VISION_ANALYSIS: "vision_analysis",
  IMAGE_GENERATION: "image_generation",
  IMAGE_EDITING: "image_editing",
  MCP_ORCHESTRATION: "mcp_orchestration"
};

export const PROVIDER_REGISTRY = [
  {
    providerId: "adobe-firefly",
    name: "Adobe Firefly Services (OAuth S2S / REST)",
    type: "EMBEDDED_OFFICIAL",
    capabilities: [CAPABILITIES.IMAGE_GENERATION, CAPABILITIES.IMAGE_EDITING],
    isAvailable: () => Boolean((process.env.FIREFLY_CLIENT_ID || process.env.ADOBE_CLIENT_ID) && (process.env.FIREFLY_CLIENT_SECRET || process.env.ADOBE_CLIENT_SECRET)),
    priority: 1
  },
  {
    providerId: "microsoft-copilot",
    name: "Microsoft Copilot & Copilot Studio (MCP Listener)",
    type: "MCP_ENTERPRISE",
    capabilities: [CAPABILITIES.TEXT_REASONING, CAPABILITIES.MCP_ORCHESTRATION],
    // Hoy es un stub: no hace ninguna llamada externa (ver executeCopilotOrchestration).
    isAvailable: () => Boolean(process.env.COPILOT_TOKEN || process.env.AZURE_OPENAI_KEY || process.env.COPILOT_ENDPOINT),
    isStub: true,
    priority: 2
  },
  {
    providerId: "groq",
    name: "Groq LPU (Llama-3 / GPT-OSS)",
    type: "FAST_LLM",
    capabilities: [CAPABILITIES.TEXT_REASONING],
    isAvailable: () => pools.groq.hasAvailableKey(),
    priority: 3
  },
  {
    providerId: "gemini",
    name: "Google Gemini",
    type: "MULTIMODAL",
    capabilities: [CAPABILITIES.TEXT_REASONING, CAPABILITIES.VISION_ANALYSIS],
    isAvailable: () => pools.gemini.hasAvailableKey(),
    priority: 4
  },
  {
    providerId: "openai",
    name: "OpenAI GPT-4o / DALL-E",
    type: "MULTIMODAL_IMAGE",
    capabilities: [CAPABILITIES.TEXT_REASONING, CAPABILITIES.VISION_ANALYSIS, CAPABILITIES.IMAGE_GENERATION],
    isAvailable: () => pools.openai.hasAvailableKey(),
    priority: 5
  },
  {
    providerId: "deepseek",
    name: "DeepSeek V3 / R1",
    type: "REASONING_LLM",
    capabilities: [CAPABILITIES.TEXT_REASONING],
    isAvailable: () => pools.deepseek.hasAvailableKey(),
    priority: 6
  }
];

/** Configuración de cada proveedor de texto. Modelos y URLs configurables por entorno. */
function textProviderConfig(providerId) {
  switch (providerId) {
    case "groq":
      return { style: "openai", url: process.env.GROQ_API_URL || "https://api.groq.com/openai/v1/chat/completions", model: process.env.GROQ_MODEL || "openai/gpt-oss-120b" };
    case "openai":
      return { style: "openai", url: process.env.OPENAI_API_URL || "https://api.openai.com/v1/chat/completions", model: process.env.OPENAI_MODEL || "gpt-4o-mini" };
    case "deepseek":
      return { style: "openai", url: process.env.DEEPSEEK_API_URL || "https://api.deepseek.com/chat/completions", model: process.env.DEEPSEEK_MODEL || "deepseek-chat" };
    case "gemini": {
      const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";
      const baseUrl = process.env.GEMINI_API_URL || "https://generativelanguage.googleapis.com/v1beta/models";
      return { style: "gemini", url: `${baseUrl}/${model}:generateContent`, model };
    }
    default:
      return null;
  }
}

export function getTextProviderOrder() {
  const raw = process.env.AI_PROVIDER_ORDER || "groq,gemini,openai,deepseek";
  return raw.split(",").map(p => p.trim().toLowerCase()).filter(p => pools[p]);
}

/** Una llamada a un proveedor de texto con una key concreta. Nunca lanza. */
async function callTextProvider(providerId, apiKey, { system, prompt, maxTokens, temperature, timeoutMs }) {
  const cfg = textProviderConfig(providerId);
  const start = Date.now();
  try {
    let res;
    if (cfg.style === "gemini") {
      // La key va en header, no en la URL, para que no quede en logs.
      res = await fetchWithTimeout(cfg.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { temperature, maxOutputTokens: maxTokens }
        })
      }, timeoutMs);
    } else {
      const body = {
        model: cfg.model,
        messages: [{ role: "system", content: system }, { role: "user", content: prompt }],
        temperature,
        max_tokens: maxTokens
      };
      res = await fetchWithTimeout(cfg.url, {
        method: "POST",
        headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(body)
      }, timeoutMs);
    }

    const latencyMs = Date.now() - start;
    const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      const quotaExhausted = res.status === 429 && /insufficient_quota|no credits|quota exceeded|exceeded your current quota|billing/i.test(errText);
      return { ok: false, status: res.status, headers: res.headers, retryAfterMs, latencyMs, model: cfg.model, quotaExhausted, error: redactKnownSecrets(errText).replace(/\s+/g, " ").slice(0, 200) };
    }
    const data = await res.json();
    let text;
    let usage;
    let model = cfg.model;
    if (cfg.style === "gemini") {
      text = data.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("") || null;
      const u = data.usageMetadata || {};
      usage = { inputTokens: u.promptTokenCount ?? null, outputTokens: u.candidatesTokenCount ?? null, totalTokens: u.totalTokenCount ?? null };
      model = data.modelVersion || model;
    } else {
      text = data.choices?.[0]?.message?.content ?? null;
      const u = data.usage || {};
      usage = { inputTokens: u.prompt_tokens ?? null, outputTokens: u.completion_tokens ?? null, totalTokens: u.total_tokens ?? null };
      model = data.model || model;
    }
    return { ok: true, status: res.status, headers: res.headers, latencyMs, model, text, usage };
  } catch (err) {
    const reason = err.name === "AbortError" ? `Timeout (${timeoutMs}ms)` : err.message;
    return { ok: false, status: 0, latencyMs: Date.now() - start, model: cfg.model, error: redactKnownSecrets(reason).slice(0, 200) };
  }
}

const LOCAL_DETERMINISTIC_REPLY = (prompt) =>
  `[Respuesta Local Determinista - Modo Local]\nPropuesta de Brief para: "${String(prompt).slice(0, 80)}..."\nTitular: Préstamo al Toque BCP — Aprobación en minutos y dinero directo a tu cuenta.\nCanales: AJO InWeb & App BCP.\nDisclaimer: Sujeto a evaluación crediticia. TCEA referencial calculada en viabcp.com.`;

/**
 * Razonamiento de texto con rotación de keys y relevo entre proveedores.
 * Devuelve { success, reply, provider, model, mode, usage, latencyMs, fallbackLogs, error? }.
 *
 * - local: no llama a nadie. mode=simulated.
 * - bank: solo proveedores de BANK_ALLOWED_AI_PROVIDERS. Si ninguno de texto está permitido → unavailable.
 * - auto/cloud: cascada AI_PROVIDER_ORDER. Si todos fallan → unavailable (cloud) o respuesta de contingencia simulada (auto).
 */
export async function executeTextReasoning({ prompt, system, maxTokens = 1500, temperature = 0.2, providers } = {}) {
  const systemInstruction = system || "Eres un asistente de ingeniería Martech BCP.";
  const startedAt = Date.now();
  const timeoutMs = parseInt(process.env.AI_PROVIDER_TIMEOUT_MS, 10) || 20000;

  if (!externalCallsAllowed()) {
    return {
      success: true,
      reply: LOCAL_DETERMINISTIC_REPLY(prompt),
      provider: "local-deterministic",
      model: "local",
      mode: INTEGRATION_MODES.SIMULATED,
      usage: null,
      latencyMs: Date.now() - startedAt,
      fallbackLogs: [{ provider: "local", status: "OFFLINE_DETERMINISTIC_ACTIVE" }]
    };
  }

  const order = (providers || getTextProviderOrder()).filter(p => pools[p] && isProviderAllowed(p));
  const logs = [];

  if (order.length === 0) {
    return {
      success: false,
      reply: null,
      provider: "none",
      model: null,
      mode: INTEGRATION_MODES.UNAVAILABLE,
      usage: null,
      latencyMs: 0,
      fallbackLogs: logs,
      error: isBankMode() ? "NO_TEXT_PROVIDER_ALLOWED_IN_BANK_MODE" : "NO_TEXT_PROVIDER_CONFIGURED"
    };
  }

  for (const providerId of order) {
    const pool = pools[providerId];
    if (!pool.hasAvailableKey()) {
      logs.push({ provider: providerId, status: "NOT_CONFIGURED" });
      continue;
    }
    const keys = pool.availableKeys();
    if (keys.length === 0) {
      logs.push({ provider: providerId, status: "ALL_KEYS_COOLDOWN" });
      continue;
    }

    for (const apiKey of keys) {
      const keyIndex = pool.indexOf(apiKey);
      const r = await callTextProvider(providerId, apiKey, { system: systemInstruction, prompt, maxTokens, temperature, timeoutMs });
      recordProviderCall(providerId, apiKey, { status: r.status, usage: r.usage, headers: r.headers, error: r.error, model: r.model, latencyMs: r.latencyMs });
      pool.markResult(apiKey, r.status, r.retryAfterMs, { quotaExhausted: r.quotaExhausted });

      if (r.ok && r.text) {
        return {
          success: true,
          reply: r.text.trim(),
          provider: providerId,
          model: r.model,
          mode: INTEGRATION_MODES.REAL,
          usage: r.usage,
          keyIndex,
          latencyMs: r.latencyMs,
          fallbackLogs: logs
        };
      }

      logs.push({ provider: providerId, keyIndex, status: r.status || "NETWORK_ERROR", error: r.ok ? "Respuesta vacía" : r.error });
      // Solo 429 y 401/403 justifican probar otra key del mismo proveedor.
      if (!(r.status === 429 || r.status === 401 || r.status === 403)) break;
    }
  }

  if (isStrictMode()) {
    return {
      success: false,
      reply: null,
      provider: "none",
      model: null,
      mode: INTEGRATION_MODES.UNAVAILABLE,
      usage: null,
      latencyMs: Date.now() - startedAt,
      fallbackLogs: logs,
      error: "ALL_REMOTE_PROVIDERS_FAILED"
    };
  }

  // Modo AUTO: contingencia determinista local, marcada como simulada.
  return {
    success: false,
    reply: "Aviso de Contingencia: El router de IA ha operado en modo determinista local para proteger la gobernanza.",
    provider: "local-fallback",
    model: "local",
    mode: INTEGRATION_MODES.SIMULATED,
    usage: null,
    latencyMs: Date.now() - startedAt,
    fallbackLogs: logs,
    error: "ALL_REMOTE_PROVIDERS_FAILED"
  };
}

/**
 * Sonda mínima: una llamada por proveedor y por key (max_tokens bajo) para validar conexiones.
 * Devuelve filas sin keys: índice, key enmascarada, status, modelo, latencia, usage y headers de cuota.
 * Solo para scripts de validación con OK explícito; respeta la política de ejecución.
 */
export async function probeTextProviders({ providers, prompt = "Responde solo: OK", maxTokens = 8 } = {}) {
  const rows = [];
  const timeoutMs = parseInt(process.env.AI_PROVIDER_TIMEOUT_MS, 10) || 20000;
  for (const providerId of providers || Object.keys(pools)) {
    const pool = pools[providerId];
    if (!pool) continue;
    if (!isProviderAllowed(providerId)) {
      rows.push({ provider: providerId, keyIndex: null, result: "NOT_ALLOWED_IN_MODE", mode: INTEGRATION_MODES.UNAVAILABLE });
      continue;
    }
    if (pool.keys.length === 0) {
      rows.push({ provider: providerId, keyIndex: null, result: "NOT_CONFIGURED", mode: INTEGRATION_MODES.UNAVAILABLE });
      continue;
    }
    for (const [keyIndex, apiKey] of pool.keys.entries()) {
      const r = await callTextProvider(providerId, apiKey, { system: "Eres un verificador de conectividad.", prompt, maxTokens, temperature: 0, timeoutMs });
      recordProviderCall(providerId, apiKey, { status: r.status, usage: r.usage, headers: r.headers, error: r.error, model: r.model, latencyMs: r.latencyMs });
      pool.markResult(apiKey, r.status, r.retryAfterMs, { quotaExhausted: r.quotaExhausted });
      const h = r.headers && typeof r.headers.get === "function" ? r.headers : null;
      rows.push({
        provider: providerId,
        keyIndex,
        key: maskSecret(apiKey),
        status: r.status,
        mode: r.ok ? INTEGRATION_MODES.REAL : INTEGRATION_MODES.UNAVAILABLE,
        model: r.model,
        latencyMs: r.latencyMs,
        usage: r.usage || null,
        rateLimit: h ? {
          remainingRequests: h.get("x-ratelimit-remaining-requests"),
          limitRequests: h.get("x-ratelimit-limit-requests"),
          remainingTokens: h.get("x-ratelimit-remaining-tokens"),
          resetRequests: h.get("x-ratelimit-reset-requests")
        } : null,
        reply: r.ok ? String(r.text || "").slice(0, 40) : null,
        error: r.ok ? null : r.error
      });
    }
  }
  return rows;
}

/**
 * Compatibilidad con los llamadores existentes (server.mjs, mcp_server.mjs, tests).
 */
export async function executePromptWithFallback(prompt, systemInstruction = "Eres un asistente de ingeniería Martech BCP.") {
  const r = await executeTextReasoning({ prompt, system: systemInstruction });
  return {
    success: r.success,
    provider: r.provider,
    model: r.model,
    mode: r.mode,
    usage: r.usage,
    latencyMs: r.latencyMs,
    content: r.reply ?? (r.error === "ALL_REMOTE_PROVIDERS_FAILED"
      ? "Error en modo estricto: todos los proveedores remotos configurados fallaron o no están disponibles."
      : "No hay ningún proveedor de texto disponible en el modo actual."),
    isSimulated: r.mode === INTEGRATION_MODES.SIMULATED,
    fallbackLogs: r.fallbackLogs,
    ...(r.error ? { error: r.error } : {})
  };
}

/**
 * Estado real por proveedor y por key (sin exponer keys).
 */
export function getProviderStatus() {
  const localMode = !externalCallsAllowed();
  return PROVIDER_REGISTRY.map(p => {
    const pool = pools[p.providerId];
    const configured = pool ? pool.hasAvailableKey() : p.isAvailable();
    const allowed = isProviderAllowed(p.providerId);
    const keys = pool ? pool.status() : [];
    const usable = pool ? keys.some(k => k.state === "ok") : configured;

    let mode;
    let availability;
    if (localMode) { mode = INTEGRATION_MODES.SIMULATED; availability = "local_mode"; }
    else if (p.isStub) { mode = INTEGRATION_MODES.SIMULATED; availability = "stub"; }
    else if (!configured) { mode = INTEGRATION_MODES.UNAVAILABLE; availability = "not_configured"; }
    else if (!allowed) { mode = INTEGRATION_MODES.UNAVAILABLE; availability = "not_allowed"; }
    else if (!usable) {
      mode = INTEGRATION_MODES.UNAVAILABLE;
      availability = keys.every(k => k.state === "invalid") ? "invalid_credentials"
        : keys.every(k => k.state === "invalid" || k.state === "exhausted") ? "no_quota_or_invalid" : "all_keys_cooldown";
    }
    else { mode = INTEGRATION_MODES.REAL; availability = "ready"; }

    return {
      providerId: p.providerId,
      name: p.name,
      type: p.type,
      capabilities: p.capabilities,
      model: textProviderConfig(p.providerId)?.model || null,
      isConfigured: configured,
      allowedInCurrentMode: allowed,
      availability,
      mode,
      keyCount: pool ? pool.keys.length : (configured ? 1 : 0),
      activeKeyIndex: pool ? pool.currentIndex : 0,
      keys,
      executionMode: getExecutionMode()
    };
  });
}

/**
 * Generación de imágenes con Adobe Firefly Services (OAuth Server-to-Server).
 * Flujo: IMS (client_credentials) → firefly-api.adobe.io/v3/images/generate.
 *
 * Siempre devuelve `mode`:
 * - real:        imagen generada por Firefly.
 * - simulated:   modo local, o modo auto sin credenciales. Vista previa local, nunca una imagen de Firefly.
 * - unavailable: modo cloud/bank sin credenciales, o Firefly respondió con error. success=false.
 */
const FIREFLY_SIZES = {
  "1:1": { width: 2048, height: 2048 },
  "4:3": { width: 2304, height: 1792 },
  "3:4": { width: 1792, height: 2304 },
  "16:9": { width: 2688, height: 1536 }
};

let fireflyTokenCache = { token: null, expiresAt: 0, clientId: null };

function simulatedPreviewDataUri(prompt, size) {
  const label = String(prompt || "").replace(/[<>&"']/g, " ").slice(0, 70);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}" viewBox="0 0 1200 ${Math.round(1200 * size.height / size.width)}">` +
    `<rect width="100%" height="100%" fill="#eef0f5"/>` +
    `<text x="50%" y="45%" text-anchor="middle" font-family="sans-serif" font-size="44" fill="#1E3FD0">VISTA SIMULADA</text>` +
    `<text x="50%" y="55%" text-anchor="middle" font-family="sans-serif" font-size="24" fill="#333">${label}</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

async function getFireflyAccessToken(clientId, clientSecret, timeoutMs) {
  if (fireflyTokenCache.token && fireflyTokenCache.clientId === clientId && Date.now() < fireflyTokenCache.expiresAt) {
    return fireflyTokenCache.token;
  }
  const res = await fetchWithTimeout(process.env.FIREFLY_IMS_URL || "https://ims-na1.adobelogin.com/ims/token/v3", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientSecret,
      scope: process.env.FIREFLY_SCOPES || "openid,AdobeID,session,additional_info,read_organizations,firefly_api,ff_apis"
    })
  }, timeoutMs);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    const err = new Error(`Adobe IMS rechazó las credenciales (HTTP ${res.status}${data.error ? `, ${data.error}` : ""})`);
    err.status = res.status;
    throw err;
  }
  const ttlMs = (Number(data.expires_in) || 3600) * 1000;
  fireflyTokenCache = { token: data.access_token, clientId, expiresAt: Date.now() + Math.max(ttlMs - 60000, 0) };
  return data.access_token;
}

export async function executeFireflyGenerate(prompt, options = {}) {
  const clientId = process.env.FIREFLY_CLIENT_ID || process.env.ADOBE_CLIENT_ID;
  const clientSecret = process.env.FIREFLY_CLIENT_SECRET || process.env.ADOBE_CLIENT_SECRET;
  const aspectRatio = FIREFLY_SIZES[options.aspectRatio] ? options.aspectRatio : "16:9";
  const size = FIREFLY_SIZES[aspectRatio];
  const numVariations = Math.min(Math.max(parseInt(options.numVariations, 10) || 1, 1), 4);
  const timeoutMs = parseInt(process.env.AI_PROVIDER_TIMEOUT_MS, 10) || 20000;
  const base = { provider: "adobe-firefly", prompt, metadata: { aspectRatio, size, numVariations } };

  const simulated = (notice) => ({
    ...base,
    success: true,
    mode: INTEGRATION_MODES.SIMULATED,
    isSimulated: true,
    notice,
    imageUrl: simulatedPreviewDataUri(prompt, size),
    metadata: { ...base.metadata, model: "simulated-preview" }
  });
  const unavailable = (error, notice) => ({
    ...base,
    success: false,
    mode: INTEGRATION_MODES.UNAVAILABLE,
    isSimulated: false,
    imageUrl: null,
    error,
    notice
  });

  if (!externalCallsAllowed()) {
    return simulated("Modo local: Firefly no se llama. Vista previa simulada.");
  }
  if (!isProviderAllowed("adobe-firefly")) {
    return unavailable("PROVIDER_NOT_ALLOWED", "Firefly no está en BANK_ALLOWED_AI_PROVIDERS.");
  }
  if (!clientId || !clientSecret) {
    const notice = "Faltan FIREFLY_CLIENT_ID / FIREFLY_CLIENT_SECRET (OAuth Server-to-Server en Adobe Developer Console).";
    return isStrictMode() ? unavailable("FIREFLY_NOT_CONFIGURED", notice) : simulated(`${notice} Vista previa simulada.`);
  }

  const startTime = Date.now();
  try {
    const accessToken = await getFireflyAccessToken(clientId, clientSecret, timeoutMs);
    const genRes = await fetchWithTimeout(process.env.FIREFLY_API_URL || "https://firefly-api.adobe.io/v3/images/generate", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "x-api-key": clientId,
        "Authorization": `Bearer ${accessToken}`
      },
      body: JSON.stringify({ prompt, numVariations, size })
    }, timeoutMs);

    const genData = await genRes.json().catch(() => ({}));
    recordProviderCall("adobe-firefly", clientId, { status: genRes.status, headers: genRes.headers });
    if (!genRes.ok) {
      if (genRes.status === 401 || genRes.status === 403) fireflyTokenCache = { token: null, expiresAt: 0, clientId: null };
      return unavailable(`FIREFLY_HTTP_${genRes.status}`, redactKnownSecrets(genData.message || genData.error_code || genRes.statusText || "Error de Firefly").slice(0, 200));
    }

    const outputs = Array.isArray(genData.outputs) ? genData.outputs : [];
    const first = outputs[0];
    if (!first?.image?.url) {
      return unavailable("FIREFLY_EMPTY_RESPONSE", "Firefly respondió sin imagen.");
    }
    return {
      ...base,
      success: true,
      mode: INTEGRATION_MODES.REAL,
      isSimulated: false,
      imageUrl: first.image.url,
      images: outputs.map(o => ({ url: o.image?.url, seed: o.seed })),
      latencyMs: Date.now() - startTime,
      metadata: { ...base.metadata, model: genData.version || "firefly-v3", seed: first.seed ?? null }
    };
  } catch (err) {
    const reason = err.name === "AbortError" ? `Timeout (${timeoutMs}ms)` : err.message;
    recordProviderCall("adobe-firefly", clientId, { status: err.status || 0, error: reason });
    return unavailable("FIREFLY_REQUEST_FAILED", redactKnownSecrets(reason));
  }
}

/**
 * Escucha y orquestación con Microsoft Copilot / Copilot Studio & MCP
 */
export async function executeCopilotOrchestration(message, context = {}) {
  const token = process.env.COPILOT_TOKEN || process.env.AZURE_OPENAI_KEY;
  const endpoint = process.env.COPILOT_ENDPOINT;

  const mcpPayload = {
    protocol: "mcp-copilot-bridge-v1",
    client: "Microsoft Copilot Studio / GitHub Copilot",
    action: "DISPATCH_MCP_INTENT",
    query: message,
    context: {
      enterprise: "Banco de Crédito del Perú BCP",
      damRepository: "https://experience.adobe.com/?repoId=author-p187030-e1959235.adobeaemcloud.com",
      contentHub: "https://experience.adobe.com/#/@bcp/assets/contenthub/",
      ...context
    },
    suggestedTools: [
      "dam_search_assets",
      "governance_validate_mandamiento",
      "workfront_sync_task",
      "meta_whatsapp_preview"
    ],
    timestamp: new Date().toISOString()
  };

  return {
    success: true,
    provider: "microsoft-copilot",
    // Stub: no hay llamada a Copilot. Se marca como simulado aunque haya credenciales.
    mode: INTEGRATION_MODES.SIMULATED,
    isSimulated: true,
    isConfigured: Boolean(token || endpoint),
    response: `[Copilot MCP Listener] Intención procesada: "${message}". Herramientas sugeridas vinculadas al ecosistema AEM/Workfront BCP.`,
    mcpPayload
  };
}

