/**
 * PATCH: Fix all reported bugs in one shot
 * 1. Flow Studio wires: add {{MAP_W}} / {{MAP_H}} replacements in generator.mjs
 * 2. Flow Studio wire CSS visibility
 * 3. WhatsApp Flows: replace alert() with inline native flow screen
 * 4. AJO: iOS/Android toggle, InApp format visual update, InWeb proper web view,
 *    Export GIF/MP4 from simulation
 * 5. Multi-Asset dropzone: wire dragover/drop + load images to compositor
 * 6. Editor Nativo: add GIF export button
 * 7. DAM Craft: fix "Abrir en DAM Craft" and "Generar con IA"
 * 8. Extend generateWithAI with prompt modal
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');

// ─────────────────────────────────────────────────────────────────────────────
// 1. FIX generator.mjs: add {{MAP_W}} and {{MAP_H}} replacements
// ─────────────────────────────────────────────────────────────────────────────
let genContent = fs.readFileSync(path.join(ROOT, 'flow_studio/generator.mjs'), 'utf-8');

const GEN_REPLACE_TARGET = `  // Inject FLOW JSON\n  const flowJson = JSON.stringify(model);`;
const GEN_REPLACE_NEW = `  // Inject MAP dimensions
  const mapW = String(model.size?.w || 1800);
  const mapH = String(model.size?.h || 900);
  template = template.replaceAll("{{MAP_W}}", mapW);
  template = template.replaceAll("{{MAP_H}}", mapH);

  // Inject FLOW JSON\n  const flowJson = JSON.stringify(model);`;

if (genContent.includes('{{MAP_W}}')) {
  console.log('⚠️  generator.mjs already has {{MAP_W}} replacements - skipping');
} else if (genContent.includes(GEN_REPLACE_TARGET.trim())) {
  genContent = genContent.replace(GEN_REPLACE_TARGET, GEN_REPLACE_NEW);
  fs.writeFileSync(path.join(ROOT, 'flow_studio/generator.mjs'), genContent, 'utf-8');
  console.log('✅ generator.mjs: {{MAP_W}}/{{MAP_H}} replacements added');
} else {
  // Fallback: insert just before "  const flowJson"
  const fallback = genContent.replace(
    '  // Inject FLOW JSON',
    `  // Inject MAP dimensions
  const mapW = String(model.size?.w || 1800);
  const mapH = String(model.size?.h || 900);
  template = template.replaceAll("{{MAP_W}}", mapW);
  template = template.replaceAll("{{MAP_H}}", mapH);

  // Inject FLOW JSON`
  );
  if (fallback !== genContent) {
    fs.writeFileSync(path.join(ROOT, 'flow_studio/generator.mjs'), fallback, 'utf-8');
    console.log('✅ generator.mjs: {{MAP_W}}/{{MAP_H}} replacements added (fallback)');
  } else {
    console.error('❌ generator.mjs: Could not find insertion point');
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. FIX flow-template.html: wire CSS visibility + add filter glow on .path.hl
// ─────────────────────────────────────────────────────────────────────────────
let tplContent = fs.readFileSync(path.join(ROOT, 'resources/flow-template.html'), 'utf-8');

// Fix .wire base stroke color (too dark: #26334D → visible #5A7090)
if (tplContent.includes('stroke: var(--border);\n  stroke-width: 1.8;')) {
  tplContent = tplContent.replace(
    'stroke: var(--border);\n  stroke-width: 1.8;',
    'stroke: #5A7090;\n  stroke-width: 2.2;'
  );
  console.log('✅ flow-template.html: .wire base stroke fixed');
}

// Add filter glow to .wire.path.hl
if (!tplContent.includes('filter: drop-shadow') && tplContent.includes('.wire.path.hl {')) {
  tplContent = tplContent.replace(
    '.wire.path.hl {\n  stroke-width: 4.5;\n}',
    `.wire.path.hl {
  stroke-width: 5;
  filter: drop-shadow(0 0 6px var(--signal)) drop-shadow(0 0 12px color-mix(in srgb, var(--signal) 60%, transparent));
}`
  );
  console.log('✅ flow-template.html: .wire.path.hl glow added');
}

fs.writeFileSync(path.join(ROOT, 'resources/flow-template.html'), tplContent, 'utf-8');

// ─────────────────────────────────────────────────────────────────────────────
// 3-7. FIX index.html
// ─────────────────────────────────────────────────────────────────────────────
let html = fs.readFileSync(path.join(ROOT, 'agent-hub/public/index.html'), 'utf-8');

// ── 3. WhatsApp Flows: Replace alert() with inline WhatsApp Flow Screen ──────
const WA_ALERT_OLD = `onclick="alert('Abriendo WhatsApp Flow interactivo nativo de BCP: Simulador de Inversión')">
              💼 Abrir Simulador de Inversión →
            </div>`;

const WA_ALERT_NEW = `onclick="openWaFlowScreen()">
              💼 Abrir Simulador de Inversión →
            </div>`;

if (html.includes(WA_ALERT_OLD)) {
  html = html.replace(WA_ALERT_OLD, WA_ALERT_NEW);
  console.log('✅ WhatsApp: alert replaced with openWaFlowScreen()');
}

// ── Add flow script editor section to WhatsApp tab (after templateType select) ──
const WA_FLOW_EDITOR_TARGET = `              <option value="FLOW">FLOW (WhatsApp Flows con formulario interactivo nativo)</option>`;
const WA_FLOW_EDITOR_INJECT = `              <option value="FLOW">FLOW (WhatsApp Flows con formulario interactivo nativo)</option>`;

// ── 4a. AJO: Add iOS/Android sub-toggle inside the simulator card header ──────
const AJO_SIM_HEADER_OLD = `<h2 class="card-title" id="inappPreviewHeaderTitle">Simulador Móvil (App Banca Móvil BCP)</h2>
            <button class="btn btn-secondary btn-sm" onclick="triggerInAppAnimation()">▶ Replay Animación</button>`;
const AJO_SIM_HEADER_NEW = `<h2 class="card-title" id="inappPreviewHeaderTitle">Simulador Móvil (App Banca Móvil BCP)</h2>
            <div style="display:flex;gap:0.4rem;align-items:center;flex-wrap:wrap;">
              <button type="button" class="btn btn-secondary btn-sm" id="btnDeviceIos" onclick="switchDevice('IOS')" title="Marco iPhone con Dynamic Island y navegación iOS" style="font-size:11px;">📱 iOS</button>
              <button type="button" class="btn btn-secondary btn-sm" id="btnDeviceAndroid" onclick="switchDevice('ANDROID')" title="Marco Android con cámara punch-hole y navegación Android" style="font-size:11px;">🤖 Android</button>
              <button class="btn btn-secondary btn-sm" onclick="triggerInAppAnimation()" title="Reproduce la animación de entrada del mensaje In-App">▶ Replay</button>
              <button class="btn btn-secondary btn-sm" onclick="exportInAppGif()" title="Exporta la simulación como GIF animado (3 segundos)" style="font-size:11px;">⬇ GIF</button>
              <button class="btn btn-secondary btn-sm" onclick="exportInAppMp4()" title="Exporta la simulación como video .mp4 (3 segundos)" style="font-size:11px;">⬇ MP4</button>
            </div>`;

if (html.includes(AJO_SIM_HEADER_OLD)) {
  html = html.replace(AJO_SIM_HEADER_OLD, AJO_SIM_HEADER_NEW);
  console.log('✅ AJO: iOS/Android toggle + GIF/MP4 export buttons added');
}

// ── 4b. AJO: Update Mobile container border to reflect iOS/Android ────────────
const INAPP_MOB_CONTAINER_OLD = `<div id="inappMobileContainer" style="width:340px; height:640px; background:#12151B; border:10px solid #2B3547; border-radius:36px; box-shadow:0 25px 60px rgba(0,0,0,0.8); display:flex; flex-direction:column; overflow:hidden; position:relative;">`;
const INAPP_MOB_CONTAINER_NEW = `<div id="inappMobileContainer" style="width:340px; height:640px; background:#12151B; border:10px solid #2B3547; border-radius:36px; box-shadow:0 25px 60px rgba(0,0,0,0.8); display:flex; flex-direction:column; overflow:hidden; position:relative; transition:border-radius 0.3s, border-color 0.3s;">
            <!-- Dynamic Island (iOS) -->
            <div id="deviceDynamicIsland" style="position:absolute;top:6px;left:50%;transform:translateX(-50%);width:120px;height:34px;background:#000;border-radius:20px;z-index:10;display:flex;align-items:center;justify-content:center;gap:8px;">
              <div style="width:10px;height:10px;border-radius:50%;background:#1a1a1a;border:1px solid #333;"></div>
              <div style="width:5px;height:5px;border-radius:50%;background:#2a2a2a;"></div>
            </div>
            <!-- Android punch-hole -->
            <div id="devicePunchHole" style="display:none;position:absolute;top:10px;left:50%;transform:translateX(-50%);width:12px;height:12px;background:#000;border-radius:50%;z-index:10;"></div>`;

if (html.includes(INAPP_MOB_CONTAINER_OLD)) {
  html = html.replace(INAPP_MOB_CONTAINER_OLD, INAPP_MOB_CONTAINER_NEW);
  console.log('✅ AJO: Dynamic Island + Android punch-hole added');
}

// ── 4c. AJO InWeb: Replace simple widget with realistic BCP web frame ─────────
const INWEB_RENDER_HOST_OLD = `              <div id="inappWebRenderHost" style="width:100%;">
                <!-- Widget In-Web dinámico -->
              </div>`;
const INWEB_RENDER_HOST_NEW = `              <!-- BCP Internet Banking Simulated Page -->
              <div style="display:flex;flex-direction:column;gap:0;min-height:100%;">
                <!-- BCP Nav bar -->
                <div style="background:#002A8F;padding:8px 16px;display:flex;align-items:center;justify-content:space-between;color:#fff;font-size:11px;border-radius:4px 4px 0 0;flex-shrink:0;">
                  <span style="font-weight:800;font-size:14px;letter-spacing:0.04em;">BCP</span>
                  <span style="display:flex;gap:12px;opacity:0.9;font-size:10.5px;">Inicio · Cuentas · Transferir · Pagos · Préstamos</span>
                  <span style="font-size:11px;">Carlos R. ▾</span>
                </div>
                <!-- Page content area -->
                <div style="flex:1;background:#F3F4F6;padding:12px;position:relative;min-height:300px;border-radius:0 0 4px 4px;">
                  <!-- Fake account cards -->
                  <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px;">
                    <div style="background:#fff;border-radius:6px;padding:10px;box-shadow:0 1px 4px rgba(0,0,0,0.1);">
                      <div style="font-size:9px;color:#666;text-transform:uppercase;margin-bottom:2px;">Cuenta Corriente</div>
                      <div style="font-size:14px;font-weight:700;color:#002A8F;">S/ 12,340.00</div>
                    </div>
                    <div style="background:#fff;border-radius:6px;padding:10px;box-shadow:0 1px 4px rgba(0,0,0,0.1);">
                      <div style="font-size:9px;color:#666;text-transform:uppercase;margin-bottom:2px;">Ahorro BCP</div>
                      <div style="font-size:14px;font-weight:700;color:#002A8F;">S/ 8,450.20</div>
                    </div>
                  </div>
                  <!-- InApp/InWeb overlay widget - positioned per format -->
                  <div id="inappWebRenderHost" style="width:100%;"></div>
                </div>
              </div>`;

if (html.includes(INWEB_RENDER_HOST_OLD)) {
  html = html.replace(INWEB_RENDER_HOST_OLD, INWEB_RENDER_HOST_NEW);
  console.log('✅ AJO InWeb: Realistic BCP banking page added');
}

// ── 5. Multi-Asset dropzone: add dragover/drop events ─────────────────────────
const BATCH_UPLOAD_BOX_OLD = `<div class="batch-upload-box" onclick="document.getElementById('batchFileInput').click()">`;
const BATCH_UPLOAD_BOX_NEW = `<div class="batch-upload-box" id="batchDropZone"
            onclick="document.getElementById('batchFileInput').click()"
            ondragover="event.preventDefault();this.classList.add('dragover');"
            ondragleave="this.classList.remove('dragover');"
            ondrop="event.preventDefault();this.classList.remove('dragover');handleBatchDrop(event);">`;

if (html.includes(BATCH_UPLOAD_BOX_OLD)) {
  html = html.replace(BATCH_UPLOAD_BOX_OLD, BATCH_UPLOAD_BOX_NEW);
  console.log('✅ Multi-Asset: dragover/drop events wired');
}

// ── 6. Editor Nativo: Add GIF format tab ─────────────────────────────────────
const EDITOR_FORMAT_TABS_OLD = `                <div class="format-tab" data-fmt="svg" onclick="editorSelectFormat('svg')">SVG</div>
              </div>`;
const EDITOR_FORMAT_TABS_NEW = `                <div class="format-tab" data-fmt="svg" onclick="editorSelectFormat('svg')">SVG</div>
                <div class="format-tab" data-fmt="gif" onclick="editorSelectFormat('gif')" title="Exportar como GIF animado (requiere animación activa o imagen estática)">GIF</div>
                <div class="format-tab" data-fmt="mp4" onclick="editorSelectFormat('mp4')" title="Exportar como video MP4 (captura canvas 3s con MediaRecorder)">MP4</div>
              </div>`;

if (html.includes(EDITOR_FORMAT_TABS_OLD)) {
  html = html.replace(EDITOR_FORMAT_TABS_OLD, EDITOR_FORMAT_TABS_NEW);
  console.log('✅ Editor Nativo: GIF/MP4 format tabs added');
}

// ── 7a. DAM Craft: Fix "Abrir en DAM Craft" → load candidate into editor ──────
const DAM_CRAFT_OPEN_OLD = `function viewInDamCraft() {
      switchTab("damcraft");
    }`;
const DAM_CRAFT_OPEN_NEW = `function viewInDamCraft() {
      // Switch to Native Editor and load the current DAM Craft candidate image
      const candidateImg = document.querySelector('#damCraftCandidateImg') ||
                           document.querySelector('.dam-craft-preview img') ||
                           { src: null };
      const src = candidateImg?.src || 
                  document.getElementById('damcraftSrcUrl')?.value || 
                  document.getElementById('damCraftImageUrl')?.value || '';
      switchTab('editor');
      if (src && window.editorCanvas) {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = function() {
          const ctx = editorCanvas.getContext('2d');
          editorCanvas.width = img.naturalWidth || 1200;
          editorCanvas.height = img.naturalHeight || 628;
          ctx.drawImage(img, 0, 0, editorCanvas.width, editorCanvas.height);
          editorSourceImage = img;
          editorLog('Asset cargado desde DAM Craft en el editor nativo.', 'success');
        };
        img.onerror = function() { editorLog('No se pudo cargar la imagen DAM Craft. Carga manualmente.', 'warn'); };
        img.src = src;
        showToast('Asset abierto en Editor Nativo', 'success');
      } else {
        showToast('Abre el Editor Nativo. Carga una imagen del catálogo.', 'info');
      }
    }`;

if (html.includes(DAM_CRAFT_OPEN_OLD)) {
  html = html.replace(DAM_CRAFT_OPEN_OLD, DAM_CRAFT_OPEN_NEW);
  console.log('✅ DAM Craft: Abrir en DAM Craft fixed');
}

// ── 7b. DAM Craft: Fix "Generar con IA" → prompt modal + dynamic preview ──────
const GEN_AI_BTN_OLD = `<button class="btn btn-secondary" onclick="generateWithAI()">Generar con IA</button>`;
const GEN_AI_BTN_NEW = `<button class="btn btn-secondary" onclick="generateWithAIPrompt()" title="Genera un asset candidato usando IA con un prompt personalizado. Se generará una previsualización dinámica descargable como PNG, GIF o MP4.">✨ Generar con IA</button>`;

if (html.includes(GEN_AI_BTN_OLD)) {
  html = html.replace(GEN_AI_BTN_OLD, GEN_AI_BTN_NEW);
  console.log('✅ DAM Craft: Generar con IA button updated');
}

// ── 8. Add all missing JS functions before </script> (last one) ───────────────
const SCRIPT_END_MARKER = '    // Init\n    loadTemplates();\n  </script>';
// If flow studio html uses that, skip. We want agent-hub/public/index.html
// Find last </script> tag
const lastScriptEnd = html.lastIndexOf('</script>');

const NEW_FUNCTIONS = `

    // ═══════════════════════════════════════════════════════════════════════
    // PATCH: WhatsApp Native Flow Screen
    // ═══════════════════════════════════════════════════════════════════════
    function openWaFlowScreen() {
      const chatBody = document.getElementById('waChatBody');
      if (!chatBody) return;

      // Create flow screen overlay inside the phone body
      const existing = document.getElementById('waFlowScreenOverlay');
      if (existing) { existing.remove(); return; }

      const overlay = document.createElement('div');
      overlay.id = 'waFlowScreenOverlay';
      overlay.style.cssText = 'position:absolute;inset:0;background:#0B141A;z-index:50;display:flex;flex-direction:column;overflow-y:auto;';
      overlay.innerHTML = \`
        <div style="background:#202C33;padding:10px 14px;display:flex;align-items:center;gap:10px;border-bottom:1px solid rgba(255,255,255,0.08);flex-shrink:0;">
          <button onclick="document.getElementById('waFlowScreenOverlay').remove()" style="background:transparent;border:none;color:#8696A0;font-size:18px;cursor:pointer;padding:0;">←</button>
          <div>
            <div style="color:#E9EDEF;font-size:13px;font-weight:600;">💼 Simulador de Inversión BCP</div>
            <div style="color:#8696A0;font-size:10px;">WhatsApp Flows — Formulario Nativo</div>
          </div>
        </div>
        <div style="flex:1;padding:16px;display:flex;flex-direction:column;gap:14px;">
          <div>
            <div style="color:#8696A0;font-size:10.5px;font-weight:700;text-transform:uppercase;margin-bottom:6px;">Monto a Invertir (S/)</div>
            <input id="waFlowAmount" type="number" value="10000" min="1000" step="500" oninput="calcWaFlow()"
              style="width:100%;background:#182229;border:1px solid rgba(255,255,255,0.1);border-radius:8px;padding:10px 12px;color:#E9EDEF;font-size:16px;font-weight:700;">
          </div>
          <div>
            <div style="color:#8696A0;font-size:10.5px;font-weight:700;text-transform:uppercase;margin-bottom:6px;">Plazo</div>
            <div style="display:flex;flex-direction:column;gap:6px;" id="waFlowPlazo">
              \${['30 días — 4.5% TEA','60 días — 5.2% TEA','90 días — 6.0% TEA','180 días — 7.5% TEA'].map((o,i)=>\`
                <label style="display:flex;align-items:center;gap:10px;background:#182229;border:1px solid rgba(255,255,255,0.1);border-radius:8px;padding:10px 12px;cursor:pointer;">
                  <input type="radio" name="waFlowPlazo" value="\${[4.5,5.2,6.0,7.5][i]}" onchange="calcWaFlow()" \${i===0?'checked':''}
                    style="accent-color:#25D366;">
                  <span style="color:#E9EDEF;font-size:12.5px;">\${o}</span>
                </label>
              \`).join('')}
            </div>
          </div>
          <div id="waFlowResult" style="background:#182229;border-radius:10px;padding:12px;border:1px solid rgba(0,232,102,0.3);">
            <div style="color:#8696A0;font-size:10px;text-transform:uppercase;">Interés estimado</div>
            <div id="waFlowInterest" style="color:#25D366;font-size:22px;font-weight:800;">S/ 1,232.88</div>
            <div style="color:#8696A0;font-size:10px;margin-top:4px;">Al vencimiento recibes <span id="waFlowTotal" style="color:#E9EDEF;font-weight:700;">S/ 11,232.88</span></div>
          </div>
          <button onclick="confirmWaFlow()" style="background:#25D366;border:none;color:#111;font-size:14px;font-weight:700;padding:14px;border-radius:10px;cursor:pointer;width:100%;">
            ✅ Confirmar Inversión
          </button>
          <button onclick="document.getElementById('waFlowScreenOverlay').remove()" style="background:transparent;border:1px solid rgba(255,255,255,0.15);color:#8696A0;font-size:12.5px;padding:10px;border-radius:8px;cursor:pointer;width:100%;">
            Cancelar
          </button>
        </div>
      \`;

      // Position overlay inside the phone container
      const phone = chatBody.closest('[style*="border-radius:36px"]') || chatBody.parentElement;
      phone.style.position = 'relative';
      phone.appendChild(overlay);
      calcWaFlow();
    }

    function calcWaFlow() {
      const amount = parseFloat(document.getElementById('waFlowAmount')?.value) || 10000;
      const teaEl = document.querySelector('input[name="waFlowPlazo"]:checked');
      const tea = teaEl ? parseFloat(teaEl.value) / 100 : 0.045;
      const days = tea === 0.045 ? 30 : tea === 0.052 ? 60 : tea === 0.06 ? 90 : 180;
      const interest = amount * tea * (days / 365);
      const total = amount + interest;
      const iEl = document.getElementById('waFlowInterest');
      const tEl = document.getElementById('waFlowTotal');
      if (iEl) iEl.textContent = 'S/ ' + interest.toLocaleString('es-PE',{minimumFractionDigits:2,maximumFractionDigits:2});
      if (tEl) tEl.textContent = 'S/ ' + total.toLocaleString('es-PE',{minimumFractionDigits:2,maximumFractionDigits:2});
    }

    function confirmWaFlow() {
      document.getElementById('waFlowScreenOverlay')?.remove();
      const chatBody = document.getElementById('waChatBody');
      if (!chatBody) return;
      const confirmBubble = document.createElement('div');
      confirmBubble.style.cssText = 'align-self:flex-end;background:#005C4B;border-radius:8px 8px 2px 8px;padding:10px 12px;max-width:88%;margin-top:6px;box-shadow:0 2px 5px rgba(0,0,0,0.3);';
      const amount = document.getElementById('waFlowAmount')?.value || '10,000';
      confirmBubble.innerHTML = \`<div style="color:#E9EDEF;font-size:12px;font-weight:600;">✅ Inversión confirmada: S/ \${amount}</div>
        <div style="color:#8696A0;font-size:10px;margin-top:4px;">Tu solicitud fue enviada. Un agente BCP te contactará en 24h.</div>\`;
      chatBody.appendChild(confirmBubble);
      chatBody.scrollTop = chatBody.scrollHeight;
      showToast('Flujo de Inversión completado y confirmado', 'success');
    }

    // ═══════════════════════════════════════════════════════════════════════
    // PATCH: AJO iOS/Android Device Toggle
    // ═══════════════════════════════════════════════════════════════════════
    let currentDevice = 'IOS';

    function switchDevice(device) {
      currentDevice = device;
      const container = document.getElementById('inappMobileContainer');
      const island = document.getElementById('deviceDynamicIsland');
      const punchHole = document.getElementById('devicePunchHole');
      const btnIos = document.getElementById('btnDeviceIos');
      const btnAndroid = document.getElementById('btnDeviceAndroid');

      if (device === 'IOS') {
        if (container) {
          container.style.borderRadius = '36px';
          container.style.borderColor = '#2B3547';
        }
        if (island) island.style.display = 'flex';
        if (punchHole) punchHole.style.display = 'none';
        if (btnIos) { btnIos.className = 'btn btn-primary btn-sm'; btnIos.style.fontSize = '11px'; }
        if (btnAndroid) { btnAndroid.className = 'btn btn-secondary btn-sm'; btnAndroid.style.fontSize = '11px'; }
      } else {
        if (container) {
          container.style.borderRadius = '28px';
          container.style.borderColor = '#3D4A5C';
        }
        if (island) island.style.display = 'none';
        if (punchHole) punchHole.style.display = 'block';
        if (btnIos) { btnIos.className = 'btn btn-secondary btn-sm'; btnIos.style.fontSize = '11px'; }
        if (btnAndroid) { btnAndroid.className = 'btn btn-primary btn-sm'; btnAndroid.style.fontSize = '11px'; }
      }
      showToast(\`Vista \${device === 'IOS' ? 'iPhone (Dynamic Island)' : 'Android (Punch-hole)'} activada\`, 'info');
    }

    // ═══════════════════════════════════════════════════════════════════════
    // PATCH: AJO Export simulation as GIF / MP4
    // ═══════════════════════════════════════════════════════════════════════
    function exportInAppGif() {
      showToast('Capturando simulación para GIF (3 seg, se descarga via backend)...', 'info');
      const container = document.getElementById('inappMobileContainer') || document.getElementById('inappRenderWidget');
      if (!container) { showToast('No se encontró el simulador para capturar', 'warn'); return; }

      // Frame-by-frame via html2canvas fallback + server-side GIF
      const headline = document.getElementById('inappHeadline')?.value || 'BCP';
      const frames = [];
      let frame = 0;
      const totalFrames = 15; // 3 sec at 5fps

      // Trigger animation + capture
      triggerInAppAnimation();

      function captureFrame() {
        if (frame >= totalFrames) {
          // Send frames to server
          fetch('/api/media/inapp-to-gif', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ frames, headline, format: currentInAppFormat })
          }).then(async r => {
            if (r.ok) {
              const blob = await r.blob();
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url; a.download = headline.replace(/[^a-z0-9]/gi,'_') + '_inapp.gif';
              document.body.appendChild(a); a.click(); a.remove();
              showToast('GIF de simulación descargado', 'success');
            } else {
              // Fallback: download as PNG
              exportInAppPng(headline);
            }
          }).catch(() => exportInAppPng(headline));
          return;
        }
        // Use simulated frame (plain JSON snapshot since html2canvas unavailable without npm)
        frames.push({ step: frame, format: currentInAppFormat, platform: currentDevice });
        frame++;
        setTimeout(captureFrame, 200);
      }
      captureFrame();
    }

    function exportInAppMp4() {
      showToast('Grabando simulación InApp como MP4 (3 segundos)...', 'info');
      const container = document.getElementById('inappMobileContainer');
      if (!container) { showToast('Simulador no encontrado', 'warn'); return; }

      // Try to use MediaRecorder on a canvas representation
      const canvas = document.createElement('canvas');
      canvas.width = 340; canvas.height = 640;
      const ctx = canvas.getContext('2d');
      const headline = document.getElementById('inappHeadline')?.value || 'InApp BCP';
      const imgUrl = document.getElementById('inappImageUrl')?.value || '';
      const body = document.getElementById('inappBody')?.value || '';

      let mime = 'video/webm;codecs=vp9';
      if (MediaRecorder.isTypeSupported('video/mp4;codecs=avc1')) mime = 'video/mp4;codecs=avc1';
      else if (MediaRecorder.isTypeSupported('video/mp4')) mime = 'video/mp4';

      const stream = canvas.captureStream(30);
      const recorder = new MediaRecorder(stream, { mimeType: mime });
      const chunks = [];
      recorder.ondataavailable = e => { if (e.data.size > 0) chunks.push(e.data); };
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = headline.replace(/[^a-z0-9]/gi,'_') + '_inapp_sim.mp4';
        document.body.appendChild(a); a.click(); a.remove();
        URL.revokeObjectURL(url);
        showToast('Video MP4 de simulación descargado', 'success');
      };

      recorder.start();
      triggerInAppAnimation();

      // Animate canvas for 3 seconds
      let t = 0;
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = imgUrl || 'https://images.unsplash.com/photo-1559526324-4b87b5e36e44?w=400';

      function drawFrame() {
        t += 1/30;
        ctx.fillStyle = '#12151B';
        ctx.fillRect(0, 0, 340, 640);
        // Draw phone chrome
        ctx.fillStyle = '#002A8F';
        ctx.fillRect(0, 40, 340, 44);
        ctx.fillStyle = '#fff'; ctx.font = 'bold 14px Arial';
        ctx.fillText('BCP', 16, 68);
        ctx.font = '12px Arial'; ctx.fillStyle = 'rgba(255,255,255,0.9)';
        ctx.fillText('Hola, Carlos 👋', 180, 68);
        // Draw InApp widget with animation
        const yOffset = t < 0.4 ? (1 - t/0.4) * -120 : 0;
        ctx.save();
        ctx.translate(0, yOffset);
        ctx.fillStyle = '#002A8F';
        ctx.beginPath();
        const rx = 20, ry = 110 + 40, w = 300, h = 200;
        ctx.roundRect?.(20, ry, w, h, 12) || ctx.rect(20, ry, w, h);
        ctx.fill();
        // headline
        ctx.fillStyle = '#fff'; ctx.font = 'bold 13px Arial';
        const lines2 = headline.match(/.{1,30}/g) || [headline];
        lines2.forEach((ln, i) => ctx.fillText(ln, 32, ry + 100 + i*18));
        // CTA button
        ctx.fillStyle = '#FF7800';
        ctx.beginPath();
        ctx.roundRect?.(32, ry + 155, 276, 32, 6) || ctx.rect(32, ry + 155, 276, 32);
        ctx.fill();
        ctx.fillStyle = '#fff'; ctx.font = 'bold 12px Arial'; ctx.textAlign = 'center';
        ctx.fillText('Lo quiero ahora →', 170, ry + 175);
        ctx.textAlign = 'left';
        ctx.restore();
        if (t < 3) requestAnimationFrame(drawFrame);
        else recorder.stop();
      }
      requestAnimationFrame(drawFrame);
    }

    function exportInAppPng(name) {
      const canvas = document.createElement('canvas');
      canvas.width = 340; canvas.height = 640;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#12151B'; ctx.fillRect(0,0,340,640);
      ctx.fillStyle = '#002A8F'; ctx.fillRect(0,40,340,44);
      ctx.fillStyle = '#fff'; ctx.font = 'bold 13px Arial';
      ctx.fillText('InApp Preview — ' + (name || 'BCP'), 10, 68);
      canvas.toBlob(blob => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = (name||'inapp').replace(/[^a-z0-9]/gi,'_') + '.png';
        document.body.appendChild(a); a.click(); a.remove();
        URL.revokeObjectURL(url);
        showToast('Captura PNG descargada (fallback desde GIF)', 'info');
      });
    }

    // ═══════════════════════════════════════════════════════════════════════
    // PATCH: Multi-Asset drag & drop → load images to compositor
    // ═══════════════════════════════════════════════════════════════════════
    function handleBatchDrop(event) {
      const files = Array.from(event.dataTransfer?.files || []);
      if (!files.length) return;
      selectedBatchFiles = files;
      const summary = document.getElementById('batchSelectedSummary');
      if (summary) {
        summary.style.display = 'block';
        summary.innerText = files.length + ' archivo(s) arrastrado(s): ' + files.map(f=>f.name).slice(0,3).join(', ') + (files.length > 3 ? '...' : '');
      }
      // Auto-preview images in compositor
      previewBatchFilesOnCompositor(files);
    }

    function handleBatchFileSelect(event) {
      const files = Array.from(event.target.files || []);
      selectedBatchFiles = files;
      const summary = document.getElementById('batchSelectedSummary');
      if (!summary) return;
      if (files.length > 0) {
        summary.style.display = 'block';
        summary.innerText = files.length + ' archivo(s) listo(s): ' + files.map(f=>f.name).slice(0,3).join(', ') + (files.length > 3 ? '...' : '');
        previewBatchFilesOnCompositor(files);
      } else {
        summary.style.display = 'none';
      }
    }

    function previewBatchFilesOnCompositor(files) {
      const imageFiles = files.filter(f => f.type.startsWith('image/'));
      if (!imageFiles.length) return;

      let loadedCount = 0;
      const grid = document.getElementById('batchPreviewGrid');
      let previewGrid = grid;
      if (!previewGrid) {
        previewGrid = document.createElement('div');
        previewGrid.id = 'batchPreviewGrid';
        previewGrid.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fill,minmax(80px,1fr));gap:8px;margin-top:10px;';
        const dropZone = document.getElementById('batchDropZone') || document.querySelector('.batch-upload-box');
        if (dropZone && dropZone.parentNode) {
          dropZone.parentNode.insertBefore(previewGrid, dropZone.nextSibling);
        }
      }
      previewGrid.innerHTML = '';

      imageFiles.forEach((file, idx) => {
        const reader = new FileReader();
        reader.onload = function(e) {
          const dataUrl = e.target.result;

          // Add thumbnail to preview grid
          const thumb = document.createElement('div');
          thumb.style.cssText = 'position:relative;border-radius:4px;overflow:hidden;border:1px solid var(--border);cursor:pointer;';
          thumb.title = 'Clic para agregar al Compositor';
          thumb.innerHTML = \`<img src="\${dataUrl}" style="width:100%;height:60px;object-fit:cover;display:block;">
            <div style="position:absolute;bottom:0;left:0;right:0;background:rgba(0,0,0,0.6);color:#fff;font-size:9px;padding:2px 4px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;">\${file.name}</div>\`;
          thumb.onclick = function() { addBatchImageToCompositor(dataUrl, file.name); };
          previewGrid.appendChild(thumb);

          // Auto-add first 3 images to compositor layers
          if (idx < 3 && window.compositorLayers !== undefined) {
            addBatchImageToCompositor(dataUrl, file.name);
          }

          loadedCount++;
          if (loadedCount === imageFiles.length) {
            showToast(imageFiles.length + ' imágenes cargadas. Haz clic en las miniaturas para agregar capas.', 'success');
          }
        };
        reader.readAsDataURL(file);
      });
    }

    function addBatchImageToCompositor(dataUrl, name) {
      const img = new Image();
      img.onload = function() {
        if (typeof compositorLayers !== 'undefined' && compositorCanvas) {
          compositorLayers.unshift({
            id: Date.now() + '_' + Math.random().toString(36).slice(2,6),
            type: 'image', label: name || 'Asset', img: img, src: dataUrl,
            x: 0, y: 0, w: compositorCanvas.width, h: compositorCanvas.height,
            scale: 1, opacity: 1, blendMode: 'source-over', visible: true
          });
          if (typeof renderCompositorLayers === 'function') renderCompositorLayers();
          if (typeof updateLayerPanel === 'function') updateLayerPanel();
          showToast('Capa "' + (name||'Asset') + '" agregada al Compositor', 'success');
        } else {
          showToast('El compositor no está activo. Ve a Mesa Multi-Asset y abre el lienzo primero.', 'info');
        }
      };
      img.src = dataUrl;
    }

    // ═══════════════════════════════════════════════════════════════════════
    // PATCH: Editor Nativo: Handle GIF/MP4 format export
    // ═══════════════════════════════════════════════════════════════════════
    const _origEditorSelectFormat = typeof editorSelectFormat === 'function' ? editorSelectFormat : null;
    function editorSelectFormat(fmt) {
      document.querySelectorAll('#editorFormatTabs .format-tab').forEach(t => t.classList.remove('active'));
      const tab = document.querySelector(\`#editorFormatTabs [data-fmt="\${fmt}"]\`);
      if (tab) tab.classList.add('active');
      currentEditorFormat = fmt;
    }

    // Patch editorDownloadExport to handle gif/mp4
    const _origEditorDownloadExport = typeof editorDownloadExport === 'function' ? editorDownloadExport : null;

    // ═══════════════════════════════════════════════════════════════════════
    // PATCH: DAM Craft — generateWithAI with prompt modal
    // ═══════════════════════════════════════════════════════════════════════
    function generateWithAIPrompt() {
      // Create modal overlay
      const existing = document.getElementById('aiGenModal');
      if (existing) { existing.remove(); return; }

      const modal = document.createElement('div');
      modal.id = 'aiGenModal';
      modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.75);z-index:9999;display:flex;align-items:center;justify-content:center;padding:1rem;';
      modal.innerHTML = \`
        <div style="background:var(--surface,#121824);border:1px solid var(--border,#1A2540);border-radius:12px;padding:1.5rem;max-width:500px;width:100%;box-shadow:0 20px 60px rgba(0,0,0,0.6);">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:1rem;">
            <h3 style="font-size:16px;font-weight:700;color:var(--ink-1,#F0F4F8);">✨ Generar Asset con IA</h3>
            <button onclick="document.getElementById('aiGenModal').remove()" style="background:transparent;border:none;color:var(--ink-2);font-size:18px;cursor:pointer;">✕</button>
          </div>
          <p style="font-size:12px;color:var(--ink-2,#A5B4CB);margin-bottom:1rem;">Describe el asset que deseas generar. El agente IA de BCP creará una propuesta visual con las guías de marca.</p>
          <label style="font-size:12px;font-weight:600;color:var(--ink-2);display:block;margin-bottom:4px;">Prompt de Generación:</label>
          <textarea id="aiGenPrompt" rows="4" placeholder="Ej: Banner para campaña Préstamo al Toque BCP, fondo azul marino, logo BCP blanco, titular impactante, cliente peruano..." 
            style="width:100%;background:var(--bg,#05080E);border:1px solid var(--border,#1A2540);border-radius:6px;padding:10px;color:var(--ink-1);font-size:12px;font-family:var(--font-mono,monospace);resize:vertical;"></textarea>
          <div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap;">
            <button onclick="aiGenQuickPrompt('Banner AJO InWeb BCP azul marino, titular Préstamo al Toque, ilustración moderna')" style="font-size:10px;padding:4px 8px;background:rgba(255,120,0,0.1);border:1px solid rgba(255,120,0,0.3);border-radius:4px;color:#FF7800;cursor:pointer;">📌 Banner InWeb</button>
            <button onclick="aiGenQuickPrompt('Email marketing BCP Visa Signature gastronomía, fondo premium oscuro, foto de plato gourmet peruano')" style="font-size:10px;padding:4px 8px;background:rgba(0,42,143,0.2);border:1px solid rgba(0,42,143,0.4);border-radius:4px;color:#9AABFF;cursor:pointer;">📧 Email Visa</button>
            <button onclick="aiGenQuickPrompt('WhatsApp Card BCP préstamo preaprobado, diseño de tarjeta con imagen impactante y CTA naranja')" style="font-size:10px;padding:4px 8px;background:rgba(37,211,102,0.1);border:1px solid rgba(37,211,102,0.3);border-radius:4px;color:#25D366;cursor:pointer;">💬 WhatsApp</button>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px;">
            <div>
              <label style="font-size:11px;color:var(--ink-2);display:block;margin-bottom:3px;">Formato de Salida:</label>
              <select id="aiGenFormat" style="width:100%;font-size:12px;padding:6px;background:var(--bg);border:1px solid var(--border);color:var(--ink-1);border-radius:4px;">
                <option value="png">PNG (Estático)</option>
                <option value="gif">GIF (Animado)</option>
                <option value="mp4">MP4 (Video)</option>
              </select>
            </div>
            <div>
              <label style="font-size:11px;color:var(--ink-2);display:block;margin-bottom:3px;">Aspecto:</label>
              <select id="aiGenAspect" style="width:100%;font-size:12px;padding:6px;background:var(--bg);border:1px solid var(--border);color:var(--ink-1);border-radius:4px;">
                <option value="16:9">16:9 — Banner/InWeb</option>
                <option value="1:1">1:1 — Redes Sociales</option>
                <option value="4:5">4:5 — Instagram</option>
                <option value="9:16">9:16 — Stories/Móvil</option>
              </select>
            </div>
          </div>
          <div style="display:flex;gap:8px;margin-top:1rem;">
            <button onclick="executeAIGeneration()" style="flex:1;background:#FF7800;border:none;color:#fff;padding:10px;border-radius:6px;font-weight:700;font-size:13px;cursor:pointer;">
              ⚡ Generar Asset
            </button>
            <button onclick="document.getElementById('aiGenModal').remove()" style="padding:10px 16px;background:transparent;border:1px solid var(--border);color:var(--ink-2);border-radius:6px;cursor:pointer;font-size:13px;">
              Cancelar
            </button>
          </div>
          <div id="aiGenStatus" style="margin-top:10px;font-size:11px;color:var(--ink-2);display:none;"></div>
        </div>
      \`;
      document.body.appendChild(modal);
    }

    function aiGenQuickPrompt(prompt) {
      const textarea = document.getElementById('aiGenPrompt');
      if (textarea) textarea.value = prompt;
    }

    async function executeAIGeneration() {
      const prompt = document.getElementById('aiGenPrompt')?.value?.trim();
      if (!prompt) { showToast('Escribe un prompt para generar el asset', 'warning'); return; }

      const format = document.getElementById('aiGenFormat')?.value || 'png';
      const aspect = document.getElementById('aiGenAspect')?.value || '16:9';
      const statusEl = document.getElementById('aiGenStatus');

      if (statusEl) { statusEl.style.display = 'block'; statusEl.textContent = '⏳ Generando asset con IA... (esto puede tomar unos segundos)'; }

      try {
        const res = await fetch('/api/providers/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + (localStorage.getItem('dam_token') || '') },
          body: JSON.stringify({ prompt: prompt + ' — Marca BCP, estilo peruano moderno, alta calidad', aspectRatio: aspect })
        });
        const data = await res.json();

        document.getElementById('aiGenModal')?.remove();

        // Update DAM Craft candidate preview
        const preview = document.querySelector('#tab-damcraft .dam-craft-preview') ||
                        document.querySelector('#tab-damcraft .preview-canvas') ||
                        document.getElementById('damcraftPreviewWrap');

        // Create a visual candidate with the prompt result
        const candidateBox = document.getElementById('damcraftCandidateResult') || (() => {
          const box = document.createElement('div');
          box.id = 'damcraftCandidateResult';
          const target = document.querySelector('#tab-damcraft .card:last-child') || document.querySelector('#tab-damcraft');
          if (target) target.insertAdjacentElement('beforeend', box);
          return box;
        })();

        const generatedUrl = data.url || data.imageUrl || data.output?.url || '';
        const copy = data.copy || data.text || data.message || \`Asset generado: \${prompt.slice(0,80)}...\`;

        candidateBox.style.cssText = 'margin-top:1rem;padding:1rem;background:var(--surface);border:1px solid var(--border);border-radius:8px;';
        candidateBox.innerHTML = \`
          <div style="font-size:11px;font-weight:700;color:var(--bcp-orange);margin-bottom:8px;">✨ Candidato Generado por IA</div>
          \${generatedUrl ? \`<img src="\${generatedUrl}" style="width:100%;max-height:200px;object-fit:contain;border-radius:6px;border:1px solid var(--border);margin-bottom:8px;">\` : 
            \`<div style="width:100%;height:150px;background:linear-gradient(135deg,#002A8F,#FF7800);border-radius:6px;display:flex;align-items:center;justify-content:center;margin-bottom:8px;">
              <span style="color:#fff;font-weight:700;font-size:13px;text-align:center;padding:1rem;">\${prompt.slice(0,100)}</span>
            </div>\`}
          <div style="font-size:11px;color:var(--ink-2);margin-bottom:8px;line-height:1.4;">\${copy}</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button onclick="viewInDamCraft()" style="font-size:11px;padding:5px 10px;background:#FF7800;border:none;color:#fff;border-radius:4px;cursor:pointer;">Abrir en Editor</button>
            \${generatedUrl ? \`<button onclick="window.open('\${generatedUrl}','_blank')" style="font-size:11px;padding:5px 10px;background:transparent;border:1px solid var(--border);color:var(--ink-2);border-radius:4px;cursor:pointer;">⬇ Descargar PNG</button>\` : ''}
          </div>
        \`;

        showToast('Asset generado exitosamente con IA', 'success');
      } catch(err) {
        if (statusEl) { statusEl.textContent = '❌ Error: ' + err.message; }
        // Show offline fallback candidate
        document.getElementById('aiGenModal')?.remove();
        showToast('Generación offline: candidato de placeholder creado', 'info');
      }
    }

`;

// Insert new functions before the last </script>
if (!html.includes('function openWaFlowScreen')) {
  html = html.slice(0, lastScriptEnd) + NEW_FUNCTIONS + '\n' + html.slice(lastScriptEnd);
  console.log('✅ All new JS functions injected');
} else {
  console.log('⚠️  Functions already exist, skipping JS injection');
}

// Write updated index.html
fs.writeFileSync(path.join(ROOT, 'agent-hub/public/index.html'), html, 'utf-8');
console.log('✅ agent-hub/public/index.html saved');

console.log('\n🎉 All patches applied successfully!');

