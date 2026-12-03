/**
 * executionPolicy.mjs
 * Política de ejecución única para todo el Agent Hub (Mandamientos 5, 6, 13 y 21).
 *
 * Modos de APP_EXECUTION_MODE:
 * - local: sin red. Ningún proveedor ni webhook externo. Almacenamiento local-json.
 * - auto:  multi-proveedor (dev). Atlas si responde; si no, local-json.
 * - cloud: multi-proveedor. Errores reales, sin simulación silenciosa.
 * - bank:  despliegue del banco. Almacenamiento como auto y solo los proveedores
 *          de BANK_ALLOWED_AI_PROVIDERS (por defecto, solo adobe-firefly).
 *
 * Se lee en cada llamada para que los tests puedan fijar el modo antes de usarlo.
 */

export const EXECUTION_MODES = Object.freeze({
  LOCAL: "local",
  AUTO: "auto",
  CLOUD: "cloud",
  BANK: "bank"
});

export const INTEGRATION_MODES = Object.freeze({
  REAL: "real",
  SIMULATED: "simulated",
  UNAVAILABLE: "unavailable"
});

const DEFAULT_BANK_PROVIDERS = ["adobe-firefly"];

export function getExecutionMode() {
  const raw = String(process.env.APP_EXECUTION_MODE || "auto").trim().toLowerCase();
  return Object.values(EXECUTION_MODES).includes(raw) ? raw : EXECUTION_MODES.AUTO;
}

export function isLocalMode() {
  return getExecutionMode() === EXECUTION_MODES.LOCAL;
}

export function isBankMode() {
  return getExecutionMode() === EXECUTION_MODES.BANK;
}

/** En modo cloud y bank no se devuelven simulaciones silenciosas ante un fallo real. */
export function isStrictMode() {
  const mode = getExecutionMode();
  return mode === EXECUTION_MODES.CLOUD || mode === EXECUTION_MODES.BANK;
}

/**
 * El almacenamiento solo distingue local | auto | cloud. bank usa la política de auto.
 * APP_STORAGE_MODE fuerza el almacenamiento sin cambiar la política de red
 * (p. ej. validar proveedores reales sin escribir en Atlas).
 */
export function getStorageMode() {
  const forced = String(process.env.APP_STORAGE_MODE || "").trim().toLowerCase();
  if (["local", "auto", "cloud"].includes(forced)) return forced;
  const mode = getExecutionMode();
  return mode === EXECUTION_MODES.BANK ? EXECUTION_MODES.AUTO : mode;
}

/** Ninguna llamada de red a servicios externos en modo local (M5, M21). */
export function externalCallsAllowed() {
  return !isLocalMode();
}

export function getBankAllowedProviders() {
  const raw = process.env.BANK_ALLOWED_AI_PROVIDERS;
  if (!raw || !raw.trim()) return [...DEFAULT_BANK_PROVIDERS];
  return [...new Set(raw.split(",").map(p => p.trim().toLowerCase()).filter(Boolean))];
}

/**
 * ¿Puede este proveedor de IA recibir peticiones en el modo actual?
 * Se aplica en el servidor, nunca en el cliente (M12, M13).
 */
export function isProviderAllowed(providerId) {
  if (!externalCallsAllowed()) return false;
  if (isBankMode()) return getBankAllowedProviders().includes(String(providerId).toLowerCase());
  return true;
}

/**
 * Enmascara un secreto: solo deja ver los 4 últimos caracteres.
 * Valores cortos (≤ 12) se ocultan por completo.
 */
export function maskSecret(val) {
  if (val === undefined || val === null || val === "") return "";
  const s = String(val);
  if (s.length <= 12) return "••••••••";
  return `••••••••${s.slice(-4)}`;
}

/** Enmascara una URL dejando el host visible y ocultando ruta, query y credenciales. */
export function maskUrl(url) {
  if (!url) return "";
  try {
    const u = new URL(url);
    const tail = (u.pathname + u.search).replace(/\/+$/, "");
    return `${u.protocol}//${u.host}${tail ? "/" + maskSecret(tail) : ""}`;
  } catch {
    return maskSecret(url);
  }
}

/** Quita de un texto cualquier secreto conocido del entorno (para logs y errores). */
export function redactKnownSecrets(text) {
  if (text === undefined || text === null) return text;
  let out = String(text);
  for (const [name, value] of Object.entries(process.env)) {
    if (!value || value.length < 8) continue;
    if (!/(KEY|SECRET|PASSWORD|TOKEN|URI|WEBHOOK|USERNAME)/i.test(name)) continue;
    for (const part of value.split(",").map(v => v.trim()).filter(v => v.length >= 8)) {
      out = out.split(part).join(maskSecret(part));
    }
  }
  return out;
}

export function describeExecutionPolicy() {
  const mode = getExecutionMode();
  return {
    mode,
    storageMode: getStorageMode(),
    externalCallsAllowed: externalCallsAllowed(),
    strict: isStrictMode(),
    allowedAiProviders: mode === EXECUTION_MODES.BANK ? getBankAllowedProviders() : (mode === EXECUTION_MODES.LOCAL ? [] : "all")
  };
}
