/**
 * test_router.mjs — Router multi-proveedor: rotación de keys y relevo ante 429, 5xx, 401,
 * timeout y errores 4xx. Todas las respuestas de proveedores son simuladas con un fetch falso:
 * esta suite no hace ninguna llamada real ni gasta cuota.
 */
import assert from "assert";
import {
  collectKeys, reloadKeyPools, executeTextReasoning, executePromptWithFallback, getProviderStatus
} from "../services/providerRouter.mjs";
import { getQuotaSnapshot, __resetQuotaForTests } from "../services/quotaTracker.mjs";

const KEY_ENV = /^(GEMINI_API_KEY|GOOGLE_AI_API_KEY|GROQ_API_KEY|OPENAI_API_KEY|DEEPSEEK_API_KEY)(_?\d+)?$/;

function setTestKeys() {
  // Las keys reales que cargó dotenv nunca se usan en esta suite.
  for (const name of Object.keys(process.env)) if (KEY_ENV.test(name)) delete process.env[name];
  Object.assign(process.env, {
    GROQ_API_KEY: "gk-test-key-alpha-0001",
    GROQ_API_KEY2: "gk-test-key-bravo-0002",
    GROQ_API_KEY_3: "gk-test-key-alpha-0001",          // duplicada: se ignora
    GEMINI_API_KEY: "gm-test-key-alpha-0001, gm-test-key-bravo-0002",
    GOOGLE_AI_API_KEY: "gm-test-key-bravo-0002",        // duplicada: se ignora
    DEEPSEEK_API_KEY: "ds-test-key-alpha-0001",
    OPENAI_API_KEY: "your_openai_api_key_here",         // placeholder: se ignora
    AI_PROVIDER_ORDER: "groq,gemini,openai,deepseek",
    AI_PROVIDER_TIMEOUT_MS: "100"
  });
  delete process.env.BANK_ALLOWED_AI_PROVIDERS;
  reloadKeyPools();
  __resetQuotaForTests();
}

/** fetch falso: `script(provider, key)` devuelve { status, body, headers } o "hang". */
let calls = [];
function installFetch(script) {
  calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const provider = u.hostname.includes("groq") ? "groq"
      : u.hostname.includes("googleapis") ? "gemini"
      : u.hostname.includes("openai") ? "openai"
      : u.hostname.includes("deepseek") ? "deepseek" : "other";
    const key = init.headers?.["x-goog-api-key"] || String(init.headers?.Authorization || "").replace("Bearer ", "");
    calls.push({ provider, key, url: String(url) });
    const r = script(provider, key) || { status: 500, body: { error: "sin guion" } };
    if (r === "hang") {
      return new Promise((_, reject) => {
        init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      });
    }
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body || {}), { status: r.status, headers: r.headers || {} });
  };
}

const okOpenAI = (text, model = "mock-model") => ({
  status: 200,
  body: { model, choices: [{ message: { content: text } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
  headers: { "x-ratelimit-remaining-requests": "999", "x-ratelimit-limit-requests": "1000", "x-ratelimit-reset-requests": "1m" }
});
const okGemini = (text) => ({
  status: 200,
  body: { modelVersion: "gemini-mock", candidates: [{ content: { parts: [{ text }] } }], usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 4, totalTokenCount: 12 } }
});

const results = [];
async function test(name, fn) {
  setTestKeys();
  try {
    await fn();
    results.push([name, "OK"]);
    console.log(`  ✓ ${name}`);
  } catch (err) {
    results.push([name, "FAIL"]);
    console.error(`  ✗ ${name}\n    ${err.message}`);
  }
}

async function run() {
  console.log("=================================================");
  console.log("🧪 ROUTER MULTI-PROVEEDOR: KEYS, RELEVO Y MODOS");
  console.log("=================================================");

  await test("collectKeys lee X, X2..N y X_N, separa comas, deduplica e ignora placeholders", () => {
    const env = { A_KEY: "k1, k2", A_KEY2: "k3", A_KEY_10: "k1", A_KEY3: "your_key_here", B_KEY: "k4" };
    assert.deepStrictEqual(collectKeys(["A_KEY", "B_KEY"], env), ["k1", "k2", "k3", "k4"]);
  });

  await test("getProviderStatus refleja keys reales por proveedor", () => {
    process.env.APP_EXECUTION_MODE = "auto";
    const st = Object.fromEntries(getProviderStatus().map(p => [p.providerId, p]));
    assert.strictEqual(st.groq.keyCount, 2, "GROQ_API_KEY2 debe contar y la duplicada no");
    assert.strictEqual(st.gemini.keyCount, 2, "GEMINI_API_KEY + GOOGLE_AI_API_KEY deduplicadas");
    assert.strictEqual(st.deepseek.keyCount, 1);
    assert.strictEqual(st.openai.availability, "not_configured", "un placeholder no cuenta como key");
    assert.strictEqual(st["microsoft-copilot"].mode, "simulated", "Copilot es un stub");
    assert.ok(st.groq.keys.every(k => !k.masked.includes("alpha") && !k.masked.includes("bravo")), "las keys salen enmascaradas");
  });

  await test("modo local: respuesta determinista sin ninguna llamada", async () => {
    process.env.APP_EXECUTION_MODE = "local";
    installFetch(() => okOpenAI("no debería llamarse"));
    const r = await executeTextReasoning({ prompt: "hola" });
    assert.strictEqual(r.mode, "simulated");
    assert.strictEqual(calls.length, 0);
  });

  await test("429 en la key 1 de Groq → cooldown y rota a la key 2", async () => {
    process.env.APP_EXECUTION_MODE = "auto";
    installFetch((prov, key) => prov === "groq" && key.includes("alpha")
      ? { status: 429, body: { error: "rate" }, headers: { "retry-after": "30" } }
      : okOpenAI("respuesta groq"));
    const r = await executeTextReasoning({ prompt: "hola" });
    assert.strictEqual(r.provider, "groq");
    assert.strictEqual(r.keyIndex, 1);
    assert.strictEqual(r.mode, "real");
    assert.deepStrictEqual(r.usage, { inputTokens: 10, outputTokens: 5, totalTokens: 15 });
    const groq = getProviderStatus().find(p => p.providerId === "groq");
    assert.strictEqual(groq.keys[0].state, "cooldown");
    const until = Date.parse(groq.keys[0].cooldownUntil) - Date.now();
    assert.ok(until > 20000 && until <= 30000, "respeta Retry-After (30 s)");
  });

  await test("429 por falta de saldo → key agotada 1 h, no 60 s", async () => {
    process.env.APP_EXECUTION_MODE = "auto";
    process.env.AI_PROVIDER_ORDER = "groq";
    installFetch((prov, key) => key.includes("alpha")
      ? { status: 429, body: { error: { code: "insufficient_quota", message: "You have no credits remaining" } } }
      : okOpenAI("ok"));
    await executeTextReasoning({ prompt: "hola" });
    const k0 = getProviderStatus().find(p => p.providerId === "groq").keys[0];
    assert.strictEqual(k0.state, "exhausted");
    assert.ok(Date.parse(k0.cooldownUntil) - Date.now() > 50 * 60 * 1000);
  });

  await test("5xx en Groq → pasa a Gemini sin invalidar la key de Groq", async () => {
    process.env.APP_EXECUTION_MODE = "auto";
    installFetch(prov => prov === "groq" ? { status: 503, body: "upstream" } : okGemini("respuesta gemini"));
    const r = await executeTextReasoning({ prompt: "hola" });
    assert.strictEqual(r.provider, "gemini");
    assert.strictEqual(calls.filter(c => c.provider === "groq").length, 1, "un 5xx no justifica probar otra key del mismo proveedor");
    const groq = getProviderStatus().find(p => p.providerId === "groq");
    assert.strictEqual(groq.keys[0].state, "ok");
  });

  await test("401 en Gemini key 1 → key inválida y prueba la key 2", async () => {
    process.env.APP_EXECUTION_MODE = "auto";
    process.env.AI_PROVIDER_ORDER = "gemini";
    installFetch((prov, key) => key.includes("alpha") ? { status: 401, body: { error: "invalid key" } } : okGemini("ok gemini"));
    const r = await executeTextReasoning({ prompt: "hola" });
    assert.strictEqual(r.provider, "gemini");
    assert.strictEqual(r.keyIndex, 1);
    const gem = getProviderStatus().find(p => p.providerId === "gemini");
    assert.strictEqual(gem.keys[0].state, "invalid");
    assert.ok(calls.every(c => !c.url.includes("gm-test-key")), "la key de Gemini no viaja en la URL");
  });

  await test("400 no castiga la key y pasa al siguiente proveedor", async () => {
    process.env.APP_EXECUTION_MODE = "auto";
    installFetch(prov => prov === "groq" ? { status: 400, body: { error: "bad request" } } : okGemini("ok"));
    const r = await executeTextReasoning({ prompt: "hola" });
    assert.strictEqual(r.provider, "gemini");
    const groq = getProviderStatus().find(p => p.providerId === "groq");
    assert.ok(groq.keys.every(k => k.state === "ok"));
  });

  await test("timeout → pasa al siguiente proveedor", async () => {
    process.env.APP_EXECUTION_MODE = "auto";
    installFetch(prov => prov === "groq" ? "hang" : okGemini("ok tras timeout"));
    const r = await executeTextReasoning({ prompt: "hola" });
    assert.strictEqual(r.provider, "gemini");
    assert.ok(r.fallbackLogs.some(l => l.provider === "groq" && /Timeout/.test(l.error)));
  });

  await test("DeepSeek está implementado y devuelve usage", async () => {
    process.env.APP_EXECUTION_MODE = "auto";
    installFetch(prov => prov === "deepseek" ? okOpenAI("respuesta deepseek", "deepseek-chat") : { status: 503, body: "down" });
    const r = await executeTextReasoning({ prompt: "hola" });
    assert.strictEqual(r.provider, "deepseek");
    assert.strictEqual(r.model, "deepseek-chat");
    assert.strictEqual(r.usage.totalTokens, 15);
  });

  await test("todos fallan en auto → contingencia simulada, success=false", async () => {
    process.env.APP_EXECUTION_MODE = "auto";
    installFetch(() => ({ status: 503, body: "down" }));
    const r = await executeTextReasoning({ prompt: "hola" });
    assert.strictEqual(r.success, false);
    assert.strictEqual(r.mode, "simulated");
    assert.strictEqual(r.error, "ALL_REMOTE_PROVIDERS_FAILED");
  });

  await test("todos fallan en cloud → unavailable, sin simulación", async () => {
    process.env.APP_EXECUTION_MODE = "cloud";
    installFetch(() => ({ status: 503, body: "down" }));
    const r = await executeTextReasoning({ prompt: "hola" });
    assert.strictEqual(r.success, false);
    assert.strictEqual(r.mode, "unavailable");
    assert.strictEqual(r.reply, null);
  });

  await test("modo bank por defecto → ningún proveedor de texto, cero llamadas", async () => {
    process.env.APP_EXECUTION_MODE = "bank";
    installFetch(() => okOpenAI("no debería llamarse"));
    const r = await executeTextReasoning({ prompt: "hola" });
    assert.strictEqual(r.mode, "unavailable");
    assert.strictEqual(r.error, "NO_TEXT_PROVIDER_ALLOWED_IN_BANK_MODE");
    assert.strictEqual(calls.length, 0);
  });

  await test("modo bank con BANK_ALLOWED_AI_PROVIDERS=adobe-firefly,deepseek → solo DeepSeek", async () => {
    process.env.APP_EXECUTION_MODE = "bank";
    process.env.BANK_ALLOWED_AI_PROVIDERS = "adobe-firefly,deepseek";
    installFetch(() => okOpenAI("respuesta autorizada", "deepseek-chat"));
    const r = await executeTextReasoning({ prompt: "hola" });
    assert.strictEqual(r.provider, "deepseek");
    assert.ok(calls.every(c => c.provider === "deepseek"));
  });

  await test("los errores del proveedor no exponen la key", async () => {
    process.env.APP_EXECUTION_MODE = "auto";
    process.env.AI_PROVIDER_ORDER = "groq";
    installFetch((prov, key) => ({ status: 500, body: `echo de tu key ${key}` }));
    const r = await executeTextReasoning({ prompt: "hola" });
    assert.ok(!JSON.stringify(r).includes("gk-test-key-alpha-0001"));
  });

  await test("la cuota registra requests, tokens y headers por key", async () => {
    process.env.APP_EXECUTION_MODE = "auto";
    process.env.AI_PROVIDER_ORDER = "groq";
    installFetch(() => okOpenAI("ok"));
    await executeTextReasoning({ prompt: "uno" });
    await executeTextReasoning({ prompt: "dos" });
    const groq = getQuotaSnapshot().providers.find(p => p.provider === "groq");
    const key0 = groq.keys.find(k => k.keyIndex === 0);
    assert.strictEqual(key0.counters.requests, 2);
    assert.strictEqual(key0.counters.tokens, 30);
    assert.strictEqual(key0.remainingSource, "header");
    assert.strictEqual(key0.remaining, 999, "el header de la última respuesta ya descuenta esa llamada");
    // Una llamada posterior sin headers sí resta del último valor conocido
    installFetch(() => ({ status: 200, body: { choices: [{ message: { content: "ok" } }], usage: { total_tokens: 3 } } }));
    await executeTextReasoning({ prompt: "tres" });
    const after = getQuotaSnapshot().providers.find(p => p.provider === "groq").keys.find(k => k.keyIndex === 0);
    assert.strictEqual(after.remaining, 998);
  });

  await test("executePromptWithFallback conserva el contrato antiguo", async () => {
    process.env.APP_EXECUTION_MODE = "local";
    const r = await executePromptWithFallback("hola");
    assert.strictEqual(typeof r.content, "string");
    assert.strictEqual(r.isSimulated, true);
    assert.strictEqual(r.mode, "simulated");
  });

  const failed = results.filter(r => r[1] === "FAIL").length;
  console.log(`\n${results.length - failed}/${results.length} pruebas del router OK`);
  process.exit(failed ? 1 : 0);
}

run().catch(err => {
  console.error("Router Test Error:", err);
  process.exit(1);
});
