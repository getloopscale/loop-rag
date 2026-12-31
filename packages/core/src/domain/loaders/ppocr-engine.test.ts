import { describe, expect, it } from 'vitest';

import { encodeBmp } from './pdf-images.js';
import { textOfLines } from './picture-text.js';
import { cutAtGutters, decode, linesOnMap, partsOf, type Picture, type PictureLine, readBitmap, type Rectangle, turnPicture } from './ppocr-engine.js';

/** A map of text where the rectangles are text and the rest is not. */
function mapWith(columns: number, rows: number, ...areas: [x: number, y: number, width: number, height: number][]): Float32Array {
  const map = new Float32Array(columns * rows);
  for (const [x, y, width, height] of areas) {
    for (let row = y; row < y + height; row += 1) map.fill(0.9, row * columns + x, row * columns + x + width);
  }
  return map;
}

describe('readBitmap', () => {
  const pixels = Uint8ClampedArray.from({ length: 3 * 3 * 2 }, (_, k) => 10 * k);

  it('gives the pixels that were encoded, in the order of the page', () => {
    expect(readBitmap(encodeBmp(pixels, 3, 2, 3))).toEqual({ data: new Uint8Array(pixels), width: 3, height: 2 });
  });

  it('leaves another format to somebody else, and refuses a bitmap that is cut or that says it is huge', () => {
    expect(readBitmap(new Uint8Array(100))).toBeUndefined();
    const bitmap = encodeBmp(pixels, 3, 2, 3);
    expect(() => readBitmap(bitmap.subarray(0, bitmap.length - 4))).toThrow('unsupported bitmap');
    bitmap.writeInt32LE(2_000_000, 18);
    expect(() => readBitmap(bitmap)).toThrow('unsupported bitmap');
  });
});

describe('partsOf', () => {
  /** A page of `width` by `height` with a stripe of ink in each 40 rows, which leaves 10 rows blank. */
  const striped = (width: number, height: number, onSide: boolean): Picture => {
    const data = new Uint8Array(3 * width * height).fill(255);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) if ((onSide ? x : y) % 40 < 30 && (onSide ? y : x) % 7 < 3) data.fill(0, 3 * (y * width + x), 3 * (y * width + x) + 3);
    }
    return { data, width, height };
  };

  it('leaves a small page whole', () => {
    expect(partsOf(striped(1000, 1400, false))).toEqual([{ left: 0, top: 0, width: 1000, height: 1400 }]);
  });

  it.each([false, true])('cuts a large page between two lines, and loses no pixel (on its side: %s)', (onSide) => {
    const [width, height] = [1500, 2100];
    const parts = partsOf(striped(width, height, onSide));
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((part) => part.width * part.height <= 1_500_000)).toBe(true);
    expect(parts.reduce((sum, part) => sum + part.width * part.height, 0)).toBe(width * height);
    for (const { left, top } of parts) {
      const cut = onSide ? left : top;
      expect(cut === 0 || cut % 40 >= 30, `cut at ${String(cut)}`).toBe(true);
    }
  });
});

describe('turnPicture', () => {
  // A row of three pixels: 1, 2 and 3.
  const row: Picture = { data: Uint8Array.from([1, 1, 1, 2, 2, 2, 3, 3, 3]), width: 3, height: 1 };

  it.each([
    [0, [1, 2, 3], 3],
    [1, [3, 2, 1], 1],
    [2, [3, 2, 1], 3],
    [3, [1, 2, 3], 1],
  ])('turns the pixels %i quarters to the left', (turns, order, width) => {
    const turned = turnPicture(row, turns);
    expect([...turned.data].filter((_, k) => k % 3 === 0)).toEqual(order);
    expect([turned.width, turned.height]).toEqual([width, 3 / width]);
  });
});

describe('linesOnMap', () => {
  it('gives each line of text a rectangle around it', () => {
    const lines = linesOnMap(mapWith(200, 100, [20, 10, 120, 8], [20, 60, 80, 8]), 200, 100);

    expect(lines).toHaveLength(2);
    expect(lines[0]!.x).toBeCloseTo(80, -1);
    expect(lines[0]!.width).toBeGreaterThan(120);
    expect(lines[1]!.y).toBeCloseTo(64, -1);
    expect(lines.every((line) => Math.abs(line.angle) < 0.01)).toBe(true);
  });

  it('leaves out a spot too small to be a line, and an area that is hardly text', () => {
    const map = mapWith(100, 50, [10, 10, 1, 1]);
    map.fill(0.35, 30 * 100 + 10, 30 * 100 + 60);
    expect(linesOnMap(map, 100, 50)).toEqual([]);
  });
});

describe('cutAtGutters', () => {
  const HEIGHT = 30;
  type Words = [from: number, to: number][];
  /** Words of five letters from `from` to `to`. `shift` moves the spaces, as in real text. */
  const words = (from: number, to: number, shift: number): Words => {
    const all: Words = [];
    for (let x = from; x < to; x += 40 + ((x + shift * 13) % 17)) all.push([x, Math.min(to, x + 34 + ((x + shift * 13) % 17))]);
    return all;
  };
  /** A page with one row of letters for each list of words. Each row is one line of the detector. */
  const page = (rows: Words[], tilt = 0): { picture: Picture; lines: Rectangle[] } => {
    const [width, height] = [1200, 100 + rows.length * HEIGHT];
    const data = new Uint8Array(3 * width * height).fill(250);
    rows.forEach((row, k) => {
      for (const [from, to] of row) {
        for (let x = from; x < to; x += 1) {
          const top = Math.round(50 + k * HEIGHT + (x - 600) * tilt);
          for (let y = top; y < top + 18; y += 1) if (y % 6 < 3 || x % 7 < 3) data.fill(20, 3 * (y * width + x), 3 * (y * width + x) + 3);
        }
      }
    });
    const lines = rows.map((row, k): Rectangle => {
      const [from, to] = [row[0]![0] - 6, row.at(-1)![1] + 6];
      const x = (from + to) / 2;
      return { x, y: 59 + k * HEIGHT + (x - 600) * tilt, width: to - from, height: HEIGHT, angle: Math.atan(tilt) };
    });
    return { picture: { data, width, height }, lines };
  };
  const ROWS = Array.from({ length: 8 }, (_, k) => k);

  it.each([0, 0.03])('cuts each line that runs over two columns where the space between them is (tilt %s)', (tilt) => {
    const { picture, lines } = page(ROWS.map((k) => [...words(100, 560, k), ...words(578, 1100, k + 5)]), tilt);
    const cut = cutAtGutters(picture, lines);
    expect(cut).toHaveLength(16);
    for (const [k, line] of cut.entries()) {
      const end = k % 2 === 0 ? line.x + line.width / 2 : line.x - line.width / 2;
      expect(Math.abs(end - 569), `line ${String(k)} ends at ${String(end)}`).toBeLessThan(9);
    }
  });

  it('leaves the lines of one column as they are', () => {
    const { picture, lines } = page(ROWS.map((k) => words(100, 1100, k)));
    expect(cutAtGutters(picture, lines)).toEqual(lines);
  });

  it('leaves the title over two columns, and the number of each item of a list', () => {
    const { picture, lines } = page([words(100, 1100, 3), ...ROWS.map((k): Words => [...words(100, 560, k), ...words(578, 1100, k + 5)])]);
    const cut = cutAtGutters(picture, lines);
    expect(cut[0]).toEqual(lines[0]);
    expect(cut).toHaveLength(17);
    const list = page(ROWS.map((k): Words => [[100, 120], ...words(150, 1100, k)]));
    expect(cutAtGutters(list.picture, list.lines)).toEqual(list.lines);
  });

  it('does not take a wide space in three rows for the space between two columns', () => {
    const { picture, lines } = page(ROWS.map((k): Words => (k < 3 ? [...words(100, 560, k), ...words(578, 1100, k + 5)] : words(100, 1100, k))));
    expect(cutAtGutters(picture, lines)).toEqual(lines);
  });
});

describe('decode', () => {
  const CHARACTERS = ['', 'a', 'l', ' '];
  const scoresOf = (...steps: number[]): Float32Array =>
    Float32Array.from(steps.flatMap((best) => CHARACTERS.map((_, c) => (c === best ? 0.8 : 0.05))));

  it('joins a character that is seen twice, unless there is none between them', () => {
    expect(decode(scoresOf(1, 1, 2, 0, 2), 5, CHARACTERS)).toEqual({ text: 'all', confidence: expect.closeTo(0.8, 5) as number });
  });

  it('is not sure of a line without characters', () => {
    expect(decode(scoresOf(0, 0), 2, CHARACTERS)).toEqual({ text: '', confidence: 0 });
  });
});

describe('textOfLines', () => {
  const line = (text: string, x: number, y: number, angle = 0): PictureLine => ({ text, confidence: 1, x, y, width: 200, height: 20, angle });

  it('reads one column of sentences after the other, and joins no line of both', () => {
    const left = ['The company opened two sites', 'in the north of the country', 'during the first quarter of', 'the year, as it had planned.'];
    const right = ['Each one of them has a team', 'of twelve people, who had a', 'training of three weeks in', 'the site of the head office.'];
    const text = textOfLines([left, right].flatMap((column, side) => column.map((words, n) => line(words, 120 + 260 * side, 100 + 30 * n))));
    expect(text.split('\n').filter((row) => row !== '')).toEqual([...left, ...right]);
  });

  it('reads a news page: a title over two of three columns, with little space between them', () => {
    const story = (name: string): string[] => Array.from({ length: 6 }, (_, n) => `the ${name} column says this in ${String(n)}`);
    const column = (name: string, side: number, from: number): PictureLine[] =>
      story(name).map((words, n) => line(words, 100 + 205 * side, from + 24 * n + 7 * side));
    const title = { ...line('The mayor opens the new bridge', 202, 60), width: 400, height: 40 };
    const text = textOfLines([...column('third', 2, 50), title, ...column('second', 1, 110), ...column('first', 0, 110)]);
    expect(text.split('\n')).toEqual([title.text, ...story('first'), ...story('second'), ...story('third')]);
  });

  it('keeps the label and the figures of a table row on one line, also beside a column of text', () => {
    const cells = [['Chairs', '12', '1,200.00'], ['Tables', '3', '900.00'], ['Lamps', '40', '800.00']];
    const table = cells.flatMap((row, n) => row.map((cell, k) => ({ ...line(cell, 100 + 120 * k, 100 + 30 * n), width: 60 })));
    expect(textOfLines(table).split('\n')).toEqual(cells.map((row) => row.join('   ')));
    const story = ['The shop sold more than it did', 'in the year before, because of', 'the new site in the north.'];
    const both = textOfLines([...table, ...story.map((words, n) => line(words, 560, 100 + 30 * n))]);
    expect(both.split('\n')).toEqual([...cells.map((row) => row.join('   ')), ...story]);
  });

  it('keeps the rows of a dense list apart when its columns are not level', () => {
    const rows = Array.from({ length: 12 }, (_, n) => [0, 1, 2].map((k) => `c${String(k)}r${String(n)}`));
    const list = rows.flatMap((row, n) => row.map((cell, k) => ({ ...line(cell, 100 + 120 * k, 100 + 12 * n + 4 * k), width: 60 })));
    expect(textOfLines(list).split('\n')).toEqual(rows.map((row) => row.join('   ')));
  });

  it('orders the most lines that a page can have in little time', () => {
    const many = Array.from({ length: 1000 }, (_, n) => line(`some words of the line ${String(n)}`, (n * 7919) % 3000, (n * 104729) % 4000));
    const start = performance.now();
    expect(textOfLines(many).split('\n').length).toBeGreaterThan(1);
    expect(performance.now() - start).toBeLessThan(3000);
  });

  it('keeps the order of the lines of a photo that is tilted', () => {
    const tilt = 0.1;
    const text = textOfLines([0, 1, 2].map((n) => line(`row ${String(n)}`, 200 - 30 * n * Math.sin(tilt), 100 + 30 * n * Math.cos(tilt), tilt)));
    expect(text.split('\n')).toEqual(['row 0', 'row 1', 'row 2']);
  });
});
