/**
 * test_mcp.mjs — Servidor MCP: initialize, tools/list (12) y tools/call de cada tool con input mínimo.
 * Corre en modo local (sin red). También comprueba por stdio que stdout solo lleva JSON-RPC.
 */
import assert from "assert";
import { spawn } from "child_process";
import path from "path";
import { fileURLToPath } from "url";
import { TOOLS, handleJsonRpcMessage } from "../../mcp-server/mcp_server.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const MINIMAL_INPUTS = {
  damcraft_edit_asset: { sourceImagePath: "samples/prestamo_base.png", actions: [{ type: "crop", width: 1080, height: 1080 }] },
  photocraft_edit_asset: { sourceImagePath: "samples/prestamo_base.png" },
  workfront_process_approval: { documentId: "aem_asset_visa_signature_card", status: "APPROVED" },
  workfront_ingest_use_case: { initiativeId: "INIT-BCP-CAMP-2026-01", title: "Prueba MCP", description: "Banner de prueba" },
  workfront_fusion_trigger: { action: "ALTERNATE_FLOW", payload: { stage: "MCP_TEST" } },
  aem_asset_governance_check: { initiativeId: "INIT-BCP-CAMP-2026-01", briefText: "Préstamo al Toque con aprobación en minutos" },
  aem_asset_publish_delivery: { assetId: "AST-MCP-TEST", initiativeId: "INIT-BCP-CAMP-2026-01", title: "mcp test", localFilePath: "samples/prestamo_base.png" },
  geo_places_enrichment: { locationQuery: "San Isidro" },
  router_generate_creative_brief: { userPrompt: "Copy breve para AJO InWeb" },
  mcp_composite_asset: { title: "Composite MCP", layers: [{ assetId: "AST-1", title: "fondo", zIndex: 0 }] },
  mcp_catalog_list: {},
  mcp_fusion_dispatch: { action: "MCP_TEST", data: { assetId: "AST-MCP-TEST" } },
  create_styled_text: { text: "PRESTAMO AL TOQUE", stylePreset: "CHICHA_BCP" },
  apply_image_transformation: { sourceImagePath: "samples/prestamo_base.png", outputFormat: "gif", motionEffect: "ken_burns_pan" },
  generate_creative_copy: { product: "Préstamo al Toque BCP", channel: "AJO_INWEB" }
};

function parseToolResult(res) {
  const text = res.result?.content?.[0]?.text || "";
  try { return JSON.parse(text); } catch { return { raw: text }; }
}

async function run() {
  console.log("🧪 MCP: initialize, tools/list y tools/call\n");

  const init = await handleJsonRpcMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } });
  assert.ok(init.result.serverInfo.name, "initialize devuelve serverInfo");
  assert.ok(init.result.capabilities.tools, "initialize anuncia tools");
  assert.strictEqual(await handleJsonRpcMessage({ jsonrpc: "2.0", method: "notifications/initialized" }), null, "las notificaciones no tienen respuesta");

  const list = await handleJsonRpcMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.strictEqual(list.result.tools.length, 15, "15 tools");
  assert.deepStrictEqual(Object.keys(MINIMAL_INPUTS).sort(), TOOLS.map(t => t.name).sort(), "el test cubre todas las tools");

  const rows = [];
  let id = 10;
  for (const tool of TOOLS) {
    const res = await handleJsonRpcMessage({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name: tool.name, arguments: MINIMAL_INPUTS[tool.name] } });
    assert.ok(res.result, `${tool.name}: respuesta con result`);
    const body = parseToolResult(res);
    rows.push({ tool: tool.name, isError: res.result.isError, mode: body.mode || (body.isSimulated ? "simulated" : "n/a"), success: body.success ?? "n/a" });
  }
  console.table(rows);

  const byTool = Object.fromEntries(rows.map(r => [r.tool, r]));
  assert.strictEqual(byTool.router_generate_creative_brief.mode, "simulated", "en local el router no llama a proveedores");
  assert.strictEqual(byTool.mcp_fusion_dispatch.mode, "simulated", "en local Fusion no sale a la red");
  assert.ok(["simulated", "unavailable"].includes(byTool.aem_asset_publish_delivery.mode), "publicar en DM no puede declararse real");
  assert.ok(rows.filter(r => r.isError).every(r => r.tool === "aem_asset_publish_delivery"), "solo la publicación puede fallar (sin host de DM)");

  const unknown = await handleJsonRpcMessage({ jsonrpc: "2.0", id: 99, method: "tools/call", params: { name: "no_existe" } });
  assert.strictEqual(unknown.error.code, -32602);
  const badMethod = await handleJsonRpcMessage({ jsonrpc: "2.0", id: 100, method: "foo/bar" });
  assert.strictEqual(badMethod.error.code, -32601);

  // Proceso real por stdio: cada línea de stdout es JSON-RPC
  const child = spawn(process.execPath, [path.resolve(__dirname, "../../mcp-server/mcp_server.mjs")], { env: process.env, stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", d => { out += d; });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n");
  child.stdin.write("esto no es json\n");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
  const end = Date.now() + 10000;
  while (Date.now() < end && out.split("\n").filter(Boolean).length < 3) await new Promise(r => setTimeout(r, 50));
  child.kill();
  const lines = out.split("\n").filter(Boolean).map(l => JSON.parse(l));
  assert.strictEqual(lines.length, 3, "initialize, parse error y tools/list");
  assert.ok(lines.some(m => m.error?.code === -32700), "JSON inválido devuelve parse error");
  assert.ok(lines.some(m => m.id === 2 && m.result.tools.length === 15));

  console.log("\n✅ MCP OK: 15 tools llamadas por JSON-RPC y stdio limpio");
  process.exit(0);
}

run().catch(err => {
  console.error("❌ MCP test:", err);
  process.exit(1);
});
