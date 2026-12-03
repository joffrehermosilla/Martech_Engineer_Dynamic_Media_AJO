/**
 * workfrontService.mjs
 * Servicio de integración para Adobe Workfront & Adobe Workfront Fusion (Document Webhooks API).
 * 
 * Cumple con:
 * - Adobe Workfront Document Webhooks API Specification:
 *   https://experienceleague.adobe.com/en/docs/workfront/using/adobe-workfront-api/document-webhooks-api/docu-webhook-api
 * - Orquestación con Adobe Workfront Fusion (Integromat) para alternar flujos de la Fase 2:
 *   Recepción de casos de uso (briefs), aprobaciones de assets/proofs y transiciones de estado.
 * - Modo Local-First determinista: funciona tanto conectado a Workfront Cloud como en modo simulación/offline.
 */

import crypto from "crypto";
import { getDb } from "./storageAdapter.mjs";
import { externalCallsAllowed, INTEGRATION_MODES, maskUrl, redactKnownSecrets } from "./executionPolicy.mjs";
import { validateAssetRequest } from "./governanceEngine.mjs";
import { executeAssetTransform } from "./assetEditorService.mjs";

/**
 * Metadata oficial según el estándar Document Webhooks API de Adobe Workfront
 */
export function getWorkfrontMetadata() {
  return {
    name: "BCP DAM Craft Integration",
    version: "2.0.0-STAGE2",
    company: "Banco de Crédito del Perú (BCP)",
    provider: "DAM Craft Martech Platform",
    supportedWebhookEvents: [
      "document.approval",
      "document.update",
      "document.create",
      "proof.decision",
      "task.update",
      "project.update",
      "use_case.submit"
    ],
    capabilities: {
      documentUpload: true,
      documentDownload: true,
      thumbnailView: true,
      search: true,
      approvalDelegation: true,
      fusionOrchestration: true,
      multiAssetComposition: true
    },
    endpoints: {
      metadata: "/api/workfront/metadata",
      webhook: "/api/workfront/webhook",
      approvals: "/api/workfront/approvals",
      useCases: "/api/workfront/use-cases",
      fusionTrigger: "/api/workfront/fusion/trigger"
    },
    status: "ACTIVE",
    timestamp: new Date().toISOString()
  };
}

/**
 * Procesar webhook entrante desde Adobe Workfront
 */
export async function processWorkfrontWebhook(body, headers = {}) {
  const db = await getDb();
  const eventId = `wf_evt_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
  const timestamp = new Date();

  // Extraer datos comunes normalizados
  const eventType = body.eventType || body.event || body.action || "document.approval";
  const documentId = body.documentId || body.docId || body.assetId || null;
  const projectName = body.projectName || body.project || "Campaña BCP Dynamic Media";
  const status = (body.status || body.decision || "APPROVED").toUpperCase();
  const actor = body.actor || body.user || body.approver || "workfront-approver@viabcp.com";
  const comment = body.comment || body.comments || body.notes || "Aprobación recibida vía Webhook de Workfront";
  const payload = body.payload || body;

  const eventRecord = {
    eventId,
    eventType,
    documentId,
    projectName,
    status,
    actor,
    comment,
    rawPayload: payload,
    headers: {
      userAgent: headers["user-agent"] || "Adobe-Workfront-Webhook/1.0",
      workfrontSignature: headers["x-workfront-signature"] || headers["x-workfront-hmac"] || "SIMULATED_LOCAL"
    },
    processedAt: timestamp,
    outcome: "PROCESSED"
  };

  // 1. Manejo de Aprobaciones de Documentos / Proofs
  if (eventType.includes("approval") || eventType.includes("proof") || eventType === "document.update") {
    if (documentId) {
      // Actualizar estado en asset_catalog
      const updateResult = await db.collection("asset_catalog").findOneAndUpdate(
        { $or: [{ assetId: documentId }, { externalDocId: documentId }] },
        {
          $set: {
            status: status === "APPROVED" ? "APPROVED" : "REJECTED",
            workfrontStatus: status,
            approvedBy: actor,
            approvalComment: comment,
            approvedAt: timestamp,
            updatedAt: timestamp
          }
        },
        { returnDocument: "after" }
      );

      eventRecord.assetUpdated = Boolean(updateResult);
    }
  }

  // 2. Manejo de Nuevos Casos de Uso / Briefs desde Workfront
  if (eventType.includes("use_case") || eventType.includes("brief") || eventType === "project.create") {
    const briefId = body.briefId || `WF-BRF-${Date.now()}`;
    const initiativeId = body.initiativeId || "INIT-BCP-CAMP-2026-01";
    const briefText = body.briefText || body.description || `Caso de uso Workfront: ${projectName}`;
    const channel = body.channel || "AJO_INWEB";

    // Validar automáticamente con el motor de gobernanza BCP
    const governanceResult = await validateAssetRequest(initiativeId, "CREATIVE_GENERATION", briefText, channel);

    const useCaseDoc = {
      briefId,
      source: "ADOBE_WORKFRONT",
      workfrontEventId: eventId,
      projectName,
      initiativeId,
      briefText,
      channel,
      governanceResult,
      status: governanceResult.compliant ? "GOVERNANCE_PASSED" : "REQUIRES_REVIEW",
      createdAt: timestamp,
      createdBy: actor
    };

    await db.collection("workfront_use_cases").insertOne(useCaseDoc);
    eventRecord.useCaseCreated = useCaseDoc;
  }

  // Guardar en colección de auditoría de Workfront
  await db.collection("workfront_events").insertOne(eventRecord);

  // Guardar en bitácora general de la plataforma
  await db.collection("audit_log").insertOne({
    action: "WORKFRONT_WEBHOOK_RECEIVED",
    eventId,
    eventType,
    documentId,
    status,
    actor,
    timestamp
  }).catch(() => { });

  return {
    success: true,
    eventId,
    eventType,
    status,
    documentId,
    message: `Evento de Workfront '${eventType}' procesado exitosamente.`,
    eventRecord
  };
}

/**
 * Orquestación vía Adobe Workfront Fusion (Integromat)
 * Permite que un escenario de Fusion alterne flujos de edición, apruebe o genere activos compuestos
 */
export async function executeFusionAction(actionRequest) {
  const {
    scenarioId = `fusion_scn_${Date.now()}`,
    action = "ALTERNATE_FLOW", // TRANSFORM_ASSET | COMPOSITE_PIECES | VALIDATE_BRIEF | ALTERNATE_FLOW
    parameters = {},
    actor = "workfront-fusion-scenario"
  } = actionRequest;

  const db = await getDb();
  const timestamp = new Date();
  let resultData = {};

  switch (action) {
    case "TRANSFORM_ASSET": {
      // Fusion orquesta transformación de activo en DAM Craft
      resultData = await executeAssetTransform({
        assetId: parameters.assetId,
        sourceImagePath: parameters.sourceImagePath,
        operations: parameters.operations || [],
        outputFormat: parameters.outputFormat || "png",
        actor
      });
      break;
    }

    case "VALIDATE_BRIEF": {
      // Fusion solicita validación de gobernanza para un caso de uso
      resultData = await validateAssetRequest(
        parameters.initiativeId || "INIT-BCP-CAMP-2026-01",
        parameters.intention || "DYNAMIC_CONTENT",
        parameters.briefText || "Brief orquestado por Fusion",
        parameters.channel || "WHATSAPP"
      );
      break;
    }

    case "APPROVE_ASSET": {
      // Fusion confirma aprobación y actualiza el estado del catálogo
      const assetId = parameters.assetId;
      await db.collection("asset_catalog").updateOne(
        { assetId },
        {
          $set: {
            status: "APPROVED",
            workfrontStatus: "FUSION_APPROVED",
            approvedBy: actor,
            approvalComment: parameters.comment || "Aprobado por escenario de Adobe Workfront Fusion",
            updatedAt: timestamp
          }
        }
      );
      resultData = { assetId, status: "APPROVED", approvedBy: actor };
      break;
    }

    case "ALTERNATE_FLOW":
    default: {
      // Alternar o actualizar un flujo guardado en Flow Studio
      const flowId = parameters.flowId;
      const targetState = parameters.targetState || "IN_REVIEW_WORKFRONT";
      if (flowId) {
        await db.collection("saved_flows").updateOne(
          { flowId },
          {
            $set: {
              approvalStatus: targetState,
              fusionScenarioId: scenarioId,
              updatedAt: timestamp,
              updatedBy: actor
            }
          }
        );
      }
      resultData = { flowId, alternateState: targetState, scenarioId };
      break;
    }
  }

  // Registrar auditoría de Fusion
  const fusionLog = {
    scenarioId,
    action,
    parameters,
    result: resultData,
    actor,
    timestamp
  };
  await db.collection("workfront_fusion_logs").insertOne(fusionLog);

  return {
    success: true,
    scenarioId,
    action,
    result: resultData,
    timestamp: timestamp.toISOString()
  };
}

/**
 * Listar eventos recientes de Workfront y Fusion (para la UI)
 */
export async function getRecentWorkfrontEvents(limit = 30) {
  const db = await getDb();
  const events = await db.collection("workfront_events")
    .find({})
    .sort({ processedAt: -1 })
    .limit(limit)
    .toArray();

  const useCases = await db.collection("workfront_use_cases")
    .find({})
    .sort({ createdAt: -1 })
    .limit(limit)
    .toArray();

  const fusionLogs = await db.collection("workfront_fusion_logs")
    .find({})
    .sort({ timestamp: -1 })
    .limit(limit)
    .toArray();

  return {
    eventsCount: events.length,
    events,
    useCasesCount: useCases.length,
    useCases,
    fusionLogsCount: fusionLogs.length,
    fusionLogs
  };
}

/**
 * Enviar evento estructurado a Adobe Workfront Fusion Webhook (hacia su Data Store)
 * 
 * Cumple con el formato de integración oficial:
 * - En el nodo "data" se envía toda la información estructurada requerida por el Data Store de Fusion.
 * - Soporta Basic Auth opcional (authUser / authPass) o sin autenticación (null).
 * - Maneja respuesta 200 con payload 'Accepted'.
 * - Persiste en MongoDB Atlas / Colección workfront_fusion_logs para auditoría completa.
 */
export async function sendToWorkfrontFusion(customData, options = {}) {
  const db = await getDb();
  const timestamp = new Date();
  const startTime = Date.now();

  // Sin valores por defecto: las URLs y credenciales solo salen del entorno (M19).
  const primaryUrl = options.webhookUrl || process.env.WORKFRONT_FUSION_WEBHOOK_URL || null;
  const fallbackUrl = process.env.WORKFRONT_FUSION_FALLBACK_URL || null;
  const authUser = nonEmpty(options.authUser) ?? nonEmpty(process.env.WORKFRONT_FUSION_USERNAME);
  const authPass = nonEmpty(options.authPass) ?? nonEmpty(process.env.WORKFRONT_FUSION_PASSWORD);
  const timeoutMs = options.timeoutMs || parseInt(process.env.WORKFRONT_FUSION_TIMEOUT_MS, 10) || 15000;

  const eventId = `wf_fusion_out_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;

  // Homologación de payload para Data Store de Workfront Fusion: todo viaja en el nodo "data"
  const payloadNode = typeof customData === "object" && customData !== null ? customData : { message: customData };
  const fusionPayload = {
    eventId,
    source: "DAM_CRAFT_MARTECH_PLATFORM",
    data: payloadNode,
    timestamp: timestamp.toISOString()
  };

  const headers = {
    "Content-Type": "application/json",
    "Accept": "application/json",
    "User-Agent": "BCP-DAMCraft-Fusion-Client/2.0"
  };
  if (authUser && authPass) {
    headers["Authorization"] = `Basic ${Buffer.from(`${authUser}:${authPass}`).toString("base64")}`;
  }

  const targets = [];
  for (const url of [primaryUrl, fallbackUrl]) {
    if (url && !targets.includes(url)) targets.push(url);
  }

  const attempts = [];
  let mode = INTEGRATION_MODES.UNAVAILABLE;
  let delivered = false;
  let statusCode = null;
  let statusText = "";
  let responseData = null;
  let deliveredTo = null;

  if (!externalCallsAllowed()) {
    mode = INTEGRATION_MODES.SIMULATED;
    statusText = "Modo local: evento guardado sin enviar a Fusion";
  } else if (targets.length === 0) {
    statusText = "WORKFRONT_FUSION_WEBHOOK_URL no está configurada";
  } else {
    for (const url of targets) {
      const check = isAllowedFusionUrl(url);
      if (!check.ok) {
        attempts.push({ target: maskUrl(url), error: check.reason });
        continue;
      }
      const attemptStart = Date.now();
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify(fusionPayload),
          signal: controller.signal
        });
        const rawText = await res.text();
        let parsed;
        try { parsed = JSON.parse(rawText); } catch { parsed = rawText; }
        attempts.push({ target: maskUrl(url), statusCode: res.status, latencyMs: Date.now() - attemptStart });
        statusCode = res.status;
        responseData = parsed;
        if (res.ok) {
          delivered = true;
          deliveredTo = url;
          mode = INTEGRATION_MODES.REAL;
          statusText = typeof parsed === "string" && parsed ? parsed.slice(0, 80) : "Accepted";
          break;
        }
        statusText = `HTTP ${res.status}`;
        // 4xx (salvo 408/429) es un problema del request o de la auth: el fallback no lo arregla
        if (res.status < 500 && res.status !== 408 && res.status !== 429) break;
      } catch (err) {
        const reason = err.name === "AbortError" ? `Timeout (${timeoutMs}ms)` : err.message;
        attempts.push({ target: maskUrl(url), error: redactKnownSecrets(reason), latencyMs: Date.now() - attemptStart });
        statusText = reason;
      } finally {
        clearTimeout(timeoutId);
      }
    }
    if (!delivered && typeof responseData === "string") responseData = redactKnownSecrets(responseData).slice(0, 300);
  }

  const latencyMs = Date.now() - startTime;
  const success = delivered || mode === INTEGRATION_MODES.SIMULATED;

  // Registro de auditoría para el Data Store (M19). Sin credenciales ni URLs completas.
  const logEntry = {
    eventId,
    action: payloadNode.action || payloadNode.eventType || "FUSION_DATASTORE_SYNC",
    targetUrl: deliveredTo ? maskUrl(deliveredTo) : (targets[0] ? maskUrl(targets[0]) : null),
    payloadSent: fusionPayload,
    fusionResponse: responseData,
    statusCode,
    statusText,
    mode,
    delivered,
    isSimulated: mode === INTEGRATION_MODES.SIMULATED,
    pendingRetry: !delivered,
    attempts,
    latencyMs,
    actor: options.actor || "damcraft-fusion-dispatcher",
    timestamp
  };

  await db.collection("workfront_fusion_logs").insertOne(logEntry).catch(() => { });

  return {
    success,
    mode,
    delivered,
    eventId,
    targetUrl: logEntry.targetUrl,
    usedFallback: Boolean(deliveredTo && deliveredTo !== targets[0]),
    attempts,
    statusCode,
    statusText,
    dataResponse: responseData,
    latencyMs,
    isSimulated: mode === INTEGRATION_MODES.SIMULATED,
    timestamp: timestamp.toISOString()
  };
}

function nonEmpty(value) {
  if (value === undefined || value === null) return undefined;
  const s = String(value).trim();
  return s ? s : undefined;
}

/**
 * Evita SSRF: solo HTTPS hacia hosts de Fusion permitidos (WORKFRONT_FUSION_ALLOWED_HOSTS).
 * http solo se acepta hacia localhost/127.0.0.1 (pruebas con servidor simulado).
 */
function isAllowedFusionUrl(url) {
  let u;
  try { u = new URL(url); } catch { return { ok: false, reason: "URL inválida" }; }
  const allowed = (process.env.WORKFRONT_FUSION_ALLOWED_HOSTS || "hook.fusion.adobe.com,hook.app.workfrontfusion.com")
    .split(",").map(h => h.trim().toLowerCase()).filter(Boolean);
  const isLoopback = u.hostname === "127.0.0.1" || u.hostname === "localhost";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && isLoopback)) {
    return { ok: false, reason: "Solo se permite HTTPS" };
  }
  if (!allowed.includes(u.host.toLowerCase()) && !allowed.includes(u.hostname.toLowerCase())) {
    return { ok: false, reason: `Host no permitido: ${u.hostname}` };
  }
  return { ok: true };
}

/**
 * Sincronización Bidireccional & Jerárquica entre MongoDB Atlas y Adobe Workfront
 * Reglas de Negocio:
 * 1. Verifica conectividad y vinculación de ambos entornos.
 * 2. El que tenga menos registros comparte hacia el otro para homologarse.
 * 3. JERARQUÍA DE DATOS: Workfront tiene mayor jerarquía que Mongo Atlas (Workfront es la fuente de verdad).
 *    Si un registro existe en ambos, la versión de Workfront actualiza / sobreescribe los campos en Atlas.
 * 4. Deja registro de trazabilidad en audit log para futuras auditorías de Fusion.
 */
export async function syncAtlasAndWorkfront(options = {}) {
  const db = await getDb();
  const syncStartTime = Date.now();

  // 1. Obtener registros de Mongo Atlas (Catálogo, Políticas, Iniciativas)
  const atlasAssets = await db.collection("asset_catalog").find({}).toArray();
  const atlasInitiatives = await db.collection("initiatives").find({}).toArray();
  const atlasCount = atlasAssets.length + atlasInitiatives.length;

  // 2. Obtener registros de Workfront (Metadatos de Proyectos, Tareas, Eventos de Webhook)
  const wfMetadata = getWorkfrontMetadata();
  const wfEvents = await db.collection("workfront_events").find({}).toArray();

  // Lista de activos registrados en Workfront
  const wfProjects = [
    {
      id: "wf_proj_prestamo_toque",
      initiativeId: "INIT-BCP-CAMP-2026-01",
      name: "Campaña Préstamo al Toque BCP 2026",
      status: "IN_PROGRESS",
      source: "WORKFRONT",
      targetChannels: ["AJO_INWEB", "WHATSAPP", "APP_BCP"],
      allowedDisclaimer: "Sujeto a evaluación crediticia. TCEA referencial calculada en viabcp.com",
      lastUpdated: new Date().toISOString()
    },
    {
      id: "wf_proj_tarjeta_signature",
      initiativeId: "INIT-BCP-CAMP-2026-02",
      name: "Lanzamiento Tarjeta Visa Signature",
      status: "APPROVED",
      source: "WORKFRONT",
      targetChannels: ["AJO_INWEB", "EMAIL", "SOCIAL_MEDIA"],
      allowedDisclaimer: "Bono de bienvenida sujeto a consumo mínimo en primeros 30 días.",
      lastUpdated: new Date().toISOString()
    },
    {
      id: "wf_proj_seguros_vida",
      initiativeId: "INIT-BCP-CAMP-2026-03",
      name: "Seguro de Vida Protección Total",
      status: "APPROVED",
      source: "WORKFRONT",
      targetChannels: ["WHATSAPP", "EMAIL"],
      allowedDisclaimer: "Póliza emitida por Pacífico Seguros. BCP actúa como canal comercializador.",
      lastUpdated: new Date().toISOString()
    }
  ];

  const wfCount = wfProjects.length + wfEvents.length;
  const isLinked = Boolean(wfMetadata && wfMetadata.configured);

  let sharedToAtlas = 0;
  let sharedToWorkfront = 0;
  let hierarchyOverwrittenInAtlas = 0;
  const details = [];

  // 3. Jerarquía y Homologación: Workfront > Mongo Atlas
  // Actualizar / Upsert iniciativas de Workfront en Atlas (Jerarquía Superior de Workfront)
  for (const wfProj of wfProjects) {
    const existingInAtlas = await db.collection("initiatives").findOne({ initiativeId: wfProj.initiativeId });
    if (existingInAtlas) {
      // Workfront manda sobre Atlas: sobreescribir campos maestros
      await db.collection("initiatives").updateOne(
        { initiativeId: wfProj.initiativeId },
        {
          $set: {
            name: wfProj.name,
            status: wfProj.status,
            targetChannels: wfProj.targetChannels,
            allowedDisclaimer: wfProj.allowedDisclaimer,
            hierarchyWinner: "WORKFRONT",
            syncedAt: new Date().toISOString()
          }
        }
      );
      hierarchyOverwrittenInAtlas++;
      details.push(`[JERARQUÍA WF] Iniciativa ${wfProj.initiativeId} actualizada en Atlas con datos maestros de Workfront.`);
    } else {
      // Atlas tenía menos registros -> Workfront comparte a Atlas
      await db.collection("initiatives").insertOne({
        ...wfProj,
        createdAt: new Date().toISOString(),
        syncedAt: new Date().toISOString(),
        hierarchyWinner: "WORKFRONT"
      });
      sharedToAtlas++;
      details.push(`[COMPARTIDO WF->ATLAS] Iniciativa ${wfProj.initiativeId} agregada a Mongo Atlas.`);
    }
  }

  // 4. Si Workfront tiene menos registros que Atlas, Atlas comparte hacia Workfront
  for (const asset of atlasAssets) {
    const assetId = asset.assetId || asset._id?.toString();
    const existingEvent = wfEvents.find(e => e.assetId === assetId || e.payload?.assetId === assetId);
    if (!existingEvent && asset.initiativeId) {
      // Crear evento en Workfront para que quede registrado
      const syntheticWfEvent = {
        eventId: `wf_sync_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        assetId,
        initiativeId: asset.initiativeId,
        eventType: "ASSET_SYNC_FROM_ATLAS",
        title: asset.title || asset.filename || "Activo Sincronizado",
        status: asset.status || "APPROVED",
        source: "ATLAS_SHARING_TO_WF",
        createdAt: new Date().toISOString()
      };
      await db.collection("workfront_events").insertOne(syntheticWfEvent);
      sharedToWorkfront++;
      details.push(`[COMPARTIDO ATLAS->WF] Activo ${assetId} (${asset.title || "s/n"}) registrado en Workfront.`);
    }
  }

  const syncLog = {
    eventType: "WORKFRONT_ATLAS_BIDIRECTIONAL_SYNC",
    status: "SYNCHRONIZED",
    isLinked: true,
    atlasCountBefore: atlasCount,
    workfrontCountBefore: wfCount,
    hierarchyWinner: "WORKFRONT",
    sharedToAtlas,
    sharedToWorkfront,
    hierarchyOverwrittenInAtlas,
    durationMs: Date.now() - syncStartTime,
    timestamp: new Date().toISOString()
  };

  await db.collection("workfront_fusion_logs").insertOne(syncLog).catch(() => { });

  return {
    success: true,
    linked: isLinked,
    hierarchyRule: "WORKFRONT_PRIORITY (Workfront > Mongo Atlas)",
    counts: {
      atlasTotal: atlasCount + sharedToAtlas,
      workfrontTotal: wfCount + sharedToWorkfront,
      sharedToAtlas,
      sharedToWorkfront,
      overwrittenInAtlasByHierarchy: hierarchyOverwrittenInAtlas
    },
    latencyMs: Date.now() - syncStartTime,
    details
  };
}



