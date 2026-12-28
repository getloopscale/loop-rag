/** What the worker does now and then, across every workspace. Several workers may do it at once. */
import type { Pool } from 'pg';

import type { OriginalStorage } from '../originals/original-storage.js';
import { sweepOriginals } from '../originals/originals.js';

import { moveDocumentTexts } from './document-texts-move.js';
import { startPeriodicTask } from './periodic-task.js';
import { purgeExpiredTrash } from './trash-purge.js';
import { indexLargeWorkspaces } from './vector-index.js';

const MINUTE = 60 * 1000;

export function startMaintenance(options: {
  readonly pool: Pool;
  readonly originalStorage: OriginalStorage | undefined;
  readonly info: (message: string) => void;
  readonly warn: (message: string) => void;
}): { readonly stop: () => void } {
  const { pool, originalStorage, info, warn } = options;
  const start = (
    name: string,
    everyMs: number,
    work: (stopped: () => boolean) => Promise<number>,
    done: string,
  ): { readonly stop: () => void } =>
    startPeriodicTask({
      name, everyMs, info, warn,
      run: async (stopped) => {
        const count = await work(stopped);
        return count === 0 ? null : `${String(count)} ${done}`;
      },
    });
  const tasks = [
    start('trash', 60 * MINUTE, (stopped) => purgeExpiredTrash(pool, stopped), 'expired items removed'),
    start('document texts', 60 * MINUTE, (stopped) => moveDocumentTexts(pool, stopped), 'documents moved out of metadata'),
    start('vector index', 10 * MINUTE, (stopped) => indexLargeWorkspaces(pool, { stopped }), 'passages added'),
  ];
  if (originalStorage !== undefined) {
    tasks.push(
      start('original files', 10 * MINUTE, (stopped) => sweepOriginals(pool, originalStorage, stopped), 'left over files removed'),
    );
  }
  return { stop: () => tasks.forEach((task) => task.stop()) };
}
