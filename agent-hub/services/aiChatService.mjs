/**
 * aiChatService.mjs — Chat con IA por vista del Agent Hub (Fase C2).
 *
 * - El contexto de la vista se arma en el servidor: la vista debe estar entre las pestañas
 *   del rol y el asset o la iniciativa se leen de la base, no del cliente.
 * - Texto: executeTextReasoning() con relevo entre proveedores. Si no hay ningún proveedor
 *   de texto utilizable (modo local, o bank sin proveedor de texto en
 *   BANK_ALLOWED_AI_PROVIDERS), responde un asistente local sin LLM con las acciones
 *   rápidas de la vista. Ningún texto sale entonces a un proveedor externo.
 * - Imágenes: las peticiones de imagen van a Firefly y devuelven el `mode` de Firefly.
 * - Tools MCP: el modelo (o una acción rápida) propone; el servidor valida nombre y permiso
 *   y guarda la propuesta 5 minutos. Solo se ejecuta con confirmTool() tras el clic del
 *   usuario, una vez. Propuesta y ejecución quedan en audit_log.
 */
import crypto from "crypto";
import { executeTextReasoning, executeFireflyGenerate, getTextProviderOrder } from "./providerRouter.mjs";
import { externalCallsAllowed, isProviderAllowed, getExecutionMode, INTEGRATION_MODES } from "./executionPolicy.mjs";
import { getDb } from "./storageAdapter.mjs";
import { logAudit, truncateForAudit } from "./auditService.mjs";
import { TOOLS, handleCallTool } from "../../mcp-server/mcp_server.mjs";

export const MAX_MESSAGE_LENGTH = 2000;
export const PROPOSAL_TTL_MS = 5 * 60 * 1000;
const RATE_LIMIT_PER_MINUTE = parseInt(process.env.AI_CHAT_RATE_LIMIT_PER_MINUTE, 10) || 20;

/** Permiso del rol que exige cada tool MCP. null = basta con sesión. */
export const TOOL_PERMISSIONS = Object.freeze({
  damcraft_edit_asset: "canEdit",
  photocraft_edit_asset: "canEdit",
  workfront_process_approval: "canApprove",
  workfront_ingest_use_case: "canEdit",
  workfront_fusion_trigger: "canEdit",
  aem_asset_governance_check: "canEdit",
  aem_asset_publish_delivery: "canApprove",
  geo_places_enrichment: "canEdit",
  router_generate_creative_brief: "canEdit",
  mcp_composite_asset: "canEdit",
  mcp_catalog_list: null,
  mcp_fusion_dispatch: "canEdit",
  create_styled_text: "canEdit",
  apply_image_transformation: "canEdit",
  generate_creative_copy: "canEdit"
});

/** Permiso adicional según los argumentos (acciones que aprueban assets). */
function extraPermissionFor(name, args) {
  if (name === "workfront_fusion_trigger" && args?.action === "APPROVE_ASSET") return "canApprove";
  return null;
}

const VIEW_LABELS = {
  governance: "Gobernanza", damcraft: "DAM Craft", catalog: "Catálogo", providers: "Proveedores de IA",
  admin: "Administración", flow: "Flow Studio", notifications: "Aprobaciones", connections: "Conexiones",
  workfront: "Workfront", editor: "Editor de assets", compositor: "Compositor", whatsapp: "WhatsApp", inapp: "AJO In-App"
};

const listCatalog = (id, label, status) => ({
  id, label, kind: "tool", tool: "mcp_catalog_list", buildArgs: () => ({ status, limit: 10 })
});
const validateBrief = {
  id: "validate_brief", label: "Validar el mensaje como brief", kind: "tool", tool: "aem_asset_governance_check",
  needsMessage: true,
  buildArgs: (message, ctx) => ({
    initiativeId: ctx.initiative?.initiativeId || "INIT-BCP-CAMP-2026-01",
    intention: ctx.initiative?.intention || "PROMOTION",
    briefText: message,
    channel: "AJO_INWEB"
  })
};
const ingestBrief = {
  id: "ingest_brief", label: "Ingestar el mensaje como brief de Workfront", kind: "tool", tool: "workfront_ingest_use_case",
  needsMessage: true,
  buildArgs: (message, ctx) => ({
    initiativeId: ctx.initiative?.initiativeId || "INIT-BCP-CAMP-2026-01",
    title: message.slice(0, 60),
    description: message,
    channel: "AJO_INWEB"
  })
};
const generateImage = { id: "generate_image", label: "Generar imagen con Firefly", kind: "image", needsMessage: true };
const pending = listCatalog("list_pending", "Ver assets pendientes de aprobación", "PENDING_APPROVAL");
const approved = listCatalog("list_approved", "Ver assets aprobados", "APPROVED");

/** Acciones rápidas por pestaña (ids de pestaña de authService.ROLE_PERMISSIONS). */
export const QUICK_ACTIONS = Object.freeze({
  governance: [validateBrief, pending],
  damcraft: [generateImage, validateBrief],
  catalog: [pending, approved],
  providers: [pending],
  admin: [pending],
  flow: [validateBrief],
  notifications: [pending],
  connections: [pending],
  workfront: [ingestBrief, validateBrief, pending],
  editor: [generateImage, approved],
  compositor: [approved, generateImage],
  whatsapp: [validateBrief, generateImage],
  inapp: [validateBrief, generateImage]
});

const proposals = new Map();   // id → { id, actor, view, name, args, expiresAt }
const rateWindows = new Map(); // username → [timestamps]

function hasPermission(session, flag) {
  return !flag || Boolean(session?.permissions?.[flag]);
}

function chatError(status, error) {
  const err = new Error(error);
  err.status = status;
  return err;
}

function checkRateLimit(username, now = Date.now()) {
  const recent = (rateWindows.get(username) || []).filter(t => now - t < 60_000);
  if (recent.length >= RATE_LIMIT_PER_MINUTE) throw chatError(429, `Límite de ${RATE_LIMIT_PER_MINUTE} mensajes por minuto.`);
  recent.push(now);
  rateWindows.set(username, recent);
}

export function describeQuickActions(view, session) {
  return (QUICK_ACTIONS[view] || [])
    .filter(a => a.kind !== "tool" || hasPermission(session, TOOL_PERMISSIONS[a.tool]))
    .filter(a => a.kind !== "image" || hasPermission(session, "canEdit"))
    .map(({ id, label, kind, tool, needsMessage }) => ({ id, label, kind, tool: tool || null, needsMessage: Boolean(needsMessage) }));
}

/** ¿Hay algún proveedor de texto externo que pueda responder en el modo actual? */
export function textProviderAvailable() {
  return externalCallsAllowed() && getTextProviderOrder().some(p => isProviderAllowed(p));
}

export function isImageRequest(message) {
  return /\b(genera|generar|crea|crear|haz|hazme|dibuja|diseña)\b[\s\S]{0,40}\b(imagen|imágenes|foto|banner|visual|ilustración)\b/i.test(message);
}

/** Contexto leído de la base. El cliente solo aporta identificadores. */
async function buildServerContext(session, view, clientContext = {}) {
  const ctx = { view, viewLabel: VIEW_LABELS[view] || view, role: session.role };
  const db = await getDb();
  const assetId = typeof clientContext.assetId === "string" ? clientContext.assetId.slice(0, 80) : null;
  const initiativeId = typeof clientContext.initiativeId === "string" ? clientContext.initiativeId.slice(0, 80) : null;
  if (assetId) {
    const asset = await db.collection("asset_catalog").findOne({ assetId });
    const visible = asset && (session.permissions.canSeeAllAssets || asset.createdBy === session.username);
    if (visible) {
      ctx.asset = { assetId: asset.assetId, title: asset.title, status: asset.status, category: asset.category, initiativeId: asset.initiativeId };
    }
  }
  const initId = initiativeId || ctx.asset?.initiativeId;
  if (initId) {
    const init = await db.collection("initiatives").findOne({ initiativeId: initId });
    if (init) ctx.initiative = { initiativeId: init.initiativeId, name: init.name, intention: init.intention, allowedChannels: init.allowedChannels };
  }
  if (clientContext.activeAsset && typeof clientContext.activeAsset === "object") {
    const cleanStr = (v, max = 120) => (typeof v === "string" ? v.replace(/[\r\n]+/g, " ").slice(0, max) : null);
    ctx.activeAsset = {
      name: cleanStr(clientContext.activeAsset.name),
      origin: cleanStr(clientContext.activeAsset.origin, 32),
      dimensions: cleanStr(clientContext.activeAsset.dimensions, 32),
      format: cleanStr(clientContext.activeAsset.format, 16),
      hasImage: Boolean(clientContext.activeAsset.hasImage)
    };
  }
  return ctx;
}

function allowedToolsFor(session) {
  return TOOLS.filter(t => hasPermission(session, TOOL_PERMISSIONS[t.name]));
}

function buildSystemPrompt(ctx, tools) {
  const toolLines = tools.map(t => `- ${t.name}: ${t.description}`).join("\n");
  return [
    "Eres el asistente del Agent Hub de Martech BCP (AEM Dynamic Media, AJO, Workfront). Responde en español, breve y concreto.",
    `Vista actual: ${ctx.viewLabel}. Rol del usuario: ${ctx.role}.`,
    ctx.asset ? `Asset en pantalla: ${JSON.stringify(ctx.asset)}` : "",
    ctx.activeAsset ? `Archivo cargado actualmente en el lienzo (${ctx.viewLabel}): ${JSON.stringify(ctx.activeAsset)}` : "",
    ctx.initiative ? `Iniciativa: ${JSON.stringify(ctx.initiative)}` : "",
    "Si conviene ejecutar una herramienta (por ejemplo apply_image_transformation, create_styled_text o generate_creative_copy), propón una sola al final con este bloque exacto:",
    "```tool\n{\"name\": \"<nombre>\", \"arguments\": { ... }}\n```",
    "El usuario la confirmará. Herramientas permitidas para este rol:",
    toolLines || "(ninguna)"
  ].filter(Boolean).join("\n");
}

/** Extrae una propuesta ```tool {...}``` de la respuesta del modelo. Devuelve { text, proposal|null }. */
export function parseToolProposal(reply) {
  const text = String(reply || "");
  const match = text.match(/```tool\s*\n?([\s\S]*?)```/);
  if (!match) return { text: text.trim(), proposal: null };
  const cleanText = text.replace(match[0], "").trim();
  if (match[1].length > 4000) return { text: cleanText, proposal: null };
  try {
    const parsed = JSON.parse(match[1]);
    const args = parsed.arguments ?? {};
    if (typeof parsed.name !== "string" || typeof args !== "object" || Array.isArray(args) || args === null) {
      return { text: cleanText, proposal: null };
    }
    return { text: cleanText, proposal: { name: parsed.name, args } };
  } catch {
    return { text: cleanText, proposal: null };
  }
}

/** Valida y guarda una propuesta. Devuelve la vista pública o null si no es válida para el rol. */
export function registerProposal(session, view, name, args, now = Date.now()) {
  const tool = TOOLS.find(t => t.name === name);
  if (!tool || !(name in TOOL_PERMISSIONS)) return null;
  if (!hasPermission(session, TOOL_PERMISSIONS[name]) || !hasPermission(session, extraPermissionFor(name, args))) return null;
  for (const [id, p] of proposals) if (p.expiresAt < now) proposals.delete(id);
  const id = `prop_${crypto.randomBytes(8).toString("hex")}`;
  const proposal = { id, actor: session.username, view, name, args, expiresAt: now + PROPOSAL_TTL_MS };
  proposals.set(id, proposal);
  return { id, name, description: tool.description, arguments: args, expiresAt: new Date(proposal.expiresAt).toISOString() };
}

function localAssistantReply(ctx, actions, reason) {
  const lines = [
    `${reason} Puedo ayudarte en ${ctx.viewLabel} con estas acciones:`,
    ...(actions.length ? actions.map(a => `• ${a.label}`) : ["• (esta vista no tiene acciones rápidas para tu rol)"])
  ];
  return lines.join("\n");
}

async function auditChat(session, view, result, message, extra = {}) {
  await logAudit("AI_CHAT_MESSAGE", {
    actor: session.username,
    role: session.role,
    view,
    provider: result.provider,
    model: result.model,
    mode: result.mode,
    usage: result.usage || null,
    message: truncateForAudit(message),
    executionMode: getExecutionMode(),
    ...extra
  });
}

async function runImageRequest(session, prompt) {
  if (!hasPermission(session, "canEdit")) {
    return { reply: "Tu rol no puede generar imágenes (canEdit).", provider: "local", model: null, mode: INTEGRATION_MODES.UNAVAILABLE, usage: null };
  }
  const r = await executeFireflyGenerate(prompt, {});
  const images = r.images?.length ? r.images : (r.imageUrl ? [{ url: r.imageUrl }] : []);
  let reply;
  if (r.mode === INTEGRATION_MODES.REAL) reply = "Imagen generada con Firefly.";
  else if (r.mode === INTEGRATION_MODES.SIMULATED) reply = r.notice || "Vista previa simulada: Firefly no se llamó.";
  else reply = `Firefly no está disponible: ${r.notice || r.error || "sin detalle"}.`;
  return {
    reply,
    provider: "adobe-firefly",
    model: r.metadata?.model || null,
    mode: r.mode,
    usage: null,
    images: images.slice(0, 4)
  };
}

/**
 * Procesa un mensaje del chat.
 * input: { message, view, context, quickAction }
 * Devuelve { reply, provider, model, mode, usage, quickActions, proposal?, images? }.
 * Lanza un error con .status (400, 403, 429) si la petición no es válida.
 */
export async function handleChatMessage(session, input = {}) {
  const view = String(input.view || "");
  const message = typeof input.message === "string" ? input.message.trim() : "";
  const quickActionId = typeof input.quickAction === "string" ? input.quickAction : null;

  if (!session?.permissions?.tabs?.includes(view)) throw chatError(403, `La vista '${view}' no está disponible para tu rol.`);
  if (!message && !quickActionId) throw chatError(400, "El mensaje está vacío.");
  if (message.length > MAX_MESSAGE_LENGTH) throw chatError(400, `El mensaje supera ${MAX_MESSAGE_LENGTH} caracteres.`);
  checkRateLimit(session.username);

  const ctx = await buildServerContext(session, view, input.context || {});
  const actions = describeQuickActions(view, session);
  let result;
  let proposal = null;

  if (quickActionId) {
    const action = (QUICK_ACTIONS[view] || []).find(a => a.id === quickActionId);
    if (!action || !actions.some(a => a.id === quickActionId)) throw chatError(403, "Acción rápida no disponible en esta vista para tu rol.");
    if (action.needsMessage && !message) throw chatError(400, "Esta acción necesita un texto en el mensaje.");
    if (action.kind === "image") {
      result = await runImageRequest(session, message);
    } else {
      proposal = registerProposal(session, view, action.tool, action.buildArgs(message, ctx));
      if (!proposal) throw chatError(403, "Tu rol no puede usar esta herramienta.");
      result = { reply: `Propuesta: ${action.label}. Revísala y confírmala para ejecutarla.`, provider: "local", model: null, mode: INTEGRATION_MODES.SIMULATED, usage: null };
    }
  } else if (isImageRequest(message)) {
    result = await runImageRequest(session, message);
  } else if (!textProviderAvailable()) {
    const reason = externalCallsAllowed()
      ? "En modo banco no hay un proveedor de texto autorizado, así que respondo sin IA."
      : "En modo local no se llama a proveedores de IA, así que respondo sin IA.";
    result = { reply: localAssistantReply(ctx, actions, reason), provider: "local", model: null, mode: INTEGRATION_MODES.SIMULATED, usage: null };
  } else {
    const tools = allowedToolsFor(session);
    const r = await executeTextReasoning({ prompt: message, system: buildSystemPrompt(ctx, tools), maxTokens: 800 });
    const parsed = parseToolProposal(r.reply);
    if (parsed.proposal) proposal = registerProposal(session, view, parsed.proposal.name, parsed.proposal.args);
    result = {
      reply: r.success ? (parsed.text || "(sin texto)") : `Ningún proveedor de IA respondió (${r.error || "error"}).`,
      provider: r.provider, model: r.model, mode: r.mode, usage: r.usage || null
    };
    if (parsed.proposal && !proposal) result.reply += "\n\n(El modelo propuso una herramienta que tu rol no puede usar; se descartó.)";
  }

  await auditChat(session, view, result, message || quickActionId, { proposalId: proposal?.id || null, proposedTool: proposal?.name || null });
  return { ...result, quickActions: actions, proposal };
}

/** Ejecuta una propuesta confirmada por su autor. Un solo uso. */
export async function confirmTool(session, proposalId, now = Date.now()) {
  const p = proposals.get(String(proposalId || ""));
  if (!p) throw chatError(404, "Propuesta no encontrada o ya usada.");
  if (p.actor !== session.username) throw chatError(403, "Solo quien recibió la propuesta puede confirmarla.");
  proposals.delete(p.id);
  if (p.expiresAt < now) throw chatError(410, "La propuesta caducó. Vuelve a pedirla.");
  if (!hasPermission(session, TOOL_PERMISSIONS[p.name]) || !hasPermission(session, extraPermissionFor(p.name, p.args))) {
    throw chatError(403, "Tu rol ya no tiene permiso para esta herramienta.");
  }
  let output;
  let ok = true;
  try {
    output = await handleCallTool(p.name, p.args, { actor: session.username });
  } catch (err) {
    ok = false;
    output = { error: err.message };
  }
  await logAudit("AI_CHAT_TOOL_EXECUTED", {
    actor: session.username, role: session.role, view: p.view, proposalId: p.id, tool: p.name,
    success: ok && output?.success !== false
  });
  return { success: ok && output?.success !== false, tool: p.name, result: output };
}

/** Solo para tests. */
export function _resetChatStateForTests() {
  proposals.clear();
  rateWindows.clear();
}
