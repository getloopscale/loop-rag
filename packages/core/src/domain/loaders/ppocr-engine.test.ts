import { describe, expect, it } from 'vitest';

import { textOfLines } from './picture-text.js';
import { decode, linesOnMap, type PictureLine } from './ppocr-engine.js';

/** A map of text where the rectangles are text and the rest is not. */
function mapWith(columns: number, rows: number, ...areas: [x: number, y: number, width: number, height: number][]): Float32Array {
  const map = new Float32Array(columns * rows);
  for (const [x, y, width, height] of areas) {
    for (let row = y; row < y + height; row += 1) map.fill(0.9, row * columns + x, row * columns + x + width);
  }
  return map;
}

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
