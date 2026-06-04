import { describe, expect, it } from 'vitest';

import { createSectionWalker } from '../_section-walk.js';

describe('createSectionWalker (T0.1 — F-arch-1)', () => {
  it('drains the initial buffer into a chunk without headingPath when no heading was entered', () => {
    const walker = createSectionWalker<string>({
      sourceUri: 'memory://test',
      bufferToText: (items) => items.join('\n'),
    });
    walker.appendToBuffer('hello');
    walker.appendToBuffer('world');
    const chunk = walker.drain();
    expect(chunk).not.toBeNull();
    expect(chunk?.text).toBe('hello\nworld');
    expect(chunk?.meta.chunkIndex).toBe(0);
    expect(chunk?.meta.headingPath).toEqual([]);
  });

  it('returns null when drain is called with an empty buffer', () => {
    const walker = createSectionWalker<string>({
      sourceUri: 'memory://test',
      bufferToText: (items) => items.join('\n'),
    });
    expect(walker.drain()).toBeNull();
  });

  it('increments chunkIndex monotonically across multiple drains', () => {
    const walker = createSectionWalker<string>({
      sourceUri: 'memory://test',
      bufferToText: (items) => items.join('\n'),
    });
    walker.appendToBuffer('first');
    const a = walker.drain();
    walker.appendToBuffer('second');
    const b = walker.drain();
    expect(a?.meta.chunkIndex).toBe(0);
    expect(b?.meta.chunkIndex).toBe(1);
  });

  it('enterHeading drains the previous buffer and pushes the heading on the stack', () => {
    const walker = createSectionWalker<string>({
      sourceUri: 'memory://test',
      bufferToText: (items) => items.join(' '),
    });
    walker.appendToBuffer('intro paragraph');
    const flushed = walker.enterHeading(1, 'Top Title');
    expect(flushed?.text).toBe('intro paragraph');
    expect(flushed?.meta.headingPath).toEqual([]);
    walker.appendToBuffer('section body');
    const next = walker.drain();
    expect(next?.meta.headingPath).toEqual(['Top Title']);
  });

  it('pops stack frames whose depth is >= the new heading depth (h1 then h2 nested)', () => {
    const walker = createSectionWalker<string>({
      sourceUri: 'memory://test',
      bufferToText: (items) => items.join(' '),
    });
    walker.enterHeading(1, 'H1 title');
    walker.enterHeading(2, 'H2 title');
    walker.appendToBuffer('content under h2');
    const chunk = walker.drain();
    expect(chunk?.meta.headingPath).toEqual(['H1 title', 'H2 title']);
  });

  it('preserves h1 frame and replaces sibling h2 when a new h2 arrives', () => {
    const walker = createSectionWalker<string>({
      sourceUri: 'memory://test',
      bufferToText: (items) => items.join(' '),
    });
    walker.enterHeading(1, 'H1');
    walker.enterHeading(2, 'First H2');
    walker.appendToBuffer('a');
    walker.drain();
    walker.enterHeading(2, 'Second H2');
    walker.appendToBuffer('b');
    const chunk = walker.drain();
    expect(chunk?.meta.headingPath).toEqual(['H1', 'Second H2']);
  });

  it('handles h1 → h3 depth jump without inserting a synthetic h2 frame', () => {
    const walker = createSectionWalker<string>({
      sourceUri: 'memory://test',
      bufferToText: (items) => items.join(' '),
    });
    walker.enterHeading(1, 'Top');
    walker.enterHeading(3, 'Deep skipped h2');
    walker.appendToBuffer('depth-jump content');
    const chunk = walker.drain();
    expect(chunk?.meta.headingPath).toEqual(['Top', 'Deep skipped h2']);
  });

  it('returns the resolved sourceUri on every emitted chunk', () => {
    const walker = createSectionWalker<string>({
      sourceUri: 'file:///tmp/x.md',
      bufferToText: (items) => items.join(' '),
    });
    walker.appendToBuffer('whatever');
    expect(walker.drain()?.meta.sourceUri).toBe('file:///tmp/x.md');
  });

  it('joins buffer items via the caller-provided bufferToText', () => {
    const walker = createSectionWalker<{ value: string }>({
      sourceUri: 'memory://test',
      bufferToText: (items) => items.map((it) => it.value).join('|'),
    });
    walker.appendToBuffer({ value: 'a' });
    walker.appendToBuffer({ value: 'b' });
    expect(walker.drain()?.text).toBe('a|b');
  });
});
