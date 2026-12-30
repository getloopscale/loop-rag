/** A small PDF with real text. Each page is a list of lines, and a line can have several columns. */
export function makePdf(pages: readonly (readonly (string | readonly string[])[])[]): Buffer {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids: string[] = [];
  for (const lines of pages) {
    const text = lines
      .flatMap((line, row) =>
        (typeof line === 'string' ? [line] : line).map(
          (cell, column) => `BT /F1 11 Tf ${String(50 + column * 200)} ${String(740 - row * 20)} Td (${cell}) Tj ET`,
        ),
      )
      .join('\n');
    objects.push(`<< /Length ${String(text.length)} >>\nstream\n${text}\nendstream`);
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${String(objects.length)} 0 R >>`,
    );
    kids.push(`${String(objects.length)} 0 R`);
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${String(pages.length)} >>`;
  let file = '%PDF-1.4\n';
  const offsets = objects.map((object, n) => {
    const offset = file.length;
    file += `${String(n + 1)} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const table = offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  const size = String(objects.length + 1);
  return Buffer.from(
    `${file}xref\n0 ${size}\n0000000000 65535 f \n${table}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${String(file.length)}\n%%EOF\n`,
    'latin1',
  );
}

/** Sentences long enough for the PDF not to be taken for a scan. */
export const proseLines = (about: string, count = 12): string[] =>
  Array.from({ length: count }, (_, n) => `The ${about} rule number ${String(n + 1)} says what each person has to do first.`);
