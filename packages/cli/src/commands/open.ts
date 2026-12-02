// SPDX-License-Identifier: AGPL-3.0-or-later
import { openIndex, type FileStore, type WorldIndex } from '@purana/core';
import { createNodeDatabase, createNodeFileStore, createNodePlatform } from '@purana/adapter-node';

/** Opens the world's index at `.purana/index.sqlite`. Callers must `close()` it. */
export async function openWorldIndex(worldAbs: string): Promise<{ fs: FileStore; index: WorldIndex }> {
  const fs = createNodeFileStore(worldAbs);
  const index = await openIndex({
    fs,
    db: createNodeDatabase({ rootDir: worldAbs }),
    platform: createNodePlatform(),
    indexPath: '.purana/index.sqlite',
  });
  return { fs, index };
}
