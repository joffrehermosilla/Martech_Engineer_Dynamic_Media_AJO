import assert from "assert";
import { syncAtlasAndWorkfront } from "../services/workfrontService.mjs";
import { getWhatsAppTemplates, simulateWhatsAppSend } from "../services/metaWhatsAppService.mjs";
import { getInAppTemplates, simulateInAppProposition } from "../services/ajoInAppService.mjs";
import { executeFireflyGenerate, executeCopilotOrchestration, getProviderStatus } from "../services/providerRouter.mjs";
import { renderFlowToHtml, FLOW_TEMPLATES } from "../../flow_studio/generator.mjs";

console.log("🚀 Iniciando suite de pruebas Fase 4: Nuevas Capacidades...");

async function runTests() {
  // 1. Test Sincronización Atlas <-> Workfront (Jerarquía WF)
  console.log("\n[Test 1] Sincronización Bidireccional Atlas ↔ Workfront con Jerarquía");
  const syncResult = await syncAtlasAndWorkfront({ forceHierarchy: "WORKFRONT" });
  assert.strictEqual(syncResult.success, true);
  assert.strictEqual(syncResult.hierarchyRule, "WORKFRONT_PRIORITY (Workfront > Mongo Atlas)");
  assert.ok(syncResult.counts.atlasTotal > 0, "Atlas debe tener registros");
  assert.ok(syncResult.counts.workfrontTotal > 0, "Workfront debe tener registros");
  console.log("  ✓ Sincronización Atlas ↔ Workfront OK:", syncResult.counts);

  // 2. Test WhatsApp Cloud API Templates & Simulation
  console.log("\n[Test 2] Meta WhatsApp Cloud API (Carrusel, Flows, Dinámicos)");
  const waTemplates = await getWhatsAppTemplates();
  assert.ok(waTemplates.length >= 4, "Debe haber al menos 4 plantillas oficiales");
  const carousel = waTemplates.find(t => t.type === "CAROUSEL");
  assert.ok(carousel, "Debe existir plantilla de Carrusel");
  assert.ok(carousel.carouselCards.length >= 2, "Carrusel debe tener al menos 2 tarjetas");

  const sendResult = await simulateWhatsAppSend({
    templateId: "bcp_prestamo_toque_carousel",
    variables: ["Carlos Ramos"],
    credentials: { wabaId: "WABA-TEST", phoneNumberId: "PHONE-TEST" }
  });
  assert.strictEqual(sendResult.success, true);
  assert.ok(sendResult.wamid.startsWith("wamid."), "Debe generar WAMID oficial");
  console.log("  ✓ WhatsApp Cloud API OK. WAMID generado:", sendResult.wamid);

  // 3. Test Adobe Journey Optimizer (AJO) In-App & In-Web (4 Formatos)
  console.log("\n[Test 3] Adobe Journey Optimizer In-App (Banner, Modal, Full Screen, Custom)");
  const inAppTemplates = await getInAppTemplates();
  assert.ok(inAppTemplates.length >= 4, "Debe haber plantillas para los 4 formatos de AJO");
  const layouts = inAppTemplates.map(t => t.layout);
  assert.ok(layouts.includes("BANNER"));
  assert.ok(layouts.includes("MODAL"));
  assert.ok(layouts.includes("FULLSCREEN"));
  assert.ok(layouts.includes("CUSTOM"));

  const inAppSim = await simulateInAppProposition({
    templateId: "ajo_banner_prestamo_toque",
    platform: "MOBILE",
    profileData: { nombre: "Carlos", monto: "S/ 15,000" }
  });
  assert.strictEqual(inAppSim.success, true);
  assert.ok(inAppSim.propositionId.startsWith("prop_ajo_"));
  console.log("  ✓ AJO In-App OK. Proposition ID:", inAppSim.propositionId);

  // 4. Test Adobe Firefly Services & Microsoft Copilot MCP
  console.log("\n[Test 4] Adobe Firefly Services & Microsoft Copilot MCP Listener");
  const fireflyRes = await executeFireflyGenerate("BCP Corporate Banner", { aspectRatio: "16:9" });
  assert.ok(["real", "simulated", "unavailable"].includes(fireflyRes.mode), "Firefly debe informar mode");
  if (fireflyRes.mode === "simulated") {
    // Una simulación nunca se presenta como imagen de Firefly
    assert.strictEqual(fireflyRes.isSimulated, true);
    assert.ok(fireflyRes.imageUrl.startsWith("data:image/svg+xml"), "La vista simulada debe ser local, no una imagen remota");
    assert.notStrictEqual(fireflyRes.metadata.model.startsWith("firefly"), true);
  } else if (fireflyRes.mode === "unavailable") {
    assert.strictEqual(fireflyRes.success, false);
    assert.strictEqual(fireflyRes.imageUrl, null);
  } else {
    assert.strictEqual(fireflyRes.success, true);
    assert.ok(fireflyRes.imageUrl, "Debe retornar URL de imagen generada");
  }
  if (process.env.APP_EXECUTION_MODE === "local") assert.strictEqual(fireflyRes.mode, "simulated");
  assert.deepStrictEqual(fireflyRes.metadata.size, { width: 2688, height: 1536 }, "16:9 debe usar un tamaño admitido por Firefly");

  const copilotRes = await executeCopilotOrchestration("Buscar activos aprobados en DAM");
  assert.strictEqual(copilotRes.success, true);
  assert.strictEqual(copilotRes.mode, "simulated", "Copilot es un stub y debe declararse simulado");
  assert.ok(copilotRes.mcpPayload.suggestedTools.length > 0);
  console.log("  ✓ Firefly & Copilot MCP OK");

  // 5. Test Flow Studio: Render con trazabilidad de caminos y variables CSS de columnas
  console.log("\n[Test 5] Flow Studio Diagram Render & Column Theming");
  const flowHtml = await renderFlowToHtml(FLOW_TEMPLATES.AEM_DYNAMIC_MEDIA_E2E.model, {
    title: "Diagrama Verificado"
  });
  assert.ok(flowHtml.includes("highlightPath"), "HTML debe contener highlightPath");
  assert.ok(flowHtml.includes("--aep:"), "HTML debe contener variables de color de carriles");
  console.log("  ✓ Flow Studio HTML Render OK");

  console.log("\n🎉 ¡TODAS LAS PRUEBAS DE LA FASE 4 PASARON EXITOSAMENTE (5/5)! 🎉\n");
}

runTests().catch(err => {
  console.error("❌ Falló prueba:", err);
  process.exit(1);
});

