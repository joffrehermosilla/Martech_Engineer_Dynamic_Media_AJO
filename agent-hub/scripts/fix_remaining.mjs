// Fix remaining patches: GIF/MP4 editor tabs + WA Flow onclick + handleBatchFileSelect dedup
import fs from 'fs';
let html = fs.readFileSync('agent-hub/public/index.html', 'utf8');

// 1. Add GIF/MP4 to editor format tabs (the CRLF version)
const SVG_TAB_OLD = `                <div class="format-tab" data-fmt="svg" onclick="editorSelectFormat('svg')">SVG</div>\r\n              </div>`;
const SVG_TAB_NEW = `                <div class="format-tab" data-fmt="svg" onclick="editorSelectFormat('svg')">SVG</div>\r\n                <div class="format-tab" data-fmt="gif" onclick="editorSelectFormat('gif')" title="Exportar como GIF animado">GIF</div>\r\n                <div class="format-tab" data-fmt="mp4" onclick="editorSelectFormat('mp4')" title="Exportar video MP4 (3s MediaRecorder)">MP4</div>\r\n              </div>`;

if (html.includes(SVG_TAB_OLD)) {
  html = html.replace(SVG_TAB_OLD, SVG_TAB_NEW);
  console.log('✅ GIF/MP4 tabs added to Editor (CRLF match)');
} else {
  // try LF
  const SVG_TAB_OLD_LF = `                <div class="format-tab" data-fmt="svg" onclick="editorSelectFormat('svg')">SVG</div>\n              </div>`;
  const SVG_TAB_NEW_LF = `                <div class="format-tab" data-fmt="svg" onclick="editorSelectFormat('svg')">SVG</div>\n                <div class="format-tab" data-fmt="gif" onclick="editorSelectFormat('gif')" title="Exportar como GIF animado">GIF</div>\n                <div class="format-tab" data-fmt="mp4" onclick="editorSelectFormat('mp4')" title="Exportar video MP4 (3s MediaRecorder)">MP4</div>\n              </div>`;
  if (html.includes(SVG_TAB_OLD_LF)) {
    html = html.replace(SVG_TAB_OLD_LF, SVG_TAB_NEW_LF);
    console.log('✅ GIF/MP4 tabs added to Editor (LF match)');
  } else {
    // brute force: insert after SVG tab
    const svgTabPos = html.indexOf("data-fmt=\"svg\" onclick=\"editorSelectFormat('svg')\">SVG</div>");
    if (svgTabPos >= 0) {
      const afterSvg = html.indexOf('</div>', svgTabPos + 10);
      const insert = `\n                <div class="format-tab" data-fmt="gif" onclick="editorSelectFormat('gif')" title="Exportar como GIF animado">GIF</div>\n                <div class="format-tab" data-fmt="mp4" onclick="editorSelectFormat('mp4')" title="Exportar video MP4">MP4</div>`;
      html = html.slice(0, afterSvg + 6) + insert + html.slice(afterSvg + 6);
      console.log('✅ GIF/MP4 tabs inserted after SVG tab (brute force)');
    } else {
      console.error('❌ Could not find SVG tab anchor');
    }
  }
}

// 2. Wire openWaFlowScreen onclick - check the actual string in html
const WA_BTN_CHECK = html.indexOf('Abrir Simulador de Inversion') >= 0 || html.indexOf('Abrir Simulador de Inversión') >= 0;
console.log('WA flow button found:', WA_BTN_CHECK);

// Find "Abrir Simulador" button area
const simIdx = html.indexOf('Abrir Simulador de Inversión');
if (simIdx >= 0) {
  const context = html.substring(simIdx - 200, simIdx + 50);
  console.log('Context around WA btn:', context.slice(0, 300));
  // Check if onclick is already updated
  if (context.includes('openWaFlowScreen')) {
    console.log('✅ WA flow onclick already set');
  } else if (context.includes("alert('Abriendo WhatsApp Flow")) {
    // Replace inline alert with function call
    html = html.replace(
      `onclick="alert('Abriendo WhatsApp Flow interactivo nativo de BCP: Simulador de Inversión')"`,
      'onclick="openWaFlowScreen()"'
    );
    console.log('✅ WA flow onclick patched');
  } else {
    console.log('⚠️  WA btn onclick format unknown - logging snippet:');
    console.log(html.substring(simIdx - 300, simIdx + 50));
  }
} else {
  console.log('⚠️  WA flow button not found by text');
}

// 3. Remove duplicate handleBatchFileSelect if exists
const fnCount = (html.match(/function handleBatchFileSelect/g) || []).length;
console.log('handleBatchFileSelect count:', fnCount);
if (fnCount > 1) {
  // Keep only the new one (the patched one at the end), remove the old one
  const firstIdx = html.indexOf('function handleBatchFileSelect');
  const secondIdx = html.indexOf('function handleBatchFileSelect', firstIdx + 100);
  if (secondIdx >= 0) {
    // Remove from firstIdx to the next function boundary
    const endOfFirst = html.indexOf('\n    function ', firstIdx + 100);
    if (endOfFirst >= 0) {
      html = html.slice(0, firstIdx) + html.slice(endOfFirst + 1);
      console.log('✅ Duplicate handleBatchFileSelect removed');
    }
  }
}

fs.writeFileSync('agent-hub/public/index.html', html, 'utf-8');
console.log('✅ index.html saved');

// Final verification
const finalHtml = fs.readFileSync('agent-hub/public/index.html', 'utf8');
console.log('\n=== FINAL VERIFICATION ===');
console.log('GIF tab:', finalHtml.includes('data-fmt="gif"'));
console.log('MP4 tab:', finalHtml.includes('data-fmt="mp4"'));
console.log('openWaFlowScreen():', finalHtml.includes('openWaFlowScreen()'));
console.log('handleBatchFileSelect count:', (finalHtml.match(/function handleBatchFileSelect/g)||[]).length);

