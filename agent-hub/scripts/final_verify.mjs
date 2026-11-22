// Final full verification
import fs from 'fs';
const html = fs.readFileSync('agent-hub/public/index.html', 'utf8');
const gen = fs.readFileSync('flow_studio/generator.mjs', 'utf8');
const tpl = fs.readFileSync('resources/flow-template.html', 'utf8');

const checks = [
  ['Flow generator MAP_W/MAP_H', gen.includes('replaceAll("{{MAP_W}}"')],
  ['Flow template wire visibility', tpl.includes('stroke: #5A7090')],
  ['Flow template .path.hl glow filter', tpl.includes('filter: drop-shadow')],
  ['WA Flow: openWaFlowScreen()', html.includes('onclick="openWaFlowScreen()"')],
  ['WA Flow: calcWaFlow()', html.includes('function calcWaFlow')],
  ['WA Flow: confirmWaFlow()', html.includes('function confirmWaFlow')],
  ['AJO: switchDevice()', html.includes('function switchDevice')],
  ['AJO: Dynamic Island', html.includes('deviceDynamicIsland')],
  ['AJO: Android punch-hole', html.includes('devicePunchHole')],
  ['AJO: iOS button', html.includes('btnDeviceIos')],
  ['AJO: Android button', html.includes('btnDeviceAndroid')],
  ['AJO: exportInAppGif()', html.includes('function exportInAppGif')],
  ['AJO: exportInAppMp4()', html.includes('function exportInAppMp4')],
  ['AJO: Replay+GIF+MP4 header btns', html.includes('onclick="exportInAppGif()"')],
  ['AJO InWeb: BCP web frame', html.includes('viabcp.com/banca-por-internet')],
  ['Multi-Asset: handleBatchDrop()', html.includes('function handleBatchDrop')],
  ['Multi-Asset: previewBatchFilesOnCompositor()', html.includes('function previewBatchFilesOnCompositor')],
  ['Multi-Asset: addBatchImageToCompositor()', html.includes('function addBatchImageToCompositor')],
  ['Multi-Asset: dragover wired', html.includes('ondragover="event.preventDefault')],
  ['Multi-Asset: ondrop wired', html.includes('handleBatchDrop(event)')],
  ['Multi-Asset: 1 handleBatchFileSelect', (html.match(/function handleBatchFileSelect/g)||[]).length === 1],
  ['Editor: GIF tab', html.includes('data-fmt="gif"')],
  ['Editor: MP4 tab', html.includes('data-fmt="mp4"')],
  ['DAM Craft: viewInDamCraft fixed', html.includes('editorSourceImage = img')],
  ['DAM Craft: generateWithAIPrompt()', html.includes('function generateWithAIPrompt')],
  ['DAM Craft: executeAIGeneration()', html.includes('function executeAIGeneration')],
  ['DAM Craft: Generar btn updated', html.includes('onclick="generateWithAIPrompt()"')],
];

let pass = 0, fail = 0;
checks.forEach(([name, result]) => {
  const icon = result ? '✅' : '❌';
  console.log(icon + ' ' + name);
  if (result) pass++; else fail++;
});
console.log(`\n${pass}/${checks.length} checks passed, ${fail} failed`);

