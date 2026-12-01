// SPDX-License-Identifier: AGPL-3.0-or-later
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createNodeDatabase, createNodeFileStore } from '@purana/adapter-node';
import { generateWorld, testPlatform } from '@purana/core/testing';
import { runScenario } from 'shell-shared/scenario';

const dirs: string[] = [];

function worldOnDisk(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'scenario-'));
  dirs.push(dir);
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
  return dir;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('runScenario', () => {
  it('times the rebuild and a one-file edit, counts entries and edits the first entry by path', async () => {
    const files = generateWorld({ seed: 1, entries: 30 });
    const dir = worldOnDisk(files);
    let clock = 0;
    const r = await runScenario({
      fs: createNodeFileStore(dir),
      db: createNodeDatabase({ rootDir: dir }),
      platform: testPlatform(),
      now: () => (clock += 7),
    });

    // Two timed sections, each one tick of the fake clock.
    expect(r.coldRebuildMs).toBe(7);
    expect(r.editMs).toBe(7);
    expect(r.entries).toBe(30);

    const snap = Object.fromEntries(Object.keys(files).map((p) => [p, readFileSync(join(dir, p), 'utf8')]));
    const changed = Object.keys(files).filter((p) => snap[p] !== files[p]);
    expect(changed).toHaveLength(1);
    const edited = changed[0]!;
    expect(snap[edited]!.startsWith(files[edited]!)).toBe(true);
    expect(snap[edited]!.length).toBeGreaterThan(files[edited]!.length);
    // Every generated markdown file is an entry; the edited one is the first by path.
    expect(edited).toBe(Object.keys(files).filter((p) => p.endsWith('.md')).sort()[0]);
  });

  it('rejects when the world has no entries', async () => {
    const dir = worldOnDisk(generateWorld({ seed: 1, entries: 0 }));
    await expect(
      runScenario({ fs: createNodeFileStore(dir), db: createNodeDatabase({ rootDir: dir }), platform: testPlatform(), now: () => 0 }),
    ).rejects.toThrow(/no entries/);
  });
});
