// SPDX-License-Identifier: AGPL-3.0-or-later
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, test } from 'vitest';
import { openIndex } from '@purana/core';
import { generateWorld } from '@purana/core/testing';
import { createNodeDatabase, createNodeFileStore, createNodePlatform } from '@purana/adapter-node';

// Spec section 14 performance targets.
const COLD_LIMIT_MS = 30_000;
const EDIT_LIMIT_MS = 200;

async function timed<T>(fn: () => Promise<T>): Promise<[T, number]> {
  const t0 = performance.now();
  const r = await fn();
  return [r, performance.now() - t0];
}

describe('index, 10k entries', () => {
  test(
    'cold rebuild, body edit, add, rename',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'purana-bench-'));
      try {
        const world = generateWorld({ seed: 1, entries: 10_000 });
        for (const [p, text] of Object.entries(world)) {
          mkdirSync(dirname(join(dir, p)), { recursive: true });
          writeFileSync(join(dir, p), text);
        }
        const fs = createNodeFileStore(dir);
        const index = await openIndex({
          fs,
          db: createNodeDatabase({ rootDir: dir }),
          platform: createNodePlatform(),
          indexPath: '.purana/index.sqlite',
        });
        try {
          const md = Object.keys(world).filter((p) => p.endsWith('.md'));
          const target = md[Math.floor(md.length / 2)] as string;
          const enc = new TextEncoder();

          const [, cold] = await timed(() => index.rebuild());

          const original = world[target] as string;
          await fs.writeAtomic(target, enc.encode(original + '\nAn edited line mentioning [[Nowhere Edited]].\n'));
          const [, edit] = await timed(() => index.updatePaths([target]));

          const added = 'Places/Bench Added.md';
          await fs.writeAtomic(added, enc.encode('---\nid: 01JC9X4ZQ6BENCH00000000ADD\n---\n\nA new entry.\n'));
          const [, add] = await timed(() => index.updatePaths([added]));

          const renamed = 'Places/Bench Renamed.md';
          await fs.rename(added, renamed);
          const [, rename] = await timed(() => index.updatePaths([added, renamed]));

          process.stderr.write(
            `index-10k timings: cold rebuild ${cold.toFixed(0)} ms, body edit ${edit.toFixed(1)} ms, ` +
              `add ${add.toFixed(1)} ms, rename ${rename.toFixed(1)} ms\n`,
          );
          if (cold > COLD_LIMIT_MS) throw new Error(`cold rebuild took ${cold.toFixed(0)} ms (limit ${COLD_LIMIT_MS})`);
          if (edit > EDIT_LIMIT_MS) throw new Error(`body edit took ${edit.toFixed(1)} ms (limit ${EDIT_LIMIT_MS})`);
        } finally {
          await index.close();
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    300_000,
  );
});
