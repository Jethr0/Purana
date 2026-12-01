// SPDX-License-Identifier: AGPL-3.0-or-later
import { relative, resolve, sep } from 'node:path';

/** Maps a world-relative POSIX path to an absolute path under `root`; rejects escapes. */
export function toAbs(root: string, rel: string): string {
  const abs = resolve(root, ...rel.split('/'));
  const back = relative(root, abs);
  if (back === '..' || back.startsWith('..' + sep) || resolve(back) === back) {
    throw new Error(`Path is outside the world root: ${rel}`);
  }
  return abs;
}

/** Maps an absolute path under `root` to a world-relative POSIX path. */
export function toRel(root: string, abs: string): string {
  return relative(root, abs).split(sep).join('/');
}
