// SPDX-License-Identifier: AGPL-3.0-or-later
import { isFileNotFoundError, type FileStore, type Problem } from '@purana/core';
import type { Io } from '../main.js';
import { openWorldIndex } from './open.js';

const byLocation = (a: Problem, b: Problem): number =>
  a.path < b.path ? -1 : a.path > b.path ? 1 : (a.startOffset ?? -1) - (b.startOffset ?? -1);

/** 1-based line of a UTF-16 offset: each `\r\n`, `\n` or lone `\r` before it counts once. */
function lineAt(text: string, offset: number): number {
  let line = 1;
  const end = Math.min(offset, text.length);
  for (let i = 0; i < end; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 10) line++;
    else if (ch === 13 && text.charCodeAt(i + 1) !== 10) line++;
  }
  return line;
}

async function problemLine(fs: FileStore, p: Problem, cache: Map<string, string | null>): Promise<number | undefined> {
  const data = p.data as { line?: unknown } | null | undefined;
  if (typeof data?.line === 'number') return data.line;
  if (p.startOffset === undefined) return undefined;
  let text = cache.get(p.path);
  if (text === undefined) {
    try {
      // TextDecoder drops a leading BOM by default, matching offsets that exclude it.
      text = new TextDecoder().decode(await fs.read(p.path));
    } catch (e) {
      if (!isFileNotFoundError(e)) throw e;
      text = null;
    }
    cache.set(p.path, text);
  }
  return text === null ? undefined : lineAt(text, p.startOffset);
}

export async function runCheck(worldAbs: string, opts: { json: boolean }, io: Io): Promise<number> {
  const { fs, index } = await openWorldIndex(worldAbs);
  try {
    await index.sync();
    const problems = (await index.problems()).sort(byLocation);
    const errors = problems.filter((p) => p.severity === 'error').length;
    const warnings = problems.filter((p) => p.severity === 'warning').length;
    if (opts.json) {
      io.stdout(JSON.stringify(problems, null, 2));
    } else {
      const cache = new Map<string, string | null>();
      for (const p of problems) {
        const line = await problemLine(fs, p, cache);
        io.stdout(`${p.severity} ${p.code} ${p.path}${line === undefined ? '' : `:${line}`} ${p.message.split(/\r\n|\n|\r/)[0] ?? ''}`);
      }
      io.stdout(`${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}`);
    }
    return errors > 0 ? 1 : 0;
  } finally {
    await index.close();
  }
}
