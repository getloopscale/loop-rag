/** The text of the lines that were found in a picture, in the order in which a person reads them (#530). */
import type { PictureLine } from './ppocr-engine.js';

/** The rectangle of a line has a margin around its letters: this much of its height is letters. */
const LETTERS = 0.6;
/** A line belongs to the block above it when the space between them is at most this many times its height. */
const LINE_GAP = 1.8;
/** The letters of a block have about the same size: a title is not a part of the text below it. */
const SAME_SIZE = 1.6;
/** A block of text has this many lines or more. What is alone can be the cell of a table. */
const BLOCK_LINES = 2;
/** A line of prose: this many letters, and more letters than anything else. */
const PROSE_LETTERS = 12;
const PROSE_SHARE = 0.6;
/** Two blocks that overlap by less than this share of their width are side by side. */
const SIDE_BY_SIDE = 0.05;

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}
interface Line extends Box {
  readonly text: string;
}
/** Lines of prose, one under the other, or the cells of one row, from left to right. */
interface Block extends Box {
  readonly lines: Line[];
  readonly isProse: boolean;
}

const middle = (box: Box): number => (box.top + box.bottom) / 2;
const heightOf = (box: Box): number => box.bottom - box.top;
const widthOf = (box: Box): number => box.right - box.left;
/** How much two boxes share from left to right. Below zero, it is the space between them. */
const overlap = (a: Box, b: Box): number => Math.min(a.right, b.right) - Math.max(a.left, b.left);

function around(boxes: readonly Box[]): Box {
  return {
    left: Math.min(...boxes.map((box) => box.left)),
    right: Math.max(...boxes.map((box) => box.right)),
    top: Math.min(...boxes.map((box) => box.top)),
    bottom: Math.max(...boxes.map((box) => box.bottom)),
  };
}

function isProse(text: string): boolean {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  return letters >= PROSE_LETTERS && letters / text.replace(/\s/g, '').length >= PROSE_SHARE;
}

/** The angle of most of the text: a photo is rarely straight. */
function angleOf(lines: readonly PictureLine[]): number {
  const sorted = [...lines].sort((a, b) => a.angle - b.angle);
  const half = sorted.reduce((sum, line) => sum + line.width, 0) / 2;
  let passed = 0;
  return sorted.find((line) => (passed += line.width) >= half)?.angle ?? 0;
}

/** The lines without their margins, on a page that is straight. */
function straighten(lines: readonly PictureLine[]): Line[] {
  const angle = angleOf(lines);
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return lines.map(({ text, x, y, width, height }) => {
    const [across, down] = [x * cos + y * sin, y * cos - x * sin];
    const letters = height * LETTERS;
    const half = Math.max(letters, width - (height - letters)) / 2;
    return { text, left: across - half, right: across + half, top: down - letters / 2, bottom: down + letters / 2 };
  });
}

/** `line` continues the text that ends with `last`, and no other line is between them or beside it under the same text. */
function continues(line: Line, last: Line, lines: readonly Line[]): boolean {
  const [low, high] = [heightOf(line), heightOf(last)].sort((a, b) => a - b) as [number, number];
  const gap = line.top - last.bottom;
  if (gap < -0.5 * heightOf(line) || gap > LINE_GAP * high || high > SAME_SIZE * low) return false;
  if (overlap(line, last) < 0.5 * Math.min(widthOf(line), widthOf(last))) return false;
  return !lines.some((other) => {
    if (other === line || other === last) return false;
    const between = other.top > last.top && other.top < line.top && overlap(other, last) > 0 && overlap(other, line) > 0;
    const beside = Math.abs(middle(other) - middle(line)) < 0.5 * heightOf(line) && overlap(other, last) > 0.3 * widthOf(other);
    return between || beside;
  });
}

/** The blocks of prose, and the rest in rows: a table or a form keeps a label and its figures together. */
function blocksOf(lines: readonly Line[]): Block[] {
  const groups: Line[][] = [];
  for (const line of [...lines].sort((a, b) => a.top - b.top)) {
    const above = groups.filter((group) => continues(line, group.at(-1)!, lines));
    const nearest = above.sort((a, b) => b.at(-1)!.bottom - a.at(-1)!.bottom)[0];
    if (nearest === undefined) groups.push([line]);
    else nearest.push(line);
  }
  const hasProse = (group: readonly Line[]): boolean =>
    group.length >= BLOCK_LINES && group.filter((line) => isProse(line.text)).length > group.length / 2;
  const prose = groups.filter(hasProse).map((group): Block => ({ ...around(group), lines: group, isProse: true }));

  const rows: Block[] = [];
  const cells = groups.filter((group) => !hasProse(group)).flat();
  for (const cell of cells.sort((a, b) => middle(a) - middle(b))) {
    const at = rows.findIndex((row) => {
      // The row can be tilted, so what counts is the cell beside this one. It does not grow with each cell that it gets.
      const beside = row.lines.reduce((nearest, other) => (overlap(other, cell) > overlap(nearest, cell) ? other : nearest));
      return (
        Math.abs(middle(beside) - middle(cell)) < 0.5 * Math.max(heightOf(beside), heightOf(cell)) &&
        !prose.some(
          (block) =>
            block.top < cell.bottom && block.bottom > cell.top &&
            block.left >= Math.min(row.right, cell.right) - 1 && block.right <= Math.max(row.left, cell.left) + 1,
        )
      );
    });
    const together = at < 0 ? [cell] : [...rows[at]!.lines, cell];
    rows.splice(at < 0 ? rows.length : at, 1, { ...around(together), lines: together.sort((a, b) => a.left - b.left), isProse: false });
  }
  return [...prose, ...rows];
}

/**
 * The order of Breuel ("High performance document layout analysis", 2003). A block comes before another one
 * that is under it. It also comes before one on its right, unless a third one runs over both between them, as
 * a title does.
 */
function inOrder(blocks: readonly Block[]): Block[] {
  const fromTop = [...blocks].sort((a, b) => a.top - b.top);
  const shares = (a: Box, b: Box): boolean => overlap(a, b) > SIDE_BY_SIDE * Math.min(widthOf(a), widthOf(b));
  const isBetween = (block: Block, a: Block, b: Block): boolean =>
    block !== a && block !== b && middle(block) > Math.min(a.top, b.top) && middle(block) < Math.max(a.bottom, b.bottom) &&
    block.top < Math.max(a.top, b.top) && block.bottom > Math.min(a.bottom, b.bottom) && shares(block, a) && shares(block, b);
  const comesBefore = (a: Block, b: Block): boolean =>
    shares(a, b) ? middle(a) < middle(b) : a.left < b.left && !fromTop.some((block) => isBetween(block, a, b));

  const ordered = new Set<Block>();
  const waiting = new Set<Block>();
  const place = (block: Block): void => {
    if (waiting.has(block)) return;
    waiting.add(block);
    for (const other of fromTop) if (!waiting.has(other) && comesBefore(other, block)) place(other);
    ordered.add(block);
  };
  fromTop.forEach(place);
  return [...ordered];
}

export function textOfLines(lines: readonly PictureLine[]): string {
  return inOrder(blocksOf(straighten(lines)))
    .map((block) => block.lines.map((line) => line.text).join(block.isProse ? '\n' : '   '))
    .join('\n');
}
