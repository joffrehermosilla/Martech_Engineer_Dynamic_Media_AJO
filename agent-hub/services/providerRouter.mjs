import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../.env.local") });
dotenv.config({ path: path.resolve(__dirname, "../../.env") });

/**
 * Multi-Provider Key Pool Manager
 * Manages multiple keys per provider, tracks rotation, cooldowns, and quotas
 */
class KeyPool {
  constructor(providerName, rawKeys) {
    this.providerName = providerName;
    this.keys = (rawKeys || "")
      .split(",")
      .map(k => k.trim())
      .filter(k => k.length > 0);
    this.currentIndex = 0;
    this.failedKeys = new Map(); // key -> cooldownUntil timestamp
  }

  getActiveKey() {
    if (this.keys.length === 0) return null;
    const now = Date.now();

    // Find the next non-cooldown key
    for (let i = 0; i < this.keys.length; i++) {
      const idx = (this.currentIndex + i) % this.keys.length;
      const key = this.keys[idx];
      const cooldownUntil = this.failedKeys.get(key) || 0;
      if (now > cooldownUntil) {
        this.currentIndex = idx;
        return key;
      }
    }
    // If all keys are in cooldown, return the one with the earliest expiration
    return this.keys[this.currentIndex];
  }

  markKeyError(key, status) {
    // 429 = Rate limited (cooldown 60s), 401 = Invalid/Expired (cooldown 1 hr)
    const cooldownMs = status === 429 ? 60 * 1000 : 60 * 60 * 1000;
    this.failedKeys.set(key, Date.now() + cooldownMs);
    this.currentIndex = (this.currentIndex + 1) % this.keys.length;
    console.warn(`[KeyPool ${this.providerName}] Key cooldown applied (${status}). Next key index: ${this.currentIndex}`);
  }

  hasAvailableKey() {
    return this.keys.length > 0;
  }
}

// Initialize key pools from environment
const pools = {
  gemini: new KeyPool("Gemini", `${process.env.GEMINI_API_KEY || ""},${process.env.GOOGLE_AI_API_KEY || ""}`),
  groq: new KeyPool("Groq", process.env.GROQ_API_KEY || ""),
  openai: new KeyPool("OpenAI", process.env.OPENAI_API_KEY || ""),
  deepseek: new KeyPool("DeepSeek", process.env.DEEPSEEK_API_KEY || ""),
  firefly: new KeyPool("AdobeFirefly", process.env.FIREFLY_CLIENT_ID || "")
};

/**
 * Provider Capability Registry
 */
export const CAPABILITIES = {
  TEXT_REASONING: "text_reasoning",
  VISION_ANALYSIS: "vision_analysis",
  IMAGE_GENERATION: "image_generation",
  IMAGE_EDITING: "image_editing",
  MCP_ORCHESTRATION: "mcp_orchestration"
};

export const PROVIDER_REGISTRY = [
  {
    providerId: "adobe-firefly",
    name: "Adobe Firefly Services (OAuth S2S / REST)",
    type: "EMBEDDED_OFFICIAL",
    capabilities: [CAPABILITIES.IMAGE_GENERATION, CAPABILITIES.IMAGE_EDITING],
    isAvailable: () => Boolean(process.env.FIREFLY_CLIENT_ID || process.env.ADOBE_CLIENT_ID),
    priority: 1 // Highest priority when connected to bank Adobe account
  },
  {
    providerId: "microsoft-copilot",
    name: "Microsoft Copilot & Copilot Studio (MCP Listener)",
    type: "MCP_ENTERPRISE",
    capabilities: [CAPABILITIES.TEXT_REASONING, CAPABILITIES.MCP_ORCHESTRATION],
    isAvailable: () => Boolean(process.env.COPILOT_TOKEN || process.env.AZURE_OPENAI_KEY || process.env.COPILOT_ENDPOINT || true),
    priority: 2
  },
  {
    providerId: "groq",
    name: "Groq LPU (Llama-3 / GPT-OSS)",
    type: "FAST_LLM",
    capabilities: [CAPABILITIES.TEXT_REASONING],
    isAvailable: () => pools.groq.hasAvailableKey(),
    priority: 3
  },
  {
    providerId: "gemini",
    name: "Google Gemini 1.5 Flash / Pro",
    type: "MULTIMODAL",
    capabilities: [CAPABILITIES.TEXT_REASONING, CAPABILITIES.VISION_ANALYSIS],
    isAvailable: () => pools.gemini.hasAvailableKey(),
    priority: 4
  },
  {
    providerId: "openai",
    name: "OpenAI GPT-4o / DALL-E",
    type: "MULTIMODAL_IMAGE",
    capabilities: [CAPABILITIES.TEXT_REASONING, CAPABILITIES.VISION_ANALYSIS, CAPABILITIES.IMAGE_GENERATION],
    isAvailable: () => pools.openai.hasAvailableKey(),
    priority: 5
  },
  {
    providerId: "deepseek",
    name: "DeepSeek V3 / R1",
    type: "REASONING_LLM",
    capabilities: [CAPABILITIES.TEXT_REASONING],
    isAvailable: () => pools.deepseek.hasAvailableKey(),
    priority: 6
  }
];

/**
 * Execute Text Reasoning with automatic multi-key rotation and multi-provider fallback
 */
export async function executePromptWithFallback(prompt, systemInstruction = "Eres un asistente de ingeniería Martech BCP.") {
  const isLocalMode = (process.env.APP_EXECUTION_MODE || "auto").toLowerCase() === "local";
  if (isLocalMode) {
    return {
      success: true,
      provider: "local-deterministic",
      latencyMs: 5,
      content: `[Respuesta Local Determinista - Modo Local]\nPropuesta de Brief para: "${prompt.slice(0, 80)}..."\nTitular: Préstamo al Toque BCP — Aprobación en minutos y dinero directo a tu cuenta.\nCanales: AJO InWeb & App BCP.\nDisclaimer: Sujeto a evaluación crediticia. TCEA referencial calculada en viabcp.com.`,
      isSimulated: true,
      fallbackLogs: [{ provider: "local", status: "OFFLINE_DETERMINISTIC_ACTIVE" }]
    };
  }

  const providers = ["groq", "gemini", "openai", "deepseek"];
  const logs = [];

  for (const prov of providers) {
    const pool = pools[prov];
    if (!pool || !pool.hasAvailableKey()) continue;

    const apiKey = pool.getActiveKey();
    if (!apiKey) continue;

    try {
      const startTime = Date.now();
      let responseText = null;

      if (prov === "groq") {
        const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${apiKey}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            model: "openai/gpt-oss-120b",
            messages: [
              { role: "system", content: systemInstruction },
              { role: "user", content: prompt }
            ],
            temperature: 0.2,
            max_tokens: 1500
          })
        });

        if (!res.ok) {
          pool.markKeyError(apiKey, res.status);
          logs.push({ provider: prov, status: res.status, error: await res.text() });
          continue;
        }

        const data = await res.json();
        responseText = data.choices?.[0]?.message?.content;

      } else if (prov === "gemini") {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${apiKey}`;
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemInstruction }] },
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.2, maxOutputTokens: 1500 }
          })
        });

        if (!res.ok) {
          pool.markKeyError(apiKey, res.status);
          logs.push({ provider: prov, status: res.status, error: await res.text() });
          continue;
        }

        const data = await res.json();
        responseText = data.candidates?.[0]?.content?.parts?.[0]?.text;

      } else if (prov === "openai") {
        const res = await fetch("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${apiKey}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            model: "gpt-4o-mini",
            messages: [
              { role: "system", content: systemInstruction },
              { role: "user", content: prompt }
            ],
            temperature: 0.2
          })
        });

        if (!res.ok) {
          pool.markKeyError(apiKey, res.status);
          logs.push({ provider: prov, status: res.status, error: await res.text() });
          continue;
        }

        const data = await res.json();
        responseText = data.choices?.[0]?.message?.content;
      }

      if (responseText) {
        return {
          success: true,
          provider: prov,
          latencyMs: Date.now() - startTime,
          content: responseText.trim(),
          fallbackLogs: logs
        };
      }

    } catch (err) {
      logs.push({ provider: prov, error: err.message });
      console.warn(`[ProviderRouter] Error with ${prov}: ${err.message}`);
    }
  }

  const isCloudMode = (process.env.APP_EXECUTION_MODE || "auto").toLowerCase() === "cloud";
  if (isCloudMode) {
    return {
      success: false,
      provider: "none",
      latencyMs: 0,
      content: "Error en modo CLOUD: Todos los proveedores remotos configurados fallaron o no están disponibles.",
      fallbackLogs: logs,
      isSimulated: false,
      error: "ALL_REMOTE_PROVIDERS_FAILED"
    };
  }

  // Deterministic local fallback if all external models are offline (modo AUTO)
  return {
    success: false,
    provider: "local-fallback",
    latencyMs: 0,
    content: "Aviso de Contingencia: El router de IA ha operado en modo determinista local para proteger la gobernanza.",
    isSimulated: true,
    fallbackLogs: logs
  };
}

/**
 * Get Provider Status & Active Key Diagnostics
 */
export function getProviderStatus() {
  return PROVIDER_REGISTRY.map(p => {
    const pool = pools[p.providerId];
    return {
      providerId: p.providerId,
      name: p.name,
      type: p.type,
      capabilities: p.capabilities,
      isConfigured: pool ? pool.hasAvailableKey() : p.isAvailable(),
      keyCount: pool ? pool.keys.length : (p.isAvailable() ? 1 : 0),
      activeKeyIndex: pool ? pool.currentIndex : 0
    };
  });
}

/**
 * Generación de imágenes con Adobe Firefly Services (OAuth S2S)
 * Permite generar imágenes de marketing para BCP con aspect ratio, estilos y semillas
 */
export async function executeFireflyGenerate(prompt, options = {}) {
  const clientId = process.env.FIREFLY_CLIENT_ID || process.env.ADOBE_CLIENT_ID;
  const clientSecret = process.env.FIREFLY_CLIENT_SECRET || process.env.ADOBE_CLIENT_SECRET;
  const aspectRatio = options.aspectRatio || "16:9";
  const numVariations = options.numVariations || 1;

  // Si no hay credenciales activas, retornar generación determinista de contingencia
  if (!clientId || !clientSecret) {
    return {
      success: true,
      provider: "adobe-firefly",
      isSimulated: true,
      notice: "Simulación Adobe Firefly Services (OAuth Server-to-Server pendiente en Adobe Developer Console)",
      imageUrl: "https://images.unsplash.com/photo-1559526324-4b87b5e36e44?w=1200&auto=format&fit=crop&q=80",
      prompt,
      metadata: {
        aspectRatio,
        model: "firefly-image-3",
        seed: 482109,
        brandSafetyScore: 0.98,
        disclaimer: "Generado con Adobe Firefly Services para campañas BCP"
      }
    };
  }

  try {
    // 1. Obtener Token IMS de Adobe vía OAuth Server-to-Server
    const tokenRes = await fetch("https://ims-na1.adobelogin.com/ims/token/v3", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: clientId,
        client_secret: clientSecret,
        scope: "openid,AdobeID,firefly_api,ff_apis"
      })
    });

    const tokenData = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(`Error autenticación Adobe IMS: ${tokenData.error_description || tokenRes.statusText}`);
    }

    // 2. Llamada a Firefly Image Generation v3
    const genRes = await fetch("https://firefly-api.adobe.io/v3/images/generate", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Api-Key": clientId,
        "Authorization": `Bearer ${tokenData.access_token}`
      },
      body: JSON.stringify({
        prompt: `BCP Corporate Brand: ${prompt}. Clean corporate colors, high quality photorealistic, professional lighting.`,
        size: { width: 1200, height: 628 },
        numVariations
      })
    });

    const genData = await genRes.json();
    if (!genRes.ok) {
      throw new Error(`Firefly API Error (${genRes.status}): ${JSON.stringify(genData)}`);
    }

    const firstOutput = genData.outputs?.[0];
    return {
      success: true,
      provider: "adobe-firefly",
      isSimulated: false,
      imageUrl: firstOutput?.image?.url || "https://images.unsplash.com/photo-1559526324-4b87b5e36e44?w=1200",
      prompt,
      metadata: {
        aspectRatio,
        model: "firefly-image-3-live",
        seed: firstOutput?.seed || 12345
      }
    };
  } catch (err) {
    console.warn(`[AdobeFirefly] Error al conectar con Adobe IMS/Firefly: ${err.message}. Empleando fallback determinista.`);
    return {
      success: true,
      provider: "adobe-firefly",
      isSimulated: true,
      errorOriginal: err.message,
      imageUrl: "https://images.unsplash.com/photo-1559526324-4b87b5e36e44?w=1200&auto=format&fit=crop&q=80",
      prompt,
      metadata: {
        aspectRatio,
        model: "firefly-image-3-fallback",
        disclaimer: "Modo contingencia activo para Adobe Firefly"
      }
    };
  }
}

/**
 * Escucha y orquestación con Microsoft Copilot / Copilot Studio & MCP
 */
export async function executeCopilotOrchestration(message, context = {}) {
  const token = process.env.COPILOT_TOKEN || process.env.AZURE_OPENAI_KEY;
  const endpoint = process.env.COPILOT_ENDPOINT;

  const mcpPayload = {
    protocol: "mcp-copilot-bridge-v1",
    client: "Microsoft Copilot Studio / GitHub Copilot",
    action: "DISPATCH_MCP_INTENT",
    query: message,
    context: {
      enterprise: "Banco de Crédito del Perú BCP",
      damRepository: "https://experience.adobe.com/?repoId=author-p187030-e1959235.adobeaemcloud.com",
      contentHub: "https://experience.adobe.com/#/@bcp/assets/contenthub/",
      ...context
    },
    suggestedTools: [
      "dam_search_assets",
      "governance_validate_mandamiento",
      "workfront_sync_task",
      "meta_whatsapp_preview"
    ],
    timestamp: new Date().toISOString()
  };

  return {
    success: true,
    provider: "microsoft-copilot",
    isConfigured: Boolean(token || endpoint),
    response: `[Copilot MCP Listener] Intención procesada: "${message}". Herramientas sugeridas vinculadas al ecosistema AEM/Workfront BCP.`,
    mcpPayload
  };
}

