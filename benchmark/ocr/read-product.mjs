// Reads the pages with an engine of the product.
//   npx tsx benchmark/ocr/read-product.mjs <engine> <folder of the pages> <part> <parts>
// `product` is what an upload does today. `wasm-<finds>-<reads>` is PP-OCRv6 in WebAssembly, with the size of the
// model that finds the lines and of the one that reads them. `wasm-small-tiny-90` reads with `small` again the
// lines that `tiny` was less than 90% sure of. With `+turned` at the end, each page is turned by 90, 180 or 270
// degrees before the engine gets it. One JSON line for each page goes to the output.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import { textOfLines } from '../../packages/core/src/domain/loaders/picture-text.ts';
import { createEngine } from '../../packages/core/src/domain/loaders/ppocr-engine.ts';
import { startTesseract } from '../../packages/core/src/domain/loaders/tesseract-engine.ts';

const [asked, folder, part, parts] = process.argv.slice(2);
const [name, turned] = asked.split('+');
const sharp = createRequire(new URL('../../packages/core/package.json', import.meta.url))('sharp');
const [, finds, reads, below] = name.split('-');
const doubts = below === undefined ? undefined : { reads: 'small', below: Number(below) / 100 };
const engine = name === 'product' ? undefined : await createEngine(process.env.LOOPRAG_OCR_MODELS, { finds, reads, doubts });

async function read(picture) {
  if (engine === undefined) {
    const tesseract = await startTesseract();
    try {
      return await tesseract.read(picture);
    } finally {
      await tesseract.stop();
    }
  }
  const { lines, turns } = await engine.read(picture);
  const letters = lines.reduce((sum, line) => sum + line.text.length, 0);
  const confidence = lines.reduce((sum, line) => sum + line.confidence * line.text.length, 0) / Math.max(1, letters);
  return { text: textOfLines(lines), confidence, lines: lines.length, turns };
}

const pages = JSON.parse(readFileSync(join(folder, 'pages.json'), 'utf8'));
for (const [place, page] of pages.entries()) {
  if (place % Number(parts) !== Number(part)) continue;
  let picture = readFileSync(join(folder, page.file));
  if (turned) picture = await sharp(picture).rotate(90 * (1 + (Math.floor(place / Number(parts)) % 3))).png().toBuffer();
  const start = process.cpuUsage();
  let reading = { text: '', confidence: 0 };
  try {
    reading = await read(picture);
  } catch (error) {
    // A page that cannot be read is a page without text, as in an upload.
    console.error(`cannot read ${page.id}: ${String(error)}`);
  }
  const { user, system } = process.cpuUsage(start);
  const megabytes = process.resourceUsage().maxRSS / 1024;
  console.log(JSON.stringify({ id: page.id, ...reading, seconds: (user + system) / 1e6, megabytes }));
}
process.exit(0);
