/**
 * test_ai_chat.mjs — Chat con IA por vista (Fase C2).
 *
 * Sin red: en local y bank no hay proveedor de texto; el caso "bank con proveedor de
 * texto autorizado" usa un fetch falso para Groq. Las peticiones a 127.0.0.1 (el Hub
 * de la suite) pasan al fetch real.
 */
import assert from "assert";
import { app } from "../server.mjs";
import { reloadKeyPools } from "../services/providerRouter.mjs";
import { getDb } from "../services/storageAdapter.mjs";
import {
  parseToolProposal, registerProposal, confirmTool, handleChatMessage, isImageRequest, _resetChatStateForTests
} from "../services/aiChatService.mjs";
import { getRolePermissions } from "../services/authService.mjs";

const KEY_ENV = /^(GEMINI_API_KEY|GOOGLE_AI_API_KEY|GROQ_API_KEY|OPENAI_API_KEY|DEEPSEEK_API_KEY|FIREFLY_CLIENT_ID|FIREFLY_CLIENT_SECRET)(_?\d+)?$/;
for (const name of Object.keys(process.env)) if (KEY_ENV.test(name)) delete process.env[name];
delete process.env.BANK_ALLOWED_AI_PROVIDERS;
reloadKeyPools();

const guardedFetch = globalThis.fetch;
let externalCalls = [];
let providerScript = null;
globalThis.fetch = async (url, init) => {
  const u = new URL(typeof url === "string" ? url : url.url);
  if (u.hostname === "127.0.0.1") return guardedFetch(url, init);
  externalCalls.push(u.hostname);
  if (providerScript) return providerScript(u, init);
  return guardedFetch(url, init); // el guard de red lo bloquea y hace fallar la suite
};

const server = app.listen(0, "127.0.0.1");
await new Promise(r => server.once("listening", r));
const base = `http://127.0.0.1:${server.address().port}`;

const results = [];
async function test(name, fn) {
  externalCalls = [];
  providerScript = null;
  process.env.APP_EXECUTION_MODE = "local";
  delete process.env.BANK_ALLOWED_AI_PROVIDERS;
  _resetChatStateForTests();
  try {
    await fn();
    results.push("OK");
    console.log(`  ✓ ${name}`);
  } catch (err) {
    results.push("FAIL");
    console.error(`  ✗ ${name}\n    ${err.message}`);
  }
}

async function call(method, url, { token, body } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

const T = {};
for (const [role, u, p] of [["ADMIN", "admin", "Admin2026!"], ["VCD", "designer1", "Design2026!"], ["VIEWER", "viewer1", "View2026!"], ["MARTECH_DAM", "martech_dam", "Martech2026!"]]) {
  const r = await call("POST", "/api/auth/login", { body: { username: u, password: p } });
  T[role] = r.json.token;
}
const sessionOf = (role, username) => ({ username, role, permissions: getRolePermissions(role) });

console.log("🧪 CHAT CON IA POR VISTA (Fase C2)\n");

await test("sin token → 401 en chat, acciones y confirmación", async () => {
  assert.strictEqual((await call("POST", "/api/ai/chat", { body: { message: "hola", view: "catalog" } })).status, 401);
  assert.strictEqual((await call("GET", "/api/ai/chat/actions?view=catalog")).status, 401);
  assert.strictEqual((await call("POST", "/api/ai/chat/tool-confirm", { body: { proposalId: "x" } })).status, 401);
});

await test("vista fuera de las pestañas del rol → 403", async () => {
  const r = await call("POST", "/api/ai/chat", { token: T.VIEWER, body: { message: "hola", view: "governance" } });
  assert.strictEqual(r.status, 403);
  assert.strictEqual((await call("GET", "/api/ai/chat/actions?view=admin", { token: T.VCD })).status, 403);
});

await test("mensaje vacío o demasiado largo → 400", async () => {
  assert.strictEqual((await call("POST", "/api/ai/chat", { token: T.VCD, body: { message: "  ", view: "catalog" } })).status, 400);
  assert.strictEqual((await call("POST", "/api/ai/chat", { token: T.VCD, body: { message: "x".repeat(2001), view: "catalog" } })).status, 400);
});

await test("modo local: asistente sin LLM, mode=simulated, provider=local, sin red", async () => {
  const r = await call("POST", "/api/ai/chat", { token: T.VCD, body: { message: "¿Qué puedo hacer aquí?", view: "editor" } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.mode, "simulated");
  assert.strictEqual(r.json.provider, "local");
  assert.ok(r.json.reply.includes("Editor de assets"), r.json.reply);
  assert.ok(r.json.quickActions.length > 0);
  assert.deepStrictEqual(externalCalls, []);
});

await test("acciones rápidas por vista y rol: VIEWER no ve acciones de edición ni de imagen", async () => {
  const viewer = await call("GET", "/api/ai/chat/actions?view=catalog", { token: T.VIEWER });
  assert.deepStrictEqual(viewer.json.quickActions.map(a => a.id), ["list_pending", "list_approved"]);
  const vcd = await call("GET", "/api/ai/chat/actions?view=editor", { token: T.VCD });
  assert.ok(vcd.json.quickActions.some(a => a.id === "generate_image"));
  assert.strictEqual(vcd.json.textProvider, "local");
});

await test("cada mensaje queda en audit_log con actor, vista, proveedor, modo y mensaje truncado", async () => {
  await call("POST", "/api/ai/chat", { token: T.VCD, body: { message: "auditoría " + "y".repeat(400), view: "catalog" } });
  const db = await getDb();
  const logs = await db.collection("audit_log").find({ action: "AI_CHAT_MESSAGE", actor: "designer1" }).toArray();
  const last = logs[logs.length - 1];
  assert.ok(last, "no hay registro");
  assert.strictEqual(last.view, "catalog");
  assert.strictEqual(last.provider, "local");
  assert.strictEqual(last.mode, "simulated");
  assert.ok(last.message.length <= 201, `mensaje de ${last.message.length} caracteres`);
});

await test("tool propuesta no se ejecuta sin confirmar; al confirmar se ejecuta una sola vez", async () => {
  const db = await getDb();
  await db.collection("asset_catalog").insertOne({ assetId: "AST-CHAT-1", status: "PENDING_APPROVAL", title: "Pieza chat" });
  const r = await call("POST", "/api/ai/chat", { token: T.VIEWER, body: { view: "catalog", quickAction: "list_pending" } });
  assert.strictEqual(r.status, 200);
  assert.ok(r.json.proposal?.id, "no hay propuesta");
  assert.strictEqual(r.json.proposal.name, "mcp_catalog_list");
  const executed = await db.collection("audit_log").find({ action: "AI_CHAT_TOOL_EXECUTED" }).toArray();
  assert.strictEqual(executed.length, 0, "se ejecutó sin confirmar");

  const ok = await call("POST", "/api/ai/chat/tool-confirm", { token: T.VIEWER, body: { proposalId: r.json.proposal.id } });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(ok.json.tool, "mcp_catalog_list");
  assert.ok(JSON.stringify(ok.json.result).includes("AST-CHAT-1"));
  const again = await call("POST", "/api/ai/chat/tool-confirm", { token: T.VIEWER, body: { proposalId: r.json.proposal.id } });
  assert.strictEqual(again.status, 404);
  const log = await db.collection("audit_log").findOne({ action: "AI_CHAT_TOOL_EXECUTED", proposalId: r.json.proposal.id });
  assert.strictEqual(log.actor, "viewer1");
});

await test("otro usuario no puede confirmar la propuesta (403)", async () => {
  const r = await call("POST", "/api/ai/chat", { token: T.VIEWER, body: { view: "catalog", quickAction: "list_pending" } });
  const other = await call("POST", "/api/ai/chat/tool-confirm", { token: T.VCD, body: { proposalId: r.json.proposal.id } });
  assert.strictEqual(other.status, 403);
});

await test("tool sin permiso: no se registra la propuesta y la acción rápida da 403", async () => {
  const viewer = sessionOf("VIEWER", "viewer1");
  assert.strictEqual(registerProposal(viewer, "catalog", "workfront_process_approval", { documentId: "X", status: "APPROVED" }), null);
  assert.strictEqual(registerProposal(viewer, "catalog", "tool_inexistente", {}), null);
  const vcd = sessionOf("VCD", "designer1");
  assert.strictEqual(registerProposal(vcd, "workfront", "workfront_fusion_trigger", { action: "APPROVE_ASSET" }), null);
  assert.ok(registerProposal(vcd, "workfront", "workfront_fusion_trigger", { action: "VALIDATE_BRIEF" }));
  const r = await call("POST", "/api/ai/chat", { token: T.VIEWER, body: { view: "catalog", quickAction: "validate_brief", message: "x" } });
  assert.strictEqual(r.status, 403);
});

await test("propuesta caducada → 410", async () => {
  const viewer = sessionOf("VIEWER", "viewer1");
  const p = registerProposal(viewer, "catalog", "mcp_catalog_list", {}, Date.now() - 10 * 60 * 1000);
  await assert.rejects(() => confirmTool(viewer, p.id), err => err.status === 410);
});

await test("la tool ejecutada desde el chat usa el usuario de la sesión como actor", async () => {
  const vcd = sessionOf("VCD", "designer1");
  const p = registerProposal(vcd, "workfront", "workfront_fusion_trigger", { action: "VALIDATE_BRIEF", payload: { briefText: "Campaña" } });
  const out = await confirmTool(vcd, p.id);
  assert.strictEqual(out.tool, "workfront_fusion_trigger");
  const db = await getDb();
  const logs = await db.collection("workfront_fusion_logs").find({ action: "VALIDATE_BRIEF" }).toArray();
  assert.strictEqual(logs[logs.length - 1].actor, "designer1");
});

await test("parseToolProposal: extrae el bloque, ignora JSON inválido y quita el bloque del texto", async () => {
  const ok = parseToolProposal("Te propongo listar.\n```tool\n{\"name\": \"mcp_catalog_list\", \"arguments\": {\"limit\": 5}}\n```");
  assert.deepStrictEqual(ok.proposal, { name: "mcp_catalog_list", args: { limit: 5 } });
  assert.strictEqual(ok.text, "Te propongo listar.");
  assert.strictEqual(parseToolProposal("```tool\n{roto\n```").proposal, null);
  assert.strictEqual(parseToolProposal("```tool\n{\"name\": \"x\", \"arguments\": [1]}\n```").proposal, null);
  assert.strictEqual(parseToolProposal("solo texto").proposal, null);
});

await test("bank sin proveedor de texto autorizado: asistente local y ninguna llamada externa", async () => {
  process.env.APP_EXECUTION_MODE = "bank";
  process.env.GROQ_API_KEY = "gk-test-key-chat-0001";
  reloadKeyPools();
  try {
    const r = await call("POST", "/api/ai/chat", { token: T.MARTECH_DAM, body: { message: "Resume este brief", view: "governance" } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.json.provider, "local");
    assert.strictEqual(r.json.mode, "simulated");
    assert.ok(r.json.reply.includes("modo banco"), r.json.reply);
    assert.deepStrictEqual(externalCalls, []);
  } finally {
    delete process.env.GROQ_API_KEY;
    reloadKeyPools();
  }
});

await test("bank: una petición de imagen va a Firefly (sin credenciales → unavailable, sin red)", async () => {
  process.env.APP_EXECUTION_MODE = "bank";
  const r = await call("POST", "/api/ai/chat", { token: T.VCD, body: { message: "Genera una imagen de un banner de verano", view: "editor" } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.json.provider, "adobe-firefly");
  assert.strictEqual(r.json.mode, "unavailable");
  assert.deepStrictEqual(externalCalls, []);
  assert.ok(isImageRequest("crea una imagen para la campaña"));
  assert.ok(!isImageRequest("¿qué estado tiene la imagen AST-1?"));
});

await test("bank con groq en BANK_ALLOWED_AI_PROVIDERS: usa Groq (fetch simulado) y propone una tool válida", async () => {
  process.env.APP_EXECUTION_MODE = "bank";
  process.env.BANK_ALLOWED_AI_PROVIDERS = "adobe-firefly,groq";
  process.env.GROQ_API_KEY = "gk-test-key-chat-0001";
  reloadKeyPools();
  providerScript = (u) => {
    assert.ok(u.hostname.includes("groq"), `llamada inesperada a ${u.hostname}`);
    const content = "Hay assets pendientes.\n```tool\n{\"name\": \"mcp_catalog_list\", \"arguments\": {\"status\": \"PENDING_APPROVAL\"}}\n```";
    return new Response(JSON.stringify({ model: "mock-groq", choices: [{ message: { content } }], usage: { total_tokens: 20 } }), { status: 200 });
  };
  try {
    const out = await handleChatMessage(sessionOf("MARTECH_DAM", "martech_dam"), { message: "¿Qué hay pendiente?", view: "catalog" });
    assert.strictEqual(out.provider, "groq");
    assert.strictEqual(out.mode, "real");
    assert.strictEqual(out.reply, "Hay assets pendientes.");
    assert.strictEqual(out.proposal?.name, "mcp_catalog_list");
    assert.ok(externalCalls.every(h => h.includes("groq")));
  } finally {
    delete process.env.GROQ_API_KEY;
    reloadKeyPools();
  }
});

await test("una propuesta del modelo sin permiso se descarta y se avisa", async () => {
  process.env.APP_EXECUTION_MODE = "auto";
  process.env.GROQ_API_KEY = "gk-test-key-chat-0001";
  reloadKeyPools();
  providerScript = () => {
    const content = "Apruebo el asset.\n```tool\n{\"name\": \"workfront_process_approval\", \"arguments\": {\"documentId\": \"AST-CHAT-1\", \"status\": \"APPROVED\"}}\n```";
    return new Response(JSON.stringify({ model: "mock-groq", choices: [{ message: { content } }] }), { status: 200 });
  };
  try {
    const out = await handleChatMessage(sessionOf("VIEWER", "viewer1"), { message: "aprueba AST-CHAT-1", view: "catalog" });
    assert.strictEqual(out.proposal, null);
    assert.ok(out.reply.includes("se descartó"), out.reply);
  } finally {
    delete process.env.GROQ_API_KEY;
    reloadKeyPools();
  }
});

await test("límite de mensajes por minuto → 429", async () => {
  let last;
  for (let i = 0; i < 21; i++) {
    last = await call("POST", "/api/ai/chat", { token: T.ADMIN, body: { message: `m${i}`, view: "catalog" } });
  }
  assert.strictEqual(last.status, 429);
});

server.close();
const failed = results.filter(r => r === "FAIL").length;
console.log(`\n${results.length - failed}/${results.length} pruebas del chat OK`);
process.exit(failed ? 1 : 0);
