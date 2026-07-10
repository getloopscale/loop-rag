import { describe, expect, it } from 'vitest';

import { encodeBmp } from './pdf-images.js';

describe('encodeBmp (M3 T3.1 — raw pixels → BMP for OCR, stdlib-only)', () => {
  it('writes a valid 24-bit BMP header with the given dimensions', () => {
    // 2×2 RGBA image, all red (R=255).
    const width = 2;
    const height = 2;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = 255; // R
      rgba[i * 4 + 3] = 255; // A
    }
    const bmp = encodeBmp(rgba, width, height, 4);
    // BMP magic
    expect(bmp.subarray(0, 2).toString('ascii')).toBe('BM');
    // pixel data offset = 54 (14 file header + 40 DIB)
    expect(bmp.readUInt32LE(10)).toBe(54);
    // DIB header size
    expect(bmp.readUInt32LE(14)).toBe(40);
    // width / height
    expect(bmp.readInt32LE(18)).toBe(width);
    expect(bmp.readInt32LE(22)).toBe(height);
    // bits-per-pixel = 24
    expect(bmp.readUInt16LE(28)).toBe(24);
    // total size ≥ header + pixels
    expect(bmp.length).toBeGreaterThanOrEqual(54 + width * height * 3);
    // a red pixel stored as BGR → first pixel byte0=B=0, byte1=G=0, byte2=R=255
    expect(bmp[54 + 2]).toBe(255);
  });

  it('supports grayscale (1 channel) and RGB (3 channels)', () => {
    const gray = encodeBmp(new Uint8ClampedArray([128, 200]), 2, 1, 1);
    expect(gray.subarray(0, 2).toString('ascii')).toBe('BM');
    expect(gray.readInt32LE(18)).toBe(2);
    const rgb = encodeBmp(new Uint8ClampedArray([10, 20, 30, 40, 50, 60]), 2, 1, 3);
    expect(rgb.subarray(0, 2).toString('ascii')).toBe('BM');
    // first RGB pixel (10,20,30) → BGR bytes 30,20,10
    expect(rgb[54]).toBe(30);
    expect(rgb[55]).toBe(20);
    expect(rgb[56]).toBe(10);
  });
});
