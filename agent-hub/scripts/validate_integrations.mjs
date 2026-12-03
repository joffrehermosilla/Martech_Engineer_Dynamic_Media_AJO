/**
 * validate_integrations.mjs — Validación real de integraciones (Fase B).
 * No hace nada sin flags: cada integración se activa a mano y requiere OK previo.
 *
 *   node agent-hub/scripts/validate_integrations.mjs --atlas       lectura de governance_mandamientos (sin escrituras)
 *   node agent-hub/scripts/validate_integrations.mjs --fusion      1 POST al webhook principal y 1 al fallback
 *   node agent-hub/scripts/validate_integrations.mjs --providers   1 llamada mínima por proveedor y por key
 *   node agent-hub/scripts/validate_integrations.mjs --firefly     1 generación (solo si hay credenciales)
 *
 * Evidencia en docs/evidence/v3/fase-b/ (sin secretos ni rutas locales).
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import { MongoClient } from "mongodb";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
dotenv.config({ path: path.join(ROOT, ".env.local") });
process.env.APP_EXECUTION_MODE = process.env.VALIDATE_MODE || "auto";
process.env.AI_QUOTA_PERSIST = "false";
// Nunca escribir en Atlas desde la validación: los logs de Fusion y demás van a un archivo local temporal.
process.env.APP_STORAGE_MODE = "local";
process.env.APP_LOCAL_STORAGE_FILE = path.join(ROOT, "agent-hub/data/validate_integrations.test.json");

const { redactKnownSecrets, maskUrl } = await import("../services/executionPolicy.mjs");
const flags = new Set(process.argv.slice(2));
if (flags.size === 0) {
  console.error("Sin flags no se hace ninguna llamada. Usa --atlas, --fusion, --providers o --firefly.");
  process.exit(2);
}

const outDir = path.join(ROOT, "docs/evidence/v3/fase-b");
fs.mkdirSync(outDir, { recursive: true });
function save(name, data) {
  const text = redactKnownSecrets(JSON.stringify(data, null, 2)).split(ROOT).join("<repo>");
  fs.writeFileSync(path.join(outDir, name), text, "utf-8");
  console.log(text);
}

if (flags.has("--atlas")) {
  const uri = process.env.MONGODB_URI;
  const dbName = process.env.DB_NAME || "ajo-cdp-meta-db";
  const out = { integration: "mongodb-atlas", at: new Date().toISOString(), db: dbName };
  if (!uri || uri.includes("<username>")) {
    out.mode = "unavailable"; out.error = "MONGODB_URI no configurada";
  } else {
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000, readPreference: "secondaryPreferred" });
    const start = Date.now();
    try {
      await client.connect();
      const db = client.db(dbName);
      const col = db.collection("governance_mandamientos");
      out.count = await col.countDocuments();
      out.sample = (await col.find({}, { projection: { _id: 0 } }).limit(3).toArray())
        .map(d => Object.fromEntries(Object.entries(d).filter(([k]) => !/pass|secret|token|key/i.test(k)).map(([k, v]) => [k, typeof v === "string" ? v.slice(0, 80) : v])));
      out.collections = (await db.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name).sort();
      out.latencyMs = Date.now() - start;
      out.mode = "real";
    } catch (err) {
      out.mode = "unavailable"; out.error = redactKnownSecrets(err.message);
    } finally {
      await client.close().catch(() => {});
    }
  }
  save("atlas_readonly.json", out);
}

if (flags.has("--fusion")) {
  const { sendToWorkfrontFusion } = await import("../services/workfrontService.mjs");
  const payload = { action: "CONNECTIVITY_CHECK", source: "validate_integrations", note: "Prueba de conectividad v3, sin datos de negocio" };
  const primary = await sendToWorkfrontFusion(payload, { actor: "validate_integrations" });
  const fallbackUrl = process.env.WORKFRONT_FUSION_FALLBACK_URL;
  const fallback = fallbackUrl
    ? await sendToWorkfrontFusion({ ...payload, target: "fallback" }, { webhookUrl: fallbackUrl, actor: "validate_integrations" })
    : { mode: "unavailable", error: "WORKFRONT_FUSION_FALLBACK_URL no configurada" };
  const pick = r => ({ mode: r.mode, delivered: r.delivered, statusCode: r.statusCode, statusText: r.statusText, latencyMs: r.latencyMs, attempts: r.attempts, target: r.targetUrl, error: r.error });
  save("fusion_live.json", {
    integration: "workfront-fusion",
    at: new Date().toISOString(),
    auth: process.env.WORKFRONT_FUSION_USERNAME ? "basic" : "none",
    timeoutMs: parseInt(process.env.WORKFRONT_FUSION_TIMEOUT_MS, 10) || 15000,
    primary: { url: maskUrl(process.env.WORKFRONT_FUSION_WEBHOOK_URL), ...pick(primary) },
    fallback: { url: maskUrl(fallbackUrl), ...pick(fallback) }
  });
}

if (flags.has("--providers")) {
  // El resultado se guarda en agent-hub/data/ai_quota.json para que /api/providers muestre el estado real.
  process.env.AI_QUOTA_PERSIST = "true";
  const { probeTextProviders } = await import("../services/providerRouter.mjs");
  const rows = await probeTextProviders();
  save("providers_live.json", { integration: "text-providers", at: new Date().toISOString(), rows });
}

if (flags.has("--firefly")) {
  const { executeFireflyGenerate } = await import("../services/providerRouter.mjs");
  const r = await executeFireflyGenerate("Fondo abstracto azul corporativo, prueba de conectividad", { aspectRatio: "1:1" });
  save("firefly_live.json", { integration: "adobe-firefly", at: new Date().toISOString(), mode: r.mode, success: r.success, error: r.error, notice: r.notice, imageUrl: r.mode === "real" ? "(generada)" : null, metadata: r.metadata });
}

process.exit(0);
