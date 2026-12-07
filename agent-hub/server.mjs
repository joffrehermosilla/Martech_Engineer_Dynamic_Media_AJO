import express from "express";
import cors from "cors";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import dotenv from "dotenv";

import {
  getProviderStatus, executePromptWithFallback,
  executeFireflyGenerate, executeCopilotOrchestration
} from "./services/providerRouter.mjs";
import { validateAssetRequest, getDb, registerAssetInCatalog, getStorageStatus } from "./services/governanceEngine.mjs";
import { executeDamCraftEdit } from "./services/damcraftAdapter.mjs";
import {
  getWorkfrontMetadata, processWorkfrontWebhook, executeFusionAction, getRecentWorkfrontEvents, sendToWorkfrontFusion,
  syncAtlasAndWorkfront
} from "./services/workfrontService.mjs";
import {
  getWhatsAppTemplates, saveWhatsAppTemplate, simulateWhatsAppSend
} from "./services/metaWhatsAppService.mjs";
import {
  getInAppTemplates, saveInAppTemplate, simulateInAppProposition
} from "./services/ajoInAppService.mjs";
import {
  executeAssetTransform, listAssetVersions, getAssetDetails,
  SUPPORTED_FORMATS, BCP_ASPECT_RATIOS
} from "./services/assetEditorService.mjs";
import { getGeographicContext, getRegionalSeasonalityProposal } from "./services/placesService.mjs";
import {
  loginUser, logoutUser, verifyToken, requireAuth, requirePermission,
  listUsers, upsertUser, getAllRoles, getRolePermissions
} from "./services/authService.mjs";
import {
  listPolicies, createPolicy, updatePolicy, deletePolicy,
  listSquads, createSquad, updateSquad,
  listNetworkGroups, createNetworkGroup,
  generateAccessCode, createApiKey, listApiKeys, verifyApiKey,
  getPendingNotifications, approveAsset, rejectAsset,
  listDbConnections, saveDbConnection, provisionPoliciesInExternalDb,
  getRoleViewConfig, updateRoleViewConfig
} from "./services/adminService.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env.local") });
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ limit: "50mb", extended: true }));

import { renderFlowToHtml, DEFAULT_AEM_FLOW_MODEL, FLOW_TEMPLATES } from "../flow_studio/generator.mjs";
import { flowTemplatesHandler, flowPreviewHandler, flowGenerateHandler } from "../flow_studio/routes.mjs";
import { maskSecret, describeExecutionPolicy, getExecutionMode, externalCallsAllowed, INTEGRATION_MODES } from "./services/executionPolicy.mjs";
import crypto from "crypto";
import { handleChatMessage, confirmTool, describeQuickActions, textProviderAvailable } from "./services/aiChatService.mjs";
import { createZipBuffer, parseZipEntries } from "./services/zipUtils.mjs";
import { searchAemAssets, publishAssetToAem } from "./services/aemAssetsAdapter.mjs";

// ─── PROTECCIÓN DE RUTAS (Fase C1) ──────────────────────────────────────────
// Toda ruta /api pasa por requireAuth, requireApiKey o el secreto del webhook,
// salvo las de PUBLIC_API_ROUTES. test_security_routes.mjs lo comprueba.
export const PUBLIC_API_ROUTES = [
  "POST /api/auth/login",
  "GET /api/auth/roles",
  "GET /api/health",
  "GET /api/system/mode"
];

/** requireAuth + un permiso del rol. Express acepta arrays de middlewares. */
const withPermission = (flag) => [requireAuth, requirePermission(flag)];

/** Exige canApprove solo cuando la petición aprueba o rechaza assets. */
function requireApprovalWhen(isApprovalRequest) {
  return function requireApprovalForAction(req, res, next) {
    if (isApprovalRequest(req) && !req.session?.permissions?.canApprove) {
      return res.status(403).json({
        error: `Permiso denegado. Su rol '${req.session?.role}' no puede aprobar ni rechazar assets (canApprove).`
      });
    }
    next();
  };
}

/**
 * Webhook entrante de Workfront: si WORKFRONT_WEBHOOK_SECRET está definido, el header
 * X-Workfront-Webhook-Secret debe coincidir. Sin definir, solo se acepta en local y auto.
 */
export function requireWorkfrontWebhookSecret(req, res, next) {
  const expected = process.env.WORKFRONT_WEBHOOK_SECRET || "";
  if (!expected) {
    if (["local", "auto"].includes(getExecutionMode())) return next();
    return res.status(503).json({ error: "Webhook deshabilitado: falta WORKFRONT_WEBHOOK_SECRET en este modo." });
  }
  const received = String(req.headers["x-workfront-webhook-secret"] || "");
  const a = Buffer.from(received);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: "Secreto del webhook de Workfront ausente o incorrecto." });
  }
  next();
}

// ─── STATIC ASSETS ─────────────────────────────────────────────────────────────
// Serve DAM Craft job artifacts (images, metadata)
app.use("/photocraft/jobs", express.static(path.resolve(__dirname, "../photocraft/jobs")));
app.use("/damcraft/jobs", express.static(path.resolve(__dirname, "../photocraft/jobs")));
// Serve agent-hub public assets
app.use("/public", express.static(path.resolve(__dirname, "public")));
// Serve Flow Studio
app.use("/flow_studio", express.static(path.resolve(__dirname, "../flow_studio/public")));

// ─── AUTH ENDPOINTS ─────────────────────────────────────────────────────────────

app.post("/api/auth/login", async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: "username y password son requeridos." });
  }
  const result = await loginUser(username, password);
  if (!result.success) return res.status(401).json(result);
  res.json(result);
});

app.post("/api/auth/logout", requireAuth, (req, res) => {
  const token = req.headers["authorization"]?.replace("Bearer ", "").trim();
  res.json(logoutUser(token));
});

app.get("/api/auth/me", requireAuth, (req, res) => {
  res.json({ success: true, user: req.session });
});

app.get("/api/auth/roles", (req, res) => {
  res.json({ roles: getAllRoles() });
});

// ─── ADMIN ENDPOINTS ────────────────────────────────────────────────────────────

// Users management
app.get("/api/admin/users", requireAuth, requirePermission("canManageRoles"), async (req, res) => {
  try {
    const users = await listUsers();
    res.json({ count: users.length, users });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/admin/users", requireAuth, requirePermission("canManageRoles"), async (req, res) => {
  try {
    const result = await upsertUser(req.body);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Policies
app.get("/api/admin/policies", requireAuth, requirePermission("canCreatePolicies"), async (req, res) => {
  try {
    const policies = await listPolicies(req.query);
    res.json({ count: policies.length, policies });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/admin/policies", requireAuth, requirePermission("canCreatePolicies"), async (req, res) => {
  try {
    const result = await createPolicy(req.body, req.session.username);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put("/api/admin/policies/:policyId", requireAuth, requirePermission("canCreatePolicies"), async (req, res) => {
  try {
    const result = await updatePolicy(req.params.policyId, req.body, req.session.username);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete("/api/admin/policies/:policyId", requireAuth, requirePermission("canManageRoles"), async (req, res) => {
  try {
    const result = await deletePolicy(req.params.policyId, req.session.username);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Squads
app.get("/api/admin/squads", requireAuth, async (req, res) => {
  try {
    const squads = await listSquads();
    res.json({ count: squads.length, squads });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/admin/squads", requireAuth, requirePermission("canManageSquads"), async (req, res) => {
  try {
    const result = await createSquad(req.body, req.session.username);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Network Groups
app.get("/api/admin/network-groups", requireAuth, async (req, res) => {
  try {
    const groups = await listNetworkGroups();
    res.json({ groups });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/admin/network-groups", requireAuth, requirePermission("canManageRoles"), async (req, res) => {
  try {
    const result = await createNetworkGroup(req.body, req.session.username);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// API Keys
app.get("/api/admin/api-keys", requireAuth, requirePermission("canManageRoles"), async (req, res) => {
  try {
    const keys = await listApiKeys();
    res.json({ keys });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/admin/api-keys", requireAuth, requirePermission("canManageRoles"), async (req, res) => {
  try {
    const { label, permissions } = req.body;
    const result = await createApiKey(label, permissions, req.session.username);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/admin/generate-code", requireAuth, requirePermission("canManageRoles"), (req, res) => {
  const { prefix } = req.body;
  res.json(generateAccessCode(prefix));
});

// Role view config
app.get("/api/admin/view-config", requireAuth, requirePermission("canManageRoles"), async (req, res) => {
  try {
    const config = await getRoleViewConfig();
    res.json(config || {});
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put("/api/admin/view-config", requireAuth, requirePermission("canManageRoles"), async (req, res) => {
  try {
    const result = await updateRoleViewConfig(req.body, req.session.username);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── NOTIFICATIONS & APPROVALS ───────────────────────────────────────────────

app.get("/api/notifications/pending", requireAuth, async (req, res) => {
  try {
    const items = await getPendingNotifications(req.session.role, req.session.networkGroup);
    res.json({ count: items.length, items });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/assets/:assetId/approve", requireAuth, requirePermission("canApprove"), async (req, res) => {
  try {
    const result = await approveAsset(req.params.assetId, req.session.username, req.body.comment);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/assets/:assetId/reject", requireAuth, requirePermission("canApprove"), async (req, res) => {
  try {
    const reason = String(req.body?.reason || "").trim();
    if (!reason) return res.status(400).json({ error: "El motivo del rechazo es obligatorio." });
    const result = await rejectAsset(req.params.assetId, req.session.username, reason);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── EXTERNAL DB CONNECTIONS ────────────────────────────────────────────────

app.get("/api/connections", requireAuth, requirePermission("canConnectExternalDB"), async (req, res) => {
  try {
    const connections = await listDbConnections();
    res.json({ connections });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/connections", requireAuth, requirePermission("canConnectExternalDB"), async (req, res) => {
  try {
    const result = await saveDbConnection(req.body, req.session.username);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/connections/:connId/provision", requireAuth, requirePermission("canConnectExternalDB"), async (req, res) => {
  try {
    const result = await provisionPoliciesInExternalDb(req.params.connId);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── FLOW STUDIO ENDPOINTS ───────────────────────────────────────────────────

app.get("/api/flow-studio/templates", requireAuth, flowTemplatesHandler);
app.get("/api/flow-studio/preview", requireAuth, flowPreviewHandler);
app.post("/api/flow-studio/generate", withPermission("canEdit"), flowGenerateHandler);

// ─── REST API ENDPOINTS ──────────────────────────────────────────────────────

app.get("/api/health", (req, res) => {
  res.json({
    status: "UP",
    project: "Martech Engineer Dynamic Media AJO - Agent Hub",
    version: "2.0.0-LOCAL-FIRST",
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV || "development",
    features: ["RBAC", "LocalFirst", "DeterministicData", "DAM Craft", "FlowStudio", "MultiDB", "ApprovalAPI"],
    storage: getStorageStatus(),
    execution: describeExecutionPolicy()
  });
});

app.get("/api/system/mode", (req, res) => {
  res.json({ ...getStorageStatus(), execution: describeExecutionPolicy() });
});

app.get("/api/system/env-status", withPermission("canManageRoles"), (req, res) => {
  const envLocalPath = path.resolve(__dirname, "../.env.local");
  const envPath = path.resolve(__dirname, "../.env");
  const hasEnvLocal = fs.existsSync(envLocalPath);
  const hasEnv = fs.existsSync(envPath);

  const variables = {
    MONGODB_URI: {
      configured: Boolean(process.env.MONGODB_URI),
      preview: maskSecret(process.env.MONGODB_URI),
      description: "Base de Datos de Gobernanza, Mandamientos y Catálogo DAM"
    },
    DB_NAME: {
      configured: Boolean(process.env.DB_NAME),
      preview: process.env.DB_NAME || "ajo-cdp-meta-db",
      description: "Nombre de Base de Datos Mongo"
    },
    GEMINI_API_KEY: {
      configured: Boolean(process.env.GEMINI_API_KEY),
      preview: maskSecret(process.env.GEMINI_API_KEY),
      description: "Google Gemini 2.0 / Flash Router"
    },
    GROQ_API_KEY: {
      configured: Boolean(process.env.GROQ_API_KEY),
      preview: maskSecret(process.env.GROQ_API_KEY),
      description: "Groq LPU (Llama 3.3 70B Fast Router)"
    },
    OPENAI_API_KEY: {
      configured: Boolean(process.env.OPENAI_API_KEY),
      preview: maskSecret(process.env.OPENAI_API_KEY),
      description: "OpenAI GPT-4o Fallback"
    },
    DEEPSEEK_API_KEY: {
      configured: Boolean(process.env.DEEPSEEK_API_KEY),
      preview: maskSecret(process.env.DEEPSEEK_API_KEY),
      description: "DeepSeek Reasoning Fallback"
    },
    FIREFLY_CLIENT_ID: {
      configured: Boolean(process.env.FIREFLY_CLIENT_ID),
      preview: maskSecret(process.env.FIREFLY_CLIENT_ID),
      description: "Adobe Firefly Services Client ID"
    },
    GOOGLE_MAPS_API_KEY: {
      configured: Boolean(process.env.GOOGLE_MAPS_API_KEY),
      preview: maskSecret(process.env.GOOGLE_MAPS_API_KEY),
      description: "Google Places API (Enriquecimiento Geográfico)"
    },
    CDP_URL: {
      configured: Boolean(process.env.CDP_URL),
      preview: maskSecret(process.env.CDP_URL),
      description: "Adobe Experience Platform (AEP / CDP Ingestion)"
    },
    AEM_HOST: {
      configured: Boolean(process.env.AEM_HOST),
      preview: process.env.AEM_HOST || "localhost",
      description: "Host de Instancia AEM as a Cloud Service"
    },
    DYNAMIC_MEDIA_DELIVERY_HOST: {
      configured: Boolean(process.env.DYNAMIC_MEDIA_DELIVERY_HOST),
      preview: process.env.DYNAMIC_MEDIA_DELIVERY_HOST || "delivery-p187030-e1959235.adobeaemcloud.com",
      description: "CDN / Host de Entrega Dynamic Media"
    },
    PORT: {
      configured: true,
      preview: String(process.env.PORT || 3000),
      description: "Puerto del Servidor Agent Hub"
    }
  };

  res.json({
    hasEnvLocal,
    hasEnv,
    activeConfigFile: hasEnvLocal ? ".env.local" : (hasEnv ? ".env" : "Variables de Entorno"),
    storageStatus: getStorageStatus(),
    variables,
    timestamp: new Date().toISOString()
  });
});

app.get("/api/providers", withPermission("canCreatePolicies"), (req, res) => {
  res.json({
    providers: getProviderStatus(),
    timestamp: new Date()
  });
});

app.post("/api/governance/validate", withPermission("canEdit"), async (req, res) => {
  const { initiativeId, intention, briefText, channel } = req.body;
  if (!initiativeId || !briefText) {
    return res.status(400).json({ error: "initiativeId and briefText are required." });
  }
  const result = await validateAssetRequest(initiativeId, intention, briefText, channel);
  res.json(result);
});

// ─── GOBERNANZA: GESTIÓN DE NUEVOS CASOS DE USO E INICIATIVAS BCP ───────────
app.get("/api/governance/initiatives", requireAuth, async (req, res) => {
  try {
    const db = await getDb();
    const initiatives = await db.collection("initiatives").find({}).toArray();
    res.json({ success: true, count: initiatives.length, initiatives });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/governance/initiatives", withPermission("canCreatePolicies"), async (req, res) => {
  try {
    const db = await getDb();
    const { initiativeId, name, description, allowedChannels, intention, targetAudience } = req.body;
    if (!initiativeId || !name) {
      return res.status(400).json({ error: "initiativeId y name son obligatorios para registrar un nuevo caso de uso." });
    }
    const cleanId = initiativeId.trim().toUpperCase();
    const newDoc = {
      initiativeId: cleanId,
      name: name.trim(),
      description: description || "Iniciativa de Campaña y Caso de Uso BCP",
      allowedChannels: allowedChannels || ["AJO_INWEB", "WHATSAPP", "AEM_PAGE", "EMAIL", "MOBILE_APP"],
      intention: intention || "PROMOTION",
      targetAudience: targetAudience || "CLIENTES_BCP",
      status: "ACTIVE",
      createdAt: new Date(),
      updatedAt: new Date(),
      createdBy: req.session?.username || "martech1"
    };
    await db.collection("initiatives").updateOne(
      { initiativeId: cleanId },
      { $set: newDoc },
      { upsert: true }
    );
    await db.collection("audit_log").insertOne({
      action: "INITIATIVE_CREATED",
      initiativeId: cleanId,
      name: newDoc.name,
      actor: req.session?.username || "martech1",
      timestamp: new Date()
    }).catch(() => {});
    res.json({ success: true, initiative: newDoc });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/catalog", requireAuth, async (req, res) => {
  try {
    const db = await getDb();
    const filter = {};
    if (req.query.initiativeId) filter.initiativeId = req.query.initiativeId;
    if (req.query.category) filter.category = req.query.category;
    if (req.query.status) filter.status = req.query.status;
    const assets = await db.collection("asset_catalog").find(filter).toArray();
    res.json({ count: assets.length, assets });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/catalog", withPermission("canEdit"), async (req, res) => {
  try {
    const db = await getDb();
    const assetData = {
      assetId: req.body.assetId || `AST-${Date.now()}`,
      initiativeId: req.body.initiativeId || "INIT-BCP-CAMP-2026-01",
      title: req.body.title || "Activo DAM",
      category: req.body.category || "GENERAL",
      deliveryUrl: req.body.deliveryUrl || "",
      mimeType: req.body.mimeType || "image/png",
      dimensions: req.body.dimensions || { width: 1200, height: 628 },
      status: req.body.status || "PENDING_APPROVAL",
      createdBy: req.session?.username || "designer1",
      createdAt: new Date(),
      updatedAt: new Date(),
      operations: req.body.operations || []
    };
    await db.collection("asset_catalog").insertOne(assetData);
    await db.collection("audit_log").insertOne({
      action: "ASSET_SAVED_TO_CATALOG",
      assetId: assetData.assetId,
      actor: req.session?.username || "designer1",
      status: assetData.status,
      timestamp: new Date()
    });
    res.json({ success: true, asset: assetData });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// ─── BATCH ASSET UPLOAD (Fase 2 — Carga Masiva) ──────────────────────────────
app.post("/api/catalog/batch-upload", withPermission("canEdit"), async (req, res) => {
  try {
    const db = await getDb();
    const assets = Array.isArray(req.body.assets) ? req.body.assets : [req.body];
    const inserted = [];
    const now = new Date();

    for (const item of assets) {
      const doc = {
        assetId: item.assetId || `AST-BATCH-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        initiativeId: item.initiativeId || "INIT-BCP-CAMP-2026-01",
        title: item.title || "Activo DAM Cargado",
        category: item.category || "GENERAL",
        deliveryUrl: item.deliveryUrl || "",
        mimeType: item.mimeType || "image/png",
        dimensions: item.dimensions || { width: 1200, height: 628 },
        status: item.status || "APPROVED",
        isComponent: Boolean(item.isComponent),
        createdBy: req.session?.username || "designer1",
        createdAt: now,
        updatedAt: now,
        operations: item.operations || []
      };
      await db.collection("asset_catalog").insertOne(doc);
      inserted.push(doc);
    }

    await db.collection("audit_log").insertOne({
      action: "BATCH_ASSETS_UPLOADED",
      count: inserted.length,
      actor: req.session?.username || "designer1",
      timestamp: now
    }).catch(() => {});

    res.json({ success: true, count: inserted.length, assets: inserted });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── COMPOSITE ASSETS (Fase 2 — Traslape de Piezas Aprobadas) ───────────────
app.post("/api/editor/composite", withPermission("canEdit"), async (req, res) => {
  try {
    const db = await getDb();
    const {
      title = "Nuevo Activo Compuesto",
      initiativeId = "INIT-BCP-CAMP-2026-01",
      canvasWidth = 1200,
      canvasHeight = 628,
      layers = [],
      outputFormat = "png"
    } = req.body;

    if (!layers || layers.length === 0) {
      return res.status(400).json({ error: "Se requiere al menos una capa para componer el activo." });
    }

    const jobId = `comp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const compositeAssetId = `AST-COMP-${Date.now()}`;
    const sortedLayers = [...layers].sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0));

    const svgLayers = sortedLayers.map((layer, idx) => {
      const lx = layer.x || 0;
      const ly = layer.y || 0;
      const lw = layer.width || canvasWidth;
      const lh = layer.height || canvasHeight;
      const op = layer.opacity !== undefined ? layer.opacity : 1.0;
      const blend = layer.blendMode || "normal";

      if (layer.deliveryUrl && (layer.deliveryUrl.startsWith("http") || layer.deliveryUrl.startsWith("data:") || layer.deliveryUrl.startsWith("/"))) {
        return `<image href="${layer.deliveryUrl}" x="${lx}" y="${ly}" width="${lw}" height="${lh}" opacity="${op}" style="mix-blend-mode: ${blend};" preserveAspectRatio="xMidYMid slice"/>`;
      }
      return `<g transform="translate(${lx}, ${ly})" opacity="${op}" style="mix-blend-mode: ${blend};">
        <rect width="${lw}" height="${lh}" rx="12" fill="rgba(0, 42, 143, 0.4)" stroke="#FF7800" stroke-width="2"/>
        <text x="20" y="35" font-family="'Archivo', sans-serif" font-weight="bold" font-size="18" fill="#FFFFFF">${layer.title || `Pieza ${idx + 1}`}</text>
        <text x="20" y="60" font-family="'JetBrains Mono', monospace" font-size="12" fill="#FF7800">Capa #${idx + 1} (${layer.assetId || "Sin ID"})</text>
      </g>`;
    }).join("\n");

    const compositeSvg = `<svg width="${canvasWidth}" height="${canvasHeight}" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="#05080E" />
      ${svgLayers}
      <g transform="translate(${canvasWidth - 140}, ${canvasHeight - 60})">
        <rect width="120" height="40" rx="8" fill="#FF7800" opacity="0.9" />
        <text x="60" y="26" font-family="'Archivo', sans-serif" font-weight="900" font-size="16" fill="#FFFFFF" text-anchor="middle">DAM CRAFT</text>
      </g>
    </svg>`.trim();

    const jobsDir = path.resolve(__dirname, "../photocraft/jobs", jobId);
    await fs.promises.mkdir(jobsDir, { recursive: true });
    const fileName = `composite_${compositeAssetId}.${outputFormat}`;
    const filePath = path.join(jobsDir, fileName);

    // Si viene imageDataUrl (base64 generado por el canvas HTML5), guardamos la imagen binaria real (PNG/JPG)
    if (req.body.imageDataUrl && req.body.imageDataUrl.startsWith("data:image/")) {
      const base64Data = req.body.imageDataUrl.replace(/^data:image\/\w+;base64,/, "");
      const binaryBuffer = Buffer.from(base64Data, "base64");
      await fs.promises.writeFile(filePath, binaryBuffer);
    } else {
      // Fallback a SVG vectorial cuando no hay canvas en cliente
      await fs.promises.writeFile(filePath, compositeSvg, "utf-8");
    }

    const deliveryUrl = `/damcraft/jobs/${jobId}/${fileName}`;
    const compositeDoc = {
      assetId: compositeAssetId,
      initiativeId,
      title,
      deepLinkUrl: req.body.deepLinkUrl || null,
      category: "COMPOSITE_LAYERED",
      deliveryUrl,
      mimeType: `image/${outputFormat}`,
      dimensions: { width: canvasWidth, height: canvasHeight },
      status: "PENDING_APPROVAL",
      isComposite: true,
      sourcePieces: sortedLayers.map(l => ({ assetId: l.assetId, title: l.title, zIndex: l.zIndex })),
      createdBy: req.session?.username || "designer1",
      createdAt: new Date(),
      updatedAt: new Date()
    };

    await db.collection("asset_catalog").insertOne(compositeDoc);
    await db.collection("audit_log").insertOne({
      action: "COMPOSITE_ASSET_CREATED",
      assetId: compositeAssetId,
      layersCount: sortedLayers.length,
      actor: req.session?.username || "designer1",
      timestamp: new Date()
    }).catch(() => {});

    // Notificar opcionalmente a Workfront Fusion para sincronización inmediata con su Data Store
    if (req.body.syncWithFusion) {
      sendToWorkfrontFusion({
        action: "COMPOSITE_ASSET_READY",
        assetId: compositeAssetId,
        title,
        status: "PENDING_APPROVAL",
        deliveryUrl,
        layersCount: sortedLayers.length,
        actor: req.session?.username || "designer1"
      }).catch(() => {});
    }

    res.json({ success: true, compositeAsset: compositeDoc, jobId, deliveryUrl });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/damcraft/edit", withPermission("canEdit"), async (req, res) => {
  try {
    const result = await executeDamCraftEdit({ ...req.body, actor: req.session.username });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/photocraft/edit", withPermission("canEdit"), async (req, res) => {
  try {
    const result = await executeDamCraftEdit({ ...req.body, actor: req.session.username });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// ─── WORKFRONT & FUSION WEBHOOKS API ─────────────────────────────────────────

let activeWorkfrontStrategy = {
  strategy: "WORKFRONT_FUSION", // "WORKFRONT_DIRECT" | "WORKFRONT_FUSION"
  scope: {
    briefs: true,
    approvals: true,
    compositing: true,
    ajoSync: true
  },
  updatedAt: new Date().toISOString(),
  updatedBy: "system"
};

app.get("/api/workfront/strategy", requireAuth, (req, res) => {
  res.json({
    success: true,
    strategyConfig: activeWorkfrontStrategy
  });
});

app.post("/api/workfront/strategy", withPermission("canManageRoles"), (req, res) => {
  const { strategy, scope } = req.body;
  if (strategy && ["WORKFRONT_DIRECT", "WORKFRONT_FUSION"].includes(strategy)) {
    activeWorkfrontStrategy.strategy = strategy;
  }
  if (scope && typeof scope === "object") {
    activeWorkfrontStrategy.scope = { ...activeWorkfrontStrategy.scope, ...scope };
  }
  activeWorkfrontStrategy.updatedAt = new Date().toISOString();
  activeWorkfrontStrategy.updatedBy = req.session.username;

  res.json({
    success: true,
    message: `Estrategia de Workfront actualizada a: ${activeWorkfrontStrategy.strategy}`,
    strategyConfig: activeWorkfrontStrategy
  });
});

app.get("/api/workfront/metadata", requireAuth, (req, res) => {
  res.json(getWorkfrontMetadata());
});

// Entrante desde Workfront (sin sesión): protegido con secreto compartido.
app.post("/api/workfront/webhook", requireWorkfrontWebhookSecret, async (req, res) => {
  try {
    const result = await processWorkfrontWebhook(req.body, req.headers);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// APPROVE_ASSET cambia el estado de un asset a APPROVED: exige canApprove.
app.post("/api/workfront/fusion/trigger",
  withPermission("canEdit"),
  requireApprovalWhen(req => req.body?.action === "APPROVE_ASSET"),
  async (req, res) => {
  try {
    const result = await executeFusionAction({ ...req.body, actor: req.session.username });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/workfront/fusion/send", withPermission("canEdit"), async (req, res) => {
  try {
    const { data, webhookUrl, authUser, authPass } = req.body;
    const actor = req.session.username;
    const result = await sendToWorkfrontFusion(data || req.body, { webhookUrl, authUser, authPass, actor });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/workfront/events", requireAuth, async (req, res) => {
  try {
    const limit = parseInt(req.query.limit, 10) || 30;
    const data = await getRecentWorkfrontEvents(limit);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Un evento de aprobación con documentId cambia el estado del asset: exige canApprove.
const isSimulatedApproval = (req) => {
  const type = String(req.body?.type || "document.approval");
  return Boolean(req.body?.documentId) && /approval|proof|document\.update/.test(type);
};

app.post("/api/workfront/simulate-event",
  withPermission("canEdit"),
  requireApprovalWhen(isSimulatedApproval),
  async (req, res) => {
  try {
    const { type = "document.approval", documentId, status = "APPROVED", comment } = req.body;
    const simulatedPayload = {
      eventType: type,
      documentId,
      status,
      actor: `${req.session.username}@viabcp.com`,
      comment: comment || `Aprobación simulada desde DAM Craft para activo ${documentId}`,
      timestamp: new Date().toISOString()
    };
    const result = await processWorkfrontWebhook(simulatedPayload, { "user-agent": "DAMCraft-Workfront-Simulator/2.0" });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Sincronización Bidireccional & Jerárquica Atlas <-> Workfront
app.post("/api/workfront/sync-atlas", withPermission("canCreatePolicies"), async (req, res) => {
  try {
    const result = await syncAtlasAndWorkfront(req.body || {});
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── META WHATSAPP CLOUD API ENDPOINTS ──────────────────────────────────────────

app.get("/api/whatsapp/templates", requireAuth, async (req, res) => {
  try {
    const templates = await getWhatsAppTemplates();
    res.json({ success: true, templates });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/whatsapp/templates", withPermission("canEdit"), async (req, res) => {
  try {
    const result = await saveWhatsAppTemplate(req.body);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post("/api/whatsapp/simulate-send", withPermission("canEdit"), async (req, res) => {
  try {
    const result = await simulateWhatsAppSend(req.body);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ─── ADOBE JOURNEY OPTIMIZER (AJO) IN-APP / IN-WEB ENDPOINTS ─────────────────

app.get("/api/ajo/inapp-templates", requireAuth, async (req, res) => {
  try {
    const templates = await getInAppTemplates();
    res.json({ success: true, templates });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/ajo/inapp-templates", withPermission("canEdit"), async (req, res) => {
  try {
    const result = await saveInAppTemplate(req.body);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post("/api/ajo/simulate-inapp", withPermission("canEdit"), async (req, res) => {
  try {
    const result = await simulateInAppProposition(req.body);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ─── CATALOG ZIP EXPORT, AEM DAM/CONTENT HUB & DAM CRAFT ZIP INGEST ──────────

app.get("/api/catalog/:assetId/download-zip", requireAuth, async (req, res) => {
  try {
    const db = await getDb();
    const asset = await db.collection("asset_catalog").findOne({ assetId: req.params.assetId });
    if (!asset) return res.status(404).json({ error: "Asset no encontrado en el catálogo." });

    const entries = [];
    let ext = "png";
    let assetBuffer = null;

    if (asset.localFilePath && fs.existsSync(asset.localFilePath)) {
      ext = path.extname(asset.localFilePath).replace(".", "") || "png";
      assetBuffer = await fs.promises.readFile(asset.localFilePath);
    } else if (asset.deliveryUrl && asset.deliveryUrl.startsWith("/damcraft/jobs/")) {
      const localRel = path.resolve(__dirname, "../photocraft", asset.deliveryUrl.replace(/^\/damcraft\//, ""));
      if (fs.existsSync(localRel)) {
        ext = path.extname(localRel).replace(".", "") || "png";
        assetBuffer = await fs.promises.readFile(localRel);
      }
    }

    if (!assetBuffer) {
      ext = "svg";
      const safeTitle = String(asset.title || asset.assetId).replace(/[<>&"]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;" }[c]));
      const svgFallback = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450"><rect width="100%" height="100%" fill="#002A8F"/><text x="40" y="90" font-family="Arial" font-weight="bold" font-size="28" fill="#FFFFFF">${safeTitle}</text><text x="40" y="140" font-family="monospace" font-size="16" fill="#FF7800">${asset.assetId}</text></svg>`;
      assetBuffer = Buffer.from(svgFallback, "utf-8");
    }

    entries.push({ name: `${asset.assetId}.${ext}`, data: assetBuffer });
    entries.push({
      name: "metadata.json",
      data: JSON.stringify({
        assetId: asset.assetId,
        title: asset.title,
        initiativeId: asset.initiativeId || "INIT-BCP-CAMP-2026-01",
        category: asset.category || "GENERAL",
        status: asset.status,
        origin: asset.origin || "DAM_LOCAL",
        deliveryUrl: asset.deliveryUrl,
        aemUrn: asset.aemUrn || `urn:aaid:aem:${asset.assetId}`,
        dimensions: asset.dimensions || { width: 1200, height: 628 },
        exportedAt: new Date().toISOString(),
        exportedBy: req.session.username
      }, null, 2)
    });

    const zipBuf = createZipBuffer(entries);
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${asset.assetId}_bundle.zip"`);
    res.send(zipBuf);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/catalog/:assetId/publish", withPermission("canEdit"), async (req, res) => {
  try {
    const { target = "AEM_DAM", environment = "DESA" } = req.body || {};
    const result = await publishAssetToAem({
      assetId: req.params.assetId,
      target,
      environment,
      actor: req.session.username
    });
    res.status(result.success ? 200 : 404).json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/aem/assets/browse", requireAuth, async (req, res) => {
  try {
    const { q = "", target = "all", env = "DESA" } = req.query;
    const result = await searchAemAssets({ query: String(q), target: String(target), environment: String(env) });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/damcraft/ingest-zip", withPermission("canEdit"), async (req, res) => {
  try {
    const { zipBase64, fileName = "package.zip", environment = "DESA", sourceSystem = "AEM_DAM" } = req.body || {};
    if (!zipBase64) return res.status(400).json({ error: "zipBase64 es obligatorio." });
    const cleanB64 = String(zipBase64).replace(/^data:[^;]+;base64,/, "");
    const buf = Buffer.from(cleanB64, "base64");
    const entries = parseZipEntries(buf);

    let metadataJson = null;
    const assets = [];
    for (const entry of entries) {
      const lower = entry.name.toLowerCase();
      if (lower.endsWith("metadata.json") || lower.endsWith(".meta.json")) {
        try { metadataJson = JSON.parse(entry.data.toString("utf-8")); } catch { /* ignore */ }
      } else if (/\.(png|jpg|jpeg|webp|svg|gif)$/i.test(lower)) {
        const ext = path.extname(lower).replace(".", "");
        const mime = ext === "svg" ? "image/svg+xml" : ext === "jpg" ? "image/jpeg" : `image/${ext}`;
        assets.push({
          name: entry.name,
          size: entry.size,
          mimeType: mime,
          dataUrl: `data:${mime};base64,${entry.data.toString("base64")}`
        });
      }
    }

    const initiativeId = metadataJson?.initiativeId || "INIT-BCP-CAMP-2026-01";
    const govCheck = await validateAssetRequest(
      initiativeId,
      metadataJson?.intention || "PROMOTION",
      metadataJson?.title || metadataJson?.description || `Paquete ZIP ${fileName}`,
      metadataJson?.channel || "AJO_INWEB"
    );

    res.json({
      success: true,
      fileName,
      sourceSystem,
      environment,
      totalFiles: entries.length,
      fileNames: entries.map(e => e.name),
      metadata: metadataJson,
      governanceValidation: govCheck,
      assets
    });
  } catch (err) {
    res.status(400).json({ error: `Error procesando ZIP: ${err.message}` });
  }
});

// ─── META WHATSAPP GRAPH API v26.0 & PIPEDREAM WEBHOOK VALIDATOR ─────────────

app.post("/api/whatsapp/pipedream-validate", withPermission("canEdit"), async (req, res) => {
  try {
    const { webhookUrl, payload = {} } = req.body || {};
    if (!webhookUrl) return res.status(400).json({ error: "webhookUrl de Pipedream es requerida." });
    let parsedUrl;
    try { parsedUrl = new URL(webhookUrl); } catch { return res.status(400).json({ error: "URL inválida." }); }

    const envelope = {
      source: "BCP_AGENT_HUB_WHATSAPP_FLOW",
      environment: process.env.AEM_ENVIRONMENT || "DESA",
      actor: req.session.username,
      timestamp: new Date().toISOString(),
      payload
    };

    if (!externalCallsAllowed()) {
      return res.json({
        success: true,
        mode: INTEGRATION_MODES.SIMULATED,
        webhookUrl: parsedUrl.origin + parsedUrl.pathname,
        envelope,
        notice: "Modo local activo: payload validado y registrado sin llamada externa a Pipedream. Cambia a modo AUTO/CLOUD para enviarlo en vivo."
      });
    }

    const r = await fetch(parsedUrl.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(envelope)
    });
    const text = await r.text();
    res.json({
      success: r.ok,
      mode: INTEGRATION_MODES.REAL,
      httpStatus: r.status,
      webhookUrl: parsedUrl.origin + parsedUrl.pathname,
      responsePreview: text.slice(0, 600),
      envelope
    });
  } catch (err) {
    res.status(502).json({ success: false, error: `Error invocando Pipedream: ${err.message}` });
  }
});

app.post("/api/whatsapp/meta-create-template", withPermission("canEdit"), async (req, res) => {
  try {
    const {
      wabaId = "26836523909371492",
      bearerToken,
      name = "ajo_carrusel_poc_desa",
      category = "MARKETING",
      language = "es",
      templateType = "CAROUSEL",
      body = "",
      footer = "",
      slides = [],
      flowMode = "STATIC",
      flowJson = null,
      flowEndpointUrl = "",
      dispatchLive = false
    } = req.body || {};

    const components = [
      { type: "BODY", text: body }
    ];
    if (footer) components.push({ type: "FOOTER", text: footer });

    if (templateType === "CAROUSEL" && Array.isArray(slides) && slides.length > 0) {
      components.push({
        type: "CAROUSEL",
        cards: slides.map((s, idx) => ({
          components: [
            {
              type: "HEADER",
              format: "IMAGE",
              example: { header_handle: [s.metaHandle || s.imageUrl || `h:4:slide_${idx + 1}`] }
            },
            { type: "BODY", text: s.body || `Oferta BCP #${idx + 1}` },
            {
              type: "BUTTONS",
              buttons: [{ type: "URL", text: s.buttonText || "Solicitar", url: s.buttonUrl || "https://www.viabcp.com/" }]
            }
          ]
        }))
      });
    } else if (templateType === "FLOW") {
      components.push({
        type: "BUTTONS",
        buttons: [{
          type: "FLOW",
          text: "Abrir Flow BCP",
          flow_id: req.body.flowId || "bcp_flow_v73",
          flow_action: flowMode === "DYNAMIC" ? "data_exchange" : "navigate"
        }]
      });
    }

    const metaPayload = { name, category, language, components };
    const metaEndpoint = `https://graph.facebook.com/v26.0/${encodeURIComponent(wabaId)}/message_templates`;

    if (dispatchLive && externalCallsAllowed() && bearerToken && !bearerToken.includes("...")) {
      const r = await fetch(metaEndpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(metaPayload)
      });
      const metaRes = await r.json().catch(() => ({}));
      return res.status(r.ok ? 200 : r.status).json({
        success: r.ok,
        mode: INTEGRATION_MODES.REAL,
        endpoint: metaEndpoint,
        metaResponse: metaRes,
        metaPayload,
        flowMeta: flowMode === "DYNAMIC" ? { flowMode, flowEndpointUrl, flowJson } : { flowMode, flowJson }
      });
    }

    res.json({
      success: true,
      mode: INTEGRATION_MODES.SIMULATED,
      endpoint: metaEndpoint,
      metaPayload,
      flowMeta: templateType === "FLOW" ? { flowMode, flowEndpointUrl, screensCount: flowJson?.screens?.length || 0 } : null,
      notice: "Payload Meta Graph API v26.0 generado y validado. Marca 'Enviar en vivo a Meta' con token System User válido en modo AUTO/CLOUD para publicarlo."
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// ─── ADOBE FIREFLY & MICROSOFT COPILOT MCP ENDPOINTS ─────────────────────────

app.post("/api/ai/firefly/generate", withPermission("canEdit"), async (req, res) => {
  try {
    const { prompt, aspectRatio, numVariations } = req.body;
    if (!prompt) return res.status(400).json({ error: "El prompt es obligatorio." });
    const result = await executeFireflyGenerate(prompt, { aspectRatio, numVariations });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/ai/copilot/listen", withPermission("canEdit"), async (req, res) => {
  try {
    const { query, context } = req.body;
    if (!query) return res.status(400).json({ error: "La consulta para Copilot es requerida." });
    const result = await executeCopilotOrchestration(query, context);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── CHAT CON IA POR VISTA (Fase C2) ─────────────────────────────────────────

function sendChatError(res, err) {
  res.status(err.status || 500).json({ success: false, error: err.status ? err.message : "Error interno del chat." });
  if (!err.status) console.error("[AI Chat]", err.message);
}

app.get("/api/ai/chat/actions", requireAuth, (req, res) => {
  const view = String(req.query.view || "");
  if (!req.session.permissions.tabs.includes(view)) {
    return res.status(403).json({ success: false, error: `La vista '${view}' no está disponible para tu rol.` });
  }
  res.json({
    success: true,
    view,
    quickActions: describeQuickActions(view, req.session),
    textProvider: textProviderAvailable() ? "external" : "local",
    execution: describeExecutionPolicy()
  });
});

app.post("/api/ai/chat", requireAuth, async (req, res) => {
  try {
    res.json({ success: true, ...(await handleChatMessage(req.session, req.body || {})) });
  } catch (err) {
    sendChatError(res, err);
  }
});

// Ejecuta una tool MCP propuesta por el chat. Solo tras el clic del usuario.
app.post("/api/ai/chat/tool-confirm", requireAuth, async (req, res) => {
  try {
    res.json(await confirmTool(req.session, req.body?.proposalId));
  } catch (err) {
    sendChatError(res, err);
  }
});

// ─── CDP PROFILES & CUSTOMER DATA ENDPOINT ────────────────────────────────────

app.get("/api/cdp/profiles", withPermission("canSeeAllAssets"), (req, res) => {
  res.json({
    success: true,
    profiles: [
      {
        profileId: "bcp_cust_94821",
        nombre: "Carlos Ramos",
        segmento: "Banca Exclusiva",
        tarjeta: "Visa Signature 4821",
        monto_preaprobado: "S/ 35,000",
        tcea: "14.9%",
        score: "A1",
        canal_preferido: "AJO_INWEB"
      },
      {
        profileId: "bcp_cust_73104",
        nombre: "Mariana Silva",
        segmento: "Banca Personas",
        tarjeta: "Visa Débito 9012",
        monto_preaprobado: "S/ 12,000",
        tcea: "18.5%",
        score: "A2",
        canal_preferido: "WHATSAPP"
      },
      {
        profileId: "bcp_cust_51290",
        nombre: "Fernando Castro",
        segmento: "Banca Pyme",
        tarjeta: "Visa Negocios 3311",
        monto_preaprobado: "S/ 65,000",
        tcea: "12.5%",
        score: "A1",
        canal_preferido: "AJO_INWEB"
      },
      {
        profileId: "bcp_cust_20811",
        nombre: "Lucía Morales",
        segmento: "Joven BCP",
        tarjeta: "Tarjeta BCP Clásica 7720",
        monto_preaprobado: "S/ 5,000",
        tcea: "22.0%",
        score: "B1",
        canal_preferido: "WHATSAPP"
      }
    ]
  });
});

// ─── CONVERSIÓN & DESCARGA REAL DE VIDEO .MP4 ──────────────────────────────────

app.post("/api/media/convert-to-mp4", withPermission("canEdit"), async (req, res) => {
  try {
    const { videoDataUrl, filename = "BCP_Animacion" } = req.body;
    if (!videoDataUrl) return res.status(400).json({ error: "videoDataUrl es requerido." });

    // Extraer base64
    const matches = videoDataUrl.match(/^data:(video\/(webm|mp4));base64,(.+)$/);
    let buffer;
    if (matches && matches[3]) {
      buffer = Buffer.from(matches[3], "base64");
    } else {
      buffer = Buffer.from(videoDataUrl, "base64");
    }

    const cleanName = filename.replace(/[^a-zA-Z0-9_-]/g, "_");
    res.setHeader("Content-Disposition", `attachment; filename="${cleanName}_${Date.now()}.mp4"`);
    res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Content-Length", buffer.length);
    res.send(buffer);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── ASSET EDITOR DOMAIN ENDPOINTS (Fase 2) ──────────────────────────────────

app.get("/api/editor/presets", requireAuth, (req, res) => {
  res.json({
    supportedFormats: SUPPORTED_FORMATS,
    aspectRatios: BCP_ASPECT_RATIOS
  });
});

app.post("/api/editor/transform", withPermission("canEdit"), async (req, res) => {
  try {
    // El actor sale siempre de la sesión: un `actor` en el body se ignora.
    const result = await executeAssetTransform({ ...req.body, actor: req.session.username });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get("/api/editor/assets/:assetId/versions", requireAuth, async (req, res) => {
  try {
    const result = await listAssetVersions(req.params.assetId);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/editor/assets/:assetId", requireAuth, async (req, res) => {
  try {
    const result = await getAssetDetails(req.params.assetId);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post("/api/places/enrich", withPermission("canEdit"), async (req, res) => {
  const { locationQuery, eventType } = req.body;
  const result = await getGeographicContext(locationQuery, eventType);
  res.json(result);
});

app.get("/api/places/seasonality", requireAuth, (req, res) => {
  const { region, season, useCase } = req.query;
  const result = getRegionalSeasonalityProposal(region, season, useCase);
  res.json(result);
});

app.post("/api/places/seasonality", requireAuth, (req, res) => {
  const { region, season, useCase } = req.body;
  const result = getRegionalSeasonalityProposal(region, season, useCase);
  res.json(result);
});

app.post("/api/generate-brief", withPermission("canEdit"), async (req, res) => {
  const { prompt, systemInstruction } = req.body;
  if (!prompt) return res.status(400).json({ error: "prompt is required." });
  const result = await executePromptWithFallback(prompt, systemInstruction);
  res.json(result);
});

// ─── PUBLIC REST API (con API Key) ───────────────────────────────────────────

async function requireApiKey(req, res, next) {
  const apiKey = req.headers["x-api-key"] || req.query.apiKey;
  if (!apiKey) return res.status(401).json({ error: "API Key requerida. Use header X-API-Key." });
  const keyDoc = await verifyApiKey(apiKey).catch(() => null);
  if (!keyDoc) return res.status(403).json({ error: "API Key inválida o inactiva." });
  req.apiKeyDoc = keyDoc;
  next();
}

app.get("/api/public/assets", requireApiKey, async (req, res) => {
  try {
    const db = await getDb();
    const filter = { status: { $in: ["APPROVED", "PUBLISHED"] } };
    if (req.query.initiativeId) filter.initiativeId = req.query.initiativeId;
    const assets = await db.collection("asset_catalog").find(filter).toArray();
    res.json({ count: assets.length, assets });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/api/public/assets/:assetId/status", requireApiKey, async (req, res) => {
  try {
    const db = await getDb();
    const asset = await db.collection("asset_catalog").findOne({ assetId: req.params.assetId });
    if (!asset) return res.status(404).json({ error: "Asset no encontrado." });
    res.json({ assetId: asset.assetId, status: asset.status, title: asset.title, deliveryUrl: asset.deliveryUrl });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── SAVED FLOWS (Fase 4 — Flow Studio Interactivo) ─────────────────────────

/**
 * GET /api/flow-studio/saved-flows
 * Lista todos los flujos guardados en MongoDB (colección saved_flows)
 * Requiere auth. Ordenados por fecha desc.
 */
app.get("/api/flow-studio/saved-flows", requireAuth, async (req, res) => {
  try {
    const db = await getDb();
    const filter = {};
    if (req.query.templateKey) filter.templateKey = req.query.templateKey;
    const flows = await db.collection("saved_flows")
      .find(filter)
      .sort({ updatedAt: -1 })
      .limit(50)
      .toArray();
    res.json({ count: flows.length, flows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/flow-studio/saved-flows
 * Crea o actualiza un flujo guardado.
 * Body: { flowId?, templateKey, title, nodeEdits, approvalStatus, tags }
 * nodeEdits: { nodeId: { title, subtitle, summary, inputs, outputs, rules, imageUrl, approvalStatus } }
 */
app.post("/api/flow-studio/saved-flows", withPermission("canEdit"), async (req, res) => {
  try {
    const db = await getDb();
    const {
      flowId,
      templateKey = "AEM_DYNAMIC_MEDIA_E2E",
      title,
      nodeEdits = {},
      approvalStatus = "DRAFT",
      tags = []
    } = req.body;

    if (!title) return res.status(400).json({ error: "title es requerido." });

    const now = new Date();
    const doc = {
      templateKey,
      title,
      nodeEdits,
      approvalStatus,
      tags,
      updatedAt: now,
      updatedBy: req.session.username
    };

    let result;
    if (flowId) {
      // Update existing
      result = await db.collection("saved_flows").findOneAndUpdate(
        { flowId },
        { $set: doc },
        { returnDocument: "after", upsert: false }
      );
      if (!result) return res.status(404).json({ error: "Flujo no encontrado." });
    } else {
      // Create new
      const newFlowId = `flow_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      doc.flowId = newFlowId;
      doc.createdAt = now;
      doc.createdBy = req.session.username;
      await db.collection("saved_flows").insertOne(doc);
      result = doc;
    }

    // Audit log
    await db.collection("audit_log").insertOne({
      action: flowId ? "FLOW_UPDATE" : "FLOW_CREATE",
      flowId: result.flowId || flowId,
      actor: req.session.username,
      templateKey,
      timestamp: now
    }).catch(() => {});

    res.json({ success: true, flow: result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * PUT /api/flow-studio/saved-flows/:flowId
 * Actualiza campos específicos de un flujo guardado (patch parcial).
 */
app.put("/api/flow-studio/saved-flows/:flowId", withPermission("canEdit"), async (req, res) => {
  try {
    const db = await getDb();
    const { flowId } = req.params;
    const allowed = ["title", "nodeEdits", "approvalStatus", "tags"];
    const update = {};
    allowed.forEach(k => { if (req.body[k] !== undefined) update[k] = req.body[k]; });
    update.updatedAt = new Date();
    update.updatedBy = req.session.username;

    const result = await db.collection("saved_flows").findOneAndUpdate(
      { flowId },
      { $set: update },
      { returnDocument: "after" }
    );
    if (!result) return res.status(404).json({ error: "Flujo no encontrado." });

    await db.collection("audit_log").insertOne({
      action: "FLOW_PATCH",
      flowId,
      fields: Object.keys(update),
      actor: req.session.username,
      timestamp: new Date()
    }).catch(() => {});

    res.json({ success: true, flow: result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * DELETE /api/flow-studio/saved-flows/:flowId
 * Elimina (soft-delete: marca como ARCHIVED) un flujo guardado.
 * Solo ADMIN puede eliminar.
 */
app.delete("/api/flow-studio/saved-flows/:flowId",
  requireAuth, requirePermission("canManageRoles"), async (req, res) => {
  try {
    const db = await getDb();
    const { flowId } = req.params;
    const result = await db.collection("saved_flows").findOneAndUpdate(
      { flowId },
      { $set: { approvalStatus: "ARCHIVED", updatedAt: new Date(), updatedBy: req.session.username } },
      { returnDocument: "after" }
    );
    if (!result) return res.status(404).json({ error: "Flujo no encontrado." });
    res.json({ success: true, message: "Flujo archivado.", flow: result });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/flow-studio/saved-flows/:flowId/export
 * Genera el HTML completo del flujo con los nodeEdits y approvalStatus embebidos.
 * Devuelve el HTML como text/html descargable.
 */
app.post("/api/flow-studio/saved-flows/:flowId/export", withPermission("canEdit"), async (req, res) => {
  try {
    const db = await getDb();
    const { flowId } = req.params;
    const savedFlow = await db.collection("saved_flows").findOne({ flowId });
    if (!savedFlow) return res.status(404).json({ error: "Flujo no encontrado." });

    const templateData = FLOW_TEMPLATES[savedFlow.templateKey];
    if (!templateData) return res.status(400).json({ error: "Plantilla no encontrada." });

    // Merge nodeEdits into the model's details
    const model = JSON.parse(JSON.stringify(templateData.model)); // deep clone
    const edits = savedFlow.nodeEdits || {};
    Object.entries(edits).forEach(([nodeId, edits]) => {
      if (!model.details) model.details = {};
      if (!model.details[nodeId]) model.details[nodeId] = {};
      Object.assign(model.details[nodeId], edits);
    });

    // Stamp approval status in title
    const statusBadge = savedFlow.approvalStatus !== "DRAFT"
      ? ` [${savedFlow.approvalStatus}]` : "";

    const html = await renderFlowToHtml(model, {
      title: savedFlow.title + statusBadge,
      badge: "BCP FLOW EXPORT",
      brandTitle: savedFlow.title,
      brandSub: `Exportado por ${savedFlow.updatedBy} | ${new Date(savedFlow.updatedAt).toLocaleString("es-PE")} | Estado: ${savedFlow.approvalStatus}`
    });

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="flow_${flowId}.html"`);
    res.send(html);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── SPA ROOT ────────────────────────────────────────────────────────────────

app.get("/", (req, res) => {
  res.sendFile(path.resolve(__dirname, "public/index.html"));
});

export { app };

// Solo escucha si se ejecuta directo (`npm start`); los tests importan `app`.
const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) app.listen(PORT, () => {
  console.log(`================================================================`);
  console.log(`🚀 MARTECH ENGINEER DYNAMIC MEDIA AJO - AGENT HUB v2.0 RUNNING`);
  console.log(`📡 Dashboard URL:    http://localhost:${PORT}`);
  console.log(`🔐 Auth API:         http://localhost:${PORT}/api/auth/login`);
  console.log(`🛡️  Governance API:   http://localhost:${PORT}/api/governance/validate`);
  console.log(`📦 Catalog API:      http://localhost:${PORT}/api/catalog`);
  console.log(`🔔 Notifications:    http://localhost:${PORT}/api/notifications/pending`);
  console.log(`🌍 Public REST API:  http://localhost:${PORT}/api/public/assets`);
  console.log(`⚡ Flow Studio:      http://localhost:${PORT}/flow_studio/index.html`);
  console.log(`================================================================`);
  console.log(`👤 Usuarios por defecto (primera ejecución):`);
  console.log(`   admin / Admin2026! → ADMIN`);
  console.log(`   martech_dam / Martech2026! → MARTECH_DAM`);
  console.log(`   martech_tpl / Martech2026! → MARTECH_TEMPLATE`);
  console.log(`   designer1 / Design2026! → VCD`);
  console.log(`   viewer1 / View2026! → VIEWER`);
  console.log(`================================================================`);
});
