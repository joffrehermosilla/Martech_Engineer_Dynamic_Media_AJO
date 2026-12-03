/**
 * run_all.mjs — Ejecuta todas las suites en modo local, sin red y sin tocar datos reales.
 *
 * - APP_EXECUTION_MODE=local (nunca Atlas, proveedores de IA ni webhooks).
 * - Cada suite usa su propio archivo local temporal (APP_LOCAL_STORAGE_FILE).
 * - La cuota de IA no se persiste (AI_QUOTA_PERSIST=false).
 * - network_guard.mjs hace fallar la suite ante cualquier fetch externo.
 *
 * Uso: npm test            (todas)
 *      npm test -- router  (solo las que contengan "router")
 */
import { spawn } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const SUITES = [
  "test_storage_modes.mjs",
  "test_governance.mjs",
  "test_photocraft_adapter.mjs",
  "test_router.mjs",
  "test_asset_editor.mjs",
  "test_fase4_nuevas_capacidades.mjs",
  "test_workfront_and_compositor.mjs",
  // Suites nuevas (v3)
  "test_mcp.mjs",
  "test_fusion.mjs",
  "test_security_routes.mjs",
  "test_ai_chat.mjs"
];

const filter = process.argv[2];
const selected = filter ? SUITES.filter(s => s.includes(filter)) : SUITES;
const guard = pathToFileURL(path.join(__dirname, "helpers", "network_guard.mjs")).href;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "martech-tests-"));

function runSuite(file) {
  return new Promise(resolve => {
    const start = Date.now();
    const env = {
      ...process.env,
      APP_EXECUTION_MODE: "local",
      APP_LOCAL_STORAGE_FILE: path.join(tmpDir, `${path.basename(file, ".mjs")}.json`),
      AI_QUOTA_PERSIST: "false",
      NODE_ENV: "test"
    };
    const child = spawn(process.execPath, ["--import", guard, path.join(__dirname, file)], { env, stdio: "inherit" });
    const timer = setTimeout(() => child.kill("SIGKILL"), 120000);
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ file, ok: code === 0, code: signal || code, ms: Date.now() - start });
    });
  });
}

const results = [];
for (const file of selected) {
  console.log(`\n━━━━━━━━ ${file} ━━━━━━━━`);
  results.push(await runSuite(file));
}

fs.rmSync(tmpDir, { recursive: true, force: true });

console.log("\n================ RESUMEN (APP_EXECUTION_MODE=local, red bloqueada) ================");
for (const r of results) {
  console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.file.padEnd(40)} ${String(r.ms).padStart(6)} ms${r.ok ? "" : `  (salida: ${r.code})`}`);
}
const failed = results.filter(r => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} suites OK`);
process.exit(failed ? 1 : 0);
