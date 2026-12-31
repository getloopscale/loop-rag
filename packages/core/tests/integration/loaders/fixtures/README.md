# Loader Fixtures

Physical fixtures used by `tests/integration/loaders/*.test.ts` to exercise the
loader stack end-to-end (no mocks, no stubs). Per plan r1-1-loaders v1.1 D4 —
LoopScaleRag pioneers a fixture-based parser test pattern; neither r2r nor supavec
provided one we could imitate.

## Inventory

| Path | Format | Phase | What it exercises | Approx size |
|---|---|---|---|---|
| `txt/hello.txt` | TXT | T0.3 (happy) | UTF-8 decode of a short paragraph; default `sourceUri` behaviour | ~80 B |
| `md/recipe.md` | MD | T0.3 (happy) | Two `## ingredientes` / `## modo de preparo` H2 sections under one H1; section-based chunking | ~300 B |
| `html/article.html` | HTML | T0.3 (happy) | `<h1>` + two `<p>` + a `<script>` to be stripped | ~250 B |
| `pdf/sample.pdf` | PDF | T0.3 (happy) | 1 page text-only extraction via `unpdf` | ~1.3 KB |
| `txt/utf8-bom.txt` | TXT | T2.1 (edge, EC-2/EC-8) | BOM prefix + CRLF preservation; validates `.gitattributes -text` works | ~30 B |
| `md/nested-headings.md` | MD | T2.1 (edge) | H1→H3 depth jump; nested list; tests `headingPath` propagation | ~250 B |
| `html/script-tag.html` | HTML | T2.1 (edge) | `<script>` in `<head>` + `<body>` + `<style>` + `<noscript>`; tests strip rules | ~280 B |
| `pdf/two-pages.pdf` | PDF | T2.1 (edge) | 2 pages with distinct text; validates `pageNumber: 1` and `pageNumber: 2` emission | ~1.7 KB |
| `pdf/whitespace-page-1.pdf` | PDF | T2.1 (edge, EC-6) | 2 pages where page 1 is whitespace-only; validates skip + `pageNumber: 2` advance + `chunkIndex: 0` | ~1.7 KB |
| `pdf/encrypted.pdf` | PDF | T2.1 (edge, EC-7) | Password-protected PDF; validates `unpdf` throws and `LoaderError.cause` is preserved | ~1.5 KB |
| `formats.xlsx`, `formats-1904.xlsx` | XLSX | office | Dates, percentages and two sheets with the same columns, in both date systems of Excel (openpyxl) | ~15 KB each |
| `units.xlsx` | XLSX | office | Numbers with a currency, a unit and a format in thousands (written by hand) | ~2 KB |
| `hidden-sheets.xlsx` | XLSX | office | A hidden sheet, a very hidden one and a comment on a cell. openpyxl made it, and its comments were moved to the path that Excel uses, `xl/comments1.xml` | ~7 KB |
| `notes.docx` | DOCX | office | A comment, a footnote, a header and a footer (python-docx) | ~38 KB |
| `speaker-notes.pptx` | PPTX | office | The notes of a speaker and a hidden slide (python-pptx) | ~33 KB |
| `picture.docx` | DOCX | office | A picture with text between two paragraphs (python-docx) | ~43 KB |
| `picture.pptx` | PPTX | office | A slide whose text is a picture (python-pptx) | ~35 KB |

Total target: < 1 MB. Guarded programmatically by `tests/integration/loaders/fixtures.test.ts` (EC-8).

## How fixtures were generated

- **Text-shaped fixtures** (`hello.txt`, `recipe.md`, `nested-headings.md`, `article.html`, `script-tag.html`) — hand-written. Bytes preserved verbatim via `.gitattributes`.
- **`utf8-bom.txt`** — written from Node to guarantee the BOM + CRLF bytes survive:
  ```js
  fs.writeFileSync('utf8-bom.txt', Buffer.concat([
    Buffer.from([0xEF, 0xBB, 0xBF]),
    Buffer.from('Hello with BOM.\r\nLine 2.\r\n', 'utf-8'),
  ]));
  ```
- **PDFs** — generated locally with a transient `pdfkit` install. The generator scripts are NOT committed (plan r1-1-loaders v1.1 T0.3: "evitar runtime dependency"); the binary outputs are the source of truth. To regenerate:
  ```bash
  npm install --no-save pdfkit
  node -e "
    const PDFDocument = require('pdfkit');
    const fs = require('fs');
    function gen(out, pages) {
      const d = new PDFDocument({ autoFirstPage: false });
      d.pipe(fs.createWriteStream(out));
      for (const t of pages) { d.addPage(); d.fontSize(14).text(t); }
      d.end();
    }
    gen('tests/integration/loaders/fixtures/pdf/sample.pdf', ['Sample PDF — LoopScaleRag fixture for R1.1.\nLorem ipsum dolor sit amet.']);
    gen('tests/integration/loaders/fixtures/pdf/two-pages.pdf', ['Page one content.', 'Page two content.']);
    gen('tests/integration/loaders/fixtures/pdf/whitespace-page-1.pdf', ['   \n\n   ', 'Page two has real content.']);
  "
  ```
- **`encrypted.pdf`** — `pdfkit` with `userPassword: 'looprag-test'`. We never persist or test against the password — its only job is to make `unpdf` refuse to read:
  ```bash
  node -e "
    const PDFDocument = require('pdfkit');
    const fs = require('fs');
    const d = new PDFDocument({
      userPassword: 'looprag-test',
      ownerPassword: 'looprag-owner',
      permissions: { printing: 'lowResolution' },
    });
    d.pipe(fs.createWriteStream('tests/integration/loaders/fixtures/pdf/encrypted.pdf'));
    d.fontSize(14).text('Encrypted PDF — should never be readable without password.');
    d.end();
  "
  ```

## Cross-platform byte preservation

If you cloned this repo BEFORE v1.1 of plan r1-1-loaders landed, your working
tree may have CRLF↔LF normalisation already applied. After pulling, run:

```bash
git rm --cached -r tests/integration/loaders/fixtures/
git checkout -- tests/integration/loaders/fixtures/
```

to re-apply the `.gitattributes` rules. Verify with:

```bash
git check-attr -a tests/integration/loaders/fixtures/txt/utf8-bom.txt
# Expected: tests/integration/loaders/fixtures/txt/utf8-bom.txt: text: unset
```

## Adding a new fixture

1. Add the file under the matching format directory.
2. Update the inventory table above (path, format, phase, what it exercises, size).
3. Re-run `npm run test:integration -- tests/integration/loaders/fixtures.test.ts`
   to confirm the total dir size still satisfies the EC-8 guard.
4. Ensure the new fixture is referenced from at least one test in
   `tests/integration/loaders/*.test.ts` — orphan fixtures violate Inquebrável Rule 7.
