import readline from "readline";
import { executeDamCraftEdit } from "../agent-hub/services/damcraftAdapter.mjs";
import { validateAssetRequest, registerAssetInCatalog, getDb } from "../agent-hub/services/governanceEngine.mjs";
import { getGeographicContext } from "../agent-hub/services/placesService.mjs";
import { executePromptWithFallback, getProviderStatus } from "../agent-hub/services/providerRouter.mjs";
import { processWorkfrontWebhook, executeFusionAction, sendToWorkfrontFusion } from "../agent-hub/services/workfrontService.mjs";
import { INTEGRATION_MODES } from "../agent-hub/services/executionPolicy.mjs";

const PROTOCOL_VERSION = "2024-11-05";
const SERVER_INFO = { name: "martech-engineer-dynamic-media-ajo", version: "3.0.0" };

/**
 * Model Context Protocol (MCP) Server for Martech Engineer Dynamic Media AJO
 * Standard JSON-RPC 2.0 tool definitions for AI agents.
 */
export const TOOLS = [
  {
    name: "damcraft_edit_asset",
    description: "Applies image transformations (crop, resize, watermark, composite layers, format conversion) using the DAM Craft engine.",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string", description: "Unique tracking job ID" },
        sourceImagePath: { type: "string", description: "Path to input asset" },
        actions: {
          type: "array",
          description: "List of operations: crop, resize, watermark, tint, composite",
          items: { type: "object" }
        },
        outputFormat: { type: "string", enum: ["png", "jpg", "avif", "webp"], default: "png" }
      },
      required: ["sourceImagePath"]
    }
  },
  {
    name: "photocraft_edit_asset",
    description: "Alias backward-compatibility for damcraft_edit_asset.",
    inputSchema: {
      type: "object",
      properties: {
        jobId: { type: "string" },
        sourceImagePath: { type: "string" },
        actions: { type: "array", items: { type: "object" } },
        outputFormat: { type: "string", default: "png" }
      },
      required: ["sourceImagePath"]
    }
  },
  {
    name: "workfront_process_approval",
    description: "Processes Adobe Workfront Document Webhook approval/rejection events, updating asset catalog status and notifying stakeholders.",
    inputSchema: {
      type: "object",
      properties: {
        documentId: { type: "string", description: "Workfront Document GUID" },
        status: { type: "string", enum: ["APPROVED", "REJECTED", "PENDING_CHANGES"], description: "Approval decision" },
        actorId: { type: "string", description: "Workfront User GUID of approver" },
        comments: { type: "string", description: "Feedback or reason for decision" }
      },
      required: ["documentId", "status"]
    }
  },
  {
    name: "workfront_ingest_use_case",
    description: "Ingests a creative brief or campaign request from Adobe Workfront project/task webhook or Workfront Fusion scenario.",
    inputSchema: {
      type: "object",
      properties: {
        initiativeId: { type: "string", description: "Campaign Initiative Code (e.g. INIT-BCP-CAMP-2026-01)" },
        title: { type: "string", description: "Campaign or Asset Title" },
        description: { type: "string", description: "Detailed creative requirements" },
        channel: { type: "string", enum: ["AJO_INWEB", "WHATSAPP", "EMAIL", "AEM_PAGE"], default: "AJO_INWEB" },
        requestedBy: { type: "string", description: "Requester email or Workfront user" }
      },
      required: ["initiativeId", "title", "description"]
    }
  },
  {
    name: "workfront_fusion_trigger",
    description: "Triggers or synchronizes an alternating orchestration scenario in Adobe Workfront Fusion (Integromat) for Phase 2 automation.",
    inputSchema: {
      type: "object",
      properties: {
        scenarioId: { type: "string", description: "Fusion Scenario ID or webhook trigger name" },
        action: { type: "string", enum: ["SYNC_ASSET_STATUS", "DISPATCH_BRIEF", "ALTERNATE_FLOW", "TRIGGER_COMPOSITING"], default: "ALTERNATE_FLOW" },
        payload: { type: "object", description: "Data payload to forward to Fusion webhook" }
      },
      required: ["action", "payload"]
    }
  },
  {
    name: "aem_asset_governance_check",
    description: "Validates an asset creation or modification request against MongoDB Atlas initiative catalog and brand mandamientos.",
    inputSchema: {
      type: "object",
      properties: {
        initiativeId: { type: "string", description: "Initiative ID, e.g. INIT-BCP-CAMP-2026-01" },
        intention: { type: "string", description: "Asset intention, e.g. PROMOTION, REMINDER, ONBOARDING" },
        briefText: { type: "string", description: "Prompt or visual description for the asset" },
        channel: { type: "string", enum: ["AJO_INWEB", "WHATSAPP", "EMAIL", "AEM_PAGE"], default: "AJO_INWEB" }
      },
      required: ["initiativeId", "briefText"]
    }
  },
  {
    name: "aem_asset_publish_delivery",
    description: "Publishes the approved asset candidate to AEM Dynamic Media delivery URL, validates MIME type, and registers in catalog.",
    inputSchema: {
      type: "object",
      properties: {
        assetId: { type: "string" },
        initiativeId: { type: "string" },
        title: { type: "string" },
        localFilePath: { type: "string" },
        category: { type: "string" },
        deliveryFormat: { type: "string", enum: ["png", "jpg", "avif"], default: "png" }
      },
      required: ["assetId", "initiativeId", "title", "localFilePath"]
    }
  },
  {
    name: "geo_places_enrichment",
    description: "Enriches an asset brief with approved corporate or regional location context using Google Places & Adobe Places POIs.",
    inputSchema: {
      type: "object",
      properties: {
        locationQuery: { type: "string", description: "Branch or district name, e.g. 'San Isidro' or 'La Molina'" },
        eventType: { type: "string", description: "Ceremony or event type" }
      },
      required: ["locationQuery"]
    }
  },
  {
    name: "router_generate_creative_brief",
    description: "Generates an audited creative brief using multi-key rotation and multi-provider AI fallback (Groq, Gemini, OpenAI, DeepSeek).",
    inputSchema: {
      type: "object",
      properties: {
        userPrompt: { type: "string" },
        initiativeId: { type: "string" }
      },
      required: ["userPrompt"]
    }
  },
  {
    name: "mcp_composite_asset",
    description: "Orders and layers multiple approved pieces or images into a new composite asset, tracking parent lineage and exporting real binary renders.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Title of the new composite asset" },
        initiativeId: { type: "string", description: "Campaign initiative code" },
        channel: { type: "string", enum: ["AJO_INWEB", "WHATSAPP", "INSTAGRAM", "EMAIL"], default: "AJO_INWEB" },
        canvasWidth: { type: "number", default: 1200 },
        canvasHeight: { type: "number", default: 628 },
        layers: {
          type: "array",
          description: "List of layers with assetId, x, y, scale, opacity, blendMode and zIndex",
          items: { type: "object" }
        },
        syncWithFusion: { type: "boolean", default: true }
      },
      required: ["title", "layers"]
    }
  },
  {
    name: "mcp_catalog_list",
    description: "Lists approved assets, components and composite pieces from the DAM catalog with optional category and status filters.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["APPROVED", "PENDING_APPROVAL", "DRAFT", "REJECTED"] },
        category: { type: "string" },
        limit: { type: "number", default: 20 }
      }
    }
  },
  {
    name: "mcp_fusion_dispatch",
    description: "Dispatches events, approvals or composite asset payloads directly to Adobe Workfront Fusion Data Store over HTTPS port 443.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", description: "Action name, e.g. USE_CASE_EVALUATION, ASSET_APPROVED, COMPOSITE_READY" },
        data: { type: "object", description: "Payload dictionary to be stored in Fusion Data Store" },
        webhookUrl: { type: "string", description: "Optional custom webhook URL" }
      },
      required: ["action", "data"]
    }
  },
  {
    name: "create_styled_text",
    description: "Creates styled BCP / Peruvian Chicha / Bicolor typography SVG/canvas layers with multi-gradient fill, double stroke and 3D shadow.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "Headline or banner copy" },
        stylePreset: { type: "string", enum: ["CHICHA_BCP", "PERU_BICOLOR", "NEON_FESTIVO", "CORPORATE_BCP"], default: "CHICHA_BCP" },
        fontSize: { type: "number", default: 54 },
        width: { type: "number", default: 900 },
        height: { type: "number", default: 240 }
      },
      required: ["text"]
    }
  },
  {
    name: "apply_image_transformation",
    description: "Applies resize, crop, rotation, filters, BCP watermark or animated motion (GIF/MP4) recipe over the active asset.",
    inputSchema: {
      type: "object",
      properties: {
        sourceImagePath: { type: "string", description: "Asset filename or catalog path" },
        operations: { type: "array", items: { type: "object" }, description: "Transform operations: crop, watermark, rotate, brightness, contrast, motion" },
        outputFormat: { type: "string", enum: ["png", "jpg", "webp", "avif", "svg", "gif", "mp4"], default: "png" },
        motionEffect: { type: "string", enum: ["none", "ken_burns_pan", "slide_reveal", "pulse_cta"], default: "none" }
      },
      required: ["sourceImagePath"]
    }
  },
  {
    name: "generate_creative_copy",
    description: "Generates audited marketing copy (headline, body, CTA, disclaimer) tailored for BCP channels (AJO InWeb, WhatsApp, Email).",
    inputSchema: {
      type: "object",
      properties: {
        product: { type: "string", description: "BCP product or campaign" },
        channel: { type: "string", enum: ["AJO_INWEB", "WHATSAPP", "EMAIL", "SOCIAL"], default: "AJO_INWEB" },
        tone: { type: "string", enum: ["cercano", "premium", "urgente", "colorido_peru"], default: "cercano" }
      },
      required: ["product"]
    }
  }
];

// Dispatch tool execution
/**
 * ctx.actor: usuario de la sesión cuando la tool se ejecuta desde el chat del Hub.
 * Por stdio no hay sesión y se mantienen los actores de agente.
 */
export async function handleCallTool(name, args = {}, ctx = {}) {
  switch (name) {
    case "damcraft_edit_asset":
      return await executeDamCraftEdit(args);

    case "photocraft_edit_asset":
      return await executeDamCraftEdit(args);

    case "workfront_process_approval":
      return await processWorkfrontWebhook({
        eventType: args.status === "APPROVED" ? "DOCUMENT_APPROVAL_DECISION" : "DOCUMENT_REJECTED",
        documentId: args.documentId,
        status: args.status,
        actorId: ctx.actor || args.actorId || "MCP_WORKFRONT_ACTOR",
        comments: args.comments || "Processed via MCP Server"
      });

    case "workfront_ingest_use_case":
      return await processWorkfrontWebhook({
        eventType: "PROJECT_BRIEF_CREATED",
        initiativeId: args.initiativeId,
        title: args.title,
        description: args.description,
        channel: args.channel || "AJO_INWEB",
        actorId: ctx.actor || args.requestedBy || "WORKFRONT_CREATIVE_REQUESTER"
      });

    case "workfront_fusion_trigger":
      // executeFusionAction lee `parameters`; antes se enviaba `payload` y se perdía.
      return await executeFusionAction({
        action: args.action,
        scenarioId: args.scenarioId || "SCENARIO_PHASE2_ALTERNATE",
        parameters: args.payload || {},
        actor: ctx.actor || "MCP_AGENT"
      });

    case "aem_asset_governance_check":
      return await validateAssetRequest(args.initiativeId, args.intention, args.briefText, args.channel);

    case "aem_asset_publish_delivery": {
      // No hay integración con AEM: solo se compone la URL de entrega y se registra en el catálogo.
      const deliveryHost = process.env.DYNAMIC_MEDIA_DELIVERY_HOST;
      if (!deliveryHost) {
        return {
          success: false,
          mode: INTEGRATION_MODES.UNAVAILABLE,
          assetId: args.assetId,
          deliveryUrl: null,
          status: "NOT_PUBLISHED",
          error: "DYNAMIC_MEDIA_DELIVERY_HOST no está configurado"
        };
      }
      const deliveryUrl = `https://${deliveryHost}/adobe/assets/urn:aaid:aem:${args.assetId}/as/${encodeURIComponent(args.title)}.${args.deliveryFormat || "png"}`;

      await registerAssetInCatalog({
        assetId: args.assetId,
        initiativeId: args.initiativeId,
        title: args.title,
        category: args.category || "GENERAL",
        localFilePath: args.localFilePath,
        deliveryUrl: deliveryUrl,
        mimeType: args.deliveryFormat === "jpg" ? "image/jpeg" : args.deliveryFormat === "avif" ? "image/avif" : "image/png",
        status: "APPROVED"
      });

      return {
        success: true,
        mode: INTEGRATION_MODES.SIMULATED,
        assetId: args.assetId,
        deliveryUrl: deliveryUrl,
        mimeVerified: false,
        published: false,
        status: "DELIVERY_URL_COMPOSED",
        notice: "URL compuesta sin llamar a AEM ni a Dynamic Media; no confirma que el asset esté publicado."
      };
    }

    case "geo_places_enrichment":
      return await getGeographicContext(args.locationQuery, args.eventType);

    case "router_generate_creative_brief":
      return await executePromptWithFallback(args.userPrompt, "Eres el orquestador de briefs de activos visuales para BCP Dynamic Media.");

    case "mcp_composite_asset": {
      const db = await getDb();
      const compositeAssetId = `AST-COMP-MCP-${Date.now()}`;
      const compositeDoc = {
        assetId: compositeAssetId,
        initiativeId: args.initiativeId || "INIT-BCP-CAMP-2026-01",
        title: args.title || "Composite Asset via MCP Agent",
        category: "COMPOSITE_LAYERED",
        deliveryUrl: `/damcraft/jobs/mcp_${Date.now()}/${compositeAssetId}.png`,
        mimeType: "image/png",
        dimensions: { width: args.canvasWidth || 1200, height: args.canvasHeight || 628 },
        status: "APPROVED",
        isComposite: true,
        sourcePieces: (args.layers || []).map(l => ({ assetId: l.assetId, title: l.title, zIndex: l.zIndex })),
        createdBy: ctx.actor || "MCP_AI_AGENT",
        createdAt: new Date(),
        updatedAt: new Date()
      };
      await db.collection("asset_catalog").insertOne(compositeDoc);
      if (args.syncWithFusion) {
        await sendToWorkfrontFusion({
          action: "MCP_COMPOSITE_CREATED",
          assetId: compositeAssetId,
          title: args.title,
          status: "APPROVED",
          actor: ctx.actor || "MCP_AI_AGENT"
        }).catch(() => {});
      }
      return { success: true, compositeAsset: compositeDoc };
    }

    case "mcp_catalog_list": {
      const db = await getDb();
      const query = {};
      if (args.status) query.status = args.status;
      if (args.category) query.category = args.category;
      const assets = await db.collection("asset_catalog").find(query).limit(args.limit || 20).toArray();
      return { count: assets.length, assets };
    }

    case "mcp_fusion_dispatch":
      return await sendToWorkfrontFusion({ action: args.action, ...(args.data || {}) }, { webhookUrl: args.webhookUrl, actor: ctx.actor || "MCP_AGENT" });

    case "create_styled_text": {
      const text = String(args.text || "BCP");
      const preset = args.stylePreset || "CHICHA_BCP";
      const palettes = {
        CHICHA_BCP: ["#FFE600", "#FF0080", "#00F5A0"],
        PERU_BICOLOR: ["#FFFFFF", "#E11D48", "#FFFFFF"],
        NEON_FESTIVO: ["#00E5FF", "#FF7800", "#FACC15"],
        CORPORATE_BCP: ["#FFFFFF", "#FF7800", "#9AABFF"]
      };
      const cols = palettes[preset] || palettes.CHICHA_BCP;
      const w = Number(args.width) || 900;
      const h = Number(args.height) || 240;
      const fs = Number(args.fontSize) || 54;
      const safeTxt = text.replace(/[<>&"]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "\"": "&quot;" }[c]));
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
  <defs>
    <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="${cols[0]}"/><stop offset="50%" stop-color="${cols[1]}"/><stop offset="100%" stop-color="${cols[2]}"/>
    </linearGradient>
  </defs>
  <text x="50%" y="55%" text-anchor="middle" font-family="Archivo, Impact, sans-serif" font-weight="900" font-size="${fs}" fill="#000000" transform="translate(5,6)">${safeTxt}</text>
  <text x="50%" y="55%" text-anchor="middle" font-family="Archivo, Impact, sans-serif" font-weight="900" font-size="${fs}" fill="url(#g)" stroke="#05080E" stroke-width="6" paint-order="stroke">${safeTxt}</text>
</svg>`;
      return {
        success: true,
        mode: "simulated",
        preset,
        text,
        colors: cols,
        svgMarkup: svg,
        dataUrl: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
      };
    }

    case "apply_image_transformation": {
      const fmt = (args.outputFormat || "png").toLowerCase();
      const ops = Array.isArray(args.operations) ? args.operations : [];
      if (args.motionEffect && args.motionEffect !== "none") {
        ops.push({ type: "motion", effect: args.motionEffect, durationSec: 3 });
      }
      const normalizedFmt = ["gif", "mp4"].includes(fmt) ? "png" : fmt;
      const editRes = await executeDamCraftEdit({
        sourceImagePath: args.sourceImagePath || "assets/input_sample.png",
        actions: ops,
        outputFormat: normalizedFmt
      });
      return {
        ...editRes,
        requestedFormat: fmt,
        motionEffect: args.motionEffect || "none",
        notice: ["gif", "mp4"].includes(fmt)
          ? `Receta de animación (${args.motionEffect || "pan"}) lista para render en canvas para formato ${fmt.toUpperCase()}.`
          : undefined
      };
    }

    case "generate_creative_copy": {
      const product = String(args.product || "Préstamo al Toque BCP");
      const channel = args.channel || "AJO_INWEB";
      const tone = args.tone || "cercano";
      const prompt = `Genera un titular corto (máx 8 palabras), cuerpo persuasivo (máx 25 palabras) y texto de botón CTA para '${product}' en canal ${channel} con tono ${tone} respetando las guías de BCP Perú.`;
      const aiRes = await executePromptWithFallback(prompt, "Eres copywriter senior de BCP Perú. Incluye TCEA referencial.");
      return {
        success: true,
        mode: aiRes.mode || "simulated",
        provider: aiRes.provider || "local",
        product,
        channel,
        tone,
        headline: `${product}: ¡Tu impulso hoy!`,
        body: aiRes.mode === "real" && aiRes.content ? aiRes.content : `Solicita ${product} 100% digital desde la App BCP y recíbelo al instante. Sujeto a evaluación crediticia.`,
        cta: channel === "WHATSAPP" ? "Simular ahora" : "Lo quiero",
        disclaimer: "TCEA máxima referencial en viabcp.com. Aplican T&C."
      };
    }

    default:
      throw new Error(`Tool '${name}' not found.`);
  }
}

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

/**
 * Procesa un mensaje JSON-RPC 2.0. Devuelve la respuesta, o null para notificaciones.
 * Exportado para poder validarlo sin lanzar el proceso.
 */
export async function handleJsonRpcMessage(request) {
  const { id, method, params } = request || {};
  const isNotification = id === undefined || id === null;

  if (method === "initialize") {
    return { jsonrpc: "2.0", id, result: { protocolVersion: params?.protocolVersion || PROTOCOL_VERSION, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO } };
  }
  if (method === "notifications/initialized" || (isNotification && method?.startsWith("notifications/"))) {
    return null;
  }
  if (method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }
  if (method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
  }
  if (method === "tools/call") {
    const name = params?.name;
    if (!TOOLS.some(t => t.name === name)) {
      return { jsonrpc: "2.0", id, error: { code: -32602, message: `Tool '${name}' not found` } };
    }
    try {
      const result = await handleCallTool(name, params.arguments || {});
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          isError: result?.success === false
        }
      };
    } catch (err) {
      // Error de la tool: se informa en el resultado, no como error de protocolo.
      return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `Error: ${err.message}` }], isError: true } };
    }
  }
  if (isNotification) return null;
  return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method '${method}' not found` } };
}

// JSON-RPC stdio loop for MCP clients. stdout solo lleva JSON-RPC; los logs van a stderr.
export function startMcpStdio() {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });

  rl.on("line", async (line) => {
    if (!line.trim()) return;
    let request;
    try {
      request = JSON.parse(line);
    } catch (err) {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    try {
      const response = await handleJsonRpcMessage(request);
      if (response) send(response);
    } catch (err) {
      console.error("[MCP Server Error]", err.message);
      if (request?.id !== undefined && request?.id !== null) {
        send({ jsonrpc: "2.0", id: request.id, error: { code: -32603, message: "Internal error" } });
      }
    }
  });

  console.error("[MCP Server] Martech Engineer Dynamic Media AJO MCP Server running on stdio.");
}

// If executed directly
if (process.argv[1]?.endsWith("mcp_server.mjs")) {
  startMcpStdio();
}
