/**
 * test_fusion.mjs — Envío a Workfront Fusion contra un servidor HTTP local que simula
 * 200, 401, 500 y timeout. Comprueba fallback, auth, modos y que nada salga a la red real.
 */
import assert from "assert";
import http from "http";
import { sendToWorkfrontFusion } from "../services/workfrontService.mjs";
import { getDb } from "../services/storageAdapter.mjs";

let behavior = {};
const received = [];
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", c => { body += c; });
  req.on("end", () => {
    received.push({ path: req.url, auth: req.headers.authorization || null, body: body ? JSON.parse(body) : null });
    const b = behavior[req.url] || { status: 200, body: "Accepted" };
    if (b.hang) return; // nunca responde: provoca timeout
    res.writeHead(b.status, { "Content-Type": "text/plain" });
    res.end(b.body);
  });
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const results = [];
async function test(name, fn) {
  behavior = {};
  received.length = 0;
  Object.assign(process.env, {
    APP_EXECUTION_MODE: "auto",
    WORKFRONT_FUSION_WEBHOOK_URL: `${base}/primary`,
    WORKFRONT_FUSION_FALLBACK_URL: `${base}/fallback`,
    WORKFRONT_FUSION_USERNAME: "fusion-test-user",
    WORKFRONT_FUSION_PASSWORD: "fusion-test-password",
    WORKFRONT_FUSION_ALLOWED_HOSTS: `127.0.0.1:${server.address().port}`
  });
  try {
    await fn();
    results.push("OK");
    console.log(`  ✓ ${name}`);
  } catch (err) {
    results.push("FAIL");
    console.error(`  ✗ ${name}\n    ${err.message}`);
  }
}

console.log("🧪 WORKFRONT FUSION: webhook, fallback, auth y modos\n");

await test("modo local: no llama, mode=simulated, delivered=false", async () => {
  process.env.APP_EXECUTION_MODE = "local";
  const r = await sendToWorkfrontFusion({ action: "T" });
  assert.strictEqual(r.mode, "simulated");
  assert.strictEqual(r.delivered, false);
  assert.strictEqual(received.length, 0);
});

await test("200 en el webhook principal → real, Basic auth y nodo data", async () => {
  const r = await sendToWorkfrontFusion({ action: "USE_CASE_EVALUATION", assetId: "A1" });
  assert.strictEqual(r.mode, "real");
  assert.strictEqual(r.delivered, true);
  assert.strictEqual(r.statusCode, 200);
  assert.strictEqual(r.usedFallback, false);
  assert.strictEqual(received[0].path, "/primary");
  assert.ok(received[0].auth.startsWith("Basic "));
  assert.strictEqual(received[0].body.data.assetId, "A1");
});

await test("500 en el principal → usa el fallback", async () => {
  behavior["/primary"] = { status: 500, body: "boom" };
  const r = await sendToWorkfrontFusion({ action: "T" });
  assert.strictEqual(r.mode, "real");
  assert.strictEqual(r.usedFallback, true);
  assert.deepStrictEqual(received.map(x => x.path), ["/primary", "/fallback"]);
  assert.strictEqual(r.attempts.length, 2);
});

await test("timeout en el principal → usa el fallback", async () => {
  behavior["/primary"] = { hang: true };
  const r = await sendToWorkfrontFusion({ action: "T" }, { timeoutMs: 150 });
  assert.strictEqual(r.mode, "real");
  assert.strictEqual(r.usedFallback, true);
  assert.ok(/Timeout/.test(r.attempts[0].error));
});

await test("401 → no prueba el fallback (credenciales) y no miente", async () => {
  behavior["/primary"] = { status: 401, body: "unauthorized" };
  const r = await sendToWorkfrontFusion({ action: "T" });
  assert.strictEqual(r.success, false);
  assert.strictEqual(r.mode, "unavailable");
  assert.strictEqual(r.statusCode, 401);
  assert.deepStrictEqual(received.map(x => x.path), ["/primary"]);
});

await test("ambos fallan → success=false, unavailable y queda pendiente de reintento", async () => {
  behavior["/primary"] = { status: 503, body: "down" };
  behavior["/fallback"] = { status: 502, body: "down" };
  const r = await sendToWorkfrontFusion({ action: "T" });
  assert.strictEqual(r.success, false);
  assert.strictEqual(r.mode, "unavailable");
  const db = await getDb();
  const log = await db.collection("workfront_fusion_logs").findOne({ eventId: r.eventId });
  assert.strictEqual(log.pendingRetry, true);
});

await test("host no permitido → no se llama (anti-SSRF)", async () => {
  const r = await sendToWorkfrontFusion({ action: "T" }, { webhookUrl: "https://evil.example/hook" });
  assert.ok(r.attempts.some(a => /Host no permitido/.test(a.error)));
  assert.strictEqual(r.success, true, "cae al fallback permitido");
  assert.deepStrictEqual(received.map(x => x.path), ["/fallback"]);
});

await test("sin URL configurada → unavailable", async () => {
  delete process.env.WORKFRONT_FUSION_WEBHOOK_URL;
  delete process.env.WORKFRONT_FUSION_FALLBACK_URL;
  const r = await sendToWorkfrontFusion({ action: "T" });
  assert.strictEqual(r.mode, "unavailable");
  assert.strictEqual(received.length, 0);
});

await test("el log no guarda credenciales ni la URL completa", async () => {
  process.env.WORKFRONT_FUSION_WEBHOOK_URL = `${base}/primary-secret-token-0123456789`;
  const r = await sendToWorkfrontFusion({ action: "T" });
  const db = await getDb();
  const log = await db.collection("workfront_fusion_logs").findOne({ eventId: r.eventId });
  const dump = JSON.stringify(log);
  assert.ok(!dump.includes("primary-secret-token-0123456789"));
  assert.ok(!dump.includes("fusion-test-password"));
});

server.close();
const failed = results.filter(r => r === "FAIL").length;
console.log(`\n${results.length - failed}/${results.length} pruebas de Fusion OK`);
process.exit(failed ? 1 : 0);
