/**
 * Adobe Journey Optimizer (AJO) In-App & In-Web Messaging Service
 * Soporta los 4 formatos de AJO:
 * 1. Banner (Superior o Inferior)
 * 2. Modal (Emergente centrado con overlay)
 * 3. Full Screen (Inmersivo)
 * 4. Custom (Editor HTML/CSS con inyección dinámica de tokens)
 * Soporta simulación tanto para Móvil (Banca Móvil BCP) como Web (InWeb Banca por Internet)
 */
import { getDb } from "./storageAdapter.mjs";

export const INAPP_LAYOUTS = ["BANNER", "MODAL", "FULLSCREEN", "CUSTOM"];
export const TARGET_PLATFORMS = ["MOBILE", "WEB"];
export const ANIMATION_EFFECTS = ["FADE", "SLIDE_DOWN", "SLIDE_UP", "POP_BOUNCE"];

export const SEED_INAPP_TEMPLATES = [
  {
    id: "ajo_banner_prestamo_toque",
    name: "ajo_banner_prestamo_toque",
    title: "Banner In-App Préstamo al Toque",
    layout: "BANNER",
    targetPlatform: "MOBILE",
    animation: "SLIDE_DOWN",
    position: "TOP",
    headline: "¡Tienes un Préstamo de S/ 15,000 listo!",
    body: "Desembolso inmediato en tu cuenta BCP a tasa preferencial.",
    imageUrl: "https://images.unsplash.com/photo-1559526324-4b87b5e36e44?w=600&auto=format&fit=crop&q=80",
    ctaText: "Lo quiero",
    ctaUrl: "bcp://app/prestamos/solicitar?promo=toque2026",
    secondaryCta: "Ahora no",
    backgroundColor: "#002A8F",
    textColor: "#FFFFFF",
    badgeText: "EXCLUSIVO BCP"
  },
  {
    id: "ajo_modal_tarjeta_black",
    name: "ajo_modal_tarjeta_black",
    title: "Modal Emergente Tarjeta Visa Infinite BCP",
    layout: "MODAL",
    targetPlatform: "WEB",
    animation: "POP_BOUNCE",
    headline: "Bienvenido al Mundo Exclusive BCP",
    body: "Hola {{nombre}}, tu perfil califica a la Tarjeta Visa Infinite con membresía gratis y 15,000 Millas Benefit de bienvenida.",
    imageUrl: "https://images.unsplash.com/photo-1556742049-0a67e557224f?w=800&auto=format&fit=crop&q=80",
    ctaText: "Aceptar Tarjeta",
    ctaUrl: "https://www.viabcp.com/tarjeta-infinite/confirmar",
    secondaryCta: "Ver términos y condiciones",
    backgroundColor: "#181D26",
    textColor: "#F0F4F8",
    badgeText: "PREAPROBADO"
  },
  {
    id: "ajo_fullscreen_ciberseguridad",
    name: "ajo_fullscreen_ciberseguridad",
    title: "Full Screen Aviso de Seguridad & Clave Digital",
    layout: "FULLSCREEN",
    targetPlatform: "MOBILE",
    animation: "FADE",
    headline: "Protege tu Token Digital BCP",
    body: "Nunca te pediremos tu clave secreta por llamada, SMS o correo. Recuerda que el BCP nunca te enviará enlaces para actualizar tus datos bancarios.",
    imageUrl: "https://images.unsplash.com/photo-1563986768609-322da13575f3?w=1000&auto=format&fit=crop&q=80",
    ctaText: "Entendido, continuar",
    ctaUrl: "bcp://app/home",
    backgroundColor: "#0B0D12",
    textColor: "#FFFFFF",
    badgeText: "SEGURIDAD BCP"
  },
  {
    id: "ajo_custom_inweb_interactive",
    name: "ajo_custom_inweb_interactive",
    title: "Custom HTML/CSS Floating Widget In-Web",
    layout: "CUSTOM",
    targetPlatform: "WEB",
    animation: "SLIDE_UP",
    headline: "Widget Personalizado de Adelanto",
    body: "HTML nativo embebido con estilos CSS corporativos BCP y cálculo reactivo.",
    customHtml: `<div style="padding: 1.5rem; background: linear-gradient(135deg, #002A8F 0%, #00164D 100%); border-radius: 12px; border: 1px solid rgba(255,154,77,0.3); color: white; font-family: sans-serif; box-shadow: 0 12px 30px rgba(0,0,0,0.4);">
  <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
    <span style="background:#FF7800; color:#fff; font-size:11px; font-weight:700; padding:3px 8px; border-radius:4px; text-transform:uppercase;">Oferta InWeb CDP</span>
    <span style="font-size:12px; opacity:0.8;">Vence en 48h</span>
  </div>
  <h3 style="margin:0 0 8px 0; font-size:18px; font-weight:700;">¡Sueldo al instante {{nombre}}!</h3>
  <p style="margin:0 0 14px 0; font-size:13px; opacity:0.9; line-height:1.4;">Adelanta hasta <strong>S/ {{monto}}</strong> con abono directo a tu cuenta de ahorros.</p>
  <div style="display:flex; gap:8px;">
    <a href="https://www.viabcp.com/adelanto" target="_blank" style="background:#FF7800; color:white; padding:8px 16px; border-radius:6px; font-size:13px; font-weight:600; text-decoration:none; display:inline-block;">Abonar Ahora →</a>
    <button onclick="this.closest('.inapp-widget-root').remove()" style="background:transparent; border:1px solid rgba(255,255,255,0.3); color:white; padding:8px 12px; border-radius:6px; font-size:13px; cursor:pointer;">Cerrar</button>
  </div>
</div>`,
    ctaText: "Abonar Ahora",
    ctaUrl: "https://www.viabcp.com/adelanto"
  }
];

export async function getInAppTemplates() {
  const db = await getDb();
  let templates = await db.collection("ajo_inapp_templates").find({}).toArray();
  if (templates.length === 0) {
    await db.collection("ajo_inapp_templates").insertMany(SEED_INAPP_TEMPLATES);
    templates = SEED_INAPP_TEMPLATES;
  }
  return templates;
}

export async function saveInAppTemplate(templateData) {
  const db = await getDb();
  const id = templateData.id || `ajo_inapp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const doc = {
    ...templateData,
    id,
    updatedAt: new Date().toISOString()
  };

  const existing = await db.collection("ajo_inapp_templates").findOne({ id });
  if (existing) {
    await db.collection("ajo_inapp_templates").updateOne({ id }, { $set: doc });
  } else {
    doc.createdAt = new Date().toISOString();
    await db.collection("ajo_inapp_templates").insertOne(doc);
  }

  return { success: true, template: doc };
}

export async function simulateInAppProposition(params) {
  const { templateId, profileData = {}, platform = "MOBILE" } = params;
  const db = await getDb();
  const template = await db.collection("ajo_inapp_templates").findOne({ id: templateId }) || SEED_INAPP_TEMPLATES.find(t => t.id === templateId);

  if (!template) throw new Error(`Plantilla In-App '${templateId}' no encontrada.`);

  // Inyectar datos del perfil CDP en el texto
  let renderedHeadline = template.headline || "";
  let renderedBody = template.body || "";
  let renderedCustomHtml = template.customHtml || "";

  Object.entries(profileData).forEach(([key, val]) => {
    const rx = new RegExp(`\\{\\{${key}\\}\\}`, "g");
    renderedHeadline = renderedHeadline.replace(rx, val);
    renderedBody = renderedBody.replace(rx, val);
    renderedCustomHtml = renderedCustomHtml.replace(rx, val);
  });

  const propositionId = `prop_ajo_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  const logEntry = {
    eventType: "ajo.inapp.proposition_displayed",
    propositionId,
    templateId,
    platform: platform || template.targetPlatform,
    layout: template.layout,
    profileId: profileData.profileId || "profile_bcp_94811",
    timestamp: new Date().toISOString()
  };

  await db.collection("ajo_inapp_logs").insertOne(logEntry).catch(() => {});

  return {
    success: true,
    propositionId,
    rendered: {
      ...template,
      headline: renderedHeadline,
      body: renderedBody,
      customHtml: renderedCustomHtml,
      platform: platform || template.targetPlatform
    }
  };
}

