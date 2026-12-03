/**
 * smoke_start.mjs — Arranca Agent Hub, Flow Studio y MCP, comprueba que responden,
 * guarda la salida real y los detiene.
 *
 * Uso: node agent-hub/scripts/smoke_start.mjs [modo] [carpeta]
 *      modo    local (por defecto) | auto | cloud | bank
 *      carpeta docs/evidence/v3/fase-a (por defecto)
 * Puertos propios (SMOKE_HUB_PORT=3100, SMOKE_FLOW_PORT=3102) para no chocar con un `npm start` abierto.
 *
 * Todo lo que se escribe pasa por redactKnownSecrets(): ningún secreto del .env llega al disco.
 */
import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
dotenv.config({ path: path.join(ROOT, ".env.local") });
const { redactKnownSecrets } = await import("../services/executionPolicy.mjs");

const mode = process.argv[2] || "local";
const outDir = path.resolve(ROOT, process.argv[3] || "docs/evidence/v3/fase-a");
fs.mkdirSync(outDir, { recursive: true });

const HUB_PORT = parseInt(process.env.SMOKE_HUB_PORT, 10) || 3100;
const FLOW_PORT = parseInt(process.env.SMOKE_FLOW_PORT, 10) || 3102;
const env = {
  ...process.env,
  APP_EXECUTION_MODE: mode,
  PORT: String(HUB_PORT),
  FLOW_STUDIO_PORT: String(FLOW_PORT),
  AGENT_HUB_URL: `http://127.0.0.1:${HUB_PORT}`
};
const report = { mode, startedAt: new Date().toISOString(), checks: [] };

function write(name, text) {
  // Rutas locales fuera: no publicar el usuario ni la estructura de la máquina.
  const clean = redactKnownSecrets(text).split(ROOT).join("<repo>").replace(/\/(Users|home)\/[^/\s"]+/g, "/<user>");
  fs.writeFileSync(path.join(outDir, name), clean, "utf-8");
}

function start(name, args, extraEnv = {}) {
  const child = spawn(process.execPath, args, { cwd: ROOT, env: { ...env, ...extraEnv }, stdio: ["pipe", "pipe", "pipe"] });
  child.out = "";
  child.err = "";
  child.stdout.on("data", d => { child.out += d; });
  child.stderr.on("data", d => { child.err += d; });
  child.name = name;
  child.exited = null;
  child.on("exit", code => { child.exited = code ?? "signal"; });
  return child;
}

async function waitFor(url, child, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (child && child.exited !== null) return false; // murió al arrancar (p. ej. EADDRINUSE)
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch { /* aún no escucha */ }
    await new Promise(r => setTimeout(r, 300));
  }
  return false;
}

function check(name, ok, detail) {
  report.checks.push({ name, ok, detail });
  console.log(`${ok ? "OK  " : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const children = [];
try {
  // 1. Agent Hub
  const hub = start("agent-hub", ["agent-hub/server.mjs"]);
  children.push(hub);
  const hubUp = await waitFor(`http://127.0.0.1:${HUB_PORT}/api/health`, hub);
  check("npm start → Agent Hub escucha", hubUp, `:${HUB_PORT}`);
  if (hubUp) {
    const health = await (await fetch(`http://127.0.0.1:${HUB_PORT}/api/health`)).json();
    write("hub_health.json", JSON.stringify(health, null, 2));
    check("/api/health", health.status === "UP", `storage=${health.storage?.activeProvider} execution=${health.execution?.mode}`);
    check("/api/health sin ruta absoluta", !JSON.stringify(health).includes(ROOT), health.storage?.localStorageFile);
  }

  // 2. Flow Studio independiente
  const flow = start("flow-studio", ["flow_studio/server.mjs"]);
  children.push(flow);
  const flowUp = await waitFor(`http://127.0.0.1:${FLOW_PORT}/api/health`, flow);
  check("npm run flow-studio → escucha", flowUp, `:${FLOW_PORT}`);
  if (flowUp) {
    const tpl = await (await fetch(`http://127.0.0.1:${FLOW_PORT}/api/flow-studio/templates`)).json();
    const keys = Object.keys(tpl.templates || {});
    check("Flow Studio: plantillas", keys.length >= 6, keys.join(", "));
    const page = await fetch(`http://127.0.0.1:${FLOW_PORT}/`);
    check("Flow Studio: página", page.ok, `HTTP ${page.status}`);
    const preview = await fetch(`http://127.0.0.1:${FLOW_PORT}/api/flow-studio/preview?template=AEM_DYNAMIC_MEDIA_E2E`);
    const html = await preview.text();
    check("Flow Studio: preview sin placeholders", preview.ok && !/\{\{[A-Z_]+\}\}/.test(html), `HTTP ${preview.status}, ${html.length} bytes`);
  }

  // 3. MCP por stdio
  const mcp = start("mcp", ["mcp-server/mcp_server.mjs"]);
  children.push(mcp);
  mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) + "\n");
  const end = Date.now() + 10000;
  while (Date.now() < end && !mcp.out.includes("\n")) await new Promise(r => setTimeout(r, 100));
  const lines = mcp.out.split("\n").filter(Boolean);
  let tools = [];
  let allJson = lines.length > 0;
  for (const l of lines) {
    try {
      const msg = JSON.parse(l);
      if (msg.id === 1) tools = msg.result?.tools || [];
    } catch { allJson = false; }
  }
  check("npm run mcp → tools/list", tools.length === 12, `${tools.length} tools: ${tools.map(t => t.name).join(", ")}`);
  check("MCP: stdout solo contiene JSON-RPC", allJson, `${lines.length} línea(s)`);
} finally {
  for (const c of children) c.kill("SIGTERM");
  await new Promise(r => setTimeout(r, 500));
  for (const c of children) {
    write(`${c.name}.log`, `# ${c.name} (APP_EXECUTION_MODE=${mode})\n## stdout\n${c.out}\n## stderr\n${c.err}\n`);
  }
  report.finishedAt = new Date().toISOString();
  write("smoke_report.json", JSON.stringify(report, null, 2));
  const failed = report.checks.filter(c => !c.ok).length;
  console.log(`\n${report.checks.length - failed}/${report.checks.length} comprobaciones OK. Evidencia en ${path.relative(ROOT, outDir)}`);
  process.exit(failed ? 1 : 0);
}
