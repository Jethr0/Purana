// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Io } from '../main.js';
import { openWorldIndex } from './open.js';

export async function runIndex(worldAbs: string, opts: { rebuild: boolean }, io: Io): Promise<number> {
  const { index } = await openWorldIndex(worldAbs);
  try {
    const r = await (opts.rebuild ? index.rebuild() : index.sync());
    io.stdout(
      `rebuilt: ${r.rebuilt ? 'yes' : 'no'}\n` +
        `added: ${r.added.length}\nchanged: ${r.changed.length}\nremoved: ${r.removed.length}\n` +
        `renamed: ${r.renamed.length}\nproblems: ${r.problemCount}`,
    );
    return 0;
  } finally {
    await index.close();
  }
}
