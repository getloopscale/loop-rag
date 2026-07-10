/**
 * M4 tier-1 geometry CEILING PROBE (Option C dogfood — evidence, not a feature).
 *
 * Runs the pure-TS hi_res geometry loader (`createUnpdfLoader({ textOnly:false })`)
 * over a corpus of REAL hard PDFs (borderless financial tables, dense tables,
 * academic multi-column, OCR/scanned, pure form) and captures deterministic
 * extraction-quality evidence per PDF: chunk/table counts, text volume, table
 * samples, and an OCR-gap flag (no text layer → tier-1 cannot play; docling/OCR
 * is the only backend for that axis).
 *
 * It measures the loader OUTPUT only — no DB, no network, no LLM. Honesty (Rule 3):
 * it presents samples for human judgment; it does NOT fabricate a quality score.
 * The fast tier (textOnly:true) is run for contrast so the table-delta of hi_res
 * is visible.
 *
 * Usage:
 *   node --import tsx eval/pdf-ceiling-probe.ts [--extra id=/abs/path.pdf ...]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createUnpdfLoader } from '../src/domain/loaders/index.js';
import type { LoadedChunk } from '../src/domain/loaders/types.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..'); // packages/core/eval -> repo root
const OCR_GAP_CHARS = 200; // below this, the PDF has effectively no text layer (image-only)

// Sound genuine-table classifier (#91) — a CONTENT check on the emitted grid, independent of the
// FP proxy (which under-counts bullet columns). Mirrors the reconstructTables guards on strings:
// strip marker/whitespace columns, then require ≥2 surviving columns, not-all-prose, and variation.
// Pre-fix this correctly reclassifies bullet-list "tables" as non-genuine (the proxy could not).
// Kept in sync with `packages/core/src/domain/loaders/pdf-tables.ts` MARKER_RE (independent oracle, #91).
const MARKER_RE = /^\s*(?:[•·▪▫◦‣∙◆◇○●■□▶►▸▹➤➜➔➙→⇒»›★☆✓✔*–—\-]|\(?[0-9]{1,2}[.)]|\(?[a-z][.)]|\(?[ivxlc]+[.)])\s*$/i;
function isGenuineDataTable(rows: readonly string[][]): boolean {
  if (rows.length === 0) return false;
  const ncols = Math.max(...rows.map((r) => r.length));
  const realCols: number[] = [];
  for (let k = 0; k < ncols; k++) {
    const cells = rows.map((r) => r[k] ?? '');
    const nonData = cells.filter((c) => c.trim() === '' || MARKER_RE.test(c)).length;
    if (nonData / cells.length < 0.8) realCols.push(k);
  }
  if (realCols.length < 2) return false;
  const median = (arr: number[]): number => arr.slice().sort((a, b) => a - b)[Math.floor(arr.length / 2)] ?? 0;
  const allLong = realCols.every((k) => median(rows.map((r) => (r[k] ?? '').trim().length)) >= 40);
  if (allLong) return false;
  const hasVariation = realCols.some((k) => new Set(rows.map((r) => (r[k] ?? '').trim())).size >= 2);
  return hasVariation;
}

interface CorpusEntry {
  id: string;
  axis: string;
  path: string;
  provenance: string;
}

interface PdfResult {
  id: string;
  axis: string;
  status: 'measured' | 'skipped_external' | 'missing' | 'error';
  reason?: string;
  hi_res?: {
    total_chunks: number;
    table_chunks: number;
    table_false_positives: number;
    table_genuine: number;
    image_chunks: number;
    text_chunks: number;
    text_chars: number;
    pages_seen: number;
    duration_ms: number;
    ocr_gap: boolean;
    text_sample: string;
    table_samples: string[][][]; // up to 2 tables, up to 4 rows each
  };
  fast_tier?: { text_chars: number; total_chunks: number };
}

async function collect(stream: AsyncIterable<LoadedChunk>): Promise<LoadedChunk[]> {
  const out: LoadedChunk[] = [];
  for await (const c of stream) out.push(c);
  return out;
}

async function measure(buf: Buffer): Promise<PdfResult['hi_res'] & { fast_chars: number; fast_total: number }> {
  // Fast tier (contrast) — text only, no table reconstruction.
  const fast = await collect(createUnpdfLoader({ textOnly: true, extractImages: () => Promise.resolve([]) }).load(buf));
  const fastChars = fast.reduce((n, c) => n + c.text.length, 0);

  // Hi_res tier-1 geometry.
  const h0 = Date.now();
  const hi = await collect(createUnpdfLoader({ textOnly: false, extractImages: () => Promise.resolve([]) }).load(buf));
  const durationMs = Date.now() - h0;

  const tableChunks = hi.filter((c) => c.meta.contentType === 'table');
  const imageChunks = hi.filter((c) => c.meta.contentType === 'image');
  const textChunks = hi.filter((c) => c.meta.contentType === undefined);
  const textChars = hi.reduce((n, c) => n + (c.meta.contentType === undefined ? c.text.length : 0), 0);
  const pages = new Set(hi.map((c) => c.meta.pageNumber).filter((p): p is number => typeof p === 'number'));

  const tableSamples = tableChunks
    .slice(0, 2)
    .map((c) => (c.meta.table?.rows ?? []).slice(0, 4));

  // Precision proxy: a GENUINE data table has ≥2 populated cells on most rows.
  // A "table" whose rows are dominated by a single populated cell is prose / a
  // bullet list misclassified as a table (a false positive). Fraction of detected
  // tables that are column-dominant → the heuristic's false-positive rate proxy.
  const columnDominant = tableChunks.filter((c) => {
    const rows = c.meta.table?.rows ?? [];
    if (rows.length === 0) return false;
    const multiCell = rows.filter((r) => r.filter((cell) => (cell ?? '').trim().length > 0).length >= 2).length;
    return multiCell / rows.length < 0.5; // <50% of rows have ≥2 populated cells
  }).length;

  const genuine = tableChunks.filter((c) => isGenuineDataTable(c.meta.table?.rows ?? [])).length;

  return {
    total_chunks: hi.length,
    table_chunks: tableChunks.length,
    table_false_positives: columnDominant,
    table_genuine: genuine,
    image_chunks: imageChunks.length,
    text_chunks: textChunks.length,
    text_chars: textChars,
    pages_seen: pages.size,
    duration_ms: durationMs,
    ocr_gap: textChars < OCR_GAP_CHARS,
    text_sample: (textChunks[0]?.text ?? '').slice(0, 400).replace(/\s+/g, ' ').trim(),
    table_samples: tableSamples,
    fast_chars: fastChars,
    fast_total: fast.length,
  };
}

function parseExtra(argv: string[]): Record<string, string> {
  const extra: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--extra' && argv[i + 1]) {
      const eq = argv[i + 1]!.indexOf('=');
      if (eq > 0) extra[argv[i + 1]!.slice(0, eq)] = argv[i + 1]!.slice(eq + 1);
      i++;
    }
  }
  return extra;
}

async function main(): Promise<void> {
  const manifestPath = resolve(HERE, 'fixtures', 'pdf-corpus', 'hard-manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { corpus: CorpusEntry[] };
  const extra = parseExtra(process.argv.slice(2));

  const results: PdfResult[] = [];
  for (const entry of manifest.corpus) {
    const localOverride = extra[entry.id];
    let abs: string | null = null;
    if (localOverride) abs = resolve(localOverride);
    else if (entry.path.startsWith('EXTERNAL:')) {
      results.push({ id: entry.id, axis: entry.axis, status: 'skipped_external', reason: 'no local path — pass --extra ' + entry.id + '=/abs/path.pdf' });
      continue;
    } else abs = resolve(REPO_ROOT, entry.path);

    if (!abs || !existsSync(abs)) {
      results.push({ id: entry.id, axis: entry.axis, status: 'missing', reason: 'file not found: ' + abs });
      continue;
    }
    try {
      const buf = readFileSync(abs);
      const m = await measure(buf);
      const { fast_chars, fast_total, ...hi } = m;
      results.push({ id: entry.id, axis: entry.axis, status: 'measured', hi_res: hi, fast_tier: { text_chars: fast_chars, total_chunks: fast_total } });
      process.stderr.write(`  measured ${entry.id} (${entry.axis}): ${hi.total_chunks} chunks, ${hi.table_chunks} tables, ${hi.text_chars} text chars${hi.ocr_gap ? '  [OCR-GAP]' : ''}\n`);
    } catch (err) {
      results.push({ id: entry.id, axis: entry.axis, status: 'error', reason: err instanceof Error ? err.message : String(err) });
      process.stderr.write(`  ERROR ${entry.id}: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }

  const outDir = resolve(HERE, 'baselines');
  mkdirSync(outDir, { recursive: true });
  const outJson = resolve(outDir, 'pdf-ceiling-probe.json');
  writeFileSync(outJson, JSON.stringify({ generated_by: 'pdf-ceiling-probe.ts', ocr_gap_chars: OCR_GAP_CHARS, results }, null, 2));
  process.stdout.write(JSON.stringify({ results }, null, 2) + '\n');
  process.stderr.write(`\nwrote ${outJson}\n`);
}

main().catch((err) => {
  process.stderr.write(String(err instanceof Error ? err.stack : err) + '\n');
  process.exit(1);
});
