// SPDX-License-Identifier: AGPL-3.0-or-later
// Pure TS (no DOM, Node or React): runs in the Tauri worker and in Electron's utility process.
import { openIndex, type Database, type FileStore, type Platform } from '@purana/core';
import type { SpikeResult } from './result.js';

export const INDEX_PATH = '.purana/index.sqlite';

export interface ScenarioDeps {
  fs: FileStore;
  db: Database;
  platform: Platform;
  /** Milliseconds, monotonic (e.g. `performance.now`). */
  now: () => number;
}

/**
 * The measured scenario: a full index rebuild, then a one-line edit to the first entry's file (by path)
 * and the incremental update for it. Writing the edit is not timed; indexing it is.
 */
export async function runScenario({ fs, db, platform, now }: ScenarioDeps): Promise<Pick<SpikeResult, 'entries' | 'coldRebuildMs' | 'editMs'>> {
  const index = await openIndex({ fs, db, platform, indexPath: INDEX_PATH });
  try {
    const t0 = now();
    await index.rebuild();
    const coldRebuildMs = now() - t0;

    const c = index.connection();
    const [first] = await c.all<{ path: string }>('SELECT path FROM entries ORDER BY path LIMIT 1');
    if (!first) throw new Error('The world has no entries to edit');
    const text = new TextDecoder().decode(await fs.read(first.path));
    const edited = `${text}${text.endsWith('\n') ? '' : '\n'}Edited by the shell spike.\n`;
    await fs.writeAtomic(first.path, new TextEncoder().encode(edited));

    const t1 = now();
    await index.updatePaths([first.path]);
    const editMs = now() - t1;

    const [count] = await c.all<{ n: number }>('SELECT COUNT(*) AS n FROM entries');
    return { entries: Number(count?.n ?? 0), coldRebuildMs, editMs };
  } finally {
    await index.close();
  }
}
