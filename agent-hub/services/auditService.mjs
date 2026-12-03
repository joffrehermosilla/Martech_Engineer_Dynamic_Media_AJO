/**
 * auditService.mjs — Registro en audit_log con forma común.
 * Nuevo en la Fase C2; los insertOne existentes no se refactorizan.
 * Nunca lanza: un fallo de auditoría no debe romper la petición.
 */
import { getDb } from "./storageAdapter.mjs";

const MAX_TEXT = 200;

export function truncateForAudit(text, max = MAX_TEXT) {
  const s = String(text ?? "");
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

export async function logAudit(action, fields = {}) {
  try {
    const db = await getDb();
    const doc = { action, ...fields, timestamp: new Date() };
    await db.collection("audit_log").insertOne(doc);
    return doc;
  } catch (err) {
    console.error(`[Audit] No se pudo registrar ${action}: ${err.message}`);
    return null;
  }
}
