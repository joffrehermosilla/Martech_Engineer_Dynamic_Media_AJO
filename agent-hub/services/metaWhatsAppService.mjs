/**
 * Meta WhatsApp Cloud API Service & Template Engine
 * Compatible con Meta Graph API v21.0 para WhatsApp Business Platform
 * Soporta Carrusel, Flows, Dinámicos con variables, Estáticos, Interactivas y Multimedia
 */
import { getDb } from "./storageAdapter.mjs";

export const TEMPLATE_CATEGORIES = ["MARKETING", "UTILITY", "AUTHENTICATION"];
export const HEADER_FORMATS = ["TEXT", "IMAGE", "VIDEO", "DOCUMENT", "NONE"];
export const BUTTON_TYPES = ["QUICK_REPLY", "URL", "PHONE_NUMBER", "FLOW", "CAROUSEL"];

// Plantillas oficiales preconfiguradas para BCP
export const SEED_WHATSAPP_TEMPLATES = [
  {
    id: "bcp_prestamo_toque_carousel",
    name: "bcp_prestamo_toque_carousel",
    category: "MARKETING",
    language: "es",
    status: "APPROVED",
    type: "CAROUSEL",
    title: "Carrusel Préstamo al Toque BCP",
    description: "Carrusel interactivo de ofertas de crédito con tarjetas dinámicas",
    headerFormat: "IMAGE",
    body: "¡Hola {{1}}! Tenemos opciones exclusivas de financiamiento preaprobado para ti. Desliza para conocer los montos disponibles:",
    footer: "BCP • Somos más que un banco. TCEA referencial en viabcp.com",
    sampleVariables: ["Carlos"],
    carouselCards: [
      {
        headerUrl: "https://images.unsplash.com/photo-1559526324-4b87b5e36e44?w=800&auto=format&fit=crop&q=80",
        body: "Préstamo al Toque\nHasta S/ 25,000 en 36 cuotas fijas sin trámites.",
        buttonText: "Solicitar al Toque",
        buttonUrl: "https://www.viabcp.com/prestamo-toque?lead={{1}}"
      },
      {
        headerUrl: "https://images.unsplash.com/photo-1563986768609-322da13575f3?w=800&auto=format&fit=crop&q=80",
        body: "Adelanto de Sueldo\nHasta S/ 2,500 al instante con 0% de interés.",
        buttonText: "Pedir Adelanto",
        buttonUrl: "https://www.viabcp.com/adelanto-sueldo?lead={{1}}"
      },
      {
        headerUrl: "https://images.unsplash.com/photo-1556742049-0a67e557224f?w=800&auto=format&fit=crop&q=80",
        body: "Tarjeta Visa Signature\nBono de bienvenida de 10,000 Millas Benefit.",
        buttonText: "Conocer Beneficios",
        buttonUrl: "https://www.viabcp.com/tarjetas-credito?lead={{1}}"
      }
    ]
  },
  {
    id: "bcp_inversion_flow_interactive",
    name: "bcp_inversion_flow_interactive",
    category: "MARKETING",
    language: "es",
    status: "APPROVED",
    type: "FLOW",
    title: "WhatsApp Flow: Simulador de Inversión BCP",
    description: "Flow interactivo con formulario nativo de WhatsApp para simular depósitos a plazo",
    headerFormat: "TEXT",
    headerText: "💼 Tu dinero trabajando por ti",
    body: "Estimado(a) {{1}}, calcula en tiempo real cuánto ganarás con un Depósito a Plazo Fijo BCP sin salir de WhatsApp.",
    footer: "BCP • Seguro de Depósitos Cubierto por SBS",
    flowId: "bcp_flow_simulador_plazo_fijo_2026",
    flowCta: "Abrir Simulador",
    flowScreens: [
      { id: "screen_monto", title: "Monto a Invertir", inputType: "number", min: 1000, max: 100000 },
      { id: "screen_plazo", title: "Plazo en Días", options: ["90 días (TREA 5.5%)", "180 días (TREA 6.2%)", "360 días (TREA 6.8%)"] }
    ],
    sampleVariables: ["Mariana"]
  },
  {
    id: "bcp_alerta_seguridad_dinamica",
    name: "bcp_alerta_seguridad_dinamica",
    category: "UTILITY",
    language: "es",
    status: "APPROVED",
    type: "DYNAMIC",
    title: "Notificación Dinámica Transaccional BCP",
    description: "Mensaje dinámico de alerta de consumo con botones de respuesta rápida",
    headerFormat: "TEXT",
    headerText: "🔒 Alerta de Seguridad BCP",
    body: "Hola {{1}}, detectamos un consumo por {{2}} en {{3}} con tu tarjeta {{4}}. ¿Reconoces esta operación?",
    footer: "Si no fuiste tú, bloquea tu tarjeta de inmediato.",
    sampleVariables: ["Fernando", "S/ 349.90", "ZARA Jockey Plaza", "Visa terminada en 4821"],
    buttons: [
      { type: "QUICK_REPLY", text: "✅ Sí, reconozco" },
      { type: "QUICK_REPLY", text: "❌ No reconozco" },
      { type: "PHONE_NUMBER", text: "📞 Contactar Asesor", phoneNumber: "+5113119898" }
    ]
  },
  {
    id: "bcp_beneficio_media_header",
    name: "bcp_beneficio_media_header",
    category: "MARKETING",
    language: "es",
    status: "APPROVED",
    type: "MULTIMEDIA",
    title: "Multimedia Header AEM Dynamic Media",
    description: "Plantilla promocional con imagen o video optimizado desde Dynamic Media CDN",
    headerFormat: "IMAGE",
    headerMediaUrl: "https://images.unsplash.com/photo-1579621970563-ebec7560ff3e?w=800&auto=format&fit=crop&q=80",
    body: "¡Felicidades {{1}}! Por ser cliente BCP tienes hasta 50% de descuento en tus restaurantes favoritos con tu tarjeta {{2}}.",
    footer: "Válido hasta fin de mes. Aplican T&C en viabcp.com",
    sampleVariables: ["Lucía", "BCP Débito"],
    buttons: [
      { type: "URL", text: "Ver Restaurantes", url: "https://www.viabcp.com/promociones?cat=gastronomia" }
    ]
  }
];

/**
 * Obtener lista de plantillas de WhatsApp (desde Atlas / Local Storage)
 */
export async function getWhatsAppTemplates() {
  const db = await getDb();
  let templates = await db.collection("whatsapp_templates").find({}).toArray();
  if (templates.length === 0) {
    // Sembrar plantillas iniciales
    await db.collection("whatsapp_templates").insertMany(SEED_WHATSAPP_TEMPLATES);
    templates = SEED_WHATSAPP_TEMPLATES;
  }
  return templates;
}

/**
 * Crear o actualizar una plantilla en el catálogo
 */
export async function saveWhatsAppTemplate(templateData) {
  const db = await getDb();
  const id = templateData.id || `wa_tpl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const doc = {
    ...templateData,
    id,
    updatedAt: new Date().toISOString()
  };

  const existing = await db.collection("whatsapp_templates").findOne({ id });
  if (existing) {
    await db.collection("whatsapp_templates").updateOne({ id }, { $set: doc });
  } else {
    doc.createdAt = new Date().toISOString();
    await db.collection("whatsapp_templates").insertOne(doc);
  }

  return { success: true, template: doc };
}

/**
 * Simulación de envío de plantilla con correlación a CDP y comprobación de parámetros
 */
export async function simulateWhatsAppSend(params) {
  const { templateId, phoneNumber, variables = [], mediaUrl, credentials = {} } = params;
  const db = await getDb();
  const template = await db.collection("whatsapp_templates").findOne({ id: templateId }) || SEED_WHATSAPP_TEMPLATES.find(t => t.id === templateId);

  if (!template) {
    throw new Error(`Plantilla WhatsApp '${templateId}' no encontrada.`);
  }

  // Reemplazar variables dinámicas {{1}}, {{2}}, etc.
  let renderedBody = template.body;
  variables.forEach((val, idx) => {
    const placeholder = new RegExp(`\\{\\{${idx + 1}\\}\\}`, "g");
    renderedBody = renderedBody.replace(placeholder, val);
  });

  const wamid = `wamid.HBgM${Date.now()}BCP${Math.random().toString(36).slice(2, 8).toUpperCase()}==`;

  const eventLog = {
    eventType: "whatsapp.message_delivered",
    wamid,
    templateId,
    phoneNumber: phoneNumber || "+51 987 654 321",
    renderedBody,
    headerFormat: template.headerFormat,
    mediaUrl: mediaUrl || template.headerMediaUrl || null,
    type: template.type,
    category: template.category,
    status: "DELIVERED",
    credentialsUsed: {
      hasBearer: Boolean(credentials.bearer || process.env.META_BEARER_TOKEN),
      wabaId: credentials.wabaId || process.env.META_WABA_ID || "WABA-BCP-PERU-PROD",
      phoneNumberId: credentials.phoneNumberId || process.env.META_PHONE_NUMBER_ID || "PHONE-ID-51987654321"
    },
    cdpFeedbackEvent: {
      profileIdentity: "bcp_customer_id_94821",
      experienceType: "WhatsApp_Cloud_Outbound",
      campaignInitiative: "INIT-BCP-CAMP-2026-01"
    },
    timestamp: new Date().toISOString()
  };

  await db.collection("whatsapp_logs").insertOne(eventLog).catch(() => {});

  return {
    success: true,
    wamid,
    eventLog,
    renderedPreview: {
      title: template.title,
      headerFormat: template.headerFormat,
      mediaUrl: mediaUrl || template.headerMediaUrl,
      bodyText: renderedBody,
      footerText: template.footer,
      buttons: template.buttons || [],
      carouselCards: template.carouselCards || [],
      flowCta: template.flowCta || null
    }
  };
}

