// Final fix: 
// 1. AJO sim header - old version still has just Replay btn, our new buttons didn't apply
// 2. viewInDamCraft still old version
import fs from 'fs';

let html = fs.readFileSync('agent-hub/public/index.html', 'utf8');

// 1. Replace the AJO simulator header - must match CRLF 
const OLD_HEADER_CRLF = `id="inappPreviewHeaderTitle">Simulador Móvil (App Banca Móvil BCP)</h2>\r\n            <button class="btn btn-secondary btn-sm" onclick="triggerInAppAnimation()">▶ Replay Animación</button>`;
const NEW_HEADER = `id="inappPreviewHeaderTitle">Simulador Móvil (App Banca Móvil BCP)</h2>\r\n            <div style="display:flex;gap:0.4rem;align-items:center;flex-wrap:wrap;">\r\n              <button type="button" class="btn btn-secondary btn-sm" id="btnDeviceIos" onclick="switchDevice('IOS')" title="Marco iPhone con Dynamic Island">📱 iOS</button>\r\n              <button type="button" class="btn btn-secondary btn-sm" id="btnDeviceAndroid" onclick="switchDevice('ANDROID')" title="Marco Android punch-hole">🤖 Android</button>\r\n              <button class="btn btn-secondary btn-sm" onclick="triggerInAppAnimation()" title="Reproduce la animación de entrada">▶ Replay</button>\r\n              <button class="btn btn-secondary btn-sm" onclick="exportInAppGif()" title="Exportar simulación como GIF animado (3 seg)">⬇ GIF</button>\r\n              <button class="btn btn-secondary btn-sm" onclick="exportInAppMp4()" title="Exportar simulación como video .mp4">⬇ MP4</button>\r\n            </div>`;

if (html.includes(OLD_HEADER_CRLF)) {
  html = html.replace(OLD_HEADER_CRLF, NEW_HEADER);
  console.log('✅ AJO sim header replaced (CRLF match)');
} else {
  // try LF
  const OLD_HEADER_LF = `id="inappPreviewHeaderTitle">Simulador Móvil (App Banca Móvil BCP)</h2>\n            <button class="btn btn-secondary btn-sm" onclick="triggerInAppAnimation()">▶ Replay Animación</button>`;
  if (html.includes(OLD_HEADER_LF)) {
    html = html.replace(OLD_HEADER_LF, NEW_HEADER.replace(/\r\n/g, '\n'));
    console.log('✅ AJO sim header replaced (LF match)');
  } else {
    // Find and replace by index
    const hIdx = html.indexOf('"inappPreviewHeaderTitle"');
    if (hIdx >= 0) {
      const btnStart = html.indexOf('<button class="btn btn-secondary btn-sm" onclick="triggerInAppAnimation()">', hIdx);
      const btnEnd = html.indexOf('</button>', btnStart) + 9;
      if (btnStart >= 0 && btnEnd > btnStart) {
        const replacement = `<div style="display:flex;gap:0.4rem;align-items:center;flex-wrap:wrap;">
              <button type="button" class="btn btn-secondary btn-sm" id="btnDeviceIos" onclick="switchDevice('IOS')" title="Marco iPhone con Dynamic Island">📱 iOS</button>
              <button type="button" class="btn btn-secondary btn-sm" id="btnDeviceAndroid" onclick="switchDevice('ANDROID')" title="Marco Android punch-hole">🤖 Android</button>
              <button class="btn btn-secondary btn-sm" onclick="triggerInAppAnimation()" title="Replay animación de entrada">▶ Replay</button>
              <button class="btn btn-secondary btn-sm" onclick="exportInAppGif()" title="Exportar simulación como GIF">⬇ GIF</button>
              <button class="btn btn-secondary btn-sm" onclick="exportInAppMp4()" title="Exportar simulación como MP4">⬇ MP4</button>
            </div>`;
        html = html.slice(0, btnStart) + replacement + html.slice(btnEnd);
        console.log('✅ AJO sim header replaced (index-based)');
      } else {
        console.error('❌ Could not locate AJO trigger button');
      }
    }
  }
}

// 2. Replace viewInDamCraft old function
const DAM_CRAFT_OLD = `function viewInDamCraft() {\r\n      switchTab("damcraft");\r\n    }`;
const DAM_CRAFT_NEW = `function viewInDamCraft() {
      // Switch to Native Editor and load the current DAM Craft candidate image
      const candidateImgs = document.querySelectorAll('#tab-damcraft img');
      let src = '';
      for (const img of candidateImgs) {
        if (img.src && !img.src.includes('data:image/gif;base64,R0l') && img.width > 50) {
          src = img.src; break;
        }
      }
      src = src || document.getElementById('damcraftSrcUrl')?.value || document.getElementById('damCraftImageUrl')?.value || '';
      switchTab('editor');
      if (src) {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = function() {
          const canvas = window.editorCanvas || document.getElementById('editorCanvas');
          if (!canvas) return;
          canvas.width = img.naturalWidth || 1200;
          canvas.height = img.naturalHeight || 628;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          window.editorSourceImage = img;
          if (typeof editorLog === 'function') editorLog('Asset cargado desde DAM Craft.', 'success');
        };
        img.onerror = function() { showToast('Carga la imagen manualmente en el editor.', 'info'); };
        img.src = src;
        showToast('Asset abierto en Editor Nativo', 'success');
      } else {
        showToast('Abierto en Editor. Carga una imagen del catálogo para editar.', 'info');
      }
    }`;

if (html.includes(DAM_CRAFT_OLD)) {
  html = html.replace(DAM_CRAFT_OLD, DAM_CRAFT_NEW);
  console.log('✅ viewInDamCraft fixed (CRLF match)');
} else {
  // try LF
  const DAM_CRAFT_OLD_LF = `function viewInDamCraft() {\n      switchTab("damcraft");\n    }`;
  if (html.includes(DAM_CRAFT_OLD_LF)) {
    html = html.replace(DAM_CRAFT_OLD_LF, DAM_CRAFT_NEW);
    console.log('✅ viewInDamCraft fixed (LF match)');
  } else {
    // regex
    const replaced = html.replace(
      /function viewInDamCraft\(\) \{\s*switchTab\("damcraft"\);\s*\}/,
      DAM_CRAFT_NEW
    );
    if (replaced !== html) {
      html = replaced;
      console.log('✅ viewInDamCraft fixed (regex match)');
    } else {
      console.error('❌ viewInDamCraft not found');
    }
  }
}

fs.writeFileSync('agent-hub/public/index.html', html, 'utf-8');
console.log('✅ index.html saved');

// Final check
const h2 = fs.readFileSync('agent-hub/public/index.html', 'utf8');
console.log('\n=== FINAL CHECK ===');
console.log('exportInAppGif() onclick:', h2.includes('onclick="exportInAppGif()"'));
console.log('exportInAppMp4() onclick:', h2.includes('onclick="exportInAppMp4()"'));
console.log('viewInDamCraft fixed:', h2.includes('editorSourceImage'));
const tpl = fs.readFileSync('resources/flow-template.html', 'utf8');
console.log('Wire #5A7090:', tpl.includes('#5A7090'));
console.log('drop-shadow:', tpl.includes('drop-shadow'));

