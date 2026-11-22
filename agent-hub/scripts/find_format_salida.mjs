// Find and patch the DAM Craft "Formato de Salida" dropdown
import fs from 'fs';

let html = fs.readFileSync('agent-hub/public/index.html', 'utf8');

// Find the Formato de Salida select in DAM Craft
const lines = html.split('\n');
lines.forEach((l, i) => {
  if ((l.includes('Formato de Salida') || l.includes('formatoSalida') || l.includes('damcraftFormat') || l.includes('damCraftOutputFormat') || l.includes('outputFormat')) && (l.includes('select') || l.includes('label'))) {
    console.log((i+1) + ': ' + l.slice(0, 150));
  }
});

// Also search around DAM Craft section for select with JPEG
let damCraftIdx = html.indexOf('DAM Craft Automation Engine');
let searchArea = html.substring(damCraftIdx, damCraftIdx + 5000);
let jpegIdx = searchArea.indexOf('JPEG');
if (jpegIdx >= 0) {
  console.log('\nJPEG context in DAM Craft:');
  console.log(searchArea.substring(Math.max(0, jpegIdx - 300), jpegIdx + 400));
}

