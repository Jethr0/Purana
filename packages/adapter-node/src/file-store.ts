// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { FileNotFoundError, type FileInfo, type FileStore } from '@purana/core';
import { toAbs, toRel } from './paths.js';

const isEnoent = (e: unknown): boolean => (e as NodeJS.ErrnoException | null)?.code === 'ENOENT';

async function mapNotFound<T>(path: string, op: () => Promise<T>): Promise<T> {
  try {
    return await op();
  } catch (e) {
    if (isEnoent(e)) throw new FileNotFoundError(path);
    throw e;
  }
}

async function fsyncDir(dir: string): Promise<void> {
  if (process.platform === 'win32') return;
  try {
    const h = await fs.open(dir, 'r');
    try {
      await h.sync();
    } finally {
      await h.close();
    }
  } catch {
    // best effort
  }
}

/**
 * True when the last segment of `abs` is an actual directory entry, byte for byte. On case-insensitive
 * file systems (APFS, NTFS) stat/readFile also succeed for a differently cased name; the FileStore
 * contract makes stat and read case-exact, so such a path counts as missing.
 */
async function exactName(abs: string): Promise<boolean> {
  try {
    return (await fs.readdir(dirname(abs))).includes(basename(abs));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw e;
  }
}

export function createNodeFileStore(rootDir: string): FileStore {
  const root = resolve(rootDir);
  const info = (path: string, s: { size: bigint; mtimeNs: bigint }): FileInfo => ({
    path,
    size: Number(s.size),
    mtimeMs: Number(s.mtimeNs / 1000000n),
  });

  return {
    async *list(dir) {
      const start = toAbs(root, dir);
      const walk = async function* (abs: string): AsyncGenerator<FileInfo> {
        let entries;
        try {
          entries = await fs.readdir(abs, { withFileTypes: true });
        } catch (e) {
          if (isEnoent(e)) return;
          throw e;
        }
        entries.sort((a, b) => (a.name < b.name ? -1 : 1));
        for (const ent of entries) {
          const child = join(abs, ent.name);
          if (ent.isDirectory()) yield* walk(child);
          else if (ent.isFile()) {
            try {
              yield info(toRel(root, child), await fs.stat(child, { bigint: true }));
            } catch (e) {
              if (!isEnoent(e)) throw e;
            }
          }
        }
      };
      yield* walk(start);
    },
    async read(path) {
      const abs = toAbs(root, path);
      const data = await mapNotFound(path, () => fs.readFile(abs));
      if (!(await exactName(abs))) throw new FileNotFoundError(path);
      return new Uint8Array(data);
    },
    async writeAtomic(path, data) {
      const target = toAbs(root, path);
      const dir = dirname(target);
      const tmp = join(dir, `.${basename(target)}.purana-tmp-${randomBytes(6).toString('hex')}`);
      try {
        const h = await fs.open(tmp, 'w');
        try {
          await h.writeFile(data);
          await h.sync();
        } finally {
          await h.close();
        }
        await fs.rename(tmp, target);
      } catch (e) {
        await fs.rm(tmp, { force: true }).catch(() => undefined);
        throw e;
      }
      await fsyncDir(dir);
    },
    rename: (from, to) =>
      mapNotFound(from, () => fs.rename(toAbs(root, from), toAbs(root, to))),
    remove: (path) => mapNotFound(path, () => fs.unlink(toAbs(root, path))),
    async mkdirp(path) {
      await fs.mkdir(toAbs(root, path), { recursive: true });
    },
    async stat(path) {
      try {
        const abs = toAbs(root, path);
        const s = await fs.stat(abs, { bigint: true });
        return s.isFile() && (await exactName(abs)) ? info(path, s) : null;
      } catch (e) {
        if (isEnoent(e) || (e as NodeJS.ErrnoException).code === 'ENOTDIR') return null;
        throw e;
      }
    },
  };
}
