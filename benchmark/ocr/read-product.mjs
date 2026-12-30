// Reads the pages with the OCR of the product, as an upload does.
//   npx tsx benchmark/ocr/read-product.mjs <folder of the pages> <part> <parts>
// One JSON line for each page goes to the output.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createOcrLoader } from '../../packages/core/src/domain/loaders/ocr-loader.ts';

const [folder, part, parts] = process.argv.slice(2);
const pages = JSON.parse(readFileSync(join(folder, 'pages.json'), 'utf8'));
for (const page of pages.filter((_, place) => place % Number(parts) === Number(part))) {
  const start = process.cpuUsage();
  let text = '';
  for await (const chunk of createOcrLoader().load(readFileSync(join(folder, page.file)), { sourceUri: page.id })) {
    text += chunk.text;
  }
  const { user, system } = process.cpuUsage(start);
  const megabytes = process.resourceUsage().maxRSS / 1024;
  console.log(JSON.stringify({ id: page.id, text, seconds: (user + system) / 1e6, megabytes }));
}
