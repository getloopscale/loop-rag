import type { Root, RootContent } from 'hast';
import rehypeParse from 'rehype-parse';
import { unified } from 'unified';

import type { LoadOptions, LoadedChunk, Loader } from './types.js';
import { LoaderError } from './types.js';

const SKIPPED_TAGS = new Set(['script', 'style', 'noscript', 'template']);
const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

interface HeadingFrame {
  depth: number;
  title: string;
}

function getText(node: RootContent): string {
  if (node.type === 'text') return node.value;
  if (node.type === 'element') {
    if (SKIPPED_TAGS.has(node.tagName)) return '';
    return node.children.map((c) => getText(c)).join('');
  }
  return '';
}

/**
 * HTML loader powered by `rehype-parse` + `unified` (hast AST).
 *
 * Per plan r1-1-loaders v1.1 ADR D3 + Recommendation R7 — same section-walk
 * pattern as the markdown loader, plus hard exclusion of `<script>`,
 * `<style>`, `<noscript>`, and `<template>` subtrees (Inquebrável Rule 8 —
 * we never let executable / styling content leak into chunks).
 *
 * Note (EC-10 / DOCUMENT): `{ fragment: false }` is the default and assumes
 * a full HTML document (`<!DOCTYPE html>...<html>...`). Fragments (e.g. a
 * loose `<p>hello</p>`) are auto-wrapped by parse5 — content is preserved
 * but `headingPath` may pick up a synthetic empty `<title>` frame. Acceptable
 * for the MVP; a future `LoadOptions.fragment` opt-in can be added once a
 * consumer needs it.
 */
export function createRehypeHtmlLoader(): Loader<Buffer | string> {
  return {
    // eslint-disable-next-line @typescript-eslint/require-await -- Loader contract is AsyncIterable; rehype-parse is sync.
    async *load(
      input: Buffer | string,
      opts?: LoadOptions,
    ): AsyncIterable<LoadedChunk> {
      const text = typeof input === 'string' ? input : input.toString('utf-8');
      if (text.length === 0) return;
      let root: Root;
      try {
        root = unified().use(rehypeParse, { fragment: false }).parse(text);
      } catch (err) {
        throw new LoaderError('rehype-parse failed', err, {
          length: text.length,
        });
      }
      const sourceUri = opts?.sourceUri ?? 'memory://buffer';
      const stack: HeadingFrame[] = [];
      let buffer: string[] = [];
      let chunkIndex = 0;
      const drain = (): LoadedChunk | null => {
        const body = buffer.join('\n').trim();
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

      function* walk(node: RootContent): Generator<LoadedChunk> {
        if (node.type === 'element') {
          if (SKIPPED_TAGS.has(node.tagName)) return;
          if (HEADING_TAGS.has(node.tagName)) {
            const flushed = drain();
            if (flushed) yield flushed;
            const depth = Number.parseInt(node.tagName.slice(1), 10);
            while (
              stack.length > 0 &&
              (stack[stack.length - 1]?.depth ?? 0) >= depth
            ) {
              stack.pop();
            }
            stack.push({ depth, title: getText(node).trim() });
            return;
          }
          for (const child of node.children) {
            yield* walk(child);
          }
          return;
        }
        if (node.type === 'text') {
          const piece = node.value.trim();
          if (piece.length > 0) buffer.push(piece);
        }
      }

      for (const child of root.children) {
        yield* walk(child);
      }
      const tail = drain();
      if (tail) yield tail;
    },
  };
}
