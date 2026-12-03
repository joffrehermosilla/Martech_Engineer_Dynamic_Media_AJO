/**
 * test_security_routes.mjs — Fase C1.
 *
 * 1. Guardián: toda ruta /api registrada lleva requireAuth, requireApiKey o el secreto
 *    del webhook, o está en PUBLIC_API_ROUTES. Una ruta nueva sin protección rompe el test.
 * 2. Matriz por rol: 401 sin token, 403 sin permiso, 2xx con permiso.
 * 3. El actor sale de la sesión, nunca del body.
 * 4. Webhook de Workfront con secreto compartido.
 * 5. env-status enmascara (4 últimos caracteres) y health no expone rutas locales.
 *
 * Corre en modo local con archivo temporal (run_all.mjs). Los usuarios demo se siembran
 * en ese archivo al primer login.
 */
import assert from "assert";
import os from "os";
import { app, PUBLIC_API_ROUTES } from "../server.mjs";
import { requireAuth } from "../services/authService.mjs";
import { getDb } from "../services/storageAdapter.mjs";

const PROTECTING_MIDDLEWARES = new Set(["requireAuth", "requireApiKey", "requireWorkfrontWebhookSecret"]);

const server = app.listen(0, "127.0.0.1");
await new Promise(r => server.once("listening", r));
const base = `http://127.0.0.1:${server.address().port}`;

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push("OK");
    console.log(`  ✓ ${name}`);
  } catch (err) {
    results.push("FAIL");
    console.error(`  ✗ ${name}\n    ${err.message}`);
  }
}

async function call(method, url, { token, body, headers = {} } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* html o binario */ }
  return { status: res.status, json, text };
}

function listApiRoutes() {
  const routes = [];
  for (const layer of app._router.stack) {
    if (!layer.route) continue;
    const routePath = layer.route.path;
    if (typeof routePath !== "string" || !routePath.startsWith("/api")) continue;
    const handlers = layer.route.stack.map(l => l.handle);
    for (const method of Object.keys(layer.route.methods)) {
      routes.push({ key: `${method.toUpperCase()} ${routePath}`, handlers });
    }
  }
  return routes;
}

console.log("🧪 SEGURIDAD DE RUTAS (Fase C1)\n");

// ─── 1. Guardián ─────────────────────────────────────────────────────────────
await test("guardián: ninguna ruta /api queda abierta fuera de la lista de públicas", async () => {
  const routes = listApiRoutes();
  assert.ok(routes.length > 60, `se esperaban más de 60 rutas /api, hay ${routes.length}`);
  const open = routes.filter(r =>
    !PUBLIC_API_ROUTES.includes(r.key) &&
    !r.handlers.some(h => h === requireAuth || PROTECTING_MIDDLEWARES.has(h.name))
  ).map(r => r.key);
  assert.deepStrictEqual(open, [], `rutas sin protección: ${open.join(", ")}`);
});

await test("guardián: cada ruta pública declarada existe", async () => {
  const keys = new Set(listApiRoutes().map(r => r.key));
  const missing = PUBLIC_API_ROUTES.filter(k => !keys.has(k));
  assert.deepStrictEqual(missing, []);
});

// ─── Sesiones de los 5 roles ─────────────────────────────────────────────────
const USERS = {
  ADMIN: ["admin", "Admin2026!"],
  MARTECH_DAM: ["martech_dam", "Martech2026!"],
  MARTECH_TEMPLATE: ["martech_tpl", "Martech2026!"],
  VCD: ["designer1", "Design2026!"],
  VIEWER: ["viewer1", "View2026!"]
};
const T = {};
await test("login de los 5 roles en local", async () => {
  for (const [role, [username, password]] of Object.entries(USERS)) {
    const r = await call("POST", "/api/auth/login", { body: { username, password } });
    assert.strictEqual(r.status, 200, `${role}: ${r.text}`);
    assert.strictEqual(r.json.user.role, role);
    T[role] = r.json.token;
  }
});

// ─── 2. Matriz por rol ───────────────────────────────────────────────────────
await test("sin token → 401 en rutas antes abiertas", async () => {
  const cases = [
    ["POST", "/api/damcraft/edit"], ["POST", "/api/photocraft/edit"], ["POST", "/api/editor/transform"],
    ["POST", "/api/generate-brief"], ["GET", "/api/providers"], ["GET", "/api/system/env-status"],
    ["GET", "/api/catalog"], ["GET", "/api/cdp/profiles"], ["POST", "/api/workfront/fusion/trigger"],
    ["GET", "/api/flow-studio/templates"], ["GET", "/api/flow-studio/preview"], ["POST", "/api/ai/firefly/generate"]
  ];
  for (const [m, u] of cases) {
    const r = await call(m, u, { body: m === "POST" ? {} : undefined });
    assert.strictEqual(r.status, 401, `${m} ${u} devolvió ${r.status}`);
  }
});

await test("token inventado → 401", async () => {
  const r = await call("GET", "/api/catalog", { token: "no-existe" });
  assert.strictEqual(r.status, 401);
});

await test("VIEWER: lee el catálogo (200) pero no edita, ni gasta cuota, ni ve proveedores (403)", async () => {
  assert.strictEqual((await call("GET", "/api/catalog", { token: T.VIEWER })).status, 200);
  for (const [m, u] of [
    ["POST", "/api/editor/transform"], ["POST", "/api/generate-brief"], ["POST", "/api/ai/firefly/generate"],
    ["POST", "/api/catalog"], ["POST", "/api/flow-studio/generate"], ["GET", "/api/providers"]
  ]) {
    const r = await call(m, u, { token: T.VIEWER, body: m === "POST" ? { prompt: "x" } : undefined });
    assert.strictEqual(r.status, 403, `${m} ${u} devolvió ${r.status}`);
  }
});

await test("VCD: edita (canEdit) pero no ve /api/providers ni perfiles CDP", async () => {
  assert.strictEqual((await call("GET", "/api/editor/presets", { token: T.VCD })).status, 200);
  assert.strictEqual((await call("GET", "/api/providers", { token: T.VCD })).status, 403);
  assert.strictEqual((await call("GET", "/api/cdp/profiles", { token: T.VCD })).status, 403);
});

await test("/api/providers: 200 para MARTECH_DAM, MARTECH_TEMPLATE y ADMIN", async () => {
  for (const role of ["MARTECH_DAM", "MARTECH_TEMPLATE", "ADMIN"]) {
    assert.strictEqual((await call("GET", "/api/providers", { token: T[role] })).status, 200, role);
  }
});

await test("/api/system/env-status: solo ADMIN (canManageRoles)", async () => {
  assert.strictEqual((await call("GET", "/api/system/env-status", { token: T.MARTECH_DAM })).status, 403);
  assert.strictEqual((await call("GET", "/api/system/env-status", { token: T.ADMIN })).status, 200);
});

await test("POST /api/workfront/strategy: solo canManageRoles", async () => {
  const body = { strategy: "WORKFRONT_DIRECT" };
  assert.strictEqual((await call("POST", "/api/workfront/strategy", { token: T.MARTECH_DAM, body })).status, 403);
  const r = await call("POST", "/api/workfront/strategy", { token: T.ADMIN, body: { ...body, updatedBy: "otro" } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.strategyConfig.updatedBy, "admin");
});

await test("POST /api/governance/initiatives y sync-atlas: 403 para VCD (canCreatePolicies)", async () => {
  const r1 = await call("POST", "/api/governance/initiatives", { token: T.VCD, body: { initiativeId: "X", name: "X" } });
  assert.strictEqual(r1.status, 403);
  const r2 = await call("POST", "/api/workfront/sync-atlas", { token: T.VCD, body: {} });
  assert.strictEqual(r2.status, 403);
});

await test("Flow Studio: templates y preview con sesión; generate exige canEdit", async () => {
  assert.strictEqual((await call("GET", "/api/flow-studio/templates", { token: T.VIEWER })).status, 200);
  const prev = await call("GET", "/api/flow-studio/preview", { token: T.VIEWER });
  assert.strictEqual(prev.status, 200);
  assert.ok(prev.text.includes("<html") || prev.text.includes("<!DOCTYPE"), "preview no es HTML");
  assert.strictEqual((await call("POST", "/api/flow-studio/generate", { token: T.VCD, body: { title: "t" } })).status, 200);
});

// ─── 3. Aprobaciones y actor desde la sesión ─────────────────────────────────
await test("fusion/trigger APPROVE_ASSET: 403 sin canApprove; ADMIN aprueba y el actor del body se ignora", async () => {
  const db = await getDb();
  await db.collection("asset_catalog").insertOne({ assetId: "AST-SEC-1", status: "PENDING_APPROVAL" });
  const body = { action: "APPROVE_ASSET", parameters: { assetId: "AST-SEC-1" }, actor: "suplantador" };

  const denied = await call("POST", "/api/workfront/fusion/trigger", { token: T.MARTECH_DAM, body });
  assert.strictEqual(denied.status, 403);
  assert.strictEqual((await db.collection("asset_catalog").findOne({ assetId: "AST-SEC-1" })).status, "PENDING_APPROVAL");

  const ok = await call("POST", "/api/workfront/fusion/trigger", { token: T.ADMIN, body });
  assert.strictEqual(ok.status, 200, ok.text);
  assert.strictEqual(ok.json.result.approvedBy, "admin");
  const asset = await db.collection("asset_catalog").findOne({ assetId: "AST-SEC-1" });
  assert.strictEqual(asset.status, "APPROVED");
  assert.strictEqual(asset.approvedBy, "admin");
});

await test("fusion/trigger sin aprobación (VALIDATE_BRIEF): permitido a VCD", async () => {
  const r = await call("POST", "/api/workfront/fusion/trigger", {
    token: T.VCD, body: { action: "VALIDATE_BRIEF", parameters: { briefText: "Campaña de prueba" } }
  });
  assert.strictEqual(r.status, 200, r.text);
});

await test("simulate-event: aprobar un documento exige canApprove; un brief sin documento no", async () => {
  const approve = await call("POST", "/api/workfront/simulate-event", {
    token: T.VCD, body: { type: "document.approval", documentId: "AST-SEC-1", status: "REJECTED" }
  });
  assert.strictEqual(approve.status, 403);
  const brief = await call("POST", "/api/workfront/simulate-event", {
    token: T.VCD, body: { eventType: "PROJECT_BRIEF_CREATED", title: "Brief" }
  });
  assert.strictEqual(brief.status, 200, brief.text);
});

await test("editor/transform: el audit_log guarda el usuario de la sesión, no el `actor` del body", async () => {
  const r = await call("POST", "/api/editor/transform", {
    token: T.VCD, body: { assetId: "AST-SEC-2", operations: [], outputFormat: "png", actor: "suplantador" }
  });
  assert.strictEqual(r.status, 200, r.text);
  assert.strictEqual(r.json.metadata.actor, "designer1");
  const db = await getDb();
  const log = await db.collection("audit_log").findOne({ action: "ASSET_TRANSFORMED", assetId: "AST-SEC-2" });
  assert.strictEqual(log.actor, "designer1");
});

await test("aprobar/rechazar directo (/api/assets/:id/approve): 403 sin canApprove", async () => {
  const r = await call("POST", "/api/assets/AST-SEC-1/approve", { token: T.MARTECH_TEMPLATE, body: {} });
  assert.strictEqual(r.status, 403);
});

await test("rechazar sin motivo → 400 y el asset no cambia; con motivo → REJECTED", async () => {
  const db = await getDb();
  await db.collection("asset_catalog").insertOne({ assetId: "AST-SEC-3", status: "PENDING_APPROVAL" });
  const empty = await call("POST", "/api/assets/AST-SEC-3/reject", { token: T.ADMIN, body: { reason: "   " } });
  assert.strictEqual(empty.status, 400);
  assert.strictEqual((await db.collection("asset_catalog").findOne({ assetId: "AST-SEC-3" })).status, "PENDING_APPROVAL");
  const ok = await call("POST", "/api/assets/AST-SEC-3/reject", { token: T.ADMIN, body: { reason: "Logo fuera de marca" } });
  assert.strictEqual(ok.status, 200, ok.text);
  const asset = await db.collection("asset_catalog").findOne({ assetId: "AST-SEC-3" });
  assert.strictEqual(asset.status, "REJECTED");
  assert.strictEqual(asset.rejectedBy, "admin");
});

// ─── 4. Webhook de Workfront ─────────────────────────────────────────────────
const webhookBody = { eventType: "comment.added", comment: "prueba" };
await test("webhook con WORKFRONT_WEBHOOK_SECRET: sin header 401, header incorrecto 401, correcto 200", async () => {
  process.env.WORKFRONT_WEBHOOK_SECRET = "secreto-de-prueba-123";
  try {
    assert.strictEqual((await call("POST", "/api/workfront/webhook", { body: webhookBody })).status, 401);
    assert.strictEqual((await call("POST", "/api/workfront/webhook", {
      body: webhookBody, headers: { "X-Workfront-Webhook-Secret": "otro" }
    })).status, 401);
    const ok = await call("POST", "/api/workfront/webhook", {
      body: webhookBody, headers: { "X-Workfront-Webhook-Secret": "secreto-de-prueba-123" }
    });
    assert.strictEqual(ok.status, 200, ok.text);
  } finally {
    process.env.WORKFRONT_WEBHOOK_SECRET = "";
  }
});

await test("webhook sin secreto: aceptado en local, rechazado (503) en cloud y bank", async () => {
  process.env.WORKFRONT_WEBHOOK_SECRET = "";
  assert.strictEqual((await call("POST", "/api/workfront/webhook", { body: webhookBody })).status, 200);
  for (const mode of ["cloud", "bank"]) {
    process.env.APP_EXECUTION_MODE = mode;
    try {
      assert.strictEqual((await call("POST", "/api/workfront/webhook", { body: webhookBody })).status, 503, mode);
    } finally {
      process.env.APP_EXECUTION_MODE = "local";
    }
  }
});

// ─── 5. Enmascarado y rutas locales ──────────────────────────────────────────
await test("env-status: los secretos solo dejan ver los 4 últimos caracteres", async () => {
  const prev = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = "gsk_PRUEBA_abcdefghijkl_WXYZ";
  try {
    const r = await call("GET", "/api/system/env-status", { token: T.ADMIN });
    const preview = r.json.variables.GROQ_API_KEY.preview;
    assert.ok(preview.endsWith("WXYZ"), preview);
    assert.ok(!r.text.includes("gsk_PRUEBA"), "se filtró el inicio del secreto");
  } finally {
    if (prev === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = prev;
  }
});

await test("health y system/mode son públicas y no exponen rutas absolutas", async () => {
  for (const u of ["/api/health", "/api/system/mode"]) {
    const r = await call("GET", u);
    assert.strictEqual(r.status, 200);
    assert.ok(!r.text.includes(os.tmpdir()) && !r.text.includes(process.cwd()), `${u} expone una ruta local`);
  }
});

server.close();
const failed = results.filter(r => r === "FAIL").length;
console.log(`\n${results.length - failed}/${results.length} pruebas de seguridad OK`);
process.exit(failed ? 1 : 0);
