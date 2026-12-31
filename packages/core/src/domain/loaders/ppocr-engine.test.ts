import { describe, expect, it } from 'vitest';

import { textOfLines } from './picture-text.js';
import { decode, linesOnMap, partsOf, type Picture, type PictureLine, turnedLine } from './ppocr-engine.js';

/** A map of text where the rectangles are text and the rest is not. */
function mapWith(columns: number, rows: number, ...areas: [x: number, y: number, width: number, height: number][]): Float32Array {
  const map = new Float32Array(columns * rows);
  for (const [x, y, width, height] of areas) {
    for (let row = y; row < y + height; row += 1) map.fill(0.9, row * columns + x, row * columns + x + width);
  }
  return map;
}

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

describe('turnedLine', () => {
  it.each([
    [0, 20, 30],
    [1, 30, 80],
    [2, 80, 170],
    [3, 170, 20],
  ])('gives the place of a line after %i quarters of a turn', (turns, x, y) => {
    const line = { x: 20, y: 30, width: 50, height: 10, angle: (turns * Math.PI) / 2 };
    expect(turnedLine(line, turns, { width: 100, height: 200 })).toEqual({ ...line, x, y, angle: 0 });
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

  it('keeps the order of the lines of a photo that is tilted', () => {
    const tilt = 0.1;
    const text = textOfLines([0, 1, 2].map((n) => line(`row ${String(n)}`, 200 - 30 * n * Math.sin(tilt), 100 + 30 * n * Math.cos(tilt), tilt)));
    expect(text.split('\n')).toEqual(['row 0', 'row 1', 'row 2']);
  });
});
