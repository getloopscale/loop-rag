/** The text of the lines that were found in a picture, in the order in which a person reads them (#530). */
import { type PdfTextItem, readingText } from './pdf-layout.js';
import type { PictureLine } from './ppocr-engine.js';

/** The rectangle of a line has a margin around its letters. */
const LETTERS = 0.6;

/** The angle of most of the text: a photo is rarely straight. */
function angleOf(lines: readonly PictureLine[]): number {
  const sorted = [...lines].sort((a, b) => a.angle - b.angle);
  const half = sorted.reduce((sum, line) => sum + line.width, 0) / 2;
  let passed = 0;
  return sorted.find((line) => (passed += line.width) >= half)?.angle ?? 0;
}

export function textOfLines(lines: readonly PictureLine[]): string {
  const angle = angleOf(lines);
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  // The reading order comes from the code that reads a PDF, where `y` grows upward.
  const items = lines.map(({ text, x, y, width, height }): PdfTextItem => ({
    str: text,
    x: x * cos + y * sin - width / 2,
    y: x * sin - y * cos,
    width,
    height: height * LETTERS,
    hasEOL: true,
  }));
  return readingText(items);
}
