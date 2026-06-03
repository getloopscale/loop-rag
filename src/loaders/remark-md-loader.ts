import type { Heading, Node, Root } from 'mdast';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

import type { LoadOptions, LoadedChunk, Loader } from './types.js';
import { LoaderError } from './types.js';

interface HeadingFrame {
  depth: number;
  title: string;
}

function nodeToText(node: Node): string {
  if ('value' in node && typeof node.value === 'string') return node.value;
  if ('children' in node && Array.isArray(node.children)) {
    return (node.children as Node[]).map(nodeToText).join('');
  }
  return '';
}

/**
 * Markdown loader powered by `remark-parse` + `unified` (mdast AST).
 *
 * Per plan r1-1-loaders v1.1 ADR D3 + Recommendation R7 — chunking is
 * section-based: a new chunk starts at every `heading` node; everything
 * between two headings (or between the document start and the first heading,
 * or between the last heading and EOF) is concatenated into one chunk with
 * the active `headingPath` snapshot in metadata.
 *
 * Note (EC-9 / DOCUMENT): frontmatter YAML (`---\nkey: val\n---`) is NOT
 * recognised — remark-parse without `remark-frontmatter` parses those
 * delimiters as `thematicBreak` + `paragraph`, so frontmatter content
 * leaks into a chunk as prose. Acceptable for the MVP; revisit when a
 * consumer reports needing structured frontmatter handling (YAGNI).
 */
export function createRemarkMdLoader(): Loader<Buffer | string> {
  return {
    // eslint-disable-next-line @typescript-eslint/require-await -- Loader contract is AsyncIterable; remark-parse is sync.
    async *load(
      input: Buffer | string,
      opts?: LoadOptions,
    ): AsyncIterable<LoadedChunk> {
      const text = typeof input === 'string' ? input : input.toString('utf-8');
      if (text.length === 0) return;
      let root: Root;
      try {
        root = unified().use(remarkParse).parse(text);
      } catch (err) {
        throw new LoaderError('remark-parse failed', err, {
          length: text.length,
        });
      }
      const sourceUri = opts?.sourceUri ?? 'memory://buffer';
      const stack: HeadingFrame[] = [];
      let buffer: Node[] = [];
      let chunkIndex = 0;
      const drain = (): LoadedChunk | null => {
        const body = buffer
          .map(nodeToText)
          .join('\n')
          .trim();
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
      for (const child of root.children) {
        if (child.type === 'heading') {
          const flushed = drain();
          if (flushed) yield flushed;
          const heading: Heading = child;
          while (
            stack.length > 0 &&
            (stack[stack.length - 1]?.depth ?? 0) >= heading.depth
          ) {
            stack.pop();
          }
          stack.push({
            depth: heading.depth,
            title: nodeToText(heading).trim(),
          });
        } else {
          buffer.push(child);
        }
      }
      const tail = drain();
      if (tail) yield tail;
    },
  };
}
