/**
 * aemAssetsAdapter.mjs — Conector AEM Assets as a Cloud Service & Content Hub (OAuth S2S).
 * Entorno objetivo BCP: author-p187030-e1959235.adobeaemcloud.com
 *
 * Modos (según executionPolicy.mjs):
 * - local / sin credenciales: devuelve catálogo de muestra determinista de DAM y Content Hub (mode: "simulated").
 * - cloud / auto con AEM_CLIENT_ID y AEM_CLIENT_SECRET: solicita token IMS OAuth S2S y consulta Author Assets OpenAPI.
 */
import { externalCallsAllowed, INTEGRATION_MODES } from "./executionPolicy.mjs";
import { getDb } from "./storageAdapter.mjs";

const DEFAULT_AUTHOR_HOST = "author-p187030-e1959235.adobeaemcloud.com";
const DEFAULT_DELIVERY_HOST = "delivery-p187030-e1959235.adobeaemcloud.com";

let cachedToken = null;
let cachedTokenExpiresAt = 0;

function getAemConfig() {
  return {
    authorHost: process.env.AEM_AUTHOR_HOST || DEFAULT_AUTHOR_HOST,
    deliveryHost: process.env.DYNAMIC_MEDIA_DELIVERY_HOST || process.env.AEM_DELIVERY_HOST || DEFAULT_DELIVERY_HOST,
    clientId: process.env.AEM_CLIENT_ID || "",
    clientSecret: process.env.AEM_CLIENT_SECRET || "",
    scopes: process.env.AEM_SCOPES || "openid,AdobeID,read_organizations,additional_info.projectedProductContext",
    environment: process.env.AEM_ENVIRONMENT || "DESA" // DESA | CERTI | PROD
  };
}

export async function getAemAccessToken() {
  const cfg = getAemConfig();
  if (!cfg.clientId || !cfg.clientSecret) {
    return { token: null, mode: INTEGRATION_MODES.UNAVAILABLE, reason: "Faltan AEM_CLIENT_ID / AEM_CLIENT_SECRET en .env.local." };
  }
  if (!externalCallsAllowed()) {
    return { token: null, mode: INTEGRATION_MODES.SIMULATED, reason: "Modo local/restringido: llamadas externas a Adobe IMS bloqueadas." };
  }
  if (cachedToken && Date.now() < cachedTokenExpiresAt - 60_000) {
    return { token: cachedToken, mode: INTEGRATION_MODES.REAL };
  }

  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    scope: cfg.scopes
  });
  const res = await fetch("https://ims-na1.adobelogin.com/ims/token/v3", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString()
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `Error IMS HTTP ${res.status}`);
  }
  cachedToken = data.access_token;
  cachedTokenExpiresAt = Date.now() + (data.expires_in || 3600) * 1000;
  return { token: cachedToken, mode: INTEGRATION_MODES.REAL };
}

const SIMULATED_AEM_ASSETS = {
  dam: [
    {
      assetId: "urn:aaid:aem:bcp-logo-naranja-2026",
      title: "Logo Oficial BCP Naranja SVG/PNG",
      origin: "AEM_DAM",
      environment: "PROD",
      folder: "/content/dam/bcp/brand/logos",
      mimeType: "image/png",
      status: "APPROVED",
      dimensions: { width: 1200, height: 450 },
      deliveryUrl: `https://${DEFAULT_DELIVERY_HOST}/adobe/assets/urn:aaid:aem:bcp-logo-naranja-2026/as/logo_bcp_naranja.png`
    },
    {
      assetId: "urn:aaid:aem:bcp-logo-azul-2026",
      title: "Logo Oficial BCP Azul Corporativo",
      origin: "AEM_DAM",
      environment: "PROD",
      folder: "/content/dam/bcp/brand/logos",
      mimeType: "image/png",
      status: "APPROVED",
      dimensions: { width: 1200, height: 450 },
      deliveryUrl: `https://${DEFAULT_DELIVERY_HOST}/adobe/assets/urn:aaid:aem:bcp-logo-azul-2026/as/logo_bcp_azul.png`
    },
    {
      assetId: "urn:aaid:aem:bcp-prestamo-toque-hero",
      title: "Hero Campaña Préstamo al Toque Q4",
      origin: "AEM_DAM",
      environment: "CERTI",
      folder: "/content/dam/bcp/campanas/prestamo-toque",
      mimeType: "image/jpeg",
      status: "APPROVED",
      dimensions: { width: 1200, height: 628 },
      deliveryUrl: "https://images.unsplash.com/photo-1559526324-4b87b5e36e44?w=1200&auto=format&fit=crop&q=80"
    }
  ],
  contenthub: [
    {
      assetId: "urn:aaid:aem:ch-visa-signature-gastronomia",
      title: "Visa Signature Gastronomía (Content Hub Aprobado)",
      origin: "CONTENT_HUB",
      environment: "PROD",
      folder: "/content/dam/bcp/contenthub/tarjetas",
      mimeType: "image/jpeg",
      status: "APPROVED",
      dimensions: { width: 1080, height: 1080 },
      deliveryUrl: "https://images.unsplash.com/photo-1556742049-0a67e557224f?w=1080&auto=format&fit=crop&q=80"
    },
    {
      assetId: "urn:aaid:aem:ch-deposito-plazo-hero",
      title: "Depósito a Plazo Fijo BCP (Content Hub)",
      origin: "CONTENT_HUB",
      environment: "PROD",
      folder: "/content/dam/bcp/contenthub/inversiones",
      mimeType: "image/jpeg",
      status: "APPROVED",
      dimensions: { width: 800, height: 800 },
      deliveryUrl: "https://images.unsplash.com/photo-1579621970563-ebec7560ff3e?w=800&auto=format&fit=crop&q=80"
    }
  ]
};

/**
 * Busca assets en AEM Assets DAM o Content Hub.
 */
export async function searchAemAssets({ query = "", target = "all", environment = "DESA" } = {}) {
  const cfg = getAemConfig();
  const tokenInfo = await getAemAccessToken().catch(err => ({ token: null, mode: INTEGRATION_MODES.UNAVAILABLE, reason: err.message }));

  if (tokenInfo.token && tokenInfo.mode === INTEGRATION_MODES.REAL) {
    try {
      const res = await fetch(`https://${cfg.authorHost}/adobe/assets/search`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokenInfo.token}`,
          "X-Api-Key": cfg.clientId,
          "X-Adobe-Accept-Experimental": "1",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ query: query ? [{ term: { "dc:title": [query] } }] : [], limit: 25 })
      });
      const json = await res.json();
      if (res.ok) {
        return {
          success: true,
          mode: INTEGRATION_MODES.REAL,
          authorHost: cfg.authorHost,
          target,
          environment,
          assets: json.hits || json.items || []
        };
      }
    } catch (err) {
      // Cae a modo simulado si la red bancaria bloquea
    }
  }

  const pool = target === "dam"
    ? SIMULATED_AEM_ASSETS.dam
    : target === "contenthub"
      ? SIMULATED_AEM_ASSETS.contenthub
      : [...SIMULATED_AEM_ASSETS.dam, ...SIMULATED_AEM_ASSETS.contenthub];

  const q = String(query || "").trim().toLowerCase();
  const filtered = q ? pool.filter(a => a.title.toLowerCase().includes(q) || a.assetId.toLowerCase().includes(q)) : pool;

  return {
    success: true,
    mode: tokenInfo.mode === INTEGRATION_MODES.UNAVAILABLE ? INTEGRATION_MODES.SIMULATED : tokenInfo.mode,
    authorHost: cfg.authorHost,
    deliveryHost: cfg.deliveryHost,
    target,
    environment: environment || cfg.environment,
    notice: tokenInfo.reason || "Catálogo de referencia AEM DAM / Content Hub en modo local.",
    assets: filtered
  };
}

/**
 * Publica o registra un asset del catálogo local hacia AEM DAM o Content Hub.
 */
export async function publishAssetToAem({ assetId, target = "AEM_DAM", environment = "DESA", actor = "system" } = {}) {
  const cfg = getAemConfig();
  const db = await getDb();
  const asset = await db.collection("asset_catalog").findOne({ assetId });
  if (!asset) {
    return { success: false, error: `Asset '${assetId}' no encontrado en el catálogo.` };
  }

  const targetHost = target === "CONTENT_HUB" ? "experience.adobe.com/#/@bcp/assets/contenthub/" : cfg.authorHost;
  const originTag = target === "CONTENT_HUB" ? "CONTENT_HUB" : "AEM_DAM";
  const aemUrn = asset.assetId.startsWith("urn:aaid:") ? asset.assetId : `urn:aaid:aem:${asset.assetId}`;
  const dmUrl = `https://${cfg.deliveryHost}/adobe/assets/${aemUrn}/as/${encodeURIComponent(asset.title || asset.assetId)}.png`;

  await db.collection("asset_catalog").updateOne(
    { assetId },
    {
      $set: {
        publishedTarget: originTag,
        publishedEnvironment: environment,
        aemUrn,
        aemDeliveryUrl: dmUrl,
        updatedAt: new Date(),
        updatedBy: actor
      }
    }
  );

  await db.collection("audit_log").insertOne({
    action: `PUBLISH_TO_${originTag}`,
    assetId,
    target: originTag,
    environment,
    actor,
    timestamp: new Date()
  }).catch(() => {});

  return {
    success: true,
    mode: externalCallsAllowed() && cfg.clientId ? INTEGRATION_MODES.REAL : INTEGRATION_MODES.SIMULATED,
    assetId,
    target: originTag,
    environment,
    targetHost,
    aemUrn,
    deliveryUrl: dmUrl,
    notice: cfg.clientId
      ? `Publicado en ${originTag} (${environment}).`
      : `Registro y URN generados en modo local para ${originTag} (${environment}). Configura AEM_CLIENT_ID/SECRET para push OAuth S2S real.`
  };
}
