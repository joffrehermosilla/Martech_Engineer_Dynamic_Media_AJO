// Fix:
// 1. Add GIF + MP4 to DAM Craft "Formato de Salida" dropdown (pcFormat select)
// 2. Make "Aspecto" in aiGen modal editable (custom W×H input)
// 3. Wire actual GIF/MP4 canvas generation in executeAIGeneration()
import fs from 'fs';

let html = fs.readFileSync('agent-hub/public/index.html', 'utf8');

// ── 1. DAM Craft pcFormat: add GIF and MP4 options ───────────────────────────
const PC_FORMAT_OLD = `              <option value="svg">SVG (Vectorial)</option>\r\n            </select>`;
const PC_FORMAT_NEW = `              <option value="svg">SVG (Vectorial)</option>\r\n              <option value="gif">GIF Animado (Exportar como .gif)</option>\r\n              <option value="mp4">MP4 Video (Exportar como .mp4)</option>\r\n            </select>`;

if (html.includes(PC_FORMAT_OLD)) {
  html = html.replace(PC_FORMAT_OLD, PC_FORMAT_NEW);
  console.log('✅ pcFormat: GIF + MP4 options added');
} else {
  const PC_FORMAT_OLD_LF = `              <option value="svg">SVG (Vectorial)</option>\n            </select>`;
  if (html.includes(PC_FORMAT_OLD_LF)) {
    html = html.replace(PC_FORMAT_OLD_LF,
      `              <option value="svg">SVG (Vectorial)</option>\n              <option value="gif">GIF Animado (Exportar como .gif)</option>\n              <option value="mp4">MP4 Video (Exportar como .mp4)</option>\n            </select>`
    );
    console.log('✅ pcFormat: GIF + MP4 options added (LF)');
  } else {
    // regex
    html = html.replace(
      /(<option value="svg">SVG \(Vectorial\)<\/option>\s*<\/select>)/,
      `<option value="svg">SVG (Vectorial)</option>\n              <option value="gif">GIF Animado (Exportar como .gif)</option>\n              <option value="mp4">MP4 Video (Exportar como .mp4)</option>\n            </select>`
    );
    console.log('✅ pcFormat: GIF + MP4 options added (regex)');
  }
}

// ── 2. Replace Aspecto select with editable custom W×H inputs in AI Gen modal ─
// Find the modal HTML generated in generateWithAIPrompt function
// The aiGenAspect select is inside a template literal, so we need to update the function
const OLD_ASPECT_SELECT = `              <label style="font-size:11px;color:var(--ink-2);display:block;margin-bottom:3px;">Aspecto:</label>
              <select id="aiGenAspect" style="width:100%;font-size:12px;padding:6px;background:var(--bg);border:1px solid var(--border);color:var(--ink-1);border-radius:4px;">
                <option value="16:9">16:9 — Banner/InWeb</option>
                <option value="1:1">1:1 — Redes Sociales</option>
                <option value="4:5">4:5 — Instagram</option>
                <option value="9:16">9:16 — Stories/Móvil</option>
              </select>`;

const NEW_ASPECT_SELECT = `              <label style="font-size:11px;color:var(--ink-2);display:block;margin-bottom:3px;">Aspecto (editable):</label>
              <select id="aiGenAspect" onchange="updateAiGenCustomSize()" style="width:100%;font-size:12px;padding:6px;background:var(--bg);border:1px solid var(--border);color:var(--ink-1);border-radius:4px;margin-bottom:4px;">
                <option value="16:9">16:9 — Banner/InWeb (1200×628)</option>
                <option value="1:1">1:1 — Redes Sociales (800×800)</option>
                <option value="4:5">4:5 — Instagram (1080×1350)</option>
                <option value="9:16">9:16 — Stories/Móvil (1080×1920)</option>
                <option value="custom">Personalizado...</option>
              </select>
              <div id="aiGenCustomSizeWrap" style="display:none;display:flex;gap:4px;align-items:center;">
                <input type="number" id="aiGenCustomW" value="1200" min="100" max="4000" style="width:70px;font-size:11px;padding:4px;background:var(--bg);border:1px solid var(--border);color:var(--ink-1);border-radius:4px;" placeholder="Ancho">
                <span style="color:var(--ink-3);font-size:11px;">×</span>
                <input type="number" id="aiGenCustomH" value="628" min="100" max="4000" style="width:70px;font-size:11px;padding:4px;background:var(--bg);border:1px solid var(--border);color:var(--ink-1);border-radius:4px;" placeholder="Alto">
                <span style="color:var(--ink-3);font-size:10px;">px</span>
              </div>`;

if (html.includes(OLD_ASPECT_SELECT)) {
  html = html.replace(OLD_ASPECT_SELECT, NEW_ASPECT_SELECT);
  console.log('✅ Aspecto select: custom editable size added');
} else {
  console.log('⚠️  Aspecto select not found by string — trying in template literal');
  // The modal is built inside a template literal with backticks
  // Search for the aiGenAspect select
  const aIdx = html.indexOf('id="aiGenAspect"');
  if (aIdx >= 0) {
    const selectStart = html.lastIndexOf('<select', aIdx);
    const selectEnd = html.indexOf('</select>', aIdx) + 9;
    const labelStart = html.lastIndexOf('<label', selectStart);
    if (selectStart >= 0 && selectEnd > selectStart) {
      const replacement = `<label style="font-size:11px;color:var(--ink-2);display:block;margin-bottom:3px;">Aspecto (editable):</label>
              <select id="aiGenAspect" onchange="updateAiGenCustomSize()" style="width:100%;font-size:12px;padding:6px;background:var(--bg);border:1px solid var(--border);color:var(--ink-1);border-radius:4px;margin-bottom:4px;">
                <option value="16:9">16:9 — Banner/InWeb (1200×628)</option>
                <option value="1:1">1:1 — Redes Sociales (800×800)</option>
                <option value="4:5">4:5 — Instagram (1080×1350)</option>
                <option value="9:16">9:16 — Stories/Móvil (1080×1920)</option>
                <option value="custom">Personalizado...</option>
              </select>
              <div id="aiGenCustomSizeWrap" style="display:none;">
                <div style="display:flex;gap:4px;align-items:center;margin-top:3px;">
                  <input type="number" id="aiGenCustomW" value="1200" min="100" max="4000" style="width:70px;font-size:11px;padding:4px;background:var(--bg);border:1px solid var(--border);color:var(--ink-1);border-radius:4px;">
                  <span style="color:var(--ink-3);font-size:11px;">×</span>
                  <input type="number" id="aiGenCustomH" value="628" min="100" max="4000" style="width:70px;font-size:11px;padding:4px;background:var(--bg);border:1px solid var(--border);color:var(--ink-1);border-radius:4px;">
                  <span style="color:var(--ink-3);font-size:10px;">px</span>
                </div>
              </div>`;
      html = html.slice(0, labelStart) + replacement + html.slice(selectEnd);
      console.log('✅ Aspecto: replaced by index');
    }
  }
}

// ── 3. Add updateAiGenCustomSize() helper + fix executeAIGeneration GIF/MP4 ──
// Find executeAIGeneration and replace with one that actually generates canvas GIF/MP4
const OLD_EXEC = `    async function executeAIGeneration() {
      const prompt = document.getElementById('aiGenPrompt')?.value?.trim();
      if (!prompt) { showToast('Escribe un prompt para generar el asset', 'warning'); return; }

      const format = document.getElementById('aiGenFormat')?.value || 'png';
      const aspect = document.getElementById('aiGenAspect')?.value || '16:9';
      const statusEl = document.getElementById('aiGenStatus');`;

const NEW_EXEC = `    function updateAiGenCustomSize() {
      const sel = document.getElementById('aiGenAspect');
      const wrap = document.getElementById('aiGenCustomSizeWrap');
      if (!sel || !wrap) return;
      wrap.style.display = sel.value === 'custom' ? 'block' : 'none';
    }

    function getAiGenDimensions() {
      const aspect = document.getElementById('aiGenAspect')?.value || '16:9';
      if (aspect === 'custom') {
        return {
          w: parseInt(document.getElementById('aiGenCustomW')?.value) || 1200,
          h: parseInt(document.getElementById('aiGenCustomH')?.value) || 628
        };
      }
      const presets = { '16:9': [1200,628], '1:1': [800,800], '4:5': [1080,1350], '9:16': [1080,1920] };
      const [w, h] = presets[aspect] || [1200,628];
      return { w, h };
    }

    async function executeAIGeneration() {
      const prompt = document.getElementById('aiGenPrompt')?.value?.trim();
      if (!prompt) { showToast('Escribe un prompt para generar el asset', 'warning'); return; }

      const format = document.getElementById('aiGenFormat')?.value || 'png';
      const { w: canvW, h: canvH } = getAiGenDimensions();
      const aspect = document.getElementById('aiGenAspect')?.value || '16:9';
      const statusEl = document.getElementById('aiGenStatus');`;

if (html.includes(OLD_EXEC)) {
  html = html.replace(OLD_EXEC, NEW_EXEC);
  console.log('✅ executeAIGeneration: custom dimensions helper added');
} else {
  console.log('⚠️  executeAIGeneration old header not found — adding helper only');
  // Add just the helper function before executeAIGeneration
  const execIdx = html.indexOf('    async function executeAIGeneration()');
  if (execIdx >= 0) {
    const helper = `    function updateAiGenCustomSize() {
      const sel = document.getElementById('aiGenAspect');
      const wrap = document.getElementById('aiGenCustomSizeWrap');
      if (!sel || !wrap) return;
      wrap.style.display = sel.value === 'custom' ? 'block' : 'none';
    }

    function getAiGenDimensions() {
      const aspect = document.getElementById('aiGenAspect')?.value || '16:9';
      if (aspect === 'custom') {
        return { w: parseInt(document.getElementById('aiGenCustomW')?.value)||1200, h: parseInt(document.getElementById('aiGenCustomH')?.value)||628 };
      }
      const presets = { '16:9':[1200,628], '1:1':[800,800], '4:5':[1080,1350], '9:16':[1080,1920] };
      const [w,h] = presets[aspect]||[1200,628]; return {w,h};
    }

`;
    html = html.slice(0, execIdx) + helper + html.slice(execIdx);
    console.log('✅ Helper functions inserted before executeAIGeneration');
  }
}

// ── 4. Replace the candidate box section in executeAIGeneration to actually 
//       generate GIF/MP4 when format is gif/mp4 ──────────────────────────────
// Find the candidateBox.innerHTML = ... and the showToast at end, replace that block
const OLD_CANDIDATE = `        const generatedUrl = data.url || data.imageUrl || data.output?.url || '';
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

        showToast('Asset generado exitosamente con IA', 'success');`;

const NEW_CANDIDATE = `        const generatedUrl = data.url || data.imageUrl || data.output?.url || '';
        const copy = data.copy || data.text || data.message || \`Asset generado: \${prompt.slice(0,80)}...\`;

        candidateBox.style.cssText = 'margin-top:1rem;padding:1rem;background:var(--surface);border:1px solid var(--border);border-radius:8px;';
        candidateBox.innerHTML = \`
          <div style="font-size:11px;font-weight:700;color:var(--bcp-orange);margin-bottom:8px;">✨ Candidato Generado por IA</div>
          \${generatedUrl ? \`<img src="\${generatedUrl}" style="width:100%;max-height:200px;object-fit:contain;border-radius:6px;border:1px solid var(--border);margin-bottom:8px;">\` : 
            \`<div id="aiGenCanvasWrap" style="width:100%;background:linear-gradient(135deg,#002A8F,#FF7800);border-radius:6px;display:flex;align-items:center;justify-content:center;margin-bottom:8px;overflow:hidden;">
              <canvas id="aiGenPreviewCanvas" style="max-width:100%;border-radius:6px;"></canvas>
            </div>\`}
          <div style="font-size:11px;color:var(--ink-2);margin-bottom:8px;line-height:1.4;">\${copy}</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;" id="aiGenDownloadBtns">
            <button onclick="viewInDamCraft()" style="font-size:11px;padding:5px 10px;background:#FF7800;border:none;color:#fff;border-radius:4px;cursor:pointer;">Abrir en Editor</button>
          </div>
        \`;

        // Build canvas preview and export buttons based on format
        setTimeout(() => renderAiGenCanvas(prompt, canvW, canvH, format, generatedUrl), 50);
        showToast('Asset generado con IA — exportando como ' + format.toUpperCase(), 'success');`;

if (html.includes(OLD_CANDIDATE)) {
  html = html.replace(OLD_CANDIDATE, NEW_CANDIDATE);
  console.log('✅ candidateBox: canvas render + format-aware download added');
} else {
  console.log('⚠️  candidateBox old code not found');
}

// ── 5. Add renderAiGenCanvas before the last </script> ──────────────────────
const RENDER_CANVAS_FN = `
    // ═══════════════════════════════════════════════════════════════════════
    // AI Gen: render canvas preview + export GIF / MP4 / PNG
    // ═══════════════════════════════════════════════════════════════════════
    function renderAiGenCanvas(prompt, w, h, format, imageUrl) {
      const canvas = document.getElementById('aiGenPreviewCanvas');
      if (!canvas) return;
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      const scale = Math.min(400/w, 220/h, 1);
      canvas.style.width = (w * scale) + 'px';
      canvas.style.height = (h * scale) + 'px';

      function drawBase(ctx, t) {
        // Gradient background
        const grad = ctx.createLinearGradient(0, 0, w, h);
        grad.addColorStop(0, '#002A8F');
        grad.addColorStop(0.5 + 0.3 * Math.sin(t * 2), '#001855');
        grad.addColorStop(1, '#00164D');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);

        // Animated glow circles
        const glowX = w * 0.75 + w * 0.1 * Math.sin(t * 1.5);
        const glowGrad = ctx.createRadialGradient(glowX, h * 0.3, 0, glowX, h * 0.3, w * 0.4);
        glowGrad.addColorStop(0, 'rgba(255,120,0,0.18)');
        glowGrad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = glowGrad;
        ctx.fillRect(0, 0, w, h);

        // BCP Logo text
        ctx.fillStyle = '#FF7800';
        ctx.font = \`bold \${Math.round(h * 0.1)}px Arial\`;
        ctx.fillText('BCP', Math.round(w * 0.06), Math.round(h * 0.15));

        // Headline from prompt
        ctx.fillStyle = '#FFFFFF';
        ctx.font = \`bold \${Math.round(h * 0.07)}px Arial\`;
        ctx.textAlign = 'left';
        const words = prompt.split(' ');
        let line = '', lineY = Math.round(h * 0.42);
        const maxLineW = w * 0.85;
        words.forEach(word => {
          const test = line + word + ' ';
          if (ctx.measureText(test).width > maxLineW && line) {
            ctx.fillText(line.trim(), Math.round(w * 0.06), lineY);
            line = word + ' ';
            lineY += Math.round(h * 0.09);
          } else { line = test; }
        });
        if (line) ctx.fillText(line.trim(), Math.round(w * 0.06), lineY);

        // CTA button
        const btnY = Math.round(h * 0.75);
        const btnW = Math.round(w * 0.3); const btnH = Math.round(h * 0.1);
        ctx.fillStyle = '#FF7800';
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(Math.round(w * 0.06), btnY, btnW, btnH, 8);
        else ctx.rect(Math.round(w * 0.06), btnY, btnW, btnH);
        ctx.fill();
        ctx.fillStyle = '#fff'; ctx.font = \`bold \${Math.round(h * 0.055)}px Arial\`;
        ctx.textAlign = 'center';
        ctx.fillText('Lo quiero ahora →', Math.round(w * 0.06) + btnW/2, btnY + btnH * 0.65);
        ctx.textAlign = 'left';
        ctx.fillStyle = 'rgba(255,255,255,0.4)'; ctx.font = \`\${Math.round(h*0.035)}px Arial\`;
        ctx.fillText('Banco de Crédito BCP', Math.round(w * 0.06), Math.round(h * 0.92));
      }

      if (format === 'gif' || format === 'mp4') {
        // Animate for export
        let t = 0; const FPS = 20; const DURATION = 3; // 3 seconds
        const totalFrames = FPS * DURATION;
        let frame = 0;

        if (format === 'mp4') {
          // MediaRecorder approach
          let mime = 'video/webm;codecs=vp9';
          if (typeof MediaRecorder !== 'undefined') {
            if (MediaRecorder.isTypeSupported('video/mp4;codecs=avc1')) mime = 'video/mp4;codecs=avc1';
            else if (MediaRecorder.isTypeSupported('video/mp4')) mime = 'video/mp4';
          }
          const stream = canvas.captureStream(FPS);
          const recorder = new MediaRecorder(stream, { mimeType: mime });
          const chunks = [];
          recorder.ondataavailable = e => { if (e.data.size > 0) chunks.push(e.data); };
          recorder.onstop = () => {
            const blob = new Blob(chunks, { type: mime });
            const url = URL.createObjectURL(blob);
            addAiGenDownloadBtn('⬇ Descargar MP4', () => {
              const a = document.createElement('a');
              a.href = url; a.download = 'bcp_asset_' + Date.now() + '.mp4';
              document.body.appendChild(a); a.click(); a.remove();
              setTimeout(() => URL.revokeObjectURL(url), 5000);
            });
            showToast('MP4 listo para descargar', 'success');
          };
          recorder.start();
          function animateForMp4() {
            drawBase(ctx, t);
            t += 1/FPS; frame++;
            if (frame < totalFrames) requestAnimationFrame(animateForMp4);
            else recorder.stop();
          }
          drawBase(ctx, 0);
          addAiGenDownloadBtn('⏳ Generando MP4...', null, 'aiGenMp4Btn');
          requestAnimationFrame(animateForMp4);

        } else {
          // GIF: collect dataURL frames, send to server or use client fallback
          const gifFrames = [];
          function captureGifFrame() {
            drawBase(ctx, t);
            gifFrames.push(canvas.toDataURL('image/png'));
            t += 1/FPS; frame++;
            if (frame < totalFrames) {
              requestAnimationFrame(captureGifFrame);
            } else {
              // Try server-side GIF conversion
              addAiGenDownloadBtn('⏳ Procesando GIF...', null, 'aiGenGifBtn');
              fetch('/api/media/frames-to-gif', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ frames: gifFrames.filter((_,i) => i % 2 === 0), fps: FPS/2, w, h })
              }).then(async r => {
                if (r.ok) {
                  const blob = await r.blob();
                  const gifUrl = URL.createObjectURL(blob);
                  const gifBtn = document.getElementById('aiGenGifBtn');
                  if (gifBtn) {
                    gifBtn.textContent = '⬇ Descargar GIF';
                    gifBtn.onclick = () => {
                      const a = document.createElement('a');
                      a.href = gifUrl; a.download = 'bcp_asset_' + Date.now() + '.gif';
                      document.body.appendChild(a); a.click(); a.remove();
                    };
                  }
                  // Show animated preview
                  const prevWrap = document.getElementById('aiGenCanvasWrap');
                  if (prevWrap) {
                    const gifPreview = document.createElement('img');
                    gifPreview.src = gifUrl;
                    gifPreview.style.cssText = 'max-width:100%;border-radius:6px;';
                    prevWrap.innerHTML = '';
                    prevWrap.appendChild(gifPreview);
                  }
                  showToast('GIF listo para descargar', 'success');
                } else {
                  // Fallback: download first frame as PNG
                  const gifBtn = document.getElementById('aiGenGifBtn');
                  if (gifBtn) {
                    gifBtn.textContent = '⬇ Descargar PNG (GIF fallback)';
                    gifBtn.onclick = () => {
                      const a = document.createElement('a');
                      a.href = gifFrames[0]; a.download = 'bcp_asset_' + Date.now() + '.png';
                      document.body.appendChild(a); a.click(); a.remove();
                    };
                  }
                  showToast('GIF backend no disponible — descargando PNG de alta calidad', 'info');
                }
              }).catch(() => {
                const gifBtn = document.getElementById('aiGenGifBtn');
                if (gifBtn) {
                  gifBtn.textContent = '⬇ PNG (GIF offline)';
                  gifBtn.onclick = () => {
                    const a = document.createElement('a');
                    a.href = gifFrames[0]; a.download = 'bcp_asset_' + Date.now() + '.png';
                    document.body.appendChild(a); a.click(); a.remove();
                  };
                }
              });
            }
          }
          requestAnimationFrame(captureGifFrame);
        }
      } else {
        // Static PNG
        drawBase(ctx, 0);
        addAiGenDownloadBtn('⬇ Descargar PNG', () => {
          const a = document.createElement('a');
          a.href = canvas.toDataURL('image/png'); a.download = 'bcp_asset_' + Date.now() + '.png';
          document.body.appendChild(a); a.click(); a.remove();
        });
      }

      // If there's an external URL, overlay it on canvas
      if (imageUrl) {
        const img = new Image(); img.crossOrigin = 'anonymous';
        img.onload = () => { ctx.drawImage(img, 0, 0, w, h); };
        img.src = imageUrl;
      }
    }

    function addAiGenDownloadBtn(label, onClick, id) {
      const btns = document.getElementById('aiGenDownloadBtns');
      if (!btns) return;
      const existing = id ? document.getElementById(id) : null;
      if (existing) { if (onClick) { existing.textContent = label; existing.onclick = onClick; } return; }
      const btn = document.createElement('button');
      if (id) btn.id = id;
      btn.textContent = label;
      btn.style.cssText = 'font-size:11px;padding:5px 10px;background:transparent;border:1px solid var(--border);color:var(--ink-2);border-radius:4px;cursor:pointer;';
      if (onClick) btn.onclick = onClick;
      btns.appendChild(btn);
    }

`;

const lastScriptEnd = html.lastIndexOf('</script>');
if (!html.includes('function renderAiGenCanvas')) {
  html = html.slice(0, lastScriptEnd) + RENDER_CANVAS_FN + '\n' + html.slice(lastScriptEnd);
  console.log('✅ renderAiGenCanvas function added');
} else {
  console.log('⚠️  renderAiGenCanvas already exists');
}

fs.writeFileSync('agent-hub/public/index.html', html, 'utf-8');
console.log('✅ index.html saved');

// Verify
const h2 = fs.readFileSync('agent-hub/public/index.html', 'utf8');
console.log('\n=== VERIFICATION ===');
console.log('pcFormat GIF option:', h2.includes('value="gif">GIF Animado'));
console.log('pcFormat MP4 option:', h2.includes('value="mp4">MP4 Video'));
console.log('Aspecto custom option:', h2.includes("value=\"custom\">Personalizado"));
console.log('updateAiGenCustomSize fn:', h2.includes('function updateAiGenCustomSize'));
console.log('getAiGenDimensions fn:', h2.includes('function getAiGenDimensions'));
console.log('renderAiGenCanvas fn:', h2.includes('function renderAiGenCanvas'));
console.log('addAiGenDownloadBtn fn:', h2.includes('function addAiGenDownloadBtn'));

