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

interface OpenPicture {
  readonly picture: Picture;
  /** A copy with its longest side of `side` or less, where the lines are searched. */
  readonly copy: (side: number) => Promise<Picture>;
}

async function open(file: Uint8Array): Promise<OpenPicture> {
  const input = sharp(file, { limitInputPixels: MAX_PIXELS }).autoOrient();
  const { autoOrient } = await sharp(file, { limitInputPixels: MAX_PIXELS }).metadata();
  const longest = Math.max(autoOrient.width, autoOrient.height);
  const enlarged = Math.max(1, MIN_SIDE / Math.min(autoOrient.width, autoOrient.height));
  const sizeFor = (side: number): { width: number; height: number } => {
    const scale = Math.min(enlarged, side / longest);
    return { width: Math.max(1, Math.round(autoOrient.width * scale)), height: Math.max(1, Math.round(autoOrient.height * scale)) };
  };
  const size = sizeFor(longest > MAX_SIDE ? MAX_READING_SIDE : MAX_SIDE);
  const picture = await pixelsOf(input.flatten({ background: 'white' }).toColourspace('srgb'), size);
  const { data, width, height } = picture;
  return {
    picture,
    copy: async (side) =>
      Math.max(width, height) <= side ? picture : pixelsOf(sharp(data, { raw: { width, height, channels: 3 } }), sizeFor(side)),
  };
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

/** Where a line of the picture is after the page makes `turns` quarters of a turn to the left. */
export function turnedLine<Line extends Rectangle>(line: Line, turns: number, { width, height }: { width: number; height: number }): Line {
  const { x, y } = line;
  const places = [[x, y], [y, width - x], [width - x, height - y], [height - y, x]] as const;
  const [turnedX, turnedY] = places[turns]!;
  return { ...line, x: turnedX, y: turnedY, angle: line.angle - (turns * Math.PI) / 2 };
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

/** The lines of a picture, from left to right, and what is already read of them. */
interface Placed {
  readonly lines: Rectangle[];
  readonly known: Map<Rectangle, Read>;
  readonly turns: number;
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

  /**
   * Turns the lines until they are read from left to right. Most are, and nothing changes. The lines that
   * it read to know that come in `known`, because reading is most of the time of a page.
   */
  const upright = async (picture: Picture, found: Rectangle[]): Promise<Placed> => {
    const lengthOf = (some: readonly Rectangle[]): number => some.reduce((sum, line) => sum + Math.max(line.width, line.height), 0);
    const onSide = found.filter((line) => line.height >= ON_ITS_SIDE * line.width);
    const straight = found.filter((line) => line.width >= ON_ITS_SIDE * line.height);
    const turns = lengthOf(onSide) > lengthOf(straight) ? 1 : 0;
    const lines = turns === 0 ? found : found.map(({ x, y, width, height, angle }) => ({ x, y, width: height, height: width, angle: angle + Math.PI / 2 }));
    const longest = lines.filter((line) => line.width > line.height).sort((a, b) => b.width - a.width).slice(0, LINES_TO_ORIENT);
    const read = await readLines(picture, longest);
    if (surenessOf(read) < SURE) {
      const over = new Map(lines.map((line) => [line, { ...line, angle: line.angle + Math.PI }]));
      const longestOver = longest.map((line) => over.get(line)!);
      const other = await readLines(picture, longestOver);
      if (surenessOf(other) > surenessOf(read) + SURER) {
        return { lines: [...over.values()], known: new Map(longestOver.map((line, k) => [line, other[k]!])), turns: turns + 2 };
      }
    }
    return { lines, known: new Map(longest.map((line, k) => [line, read[k]!])), turns };
  };

  return {
    async read(file) {
      const { picture, copy } = await open(file);
      const search = async (side: number): Promise<Placed> => upright(picture, await linesOf(await copy(side), picture));
      let placed = await search(MAX_SIDE);
      const shrunk = Math.max(picture.width, picture.height) / MAX_SIDE;
      if (shrunk > 1 && placed.lines.length > 0) {
        const heights = placed.lines.map((line) => line.height).sort((a, b) => a - b);
        const low = heights[Math.floor(heights.length / 2)]! < LOW_LINE * shrunk;
        if (low || surenessOf([...placed.known.values()]) < LOST) placed = await search(MAX_SIDE_AGAIN);
      }
      const { lines, known, turns } = placed;
      const left = lines.filter((line) => !known.has(line));
      (await readLines(picture, left)).forEach((read, k) => known.set(left[k]!, read));
      if (second !== undefined) {
        const doubtful = lines.filter((line) => known.get(line)!.confidence < doubts!.below);
        (await readLines(picture, doubtful, second)).forEach((read, k) => {
          if (read.confidence > known.get(doubtful[k]!)!.confidence) known.set(doubtful[k]!, read);
        });
      }
      const words = lines.filter((line) => known.get(line)!.text !== '');
      return { lines: words.map((line) => ({ ...turnedLine(line, turns, picture), ...known.get(line)! })), turns };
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
