/**
 * Shared heading-stack + chunk-drain state machine for section-walking loaders.
 *
 * Extracted from R1.1 review F-arch-1 (MAJOR finding 2026-06-03). Both
 * `createRemarkMdLoader` (mdast — flat root.children) and
 * `createRehypeHtmlLoader` (hast — recursive children) maintain identical
 * `HeadingFrame` stacks and identical chunk-drain semantics. The state
 * machine is AST-agnostic; per-loader code owns only the traversal + per-node
 * text extraction.
 *
 * Load-bearing for R1.2 ADR D2: `HeadingAwareChunker` trusts upstream loaders'
 * `LoadedChunk.meta.headingPath` populated via this helper.
 */

import type { LoadedChunk } from './types.js';

export interface HeadingFrame {
  depth: number;
  title: string;
}

export interface SectionWalker<TBuffer> {
  /**
   * Records a new heading at the given depth. Pops every stack frame whose
   * depth is greater-or-equal to the new heading's depth (markdown heading
   * semantics), then pushes the new frame. Drains any accumulated buffer as
   * a chunk first.
   */
  enterHeading(depth: number, title: string): LoadedChunk | null;
  /** Appends a buffer item that will be concatenated at the next drain. */
  appendToBuffer(item: TBuffer): void;
  /**
   * Concatenates the current buffer (via the caller-provided joiner) and emits
   * a chunk with the current `headingPath` snapshot. Returns null when the
   * buffer is empty (after trimming).
   */
  drain(): LoadedChunk | null;
}

export interface SectionWalkerConfig<TBuffer> {
  sourceUri: string;
  /** Concatenates accumulated buffer items into a single text string. */
  bufferToText: (items: TBuffer[]) => string;
}

export function createSectionWalker<TBuffer>(
  config: SectionWalkerConfig<TBuffer>,
): SectionWalker<TBuffer> {
  const { sourceUri, bufferToText } = config;
  const stack: HeadingFrame[] = [];
  let buffer: TBuffer[] = [];
  let chunkIndex = 0;

  const drain = (): LoadedChunk | null => {
    const body = bufferToText(buffer).trim();
    buffer = [];
    if (body.length === 0) return null;
    const chunk: LoadedChunk = {
      text: body,
      meta: {
        sourceUri,
        chunkIndex,
        headingPath: stack.map((h) => h.title),
      },
    };
    chunkIndex++;
    return chunk;
  };

  return {
    enterHeading(depth: number, title: string): LoadedChunk | null {
      const flushed = drain();
      while (
        stack.length > 0 &&
        (stack[stack.length - 1]?.depth ?? 0) >= depth
      ) {
        stack.pop();
      }
      stack.push({ depth, title });
      return flushed;
    },
    appendToBuffer(item: TBuffer): void {
      buffer.push(item);
    },
    drain,
  };
}
