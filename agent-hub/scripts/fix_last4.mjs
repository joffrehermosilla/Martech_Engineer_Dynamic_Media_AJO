// Fix the 4 remaining failing checks
import fs from 'fs';

// 1. Fix flow-template.html: wire CSS & glow (original content not matching)
let tpl = fs.readFileSync('resources/flow-template.html', 'utf8');

// Check actual wire CSS
const wireCssIdx = tpl.indexOf('.wire {');
console.log('Wire CSS context:', tpl.substring(wireCssIdx, wireCssIdx + 150));

// Use direct string replacement
tpl = tpl.replace(
  /\.wire \{\s*fill: none;\s*stroke: var\(--border\);\s*stroke-width: 1\.8;/,
  '.wire {\n  fill: none;\n  stroke: #5A7090;\n  stroke-width: 2.2;'
);

tpl = tpl.replace(
  /\.wire \{\s*fill: none;\s*stroke: #5A7090;\s*stroke-width: 2\.2;/g,
  '.wire {\n  fill: none;\n  stroke: #5A7090;\n  stroke-width: 2.2;'
);

// Add glow to .wire.path.hl if not present
if (!tpl.includes('filter: drop-shadow')) {
  tpl = tpl.replace(
    /\.wire\.path\.hl \{\s*stroke-width: 4\.5;\s*\}/,
    `.wire.path.hl {\n  stroke-width: 5;\n  filter: drop-shadow(0 0 6px var(--signal)) drop-shadow(0 0 12px color-mix(in srgb, var(--signal) 60%, transparent));\n}`
  );
}
fs.writeFileSync('resources/flow-template.html', tpl, 'utf-8');

// Verify
const tpl2 = fs.readFileSync('resources/flow-template.html', 'utf8');
console.log('Wire #5A7090:', tpl2.includes('#5A7090'));
console.log('drop-shadow:', tpl2.includes('drop-shadow'));

// 2. Fix AJO: add onclick to GIF/MP4 buttons in the simulator header
let html = fs.readFileSync('agent-hub/public/index.html', 'utf8');

// Check actual header content
const headerIdx = html.indexOf('id="inappPreviewHeaderTitle"');
console.log('AJO header context:', html.substring(headerIdx, headerIdx + 500));

// The header buttons - check actual text
const gifBtnExists = html.includes('onclick="exportInAppGif()"');
const mp4BtnExists = html.includes('onclick="exportInAppMp4()"');
console.log('GIF btn onclick exists:', gifBtnExists);
console.log('MP4 btn onclick exists:', mp4BtnExists);

// 3. Fix DAM Craft: viewInDamCraft - check actual function
const damCraftFnIdx = html.indexOf('function viewInDamCraft');
console.log('viewInDamCraft fn exists:', damCraftFnIdx >= 0);
if (damCraftFnIdx >= 0) {
  console.log('viewInDamCraft fn content:', html.substring(damCraftFnIdx, damCraftFnIdx + 200));
}

