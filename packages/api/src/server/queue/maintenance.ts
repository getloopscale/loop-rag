/** What the worker does now and then, across every workspace. Several workers may do it at once. */
import type { Pool } from 'pg';
import type PgBoss from 'pg-boss';

import type { OriginalStorage } from '../originals/original-storage.js';
import { sweepOriginals } from '../originals/originals.js';
import { purgeAskedQuestions } from '../store/asked-questions.js';

import { sendDueSyncs } from './connector-schedule.js';
import { moveDocumentTexts } from './document-texts-move.js';
import { startPeriodicTask } from './periodic-task.js';
import { purgeExpiredTrash } from './trash-purge.js';
import { indexLargeWorkspaces } from './vector-index.js';

const MINUTE = 60 * 1000;

export function startMaintenance(options: {
  readonly pool: Pool;
  readonly originalStorage: OriginalStorage | undefined;
  /** Absent when this worker does not run the connectors. */
  readonly connectorQueue: Pick<PgBoss, 'send'> | undefined;
  readonly info: (message: string) => void;
  readonly warn: (message: string) => void;
}): { readonly stop: () => void } {
  const { pool, originalStorage, connectorQueue, info, warn } = options;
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
    start('questions', 60 * MINUTE, (stopped) => purgeAskedQuestions(pool, stopped), 'questions removed'),
    start('document texts', 60 * MINUTE, (stopped) => moveDocumentTexts(pool, stopped), 'documents moved out of metadata'),
    start('vector index', 10 * MINUTE, (stopped) => indexLargeWorkspaces(pool, { stopped }), 'passages added'),
  ];
  if (originalStorage !== undefined) {
    tasks.push(
      start('original files', 10 * MINUTE, (stopped) => sweepOriginals(pool, originalStorage, stopped), 'left over files removed'),
    );
  }
  if (connectorQueue !== undefined) {
    tasks.push(start('connectors', MINUTE, (stopped) => sendDueSyncs(pool, connectorQueue, stopped), 'syncs sent'));
  }
  return { stop: () => tasks.forEach((task) => task.stop()) };
}
