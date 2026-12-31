/**
 * Reads the text of a picture with the PP-OCRv6 models, in WebAssembly (#539).
 *
 * One model says where the lines of text are and the other reads each line. The steps between them are
 * those of the papers: differentiable binarization (Liao et al., 2020) gives a map of the text, each area
 * of the map becomes a turned rectangle, and CTC decoding turns the output of the reader into characters.
 *
 * It keeps a processor busy for seconds, so it runs in a thread (`ppocr-reader.ts`). Node runs this file as
 * it is, with its types removed: it imports no other file of the project.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';

import { env, InferenceSession, Tensor } from 'onnxruntime-web';
import sharp, { type Sharp } from 'sharp';

export type ModelSize = 'tiny' | 'small';

/** A line of text, in pixels of the upright page. `angle` is in radians, and `x` and `y` are its center. */
export interface PictureLine {
  readonly text: string;
  /** From 0 to 1: how sure the model is of the characters. */
  readonly confidence: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly angle: number;
}

/** Pixels, three bytes each: red, green and blue. */
export interface Picture {
  readonly data: Uint8Array;
  readonly width: number;
  readonly height: number;
}

export interface Rectangle {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly angle: number;
}

/** SECURITY: a small file can declare a huge picture. */
const MAX_PIXELS = 100_000_000;
/** The lines are searched at this size or less, and a small picture is enlarged. */
const MAX_SIDE = 2000;
/** The lines are read at this size or less: a scan of small letters loses them at the size above. */
const MAX_READING_SIDE = 5000;
const MIN_SIDE = 736;
/** Letters this low are not found at `MAX_SIDE`, nor on a page that reads like this. They are searched once more, larger. */
const LOW_LINE = 18;
const LOST = 0.6;
const MAX_SIDE_AGAIN = 4000;
/** The lines are searched in one part of the page after the other. The memory grows with the pixels of a part. */
const MAX_PART_PIXELS = 1_500_000;
/** The sides of what the detector gets are multiples of this. */
const STRIDE = 32;

const TEXT_AT = 0.3;
const MIN_AREA_SCORE = 0.5;
const MIN_LINE_SIDE = 3;
/** The map shows the core of a line. The rectangle grows by this ratio of its area to its perimeter. */
const GROW = 1.6;
const MAX_LINES = 1000;

/** The rectangle of a line has a margin around its letters: this much of its height is letters. */
const LETTERS = 0.6;
/** Rows of pixels that show where a line is blank. */
const INK_ROWS = 16;
/** A column of pixels is blank when it changes less than this share of what the line changes. */
const BLANK = 0.25;
/**
 * The space between two columns of text is this many times the height of the letters. The spaces of justified text
 * are as wide, but they are not in the same place in the next rows: two rows share this much of it.
 */
const GUTTER = 0.5;
const GUTTER_SHARED = 0.4;
/** It is seen in this many rows of text, one under the other. A row that ends before it says nothing, and few of them may follow. */
const GUTTER_ROWS = 7;
const SHORT_ROWS = 2;
/** A page can bend: the space moves to a side by this much of the way down at most. */
const GUTTER_SLOPE = 0.1;
/** The next row of a text is not farther than this many times the height of a line. */
const NEXT_ROW = 2.5;
/** What is on each side of the cut is this many times wider than high. The number of an item in a list is not a column. */
const COLUMN_WIDTH = 5;

const LINE_HEIGHT = 48;
const MIN_LINE_WIDTH = 320;
/** A longer line is squeezed. It bounds the memory too: a rule across a page can look like a line. */
const MAX_LINE_WIDTH = 3200;
/** Lines are read together up to this width in total. */
const MAX_WIDTH_AT_ONCE = 3200;
/** A line much taller than wide is a line on its side. */
const ON_ITS_SIDE = 1.5;
/** Lines read to know whether the page is upside down. Below `SURE` they are read the other way too, which has to be surer by `SURER`. */
const LINES_TO_ORIENT = 6;
const SURE = 0.9;
const SURER = 0.05;
/** A page is turned this many times at most, in case its lines point to both sides. */
const MAX_TURNS = 2;

async function pixelsOf(input: Sharp, size: { width: number; height: number }): Promise<Picture> {
  const { data, info } = await input
    .resize({ ...size, fit: 'fill' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels === 3) return { data, width: info.width, height: info.height };
  const pixels = new Uint8Array(info.width * info.height * 3);
  for (let i = 0, k = 0; i < pixels.length; i += 3, k += info.channels) pixels.fill(data[k]!, i, i + 3);
  return { data: pixels, width: info.width, height: info.height };
}

/** `sharp` does not read BMP, which a scanned page of a PDF comes in. This is the usual kind, with no compression. */
export function readBitmap(file: Uint8Array): Picture | undefined {
  if (file.length < 54 || file[0] !== 0x42 || file[1] !== 0x4d) return undefined;
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const [start, width, rows] = [view.getUint32(10, true), view.getInt32(18, true), view.getInt32(22, true)];
  const [bits, compression] = [view.getUint16(28, true), view.getUint32(30, true)];
  const height = Math.abs(rows);
  const bytes = bits / 8;
  const stride = Math.ceil((width * bytes) / 4) * 4;
  const known = (bits === 24 || bits === 32) && compression === 0 && width > 0 && height > 0;
  if (!known || width * height > MAX_PIXELS || start + stride * height > file.length) {
    throw new Error(`unsupported bitmap of ${String(bits)} bits, ${String(width)} by ${String(rows)}`);
  }
  const data = new Uint8Array(3 * width * height);
  for (let y = 0, to = 0; y < height; y += 1) {
    let from = start + stride * (rows > 0 ? height - 1 - y : y);
    for (let x = 0; x < width; x += 1, from += bytes, to += 3) {
      data[to] = file[from + 2]!;
      data[to + 1] = file[from + 1]!;
      data[to + 2] = file[from]!;
    }
  }
  return { data, width, height };
}

/** At its own size, or smaller when it is huge, or larger when it is tiny. */
async function open(file: Uint8Array): Promise<Picture> {
  const bitmap = readBitmap(file);
  const image =
    bitmap === undefined
      ? sharp(file, { limitInputPixels: MAX_PIXELS })
      : sharp(bitmap.data, { raw: { width: bitmap.width, height: bitmap.height, channels: 3 }, limitInputPixels: MAX_PIXELS });
  const { autoOrient } = await image.metadata();
  const input = image.autoOrient();
  const longest = Math.max(autoOrient.width, autoOrient.height);
  const enlarged = Math.max(1, MIN_SIDE / Math.min(autoOrient.width, autoOrient.height));
  const scale = Math.min(enlarged, (longest > MAX_SIDE ? MAX_READING_SIDE : MAX_SIDE) / longest);
  const size = { width: Math.max(1, Math.round(autoOrient.width * scale)), height: Math.max(1, Math.round(autoOrient.height * scale)) };
  return pixelsOf(input.flatten({ background: 'white' }).toColourspace('srgb'), size);
}

async function shrink(picture: Picture, side: number): Promise<Picture> {
  const { data, width, height } = picture;
  const scale = side / Math.max(width, height);
  if (scale >= 1) return picture;
  const size = { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
  return pixelsOf(sharp(data, { raw: { width, height, channels: 3 } }), size);
}

/** The picture after `turns` quarters of a turn to the left. */
export function turnPicture({ data, width, height }: Picture, turns: number): Picture {
  const onSide = turns % 2 === 1;
  const turned = { data: new Uint8Array(data.length), width: onSide ? height : width, height: onSide ? width : height };
  // Where the first pixel comes from, and how far the next one in the row and in the column are.
  const [first, across, down] = [
    [0, 1, width],
    [width - 1, width, -1],
    [width * height - 1, -1, -width],
    [width * (height - 1), -width, 1],
  ][turns]! as [number, number, number];
  for (let y = 0, to = 0; y < turned.height; y += 1) {
    let from = 3 * (first + y * down);
    for (let x = 0; x < turned.width; x += 1, from += 3 * across, to += 3) {
      turned.data[to] = data[from]!;
      turned.data[to + 1] = data[from + 1]!;
      turned.data[to + 2] = data[from + 2]!;
    }
  }
  return turned;
}

/** Samples a rectangle of the picture into `target`, a tensor of `[3, rows, columns]` with values from -1 to 1. */
function sample(
  { data, width, height }: Picture,
  { x, y, width: w, height: h, angle }: Rectangle,
  target: { data: Float32Array; offset: number; stride: number; plane: number; rows: number; columns: number },
): void {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  for (let row = 0; row < target.rows; row += 1) {
    const v = ((row + 0.5) / target.rows - 0.5) * h;
    for (let column = 0; column < target.columns; column += 1) {
      const u = ((column + 0.5) / target.columns - 0.5) * w;
      const px = Math.min(Math.max(x + u * cos - v * sin - 0.5, 0), width - 1);
      const py = Math.min(Math.max(y + u * sin + v * cos - 0.5, 0), height - 1);
      const [x0, y0] = [Math.floor(px), Math.floor(py)];
      const [fx, fy] = [px - x0, py - y0];
      const right = x0 + 1 < width ? 3 : 0;
      const down = y0 + 1 < height ? 3 * width : 0;
      const at = 3 * (y0 * width + x0);
      for (let c = 0; c < 3; c += 1) {
        const top = data[at + c]! * (1 - fx) + data[at + right + c]! * fx;
        const bottom = data[at + down + c]! * (1 - fx) + data[at + down + right + c]! * fx;
        // The models were trained with blue first.
        target.data[target.offset + (2 - c) * target.plane + row * target.stride + column] = (top * (1 - fy) + bottom * fy) / 127.5 - 1;
      }
    }
  }
}

interface Part {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** How much the pixels change along a row or a column of a part: a cut there goes through this much ink. */
function inkAlong({ data, width }: Picture, part: Part, across: 'row' | 'column', at: number): number {
  const length = across === 'row' ? part.width : part.height;
  const start = across === 'row' ? at * width + part.left : part.top * width + at;
  const step = across === 'row' ? 1 : width;
  let ink = 0;
  // The green of each pixel is enough.
  for (let k = 1; k < length; k += 1) ink += Math.abs(data[3 * (start + k * step) + 1]! - data[3 * (start + (k - 1) * step) + 1]!);
  return ink / length;
}

/** Cuts a large page near its middle, between two lines when there is a place. A page on its side is cut from top to bottom. */
export function partsOf(picture: Picture, part: Part = { left: 0, top: 0, width: picture.width, height: picture.height }): Part[] {
  const { left, top, width, height } = part;
  if (width * height <= MAX_PART_PIXELS) return [part];
  let best: { across: 'row' | 'column'; at: number; ink: number } | undefined;
  for (const [across, from, length] of [['row', top, height], ['column', left, width]] as const) {
    for (let at = from + Math.floor(length * 0.4); at <= from + length * 0.6; at += 1) {
      const ink = inkAlong(picture, part, across, at);
      if (best === undefined || ink < best.ink) best = { across, at, ink };
    }
  }
  const { across, at } = best!;
  const halves =
    across === 'row'
      ? [{ ...part, height: at - top }, { ...part, top: at, height: top + height - at }]
      : [{ ...part, width: at - left }, { ...part, left: at, width: left + width - at }];
  return halves.flatMap((half) => partsOf(picture, half));
}

/** The corners of the convex hull, by Andrew's monotone chain. The points come sorted by row. */
function hullOf(points: readonly (readonly [number, number])[]): (readonly [number, number])[] {
  const half = (list: readonly (readonly [number, number])[]): (readonly [number, number])[] => {
    const chain: (readonly [number, number])[] = [];
    for (const p of list) {
      while (chain.length > 1) {
        const [a, b] = [chain.at(-2)!, chain.at(-1)!];
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        chain.pop();
      }
      chain.push(p);
    }
    return chain.slice(0, -1);
  };
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return [...half(sorted), ...half(sorted.reverse())];
}

/** The smallest rectangle around the points. One of its sides is on a side of the hull. */
export function rectangleAround(points: readonly (readonly [number, number])[]): Rectangle {
  const hull = hullOf(points);
  let best: Rectangle | undefined;
  hull.forEach(([ax, ay], k) => {
    const [bx, by] = hull[(k + 1) % hull.length]!;
    // The angle that keeps the width closest to horizontal: between -45 and 45 degrees.
    let angle = Math.atan2(by - ay, bx - ax);
    angle -= Math.round(angle / (Math.PI / 2)) * (Math.PI / 2);
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const [x, y] of hull) {
      const [u, v] = [x * cos + y * sin, y * cos - x * sin];
      [left, right, top, bottom] = [Math.min(left, u), Math.max(right, u), Math.min(top, v), Math.max(bottom, v)];
    }
    const [width, height, u, v] = [right - left, bottom - top, (left + right) / 2, (top + bottom) / 2];
    if (best === undefined || width * height < best.width * best.height) {
      best = { x: u * cos - v * sin, y: u * sin + v * cos, width, height, angle };
    }
  });
  return best ?? { x: points[0]![0], y: points[0]![1], width: 0, height: 0, angle: 0 };
}

/** The areas of the map that are text, each one as a rectangle that covers the whole line. */
export function linesOnMap(map: Float32Array, columns: number, rows: number): Rectangle[] {
  const isText = new Uint8Array(map.length);
  for (let i = 0; i < map.length; i += 1) {
    if (map[i]! <= TEXT_AT) continue;
    // One pixel more to the right and below, so that a broken letter does not break its line.
    const [x, y] = [i % columns, Math.floor(i / columns)];
    isText[i] = 1;
    if (x + 1 < columns) isText[i + 1] = 1;
    if (y + 1 < rows) isText[i + columns] = 1;
    if (x + 1 < columns && y + 1 < rows) isText[i + columns + 1] = 1;
  }
  const found: Rectangle[] = [];
  const stack: number[] = [];
  for (let start = 0; start < isText.length && found.length < MAX_LINES; start += 1) {
    if (isText[start] !== 1) continue;
    isText[start] = 0;
    stack.push(start);
    let [sum, count] = [0, 0];
    const edges = new Map<number, [number, number]>();
    while (stack.length > 0) {
      const i = stack.pop()!;
      const [x, y] = [i % columns, Math.floor(i / columns)];
      sum += map[i]!;
      count += 1;
      const edge = edges.get(y);
      if (edge === undefined) edges.set(y, [x, x]);
      else if (x < edge[0]) edge[0] = x;
      else if (x > edge[1]) edge[1] = x;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const [nx, ny] = [x + dx, y + dy];
          const next = ny * columns + nx;
          if (nx < 0 || ny < 0 || nx >= columns || ny >= rows || isText[next] !== 1) continue;
          isText[next] = 0;
          stack.push(next);
        }
      }
    }
    if (sum / count < MIN_AREA_SCORE) continue;
    const core = rectangleAround([...edges].flatMap(([y, [left, right]]) => [[left, y], [right + 1, y], [left, y + 1], [right + 1, y + 1]] as const));
    if (Math.min(core.width, core.height) < MIN_LINE_SIDE) continue;
    const grow = (core.width * core.height * GROW) / (core.width + core.height);
    found.push({ ...core, width: core.width + grow, height: core.height + grow });
  }
  return found;
}

/** Where a line has no ink, from left to right, in pixels from its left end. A rule from top to bottom has no ink here. */
function blanksOf(picture: Picture, line: Rectangle): [from: number, to: number][] {
  const columns = Math.min(MAX_LINE_WIDTH, Math.round((line.width * 2 * INK_ROWS) / line.height));
  const plane = INK_ROWS * columns;
  const data = new Float32Array(3 * plane);
  sample(picture, { ...line, height: line.height * LETTERS }, { data, offset: 0, stride: columns, plane, rows: INK_ROWS, columns });
  const changes = Array.from({ length: columns }, (_, column) => {
    let [least, most] = [Infinity, -Infinity];
    for (let row = 0; row < INK_ROWS; row += 1) {
      const green = data[plane + row * columns + column]!;
      [least, most] = [Math.min(least, green), Math.max(most, green)];
    }
    return most - least;
  });
  const usual = [...changes].sort((a, b) => a - b)[Math.floor(columns * 0.9)]!;
  const blanks: [number, number][] = [];
  let from = 0;
  for (let column = 0; column <= columns; column += 1) {
    if (column < columns && changes[column]! < BLANK * usual) continue;
    if (column > from && from > 0 && column < columns) blanks.push([(from * line.width) / columns, (column * line.width) / columns]);
    from = column + 1;
  }
  return blanks;
}

interface Gap {
  readonly from: number;
  readonly to: number;
  /** The line that the gap is in. A gap between two lines has none. */
  readonly line?: Rectangle;
}
interface Row {
  readonly down: number;
  readonly height: number;
  readonly gaps: Gap[];
  readonly from: number;
  readonly to: number;
}

/**
 * The detector joins the lines of two columns that are close to each other. The space between them is a blank strip
 * that goes through many rows of text, which the space between two words does not, so the lines are cut there.
 */
export function cutAtGutters(picture: Picture, lines: readonly Rectangle[]): Rectangle[] {
  const flat = lines.filter((line) => line.width > line.height);
  const angle = flat.map((line) => line.angle).sort((a, b) => a - b)[Math.floor(flat.length / 2)] ?? 0;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const placed = flat
    .map((line) => ({ line, left: line.x * cos + line.y * sin - line.width / 2, down: line.y * cos - line.x * sin }))
    .sort((a, b) => a.down - b.down);
  const groups: (typeof placed)[] = [];
  for (const item of placed) {
    const row = [...groups].reverse().find(
      ([first, ...others]) =>
        item.down - first!.down < 0.5 * Math.min(item.line.height, first!.line.height) &&
        [first!, ...others].every((other) => Math.min(item.left + item.line.width, other.left + other.line.width) - Math.max(item.left, other.left) < item.line.height),
    );
    if (row === undefined) groups.push([item]);
    else row.push(item);
  }
  const rows = groups.map((items): Row => {
    const sorted = [...items].sort((a, b) => a.left - b.left);
    const height = Math.max(...items.map(({ line }) => line.height));
    const gaps = sorted.flatMap(({ line, left }, k): Gap[] => {
      const blanks = blanksOf(picture, line);
      const wide = GUTTER * LETTERS * line.height;
      const next = sorted[k + 1];
      return [
        ...blanks.filter(([from, to]) => to - from >= wide).map(([from, to]) => ({ from: left + from, to: left + to, line })),
        ...(next === undefined ? [] : [{ from: left + line.width, to: Math.max(left + line.width, next.left) }]),
      ];
    });
    return { down: items[0]!.down, height, gaps, from: sorted[0]!.left, to: Math.max(...items.map(({ line, left }) => left + line.width)) };
  });

  /** The gaps of the rows above or below that continue `gap`. */
  const follow = (start: number, gap: Gap, step: 1 | -1): Gap[] => {
    const found: Gap[] = [];
    let [last, { from, to }, short, missed] = [rows[start]!, gap, 0, false];
    for (let at = start + step; at >= 0 && at < rows.length; at += step) {
      const row = rows[at]!;
      const far = Math.abs(row.down - last.down);
      if (far > NEXT_ROW * last.height) break;
      if (row.to <= to || row.from >= from) {
        // The row ends at the gap or before it, or it stands on the other side.
        if (far > 0.5 * last.height && (short += 1) > SHORT_ROWS) break;
        continue;
      }
      const aside = GUTTER_SLOPE * Math.abs(row.down - rows[start]!.down) + 0.5 * GUTTER * LETTERS * row.height;
      const same = row.gaps.find(
        (other) =>
          Math.min(to, other.to) - Math.max(from, other.from) >= GUTTER_SHARED * LETTERS * row.height &&
          (other.line === undefined || Math.abs(other.from + other.to - gap.from - gap.to) / 2 <= aside),
      );
      if (same === undefined) {
        // One row can hide the space, such as a fold of the paper does. Two rows are a text that runs over it.
        if (missed) break;
        missed = true;
        continue;
      }
      found.push(same);
      // A page can bend, so the strip follows the gaps inside the lines.
      [from, to] = same.line === undefined ? [Math.max(from, same.from), Math.min(to, same.to)] : [same.from, same.to];
      [last, short, missed] = [row, 0, false];
    }
    return found;
  };

  const cuts = new Map<Rectangle, number[]>();
  rows.forEach((row, at) => {
    for (const gap of row.gaps) {
      if (gap.line === undefined || 1 + follow(at, gap, 1).length + follow(at, gap, -1).length < GUTTER_ROWS) continue;
      const { left } = placed.find(({ line }) => line === gap.line)!;
      cuts.set(gap.line, [...(cuts.get(gap.line) ?? []), (gap.from + gap.to) / 2 - left]);
    }
  });
  return lines.flatMap((line) => {
    const ends = [0];
    for (const cut of cuts.get(line) ?? []) {
      if (Math.min(cut - ends.at(-1)!, line.width - cut) >= COLUMN_WIDTH * LETTERS * line.height) ends.push(cut);
    }
    if (ends.length === 1) return [line];
    return ends.map((from, k) => {
      const to = ends[k + 1] ?? line.width;
      const along = (from + to - line.width) / 2;
      return { ...line, x: line.x + along * Math.cos(line.angle), y: line.y + along * Math.sin(line.angle), width: to - from };
    });
  });
}

/** The characters that the reader knows are inside its file: a list, one in each line. */
function charactersOf(model: Buffer): string[] {
  const name = Buffer.from('\u0009character\u0012');
  const at = model.lastIndexOf(name);
  if (at < 0) throw new Error('the model of the reader has no list of characters');
  let [length, shift, start] = [0, 0, at + name.length];
  for (let byte = 0x80; byte >= 0x80; shift += 7) {
    byte = model[start]!;
    start += 1;
    length |= (byte & 0x7f) << shift;
  }
  // The first output is `no character`, and the last one is a space.
  return ['', ...model.toString('utf8', start, start + length).replace(/\r?\n$/u, '').split(/\r?\n/u), ' '];
}

interface Read {
  readonly text: string;
  readonly confidence: number;
}

/** The same character twice in a row is one, unless `no character` is between them. */
export function decode(scores: Float32Array, steps: number, characters: readonly string[]): Read {
  const classes = scores.length / steps;
  let [text, sum, count, previous] = ['', 0, 0, 0];
  for (let step = 0; step < steps; step += 1) {
    let best = 0;
    for (let c = 1; c < classes; c += 1) if (scores[step * classes + c]! > scores[step * classes + best]!) best = c;
    if (best !== 0 && best !== previous) {
      text += characters[best] ?? '';
      sum += scores[step * classes + best]!;
      count += 1;
    }
    previous = best;
  }
  return { text: text.trim(), confidence: count === 0 ? 0 : sum / count };
}

export interface PageReading {
  readonly lines: PictureLine[];
  /** How many quarters of a turn to the left put the page upright. */
  readonly turns: number;
}

export interface Engine {
  read(file: Uint8Array): Promise<PageReading>;
}

export interface EngineModels {
  readonly finds: ModelSize;
  readonly reads: ModelSize;
  /** Another model reads again the lines that the first one was less sure of than `below`. */
  readonly doubts?: { readonly reads: ModelSize; readonly below: number };
}

interface Reader {
  readonly session: InferenceSession;
  readonly characters: readonly string[];
}

/** What the thread runs with: the choice of the measurement of #539. */
export const MODELS = { finds: 'small', reads: 'tiny', doubts: { reads: 'small', below: 0.95 } } as const satisfies EngineModels;

/** `model` is a part and a size, such as `det_small`. */
export const modelFile = (model: string): string => `PP-OCRv6_${model}.onnx`;

/** `folder` has the files of the models. */
export async function createEngine(folder: string, { finds, reads, doubts }: EngineModels): Promise<Engine> {
  env.wasm.numThreads = 1;
  const openReader = async (size: ModelSize): Promise<Reader> => {
    const file = readFileSync(join(folder, modelFile(`rec_${size}`)));
    return { session: await InferenceSession.create(file), characters: charactersOf(file) };
  };
  const reader = await openReader(reads);
  const second = doubts === undefined ? undefined : await openReader(doubts.reads);
  const detector = await InferenceSession.create(readFileSync(join(folder, modelFile(`det_${finds}`))));

  const linesOf = async (small: Picture, picture: Picture): Promise<Rectangle[]> => {
    const scale = picture.width / small.width;
    const found: Rectangle[] = [];
    for (const { left, top, width, height } of partsOf(small)) {
      const columns = Math.max(1, Math.round(width / STRIDE)) * STRIDE;
      const rows = Math.max(1, Math.round(height / STRIDE)) * STRIDE;
      const data = new Float32Array(3 * rows * columns);
      const whole = { x: left + width / 2, y: top + height / 2, width, height, angle: 0 };
      sample(small, whole, { data, offset: 0, stride: columns, plane: rows * columns, rows, columns });
      const output = await detector.run({ [detector.inputNames[0]!]: new Tensor('float32', data, [1, 3, rows, columns]) });
      const [sx, sy] = [width / columns, height / rows];
      for (const line of linesOnMap(output[detector.outputNames[0]!]!.data as Float32Array, columns, rows)) {
        found.push({
          x: (left + line.x * sx) * scale,
          y: (top + line.y * sy) * scale,
          width: line.width * sx * scale,
          height: line.height * sy * scale,
          angle: line.angle,
        });
      }
    }
    return found.slice(0, MAX_LINES);
  };

  const readLines = async (picture: Picture, lines: readonly Rectangle[], { session, characters } = reader): Promise<Read[]> => {
    const read: Read[] = [];
    const widthOf = (line: Rectangle): number => Math.min(MAX_LINE_WIDTH, Math.max(1, Math.round((LINE_HEIGHT * line.width) / line.height)));
    // Lines of about the same width together: each one is as wide as the widest of its group.
    const order = lines.map((_, k) => k).sort((a, b) => widthOf(lines[a]!) - widthOf(lines[b]!));
    while (order.length > 0) {
      const wide = (k: number): number => Math.max(MIN_LINE_WIDTH, widthOf(lines[k]!));
      let size = 1;
      while (size < order.length && (size + 1) * wide(order[size]!) <= MAX_WIDTH_AT_ONCE) size += 1;
      const group = order.splice(0, size);
      const columns = wide(group.at(-1)!);
      const plane = LINE_HEIGHT * columns;
      const data = new Float32Array(group.length * 3 * plane);
      group.forEach((k, place) => {
        sample(picture, lines[k]!, { data, offset: place * 3 * plane, stride: columns, plane, rows: LINE_HEIGHT, columns: widthOf(lines[k]!) });
      });
      const input = new Tensor('float32', data, [group.length, 3, LINE_HEIGHT, columns]);
      const output = (await session.run({ [session.inputNames[0]!]: input }))[session.outputNames[0]!]!;
      const [, steps, classes] = output.dims as [number, number, number];
      group.forEach((k, place) => {
        const scores = (output.data as Float32Array).subarray(place * steps * classes, (place + 1) * steps * classes);
        read[k] = decode(scores, steps, characters);
      });
    }
    return read;
  };

  const surenessOf = (read: readonly Read[]): number => read.reduce((sum, line) => sum + line.confidence, 0) / Math.max(1, read.length);

  /** How many quarters of a turn to the left put the page upright, and the lines that it read to know that. */
  const orient = async (picture: Picture, found: readonly Rectangle[]): Promise<{ turns: number; known: Map<Rectangle, Read> }> => {
    const lengthOf = (some: readonly Rectangle[]): number => some.reduce((sum, line) => sum + Math.max(line.width, line.height), 0);
    const onSide = found.filter((line) => line.height >= ON_ITS_SIDE * line.width);
    const straight = found.filter((line) => line.width >= ON_ITS_SIDE * line.height);
    const turns = lengthOf(onSide) > lengthOf(straight) ? 1 : 0;
    const longest = (turns === 0 ? found.filter((line) => line.width > line.height) : onSide)
      .sort((a, b) => Math.max(b.width, b.height) - Math.max(a.width, a.height))
      .slice(0, LINES_TO_ORIENT);
    const read = (angle: number): Promise<Read[]> =>
      readLines(
        picture,
        longest.map((line) =>
          turns === 0 ? { ...line, angle: line.angle + angle } : { ...line, width: line.height, height: line.width, angle: line.angle + Math.PI / 2 + angle },
        ),
      );
    const first = await read(0);
    if (surenessOf(first) < SURE && surenessOf(await read(Math.PI)) > surenessOf(first) + SURER) return { turns: turns + 2, known: new Map() };
    return { turns, known: new Map(turns === 0 ? longest.map((line, k) => [line, first[k]!]) : []) };
  };

  return {
    async read(file) {
      let picture = await open(file);
      let turns = 0;
      const search = async (side: number): Promise<{ lines: Rectangle[]; known: Map<Rectangle, Read> }> => {
        for (let tries = 0; ; tries += 1) {
          const lines = await linesOf(await shrink(picture, side), picture);
          const page = await orient(picture, lines);
          if (page.turns === 0 || tries === MAX_TURNS) return { lines, known: page.known };
          // The detector breaks the lines of a page on its side in pieces, so they are searched again.
          picture = turnPicture(picture, page.turns);
          turns = (turns + page.turns) % 4;
        }
      };
      let { lines, known } = await search(MAX_SIDE);
      const shrunk = Math.max(picture.width, picture.height) / MAX_SIDE;
      if (shrunk > 1 && lines.length > 0) {
        const heights = lines.map((line) => line.height).sort((a, b) => a - b);
        const low = heights[Math.floor(heights.length / 2)]! < LOW_LINE * shrunk;
        if (low || surenessOf([...known.values()]) < LOST) ({ lines, known } = await search(MAX_SIDE_AGAIN));
      }
      lines = cutAtGutters(picture, lines);
      const left = lines.filter((line) => !known.has(line));
      (await readLines(picture, left)).forEach((read, k) => known.set(left[k]!, read));
      if (second !== undefined) {
        const doubtful = lines.filter((line) => known.get(line)!.confidence < doubts!.below);
        (await readLines(picture, doubtful, second)).forEach((read, k) => {
          if (read.confidence > known.get(doubtful[k]!)!.confidence) known.set(doubtful[k]!, read);
        });
      }
      const words = lines.filter((line) => known.get(line)!.text !== '');
      return { lines: words.map((line) => ({ ...line, ...known.get(line)! })), turns };
    },
  };
}

/** What the thread sends: once when it is ready, and then once for each picture, in order. */
export type ThreadReply = { readonly lines: PictureLine[] } | { readonly error: string };

const { ocrModels } = (workerData ?? {}) as { ocrModels?: string };
if (parentPort !== null && ocrModels !== undefined) {
  const port = parentPort;
  const reply = async (reading: Promise<Pick<PageReading, 'lines'>>): Promise<void> => {
    port.postMessage(
      await reading.then(
        ({ lines }): ThreadReply => ({ lines }),
        (error: unknown): ThreadReply => ({ error: String(error) }),
      ),
    );
  };
  const engine = createEngine(ocrModels, MODELS);
  void reply(engine.then(() => ({ lines: [] })));
  port.on('message', (file: Uint8Array) => void reply(engine.then((ready) => ready.read(file))));
}
